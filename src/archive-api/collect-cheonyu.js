const { chromium } = require("rebrowser-playwright");
const { getLightweightLaunchArgs } = require("../utils/browser");
const { throwIfAborted } = require("../utils/common");
const { createBackendProducts } = require("../utils/backend-product");
const { verifyProductImages } = require("../utils/product-image-verification");
const { normalizeStockStatus } = require("../utils/inventory");
const { mergeCollectedArchiveProduct } = require("../utils/product-archive");
const { createLifecycleConnection } = require("../malls/cheonyu/lifecycle-connection");
const { searchCheonyuProductById } = require("../malls/cheonyu/product-id-search");
const { collectCheonyuPopupStock } = require("../malls/cheonyu/site");
const { createCheonyuPopupInventoryItems } = require("../malls/cheonyu/cart-stock");
const { createNewProductOptionProbe, getDetailOptionHints, isCartHandshake } = require("../malls/cheonyu/new-product-options");
const { isDefaultOptionCandidate } = require("../malls/cheonyu/option-classification");

// Some site responses ask its JavaScript to submit a cart immediately. A stock
// lookup allows only the popup handshake, including when a product has no options.
async function readPopup(connection, product, config) {
  const { page, signal } = connection;
  const id = product.productId;
  const rejected = new AbortController();
  const operationSignal = AbortSignal.any([signal, rejected.signal]);
  const endpoint = new URL("/order/ajaxCartAddCheck.php", config.baseUrl);
  const matchEndpoint = url => url.pathname === endpoint.pathname;
  const allowedIds = new Set([id]);
  const guard = async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.protocol === endpoint.protocol && url.port === endpoint.port &&
        url.hostname.replace(/^www\./, "") === endpoint.hostname.replace(/^www\./, "") &&
        request.method() === "POST" && isCartHandshake(new URLSearchParams(request.postData()), allowedIds)) {
      return route.fallback();
    }
    rejected.abort(new Error("재고 조회 중 장바구니 변경 요청을 차단했습니다."));
    await route.abort();
  };
  await page.route(matchEndpoint, guard);
  try {
    const popup = await collectCheonyuPopupStock(page, 1, config, [product], operationSignal);
    throwIfAborted(operationSignal);
    const unavailable = popup.unavailableProductIds.includes(id);
    const rows = popup.popupOptionRows || [];
    if (rows.some(row => String(row.productId) !== id || !row.complete || !Number.isSafeInteger(row.maxStock) || row.maxStock < 0)) {
      throw new Error("요청한 상품의 팝업 재고를 확인하지 못했습니다.");
    }
    const inventoryItems = createCheonyuPopupInventoryItems({
      products: [product], popupOptionRows: rows, directProductIds: popup.popupDirectProductIds, config,
    });
    return { unavailable, inventoryItems };
  } finally {
    await page.unroute(matchEndpoint, guard).catch(() => {});
  }
}

async function readOptionBarcodes(connection, product, config, onProgress) {
  const probe = createNewProductOptionProbe(config, { listUrl: product.productUrl, sourcePage: 1, products: [product], onProgress });
  try {
    const result = await probe(connection);
    if (result.optionReviewItems?.length) {
      const ambiguous = result.optionReviewItems.some(item => item.reasons.some(reason =>
        reason.code === "OPTION_CLASSIFICATION_AMBIGUOUS"));
      if (ambiguous) throw Object.assign(new Error("천유 상세 선택지와 팝업의 옵션 구성이 일치하지 않습니다."),
        { code: "OPTION_CLASSIFICATION_AMBIGUOUS" });
      throw new Error("천유 상품 옵션과 장바구니 행을 확인하지 못했습니다.");
    }
    if (result.singleProductIds?.includes(product.productId)) product.detailOptionKind = "single";
    return { unavailable: result.unavailableProductIds?.includes(product.productId), inventoryItems: result.inventoryItems };
  } finally {
    // User cancellation can interrupt a request after the server has added a
    // row. Give cleanup its own bounded session on the same logged-in account.
    if (probe.hasPendingCart()) {
      try {
        await probe.cleanupPendingCart({ ...connection, signal: AbortSignal.timeout(15_000) });
      } catch (cause) {
        throw Object.assign(new Error("천유 장바구니 정리를 확인하지 못했습니다.", { cause }),
          { code: "CART_CLEANUP_INCOMPLETE", statusCode: 502 });
      }
    }
  }
}

