process.env.PLAYWRIGHT_BROWSERS_PATH ||= "0";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("rebrowser-playwright");
const { getPublicDefaults } = require("../src/config");

const legacyAccount = { id: "legacy", name: "기존 공통", loginId: "legacy-user", password: "fixture" };

async function openAccountFixture(t, accounts = [legacyAccount]) {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ offline: true, viewport: { width: 1440, height: 1080 } });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.clock.install();
  await page.addInitScript(({ accounts, defaults }) => {
    const key = "mall-collector-accounts-v1";
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(accounts));
    const runs = [];
    const state = () => ({ runs, activeRunCount: runs.filter(run => run.status === "running").length,
      archiveWorker: { serverReady: true, workerConnected: true } });
    let notify;
    window.fixture = {
      calls: [],
      publishRemoteRun() {
        runs.unshift({ id: "from-api", status: "completed",
          request: { collectionMode: "individual", mall: "ccdome", productId: "101", collectKind: "info", source: "api" },
          summary: { product: { id: "101", nameKo: "예시", stockQuantity: 0, saleStatus: "SOLD_OUT" } }, files: {} });
        notify(state());
      },
      completeLatest() {
        runs[0].status = "completed";
        runs[0].finishedAtMs = Date.now();
        notify(state());
      },
    };
    const brands = { brands: [], recent: [], used: 0, remaining: 10, limit: 10 };
    window.collectorApp = {
      getDefaults: async () => ({ ...defaults, app: { version: "fixture" } }),
      getState: async () => state(),
      getBrands: async () => brands,
      getCredentialProfiles: async () => ({
        proxies: [{ id: "proxy", name: "테스트 프록시", provider: "dataimpulse" }],
        openAiKeys: [{ id: "translation", name: "테스트 번역", keyHint: "fixture" }],
      }),
      getUploadApiSettings: async () => ({}),
      setIndividualAccountRegistry: async values => { window.fixture.registry = values; },
      getCollectionUploadLogs: async () => ({ items: [], page: 1, totalPages: 1, totalCount: 0 }),
      onStateChanged(listener) { notify = listener; return () => {}; },
      async start(input) {
        window.fixture.calls.push(input);
        const run = { id: "run-" + window.fixture.calls.length, status: "running", startedAtMs: Date.now(), request: input, progress: {}, files: {} };
        runs.unshift(run);
        return run;
      },
      onOptionBarcodeProgress: () => () => {},
      async runOptionBarcodeCollection(input) { window.fixture.barcode = input; return {}; },
      async refreshBrands(input) { window.fixture.brand = input; return brands; },
      async uploadCartItems(input) { window.fixture.cart = input; return {}; },
    };
  }, { accounts, defaults: getPublicDefaults({}, "fixture-output") });
  await page.goto(pathToFileURL(path.resolve(__dirname, "../public/index.html")).href);
  return page;
}

const menu = (page, view) => page.locator(`a[data-view="${view}"]`).click();

test("개별 수집의 사이트별 선택을 복원하고 로컬·API 실행 결과를 표시한다", async t => {
  const page = await openAccountFixture(t, [
    { ...legacyAccount, id: "stationery", mall: "cheonyu" }, { ...legacyAccount, id: "snack", mall: "ccdome" },
  ]);
  await page.locator("#collectionMode").selectOption("individual");
  await page.locator("#mall").selectOption("cheonyu");
  assert.equal(await page.locator("#pageEnd").isDisabled(), true);
  assert.equal(await page.locator("#openAiProfileSelect").isVisible(), false);
  assert.equal(await page.locator("#outputDirectory").isVisible(), false);
  assert.match(await page.locator("#individualWorkerStatus").innerText(), /연결됨/);
  await page.locator("#accountSelect").selectOption("stationery");
  assert.match(await page.locator("#individualProfileStatus").innerText(), /천유 등록 계정 1개/);
  await page.locator("#cheonyuProxyProfileSelect").selectOption("proxy");
  await page.locator("#mall").selectOption("ccdome");
  assert.equal(await page.locator("#cheonyuProxyProfileSelect").isVisible(), false);
  await page.locator("#accountSelect").selectOption("snack");
  await page.locator("#mall").selectOption("cheonyu");
  assert.equal(await page.locator("#accountSelect").inputValue(), "stationery");
  await page.locator("#individualProductId").fill("95872");
  await page.locator("#runButton").click();
  await page.locator("#runsView.active").waitFor();
  const input = await page.evaluate(() => window.fixture.calls.at(-1));
  assert.equal(input.collectionMode, "individual");
  assert.equal(input.productId, "95872");
  assert.equal(input.collectKind, "stock");
  assert.equal(input.proxyProfileId, "proxy");
  assert.equal(input.localCredentialId, "stationery");
  for (const name of ["category", "pageStart", "openAiProfileId", "retryAccounts"]) assert.ok(!(name in input));
  const registry = await page.evaluate(() => window.fixture.registry);
  assert.deepEqual(registry.map(row => [row.localCredentialId, row.accountMall]), [["stationery", "cheonyu"], ["snack", "ccdome"]]);
  for (const row of registry) assert.equal(row.accountPw, "fixture");
  await page.evaluate(() => window.fixture.publishRemoteRun());
  const remote = page.locator('[data-run-id="from-api"]');
  assert.match(await remote.innerText(), /상품 101.*API 요청/);
  await remote.getByText("수집 결과 JSON", { exact: true }).click();
  assert.match(await remote.locator("pre").innerText(), /"stockQuantity": 0/);
  await page.reload();
  await page.waitForFunction(() => window.fixture.registry?.length === 2);
  await page.locator("#mall").selectOption("ccdome");
  await page.locator("#collectionMode").selectOption("individual");
  assert.equal(await page.locator("#accountSelect").inputValue(), "snack");
  await page.locator("#accountSelect").selectOption("");
  assert.equal(await page.evaluate(() => window.fixture.registry.length), 2);
});
async function openManager(page) {
  await menu(page, "settings");
  await page.locator("#openAccountManagerButton").click();
}

