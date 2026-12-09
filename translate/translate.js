// translate/translate.js
// 목적: 상품 텍스트를 OpenAI로 번역하고 기존 번역 아카이브를 재사용·갱신한다.

const fs = require("node:fs/promises");
const path = require("node:path");
const OpenAI = require("openai");
const { zodTextFormat } = require("openai/helpers/zod");
const { z } = require("zod");
const { DEFAULT_OPENAI_MODEL } = require("../src/config");
const { sleep } = require("../src/utils/common");
const { getProductSourceMall } = require("../src/utils/product-schema");
const {
  listTranslationRules,
  matchesTranslationRule,
  selectTranslationRules,
  TRANSLATION_LANGUAGES,
  RULE_PROMPT_INSTRUCTIONS,
} = require("./rules");
const {
  ARCHIVE_PATH,
  archiveToTranslationItems,
  readProductArchive,
  updateProductArchive,
} = require("../src/utils/product-archive");

const BATCH_SIZE = 100;
const DESCRIPTION_BATCH_SIZE = 10;
const PARALLEL_REQUESTS = 10;
const MAX_RETRIES = 3;

const OUTPUT_FILE_NAME = "result_translated.json";

let translationQueue = Promise.resolve();

/** main process가 전달한 실행별 OpenAI 설정을 복사한다. */
function resolveOpenAiOptions(openAi) {
  const source = openAi && typeof openAi === "object" ? openAi : {};
  const apiKey = source.apiKey;
  const model = Object.hasOwn(source, "model")
    ? source.model
    : DEFAULT_OPENAI_MODEL;

  return Object.freeze({
    apiKey: String(apiKey || "").trim(),
    model: String(model || "").trim() || DEFAULT_OPENAI_MODEL,
  });
}

/** 현재 번역 실행에서만 사용할 OpenAI 클라이언트를 생성한다. */
function createOpenAIClient(apiKey, options) {
  if (!apiKey) {
    throw new Error("OpenAI API 키가 없습니다. 화면에서 등록한 API 키를 선택하세요.");
  }

  return new OpenAI({ apiKey, ...options });
}

const TranslationOption = z.object({
  id: z.string(),
  ja: z.string(),
  en: z.string(),
});

const TranslationSpec = z.object({
  index: z.number().int(),
  labelJa: z.string(),
  valueJa: z.string(),
  labelEn: z.string(),
  valueEn: z.string(),
});

const TranslationProduct = z.object({
  key: z.string(),
  nameJa: z.string(),
  nameEn: z.string(),
  descriptionJa: z.string(),
  descriptionEn: z.string(),
  options: z.array(TranslationOption),
  specs: z.array(TranslationSpec),
});

const TranslationBatchResult = z.object({
  items: z.array(TranslationProduct),
});

const ProductTextBatchResult = z.object({
  items: z.array(z.object({
    key: z.string(),
    name: z.string(),
    description: z.string(),
    options: z.array(z.object({ index: z.number().int(), name: z.string() })),
    specs: z.array(z.object({ index: z.number().int(), label: z.string(), value: z.string() })),
  })),
});

/** 배열을 지정한 크기로 나눈다. */
function chunk(items, size) {
  const result = [];

  for (let index = 0; index < items.length; index += size) {
    result.push(items.slice(index, index + size));
  }

  return result;
}

/** 문자열을 공백 제거된 값으로 변환한다. */
function normalizeText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function normalizeDescription(value) {
  return typeof value === "string" ? value.trim() : "";
}

function localizedSpecSources(rows) {
  return (Array.isArray(rows) ? rows : []).flatMap(row => {
    const labelKo = normalizeDescription(row?.labelKo);
    const valueKo = normalizeDescription(row?.valueKo);
    return labelKo || valueKo ? [{
      labelKo, valueKo,
      labelJa: normalizeDescription(row.labelJa), valueJa: normalizeDescription(row.valueJa),
      labelEn: normalizeDescription(row.labelEn), valueEn: normalizeDescription(row.valueEn),
    }] : [];
  });
}

/** 취소 요청이 있으면 번역 작업을 중단한다. */
function throwIfAborted(signal) {
  if (!signal?.aborted) {
    return;
  }

  const error = new Error("번역 작업이 취소되었습니다.");
  error.name = "AbortError";
  throw error;
}

/** 재시도 가능한 OpenAI 요청 오류인지 확인한다. */
function isRetryableError(error) {
  const status = Number(error?.status || 0);

  return (
    [408, 409, 429, 500, 502, 503, 504].includes(status) ||
    ["ECONNRESET", "ETIMEDOUT", "EAI_AGAIN"].includes(error?.code)
  );
}

/** 입력 JSON에서 번역할 상품 배열을 가져온다. */
function getInventoryItems(json) {
  if (Array.isArray(json)) {
    return json;
  }

  if (json && Array.isArray(json.inventoryItems)) {
    return json.inventoryItems;
  }

  if (json && Array.isArray(json.products)) {
    return json.products;
  }

  throw new Error(
    "입력 JSON은 상품 배열이거나 inventoryItems 또는 products 배열을 포함해야 합니다.",
  );
}

/**
 * 옵션별 수집 데이터 또는 백엔드 상품 데이터를 상품 단위로 묶는다.
 *
 * 지원 형식:
 * 1. 크롤링 row: productId, productName, optionId, optionText
 * 2. 백엔드 상품: id, nameKo, options: [{ id, name }]
 */
