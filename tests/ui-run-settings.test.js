const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");
const cheerio = require("cheerio");
const { getPublicDefaults, resolveRunConfig, toSafeConfig } = require("../src/config");
const { getLightweightLaunchArgs, installLightweightNetworkPolicy } = require("../src/utils/browser");

const appSource = fs.readFileSync(path.join(__dirname, "../public/app.js"), "utf8");
const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");
const account = { accountId: "fixture", accountPw: "fixture", cheonyuProxyServer: "http://proxy.fixture.invalid:8080" };

function uiFunctions(names, globals = {}) {
  const context = vm.createContext(globals);
  for (const name of names) {
    const source = appSource.match(new RegExp(`^(?:async )?function ${name}\\([^]*?^\\}`, "m"));
    assert.ok(source, `${name} function exists`);
    vm.runInContext(source[0], context);
  }
  return context;
}

test("브라우저 표기와 이미지 차단이 수집 기본값이다", () => {
  const defaults = getPublicDefaults({});
  const config = resolveRunConfig(account, {});
  assert.equal(defaults.envDefaults.showBrowser, true);
  assert.equal(defaults.envDefaults.blockImages, true);
  assert.equal(config.headless, false);
  assert.equal(config.blockImages, true);
  assert.deepEqual(getLightweightLaunchArgs(config), ["--blink-settings=imagesEnabled=false"]);
  assert.equal(config.requestDelayMs, 300);
  assert.equal(config.detailRequestDelayMs, 1000);
  assert.equal(config.detailConcurrency, 3);
  assert.equal(resolveRunConfig({ ...account, showBrowser: false }, {}).headless, true);
  // UI 제거와 무관하게 기존 환경 설정은 지원한다.
  assert.equal(resolveRunConfig(account, { USER_AGENT: "Fixture Agent" }).userAgent, "Fixture Agent");
});

test("프록시 교체 페이지 설정은 기본 10이며 안전한 정수로 전달된다", () => {
  assert.equal(getPublicDefaults({}).envDefaults.proxyRotationPages, 10);
  const cases = [[undefined, 10], ["", 10], ["7", 7], [2.9, 2], [0, 1], [-4, 1], [1001, 1000], ["invalid", 10]];
  for (const [input, expected] of cases) {
    const config = resolveRunConfig({ ...account, proxyRotationPages: input }, {});
    assert.equal(config.proxyRotationPages, expected);
    assert.equal(toSafeConfig(config).proxyRotationPages, expected);
  }
});

test("천유 수집과 배치는 프록시 없이 IPC를 보내지 않고 과자생각은 유지한다", async () => {
  const calls = [];
  const selected = { localCredentialId: "member", accountId: "fixture", accountPw: "fixture" };
  const context = uiFunctions(["prepareCollectionPayload", "requireRegisteredAccountPayload", "requireCheonyuProxyPayload", "startCollectionPayload", "startCollectionBatch"], {
    state: { accounts: [{ id: "member", loginId: "fixture", password: "fixture" }], defaults: { envDefaults: { mall: "cheonyu" } } },
    withCollectionRetryAccounts: payload => payload,
    window: { collectorApp: {
      start: async payload => { calls.push(payload); return { id: "run" }; },
      startBatch: async payloads => { calls.push(payloads); return payloads.map(() => ({ id: "run" })); },
      getState: async () => ({}),
    } }, registerCollectionRepeatPlan: () => {}, handleStateChanged: () => {}, showSuccess: () => {}, displayNumber: String,
  });
  await assert.rejects(context.startCollectionPayload({ ...selected, mall: "cheonyu" }), /프록시를 먼저 선택/);
  await assert.rejects(context.startCollectionPayload(selected), /프록시를 먼저 선택/);
  await assert.rejects(context.startCollectionBatch([
    { ...selected, mall: "cheonyu", proxyProfileId: "fixture" }, { ...selected, mall: "cheonyu" },
  ]), /프록시를 먼저 선택/);
  assert.equal(calls.length, 0);
  await context.startCollectionPayload({ ...selected, mall: "ccdome" });
  await context.startCollectionPayload({ ...selected, mall: "cheonyu", proxyProfileId: "fixture" });
  assert.equal(calls.length, 2);

  const soldOut = { mall: "cheonyu", collectionKind: "changes", changeType: "soldOut" };
  context.state.accounts = [];
  await assert.rejects(context.startCollectionPayload(soldOut), /프록시를 먼저 선택/);
  await context.startCollectionPayload({ ...soldOut, proxyProfileId: "fixture",
    ...selected, retryAccounts: [selected] });
  assert.deepEqual({ ...calls.at(-1) }, { ...soldOut, proxyProfileId: "fixture" });
});

