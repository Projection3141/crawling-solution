process.env.PLAYWRIGHT_BROWSERS_PATH ||= "0";
const { test, after, mock } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("rebrowser-playwright");
const { imageResponse } = require("./image-response");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "cheonyu-workflows-"));
process.env.PRODUCT_ARCHIVE_DIRECTORY = path.join(root, "archive");
const { ARCHIVE_PATH } = require("../src/utils/archive-layout");
fs.mkdirSync(path.dirname(ARCHIVE_PATH), { recursive: true });
fs.writeFileSync(ARCHIVE_PATH, JSON.stringify({ cheonyu: [], ccdome: [] }));
after(() => fs.rmSync(root, { recursive: true, force: true }));
mock.method(require("../translate/convert"), "createConversionSnapshot", async () => null);
const { resolveRunConfig } = require("../src/config");
const { runCollection } = require("../src/crawler");
const { readProductArchive, updateProductArchive } = require("../src/utils/product-archive");
const { BEST_COLLECTIONS, getRecentMonths, findLifecycleEntry, buildLifecycleListUrl,
  parseLifecyclePage, runCheonyuLifecycle } = require("../src/malls/cheonyu/lifecycle-collection");

function config(kind, extra = {}) {
  return resolveRunConfig({ mall: "cheonyu", collectionKind: kind, showBrowser: false,
    cheonyuProxyServer: "http://gate.decodo.com:7000", cheonyuProxyUsername: "fixture", cheonyuProxyPassword: "fixture",
    ...(kind === "inventory" ? { accountId: "member", accountPw: "fixture" } : {}),
    pageSize: 2, detailRequestDelayMs: 0, requestDelayMs: 0, navigationTimeoutMs: 3000,
    outDir: root, ...extra }, {}, root);
}
const home = `<a href="/product/news.html"><img alt="신상품 더보기"></a>` +
  Object.values(BEST_COLLECTIONS).map(best => `<a href="${best.path}">더보기</a>`).join("");
const logout = '<a href="/member/logout.html">로그아웃</a>';
const product = (id, sold = false) => `<li><div ${sold ? 'class="soldout_bg"' : ''}>
  <a class="pLink" href="/product/view.html?qIDX=${id}">상품</a><div class="m_pdt_list_name">상품 ${id}</div>
  <input name="inPcheck" id="inPcheck" type="checkbox" value="${id}">
  <input name="inPcount" id="inPcount" value="1"><button id="btn_addCart">담기</button></div></li>`;
function newsPage(ids, month, lastPage = 2) {
  return `<div id="sub_list"><div class="m_list"><ul>${ids.map(id => product(id)).join("")}</ul></div>
    <div class="pagination"><a href="/product/news.html?cateIDX=ALL&searchDate=${month}&page=${lastPage}">끝</a></div></div>`;
}
function detail(id) {
  return `<div id="productView"><div class="info_wrap"><div class="pdt_name"><span>상품 ${id}</span></div></div>
    <div class="pdt-top-info"><span class="info-number">${id}</span><span class="info-number">8800000000001</span></div>
    <div class="pdt_code"><div class="pdt_code_last"><strong>12,000</strong></div></div>
    <div id="tab_01"><img src="https://image1.cheonyu.com/image/product/detail.jpg"></div></div>`;
}
function browserFixture(handler, { beforeGoto, getProbeIp = () => "192.0.2.1", skipPopupCooldown = false,
  images = () => imageResponse() } = {}) {
  const requests = [], contexts = [], pages = [], stockSelections = [], popupCooldowns = [];
  let popupSubmissions = 0;
  return { requests, contexts, pages, stockSelections, popupCooldowns, get popupSubmissions() { return popupSubmissions; },
    browserType: { async launch(options) {
      const browser = await chromium.launch(options);
      return { close: () => browser.close(), async newContext(options) {
        contexts.push(options);
        const contextNo = contexts.length;
        const context = await browser.newContext({ ...options, proxy: undefined });
        context.request.get = async url => {
          if (new URL(url).hostname === "image1.cheonyu.com") return images(new URL(url));
          assert.equal(url, "https://ip.decodo.com/json");
          return { ok: () => true, json: async () => ({ proxy: { ip: getProbeIp(contextNo) } }), dispose: async () => {} };
        };
        await context.exposeFunction("fixtureCartSubmission", () => { popupSubmissions++; });
        await context.exposeFunction("fixtureStockSelection", ids => stockSelections.push(ids));
        context.on("page", page => {
          pages.push(page);
          if (skipPopupCooldown) {
            const waitForTimeout = page.waitForTimeout.bind(page);
            page.waitForTimeout = async ms => {
              if (ms === 30000) {
                popupCooldowns.push(ms);
                return;
              }
              await waitForTimeout(ms);
            };
          }
          if (beforeGoto) {
            const goto = page.goto.bind(page);
            page.goto = (url, options) => {
              beforeGoto(new URL(url), contextNo);
              return goto(url, options);
            };
          }
        });
        await context.route("**/*", async route => {
          const url = new URL(route.request().url());
          requests.push(url);
          if (/\.(png|jpg)$/.test(url.pathname)) return route.fulfill({ body: "", contentType: "image/jpeg" });
          const result = await handler(url, route.request());
          return route.fulfill(typeof result === "string" ? { body: result, contentType: "text/html; charset=utf-8" } : result);
        });
        return context;
      } };
    } } };
}

test("new classifications enforce login and fixed complete scope", () => {
  const guest = config("newProducts", { category: "1", pageStart: 8, pageEnd: 9, pageOrder: "reverse" });
  assert.equal(guest.accountId, "");
  assert.equal(guest.accountPw, "");
  assert.equal(guest.collectionMode, "detail");
  assert.equal(guest.category, "ALL");
  assert.equal(guest.pageStart, 1);
  assert.equal(guest.pageEnd, 0);
  assert.equal(guest.pageOrder, "forward");
  assert.equal(guest.proxy.username, "user-fixture");
  assert.equal(guest.newProductOptionAccount, false);
  const optionRun = config("newProducts", { accountId: "member", accountPw: "fixture" });
  assert.equal(optionRun.anonymousCollection, true);
  assert.equal(optionRun.newProductOptionAccount, true);
  assert.equal(optionRun.accountId, "member");
  assert.equal(optionRun.proxy.username, guest.proxy.username, "public discovery keeps its rotating connection");
  assert.throws(() => config("inventory", { accountId: "", accountPw: "" }), /계정 정보/);
  assert.throws(() => config("inventory", { inventoryBest: "bad" }), /세부항목/);
  assert.throws(() => config("restock"), /계정 정보/);
  assert.equal(config("restock", { accountId: "member", accountPw: "fixture" }).collectionKind, "changes");
  assert.equal(config("inventory").inventoryBest, "attention");
});

test("popular inventory requires a login and a positive whole product count", () => {
  const popular = { inventoryBest: "popular", inventoryProductLimit: "3" };
  assert.equal(config("inventory", popular).inventoryProductLimit, 3);
  assert.throws(() => config("inventory", { ...popular, accountId: "", accountPw: "" }), /계정 정보/);
  for (const invalid of [undefined, "", 0, -1, 1.5, "10x", Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => config("inventory", { ...popular, inventoryProductLimit: invalid }), /인기상품 수집 범위/);
  }
  assert.equal(config("inventory", { inventoryBest: "snack" }).inventoryBest, "snack");
});