async function register(page, loginId, mall) {
  await page.locator("#accountRegisterName").fill(loginId);
  await page.locator("#accountRegisterId").fill(loginId);
  await page.locator("#accountRegisterPw").fill("fixture");
  if (mall) await page.locator("#accountRegisterMall").selectOption(mall);
  await page.locator("#registerAccountButton").click();
}

async function assertChoices(page, selector, ids) {
  const choices = await page.locator(selector).evaluateAll(nodes => nodes.map(node => node.value).filter(Boolean));
  assert.deepEqual(choices.sort(), [...ids].sort(), selector);
}

function accountScopes(accounts) {
  return accounts.map(({ accountId, accountMall }) => [accountId, accountMall]);
}

test("manual account classifications persist and limit ordinary collection, cart, brand and barcode requests", async t => {
  const page = await openAccountFixture(t);
  await openManager(page);
  assert.equal(await page.locator("#accountRegisterMall").inputValue(), "");
  await register(page, "common");
  await register(page, "cy", "cheonyu");
  await register(page, "snack", "ccdome");
  assert.match(await page.locator("#accountManagerMessage").innerText(), /"snack" 계정을 등록했습니다/);
  assert.equal(await page.locator("#accountRegisterMall").inputValue(), "");
  await page.reload();
  await page.locator("#accountSelect option[value=legacy]").waitFor({ state: "attached" });
  const accounts = await page.evaluate(() => JSON.parse(localStorage.getItem("mall-collector-accounts-v1")));
  const byLogin = Object.fromEntries(accounts.map(account => [account.loginId, account]));
  assert.deepEqual(accounts.map(account => [account.loginId, account.mall || ""]), [
    ["legacy-user", ""], ["common", ""], ["cy", "cheonyu"], ["snack", "ccdome"],
  ]);
  const commonIds = ["legacy", byLogin.common.id];
  const cyIds = [...commonIds, byLogin.cy.id];
  const snackIds = [...commonIds, byLogin.snack.id];

  await menu(page, "new-collection");
  await assertChoices(page, "#accountSelect option", cyIds);
  await page.locator("#mall").selectOption("cheonyu");
  await assertChoices(page, "#accountSelect option", cyIds);
  await page.locator("#accountSelect").selectOption(byLogin.cy.id);
  await page.locator("#mall").selectOption("ccdome");
  await assertChoices(page, "#accountSelect option", snackIds);
  assert.equal(await page.locator("#accountSelect").inputValue(), "");
  await page.locator("#accountSelect").selectOption(byLogin.snack.id);
  await page.locator("#openAiProfileSelect").selectOption("translation");
  await page.locator("#runButton").click();
  const snack = await page.evaluate(() => window.fixture.calls[0]);
  assert.ok(snack, await page.locator("#errorMessage").innerText());
  assert.equal(snack.accountMall, "ccdome");
  assert.equal(snack.accountId, "snack");
  assert.deepEqual(accountScopes(snack.retryAccounts), [["legacy-user", ""], ["common", ""], ["snack", "ccdome"]]);

  await menu(page, "cart");
  await assertChoices(page, "#cartCheonyuAccountSelect option", cyIds);
  await assertChoices(page, "#cartCcdomeAccountSelect option", snackIds);
  await page.locator("#cartCheonyuAccountSelect").selectOption(byLogin.cy.id);
  await page.locator("#cartCcdomeAccountSelect").selectOption(byLogin.snack.id);
  await page.locator("#cartCheonyuProxyProfileSelect").selectOption("proxy");
  await page.locator("#cartUploadButton").click();
  const cart = await page.evaluate(() => window.fixture.cart);
  assert.deepEqual(accountScopes([cart.accounts.cheonyu, cart.accounts.ccdome]), [["cy", "cheonyu"], ["snack", "ccdome"]]);

  await menu(page, "test");
  await assertChoices(page, "#brandAccount option", cyIds);
  await assertChoices(page, "#optionBarcodeAccount option", cyIds);
  await page.locator("#connectionTestProxy").selectOption("proxy");
  await page.locator("#brandAccount").selectOption(byLogin.cy.id);
  await page.locator("#brandRefresh").click();
  assert.deepEqual(accountScopes([await page.evaluate(() => window.fixture.brand)]), [["cy", "cheonyu"]]);
  await page.locator("#optionBarcodeAccount").selectOption(byLogin.cy.id);
  await page.locator("#optionBarcodeStart").click();
  assert.deepEqual(accountScopes(await page.evaluate(() => window.fixture.barcode.accounts)),
    [["cy", "cheonyu"], ["legacy-user", ""], ["common", ""]]);

  await openManager(page);
  await page.getByRole("combobox", { name: "cy 계정의 수집 분류" }).selectOption("ccdome");
  assert.match(await page.locator("#accountManagerMessage").innerText(), /"cy" 계정의 수집 분류를 변경했습니다/);
  await page.locator("#closeAccountManagerButton").click();
  await menu(page, "cart");
  assert.equal(await page.locator("#cartCheonyuAccountSelect").inputValue(), "");
  assert.equal(await page.locator("#cartCcdomeAccountSelect").inputValue(), byLogin.snack.id);
});

