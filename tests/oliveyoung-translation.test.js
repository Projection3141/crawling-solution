const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createOliveYoungTranslator } = require("../src/malls/oliveyoung/translation");

const product = {
  id: "A0001",
  nameKo: "수분 세럼",
  descriptionKo: "용량: 30ml\n원산지: 한국",
  salePrice: 9900,
  imageUrls: ["https://example.invalid/photo.jpg"],
  options: [
    { id: "", nameKo: "수분 세럼 단품", additionalPrice: 0 },
    { id: "", nameKo: "수분 세럼 리필", additionalPrice: 2000 },
  ],
  specs: [
    { labelKo: "용량", valueKo: "30ml", labelJa: "용량", valueJa: "30ml", sortOrder: 0 },
    { labelKo: "원산지", valueKo: "한국", labelJa: "원산지", valueJa: "한국", sortOrder: 10 },
  ],
};

const translations = {
  nameEn: "Hydrating Serum",
  nameJa: "保湿美容液",
  descriptionEn: "Volume: 30ml\nCountry of origin: Korea",
  descriptionJa: "容量：30ml\n原産国：韓国",
  options: [
    { index: 1, nameEn: "Hydrating Serum Refill", nameJa: "保湿美容液 詰め替え" },
    { index: 0, nameEn: "Hydrating Serum Single", nameJa: "保湿美容液 単品" },
  ],
  specs: [
    { index: 1, labelJa: "原産国", valueJa: "韓国" },
    { index: 0, labelJa: "容量", valueJa: "30ml" },
  ],
};

function createFixtureTranslator(parse) {
  return createOliveYoungTranslator({ model: "fixture-model" }, { client: { responses: { parse } } });
}

test("올리브영 번역은 텍스트만 요청하고 상품과 옵션 및 스펙의 현지어 필드를 채운다", async () => {
  const { signal } = new AbortController();
  const translateProduct = createFixtureTranslator(async (request, requestOptions) => {
    assert.equal(request.model, "fixture-model");
    assert.equal(request.store, false);
    assert.equal(requestOptions.signal, signal);
    assert.equal(request.text.format.type, "json_schema");
    assert.deepEqual(JSON.parse(request.input[1].content), {
      nameKo: product.nameKo,
      descriptionKo: product.descriptionKo,
      options: [
        { index: 0, nameKo: "수분 세럼 단품" },
        { index: 1, nameKo: "수분 세럼 리필" },
      ],
      specs: [
        { index: 0, labelKo: "용량", valueKo: "30ml" },
        { index: 1, labelKo: "원산지", valueKo: "한국" },
      ],
    });
    return { output_parsed: translations };
  });

  const translated = await translateProduct(product, { signal });
  assert.deepEqual(translated, {
    ...product,
    nameEn: translations.nameEn,
    nameJa: translations.nameJa,
    descriptionEn: translations.descriptionEn,
    descriptionJa: translations.descriptionJa,
    options: product.options.map((option, index) => {
      const { nameEn, nameJa } = translations.options.find((entry) => entry.index === index);
      return { ...option, name: nameJa, nameEn, nameJa };
    }),
    specs: product.specs.map((spec, index) => {
      const { labelJa, valueJa } = translations.specs.find((entry) => entry.index === index);
      return { ...spec, labelJa, valueJa };
    }),
  });
  assert.equal(product.specs[0].labelJa, "용량");
});

test("올리브영 번역은 누락되거나 중복된 항목을 수집 결과에 반영하지 않는다", async () => {
  const duplicated = [translations.options[0], translations.options[0]];
  const translateProduct = createFixtureTranslator(async () => ({
    output_parsed: { ...translations, options: duplicated },
  }));
  await assert.rejects(translateProduct(product), /옵션 항목이 수집 결과와 일치하지 않습니다/);

  const invalid = createFixtureTranslator(async () => ({ output_parsed: { nameJa: "保湿美容液" } }));
  await assert.rejects(invalid(product), /번역 응답 형식이 올바르지 않습니다/);
  assert.equal(product.options[0].nameJa, undefined);
});

test("올리브영 번역 요청 오류는 HTTP 상태와 오류 코드만 전달한다", async () => {
  const translateProduct = createFixtureTranslator(async () => {
    throw Object.assign(new Error("invalid key fixture-token"), { status: 401, code: "invalid_api_key" });
  });
  await assert.rejects(translateProduct(product), {
    message: "OpenAI 번역 요청에 실패했습니다.",
    status: 401,
    code: "invalid_api_key",
  });
});

test("올리브영 번역은 옵션과 스펙에만 있는 단어도 지원 언어의 규칙에 포함한다", async () => {
  const optionRule = { sourceText: "리필", targetLanguage: "en", instruction: "Use Refill Pouch" };
  const specRule = { sourceText: "용량", targetLanguage: "ja", instruction: "内容量로 표기" };
  const englishLabelRule = { sourceText: "용량", targetLanguage: "en", instruction: "Use Capacity" };
  const englishValueRule = { sourceText: "한국", targetLanguage: "en", instruction: "Use South Korea" };
  const rules = [optionRule, specRule, englishLabelRule, englishValueRule];
  const translateProduct = createOliveYoungTranslator({}, {
    readRules: async () => rules,
    client: { responses: { parse: async request => {
      const input = JSON.parse(request.input[1].content);
      assert.deepEqual(input.translationRules, rules);
      assert.deepEqual(input.specs.map(spec => [spec.translateLabelEn, spec.translateValueEn]), [[true, false], [false, true]]);
      return { output_parsed: {
        ...translations,
        options: [{ ...translations.options[0], nameEn: "Hydrating Serum Refill Pouch" }, translations.options[1]],
        specs: [
          { ...translations.specs[0], labelEn: "", valueEn: "South Korea" },
          { ...translations.specs[1], labelJa: "内容量", labelEn: "Capacity", valueEn: "" },
        ],
      } };
    } } },
  });
  const result = await translateProduct({ ...product, descriptionKo: "수분 충전" });
  assert.equal(result.options[1].nameEn, "Hydrating Serum Refill Pouch");
  assert.equal(result.options[1].name, result.options[1].nameJa);
  assert.equal(result.specs[0].labelJa, "内容量");
  assert.equal(result.specs[0].labelEn, "Capacity");
  assert.equal(result.specs[0].valueEn, undefined);
  assert.equal(result.specs[1].labelEn, undefined);
  assert.equal(result.specs[1].valueEn, "South Korea");
});