function groupInventoryItems(inventoryItems) {
  const productMap = new Map();
  const skippedOptions = [];

  /** 처리하지 못한 옵션을 기록하고 콘솔에 출력한다. */
  function skipOption(product, optionId, optionText, index, reason) {
    const skipped = {
      number: skippedOptions.length + 1,
      inputIndex: index + 1,
      productId: product.id,
      productName: product.nameKo,
      optionId,
      optionText,
      reason,
    };

    skippedOptions.push(skipped);

    console.warn(
      `[옵션 건너뜀 ${skipped.number}] ` +
        `${skipped.inputIndex}번째 입력 | ` +
        `상품 ${skipped.productId} (${skipped.productName}) | ` +
        `${reason}`,
    );
  }

  /** 상품을 생성하거나 기존 상품을 가져온다. */
  function getOrCreateProduct(productId, productName, descriptionKo, specs, index) {
    if (!productId) {
      throw new Error(`${index + 1}번째 상품의 productId 또는 id가 비어 있습니다.`);
    }

    if (!productName) {
      throw new Error(`${index + 1}번째 상품의 normalizedName 또는 nameKo가 비어 있습니다.`);
    }

    if (!productMap.has(productId)) {
      productMap.set(productId, {
        id: productId,
        nameKo: productName,
        descriptionKo,
        specs,
        options: new Map(),
      });
    }

    const product = productMap.get(productId);

    if (product.nameKo !== productName) {
      throw new Error(
        `동일 상품 ID에 서로 다른 normalizedName이 있습니다: ` +
          `${productId} / ${product.nameKo} / ${productName}`,
      );
    }

    product.descriptionKo ||= descriptionKo;
    if (!product.specs.length) product.specs = specs;
    return product;
  }

  /** 상품에 유효한 옵션만 중복 없이 추가한다. */
  function addOption(product, optionId, optionText, index) {
    if (!optionId) {
      skipOption(
        product,
        optionId,
        optionText,
        index,
        "옵션 ID가 비어 있어 번역 대상에서 제외했습니다.",
      );
      return;
    }

    if (optionId === "0") {
      skipOption(
        product,
        optionId,
        optionText,
        index,
        '옵션 ID가 "0"이어서 번역 대상에서 제외했습니다.',
      );
      return;
    }

    if (!optionText) {
      skipOption(
        product,
        optionId,
        optionText,
        index,
        "옵션명이 비어 있어 번역 대상에서 제외했습니다.",
      );
      return;
    }

    const existingOption = product.options.get(optionId);

    if (existingOption && existingOption.ko !== optionText) {
      skipOption(
        product,
        optionId,
        optionText,
        index,
        `동일 optionId에 기존 옵션명(${existingOption.ko})과 ` +
          `다른 옵션명이 있어 제외했습니다.`,
      );
      return;
    }

    product.options.set(optionId, {
      id: optionId,
      ko: optionText,
    });
  }

  for (let index = 0; index < inventoryItems.length; index += 1) {
    const item = inventoryItems[index];
    const productId = normalizeText(item?.productId || item?.id);
    const normalizedName = normalizeText(
      item?.normalizedName ||
        item?.nameKo ||
        item?.productName,
    );

    const product = getOrCreateProduct(
      productId,
      normalizedName,
      normalizeDescription(item?.descriptionKo),
      localizedSpecSources(item?.specs),
      index,
    );

    /** 백엔드 상품 데이터의 중첩 options 배열을 처리한다. */
    if (Array.isArray(item?.options)) {
      for (const option of item.options) {
        const optionId = normalizeText(option?.id || option?.optionId);
        const optionText = normalizeText(
          option?.nameKo || option?.ko || option?.name || option?.optionText,
        );

        addOption(product, optionId, optionText, index);
      }

      continue;
    }

    /** 크롤링 결과의 옵션별 row를 처리한다. */
    const rawOptionId = normalizeText(item?.optionId);
    const rawOptionText = normalizeText(
      item?.optionText || item?.optionName || item?.name,
    );
    const hasOption =
      item?.hasOption === true ||
      (rawOptionId !== "" && rawOptionId !== "0" && rawOptionText !== "");

    if (hasOption) {
      addOption(product, rawOptionId, rawOptionText, index);
    }
  }

  if (skippedOptions.length > 0) {
    console.warn(
      `[옵션 건너뜀 합계] ${skippedOptions.length}개 옵션을 ` +
        "번역 대상에서 제외했습니다.",
    );
  }

  return {
    products: Array.from(productMap.values()).map((product) => ({
      id: product.id,
      nameKo: product.nameKo,
      descriptionKo: product.descriptionKo,
      specs: product.specs,
      options: Array.from(product.options.values()),
    })),
    skippedOptions,
  };
}

/** 통합 archive에서 번역에 필요한 상품 원문과 이전 번역을 읽는다. */
async function readArchive(sourceMall = "") {
  const archive = await readProductArchive();

  return archiveToTranslationItems(archive, sourceMall);
}

/**
 * 상세 수집에는 재고 row가 없을 수 있으므로 archive의 기존 옵션 원문을 보완한다.
 * 이렇게 해야 상세 수집에서도 기존 옵션의 누락된 일본어 번역만 추가할 수 있다.
 */