test("popular inventory rejects rank offsets outside the safe integer range", () => {
  const popular = { inventoryBest: "popular", inventoryProductLimit: 500 };
  assert.equal(config("inventory", { ...popular, inventoryProductOffset: 0 }).inventoryProductOffset, 0);
  assert.equal(config("inventory", { ...popular, inventoryProductOffset: 500 }).inventoryProductOffset, 500);
  for (const invalid of [-1, 1.5, Infinity, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => config("inventory", { ...popular, inventoryProductOffset: invalid }));
  }
});

test("months use Seoul calendar boundaries, and entry links and pagination stay within the requested scope", () => {
  assert.deepEqual(getRecentMonths(new Date("2026-12-31T15:00:00Z")), ["2027-1", "2026-12"]);
  assert.deepEqual(getRecentMonths(new Date("2026-11-01T00:00:00+09:00")), ["2026-11", "2026-10"]);
  assert.deepEqual(getRecentMonths(new Date("2026-10-31T14:59:59Z")), ["2026-10", "2026-9"]);
  for (const [key, best] of Object.entries(BEST_COLLECTIONS)) {
    assert.equal(new URL(findLifecycleEntry(home, config("inventory", { inventoryBest: key }))).pathname, best.path);
  }
  const cfg = config("newProducts");
  const entry = findLifecycleEntry(home, cfg);
  assert.throws(() => findLifecycleEntry(home.replace('/product/news.html', 'https://evil.invalid/product/news.html'), cfg), /링크/);
  const url = buildLifecycleListUrl(entry, "2027-1", 1, 2);
  const html = newsPage(["1"], "2027-1", 3) + '<div class="pagination"><a href="?page=99&searchDate=2026-12">다른 달</a></div>';
  assert.equal(parseLifecyclePage(html, url, 1, cfg).lastPage, 3);
  assert.equal(parseLifecyclePage('<div id="sub_list">등록된 상품이 없습니다.</div>', url, 1, cfg).empty, true);
  assert.throws(() => parseLifecyclePage('<div id="sub_list"></div>', url, 1, cfg), /상품 목록/);
  assert.throws(() => parseLifecyclePage(newsPage(["1"], "2027-1", 1001), url, 1, cfg), /안전 한도/);
});

test("new products traverse both full months, skip archived IDs, deduplicate and persist distinct page checkpoints", async () => {
  await updateProductArchive([{ id: "72001", sourceMall: "cheonyu", nameKo: "보존", originalPrice: 777, stockQuantity: 9 }], { source: "detail" });
  await updateProductArchive([{ id: "72004", sourceMall: "ccdome", nameKo: "다른 쇼핑몰" }], { source: "detail" });
  const before = Object.values((await readProductArchive()).products).find(item => item.id === "72001");
  const [current, previous] = getRecentMonths();
  const fixture = browserFixture(url => {
    if (url.pathname === "/") return home;
    if (url.pathname === "/product/news.html") {
      assert.equal(url.searchParams.get("cateIDX"), "ALL");
      const month = url.searchParams.get("searchDate");
      assert.ok([current, previous].includes(month));
      const ids = month === current ? [[72001, 72002], [72003]] : [[72002, 72004], [72005]];
      return newsPage(ids[Number(url.searchParams.get("page")) - 1], month);
    }
    if (url.pathname === "/product/view.html") return detail(url.searchParams.get("qIDX"));
    throw new Error("Unexpected request " + url.pathname);
  });
  const result = await runCollection(config("newProducts"), { runId: "months", browserType: fixture.browserType });
  assert.equal(result.payload.summary.detailTargetCount, 4);
  assert.equal(result.payload.summary.collectedProductCount, 5);
  assert.deepEqual(result.payload.products.map(p => p.id).sort(), ["72002", "72003", "72004", "72005"]);
  const details = fixture.requests.filter(url => url.pathname === "/product/view.html").map(url => url.searchParams.get("qIDX"));
  assert.deepEqual(details.sort(), ["72002", "72003", "72004", "72005"]);
  assert.ok(!fixture.requests.some(url => /member|order|cart/i.test(url.pathname)));
  assert.equal(fixture.contexts[0].storageState, undefined);
  assert.equal(fixture.contexts[0].proxy.username, "user-fixture");
  for (const [number, month, sourcePage] of [[1, current, 1], [2, current, 2], [3, previous, 1], [4, previous, 2]]) {
    for (const type of ["list", "detail"]) {
      const saved = JSON.parse(fs.readFileSync(path.join(root, "cheonyu", "months", `${type}-pages`, `page-${String(number).padStart(6, "0")}.json`)));
      assert.equal(saved.pageRange.sourceMonth, month);
      assert.equal(saved.pageRange.sourcePage, sourcePage);
    }
  }
  const after = Object.values((await readProductArchive()).products).find(item => item.id === "72001");
  assert.deepEqual(after, before, "existing products must not be rewritten from list observations");
  fixture.requests.length = 0;
  const again = await runCollection(config("newProducts"), { runId: "months-again", browserType: fixture.browserType });
  assert.equal(again.payload.products.length, 0);
  assert.ok(!fixture.requests.some(url => url.pathname === "/product/view.html"));
});

test("failed new details remain absent from the archive and are retried while successful details are preserved", async () => {
  let fail = true;
  const fixture = browserFixture(url => {
    if (url.pathname === "/") return home;
    if (url.pathname === "/product/news.html") return newsPage([76001, 76002], url.searchParams.get("searchDate"), 1);
    if (url.pathname === "/product/view.html") {
      const id = url.searchParams.get("qIDX");
      if (id === "76002" && fail) return { status: 404, body: '<div id="productView">없음</div>', contentType: "text/html" };
      return detail(id);
    }
    throw new Error("Unexpected request " + url.pathname);
  });
  await assert.rejects(runCollection(config("newProducts"), { runId: "detail-failure", browserType: fixture.browserType }), /상세 수집에 실패/);
  const archived = Object.values((await readProductArchive()).products);
  assert.ok(archived.some(product => product.id === "76001"));
  assert.ok(!archived.some(product => product.id === "76002"));
  fail = false;
  fixture.requests.length = 0;
  const result = await runCollection(config("newProducts"), { runId: "detail-retry", browserType: fixture.browserType });
  assert.deepEqual(result.payload.products.map(product => product.id), ["76002"]);
  assert.deepEqual(fixture.requests.filter(url => url.pathname === "/product/view.html").map(url => url.searchParams.get("qIDX")), ["76002"]);
});

