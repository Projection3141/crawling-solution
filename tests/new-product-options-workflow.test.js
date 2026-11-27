process.env.PLAYWRIGHT_BROWSERS_PATH ||= "0";
const { test, after, mock } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "new-product-options-"));
process.env.PRODUCT_ARCHIVE_DIRECTORY = path.join(root, "archive");
after(() => fs.rmSync(root, { recursive: true, force: true }));
const { ARCHIVE_PATH, readProductArchive, updateProductArchive } = require("../src/utils/product-archive");
const { readDetailCollectionState } = require("../src/utils/detail-collection-state");
fs.mkdirSync(path.dirname(ARCHIVE_PATH), { recursive: true });
fs.writeFileSync(ARCHIVE_PATH, JSON.stringify({ cheonyu: [{ id: "97001", nameKo: "기존 상품" }], ccdome: [] }));
mock.method(require("../translate/convert"), "createConversionSnapshot", async () => null);
const { resolveRunConfig } = require("../src/config");
const { runCollection } = require("../src/crawler");
const { getRecentMonths } = require("../src/malls/cheonyu/lifecycle-collection");
const { parseAndPreparePopupOptions } = require("../src/malls/cheonyu/site");
const { parseCartHtml } = require("../src/malls/cheonyu/cart");
const { runCheonyuOptionBarcodeCollection } = require("../src/malls/cheonyu/option-barcode-collection");

const existingId = "97001";
const singleId = "97002";
const optionId = "97003";
const reviewOptionId = "97004";
const laterOptionId = "97005";
const samePageOptionId = "97006";
const ambiguousOptionId = "97007";
const allExcludedOptionId = "97008";
const disabledOptionId = "97009";
const imageBlockedOptionId = "97010";
const imageBlockedLaterId = "97011";
const disabledBatchIds = Array.from({ length: 7 }, (_, index) => String(97101 + index));
const healthyBatchIds = Array.from({ length: 23 }, (_, index) => String(97201 + index));
const healthyBatchLaterId = "97224";
const productIdOptionId = "97302";
const productIdMissingId = "97399";
const productIdBarcodeMatchId = "97303";
const explicitSingleId = "97501";
const oneOptionProductId = "97502";
const unknownSingleId = "97503";
const catalogSingleIds = Array.from({ length: 9 }, (_, index) => String(97600 + index));
const isSingleProduct = id => id === singleId || id === existingId || catalogSingleIds.includes(id);
const unmatchedName = "현장에서 변경한 옵션명";
const detailOptionName = "3 실버하트";
const popupOptionName = `${detailOptionName} (3개)`;
const cartBarcode = "0012345678901";
const starName = "5. 실버스타";
const starBarcode = "0012345678902";
const representativeBarcode = "8800000012345";
const home = '<a href="/product/news.html"><img alt="신상품 더보기"></a>';
const logout = '<a href="/member/logout.html">로그아웃</a>';

function config(account = {}) {
  return resolveRunConfig({
    mall: "cheonyu", collectionKind: "newProducts", showBrowser: false,
    cheonyuProxyServer: "http://gw.dataimpulse.com:823",
    cheonyuProxyUsername: "fixture-user", cheonyuProxyPassword: "fixture-proxy-password",
    pageSize: 3, requestDelayMs: 0, detailRequestDelayMs: 0,
    navigationTimeoutMs: 3000, outDir: root, ...account,
  }, {}, root);
}

function representativeStockInput(stock) {
  return stock == null ? "" : `<input name="inMaxStock" id="inMaxStock" type="hidden" value="${stock}">`;
}

function listProduct(id, disabled = false, representativeStock) {
  return `<li><div>
    <a class="pLink" href="/product/view.html?qIDX=${id}">상품</a>
    <div class="m_pdt_list_name">상품 ${id}</div>
    ${isSingleProduct(id) ? "" : '<div class="m_pdt_list_icon"><img src="/image_1/btn_option.gif"></div>'}
    <input name="inPcheck" id="inPcheck" type="checkbox" value="${id}" ${disabled ? "disabled" : ""}>
    ${representativeStockInput(representativeStock)}
    <input name="inPcount" id="inPcount" value="1" ${disabled ? "disabled" : ""}><button id="btn_addCart">담기</button>
  </div></li>`;
}

function detail(id, stockCase) {
  const starDetailName = [ambiguousOptionId, allExcludedOptionId].includes(id) ? detailOptionName : starName;
  const optionRows = stockCase
    ? (stockCase.detailRows ?? stockCase.rows).map(([optionId, name]) => `<tr><td><input type="checkbox" id="optionCHK" value="${optionId}" disabled></td>
      <td class="option_txt">${name}</td></tr>`).join("")
    : id === explicitSingleId
    ? '<tr><td><input type="checkbox" id="optionCHK" value="117600" disabled></td><td><label>옵션 없음</label></td></tr>'
    : id === unknownSingleId
    ? '<tr><td><input type="checkbox" id="optionCHK" value="117601" disabled></td><td class="option_txt"></td></tr>'
    : `<tr><td><input type="checkbox" id="optionCHK" value="11" disabled></td><td class="option_txt">${detailOptionName} (현 재고 3개)</td></tr>` +
      (id === oneOptionProductId ? "" : `<tr><td><input type="checkbox" id="optionCHK" value="12" disabled></td><td class="option_txt">빨강</td></tr>
      <tr><td><input type="checkbox" id="optionCHK" value="13" disabled></td><td class="option_txt">${starDetailName} (현 재고 5개)</td></tr>`);
  const options = !isSingleProduct(id) ? `<div class="option_wrap"><table id="opSelectedList"><tbody>
    ${optionRows}
    </tbody></table></div>` : "";
  return `<div id="productView"><div class="info_wrap"><div class="pdt_name"><span>상품 ${id}</span></div></div>
    <div class="pdt-top-info"><span class="info-number">${id}</span><span class="info-number">${representativeBarcode}</span></div>
    <div class="pdt_code"><div class="pdt_code_last"><strong>12,000</strong></div></div>
    ${options}<div id="tab_01"><img src="https://image1.cheonyu.com/image/product/detail.jpg"></div></div>`;
}

function popupRow(id, name, quantity) {
  return `<tr id="inOptionTR"><td class="option_txt">${name}</td><td>
    <input type="checkbox" id="optionCHKPOP" value="${id}" ${quantity ? "" : "disabled"}>
    <input id="inOPcount" value="1"><input id="inOPMaxStock" value="${quantity}">
    <input id="inOPidx" value="${id}"><input id="inOPaddPrice" value="600"><input id="inoPrice" value="4300">
  </td></tr>`;
}

function cartGroupId(id) {
  return id === optionId ? "fixture-group" : `fixture-group-${id}`;
}