function mergeDetailProductsWithArchive(
  products,
  archive,
  collectionMode,
  expectedTranslationSources,
) {
  if (collectionMode !== "detail") {
    return products;
  }

  const archiveMap = new Map(
    archive.map((item) => [normalizeText(item?.id), item]),
  );

  return products.map((product) => {
    // 복구 행에는 원문을 읽은 시점의 전체 옵션이 이미 들어 있다.
    if (expectedTranslationSources?.has(product.id)) return product;
    const archiveItem = archiveMap.get(product.id);
    const optionMap = new Map(
      (product.options || []).map((option) => [option.id, option]),
    );

    for (const option of archiveItem?.options || []) {
      const optionId = normalizeText(option?.id);
      const optionText = normalizeText(option?.ko);

      if (!optionId || !optionText || optionMap.has(optionId)) {
        continue;
      }

      optionMap.set(optionId, {
        id: optionId,
        ko: optionText,
      });
    }

    return {
      ...product,
      nameKo:
        normalizeText(product.nameKo) ||
        normalizeText(archiveItem?.nameKo),
      descriptionKo: product.descriptionKo || normalizeDescription(archiveItem?.descriptionKo),
      options: Array.from(optionMap.values()),
    };
  });
}

/** 수집 방식별로 실제 필요한 번역 언어를 반환한다. */
function getTranslationRequirements(collectionMode) {
  if (collectionMode === "detail") {
    return {
      productJa: true,
      productEn: true,
      optionJa: true,
      optionEn: false,
    };
  }

  return {
    productJa: true,
    productEn: true,
    optionJa: true,
    optionEn: true,
  };
}

/** 보관된 상품 번역이 현재 한글 상품명과 일치하는지 확인한다. */
function hasValidProductTranslation(
  archiveItem,
  product,
  requirements,
) {
  if (
    !archiveItem ||
    normalizeText(archiveItem.nameKo) !== product.nameKo
  ) {
    return false;
  }

  if (
    requirements.productJa &&
    normalizeText(archiveItem.nameJa) === ""
  ) {
    return false;
  }

  if (
    requirements.productEn &&
    normalizeText(archiveItem.nameEn) === ""
  ) {
    return false;
  }

  return true;
}

/** 보관된 옵션 번역이 현재 옵션명과 일치하는지 확인한다. */
function hasValidOptionTranslation(
  archiveOption,
  option,
  requirements,
) {
  if (
    !archiveOption ||
    normalizeText(archiveOption.ko) !== option.ko
  ) {
    return false;
  }

  if (
    requirements.optionJa &&
    normalizeText(archiveOption.ja) === ""
  ) {
    return false;
  }

  if (
    requirements.optionEn &&
    normalizeText(archiveOption.en) === ""
  ) {
    return false;
  }

  return true;
}

function hasTranslationRule(rules, language, text) {
  return rules.some(rule => rule.targetLanguage === language && matchesTranslationRule(rule, text));
}

function createSpecTranslationTasks(specs, archivedSpecs, rules) {
  if (!specs.length || !rules.length) return [];
  const sourceKey = ({ labelKo, valueKo }) => JSON.stringify([labelKo, valueKo]);
  const cache = new Map(localizedSpecSources(archivedSpecs).map(spec => [sourceKey(spec), spec]));
  return specs.flatMap((spec, index) => {
    const { labelKo, valueKo } = spec;
    const archived = cache.get(sourceKey(spec));
    const needsTranslation = (language, text, field) =>
      (!archived?.[field] || archived[field] === spec[field]) && hasTranslationRule(rules, language, text);
    const translateLabelJa = needsTranslation("ja", labelKo, "labelJa");
    const translateValueJa = needsTranslation("ja", valueKo, "valueJa");
    const translateLabelEn = needsTranslation("en", labelKo, "labelEn");
    const translateValueEn = needsTranslation("en", valueKo, "valueEn");
    return translateLabelJa || translateValueJa || translateLabelEn || translateValueEn
      ? [{ index, labelKo, valueKo, translateLabelJa, translateValueJa, translateLabelEn, translateValueEn }]
      : [];
  });
}