test("new products verify image files in source order, keep the first duplicate, and retry an unverified product", async () => {
  const added = "76141", pending = "76142";
  const host = "https://image1.cheonyu.com";
  let unavailable = true;
  const checks = [];
  const fixture = browserFixture(url => {
    if (url.pathname === "/") return home;
    if (url.pathname === "/product/news.html") return newsPage([added, pending], url.searchParams.get("searchDate"), 1);
    if (url.pathname === "/product/view.html") {
      const id = url.searchParams.get("qIDX");
      const sources = id === added
        ? `<img src="${host}/a.png" srcset="${host}/alternate.png 2x">
           <img src="${host}/missing.png"><img src="${host}/a-copy.png">
           <img src="${host}/missing.png" data-original="end.svg">`
        : `<img src="${host}/pending.png">`;
      return `<base href="${host}/">${detail(id).replace(/<img src="[^"]+">/, sources)}`;
    }
    throw new Error("Unexpected request " + url.pathname);
  }, {
    images: url => {
      checks.push(url.pathname);
      if (url.pathname === "/missing.png") return imageResponse({ status: 404 });
      if (url.pathname === "/pending.png" && unavailable) return imageResponse({ status: 403 });
      if (url.pathname === "/end.svg") return imageResponse({ contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><rect width="2" height="2"/></svg>' });
      return imageResponse();
    },
  });
  const first = await runCollection(config("newProducts"), { runId: "new-image-verification", browserType: fixture.browserType });
  assert.deepEqual(first.payload.products.map(p => p.id), [added]);
  assert.deepEqual(first.payload.products[0].descriptionImageUrls, [host + "/a.png", host + "/end.svg"]);
  assert.equal(first.payload.summary.imagePendingCount, 1);
  assert.equal(checks.filter(name => name === "/missing.png").length, 2);
  assert.equal(checks.includes("/alternate.png"), false);
  const review = JSON.parse(fs.readFileSync(first.files.imageReview, "utf8"));
  assert.deepEqual(review[0].issues.map(({ position, status }) => [position, status]),
    [[2, "missing"], [3, "duplicate"], [4, "missing"]]);
  assert.deepEqual(review[1].pendingFields, ["descriptionImageUrls"]);
  assert.equal((await readProductArchive()).products[`cheonyu:${pending}`], undefined);

  unavailable = false;
  const retried = await runCollection(config("newProducts"), { runId: "retry-new-image", browserType: fixture.browserType });
  assert.deepEqual(retried.payload.products.map(p => p.id), [pending]);
  assert.deepEqual(retried.payload.products[0].descriptionImageUrls, [host + "/pending.png"]);
});

test("monthly new products resume interrupted translation from stored names and options without fetching detail again", async t => {
  const { Responses } = require("openai/resources/responses/responses");
  const { readDetailCollectionState } = require("../src/utils/detail-collection-state");
  let failTranslation = true;
  const requests = [];
  t.mock.method(Responses.prototype, "parse", async input => {
    const { items } = JSON.parse(input.input[1].content);
    requests.push(items);
    if (failTranslation) throw new Error("fixture translation failure");
    return { output_parsed: { items: items.map(item => ({ key: item.key, nameJa: "日本語", nameEn: "English",
      options: item.options.map(option => ({ id: option.id, ja: "赤", en: "" })) })) } };
  });
  const fixture = browserFixture(url => {
    if (url.pathname === "/") return home;
    if (url.pathname === "/product/news.html") return newsPage([76003], url.searchParams.get("searchDate"), 1);
    if (url.pathname === "/product/view.html") return detail("76003");
    throw new Error("Unexpected request " + url.pathname);
  });
  const run = (runId, translate) => runCollection(config("newProducts"), {
    runId, browserType: fixture.browserType, ...(translate && { openAi: { apiKey: "fixture" } }),
  });
  await assert.rejects(run("translation-fails", true), /fixture translation failure/);
  const status = async () => (await readDetailCollectionState()).products["cheonyu:76003"].detailStatus;
  assert.equal(await status(), "pending");
  // A stock update between runs must survive translation recovery.
  await updateProductArchive([{ id: "76003", sourceMall: "cheonyu", type: "OPTION", inventoryObserved: true, options: [
    { id: "11", nameKo: "빨강", stockQuantity: 7, barcode: "8800000000002" },
  ] }], { source: "detail", includeDetailOptionStock: true });
  const { lookupArchiveProducts } = require("../src/utils/product-archive");
  const [before] = await lookupArchiveProducts([{ site: "cheonyu", id: "76003" }]);
  assert.equal(before.options[0].stockQuantity, 7);
  fixture.requests.length = 0;
  const originalOnly = await run("translation-skip", false);
  assert.equal(originalOnly.payload.products.length, 0);
  assert.equal(await status(), "pending");
  failTranslation = false;
  const result = await run("translation-resume", true);
  assert.deepEqual(result.payload.products.map(p => p.id), ["76003"]);
  assert.equal(result.payload.summary.resumedTranslationCount, 1);
  assert.equal(result.payload.summary.detailTargetCount, 0);
  assert.equal(result.payload.products[0].nameJa, "日本語");
  const [after] = await lookupArchiveProducts([{ site: "cheonyu", id: "76003" }]);
  assert.equal(after.originalPrice, before.originalPrice);
  assert.equal(after.options[0].barcode, before.options[0].barcode);
  assert.equal(after.options[0].stockQuantity, before.options[0].stockQuantity);
  assert.equal(after.options[0].nameJa, "赤");
  assert.equal(await status(), "success");
  assert.deepEqual((await run("translation-complete", true)).payload.products, []);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1][0].options.map(option => option.id), ["11"]);
  assert.ok(!fixture.requests.some(url => /view\.html|cart|login/.test(url.pathname)));
});

test("resumed translations keep changed Korean names and option labels pending while accepting a stock or price update", async t => {
  const { Responses } = require("openai/resources/responses/responses");
  const { lookupArchiveProducts } = require("../src/utils/product-archive");
  const { readDetailCollectionState, recordDetailAttempts } = require("../src/utils/detail-collection-state");
  const ids = ["76006", "76007", "76008"];
  const products = ids.map(id => ({ id, sourceMall: "cheonyu", nameKo: "기존 상품", originalPrice: 12000, inventoryObserved: true,
    options: [{ id: "11", nameKo: "빨강", stockQuantity: 2 }] }));
  const saveDetails = rows => updateProductArchive(rows, { source: "detail", includeDetailOptionStock: true });
  await saveDetails(products);
  await recordDetailAttempts({ mall: "cheonyu", products, newProductTranslationRunId: "previous-run" });
  const fixture = browserFixture(url => {
    if (url.pathname === "/") return home;
    if (url.pathname === "/product/news.html") return newsPage(ids, url.searchParams.get("searchDate"), 1);
    throw new Error("Unexpected request " + url.pathname);
  });
  t.mock.method(Responses.prototype, "parse", async input => {
    const { items } = JSON.parse(input.input[1].content);
    await saveDetails([
      { ...products[0], nameKo: "수정 상품" },
      { ...products[1], options: [{ id: "11", nameKo: "파랑", stockQuantity: 2 }] },
      { ...products[2], originalPrice: 13000, options: [{ id: "11", nameKo: "빨강", stockQuantity: 9 }] },
    ]);
    return { output_parsed: { items: items.map(item => ({ key: item.key, nameJa: "日本語", nameEn: "English",
      options: item.options.map(option => ({ id: option.id, ja: "赤", en: "" })) })) } };
  });
  const result = await runCollection(config("newProducts"), { runId: "translation-race", browserType: fixture.browserType,
    openAi: { apiKey: "fixture" } });
  const [renamed, optionChanged, restocked] = await lookupArchiveProducts(ids.map(id => ({ site: "cheonyu", id })));
  assert.equal(renamed.nameKo, "수정 상품");
  assert.equal(renamed.nameJa, "");
  assert.equal(optionChanged.options[0].nameKo, "파랑");
  assert.equal(optionChanged.options[0].nameJa, "");
  assert.equal(restocked.nameJa, "日本語");
  assert.equal(restocked.originalPrice, 13000);
  assert.equal(restocked.options[0].stockQuantity, 9);
  assert.equal(result.payload.summary.resumedTranslationCount, 1);
  assert.equal(result.payload.summary.deferredTranslationCount, 2);
  assert.deepEqual(result.payload.products.map(p => p.id), ["76008"]);
  assert.deepEqual(JSON.parse(fs.readFileSync(result.files.translatedResult)).map(p => p.id), ["76008"]);
  const state = (await readDetailCollectionState()).products;
  assert.deepEqual(ids.map(id => state["cheonyu:" + id].detailStatus), ["pending", "pending", "success"]);
});

