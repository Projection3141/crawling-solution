const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { execFile, spawn } = require("node:child_process");
const { once } = require("node:events");
const { promisify } = require("node:util");

const root = require("node:fs").mkdtempSync(path.join(os.tmpdir(), "archive-api-test-"));
process.env.PRODUCT_ARCHIVE_DIRECTORY = root;
process.env.PRODUCT_ARCHIVE_VERSION = "9.8.0";
const { ARCHIVE_PATH, COLLECTION_ARCHIVE_PATHS, createArchiveProduct, updateArchiveInventory,
  lookupArchiveProducts } = require("../src/utils/product-archive");
const modulePath = require.resolve("../src/utils/product-archive");
const childRun = promisify(execFile);
const match = { site: "cheonyu", id: "001" };

before(async () => {
  await fs.mkdir(path.dirname(ARCHIVE_PATH), { recursive: true });
  await fs.writeFile(ARCHIVE_PATH, JSON.stringify({
    cheonyu: [{ productId: "earlier", vendorExtra: { color: "blue" }, options: { x: { optionId: "x", vendorNote: "small" } } }],
    ccdome: [{ id: "other", futureField: ["keep"] }],
  }));
});

after(async () => {
  assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
  assert.ok(path.basename(root).startsWith("archive-api-test-"));
  await fs.rm(root, { recursive: true, force: true });
});

test("사이트별 같은 ID, 옵션별 재고, 미확인/품절 상태가 등록·수정 후 보존된다", async () => {
  const initial = await createArchiveProduct(match.site, match.id, {
    nameKo: "옵션 상품", stockQuantity: 12, isSoldOut: false,
    options: [{ id: "__proto__", stockQuantity: null }, { id: "constructor", stockQuantity: 12, isSoldOut: false }],
  });
  const second = await createArchiveProduct("ccdome", match.id, { nameKo: "다른 상품" });
  await assert.rejects(createArchiveProduct(match.site, match.id, {}), { statusCode: 409 });
  await assert.rejects(updateArchiveInventory(match.site, "unknown", { stockQuantity: 0 }), { statusCode: 404 });
  await assert.rejects(updateArchiveInventory(match.site, match.id, {
    isSoldOut: true, options: [{ id: "missing", stockQuantity: 13 }],
  }), { statusCode: 404 });
  const [prior] = await lookupArchiveProducts([match]);
  assert.deepEqual(prior, initial);
  prior.nameKo = "local mutation";
  assert.deepEqual(await lookupArchiveProducts([match, { site: "ccdome", id: match.id }, { ...match, id: "no" }]),
    [initial, second, null]);
  const updated = await updateArchiveInventory(match.site, match.id, {
    isSoldOut: true, options: [{ id: "__proto__", stockQuantity: 0, isSoldOut: true }],
  });
  assert.equal(updated.stockQuantity, 12);
  assert.equal(updated.saleStatus, "SOLD_OUT");
  assert.deepEqual(updated.options[1], initial.options[1]);
  assert.equal(updated.options[0].stockQuantity, 0);
  assert.equal(updated.options[0].status, "SOLD_OUT");
  assert.deepEqual(await updateArchiveInventory(match.site, match.id, { isSoldOut: true }), updated);
  const depleted = await updateArchiveInventory(match.site, match.id, { stockQuantity: 0 });
  assert.equal(depleted.stockStatus, "OUT_OF_STOCK");
  const unknown = await updateArchiveInventory(match.site, match.id, { stockQuantity: null });
  assert.equal(unknown.stockStatus, "");
  assert.equal(unknown.stockQuantity, null);
  assert.equal(unknown.saleStatus, "SOLD_OUT");
  const legacy = await updateArchiveInventory(match.site, "earlier", { options: [{ id: "x", stockQuantity: 1 }] });
  assert.equal(legacy.options[0].stockQuantity, 1);
  const stored = JSON.parse(await fs.readFile(ARCHIVE_PATH, "utf8"));
  assert.deepEqual(stored.cheonyu[0].vendorExtra, { color: "blue" });
  assert.deepEqual(stored.cheonyu[0].options, { x: { optionId: "x", vendorNote: "small", stockQuantity: 1 } });
  assert.deepEqual(stored.ccdome[0], { id: "other", futureField: ["keep"] });
});

test("동시 프로세스 등록·수집 병합은 변경을 잃지 않고 외부 갱신이 조회 캐시에 반영된다", async () => {
  const childScript = `
    const archive = require(process.argv[1]);
    const id = process.argv[2];
    (async () => {
      await archive.createArchiveProduct("ccdome", id, { nameKo: id });
      await archive.updateProductArchive([{ sourceMall: "cheonyu", id, nameKo: id }]);
    })().catch(e => { console.error(e); process.exitCode = 1; });
  `;
  const ids = Array.from({ length: 5 }, (_, i) => String(100 + i));
  const requests = ids.flatMap(id => ["ccdome", "cheonyu"].map(site => ({ site, id })));
  assert.ok((await lookupArchiveProducts(requests)).every(value => value === null));
  await Promise.all(ids.map(id => childRun(process.execPath, ["-e", childScript, modulePath, id], { timeout: 20_000 })));
  assert.deepEqual((await lookupArchiveProducts(requests)).map(({ id, sourceMall }) => ({ id, site: sourceMall })),
    requests);
  const grouped = JSON.parse(await fs.readFile(ARCHIVE_PATH, "utf8"));
  for (const [site, file] of Object.entries(COLLECTION_ARCHIVE_PATHS)) {
    assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")), grouped[site]);
  }
  const sameKey = `
    require(process.argv[1]).createArchiveProduct("ccdome", "same", { nameKo: "같은 요청" })
      .then(() => console.log(201), error => console.log(error.statusCode));
  `;
  const attempts = await Promise.all(ids.slice(0, 2).map(() =>
    childRun(process.execPath, ["-e", sameKey, modulePath], { timeout: 20_000 })));
  assert.deepEqual(attempts.map(({ stdout }) => stdout.trim()).sort(), ["201", "409"]);
});

test("잠금을 소유한 프로세스를 강제 종료하면 다음 조회가 즉시 복구된다", { timeout: 10_000 }, async t => {
  const worker = spawn(process.execPath, ["-e", `
    const { createArchiveLock } = require(process.argv[1]);
    createArchiveLock(process.env.PRODUCT_ARCHIVE_DIRECTORY)(() => {
      process.send("locked");
      return new Promise(() => {});
    });
  `, require.resolve("../src/utils/archive-lock")], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
  t.after(() => { if (worker.exitCode === null && !worker.killed) worker.kill(); });
  await once(worker, "message");
  let completed = false;
  const pending = lookupArchiveProducts([{ ...match, id: "no" }]).then(result => { completed = true; return result; });
  await new Promise(resolve => setTimeout(resolve, 140));
  assert.equal(completed, false);
  worker.kill("SIGKILL");
  assert.deepEqual(await pending, [null]);
});
