const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");
const { createCredentialStore } = require("../electron/credential-store");
const { normalizeProxyCredentials, resolveRunConfig, toSafeConfig, getPublicDefaults } = require("../src/config");
const { createHash } = require("node:crypto");
const { requireProxy } = require("../src/utils/required-proxy");
const { inferProxyProvider } = require("../src/utils/collection-proxy");

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "proxy-rotation-selection-"));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith("proxy-rotation-selection-"));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from(value),
    decryptString: (value) => value.toString(),
  };
  const store = createCredentialStore({ safeStorage, userDataDir: directory, normalizeProxyCredentials });
  return { store, directory };
}

function extractFunctions(source, names, sandbox) {
  const context = vm.createContext({ requireProxy, inferProxyProvider, ...sandbox });
  for (const name of names) {
    const match = source.match(new RegExp(`^(?:async )?function ${name}\\([^]*?^\\}`, "m"));
    assert.ok(match, `${name} exists`);
    vm.runInContext(match[0], context);
  }
  return context;
}

test("new collections share provider profiles while account and static connection locks stay effective", () => {
  const source = fs.readFileSync(path.join(__dirname, "../electron/main.js"), "utf8");
  for (const provider of ["decodo", "dataimpulse"]) {
    const activeRuns = new Map();
    const configs = [];
    let sequence = 0;
    let surplusReads = 0;
    const surplusSnapshot = Promise.resolve(new Map());
    const proxyInput = { cheonyuProxyProvider: provider,
      cheonyuProxyServer: provider === "decodo" ? "http://gate.decodo.com:7000" : "http://gw.dataimpulse.com:823",
      cheonyuProxyUsername: "fixture", cheonyuProxyPassword: "fixture-secret" };
    const context = extractFunctions(source, [
      "createAccountLockKey", "createCollectionAccountKey", "lockCollectionAccount",
      "findActiveRunByAccountKey", "createProxySlotLockKey", "findActiveRunByProxySlotKey", "createPublicRunRequest",
      "normalizeRunInput", "prepareCollection", "assertCollectionAvailable", "launchCollection", "startCollection", "startCollectionBatch",
    ], {
      createHash, resolveRunConfig, activeRuns, runStates: new Map(),
      collectionAccountLocks: new Map(), cartAccountLocks: new Map(), activeCartUpload: null, activeOptionBarcodeCollection: null,
      readPopularSurplus: () => { surplusReads++; return surplusSnapshot; },
      resolveProxyProfileInput: () => proxyInput,
      selectedOutputRoot: "fixture-output", getDefaultOutputRoot: () => "fixture-output",
      process: { env: { ACCOUNT_ID: "old-env-member", ACCOUNT_PW: "old-env-secret" } },
      formatAccountLabel: () => "fixture account", formatProxySlotLockLabel: () => "fixture proxy",
      createRunId: () => `run-${++sequence}`, AbortController,
      createPublicFileState: () => ({}), emitState() {}, cloneForRenderer: value => value,
      executeCollection: async (_run, config) => { configs.push(config); },
    });
    const input = { mall: "cheonyu", proxyProfileId: "shared-profile", pageStart: 1, pageEnd: 1,
      localCredentialId: "registered-choice", accountId: "registered-member", accountPw: "fixture" };
    for (const collectionKind of ["", "initial", "longTerm", "shortTerm", "inventory", "newProducts", "changes"]) {
      for (const missing of [{ localCredentialId: "" }, { accountId: "" }, { accountPw: "" }]) {
        assert.throws(() => context.startCollection({ ...input, collectionKind, changeType: "restock30", ...missing }), /등록.*계정/);
      }
    }
    assert.equal(activeRuns.size, 0, "unselected accounts never launch even when an environment account exists");
    assert.equal(configs.length, 0);
    assert.throws(() => context.startCollection({ ...input, collectionKind: "initial", accountMall: "ccdome" }), /공통 또는 천유/);
    assert.equal(activeRuns.size, 0);
    context.startCollection({ ...input, collectionKind: "initial", accountMall: "cheonyu" });
    context.startCollection({ ...input, collectionKind: "longTerm" });
    assert.equal(activeRuns.size, 2, `${provider}: public runs can share a registered profile`);
    if (provider === "dataimpulse") {
      assert.notEqual(configs[0].proxy.server, configs[1].proxy.server);
      assert.equal(configs[0].proxyRotation.length, 0);
    }
    const best = context.startCollection({ ...input, collectionKind: "inventory", accountId: "member-a", accountPw: "fixture",
      excludePreviousSurplusStock: true });
    assert.equal(best.request.excludePreviousSurplusStock, false);
    context.startCollection({ ...input, collectionKind: "shortTerm", accountId: "member-b", accountPw: "fixture" });
    assert.equal(activeRuns.size, 4, `${provider}: independent member sessions start concurrently`);
    const sessions = Array.from(activeRuns.values()).slice(2);
    assert.notEqual(sessions[0].proxySlotKey, sessions[1].proxySlotKey);
    assert.throws(() => context.startCollection({ ...input, collectionKind: "inventory", accountId: "member-a", accountPw: "fixture" }), /이미 수집/);
    assert.equal(activeRuns.size, 4);
    assert.equal(context.createProxySlotLockKey(configs[2]), context.createProxySlotLockKey({ ...configs[2] }), "the same sticky connection retains the same lock");
    assert.equal(context.createProxySlotLockKey({ mall: "cheonyu" }), "cheonyu:direct");
    const staticConfig = { mall: "cheonyu", proxy: { server: "http://127.0.0.1:8000", username: "fixture" } };
    assert.ok(context.createProxySlotLockKey(staticConfig));
    assert.equal(context.createProxySlotLockKey(staticConfig), context.createProxySlotLockKey({ ...staticConfig, proxyProfileId: "duplicate-profile" }));
    assert.ok(context.createProxySlotLockKey({ ...configs[0], collectionKind: "", anonymousCollection: false }), "legacy connections retain their lock");

    const shards = accountIds => accountIds.map((accountId, index) => ({
      ...input, collectionKind: "inventory", inventoryBest: "popular", inventoryProductOffset: index * 500,
      inventoryProductLimit: 500, accountId, accountPw: "fixture", localCredentialId: `credential-${index}`,
    }));
    assert.throws(() => context.startCollectionBatch(shards(["popular-a"]).map(input =>
      ({ ...input, inventoryProductLimit: 150 }))), /100개 단위/);
    assert.throws(() => context.startCollection({ ...shards(["popular-a"])[0], inventoryProductLimit: 99 }), /100개 단위/);
    assert.throws(() => context.startCollectionBatch(shards(["popular-a", "member-a"])));
    assert.throws(() => context.startCollectionBatch(shards(["popular-a", "popular-b"]).map((input, index) =>
      ({ ...input, accountMall: index === 1 ? "ccdome" : "" }))), /공통 또는 천유/);
    assert.throws(() => context.startCollectionBatch(shards(["popular-b", "popular-b"])));
    assert.throws(() => context.startCollectionBatch(shards(["popular-a", "popular-b"]).map((input, index) =>
      ({ ...input, excludePreviousSurplusStock: index === 0 }))), /같은 재고 여유상품 제외 설정/);
    assert.equal(surplusReads, 0, "the snapshot is read only after batch validation");
    assert.equal(activeRuns.size, 4, "preflight failures must leave all other jobs alone");
    assert.equal(configs.length, 4, "preflight failures must not launch an earlier shard");

    const runs = context.startCollectionBatch(shards(["popular-a", "popular-b", "popular-c", "popular-d"]));
    assert.deepEqual(Array.from(runs, run => [run.request.inventoryProductOffset, run.request.inventoryProductLimit]),
      [[0, 500], [500, 500], [1000, 500], [1500, 500]]);
    assert.deepEqual(configs.slice(4).map(config => config.accountId), ["popular-a", "popular-b", "popular-c", "popular-d"]);
    assert.ok(runs.every(run => run.request.excludePreviousSurplusStock === false));
    assert.equal(surplusReads, 0);
    assert.equal(activeRuns.size, 8);
    assert.equal(new Set(Array.from(runs, run => activeRuns.get(run.id).proxySlotKey)).size, 4);

    const changes = ["reference", "secondary"].map(accountId => ({ ...input, collectionKind: "changes",
      changeType: "restock90", accountId, accountName: accountId, accountPw: "fixture" }));
    assert.throws(() => context.startCollectionBatch([changes[0], { ...changes[1], changeType: "soldOut" }]), /같은 수집 유형/);
    assert.throws(() => context.startCollectionBatch([changes[0], { ...changes[1], accountId: "member-a" }]), /이미 수집/);
    assert.equal(activeRuns.size, 8);
    const [group] = context.startCollectionBatch(changes);
    const active = activeRuns.get(group.id);
    assert.equal(activeRuns.size, 9, "one product-change run owns both account sessions");
    assert.deepEqual(Array.from(group.request.workerAccounts), ["reference", "secondary"]);
    assert.deepEqual(Array.from(active.workers, worker => worker.config.accountId), ["reference", "secondary"]);
    assert.equal(new Set(Array.from(active.workers, worker => worker.proxySlotKey)).size, provider === "dataimpulse" ? 1 : 2);
    if (provider === "dataimpulse") assert.equal(active.workers[0].config.proxy, active.workers[1].config.proxy);
    assert.equal(context.findActiveRunByProxySlotKey(active.workers[1].proxySlotKey), active);
    assert.throws(() => context.startCollection(changes[1]), /이미 수집/);

    const surplusRuns = context.startCollectionBatch(shards(["surplus-a", "surplus-b"]).map(input =>
      ({ ...input, excludePreviousSurplusStock: true })));
    assert.equal(surplusReads, 1);
    assert.ok(surplusRuns.every(run => run.request.excludePreviousSurplusStock === true));
    assert.ok(surplusRuns.every(run => activeRuns.get(run.id).popularSurplusSnapshot === surplusSnapshot));
    assert.ok(configs.slice(-2).every(config => toSafeConfig(config).excludePreviousSurplusStock === true));

    const soldOut = { mall: "cheonyu", collectionKind: "changes", changeType: "soldOut", proxyProfileId: "shared-profile" };
    const publicRun = context.startCollection(soldOut);
    assert.equal(publicRun.request.accountName, "비로그인");
    assert.equal(publicRun.request.workerAccounts, undefined);
    assert.equal(activeRuns.get(publicRun.id).accountKey, "");
    assert.equal(configs.at(-1).accountId, "");
    assert.equal(configs.at(-1).accountPw, "");

    assert.throws(() => context.startCollectionBatch([soldOut, changes[0]]), /같은 수집 유형/);
    const previous = activeRuns.size;
    const [legacyRun] = context.startCollectionBatch(["old-a", "old-b"].map(accountId => ({
      ...input, ...soldOut, accountId, retryAccounts: [{ accountId: "old-retry", accountPw: "fixture" }],
    })));
    assert.equal(activeRuns.size, previous + 1);
    assert.equal(legacyRun.request.accountName, "비로그인");
    assert.equal(legacyRun.request.localCredentialId, "");
    const legacyActive = activeRuns.get(legacyRun.id);
    assert.equal(legacyActive.workers, undefined);
    assert.equal(legacyActive.safeInput.accountPw, undefined);
    assert.equal(legacyActive.safeInput.retryAccounts, undefined);
  }
});