test("legacy pending detail needs saved source, and completing an older translation keeps a newer request pending", async () => {
  const { DETAIL_STATE_PATH, getPendingNewProductTranslations, readDetailCollectionState,
    recordDetailAttempts, recordDetailOutcomes } = require("../src/utils/detail-collection-state");
  const ids = ["76004", "76005"];
  const listing = ids.map(productId => ({ productId }));
  await updateProductArchive(ids.map(id => ({ id, sourceMall: "cheonyu", nameKo: id, originalPrice: 12000,
    ...(id === "76004" && { descriptionImageUrls: ["https://image1.cheonyu.com/detail.jpg"] }) })), { source: "detail" });
  const legacy = await readDetailCollectionState();
  for (const productId of ids) {
    legacy.products["cheonyu:" + productId] = { mall: "cheonyu", productId, detailStatus: "pending",
      lastDetailAttemptAt: "2026-11-01T12:00:00Z" };
  }
  fs.mkdirSync(path.dirname(DETAIL_STATE_PATH), { recursive: true });
  fs.writeFileSync(DETAIL_STATE_PATH, JSON.stringify(legacy));
  const legacyCandidates = await getPendingNewProductTranslations(listing, []);
  assert.deepEqual(legacyCandidates.map(({ product }) => product.id), ["76004"]);
  const target = [listing[0]];
  await recordDetailAttempts({ mall: "cheonyu", products: target, newProductTranslationRunId: "newer-run" });
  await recordDetailOutcomes({ mall: "cheonyu", detailItems: [{ ...target[0], consumerPrice: 12000 }],
    completedTranslations: new Map([["76004", null]]) });
  assert.equal((await getPendingNewProductTranslations(listing, []))[0].requestId, "newer-run");
});

test("empty months complete, repeated pages and HTTP blocks fail, and cancellation closes the browser", async () => {
  const [current] = getRecentMonths();
  for (const mode of ["empty", "repeat", "blocked", "cancel"]) {
    const controller = new AbortController();
    const fixture = browserFixture(url => {
      if (url.pathname === "/") return home;
      if (mode === "blocked") return { status: 403, body: "blocked" };
      if (mode === "empty" || mode === "cancel") return '<div id="sub_list">등록된 상품이 없습니다.</div>';
      return newsPage([72001], url.searchParams.get("searchDate"), 2);
    });
    const run = runCheonyuLifecycle(config("newProducts"), { browserType: fixture.browserType, signal: controller.signal,
      onProgress: () => { if (mode === "cancel") controller.abort(new Error("fixture canceled")); } });
    if (mode === "empty") assert.equal((await run).summary.collectedProductCount, 0);
    else await assert.rejects(run, mode === "repeat" ? /같은 상품 목록/ : mode === "blocked" ? /403/ : { name: "AbortError" });
    if (mode === "repeat") assert.ok(fixture.requests.some(url => url.searchParams.get("searchDate") === current && url.searchParams.get("page") === "2"));
  }
});

function popupRow(optionId, stock) {
  return `<tr id="inOptionTR"><td class="option_txt">${optionId ? `옵션 ${optionId}` : "옵션없음"}</td><td>
    <input type="checkbox" id="optionCHKPOP" value="${optionId}"><input id="inOPcount" value="1">
    <input id="inOPMaxStock" value="${stock}"><input id="inOPidx" value="${optionId || 0}"></td></tr>`;
}
function bestPage(incomplete = false) {
  const popups = [73001, 73002].map(id => `<div class="many_add" data-product-id="${id}">
    <div class="subject"><p>상품 ${id}</p></div><table id="opSelectedList"><tbody>
    ${id === 73001 ? popupRow("11", incomplete ? "" : 7) + popupRow("12", incomplete ? "" : 0) : popupRow("", 5)}</tbody></table></div>`).join("");
  return logout + `<div id="sub_list"><ul>${product(73001)}${product(73002)}${product(73003, true)}</ul></div>
    <button class="all_add_btn" onclick="document.querySelector('#popups').innerHTML = window.popupHtml">팝업 열기</button>
    <div id="popups"></div><script>window.popupHtml = ${JSON.stringify(popups)};
    window.setOption = () => window.fixtureCartSubmission();
    window.closeCartIn = () => { document.querySelector('#popups').innerHTML = ''; };</script>`;
}

function memberFixture(best, html = bestPage(), options) {
  let loggedIn = false;
  return browserFixture((url, request) => {
    if (url.pathname === "/member/login.html") return '<form method="post" action="/member/loginResult.html"><input name="inMID"><input name="inMPW" type="password"><button type="submit">로그인</button></form>';
    if (url.pathname === "/member/loginResult.html") { assert.equal(request.method(), "POST"); loggedIn = true; return logout; }
    assert.equal(loggedIn, true);
    if (url.pathname === "/") return logout + home;
    if (url.pathname === best.path) return typeof html === "function" ? html(url) : html;
    throw new Error("Unexpected request " + url.pathname);
  }, options);
}

const popularCatalog = { path: "/product/list.html" };

function popularPage(products, lastPage, extraPagination = "", { maxPopupProducts = products.length, leavePopupOpen = false } = {}) {
  const cartPopups = Object.fromEntries(products.filter(({ sold }) => !sold).map(({ id, stock, options }) => [id,
    `<div class="many_add" data-product-id="${id}"><div class="subject"><p>상품 ${id}</p></div>
      <table id="opSelectedList"><tbody>${options ? options.map(([id, stock]) => popupRow(id, stock)).join("") : popupRow("", stock)}</tbody></table></div>`,
  ]));
  const cards = products.map(({ id, sold, omitCheckbox }) => {
    const html = product(id, sold);
    return omitCheckbox ? html.replace(/<input name="inPcheck"[^>]*>/, "") : html;
  });
  const popup = leavePopupOpen ? '<div id="popupContact"><div id="popups" class="many_add_wrap"></div></div>'
    : '<div id="popups"></div>';
  return logout + `<div id="sub_list"><ul>${cards.join("")}</ul>
    <div class="pagination"><a href="?page=${lastPage}">끝</a>${extraPagination}</div></div>
    <button class="all_add_btn" onclick="openStockPopup()">장바구니 일괄담기</button>${popup}
    <script>
      const cartPopups = ${JSON.stringify(cartPopups)};
      function openStockPopup() {
        const ids = Array.from(document.querySelectorAll('[name=inPcheck]:checked'), checkbox => checkbox.value);
        window.fixtureStockSelection(ids);
        document.querySelector('#popups').innerHTML = ids.slice(0, ${maxPopupProducts}).map(id => cartPopups[id]).join('');
      }
      window.setOption = () => window.fixtureCartSubmission();
      window.closeCartIn = () => { if (!${leavePopupOpen}) document.querySelector('#popups').innerHTML = ''; };
    </script>`;
}

