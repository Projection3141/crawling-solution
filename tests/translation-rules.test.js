const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { after, test } = require("node:test");

const root = require("node:fs").mkdtempSync(path.join(os.tmpdir(), "mall-translation-rules-"));
process.env.PRODUCT_ARCHIVE_DIRECTORY = root;
const {
  addTranslationRule,
  createTranslationRule,
  createTranslationRuleStore,
  deleteTranslationRule,
  listTranslationRules,
  matchesTranslationRule,
} = require("../translate/rules");
const { retranslateProductTexts, translateResultData } = require("../translate/translate");
const { createOliveYoungTranslator } = require("../src/malls/oliveyoung/translation");
const { ARCHIVE_PATH } = require("../src/utils/archive-layout");

after(async () => {
  assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
  assert.ok(path.basename(root).startsWith("mall-translation-rules-"));
  await fs.rm(root, { recursive: true, force: true });
});

function rule(instruction, targetLanguage = "ja", sourceText = "사과") {
  return createTranslationRule({ sourceText, targetLanguage, instruction });
}

test("같은 시각에 추가된 규칙도 추가 순서가 반영되고 삭제 결과가 파일에 저장된다", async () => {
  const file = path.join(root, "test-rules.json");
  const store = createTranslationRuleStore(file);
  const old = rule("りんご");
  const recent = { ...rule("林檎"), createdAt: old.createdAt };
  await Promise.all([store.addTranslationRule(old), store.addTranslationRule(recent)]);
  assert.deepEqual(await createTranslationRuleStore(file).listTranslationRules(), [recent, old]);
  assert.equal(await store.deleteTranslationRule(recent.id), true);
  assert.equal(await store.deleteTranslationRule(recent.id), false);
  assert.deepEqual(await store.listTranslationRules(), [old]);
  assert.throws(() => rule("林檎", ["ja"]), /대상 언어/);
  assert.equal(matchesTranslationRule(rule("café", "en", "CAFÉ LATTE"), "우유 없는 Cafe\u0301\nlatte"), true);
});

test("보관 상품의 지정 언어만 요청하고 가장 최근의 일치 규칙을 적용한다", async () => {
  const inputs = [
    { key: "cheonyu:12", nameKo: "젤리", descriptionKo: "사과 맛\n200g" },
    { key: "ccdome:12", nameKo: "사과 주스", descriptionKo: "" },
    { key: "cheonyu:13", nameKo: "사과", descriptionKo: "" },
  ];
  const recent = rule("일본어로 林檎를 사용");
  const overlapping = rule("2글자로 표기", "ja", "사과 맛");
  const conflicting = rule("りんご를 사용");
  const result = await retranslateProductTexts(inputs, {
    targetLanguage: "ja",
    rules: [recent, rule("Apple", "en"), overlapping, conflicting, rule("오렌지", "ja", "귤")],
    client: { responses: { parse: async (request) => {
      assert.match(request.input[0].content, /into Japanese/);
      assert.match(request.input[0].content, /newest-first/);
      const { items } = JSON.parse(request.input[1].content);
      assert.deepEqual(items.map(({ translationRules }) => translationRules.map(({ instruction }) => instruction)), [
        [recent.instruction, overlapping.instruction, conflicting.instruction],
        [recent.instruction, conflicting.instruction],
        [recent.instruction, conflicting.instruction],
      ]);
      return { output_parsed: { items: [
        { key: inputs[0].key, name: "ゼリー", description: "林檎味\n200g", options: [], specs: [] },
        { key: inputs[2].key, name: "", description: "", options: [], specs: [] },
      ] } };
    } } },
  });
  assert.deepEqual(result, [{ key: inputs[0].key, nameJa: "ゼリー", descriptionJa: "林檎味\n200g" }]);
});

