// src/malls/cheonyu/cart.js
// 목적: 천유 장바구니 HTML에서 상품·옵션·재고 정보를 읽고 장바구니 항목 삭제를 처리한다.

const cheerio = require("cheerio");
const { sleep, toNumber } = require("../../utils/common");
const { createHttpStatusError } = require("../../utils/site-safety");
const { runCheonyuRequest } = require("./request-limiter");
const { isExplicitNoOptionName } = require("./option-classification");
const {
  inferBrand,
  inferCategory,
  normalizeEffectivePrice,
  normalizeProductName,
  normalizeStockStatus,
  parsePackageInfo,
} = require("../../utils/inventory");

const CHEONYU_CART = {
  urls: {
    cart: "/order/cart.html",
    cartApi: "/order/ajaxCart.php",
  },
  selectors: {
    table: "#cartTable",
    row: "#cartTable tr.tr-nth",
    cartCheck: 'input[name="cartCheck"][id="cartCheck"]',
    inPIDX: 'input[name="inPIDX"][id="inPIDX"]',
    productLink: 'a[href*="/product/view.html?qIDX="]',
    productNumberText: ".dtfont-pd",
    productName: ".product_dsc a.c",
    optionItems: ".option_list li",
    requestedQty: 'input[name="num01"][id="inPcount"]',
    maxStock: 'input[name="inMaxStock"][id="inMaxStock"]',
    porderMinus: 'input[name="inPorderMinus"][id="inPorderMinus"]',
    onePrice: "#inOnePrice",
    boxPrice: "#inBoxPrice",
    message: "#msgDiv",
  },
};
const STOCK_ADJUSTMENT_TABLE = "#popContent .cart_err_pop table.poptb";

/** 천유 장바구니의 렌더링 완료 HTML을 읽는다. */
async function readCartHtml(page, config, { observeStock = false, signal } = {}) {
  const url = new URL(CHEONYU_CART.urls.cart, config.baseUrl).toString();
  const response = await runCheonyuRequest(() => page.goto(url, {
    waitUntil: "domcontentloaded",
    timeout: config.navigationTimeoutMs,
  }), signal);

  if (response && !response.ok()) {
    throw createHttpStatusError(response, "천유 장바구니 이동", url);
  }

  await page
    .waitForSelector(CHEONYU_CART.selectors.table, {
      timeout: config.navigationTimeoutMs,
    })
    .catch(() => null);

  await sleep(config.collectionMode === "general" ? 350 : 1500);
  if (observeStock) {
    await page.waitForFunction(({ cartRows, adjustmentTable }) =>
      !document.querySelector(cartRows) || typeof window.GetInfoComplete === "undefined" ||
      (window.GetInfoComplete === 1 && (!window.isOver || document.querySelector(adjustmentTable))),
    { cartRows: CHEONYU_CART.selectors.row, adjustmentTable: STOCK_ADJUSTMENT_TABLE },
    { timeout: config.navigationTimeoutMs });
  }
  return page.content();
}

function readStockQuantity(value) {
  const text = String(value ?? "").trim();
  const quantity = Number(text);
  return /^\d+$/.test(text) && Number.isSafeInteger(quantity) ? quantity : null;
}

function readStockAdjustments($) {
  const quantities = new Map();
  $(`${STOCK_ADJUSTMENT_TABLE} tr[id='cartListOver']`).each((_, element) => {
    const row = $(element);
    const id = row.find("input[id='inPIDXOver']").attr("value");
    const stock = readStockQuantity(row.find("input[id='inMaxStockOver']").attr("value"));
    if (id) quantities.set(id, quantities.has(id) ? null : stock);
  });
  return quantities;
}