function catalogPageNumbers(fixture) {
  return fixture.requests.filter(url => url.pathname === popularCatalog.path).map(url => {
    assert.equal(url.searchParams.get("cateIDX"), "17");
    assert.equal(url.searchParams.get("s2"), "2");
    assert.equal(url.searchParams.get("viewType"), "1");
    assert.equal(url.searchParams.get("listSize"), "100");
    return Number(url.searchParams.get("page"));
  });
}

test("popular inventory preserves rank and selects exactly the requested products across pages", async () => {
  const archived = [];
  const fixture = memberFixture(popularCatalog, url => {
    const page = Number(url.searchParams.get("page"));
    const pages = [
      [{ id: 74209, options: [["11", 12], ["12", 0]] }, { id: 74203, stock: 7 }],
      [{ id: 74203, stock: 7 }, { id: 74201, stock: 5 }, { id: 74205, stock: 0 },
        { id: 74207, sold: true }, { id: 74206, stock: 18 }],
      [{ id: 74211, stock: 11 }],
    ];
    return popularPage(pages[page - 1], pages.length);
  });
  const result = await runCollection(config("inventory", { inventoryBest: "popular", inventoryProductLimit: 5,
    pageStart: 6, pageEnd: 8, pageOrder: "reverse" }), { runId: "popular-ranked", browserType: fixture.browserType,
    onProgress(progress) { if (progress.stage === "cycle-archived") archived.push(progress); } });
  assert.deepEqual(catalogPageNumbers(fixture), [1, 2]);
  assert.deepEqual(fixture.stockSelections, [["74209", "74203"], ["74201", "74205"]]);
  assert.deepEqual(result.payload.products.map(product => [product.id, product.stockQuantity]),
    [["74209", 12], ["74203", 7], ["74201", 5], ["74205", 0], ["74207", null]]);
  assert.equal(result.payload.summary.collectedProductCount, 5);
  const counts = ({ inventoryRowCount, targetProductCount, soldOutProductCount }) =>
    [inventoryRowCount, targetProductCount, soldOutProductCount];
  assert.deepEqual(archived.map(counts), [[3, 2, 0], [5, 3, 2]]);
  assert.deepEqual(counts(result.payload.summary), [5, 3, 2]);
  assert.equal(fs.readFileSync(result.files.inventory, "utf8").trimEnd().split("\n").length - 1, 5);
  assert.equal(fixture.requests.filter(url => url.pathname === "/member/loginResult.html").length, 1);
  assert.match(fixture.contexts[0].proxy.username, /sessionduration-60$/);
});

test("popular inventory runs disjoint rank intervals concurrently across a shared page", async () => {
  const idStart = 76000;
  const inStock = new Set([1, 100, 101, 102, 200, 201, 202, 203]);
  const catalog = Array.from({ length: 203 }, (_, index) => ({
    id: idStart + index + 1, stock: 12, sold: !inStock.has(index + 1),
  }));
  // A duplicate card still occupies a position in the ranked list.
  catalog[2] = { ...catalog[1], omitCheckbox: true };
  const html = url => {
    const page = Number(url.searchParams.get("page"));
    return popularPage(catalog.slice((page - 1) * 100, page * 100), 3) + `<span id="ProductCount">${catalog.length}</span>`;
  };
  const offsets = [0, 101];
  const limit = 101;
  const fixtures = offsets.map(() => memberFixture(popularCatalog, html));
  const results = await Promise.all(fixtures.map(({ browserType }, index) => runCollection(config("inventory", {
    inventoryBest: "popular", inventoryProductOffset: offsets[index], inventoryProductLimit: limit,
    accountId: `ranked-member-${index + 1}`,
  }), { runId: `popular-shard-${index + 1}`, browserType })));

  for (const [index, offset] of offsets.entries()) {
    const result = results[index];
    const fixture = fixtures[index];
    const interval = catalog.slice(offset, offset + limit);
    const expected = Array.from(new Map(interval.map(product => [product.id, product])).values());
    assert.deepEqual(result.payload.products.map(({ id }) => id), expected.map(({ id }) => String(id)));
    assert.deepEqual(fixture.stockSelections.flat(), expected.filter(({ sold }) => !sold).map(({ id }) => String(id)));
    assert.equal(result.payload.summary.inventoryProductOffset, offset);
    assert.equal(result.payload.summary.inventoryProductLimit, limit);
    assert.equal(result.payload.summary.collectedProductCount, expected.length);
    assert.equal(fixture.contexts.length, 1);
    assert.equal(fixture.requests.filter(url => url.pathname === "/member/loginResult.html").length, 1);
    assert.equal(fixture.popupSubmissions, 0);
    const saved = JSON.parse(fs.readFileSync(result.files.result, "utf8"));
    assert.deepEqual(saved.map(({ id }) => id), expected.map(({ id }) => String(id)));
  }
  assert.notEqual(results[0].files.result, results[1].files.result);
});

test("popular inventory uses the previous stock once, without changing rank bounds or exporting skipped products", async () => {
  const { readPopularSurplus } = require("../src/utils/popular-surplus");
  const lastPage = 11;
  const fixture = memberFixture(popularCatalog, url => {
    const page = Number(url.searchParams.get("page"));
    const products = page === 1 ? [{ id: 79500, sold: true }]
      : page === 10 ? [...Array.from({ length: 98 }, (_, i) => ({ id: 79000 + i, sold: true })),
        { id: 79501, stock: 199 }, { id: 79502, options: [["11", 100], ["12", 100]] }]
      : [{ id: 79503, stock: 100 }, { id: 79504, stock: 99 }, { id: 79505, sold: true }, { id: 79506, stock: 450 }];
    return popularPage(products, lastPage) + '<span id="ProductCount">1004</span>';
  });
  const cfg = config("inventory", { inventoryBest: "popular", inventoryProductOffset: 998, inventoryProductLimit: 5 });
  await runCollection(cfg, { runId: "popular-surplus-first", browserType: fixture.browserType });
  const previous = await readPopularSurplus();
  assert.equal(previous.has("79501"), false, "199 units at rank 999 are below the cutoff");
  assert.equal(previous.get("79502").stockQuantity, 200, "rank 1000 uses the combined option stock");
  assert.equal(previous.get("79503").stockQuantity, 100, "rank 1001 uses the lower cutoff");
  assert.equal(previous.has("79504"), false);
  fixture.stockSelections.length = 0;
  fixture.requests.length = 0;
  const counts = [];
  const result = await runCollection({ ...cfg, excludePreviousSurplusStock: true }, {
    runId: "popular-surplus-next", browserType: fixture.browserType, popularSurplusSnapshot: Promise.resolve(previous),
    onProgress(progress) {
      if (progress.stage === "cycle-archived") counts.push(progress.surplusExcludedProductCount);
    },
  });
  assert.deepEqual(catalogPageNumbers(fixture), [1, 10, 11]);
  assert.deepEqual(fixture.stockSelections, [["79501"], ["79504"]]);
  assert.deepEqual(result.payload.products.map(product => product.id), ["79501", "79504", "79505"]);
  assert.equal(result.payload.summary.collectedProductCount, 5);
  assert.equal(result.payload.summary.targetProductCount, 2);
  assert.equal(result.payload.summary.soldOutProductCount, 1);
  assert.equal(result.payload.summary.surplusExcludedProductCount, 2);
  assert.deepEqual(counts, [1, 2]);
  for (const file of [result.files.result, result.files.inventory, result.files.products]) {
    assert.doesNotMatch(fs.readFileSync(file, "utf8"), /79502|79503|79506/);
  }
  const remaining = await readPopularSurplus();
  assert.equal(remaining.has("79502"), false);
  assert.equal(remaining.has("79503"), false);
});