test("환경 계정이 있어도 등록 계정만 표시하고 계정 미등록·미선택·삭제 시 실행하지 않는다", async () => {
  const stored = new Map();
  const select = { value: "", children: [], replaceChildren() { this.children = []; }, append(node) { this.children.push(node); } };
  const state = { accounts: [], defaults: { envDefaults: { mall: "cheonyu", hasAccountId: true, hasAccountPw: true } } };
  const elements = { accountSelect: select, accountHelp: { textContent: "" }, mall: { value: "cheonyu" }, category: { value: "" } };
  const context = uiFunctions(["getAccountsForMall", "getSelectedMall", "getSelectedAccount", "updateAccountHelp", "renderAccountSelect", "buildPayload",
    "prepareCollectionPayload", "requireRegisteredAccountPayload", "requireCheonyuProxyPayload", "startCollectionPayload", "startCollectionBatch"], {
    state, elements, SELECTED_ACCOUNT_STORAGE_KEY: "selected",
    withCollectionRetryAccounts: payload => payload,
    document: { createElement: () => ({ value: "", textContent: "" }) },
    localStorage: { getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value), removeItem: key => stored.delete(key) },
    window: { collectorApp: { start() { assert.fail("must not send an IPC request"); }, startBatch() { assert.fail("must not send an IPC batch"); } } },
  });
  context.renderAccountSelect();
  assert.deepEqual(select.children.map(option => option.textContent), ["계정을 먼저 등록하세요"]);
  assert.match(elements.accountHelp.textContent, /한 개 이상 등록/);
  assert.throws(() => context.buildPayload(), /등록하고.*선택/);
  await assert.rejects(context.startCollectionPayload({ mall: "cheonyu", proxyProfileId: "proxy" }), /등록.*선택/);
  state.accounts.push({ id: "member", name: "등록 계정", loginId: "fixture", password: "fixture" });
  context.renderAccountSelect();
  assert.deepEqual(select.children.map(option => option.textContent), ["등록 계정 선택", "등록 계정"]);
  const selected = { mall: "cheonyu", proxyProfileId: "proxy", localCredentialId: "member", accountId: "fixture", accountPw: "fixture" };
  assert.doesNotThrow(() => context.requireRegisteredAccountPayload(selected));
  assert.throws(() => context.requireRegisteredAccountPayload({ ...selected, accountPw: "other" }), /등록.*선택/);
  await assert.rejects(context.startCollectionBatch([selected, { ...selected, localCredentialId: "deleted" }]), /등록.*선택/);
  state.accounts.splice(0);
  await assert.rejects(context.startCollectionPayload(selected), /등록.*선택/);
});

test("천유 장바구니·계정 생성은 프록시 미선택 시 시작하지 않는다", async () => {
  const selections = {
    cartCheonyuAccountSelect: { value: "cheonyu" }, cartCcdomeAccountSelect: { value: "ccdome" },
    cartCheonyuProxyProfileSelect: { value: "" }, browserMode: { value: "show-no-images" },
    cheonyuProxyProfileSelect: { value: "", focus() {} },
    cheonyuSignupButtons: [{ disabled: false }, { disabled: false }],
  };
  const status = { hidden: true, textContent: "" }; let signupCalls = 0;
  const context = uiFunctions(["buildCartBatchPayload", "createCheonyuAccount"], {
    elements: selections, getAccountByLocalId: id => id ? { loginId: id, password: "fixture", name: id, id } : null,
    document: { querySelector: () => status }, window: { collectorApp: { runTestAccountSignup: async () => { signupCalls++; } } },
  });
  assert.throws(() => context.buildCartBatchPayload(), /천유 장바구니.*프록시/);
  selections.cartCheonyuAccountSelect.value = "";
  assert.equal(context.buildCartBatchPayload().proxyProfileId, undefined);
  selections.cartCheonyuAccountSelect.value = "cheonyu";
  selections.cartCheonyuProxyProfileSelect.value = "fixture";
  assert.equal(context.buildCartBatchPayload().proxyProfileId, "fixture");
  await context.createCheonyuAccount();
  assert.equal(signupCalls, 0);
  assert.ok(selections.cheonyuSignupButtons.every(button => !button.disabled));
  assert.equal(status.hidden, false);
  assert.match(status.textContent, /프록시를 먼저 선택/);
});

