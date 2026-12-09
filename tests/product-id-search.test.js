process.env.PLAYWRIGHT_BROWSERS_PATH ||= "0";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("rebrowser-playwright");
const { searchCheonyuProductById } = require("../src/malls/cheonyu/product-id-search");

const config = { mall: "cheonyu", category: "ALL", baseUrl: "https://www.cheonyu.com", navigationTimeoutMs: 1500 };
function home(target) {
  return `<form id="searchForm" onsubmit="event.preventDefault(); location.href=${JSON.stringify(target)
    .replaceAll('"', '&quot;')}.replace('{id}', encodeURIComponent(this.elements.s1.value)) + '&amp;searchKind=' + this.elements.searchKind.value">
    <input id="s1" name="s1"><input type="hidden" id="searchKind" name="searchKind" value="productName">
    <button>검색</button></form>`;
}
function detail(id, { name = `상품 ${id}`, displayedId = id, option = false, soldOut = false } = {}) {
  return `<div id="productView"><div class="info_wrap"><div class="pdt_name"><span>${name}</span></div></div>
    <div class="pdt-top-info"><span class="info-number">${displayedId}</span><span class="info-number">8801234567890</span></div>
    ${option ? '<table id="opSelectedList"><tr><td><input id="optionCHK" value="11"></td><td class="option_txt">선택 1</td></tr></table>' : ""}
    ${soldOut ? '<div class="soldout_bg">품절</div>' : ""}</div>`;
}

function listing(products) {
  return `<div id="sub_list"><span id="ProductCount">${products.length}</span><ul>${products.map(({ id, href, soldOut, optionBadge }) =>
    `<li>${soldOut ? '<div class="soldout_bg">품절</div>' : ""}${optionBadge ? '<div class="m_pdt_list_icon"><img src="/img/btn_option.gif"></div>' : ""}<a class="pLink" onclick="window.name='clicked:${id}'"
      href="${href.replaceAll('&', '&amp;')}">상품 ${id}</a></li>`).join("")}</ul></div>`;
}

async function fixture(t, { searchResult, productDetail, listPage, target = "/product/view.html?qIDX={id}" } = {}) {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ proxy: { server: "http://127.0.0.1:9" } });
  const requests = [];
  let listRequests = 0;
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    requests.push(url.toString());
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html; charset=utf-8", body: home(target) });
    if (searchResult) return searchResult(route, url.searchParams.get("qIDX"));
    if (url.pathname === "/product/view.html") {
      const id = url.searchParams.get("qIDX");
      return route.fulfill({ contentType: "text/html; charset=utf-8", body: productDetail ? productDetail(id) : detail(id, { option: id === "97382" }) });
    }
    if (url.pathname === "/product/list.html") {
      listRequests++;
      return route.fulfill({ contentType: "text/html; charset=utf-8", body: listPage ? listPage(url, listRequests) :
        '<span id="ProductCount">0</span><div id="sub_list">검색 결과가 없습니다.</div>' });
    }
    if (url.pathname === "/member/login.html") return route.fulfill({ contentType: "text/html; charset=utf-8",
      body: '<form><input name="id"><input type="password"></form>' });
    return route.fulfill({ status: 500, body: "Unexpected fixture URL" });
  });
  const page = await context.newPage();
  return { page, context, requests };
}

test("product ID searches submit the site's form in order and reuse the supplied proxied page", async t => {
  const f = await fixture(t);
  const first = await searchCheonyuProductById(f.page, "93213", config);
  const second = await searchCheonyuProductById(f.page, "97382", config);
  assert.deepEqual([first.productId, second.productId], ["93213", "97382"]);
  assert.deepEqual([first.productName, second.productName], ["상품 93213", "상품 97382"]);
  assert.equal(first.hasOptionHint, false);
  assert.equal(second.hasOptionHint, true);
  assert.equal(first.sourceMall, "cheonyu");
  assert.equal(first.categoryCode, "ALL");
  assert.equal(first.isSoldOut, false);
  assert.equal(f.page.context(), f.context);
  assert.deepEqual(f.context.pages(), [f.page]);
  assert.deepEqual(f.requests.filter(url => new URL(url).pathname === "/product/view.html")
    .map(url => new URL(url).searchParams.get("qIDX")), ["93213", "97382"]);
  assert.equal(f.requests.filter(url => new URL(url).pathname === "/").length, 2);
});