test("popular inventory beyond the end of the catalog completes without a stock lookup", async () => {
  const fixture = memberFixture(popularCatalog, url => {
    const cards = url.searchParams.get("page") === "1" ? [{ id: 76301, stock: 12 }] : [];
    return popularPage(cards, 1) + '<span id="ProductCount">1</span>';
  });
  const result = await runCollection(config("inventory", {
    inventoryBest: "popular", inventoryProductOffset: 500, inventoryProductLimit: 500,
  }), { runId: "popular-shard-before-empty", browserType: fixture.browserType });
  assert.equal(result.payload.summary.collectedProductCount, 0);
  assert.equal(result.payload.summary.inventoryRowCount, 0);
  assert.equal(result.payload.summary.soldOutProductCount, 0);
  assert.equal(result.payload.summary.targetProductCount, 0);
  assert.deepEqual(result.payload.products, []);
  assert.deepEqual(fixture.stockSelections, []);
});

test("popular inventory stops at the last ranked page when fewer products exist", async () => {
  const fixture = memberFixture(popularCatalog, url => {
    const page = Number(url.searchParams.get("page"));
    return popularPage([{ id: 74305 - page, sold: true, omitCheckbox: page === 1 }], 2,
      '<a href="?cateIDX=17&s2=1&listSize=100&page=9999">신상품 마지막</a>') +
      `<aside><ul>${product(74308, true)}</ul></aside>`;
  });
  const result = await runCollection(config("inventory", { inventoryBest: "popular", inventoryProductLimit: 10 }),
    { runId: "popular-short", browserType: fixture.browserType });
  assert.deepEqual(catalogPageNumbers(fixture), [1, 2]);
  assert.deepEqual(result.payload.products.map(product => [product.id, product.saleStatus]),
    [["74304", "SOLD_OUT"], ["74303", "SOLD_OUT"]]);
  assert.equal(result.payload.summary.soldOutProductCount, 2);
  assert.equal(result.payload.summary.targetProductCount, 0);
  assert.equal(fixture.stockSelections.length, 0);
});

test("popular inventory rejects a changed sort before reading stock", async () => {
  const fixture = memberFixture(popularCatalog, `<script>
    const url = new URL(location.href);
    url.searchParams.set('s2', '1');
    history.replaceState(null, '', url);
  </script>` + popularPage([{ id: 74389, stock: 2 }], 1));
  await assert.rejects(runCheonyuLifecycle(config("inventory", { inventoryBest: "popular", inventoryProductLimit: 1 }),
    { browserType: fixture.browserType }), /다른 페이지로 이동/);
  assert.deepEqual(catalogPageNumbers(fixture), [1]);
  assert.equal(fixture.stockSelections.length, 0);
});

test("popular inventory preserves completed pages and stops when the site blocks access", async () => {
  for (const status of [403, 429]) {
    const fixture = memberFixture(popularCatalog, url => url.searchParams.get("page") === "1"
      ? popularPage([{ id: 74391, sold: true }], 3)
      : { status, headers: { "retry-after": "0" }, body: "blocked" });
    const runId = `popular-blocked-${status}`;
    await assert.rejects(runCollection(config("inventory", { inventoryBest: "popular", inventoryProductLimit: 3 }),
      { runId, browserType: fixture.browserType }), new RegExp(String(status)));
    assert.deepEqual(catalogPageNumbers(fixture), [1, 2]);
    assert.equal(fixture.contexts.length, 1);
    assert.equal(fixture.requests.filter(url => url.pathname === "/member/loginResult.html").length, 1);
    const output = path.join(root, "cheonyu", runId);
    const checkpoint = JSON.parse(fs.readFileSync(path.join(output, "general-checkpoint.json")));
    assert.equal(checkpoint.savedThroughPage, 1);
    assert.deepEqual(checkpoint.savedPages, [1]);
    const partial = JSON.parse(fs.readFileSync(path.join(output, "result.json")));
    assert.deepEqual(partial.map(product => product.id), ["74391"]);
  }
});

test("popular inventory reduces partial popup retries to missing products in groups of five and one", async () => {
  const products = Array.from({ length: 8 }, (_, index) => ({ id: 74111 + index, stock: 11 + index }));
  const ids = products.map(({ id }) => String(id));
  const fixture = memberFixture(popularCatalog, popularPage(products, 1, "", { maxPopupProducts: 1 }),
    { skipPopupCooldown: true });
  const cfg = { ...config("inventory", { inventoryBest: "popular", inventoryProductLimit: products.length }),
    inventoryPopupWaitMs: 500 };
  const runId = "popular-partial-recovery";
  const result = await runCollection(cfg, { runId, browserType: fixture.browserType });
  assert.deepEqual(fixture.stockSelections, [ids, ids.slice(1), ids.slice(2, 7), [ids[7]],
    [ids[3]], [ids[4]], [ids[5]], [ids[6]]]);
  assert.deepEqual(result.payload.products.map(({ id, stockQuantity }) => [id, stockQuantity]),
    products.map(({ id, stock }) => [String(id), stock]));
  const checkpoint = JSON.parse(fs.readFileSync(path.join(root, "cheonyu", runId, "general-checkpoint.json")));
  assert.deepEqual(checkpoint.savedPages, [1]);
  assert.deepEqual(fixture.popupCooldowns, [30000]);
  assert.equal(fixture.pages.length, 2);
  assert.equal(fixture.contexts.length, 1);
  assert.equal(fixture.requests.filter(url => url.pathname === "/member/loginResult.html").length, 1);
  assert.equal(fixture.popupSubmissions, 0);
});

