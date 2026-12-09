const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { createBrowserTester } = require("../electron/browser-test");

async function fixture(t, { noChrome = false, spawnFailure = false, relayFailure = false, manualExit = false } = {}) {
  const temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "browser-test-fixture-"));
  t.after(async () => {
    assert.equal(path.dirname(temporaryDirectory), path.resolve(os.tmpdir()));
    assert.ok(path.basename(temporaryDirectory).startsWith("browser-test-fixture-"));
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  });
  const calls = { spawn: [], children: [], removedProfiles: [], launch: [], contexts: [], gotos: [], relay: [], relayClosed: 0, browserClosed: 0, kills: 0 };
  const profile = { name: "테스트 프록시", server: "http://proxy.example:823", username: "fixture", password: "private-proxy-secret" };
  const tester = createBrowserTester({
    temporaryDirectory, env: { PROGRAMFILES: temporaryDirectory },
    fileSystem: {
      ...fs,
      access: async value => { if (noChrome) throw new Error("not installed"); assert.match(value, /chrome\.exe$/); },
      rm: async (...args) => { calls.removedProfiles.push(args[0]); return fs.rm(...args); },
    },
    getProxy(id) { assert.equal(id, "proxy"); return profile; },
    spawnProcess(executable, args, options) {
      calls.spawn.push({ executable, args, options });
      const child = new EventEmitter();
      calls.children.push(child);
      child.exitCode = null;
      child.kill = () => {
        calls.kills++;
        if (!manualExit) { child.exitCode = 0; child.emit("exit", 0); }
        return true;
      };
      queueMicrotask(() => child.emit(spawnFailure ? "error" : "spawn", spawnFailure ? new Error("could not spawn") : undefined));
      return child;
    },
    createRelay: async proxy => {
      if (relayFailure) throw new Error("relay failed");
      calls.relay.push(proxy);
      return { server: "http://127.0.0.1:12345", close: async () => { calls.relayClosed++; } };
    },
    browserType: { launch: async options => {
      calls.launch.push(options);
      const browser = new EventEmitter();
      browser.close = async () => { calls.browserClosed++; browser.emit("disconnected"); };
      browser.newContext = async options => {
        calls.contexts.push(options);
        const page = new EventEmitter();
        page.goto = async (url, options) => { calls.gotos.push({ url, options }); };
        const context = new EventEmitter();
        context.request = { get: async () => assert.fail("a manual browser test must not depend on an IP probe") };
        context.pages = () => [];
        context.newCDPSession = async () => ({ send: async () => {} });
        context.newPage = async () => page;
        return context;
      };
      return browser;
    } },
  });
  t.after(() => tester.close());
  return { tester, calls, profile, temporaryDirectory };
}

test("both browser buttons require a selected proxy and reject non-web destinations", async t => {
  const { tester, calls } = await fixture(t);
  for (const mode of ["chromium", "chrome"]) {
    await assert.rejects(tester.open({ mode, url: "https://example.test/" }), /프록시를 선택/);
    await assert.rejects(tester.open({ mode, url: "file:///private.txt", proxyProfileId: "proxy" }), /HTTP 또는 HTTPS/);
    await assert.rejects(tester.open({ mode, url: "https://user:pass@example.test/", proxyProfileId: "proxy" }), /인증정보/);
  }
  await assert.rejects(tester.open({ mode: "unknown", url: "https://example.test/", proxyProfileId: "proxy" }), /브라우저를 선택/);
  assert.equal(calls.spawn.length + calls.launch.length, 0);
});

test("existing Chromium uses the configured authenticated proxy and keeps the window open", async t => {
  const { tester, calls, profile } = await fixture(t);
  const result = await tester.open({ mode: "chromium", url: "https://example.test/login", proxyProfileId: "proxy" });
  assert.equal(calls.launch[0].headless, false);
  assert.deepEqual(calls.launch[0].args, ["--blink-settings=imagesEnabled=false"]);
  assert.deepEqual(calls.contexts[0].proxy, { server: profile.server, username: profile.username, password: profile.password });
  assert.equal(calls.gotos[0].url, "https://example.test/login");
  assert.equal(calls.browserClosed, 0);
  assert.equal(result.proxyName, profile.name);
  assert.doesNotMatch(JSON.stringify(result), /private-proxy-secret/);
  await tester.close();
  assert.equal(calls.browserClosed, 1);
});