test("천유 계정 생성 확인 후 목록 등록에 실패해도 생성 결과는 성공이다", async () => {
  const status = { hidden: true, textContent: "" };
  const buttons = [{ disabled: false }, { disabled: false }];
  const context = uiFunctions(["createCheonyuAccount"], {
    elements: { cheonyuProxyProfileSelect: { value: "proxy" }, cheonyuSignupButtons: buttons },
    document: { querySelector: () => status },
    window: { collectorApp: { runTestAccountSignup: async () => ({ id: "fixture", pw: "fixture" }) } },
    registerCreatedCheonyuAccount() { throw new Error("Fixture storage error"); },
  });
  const pending = context.createCheonyuAccount();
  assert.ok(buttons.every(button => button.disabled));
  assert.equal((await context.createCheonyuAccount()).outcome, "busy");
  const result = await pending;

  assert.equal(result.outcome, "success");
  assert.equal(result.listRegistrationFailed, true);
  assert.ok(buttons.every(button => !button.disabled));
  assert.match(status.textContent, /가입을 완료했지만 등록 계정 목록에 추가하지 못했습니다/);
});

test("천유 생성 결과를 등록하면 기존 분류를 유지하고 새 계정은 천유로 저장한다", () => {
  const previous = [{ id: "old" }, { id: "snack", mall: "ccdome" }];
  const storage = new Map([["accounts", JSON.stringify(previous)]]);
  const context = uiFunctions(["registerCreatedCheonyuAccount", "saveRegisteredAccount", "readStoredAccounts", "writeStoredAccounts"], {
    ACCOUNT_STORAGE_KEY: "accounts", state: { accounts: previous },
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    createAccountId: () => "new", renderAccountSelectors() {}, renderAccountList() {},
  });
  const created = context.registerCreatedCheonyuAccount({ id: "fixture", pw: "fixture" });
  const persisted = JSON.parse(storage.get("accounts"));
  assert.deepEqual(persisted.slice(0, 2), previous);
  assert.equal(created.mall, "cheonyu");
  assert.equal(persisted[2].mall, "cheonyu");
  assert.equal(persisted[2].id, created.id);
});

function autoSignupFixture({ plan = {}, legacy = false, outcomes = [], random = () => 0.5, startMs = Date.parse("2026-12-01T03:00:00Z") } = {}) {
  const scheduler = appSource.match(/^const AUTO_SIGNUP_STORAGE_KEY\b[^]*?^scheduleAutoSignup\(\);/m);
  assert.ok(scheduler, "자동생성 스케줄러가 존재해야 합니다.");
  const storageKey = "mall-collector-cheonyu-auto-signup-v2";
  let now = startMs;
  let savedPlan = JSON.stringify(legacy ? plan : {
    version: 4, enabled: true, target: 1, attempts: 0, successes: 0,
    weekStart: Date.parse("2026-11-29T15:00:00Z"),
    dayStart: Date.parse("2026-11-30T15:00:00Z"),
    nextAtMs: now, initialDay: false, ...plan,
  });
  const timers = new Map();
  const elements = new Map();
  let nextTimerId = 0;
  let signupCalls = 0;
  let registrations = 0;
  let startFromApi;
  let stopFromApi;
  class FixtureDate extends Date {
    static now() { return now; }
  }

  const context = uiFunctions(["createCheonyuAccount"], {
    Date: FixtureDate,
    elements: {
      cheonyuProxyProfileSelect: { value: "fixture-proxy" },
      cheonyuSignupButtons: [{ disabled: false }, { disabled: false }],
    },
    Math: Object.assign(Object.create(Math), { random }),
    localStorage: {
      getItem: key => key === storageKey ? savedPlan : null,
      setItem(key, value) {
        assert.equal(key, storageKey);
        savedPlan = value;
      },
    },
    document: {
      querySelector(selector) {
        if (!elements.has(selector)) elements.set(selector, { addEventListener() {}, focus() {} });
        return elements.get(selector);
      },
      addEventListener() {},
    },
    window: {
      collectorApp: {
        onAutoSignupStart(callback) { startFromApi = callback; },
        onAutoSignupStop(callback) { stopFromApi = callback; },
        async runTestAccountSignup() {
          const { outcome, elapsedMs = 0 } = outcomes[signupCalls++] || {};
          now += elapsedMs;
          if (outcome === "success") return { id: "fixture", pw: "fixture" };
          if (outcome === "canceled") return { canceled: true };
          if (outcome === "failed") throw new Error("fixture failure");
          return { outcome };
        },
      },
      addEventListener() {},
      setTimeout(callback, delay) {
        const id = ++nextTimerId;
        timers.set(id, { callback, delay });
        return id;
      },
      clearTimeout: id => timers.delete(id),
    },
    registerCreatedCheonyuAccount() {
      registrations++;
      return { name: "fixture" };
    },
  });
  vm.runInContext(scheduler[0], context);

  return {
    get now() { return now; },
    get plan() { return JSON.parse(savedPlan); },
    get calls() { return signupCalls; },
    get registrations() { return registrations; },
    get scheduleMessage() { return elements.get("#autoSignupScheduleStatus")?.textContent; },
    get modalMessage() { return elements.get("#autoSignupModalMessage")?.textContent; },
    get delay() { return [...timers.values()][0]?.delay; },
    startFromApi(weeklyCount) {
      return startFromApi({ weeklyCount });
    },
    stopFromApi() {
      stopFromApi();
    },
    openSettings() {
      context.openAutoSignupModal();
      return elements.get("#autoSignupWeeklyCount").value;
    },
    setTarget(value) {
      elements.get("#autoSignupWeeklyCount").valueAsNumber = value;
      context.startAutoSignup();
    },
    async runTimer() {
      assert.equal(timers.size, 1);
      const [id, { callback, delay }] = timers.entries().next().value;
      timers.delete(id);
      now += delay;
      callback();
      await new Promise(resolve => setImmediate(resolve));
    },
  };
}

