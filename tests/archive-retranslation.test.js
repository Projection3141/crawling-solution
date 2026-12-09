const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const root = require("node:fs").mkdtempSync(path.join(os.tmpdir(), "archive-retranslation-"));
process.env.PRODUCT_ARCHIVE_DIRECTORY = root;
const { ARCHIVE_PATH, COLLECTION_ARCHIVE_PATHS, initializeProductArchives, mergeCollectedArchiveProduct,
  retranslateArchiveProducts, updateProductArchive } = require("../src/utils/product-archive");
const { retranslateProductTexts } = require("../translate/translate");

const rule = { sourceText: "사과", targetLanguage: "ja", instruction: "사과를 林檎로 표기한다" };
const read = async (file) => JSON.parse(await fs.readFile(file, "utf8"));
const seed = async (groups) => {
  await fs.mkdir(path.dirname(ARCHIVE_PATH), { recursive: true });
  await fs.writeFile(ARCHIVE_PATH, JSON.stringify(groups));
};
const assertMirrors = async (groups) => {
  for (const [mall, file] of Object.entries(COLLECTION_ARCHIVE_PATHS)) {
    assert.deepEqual(await read(file), groups[mall]);
  }
};

after(async () => {
  assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
  assert.ok(path.basename(root).startsWith("archive-retranslation-"));
  await fs.rm(root, { recursive: true, force: true });
});

test("이름과 설명을 검색하고 통합·수집 아카이브의 지정 언어만 갱신한다", async () => {
  const groups = {
    cheonyu: [{ id: "101", nameKo: "사과 젤리", nameJa: "りんごゼリー", nameEn: "Apple gummy",
      descriptionKo: "상큼해요\n\n젤리예요", descriptionJa: "爽やかです", descriptionEn: "Refreshingly fruity",
      stockQuantity: 5, options: [{ id: "1", nameKo: "사과", nameJa: "りんご" }], legacyField: true }],
    ccdome: [{ id: "101", nameKo: "과일 음료", nameEn: "Fruit drink", descriptionKo: "사과 향 음료" },
      { id: "102", nameKo: "포도", descriptionJa: "林檎", nameJa: "ぶどう" }],
  };
  await seed(groups);
  let prepared = 0;
  const stats = await retranslateArchiveProducts(rule, async (inputs, language) => {
    assert.equal(language, "ja");
    assert.deepEqual(inputs, [
      { key: "cheonyu:101", nameKo: "사과 젤리", descriptionKo: "상큼해요\n\n젤리예요",
        options: [{ index: 0, nameKo: "사과" }] },
      { key: "ccdome:101", nameKo: "과일 음료", descriptionKo: "사과 향 음료" },
    ]);
    return [
      { key: "cheonyu:101", nameJa: "林檎ゼリー", descriptionJa: "爽やか\n\nゼリーです", nameEn: "Ignored",
        options: [{ index: 0, nameJa: "林檎" }] },
      { key: "ccdome:101", nameJa: "果実飲料", descriptionJa: "林檎風味の飲料" },
    ];
  }, { beforeCommit: async () => {
    assert.deepEqual(await read(ARCHIVE_PATH), groups);
    prepared++;
  } });

  assert.equal(prepared, 1);
  assert.deepEqual(stats, { matchedProductCount: 2, updatedProductCount: 2, unchangedProductCount: 0,
    failedProductCount: 0, skippedProductCount: 0 });
  const saved = await read(ARCHIVE_PATH);
  assert.deepEqual(saved.cheonyu[0], { ...groups.cheonyu[0], nameJa: "林檎ゼリー", descriptionJa: "爽やか\n\nゼリーです",
    options: [{ ...groups.cheonyu[0].options[0], name: "林檎", nameJa: "林檎" }] });
  assert.deepEqual(saved.ccdome, [
    { ...groups.ccdome[0], nameJa: "果実飲料", descriptionJa: "林檎風味の飲料" }, groups.ccdome[1],
  ]);
  await assertMirrors(saved);
});