test("PC Chrome opens a fresh manual profile behind the authentication relay", async t => {
  const { tester, calls, temporaryDirectory, profile } = await fixture(t);
  const result = await tester.open({ mode: "chrome", url: "https://example.test/login", proxyProfileId: "proxy" });
  assert.equal(calls.launch.length, 0);
  assert.equal(calls.spawn.length, 1);
  assert.deepEqual(calls.relay[0], { server: profile.server, username: profile.username, password: profile.password });
  const launch = calls.spawn[0];
  assert.equal(launch.options.shell, false);
  assert.equal(launch.options.windowsHide, false);
  assert.ok(launch.args.includes("--proxy-server=http://127.0.0.1:12345"));
  assert.equal(launch.args.at(-1), "https://example.test/login");
  assert.ok(launch.args.includes("--proxy-bypass-list=<-loopback>"));
  assert.doesNotMatch(launch.args.join(" "), /enable-automation|remote-debugging|webdriver|private-proxy-secret/);
  assert.match(launch.args[0], /--user-data-dir=.*mall-collector-browser-test-/);
  assert.equal(result.mode, "chrome");
  await tester.close();
  assert.equal(calls.kills, 1);
  assert.equal(calls.relayClosed, 1);
  assert.deepEqual(await fs.readdir(temporaryDirectory), []);
  await assert.rejects(tester.open({ mode: "chrome" }), /종료 중/);
});

test("DataImpulse browser diagnostics keep their assigned connection for the browser lifetime", async t => {
  const { tester, calls, profile } = await fixture(t);
  profile.server = "http://gw.dataimpulse.com:823";
  await tester.open({ mode: "chromium", url: "https://example.test", proxyProfileId: "proxy" });
  await tester.open({ mode: "chrome", url: "https://example.test", proxyProfileId: "proxy" });
  assert.notEqual(calls.contexts[0].proxy.server, profile.server);
  assert.notEqual(calls.relay[0].server, profile.server);
  assert.notEqual(calls.contexts[0].proxy.server, calls.relay[0].server);
  assert.equal(calls.gotos.length, 1);
  assert.equal(calls.spawn.length, 1);
  assert.equal(calls.browserClosed + calls.kills, 0);
  await tester.close();
  assert.equal(calls.browserClosed, 1);
  assert.equal(calls.kills, 1);
});

test("Chrome setup errors release the relay and temporary profile without launching a direct browser", async t => {
  for (const options of [{ noChrome: true }, { spawnFailure: true }, { relayFailure: true }]) {
    const { tester, calls, temporaryDirectory } = await fixture(t, options);
    await assert.rejects(tester.open({ mode: "chrome", url: "https://example.test/", proxyProfileId: "proxy" }));
    assert.equal(calls.launch.length, 0);
    assert.equal(calls.relayClosed, calls.relay.length);
    assert.deepEqual(await fs.readdir(temporaryDirectory), []);
  }
});

test("Chrome cleanup waits for the process exit before removing its profile or completing", async t => {
  const { tester, calls, temporaryDirectory } = await fixture(t, { manualExit: true });
  await tester.open({ mode: "chrome", url: "https://example.test/", proxyProfileId: "proxy" });
  const profiles = await fs.readdir(temporaryDirectory);
  assert.equal(profiles.length, 1);
  let closed = false;
  const closePromise = tester.close().then(() => { closed = true; });
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls.kills, 1);
    assert.equal(closed, false, "close must wait until Chrome actually exits");
    assert.deepEqual(calls.removedProfiles, [], "profile removal must not start before Chrome exits");
    assert.deepEqual(await fs.readdir(temporaryDirectory), profiles);
  } finally {
    calls.children[0].exitCode = 0;
    calls.children[0].emit("exit", 0);
    await closePromise;
  }
  assert.equal(closed, true);
  assert.equal(calls.relayClosed, 1);
  assert.equal(calls.removedProfiles.length, 1);
  assert.deepEqual(await fs.readdir(temporaryDirectory), []);
});
