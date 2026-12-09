const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const root = require("node:fs").mkdtempSync(path.join(os.tmpdir(), "typed-archives-"));
process.env.PRODUCT_ARCHIVE_DIRECTORY = root;
process.env.PRODUCT_ARCHIVE_VERSION = "9.6.1";
const { ARCHIVE_PATH, COLLECTION_ARCHIVE_PATHS, initializeProductArchives,
  updateProductArchive, updateCheonyuOptionBarcodes } = require("../src/utils/product-archive");
const { EXCHANGE_ARCHIVE_PATH, SHIPPING_ARCHIVE_PATH } = require("../src/utils/archive-types");
const { retainExchangeRates, updateExchangeArchive } = require("../src/utils/exchange-rate-archive");
const { extractShippingRecords, initializeShippingArchive, uploadShippingRecords } = require("../src/shipping-scheduler");
const { createProductUploadScheduler } = require("../src/product-upload-scheduler");
const { getUploadApiUrl, setUploadApiUrl } = require("../src/utils/upload-api-settings");
const { createWonToYenRateScheduler, ensureCurrentRate } = require("../translate/convert");

const read = async file => JSON.parse(await fs.readFile(file, "utf8"));
after(async () => {
  assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
  assert.ok(path.basename(root).startsWith("typed-archives-"));
  await fs.rm(root, { recursive: true, force: true });
});

test("이전 버전에서 통합과 두 몰을 초기화하고, 동시 병합과 저장 중단 후 같은 데이터로 복구한다", async () => {
  const source = { cheonyu: [{ id: "101", nameKo: "천유", options: [{ id: "9", nameKo: "소" }] }],
    ccdome: [{ id: "101", nameKo: "과자" }], other: [] };
  const oldPath = path.join(root, "v9.6.0_archive.json");
  await fs.writeFile(oldPath, JSON.stringify(source));
  const oldRates = [{ date: "261130", rate: "0.1", revRate: "1000" }];
  const oldShipping = [{ id: "OLD", mft_itemName: "이전 배송" }];
  await fs.writeFile(path.join(root, "exchange-rates.json"), JSON.stringify(oldRates));
  await fs.writeFile(path.join(root, "shipping-status.json"), JSON.stringify(oldShipping));
  await initializeProductArchives();
  const folder = path.join(root, "v9.6.1");
  const previous = path.join(root, "v9.6.0");
  assert.deepEqual(await read(ARCHIVE_PATH), source);
  assert.deepEqual(await read(path.join(previous, "collection_cheonyu.json")), source.cheonyu);
  assert.deepEqual(await read(path.join(previous, "collection_ccdome.json")), source.ccdome);
  assert.deepEqual(await read(path.join(folder, "legacy", "exchange-rates.json")), oldRates);
  assert.deepEqual(await read(path.join(folder, "legacy", "shipping-status.json")), oldShipping);
  assert.deepEqual(await read(path.join(folder, "exchange-rates.json")), []);
  assert.deepEqual(await read(path.join(folder, "shipping-status.json")), []);
  await assert.rejects(fs.stat(oldPath), { code: "ENOENT" });
  const expectCopies = async () => {
    const groups = await read(ARCHIVE_PATH);
    for (const [mall, file] of Object.entries(COLLECTION_ARCHIVE_PATHS)) {
      assert.deepEqual(await read(file), groups[mall]);
    }
    assert.deepEqual(groups.other, []);
    return groups;
  };
  await expectCopies();
  await Promise.all([
    updateCheonyuOptionBarcodes([{ productId: "101", optionId: "9", barcode: "0012345678901" }]),
    updateProductArchive([{ id: "101", sourceMall: "ccdome", nameKo: "갱신" }]),
  ]);
  const updated = await expectCopies();
  assert.equal(updated.cheonyu[0].options[0].barcode, "0012345678901");
  assert.equal(updated.ccdome[0].nameKo, "갱신");
  await fs.unlink(COLLECTION_ARCHIVE_PATHS.ccdome);
  await fs.mkdir(COLLECTION_ARCHIVE_PATHS.ccdome);
  await assert.rejects(updateProductArchive([{ id: "102", sourceMall: "cheonyu", nameKo: "신상품" }]));
  await fs.rmdir(COLLECTION_ARCHIVE_PATHS.ccdome);
  await initializeProductArchives();
  assert.equal((await expectCopies()).cheonyu.length, 2);
  assert.deepEqual(await read(path.join(previous, "archive.json")), source);

  // 외부의 구버전 앱이 통합 파일만 갱신한 뒤에도 다음 실행에서 각 몰이 일치해야 한다.
  const latest = await read(ARCHIVE_PATH);
  latest.ccdome[0].nameKo = "구버전에서 갱신";
  await fs.writeFile(ARCHIVE_PATH, JSON.stringify(latest));
  await fs.utimes(COLLECTION_ARCHIVE_PATHS.ccdome, new Date(0), new Date(0));
  await initializeProductArchives();
  assert.deepEqual(await expectCopies(), latest);
});