function newsPage(loggedIn, prematureSubmit, { products, pagination, disabledProducts = [], directCart = false,
  popupIdentity, omitCartRuntime = false, defaultStockCases = new Map() }) {
  const list = directCart ? "" : `<div id="sub_list"><ul>${products.map(id => listProduct(id,
    loggedIn && (id === disabledOptionId || disabledProducts.includes(id)),
    loggedIn ? defaultStockCases.get(id)?.representative : undefined)).join("")}</ul></div>${pagination}`;
  if (!loggedIn) return list;
  const discardOnly = products.includes(allExcludedOptionId);
  const popups = Object.fromEntries(products.filter(id => !isSingleProduct(id) && id !== existingId).map(id => [id,
    `<div class="many_add" data-product-id="${popupIdentity || id}">
      <div class="product_info"><figure><img src="/image/product/${popupIdentity || id}.jpg"></figure></div>
      <div class="subject"><p>상품 ${id}</p></div><table id="opSelectedList"><tbody>
        <tr><td><input type="hidden" id="inIDXPOP" value="${cartGroupId(id)}"></td></tr>
        ${defaultStockCases.has(id) ? defaultStockCases.get(id).rows.map(row => popupRow(...row)).join("") :
          id === unknownSingleId ? popupRow("117601", "옵션없음", 8) :
          popupRow("11", popupOptionName, 3) + (id === oneOptionProductId ? "" :
          popupRow("12", "빨강", 0) + popupRow("13", `${starName} (5개)`, 5))}
      </tbody></table></div>`,
  ]));
  return logout + list + `${directCart ? "" : '<button class="all_add_btn" onclick="showPopup()">옵션 확인</button>'}
    <div id="popups"></div><script>
      const popups = ${JSON.stringify(popups)};
      const checkedProducts = () => [...document.querySelectorAll('input[name=inPcheck]:checked')].map(input => input.value);
      const post = form => fetch('/order/ajaxCartAddCheck.php', { method: 'POST', body: new URLSearchParams(form) });
      const submit = addStr => post({ stepCode: '6', cartCode: '', addStr });
      window.showPopup = async (products = checkedProducts()) => {
        if (${prematureSubmit}) {
          await submit('fixture-group@@11,1').catch(() => null);
        } else {
          await post({ inIDX: products.join(','), inCount: products.map(() => '1').join(',') });
        }
        document.querySelector('#popups').innerHTML = products.map(id => popups[id]).join('');
      };
      ${directCart && !omitCartRuntime ? `window.fnCheckCartIn = (addId, stepCode, cartCode, query) => {
        if (addId !== '' || stepCode !== '' || cartCode !== '') throw new Error('Unexpected cart step');
        const form = new URLSearchParams(query);
        if (form.get('inCount') !== '1' || [...form.keys()].join(',') !== 'inIDX,inCount') throw new Error('Unexpected cart request');
        return window.showPopup(form.get('inIDX').split(','));
      };` : ""}
      const hidePopup = () => { document.querySelector('#popups').innerHTML = ''; };
      window.closeCartIn = () => {
        if (${discardOnly} && document.querySelector('.many_add') && !confirm('선택한 옵션을 취소할까요?')) return;
        hidePopup();
      };
      if (${discardOnly}) window.disablePopup = hidePopup;
      window.setOption = async () => {
        const groups = [...document.querySelectorAll('.many_add')].map(popup => {
          const selected = [...popup.querySelectorAll('tr[id=inOptionTR]')].filter(row =>
            row.querySelector('input[id=optionCHKPOP]').checked);
          const data = selected.map(row => [row.querySelector('input[id=inOPidx]').value, row.querySelector('input[id=inOPcount]').value].join(','));
          return popup.querySelector('input[id=inIDXPOP]').value + '@@' + data.join('|');
        });
        await submit(groups.join('##'));
        window.closeCartIn();
      };
    </script>`;
}

function cartRow({ id, cartId, name = "", barcode, quantity, maxStock }) {
  return `<tr class="tr-nth"><td>
    <input name="cartCheck" id="cartCheck" value="${cartId}">
    <input name="inPIDX" id="inPIDX" value="${cartId}">
    <div class="product_dsc"><a class="c" href="/product/view.html?qIDX=${id}">상품 ${id}</a></div>
    <span class="dtfont-pd">상품번호 [ ${id} ] ${barcode}</span>
    <ul class="option_list">${name ? `<li>${name}</li>` : ""}</ul>
    <input name="num01" id="inPcount" value="${quantity}">
    <input name="inMaxStock" id="inMaxStock" value="${maxStock}">
    <input id="inOnePrice" value="4300">
  </td></tr>`;
}

function cartStockAdjustment(cart) {
  const affectedIds = Array.from(cart.keys()).filter(id => !id.endsWith("-star"));
  const rows = affectedIds.map(id => `<tr id="cartListOver"><td>
    <input id="inPIDXOver" value="${id}"><input id="inMaxStockOver" value="0">
    <input id="inPcountOver" value="${cart.get(id).quantity}">
  </td></tr>`).join("");
  const popup = `<div class="cart_err_pop">주문 수량이 현재 재고보다 초과되었습니다.
    <table class="poptb">${rows}</table></div>`;
  return `<div id="popContent"></div><script>
    window.GetInfoComplete = 1;
    window.isOver = 1;
    setTimeout(() => document.querySelector('#popContent').innerHTML = ${JSON.stringify(popup)}, 1750);
  </script>`;
}

