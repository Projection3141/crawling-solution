const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { startDesktopWorker, getArchiveApiStatus } = require("../src/archive-api/desktop-worker");
const { collectionError, createProductCollector, createTranslationRuleAdder, workerFile } = require("../src/archive-api/collect-products");
const { startArchiveApi } = require("../src/archive-api/server");
const { requestKey, sealJob } = require("../src/archive-api/worker-credentials");

const job = { site: "ccdome", id: "42", kind: "stock", account: { id: "fixture-id", password: "fixture-password" } };

test("internal worker authenticates requests and accepts only the fixed site/id/action contract", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mall-worker-test-"));
  let count = 0;
  const worker = await startDesktopWorker({ stateDirectory: dir, collectProduct: async ({ site, id }) => {
    count++;
    if (id === "43") throw Object.assign(collectionError("APP_COLLECTION_TIMEOUT"), { lastStage: "stock" });
    return { sourceMall: site, id, options: [] };
  } });
  t.after(async () => { await worker.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const session = JSON.parse(await fs.readFile(workerFile(dir), "utf8"));
  const url = "http://127.0.0.1:" + session.port + "/collect";
  const request = (headers, body) => fetch(url, {
    method: "POST", headers: { "content-type": "application/octet-stream", ...headers },
    body: Buffer.isBuffer(body) ? body : sealJob(session.secret, body),
  });
  const authorized = { authorization: "Bearer " + requestKey(session.secret) };
  assert.equal((await request({}, job)).status, 403);
  assert.equal((await request({ ...authorized, origin: "https://external.example" }, job)).status, 403);
  assert.equal((await request({ ...authorized, "x-forwarded-for": "1.2.3.4" }, job)).status, 403);
  for (const payload of [{ ...job, accountPw: "x" }, { ...job, site: "unknown" }, { ...job, kind: "delete" }]) {
    assert.equal((await request(authorized, payload)).status, 400);
  }
  const corrupt = sealJob(session.secret, job);
  assert.equal(corrupt.includes(Buffer.from(job.account.password)), false);
  corrupt[corrupt.length - 1] ^= 1;
  assert.equal((await request(authorized, corrupt)).status, 400);
  assert.equal(count, 0);
  const collect = createProductCollector({ stateDirectory: dir });
  assert.equal((await collect(job)).id, "42");
  await assert.rejects(collect({ ...job, id: "43" }), { apiCode: "APP_COLLECTION_TIMEOUT", lastStage: "stock" });
  assert.equal(count, 2);
  await fs.writeFile(workerFile(dir), JSON.stringify({ ...session, archiveId: "different-version" }));
  await assert.rejects(collect(job), { apiCode: "APP_ARCHIVE_MISMATCH", statusCode: 503 });
  assert.equal(count, 2);
});

test("disconnect aborts work and a restart discovers the current desktop session", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mall-worker-restart-"));
  const started = Promise.withResolvers();
  const aborted = Promise.withResolvers();
  const server = await startArchiveApi({ publicPort: 0, adminPort: 0, stateDirectory: dir });
  const adminPort = Number(new URL(server.adminUrl).port);
  let latest, backendStopped = false;
  const first = await startDesktopWorker({ stateDirectory: dir, adminPort, collectProduct: ({ signal }) => {
    started.resolve();
    return new Promise((_resolve, reject) => signal.addEventListener("abort", () => {
      aborted.resolve(); reject(signal.reason);
    }, { once: true }));
  } });
  t.after(async () => {
    await first.close();
    await latest?.close();
    if (!backendStopped) await server.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const collect = createProductCollector({ stateDirectory: dir });
  const controller = new AbortController();
  const pending = assert.rejects(collect({ ...job, signal: controller.signal }), { apiCode: "APP_WORKER_DISCONNECTED" });
  await Promise.race([started.promise, pending.then(() => assert.fail("worker request ended before dispatch"))]);
  controller.abort();
  await pending;
  await aborted.promise;
  latest = await startDesktopWorker({ stateDirectory: dir, adminPort,
    collectProduct: ({ site, id }) => ({ sourceMall: site, id, options: [] }) });
  assert.equal((await first.getStatus()).workerConnected, false);
  await first.close();
  assert.equal((await latest.getStatus()).workerConnected, true);
  assert.equal((await collect(job)).id, "42");
  await latest.close();
  assert.deepEqual(await getArchiveApiStatus({ adminPort }), { serverReady: true, workerConnected: false });
  await server.close();
  backendStopped = true;
  assert.deepEqual(await getArchiveApiStatus({ adminPort }), { serverReady: false, workerConnected: false });
});

test("번역 규칙 등록은 로컬 인증과 검증을 적용하고 연결이 끊기면 중단한다", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mall-worker-translation-"));
  const started = Promise.withResolvers();
  const aborted = Promise.withResolvers();
  const input = { sourceText: "사과", targetLanguage: "ja", instruction: "林檎로 표기한다." };
  const rule = { ...input, id: "8a6f2b40-a34c-429a-a9cb-4f108aeb55f5", createdAt: "2026-12-03T00:00:00.000Z" };
  const retranslation = { matched: 1, updated: 1, unchanged: 0, failed: 0, skipped: 0 };
  let calls = 0;
  const worker = await startDesktopWorker({
    stateDirectory: dir,
    collectProduct() { assert.fail("번역 요청은 상품 수집으로 전달하지 않습니다."); },
    async addTranslationRule(value, { signal }) {
      calls++;
      if (value.instruction === "cancel") {
        started.resolve();
        await new Promise((_resolve, reject) => signal.addEventListener("abort", () => {
          aborted.resolve();
          reject(signal.reason);
        }, { once: true }));
      }
      if (value.instruction === "missing profile") {
        throw Object.assign(new Error("private profile details"), { apiCode: "APP_TRANSLATION_PROFILE_REQUIRED" });
      }
      assert.deepEqual(value, input);
      return { rule: { ...rule, privateProfile: "private profile details" }, retranslation, reapplied: false };
    },
  });
  t.after(async () => {
    await worker.close();
    assert.equal(path.dirname(dir), path.resolve(os.tmpdir()));
    assert.ok(path.basename(dir).startsWith("mall-worker-translation-"));
    await fs.rm(dir, { recursive: true, force: true });
  });
  const session = JSON.parse(await fs.readFile(workerFile(dir), "utf8"));
  const endpoint = `http://127.0.0.1:${session.port}/translation-rules`;
  const request = (value, headers) => fetch(endpoint, { method: "POST",
    headers: { "Content-Type": "application/octet-stream", ...headers }, body: sealJob(session.secret, value) });
  assert.equal((await request(input)).status, 403);
  const authorized = { Authorization: `Bearer ${requestKey(session.secret)}` };
  assert.equal((await request({ ...input, openaiApiKey: "ignored" }, authorized)).status, 400);
  assert.equal((await request(job, authorized)).status, 400);
  assert.equal(calls, 0);

  const add = createTranslationRuleAdder({ stateDirectory: dir });
  assert.deepEqual(await add(input), { rule, retranslation, reapplied: false });
  await assert.rejects(add({ ...input, instruction: "missing profile" }), error => {
    assert.equal(error.statusCode, 503);
    assert.equal(error.apiCode, "APP_TRANSLATION_PROFILE_REQUIRED");
    assert.doesNotMatch(error.message, /private profile details/);
    return true;
  });
  const controller = new AbortController();
  const pending = assert.rejects(add({ ...input, instruction: "cancel" }, { signal: controller.signal }),
    { apiCode: "APP_WORKER_DISCONNECTED" });
  await Promise.race([started.promise, pending.then(() => assert.fail("worker request ended before dispatch"))]);
  controller.abort();
  await pending;
  await aborted.promise;
  assert.equal(calls, 3);
});