const rate = { rate: "0.12027", revRate: "831.49" };
const row = date => ({ date, ...rate });

test("환율 만료는 한국 자정과 두 달 뒤 말일을 적용한다", () => {
  const dates = [row("261001"), row("261002")];
  assert.deepEqual(retainExchangeRates(dates, "2026-11-30T14:59:59.999Z"), dates);
  assert.deepEqual(retainExchangeRates(dates, "2026-11-30T15:00:00.000Z"), dates.slice(1));
  assert.equal(retainExchangeRates([row("231231")], "2024-02-28T14:59:59.999Z").length, 1);
  assert.equal(retainExchangeRates([row("231231")], "2024-02-28T15:00:00.000Z").length, 0);
  assert.equal(retainExchangeRates([row("241231")], "2025-02-27T15:00:00.000Z").length, 0);
});

test("새 환율은 첫 정상 조회부터 기록하고 이전 버전에서도 만료분을 정리한다", async () => {
  const previous = path.join(root, "v9.6.0", "exchange-rates.json");
  const old = [row("261001"), row("261002"), row("261130")];
  await fs.writeFile(previous, JSON.stringify(old));
  const now = new Date("2026-12-01T01:30:00+09:00");
  assert.deepEqual(await updateExchangeArchive(now), []);
  assert.deepEqual(await read(previous), old.slice(1));
  await updateExchangeArchive(now, rate);
  await updateExchangeArchive(now, { rate: "1", revRate: "100" });
  assert.deepEqual(await read(EXCHANGE_ARCHIVE_PATH), [row("261201")]);
  assert.deepEqual(await updateExchangeArchive(new Date("2027-02-01T00:00:00+09:00")), []);
  assert.deepEqual(await read(previous), []);
});

test("배송 파일과 HTTP 본문은 기존 KSE 운송 ID·품목명 배열과 일치한다", async t => {
  const records = extractShippingRecords({ rows: [
    { id: "B", mft_itemName: " 상품 ", address: "제외" }, { id: "B", mft_itemName: "상품" },
    { id: "B", mft_itemName: "다른 품목" }, { id: "A", mft_itemName: "신규" },
  ] });
  assert.equal(records.length, 3);
  await initializeShippingArchive();
  assert.deepEqual(await read(SHIPPING_ARCHIVE_PATH), []);
  const fetch = globalThis.fetch;
  const originalUrl = getUploadApiUrl();
  setUploadApiUrl("https://fixture.invalid/shipping");
  t.after(() => { globalThis.fetch = fetch; setUploadApiUrl(originalUrl); });
  globalThis.fetch = async (_url, init) => {
    assert.deepEqual(JSON.parse(init.body), { type: "배송상태 아카이브", data: records });
    assert.deepEqual(await read(SHIPPING_ARCHIVE_PATH), records);
    return { ok: false, status: 503, text: async () => "" };
  };
  await assert.rejects(uploadShippingRecords(records), /503/);
  await initializeShippingArchive();
  assert.deepEqual(await read(SHIPPING_ARCHIVE_PATH), records);
  await uploadShippingRecords(records.slice(-1), async data => {
    assert.deepEqual(data, await read(SHIPPING_ARCHIVE_PATH));
  });
  assert.deepEqual(await read(SHIPPING_ARCHIVE_PATH), records.slice(-1));
});

async function until(predicate) {
  for (let attempt = 0; attempt < 10000; attempt++) {
    if (predicate()) return;
    await new Promise(setImmediate);
  }
  assert.fail("전송 완료 대기 초과");
}

