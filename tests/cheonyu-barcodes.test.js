const assert = require("node:assert/strict");
const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { after, test } = require("node:test");
const archiveDirectory = mkdtempSync(path.join(os.tmpdir(), "cheonyu-option-stock-"));
process.env.PRODUCT_ARCHIVE_DIRECTORY = archiveDirectory;
after(() => rmSync(archiveDirectory, { recursive: true, force: true }));
const { getCheonyuCartFallbackProductIds, parseListHtml } = require("../src/malls/cheonyu/site");
const {
  createCheonyuPopupInventoryItems,
  mergeCheonyuDetailInventoryItems,
  mergeCheonyuOptionBarcodes,
  probeCheonyuCartStock,
} = require("../src/malls/cheonyu/cart-stock");
const { parseCartHtml } = require("../src/malls/cheonyu/cart");
const { parseDetailHtml } = require("../src/malls/cheonyu/detail");
const { createBackendProducts } = require("../src/utils/backend-product");
const { ARCHIVE_PATH, updateProductArchive } = require("../src/utils/product-archive");
mkdirSync(path.dirname(ARCHIVE_PATH), { recursive: true });
writeFileSync(ARCHIVE_PATH, JSON.stringify({ cheonyu: [], ccdome: [] }));

const config = {
  mall: "cheonyu",
  baseUrl: "https://www.cheonyu.com",
  collectionMode: "detail",
  category: "-1",
  lowStockThreshold: 10,
  navigationTimeoutMs: 1000,
  cartCoverageReadAttempts: 1,
};

function product(productId, productName = "테스트 상품") {
  return {
    sourceMall: "cheonyu",
    productId,
    productName,
    productUrl: `${config.baseUrl}/product/view.html?qIDX=${productId}`,
  };
}

function popupRow(productId, optionId, optionText, maxStock) {
  return {
    productId,
    optionId,
    submitOptionId: optionId,
    optionText,
    productName: "테스트 상품",
    hasOption: optionId !== "0",
    complete: true,
    productMatchMode: "dom-id",
    maxStock,
    stockStatus: maxStock > 0 ? "IN_STOCK" : "OUT_OF_STOCK",
    selectable: maxStock > 0,
    selectedForCart: maxStock > 0,
    requestedQty: maxStock > 0 ? 1 : 0,
  };
}

function detailHtml(productId, barcode) {
  return `<div id="productView">
    <div class="info_wrap"><div class="pdt_name"><span>테스트 상품</span></div></div>
    <div class="pdt-top-info">
      <span class="info-number">${productId}</span><span class="info-number">${barcode}</span>
    </div>
    <div class="pdt_code"><div class="pdt_code_last"><strong>1,000</strong></div></div>
  </div>`;
}

function cartRowHtml(productId, optionText, barcode, maxStock = 20) {
  return `<tr class="tr-nth"><td>
    <input name="cartCheck" id="cartCheck" value="cart-${productId}-${optionText}">
    <input name="inPIDX" id="inPIDX" value="${productId}">
    <div class="product_dsc"><a class="c" href="/product/view.html?qIDX=${productId}">테스트 상품</a></div>
    <span class="dtfont-pd">상품번호 [ ${productId} ] ${barcode}</span>
    <ul class="option_list">${optionText ? `<li>${optionText}</li>` : ""}</ul>
    <input name="num01" id="inPcount" value="1">
    <input name="inMaxStock" id="inMaxStock" value="${maxStock}">
    <input id="inOnePrice" value="500">
  </td></tr>`;
}