test("two explicit empty results retry the same search once before reporting not found", async t => {
  const f = await fixture(t, { target: "/product/list.html?s1={id}" });
  const progress = [];
  await assert.rejects(searchCheonyuProductById(f.page, "99999", config, undefined,
    { onProgress: event => progress.push(event) }),
    error => error.code === "CHEONYU_PRODUCT_SEARCH_NOT_FOUND" && error.message === "99999로 검색한 상품이 없습니다");
  assert.equal(f.requests.filter(url => new URL(url).pathname === "/product/list.html").length, 2);
  assert.deepEqual(f.requests.filter(url => new URL(url).pathname === "/product/list.html")
    .map(url => new URL(url).searchParams.get("s1")), ["99999", "99999"]);
  assert.equal(progress.filter(event => event.stage === "search-retry").length, 1);
});

test("barcode search clicks only the exact product ID and preserves the result link's search parameters", async t => {
  const href = "/product/view.html?qIDX=93213&s1=93213&searchKind=barcode";
  const f = await fixture(t, { target: "/product/list.html?s1={id}", listPage: () => listing([
    { id: "12345", href: "/product/view.html?qIDX=12345&s1=93213&searchKind=barcode" },
    { id: "93213", href },
  ]) });
  const product = await searchCheonyuProductById(f.page, "93213", config);
  assert.equal(product.productId, "93213");
  const searches = f.requests.filter(url => new URL(url).pathname === "/product/list.html");
  assert.equal(searches.length, 1);
  assert.equal(new URL(searches[0]).searchParams.get("searchKind"), "barcode");
  const details = f.requests.filter(url => new URL(url).pathname === "/product/view.html");
  assert.deepEqual(details.map(url => new URL(url).searchParams.get("qIDX")), ["93213"]);
  assert.equal(product.productUrl, new URL(href, config.baseUrl).toString());
  assert.equal(await f.page.evaluate(() => window.name), "clicked:93213");
});

test("the exact search card preserves its option signal when the public detail omits options", async t => {
  const f = await fixture(t, {
    target: "/product/list.html?s1={id}",
    listPage: url => {
      const id = url.searchParams.get("s1");
      return listing([{ id, href: `/product/view.html?qIDX=${id}`, optionBadge: true }]);
    },
    productDetail: id => detail(id, { option: id === "97382" }).replace("선택 1", "옵션없음"),
  });
  const options = { includeDetail: true, loadDetailImages: false };
  const unconfirmed = await searchCheonyuProductById(f.page, "93213", config, undefined, options);
  assert.equal(unconfirmed.hasOptionHint, true);
  assert.equal(unconfirmed.detail.detailOptionKind, "unknown");
  assert.equal(unconfirmed.detail.detailOptionReason, "OPTION_SIGNALS_WITHOUT_ROWS");

  const single = await searchCheonyuProductById(f.page, "97382", config, undefined, options);
  assert.equal(single.detail.detailOptionKind, "single");
  assert.equal(single.detail.detailOptionReason, "EXPLICIT_NO_OPTION");
});

test("an exact sold-out product behind a different barcode result remains selectable", async t => {
  const f = await fixture(t, { target: "/product/list.html?s1={id}", listPage: () => listing([
    { id: "12345", href: "/product/view.html?qIDX=12345&s1=93213&searchKind=barcode" },
    { id: "93213", href: "/product/view.html?qIDX=93213&s1=93213&searchKind=barcode", soldOut: true },
  ]) });
  const product = await searchCheonyuProductById(f.page, "93213", config);
  assert.equal(product.productId, "93213");
  assert.equal(product.isSoldOut, true);
  assert.deepEqual(f.requests.filter(url => new URL(url).pathname === "/product/view.html")
    .map(url => new URL(url).searchParams.get("qIDX")), ["93213"]);
});

test("an empty initial result is searched again and the exact product can succeed on the second attempt", async t => {
  const f = await fixture(t, { target: "/product/list.html?s1={id}", listPage: (_url, attempt) => attempt === 1
    ? '<span id="ProductCount">0</span><div id="sub_list">검색 결과가 없습니다.</div>'
    : listing([{ id: "93213", href: "/product/view.html?qIDX=93213&s1=93213&searchKind=barcode" }]) });
  const progress = [];
  const product = await searchCheonyuProductById(f.page, "93213", config, undefined,
    { onProgress: event => progress.push(event) });
  assert.equal(product.productId, "93213");
  assert.equal(f.requests.filter(url => new URL(url).pathname === "/product/list.html").length, 2);
  assert.equal(progress.filter(event => event.stage === "search-retry").length, 1);
});