function fixture({ prematureSubmit = false, reviewMismatch = false, disabledControls = false, disabledBatch = false,
  productIds = false, popupIdentity, omitCartRuntime = false, optionClassification, barcodeCatalog = false,
  beforeSubmit = () => {}, beforeDelete = () => {}, rejectCartRead = () => false, defaultStockCases = new Map() } = {}) {
  const [currentMonth] = getRecentMonths();
  const pagination = `<div class="pagination"><a href="?cateIDX=ALL&amp;searchDate=${currentMonth}&amp;page=3">3</a></div>`;
  const pages = optionClassification ? new Map([
    ["1", { products: [optionClassification === "single" ? explicitSingleId :
      optionClassification === "unknown" ? unknownSingleId : oneOptionProductId], pagination: "" }],
  ]) : disabledBatch ? new Map([
    ["1", { products: [...disabledBatchIds, ...healthyBatchIds], disabledProducts: disabledBatchIds,
      pagination: `<div class="pagination"><a href="?cateIDX=ALL&amp;searchDate=${currentMonth}&amp;page=2">2</a></div>` }],
    ["2", { products: [healthyBatchLaterId], pagination: "" }],
  ]) : disabledControls ? new Map([
    ["1", { products: [disabledOptionId, imageBlockedOptionId],
      pagination: `<div class="pagination"><a href="?cateIDX=ALL&amp;searchDate=${currentMonth}&amp;page=2">2</a></div>` }],
    ["2", { products: [imageBlockedLaterId], pagination: "" }],
  ]) : reviewMismatch ? new Map([
    ["1", { products: [reviewOptionId, samePageOptionId, ambiguousOptionId], pagination }],
    ["2", { products: [laterOptionId], pagination: "" }],
    ["3", { products: [allExcludedOptionId], pagination: "" }],
  ]) : new Map([
    ["1", { products: [existingId, singleId, optionId], pagination: "" }],
  ]);
  if (barcodeCatalog) {
    pages.get("1").products = [singleId, optionId, samePageOptionId];
    for (const [index, id] of catalogSingleIds.entries()) pages.set(String(index + 2), { products: [id], pagination: "" });
    pages.set("11", { products: [laterOptionId], pagination: "" });
  }
  if (defaultStockCases.size) pages.set("1", { products: [...defaultStockCases.keys()], pagination: "", defaultStockCases });
  const directCartProductId = defaultStockCases.keys().next().value ?? productIdOptionId;
  const contexts = [], requests = [], submits = [], deletes = [], unexpected = [], dialogs = [], launches = [], accountIds = [];
  const cart = new Map([["cart-existing", {
    id: "97999", cartId: "cart-existing", barcode: "8800000097999", quantity: 3, maxStock: 40,
  }]]);
  const browserType = { async launch(options) {
    launches.push(options);
    const browser = await chromium.launch({ ...options, headless: true });
    return { close: () => browser.close(), async newContext(options) {
      const index = contexts.push(options) - 1;
      const context = await browser.newContext({ ...options, proxy: undefined });
      context.on("dialog", dialog => { dialogs.push(dialog.message()); });
      let loggedIn = false;
      let selectedProducts = [];
      context.request.get = async url => {
        if (!barcodeCatalog) assert.equal(index, 1);
        assert.equal(url, "https://api.ipify.org?format=json");
        return { ok: () => true, json: async () => ({ ip: "192.0.2.1" }), dispose: async () => {} };
      };
      context.request.post = async (url, { form }) => {
        if (!barcodeCatalog) assert.equal(index, 1);
        assert.equal(loggedIn, true);
        assert.equal(new URL(url).pathname, "/order/ajaxCart.php");
        assert.equal(form.mode, "delete");
        beforeDelete(form.qIDX);
        for (const id of form.qIDX.split(",")) {
          deletes.push(id);
          cart.delete(id);
        }
        return { ok: () => true, status: () => 200, text: async () => "ok" };
      };
      await context.route("**/*", async route => {
        const request = route.request();
        const url = new URL(request.url());
        requests.push({ index, pathname: url.pathname, id: url.searchParams.get("qIDX"),
          searchId: url.searchParams.get("s1"), searchKind: url.searchParams.get("searchKind"),
          sourceMarker: url.searchParams.get("sourceMarker"), loggedIn,
          ...(barcodeCatalog && { page: url.searchParams.get("page") }) });
        let body;
        if (/\.(png|jpg|gif)$/.test(url.pathname)) return route.fulfill({ body: "", contentType: "image/jpeg" });
        if (url.pathname === "/") {
          body = productIds
            ? (loggedIn ? newsPage(true, prematureSubmit, { products: [directCartProductId], pagination: "",
              directCart: true, popupIdentity, omitCartRuntime, defaultStockCases }) : "") +
              '<form id="searchForm" onsubmit="event.preventDefault(); location.href=\'/product/list.html?s1=\'+this.s1.value+\'&searchKind=barcode\'"><input id="s1" name="s1"><input id="searchKind" name="searchKind" type="hidden" value="barcode"></form>'
            : loggedIn ? logout + home : home;
        }
        else if (url.pathname === "/product/list.html" && barcodeCatalog) {
          assert.equal(url.searchParams.get("cateIDX"), "-1");
          assert.equal(loggedIn, true);
          body = '<span id="ProductCount">33</span>' + newsPage(loggedIn, false, pages.get(url.searchParams.get("page")));
        }
        else if (url.pathname === "/product/list.html" && productIds) {
          assert.equal(index, 0);
          const searchId = url.searchParams.get("s1");
          assert.ok([existingId, productIdMissingId, directCartProductId].includes(searchId));
          assert.equal(url.searchParams.get("searchKind"), "barcode");
          body = searchId === productIdMissingId
            ? '<span id="ProductCount">0</span><div id="sub_list">검색 결과가 없습니다.</div>'
            : `<span id="ProductCount">3</span><div id="sub_list"><ul>
              <li><a class="pLink" href="/product/view.html?qIDX=${productIdBarcodeMatchId}&amp;s1=${searchId}&amp;searchKind=barcode">바코드 880${searchId}1234 부분 일치 상품</a></li>
              <li>${representativeStockInput(defaultStockCases.get(searchId)?.representative)}
                <a class="pLink" href="/product/view.html?qIDX=${searchId}&amp;s1=${searchId}&amp;searchKind=barcode&amp;sourceMarker=from-list-${searchId}">상품 ${searchId}</a></li>
              <li><a class="pLink" href="/product/view.html?qIDX=97304&amp;s1=${searchId}&amp;searchKind=barcode">바코드 990${searchId}5678 부분 일치 상품</a></li>
              </ul></div>`;
        }
        else if (url.pathname === "/product/news.html") {
          assert.equal(url.searchParams.get("cateIDX"), "ALL");
          body = url.searchParams.get("searchDate") === currentMonth
            ? newsPage(loggedIn, prematureSubmit, pages.get(url.searchParams.get("page")))
            : '<div id="sub_list">등록된 상품이 없습니다.</div>';
        } else if (url.pathname === "/product/view.html") {
          assert.equal(index, 0);
          assert.equal(loggedIn, false);
          if (productIds) {
            const productId = url.searchParams.get("qIDX");
            assert.ok([existingId, directCartProductId].includes(productId), "only the exact qIDX link is followed");
            assert.equal(url.searchParams.get("s1"), productId, "the original list link search query is preserved");
            assert.equal(url.searchParams.get("searchKind"), "barcode");
            assert.equal(url.searchParams.get("sourceMarker"), `from-list-${productId}`);
          }
          const id = url.searchParams.get("qIDX");
          body = detail(id, defaultStockCases.get(id));
        } else if (url.pathname === "/member/login.html") {
          if (!barcodeCatalog) assert.equal(index, 1);
          body = '<form method="post" action="/member/loginResult.html"><input name="inMID"><input name="inMPW" type="password"><button type="submit">로그인</button></form>';
        } else if (url.pathname === "/member/loginResult.html") {
          if (!barcodeCatalog) assert.equal(index, 1);
          assert.equal(request.method(), "POST");
          const accountId = new URLSearchParams(request.postData()).get("inMID");
          if (!barcodeCatalog) assert.equal(accountId, "fixture-member");
          accountIds.push(accountId);
          loggedIn = true;
          body = logout;
        } else if (url.pathname === "/order/cart.html") {
          if (!barcodeCatalog) assert.equal(index, 1);
          assert.equal(loggedIn, true);
          if (rejectCartRead(cart)) return route.fulfill({ status: 403, body: "fixture: cart read interrupted" });
          body = logout + `<table id="cartTable">${Array.from(cart.values(), cartRow).join("")}</table>` + cartStockAdjustment(cart);
        } else if (url.pathname === "/order/ajaxCartAddCheck.php") {
          if (!barcodeCatalog) assert.equal(index, 1);
          assert.equal(loggedIn, true);
          assert.equal(request.method(), "POST");
          const form = Object.fromEntries(new URLSearchParams(request.postData()));
          if (form.stepCode === "6") {
            beforeSubmit();
            if (defaultStockCases.size) {
              submits.push({ optionData: form.addStr });
              return route.fulfill({ body: "ok" });
            }
            const addStr = selectedProducts.map(id => `${cartGroupId(id)}@@${id === ambiguousOptionId ? "" :
              id === oneOptionProductId ? "11,1" : id === unknownSingleId ? "117601,1" : "11,1|13,1"}`).join("##");
            assert.deepEqual(form, { stepCode: "6", cartCode: "", addStr });
            submits.push({ products: selectedProducts, optionData: form.addStr });
            for (const id of selectedProducts.filter(id => id !== ambiguousOptionId)) {
              const cartId = id === optionId ? "cart-added" : `cart-${id}`;
              cart.set(cartId, { id, cartId, name: detailOptionName,
                barcode: cartBarcode, quantity: 1, maxStock: 3 });
              if (id === oneOptionProductId) continue;
              const starId = `${cartId}-star`;
              cart.set(starId, { id, cartId: starId, name: id === reviewOptionId ? unmatchedName : starName,
                barcode: starBarcode, quantity: 1, maxStock: 2 });
            }
          } else {
            selectedProducts = form.inIDX.split(",");
            assert.ok(selectedProducts.every(id => [optionId, reviewOptionId, samePageOptionId, laterOptionId,
              ambiguousOptionId, allExcludedOptionId, imageBlockedOptionId, imageBlockedLaterId,
              ...healthyBatchIds, healthyBatchLaterId, productIdOptionId, oneOptionProductId, unknownSingleId].includes(id) ||
              defaultStockCases.has(id)));
            assert.equal(form.inCount, selectedProducts.map(() => "1").join(","));
          }
          body = "ok";
        } else {
          unexpected.push(url.pathname);
          return route.fulfill({ status: 404, body: "Unexpected request" });
        }
        return route.fulfill({ body, contentType: "text/html; charset=utf-8" });
      });
      return context;
    } };
  } };
  return { browserType, contexts, requests, submits, deletes, cart, unexpected, dialogs, launches, accountIds };
}

