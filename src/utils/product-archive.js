// src/utils/product-archive.js
// 목적: 버전별 상품 아카이브를 읽고 이관·병합·저장하며 전송 및 번역용 목록으로 변환한다.

const fs = require("node:fs/promises");
const path = require("node:path");
const { ARCHIVE_DIRECTORY, ARCHIVE_VERSION, ARCHIVE_PATH, COLLECTION_ARCHIVE_PATHS,
  collectionArchivePaths, ensureArchiveLayout, previousArchiveFiles } = require("./archive-layout");
const { writeJsonAtomically } = require("./detail-checkpoint");
const { createArchiveLock } = require("./archive-lock");
const { normalizeStockStatus } = require("./inventory");
const { normalizeWhitespace: normalizeText } = require("./common");
const {
  convertWonToYen,
} = require("../../translate/convert");
const { matchesTranslationRule } = require("../../translate/rules");

const LEGACY_ARCHIVE_PATH = path.resolve(
  __dirname,
  "../../translate/archive.json",
);
const runWithArchiveLock = createArchiveLock(ARCHIVE_DIRECTORY);
let lookupSnapshot;
let previousCollectionsReady = false;

const { createProduct, PRODUCT_FIELDS, getProductSourceMall, getProductArchiveKey, normalizeProductTimestamp, normalizeProductCategory, normalizeCategoryId, normalizeProductSpecial, applyProductSkus } = require("./product-schema");

const OPTION_FIELDS = [
  "id",
  "sku",
  "barcode",
  "name",
  "nameKo",
  "nameJa",
  "nameEn",
  "additionalPrice",
  "stockQuantity",
  "status",
];

const GENERAL_FIELDS = new Set([
  "type",
  "nameKo",
  "nameJa",
  "nameEn",
  "originalPrice",
  "wholesalePrice",
  "saleStatus",
  "stockQuantity",
  "lowStockThreshold",
  "stockStatus",
]);

const DETAIL_FIELDS = new Set([
  "barcode",
  "nameKo",
  "nameJa",
  "nameEn",
  "category",
  "categoryId",
  "special",
  "subcategoryId",
  "brandId",
  "originalPrice",
  "wholesalePrice",
  "salePrice",
  "discountRate",
  "currency",
  "imageUrls",
  "descriptionImageUrls",
  "thumbnailUrl",
  "descriptionKo",
  "descriptionJa",
  "descriptionEn",
  "specs",
]);

const TRANSLATION_FIELDS = new Set([
  "nameKo",
  "nameJa",
  "nameEn",
  "descriptionKo",
  "descriptionJa",
  "descriptionEn",
]);

const IMAGE_FIELDS = new Set(["thumbnailUrl", "imageUrls", "descriptionImageUrls"]);

/** JSON에 저장 가능한 값으로 깊은 복사한다. */
function cloneJson(value) {
  if (value === undefined) {
    return undefined;
  }

  return JSON.parse(JSON.stringify(value));
}

/** 두 JSON 값을 비교한다. */
function isSameJson(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** 빈 문자열이 아닌 값인지 확인한다. */
function hasText(value) {
  return normalizeText(value) !== "";
}

function trimTranslationText(value) {
  return typeof value === "string" ? value.trim() : "";
}

const SPEC_TRANSLATION_FIELDS = ["labelJa", "valueJa", "labelEn", "valueEn"];

function localizedSpecSource(spec) {
  return { labelKo: trimTranslationText(spec?.labelKo), valueKo: trimTranslationText(spec?.valueKo) };
}

function preserveObservedSpecTranslations(observed, existing) {
  if (!Array.isArray(observed) || !Array.isArray(existing)) return observed;
  const specKey = ({ labelKo, valueKo }) => labelKo ? `label:${labelKo}` : valueKo ? `value:${valueKo}` : "";
  const previousBySource = new Map(existing.map(spec => [specKey(localizedSpecSource(spec)), spec])
    .filter(([key]) => key));
  if (!previousBySource.size) return observed;

  return observed.map(spec => {
    const source = localizedSpecSource(spec);
    const previous = previousBySource.get(specKey(source));
    if (!previous) return spec;
    const result = { ...spec };
    const sameValue = localizedSpecSource(previous).valueKo === source.valueKo;
    for (const field of SPEC_TRANSLATION_FIELDS) {
      if (field.startsWith("value") && !sameValue) continue;
      if (trimTranslationText(previous[field])) result[field] = previous[field];
    }
    return result;
  });
}

function mergeSpecTranslations(existing, translated) {
  const specs = Array.isArray(existing) ? [...existing] : [];
  for (const spec of translated) {
    const source = localizedSpecSource(spec);
    if (!source.labelKo && !source.valueKo) continue;
    const fields = Object.fromEntries(SPEC_TRANSLATION_FIELDS.map(field => [field, trimTranslationText(spec[field])])
      .filter(([, value]) => value));
    if (!Object.keys(fields).length) continue;

    const index = specs.findIndex(row => isSameJson(localizedSpecSource(row), source));
    if (index >= 0) {
      specs[index] = { ...specs[index], ...fields };
    } else if (!source.labelKo || !specs.some(row => localizedSpecSource(row).labelKo === source.labelKo)) {
      specs.push({ ...spec, ...fields });
    }
  }
  return specs;
}

/** 비어 있지 않은 배열인지 확인한다. */
function hasArrayItems(value) {
  return Array.isArray(value) && value.length > 0;
}

/** 기존 값을 지우지 않아야 하는 빈 값, null, 숫자 0을 걸러낸다. */
function hasMeaningfulArchiveValue(value) {
  if (value === undefined || value === null) return false;

  if (typeof value === "number") {
    return Number.isFinite(value) && value !== 0;
  }

  if (typeof value === "string") {
    const normalized = normalizeText(value);

    if (!normalized) return false;
    if (/^[+-]?0+(?:\.0+)?$/.test(normalized)) return false;

    return true;
  }

  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "boolean") return value;
  if (typeof value === "object") return Object.keys(value).length > 0;

  return true;
}

/** 숫자 필드가 실제로 갱신 가능한 값인지 확인한다. */
function hasFiniteArchiveNumber(value, { allowZero = false } = {}) {
  if (value === undefined || value === null || value === "") return false;

  const normalized = Number(value);

  return Number.isFinite(normalized) &&
    (allowZero ? normalized >= 0 : normalized > 0);
}

/** 중복과 빈 값을 제거한 문자열 배열을 생성한다. */
function uniqueTextArray(value) {
  const values = Array.isArray(value) ? value : [value];

  return Array.from(
    new Set(
      values
        .flat(Infinity)
        .map((item) => normalizeText(item))
        .filter(Boolean),
    ),
  );
}

/** 실제 상품 이미지가 아닌 /thumb/ 중복 URL인지 확인한다. */
function isThumbnailImageUrl(value) {
  return /\/thumb\//i.test(normalizeText(value));
}

/**
 * 메인 이미지와 상세 이미지만 보관한다.
 * 썸네일 URL은 thumbnailUrl 필드에서 별도로 관리한다.
 */
function normalizeImageUrls(value) {
  return uniqueTextArray(value).filter(
    (url) => !isThumbnailImageUrl(url),
  );
}

/** 새 상품의 전체 백엔드 구조를 생성한다. */
function createEmptyProduct(productId) {
  return { ...createProduct(productId), options: {} };
}

/** 새 옵션의 전체 구조를 생성한다. */
function createEmptyOption(optionId) {
  return {
    id: optionId,
    sku: "",
    barcode: null,
    name: "",
    nameKo: "",
    nameJa: "",
    nameEn: "",
    additionalPrice: 0,
    stockQuantity: null,
    status: "",
  };
}