test("비로그인 옵션의 ID와 이름을 읽되 disabled는 품절로 해석하지 않는다", () => {
  const guest = { ...config, anonymousCollection: true };
  const [candidate] = parseListHtml(`<ul><li>
    <a class="pLink" href="/product/view.html?qIDX=12345">상품</a>
    <div class="m_pdt_list_icon"><img src="/image_1/btn_option.gif"></div>
  </li></ul>`, 1, guest);
  assert.equal(candidate.hasOptionHint, true);
  assert.equal(candidate.isSoldOut, false);
  assert.equal(candidate.saleStatus, null);
  const optionsHtml = `<div class="option_wrap"><table id="opSelectedList"><tbody>
    <tr><td><input type="checkbox" id="optionCHK" value="119570" disabled></td><td class="option_txt">블루</td></tr>
    <tr><td><input type="checkbox" id="optionCHK" value="119571" disabled></td><td class="option_txt">핑크</td></tr>
    <tr><td><input type="checkbox" id="optionCHK" value="119570" disabled></td><td class="option_txt">중복</td></tr>
    <tr><td><input type="checkbox" id="optionCHKAdd" value="9211" disabled></td><td class="option_txt">추가 상품</td></tr>
  </tbody></table></div>`;
  const detail = parseDetailHtml(detailHtml("12345", "8800000012345").replace(
    '<div class="pdt-top-info">', optionsHtml + '<div class="pdt-top-info">',
  ), candidate, guest);
  const options = JSON.parse(detail.detailOptions);
  assert.deepEqual(options.map(({ optionId, optionName }) => ({ optionId, optionName })), [
    { optionId: "119570", optionName: "블루" }, { optionId: "119571", optionName: "핑크" },
  ]);
  assert.ok(options.every(option => option.disabled && !Object.hasOwn(option, "isSoldOut")));
});

test("신상품 상세 저장은 수량이 확인된 옵션 재고만 반영한다", async () => {
  const product = {
    id: "91737", sourceMall: "cheonyu", inventoryObserved: true,
    type: "OPTION", stockQuantity: 19, stockStatus: "IN_STOCK", saleStatus: "ON_SALE",
    options: [
      { id: "11", nameKo: "블루", stockQuantity: 19, status: "ON_SALE" },
      { id: "12", nameKo: "핑크", stockQuantity: 0, status: "SOLD_OUT" },
    ],
  };
  await updateProductArchive([product], { source: "general" });
  const detail = {
    ...product,
    stockQuantity: 0,
    options: [
      { id: "11", nameKo: "블루", barcode: "0012345678901", stockQuantity: 0, status: "SOLD_OUT" },
      { id: "12", nameKo: "핑크", stockQuantity: null, status: "ON_SALE" },
    ],
  };
  const normal = (await updateProductArchive([detail], { source: "detail" })).currentProducts[0];
  assert.equal(normal.options[0].barcode, "0012345678901");
  assert.equal(normal.options[0].stockQuantity, 19);
  const optIn = { source: "detail", includeDetailOptionStock: true };
  const unverified = (await updateProductArchive([{ ...detail, inventoryObserved: false }], optIn)).currentProducts[0];
  assert.equal(unverified.options[0].stockQuantity, 19);
  const verified = (await updateProductArchive([detail], optIn)).currentProducts[0];
  assert.equal(verified.type, "OPTION");
  assert.equal(verified.stockQuantity, 19);
  assert.deepEqual(verified.options.map(({ stockQuantity, status }) => ({ stockQuantity, status })), [
    { stockQuantity: 0, status: "SOLD_OUT" }, { stockQuantity: 0, status: "SOLD_OUT" },
  ]);
});

test("일반 수집은 팝업 재고가 완전한 옵션·SINGLE을 장바구니에 추가하지 않는다", () => {
  const products = [product("12345"), product("12346"), product("12347")];
  const ids = getCheonyuCartFallbackProductIds({
    collectionMode: "general",
    selectableProducts: products,
    popupOptionRows: [
      popupRow("12345", "11", "빨강", 20),
      popupRow("12346", "0", "", 20),
      { ...popupRow("12347", "12", "파랑", 20), complete: false },
    ],
    completePopupProductIds: ["12345", "12346"],
  });
  assert.deepEqual(ids, ["12347"]);
});