test("Cheonyu single and multi-account selection and scheduled repeats recheck edited classifications", async t => {
  const accounts = [legacyAccount, ...[["common", ""], ["cy", "cheonyu"], ["snack", "ccdome"]]
    .map(([id, mall]) => ({ id, name: id, loginId: id, password: "fixture", mall }))];
  const cyIds = ["legacy", "common", "cy"];
  const page = await openAccountFixture(t, accounts);
  await menu(page, "lifecycle-collection");
  await page.locator("#lifecycleKind").selectOption("changes");
  await assertChoices(page, "#lifecycleAccounts input", cyIds);
  await page.locator("#lifecycleKind").selectOption("newProducts");
  await assertChoices(page, "#lifecycleAccount option", cyIds);
  await page.locator("#lifecycleAccount").selectOption("cy");
  await page.locator("#lifecycleProxy").selectOption("proxy");
  await page.locator("#lifecycleRunMode").selectOption("repeat");
  await page.locator("#lifecycleRepeatDays").fill("1");
  await page.locator("#lifecycleSubmit").click();
  await page.locator("#runsView.active").waitFor();
  const initial = await page.evaluate(() => window.fixture.calls.at(-1));
  assert.equal(initial.accountMall, "cheonyu");
  assert.equal(initial.localCredentialId, "cy");
  assert.deepEqual(accountScopes(initial.retryAccounts), [["legacy-user", ""], ["common", ""], ["cy", "cheonyu"]]);
  await page.evaluate(() => window.fixture.completeLatest());

  await openManager(page);
  await page.getByRole("combobox", { name: "common 계정의 수집 분류" }).selectOption("ccdome");
  await page.clock.fastForward(86401000);
  await page.waitForFunction(() => window.fixture.calls.length === 2);
  const repeated = await page.evaluate(() => window.fixture.calls.at(-1));
  assert.deepEqual(accountScopes(repeated.retryAccounts), [["legacy-user", ""], ["cy", "cheonyu"]]);

  await page.evaluate(() => window.fixture.completeLatest());
  await page.getByRole("combobox", { name: "cy 계정의 수집 분류" }).selectOption("ccdome");
  await page.clock.fastForward(86401000);
  assert.equal(await page.evaluate(() => window.fixture.calls.length), 2);
  assert.match(await page.locator("#errorMessage").textContent(), /계정 분류가 변경되어 반복 수집을 중단/);
  await page.locator("#closeAccountManagerButton").click();
  await menu(page, "lifecycle-collection");
  await assertChoices(page, "#lifecycleAccount option", ["legacy"]);
});