/** 아카이브를 확인해 실제 API 번역이 필요한 항목만 생성한다. */
function createTranslationTasks(
  products,
  archive,
  requirements,
  rules,
) {
  const archiveMap = new Map(
    archive.map((item) => [normalizeText(item?.id), item]),
  );
  const tasks = [];

  for (const product of products) {
    const archiveItem = archiveMap.get(product.id);
    const sameProductName =
      archiveItem &&
      normalizeText(archiveItem.nameKo) === product.nameKo;
    const translateNameJa =
      requirements.productJa &&
      (!sameProductName || normalizeText(archiveItem?.nameJa) === "");
    const translateNameEn =
      requirements.productEn &&
      (!sameProductName || normalizeText(archiveItem?.nameEn) === "");
    const sameDescription = normalizeDescription(archiveItem?.descriptionKo) === product.descriptionKo;
    const translateDescriptionJa = Boolean(product.descriptionKo) && requirements.productJa &&
      (!sameDescription || !normalizeDescription(archiveItem?.descriptionJa));
    const translateDescriptionEn = Boolean(product.descriptionKo) && requirements.productEn &&
      (!sameDescription || !normalizeDescription(archiveItem?.descriptionEn));
    const archiveOptionMap = new Map(
      Array.isArray(archiveItem?.options)
        ? archiveItem.options.map((option) => [normalizeText(option?.id), option])
        : [],
    );
    const missingOptions = [];

    for (const option of product.options) {
      const archiveOption = archiveOptionMap.get(option.id);
      const sameOptionName =
        archiveOption &&
        normalizeText(archiveOption.ko) === option.ko;
      const translateJa =
        requirements.optionJa &&
        (!sameOptionName || normalizeText(archiveOption?.ja) === "");
      const translateEn =
        (!sameOptionName || normalizeText(archiveOption?.en) === "") &&
        (requirements.optionEn || hasTranslationRule(rules, "en", option.ko));

      if (!translateJa && !translateEn) {
        continue;
      }

      missingOptions.push({
        ...option,
        translateJa,
        translateEn,
      });
    }

    const specs = createSpecTranslationTasks(product.specs, archiveItem?.specs, rules);
    if (
      !translateNameJa &&
      !translateNameEn &&
      !translateDescriptionJa &&
      !translateDescriptionEn &&
      missingOptions.length < 1 &&
      specs.length < 1
    ) {
      continue;
    }

    tasks.push({
      key: product.id,
      nameKo:
        translateNameJa || translateNameEn
          ? product.nameKo
          : "",
      translateNameJa,
      translateNameEn,
      descriptionKo: translateDescriptionJa || translateDescriptionEn ? product.descriptionKo : "",
      translateDescriptionJa,
      translateDescriptionEn,
      options: missingOptions,
      specs,
    });
  }

  return tasks;
}

function readTranslatedSpecs(requested, output = [], productKey) {
  const byIndex = new Map(output.map(spec => [spec.index, spec]));
  if (output.length !== requested.length || byIndex.size !== requested.length) {
    throw new Error(`상품 ${productKey}의 스펙 응답 수가 요청과 일치하지 않습니다.`);
  }

  return requested.map(spec => {
    const outputRow = byIndex.get(spec.index);
    const translated = { labelKo: spec.labelKo, valueKo: spec.valueKo };
    for (const field of ["LabelJa", "ValueJa", "LabelEn", "ValueEn"]) {
      if (!spec[`translate${field}`]) continue;
      const key = field[0].toLowerCase() + field.slice(1);
      const value = normalizeDescription(outputRow?.[key]);
      if (!value) throw new Error(`상품 ${productKey}, 스펙 ${spec.index}의 ${key} 번역이 비어 있습니다.`);
      translated[key] = value;
    }
    return translated;
  });
}

