// Test the real renderer with a local IPC fixture, without loading registered credentials.
process.env.PLAYWRIGHT_BROWSERS_PATH ||= "0";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { chromium } = require("playwright");
const { load } = require("cheerio");
const { getPublicDefaults } = require("../src/config");

test("new product scope validates up to fifty comma-separated IDs and keeps other modes independent", async t => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext();
  await context.setOffline(true);
  const page = await context.newPage();
  const publicRoot = path.resolve(__dirname, "../public");
  const $ = load(await fs.readFile(path.join(publicRoot, "index.html"), "utf8"));
  await page.setContent($("#lifecycleCollectionView").toString());
  await page.addScriptTag({ path: path.join(publicRoot, "lifecycle-collection-view.js") });
  await page.evaluate(() => {
    window.scopeInputs = [];
    const state = {
      accounts: [{ id: "member", name: "등록 계정", loginId: "fixture-member", password: "fixture-password" }],
      credentialProfiles: { proxies: [{ id: "proxy", name: "프록시", provider: "dataimpulse" }], openAiKeys: [] },
    };
    const view = window.createLifecycleCollectionView({ document, getState: () => state,
      start: async input => window.scopeInputs.push(input), chooseOutput: async () => {}, getOutputDirectory: () => "fixture-output" });
    view.refresh();
  });
  const kind = page.locator("#lifecycleKind");
  const scope = page.locator("#lifecycleNewProductScope");
  const ids = page.locator("#lifecycleNewProductIds");
  const submit = page.locator("#lifecycleSubmit");
  const message = page.locator("#lifecycleMessage");
  assert.equal(await scope.isVisible(), false);
  await kind.selectOption("newProducts");
  assert.equal(await scope.isVisible(), true);
  assert.equal(await scope.inputValue(), "recentMonths");
  assert.deepEqual(await scope.locator("option").allTextContents(), ["신규 출시(2달)", "상품 번호로 선택"]);
  assert.equal(await ids.isVisible(), false);
  await page.locator("#lifecycleProxy").selectOption("proxy");
  await page.locator("#lifecycleAccount").selectOption("member");
  await submit.click();
  assert.equal(await page.evaluate(() => window.scopeInputs.at(-1).newProductScope), "recentMonths");
  assert.equal(await page.evaluate(() => Object.hasOwn(window.scopeInputs.at(-1), "newProductIds")), false);

  await scope.selectOption("productIds");
  assert.equal(await ids.isVisible(), true);
  assert.equal(await ids.isEnabled(), true);
  for (const invalid of ["", "1,,2", "1,", "word", "-1", "0", "01", "1.2", "1e3"]) {
    await ids.fill(invalid);
    await submit.click();
    assert.match(await message.innerText(), /상품 번호/);
    assert.equal(await page.evaluate(() => window.scopeInputs.length), 1, invalid);
  }
  const fifty = Array.from({ length: 50 }, (_, index) => String(97000 + index));
  await ids.fill(fifty.join(", "));
  await submit.click();
  const selected = await page.evaluate(() => window.scopeInputs.at(-1));
  assert.equal(selected.newProductScope, "productIds");
  assert.deepEqual(selected.newProductIds, fifty);
  assert.equal(selected.localCredentialId, "member");
  assert.equal(selected.proxyProfileId, "proxy");
  for (const tooMany of [[...fifty, "99000"].join(","), Array(51).fill("97000").join(",")]) {
    await ids.fill(tooMany);
    await submit.click();
    assert.match(await message.innerText(), /50개/);
    assert.equal(await page.evaluate(() => window.scopeInputs.length), 2);
  }
  await ids.fill(" 97002, 97001,97002 ");
  await submit.click();
  assert.deepEqual(await page.evaluate(() => window.scopeInputs.at(-1).newProductIds), ["97002", "97001"]);

  // Invalid hidden input must not block the default scope or leak into another collection kind.
  await ids.fill("invalid");
  await scope.selectOption("recentMonths");
  assert.equal(await ids.isVisible(), false);
  assert.equal(await ids.isDisabled(), true);
  await submit.click();
  assert.equal(await page.evaluate(() => window.scopeInputs.at(-1).newProductScope), "recentMonths");
  assert.equal(await page.evaluate(() => Object.hasOwn(window.scopeInputs.at(-1), "newProductIds")), false);
  await kind.selectOption("inventory");
  assert.equal(await scope.isVisible(), false);
  assert.equal(await scope.isDisabled(), true);
  await submit.click();
  const inventory = await page.evaluate(() => window.scopeInputs.at(-1));
  assert.equal(inventory.collectionKind, "inventory");
  assert.equal(Object.hasOwn(inventory, "newProductScope"), false);
  assert.equal(Object.hasOwn(inventory, "newProductIds"), false);
});