async function observedProduct(kind, product, inventoryItems, unavailable, threshold) {
  const result = {};
  const options = new Map();
  if (kind === "info") {
    const [catalog] = await createBackendProducts({ collectionMode: "detail", products: [product],
      detailItems: [product.detail], inventoryItems, lowStockThreshold: threshold });
    for (const field of ["nameKo", "barcode", "brandId", "category", "categoryId", "special",
      "originalPrice", "wholesalePrice", "specs"]) {
      result[field] = catalog[field];
    }
    for (const field of catalog.verifiedImageFields) result[field] = catalog[field];
    result.verifiedImageFields = catalog.verifiedImageFields;
    for (const hint of getDetailOptionHints(product)) {
      const id = String(hint.optionId);
      options.set(id, { id, nameKo: hint.optionName });
    }
  }
  const measured = inventoryItems.filter(row => Number.isSafeInteger(row.maxStock) && row.maxStock >= 0);
  const detailOnly = kind === "info" && product.detailOptionKind === "single";
  if (!unavailable && !measured.length && !detailOnly) throw new Error("천유의 현재 재고를 확인하지 못했습니다.");
  if (measured.length && measured.length === inventoryItems.length) {
    result.stockQuantity = measured.reduce((total, row) => total + row.maxStock, 0);
    result.stockStatus = normalizeStockStatus({ maxStock: result.stockQuantity, lowStockThreshold: threshold });
  }
  if (unavailable || result.stockQuantity === 0) {
    result.stockStatus = "OUT_OF_STOCK";
    result.saleStatus = "SOLD_OUT";
  } else if (detailOnly || measured.some(row => row.maxStock > 0)) result.saleStatus = "ON_SALE";
  for (const row of measured) {
    if (!row.hasOption) continue;
    const id = String(row.optionId);
    if (!/^[1-9]\d*$/.test(id)) throw new Error("천유의 옵션 번호를 확인하지 못했습니다.");
    const option = options.get(id) || { id };
    option.stockQuantity = row.maxStock;
    option.status = row.isSoldOut || row.maxStock === 0 ? "SOLD_OUT" : "ON_SALE";
    if (kind === "info") {
      option.nameKo ||= row.optionText;
      if (row.rowSource === "cart" && /^\d{13}$/.test(row.barcode || "")) option.barcode = row.barcode;
      if (row.addPriceObserved && Number.isFinite(row.addPrice)) option.additionalPrice = row.addPrice;
    }
    options.set(id, option);
  }
  result.options = [...options.values()];
  return result;
}

async function collectCheonyuProduct({ id, kind, config, signal, browserType = chromium, onProgress = () => {} }) {
  if (typeof id !== "string" || !/^[1-9]\d*$/.test(id) || !["stock", "info"].includes(kind)) {
    throw Object.assign(new Error("천유 상품번호와 조회 유형을 확인하세요."), { statusCode: 400 });
  }
  if (config?.mall !== "cheonyu" || !config.accountId || !config.accountPw || !config.proxy?.server) {
    throw Object.assign(new Error("천유 조회용 로그인 계정과 프록시 설정이 필요합니다."), { statusCode: 503 });
  }
  const settings = { ...config, mall: "cheonyu", collectionKind: "newProducts", newProductScope: "productIds",
    newProductOptionAccount: true, anonymousCollection: false, cartQty: 1, optionCartQty: 1, requireObservedPopupStock: true };
  throwIfAborted(signal);
  const browser = await browserType.launch({ headless: settings.headless, args: getLightweightLaunchArgs(settings) });
  let connection;
  try {
    connection = createLifecycleConnection(browser, settings, { signal, label: "천유 단건 조회", onProgress,
      loggedIn: true, startAtHome: true, monitorSticky: false });
    const observation = await connection.read(1, async current => {
      onProgress({ stage: "search", message: `천유에서 상품번호 ${id}를 검색하고 있습니다.` });
      const found = await searchCheonyuProductById(current.page, id, settings, current.signal,
        { includeDetail: true, loadDetailImages: kind === "info", requireLogin: true, onProgress });
      const product = { ...found, page: 1, quantity: 1, detailOptions: found.detail.detailOptions,
        detailOptionKind: found.detail.detailOptionKind,
        representativeStockQuantity: found.detail.representativeStockQuantity ?? found.representativeStockQuantity };
      if (kind === "info") {
        onProgress({ stage: "image-verification", message: "상품 이미지 파일을 내려받아 열리는지 확인합니다." });
        product.detail.imageVerification = await verifyProductImages(current.page, product.detail, product, current.signal);
        onProgress({ stage: "image-verification", imageVerification: product.detail.imageVerification,
          message: "이미지 URL의 파일 확인을 마쳤습니다." });
      }
      product.hasNamedDetailOptions = getDetailOptionHints(product).some(option => !isDefaultOptionCandidate(option.optionName));
      let inventoryItems = [];
      let unavailable = product.isSoldOut;
      if (!unavailable && (kind === "stock" || product.detailOptionKind !== "single")) {
        onProgress(kind === "info" ? { stage: "options", message: "구매 가능한 옵션과 장바구니 바코드를 확인하고 있습니다." }
          : { stage: "stock", message: "상품 재고 팝업을 확인하고 있습니다." });
        const result = kind === "info" && product.detailOptionKind !== "single"
          ? await readOptionBarcodes(current, product, settings, onProgress)
          : await readPopup(current, product, settings);
        inventoryItems = result.inventoryItems;
        unavailable = result.unavailable;
      }
      return observedProduct(kind, product, inventoryItems, unavailable, settings.lowStockThreshold);
    });
    throwIfAborted(signal);
    onProgress({ stage: "archive", message: "확인한 상품 정보를 아카이브에 반영하고 있습니다." });
    return await mergeCollectedArchiveProduct("cheonyu", id, observation);
  } catch (error) {
    if (error.code === "CHEONYU_PRODUCT_SEARCH_NOT_FOUND") error.statusCode = 404;
    else if (!error.statusCode || error.statusCode < 500) error.statusCode = 502;
    throw error;
  } finally {
    await connection?.close();
    await browser.close().catch(() => {});
  }
}

module.exports = { collectCheonyuProduct };
