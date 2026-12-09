const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { createTokenStore } = require("../src/archive-api/tokens");
const { createAdminHandler } = require("../src/archive-api/admin");

async function makeStore(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "mall-api-tokens-"));
  t.after(() => fs.rm(directory, { force: true, recursive: true }));
  return { store: createTokenStore(directory), directory };
}

test("only token hashes persist, and only the creating request receives the raw token", async (t) => {
  const { store, directory } = await makeStore(t);
  const issued = await store.issue({ name: "재고 연동" });
  const persisted = await fs.readFile(path.join(directory, issued.info.id + ".json"), "utf8");
  assert.ok(!persisted.includes(issued.token));
  assert.match(JSON.parse(persisted).digest, /^[a-f0-9]{64}$/);
  const restarted = createTokenStore(directory);
  assert.equal(issued.info.scope, "read");
  assert.equal(issued.info.lastUsedAt, null);
  assert.equal((await restarted.authenticate(issued.token)).name, "재고 연동");
  const info = (await restarted.list())[0];
  assert.ok(info.lastUsedAt);
  assert.equal(info.digest, undefined);
  assert.equal(info.token, undefined);
  assert.equal(await store.authenticate(issued.token.replace(/.$/, (last) => last === "x" ? "y" : "x")), null);
  assert.equal(await store.authenticate("../file"), null);
});

test("parallel independent stores preserve all issues and cannot undo revocation", async (t) => {
  const { store, directory } = await makeStore(t);
  const other = createTokenStore(directory);
  const issued = await Promise.all(Array.from({ length: 10 }, (_, i) => (i % 2 ? store : other).issue({
    name: "client " + i, scope: "write", expiresInDays: 1,
  })));
  assert.equal((await store.list()).length, issued.length);
  const [item] = issued;
  assert.equal((await store.authenticate(item.token)).scope, "write");
  await Promise.all([store.authenticate(item.token), other.revoke(item.info.id), store.revoke(item.info.id)]);
  assert.equal(await store.authenticate(item.token), null);
  assert.ok((await other.list()).find((info) => info.id === item.info.id).revokedAt);
  assert.equal(await store.revoke("../file"), false);
});

test("expired tokens and invalid issue parameters are rejected", async (t) => {
  const { store, directory } = await makeStore(t);
  const { token, info } = await store.issue({ name: "단기 발급", expiresInDays: 1 });
  const file = path.join(directory, info.id + ".json");
  const record = JSON.parse(await fs.readFile(file, "utf8"));
  record.expiresAt = "2001-01-01T00:00:00.000Z";
  await fs.writeFile(file, JSON.stringify(record));
  assert.equal(await store.authenticate(token), null);
  for (const input of [{ name: " " }, { name: "x", scope: "admin" }, { name: "x", expiresInDays: 0 }]) {
    await assert.rejects(store.issue(input), { statusCode: 400 });
  }
});

test("admin routes require a loopback Host, a matching origin and a separate admin secret", async (t) => {
  const { store } = await makeStore(t);
  const adminSecret = "test-secret".repeat(4);
  assert.throws(() => createAdminHandler({ tokenStore: store, adminSecret: "" }));
  const server = http.createServer(createAdminHandler({ tokenStore: store, adminSecret }));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = "http://127.0.0.1:" + server.address().port;
  const url = origin + "/admin/tokens/data";
  const options = {
    method: "POST",
    headers: { Authorization: "Bearer " + adminSecret, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "API" }),
  };
  assert.equal((await fetch(origin + "/admin/tokens")).status, 200);
  assert.equal((await fetch(url)).status, 401);
  for (const invalid of [{ Origin: "https://outside.example" }, { "X-Forwarded-Host": "outside.example" }]) {
    assert.equal((await fetch(url, { ...options, headers: { ...options.headers, ...invalid } })).status, 403);
  }
  const hostileHost = await new Promise((resolve, reject) => {
    const request = http.get(url, { headers: { Host: "outside.example", ...options.headers } }, (response) => {
      response.resume();
      resolve(response.statusCode);
    });
    request.on("error", reject);
  });
  assert.equal(hostileHost, 403);
  const response = await fetch(url, { ...options, headers: { ...options.headers, Origin: origin } });
  assert.equal(response.status, 201);
  const { token, info } = await response.json();
  assert.equal((await fetch(url, { headers: { Authorization: "Bearer " + token } })).status, 401);
  assert.equal((await fetch(url + "/" + info.id, { method: "DELETE", headers: options.headers })).status, 200);
  assert.equal(await store.authenticate(token), null);
});