test("new collection UI shares execution status, cancellation and repeat scheduling", async t => {
  const publicRoot = path.resolve(__dirname, "../public");
  const origin = "https://collector.test";
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1080 } });
  page.setDefaultTimeout(8000);
  await page.route(`${origin}/**`, async route => {
    const pathname = new URL(route.request().url()).pathname;
    const file = path.resolve(publicRoot, `.${pathname === "/" ? "/index.html" : pathname}`);
    if (!file.startsWith(publicRoot + path.sep)) return route.fulfill({ status: 404 });
    const contentType = ({ ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css" })[path.extname(file)];
    try {
      await route.fulfill({ path: file, contentType });
    } catch { await route.fulfill({ status: 404 }); }
  });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(defaults => {
    // A legacy renderer snapshot must not revive the removed environment account.
    defaults.envDefaults.hasAccountId = true;
    defaults.envDefaults.hasAccountPw = true;
    localStorage.setItem("mall-collector-accounts-v1", JSON.stringify([
      { id: "member", name: "테스트 계정", loginId: "fixture-member", password: "fixture-password" },
      ...["b", "c", "d"].map(id => ({
        id: `member-${id}`, name: `테스트 계정 ${id.toUpperCase()}`, loginId: `fixture-member-${id}`, password: "fixture-password",
      })),
    ]));
    window.fixtureRuns = [];
    window.fixtureInputs = [];
    window.fixtureBatches = [];
    window.fixtureBrowserCalls = [];
    window.fixtureDelays = [];
    const nativeSetTimeout = window.setTimeout.bind(window);
    let latestRepeat;
    window.setTimeout = (callback, delay, ...args) => {
      const timer = nativeSetTimeout(callback, delay, ...args);
      if (delay >= 86400000) {
        window.fixtureDelays.push(delay);
        latestRepeat = { timer, callback, delay, args };
      }
      return timer;
    };
    window.fixtureTriggerRepeat = async () => {
      const { timer, callback, delay, args } = latestRepeat;
      window.clearTimeout(timer);
      const originalNow = Date.now;
      Date.now = () => originalNow() + delay + 100;
      try { await callback(...args); }
      finally { Date.now = originalNow; }
    };
    const state = () => ({ runs: window.fixtureRuns, activeRunCount: window.fixtureRuns.filter(run => run.status === "running").length, shipping: {}, cart: {} });
    const startRun = input => {
      window.fixtureInputs.push(input);
      const run = { id: `fixture-${window.fixtureInputs.length}`, status: "running", startedAtMs: Date.now(),
        request: { ...input, accountName: input.collectionKind === "newProducts" && !input.accountId ? "비로그인" : input.accountName },
        progress: { stage: "collecting", message: "페이지 수집 중", collectedProductCount: 25 }, files: {}, summary: null };
      window.fixtureRuns.unshift(run);
      return run;
    };
    window.collectorApp = {
      openBrowserTest: async input => {
        window.fixtureBrowserCalls.push(input);
        if (window.fixtureBrowserError) throw new Error(window.fixtureBrowserError);
        if (input.mode === "chromium") await new Promise(resolve => { window.fixtureBrowserRelease = resolve; });
        return { mode: input.mode, requestedUrl: input.url, proxyName: "DataImpulse 테스트", message: `${input.mode} 브라우저 실행 요청을 보냈습니다.` };
      },
      getBrands: async () => ({ brands: [], recent: [], used: 0, remaining: 10, limit: 10 }),
      getDefaults: async () => ({ ...defaults, app: { version: "fixture" } }),
      getState: async () => state(),
      getCredentialProfiles: async () => ({ proxies: [
        { id: "decodo", name: "Decodo 테스트", server: "http://gate.decodo.com:7000" },
        { id: "dataimpulse", name: "DataImpulse 테스트", provider: "dataimpulse", server: "http://gw.dataimpulse.com:823" },
        { id: "other", name: "다른 프록시", server: "http://localhost:1234" },
      ], openAiKeys: [{ id: "ai", name: "선택 번역" }], shippingAccounts: [] }),
      saveProxyProfile: async input => {
        window.fixtureSavedProxy = input;
        const summary = await window.collectorApp.getCredentialProfiles();
        summary.proxies.push({ ...input, id: "registered-dataimpulse", password: undefined, hasPassword: true });
        return { summary, selectedId: "registered-dataimpulse" };
      },
      getUploadApiSettings: async () => ({ uploadApiUrl: "https://fixture.invalid/", isDefault: true }),
      getCollectionUploadLogs: async () => ({ items: [], page: 1, totalPages: 1, totalCount: 0 }),
      onStateChanged: listener => { window.fixtureStateListener = listener; return () => {}; },
      start: async input => startRun(input),
      startBatch: async inputs => {
        window.fixtureBatches.push(inputs);
        if (inputs[0].collectionKind === "changes") {
          const soldOut = inputs[0].changeType === "soldOut";
          const run = { id: `fixture-batch-${window.fixtureBatches.length}`, status: "running", startedAtMs: Date.now(),
            request: { mall: inputs[0].mall, collectionKind: "changes", changeType: inputs[0].changeType,
              workerAccounts: inputs.map(input => input.accountName) },
            progress: {
              pageRange: { pageStart: 1, pageEnd: soldOut ? 30 : 4, collectedPageCount: 1 },
              workers: inputs.map((_, index) => ({ index, status: "running",
                pageStart: soldOut ? index * 10 + 1 : index + 1, pageEnd: soldOut ? (index + 1) * 10 : index + 1,
                currentPage: soldOut ? index * 10 + 1 : index + 1, completedPageCount: index === 0 ? 1 : 0 })),
            }, files: {} };
          window.fixtureRuns.unshift(run);
          return [run];
        }
        return inputs.map(startRun);
      },
      cancel: async id => { window.fixtureRuns.find(run => run.id === id).status = "canceled"; return state(); },
    };
  }, getPublicDefaults({}, "fixture-output"));
  await page.goto(origin);
  await page.waitForFunction(() => document.querySelector("#appBadge").textContent.includes("fixture") || document.querySelector("#appBadge").textContent.includes("실패"));
  assert.match(await page.locator("#appBadge").innerText(), /fixture/, await page.locator("#errorMessage").innerText());
  await page.locator('[data-view="test"]').click();
  const browserTest = page.getByRole("region", { name: "브라우저 테스트", exact: true });
  assert.equal(await browserTest.getByRole("button").count(), 2);
  assert.match(await browserTest.innerText(), /별도 임시 프로필/);
  assert.equal(await page.locator("#browserTestUrl").inputValue(), "https://www.cheonyu.com/member/login.html");
  await page.locator("#browserTestChromium").click();
  assert.match(await page.locator("#browserTestStatus").innerText(), /프록시를 먼저 선택/);
  assert.equal(await page.evaluate(() => window.fixtureBrowserCalls.length), 0);
  await page.locator("#connectionTestProxy").selectOption("dataimpulse");
  await page.locator("#browserTestUrl").fill("https://comparison.test/login");
  await page.locator("#browserTestChromium").click();
  await page.waitForFunction(() => Boolean(window.fixtureBrowserRelease));
  assert.equal(await page.locator("#browserTestChrome").isDisabled(), true);
  assert.equal(await page.locator("#browserTestUrl").isDisabled(), true);
  await page.evaluate(() => window.fixtureBrowserRelease());
  await page.waitForFunction(() => document.querySelector("#browserTestStatus").textContent.includes("chromium 브라우저 실행 요청"));
  await page.locator("#browserTestChrome").click();
  await page.waitForFunction(() => window.fixtureBrowserCalls.length === 2);
  assert.deepEqual(await page.evaluate(() => window.fixtureBrowserCalls), [
    { mode: "chromium", url: "https://comparison.test/login", proxyProfileId: "dataimpulse" },
    { mode: "chrome", url: "https://comparison.test/login", proxyProfileId: "dataimpulse" },
  ]);
  await page.evaluate(() => { window.fixtureBrowserError = '<img src=x onerror=alert(1)> 실행 실패'; });
  await page.locator("#browserTestChrome").click();
  assert.match(await page.locator("#browserTestStatus").innerText(), /<img src=x onerror=alert\(1\)> 실행 실패/);
  assert.equal(await page.locator("#browserTestStatus img").count(), 0);
  assert.equal(await page.locator("#browserTestChrome").isEnabled(), true);
  const menu = page.locator('[data-view="lifecycle-collection"]');
  assert.match(await menu.innerText(), /새 수집\(신규\)/);
  await menu.click();
  assert.equal(await page.locator("#lifecycleCollectionView").isVisible(), true);
  assert.deepEqual(await page.locator("#lifecycleKind option").allTextContents(), ["재고 파악", "새 제품 수집", "상품 변동 확인"]);
  assert.deepEqual(await page.locator("#lifecycleChange option").allTextContents(), ["품절", "재입고 (최근 30일)", "재입고 (최근 90일)"]);
  assert.deepEqual(await page.locator("#lifecycleBest option").allTextContents(), ["주목받는 베스트", "문구점 베스트", "과자 베스트", "인기상품"]);
  assert.equal(await page.locator("#lifecycleAccount").isEnabled(), true);
  await page.locator("#lifecycleKind").selectOption("newProducts");
  assert.equal(await page.locator("#lifecycleAccount").isEnabled(), true);
  assert.equal(await page.locator("#lifecycleBestField").isVisible(), false);
  assert.equal(await page.locator("#lifecycleProxy option").count(), 3);
  await page.locator("#lifecycleProxy").selectOption("decodo");
  assert.equal(await page.locator("#lifecycleBrowser").inputValue(), "show-no-images");
  assert.ok(!(await page.locator("#lifecycleAccount option").allTextContents()).some(text => /\.env/.test(text)));
  await page.locator("#lifecycleSubmit").click();
  assert.match(await page.locator("#lifecycleMessage").innerText(), /계정을 한 개 이상 등록/);
  assert.equal(await page.evaluate(() => window.fixtureInputs.length), 0);
  await page.locator("#lifecycleAccount").selectOption("member");
  await page.locator("#lifecycleSubmit").click();
  await page.locator("#runsView.active").waitFor();
  assert.equal(await page.locator("#lifecycleCollectionView").isVisible(), false);
  assert.match(await page.locator("#runList").innerText(), /새 제품 수집/);
  assert.match(await page.locator("#runList").innerText(), /테스트 계정/);
  const initial = await page.evaluate(() => window.fixtureInputs[0]);
  assert.equal(initial.showBrowser, true);
  assert.equal(initial.blockImages, true);
  assert.equal(initial.accountId, "fixture-member");
  assert.equal(initial.localCredentialId, "member");
  assert.equal(Object.hasOwn(initial, "openAiProfileId"), false);
  assert.equal(initial.collectionKind, "newProducts");
  assert.equal(initial.newProductScope, "recentMonths");
  assert.equal(Object.hasOwn(initial, "newProductIds"), false);
  assert.equal(initial.category, "ALL");
  assert.equal(initial.pageStart, 1);
  assert.equal(initial.pageEnd, 0);
  assert.deepEqual(initial.retryAccounts.map(account => account.accountId),
    ["fixture-member", "fixture-member-b", "fixture-member-c", "fixture-member-d"]);
  await page.getByRole("button", { name: "이 실행 취소" }).click();

  await menu.click();
  await page.locator("#lifecycleAccount").selectOption("member");
  await page.locator("#lifecycleRunMode").selectOption("repeat");
  await page.locator("#lifecycleRepeatDays").fill("2");
  await page.locator("#lifecycleSubmit").click();
  await page.locator("#runsView.active").waitFor();
  assert.match(await page.locator("#runList").innerText(), /새 제품 수집/);
  await page.evaluate(() => {
    const run = window.fixtureRuns[0];
    run.status = "completed";
    run.finishedAtMs = Date.now();
    run.progress = { stage: "completed", message: "완료" };
    run.summary = {
      optionTargetCount: 3,
      optionPendingCount: 3,
      optionReviewCount: 2,
      optionReviewItems: [{
        productId: "96952",
        productName: "벨라 다이어리",
        sourcePage: 2,
        sourceMonth: "2026-11",
        cartRowsRemain: true,
        reasons: [{
          code: "CART_OPTION_LABEL_MISMATCH",
          cartOption: "은색 하트",
          cartBarcode: "8809779835750",
          expectedOptions: [
            { optionId: "120132", popupOption: "3 실버하트 (3개)", detailOption: "3 실버하트 (현 재고 3개)" },
            { optionId: "120135", popupOption: "5. 실버스타 (5개)", detailOption: "5. 실버스타" },
          ],
        }],
      }, {
        productId: "96953",
        productName: "다른 상품",
        cartRowsRemain: false,
        reasons: [{
          code: "AMBIGUOUS_OPTION_LABEL",
          optionId: "120136",
          popupOption: "분홍",
          detailOption: "분홍",
        }, { code: "LIST_CONTROLS_DISABLED", message: "상품 체크박스 또는 수량 입력 비활성화" }],
      }],
    };
    window.fixtureStateListener({ runs: window.fixtureRuns, activeRunCount: 0, shipping: {}, cart: {} });
  });
  const completedCard = page.locator('.run-card[data-run-id="fixture-2"]');
  assert.match(await completedCard.locator(".status-badge").innerText(), /옵션 검토 필요/);
  assert.match(await completedCard.locator(".status-message").innerText(), /상품 2개는 등록을 보류/);
  const review = completedCard.locator(".run-option-review");
  assert.equal(await review.evaluate(element => element.open), true);
  const mismatch = review.locator('[data-product-id="96952"]');
  const ambiguity = review.locator('[data-product-id="96953"]');
  assert.match(await mismatch.innerText(), /상품 96952 · 벨라 다이어리 · 2026-11 · 2페이지/);
  assert.match(await mismatch.innerText(), /장바구니 옵션명 불일치/);
  assert.match(await ambiguity.innerText(), /같은 이름이 여러 옵션에 해당/);
  assert.match(await ambiguity.innerText(), /상품 체크박스 또는 수량 입력 비활성화/);
  assert.match(await mismatch.innerText(), /이 상품의 행이 장바구니에 남아 있습니다/);
  assert.deepEqual(await mismatch.locator(".run-option-review-fields").evaluateAll(lists =>
    lists.map(list => Object.fromEntries(Array.from(list.querySelectorAll("dt"), term =>
      [term.textContent, term.nextElementSibling.textContent])))), [
    { "장바구니 옵션명": "은색 하트", "장바구니 표기 바코드": "8809779835750" },
    { "옵션 ID": "120132", "일괄담기 팝업 옵션명": "3 실버하트 (3개)", "상세페이지 옵션명": "3 실버하트 (현 재고 3개)" },
    { "옵션 ID": "120135", "일괄담기 팝업 옵션명": "5. 실버스타 (5개)", "상세페이지 옵션명": "5. 실버스타" },
  ]);
  await review.locator("summary").click();
  await page.getByRole("button", { name: "반복 예약 중지" }).click();
  assert.equal(await review.evaluate(element => element.open), false);
  assert.equal(await page.getByRole("button", { name: "반복 예약 중지" }).count(), 0);
  assert.equal(await page.evaluate(() => window.fixtureInputs.length), 2);
  assert.equal(await page.evaluate(() => window.fixtureInputs[1].accountId), "fixture-member");
  const delays = await page.evaluate(() => window.fixtureDelays);
  assert.equal(delays.length, 1);
  assert.ok(delays[0] <= 2 * 86400000 && delays[0] > 2 * 86400000 - 5000);

  await menu.click();
  await page.locator("#lifecycleKind").selectOption("inventory");
  await page.locator("#lifecycleBest").selectOption("stationery");
  await page.locator("#lifecycleProxy").selectOption("dataimpulse");
  assert.equal(await page.locator("#lifecycleAccount").isEnabled(), true);
  assert.equal(await page.locator("#lifecycleBestField").isVisible(), true);
  assert.equal(await page.locator("#lifecycleOpenAi").isDisabled(), true);
  await page.locator("#lifecycleRunMode").selectOption("once");
  await page.locator("#lifecycleAccount").selectOption("member");
  assert.match(await menu.getAttribute("class"), /active/);
  await page.locator(".content-wrapper").evaluate(element => { element.scrollTop = 0; });
  await fs.mkdir(path.resolve(__dirname, "../out"), { recursive: true });
  await page.screenshot({ path: path.resolve(__dirname, "../out/lifecycle-collection-ui.png"), fullPage: true, animations: "disabled" });
  await page.locator("#lifecycleSubmit").click();
  await page.locator("#runsView.active").waitFor();
  const short = await page.evaluate(() => window.fixtureInputs.at(-1));
  assert.equal(short.collectionKind, "inventory");
  assert.equal(short.inventoryBest, "stationery");
  assert.equal(short.accountId, "fixture-member");
  assert.equal(short.proxyProfileId, "dataimpulse");
  assert.match(await page.locator("#runList").innerText(), /재고 파악 · 문구점 베스트/);
  await page.getByRole("button", { name: "이 실행 취소" }).click();
  await menu.click();
  await page.locator("#lifecycleKind").selectOption("inventory");
  await page.locator("#lifecycleBest").selectOption("snack");
  assert.equal(await page.locator("#lifecycleAccount").isEnabled(), true);
  assert.equal(await page.locator("#lifecycleOpenAi").isDisabled(), true);
  await page.locator("#lifecycleSubmit").click();
  await page.locator("#runsView.active").waitFor();
  const inventory = await page.evaluate(() => window.fixtureInputs.at(-1));
  assert.equal(inventory.collectionKind, "inventory");
  assert.equal(inventory.inventoryBest, "snack");
  assert.equal(Object.hasOwn(inventory, "inventoryProductLimit"), false);
  assert.equal(Object.hasOwn(inventory, "longTermDays"), false);
  assert.equal(inventory.collectionMode, "general");
  assert.equal(inventory.accountId, "fixture-member");
  assert.equal(Object.hasOwn(inventory, "openAiProfileId"), false);
  assert.match(await page.locator("#runList").innerText(), /재고 파악 · 과자 베스트/);
  await page.getByRole("button", { name: "이 실행 취소" }).click();
  await menu.click();

  const surplusExclusion = page.getByRole("button", { name: "이전 수집 재고 여유상품 제외" });
  assert.equal(await surplusExclusion.isVisible(), false);
  await page.locator("#lifecycleBest").selectOption("popular");
  assert.equal(await surplusExclusion.isVisible(), true);
  assert.equal(await surplusExclusion.getAttribute("aria-pressed"), "false");
  await surplusExclusion.click();
  assert.equal(await surplusExclusion.getAttribute("aria-pressed"), "true");
  const productLimit = page.getByRole("spinbutton", { name: "계정당 수집 개수" });
  assert.equal(await productLimit.isVisible(), true);
  assert.equal(await page.locator("#lifecycleAccount").isVisible(), false);
  assert.match(await page.locator("#lifecycleKindHelp").innerText(), /로그인 필요.*인기상품순/);
  assert.equal(await productLimit.evaluate(input => input.validity.valueMissing), true);
  await productLimit.fill("0");
  assert.equal(await productLimit.evaluate(input => input.validity.rangeUnderflow), true);
  await page.locator("#lifecycleSubmit").click();
  assert.equal(await page.evaluate(() => window.fixtureInputs.length), 4);
  await productLimit.fill("150");
  assert.equal(await productLimit.evaluate(input => input.validity.stepMismatch), true);
  assert.match(await page.locator("#lifecycleScope").innerText(), /100개 단위/);
  await page.locator("#lifecycleSubmit").click();
  assert.equal(await page.evaluate(() => window.fixtureBatches.length), 0);
  assert.equal(await surplusExclusion.getAttribute("aria-pressed"), "true");
  await productLimit.fill("500");
  const accounts = page.locator("#lifecycleAccounts input[name=lifecycleAccountSelection]");
  assert.equal(await accounts.count(), 4);
  for (const checkbox of await accounts.all()) await checkbox.uncheck();
  const selectionOrder = ["member-c", "member", "member-d", "member-b"];
  for (const id of selectionOrder) {
    await page.locator(`#lifecycleAccounts input[value="${id}"]`).check();
  }
  await page.locator("#lifecycleRunMode").selectOption("repeat");
  await page.locator("#lifecycleSubmit").click();
  await page.locator("#runsView.active").waitFor();
  const popularBatches = await page.evaluate(() => window.fixtureBatches);
  assert.equal(popularBatches.length, 1);
  assert.deepEqual(popularBatches[0].map(payload => [payload.accountId, payload.inventoryProductOffset, payload.inventoryProductLimit]),
    selectionOrder.map((id, index) => [`fixture-${id}`, index * 500, 500]));
  for (const payload of popularBatches[0]) {
    assert.equal(payload.collectionKind, "inventory");
    assert.equal(payload.inventoryBest, "popular");
    assert.equal(payload.excludePreviousSurplusStock, true);
    assert.equal(payload.proxyProfileId, "dataimpulse");
    assert.equal(payload.retryAccounts.length, 4);
  }
  const runningCards = page.locator("#runList .run-card").filter({ has: page.getByRole("button", { name: "이 실행 취소" }) });
  assert.equal(await runningCards.count(), 4);
  for (const range of ["1~500위", "501~1,000위", "1,001~1,500위", "1,501~2,000위"]) {
    assert.match(await runningCards.filter({ hasText: range }).innerText(), /재고 파악 · 인기상품/);
  }
  await page.evaluate(() => {
    const run = window.fixtureRuns[0];
    run.retryHistory = [{ attempt: 1, accountName: "실패한 계정", error: "HTTP 429", outputDirectory: "fixture-saved-results" }];
    run.request.accountName = "교체된 계정";
    run.progress = { stage: "account-wait", message: "재시도할 계정이 사용 중입니다.", surplusExcludedProductCount: 11 };
    window.fixtureStateListener({ runs: window.fixtureRuns, activeRunCount: 4, shipping: {}, cart: {} });
  });
  const retryCard = runningCards.filter({ hasText: "교체된 계정" });
  const retryHistory = retryCard.locator("details").filter({ hasText: "계정 재시도 이력" });
  await retryHistory.locator("summary").click();
  assert.match(await retryHistory.innerText(), /실패한 계정.*HTTP 429.*fixture-saved-results/);
  assert.match(await retryCard.locator("h3").innerText(), /1,501~2,000위/);
  const exclusionMetric = card => card.locator(".metric-card").filter({ hasText: "재고 여유로 제외한 상품 수" }).locator("strong");
  assert.equal(await exclusionMetric(retryCard).innerText(), "11");
  await page.evaluate(() => {
    const run = window.fixtureRuns[0];
    run.status = "completed";
    run.finishedAtMs = Date.now();
    run.progress = { stage: "completed", inventoryRowCount: 233 };
    run.summary = { collectedProductCount: 500, targetProductCount: 415, soldOutProductCount: 13, inventoryRowCount: 1023,
      surplusExcludedProductCount: 72 };
    window.fixtureStateListener({ runs: window.fixtureRuns, activeRunCount: 3, shipping: {}, cart: {} });
  });
  const inventoryCard = page.locator("#runList .run-card").filter({ hasText: "교체된 계정" });
  for (const [label, value] of [["수집한 재고 행 수(옵션 포함)", "1,023"], ["수집 가능한 상품 수", "415"], ["품절 상품 수", "13"]]) {
    const metric = inventoryCard.locator(".metric-card").filter({ has: page.getByText(label, { exact: true }) });
    assert.equal(await metric.locator("strong").innerText(), value);
  }
  assert.equal(await exclusionMetric(inventoryCard).innerText(), "72");
  await page.evaluate(() => window.fixtureTriggerRepeat());
  const recurring = await page.evaluate(() => window.fixtureInputs.at(-1));
  assert.equal(recurring.inventoryProductOffset, 1500);
  assert.equal(Object.hasOwn(recurring, "excludePreviousSurplusStock"), false);
  await runningCards.first().getByRole("button", { name: "이 실행 취소" }).click();
  assert.equal(await runningCards.count(), 3);
  while (await runningCards.count()) await runningCards.first().getByRole("button", { name: "이 실행 취소" }).click();
  await menu.click();
  assert.equal(await surplusExclusion.getAttribute("aria-pressed"), "false");
  await page.locator("#lifecycleRunMode").selectOption("once");

  await page.locator("#lifecycleKind").selectOption("changes");
  assert.equal(await page.locator("#lifecycleAccount").isVisible(), false);
  assert.equal(await page.locator("#lifecycleAccountsField").isVisible(), true);
  assert.equal(await page.locator("#lifecycleChangeField").isVisible(), true);
  assert.equal(await page.locator("#lifecycleBestField").isVisible(), false);
  assert.equal(await page.locator("#lifecycleProductLimit").isDisabled(), true);
  assert.equal(await page.locator("#lifecycleProductLimit").isVisible(), false);
  assert.equal(await page.locator("#lifecycleOpenAi").isDisabled(), true);
  await page.locator("#lifecycleSubmit").click();
  assert.match(await page.locator("#lifecycleMessage").innerText(), /계정을 한 개 이상 선택/);
  for (const id of ["member-b", "member"]) await page.locator(`#lifecycleAccounts input[value="${id}"]`).check();
  for (const [changeType, label] of [["soldOut", "품절"], ["restock30", "재입고 30일"], ["restock90", "재입고 90일"]]) {
    await page.locator("#lifecycleChange").selectOption(changeType);
    assert.equal(await page.locator("#lifecycleSubmit").isEnabled(), true);
    if (changeType === "soldOut") assert.match(await page.locator("#lifecycleScope").innerText(), /10페이지씩 자동 배정/);
    else {
      assert.match(await page.locator("#lifecycleScope").innerText(), /1페이지씩 자동 배정/);
      assert.match(await page.locator("#lifecycleAccountsHelp").innerText(), /기준 계정은 테스트 계정 B/);
    }
    if (changeType === "restock90") {
      await page.screenshot({ path: path.resolve(__dirname, "../out/product-changes-ui.png"), fullPage: true, animations: "disabled" });
      assert.match(await page.locator("#lifecycleScope").innerText(), /최근 90일/);
      await page.locator("#lifecycleRunMode").selectOption("repeat");
      await page.locator("#lifecycleRepeatDays").fill("2");
    }
    await page.locator("#lifecycleSubmit").click();
    await page.locator("#runsView.active").waitFor();
    const inputs = await page.evaluate(() => window.fixtureBatches.at(-1));
    assert.deepEqual(inputs.map(input => input.accountId), ["fixture-member-b", "fixture-member"]);
    for (const input of inputs) {
      assert.equal(input.collectionKind, "changes");
      assert.equal(input.changeType, changeType);
      assert.equal(input.collectionMode, "general");
      assert.equal(input.retryAccounts.length, 4);
      for (const field of ["pageStart", "pageEnd", "inventoryProductLimit", "excludePreviousSurplusStock"]) {
        assert.equal(Object.hasOwn(input, field), false);
      }
    }
    assert.equal(await runningCards.count(), 1);
    assert.match(await runningCards.locator("h3").innerText(), new RegExp(`상품 변동 확인 · ${label} · 2개 계정`));
    const worker = runningCards.locator(".run-workers li").first();
    assert.match(await worker.innerText(), changeType === "soldOut"
      ? /테스트 계정 B · 1~10페이지 배정 · 현재 1페이지 · 실행 중 · 1페이지 완료/
      : /테스트 계정 B · 1페이지 배정 · 실행 중 · 1페이지 완료/);
    const overall = runningCards.locator(".metric-card").filter({ hasText: "전체 완료 페이지" });
    assert.equal(await overall.locator("strong").innerText(), changeType === "soldOut" ? "1 / 30" : "1 / 4");
    if (changeType === "soldOut") {
      const failedCardId = await runningCards.getAttribute("data-run-id");
      await page.evaluate(() => {
        const run = window.fixtureRuns[0];
        run.status = "failed";
        run.progress.workers = [{ index: 0, status: "failed", completedPageCount: 1 }];
        window.fixtureStateListener({ runs: window.fixtureRuns, activeRunCount: 0, shipping: {}, cart: {} });
      });
      const failedCard = page.locator(`.run-card[data-run-id="${failedCardId}"]`);
      assert.match(await failedCard.locator(".run-workers li").nth(1).innerText(), /테스트 계정 · 취소됨 · 0페이지 완료/);
      assert.equal(await failedCard.locator(".metric-card").filter({ hasText: "전체 완료 페이지" }).locator("strong").innerText(), "1 / 30");
      await menu.click();
      continue;
    }
    if (changeType === "restock90") {
      await page.evaluate(() => {
        const run = window.fixtureRuns[0];
        run.status = "completed";
        run.finishedAtMs = Date.now();
        window.fixtureStateListener({ runs: window.fixtureRuns, activeRunCount: 0, shipping: {}, cart: {} });
      });
      assert.equal(await page.getByRole("button", { name: "반복 예약 중지" }).count(), 1);
      await page.evaluate(() => window.fixtureTriggerRepeat());
      assert.deepEqual(await page.evaluate(() => window.fixtureBatches.at(-1)), inputs);
      assert.equal(await page.evaluate(() => window.fixtureBatches.length), 5);
      assert.equal(await runningCards.count(), 1);
    }
    await page.getByRole("button", { name: "이 실행 취소" }).click();
    await menu.click();
  }
  assert.equal(await page.evaluate(() => window.fixtureInputs.length), 9);
  assert.deepEqual(errors, []);
  await page.locator('[data-view="settings"]').click();
  await page.locator("#openProxyManagerButton").click();
  await page.locator("#proxyRegisterProvider").selectOption("dataimpulse");
  assert.equal(await page.locator("#proxyRegisterServer").inputValue(), "gw.dataimpulse.com:823");
  assert.match(await page.locator("#proxyProviderHelp").innerText(), /60분/);
  await page.locator("#proxyRegisterName").fill("등록 테스트 DataImpulse");
  await page.locator("#proxyRegisterUsername").fill("fixture__cr.kr");
  await page.locator("#proxyRegisterPassword").fill("fixture-secret");
  await page.locator("#saveProxyProfileButton").click();
  await page.waitForFunction(() => Boolean(window.fixtureSavedProxy));
  const saved = await page.evaluate(() => window.fixtureSavedProxy);
  assert.equal(saved.provider, "dataimpulse");
  assert.equal(saved.server, "gw.dataimpulse.com:823");
  await page.locator("#proxyProfileList .account-item").filter({ hasText: "등록 테스트 DataImpulse" }).getByRole("button", { name: "수정", exact: true }).click();
  assert.equal(await page.locator("#proxyRegisterProvider").inputValue(), "dataimpulse");
  assert.equal(await page.locator("#proxyRegisterPassword").inputValue(), "");
  await page.locator("#closeProxyManagerButton").click();
  await menu.click();
  await page.locator("#lifecycleProxy").selectOption("registered-dataimpulse");
  assert.equal(await page.locator("#lifecycleProxy").inputValue(), "registered-dataimpulse");
  assert.deepEqual(errors, []);
});