/** 번역 배치 하나를 OpenAI에 요청한다. */
async function requestTranslationBatch(
  batch,
  batchNumber,
  { client, model, signal, rules },
) {
  const requestItems = batch.map((item) => ({
    key: item.key,
    nameKo: item.nameKo,
    translateNameJa: item.translateNameJa,
    translateNameEn: item.translateNameEn,
    descriptionKo: item.descriptionKo,
    translateDescriptionJa: item.translateDescriptionJa,
    translateDescriptionEn: item.translateDescriptionEn,
    options: item.options.map((option) => ({
      id: option.id,
      ko: option.ko,
      translateJa: option.translateJa,
      translateEn: option.translateEn,
    })),
    specs: item.specs,
    ...selectTranslationRules(rules, {
      ja: [
        item.translateNameJa && item.nameKo,
        item.translateDescriptionJa && item.descriptionKo,
        ...item.options.filter((option) => option.translateJa).map((option) => option.ko),
        ...item.specs.flatMap(spec => [spec.translateLabelJa && spec.labelKo, spec.translateValueJa && spec.valueKo]),
      ],
      en: [
        item.translateNameEn && item.nameKo,
        item.translateDescriptionEn && item.descriptionKo,
        ...item.options.filter((option) => option.translateEn).map((option) => option.ko),
        ...item.specs.flatMap(spec => [spec.translateLabelEn && spec.labelKo, spec.translateValueEn && spec.valueKo]),
      ],
    }),
  }));

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt += 1) {
    try {
      throwIfAborted(signal);

      const response = await client.responses.parse({
        model,
        store: false,
        input: [
          {
            role: "system",
            content: [
              "You are Luna, a Korean-to-Japanese and Korean-to-English ecommerce product translator.",
              "Each input item represents one product and all of its untranslated options.",
              "Translate nameKo into Japanese only when translateNameJa is true; otherwise return nameJa as an empty string.",
              "Translate nameKo into English only when translateNameEn is true; otherwise return nameEn as an empty string.",
              "Translate descriptionKo into Japanese or English only when the corresponding translateDescriptionJa or translateDescriptionEn flag is true. Return an empty string for other description languages and preserve paragraph breaks.",
              "For each option, translate ko into Japanese only when translateJa is true and into English only when translateEn is true.",
              "Return an empty string for every option language whose translate flag is false.",
              "For each supplied spec, translate labelKo and valueKo only for the corresponding translateLabelJa, translateValueJa, translateLabelEn, and translateValueEn flags. Return empty strings for the remaining spec fields and preserve the index exactly.",
              "Preserve key and every option id exactly.",
              "Preserve model numbers, dimensions, quantities, units, symbols, brand names, character names, and product codes.",
              "Do not omit, merge, reorder, summarize, or add products or options.",
              "Return exactly one output item for every input item and exactly one result for every supplied option and spec.",
              RULE_PROMPT_INSTRUCTIONS,
            ].join(" "),
          },
          {
            role: "user",
            content: JSON.stringify({
              items: requestItems,
            }),
          },
        ],
        text: {
          format: zodTextFormat(
            TranslationBatchResult,
            "grouped_product_translation_batch",
          ),
        },
      }, {
        signal,
      });

      const parsed = response.output_parsed;

      if (!parsed || !Array.isArray(parsed.items)) {
        throw new Error(`배치 ${batchNumber}의 번역 응답이 비어 있습니다.`);
      }

      if (parsed.items.length !== batch.length) {
        throw new Error(
          `배치 ${batchNumber} 응답 수가 일치하지 않습니다. ` +
          `요청 ${batch.length}개, 응답 ${parsed.items.length}개`,
        );
      }

      const resultByKey = new Map();

      for (const translatedItem of parsed.items) {
        if (resultByKey.has(translatedItem.key)) {
          throw new Error(
            `배치 ${batchNumber} 응답에 중복 key가 있습니다: ` +
            translatedItem.key,
          );
        }

        resultByKey.set(translatedItem.key, translatedItem);
      }

      return batch.map((item) => {
        const translatedItem = resultByKey.get(item.key);

        if (!translatedItem) {
          throw new Error(
            `배치 ${batchNumber} 응답에 key ${item.key}가 없습니다.`,
          );
        }

        const requestedOptionIds = new Set(
          item.options.map((option) => option.id),
        );
        const translatedOptionIds = new Set();

        for (const option of translatedItem.options) {
          if (translatedOptionIds.has(option.id)) {
            throw new Error(
              `배치 ${batchNumber}, 상품 ${item.key} 응답에 ` +
              `중복 option id가 있습니다: ${option.id}`,
            );
          }

          if (!requestedOptionIds.has(option.id)) {
            throw new Error(
              `배치 ${batchNumber}, 상품 ${item.key} 응답에 ` +
              `요청하지 않은 option id가 있습니다: ${option.id}`,
            );
          }

          translatedOptionIds.add(option.id);
        }

        if (translatedOptionIds.size !== requestedOptionIds.size) {
          throw new Error(
            `배치 ${batchNumber}, 상품 ${item.key}의 옵션 응답 수가 ` +
            `일치하지 않습니다. 요청 ${requestedOptionIds.size}개, ` +
            `응답 ${translatedOptionIds.size}개`,
          );
        }

        if (
          item.translateNameJa &&
          normalizeText(translatedItem.nameJa) === ""
        ) {
          throw new Error(
            `배치 ${batchNumber}, 상품 ${item.key}의 일본어 상품명이 비어 있습니다.`,
          );
        }

        if (
          item.translateNameEn &&
          normalizeText(translatedItem.nameEn) === ""
        ) {
          throw new Error(
            `배치 ${batchNumber}, 상품 ${item.key}의 영어 상품명이 비어 있습니다.`,
          );
        }

        if (item.translateDescriptionJa && !normalizeDescription(translatedItem.descriptionJa)) {
          throw new Error(`배치 ${batchNumber}, 상품 ${item.key}의 일본어 상품 설명이 비어 있습니다.`);
        }

        if (item.translateDescriptionEn && !normalizeDescription(translatedItem.descriptionEn)) {
          throw new Error(`배치 ${batchNumber}, 상품 ${item.key}의 영어 상품 설명이 비어 있습니다.`);
        }

        const requestOptionMap = new Map(
          item.options.map((option) => [option.id, option]),
        );

        for (const option of translatedItem.options) {
          const requestOption = requestOptionMap.get(option.id);

          if (
            requestOption?.translateJa &&
            normalizeText(option.ja) === ""
          ) {
            throw new Error(
              `배치 ${batchNumber}, 상품 ${item.key}, 옵션 ${option.id}의 ` +
                "일본어 번역이 비어 있습니다.",
            );
          }

          if (
            requestOption?.translateEn &&
            normalizeText(option.en) === ""
          ) {
            throw new Error(
              `배치 ${batchNumber}, 상품 ${item.key}, 옵션 ${option.id}의 ` +
                "영어 번역이 비어 있습니다.",
            );
          }
        }

        return {
          key: translatedItem.key,
          nameJa: item.translateNameJa ? translatedItem.nameJa : "",
          nameEn: item.translateNameEn ? translatedItem.nameEn : "",
          descriptionJa: item.translateDescriptionJa ? translatedItem.descriptionJa : "",
          descriptionEn: item.translateDescriptionEn ? translatedItem.descriptionEn : "",
          options: translatedItem.options.map(({ id, ja, en }) => {
            const { translateJa, translateEn } = requestOptionMap.get(id);
            return { id, ja: translateJa ? ja : "", en: translateEn ? en : "" };
          }),
          specs: readTranslatedSpecs(item.specs, translatedItem.specs, item.key),
        };
      });
    } catch (error) {
      const canRetry = attempt < MAX_RETRIES && isRetryableError(error);

      if (!canRetry) {
        throw new Error(
          `배치 ${batchNumber} 번역 실패: ${error?.message || error}`,
        );
      }

      const delayMs = 1000 * 2 ** (attempt - 1);

      console.warn(
        `[재시도] 배치 ${batchNumber}, ` +
        `${attempt}/${MAX_RETRIES}, ` +
        `${delayMs}ms 후 재시도`,
      );

      await sleep(delayMs);
    }
  }

  throw new Error(`배치 ${batchNumber} 번역에 실패했습니다.`);
}