function assertOptionProduct(product, productId = optionId) {
  assert.equal(product.id, productId);
  assert.equal(product.type, "OPTION");
  assert.equal(product.barcode, representativeBarcode);
  assert.equal(product.originalPrice, 12000);
  assert.equal(product.wholesalePrice, null);
  assert.deepEqual(product.options.map(({ id, nameKo, barcode, stockQuantity, status }) =>
    ({ id, nameKo, barcode, stockQuantity, status })), [
    { id: "11", nameKo: popupOptionName, barcode: cartBarcode, stockQuantity: 0, status: "SOLD_OUT" },
    { id: "12", nameKo: "빨강", barcode: null, stockQuantity: 0, status: "SOLD_OUT" },
    { id: "13", nameKo: `${starName} (5개)`, barcode: starBarcode, stockQuantity: 2, status: "ON_SALE" },
  ]);
}

test("catalog barcodes checkpoint ten pages before cleanup and resume with only archived products", async t => {
  const checkpointPath = path.join(root, "catalog-barcode-checkpoint.json");
  const originalArchive = fs.readFileSync(ARCHIVE_PATH);
  t.after(() => fs.writeFileSync(ARCHIVE_PATH, originalArchive));
  const archive = () => JSON.parse(fs.readFileSync(ARCHIVE_PATH, "utf8"));
  const fixtureArchive = archive();
  fixtureArchive.cheonyu.push(
    { id: optionId, nameKo: "기존 옵션 상품", barcode: representativeBarcode, type: "OPTION",
      options: [{ id: "11", nameKo: "기존 옵션명", stockQuantity: 54 }] },
    { id: laterOptionId, nameKo: "다음 구간 상품", type: "OPTION", options: [] }
  );
  fs.writeFileSync(ARCHIVE_PATH, JSON.stringify(fixtureArchive));
  let stopFirstCleanup = true;
  let stopSecondRead = true;
  const savedPages = [];
  const scenario = fixture({ barcodeCatalog: true,
    rejectCartRead: cart => stopSecondRead && cart.has(`cart-${laterOptionId}`),
    beforeSubmit() {
    const journals = Object.values(JSON.parse(fs.readFileSync(checkpointPath, "utf8")).carts);
    assert.equal(journals.length, 1);
    assert.ok(journals[0].pending.length > 0);
    assert.equal(journals[0].archiveSaved, undefined);
  }, beforeDelete(ids) {
    const archived = archive().cheonyu.find(product => product.id === (ids.includes("cart-added") ? optionId : laterOptionId));
    assert.equal(archived.options.find(option => option.id === "11").barcode, cartBarcode);
    if (stopFirstCleanup) {
      throw Object.assign(new Error("fixture: interrupted before cleanup"), { code: "SITE_ACCESS_BLOCKED" });
    }
  } });
  const primary = { accountId: "fixture-primary", accountPw: "fixture-primary-password" };
  const fallback = { accountId: "fixture-backup", accountPw: "fixture-backup-password" };
  const catalogConfig = { ...config(), proxyProvider: "other", proxy: { server: "http://fixture-proxy.invalid:8080" } };
  let launches = 0;
  const browserType = { launch(options) {
    if (++launches <= 2) throw new Error("fixture: browser launch failed");
    return scenario.browserType.launch(options);
  } };
  const onProgress = progress => {
    if (progress.stage === "saved") savedPages.push(progress.savedThroughPage);
  };
  await assert.rejects(runCheonyuOptionBarcodeCollection({ ...catalogConfig, accounts: [primary, fallback] },
    { browserType, checkpointPath, onProgress }), /interrupted before cleanup/);
  assert.equal(launches, 3);
  assert.deepEqual(scenario.accountIds, [fallback.accountId]);
  assert.deepEqual(savedPages, [10]);
  assert.equal(scenario.requests.some(request => request.page === "11"), false);
  assert.equal(scenario.cart.size, 5);
  assert.equal(JSON.parse(fs.readFileSync(checkpointPath, "utf8")).savedThroughPage, 10);
  const first = archive().cheonyu.find(product => product.id === optionId);
  assert.equal(first.barcode, representativeBarcode);
  assert.deepEqual(first.options.map(({ id, nameKo, barcode, stockQuantity }) => [id, nameKo, barcode, stockQuantity]), [
    ["11", "기존 옵션명", cartBarcode, 54], ["13", `${starName} (5개)`, starBarcode, null],
  ]);
  assert.equal(archive().cheonyu.some(product => product.id === samePageOptionId), false);

  stopFirstCleanup = false;
  await assert.rejects(runCheonyuOptionBarcodeCollection({ ...catalogConfig, accounts: [fallback] },
    { browserType, checkpointPath, onProgress }), /403|접근 제한/);
  const interrupted = JSON.parse(fs.readFileSync(checkpointPath, "utf8"));
  assert.equal(interrupted.savedThroughPage, 10);
  assert.ok(Object.values(interrupted.carts).some(cart => !cart.archiveSaved && cart.pending.length === 2));
  assert.deepEqual(savedPages, [10]);

  stopSecondRead = false;
  const result = await runCheonyuOptionBarcodeCollection({ ...catalogConfig, accounts: [fallback] },
    { browserType, checkpointPath, onProgress });
  assert.deepEqual(savedPages, [10, 11]);
  assert.deepEqual(scenario.submits.map(submit => submit.products), [[optionId, samePageOptionId], [laterOptionId], [laterOptionId]]);
  assert.deepEqual([...scenario.cart.keys()], ["cart-existing"]);
  assert.equal(scenario.cart.get("cart-existing").quantity, 3);
  assert.equal(scenario.requests.some(request => request.pathname === "/product/view.html"), false);
  assert.equal(fs.existsSync(checkpointPath), false);
  assert.equal(result.savedThroughPage, 11);
  assert.equal(result.optionBarcodeCount, 6);
  assert.equal(result.newOptionCount, 3);
  assert.equal(result.updatedOptionCount, 1);
  assert.equal(result.missingProductCount, 1);
  assert.equal(result.cleanupPending, false);
});