test("옵션명과 스펙만 검색어에 맞아도 지정 언어와 원래 인덱스로 재번역한다", async () => {
  const japaneseRule = rule("林檎를 사용");
  const englishRule = rule("Apple을 사용", "en");
  const inputs = [
    { key: "cheonyu:92664", options: [{ index: 1, nameKo: "사과" }, { index: 7, nameKo: "사과 주스" }] },
    { key: "ccdome:100", specs: [{ index: 4, labelKo: "", valueKo: "사과" }] },
    { key: "cheonyu:600", options: [{ index: 8, nameKo: "사과" }] },
  ];
  for (const targetLanguage of ["ja", "en"]) {
    const useJapanese = targetLanguage === "ja";
    const translateRule = useJapanese ? japaneseRule : englishRule;
    const suffix = useJapanese ? "Ja" : "En";
    const fruit = useJapanese ? "林檎" : "Apple";
    const juice = useJapanese ? "林檎ジュース" : "Apple juice";
    const result = await retranslateProductTexts(inputs, {
      targetLanguage,
      rules: [japaneseRule, englishRule],
      client: { responses: { parse: async (request) => {
        const { items } = JSON.parse(request.input[1].content);
        assert.deepEqual(items.map(item => item.translationRules.map(entry => entry.instruction)),
          [[translateRule.instruction], [translateRule.instruction], [translateRule.instruction]]);
        assert.deepEqual(items[0].options, inputs[0].options);
        assert.deepEqual(items[1].specs, inputs[1].specs);
        return { output_parsed: { items: [
          { key: inputs[0].key, name: "", description: "", specs: [],
            options: [{ index: 7, name: juice }, { index: 1, name: fruit }] },
          { key: inputs[1].key, name: "", description: "", options: [],
            specs: [{ index: 4, label: "", value: fruit }] },
          { key: inputs[2].key, name: "", description: "", options: [], specs: [] },
        ] } };
      } } },
    });
    assert.deepEqual(result, [
      { key: inputs[0].key, [`name${suffix}`]: "", [`description${suffix}`]: "", options: [
        { index: 1, [`name${suffix}`]: fruit }, { index: 7, [`name${suffix}`]: juice },
      ] },
      { key: inputs[1].key, [`name${suffix}`]: "", [`description${suffix}`]: "",
        specs: [{ index: 4, [`label${suffix}`]: "", [`value${suffix}`]: fruit }] },
    ]);
  }
});

test("새 상품 번역은 설명에 일치한 규칙을 읽고 규칙 삭제 후에는 다시 읽는다", async () => {
  await fs.mkdir(path.dirname(ARCHIVE_PATH), { recursive: true });
  await fs.writeFile(ARCHIVE_PATH, JSON.stringify({ cheonyu: [], ccdome: [] }));
  const active = await addTranslationRule(rule("林檎를 사용"));
  const input = { productId: "100", productName: "과일 음료", descriptionKo: "사과\n100%" };
  const seen = [];
  const client = { responses: { parse: async (request) => {
    const { items: [item] } = JSON.parse(request.input[1].content);
    seen.push(item.translationRules);
    assert.equal(item.descriptionKo, input.descriptionKo);
    assert.equal(item.translateDescriptionJa, true);
    assert.equal(item.translateDescriptionEn, true);
    return { output_parsed: { items: [{
      key: item.key,
      nameJa: "果実飲料", nameEn: "Fruit drink",
      descriptionJa: item.translationRules ? "林檎\n100%" : "りんご\n100%",
      descriptionEn: "Apple\n100%",
      options: [],
    }] } };
  } } };
  const options = { sourceMall: "ccdome", client };
  const first = await translateResultData([input], options);
  assert.equal(first.translatedItems[0].descriptionJa, "林檎\n100%");

  await deleteTranslationRule(active.id);
  assert.deepEqual(await listTranslationRules(), []);
  const second = await translateResultData([{ ...input, productId: "101" }], options);
  assert.equal(second.translatedItems[0].descriptionJa, "りんご\n100%");
  const cached = await translateResultData([input], { sourceMall: "ccdome" });
  assert.equal(cached.taskCount, 0);
  assert.equal(cached.translatedItems[0].descriptionJa, "林檎\n100%");
  assert.deepEqual(seen, [[{
    sourceText: active.sourceText, targetLanguage: active.targetLanguage, instruction: active.instruction,
  }], undefined]);
});