test("popular inventory can recover a batch that opened no stock popup", async () => {
  let catalogLoads = 0;
  const products = [{ id: 74191, stock: 8 }, { id: 74192, stock: 4 }];
  const fixture = memberFixture(popularCatalog,
    () => popularPage(products, 1, "", { maxPopupProducts: catalogLoads++ === 0 ? 0 : products.length }),
    { skipPopupCooldown: true });
  const cfg = { ...config("inventory", { inventoryBest: "popular", inventoryProductLimit: products.length }),
    inventoryPopupWaitMs: 500, optionPopupMaxAttempts: 2 };
  const result = await runCollection(cfg, { runId: "popular-empty-popup-recovery", browserType: fixture.browserType });
  assert.deepEqual(result.payload.products.map(({ id, stockQuantity }) => [id, stockQuantity]),
    products.map(({ id, stock }) => [String(id), stock]));
  assert.ok(fixture.stockSelections.length > 1);
  assert.deepEqual(fixture.stockSelections.at(-1), products.map(({ id }) => String(id)));
  assert.deepEqual(fixture.popupCooldowns, [30000]);
  assert.equal(fixture.pages.length, 2);
  assert.equal(fixture.contexts.length, 1);
  assert.equal(fixture.popupSubmissions, 0);
});

test("popular inventory reloads a stale popup before checking the next batch", async () => {
  let catalogLoads = 0;
  const products = Array.from({ length: 6 }, (_, index) => ({ id: 74541 + index, stock: 21 + index }));
  const ids = products.map(({ id }) => String(id));
  const fixture = memberFixture(popularCatalog,
    () => popularPage(products, 1, "", { leavePopupOpen: catalogLoads++ === 0 }));
  const cfg = { ...config("inventory", { inventoryBest: "popular", inventoryProductLimit: products.length }),
    inventoryPopupWaitMs: 500, bulkCartBatchSize: 5 };
  const result = await runCollection(cfg, { runId: "popular-stale-popup", browserType: fixture.browserType });
  assert.deepEqual(catalogPageNumbers(fixture), [1, 1]);
  assert.deepEqual(fixture.stockSelections, [ids.slice(0, 5), ids.slice(5)]);
  assert.deepEqual(result.payload.products.map(({ id, stockQuantity }) => [id, stockQuantity]),
    products.map(({ id, stock }) => [String(id), stock]));
  assert.equal(fixture.contexts.length, 1);
  assert.equal(fixture.popupSubmissions, 0);
});

test("popular inventory saves verified stock without checkpointing a page with missing stock", async () => {
  const archived = [];
  const fixture = memberFixture(popularCatalog, url => url.searchParams.get("page") === "1"
    ? popularPage([{ id: 74494, sold: true }], 3)
    : popularPage([{ id: 74493, stock: 8 }, { id: 74492, stock: "" }], 3), { skipPopupCooldown: true });
  const runId = "popular-partial-page";
  const cfg = { ...config("inventory", { inventoryBest: "popular", inventoryProductLimit: 3 }),
    inventoryPopupWaitMs: 500, optionPopupMaxAttempts: 2 };
  await assert.rejects(runCollection(cfg, { runId, browserType: fixture.browserType,
    onProgress(progress) { if (progress.stage === "cycle-archived") archived.push(progress); } }),
  /재고를 확인하지 못했습니다 \(74492\)/);
  const pages = catalogPageNumbers(fixture);
  assert.equal(pages[0], 1);
  assert.ok(pages.length > 2 && pages.slice(1).every(page => page === 2));
  assert.deepEqual(fixture.stockSelections[0], ["74493", "74492"]);
  assert.ok(fixture.stockSelections.length > 1 && fixture.stockSelections.slice(1).every(ids =>
    ids.length === 1 && ids[0] === "74492"));
  const output = path.join(root, "cheonyu", runId);
  const checkpoint = JSON.parse(fs.readFileSync(path.join(output, "general-checkpoint.json")));
  assert.equal(checkpoint.savedThroughPage, 1);
  assert.deepEqual(checkpoint.savedPages, [1]);
  assert.equal(checkpoint.partialPage, 2);
  assert.deepEqual(checkpoint.missingProductIds, ["74492"]);
  const partial = JSON.parse(fs.readFileSync(path.join(output, "result.json")));
  assert.deepEqual(partial.map(product => product.id), ["74494", "74493"]);
  assert.equal(partial[0].saleStatus, "SOLD_OUT");
  assert.equal(partial[1].stockQuantity, 8);
  assert.equal(archived.at(-1).inventoryRowCount, 1);
  assert.equal(archived.at(-1).targetProductCount, 1);
  assert.equal(archived.at(-1).soldOutProductCount, 1);
});

test("popular inventory retries the unfinished page after a verified temporary proxy fault", async () => {
  const attemptedPages = [], saved = [];
  const fixture = memberFixture(popularCatalog, url => {
    const page = Number(url.searchParams.get("page"));
    return popularPage([{ id: 74480 - page, sold: true }], 2);
  }, {
    beforeGoto(url, contextNo) {
      if (url.pathname !== popularCatalog.path) return;
      const page = Number(url.searchParams.get("page"));
      attemptedPages.push([contextNo, page]);
      if (contextNo === 1 && page === 2) throw new Error("page.goto: net::ERR_TUNNEL_CONNECTION_FAILED");
    },
  });
  const result = await runCheonyuLifecycle(config("inventory", { inventoryBest: "popular", inventoryProductLimit: 2 }), {
    browserType: fixture.browserType,
    probeTunnel: async () => ({ statusCode: 502 }),
    onCycleArchive: ({ cycleNo, products }) => saved.push([cycleNo, products[0].productId]),
  });
  assert.deepEqual(attemptedPages, [[1, 1], [1, 2], [2, 2]]);
  assert.deepEqual(saved, [[1, "74479"], [2, "74478"]]);
  assert.deepEqual(result.products.map(product => product.productId), ["74479", "74478"]);
});

test("lifecycle login timeout closes its context before acquiring another account and retries the assigned page", async t => {
  const { createLifecycleConnection } = require("../src/malls/cheonyu/lifecycle-connection");
  const timeout = Object.assign(new Error("fixture login deadline"), { code: "SITE_LOGIN_TIMEOUT" });
  const first = config("inventory", { accountId: "timed-out-member" });
  const replacement = config("inventory", { accountId: "idle-member" });
  const posts = [];
  const site = browserFixture((url, request) => {
    if (url.pathname === "/member/login.html") return '<form method="post" action="/member/loginResult.html"><input name="inMID"><input name="inMPW" type="password"><button type="submit">로그인</button></form>';
    if (url.pathname === "/member/loginResult.html") {
      posts.push(new URLSearchParams(request.postData()).get("inMID"));
      return logout;
    }
    if (url.pathname === "/") return logout + home;
    throw new Error("Unexpected request " + url.pathname);
  }, { beforeGoto(url, contextNo) {
    if (contextNo === 1 && url.pathname === "/member/login.html") throw timeout;
  } });
  const browser = await site.browserType.launch({ headless: true });
  t.after(() => browser.close());
  let handoffs = 0;
  const connection = createLifecycleConnection(browser, first, {
    label: "fixture inventory", onProgress() {},
    async onLoginTimeout(error) {
      assert.equal(error, timeout);
      assert.ok(site.pages[0].isClosed(), "release the old session before acquiring another account");
      handoffs++;
      return replacement;
    },
  });
  t.after(() => connection.close());
  let operations = 0;
  const result = await connection.read(7, async current => {
    operations++;
    assert.match(current.home, /로그아웃/);
    return "page-seven-inventory";
  });
  assert.equal(result, "page-seven-inventory");
  assert.equal(handoffs, 1);
  assert.equal(operations, 1, "unfinished page work runs only in the replacement session");
  assert.equal(site.contexts.length, 2);
  assert.deepEqual(posts, ["idle-member"], "the timed-out session cannot post credentials later");
  assert.equal(site.contexts[1].proxy.username, replacement.proxy.username);
});