test("new options match all three labels and save the latest cart stock when a shortage popup opens", async () => {
  const guest = fixture();
  const pending = await runCollection(config(), { runId: "option-pending", browserType: guest.browserType });
  assert.deepEqual(pending.payload.products.map(product => product.id), [singleId]);
  assert.equal(pending.payload.summary.optionPendingCount, 1);
  assert.equal(guest.contexts.length, 1);
  assert.deepEqual(guest.unexpected, []);
  assert.ok(!guest.requests.some(request => /member|order/.test(request.pathname)));
  const pendingArchive = await readProductArchive();
  assert.ok(!pendingArchive.products[`cheonyu:${optionId}`]);
  const pendingState = await readDetailCollectionState();
  assert.equal(pendingState.products[`cheonyu:${optionId}`].detailStatus, "failed");

  const memberConfig = config({ accountId: "fixture-member", accountPw: "fixture-password" });
  const premature = fixture({ prematureSubmit: true });
  await assert.rejects(runCollection(memberConfig, {
    runId: "option-premature-submit", browserType: premature.browserType,
  }), /확인하지 않은 장바구니 담기 요청을 차단했습니다/);
  assert.deepEqual(premature.submits, []);
  assert.deepEqual(premature.deletes, []);
  assert.deepEqual(Array.from(premature.cart.keys()), ["cart-existing"]);
  assert.ok(!(await readProductArchive()).products[`cheonyu:${optionId}`]);

  const authenticated = fixture();
  let checkpointResult;
  const result = await runCollection(memberConfig, {
    runId: "option-enriched", browserType: authenticated.browserType,
    onProgress(progress) {
      if (progress.stage === "detail-page-saved" && progress.savedCheckpoint.savedThroughPage === 1) {
        checkpointResult = JSON.parse(fs.readFileSync(progress.savedCheckpoint.files.detailResult, "utf8"));
      }
    },
  });
  assert.equal(authenticated.contexts.length, 2);
  const [guestContext, cartContext] = authenticated.contexts;
  assert.equal(new URL(guestContext.proxy.server).port, "823");
  assert.match(new URL(cartContext.proxy.server).port, /^1\d{4}$|^20000$/);
  assert.match(cartContext.proxy.username, /sessttl\.60/);
  assert.deepEqual(authenticated.unexpected, []);
  assert.deepEqual(authenticated.requests.filter(request => request.pathname === "/product/view.html")
    .map(({ id, index, loggedIn }) => ({ id, index, loggedIn })), [{ id: optionId, index: 0, loggedIn: false }]);
  assert.equal(authenticated.requests.filter(request => request.pathname === "/member/loginResult.html").length, 1);
  assert.ok(authenticated.requests.filter(request => request.index === 0)
    .every(request => !request.loggedIn && !/member|order/.test(request.pathname)));
  assert.deepEqual(authenticated.submits, [{ products: [optionId], optionData: "fixture-group@@11,1|13,1" }]);
  assert.deepEqual(authenticated.deletes, ["cart-added", "cart-added-star"]);
  assert.deepEqual(Array.from(authenticated.cart.keys()), ["cart-existing"]);
  assert.equal(authenticated.cart.get("cart-existing").quantity, 3);

  assert.equal(result.payload.summary.optionPendingCount, 0);
  assert.equal(result.payload.summary.optionBarcodeCount, 2);
  assertOptionProduct(result.payload.products[0]);
  assertOptionProduct(checkpointResult[0]);
  const archived = (await readProductArchive()).products[`cheonyu:${optionId}`];
  assertOptionProduct({ ...archived, options: Object.values(archived.options) });
  const checkpointRows = JSON.parse(fs.readFileSync(
    path.join(root, "cheonyu", "option-enriched", "detail-pages", "page-000001.json"), "utf8",
  )).inventoryItems;
  assert.equal(checkpointRows.find(row => row.optionId === "11").barcode, cartBarcode);
  assert.ok(checkpointRows.every(row => !Object.hasOwn(row, "onePrice") && !Object.hasOwn(row, "addPrice")));
  assert.match(fs.readFileSync(result.files.inventory, "utf8"), new RegExp(cartBarcode));
});

test("defer ambiguous and mismatched option labels and finish collecting the rest of the batch and the next page", async () => {
  const scenario = fixture({ reviewMismatch: true });
  const result = await runCollection(config({ accountId: "fixture-member", accountPw: "fixture-password" }), {
    runId: "option-review", browserType: scenario.browserType,
  });
  assert.deepEqual(scenario.unexpected, []);
  assert.deepEqual(scenario.dialogs, []);
  assert.deepEqual(scenario.submits.map(({ products }) => products), [[reviewOptionId, samePageOptionId, ambiguousOptionId], [laterOptionId]]);
  assert.ok(scenario.submits[0].optionData.split("##").includes(`${cartGroupId(ambiguousOptionId)}@@`));
  assert.deepEqual(scenario.deletes, [`cart-${samePageOptionId}`, `cart-${samePageOptionId}-star`,
    `cart-${laterOptionId}`, `cart-${laterOptionId}-star`]);
  assert.deepEqual(Array.from(scenario.cart.keys()), ["cart-existing", `cart-${reviewOptionId}`, `cart-${reviewOptionId}-star`]);
  assert.equal(scenario.cart.get("cart-existing").quantity, 3);
  assert.equal(scenario.cart.get(`cart-${reviewOptionId}`).quantity, 1);
  assert.equal(scenario.cart.get(`cart-${reviewOptionId}-star`).quantity, 1);

  const { products, summary } = result.payload;
  assert.deepEqual(products.map(product => product.id), [samePageOptionId, laterOptionId]);
  assertOptionProduct(products[0], samePageOptionId);
  assertOptionProduct(products[1], laterOptionId);
  assert.equal(summary.optionPendingCount, 3);
  assert.equal(summary.optionReviewCount, 3);
  const reviewById = new Map(summary.optionReviewItems.map(item => [item.productId, item]));
  const cartReview = reviewById.get(reviewOptionId);
  assert.equal(cartReview.sourcePage, 1);
  assert.equal(cartReview.cartRowsRemain, true);
  const mismatch = cartReview.reasons.find(reason => reason.code === "CART_OPTION_LABEL_MISMATCH");
  assert.equal(mismatch.cartOption, unmatchedName);
  assert.equal(mismatch.cartBarcode, starBarcode);
  const ambiguous = reviewById.get(ambiguousOptionId);
  assert.equal(ambiguous.sourcePage, 1);
  assert.equal(ambiguous.cartRowsRemain, false);
  assert.ok(ambiguous.reasons.some(reason => reason.code === "AMBIGUOUS_OPTION_LABEL" && reason.optionId === "13"));
  const allExcluded = reviewById.get(allExcludedOptionId);
  assert.equal(allExcluded.sourcePage, 3);
  assert.equal(allExcluded.cartRowsRemain, false);
  assert.ok(allExcluded.reasons.some(reason => reason.code === "AMBIGUOUS_OPTION_LABEL"));
  assert.equal(path.basename(result.files.optionReview), "option-review.json");
  assert.deepEqual(JSON.parse(fs.readFileSync(result.files.optionReview, "utf8")), summary.optionReviewItems);

  const archive = await readProductArchive();
  assert.ok(!archive.products[`cheonyu:${reviewOptionId}`]);
  assert.ok(!archive.products[`cheonyu:${ambiguousOptionId}`]);
  assert.ok(!archive.products[`cheonyu:${allExcludedOptionId}`]);
  for (const id of [samePageOptionId, laterOptionId]) {
    const archived = archive.products[`cheonyu:${id}`];
    assertOptionProduct({ ...archived, options: Object.values(archived.options) }, id);
  }
});

