const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const { test } = require("node:test");

const filename = path.resolve(__dirname, "../src/malls/cheonyu/new-product-options.js");
const source = fs.readFileSync(filename, "utf8");
const localRequire = createRequire(filename);
const baselineRow = { cartCheckId: "existing", productId: "55", requestedQty: 3, optionText: "기존" };
const config = { mall: "cheonyu", category: "ALL", collectionMode: "detail", baseUrl: "https://fixture.invalid" };
const listUrl = "https://fixture.invalid/product/news.html?page=2";
const endpoint = "https://fixture.invalid/order/ajaxCartAddCheck.php";
const options = [
  { productId: "66", optionId: "101", optionText: "A / B", cartGroupId: "group66", submitOptionId: "101", hasOption: true, complete: true,
    maxStock: 5, selectedForCart: true, requestedQty: 1 },
  { productId: "66", optionId: "102", optionText: "품절", hasOption: true, complete: true,
    maxStock: 0, selectedForCart: false, stockStatus: "OUT_OF_STOCK", requestedQty: 0 },
];
const products = [
  { productId: "66", detailOptions: JSON.stringify(options.map(row => ({
    optionId: row.optionId, optionName: row.optionText,
  }))) },
  { productId: "77", detailOptions: "[]" },
];

function fixture({ rows = [baselineRow], onSubmit, popupRows = options, barcode = "8801234567890", targets = products,
  preflight, quantity = 1, cartOptionText = "A/B", cartQuantity = 1, excludedProducts = [] } = {}) {
  let cart = rows.map(row => ({ ...row }));
  let submissions = 0;
  const deletes = [];
  let activeGuard;
  const page = {
    async route(matcher, guard) {
      assert.equal(matcher(new URL(endpoint)), true);
      activeGuard = guard;
    },
    async unroute() { activeGuard = undefined; },
  };
  async function post(body) {
    let dispatched = false;
    await activeGuard({
      request: () => ({ method: () => "POST", url: () => endpoint, postData: () => body }),
      fallback: async () => { dispatched = true; },
      abort: async () => {},
    });
    return dispatched;
  }
  const site = {
    parseLoginState: () => ({ loggedIn: true }),
    async addProductsFromListPagesToCart(_page, requested, settings) {
      const excludedIds = excludedProducts.map(item => item.productId);
      const expectedIds = [...new Set(["66", ...excludedIds])];
      assert.deepEqual(Array.from(requested, product => product.productId), expectedIds);
      assert.equal(requested[0].page, 2);
      assert.equal(settings.listUrl, listUrl);
      assert.equal(settings.optionCartQty, 1);
      assert.equal(settings.anonymousCollection, false);
      const bulkResult = { excludedProductIds: excludedIds, excludedProducts,
        popupOptionRows: excludedIds.includes("66") ? [] : popupRows };
      if (excludedIds.includes("66")) return { pageResults: [{ bulkResult }] };
      assert.equal(await post("inIDX=66&inCount=1"), true);
      if (preflight) {
        assert.equal(await post(preflight), false);
        throw new Error("request aborted");
      }
      const excluded = await settings.onCartSubmission(["66"], popupRows.filter(row => row.selectedForCart), popupRows);
      if (excluded.includes("66")) {
        return { pageResults: [{ bulkResult }] };
      }
      if (!await post(`stepCode=6&cartCode=&addStr=group66@@101,${quantity}`)) throw new Error("request aborted");
      submissions++;
      cart.push({ cartCheckId: `added-${submissions}`, productId: "66",
        requestedQty: cartQuantity, optionText: cartOptionText, barcode });
      await onSubmit?.(submissions, cart);
      return { pageResults: [{ bulkResult }] };
    },
  };
  const cartUtils = {
    readCartHtml: async () => JSON.stringify(cart),
    parseCartHtml: html => JSON.parse(html),
    async clearCartByCartIds(_context, ids) {
      deletes.push(...ids);
      cart = cart.filter(row => !ids.includes(row.cartCheckId));
    },
  };
  const module = { exports: {} };
  vm.runInNewContext(source, { module, require: name => ({
    "./site": site, "./cart": cartUtils,
  }[name] || localRequire(name)), AbortController, AbortSignal, URL, URLSearchParams }, { filename });
  const operation = module.exports.createNewProductOptionProbe(config, { listUrl, sourcePage: 2, products: targets });
  const read = connection => operation({ ...connection, page });
  read.hasPendingCart = operation.hasPendingCart;
  return { read, deletes, get submissions() { return submissions; }, get cart() { return cart; } };
}