test("collection credentials never fall back to the environment or mix with it", () => {
  const env = { ACCOUNT_ID: "env-member", ACCOUNT_PW: "env-secret" };
  const proxyInput = { cheonyuProxyServer: "http://gate.decodo.com:7000",
    cheonyuProxyUsername: "fixture", cheonyuProxyPassword: "fixture-secret" };
  for (const mall of ["cheonyu", "ccdome"]) {
    for (const collectionMode of ["general", "detail"]) {
      for (const partial of [{}, { accountId: "chosen-member" }, { accountPw: "chosen-secret" }]) {
        assert.throws(() => resolveRunConfig({ mall, collectionMode, pageEnd: 1, ...proxyInput, ...partial }, env), /등록/);
      }
    }
  }
  for (const collectionKind of ["shortTerm", "inventory", "changes"]) {
    assert.throws(() => resolveRunConfig({ mall: "cheonyu", collectionKind, changeType: "restock30", ...proxyInput }, env), /등록/);
  }
  const anonymous = resolveRunConfig({ mall: "cheonyu", collectionKind: "newProducts", ...proxyInput }, env);
  assert.equal(anonymous.accountId, "");
  assert.equal(anonymous.accountPw, "");
  assert.equal(anonymous.newProductOptionAccount, false, "an environment account never triggers an option login");
  const chosen = resolveRunConfig({ mall: "cheonyu", ...proxyInput,
    accountId: "chosen-member", accountPw: "chosen-secret", localCredentialId: "registered-choice" }, env);
  assert.equal(chosen.accountId, "chosen-member");
  assert.equal(chosen.accountPw, "chosen-secret");
  assert.equal(chosen.localCredentialId, "registered-choice");
  assert.equal(Object.hasOwn(getPublicDefaults(env).envDefaults, "hasAccountId"), false);
  assert.equal(Object.hasOwn(getPublicDefaults(env).envDefaults, "hasAccountPw"), false);
});