/** 상품 단위 배치를 최대 10개씩 병렬 처리한다. */
async function translateAllTasks(tasks, { signal, openAi, client, rules } = {}) {
  throwIfAborted(signal);

  if (tasks.length < 1) {
    console.log("[번역 생략] 아카이브에 모든 번역이 존재합니다.");
    return [];
  }

  client ??= createOpenAIClient(openAi.apiKey);
  const model = openAi.model;

  const batchSize = tasks.some((task) => task.descriptionKo || task.specs.length) ? DESCRIPTION_BATCH_SIZE : BATCH_SIZE;
  const batches = chunk(tasks, batchSize);
  const waves = chunk(batches, PARALLEL_REQUESTS);
  const translatedItems = [];
  let completedProductCount = 0;

  console.log(`[시작] 신규 번역 상품 수: ${tasks.length}`);
  console.log(
    `[설정] 요청당 상품 ${batchSize}개, 동시 요청 ${PARALLEL_REQUESTS}개`,
  );

  for (let waveIndex = 0; waveIndex < waves.length; waveIndex += 1) {
    throwIfAborted(signal);
    const wave = waves[waveIndex];
    const waveStartBatchIndex = waveIndex * PARALLEL_REQUESTS;
    const waveProductCount = wave.reduce(
      (sum, batch) => sum + batch.length,
      0,
    );
    const waveOptionCount = wave.reduce(
      (sum, batch) =>
        sum + batch.reduce((count, item) => count + item.options.length, 0),
      0,
    );

    console.log(
      `[진행] ${waveIndex + 1}/${waves.length}차 병렬 요청 시작 ` +
      `(상품 ${waveProductCount}개, 옵션 ${waveOptionCount}개)`,
    );

    const waveResults = await Promise.all(
      wave.map((batch, localBatchIndex) => {
        const batchNumber = waveStartBatchIndex + localBatchIndex + 1;

        return requestTranslationBatch(batch, batchNumber, {
          client,
          model,
          signal,
          rules,
        });
      }),
    );

    for (const batchResult of waveResults) {
      translatedItems.push(...batchResult);
      completedProductCount += batchResult.length;
    }

    console.log(
      `[완료] ${completedProductCount}/${tasks.length}개 상품 번역 완료`,
    );
  }

  return translatedItems;
}

/** 신규 번역과 기존 아카이브를 합쳐 현재 입력 결과를 생성한다. */
function createCurrentResults(
  products,
  archive,
  translations,
  requirements,
) {
  const archiveMap = new Map(
    archive.map((item) => [normalizeText(item?.id), item]),
  );
  const translationMap = new Map(
    translations.map((item) => [normalizeText(item?.key), item]),
  );

  return products.map((product) => {
    const archiveItem = archiveMap.get(product.id);
    const translatedItem = translationMap.get(product.id);
    const sameProductName =
      archiveItem &&
      normalizeText(archiveItem.nameKo) === product.nameKo;
    const nameJa = normalizeText(translatedItem?.nameJa) ||
      (sameProductName ? normalizeText(archiveItem?.nameJa) : "");
    const nameEn = normalizeText(translatedItem?.nameEn) ||
      (sameProductName ? normalizeText(archiveItem?.nameEn) : "");
    const sameDescription = normalizeDescription(archiveItem?.descriptionKo) === product.descriptionKo;
    const descriptionFields = product.descriptionKo ? {
      descriptionKo: product.descriptionKo,
      descriptionJa: normalizeDescription(translatedItem?.descriptionJa) ||
        (sameDescription ? normalizeDescription(archiveItem?.descriptionJa) : ""),
      descriptionEn: normalizeDescription(translatedItem?.descriptionEn) ||
        (sameDescription ? normalizeDescription(archiveItem?.descriptionEn) : ""),
    } : {};

    if (requirements.productJa && !nameJa) {
      throw new Error(`상품 ${product.id}의 일본어 상품명 번역 결과가 비어 있습니다.`);
    }

    if (requirements.productEn && !nameEn) {
      throw new Error(`상품 ${product.id}의 영어 상품명 번역 결과가 비어 있습니다.`);
    }

    const archiveOptionMap = new Map(
      Array.isArray(archiveItem?.options)
        ? archiveItem.options.map((option) => [normalizeText(option?.id), option])
        : [],
    );
    const translatedOptionMap = new Map(
      Array.isArray(translatedItem?.options)
        ? translatedItem.options.map((option) => [normalizeText(option?.id), option])
        : [],
    );
    const options = product.options.map((option) => {
      const archiveOption = archiveOptionMap.get(option.id);
      const translatedOption = translatedOptionMap.get(option.id);
      const sameOptionName =
        archiveOption &&
        normalizeText(archiveOption.ko) === option.ko;
      const ja = normalizeText(translatedOption?.ja) ||
        (sameOptionName ? normalizeText(archiveOption?.ja) : "");
      const en = normalizeText(translatedOption?.en) ||
        (sameOptionName ? normalizeText(archiveOption?.en) : "");

      if (requirements.optionJa && !ja) {
        throw new Error(
          `상품 ${product.id}, 옵션 ${option.id}의 일본어 번역 결과가 비어 있습니다.`,
        );
      }

      if (requirements.optionEn && !en) {
        throw new Error(
          `상품 ${product.id}, 옵션 ${option.id}의 영어 번역 결과가 비어 있습니다.`,
        );
      }

      return {
        id: option.id,
        ko: option.ko,
        ja,
        en,
      };
    });

    return {
      id: product.id,
      nameKo: product.nameKo,
      nameJa,
      nameEn,
      ...descriptionFields,
      options,
      ...(translatedItem?.specs.length ? { specs: translatedItem.specs } : {}),
    };
  });
}