/** 옵션의 여러 입력 필드명을 전체 옵션 구조로 정규화한다. */
function normalizeIncomingOption(option = {}) {
  const id = normalizeText(option?.id || option?.optionId);
  const nameKo = normalizeText(
    option?.nameKo || option?.ko || option?.optionText,
  );
  const nameJa = normalizeText(
    option?.nameJa || option?.ja,
  );
  const nameEn = normalizeText(
    option?.nameEn || option?.en,
  );
  const name = normalizeText(option?.name) || nameJa;

  return {
    ...createEmptyOption(id),
    ...cloneJson(option),
    id,
    name,
    nameKo,
    nameJa,
    nameEn,
  };
}

/** 옵션 배열 또는 옵션 key 객체를 optionId key 객체로 변환한다. */
function normalizeOptions(options) {
  const result = Object.create(null);
  const sourceOptions = Array.isArray(options)
    ? options
    : options && typeof options === "object"
      ? Object.values(options)
      : [];

  for (let index = 0; index < sourceOptions.length; index += 1) {
    const normalizedOption = normalizeIncomingOption(
      sourceOptions[index],
    );

    /**
     * optionId가 없는 잘못된 데이터도 버리지 않는다.
     * 내부 병합 key만 임시로 만들고 실제 id 값은 빈 문자열로 보존한다.
     */
    const optionKey = normalizedOption.id ||
      `__missing_option_${index + 1}`;

    result[optionKey] = normalizedOption;
  }

  return result;
}

/** 상품 배열 원소를 archive 내부 전체 상품 구조로 정규화한다. */
function normalizeIncomingProduct(product = {}) {
  const id = normalizeText(product?.id || product?.productId);

  if (!id) {
    return null;
  }

  const normalized = createEmptyProduct(id);

  for (const field of PRODUCT_FIELDS) {
    if (field === "options" || field === "id") {
      continue;
    }

    if (Object.hasOwn(product, field)) {
      normalized[field] = cloneJson(product[field]);
    }
  }

  normalized.id = id;
  normalized.sourceMall = getProductSourceMall(product);
  normalized.category = normalizeProductCategory(product.category);
  normalized.categoryId = normalizeCategoryId(product.categoryId);
  normalized.special = normalizeProductSpecial(product.special);
  // 구버전 환산 시각을 이전한다. 제거된 필드는 PRODUCT_FIELDS에 없어 출력되지 않는다.
  normalized.createdAt = normalizeProductTimestamp(product.createdAt)
    || normalizeProductTimestamp(product.convertTime);
  normalized.updatedAt = normalizeProductTimestamp(product.updatedAt);
  normalized.slug = "";
  normalized.options = normalizeOptions(product?.options);
  normalized.imageUrls = normalizeImageUrls(normalized.imageUrls);
  normalized.descriptionImageUrls = normalizeImageUrls(normalized.descriptionImageUrls);

  return applyProductSkus(normalized);
}

/** 이전 products wrapper를 쇼핑몰별 그룹과 구분한다. */
function isLegacyArchiveWrapper(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.hasOwn(value, "products") && value.products !== null &&
    typeof value.products === "object" &&
    Object.keys(value).every((key) => ["products", "version", "updatedAt"].includes(key));
}

/** 최상위에 쇼핑몰별 배열이 있는 저장 형식인지 확인한다. */
function isGroupedArchive(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    !isLegacyArchiveWrapper(value) &&
    Object.values(value).some(Array.isArray);
}

/** 구형·쇼핑몰별 JSON을 내부 쇼핑몰+상품 ID 문서 구조로 변환한다. */
function normalizeArchiveDocument(value) {
  if (isLegacyArchiveWrapper(value)) value = value.products;
  const products = Object.create(null);
  const mallNames = new Set(["cheonyu", "ccdome"]);
  const grouped = isGroupedArchive(value);
  let sourceProducts = [];

  if (Array.isArray(value)) {
    sourceProducts = value;
  } else if (grouped) {
    for (const [key, items] of Object.entries(value)) {
      const mall = normalizeText(key).toLowerCase();
      if (!mall || !Array.isArray(items)) {
        throw new Error(`쇼핑몰별 아카이브 형식이 올바르지 않습니다: ${key}`);
      }
      mallNames.add(mall);
      for (const item of items) {
        if (!item || typeof item !== "object" || Array.isArray(item) ||
            !normalizeText(item.id || item.productId)) {
          throw new Error(`상품 ID가 없는 아카이브 항목입니다: ${mall}`);
        }
        const explicitMall = normalizeText(item.sourceMall).toLowerCase();
        if (explicitMall && explicitMall !== mall) {
          throw new Error(`아카이브 쇼핑몰과 sourceMall이 다릅니다: ${mall}/${item.id || item.productId}`);
        }
        sourceProducts.push({ ...item, sourceMall: mall });
      }
    }
  } else if (value && typeof value === "object") {
    const rawProducts =
      value.products && typeof value.products === "object"
        ? value.products
        : value;

    sourceProducts = Object.entries(rawProducts)
      .filter(([key]) => !["version", "updatedAt"].includes(key))
      .map(([key, item]) => ({
        ...item,
        id: item?.id || key,
      }));
  }

  for (const item of sourceProducts) {
    const normalized = normalizeIncomingProduct(item);

    if (!normalized) {
      continue;
    }

    const productKey = getProductArchiveKey(normalized);
    if (grouped && Object.hasOwn(products, productKey)) {
      throw new Error(`아카이브에 중복 상품이 있습니다: ${productKey}`);
    }
    products[productKey] = normalized;
  }

  return { products, mallNames: [...mallNames] };
}


/** 파일 존재 여부만 확인한다. */
async function archiveFileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

async function readArchiveJson(filePath) {
  const text = await fs.readFile(filePath, "utf8");
  return JSON.parse(text.replace(/^\uFEFF/, "").trim() || "[]");
}

/** 현재 릴리즈 archive가 없으면 직전 archive를 현재 스키마로 이전한다. */
async function ensureVersionArchiveUnlocked() {
  await ensureArchiveLayout();
  if (!previousCollectionsReady) {
    for (const file of await previousArchiveFiles(ARCHIVE_PATH)) await ensureCollectionArchivesUnlocked(file);
    previousCollectionsReady = true;
  }
  if (await archiveFileExists(ARCHIVE_PATH)) return;

  const [previous] = await previousArchiveFiles(ARCHIVE_PATH);
  const migrationSource = previous || (await archiveFileExists(LEGACY_ARCHIVE_PATH) ? LEGACY_ARCHIVE_PATH : null);
  const value = migrationSource ? await readArchiveJson(migrationSource) : { cheonyu: [], ccdome: [] };
  await writeJsonAtomically(ARCHIVE_PATH, value);

  console.log(
    `[ARCHIVE] v${ARCHIVE_VERSION} 초기화 완료`,
    migrationSource
      ? { migratedFrom: migrationSource, archivePath: ARCHIVE_PATH }
      : { archivePath: ARCHIVE_PATH },
  );
}

async function readArchiveGroupsUnlocked() {
  await ensureVersionArchiveUnlocked();
  await ensureCollectionArchivesUnlocked();
  return readArchiveJson(ARCHIVE_PATH);
}

async function readArchiveUnlocked() {
  const value = await readArchiveGroupsUnlocked();
  const archive = normalizeArchiveDocument(value);
  archive.needsGroupedMigration = !isGroupedArchive(value);
  return archive;
}