test("collection settings accept common and matching credentials in both malls", () => {
  for (const [mall, otherMall] of [["cheonyu", "ccdome"], ["ccdome", "cheonyu"]]) {
    const input = { mall, accountId: "member", accountPw: "secret", pageEnd: 1, cheonyuProxyServer: "http://127.0.0.1:1" };
    for (const collectionMode of ["general", "detail"]) {
      const scoped = { ...input, collectionMode };
      for (const accountMall of [undefined, null, "", mall]) {
        assert.equal(resolveRunConfig({ ...scoped, accountMall }, {}).accountMall, accountMall ?? "");
      }
      assert.throws(() => resolveRunConfig({ ...scoped, accountMall: otherMall }, {}), /공통 또는 .+ 전용 계정/);
    }
  }
});

test("cart preparation requires a registered account before creating a run config", async () => {
  const source = fs.readFileSync(path.join(__dirname, "../electron/main.js"), "utf8");
  let resolutions = 0;
  const context = extractFunctions(source, ["createCartRunConfig"], {
    resolveRunConfig: input => { resolutions++; return input; }, selectedOutputRoot: "fixture-output",
    getDefaultOutputRoot: () => "fixture-output", process: { env: { ACCOUNT_ID: "env-member", ACCOUNT_PW: "env-secret" } },
  });
  for (const mall of ["cheonyu", "ccdome"]) {
    assert.throws(() => context.createCartRunConfig(mall, { accountId: "member", accountPw: "secret" }, {}), /등록.*계정/);
  }
  assert.equal(resolutions, 0);
  assert.equal(context.createCartRunConfig("cheonyu", { accountId: "member", accountPw: "secret", localCredentialId: "registered" }, {}).accountId, "member");
  const batch = extractFunctions(source, ["getCartAccount", "createCartRunConfig", "uploadCartItems"], {
    activeCartUpload: null, AbortController, resolveProxyProfileInput: () => ({}), resolveRunConfig,
    createAccountLockKey: () => "fixture-key", selectedOutputRoot: "fixture-output",
    getDefaultOutputRoot: () => "fixture-output", process: { env: {} },
  });
  await assert.rejects(batch.uploadCartItems({}), /등록.*계정/);
  for (const [site, otherSite] of [["cheonyu", "ccdome"], ["ccdome", "cheonyu"]]) {
    const account = { accountId: "member", accountPw: "secret", localCredentialId: "registered", accountMall: otherSite };
    await assert.rejects(batch.uploadCartItems({ accounts: { [site]: account } }), /공통 또는 .+ 전용 계정/);
  }
});