test("image-blocked collection defers disabled list controls and saves healthy options and the next page without another login", async () => {
  const scenario = fixture({ disabledControls: true });
  const memberConfig = config({ accountId: "fixture-member", accountPw: "fixture-password",
    showBrowser: true, blockImages: true });
  const savedPages = [];
  const result = await runCollection(memberConfig, {
    runId: "option-disabled-images", browserType: scenario.browserType,
    onProgress(progress) {
      if (progress.stage === "detail-page-saved") savedPages.push(progress.savedCheckpoint.savedThroughPage);
    },
  });

  assert.equal(scenario.launches.length, 1);
  assert.equal(scenario.launches[0].headless, false, "the app uses the visible browser setting");
  assert.ok(scenario.launches[0].args.includes("--blink-settings=imagesEnabled=false"));
  assert.equal(scenario.contexts.length, 2, "the guest browser and one sticky option session are reused");
  assert.equal(scenario.requests.filter(request => request.pathname === "/member/loginResult.html").length, 1);
  assert.deepEqual(scenario.unexpected, []);
  assert.deepEqual(scenario.submits.map(({ products }) => products), [[imageBlockedOptionId], [imageBlockedLaterId]]);
  assert.ok(!scenario.submits.some(submit => submit.products.includes(disabledOptionId)));
  assert.deepEqual(scenario.deletes, [`cart-${imageBlockedOptionId}`, `cart-${imageBlockedOptionId}-star`,
    `cart-${imageBlockedLaterId}`, `cart-${imageBlockedLaterId}-star`]);
  assert.deepEqual(Array.from(scenario.cart.keys()), ["cart-existing"]);
  assert.equal(scenario.cart.get("cart-existing").quantity, 3);

  const { products, summary } = result.payload;
  assert.deepEqual(products.map(product => product.id), [imageBlockedOptionId, imageBlockedLaterId]);
  assertOptionProduct(products[0], imageBlockedOptionId);
  assertOptionProduct(products[1], imageBlockedLaterId);
  assert.deepEqual(savedPages, [1, 2, 3], "both product pages and the previous month's empty scope are checkpointed");
  assert.equal(summary.optionPendingCount, 1);
  assert.equal(summary.optionReviewCount, 1);
  const review = summary.optionReviewItems.find(item => item.productId === disabledOptionId);
  assert.equal(review.sourcePage, 1);
  assert.equal(review.cartRowsRemain, false);
  assert.ok(review.reasons.some(reason => reason.code === "LIST_CONTROLS_DISABLED"));
  const storedReview = JSON.parse(fs.readFileSync(result.files.optionReview, "utf8"));
  assert.deepEqual(storedReview, summary.optionReviewItems);
  const archive = await readProductArchive();
  assert.ok(!archive.products[`cheonyu:${disabledOptionId}`]);
  for (const id of [imageBlockedOptionId, imageBlockedLaterId]) {
    const archived = archive.products[`cheonyu:${id}`];
    assertOptionProduct({ ...archived, options: Object.values(archived.options) }, id);
  }
  const state = await readDetailCollectionState();
  assert.equal(state.products[`cheonyu:${disabledOptionId}`].detailStatus, "failed");
});

test("seven disabled products in a batch of thirty leave all healthy options collectible without another login", async () => {
  const scenario = fixture({ disabledBatch: true });
  const savedPages = [];
  const result = await runCollection(config({ accountId: "fixture-member", accountPw: "fixture-password",
    showBrowser: true, blockImages: true, pageSize: 100 }), {
    runId: "option-seven-disabled", browserType: scenario.browserType,
    onProgress(progress) {
      if (progress.stage === "detail-page-saved") savedPages.push(progress.savedCheckpoint.savedThroughPage);
    },
  });

  assert.equal(scenario.launches.length, 1);
  assert.equal(scenario.launches[0].headless, false);
  assert.ok(scenario.launches[0].args.includes("--blink-settings=imagesEnabled=false"));
  assert.equal(scenario.contexts.length, 2, "the guest browser and one sticky option session are reused");
  assert.equal(scenario.requests.filter(request => request.pathname === "/member/loginResult.html").length, 1);
  assert.deepEqual(scenario.unexpected, []);
  assert.deepEqual(scenario.dialogs, []);
  assert.deepEqual(scenario.submits.map(({ products }) => products), [healthyBatchIds, [healthyBatchLaterId]]);
  const healthyIds = [...healthyBatchIds, healthyBatchLaterId];
  assert.deepEqual(scenario.deletes, healthyIds.flatMap(id => [`cart-${id}`, `cart-${id}-star`]));
  assert.deepEqual(Array.from(scenario.cart.keys()), ["cart-existing"]);
  assert.equal(scenario.cart.get("cart-existing").quantity, 3);

  const { products, summary } = result.payload;
  assert.deepEqual(products.map(product => product.id), healthyIds);
  for (const product of products) assertOptionProduct(product, product.id);
  assert.equal(summary.optionBarcodeCount, healthyIds.length * 2);
  assert.equal(summary.optionPendingCount, disabledBatchIds.length);
  assert.equal(summary.optionReviewCount, disabledBatchIds.length);
  assert.deepEqual(summary.optionReviewItems.map(item => item.productId).sort(), disabledBatchIds);
  for (const review of summary.optionReviewItems) {
    assert.equal(review.sourcePage, 1);
    assert.equal(review.cartRowsRemain, false);
    assert.ok(review.reasons.some(reason => reason.code === "LIST_CONTROLS_DISABLED"));
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(result.files.optionReview, "utf8")), summary.optionReviewItems);
  assert.deepEqual(savedPages, [1, 2, 3], "the next product page and the previous month's empty scope finish");
  const firstPage = JSON.parse(fs.readFileSync(
    path.join(root, "cheonyu", "option-seven-disabled", "detail-pages", "page-000001.json"), "utf8",
  ));
  assert.deepEqual([...new Set(firstPage.inventoryItems.map(row => row.productId))].sort(), healthyBatchIds);
  const archive = await readProductArchive();
  const state = await readDetailCollectionState();
  for (const id of disabledBatchIds) {
    assert.ok(!archive.products[`cheonyu:${id}`]);
    assert.equal(state.products[`cheonyu:${id}`].detailStatus, "failed");
  }
  for (const id of healthyIds) {
    const archived = archive.products[`cheonyu:${id}`];
    assertOptionProduct({ ...archived, options: Object.values(archived.options) }, id);
  }
});