test("collects the verified option barcode and preserves unrelated existing cart rows", async () => {
  const f = fixture();
  const result = await f.read({});
  assert.deepEqual(Array.from(result.inventoryItems, row => [row.optionId, row.barcode, row.maxStock]), [
    ["101", "8801234567890", 5],
    ["102", null, 0],
  ]);
  assert.deepEqual(f.deletes, ["added-1"]);
  assert.deepEqual(f.cart, [baselineRow]);
  assert.equal(f.read.hasPendingCart(), false);
});

test("a disabled product is deferred while verified products retain barcodes and cart cleanup", async () => {
  const excluded = { productId: "88", reasonCode: "LIST_CONTROLS_DISABLED", reason: "상품 체크박스 또는 수량 입력 비활성화" };
  const f = fixture({ excludedProducts: [excluded], targets: [...products,
    { productId: "88", hasOptionHint: true, detailOptions: [{ optionId: "201", optionName: "선택 불가" }] }] });
  const result = await f.read({});
  assert.equal(result.optionReviewItems.length, 1);
  assert.equal(result.optionReviewItems[0].productId, "88");
  assert.deepEqual(JSON.parse(JSON.stringify(result.optionReviewItems[0].reasons)), [
    { code: excluded.reasonCode, message: excluded.reason },
  ]);
  assert.ok(result.inventoryItems.every(row => row.productId === "66"));
  assert.equal(result.inventoryItems.find(row => row.optionId === "101").barcode, "8801234567890");
  assert.equal(result.popupOptionItems.some(row => row.productId === "88"), false);
  assert.equal(f.submissions, 1);
  assert.deepEqual(f.cart, [baselineRow]);
  assert.deepEqual(f.deletes, ["added-1"]);
  assert.equal(f.read.hasPendingCart(), false);
});

test("a page of only excluded options returns pending items without writing cart rows", async () => {
  for (const reason of [
    { reasonCode: "LIST_CONTROLS_DISABLED", reason: "상품 체크박스 또는 수량 입력 비활성화" },
    {},
  ]) {
    const f = fixture({ excludedProducts: [{ productId: "66", ...reason }] });
    const result = await f.read({});
    assert.equal(result.inventoryItems.length, 0);
    assert.equal(result.popupOptionItems.length, 0);
    assert.equal(result.optionReviewItems.length, 1);
    assert.equal(result.optionReviewItems[0].reasons[0].code, reason.reasonCode || "OPTION_POPUP_UNAVAILABLE");
    assert.equal(f.submissions, 0);
    assert.equal(f.read.hasPendingCart(), false);
    assert.deepEqual(f.cart, [baselineRow]);
    assert.deepEqual(f.deletes, []);
  }
});

test("an explicitly single product does not inspect or mutate the account cart despite an option badge", async () => {
  const f = fixture({ targets: [{ ...products[0], hasOptionHint: true,
    detailOptionKind: "single", detailOptionReason: "EXPLICIT_NO_OPTION", detailOptions: "[]" }] });
  const result = await f.read({});
  assert.equal(result.inventoryItems.length, 0);
  assert.equal(result.optionReviewItems.length, 0);
  assert.equal(f.submissions, 0);
  assert.deepEqual(f.deletes, []);
  assert.deepEqual(f.cart, [baselineRow]);
});

test("an ambiguous detail confirmed as a default popup row keeps single stock and avoids option cart writes", async () => {
  const f = fixture({ targets: [{ ...products[0], hasOptionHint: true,
    detailOptionKind: "unknown", detailOptionReason: "UNNAMED_OPTION_ROW", detailOptions: "[]",
    barcode: "8801234567890" }], popupRows: [{ ...options[0], hasOption: false, optionKind: "single",
      optionId: "0", submitOptionId: "117600", optionText: "", rawOptionId: "117600" }] });
  const result = await f.read({});
  assert.deepEqual(Array.from(result.singleProductIds), ["66"]);
  assert.equal(result.inventoryItems.length, 1);
  assert.equal(result.inventoryItems[0].hasOption, false);
  assert.equal(result.inventoryItems[0].maxStock, 5);
  assert.equal(result.inventoryItems[0].barcode, "8801234567890");
  assert.equal(result.optionReviewItems.length, 0);
  assert.equal(f.submissions, 0);
  assert.deepEqual(f.deletes, []);
  assert.deepEqual(f.cart, [baselineRow]);
});