test("옵션명이나 스펙에만 검색어가 있으면 기존 번역 및 다른 옵션은 유지한다", async () => {
  const options = {
    "117341": { id: "117341", name: "ぶどう", nameKo: "포도", nameJa: "ぶどう", stockQuantity: 2 },
    "117342": { id: "117342", name: "りんご", ko: "사과", nameJa: "りんご", nameEn: "Apple",
      stockQuantity: 9, barcode: "8800293774440" },
  };
  const specs = [
    { labelKo: "맛", labelJa: "味", valueKo: "사과", valueJa: "りんご", sortOrder: 10 },
    { labelKo: "사과 등급", labelJa: "りんご等級", valueKo: "특", valueJa: "特", sortOrder: 20 },
  ];
  const groups = {
    cheonyu: [{ id: "92664", nameKo: "아크릴 키링", nameJa: "アクリルキーホルダー", descriptionJa: "キーホルダーです", options }],
    ccdome: [{ id: "1000000101", nameKo: "과일 음료", nameJa: "果実飲料", specs }],
  };
  await seed(groups);
  const result = await retranslateArchiveProducts(rule, async (inputs, language) => {
    assert.equal(language, "ja");
    assert.deepEqual(inputs, [
      { key: "cheonyu:92664", nameKo: "", descriptionKo: "", options: [{ index: 1, nameKo: "사과" }] },
      { key: "ccdome:1000000101", nameKo: "", descriptionKo: "", specs: [
        { index: 0, labelKo: "", valueKo: "사과" }, { index: 1, labelKo: "사과 등급", valueKo: "" },
      ] },
    ]);
    return retranslateProductTexts(inputs, { targetLanguage: language, rules: [rule],
      client: { responses: { parse: async request => {
        const { items } = JSON.parse(request.input[1].content);
        assert.deepEqual(items, inputs.map(input => ({ ...input, translationRules: [rule] })));
        return { output_parsed: { items: [
          { key: "cheonyu:92664", name: "", description: "", options: [{ index: 1, name: "林檎" }], specs: [] },
          { key: "ccdome:1000000101", name: "", description: "", options: [], specs: [
            { index: 0, label: "無視", value: "林檎" }, { index: 1, label: "林檎等級", value: "無視" },
          ] },
        ] } };
      } } },
    });
  });
  assert.equal(result.updatedProductCount, 2);
  const saved = await read(ARCHIVE_PATH);
  assert.deepEqual(saved.cheonyu[0], { ...groups.cheonyu[0], options: {
    ...options, "117342": { ...options["117342"], name: "林檎", nameJa: "林檎" },
  } });
  assert.deepEqual(saved.ccdome[0], { ...groups.ccdome[0], specs: [
    { ...specs[0], valueJa: "林檎" }, { ...specs[1], labelJa: "林檎等級" },
  ] });
  await assertMirrors(saved);
});

test("옵션 원문이 재번역 중 변경되면 새 원문을 다시 요청하고 영문 별칭만 갱신한다", async () => {
  await seed({ cheonyu: [{ id: "109", nameKo: "키링", options: [{ id: "1", nameKo: "사과",
    nameJa: "林檎", name: "林檎", nameEn: "Apple" }] }], ccdome: [] });
  const requests = [];
  const result = await retranslateArchiveProducts({ ...rule, targetLanguage: "en" }, async ([{ key, options }]) => {
    requests.push(options[0].nameKo);
    if (requests.length === 1) await mergeCollectedArchiveProduct("cheonyu", "109", {
      options: [{ id: "1", nameKo: "빨간 사과", stockQuantity: 7 }],
    });
    return [{ key, options: [{ index: 0, nameEn: requests.length === 1 ? "Apple" : "Red apple" }] }];
  });
  assert.deepEqual(requests, ["사과", "빨간 사과"]);
  assert.equal(result.updatedProductCount, 1);
  const saved = await read(ARCHIVE_PATH);
  assert.equal(saved.cheonyu[0].options[0].name, "林檎");
  assert.equal(saved.cheonyu[0].options[0].nameJa, "林檎");
  assert.equal(saved.cheonyu[0].options[0].nameEn, "Red apple");
  assert.equal(saved.cheonyu[0].options[0].stockQuantity, 7);
  await assertMirrors(saved);
});

test("스펙 번역은 상세 재수집에서도 원문이 동일한 필드만 보존한다", async () => {
  const id = "1000000201";
  const rawSpec = { labelKo: "사과 원료", valueKo: "사과", labelJa: "原料", valueJa: "사과", sortOrder: 10 };
  await seed({ cheonyu: [], ccdome: [{ id, specs: [rawSpec] }] });
  const localizations = { labelJa: "林檎原料", valueJa: "林檎", labelEn: "Apple ingredient", valueEn: "Apple" };
  await updateProductArchive([{ id, sourceMall: "ccdome", specs: [{ labelKo: rawSpec.labelKo, valueKo: rawSpec.valueKo,
    ...localizations }] }], { source: "translation" });
  const [{ specs: savedSpecs }] = (await read(ARCHIVE_PATH)).ccdome;
  assert.deepEqual(savedSpecs, [{ ...rawSpec, ...localizations }]);

  await updateProductArchive([{ id, sourceMall: "ccdome", specs: [{ ...rawSpec, sortOrder: 20 }] }], { source: "detail" });
  const [{ specs: recrawledSpecs }] = (await read(ARCHIVE_PATH)).ccdome;
  assert.deepEqual(recrawledSpecs, [{ ...rawSpec, ...localizations, sortOrder: 20 }]);

  const updated = await mergeCollectedArchiveProduct("ccdome", id, {
    specs: [{ ...rawSpec, valueKo: "빨간 사과", valueJa: "빨간 사과" }],
  });
  assert.deepEqual(updated.specs, [{ ...rawSpec, valueKo: "빨간 사과", valueJa: "빨간 사과",
    labelJa: localizations.labelJa, labelEn: localizations.labelEn }]);
});