/** 기본 출력 JSON 경로를 생성한다. */
function createOutputPath(inputPath) {
  return path.join(path.dirname(inputPath), OUTPUT_FILE_NAME);
}

/** 번역 결과와 아카이브를 생성한다. */
async function translateResultDataInternal(
  json,
  {
    outputPath = "",
    signal,
    collectionMode = "general",
    sourceMall = "",
    openAi,
    client,
    expectedTranslationSources,
  } = {},
) {
  throwIfAborted(signal);

  const inventoryItems = getInventoryItems(json);
  const inputMalls = Array.from(new Set(inventoryItems.map((item) =>
    getProductSourceMall(item)).filter(Boolean)));
  sourceMall = normalizeText(sourceMall || (inputMalls.length === 1 ? inputMalls[0] : "")).toLowerCase();
  if (inputMalls.length > 1) throw new Error("번역 입력은 사이트별로 분리해야 합니다.");
  const {
    products: groupedProducts,
    skippedOptions,
  } = groupInventoryItems(inventoryItems);
  const rules = await listTranslationRules();
  const archive = await readArchive(sourceMall);
  const products = mergeDetailProductsWithArchive(
    groupedProducts,
    archive,
    collectionMode,
    expectedTranslationSources,
  );
  const requirements = getTranslationRequirements(collectionMode);
  const tasks = createTranslationTasks(
    products,
    archive,
    requirements,
    rules,
  );
  const translations = await translateAllTasks(tasks, {
    signal,
    openAi,
    client,
    rules,
  });
  const currentResults = createCurrentResults(
    products,
    archive,
    translations,
    requirements,
  );
  throwIfAborted(signal);

  const saveTranslations = () => updateProductArchive(
    currentResults.map(product => ({ ...product, sourceMall })),
    { source: "translation", expectedTranslationSources },
  );
  // 복구 번역은 잠금 안에서 원문이 일치한 상품만 실행 결과로 내보낸다.
  let archiveUpdate;
  let translatedItems = currentResults;
  if (expectedTranslationSources?.size) {
    archiveUpdate = await saveTranslations();
    const savedIds = new Set(archiveUpdate.currentProducts.map(product => product.id));
    translatedItems = currentResults.filter(product => savedIds.has(product.id));
  }
  if (outputPath) {
    await fs.writeFile(
      outputPath,
      `${JSON.stringify(translatedItems, null, 2)}\n`,
      "utf8",
    );
  }

  archiveUpdate ??= await saveTranslations();

  console.log(`[번역 모드] ${collectionMode}`);
  console.log(`[입력 상품 row] ${inventoryItems.length}개`);
  console.log(`[그룹 상품] ${products.length}개`);
  console.log(`[신규 번역 상품] ${tasks.length}개`);
  console.log(`[건너뛴 옵션] ${skippedOptions.length}개`);

  if (outputPath) {
    console.log(`[번역 결과 저장] ${outputPath}`);
  }

  console.log(`[아카이브 저장] ${archiveUpdate.archivePath}`);

  return {
    translatedItems,
    skippedOptions,
    taskCount: tasks.length,
    archivePath: archiveUpdate.archivePath,
    outputPath: outputPath || null,
  };
}

/** 동시 실행 시 archive.json이 덮어써지지 않게 순차 처리한다. */
function queueTranslationOperation(operation) {
  const queued = translationQueue.then(operation);
  translationQueue = queued.catch(() => undefined);
  return queued;
}

function translateResultData(json, options = {}) {
  const queuedOptions = { ...options, openAi: resolveOpenAiOptions(options.openAi) };
  return queueTranslationOperation(() => translateResultDataInternal(json, queuedOptions));
}