/** 장바구니 HTML을 옵션 상세 재고 row로 변환한다. */
function parseCartHtml(
  html,
  config,
  {
    requireTable = false,
    observeStock = false,
  } = {},
) {
  const $ = cheerio.load(html);
  const selectors = CHEONYU_CART.selectors;
  const collectDetailFields = config.collectionMode === "detail";
  const stockAdjustments = observeStock ? readStockAdjustments($) : null;
  const items = [];

  if (requireTable && $(selectors.table).length < 1) {
    throw new Error("천유 장바구니 table을 확인하지 못했습니다.");
  }

  $(selectors.row).each((_, row) => {
    const item = $(row);
    const cartCheckId =
      item.find(selectors.cartCheck).first().attr("value") || "";
    const inPIDX = item.find(selectors.inPIDX).first().attr("value") || "";
    const productHref =
      item.find(selectors.productLink).first().attr("href") || "";
    const productUrl = productHref
      ? new URL(productHref, config.baseUrl).toString()
      : "";

    let productId = "";

    try {
      productId = productUrl
        ? new URL(productUrl).searchParams.get("qIDX") || ""
        : "";
    } catch {
      productId = "";
    }

    const productNoText = normalizeProductName(
      item.find(selectors.productNumberText).first().text(),
    );
    // const productNoMatch = productNoText.match(/상품번호\[(\d+)\]/);
    const productNoMatch = productNoText.match(/상품번호\s*\[\s*(\d+)\s*\]/);

    const barcodeMatch = productNoText.match(/상품번호\s*\[\s*\d+\s*\]\s*(\d{13})(?!\d)/);

    const barcode = barcodeMatch?.[1] || null;

    if (!productId && productNoMatch) {
      productId = productNoMatch[1];
    }

    const productName = normalizeProductName(
      item.find(selectors.productName).first().text(),
    );
    const optionLabels = item.find(selectors.optionItems)
      .map((__, option) => normalizeProductName($(option).text())).get();
    const rawOptionText = optionLabels.filter(Boolean).join(" / ");
    const defaultCount = optionLabels.filter(isExplicitNoOptionName).length;
    const actualCount = optionLabels.filter(label => label && !isExplicitNoOptionName(label)).length;
    const optionKind = !optionLabels.length || defaultCount === optionLabels.length ? "single" :
      optionLabels.some(label => !label) || defaultCount && actualCount ? "unknown" : "option";
    const optionClassificationReason = !optionLabels.length ? "NO_OPTION_SIGNALS" :
      defaultCount && actualCount ? "MIXED_DEFAULT_AND_OPTION" :
      optionLabels.some(label => !label) ? "UNNAMED_OPTION_ROW" :
      optionKind === "single" ? "EXPLICIT_NO_OPTION" : "VALID_OPTION_LABELS";
    const optionText = optionKind === "single" ? "" : rawOptionText;
    const requestedQty = toNumber(
      item.find(selectors.requestedQty).first().attr("value"),
    );
    const rawMaxStock = item.find(selectors.maxStock).first().attr("value");
    const maxStock = toNumber(rawMaxStock);
    const porderMinus =
      item.find(selectors.porderMinus).first().attr("value") || "";
    /**
     * 재고 확인을 위해 이미 읽은 장바구니 DOM에 가격 input도 함께 있으므로
     * 일반 수집에서도 추가 요청이나 대기 없이 같은 값을 사용한다.
     */
    const onePrice = toNumber(
      item.find(selectors.onePrice).first().attr("value"),
    );
    const boxPrice = toNumber(
      item.find(selectors.boxPrice).first().attr("value"),
    );
    const effectivePrice = normalizeEffectivePrice(onePrice, boxPrice);
    const msg = normalizeProductName(
      item.find(selectors.message).first().text(),
    );
    const stockLimited =
      msg.includes("주문가능하신 상품") ||
      (requestedQty > 0 && maxStock > 0 && requestedQty > maxStock);
    const packageInfo = collectDetailFields
      ? parsePackageInfo(productName)
      : null;
    const stockStatus = normalizeStockStatus({
      maxStock,
      stockLimited,
      lowStockThreshold: config.lowStockThreshold,
    });

    items.push({
      sourceMall: config.mall,
      categoryCode: config.category,
      cartCheckId,
      inPIDX,
      productId,
      barcode,
      productUrl,
      productName,
      normalizedName: productName,
      optionText,
      rawOptionText,
      optionKind,
      optionClassificationReason,
      hasOption: optionKind === "unknown" ? null : optionKind === "option",
      optionId: "0",
      submitOptionId: "",
      requestedQty,
      maxStock,
      ...(observeStock ? {
        observedMaxStock: stockAdjustments.get(inPIDX || cartCheckId) ?? readStockQuantity(rawMaxStock),
      } : {}),
      stockStatus,
      stockLimited,
      porderMinus,
      onePrice,
      boxPrice,
      effectivePrice,
      hasBoxDiscount: boxPrice > 0 && boxPrice < onePrice,
      ...(collectDetailFields
        ? {
            brandHint: inferBrand(productName),
            categoryHint: inferCategory(productName),
            packageQty: packageInfo.packageQty,
            packageUnit: packageInfo.packageUnit,
            packageText: packageInfo.packageText,
          }
        : {}),
      isSoldOut: stockStatus === "OUT_OF_STOCK",
      msg,
      rawProductNoText: productNoText,
    });
  });

  return items;
}