test("번역 중 바뀐 원문을 재시도하고 재고 등 기존 필드를 보존한다", async () => {
  await seed({ cheonyu: [{ id: "103", nameKo: "사과 주스", stockQuantity: 4 }], ccdome: [] });
  await initializeProductArchives();
  await fs.unlink(COLLECTION_ARCHIVE_PATHS.cheonyu);
  const requests = [];
  const stats = await retranslateArchiveProducts(rule, async ([input]) => {
    requests.push(input.nameKo);
    if (requests.length === 1) {
      await mergeCollectedArchiveProduct("cheonyu", "103", { nameKo: "사과 탄산 주스", stockQuantity: 21 });
    }
    return [{ key: input.key, nameJa: requests.length === 1 ? "林檎ジュース" : "林檎ソーダ" }];
  });
  assert.deepEqual(requests, ["사과 주스", "사과 탄산 주스"]);
  assert.equal(stats.updatedProductCount, 1);
  assert.equal(stats.failedProductCount, 0);
  const saved = await read(ARCHIVE_PATH);
  assert.equal(saved.cheonyu[0].nameJa, "林檎ソーダ");
  assert.equal(saved.cheonyu[0].stockQuantity, 21);
  await assertMirrors(saved);
});

test("번역 누락은 성공 건과 따로 집계하고 전체 실패 시 등록과 변경을 건너뛴다", async () => {
  const groups = { cheonyu: [{ id: "104", nameKo: "사과 칩", nameEn: "Apple chips" },
    { id: "105", nameKo: "사과 잼", nameEn: "Apple jam" }], ccdome: [] };
  await seed(groups);
  const enRule = { ...rule, targetLanguage: "en" };
  let prepared = 0;
  const beforeCommit = async () => { prepared++; };
  await assert.rejects(retranslateArchiveProducts(enRule, async () => [], { beforeCommit }), /적용할 수 있는 번역 결과/);
  assert.equal(prepared, 0);
  assert.deepEqual(await read(ARCHIVE_PATH), groups);

  const counts = await retranslateArchiveProducts(enRule, async ([first]) => [
    { key: first.key, nameEn: "Orchard apple chips" },
  ], { beforeCommit });
  assert.deepEqual(counts, { matchedProductCount: 2, updatedProductCount: 1, unchangedProductCount: 0,
    failedProductCount: 1, skippedProductCount: 0 });
  const saved = await read(ARCHIVE_PATH);
  assert.deepEqual(saved.cheonyu, [{ ...groups.cheonyu[0], nameEn: "Orchard apple chips" }, groups.cheonyu[1]]);
  await assertMirrors(saved);

  const empty = await retranslateArchiveProducts({ ...rule, sourceText: "포도" }, async () => {
    assert.fail("검색 결과가 없으면 번역 요청을 보내지 않아야 합니다.");
  }, { beforeCommit });
  assert.equal(empty.matchedProductCount, 0);
  assert.equal(prepared, 2);
});

test("통합본 적용 이후 수집 파일 오류를 기록하고 다음 아카이브 초기화에서 복구한다", async () => {
  await seed({ cheonyu: [{ id: "106", nameKo: "사과 차" }], ccdome: [] });
  await initializeProductArchives();
  const mirror = COLLECTION_ARCHIVE_PATHS.cheonyu;
  const stats = await retranslateArchiveProducts(rule, async ([input]) => [
    { key: input.key, nameJa: "林檎茶" },
  ], { beforeCommit: async () => {
    await fs.unlink(mirror);
    await fs.mkdir(mirror);
  } });
  assert.equal(stats.updatedProductCount, 1);
  assert.equal(stats.collectionSyncPending, true);
  assert.ok((await fs.stat(`${ARCHIVE_PATH}.sync`)).isFile());

  const saved = await read(ARCHIVE_PATH);
  assert.equal(saved.cheonyu[0].nameJa, "林檎茶");
  await fs.rmdir(mirror);
  await initializeProductArchives();
  await assertMirrors(saved);
  await assert.rejects(fs.stat(`${ARCHIVE_PATH}.sync`), { code: "ENOENT" });
});