test("a mixed ambiguous detail retains real option evidence when the popup claims no option", async () => {
  const f = fixture({ targets: [{ ...products[0], hasOptionHint: true,
    detailOptionKind: "unknown", detailOptionReason: "MIXED_DEFAULT_AND_OPTION" }],
    popupRows: [{ ...options[0], hasOption: false, optionKind: "single", optionId: "0",
      submitOptionId: "117600", optionText: "", rawOptionId: "117600" }] });
  const result = await f.read({});
  assert.equal(result.singleProductIds.length, 0);
  assert.equal(result.inventoryItems.length, 0);
  assert.equal(result.optionReviewItems.length, 1);
  assert.equal(result.optionReviewItems[0].reasons[0].code, "OPTION_CLASSIFICATION_AMBIGUOUS");
  assert.equal(f.submissions, 0);
  assert.deepEqual(f.cart, [baselineRow]);
});

test("matches distinct detail, popup, and cart labels using the detail stock note", async () => {
  const f = fixture({
    targets: [{ productId: "66", detailOptions: [
      { optionId: "101", optionName: "3 실버하트 (현 재고 3개)" },
      { optionId: "102", optionName: "품절" },
    ] }],
    popupRows: [{ ...options[0], optionText: "3 실버하트 (3개)" }, options[1]],
    cartOptionText: "3 실버하트",
  });
  const result = await f.read({});
  assert.equal(result.inventoryItems.find(row => row.optionId === "101").barcode, "8801234567890");
  assert.deepEqual(f.deletes, ["added-1"]);
  assert.deepEqual(f.cart, [baselineRow]);
});

test("defers a product already present in the account's cart", async () => {
  const existing = { ...baselineRow, productId: "66" };
  const f = fixture({ rows: [existing] });
  const result = await f.read({});
  assert.equal(result.inventoryItems.length, 0);
  assert.equal(result.optionReviewItems[0].reasons[0].code, "CART_PRODUCT_ALREADY_PRESENT");
  assert.equal(result.optionReviewItems[0].cartRowsRemain, true);
  assert.equal(f.submissions, 0);
  assert.deepEqual(f.cart, [existing]);
  assert.deepEqual(f.deletes, []);
});

test("a lost tunnel preserves ownership for same-account cleanup before another page attempt", async () => {
  const f = fixture({ onSubmit(attempt) {
    if (attempt === 1) throw new Error("page.goto: net::ERR_TUNNEL_CONNECTION_FAILED");
  } });
  await assert.rejects(f.read({}), /ERR_TUNNEL_CONNECTION_FAILED/);
  assert.equal(f.read.hasPendingCart(), true);
  assert.deepEqual(f.deletes, []);
  await f.read({});
  assert.equal(f.read.hasPendingCart(), false);
  assert.deepEqual(f.deletes, ["added-1", "added-2"]);
  assert.deepEqual(f.cart, [baselineRow]);
});

test("a mismatched row left by a lost tunnel is reported without resubmitting it", async () => {
  const f = fixture({ cartOptionText: "알 수 없는 옵션", onSubmit() {
    throw new Error("page.goto: net::ERR_TUNNEL_CONNECTION_FAILED");
  } });
  await assert.rejects(f.read({}), /ERR_TUNNEL_CONNECTION_FAILED/);
  assert.equal(f.read.hasPendingCart(), true);

  const result = await f.read({});
  assert.equal(result.inventoryItems.length, 0);
  assert.equal(result.optionReviewItems[0].reasons[0].code, "CART_OPTION_LABEL_MISMATCH");
  assert.equal(result.optionReviewItems[0].cartRowsRemain, true);
  assert.equal(f.submissions, 1);
  assert.deepEqual(f.deletes, []);
  assert.equal(f.read.hasPendingCart(), false);
});

test("authentication denial does not trigger additional cart requests", async () => {
  const f = fixture({ onSubmit() { throw Object.assign(new Error("HTTP 407"), { statusCode: 407 }); } });
  await assert.rejects(f.read({}), { statusCode: 407 });
  assert.equal(f.read.hasPendingCart(), true);
  assert.deepEqual(f.deletes, []);
  assert.equal(f.submissions, 1);
});

test("a change to an existing cart row still stops the probe without deleting anything", async () => {
  const f = fixture({ onSubmit(_attempt, cart) { cart[0].requestedQty = 4; } });
  await assert.rejects(f.read({}), error => {
    assert.equal(error.code, "CART_CLEANUP_INCOMPLETE");
    assert.equal(error.details.reason, "EXISTING_CART_ROW_CHANGED");
    return true;
  });
  assert.deepEqual(f.deletes, []);
  assert.equal(f.read.hasPendingCart(), true);
});