test("product IDs search exact list links, retry missing IDs and reuse option barcode and stock cleanup", async () => {
  const scenario = fixture({ productIds: true });
  const savedPages = [];
  const progressEvents = [];
  const result = await runCollection(config({ accountId: "fixture-member", accountPw: "fixture-password",
    newProductScope: "productIds", newProductIds: `${existingId}, ${productIdMissingId}, ${productIdOptionId}`,
    showBrowser: true, blockImages: true }), {
    runId: "option-product-ids", browserType: scenario.browserType,
    onProgress(progress) {
      progressEvents.push({ stage: progress.stage, message: progress.message });
      if (progress.stage === "detail-page-saved") savedPages.push(progress.savedCheckpoint.savedThroughPage);
    },
  });

  assert.deepEqual(scenario.unexpected, []);
  assert.deepEqual(scenario.dialogs, []);
  assert.equal(scenario.contexts.length, 2);
  assert.equal(scenario.requests.filter(request => request.pathname === "/member/loginResult.html").length, 1);
  assert.ok(!scenario.requests.some(request => request.pathname === "/product/news.html"));
  assert.deepEqual(scenario.requests.filter(request => request.pathname === "/product/list.html")
    .map(request => [request.searchId, request.searchKind]), [
    [existingId, "barcode"], [productIdMissingId, "barcode"],
    [productIdMissingId, "barcode"], [productIdOptionId, "barcode"],
  ]);
  assert.ok(scenario.requests.some(request => request.pathname === "/product/view.html" && request.id === existingId));
  assert.ok(scenario.requests.filter(request => request.pathname === "/product/view.html")
    .every(request => request.index === 0 && !request.loggedIn && request.searchId === request.id &&
      request.searchKind === "barcode" && request.sourceMarker === `from-list-${request.id}`));
  const missingMessageIndex = progressEvents.findIndex(progress => progress.stage === "search-missing");
  assert.ok(missingMessageIndex >= 0);
  assert.equal(progressEvents[missingMessageIndex].message, `${productIdMissingId}로 검색한 상품이 없습니다`);
  assert.ok(progressEvents.findIndex((progress, index) => index > missingMessageIndex && progress.stage === "collecting" &&
    progress.message?.includes(`상품번호 ${productIdOptionId} 검색`)) > missingMessageIndex);
  assert.deepEqual(scenario.submits, [{ products: [productIdOptionId],
    optionData: `${cartGroupId(productIdOptionId)}@@11,1|13,1` }]);
  assert.deepEqual(scenario.deletes, [`cart-${productIdOptionId}`, `cart-${productIdOptionId}-star`]);
  assert.deepEqual(Array.from(scenario.cart.keys()), ["cart-existing"]);
  assert.equal(scenario.cart.get("cart-existing").quantity, 3);
  assert.deepEqual(savedPages, [1, 2, 3]);

  const { products, summary } = result.payload;
  assert.deepEqual(products.map(product => product.id), [existingId, productIdOptionId]);
  assert.equal(products[0].nameKo, `상품 ${existingId}`, "the existing archive entry is refreshed from its detail page");
  assertOptionProduct(products[1], productIdOptionId);
  assert.equal(summary.newProductScope, "productIds");
  assert.deepEqual(summary.pageRange.requestedProductIds, [existingId, productIdMissingId, productIdOptionId]);
  assert.deepEqual(summary.notFoundProductIds, [productIdMissingId]);
  assert.equal(summary.optionPendingCount, 0);
  assert.equal(summary.optionBarcodeCount, 2);
  const archive = await readProductArchive();
  assert.equal(archive.products[`cheonyu:${existingId}`].nameKo, `상품 ${existingId}`);
  assert.ok(!archive.products[`cheonyu:${productIdMissingId}`]);
  const archived = archive.products[`cheonyu:${productIdOptionId}`];
  assertOptionProduct({ ...archived, options: Object.values(archived.options) }, productIdOptionId);
});

test("popup option classification preserves submission IDs and rejects unnamed or mixed default rows", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const blocks = [
      { productId: "97601", rows: popupRow("117600", "옵션없음", 8)
        .replace('<td class="option_txt">옵션없음</td>', '<td><label><span>옵션 없음</span></label></td>') },
      { productId: "97602", rows: popupRow("0011", "파랑", 3) },
      { productId: "97603", rows: popupRow("12", "", 3) },
      { productId: "97604", rows: popupRow("117600", "옵션없음", 8) + popupRow("13", "빨강", 3) },
      { productId: "97605", rows: popupRow("14", "옵션없음 디자인", 3) },
    ];
    await page.setContent(blocks.map(({ productId, rows }) => `<div class="many_add">
      <a href="https://www.cheonyu.com/product/view.html?qIDX=${productId}">상품 ${productId}</a>
      <table id="opSelectedList"><tbody><tr><td><input id="inIDXPOP" value="group-${productId}"></td></tr>
        ${rows}</tbody></table></div>`).join(""));
    const rows = await parseAndPreparePopupOptions(page, 1, { ...config(), cartQty: 1, optionCartQty: 1 },
      blocks.map(({ productId }) => ({ productId })), true);
    const byId = id => rows.filter(row => row.productId === id);
    const [single] = byId("97601");
    assert.equal(single.optionKind, "single");
    assert.equal(single.optionClassificationReason, "EXPLICIT_NO_OPTION");
    assert.equal(single.hasOption, false);
    assert.equal(single.optionId, "0");
    assert.equal(single.rawOptionId, "117600");
    assert.equal(single.submitOptionId, "117600");
    assert.equal(single.optionText, "");
    assert.equal(single.selectedForCart, true);
    const [one] = byId("97602");
    assert.equal(one.optionKind, "option");
    assert.equal(one.hasOption, true);
    assert.equal(one.optionId, "0011");
    assert.equal(one.submitOptionId, "0011");
    assert.equal(byId("97605")[0].optionKind, "option", "a partial match in an actual option name is preserved");
    for (const id of ["97603", "97604"]) {
      assert.ok(byId(id).every(row => row.optionKind === "unknown" && row.hasOption === null && !row.selectedForCart));
    }
    assert.equal(byId("97603")[0].optionClassificationReason, "UNNAMED_OPTION_ROW");
    assert.equal(byId("97604")[0].optionClassificationReason, "MIXED_DEFAULT_AND_OPTION");
    assert.equal(await page.locator('.many_add:nth-child(3) input#optionCHKPOP:checked, .many_add:nth-child(4) input#optionCHKPOP:checked').count(), 0);
  } finally {
    await browser.close();
  }
});

test("cart default labels normalize to single while an empty option row stays unknown", () => {
  const samples = [
    cartRow({ id: "97701", cartId: "default", name: "옵션 없음", barcode: cartBarcode, quantity: 1, maxStock: 8 }),
    cartRow({ id: "97702", cartId: "empty", barcode: cartBarcode, quantity: 1, maxStock: 8 })
      .replace('<ul class="option_list"></ul>', '<ul class="option_list"><li></li></ul>'),
    cartRow({ id: "97703", cartId: "absent", barcode: cartBarcode, quantity: 1, maxStock: 8 }),
    cartRow({ id: "97704", cartId: "actual", name: "옵션없음 디자인", barcode: cartBarcode, quantity: 1, maxStock: 8 }),
    cartRow({ id: "97705", cartId: "mixed", name: "옵션없음", barcode: cartBarcode, quantity: 1, maxStock: 8 })
      .replace('</li></ul>', '</li><li>빨강</li></ul>'),
  ];
  const rows = parseCartHtml(`<table id="cartTable">${samples.join("")}</table>`, config());
  assert.deepEqual(rows.map(({ optionKind, hasOption, optionId }) => ({ optionKind, hasOption, optionId })), [
    { optionKind: "single", hasOption: false, optionId: "0" },
    { optionKind: "unknown", hasOption: null, optionId: "0" },
    { optionKind: "single", hasOption: false, optionId: "0" },
    { optionKind: "option", hasOption: true, optionId: "0" },
    { optionKind: "unknown", hasOption: null, optionId: "0" },
  ]);
  assert.equal(rows[0].optionText, "");
  assert.equal(rows[0].rawOptionText, "옵션 없음");
  assert.equal(rows[1].optionClassificationReason, "UNNAMED_OPTION_ROW");
  assert.equal(rows[4].optionClassificationReason, "MIXED_DEFAULT_AND_OPTION");
});