test("legacy proxy remains enabled without rewriting saved credentials", (t) => {
  const { store } = fixture(t);
  const data = JSON.stringify({ version: 1, proxies: [{ id: "old", name: "legacy", server: "http://127.0.0.1:8000", username: "fixture", password: "fixture-secret" }], openAiKeys: [] });
  fs.writeFileSync(store.filePath, data);
  assert.equal(store.getProxy("old").includeInRotation, true);
  assert.equal(store.getProxy("old").provider, "other");
  assert.equal(store.getProxies()[0].includeInRotation, true);
  assert.equal(store.getSummary().proxies[0].includeInRotation, true);
  assert.equal(fs.readFileSync(store.filePath, "utf8"), data);
});

test("every Cheonyu collection rejects absent or damaged proxy settings without using environment fallback", () => {
  const base = { mall: "cheonyu", accountId: "fixture", accountPw: "fixture" };
  const env = { CHEONYU_PROXY_1_SERVER: "http://127.0.0.1:8000", CHEONYU_PROXY_1_USERNAME: "env-user", CHEONYU_PROXY_1_PASSWORD: "env-secret" };
  for (const missing of [{}, { cheonyuProxyProfileId: "damaged" }, { cheonyuProxyProfileId: "damaged", cheonyuProxyServer: " " },
    { cheonyuProxyUsername: "fixture" }, { cheonyuProxyServer: "file:///proxy" }, { cheonyuProxyServer: "socks5:///" }]) {
    assert.throws(() => resolveRunConfig({ ...base, ...missing }, env), /프록시/);
  }
  const input = { ...base, cheonyuProxyServer: "http://127.0.0.1:8000" };
  assert.equal(resolveRunConfig(input, env).proxy.server, "http://127.0.0.1:8000");
  for (const broken of [null, {}, { server: " " }, { server: "file:///proxy" }]) {
    assert.throws(() => resolveRunConfig({ ...input, cheonyuProxyRotation: [{ server: "http://127.0.0.1:8001" }, broken] }, env), /프록시/);
  }
  const ccdome = resolveRunConfig({ ...base, mall: "ccdome" }, env);
  assert.equal(ccdome.proxy, undefined, "other malls retain their existing connection policy");
});