test("best inventory resumes the unfinished page after a verified tunnel fault and stops on CONNECT 407", async () => {
  const best = BEST_COLLECTIONS.attention;
  for (const statusCode of [502, 407]) {
    const archivedPages = [], attemptedPages = [], progress = [], probes = [];
    const site = memberFixture(best, url => logout +
      `<div id="sub_list"><ul>${product(73900 + Number(url.searchParams.get("page")), true)}</ul></div>
      <div class="pagination"><a href="${best.path}?cateIDX=ALL&page=2">끝</a></div>`, {
      beforeGoto(url, contextNo) {
        if (url.pathname !== best.path) return;
        const pageNo = Number(url.searchParams.get("page"));
        attemptedPages.push([contextNo, pageNo]);
        if (contextNo === 1 && pageNo === 2) throw new Error("page.goto: net::ERR_TUNNEL_CONNECTION_FAILED");
      },
    });
    const cfg = config("inventory");
    const run = runCheonyuLifecycle(cfg, {
      browserType: site.browserType,
      probeTunnel: async ({ proxy, url }) => {
        probes.push({ proxy, url });
        return { statusCode };
      },
      onProgress: event => progress.push(event),
      onCycleArchive: event => archivedPages.push(event.cycleNo),
    });
    if (statusCode === 407) {
      await assert.rejects(run, { code: "PROXY_AUTHENTICATION_REQUIRED" });
      assert.deepEqual(archivedPages, [1]);
      assert.deepEqual(attemptedPages, [[1, 1], [1, 2]]);
    } else {
      const result = await run;
      assert.deepEqual(archivedPages, [1, 2]);
      assert.deepEqual(attemptedPages, [[1, 1], [1, 2], [2, 2]]);
      assert.deepEqual(result.products.map(p => String(p.productId)), ["73901", "73902"]);
      assert.notEqual(site.contexts[1].proxy.username, site.contexts[0].proxy.username);
      assert.ok(progress.some(event => event.stage === "proxy-session" && event.currentPage === 2));
    }
    assert.equal(site.requests.filter(url => url.pathname === "/member/loginResult.html").length, statusCode === 407 ? 1 : 2);
    assert.equal(site.popupSubmissions, 0);
    assert.deepEqual(probes, [{ proxy: cfg.proxy, url: cfg.baseUrl }]);
  }
});

test("a previously authenticated list reconnects on login expiration with or without an IP change", async () => {
  const best = BEST_COLLECTIONS.attention;
  for (const ipChanges of [true, false]) {
    let loggedOutList = false;
    let ip = "192.0.2.1";
    const saved = [];
    const site = memberFixture(best, url => {
      if (loggedOutList) {
        loggedOutList = false;
        if (ipChanges) ip = "192.0.2.2";
        return "<p>로그인 필요</p>";
      }
      const pageNo = Number(url.searchParams.get("page"));
      return logout + `<div id="sub_list"><ul>${product(73800 + pageNo, true)}</ul></div>
        <div class="pagination"><a href="${best.path}?cateIDX=ALL&page=2">끝</a></div>`;
    }, {
      getProbeIp: () => ip,
      beforeGoto(url, contextNo) {
        if (url.pathname === best.path && url.searchParams.get("page") === "2" && contextNo === 1) loggedOutList = true;
      },
    });
    const run = runCheonyuLifecycle(config("inventory"), {
      browserType: site.browserType, onCycleArchive: event => saved.push(event.cycleNo),
    });
    assert.equal((await run).summary.collectedProductCount, 2);
    assert.deepEqual(saved, [1, 2]);
    assert.equal(site.contexts.length, 2);
  }
});

test("all three best lists log in, read complete popup stock and never submit or clear a cart", async () => {
  await updateProductArchive([{ id: "73001", sourceMall: "cheonyu", nameKo: "기존 이름", originalPrice: 1200,
    inventoryObserved: true, type: "OPTION", options: [{ id: "11", barcode: "8800000000011", nameKo: "빨강", stockQuantity: 99 }] }], { source: "general" });
  for (const [key, best] of Object.entries(BEST_COLLECTIONS)) {
    const fixture = memberFixture(best);
    const result = await runCollection(config("inventory", { inventoryBest: key }), { runId: `best-${key}`, browserType: fixture.browserType });
    assert.equal(result.payload.summary.collectedProductCount, 3);
    const optionProduct = result.payload.products.find(item => item.id === "73001");
    assert.equal(optionProduct.stockQuantity, 7);
    assert.equal(optionProduct.options.find(option => option.id === "12").stockQuantity, 0);
    assert.equal(result.payload.products.find(item => item.id === "73002").stockQuantity, 5);
    assert.equal(result.payload.products.find(item => item.id === "73003").saleStatus, "SOLD_OUT");
    assert.equal(fixture.popupSubmissions, 0);
    assert.ok(!fixture.requests.some(url => /order|cart|product\/list|product\/view/.test(url.pathname)));
    assert.match(fixture.contexts[0].proxy.username, /sessionduration-60$/);
    assert.doesNotMatch(JSON.stringify(result.payload.products), /nameKo|barcode|Price/);
  }
  const saved = Object.values((await readProductArchive()).products).find(item => item.id === "73001");
  assert.equal(saved.nameKo, "기존 이름");
  assert.equal(saved.originalPrice, 1200);
  assert.equal(Object.values(saved.options).find(option => option.id === "11").barcode, "8800000000011");
});

test("incomplete popup stock is not marked sold out and does not fall back to submitting a cart", async () => {
  await updateProductArchive([{ id: "73001", sourceMall: "cheonyu", stockQuantity: 7, saleStatus: "ON_SALE",
    inventoryObserved: true }], { source: "inventory" });
  const fixture = memberFixture(BEST_COLLECTIONS.attention, bestPage(true));
  await assert.rejects(runCollection({ ...config("inventory"), inventoryPopupWaitMs: 500 },
    { runId: "incomplete-stock", browserType: fixture.browserType }), /재고를 확인하지 못했습니다/);
  assert.equal(fixture.popupSubmissions, 0);
  assert.ok(!fixture.requests.some(url => /order|cart|product\/list/.test(url.pathname)));
  const partial = JSON.parse(fs.readFileSync(path.join(root, "cheonyu", "incomplete-stock", "result.json")));
  assert.deepEqual(partial.map(product => product.id).sort(), ["73002", "73003"]);
  const checkpoint = JSON.parse(fs.readFileSync(path.join(root, "cheonyu", "incomplete-stock", "general-checkpoint.json")));
  assert.equal(checkpoint.savedThroughPage, null);
  assert.deepEqual(checkpoint.savedPages, []);
  assert.equal(checkpoint.partialPage, 1);
  assert.deepEqual(checkpoint.missingProductIds, ["73001"]);
  const saved = Object.values((await readProductArchive()).products).find(item => item.id === "73001");
  assert.equal(saved.stockQuantity, 7);
  assert.equal(saved.saleStatus, "ON_SALE");
});