test("환율·배송은 독립 설정으로 복원하고 재시도 시 만료된 환율은 보내지 않는다", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-30T10:00:00Z") });
  const statePath = path.join(root, "queue.json");
  const calls = [];
  const options = { statePath, getDestination: () => "https://fixture.invalid/",
    uploadProducts: async (data, { type }) => calls.push({ type, data }) };
  const first = createProductUploadScheduler(options);
  await first.start();
  await first.setEnabled(false);
  const rates = [row("261001"), row("261130")];
  const shipping = [{ id: "1", mft_itemName: "품목" }];
  await first.notifyExchangeRates(rates);
  await first.notifyShippingRecords(shipping);
  first.stop();
  assert.deepEqual(calls, []);
  t.mock.timers.setTime(Date.parse("2026-12-01T00:00:00+09:00"));
  const second = createProductUploadScheduler(options);
  t.after(() => second.stop());
  await second.start();
  second.setShippingEnabled(true);
  await until(() => !second.getState("shipping").pending);
  assert.deepEqual(calls, [{ type: "배송상태 아카이브", data: shipping }]);
  await second.setEnabled(true);
  await until(() => !second.getState().pending);
  await second.notifyExchangeRates(rates.slice(1));
  assert.deepEqual(calls[1], { type: "환율 아카이브", data: rates.slice(1) });
  assert.equal(calls.length, 2);
  await second.notifyExchangeRates([]);
  await until(() => !second.getState().pending);
  assert.deepEqual(calls[2], { type: "환율 아카이브", data: [] });
  assert.deepEqual((await read(statePath)).pending, {});
});

test("환율 스케줄러는 자정 이후에 시작해도 첫 정상 조회값을 저장해 전송기에 전달한다", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-03T10:20:00+09:00") });
  await fs.writeFile(EXCHANGE_ARCHIVE_PATH, JSON.stringify([row("261001"), row("261201")]));
  const fetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = fetch; });
  globalThis.fetch = async () => ({ ok: true, text: async () =>
    'var _data = {"REC_FXD":[{"CURR_CODE":"JPY","CASH_BUY":"1000","UNIT_PRICE":"100"}]};' });
  let snapshot;
  const scheduler = createWonToYenRateScheduler({ onArchiveSaved: records => { snapshot = records; } });
  t.after(() => scheduler.stop());
  scheduler.start();
  await scheduler.runNow();
  assert.deepEqual(snapshot, [row("261201"), { date: "261203", rate: "0.10000", revRate: "1000.00" }]);
  assert.deepEqual(await read(EXCHANGE_ARCHIVE_PATH), snapshot);
  // 다음 날 정기 타이머보다 상품 가격 환산 요청이 먼저 환율을 관측할 때도 기록한다.
  t.mock.timers.setTime(Date.parse("2026-12-04T00:00:00+09:00"));
  await ensureCurrentRate();
  assert.equal(snapshot.at(-1).date, "261204");
  assert.deepEqual(await read(EXCHANGE_ARCHIVE_PATH), snapshot);
});

test("다섯 유형 모두 서버가 받는 JSON의 data가 해당 로컬 아카이브와 같다", async t => {
  const filesByType = { "통합 아카이브": ARCHIVE_PATH, "수집(천유) 아카이브": COLLECTION_ARCHIVE_PATHS.cheonyu,
    "수집(과자) 아카이브": COLLECTION_ARCHIVE_PATHS.ccdome, "환율 아카이브": EXCHANGE_ARCHIVE_PATH,
    "배송상태 아카이브": SHIPPING_ARCHIVE_PATH };
  await fs.writeFile(ARCHIVE_PATH, JSON.stringify({ cheonyu: [{ id: "7" }], ccdome: [{ id: "7" }], other: [] }));
  await updateProductArchive([]);
  await fs.writeFile(EXCHANGE_ARCHIVE_PATH, "[]");
  const rates = await updateExchangeArchive(new Date(), rate);
  const calls = [];
  const observed = [];
  const fetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = fetch; });
  globalThis.fetch = async (url, init) => {
    calls.push(JSON.parse(init.body));
    observed.push({ url, method: init.method });
    return { ok: true, status: 200, text: async () => "{}" };
  };
  const destination = "https://fixture.invalid/five-archives";
  const scheduler = createProductUploadScheduler({ statePath: path.join(root, "all-types.json"),
    getDestination: () => destination });
  t.after(() => scheduler.stop());
  await scheduler.start();
  scheduler.setShippingEnabled(true);
  for (const mall of ["cheonyu", "ccdome"]) {
    await scheduler.notifyCollectionCompleted(mall);
    await until(() => !scheduler.getState().pending);
  }
  await scheduler.notifyExchangeRates(rates);
  const shipment = [{ id: "10", mft_itemName: "상품" }];
  await uploadShippingRecords(shipment, data => scheduler.notifyShippingRecords(data));
  await until(() => !scheduler.getState().pending && !scheduler.getState("shipping").pending);
  assert.deepEqual(calls.map(body => body.type), [
    "통합 아카이브", "수집(천유) 아카이브", "통합 아카이브", "수집(과자) 아카이브", "환율 아카이브", "배송상태 아카이브",
  ]);
  assert.ok(observed.every(request => request.url === destination && request.method === "POST"));
  for (const body of calls) assert.deepEqual(body, { type: body.type, data: await read(filesByType[body.type]) });
});