test("barcode matches belonging to other product IDs are never clicked and become not found after one retry", async t => {
  const f = await fixture(t, { target: "/product/list.html?s1={id}", listPage: () => listing([
    { id: "12345", href: "/product/view.html?qIDX=12345&s1=93213&searchKind=barcode" },
    { id: "45678", href: "/product/view.html?qIDX=45678&s1=93213&searchKind=barcode" },
  ]) });
  await assert.rejects(searchCheonyuProductById(f.page, "93213", config),
    error => error.code === "CHEONYU_PRODUCT_SEARCH_NOT_FOUND" && error.message === "93213로 검색한 상품이 없습니다");
  assert.equal(f.requests.filter(url => new URL(url).pathname === "/product/list.html").length, 2);
  assert.equal(f.requests.filter(url => new URL(url).pathname === "/product/view.html").length, 0);
});

test("an unrecognized search page structure is not treated as a missing product", async t => {
  const f = await fixture(t, { target: "/product/list.html?s1={id}", listPage: () => '<div id="sub_list"></div>' });
  await assert.rejects(searchCheonyuProductById(f.page, "93213", config),
    error => error.code !== "CHEONYU_PRODUCT_SEARCH_NOT_FOUND");
  assert.equal(f.requests.filter(url => new URL(url).pathname === "/product/list.html").length, 1);
});

test("search destination and visible product identity must match the requested ID", async t => {
  for (const options of [
    { target: "/product/view.html?qIDX=55555" },
    { productDetail: id => detail(id, { displayedId: "55555" }) },
    { productDetail: id => detail(id, { name: "" }) },
  ]) {
    const f = await fixture(t, options);
    await assert.rejects(searchCheonyuProductById(f.page, "93213", config),
      error => error.code === "CHEONYU_PRODUCT_SEARCH_MISMATCH");
  }
});

test("search preserves HTTP access-denial and connection errors for account recovery", async t => {
  const blocked = await fixture(t, { searchResult: route => route.fulfill({ status: 403, body: "denied" }) });
  await assert.rejects(searchCheonyuProductById(blocked.page, "93213", config),
    error => error.statusCode === 403 && error.code !== "CHEONYU_PRODUCT_SEARCH_NOT_FOUND");
  const disconnected = await fixture(t, { searchResult: route => route.abort("connectionfailed") });
  await assert.rejects(searchCheonyuProductById(disconnected.page, "93213", config),
    error => /net::ERR_CONNECTION_FAILED/.test(error.message) && error.code !== "CHEONYU_PRODUCT_SEARCH_NOT_FOUND");
  const authentication = await fixture(t, { target: "/member/login.html?s1={id}" });
  await assert.rejects(searchCheonyuProductById(authentication.page, "93213", config),
    error => error.code === "CHEONYU_LOGIN_REQUIRED");
});

test("search accepts the same site's www redirect and rejects an external redirect", async t => {
  const same = await fixture(t, { target: "https://cheonyu.com/product/view.html?qIDX={id}" });
  assert.equal((await searchCheonyuProductById(same.page, "93213", config)).productId, "93213");
  const external = await fixture(t, { target: "https://other.invalid/product/view.html?qIDX={id}" });
  await assert.rejects(searchCheonyuProductById(external.page, "93213", config),
    error => error.code === "CHEONYU_PRODUCT_SEARCH_REDIRECT");
});

test("cancelling a search rejects promptly without creating a replacement page or context", async t => {
  let arrived;
  const requested = new Promise(resolve => { arrived = resolve; });
  let complete;
  const pending = new Promise(resolve => { complete = resolve; });
  const f = await fixture(t, { searchResult: async route => {
    arrived();
    await pending;
    await route.fulfill({ status: 200, body: "cancelled fixture" }).catch(() => {});
  } });
  const controller = new AbortController();
  const run = searchCheonyuProductById(f.page, "93213", config, controller.signal);
  await requested;
  controller.abort();
  try {
    await assert.rejects(run, error => error.name === "AbortError");
    assert.equal(f.page.context(), f.context);
    assert.deepEqual(f.context.pages(), [f.page]);
  } finally { complete(); }
});