test("an ambiguous option label defers the product before any cart write", async () => {
  const f = fixture({ popupRows: [options[0], { ...options[0], optionId: "102", submitOptionId: "102", optionText: "A/B" }] });
  const result = await f.read({});
  assert.equal(result.inventoryItems.length, 0);
  assert.equal(result.optionReviewItems[0].reasons[0].code, "AMBIGUOUS_OPTION_LABEL");
  assert.equal(result.optionReviewItems[0].cartRowsRemain, false);
  assert.equal(f.submissions, 0);
  assert.equal(f.read.hasPendingCart(), false);
});

test("two option IDs sharing a detail label after removing the stock note are deferred before any cart write", async () => {
  const f = fixture({
    popupRows: [options[0], { ...options[0], optionId: "102", submitOptionId: "102", optionText: "품절 (3개)" }],
    targets: [{ productId: "66", detailOptions: [
      { optionId: "101", optionName: "A/B" },
      { optionId: "102", optionName: "A/B (현 재고 3개)" },
    ] }],
  });
  const result = await f.read({});
  assert.equal(result.optionReviewItems[0].reasons[0].code, "AMBIGUOUS_OPTION_LABEL");
  assert.equal(result.optionReviewItems[0].reasons[0].expectedOptions[0].optionId, "101");
  assert.equal(f.submissions, 0);
  assert.equal(f.read.hasPendingCart(), false);
  assert.deepEqual(f.cart, [baselineRow]);
});

test("an unmatched cart label or quantity is reported without deleting cart rows", async () => {
  for (const [cartFields, reason] of [
    [{ cartOptionText: "알 수 없는 옵션" }, "CART_OPTION_LABEL_MISMATCH"],
    [{ cartOptionText: "A", targets: [{ productId: "66", detailOptions: [
      { optionId: "101", optionName: "A (3개)" },
    ] }] }, "CART_OPTION_LABEL_MISMATCH"],
    [{ cartQuantity: 2 }, "CART_OPTION_QUANTITY_MISMATCH"],
  ]) {
    const f = fixture({ ...cartFields, popupRows: [{ ...options[0], optionText: "A / B (3개)" }, options[1]] });
    const result = await f.read({});
    assert.equal(result.inventoryItems.length, 0);
    assert.equal(result.optionReviewItems[0].productId, "66");
    assert.equal(result.optionReviewItems[0].reasons[0].code, reason);
    assert.equal(result.optionReviewItems[0].cartRowsRemain, true);
    assert.equal(f.submissions, 1);
    assert.equal(f.read.hasPendingCart(), false);
    assert.deepEqual(f.deletes, []);
    assert.deepEqual(f.cart.map(row => row.cartCheckId), ["existing", "added-1"]);
  }
});

test("a missing barcode is deferred after removing only the owned row", async () => {
  const f = fixture({ barcode: null });
  const result = await f.read({});
  assert.equal(result.inventoryItems.length, 0);
  assert.equal(result.optionReviewItems[0].reasons[0].code, "MISSING_OPTION_BARCODE");
  assert.equal(result.optionReviewItems[0].cartRowsRemain, false);
  assert.deepEqual(f.deletes, ["added-1"]);
  assert.deepEqual(f.cart, [baselineRow]);
  assert.equal(f.read.hasPendingCart(), false);
});

test("an option badge can be confirmed using the authenticated popup when public IDs are hidden", async () => {
  const f = fixture({ targets: [{ productId: "66", hasOptionHint: true, detailOptions: "[]" }] });
  const result = await f.read({});
  assert.equal(result.inventoryItems.find(row => row.optionId === "101").barcode, "8801234567890");
  assert.deepEqual(f.cart, [baselineRow]);
});

test("the initial bulk click cannot bypass the popup and write a cart row", async () => {
  const f = fixture({ preflight: "stepCode=6&cartCode=unknown" });
  await assert.rejects(f.read({}), /확인하지 않은 장바구니 담기 요청/);
  assert.equal(f.submissions, 0);
  assert.equal(f.read.hasPendingCart(), false);
  assert.deepEqual(f.cart, [baselineRow]);
});

test("the authenticated option write must match the journaled option and quantity", async () => {
  const f = fixture({ quantity: 2 });
  await assert.rejects(f.read({}), /확인하지 않은 장바구니 담기 요청/);
  assert.equal(f.submissions, 0);
  assert.equal(f.read.hasPendingCart(), false);
  assert.deepEqual(f.cart, [baselineRow]);
});