test("상세 수집은 팝업에서 재고를 확인하지 못한 상품만 장바구니 대상으로 포함한다", () => {
  const ids = getCheonyuCartFallbackProductIds({
    collectionMode: "detail",
    selectableProducts: [product("12345"), product("12346"), product("12347")],
    popupOptionRows: [
      popupRow("12345", "11", "빨강", 20),
      popupRow("12345", "12", "파랑", 20),
      popupRow("12346", "0", "", 20),
      { ...popupRow("12347", "13", "검정", 20), complete: false },
      popupRow("12348", "14", "품절", 0),
    ],
    completePopupProductIds: ["12345", "12346", "12348"],
  });
  assert.deepEqual(ids, ["12347"]);
});

test("상세 수집은 재고를 유지하고 상세 정보 팝업에서 확인한 옵션별 바코드를 저장한다", async () => {
  const representativeBarcode = "8800000012345";
  const products = [{ ...product("12345"), barcode: representativeBarcode }];
  const popupOptionRows = [
    popupRow("12345", "11", "빨강", 20),
    popupRow("12345", "12", "파랑", 30),
    popupRow("12345", "13", "검정", 0),
  ];
  const popupItems = createCheonyuPopupInventoryItems({
    products, popupOptionRows, directProductIds: ["12345"], config,
  });
  // 장바구니 순서는 팝업과 달라도 옵션명으로 정확한 ID를 찾아야 한다.
  const html = `<table id="cartTable">
    ${cartRowHtml("12345", "파랑", "8800000000012", 30)}
    ${cartRowHtml("12345", "빨강", "0012345678901", 20)}
  </table>`;
  const visitedUrls = [];
  const page = {
    goto: async (url) => { visitedUrls.push(url); return { ok: () => true }; },
    waitForSelector: async () => {},
    content: async () => html,
  };
  const cartResult = await probeCheonyuCartStock(page, {}, config, products, { popupOptionRows });
  assert.deepEqual(visitedUrls, [`${config.baseUrl}/order/cart.html`]);
  assert.equal(cartResult.coverage.optionCoverageComplete, true);
  const stockItems = mergeCheonyuDetailInventoryItems(popupItems, cartResult.inventoryItems);
  assert.equal(stockItems.length, 3);
  assert.equal(stockItems.find(row => row.optionId === "11").barcode, "0012345678901");
  assert.equal(popupItems[0].barcode, representativeBarcode);
  const detail = parseDetailHtml(detailHtml("12345", representativeBarcode), products[0], config);
  detail.detailOptionBarcodes = [
    { optionId: "13", optionName: "검정", barcode: "8800000000013" },
    { optionId: "11", optionName: "빨강", barcode: "0000000000011" },
    { optionId: "14", optionName: "초록", barcode: "8800000000014" },
  ];
  const inventoryItems = mergeCheonyuOptionBarcodes(stockItems, [detail]);
  const [result] = await createBackendProducts({
    collectionMode: "detail", products, inventoryItems, detailItems: [detail],
  });
  assert.equal(result.type, "OPTION");
  assert.equal(result.barcode, representativeBarcode);
  const options = new Map(result.options.map((option) => [option.id, option]));
  assert.equal(options.size, 4);
  assert.equal(options.get("11").barcode, "0000000000011");
  assert.equal(options.get("12").barcode, null);
  assert.equal(options.get("13").barcode, "8800000000013");
  assert.equal(options.get("13").stockQuantity, 0);
  assert.equal(options.get("14").barcode, "8800000000014");
  assert.equal(options.get("14").stockQuantity, null);
  assert.equal(result.stockQuantity, 50);
});