test("천유 자동생성은 실패와 취소를 5분 내 다른 시각에 재시도하고 등록 성공으로 목표를 채운다", async () => {
  let random = 0.2;
  const fixture = autoSignupFixture({
    outcomes: [{ outcome: "failed", elapsedMs: 6 * 60_000 }, { outcome: "canceled" }, { outcome: "success" }],
    random: () => random,
  });
  assert.equal(fixture.delay, 0);

  await fixture.runTimer();
  assert.equal(fixture.plan.successes, 0);
  const firstRetry = fixture.delay;
  assert.ok(firstRetry > 0 && firstRetry <= 5 * 60_000);
  assert.equal(fixture.plan.nextAtMs, fixture.now + firstRetry);

  random = 0.8;
  await fixture.runTimer();
  assert.equal(fixture.plan.successes, 0);
  assert.ok(fixture.delay > firstRetry && fixture.delay <= 5 * 60_000);

  await fixture.runTimer();
  assert.equal(fixture.calls, 3);
  assert.equal(fixture.plan.successes, 1);
  assert.equal(fixture.delay, Date.parse("2026-12-06T15:00:00Z") - fixture.now);
});

test("기존 일일 자동생성은 주간 목표를 입력하면 보관된 성공 건수부터 이어간다", async () => {
  const fixture = autoSignupFixture({
    legacy: true,
    plan: { dayKey: "2026-11-30", enabled: true, target: 4, attempts: 4, successes: 2 },
    outcomes: [{ outcome: "success" }],
  });
  assert.equal(fixture.delay, undefined);
  assert.equal(fixture.openSettings(), "");
  for (const invalid of [NaN, 0, -1, 2.5]) {
    fixture.setTarget(invalid);
    assert.match(fixture.modalMessage, /1 이상의 정수/);
    assert.equal(fixture.delay, undefined);
  }

  fixture.setTarget(5);
  assert.equal(fixture.plan.target, 5);
  assert.equal(fixture.plan.successes, 2);
  await fixture.runTimer();
  assert.equal(fixture.calls, 1);
  assert.equal(fixture.plan.successes, 3);
  assert.equal(fixture.openSettings(), 5);
  fixture.setTarget(3);
  assert.match(fixture.scheduleMessage, /주간 생성 목표 달성.*3\/3개/);
});

