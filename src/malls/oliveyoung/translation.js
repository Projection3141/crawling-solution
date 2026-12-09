const OpenAI = require("openai");
const { zodTextFormat } = require("openai/helpers/zod");
const { z } = require("zod");
const { DEFAULT_OPENAI_MODEL } = require("../../config");
const {
  listTranslationRules,
  matchesTranslationRule,
  selectTranslationRules,
  RULE_PROMPT_INSTRUCTIONS,
} = require("../../../translate/rules");

const SpecTranslation = z.object({ index: z.number().int(), labelJa: z.string(), valueJa: z.string() });
const TranslationResult = z.object({
  nameEn: z.string(),
  nameJa: z.string(),
  descriptionEn: z.string(),
  descriptionJa: z.string(),
  options: z.array(z.object({ index: z.number().int(), nameEn: z.string(), nameJa: z.string() })),
  specs: z.array(SpecTranslation),
});
const translationFormat = zodTextFormat(TranslationResult, "oliveyoung_product_translation");
const TranslationWithEnglishSpecs = TranslationResult.extend({
  specs: z.array(SpecTranslation.extend({ labelEn: z.string(), valueEn: z.string() })),
});
const englishSpecFormat = zodTextFormat(TranslationWithEnglishSpecs, "oliveyoung_product_translation_with_english_specs");

const TRANSLATION_INSTRUCTIONS = [
  "Translate the Korean text for an ecommerce product without omitting information.",
  "Translate nameKo and descriptionKo into English and Japanese, and each option nameKo into English and Japanese.",
  "Translate each spec labelKo and valueKo into Japanese.",
  "When the format includes English spec fields, translate each labelKo and valueKo into English only when translateLabelEn and translateValueEn respectively are true. Use empty strings for other English spec fields.",
  "Return empty strings for empty source fields. Preserve paragraph breaks, brands, model codes, numbers, units and quantities.",
  "Return exactly one row for each supplied option and spec, preserving its index.",
  RULE_PROMPT_INSTRUCTIONS,
].join(" ");

function sourceText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function translatedText(source, value, field) {
  if (!source) return "";
  const result = sourceText(value);
  if (!result) throw new Error(`OpenAI 응답에서 ${field} 번역이 비어 있습니다.`);
  return result;
}

function matchTranslations(rows, count, field) {
  const byIndex = new Map(rows.map((row) => [row.index, row]));
  if (rows.length !== count || byIndex.size !== count || rows.some(({ index }) => index < 0 || index >= count)) {
    throw new Error(`OpenAI 응답의 ${field} 항목이 수집 결과와 일치하지 않습니다.`);
  }
  return byIndex;
}

/** One structured translation request fills the localized fields of a collected product. */
function createOliveYoungTranslator({ apiKey, model = DEFAULT_OPENAI_MODEL } = {}, {
  client, readRules = listTranslationRules,
} = {}) {
  const key = sourceText(apiKey);
  if (!client && !key) throw new Error("번역에 사용할 OpenAI API 키를 선택하세요.");
  const openAi = client ?? new OpenAI({ apiKey: key, timeout: 60_000, maxRetries: 1 });
  const selectedModel = sourceText(model) || DEFAULT_OPENAI_MODEL;

  return async function translateProduct(product, { signal } = {}) {
    signal?.throwIfAborted();
    const activeRules = await readRules();
    const englishRules = activeRules.filter(({ targetLanguage }) => targetLanguage === "en");
    const specEnglishRequired = text => englishRules.some(rule => matchesTranslationRule(rule, text));
    const input = {
      nameKo: sourceText(product.nameKo),
      descriptionKo: sourceText(product.descriptionKo),
      options: product.options.map(({ nameKo }, index) => ({ index, nameKo: sourceText(nameKo) })),
      specs: product.specs.map(({ labelKo, valueKo }, index) => {
        const translateLabelEn = specEnglishRequired(labelKo);
        const translateValueEn = specEnglishRequired(valueKo);
        return {
          index, labelKo: sourceText(labelKo), valueKo: sourceText(valueKo),
          ...(translateLabelEn || translateValueEn ? { translateLabelEn, translateValueEn } : {}),
        };
      }),
    };
    const hasEnglishSpecs = input.specs.some(spec => spec.translateLabelEn || spec.translateValueEn);
    const sourceTexts = [input.nameKo, input.descriptionKo, ...input.options.map(({ nameKo }) => nameKo)];
    const rules = selectTranslationRules(activeRules, {
      ja: [...sourceTexts, ...input.specs.flatMap(({ labelKo, valueKo }) => [labelKo, valueKo])],
      en: [...sourceTexts, ...input.specs.flatMap(spec => [spec.translateLabelEn && spec.labelKo, spec.translateValueEn && spec.valueKo])],
    });

    let response;
    try {
      response = await openAi.responses.parse({
        model: selectedModel,
        store: false,
        input: [
          { role: "system", content: TRANSLATION_INSTRUCTIONS },
          { role: "user", content: JSON.stringify({ ...input, ...rules }) },
        ],
        text: { format: hasEnglishSpecs ? englishSpecFormat : translationFormat },
      }, { signal });
    } catch (error) {
      signal?.throwIfAborted();
      const status = Number.isInteger(error?.status) ? error.status : undefined;
      const code = typeof error?.code === "string" && /^[a-z\d_]{1,64}$/i.test(error.code) ? error.code : undefined;
      throw Object.assign(new Error("OpenAI 번역 요청에 실패했습니다."), { status, code });
    }
    signal?.throwIfAborted();

    const schema = hasEnglishSpecs ? TranslationWithEnglishSpecs : TranslationResult;
    const parsed = schema.safeParse(response?.output_parsed);
    if (!parsed.success) throw new Error("OpenAI 번역 응답 형식이 올바르지 않습니다.");
    const output = parsed.data;
    const optionTranslations = matchTranslations(output.options, input.options.length, "옵션");
    const specTranslations = matchTranslations(output.specs, input.specs.length, "스펙");
    return {
      ...product,
      nameEn: translatedText(input.nameKo, output.nameEn, "영어 상품명"),
      nameJa: translatedText(input.nameKo, output.nameJa, "일본어 상품명"),
      descriptionEn: translatedText(input.descriptionKo, output.descriptionEn, "영어 상품 설명"),
      descriptionJa: translatedText(input.descriptionKo, output.descriptionJa, "일본어 상품 설명"),
      options: product.options.map((option, index) => {
        const { nameKo } = input.options[index];
        const translated = optionTranslations.get(index);
        const nameJa = translatedText(nameKo, translated.nameJa, "일본어 옵션명");
        return {
          ...option,
          name: nameJa,
          nameEn: translatedText(nameKo, translated.nameEn, "영어 옵션명"),
          nameJa,
        };
      }),
      specs: product.specs.map((spec, index) => {
        const { labelKo, valueKo, translateLabelEn, translateValueEn } = input.specs[index];
        const translated = specTranslations.get(index);
        return {
          ...spec,
          labelJa: translatedText(labelKo, translated.labelJa, "일본어 스펙 이름"),
          valueJa: translatedText(valueKo, translated.valueJa, "일본어 스펙 값"),
          ...(translateLabelEn ? { labelEn: translatedText(labelKo, translated.labelEn, "영어 스펙 이름") } : {}),
          ...(translateValueEn ? { valueEn: translatedText(valueKo, translated.valueEn, "영어 스펙 값") } : {}),
        };
      }),
    };
  };
}

module.exports = { createOliveYoungTranslator };