test("direct Cheonyu collection and cart entry points reject missing proxies before any browser launches", async () => {
  const { runCheonyu } = require("../src/malls/cheonyu");
  const { runCheonyuPublic } = require("../src/malls/cheonyu/public-collection");
  const { runCheonyuLifecycle } = require("../src/malls/cheonyu/lifecycle-collection");
  const { runCheonyuCartUpload } = require("../src/cart-uploader");
  const { createLifecycleConnection } = require("../src/malls/cheonyu/lifecycle-connection");
  let launches = 0;
  const options = { browserType: { launch: async () => { launches++; throw new Error("must not launch"); } } };
  for (const proxy of [undefined, {}, { server: " " }, { server: "file:///proxy" },
    { server: "http://127.0.0.1:8000", username: "fixture" }]) {
    const config = { mall: "cheonyu", collectionKind: "inventory", proxy };
    await assert.rejects(runCheonyu(config, options), /프록시/);
    await assert.rejects(runCheonyuPublic(config, options), /프록시/);
    await assert.rejects(runCheonyuLifecycle(config, options), /프록시/);
    await assert.rejects(runCheonyuCartUpload(config, [], options), /프록시/);
    assert.throws(() => createLifecycleConnection({}, config, {}), /프록시/);
  }
  const config = { mall: "cheonyu", collectionKind: "changes", proxy: { server: "http://127.0.0.1:8000" } };
  await assert.rejects(runCheonyu({ ...config, proxyRotation: [{ proxy: {} }] }, options), /프록시/);
  await assert.rejects(runCheonyuLifecycle(config, { ...options, workerConfigs: [config, { proxy: {} }] }), /프록시/);
  assert.equal(launches, 0);
});

