const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { startArchiveApi } = require("../src/archive-api/server");
const { startDesktopWorker } = require("../src/archive-api/desktop-worker");
const { createTokenStore } = require("../src/archive-api/tokens");

test("자동생성 중지 POST는 쓰기 토큰으로 예약을 끄고 앱 확인 실패를 반환한다", async t => {
  const prefix = "archive-api-auto-signup-stop-";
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
  const url = server.publicUrl + "/api/v1/cheonyu/auto-signup/stop";
  const request = (token, { method = "POST", body, query = "" } = {}) => fetch(url + query, {
    method, headers: token ? { authorization: "Bearer " + token } : {}, body,
  });

  const offline = await request(write);
  assert.equal(offline.status, 503);
  assert.equal((await offline.json()).error.code, "APP_WORKER_DISCONNECTED");

  let stops = 0;
  let enabled = true;
  let confirm = true;
  worker = await startDesktopWorker({
    stateDirectory,
    collectProduct: () => assert.fail("중지는 상품 수집을 호출하지 않습니다."),
    stopAutoSignup: async ({ signal }) => {
      assert.equal(signal.aborted, false);
      if (!confirm) throw new Error("fixture renderer unavailable");
      stops += 1;
      enabled = false;
    },
  });

  assert.equal((await request()).status, 401);
  assert.equal((await request(read)).status, 403);
  assert.equal((await request(write, { body: "{}" })).status, 400);
  assert.equal((await request(write, { query: "?enabled=true" })).status, 400);
  const wrongMethod = await request(write, { method: "GET" });
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get("allow"), "POST");
  assert.equal(enabled, true);
  assert.equal(stops, 0);

  for (let index = 0; index < 2; index += 1) {
    const stopped = await request(write);
    assert.equal(stopped.status, 200);
    assert.deepEqual(await stopped.json(), { data: { enabled: false } });
    assert.equal(enabled, false);
  }
  assert.equal(stops, 2);

  confirm = false;
  const unavailable = await request(write);
  assert.equal(unavailable.status, 503);
  const { error } = await unavailable.json();
  assert.equal(error.code, "APP_AUTO_SIGNUP_STOP_UNAVAILABLE");
  assert.doesNotMatch(error.message, /fixture renderer unavailable/);
});