test("SINGLE 대표 바코드는 상세페이지에서만 가져오고 옵션 배열을 만들지 않는다", async () => {
  const single = product("12346");
  const popupItems = createCheonyuPopupInventoryItems({
    products: [single],
    popupOptionRows: [popupRow("12346", "0", "", 20)],
    directProductIds: ["12346"], config,
  });
  const [result] = await createBackendProducts({
    collectionMode: "detail", products: [single], inventoryItems: popupItems,
    detailItems: [parseDetailHtml(detailHtml("12346", "8800000012346"), single, config)],
  });
  assert.equal(result.type, "SINGLE");
  assert.equal(result.barcode, "8800000012346");
  assert.deepEqual(result.options, []);

  const [withoutDetailBarcode] = await createBackendProducts({
    collectionMode: "detail", products: [single],
    inventoryItems: [{ ...popupItems[0], barcode: "8800000000099" }],
    detailItems: [parseDetailHtml(detailHtml("12346", ""), single, config)],
  });
  assert.equal(withoutDetailBarcode.barcode, null);
});

test("정상 상세에서 단일 상품을 재확인하면 잘못 저장된 옵션만 정리하고 기존 재고를 보존한다", async () => {
  for (const [id, reason] of [["93264", "EXPLICIT_NO_OPTION"], ["93265", "NO_OPTION_SIGNALS"]]) {
    await updateProductArchive([{
      id, sourceMall: "cheonyu", type: "OPTION", inventoryObserved: true,
      stockQuantity: 67, stockStatus: "IN_STOCK", saleStatus: "ON_SALE",
      options: [{ id: "117600", nameKo: "", stockQuantity: 67, status: "ON_SALE" }],
    }], { source: "general" });
    const single = { ...product(id), hasOptionHint: true };
    const detail = { ...parseDetailHtml(detailHtml(id, "8800000093264"), single, config),
      detailOptionKind: "single", detailOptionReason: reason };
    const [incoming] = await createBackendProducts({
      collectionMode: "detail", products: [single], detailItems: [detail],
    });
    assert.equal(incoming.optionTypeObserved, true);
    assert.equal(incoming.inventoryObserved, false);
    assert.equal(incoming.stockQuantity, null);
    const { currentProducts: [updated] } = await updateProductArchive([incoming], {
      source: "detail", includeDetailOptionStock: true,
    });
    assert.equal(updated.type, "SINGLE");
    assert.deepEqual(updated.options, []);
    assert.equal(updated.sku, `CHEONYU-${id}`);
    assert.equal(updated.barcode, "8800000093264");
    assert.equal(updated.stockQuantity, 67);
    assert.equal(updated.stockStatus, "IN_STOCK");
    assert.equal(updated.saleStatus, "ON_SALE");
    assert.equal(Object.hasOwn(updated, "optionTypeObserved"), false);
  }
  assert.equal(readFileSync(ARCHIVE_PATH, "utf8").includes("optionTypeObserved"), false);
});

test("불명확하거나 실패한 상세와 임의의 빈 옵션은 기존 실제 옵션을 지우지 않는다", async () => {
  const cases = [
    { detailOptionKind: "unknown", detailOptionReason: "OPTION_SIGNALS_UNRESOLVED" },
    { detailOptionKind: undefined, detailOptionReason: undefined },
    { detailOptionKind: "single", detailOptionReason: "UNRECOGNIZED_REASON" },
    { detailOptionKind: "single", detailOptionReason: "EXPLICIT_NO_OPTION", detailError: "상세 확인 실패" },
    { detailOptionKind: "single", detailOptionReason: "EXPLICIT_NO_OPTION", consumerPrice: 0 },
  ];
  for (const [index, overrides] of cases.entries()) {
    const id = String(93270 + index);
    await updateProductArchive([{
      id, sourceMall: "cheonyu", type: "OPTION", inventoryObserved: true,
      stockQuantity: 67, stockStatus: "IN_STOCK", saleStatus: "ON_SALE",
      options: [{ id: "117601", nameKo: "블루", stockQuantity: 67, status: "ON_SALE" }],
    }], { source: "general" });
    const detail = { ...parseDetailHtml(detailHtml(id, "8800000093270"), product(id), config), ...overrides };
    const [incoming] = await createBackendProducts({
      collectionMode: "detail", products: [product(id)], detailItems: [detail],
    });
    assert.equal(Object.hasOwn(incoming, "optionTypeObserved"), false);
    const { currentProducts: [updated] } = await updateProductArchive([incoming], { source: "detail" });
    assert.equal(updated.type, "OPTION");
    assert.equal(updated.sku, "");
    assert.deepEqual(updated.options.map(option => option.id), ["117601"]);
    assert.equal(updated.options[0].nameKo, "블루");
    assert.equal(updated.stockQuantity, 67);
  }
});

