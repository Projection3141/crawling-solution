const assert = require("node:assert/strict");
const test = require("node:test");
const { EventEmitter } = require("node:events");
const { collectCcdomeProduct } = require("../src/archive-api/collect-ccdome");
const { parseCcdomeDetailHtml } = require("../src/malls/ccdome/detail");
const { imageResponse } = require("./image-response");

const id = "1000005412";
const config = { mall: "ccdome", baseUrl: "https://store.example", accountId: "fixture", accountPw: "fixture", headless: true };
const result = (productId, sold = false) => `<li><div class="item_cont ${sold ? "item_soldout" : ""}">
  <a href="/goods/goods_view.php?goodsNo=${productId}"><span class="item_name">과자</span></a></div></li>`;
const detail = (productId) => `<form id="frmView"><input name="goodsNo" value="${productId}">
  <input name="cateCd" value="021001"></form><div class="item_detail_tit"><h3>과자 상세</h3></div>
  <div class="item_detail_list"><dl><dt>판매가</dt><dd>2,400원</dd></dl></div>`;

function fixture(routes, { getImage } = {}) {
  const events = [];
  const contexts = [];
  let current;
  let content = "";
  const noControls = { locator: () => noControls, filter: () => noControls, all: async () => [] };
  const page = Object.assign(new EventEmitter(), {
    url: () => current.href, locator: () => noControls, content: async () => content,
    async goto(href) {
      current = new URL(href);
      const target = current.pathname + current.search;
      events.push(target);
      const route = routes.find(([targetUrl]) => targetUrl === decodeURIComponent(target).replaceAll("+", " "));
      assert.ok(route, "unexpected route: " + target);
      content = route[1];
      const status = typeof route[2] === "function" ? route[2]() : route[2] || 200;
      const navigation = typeof route[3] === "function" ? route[3]() : route[3];
      if (navigation) {
        current = new URL(navigation.url, config.baseUrl);
        if (navigation.message) {
          page.emit("dialog", { type: () => "alert", message: () => navigation.message, dismiss: async () => {} });
          current = new URL(byId, config.baseUrl);
        }
      }
      return { ok: () => status === 200, status: () => status };
    },
  });
  const context = { newPage: async () => page, request: { get: getImage } };
  page.context = () => context;
  const dependencies = {
    login: async () => { events.push("login"); },
    browserType: { launch: async () => ({
      newContext: async options => { contexts.push(options); return context; },
      close: async () => { events.push("close"); },
    }) },
    readDetail: async (_page, product) => parseCcdomeDetailHtml(content, product, config),
    merge: async (site, productId, observed) => {
      events.push("merge");
      return { site, id: productId, ...observed };
    },
  };
  return { events, dependencies, contexts };
}

const byId = "/goods/goods_search.php?keyword=" + id;
const byName = "/goods/goods_search.php?keyword=과자 상세";
const canonical = "/goods/goods_view.php?goodsNo=" + id;

test("exact listing ID provides availability after login without modifying a cart or inventing a count", async () => {
  const { dependencies, events } = fixture([[byId, result(id + "9") + result(id, true)]]);
  const row = await collectCcdomeProduct({ id, kind: "stock", config }, dependencies);
  assert.deepEqual(row, { site: "ccdome", id, saleStatus: "SOLD_OUT", stockStatus: "OUT_OF_STOCK" });
  assert.deepEqual(events, ["login", byId, "merge", "close"]);
});

test("과자생각 브라우저는 요청에서 대조한 등록 프록시로 접속하고 미지정 시 직접 연결한다", async () => {
  const registered = { server: "http://localhost:9001", username: "fixture-user", password: "fixture-pass" };
  for (const proxy of [undefined, registered]) {
    const { dependencies, contexts } = fixture([[byId, result(id)]]);
    await collectCcdomeProduct({ id, kind: "stock", config: { ...config, proxy } }, dependencies);
    assert.deepEqual(contexts[0].proxy, proxy);
  }
});

test("과자생각 DataImpulse 수집은 IP 확인 없이 같은 연결에서 일시 응답을 재시도한다", async () => {
  const proxy = { server: "http://gw.dataimpulse.com:823", username: "fixture", password: "fixture" };
  let visits = 0;
  const { dependencies, contexts, events } = fixture([[byId, result(id), () => (++visits === 1 ? 503 : 200)]]);
  const row = await collectCcdomeProduct({ id, kind: "stock", config: { ...config, proxy } }, dependencies);
  assert.equal(row.saleStatus, "ON_SALE");
  assert.deepEqual(events, ["login", byId, byId, "merge", "close"]);
  assert.equal(contexts.length, 1);
  assert.match(contexts[0].proxy.username, /__sessttl\.60$/);
});