test("천유 자동생성은 자정이 지나도 목표를 이어가고 월요일만 성공 건수를 초기화한다", async () => {
  const startMs = Date.parse("2026-12-05T08:59:30Z");
  const fixture = autoSignupFixture({
    startMs,
    plan: { target: 2, successes: 1, attempts: 1, nextAtMs: 0, dayStart: Date.parse("2026-12-04T15:00:00Z") },
    outcomes: [{ outcome: "success" }, { outcome: "success" }],
  });
  await fixture.runTimer();
  assert.equal(fixture.calls, 0);
  assert.equal(fixture.plan.successes, 1);
  await fixture.runTimer();
  assert.equal(fixture.calls, 1);
  assert.equal(fixture.plan.successes, 2);
  assert.equal(fixture.delay, Date.parse("2026-12-06T15:00:00Z") - fixture.now);

  await fixture.runTimer();
  assert.equal(fixture.calls, 1);
  assert.equal(fixture.plan.successes, 0);
  assert.equal(fixture.plan.attempts, 0);
  assert.equal(fixture.plan.target, 2);
  await fixture.runTimer();
  assert.equal(fixture.calls, 2);
  assert.equal(fixture.plan.successes, 1);
});

test("API에서 천유 자동생성을 중지하면 예약을 지우고 중지 상태를 복원한다", () => {
  const fixture = autoSignupFixture({ plan: { target: 6, attempts: 2, successes: 1 } });
  assert.equal(fixture.delay, 0);
  fixture.stopFromApi();
  fixture.stopFromApi();
  assert.equal(fixture.delay, undefined);
  assert.equal(fixture.calls, 0);
  assert.equal(fixture.plan.enabled, false);
  assert.equal(fixture.plan.target, 6);
  assert.equal(fixture.plan.successes, 1);
  assert.match(fixture.scheduleMessage, /자동생성 중지됨/);
  assert.equal(autoSignupFixture({ plan: fixture.plan }).delay, undefined);
});

test("API에서 천유 자동생성을 시작하고 재개해도 이번 주 성공 건수가 이어진다", async () => {
  const fixture = autoSignupFixture({
    legacy: true,
    plan: { dayKey: "2026-11-30", attempts: 2, successes: 1 },
    outcomes: [{ outcome: "success" }],
  });
  assert.equal(fixture.startFromApi().code, "APP_AUTO_SIGNUP_TARGET_REQUIRED");
  assert.equal(fixture.delay, undefined);
  assert.equal(fixture.startFromApi(3).enabled, true);
  assert.equal(fixture.plan.target, 3);
  assert.equal(fixture.plan.successes, 1);
  assert.equal(fixture.delay, 0);

  fixture.stopFromApi();
  assert.equal(fixture.delay, undefined);
  assert.equal(fixture.startFromApi().enabled, true);
  const signup = fixture.runTimer();
  assert.equal(fixture.startFromApi().enabled, true);
  assert.equal(fixture.startFromApi(5).code, "APP_AUTO_SIGNUP_BUSY");
  await signup;
  assert.equal(fixture.calls, 1);
  assert.equal(fixture.plan.successes, 2);
  assert.equal(autoSignupFixture({ plan: fixture.plan }).plan.enabled, true);
});

test("접속 테스트는 천유 하위 도메인·끝점에도 프록시를 요구하고 다른 URL은 직접 테스트한다", async t => {
  process.env.PLAYWRIGHT_BROWSERS_PATH ||= "0";
  const { chromium } = require("rebrowser-playwright");
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext(); await context.setOffline(true);
  const page = await context.newPage(); page.setDefaultTimeout(5000);
  const $ = cheerio.load(html);
  await page.setContent($("#connectionTestForm").toString() + $("#connectionTestResults").toString() +
    $('section[aria-label="천유 상품 HTML 직접 요청"]').toString());
  await page.addScriptTag({ path: path.join(__dirname, "../public/html-product-test-view.js") });
  await page.addScriptTag({ path: path.join(__dirname, "../public/connection-test-view.js") });
  await page.evaluate(() => {
    window.requests = [];
    window.collectorApp = {
      testConnection: async input => { window.requests.push({ kind: "connection", ...input }); return {
        success: true, proxyName: "fixture", requestedUrl: input.url, startedAt: new Date().toISOString(), elapsedMs: 1, statusCode: 200, message: "fixture",
      }; },
      testProductHtml: async input => { window.requests.push({ kind: "html", ...input }); return { success: false, productId: "fixture", proxyName: "fixture", reason: "fixture" }; },
    };
    const view = window.createConnectionTestView({ document, getApi: () => window.collectorApp });
    view.setProxies([{ id: "fixture", name: "fixture", server: "http://proxy.fixture.invalid:8080" }]);
    view.bindEvents();
  });
  for (const target of ["https://CHEONYU.COM./", "https://sub.cheonyu.com/member/login.html"]) {
    await page.locator("#connectionTestUrl").fill(target);
    await page.locator("#connectionTestButton").click();
    assert.match(await page.locator("#connectionTestStatus").innerText(), /프록시를 먼저 선택/);
  }
  assert.equal(await page.evaluate(() => window.requests.length), 0);
  await page.locator("#connectionTestUrl").fill("https://cheonyu.com.other.invalid/");
  await page.locator("#connectionTestButton").click();
  await page.waitForFunction(() => window.requests.length === 1);
  assert.equal(await page.evaluate(() => window.requests[0].proxyProfileId), "");
  await page.locator("#connectionTestProxy").selectOption("fixture");
  await page.locator("#connectionTestUrl").fill("https://www.cheonyu.com/");
  await page.locator("#connectionTestButton").click();
  await page.waitForFunction(() => window.requests.length === 2);
  await page.locator("#connectionTestProxy").selectOption("");
  await page.locator("#productHtmlTestUrl").fill("93060");
  await page.locator("#productHtmlTestButton").click();
  assert.match(await page.locator("#productHtmlTestStatus").innerText(), /프록시를 먼저 선택/);
  assert.equal(await page.evaluate(() => window.requests.length), 2);
  await page.locator("#connectionTestProxy").selectOption("fixture");
  await page.locator("#productHtmlTestButton").click();
  await page.waitForFunction(() => window.requests.length === 3);
  assert.equal(await page.evaluate(() => window.requests[2].kind), "html");
});