function batchProductTexts(products) {
  const batches = [];
  let batch = [];
  let size = 0;
  for (const product of products) {
    const productSize = JSON.stringify(product).length;
    if (batch.length && (batch.length >= DESCRIPTION_BATCH_SIZE || size + productSize > 12_000)) {
      batches.push(batch);
      batch = [];
      size = 0;
    }
    batch.push(product);
    size += productSize;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

function prepareProductTextRequest({ key, nameKo, descriptionKo, options = [], specs = [] }, rules, language) {
  nameKo = normalizeDescription(nameKo);
  descriptionKo = normalizeDescription(descriptionKo);
  options = options.map(option => ({ index: option.index, nameKo: normalizeDescription(option.nameKo) }))
    .filter(option => option.nameKo);
  specs = specs.map(spec => ({
    index: spec.index,
    labelKo: normalizeDescription(spec.labelKo),
    valueKo: normalizeDescription(spec.valueKo),
  })).filter(spec => spec.labelKo || spec.valueKo);
  return {
    key,
    nameKo,
    descriptionKo,
    ...(options.length ? { options } : {}),
    ...(specs.length ? { specs } : {}),
    ...selectTranslationRules(rules, {
      [language]: [nameKo, descriptionKo, ...options.map(option => option.nameKo),
        ...specs.flatMap(spec => [spec.labelKo, spec.valueKo])],
    }),
  };
}

function localizeTextFields(source, translated, fields, suffix) {
  const result = {};
  for (const field of fields) {
    const original = source[`${field}Ko`];
    const value = original ? normalizeDescription(translated[field]) : "";
    if (original && !value) return null;
    result[`${field}${suffix}`] = value;
  }
  return result;
}

function localizeTextRows(sources, translated, fields, suffix) {
  const byIndex = new Map(translated.map(row => [row.index, row]));
  if (byIndex.size !== sources.length || translated.length !== sources.length) return null;
  const rows = [];
  for (const source of sources) {
    const match = byIndex.get(source.index);
    if (!match) return null;
    const fieldsResult = localizeTextFields(source, match, fields, suffix);
    if (!fieldsResult) return null;
    rows.push({ index: source.index, ...fieldsResult });
  }
  return rows;
}

/** 보관된 상품명·설명·옵션명·스펙을 지정한 언어로 다시 번역한다. */
async function retranslateProductTexts(products, { targetLanguage, openAi, signal, rules, client } = {}) {
  throwIfAborted(signal);
  if (typeof targetLanguage !== "string" || !Object.hasOwn(TRANSLATION_LANGUAGES, targetLanguage)) {
    throw new Error("번역 대상 언어를 선택하세요.");
  }
  if (!products.length) return [];

  const { apiKey, model } = resolveOpenAiOptions(openAi);
  client ??= createOpenAIClient(apiKey, { timeout: 60_000 });
  rules ??= await listTranslationRules();
  const requestItems = products.map(product => prepareProductTextRequest(product, rules, targetLanguage));
  const language = TRANSLATION_LANGUAGES[targetLanguage];
  const suffix = targetLanguage === "ja" ? "Ja" : "En";
  const translatedItems = [];
  let completedRequests = 0;
  let requestError;

  const waves = chunk(batchProductTexts(requestItems), PARALLEL_REQUESTS);
  for (const wave of waves) {
    throwIfAborted(signal);
    const settled = await Promise.allSettled(wave.map(async (items) => {
      const response = await client.responses.parse({
        model,
        store: false,
        input: [
          {
            role: "system",
            content: [
              `Translate Korean ecommerce product names, descriptions, option names, and specification labels and values into ${language}.`,
              "Translate nameKo into name and descriptionKo into description, preserving paragraph breaks.",
              "Translate each option nameKo into name. Translate each spec labelKo into label and valueKo into value.",
              "Return one option and spec result for every corresponding input row, retaining its index exactly. Return an empty array when no rows are supplied.",
              "Return empty strings for empty source fields. Preserve brands, model numbers, dimensions, units, and quantities.",
              "Return one result for each input item and preserve its key exactly.",
              RULE_PROMPT_INSTRUCTIONS,
            ].join(" "),
          },
          { role: "user", content: JSON.stringify({ items }) },
        ],
        text: { format: zodTextFormat(ProductTextBatchResult, "product_text_retranslation_batch") },
      }, { signal });
      const parsed = ProductTextBatchResult.safeParse(response?.output_parsed);
      if (!parsed.success) throw new Error("재번역 응답 형식이 올바르지 않습니다.");
      const byKey = new Map();
      for (const item of parsed.data.items) {
        byKey.set(item.key, byKey.has(item.key) ? null : item);
      }
      return items.flatMap(input => {
        const item = byKey.get(input.key);
        if (!item) return [];
        const result = localizeTextFields(input, item, ["name", "description"], suffix);
        const options = localizeTextRows(input.options || [], item.options, ["name"], suffix);
        const specs = localizeTextRows(input.specs || [], item.specs, ["label", "value"], suffix);
        if (!result || !options || !specs) return [];
        return [{
          key: input.key,
          ...result,
          ...(options.length ? { options } : {}),
          ...(specs.length ? { specs } : {}),
        }];
      });
    }));

    for (const result of settled) {
      if (result.status === "fulfilled") {
        completedRequests += 1;
        translatedItems.push(...result.value);
      } else {
        requestError ??= result.reason;
      }
    }
  }
  throwIfAborted(signal);
  if (!completedRequests) {
    const status = Number.isInteger(requestError?.status) ? ` (HTTP ${requestError.status})` : "";
    throw new Error(`OpenAI 상품 재번역 요청에 실패했습니다.${status}`);
  }
  return translatedItems;
}

/** 명령행에서 JSON 파일을 번역한다. */
async function main() {
  const inputArgument = process.argv[2];

  if (!inputArgument) {
    throw new Error('사용법: node translate/translate.js "입력.json"');
  }

  const inputPath = path.resolve(inputArgument);
  const outputPath = createOutputPath(inputPath);
  const rawText = await fs.readFile(inputPath, "utf8");
  const json = JSON.parse(rawText.replace(/^\uFEFF/, ""));

  await translateResultData(json, {
    outputPath,
  });
}

if (require.main === module) {
  main().catch((error) => {
    console.error("[번역 실패]");
    console.error(error?.message || error);
    process.exitCode = 1;
  });
}

module.exports = {
  translateResultData,
  queueTranslationOperation,
  retranslateProductTexts,
};
