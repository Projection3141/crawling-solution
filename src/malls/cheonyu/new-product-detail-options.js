const { throwIfAborted } = require("../../utils/common");
const { gotoCheonyuWithRetry } = require("./request-limiter");
const { createCheonyuPopupInventoryItems, mergeCheonyuOptionBarcodes } = require("./cart-stock");
const { readCheonyuDetailOptionBarcodes } = require("./detail-option-barcodes");
const { requireLifecycleLogin } = require("./lifecycle-connection");
const { getDetailOptionHints, isCartHandshake } = require("./new-product-options");
const { isDefaultOptionCandidate, parseObservedCheonyuStock } = require("./option-classification");
const { collectCheonyuPopupStock, collectListCandidates } = require("./site");

function needsDetailOptionBarcodes(product) {
  const observed = new Set(product.detailOptionBarcodes?.map(option => String(option.optionId)));
  return !observed.size || getDetailOptionHints(product).some(option => !observed.has(String(option.optionId)));
}

async function readNewProductOptionStock(page, pageNo, config, products, signal) {
  const endpoint = new URL("/order/ajaxCartAddCheck.php", config.baseUrl);
  const requestedIds = new Set(products.map(product => String(product.productId)));
  const rejected = new AbortController();
  const operationSignal = signal ? AbortSignal.any([signal, rejected.signal]) : rejected.signal;
  const matchEndpoint = url => url.pathname === endpoint.pathname;
  const guard = async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (!operationSignal.aborted && url.origin === endpoint.origin && request.method() === "POST" &&
        isCartHandshake(new URLSearchParams(request.postData()), requestedIds)) {
      return route.fallback();
    }
    rejected.abort(new Error("새 제품 재고 조회 중 장바구니 변경 요청을 차단했습니다."));
    await route.abort();
  };
  await page.route(matchEndpoint, guard);
  try {
    const result = await collectCheonyuPopupStock(page, pageNo, config, products, operationSignal);
    throwIfAborted(operationSignal);
    return result;
  } catch (error) {
    throw rejected.signal.reason || error;
  } finally {
    await page.unroute(matchEndpoint, guard).catch(() => {});
  }
}

async function readNewProductOptionEvidence({ page, signal }, { stockConfig, sourcePage, products }) {
  const detailById = new Map();
  for (const product of products.filter(needsDetailOptionBarcodes)) {
    await gotoCheonyuWithRetry(page, product.productUrl, { signal, label: `천유 상품 ${product.productId} 상세 정보`,
      waitUntil: "domcontentloaded", readySelector: "#productView", timeoutMs: stockConfig.navigationTimeoutMs, maxAttempts: 2 });
    const rows = await readCheonyuDetailOptionBarcodes(page, { productId: product.productId,
      timeoutMs: stockConfig.navigationTimeoutMs, signal });
    if (rows.length) detailById.set(String(product.productId), rows);
  }

  const stockTargets = products.filter(product => !product.isSoldOut).map(product => ({
    ...product, quantity: 1,
    hasNamedDetailOptions: Boolean(detailById.get(String(product.productId))?.length || product.detailOptionBarcodes?.length) ||
      getDetailOptionHints(product).some(option => !isDefaultOptionCandidate(option.optionName)),
  }));
  if (!stockTargets.length) return { detailById };
  if (stockConfig.newProductScope !== "productIds") {
    const { candidates, html } = await collectListCandidates(page, sourcePage, stockConfig, null, signal);
    requireLifecycleLogin(html, "새 제품 재고 목록에서 천유 로그인 상태를 확인하지 못했습니다.");
    const listingStocks = new Map(candidates.map(product => [String(product.productId), product.listMaxStock]));
    for (const product of stockTargets) {
      product.listMaxStock = listingStocks.get(String(product.productId)) ?? product.listMaxStock;
    }
  }
  const stock = await readNewProductOptionStock(page, sourcePage, stockConfig, stockTargets, signal);
  return { ...stock, detailById };
}

function buildNewProductOptionResults(products, evidence, config) {
  const { detailById, popupOptionRows = [], popupDirectProductIds = [], unavailableProductIds = [], excludedProducts = [] } = evidence;
  const popupOptionItems = [], inventoryItems = [], optionReviewItems = [], singleProductIds = [];
  const unavailable = new Set(unavailableProductIds.map(String));
  const stockObservations = popupOptionRows.filter(row => parseObservedCheonyuStock(row.rawMaxStock) === row.maxStock);
  const stockRows = Map.groupBy(createCheonyuPopupInventoryItems({
    products, popupOptionRows: stockObservations, directProductIds: popupDirectProductIds, config,
  }), row => String(row.productId));
  const optionRows = Map.groupBy(stockObservations.filter(row => row.hasOption === true), row => String(row.productId));
  const excluded = new Map(excludedProducts.map(product => [String(product.productId), product]));

  for (const product of products) {
    const productId = String(product.productId);
    const detailOptionBarcodes = detailById?.get(productId) || product.detailOptionBarcodes || [];
    const detailOptions = getDetailOptionHints(product).filter(option => !isDefaultOptionCandidate(option.optionName));
    const rows = stockRows.get(productId) || [];
    const soldOut = product.isSoldOut || unavailable.has(productId);
    const hasVariants = detailOptionBarcodes.length > 0 || detailOptions.length > 0 || rows.some(row => row.hasOption);
    if (rows.length && rows.every(row => row.hasOption === false) && !hasVariants) {
      inventoryItems.push(...rows);
      singleProductIds.push(productId);
      continue;
    }

    const stockById = new Map(rows.filter(row => row.hasOption).map(row => [String(row.optionId), row]));
    for (const option of detailOptions) {
      const optionId = String(option.optionId);
      if (stockById.has(optionId)) continue;
      stockById.set(optionId, {
        sourceMall: config.mall, categoryCode: config.category, productId,
        productName: product.productName, productUrl: product.productUrl,
        hasOption: true, optionId, optionText: option.optionName, barcode: null,
        ...(soldOut && { isSoldOut: true, stockStatus: "OUT_OF_STOCK" }),
      });
    }
    const merged = mergeCheonyuOptionBarcodes([...stockById.values()], [{ ...product, detailOptionBarcodes }]);
    const missing = merged.filter(row => !row.isSoldOut && !soldOut && !row.barcode);
    if (!hasVariants || missing.length || rows.some(row => row.hasOption === false)) {
      const reasons = missing.map(row => ({ code: "MISSING_OPTION_BARCODE", optionId: row.optionId, optionName: row.optionText }));
      const skipped = excluded.get(productId);
      if (skipped) reasons.push({ code: skipped.reasonCode, message: skipped.reason });
      if (!reasons.length || rows.some(row => row.hasOption === false)) reasons.push({ code: "OPTION_CLASSIFICATION_AMBIGUOUS" });
      optionReviewItems.push({ productId, productName: product.productName, productUrl: product.productUrl,
        sourcePage: product.sourcePage, reasons });
      continue;
    }
    inventoryItems.push(...merged);
    popupOptionItems.push(...(optionRows.get(productId) || []));
  }
  return { inventoryItems, popupOptionItems, optionReviewItems, singleProductIds };
}

module.exports = { readNewProductOptionEvidence, buildNewProductOptionResults };