function readProductArchiveGroups() {
  return runWithArchiveLock(readArchiveGroupsUnlocked);
}

async function saveCollectionArchives(grouped, malls, paths) {
  for (const mall of malls) {
    await writeJsonAtomically(paths[mall], grouped[mall] || []);
  }
}

// 통합 파일이 기준이다. 저장이 중단되었거나 이전 버전에서 처음 실행하면 같은 내용으로 복구한다.
async function ensureCollectionArchivesUnlocked(archivePath = ARCHIVE_PATH) {
  const collectionSyncMarker = `${archivePath}.sync`;
  const paths = collectionArchivePaths(path.dirname(archivePath));
  const interrupted = await archiveFileExists(collectionSyncMarker);
  const sourceStat = await fs.stat(archivePath);
  const malls = [];
  for (const [mall, file] of Object.entries(paths)) {
    const stat = await fs.stat(file).catch(error => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (interrupted || !stat || stat.mtimeMs < sourceStat.mtimeMs) malls.push(mall);
  }
  if (!malls.length) return;
  const value = await readArchiveJson(archivePath);
  const normalized = normalizeArchiveDocument(value);
  if (!isGroupedArchive(value) || !Object.keys(value).every(name => name === normalizeText(name).toLowerCase())) {
    normalized.needsGroupedMigration = true;
    await writeArchiveUnlocked(normalized, archivePath);
    return;
  }
  await saveCollectionArchives(value, malls, paths);
  if (interrupted) await fs.unlink(collectionSyncMarker);
}

function initializeProductArchives() {
  return runWithArchiveLock(async () => {
    await ensureVersionArchiveUnlocked();
    await ensureCollectionArchivesUnlocked();
  });
}

/** 변경 통계를 생성한다. */
function createStats(source) {
  return {
    source,
    newProductCount: 0,
    updatedProductCount: 0,
    unchangedProductCount: 0,
    newOptionCount: 0,
    updatedOptionCount: 0,
    skippedOptionCount: 0,
    changedFieldCount: 0,
    changedProductIds: [],
    hiddenProductCount: 0,
    missingProductCount: 0,
  };
}

/** 전체 일반 수집이 확인한 시작 시점 후보와 실제 관측 ID만 숨김 판정에 사용한다. */
function normalizeMissingProductScan(value) {
  if (value === null || value === undefined) return null;
  const sourceMall = typeof value.sourceMall === "string"
    ? normalizeText(value.sourceMall).toLowerCase()
    : "";
  if (!sourceMall || !value.startedAt || normalizeProductTimestamp(value.startedAt) !== value.startedAt ||
      ![value.observedProductIds, value.candidateProductIds].every(
    (ids) => Array.isArray(ids) && ids.every((id) => typeof id === "string" && hasText(id)),
  )) {
    throw new TypeError("Invalid missingProductScan: sourceMall, startedAt and product ID arrays are required");
  }
  return {
    sourceMall,
    startedAt: value.startedAt,
    observedProductIds: new Set(value.observedProductIds.map(normalizeText)),
    candidateProductIds: new Set(value.candidateProductIds.map(normalizeText)),
  };
}

/** 미관측 기존 상품의 판매 상태만 바꾸고 전송 재시도를 위해 이미 숨긴 상품도 반환한다. */
function markMissingProductsHidden(archive, scan, currentProductIds, stats, collectedAt) {
  if (!scan) return;
  const currentKeys = new Set(currentProductIds);
  for (const id of scan.candidateProductIds) {
    const productKey = getProductArchiveKey({ id, sourceMall: scan.sourceMall });
    const product = archive.products[productKey];
    if (!product || getProductSourceMall(product) !== scan.sourceMall ||
        scan.observedProductIds.has(id) || currentKeys.has(productKey)) {
      continue;
    }
    // 같은 몰의 다른 실행이 이후에 확인한 상품은 이 실행의 누락으로 덮지 않는다.
    if ([product.createdAt, product.updatedAt].some((timestamp) => timestamp && timestamp > scan.startedAt)) {
      continue;
    }

    stats.missingProductCount += 1;
    if (setChangedField(product, "saleStatus", "HIDDEN", stats)) {
      setChangedField(product, product.createdAt ? "updatedAt" : "createdAt", collectedAt, stats);
      stats.hiddenProductCount += 1;
      stats.updatedProductCount += 1;
      stats.changedProductIds.push(id);
    } else {
      stats.unchangedProductCount += 1;
    }
    currentProductIds.push(productKey);
    currentKeys.add(productKey);
  }
}

/** 필드 하나를 값이 실제로 달라졌을 때만 갱신한다. */
function setChangedField(target, key, value, stats) {
  const nextValue = cloneJson(value);

  if (isSameJson(target[key], nextValue)) {
    return false;
  }

  target[key] = nextValue;
  stats.changedFieldCount += 1;

  return true;
}

/** 수집 출처가 해당 상품 필드를 갱신할 수 있는지 확인한다. */
function canUpdateProductField(source, field, value) {
  if (source === "inventory") {
    return ["type", "stockQuantity", "stockStatus", "saleStatus"].includes(field) && value !== undefined;
  }
  if (source === "translation") {
    return TRANSLATION_FIELDS.has(field) &&
      hasMeaningfulArchiveValue(value);
  }

  if (source === "general") {
    if (!GENERAL_FIELDS.has(field)) return false;

    /** 재고 수량은 0과 null도 최신 재고 상태이므로 그대로 반영한다. */
    if (field === "stockQuantity") return value !== undefined;

    if (field === "lowStockThreshold") {
      return hasFiniteArchiveNumber(value, { allowZero: true });
    }

    /** 잘못 읽은 0/null 가격으로 기존의 정상 가격을 지우지 않는다. */
    if (["originalPrice", "wholesalePrice"].includes(field)) {
      return hasFiniteArchiveNumber(value);
    }

    return hasMeaningfulArchiveValue(value);
  }

  if (source === "detail") {
    if (!DETAIL_FIELDS.has(field)) {
      return false;
    }

    if (["imageUrls", "descriptionImageUrls", "specs"].includes(field)) {
      return hasArrayItems(value);
    }

    // 경로 전체가 미관측이면 기존 카테고리를 보존한다.
    if (field === "category") {
      return Object.values(normalizeProductCategory(value)).some(hasText);
    }

    if (field === "categoryId") return normalizeCategoryId(value) !== null;
    if (field === "special") return value === null || typeof value === "string";

    if (["originalPrice", "wholesalePrice", "salePrice"].includes(field)) {
      return hasFiniteArchiveNumber(value);
    }

    if (field === "discountRate") {
      return hasFiniteArchiveNumber(value, { allowZero: true });
    }

    return hasMeaningfulArchiveValue(value);
  }

  return false;
}

/** 번역 결과의 빈 값이 기존 상품명이나 설명을 지우지 않도록 병합한다. */
function mergeTranslationProductFields(
  result,
  incoming,
  stats,
) {
  let changed = false;
  const incomingNameKo = normalizeText(incoming.nameKo);
  const nameChanged =
    incomingNameKo &&
    normalizeText(result.nameKo) !== incomingNameKo;

  if (nameChanged) {
    changed = setChangedField(
      result,
      "nameKo",
      incomingNameKo,
      stats,
    ) || changed;

  }

  for (const field of ["nameJa", "nameEn"]) {
    const value = normalizeText(incoming[field]);

    if (!value) {
      continue;
    }

    changed = setChangedField(
      result,
      field,
      value,
      stats,
    ) || changed;
  }

  for (const field of ["descriptionKo", "descriptionJa", "descriptionEn"]) {
    const value = trimTranslationText(incoming[field]);
    if (value) changed = setChangedField(result, field, value, stats) || changed;
  }
  if (Array.isArray(incoming.specs) && incoming.specs.length) {
    changed = setChangedField(result, "specs", mergeSpecTranslations(result.specs, incoming.specs), stats) || changed;
  }

  return changed;
}

/** 옵션 하나를 optionId 기준으로 병합한다. */
function mergeOption(existingOption, incomingOption, stats, source, includeDetailOptionStock) {
  const incoming = normalizeIncomingOption(incomingOption);
  const isNew = !existingOption;
  const result = existingOption
    ? cloneJson(existingOption)
    : createEmptyOption(incoming.id);
  let changed = false;

  if (source === "translation") {
    const incomingNameKo = normalizeText(incoming.nameKo);
    const nameChanged =
      incomingNameKo &&
      normalizeText(result.nameKo) !== incomingNameKo;

    if (nameChanged) {
      changed = setChangedField(
        result,
        "nameKo",
        incomingNameKo,
        stats,
      ) || changed;
    }

    for (const field of ["nameJa", "nameEn"]) {
      const value = normalizeText(incoming[field]);

      if (!value) continue;

      changed = setChangedField(
        result,
        field,
        value,
        stats,
      ) || changed;
    }

    if (hasMeaningfulArchiveValue(incoming.nameJa)) {
      changed = setChangedField(
        result,
        "name",
        normalizeText(incoming.nameJa),
        stats,
      ) || changed;
    }
  } else {
    const hasDetailOptionStock = source === "detail" && includeDetailOptionStock &&
      /^\d+$/.test(incoming.id) && /[1-9]/.test(incoming.id) &&
      Number.isSafeInteger(incoming.stockQuantity) && incoming.stockQuantity >= 0;
    const allowedFields = source === "inventory" ? ["stockQuantity", "status"] : source === "general"
      ? [
        "barcode",
        "name",
        "nameKo",
        "nameJa",
        "nameEn",
        "additionalPrice",
        "stockQuantity",
        "status",
      ]
      : [
        "name",
        "nameKo",
        "nameJa",
        "nameEn",
        "additionalPrice",
        "barcode",
        ...(hasDetailOptionStock ? ["stockQuantity", "status"] : []),
      ];

    for (const field of allowedFields) {
      const value = incoming[field];

      if (
        ["name", "nameKo", "nameJa", "nameEn", "status", "barcode"]
          .includes(field) &&
        !hasMeaningfulArchiveValue(value)
      ) {
        continue;
      }

      if (
        field === "additionalPrice" &&
        (
          !hasFiniteArchiveNumber(value, { allowZero: true }) ||
          (
            source === "general" &&
            incomingOption?.additionalPriceObserved !== true
          )
        )
      ) {
        continue;
      }

      if (
        field === "stockQuantity" &&
        value === undefined
      ) {
        continue;
      }

      changed = setChangedField(
        result,
        field,
        value,
        stats,
      ) || changed;
    }
  }

  result.id = incoming.id;

  if (isNew) {
    stats.newOptionCount += 1;
  } else if (changed) {
    stats.updatedOptionCount += 1;
  }

  return {
    option: result,
    changed: isNew || changed,
  };
}

/** 상품 하나를 productId 기준으로 병합한다. */
function mergeProduct(
  existingProduct,
  incomingProduct,
  stats,
  source,
  conversion,
  collectedAt,
  includeDetailOptionStock,
) {
  const inventoryObserved = incomingProduct?.inventoryObserved === true;
  const specialObserved = incomingProduct?.specialObserved === true;
  const inventoryUnavailable =
    incomingProduct?.inventoryUnavailable === true;
  const verifiedImageFields = source === "detail" && incomingProduct?.verifiedImageFields;
  const incoming = normalizeIncomingProduct(incomingProduct);

  if (!incoming) {
    return {
      product: existingProduct,
      changed: false,
    };
  }

  const incomingOptions = normalizeOptions(incoming.options);
  const detailSingle = source === "detail" && incoming.sourceMall === "cheonyu" &&
    incomingProduct?.optionTypeObserved === true && incoming.type === "SINGLE" &&
    Object.keys(incomingOptions).length === 0;
  const detailSingleStockObserved = detailSingle && includeDetailOptionStock && inventoryObserved &&
    incomingProduct?.matchedDefaultOptionStock === true &&
    Number.isSafeInteger(incoming.stockQuantity) && incoming.stockQuantity >= 0;
  const detailSingleObserved = detailSingle &&
    (detailSingleStockObserved || hasFiniteArchiveNumber(incoming.originalPrice));

  const isNew = !existingProduct;
  const result = existingProduct
    ? cloneJson(existingProduct)
    : createEmptyProduct(incoming.id);
  let changed = false;

  if (source === "translation") {
    changed = mergeTranslationProductFields(
      result,
      incoming,
      stats,
    ) || changed;
  } else {
    // 경로가 바뀌었는데 새 번호를 못 읽었다면 이전 경로의 번호를 연결하지 않는다.
    if (source === "detail" && incoming.categoryId === null &&
        Object.values(incoming.category).some(hasText) &&
        !isSameJson(result.category, incoming.category)) {
      changed = setChangedField(result, "categoryId", null, stats) || changed;
    }

    for (const field of PRODUCT_FIELDS) {
      if (["id", "options"].includes(field)) {
        continue;
      }

      if (field === "special" && (!specialObserved || incoming.sourceMall !== "cheonyu")) {
        continue;
      }

      // 목록에 재등장한 HIDDEN 상품은 판매 상태만 복원하고 미관측 재고는 보존한다.
      if (
        ["general", "inventory"].includes(source) &&
        !inventoryObserved &&
        !inventoryUnavailable &&
        ["type", "stockQuantity", "stockStatus", "saleStatus"].includes(field) &&
        !(field === "saleStatus" && result.saleStatus === "HIDDEN" &&
          incomingProduct?.listingObserved === true)
      ) {
        continue;
      }

      const verifiedSingleStockField = detailSingleStockObserved &&
        ["stockQuantity", "stockStatus", "saleStatus"].includes(field);
      // An explicitly verified empty list clears confirmed missing images. An
      // unverified field is left alone even if the new collection saw some URLs.
      const canUpdate = Array.isArray(verifiedImageFields) && IMAGE_FIELDS.has(field)
        ? verifiedImageFields.includes(field)
        : canUpdateProductField(source, field, incoming[field]);
      if (!verifiedSingleStockField && !canUpdate) {
        continue;
      }

      /**
       * 상세 수집에서 확인된 메인·상세 이미지 배열을 최신값으로 반영한다.
       * /thumb/ 중복 URL은 imageUrls에서 제외하고 thumbnailUrl로만 관리한다.
       */
      let value = incoming[field];
      if (["imageUrls", "descriptionImageUrls"].includes(field)) value = normalizeImageUrls(value);
      if (field === "specs") value = preserveObservedSpecTranslations(value, result.specs);

      changed = setChangedField(
        result,
        field,
        value,
        stats,
      ) || changed;
    }
  }

  result.options = Object.assign(Object.create(null), result.options);

  /** 재고 또는 정상 상세에서 SINGLE로 확인한 경우에만 과거 옵션을 비운다. */
  if (
    detailSingleObserved ||
    (["general", "inventory"].includes(source) &&
      inventoryObserved &&
      incoming.type === "SINGLE" &&
      Object.keys(incomingOptions).length === 0)
  ) {
    if (Object.keys(result.options).length > 0) {
      result.options = {};
      stats.changedFieldCount += 1;
      changed = true;
    }
    if (detailSingleObserved) {
      changed = setChangedField(result, "type", "SINGLE", stats) || changed;
    }
  } else {
    for (const [optionKey, incomingOption] of Object.entries(incomingOptions)) {
      const existingOption = result.options[optionKey];
      const merged = mergeOption(
        existingOption,
        incomingOption,
        stats,
        source,
        includeDetailOptionStock && inventoryObserved && incoming.sourceMall === "cheonyu",
      );

      result.options[optionKey] = merged.option;
      changed = merged.changed || changed;
    }
  }

  result.id = incoming.id;
  result.sourceMall = incoming.sourceMall || result.sourceMall;
  if (source !== "inventory") result.slug = "";
  result.type = Object.keys(result.options).length > 0
    ? "OPTION"
    : normalizeText(result.type) || "SINGLE";
  applyProductSkus(result);

  for (const [priceField, yenFields] of [
    ["originalPrice", ["yenOriginalsalePrice"]],
    ["wholesalePrice", ["yenWholesalePrice"]],
  ]) {
    // 이번 수집에서 관측한 가격만 환산한다. 일반·상세·번역 병합이
    // 다른 수집 시점의 원화 가격과 환산값을 함께 바꾸지 않도록 한다.
    if (!canUpdateProductField(source, priceField, incoming[priceField])) continue;

    if (conversion) {
      const yen = convertWonToYen(result[priceField], conversion.rate);
      for (const yenField of yenFields) {
        changed = setChangedField(result, yenField, yen, stats) || changed;
      }
    } else if (result[priceField] !== existingProduct?.[priceField]) {
      // 환율 조회 실패 시 변경된 원화 가격에 과거 엔화값을 붙이지 않는다.
      for (const yenField of yenFields) {
        changed = setChangedField(result, yenField, null, stats) || changed;
      }
    }
  }

  // 환율·가격 관측 여부와 무관하게 일반/상세 수집 저장 시각을 기록한다.
  // 번역 캐시 갱신은 수집 시각을 변경하지 않는다.
  if (["general", "detail", "inventory"].includes(source)) {
    changed = setChangedField(
      result,
      result.createdAt ? "updatedAt" : "createdAt",
      collectedAt,
      stats,
    ) || changed;
  }

  if (isNew) {
    stats.newProductCount += 1;
  } else if (changed) {
    stats.updatedProductCount += 1;
  } else {
    stats.unchangedProductCount += 1;
  }

  return {
    product: result,
    changed: isNew || changed,
  };
}

/** archive 내부 옵션 객체를 전체 옵션 배열로 변환한다. */
function materializeOption(option) {
  const source = {
    ...createEmptyOption(normalizeText(option?.id)),
    ...cloneJson(option),
  };
  const result = {};

  for (const field of OPTION_FIELDS) {
    result[field] = cloneJson(source[field]);
  }

  return result;
}

/** archive 내부 상품을 요청한 전체 백엔드 객체 형식으로 변환한다. */
function materializeProduct(product) {
  const source = applyProductSkus({
    ...createEmptyProduct(normalizeText(product?.id)),
    ...cloneJson(product),
  });
  const result = {};
  source.category = normalizeProductCategory(source.category);
  source.categoryId = normalizeCategoryId(source.categoryId);
  source.special = normalizeProductSpecial(source.special);

  for (const field of PRODUCT_FIELDS) {
    if (field === "options") {
      result.options = Object.values(source.options || {}).map(
        (option) => materializeOption(option),
      );
      continue;
    }

    result[field] = field === "slug" ? "" : cloneJson(source[field]);
  }

  return result;
}

/** archive 문서를 전체 백엔드 상품 배열로 변환한다. */
function archiveToProductArray(archive, productIds = null) {
  const ids = Array.isArray(productIds)
    ? productIds.map((id) => normalizeText(id)).filter(Boolean)
    : Object.keys(archive?.products || {});

  return ids
    .map((id) => {
      if (archive?.products?.[id]) return archive.products[id];
      const matches = Object.values(archive?.products || {}).filter((item) => item.id === id);
      if (matches.length > 1) throw new Error(`사이트 구분이 필요한 상품 ID입니다: ${id}`);
      return matches[0];
    })
    .filter(Boolean)
    .map((product) => materializeProduct(product));
}

/** 상품 스키마를 유지하면서 저장용 쇼핑몰별 배열을 만든다. */
function archiveToMallGroups(archive) {
  const groups = Object.create(null);
  for (const mall of archive.mallNames || ["cheonyu", "ccdome"]) {
    groups[mall] = [];
  }
  for (const product of archiveToProductArray(archive)) {
    const mall = getProductSourceMall(product);
    if (!mall) {
      throw new Error(`아카이브 상품의 쇼핑몰을 확인할 수 없습니다. sourceMall을 지정하세요: ${product.id}`);
    }
    if (!Object.hasOwn(groups, mall)) groups[mall] = [];
    groups[mall].push(product);
  }
  return groups;
}

/** 현재 릴리즈 archive를 sourceMall을 포함한 쇼핑몰별 배열로 저장한다. */
async function writeArchiveUnlocked(archive, archivePath = ARCHIVE_PATH) {
  await writeGroupedArchiveUnlocked(archiveToMallGroups(archive), archivePath, archive.needsGroupedMigration);
  archive.needsGroupedMigration = false;
}

async function writeGroupedArchiveUnlocked(grouped, archivePath, needsMigration, { recoverCollectionSync = false } = {}) {
  if (archivePath === ARCHIVE_PATH) lookupSnapshot = undefined;
  const collectionSyncMarker = `${archivePath}.sync`;
  const paths = collectionArchivePaths(path.dirname(archivePath));
  if (needsMigration) {
    await fs.copyFile(archivePath, `${archivePath}.before-mall-groups.bak`, fs.constants.COPYFILE_EXCL)
      .catch((error) => { if (error.code !== "EEXIST") throw error; });
  }
  await fs.writeFile(collectionSyncMarker, "", "utf8");
  await writeJsonAtomically(archivePath, grouped);
  try {
    await saveCollectionArchives(grouped, Object.keys(paths), paths);
    await fs.unlink(collectionSyncMarker);
  } catch (error) {
    if (!recoverCollectionSync) throw error;
    try {
      await ensureCollectionArchivesUnlocked(archivePath);
    } catch (syncError) {
      console.warn("[ARCHIVE] 수집 아카이브 동기화 대기", syncError.code || syncError.message);
      return { collectionSyncPending: true };
    }
  }
}

/** archive 문서를 번역기용 상품 배열로 변환한다. */
function archiveToTranslationItems(archive, sourceMall = "") {
  const products = archiveToProductArray(archive)
    .filter((product) => !sourceMall || product.sourceMall === sourceMall);
  const ids = new Set();
  for (const product of products) {
    if (ids.has(product.id)) throw new Error("번역 대상에 같은 상품 ID가 있습니다. sourceMall을 지정하세요.");
    ids.add(product.id);
  }
  return products.map((product) => ({
    id: product.id,
    nameKo: normalizeText(product.nameKo),
    nameJa: normalizeText(product.nameJa),
    nameEn: normalizeText(product.nameEn),
    descriptionKo: trimTranslationText(product.descriptionKo),
    descriptionJa: trimTranslationText(product.descriptionJa),
    descriptionEn: trimTranslationText(product.descriptionEn),
    ...(product.specs?.length && { specs: product.specs }),
    options: (product.options || []).map((option) => ({
      id: normalizeText(option.id),
      ko: normalizeText(option.nameKo || option.ko),
      ja: normalizeText(option.nameJa || option.ja),
      en: normalizeText(option.nameEn || option.en),
    })),
  }));
}

/** 현재 앱 버전의 통합 archive를 읽는다. */
function readProductArchive() {
  return runWithArchiveLock(() => readArchiveUnlocked());
}

// 요청 목록은 같은 시점의 아카이브를 본다. 선택된 상품만 복사해 인덱스의 원본을 보존한다.
function lookupArchiveProducts(entries) {
  return runWithArchiveLock(async () => {
    await ensureVersionArchiveUnlocked();
    await ensureCollectionArchivesUnlocked();
    const stat = await fs.stat(ARCHIVE_PATH, { bigint: true });
    const signature = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
    if (lookupSnapshot?.signature !== signature) {
      const { products } = normalizeArchiveDocument(await readArchiveJson(ARCHIVE_PATH));
      lookupSnapshot = { signature, products };
    }
    return entries.map(({ site, id }) => {
      const product = lookupSnapshot.products[apiProductKey(site, id)];
      return product ? materializeProduct(product) : null;
    });
  });
}

function apiError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function apiProductKey(site, id) {
  if (!Object.hasOwn(COLLECTION_ARCHIVE_PATHS, site) || typeof id !== "string" || !id || id !== normalizeText(id)) {
    throw apiError(400, "사이트와 상품 ID를 확인하세요.");
  }
  return getProductArchiveKey({ sourceMall: site, id });
}

function validateApiOptions(options) {
  if (!Array.isArray(options)) throw apiError(400, "options는 배열이어야 합니다.");
  const seen = new Set();
  for (const option of options) {
    if (typeof option?.id !== "string" || !option.id || option.id !== normalizeText(option.id) || seen.has(option.id)) {
      throw apiError(400, "옵션 ID는 비어 있거나 중복될 수 없습니다.");
    }
    seen.add(option.id);
  }
}

function applyApiInventory(target, input, isOption = false) {
  if (Object.hasOwn(input, "stockQuantity")) {
    const quantity = input.stockQuantity;
    if (quantity !== null && (!Number.isSafeInteger(quantity) || quantity < 0)) {
      throw apiError(400, "stockQuantity는 0 이상의 정수 또는 null이어야 합니다.");
    }
    target.stockQuantity = quantity;
    if (!isOption) {
      target.stockStatus = quantity === null ? "" : normalizeStockStatus({
        maxStock: quantity, lowStockThreshold: target.lowStockThreshold ?? createProduct().lowStockThreshold,
      });
    }
  }
  if (Object.hasOwn(input, "isSoldOut")) {
    if (typeof input.isSoldOut !== "boolean") throw apiError(400, "isSoldOut은 boolean이어야 합니다.");
    target[isOption ? "status" : "saleStatus"] = input.isSoldOut ? "SOLD_OUT" : "ON_SALE";
  }
}

// Keep the original grouped rows for an API write so fields from older and
// newer collectors survive a targeted inventory change. Validate identities
// with the same rules as crawler reads before committing either archive copy.
async function readGroupedArchiveForWrite() {
  const raw = await readArchiveGroupsUnlocked();
  const archive = normalizeArchiveDocument(raw);
  const needsMigration = !isGroupedArchive(raw) || Object.keys(raw).some(mall => mall !== normalizeText(mall).toLowerCase());
  const grouped = needsMigration ? archiveToMallGroups(archive) : raw;
  return { grouped, needsMigration, archive };
}

async function readApiWriteTarget(site, id) {
  const key = apiProductKey(site, id);
  const { grouped, needsMigration, archive } = await readGroupedArchiveForWrite();
  const rows = grouped[site] ??= [];
  const row = Object.hasOwn(archive.products, key) ? rows.find(item => normalizeText(item.id || item.productId) === id) : null;
  return { grouped, needsMigration, rows, row };
}

function findArchiveRuleMatches(grouped, rule, keys) {
  const matches = new Map();
  for (const [sourceMall, rows] of Object.entries(grouped)) {
    for (const row of rows) {
      const id = normalizeText(row.id || row.productId);
      const key = getProductArchiveKey({ id, sourceMall });
      if (keys && !keys.has(key)) continue;
      const nameKo = trimTranslationText(row.nameKo);
      const descriptionKo = trimTranslationText(row.descriptionKo);
      const productTextMatches = matchesTranslationRule(rule, nameKo, descriptionKo);
      const optionRows = Object.entries(row.options || {});
      const options = optionRows.flatMap(([, option], index) => {
        const nameKo = trimTranslationText(option?.nameKo || option?.ko || option?.optionText);
        return matchesTranslationRule(rule, nameKo) ? [{ index, nameKo }] : [];
      });
      const specRows = Array.isArray(row.specs) ? row.specs : [];
      const specs = specRows.flatMap((spec, index) => {
        const label = trimTranslationText(spec?.labelKo);
        const value = trimTranslationText(spec?.valueKo);
        const labelKo = matchesTranslationRule(rule, label) ? label : "";
        const valueKo = matchesTranslationRule(rule, value) ? value : "";
        return labelKo || valueKo ? [{ index, labelKo, valueKo }] : [];
      });
      if (!productTextMatches && !options.length && !specs.length) continue;

      const input = {
        key,
        nameKo: productTextMatches ? nameKo : "",
        descriptionKo: productTextMatches ? descriptionKo : "",
        ...(options.length && { options }),
        ...(specs.length && { specs }),
      };
      const nestedSources = {
        options: options.map(({ index }) => {
          const [key, option] = optionRows[index];
          return normalizeText(option.id || option.optionId) || key;
        }),
        specs: specs.map(({ index }) => localizedSpecSource(specRows[index])),
      };
      matches.set(key, { row, input, nestedSources, optionRows, specRows });
    }
  }
  return matches;
}

function createArchiveTranslationPatch({ row, input, optionRows, specRows }, output, suffix) {
  const patch = [];
  function addFields(target, source, translation, fields) {
    for (const field of fields) {
      if (!source[`${field}Ko`]) continue;
      const targetField = `${field}${suffix}`;
      const text = trimTranslationText(translation?.[targetField]);
      patch.push([target, targetField, field === "description" ? text : normalizeText(text)]);
    }
  }

  addFields(row, input, output, ["name", "description"]);
  const options = new Map((output?.options || []).map(item => [item.index, item]));
  for (const option of input.options || []) {
    const [, target] = optionRows[option.index];
    const field = `name${suffix}`;
    const name = normalizeText(trimTranslationText(options.get(option.index)?.[field]));
    patch.push([target, field, name]);
    if (suffix === "Ja") patch.push([target, "name", name]);
  }
  const specs = new Map((output?.specs || []).map(item => [item.index, item]));
  for (const spec of input.specs || []) {
    addFields(specRows[spec.index], spec, specs.get(spec.index), ["label", "value"]);
  }
  return patch;
}

/** 통합 아카이브를 번역한 뒤 같은 원문의 상품만 갱신하고 수집본도 동기화한다. */
async function retranslateArchiveProducts(rule, translateProducts, { beforeCommit } = {}) {
  const suffix = { ja: "Ja", en: "En" }[rule.targetLanguage];
  if (suffix !== "Ja" && suffix !== "En") throw new TypeError("재번역할 언어를 확인하세요.");
  const stats = { matchedProductCount: 0, updatedProductCount: 0, unchangedProductCount: 0,
    failedProductCount: 0, skippedProductCount: 0 };
  const initialMatches = await runWithArchiveLock(async () => {
    const { grouped } = await readGroupedArchiveForWrite();
    const found = findArchiveRuleMatches(grouped, rule);
    if (!found.size) await beforeCommit?.();
    return [...found.values()].map(({ input, nestedSources }) => ({ input, nestedSources }));
  });
  stats.matchedProductCount = initialMatches.length;
  if (!stats.matchedProductCount) return stats;

  const keys = new Set(initialMatches.map(({ input }) => input.key));
  const translations = new Map();
  let inputs = initialMatches;
  let retryChangedSources = true;
  for (;;) {
    const output = await translateProducts(inputs.map(({ input }) => input), rule.targetLanguage);
    const byKey = new Map(output.map(item => [item.key, item]));
    for (const { input, nestedSources } of inputs) {
      translations.set(input.key, { input, nestedSources, output: byKey.get(input.key) });
    }

    const retryTargets = await runWithArchiveLock(async () => {
      const { grouped, needsMigration } = await readGroupedArchiveForWrite();
      const matches = findArchiveRuleMatches(grouped, rule, keys);
      const changedSources = [];
      const nextStats = { ...stats, skippedProductCount: stats.matchedProductCount - matches.size };
      for (const [key, match] of matches) {
        const { input, nestedSources } = match;
        const translated = translations.get(key);
        if (!isSameJson(input, translated.input) || !isSameJson(nestedSources, translated.nestedSources)) {
          changedSources.push({ input, nestedSources });
          nextStats.failedProductCount++;
          continue;
        }

        const patch = createArchiveTranslationPatch(match, translated.output, suffix);
        if (patch.some(([, , value]) => !value)) {
          nextStats.failedProductCount++;
        } else if (patch.some(([target, field, value]) => target[field] !== value)) {
          for (const [target, field, value] of patch) target[field] = value;
          nextStats.updatedProductCount++;
        } else {
          nextStats.unchangedProductCount++;
        }
      }
      if (retryChangedSources && changedSources.length) return changedSources;
      if (nextStats.failedProductCount && nextStats.failedProductCount === matches.size) {
        throw new Error("아카이브 상품에 적용할 수 있는 번역 결과가 없습니다.");
      }

      await beforeCommit?.();
      if (nextStats.updatedProductCount) {
        const write = await writeGroupedArchiveUnlocked(grouped, ARCHIVE_PATH, needsMigration, {
          recoverCollectionSync: true,
        });
        if (write?.collectionSyncPending) nextStats.collectionSyncPending = true;
      }
      Object.assign(stats, nextStats);
      return null;
    });
    if (!retryTargets) return stats;
    inputs = retryTargets;
    retryChangedSources = false;
  }
}

function createArchiveProduct(site, id, fields) {
  return runWithArchiveLock(async () => {
    const { grouped, needsMigration, rows, row } = await readApiWriteTarget(site, id);
    if (row) throw apiError(409, "이미 등록된 상품입니다.");
    if (Object.hasOwn(fields, "options")) validateApiOptions(fields.options);
    const product = normalizeIncomingProduct({
      ...fields, sourceMall: site, id, createdAt: new Date().toISOString(), updatedAt: null,
    });
    applyApiInventory(product, fields);
    for (const option of fields.options || []) applyApiInventory(product.options[option.id], option, true);
    const stored = materializeProduct(product);
    rows.push(stored);
    await writeGroupedArchiveUnlocked(grouped, ARCHIVE_PATH, needsMigration);
    return stored;
  });
}

// A live lookup may observe a sale badge without seeing a quantity, or read
// one option while another is unavailable. Preserve everything it did not see.
const COLLECTED_FIELDS = new Set([...GENERAL_FIELDS, ...DETAIL_FIELDS]);
const COLLECTED_OPTION_FIELDS = OPTION_FIELDS.filter(field => field !== "id" && field !== "sku");

function mergeObservedFields(record, observation, fields) {
  for (const field of fields) {
    const value = observation[field];
    const verifiedImage = IMAGE_FIELDS.has(field) && Array.isArray(observation.verifiedImageFields) &&
      observation.verifiedImageFields.includes(field);
    if (value == null || (!verifiedImage && (value === "" || (Array.isArray(value) && !value.length)))) continue;
    if (field === "stockQuantity" && (!Number.isSafeInteger(value) || value < 0)) {
      throw apiError(502, "수집한 재고 수량을 확인할 수 없습니다.");
    }
    if (field === "category") {
      const depths = Object.entries(normalizeProductCategory(value)).filter(([, label]) => label);
      if (depths.length) record.category = { ...record.category, ...Object.fromEntries(depths) };
    } else if (field === "specs") {
      record.specs = cloneJson(preserveObservedSpecTranslations(value, record.specs));
    } else {
      if (field === "wholesalePrice" && value !== record.wholesalePrice) record.yenWholesalePrice = null;
      if (field === "originalPrice" && value !== record.originalPrice) record.yenOriginalsalePrice = null;
      record[field] = cloneJson(value);
    }
  }
}

function mergeCollectedArchiveProduct(site, id, observation) {
  return runWithArchiveLock(async () => {
    const { grouped, needsMigration, rows, row } = await readApiWriteTarget(site, id);
    const now = new Date().toISOString();
    const product = row || { ...createProduct(id), sourceMall: site, createdAt: now };
    mergeObservedFields(product, observation, COLLECTED_FIELDS);
    const existingOptions = Object.values(product.options || {}).filter(Boolean);
    const byId = new Map(existingOptions.map(option => [normalizeText(option.id || option.optionId), option]));
    if (observation.options?.length) {
      validateApiOptions(observation.options);
      for (const observed of observation.options) {
        let option = byId.get(observed.id);
        if (!option) {
          option = createEmptyOption(observed.id);
          existingOptions.push(option);
          byId.set(observed.id, option);
          product.options = existingOptions;
        }
        mergeObservedFields(option, observed, COLLECTED_OPTION_FIELDS);
      }
    }
    if (row) product.updatedAt = now;
    const result = materializeProduct(normalizeIncomingProduct({ ...product, id, sourceMall: site }));
    if (row) {
      product.type = result.type;
      product.sku = result.sku;
      for (const option of result.options) {
        if (option.id && byId.has(option.id)) byId.get(option.id).sku = option.sku;
      }
    } else rows.push(result);
    await writeGroupedArchiveUnlocked(grouped, ARCHIVE_PATH, needsMigration);
    return result;
  });
}

function updateArchiveInventory(site, id, patch) {
  return runWithArchiveLock(async () => {
    const { grouped, needsMigration, row: product } = await readApiWriteTarget(site, id);
    if (!product) throw apiError(404, "등록된 상품을 찾을 수 없습니다.");
    const previous = JSON.stringify(product);
    applyApiInventory(product, patch);
    if (Object.hasOwn(patch, "options")) {
      validateApiOptions(patch.options);
      const optionsById = new Map(Object.values(product.options || {}).filter(Boolean)
        .map(option => [normalizeText(option.id || option.optionId), option]));
      for (const option of patch.options) {
        const target = optionsById.get(option.id);
        if (!target) throw apiError(404, "등록된 옵션을 찾을 수 없습니다.");
        applyApiInventory(target, option, true);
      }
    }
    if (JSON.stringify(product) !== previous) {
      product.updatedAt = new Date().toISOString();
      await writeGroupedArchiveUnlocked(grouped, ARCHIVE_PATH, needsMigration);
    }
    return materializeProduct(normalizeIncomingProduct({ ...product, sourceMall: site }));
  });
}

/** 확인한 천유 옵션 바코드만 기존 상품 아카이브에 반영한다. */
function updateCheonyuOptionBarcodes(rows) {
  return runWithArchiveLock(async () => {
    const archive = await readArchiveUnlocked();
    const missingProducts = new Set();
    const stats = {
      updatedOptionCount: 0,
      newOptionCount: 0,
      unchangedOptionCount: 0,
      skippedOptionCount: 0,
      missingProductCount: 0,
    };

    for (const row of rows) {
      const productId = normalizeText(row?.productId);
      const optionId = normalizeText(row?.optionId);
      const barcode = normalizeText(row?.barcode);
      if (!productId || !/^\d+$/.test(optionId) || !/[1-9]/.test(optionId) || !/^\d{13}$/.test(barcode)) {
        stats.skippedOptionCount++;
        continue;
      }

      const productKey = getProductArchiveKey({ productId, sourceMall: "cheonyu" });
      const product = archive.products[productKey];
      if (!product) {
        missingProducts.add(productId);
        continue;
      }

      const existing = product.options[optionId];
      if (existing) {
        if (existing.barcode === barcode) {
          stats.unchangedOptionCount++;
        } else {
          existing.barcode = barcode;
          stats.updatedOptionCount++;
        }
        continue;
      }

      const nameKo = normalizeText(row.optionText);
      if (!nameKo) {
        stats.skippedOptionCount++;
        continue;
      }
      product.options[optionId] = { ...createEmptyOption(optionId), nameKo, barcode };
      stats.newOptionCount++;
    }

    stats.missingProductCount = missingProducts.size;
    if (stats.updatedOptionCount || stats.newOptionCount) await writeArchiveUnlocked(archive);
    return stats;
  });
}

// 번역 대상인 원문만 비교한다. 중간에 바뀐 가격과 재고는 그대로 유지한다.
function matchesTranslationSource(current, expected) {
  if (!current || current.nameKo !== expected.nameKo) return false;
  if (Object.hasOwn(expected, "descriptionKo") &&
      trimTranslationText(current.descriptionKo) !== trimTranslationText(expected.descriptionKo)) return false;
  if (Array.isArray(expected.specs)) {
    const sources = specs => (Array.isArray(specs) ? specs : []).map(localizedSpecSource)
      .filter(({ labelKo, valueKo }) => labelKo || valueKo);
    if (!isSameJson(sources(current.specs), sources(expected.specs))) return false;
  }
  const currentOptions = current.options || {};
  return Object.keys(currentOptions).length === expected.options.length &&
    expected.options.every(option => Object.hasOwn(currentOptions, option.id) &&
      currentOptions[option.id].nameKo === option.nameKo);
}

/**
 * 상품 배열을 productId와 optionId 기준으로 통합 archive에 병합한다.
 * 버전별 archive에는 상품 필드를 유지한 쇼핑몰별 배열을 저장한다.
 */
function updateProductArchive(products, {
  source = "general",
  conversion = null,
  collectedAt = new Date().toISOString(),
  missingProductScan = null,
  includeDetailOptionStock = false,
  expectedTranslationSources,
} = {}) {
  return runWithArchiveLock(async () => {
    if (["general", "detail", "inventory", "sale-status"].includes(source) &&
        (!collectedAt || normalizeProductTimestamp(collectedAt) !== collectedAt)) {
      throw new TypeError(`Invalid collectedAt: ${collectedAt}`);
    }
    if (conversion) {
      if (!conversion.createdAt ||
          normalizeProductTimestamp(conversion.createdAt) !== conversion.createdAt) {
        throw new TypeError(
          `Invalid conversion createdAt: ${conversion.createdAt}`,
        );
      }

      if (
        !Number.isFinite(Number(conversion.rate)) ||
        Number(conversion.rate) <= 0
      ) {
        throw new TypeError(
          `Invalid won-to-yen rate: ${conversion.rate}`,
        );
      }
    }

    const scan = source === "general" ? normalizeMissingProductScan(missingProductScan) : null;
    const previous = await readArchiveGroupsUnlocked();
    const archive = normalizeArchiveDocument(previous);
    const stats = createStats(source);
    const currentProductIds = [];

    for (const product of products || []) {
      const productId = normalizeText(
        product?.id || product?.productId,
      );

      if (!productId) {
        continue;
      }

      const productKey = getProductArchiveKey(product);
      const expected = source === "translation" && expectedTranslationSources?.get(productId);
      if (expected && !matchesTranslationSource(archive.products[productKey], expected)) continue;
      if (source === "sale-status") {
        // A list badge observes sale status only. Preserve stock, options and all
        // catalog fields, and do not create empty products for unknown IDs.
        const existing = archive.products[productKey];
        if (!existing || product.saleStatus !== "SOLD_OUT") continue;
        currentProductIds.push(productKey);
        if (setChangedField(existing, "saleStatus", "SOLD_OUT", stats)) {
          setChangedField(existing, "updatedAt", collectedAt, stats);
          stats.updatedProductCount++;
          stats.changedProductIds.push(productId);
        } else stats.unchangedProductCount++;
        continue;
      }
      currentProductIds.push(productKey);

      const merged = mergeProduct(
        archive.products[productKey],
        product,
        stats,
        source,
        conversion,
        collectedAt,
        includeDetailOptionStock,
      );

      archive.products[productKey] = merged.product;
      if (merged.changed) {
        stats.changedProductIds.push(productId);
      }
    }

    const inputProductCount = currentProductIds.length;
    markMissingProductsHidden(archive, scan, currentProductIds, stats, collectedAt);

    // 입력이 없어도 구형 상품 필드나 저장 형식은 한 번 정규화한다.
    const grouped = archiveToMallGroups(archive);
    if (stats.changedProductIds.length || !isSameJson(previous, grouped)) {
      await writeGroupedArchiveUnlocked(grouped, ARCHIVE_PATH, !isGroupedArchive(previous));
    }
    archive.needsGroupedMigration = false;

    console.log(`[ARCHIVE] ${source} 병합 완료`, {
      inputProductCount,
      newProductCount: stats.newProductCount,
      updatedProductCount: stats.updatedProductCount,
      unchangedProductCount: stats.unchangedProductCount,
      newOptionCount: stats.newOptionCount,
      updatedOptionCount: stats.updatedOptionCount,
      skippedOptionCount: stats.skippedOptionCount,
      changedFieldCount: stats.changedFieldCount,
      hiddenProductCount: stats.hiddenProductCount,
      missingProductCount: stats.missingProductCount,
    });

    return {
      archive,
      currentProducts: archiveToProductArray(
        archive,
        [...new Set(currentProductIds)],
      ),
      stats,
      archivePath: ARCHIVE_PATH,
    };
  });
}

module.exports = {
  ARCHIVE_DIRECTORY,
  ARCHIVE_PATH,
  ARCHIVE_VERSION,
  COLLECTION_ARCHIVE_PATHS,
  initializeProductArchives,
  lookupArchiveProducts,
  createArchiveProduct,
  mergeCollectedArchiveProduct,
  updateArchiveInventory,
  archiveToMallGroups,
  archiveToProductArray,
  archiveToTranslationItems,
  readProductArchive,
  readProductArchiveGroups,
  retranslateArchiveProducts,
  updateCheonyuOptionBarcodes,
  updateProductArchive,
};