test("rotation exclusion persists while blank-password edits retain the existing password", (t) => {
  const { store } = fixture(t);
  const saved = store.saveProxy({ name: "fixture", server: "127.0.0.1:8000", username: "fixture", password: "fixture-secret" });
  const id = saved.selectedId;
  assert.equal(saved.summary.proxies[0].includeInRotation, true);
  const disabled = store.saveProxy({ id, name: "fixture", server: "127.0.0.1:8000", username: "fixture", password: "", includeInRotation: false });
  assert.equal(disabled.summary.proxies[0].includeInRotation, false);
  assert.equal(store.getProxy(id).password, "fixture-secret");
  assert.equal(Object.hasOwn(disabled.summary.proxies[0], "password"), false);
  store.saveProxy({ id, name: "renamed", server: "127.0.0.1:8000", username: "fixture" });
  assert.equal(store.getProxy(id).includeInRotation, false, "older callers must not silently re-enable an excluded proxy");
  assert.throws(() => store.saveProxy({ id, name: "fixture", server: "127.0.0.1:8000", username: "fixture", includeInRotation: "false" }), /포함 여부/);
});

test("provider registration survives reload and resolves through main without exposing its password", t => {
  const { store } = fixture(t);
  const input = { name: "DataImpulse", provider: "dataimpulse", server: "gw.dataimpulse.com:823", username: "fixture__cr.kr", password: "secret" };
  const saved = store.saveProxy(input);
  const profile = store.getSummary().proxies[0];
  assert.equal(profile.provider, "dataimpulse");
  assert.equal(Object.hasOwn(profile, "password"), false);
  store.saveProxy({ ...input, id: saved.selectedId, password: "" });
  assert.equal(store.getProxy(saved.selectedId).password, "secret");
  assert.throws(() => store.saveProxy({ ...input, name: "mismatch", provider: "decodo" }), /Decodo/);
  assert.throws(() => store.saveProxy({ ...input, name: "invalid", provider: "invalid" }), /공급자/);
  assert.throws(() => store.saveProxy({ ...input, id: saved.selectedId, provider: "decodo", server: "gate.decodo.com:7000", password: "" }), /비밀번호/);
  const source = fs.readFileSync(path.join(__dirname, "../electron/main.js"), "utf8");
  const context = extractFunctions(source, ["resolveProxyProfileInput"], { ensureCredentialStore: () => store });
  const resolved = context.resolveProxyProfileInput(saved.selectedId);
  assert.equal(resolved.cheonyuProxyProvider, "dataimpulse");
  assert.equal(resolved.cheonyuProxyPassword, "secret");
});

test("legacy Decodo and DataImpulse registrations infer providers without rewriting disk", t => {
  const { store } = fixture(t);
  const data = JSON.stringify({ version: 1, proxies: [
    { id: "d", server: "http://gate.decodo.com:7000" },
    { id: "i", server: "http://gw.dataimpulse.com:823" },
  ] });
  fs.writeFileSync(store.filePath, data);
  assert.equal(store.getProxy("d").provider, "decodo");
  assert.equal(store.getProxy("i").provider, "dataimpulse");
  assert.equal(fs.readFileSync(store.filePath, "utf8"), data);
});

test("collection rotation excludes disabled profiles, preserves order, and refuses an excluded starting profile", () => {
  const source = fs.readFileSync(path.join(__dirname, "../electron/main.js"), "utf8");
  const profiles = [
    { id: "1", name: "one", server: "http://127.0.0.1:8001", includeInRotation: true },
    { id: "2", name: "two", server: "http://127.0.0.1:8002", includeInRotation: false },
    { id: "3", name: "three", server: "http://127.0.0.1:8003" },
  ];
  const context = extractFunctions(source, ["resolveProxyProfileInput", "resolveProxyRotationInput"], {
    ensureCredentialStore: () => ({
      getProxy: (id) => profiles.find((profile) => profile.id === id),
      getProxies: () => profiles,
    }),
  });
  assert.deepEqual(Array.from(context.resolveProxyRotationInput("3").cheonyuProxyRotation, (profile) => profile.profileId), ["3", "1"]);
  assert.throws(() => context.resolveProxyRotationInput("2"), /제외/);
  assert.equal(context.resolveProxyProfileInput("2").cheonyuProxyProfileId, "2", "explicit test/cart access remains possible");
  assert.equal(context.resolveProxyRotationInput("").cheonyuProxyRotation, undefined);
  profiles.push({ id: "4", name: "DataImpulse", server: "http://gw.dataimpulse.com:823",
    username: "fixture", password: "fixture", includeInRotation: false });
  assert.equal(context.resolveProxyRotationInput("4").cheonyuProxyProfileId, "4");
  assert.equal(context.resolveProxyRotationInput("4").cheonyuProxyRotation, undefined);
});