test("올리브영 번역은 재사용하는 번역기에서도 요청마다 현재 규칙을 읽는다", async () => {
  let active = [rule("林檎를 사용")];
  const product = { nameKo: "과일 음료", descriptionKo: "사과로 만든 음료", options: [], specs: [] };
  const seen = [];
  const translate = createOliveYoungTranslator({}, {
    readRules: async () => active,
    client: { responses: { parse: async (request) => {
      const { translationRules } = JSON.parse(request.input[1].content);
      seen.push(translationRules);
      return { output_parsed: {
        nameJa: "果実飲料", nameEn: "Fruit drink",
        descriptionJa: "林檎の飲み物", descriptionEn: "Apple drink",
        options: [], specs: [],
      } };
    } } },
  });
  await translate(product);
  active = [];
  await translate(product);
  assert.equal(seen[0][0].instruction, "林檎를 사용");
  assert.equal(seen[1], undefined);
});

test("상세 번역은 영어 옵션 규칙과 스펙 규칙을 적용하고 다시 수집해도 번역을 보존한다", async t => {
  const { readProductArchiveGroups, updateProductArchive } = require("../src/utils/product-archive");
  const source = {
    id: "1000000103", sourceMall: "ccdome", nameKo: "과일 세트",
    options: [{ id: "1", nameKo: "사과" }, { id: "2", nameKo: "포도" }],
    specs: [{ labelKo: "원재료", valueKo: "사과 80%", labelJa: "原材料", valueJa: "사과 80%", sortOrder: 10 }],
  };
  await updateProductArchive([source], { source: "detail" });
  const enRule = await addTranslationRule(rule("Use orchard apple", "en"));
  const jaRule = await addTranslationRule(rule("林檎로 표기"));
  t.after(() => Promise.all([deleteTranslationRule(enRule.id), deleteTranslationRule(jaRule.id)]));

  const translated = await translateResultData([source], {
    collectionMode: "detail", sourceMall: "ccdome",
    client: { responses: { parse: async (request) => {
      const { items: [item] } = JSON.parse(request.input[1].content);
      assert.deepEqual(item.options.map(({ translateEn }) => translateEn), [true, false]);
      assert.deepEqual(item.specs, [{
        index: 0, labelKo: "원재료", valueKo: "사과 80%", translateLabelJa: false,
        translateValueJa: true, translateLabelEn: false, translateValueEn: true,
      }]);
      assert.deepEqual(item.translationRules.map(({ instruction }) => instruction), [jaRule.instruction, enRule.instruction]);
      return { output_parsed: { items: [{
        key: item.key, nameJa: "フルーツセット", nameEn: "Fruit Set",
        options: [{ id: "1", ja: "林檎", en: "Orchard apple" }, { id: "2", ja: "ぶどう", en: "" }],
        specs: [{ index: 0, labelJa: "", valueJa: "林檎 80%", labelEn: "", valueEn: "Orchard apple 80%" }],
      }] } };
    } } },
  });
  assert.deepEqual(translated.translatedItems[0].specs, [{
    labelKo: "원재료", valueKo: "사과 80%", valueJa: "林檎 80%", valueEn: "Orchard apple 80%",
  }]);
  await updateProductArchive([source], { source: "detail" });
  const archived = (await readProductArchiveGroups()).ccdome.find(product => product.id === source.id);
  assert.equal(archived.options[0].name, "林檎");
  assert.equal(archived.options[0].nameJa, "林檎");
  assert.equal(archived.options[0].nameEn, "Orchard apple");
  assert.deepEqual(archived.specs, [{ ...source.specs[0], valueJa: "林檎 80%", valueEn: "Orchard apple 80%" }]);
  const cached = await translateResultData([source], { collectionMode: "detail", sourceMall: "ccdome" });
  assert.equal(cached.taskCount, 0);
});