test("한 개의 실제 옵션과 이번 옵션 재고 증거는 단일 상품 관측보다 우선한다", async () => {
  const id = "93280";
  const optionProduct = product(id);
  const inventoryItems = [{ productId: id, hasOption: true, optionId: "117602",
    optionText: "레드", barcode: "8800000117602", maxStock: 67, stockStatus: "IN_STOCK" }];
  const detail = { ...parseDetailHtml(detailHtml(id, "8800000093280"), optionProduct, config),
    detailOptionKind: "single", detailOptionReason: "EXPLICIT_NO_OPTION" };
  const [incoming] = await createBackendProducts({ collectionMode: "detail",
    products: [optionProduct], detailItems: [detail], inventoryItems });
  assert.equal(incoming.type, "OPTION");
  assert.equal(Object.hasOwn(incoming, "optionTypeObserved"), false);
  const { currentProducts: [updated] } = await updateProductArchive([incoming], {
    source: "detail", includeDetailOptionStock: true,
  });
  assert.equal(updated.type, "OPTION");
  assert.equal(updated.sku, "");
  assert.equal(updated.options.length, 1);
  assert.equal(updated.options[0].id, "117602");
  assert.equal(updated.options[0].nameKo, "레드");
  assert.equal(updated.options[0].barcode, "8800000117602");
  assert.equal(updated.options[0].stockQuantity, 67);
});

test("장바구니의 잘못된 길이 바코드를 옵션 바코드로 저장하지 않는다", () => {
  for (const barcode of ["880000000001", "88000000000123", ""]) {
    const [row] = parseCartHtml(
      `<table id="cartTable">${cartRowHtml("12345", "빨강", barcode)}</table>`, config,
    );
    assert.equal(row.barcode, null);
  }
});

test("상세는 상품이 보여도 누락 옵션을 다시 읽고 일반은 기존 상품 단위 확인을 유지한다", async (t) => {
  t.mock.method(console, "warn", () => {});
  const products = [product("12345")];
  const popupOptionRows = [
    popupRow("12345", "11", "빨강", 20),
    popupRow("12345", "12", "파랑", 30),
  ];
  for (const collectionMode of ["detail", "general"]) {
    let readCount = 0;
    const page = {
      goto: async () => ({ ok: () => true }),
      waitForSelector: async () => {},
      content: async () => {
        readCount += 1;
        return `<table id="cartTable">
          ${cartRowHtml("12345", "빨강", "0012345678901", 20)}
          ${readCount > 1 ? cartRowHtml("12345", "파랑", "8800000000012", 30) : ""}
        </table>`;
      },
    };
    const result = await probeCheonyuCartStock(page, {}, {
      ...config, collectionMode, cartCoverageReadAttempts: 2, cartCoverageRetryDelayMs: 500,
    }, products, { popupOptionRows });
    assert.equal(result.coverage.complete, true);
    assert.equal(readCount, collectionMode === "detail" ? 2 : 1);
    assert.equal(result.coverage.optionCoverageComplete, collectionMode === "detail");
    if (collectionMode === "detail") {
      assert.equal(result.inventoryItems.find((row) => row.optionId === "12").barcode, "8800000000012");
    }
  }
});