test("화면의 기본 표시·선택 문구와 프록시 입력을 제공하고 User-Agent 입력은 제거한다", () => {
  const $ = cheerio.load(html);
  assert.equal($("#mall option[value='']").text(), "쇼핑몰을 선택하세요");
  for (const selector of ["#browserMode", "#lifecycleBrowser"]) {
    assert.deepEqual($(`${selector} option`).map((_, option) => $(option).val()).get(), ["show", "show-no-images", "hide"]);
    assert.equal($(`${selector} option[selected]`).val(), "show-no-images");
  }
  assert.equal($("#cheonyuUserAgent").length, 0);
  assert.equal($("details.advanced-settings #proxyRotationPages").length, 1);
  assert.equal($("#proxyRotationPages").attr("min"), "1");
  assert.match($("#detailRequestDelayMs").parent().text(), /다음 상품 상세 페이지 요청을 시작하기까지의 간격/);
  assert.match($("#detailRequestDelayMs").parent().text(), /1000ms는 1초/);
  assert.equal(appSource.includes("cheonyuUserAgent"), false);
});

test("세 브라우저 모드는 이미지 차단을 분리하고 표시 모드의 CSS를 유지한다", async () => {
  for (const [input, imagesBlocked, cssBlocked] of [
    [{ showBrowser: true, blockImages: false }, false, false],
    [{ showBrowser: true, blockImages: true }, true, false],
    [{ showBrowser: false, blockImages: false }, true, true],
  ]) {
    const config = resolveRunConfig({ ...account, ...input }, {});
    assert.equal(config.headless, !input.showBrowser);
    assert.equal(toSafeConfig(config).blockImages, imagesBlocked);
    assert.equal(getLightweightLaunchArgs(config).includes("--blink-settings=imagesEnabled=false"), imagesBlocked);
    const commands = new Map();
    const context = { pages: () => [{}], newCDPSession: async () => ({ send: async (method, params) => commands.set(method, params) }) };
    await installLightweightNetworkPolicy(context, config);
    const blocked = commands.get("Network.setBlockedURLs").urls;
    assert.equal(blocked.includes("*.jpg*"), imagesBlocked);
    assert.equal(blocked.includes("*.css*"), cssBlocked);
    assert.equal(blocked.includes("*.woff2*"), cssBlocked);
    assert.equal(blocked.includes("*.mp4*"), true);
    assert.equal(commands.get("Network.setCacheDisabled").cacheDisabled, false);
  }
});

