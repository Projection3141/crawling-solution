const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { setTimeout: delay } = require("node:timers/promises");

async function waitFor(predicate) {
  for (let attempt = 0; attempt < 300 && !predicate(); attempt++) await delay(10);
  assert.ok(predicate(), "운송정보 처리 대기 시간 초과");
}

test("KSE API는 자동 전송 설정을 적용하고 OFF에서도 백엔드 확인 후 1회 전송 응답을 보낸다", { timeout: 15_000 }, async t => {
  const stateDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "archive-api-shipping-"));
  process.env.PRODUCT_ARCHIVE_DIRECTORY = path.join(stateDirectory, "archive");
  const { startArchiveApi } = require("../src/archive-api/server");
  const { startDesktopWorker } = require("../src/archive-api/desktop-worker");
  const { createTokenStore } = require("../src/archive-api/tokens");
  const { createShippingScheduler, uploadShippingRecords } = require("../src/shipping-scheduler");
  const { createProductUploadScheduler } = require("../src/product-upload-scheduler");
  const { SHIPPING_ARCHIVE_PATH } = require("../src/utils/archive-types");

  const uploads = [];
  const backend = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    uploads.push({ method: request.method, payload: JSON.parse(Buffer.concat(chunks).toString("utf8")), reply(data) {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify(data));
    } });
  });
  let api, worker, uploader, scheduler;
  t.after(async () => {
    scheduler?.stop();
    uploader?.stop();
    await worker?.close();
    await api?.close();
    if (backend.listening) {
      const closed = new Promise(resolve => backend.close(resolve));
      backend.closeAllConnections();
      await closed;
    }
    await fs.rm(stateDirectory, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => backend.once("error", reject).listen(0, "127.0.0.1", resolve));
  api = await startArchiveApi({ publicPort: 0, adminPort: 0, stateDirectory });
  const tokens = createTokenStore(path.join(stateDirectory, "tokens"));
  const { token: read } = await tokens.issue({ name: "읽기", scope: "read" });
  const { token: write } = await tokens.issue({ name: "쓰기", scope: "write" });
  const auto = "auto-send";
  const once = "collect-and-send";
  const request = (action, { token = write, method = "POST", input, query = "", signal } = {}) =>
    fetch(`${api.publicUrl}/api/v1/kse/shipping/${action}${query}`, {
      method, headers: {
        ...(token && { Authorization: "Bearer " + token }),
        ...(input !== undefined && { "Content-Type": "application/json" }),
      },
      body: input === undefined ? undefined : JSON.stringify(input),
      signal,
    });
  const offline = await request(once);
  assert.equal(offline.status, 503);
  assert.equal((await offline.json()).error.code, "APP_WORKER_DISCONNECTED");

  uploader = createProductUploadScheduler({ statePath: path.join(stateDirectory, "uploads.json"),
    getDestination: () => `http://127.0.0.1:${backend.address().port}/upload` });
  await uploader.start();
  const records = id => [{ id: String(id), mft_itemName: "테스트 품목" }];
  let collected = 0;
  scheduler = createShippingScheduler({
    profileDirectory: path.join(stateDirectory, "profile"),
    enqueue: data => uploader.notifyShippingRecords(data),
    sendOnce: (data, options) => uploader.sendShippingRecordsOnce(data, options),
    onEnabledChanged: enabled => uploader.setShippingEnabled(enabled),
    collectShipping: async (_, { enqueue, signal }) => {
      const data = records(++collected);
      await uploadShippingRecords(data, enqueue, signal);
      return { count: data.length };
    },
  });
  scheduler.start();
  worker = await startDesktopWorker({ stateDirectory, collectProduct: () => assert.fail("KSE API must not collect products"),
    shipping: {
      setAutoSend: scheduler.setEnabled,
      collectAndSend: scheduler.collectAndSend,
    },
  });

  for (const action of [auto, once]) {
    assert.equal((await request(action, { token: null })).status, 401);
    assert.equal((await request(action, { token: read })).status, 403);
    const wrongMethod = await request(action, { method: "GET" });
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.get("allow"), "POST");
    assert.equal((await request(action, { query: "?enabled=true" })).status, 400);
  }
  for (const input of [{}, { enabled: "true" }, { enabled: true, account: "unused" }, null]) {
    assert.equal((await request(auto, { input })).status, 400);
  }
  assert.equal((await request(once, { input: {} })).status, 400);
  assert.equal(collected, 0);

  let firstFinished = false;
  const first = request(once).then(response => { firstFinished = true; return response; });
  await waitFor(() => uploads.length === 1);
  assert.equal(uploads[0].method, "POST");
  assert.deepEqual(uploads[0].payload, { type: "배송상태 아카이브", data: records(1) });
  assert.deepEqual(JSON.parse(await fs.readFile(SHIPPING_ARCHIVE_PATH, "utf8")), records(1));
  const busy = await request(once);
  assert.equal(busy.status, 409);
  assert.equal((await busy.json()).error.code, "APP_SHIPPING_BUSY");
  assert.equal(firstFinished, false);
  uploads[0].reply({ success: true });
  const done = await first;
  assert.equal(done.status, 200);
  assert.deepEqual(await done.json(), { data: { count: 1 } });
  assert.equal(scheduler.getState().nextRunAt, null);

  const toggle = async enabled => {
    const response = await request(auto, { input: { enabled } });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { data: { enabled } });
  };
  await toggle(true);
  await waitFor(() => uploads.length === 2 && scheduler.getState().nextRunAt !== null);
  const nextRunAt = scheduler.getState().nextRunAt;
  await toggle(true);
  assert.equal(scheduler.getState().nextRunAt, nextRunAt);
  assert.equal(collected, 2);
  await toggle(false);
  assert.equal(scheduler.getState().nextRunAt, null);
  assert.equal(uploader.getState("shipping").enabled, false);

  const failedUpload = request(once);
  await waitFor(() => collected === 3);
  assert.equal(uploads.length, 2);
  uploads[1].reply({ success: true });
  await waitFor(() => uploads.length === 3);
  assert.deepEqual(uploads[2].payload.data, records(3));
  uploads[2].reply({ success: false, message: "fixture backend internal error" });
  const failed = await failedUpload;
  assert.equal(failed.status, 502);
  const { error } = await failed.json();
  assert.equal(error.code, "APP_SHIPPING_UPLOAD_FAILED");
  assert.doesNotMatch(error.message, /fixture backend internal error/);
  assert.equal(uploader.getState("shipping").pending, true);
  assert.equal(uploader.getState("shipping").nextRetryAt, null);

  const replacement = request(once);
  await waitFor(() => uploads.length === 4);
  assert.deepEqual(uploads[3].payload.data, records(4));
  uploads[3].reply({ success: true });
  assert.equal((await replacement).status, 200);
  assert.equal(uploader.getState("shipping").pending, false);
  assert.equal(scheduler.getState().enabled, false);

  const controller = new AbortController();
  const cancelled = request(once, { signal: controller.signal });
  await waitFor(() => uploads.length === 5);
  controller.abort();
  await assert.rejects(cancelled, { name: "AbortError" });
  await waitFor(() => !scheduler.getState().running && !uploader.getState("shipping").running);
  assert.equal(uploader.getState("shipping").nextRetryAt, null);
});