test("과자생각 접근 제한과 프록시 인증 거절은 즉시 보고한다", async () => {
  for (const status of [403, 407, 429]) {
    const { dependencies, events } = fixture([[byId, "", status]]);
    await assert.rejects(collectCcdomeProduct({ id, kind: "stock", config }, dependencies), {
      statusCode: status, code: status === 407 ? "PROXY_AUTHENTICATION_REQUIRED" : "SITE_ACCESS_BLOCKED",
    });
    assert.deepEqual(events, ["login", byId, "close"]);
  }
});

test("과자생각 단건 수집은 로그인 만료 시 같은 연결에서 로그인 후 다시 확인한다", async () => {
  let first = true;
  const { events, contexts, dependencies } = fixture([[byId, result(id), 200, () => {
    if (!first) return null;
    first = false;
    return { url: "/member/login.php" };
  }]]);
  const row = await collectCcdomeProduct({ id, kind: "stock", config }, dependencies);
  assert.equal(row.saleStatus, "ON_SALE");
  assert.deepEqual(events, ["login", byId, "login", byId, "merge", "close"]);
  assert.equal(contexts.length, 1);
});

test("missing ID search falls back to exact canonical detail and verifies availability by exact result ID", async () => {
  const { dependencies, events } = fixture([[byId, result(id + "1")], [canonical, detail(id)], [byName, result(id)]]);
  const row = await collectCcdomeProduct({ id, kind: "info", config }, dependencies);
  assert.equal(row.nameKo, "과자 상세");
  assert.equal(row.categoryId, "021001");
  assert.equal(row.originalPrice, 2400);
  assert.equal(row.saleStatus, "ON_SALE");
  for (const key of ["options", "barcode", "stockQuantity"]) assert.equal(Object.hasOwn(row, key), false);
  assert.equal(events[0], "login");
  assert.equal(events.at(-1), "close");
});

test("과자생각 개별 정보 수집은 반복 404를 확인한 상세 목록만 비운다", async () => {
  const url = "https://images.example/missing.jpg";
  const html = detail(id) + `<div class="detail_explain_box"><center><img src="${url}"></center></div>`;
  for (const status of [403, 404]) {
    let requests = 0;
    const { dependencies } = fixture([[byId, result(id)], [canonical, html]], {
      getImage: async address => {
        assert.equal(address, url);
        requests++;
        return imageResponse({ status });
      },
    });
    const row = await collectCcdomeProduct({ id, kind: "info", config }, dependencies);
    if (status === 404) {
      assert.equal(requests, 2);
      assert.deepEqual(row.descriptionImageUrls, []);
      assert.deepEqual(row.verifiedImageFields, ["descriptionImageUrls"]);
    } else {
      assert.equal(requests, 1);
      assert.equal(Object.hasOwn(row, "descriptionImageUrls"), false);
    }
  }
});

test("an unrelated detail, a confirmed missing product and inconclusive inventory cannot update the archive", async () => {
  for (const [routes, statusCode] of [
    [[[byId, ""], [canonical, detail("7")]], 502],
    [[[byId, ""], [canonical, "", 404]], 404],
    [[[byId, ""], [canonical, detail(id)], [byName, result(id + "7")]], 502],
  ]) {
    const { dependencies, events } = fixture(routes);
    await assert.rejects(collectCcdomeProduct({ id, kind: "stock", config }, dependencies), { statusCode });
    assert.equal(events.includes("merge"), false);
    assert.equal(events.at(-1), "close");
  }
});

test("an exact product purchase-unavailable alert before back navigation updates only status for both actions", async () => {
  const message = "해당 상품은 현재 구매가 불가한 상품입니다.";
  for (const kind of ["stock", "info"]) {
    const { dependencies } = fixture([[byId, ""], [canonical, "", 200, { url: canonical, message }]]);
    const row = await collectCcdomeProduct({ id, kind, config }, dependencies);
    assert.deepEqual(row, { site: "ccdome", id, saleStatus: "SOLD_OUT", stockStatus: "OUT_OF_STOCK" });
  }
  for (const alert of [
    { url: canonical.replace(id, "123"), message },
    { url: "https://other.example" + canonical, message },
    { url: canonical, message: "접근 권한이 없습니다." },
  ]) {
    const { dependencies, events } = fixture([[byId, ""], [canonical, "", 200, alert]]);
    await assert.rejects(collectCcdomeProduct({ id, kind: "stock", config }, dependencies), { statusCode: 502 });
    assert.equal(events.includes("merge"), false);
  }
});