/** cart row 식별자를 100개씩 나눠 천유 삭제 API로 전송한다. */
async function clearCartByCartIds(context, cartIds, config, { signal } = {}) {
  const uniqueIds = Array.from(new Set(cartIds.filter(Boolean)));

  if (!uniqueIds.length) {
    console.log("[CLEAR] 삭제할 장바구니 row 없음");
    return [];
  }

  const results = [];

  for (let index = 0; index < uniqueIds.length; index += 100) {
    const chunk = uniqueIds.slice(index, index + 100);
    const response = await runCheonyuRequest(() => context.request.post(
      new URL(CHEONYU_CART.urls.cartApi, config.baseUrl).toString(),
      {
        headers: {
          "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          "X-Requested-With": "XMLHttpRequest",
          Referer: new URL(CHEONYU_CART.urls.cart, config.baseUrl).toString(),
        },
        form: {
          qIDX: chunk.join(","),
          mode: "delete",
        },
        timeout: config.navigationTimeoutMs,
      },
    ), signal);

    if (!response.ok()) {
      throw createHttpStatusError(
        response,
        "천유 장바구니 삭제",
        new URL(CHEONYU_CART.urls.cartApi, config.baseUrl).toString(),
      );
    }

    results.push({
      status: response.status(),
      count: chunk.length,
      text: (await response.text()).slice(0, 300),
    });

    await sleep(config.collectionMode === "general" ? 100 : 500);
  }

  return results;
}

/** 현재 천유 장바구니 전체 row를 찾아 삭제한다. */
async function clearCartAll(
  page,
  context,
  config,
  {
    cachedCartHtml = null,
    signal,
  } = {},
) {
  const cartHtml = typeof cachedCartHtml === "string"
    ? cachedCartHtml
    : await readCartHtml(page, config, { signal });

  const items = parseCartHtml(cartHtml, config, {
    requireTable: true,
  });
  const cartIds = items
    .map((item) => item.cartCheckId || item.inPIDX)
    .filter(Boolean);

  console.log(`[CLEAR] 기존 장바구니 row: ${cartIds.length}`);
  return clearCartByCartIds(context, cartIds, config, { signal });
}

/** Remove only products journaled before this collector submitted them. */
async function reconcileCollectionCart(page, context, config, productIds, { signal, checkSession } = {}) {
  const owned = new Set(Array.from(productIds || [], String));
  const assertActive = async () => {
    if (signal?.aborted) throw signal.reason;
    await checkSession?.();
  };
  const fail = () => Object.assign(new Error(
    "장바구니의 수집 항목 정리를 확인하지 못했습니다. 확인되지 않은 항목은 삭제하지 않고 작업을 중단합니다.",
  ), { code: "CART_CLEANUP_INCOMPLETE", retryable: false });
  await assertActive();
  const items = parseCartHtml(await readCartHtml(page, config, { signal }), config, { requireTable: true });
  if (!items.length) return;
  if (items.some(item => !owned.has(String(item.productId)) || !(item.cartCheckId || item.inPIDX))) throw fail();
  await assertActive();
  await clearCartByCartIds(context, items.map(item => item.cartCheckId || item.inPIDX), config, { signal });
  await assertActive();
  if (parseCartHtml(await readCartHtml(page, config, { signal }), config, { requireTable: true }).length) throw fail();
}

module.exports = {
  CHEONYU_CART,
  clearCartAll,
  clearCartByCartIds,
  reconcileCollectionCart,
  parseCartHtml,
  readCartHtml,
};