test("an explicit default detail row with an internal ID and option badge saves as SINGLE without logging in", async () => {
  const scenario = fixture({ optionClassification: "single" });
  const result = await runCollection(config({ accountId: "fixture-member", accountPw: "fixture-password" }), {
    runId: "option-explicit-single", browserType: scenario.browserType,
  });
  assert.deepEqual(scenario.unexpected, []);
  assert.equal(scenario.contexts.length, 1);
  assert.ok(!scenario.requests.some(request => /member|order/.test(request.pathname)));
  assert.deepEqual(scenario.submits, []);
  const [product] = result.payload.products;
  assert.equal(product.id, explicitSingleId);
  assert.equal(product.type, "SINGLE");
  assert.equal(product.barcode, representativeBarcode);
  assert.deepEqual(product.options, []);
  assert.equal(result.payload.summary.optionTargetCount, 0);
  assert.equal(result.payload.summary.optionPendingCount, 0);
  const archived = (await readProductArchive()).products[`cheonyu:${explicitSingleId}`];
  assert.equal(archived.type, "SINGLE");
  assert.equal(Object.keys(archived.options || {}).length, 0);
});

test("one actual option still logs in and collects its barcode and latest stock", async () => {
  const scenario = fixture({ optionClassification: "option" });
  const result = await runCollection(config({ accountId: "fixture-member", accountPw: "fixture-password" }), {
    runId: "option-one-actual", browserType: scenario.browserType,
  });
  assert.deepEqual(scenario.unexpected, []);
  assert.equal(scenario.contexts.length, 2);
  assert.equal(scenario.requests.filter(request => request.pathname === "/member/loginResult.html").length, 1);
  assert.deepEqual(scenario.submits, [{ products: [oneOptionProductId], optionData: `${cartGroupId(oneOptionProductId)}@@11,1` }]);
  assert.deepEqual(scenario.deletes, [`cart-${oneOptionProductId}`]);
  assert.deepEqual(Array.from(scenario.cart.keys()), ["cart-existing"]);
  assert.equal(scenario.cart.get("cart-existing").quantity, 3);
  const [product] = result.payload.products;
  assert.equal(product.id, oneOptionProductId);
  assert.equal(product.type, "OPTION");
  assert.equal(product.options.length, 1);
  assert.equal(product.options[0].id, "11");
  assert.equal(product.options[0].barcode, cartBarcode);
  assert.equal(product.options[0].stockQuantity, 0);
  assert.equal(result.payload.summary.optionBarcodeCount, 1);
});

test("unknown detail options are confirmed by a default popup row without submitting cart writes", async () => {
  const scenario = fixture({ optionClassification: "unknown" });
  const result = await runCollection(config({ accountId: "fixture-member", accountPw: "fixture-password" }), {
    runId: "option-unknown-single", browserType: scenario.browserType,
  });
  assert.deepEqual(scenario.unexpected, []);
  assert.equal(scenario.requests.filter(request => request.pathname === "/member/loginResult.html").length, 1);
  assert.deepEqual(scenario.submits, []);
  assert.deepEqual(scenario.deletes, []);
  assert.deepEqual(Array.from(scenario.cart.keys()), ["cart-existing"]);
  assert.equal(scenario.cart.get("cart-existing").quantity, 3);
  const [product] = result.payload.products;
  assert.equal(product.id, unknownSingleId);
  assert.equal(product.type, "SINGLE");
  assert.equal(product.barcode, representativeBarcode);
  assert.deepEqual(product.options, []);
  assert.equal(result.payload.summary.optionPendingCount, 0);
  const archived = (await readProductArchive()).products[`cheonyu:${unknownSingleId}`];
  assert.equal(archived.type, "SINGLE");
  assert.equal(Object.keys(archived.options || {}).length, 0);
});

test("new products register stock-matched unnamed and default rows as single in page and final results", async () => {
  const defaultStockCases = new Map([
    ["97801", { representative: 8, rows: [["31", "", 8]] }],
    ["97802", { representative: 4, rows: [["41", "옵션 없음 (4개)", 4]] }],
    ["97803", { representative: 0, rows: [["51", "", 0]] }],
    ["97804", { representative: 5, rows: [["61", "", 5], ["62", "옵션없음 (5개)", 5]] }],
    ["97805", { representative: 3, rows: [["71", "", 1], ["72", "옵션없음 (2개)", 2]] }],
    ["97806", { rows: [["81", "", 8]] }],
    ["97807", { representative: 6, rows: [["91", "", 6], ["92", "빨강", 6]] }],
    ["97809", { representative: 6, rows: [["102", "옵션없음", 5]], detailRows: [["102", ""]] }],
  ]);
  const expectedSingles = ["97801", "97802", "97803", "97804"];
  const scenario = fixture({ defaultStockCases });
  let checkpointProducts;
  const result = await runCollection(config({ accountId: "fixture-member", accountPw: "fixture-password", pageSize: 12 }), {
    runId: "option-matched-default-stock", browserType: scenario.browserType,
    onProgress(progress) {
      if (progress.stage === "detail-page-saved" && progress.savedCheckpoint.savedThroughPage === 1) {
        checkpointProducts = JSON.parse(fs.readFileSync(progress.savedCheckpoint.files.detailResult, "utf8"));
      }
    },
  });

  assert.deepEqual(scenario.unexpected, []);
  assert.deepEqual(scenario.submits, []);
  assert.deepEqual(scenario.deletes, []);
  assert.equal(result.payload.summary.optionPendingCount, 4);
  assert.deepEqual(result.payload.products.map(product => product.id), expectedSingles);
  assert.deepEqual(checkpointProducts.map(product => product.id), expectedSingles);
  const archive = await readProductArchive();
  for (const id of expectedSingles) {
    const archived = archive.products[`cheonyu:${id}`];
    for (const product of [result.payload.products.find(product => product.id === id),
      checkpointProducts.find(product => product.id === id), archived]) {
      assert.equal(product.type, "SINGLE");
      assert.equal(product.sku, `CHEONYU-${id}`);
      assert.equal(product.barcode, representativeBarcode);
      assert.equal(product.stockQuantity, defaultStockCases.get(id).representative);
      assert.deepEqual(Object.values(product.options), []);
    }
  }
  for (const id of ["97805", "97806", "97807", "97809"]) assert.ok(!archive.products[`cheonyu:${id}`]);
});

test("new products by ID use the exact card stock to replace a previously archived default option", async () => {
  const id = "97808";
  const defaultStockCases = new Map([[id, { representative: 11, rows: [["101", "", 11]] }]]);
  const scenario = fixture({ productIds: true, defaultStockCases });
  await updateProductArchive([{
    id, sourceMall: "cheonyu", type: "OPTION", stockQuantity: 13,
    options: [{ id: "101", nameKo: "옵션없음 (13개)", stockQuantity: 13 }],
  }], { source: "general" });
  assert.equal((await readProductArchive()).products[`cheonyu:${id}`].type, "OPTION");

  const result = await runCollection(config({
    accountId: "fixture-member", accountPw: "fixture-password", newProductScope: "productIds", newProductIds: id,
  }), { runId: "option-matched-default-stock-id", browserType: scenario.browserType });

  assert.deepEqual(scenario.unexpected, []);
  assert.deepEqual(scenario.submits, []);
  assert.deepEqual(scenario.deletes, []);
  assert.equal(result.payload.summary.optionPendingCount, 0);
  const [product] = result.payload.products;
  assert.equal(product.id, id);
  assert.equal(product.type, "SINGLE");
  assert.equal(product.stockQuantity, 11);
  assert.equal(product.barcode, representativeBarcode);
  assert.deepEqual(product.options, []);
  const archived = (await readProductArchive()).products[`cheonyu:${id}`];
  assert.equal(archived.type, "SINGLE");
  assert.equal(archived.stockQuantity, 11);
  assert.deepEqual(Object.values(archived.options), []);
});