test("proxy editor sends rotation inclusion without sending a blank password", async () => {
  const app = fs.readFileSync(path.join(__dirname, "../public/app.js"), "utf8");
  const elements = {
    proxyFormTitle: {}, saveProxyProfileButton: {}, proxyRegisterName: { value: "fixture", focus() {} },
    proxyRegisterServer: { value: "127.0.0.1:8000" }, proxyRegisterUsername: { value: "fixture" },
    proxyRegisterPassword: { value: "" }, proxyIncludeInRotation: { checked: true },
    proxyRegisterProvider: { value: "other" }, proxyProviderHelp: {},
    cheonyuProxyProfileSelect: { value: "fixture-id" },
  };
  let saved;
  const profile = { id: "fixture-id", name: "fixture", server: "127.0.0.1:8000", username: "fixture", includeInRotation: false };
  const context = extractFunctions(app, ["updateProxyProviderForm", "resetProxyProfileForm", "editProxyProfile", "saveProxyProfile"], {
    elements, state: { editingProxyProfileId: "" }, getProxyProfile: () => profile,
    clearError() {}, clearSuccess() {}, setManagerMessage() {}, normalizeText: (value) => value.trim(),
    applyCredentialProfiles() {}, window: { collectorApp: { async saveProxyProfile(value) { saved = value; return { summary: {} }; } } },
  });
  context.editProxyProfile("fixture-id");
  assert.equal(elements.proxyIncludeInRotation.checked, false);
  await context.saveProxyProfile();
  assert.equal(saved.includeInRotation, false);
  assert.equal(saved.provider, "other");
  assert.equal(Object.hasOwn(saved, "password"), false);
  assert.equal(elements.proxyIncludeInRotation.checked, true, "new profile defaults to included after reset");
});

test("excluding a repeat plan's starting proxy cancels that reservation without changing other plans", () => {
  const app = fs.readFileSync(path.join(__dirname, "../public/app.js"), "utf8");
  const state = {
    repeatPlans: new Map([
      ["excluded-run", { basePayload: { proxyProfileId: "excluded" } }],
      ["included-run", { basePayload: { proxyProfileId: "included" } }],
      ["sticky-run", { basePayload: { proxyProfileId: "sticky" } }],
    ]),
    repeatTimers: new Map([["excluded-run", 1], ["included-run", 2], ["sticky-run", 3]]),
    repeatLaunching: new Set(),
  };
  const canceled = [];
  const context = extractFunctions(app, ["clearRepeatPlan", "isDataImpulseProfile", "applyCredentialProfiles"], {
    state, window: { clearTimeout: (id) => canceled.push(id) },
    renderProxyProfileSelects() {}, renderOpenAiProfileSelect() {}, renderProxyProfileList() {}, renderOpenAiProfileList() {},
    connectionTestView: { setProxies(profiles) { assert.equal(profiles.length, 3, "excluded proxies remain manually testable"); } },
    oliveYoungCollectionView: { setCredentialProfiles() {} }, individualView: { setWorker() {} },
  });
  context.applyCredentialProfiles({ proxies: [
    { id: "excluded", includeInRotation: false }, { id: "included", includeInRotation: true },
    { id: "sticky", provider: "dataimpulse", includeInRotation: false },
  ] });
  assert.equal(state.repeatPlans.has("excluded-run"), false);
  assert.equal(state.repeatPlans.has("included-run"), true);
  assert.equal(state.repeatPlans.has("sticky-run"), true);
  assert.deepEqual(canceled, [1]);
});
