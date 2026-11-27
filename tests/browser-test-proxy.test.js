const assert = require("node:assert/strict");
const http = require("node:http");
const net = require("node:net");
const { test } = require("node:test");
const { createBrowserTestProxy } = require("../electron/browser-test-proxy");

async function fixture(t, statusCode = 200) {
  const received = [];
  const sockets = new Set();
  const authorization = `Basic ${Buffer.from("test-user:test-password").toString("base64")}`;
  const gateway = http.createServer((request, response) => {
    received.push({ method: request.method, url: request.url, headers: request.headers });
    assert.equal(request.headers["proxy-authorization"], authorization);
    response.writeHead(statusCode, { "Content-Type": "text/plain" });
    response.end(statusCode === 200 ? "upstream-only" : "refused");
  });
  gateway.on("connection", socket => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.once("close", () => sockets.delete(socket));
  });
  gateway.on("connect", (request, socket) => {
    received.push({ method: request.method, url: request.url, headers: request.headers });
    assert.equal(request.headers["proxy-authorization"], authorization);
    socket.write(`HTTP/1.1 ${statusCode} Fixture\r\nContent-Length: 0\r\n\r\n`);
    if (statusCode !== 200) { socket.end(); return; }
    socket.on("data", bytes => socket.write(`echo:${bytes}`));
  });
  await new Promise((resolve, reject) => { gateway.once("error", reject); gateway.listen(0, "127.0.0.1", resolve); });
  const proxy = { server: `http://127.0.0.1:${gateway.address().port}`, username: "test-user", password: "test-password" };
  const relay = await createBrowserTestProxy(proxy);
  t.after(async () => {
    await relay.close();
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => gateway.close(resolve));
  });
  return { relay, received };
}

function getThroughRelay(relay, target, headers = {}) {
  return new Promise((resolve, reject) => {
    const local = new URL(relay.server);
    const request = http.get({ host: local.hostname, port: local.port, path: target, headers, agent: false }, response => {
      let body = "";
      response.on("data", bytes => { body += bytes; });
      response.on("end", () => resolve({ statusCode: response.statusCode, body }));
    });
    request.setTimeout(2000, () => request.destroy(new Error("fixture request timeout")));
    request.on("error", reject);
  });
}

function tunnelThroughRelay(relay, { closeAfterHeader = false } = {}) {
  const local = new URL(relay.server);
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: local.hostname, port: local.port });
    const timer = setTimeout(() => { socket.destroy(); reject(new Error("fixture tunnel timeout")); }, 2000);
    let data = "";
    socket.on("connect", () => socket.write("CONNECT target.invalid:443 HTTP/1.1\r\nHost: target.invalid:443\r\nProxy-Authorization: Basic ignored\r\n\r\nping"));
    socket.on("error", error => { clearTimeout(timer); reject(error); });
    socket.on("data", bytes => {
      data += bytes.toString();
      if (data.includes("echo:ping") || (closeAfterHeader && data.includes("\r\n\r\n"))) {
        clearTimeout(timer);
        resolve({ socket, data });
      }
    });
  });
}

test("HTTP relay forwards only through the selected proxy and replaces downstream proxy authentication", async t => {
  const { relay, received } = await fixture(t);
  const response = await getThroughRelay(relay, "http://target.invalid/path?value=1", {
    "proxy-authorization": "Basic unrelated", "proxy-connection": "keep-alive", "x-test": "ok",
  });
  assert.deepEqual(response, { statusCode: 200, body: "upstream-only" });
  assert.equal(received.length, 1);
  assert.equal(received[0].url, "http://target.invalid/path?value=1");
  assert.equal(received[0].headers.host, "target.invalid");
  assert.equal(received[0].headers["x-test"], "ok");
  assert.equal(received[0].headers["proxy-connection"], undefined);
  assert.doesNotMatch(JSON.stringify(relay), /test-user|test-password/);
});

test("CONNECT tunnel authenticates upstream and forwards buffered client bytes", async t => {
  const { relay, received } = await fixture(t);
  const { socket, data } = await tunnelThroughRelay(relay);
  t.after(() => socket.destroy());
  assert.match(data, /^HTTP\/1\.1 200 Connection Established\r\n/);
  assert.match(data, /echo:ping$/);
  assert.deepEqual(received.map(({ method, url }) => ({ method, url })), [{ method: "CONNECT", url: "target.invalid:443" }]);
  const closed = new Promise(resolve => socket.once("close", resolve));
  await relay.close();
  await closed;
  await relay.close();
  await assert.rejects(getThroughRelay(relay, "http://target.invalid/"), error => error.code === "ECONNREFUSED");
});

test("upstream refusal status is propagated for HTTP and CONNECT without direct fallback", async t => {
  for (const code of [403, 407, 429, 502]) {
    const { relay, received } = await fixture(t, code);
    const response = await getThroughRelay(relay, "http://target.invalid/");
    assert.equal(response.statusCode, code);
    const { socket, data } = await tunnelThroughRelay(relay, { closeAfterHeader: true });
    socket.destroy();
    assert.match(data, new RegExp(`^HTTP/1.1 ${code} `));
    assert.equal(received.length, 2);
  }
});

test("unsupported upstreams and credential-bearing target URLs are rejected before forwarding", async t => {
  await assert.rejects(createBrowserTestProxy({ server: "socks5://127.0.0.1:1" }), /HTTP 또는 HTTPS/);
  await assert.rejects(createBrowserTestProxy({ server: "http://user:password@127.0.0.1:1" }), /HTTP 또는 HTTPS/);
  const { relay, received } = await fixture(t);
  const response = await getThroughRelay(relay, "http://user:password@target.invalid/");
  assert.equal(response.statusCode, 400);
  assert.equal(received.length, 0);
});
