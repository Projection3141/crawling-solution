const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const archiveFixtureRoot = require("node:fs").mkdtempSync(path.join(os.tmpdir(), "archive-api-http-"));
process.env.PRODUCT_ARCHIVE_DIRECTORY = path.join(archiveFixtureRoot, "archive");
process.env.PRODUCT_ARCHIVE_VERSION = "1.2.3";
after(async () => {
  assert.equal(path.dirname(archiveFixtureRoot), path.resolve(os.tmpdir()));
  assert.ok(path.basename(archiveFixtureRoot).startsWith("archive-api-http-"));
  await fs.rm(archiveFixtureRoot, { recursive: true, force: true });
});

test("공개 HTTP 서버에서 발급된 권한으로 사이트·통합 상품과 재고를 관리한다", async (t) => {
  delete process.env.ARCHIVE_ADMIN_SECRET;
  const { ARCHIVE_PATH, COLLECTION_ARCHIVE_PATHS } = require("../src/utils/product-archive");
  const { startArchiveApi } = require("../src/archive-api/server");
  await fs.mkdir(path.dirname(ARCHIVE_PATH), { recursive: true });
  await fs.writeFile(ARCHIVE_PATH, JSON.stringify({ cheonyu: [], ccdome: [] }));
  const config = { publicPort: 0, adminPort: 0, stateDirectory: path.join(archiveFixtureRoot, "state") };
  await fs.mkdir(config.stateDirectory);
  const oldKey = "legacy-file-key".repeat(3);
  await fs.writeFile(path.join(config.stateDirectory, "admin.key"), oldKey);
  let server = await startArchiveApi(config);
  t.after(() => server.close());
  assert.equal((await fetch(server.publicUrl + "/docs")).status, 200);
  assert.equal((await fetch(server.adminUrl + "/admin/tokens")).status, 200);
  const missingKey = await fetch(server.adminUrl + "/admin/tokens/data", {
    headers: { authorization: "Bearer " + oldKey },
  });
  assert.equal(missingKey.status, 503);
  assert.match((await missingKey.json()).error, /ARCHIVE_ADMIN_SECRET/);
  await server.close();

  const adminKey = "environment-key".repeat(3);
  process.env.ARCHIVE_ADMIN_SECRET = adminKey;
  server = await startArchiveApi(config);
  assert.equal((await fetch(server.adminUrl + "/admin/tokens/data", {
    headers: { authorization: "Bearer " + oldKey },
  })).status, 401);
  async function request(baseUrl, method, endpoint, token, body) {
    const response = await fetch(baseUrl + endpoint, {
      method, headers: {
        ...(token && { authorization: "Bearer " + token }),
        ...(body !== undefined && { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const result = await response.json();
    return { status: response.status, ...result };
  }
  const manage = (method, suffix, body) => request(server.adminUrl, method, "/admin/tokens/data" + suffix, adminKey, body);
  const api = (method, endpoint, token, body) => request(server.publicUrl, method, "/api/v1" + endpoint, token, body);
  const issue = async (scope) => {
    const result = await manage("POST", "", { name: "테스트", scope });
    assert.equal(result.status, 201);
    return result;
  };
  const read = await issue("read");
  const write = await issue("write");
  const cy = "/cheonyu/products/0001";
  const cc = "/ccdome/products/0001";
  for (const url of ["/admin/tokens", "/admin/tokens/data", "/api/jobs", "/api/defaults", "/admin.key"]) {
    assert.equal((await request(server.publicUrl, "GET", url, adminKey)).status, 404);
  }
  assert.equal((await api("GET", cy)).status, 401);
  assert.equal((await api("POST", cy, read.token, { nameKo: "가" })).status, 403);
  assert.equal((await api("POST", cy, write.token, { nameKo: "가", sourceMall: "ccdome" })).status, 400);
  const initial = { nameKo: "가", saleStatus: "ON_SALE", stockQuantity: 8,
    options: [{ id: "B", nameKo: "파랑", stockQuantity: 2, status: "ON_SALE" }] };
  const responses = await Promise.all([api("POST", cy, write.token, initial), api("POST", cy, write.token, initial)]);
  assert.deepEqual(responses.map(({ status }) => status).sort(), [201, 409]);
  const snack = await api("POST", cc, write.token, { nameKo: "나", saleStatus: "HIDDEN" });
  assert.equal(snack.data.isSoldOut, null);
  assert.equal(snack.data.stockQuantity, null);
  assert.equal((await api("PUT", cy + "/inventory", read.token, { stockQuantity: 0 })).status, 403);
  const modified = await api("PUT", cy + "/inventory", write.token, { isSoldOut: true, options: [{ id: "B", stockQuantity: 0 }] });
  assert.equal(modified.status, 200);
  assert.equal(modified.data.stockQuantity, 8);
  assert.equal(modified.data.isSoldOut, true);
  assert.equal(modified.data.options[0].stockQuantity, 0);
  assert.equal(modified.data.options[0].isSoldOut, false);
  assert.equal(modified.data.nameKo, undefined);
  for (const body of [{}, {stockQuantity: -1}, {stockQuantity: "0"}, {options: [{id: "B"}]}]) {
    assert.equal((await api("PUT", cy + "/inventory", write.token, body)).status, 400);
  }
  const missingOption = await api("PUT", cy + "/inventory", write.token, { stockQuantity: 77, options: [{id: "C", isSoldOut: false}] });
  assert.equal(missingOption.status, 404);
  assert.deepEqual((await api("GET", cy + "/inventory", read.token)).data, modified.data);
  assert.equal((await api("GET", cy, read.token)).data.options[0].nameKo, "파랑");
  const combined = await api("GET", "/products?id=0001", read.token);
  assert.deepEqual(combined.data.map(({sourceMall, nameKo}) => [sourceMall, nameKo]), [["cheonyu", "가"], ["ccdome", "나"]]);
  for (const [endpoint, count] of [["/products/lookup", 2], ["/ccdome/products/lookup", 1]]) {
    const result = await api("POST", endpoint, read.token, { ids: ["0001", "none"], view: "inventory" });
    assert.equal(result.data.length, count);
    assert.equal(result.data[0].nameKo, undefined);
    assert.deepEqual(result.missingIds, ["none"]);
  }
  assert.deepEqual((await api("GET", "/products?id=none", read.token)).missingIds, ["none"]);
  assert.equal((await api("GET", "/ccdome/products/none", read.token)).status, 404);
  assert.equal((await api("POST", "/products/lookup", read.token, { ids: ["x", "x"] })).status, 400);
  assert.equal((await api("POST", "/products/lookup", read.token, { ids: Array.from({length: 101}, (_, i) => String(i)) })).status, 400);
  assert.equal((await api("PUT", cy, write.token, {})).status, 405);
  assert.equal((await fetch(server.publicUrl + "/api/v1/products/lookup", {
    method: "POST", headers: { authorization: "Bearer " + read.token }, body: "wrong type",
  })).status, 415);
  assert.equal((await api("POST", "/products/lookup", read.token, { padding: "x".repeat(1024 * 1024) })).status, 413);
  const grouped = JSON.parse(await fs.readFile(ARCHIVE_PATH, "utf8"));
  for (const [site, file] of Object.entries(COLLECTION_ARCHIVE_PATHS)) {
    assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")), grouped[site]);
  }
  await server.close();
  server = await startArchiveApi(config);
  assert.equal((await api("GET", cy, read.token)).data.stockQuantity, 8);
  assert.equal((await manage("DELETE", "/" + read.info.id)).status, 200);
  assert.equal((await api("GET", cy, read.token)).status, 401);
  assert.equal((await api("GET", cy, write.token)).status, 200);
});

test("POST 재수집은 쓰기 토큰으로만 실행하며 사이트별 중복 요청을 차단한다", async (t) => {
  const { startArchiveApi } = require("../src/archive-api/server");
  const { startDesktopWorker, getArchiveApiStatus } = require("../src/archive-api/desktop-worker");
  const { createArchiveProduct, lookupArchiveProducts, updateArchiveInventory } = require("../src/utils/product-archive");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "archive-api-collect-http-"));
  let worker, server;
  t.after(async () => {
    await worker?.close();
    await server?.close();
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith("archive-api-collect-http-"));
    await fs.rm(root, { recursive: true, force: true });
  });
  // IDs come from the deployed archive. The test copies only the relevant fields.
  await createArchiveProduct("cheonyu", "97067", { nameKo: "일반 상품", stockQuantity: 8 });
  await createArchiveProduct("cheonyu", "97130", { nameKo: "옵션 상품", options: [{ id: "1", stockQuantity: 12 }] });
  await createArchiveProduct("cheonyu", "97231", { nameKo: "품절 상품" });
  await createArchiveProduct("ccdome", "1000005412", { nameKo: "과자생각 상품" });
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const account = { id: "fixture-login", password: "fixture-account-password" };
  const proxy = { server: "http://proxy.example:8080", username: "fixture-proxy", password: "fixture-proxy-password" };
  async function collectProduct(job) {
    const { id, site, kind } = job;
    if (job.proxy && job.proxy.password !== proxy.password) throw Object.assign(new Error(job.proxy.password), { code: "APP_PROXY_MISMATCH" });
    if (site === "ccdome") {
      if (job.account.id !== account.id) throw Object.assign(new Error(job.account.password), { code: "APP_ACCOUNT_MISMATCH" });
      assert.deepEqual(job.account, account);
      throw Object.assign(new Error("private credential detail"), { code: "APP_ACCOUNT_REQUIRED" });
    }
    assert.equal(Object.hasOwn(job, "account"), false);
    assert.deepEqual(job.proxy, proxy);
    const [existing] = await lookupArchiveProducts([{ site, id }]);
    if (!existing || id === "97231") throw Object.assign(new Error("private detail"), { statusCode: 404 });
    if (kind === "info") {
      started.resolve();
      await finish.promise;
      return updateArchiveInventory(site, id, { options: [{ id: "1", stockQuantity: 6 }] });
    }
    return updateArchiveInventory(site, id, { stockQuantity: 0, isSoldOut: true });
  }
  const adminSecret = "collect-admin".repeat(3);
  server = await startArchiveApi({ publicPort: 0, adminPort: 0, stateDirectory: root, adminSecret });
  const adminPort = Number(new URL(server.adminUrl).port);
  const issue = async (scope) => {
    const response = await fetch(server.adminUrl + "/admin/tokens/data", {
      method: "POST", headers: { authorization: "Bearer " + adminSecret, "content-type": "application/json" },
      body: JSON.stringify({ name: scope, scope }),
    });
    assert.equal(response.status, 201);
    return (await response.json()).token;
  };
  const [read, write] = await Promise.all([issue("read"), issue("write")]);
  const request = (site, kind, id, token, fields = site === "cheonyu" ? { proxy } : { account }) => fetch(`${server.publicUrl}/api/v1/${site}/products/collect-${kind}`, {
    method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ id, ...fields }),
  });
  assert.equal((await request("cheonyu", "stock", "97067", read)).status, 403);
  assert.equal((await request("cheonyu", "stock", 97067, write)).status, 400);
  for (const fields of [{}, { account }, { account, proxy: { server: proxy.server } },
    { account, proxy, [account.password]: "unknown" }, { account: { ...account, [proxy.password]: "unknown" }, proxy },
    { account, proxy: { ...proxy, server: "http://user:pass@proxy.example" } }]) {
    const invalid = await request("cheonyu", "info", "97067", write, fields);
    assert.equal(invalid.status, 400);
    assert.doesNotMatch(await invalid.text(), /fixture-account-password|fixture-proxy-password|user:pass/);
  }
  assert.deepEqual(await getArchiveApiStatus({ adminPort }), { serverReady: true, workerConnected: false });
  const offline = await request("cheonyu", "stock", "97067", write);
  assert.equal(offline.status, 503);
  assert.equal((await offline.json()).error.code, "APP_WORKER_DISCONNECTED");
  worker = await startDesktopWorker({ collectProduct, stateDirectory: root, adminPort });
  assert.deepEqual(await worker.getStatus(), { serverReady: true, workerConnected: true });
  const legacyAccount = { ...account, id: "mismatch" };
  for (const [site, id, fields, expected] of [
    ["ccdome", "1000005412", { account: legacyAccount }, "APP_ACCOUNT_MISMATCH"],
    ["cheonyu", "97067", { proxy: { ...proxy, password: "wrong-proxy-password" } }, "APP_PROXY_MISMATCH"],
  ]) {
    const denied = await request(site, "stock", id, write, fields);
    assert.equal(denied.status, 403);
    const body = await denied.json();
    assert.equal(body.error.code, expected);
    assert.doesNotMatch(JSON.stringify(body), /fixture-account-password|wrong-proxy-password/);
  }
  assert.equal((await request("cheonyu", "stock", "999999999999", write)).status, 404);
  assert.equal((await request("cheonyu", "info", "97231", write)).status, 404);
  assert.equal((await request("ccdome", "stock", "1000005412", write, { proxy })).status, 400);
  const unavailable = await request("ccdome", "stock", "1000005412", write);
  assert.equal(unavailable.status, 503);
  const unavailableBody = await unavailable.json();
  assert.equal(unavailableBody.error.code, "APP_ACCOUNT_REQUIRED");
  assert.ok(!JSON.stringify(unavailableBody).includes("private"));
  const pending = request("cheonyu", "info", "97130", write);
  try {
    await Promise.race([started.promise, pending.then((response) => assert.fail("동시 확인 전 응답 " + response.status))]);
    assert.equal((await request("cheonyu", "stock", "97067", write)).status, 409);
  } finally {
    finish.resolve();
  }
  const info = await pending;
  assert.equal(info.status, 200);
  assert.equal((await info.json()).data.options[0].stockQuantity, 6);
  const stock = await request("cheonyu", "stock", "97067", write, { account: legacyAccount, proxy });
  assert.equal(stock.status, 200);
  const { data } = await stock.json();
  assert.equal(data.stockQuantity, 0);
  assert.equal(data.saleStatus, "SOLD_OUT");
  assert.equal(data.nameKo, undefined);
});
