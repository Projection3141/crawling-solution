const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { startArchiveApi } = require("../src/archive-api/server");
const { startDesktopWorker } = require("../src/archive-api/desktop-worker");
const { createTokenStore } = require("../src/archive-api/tokens");

test("자동생성 시작은 쓰기 토큰과 앱의 활성화 확인을 요구한다", async t => {
  const prefix = "archive-api-auto-signup-start-";
  const stateDirectory = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  const server = await startArchiveApi({ publicPort: 0, adminPort: 0, stateDirectory });
  let worker;
  t.after(async () => {
    await worker?.close();
    await server.close();
    assert.equal(path.dirname(stateDirectory), path.resolve(os.tmpdir()));
    assert.ok(path.basename(stateDirectory).startsWith(prefix));
    await fs.rm(stateDirectory, { recursive: true, force: true });
  });

  const tokens = createTokenStore(path.join(stateDirectory, "tokens"));
  const { token: read } = await tokens.issue({ name: "읽기", scope: "read" });
  const { token: write } = await tokens.issue({ name: "쓰기", scope: "write" });
  const url = server.publicUrl + "/api/v1/cheonyu/auto-signup/start";
  const request = (token, { method = "POST", input, query = "" } = {}) => fetch(url + query, {
    method,
    headers: {
      ...(token && { Authorization: "Bearer " + token }),
      ...(input !== undefined && { "Content-Type": "application/json" }),
    },
    body: input === undefined ? undefined : JSON.stringify(input),
  });

  const offline = await request(write);
  assert.equal(offline.status, 503);
  assert.equal((await offline.json()).error.code, "APP_WORKER_DISCONNECTED");

  const received = [];
  let result = { code: "APP_AUTO_SIGNUP_TARGET_REQUIRED" };
  worker = await startDesktopWorker({
    stateDirectory,
    collectProduct: () => assert.fail("자동생성은 상품 수집을 호출하지 않습니다."),
    startAutoSignup: async (input, { signal }) => {
      assert.equal(signal.aborted, false);
      received.push(input);
      return result;
    },
  });

  assert.equal((await request()).status, 401);
  assert.equal((await request(read, { input: { weeklyCount: 3 } })).status, 403);
  assert.equal((await request(write, { method: "GET" })).status, 405);
  assert.equal((await request(write, { query: "?weeklyCount=3" })).status, 400);
  for (const input of [{ weeklyCount: 0 }, { weeklyCount: 1.5 }, { weeklyCount: "3" }, { target: 3 }, null]) {
    assert.equal((await request(write, { input })).status, 400);
  }
  assert.deepEqual(received, []);

  const missingTarget = await request(write);
  assert.equal(missingTarget.status, 409);
  assert.equal((await missingTarget.json()).error.code, "APP_AUTO_SIGNUP_TARGET_REQUIRED");

  result = { enabled: true };
  for (const options of [{ input: { weeklyCount: 3 } }, {}]) {
    const started = await request(write, options);
    assert.equal(started.status, 200);
    assert.deepEqual(await started.json(), { data: { enabled: true } });
  }
  assert.deepEqual(received, [{}, { weeklyCount: 3 }, {}]);

  result = { enabled: false };
  const unconfirmed = await request(write);
  assert.equal(unconfirmed.status, 503);
  assert.equal((await unconfirmed.json()).error.code, "APP_AUTO_SIGNUP_START_UNAVAILABLE");
});