test("수집 요청에는 천유 프록시 교체 간격만 추가되고 다른 쇼핑몰에는 보내지 않는다", () => {
  const field = (value) => ({ value });
  const elements = {
    mall: field("cheonyu"), category: field(""), collectionMode: field("general"),
    browserMode: field("show"), pageStart: field("1"), pageEnd: field("10"),
    proxyRotationPages: field("7"), cheonyuProxyProfileSelect: field("proxy-fixture"),
    openAiProfileSelect: field("key-fixture"),
  };
  const context = uiFunctions(["setNumberIfPresent", "buildPayload"], {
    elements, state: { defaults: { envDefaults: { mall: "cheonyu" } } },
    getSelectedAccount: () => ({ id: "member", loginId: "fixture", password: "fixture" }), getExecutionOptions: () => ({}), validateDetailPageRange: () => {},
  });
  const payload = context.buildPayload();
  assert.equal(payload.proxyRotationPages, 7);
  assert.equal(payload.showBrowser, true);
  elements.browserMode.value = "show-no-images";
  assert.equal(context.buildPayload().showBrowser, true);
  assert.equal(context.buildPayload().blockImages, true);
  elements.browserMode.value = "hide";
  assert.equal(context.buildPayload().showBrowser, false);
  elements.browserMode.value = "show";
  assert.equal(payload.proxyProfileId, "proxy-fixture");
  elements.mall.value = "ccdome";
  assert.equal(context.buildPayload().proxyRotationPages, undefined);
  elements.mall.value = "cheonyu";
  elements.proxyRotationPages.value = "";
  assert.equal(context.buildPayload().proxyRotationPages, undefined);
});

test("화면의 프록시 교체 간격은 main 입력 허용 목록을 통과해 실행 설정에 반영된다", () => {
  const mainSource = fs.readFileSync(path.join(__dirname, "../electron/main.js"), "utf8");
  const normalizeSource = mainSource.match(/^function normalizeRunInput\([^]*?^\}/m);
  assert.ok(normalizeSource);
  const context = vm.createContext({});
  vm.runInContext(normalizeSource[0], context);
  const request = context.normalizeRunInput({ ...account, mall: "cheonyu", showBrowser: true, blockImages: true, proxyRotationPages: 7, unexpected: "discard" });
  // Main resolves the selected profile after accepting only the public request fields.
  const config = resolveRunConfig({ ...request, cheonyuProxyServer: account.cheonyuProxyServer }, {});
  assert.equal(config.blockImages, true);
  assert.equal(config.headless, false);
  assert.equal(request.proxyRotationPages, 7);
  assert.equal(request.unexpected, undefined);
  assert.equal(config.proxyRotationPages, 7);
});

test("실패 안내는 실제 저장 범위를 표시하고 역순·중간 누락을 완료로 과장하지 않는다", () => {
  const { getRunCheckpointMessage } = uiFunctions(["getRunCheckpointMessage"]);
  const run = {
    status: "failed",
    progress: { savedCheckpoint: { phase: "detail", pageStart: 2, pageEnd: 10, savedThroughPage: 4, savedPages: [2, 3, 4], pageOrder: "asc" } },
  };
  assert.equal(getRunCheckpointMessage(run), "2페이지부터 10페이지까지 작업 도중 실패로 4페이지까지 저장되었습니다.");
  run.progress.savedCheckpoint.savedPages = [2, 3, 4, 6];
  assert.match(getRunCheckpointMessage(run), /저장된 상세 페이지: 2~4, 6페이지/);
  run.progress.savedCheckpoint.savedPages = [10, 9, 8];
  run.progress.savedCheckpoint.pageOrder = "desc";
  run.progress.savedCheckpoint.savedThroughPage = 8;
  assert.match(getRunCheckpointMessage(run), /저장된 상세 페이지: 8~10페이지/);
  run.progress.savedCheckpoint.savedThroughPage = null;
  run.progress.savedCheckpoint.savedPages = [4];
  assert.match(getRunCheckpointMessage(run), /저장된 상세 페이지: 4페이지/);
  run.progress.savedCheckpoint.savedPages = [];
  assert.equal(getRunCheckpointMessage(run), "");
  Object.assign(run.progress.savedCheckpoint, { partialPage: 2, missingProductIds: ["73001", "73002"] });
  assert.equal(getRunCheckpointMessage(run), "2페이지 부분 저장 · 재고 미확인 2개 (상품 번호 73001, 73002)");
  Object.assign(run.progress.savedCheckpoint, { partialPage: 3, pageOrder: "asc", savedPages: [2], savedThroughPage: 2 });
  assert.match(getRunCheckpointMessage(run), /저장 완료 2페이지.*3페이지 부분 저장.*73001, 73002/);
  run.status = "completed";
  assert.equal(getRunCheckpointMessage(run), "");
});

test("실패 실행 박스는 오류와 저장 범위·진단 파일 경로를 함께 텍스트로 보여준다", () => {
  class Element {
    constructor() { this.children = []; this.textContent = ""; this.dataset = {}; }
    append(...children) { this.children.push(...children); }
    setAttribute() {}
    addEventListener() {}
    get childElementCount() { return this.children.length; }
    set innerHTML(_) { assert.fail("run content must use textContent"); }
  }
  const context = uiFunctions(["getRunCheckpointMessage", "getRunRepeatStopReason", "createRunCard"], {
    document: { createElement: () => new Element() },
    state: { repeatPlans: new Map(), repeatTimers: new Map() },
    RUNNING_STATUSES: new Set(["running"]), getStatusLabel: () => "실패",
    getProgressPercent: () => 0, createMetricCard: () => new Element(),
    formatPageRange: () => "2~10", displayNumber: () => "-", formatDetailProgress: () => "0", getRunElapsedText: () => "1m",
  });
  const card = context.createRunCard({ id: "fixture", status: "failed", error: "<error>", diagnosticLogPath: "C:/fixture/run.jsonl", progress: {
    message: "수집 실패", savedCheckpoint: { pageStart: 2, pageEnd: 10, savedThroughPage: 4, savedPages: [2, 3, 4] },
  } });
  const texts = card.children.map((item) => item.textContent);
  assert.ok(texts.includes("실패 원인 · <error>"));
  assert.ok(texts.includes("2페이지부터 10페이지까지 작업 도중 실패로 4페이지까지 저장되었습니다."));
  assert.ok(texts.includes("진단 기록 경로: C:/fixture/run.jsonl (설정 폴더에서 확인)"));
  const failedLogCard = context.createRunCard({ id: "fixture", status: "failed", diagnosticLogPath: "C:/fixture/run.jsonl", diagnosticLogError: "진단 기록 파일을 저장하지 못했습니다." });
  assert.ok(failedLogCard.children.some((item) => item.textContent === "진단 기록 파일을 저장하지 못했습니다."));
  assert.ok(!failedLogCard.children.some((item) => item.textContent.startsWith("진단 기록 경로:")));
  const blockedCard = context.createRunCard({ id: "blocked", status: "failed", error: "HTTP 403", failure: {
    stopAutoRepeat: true, message: "사이트 접근 제한으로 자동 반복을 중단했습니다.",
  } });
  assert.ok(blockedCard.children.some((item) => item.className === "warning-message" && item.textContent === "사이트 접근 제한으로 자동 반복을 중단했습니다."));
});

test("상세 수집 시작 전 실패는 일반·재고 저장 범위를 상세 저장 완료로 표시하지 않는다", () => {
  const { getRunCheckpointMessage } = uiFunctions(["getRunCheckpointMessage"]);
  const run = { status: "failed", request: { collectionMode: "detail" }, progress: {
    savedCheckpoint: { phase: "general", pageStart: 1, pageEnd: 10, savedThroughPage: 10, savedPages: [1,2,3,4,5,6,7,8,9,10], pageOrder: "asc" },
  } };
  assert.match(getRunCheckpointMessage(run), /10페이지까지 저장되었습니다\. 일반·재고 수집 결과입니다\. 상세 페이지 저장은 아직 완료되지 않았습니다\./);
  run.progress.savedCheckpoint.pageOrder = "desc";
  assert.match(getRunCheckpointMessage(run), /저장된 페이지: 1~10페이지\. 일반·재고 수집 결과입니다\./);
  run.progress.savedCheckpoint.phase = "detail";
  assert.ok(!getRunCheckpointMessage(run).includes("상세 페이지 저장은 아직 완료되지 않았습니다"));
  run.progress.savedCheckpoint.phase = "general";
  run.request.collectionMode = "general";
  assert.ok(!getRunCheckpointMessage(run).includes("상세 페이지 저장은 아직 완료되지 않았습니다"));
});

test("목록 페이지 저장은 재고·상세 완료와 구분해 안내한다", () => {
  const { getRunCheckpointMessage } = uiFunctions(["getRunCheckpointMessage"]);
  const run = { status: "failed", request: { collectionMode: "detail" }, progress: {
    savedCheckpoint: { phase: "list", pageStart: 1, pageEnd: 11, savedThroughPage: 10, savedPages: [1,2,3,4,5,6,7,8,9,10], pageOrder: "asc" },
  } };
  const message = getRunCheckpointMessage(run);
  assert.match(message, /10페이지까지 저장되었습니다/);
  assert.match(message, /목록 원본 저장이며, 장바구니 재고·상세 수집은 완료되지 않았습니다/);
  assert.ok(!message.includes("일반·재고 수집 결과입니다"));
});
