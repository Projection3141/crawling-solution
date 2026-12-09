// src/malls/cheonyu/cart-stock.js
// 목적: 천유 장바구니 담기와 재고 확인을 수행하고 장바구니·옵션 팝업 정보를 재고 데이터로 정리한다.

const {
  sleep,
  throwIfAborted,
} = require("../../utils/common");
const {
  normalizeEffectivePrice,
  sortInventoryItems,
} = require("../../utils/inventory");
const {
  clearCartAll,
  clearCartByCartIds,
  parseCartHtml,
  readCartHtml,
} = require("./cart");
const {
  addProductsFromListPagesToCart,
  findCheonyuProductsByIds,
} = require("./site");

/** 동일 상품의 옵션 요청을 상품 단위로 묶는다. */
function groupCheonyuRequestsByProduct(items) {
  const map = new Map();

  for (const item of items || []) {
    const productId = String(item?.productId || "").trim();
    const optionId = String(item?.optionId ?? "0").trim();
    const quantity = Math.max(1, Math.trunc(Number(item?.quantity) || 1));

    if (!productId) continue;

    if (!map.has(productId)) {
      map.set(productId, []);
    }

    map.get(productId).push({
      productId,
      optionId,
      quantity,
    });
  }

  return map;
}

function normalizeCoverageText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

/** 팝업과 장바구니에서 다르게 표현되는 옵션 구분자·괄호를 같은 키로 맞춘다. */
function normalizeCoverageOptionText(value) {
  return normalizeCoverageText(value)
    .normalize("NFKC")
    .replace(/[／｜＞]/g, (token) => ({ "／": "/", "｜": "|", "＞": ">" })[token])
    .replace(/\s*[\/|>]\s*/g, " ")
    .replace(/[\[\](){}【】]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function createCartOptionMatchKey(productId, optionText) {
  return `${normalizeCoverageText(productId)}::${normalizeCoverageOptionText(optionText) || "0"}`;
}

function toFiniteNumber(value, fallback = 0) {
  const number = Number(value);

  return Number.isFinite(number) ? number : fallback;
}

function toPositivePrice(value) {
  const number = Number(value);

  return Number.isFinite(number) && number > 0 ? number : 0;
}

/**
 * 천유 팝업의 inoPrice/indcPrice 계열은 사이트 내부 필드로 의미가 문서화되어
 * 있지 않다. 따라서 inoPrice만 낱개 기준 후보로 사용하고, boxCountOpt와
 * 짝이 확인되는 할인 단계만 박스 가격 후보로 사용한다. 최소 수량 기준이
 * 더 큰 단계를 먼저 택하되 어떤 값도 소비자가로 추정하지 않고 원시 필드를
 * inventory row에 함께 보존한다.
 */
function normalizeCheonyuPopupPriceFields(row = {}) {
  const addPriceObserved = row.addPriceObserved === true;
  const addPrice = toFiniteNumber(row.addPrice);
  const outerBoxQty = Math.max(0, toFiniteNumber(row.outerBoxQty));
  const boxCountOpt = Math.max(0, toFiniteNumber(row.boxCountOpt));
  const boxCountOpt2 = Math.max(0, toFiniteNumber(row.boxCountOpt2));
  const inoPer = toFiniteNumber(row.inoPer);
  const indcPer = toFiniteNumber(row.indcPer);
  const indcPer2 = toFiniteNumber(row.indcPer2);
  const inoPrice = toPositivePrice(row.inoPrice);
  const indcPrice = toPositivePrice(row.indcPrice);
  const indcPrice2 = toPositivePrice(row.indcPrice2);
  const boxPrice = [
    { minimumQty: boxCountOpt, price: indcPrice, order: 1 },
    { minimumQty: boxCountOpt2, price: indcPrice2, order: 2 },
  ]
    .filter(({ minimumQty, price }) => minimumQty > 0 && price > 0)
    .sort((left, right) =>
      right.minimumQty - left.minimumQty || right.order - left.order,
    )[0]?.price || 0;
  const onePrice = inoPrice;
  const effectivePrice = normalizeEffectivePrice(onePrice, boxPrice);

  return {
    addPriceObserved,
    addPrice,
    outerBoxQty,
    boxCountOpt,
    boxCountOpt2,
    inoPer,
    indcPer,
    indcPer2,
    inoPrice,
    indcPrice,
    indcPrice2,
    onePrice,
    boxPrice,
    effectivePrice,
    hasBoxDiscount: boxPrice > 0 && boxPrice < onePrice,
  };
}

/** 장바구니 가격을 우선하고, 값이 없을 때만 같은 팝업 row 가격으로 보완한다. */
function mergeCheonyuCartAndPopupPriceFields(cartRow, popupRow) {
  const popupFields = normalizeCheonyuPopupPriceFields(popupRow);
  const onePrice = toPositivePrice(cartRow?.onePrice) || popupFields.onePrice;
  const boxPrice = toPositivePrice(cartRow?.boxPrice) || popupFields.boxPrice;
  const effectivePrice =
    toPositivePrice(cartRow?.effectivePrice) ||
    normalizeEffectivePrice(onePrice, boxPrice);

  return {
    ...popupFields,
    onePrice,
    boxPrice,
    effectivePrice,
    hasBoxDiscount: boxPrice > 0 && boxPrice < onePrice,
  };
}

function createCoverageRowKey(row) {
  const productId = normalizeCoverageText(row?.productId);

  if (row?.hasOption !== true) {
    return `${productId}::SINGLE`;
  }

  const optionId = normalizeCoverageText(row?.optionId);
  const optionText = normalizeCoverageOptionText(row?.optionText);
  const hasStableOptionId = optionId && optionId !== "0";
  const optionIdentity = hasStableOptionId
    ? `ID:${optionId}`
    : optionText
      ? `TEXT:${optionText}`
      : "UNKNOWN";

  return `${productId}::OPTION:${optionIdentity}`;
}

function countCoverageRows(rows) {
  const counts = new Map();

  for (const row of rows) {
    const key = createCoverageRowKey(row);
    if (!key || key.startsWith("::")) continue;
    counts.set(key, (counts.get(key) || 0) + 1);
  }

  return counts;
}

function analyzeCheonyuCartCoverage({
  products = [],
  popupOptionRows = [],
  inventoryItems = [],
  unavailableProductIds = [],
} = {}) {
  const unavailableIds = new Set(
    unavailableProductIds.map((productId) => String(productId)),
  );
  const expectedProductIds = Array.from(new Set(
    products
      .map((product) => String(product?.productId || "").trim())
      .filter((productId) => productId && !unavailableIds.has(productId)),
  ));
  const expectedProductIdSet = new Set(expectedProductIds);
  const actualProductIds = Array.from(new Set(
    inventoryItems
      .map((item) => String(item?.productId || "").trim())
      .filter((productId) => expectedProductIdSet.has(productId)),
  ));
  const actualProductIdSet = new Set(actualProductIds);
  const missingProductIds = expectedProductIds.filter(
    (productId) => !actualProductIdSet.has(productId),
  );
  const expectedRows = popupOptionRows.filter((row) =>
    row?.selectedForCart === true &&
    expectedProductIdSet.has(String(row?.productId || "").trim()),
  );
  const actualRows = inventoryItems.filter((row) =>
    expectedProductIdSet.has(String(row?.productId || "").trim()),
  );
  const rowCoverageAvailable = expectedRows.length > 0;
  const expectedRowCounts = countCoverageRows(expectedRows);
  const actualRowCounts = countCoverageRows(actualRows);
  const missingOptionRows = [];
  const extraOptionRows = [];

  if (rowCoverageAvailable) {
    const allRowKeys = new Set([
      ...expectedRowCounts.keys(),
      ...actualRowCounts.keys(),
    ]);

    for (const key of allRowKeys) {
      const expected = expectedRowCounts.get(key) || 0;
      const actual = actualRowCounts.get(key) || 0;

      if (actual < expected) {
        missingOptionRows.push({
          key,
          expected,
          actual,
          missing: expected - actual,
        });
      } else if (actual > expected) {
        extraOptionRows.push({
          key,
          expected,
          actual,
          extra: actual - expected,
        });
      }
    }
  }

  const missingProductIdSet = new Set(missingProductIds);
  const partialProductIds = Array.from(new Set(
    [...missingOptionRows, ...extraOptionRows]
      .map((item) => item.key.split("::", 1)[0])
      .filter((productId) =>
        productId && !missingProductIdSet.has(productId),
      ),
  ));
  const optionCoverageComplete =
    missingOptionRows.length === 0 && extraOptionRows.length === 0;

  return {
    complete: missingProductIds.length === 0,
    optionCoverageComplete,
    expectedProductCount: expectedProductIds.length,
    actualProductCount: actualProductIds.length,
    expectedRowCount: rowCoverageAvailable ? expectedRows.length : null,
    actualRowCount: actualRows.length,
    rowCoverageAvailable,
    expectedProductIds,
    actualProductIds,
    missingProductIds,
    partialProductIds,
    missingOptionRows,
    extraOptionRows,
    unavailableProductIds: Array.from(unavailableIds),
  };
}

/** 상품번호·옵션번호·수량으로 천유 장바구니에 실제로 담는다. */
async function addCheonyuProductsToCart(
  page,
  context,
  config,
  products,
  {
    clearBefore = false,
    onProgress = () => {},
    signal,
  } = {},
) {
  throwIfAborted(signal);

  if (!Array.isArray(products) || products.length < 1) {
    throw new Error("장바구니에 담을 천유 상품이 없습니다.");
  }

  if (clearBefore) {
    onProgress({
      stage: "cart",
      message: "천유 기존 장바구니를 정리하고 있습니다.",
    });
    await clearCartAll(page, context, config, { signal });
  }

  const grouped = groupCheonyuRequestsByProduct(products);
  const productIds = Array.from(grouped.keys());
  const foundProducts = await findCheonyuProductsByIds(
    page,
    productIds,
    config,
    onProgress,
    signal,
  );
  const foundMap = new Map(
    foundProducts.map((product) => [String(product.productId), product]),
  );
  const missingProductIds = productIds.filter(
    (productId) => !foundMap.has(productId),
  );
  const resolvedProducts = productIds.flatMap((productId) => {
    const found = foundMap.get(productId);

    if (!found) {
      return [];
    }

    return [{
      ...found,
      productId,
      cartRequests: grouped.get(productId),
    }];
  });

  if (missingProductIds.length > 0) {
    const message =
      `천유 상품번호 탐색에서 ${missingProductIds.length}개를 찾지 못해 ` +
      `해당 상품만 제외합니다. (${missingProductIds.slice(0, 10).join(", ")})`;
    console.warn(`[WARN] ${message}`);
    onProgress({
      stage: "cart-product-excluded",
      level: "warn",
      message,
      productIds: missingProductIds,
    });
  }

  if (resolvedProducts.length < 1) {
    throw new Error(
      "천유 장바구니 대상 상품을 하나도 찾지 못했습니다. 목록 HTML 구조를 확인해야 합니다.",
    );
  }

  onProgress({
    stage: "cart",
    message: `천유 상품 ${resolvedProducts.length}개를 실제 장바구니에 담고 있습니다.`,
  });

  const addResult = await addProductsFromListPagesToCart(
    page,
    resolvedProducts,
    config,
    onProgress,
    signal,
  );

  return {
    requestedProducts: products,
    resolvedProducts,
    ...addResult,
    unavailableProductIds: Array.from(new Set([
      ...missingProductIds,
      ...(addResult.unavailableProductIds || []).map(String),
    ])),
  };
}

/** 장바구니에서 지정 상품의 재고 row를 읽는다. */
async function probeCheonyuCartStock(
  page,
  context,
  config,
  products,
  {
    probeQty = 999,
    clearAfter = false,
    onProgress = () => {},
    signal,
    popupOptionRows = [],
    unavailableProductIds = [],
  } = {},
) {
  throwIfAborted(signal);

  onProgress({
    stage: "inventory",
    message: "천유 장바구니에서 실제 구매 가능 재고를 파싱하고 있습니다.",
  });

  const unavailableIdSet = new Set(
    unavailableProductIds.map((productId) => String(productId)),
  );
  const targetIds = new Set(
    products
      .map((item) => String(item.productId))
      .filter((productId) => !unavailableIdSet.has(productId)),
  );
  const popupMap = new Map();

  for (const row of popupOptionRows || []) {
    if (row?.selectedForCart !== true) continue;
    const productId = String(row.productId || "").trim();
    const optionText = String(row.optionText || "").trim();
    const key = createCartOptionMatchKey(productId, optionText);

    if (!productId) continue;
    if (!popupMap.has(key)) {
      popupMap.set(key, []);
    }
    popupMap.get(key).push(row);
  }
  const maxReadAttempts = Math.max(
    1,
    Math.min(5, Math.trunc(Number(config.cartCoverageReadAttempts) || 3)),
  );
  const retryDelayMs = Math.max(
    500,
    Math.min(10000, Number(config.cartCoverageRetryDelayMs) || 2000),
  );
  let cartHtml = "";
  let inventoryItems = [];
  let coverage = null;
  const hasRequiredCoverage = (value) => value?.complete &&
    ((config.collectionMode !== "detail" && !["shortTerm", "inventory"].includes(config.collectionKind)) || value.optionCoverageComplete);

  if (targetIds.size < 1) {
    coverage = analyzeCheonyuCartCoverage({
      products,
      popupOptionRows,
      inventoryItems,
      unavailableProductIds,
    });
    return {
      cartHtml,
      inventoryItems,
      clearAfterResult: null,
      probeQty,
      coverage,
    };
  }

  for (let attempt = 1; attempt <= maxReadAttempts; attempt += 1) {
    throwIfAborted(signal);
    cartHtml = await readCartHtml(page, config, { signal });
    const allCartItems = parseCartHtml(cartHtml, {
      ...config,
      cartQty: probeQty,
    }, {
      requireTable: true,
    });
    const popupMatchIndexes = new Map();

    inventoryItems = sortInventoryItems(
      allCartItems
        .filter((item) => targetIds.has(String(item.productId)))
        .map((item) => {
          const productId = String(item.productId || "").trim();
          const optionText = String(item.optionText || "").trim();
          const key = createCartOptionMatchKey(productId, optionText);
          const candidates = popupMap.get(key) || [];
          const candidateIndex = popupMatchIndexes.get(key) || 0;
          const popupRow =
            candidates[candidateIndex] || candidates[candidates.length - 1];

          if (popupRow) {
            popupMatchIndexes.set(key, candidateIndex + 1);
            return {
              ...item,
              ...mergeCheonyuCartAndPopupPriceFields(item, popupRow),
              optionId: popupRow.optionId ?? item.optionId,
              submitOptionId: popupRow.submitOptionId ?? item.submitOptionId,
              hasOption: popupRow.hasOption ?? item.hasOption,
              optionKind: popupRow.optionKind ?? item.optionKind,
              optionClassificationReason: popupRow.optionClassificationReason ?? item.optionClassificationReason,
              productName: popupRow.productName || item.productName,
            };
          }

          return item;
        }),
    );
    coverage = analyzeCheonyuCartCoverage({
      products,
      popupOptionRows,
      inventoryItems,
      unavailableProductIds,
    });

    if (hasRequiredCoverage(coverage)) {
      break;
    }

    const missingPreview = coverage.missingProductIds.slice(0, 10).join(", ");
    console.warn(
      `[WARN] [CHEONYU CART] incomplete coverage ` +
      `${coverage.actualProductCount}/${coverage.expectedProductCount} products ` +
      `(attempt ${attempt}/${maxReadAttempts}), ` +
      `missing ${coverage.missingProductIds.length}` +
      (missingPreview ? ` (${missingPreview})` : ""),
    );

    if (attempt < maxReadAttempts) {
      onProgress({
        stage: "inventory-retry",
        message:
          `장바구니 반영을 재확인하고 있습니다. ` +
          `${coverage.actualProductCount}/${coverage.expectedProductCount}상품`,
        attempt,
        maxAttempts: maxReadAttempts,
        coverage,
      });
      await sleep(retryDelayMs);
    }
  }

  if (!hasRequiredCoverage(coverage)) {
    const expectedRows = coverage?.expectedRowCount;
    const actualRows = coverage?.actualRowCount ?? inventoryItems.length;
    const rowSummary = expectedRows === null
      ? `${actualRows} rows`
      : `${actualRows}/${expectedRows} rows`;
    const missingPreview = (coverage?.missingProductIds || [])
      .slice(0, 10)
      .join(", ");

    const message =
      `천유 장바구니 부분 수집 결과를 유지하고 계속 진행합니다: ` +
      `${coverage?.actualProductCount || 0}/${coverage?.expectedProductCount || 0}상품, ` +
      `${rowSummary}, 누락 상품 ${coverage?.missingProductIds?.length || 0}개, ` +
      `옵션 불일치 ${coverage?.partialProductIds?.length || 0}상품` +
      (missingPreview ? ` (${missingPreview})` : "");
    console.warn(`[WARN] ${message}`);
    onProgress({
      stage: "inventory-partial",
      level: "warn",
      message,
      coverage,
    });
  }

  let clearAfterResult = null;

  if (clearAfter) {
    const cartIds = inventoryItems
      .map((item) => item.cartCheckId || item.inPIDX)
      .filter(Boolean);
    clearAfterResult = await clearCartByCartIds(context, cartIds, config, { signal });
  }

  return {
    cartHtml,
    inventoryItems,
    clearAfterResult,
    probeQty,
    coverage,
  };
}

/** 장바구니 담기와 재고 파싱을 연속 실행한다. */
async function collectCheonyuCartStock(
  page,
  context,
  config,
  products,
  {
    quantity = 999,
    clearBefore = false,
    clearAfter = false,
    onProgress = () => {},
    signal,
  } = {},
) {
  const normalizedProducts = products.map((item) => ({
    ...item,
    quantity: item.quantity || quantity,
  }));

  const addResult = await addCheonyuProductsToCart(
    page,
    context,
    config,
    normalizedProducts,
    {
      clearBefore,
      onProgress,
      signal,
    },
  );
  const bulkResults = (addResult.pageResults || [])
    .map((item) => item.bulkResult)
    .filter(Boolean);
  const popupOptionRows = bulkResults.flatMap(
    (result) => result.popupOptionRows || [],
  );
  const unavailableProductIds = Array.from(new Set(
    [
      ...(addResult.unavailableProductIds || []),
      ...bulkResults.flatMap(
        (result) => result.unavailableProductIds || [],
      ),
    ].map(String),
  ));

  return probeCheonyuCartStock(
    page,
    context,
    config,
    normalizedProducts,
    {
      probeQty: quantity,
      clearAfter,
      onProgress,
      signal,
      popupOptionRows,
      unavailableProductIds,
    },
  );
}

function createCheonyuPopupInventoryItems({
  products = [],
  popupOptionRows = [],
  directProductIds = [],
  config = {},
} = {}) {
  const directProductIdSet = new Set(directProductIds.map((id) => String(id)));
  const productMap = new Map(
    products.map((product) => [String(product.productId || ""), product]),
  );
  const inventoryMap = new Map();

  for (const row of popupOptionRows) {
    const productId = String(row.productId || "");
    if (!directProductIdSet.has(productId) || row.complete !== true || row.optionKind === "unknown") continue;

    const product = productMap.get(productId) || {};
    const optionId = String(row.optionId ?? "0") || "0";
    const submitOptionId = String(row.submitOptionId ?? optionId) || optionId;
    const optionText = String(row.optionText || "").trim();
    const inventoryKey = `${productId}::${optionId}::${submitOptionId}::${optionText}`;
    const maxStock = Math.max(0, Math.trunc(Number(row.maxStock) || 0));
    const stockStatus =
      row.stockStatus || (maxStock > 0 ? "IN_STOCK" : "OUT_OF_STOCK");
    const priceFields = normalizeCheonyuPopupPriceFields(row);

    inventoryMap.set(inventoryKey, {
      sourceMall: config.mall || "cheonyu",
      categoryCode: config.category,
      cartCheckId: "",
      inPIDX: "",
      productId,
      barcode: product.barcode || null,
      productUrl: product.productUrl || "",
      productName: row.productName || product.productName || "",
      normalizedName:
        product.normalizedName ||
        row.productName ||
        product.productName ||
        "",
      optionText,
      hasOption: row.hasOption === true,
      ...(row.optionKind && { optionKind: row.optionKind, optionClassificationReason: row.optionClassificationReason }),
      optionId,
      submitOptionId,
      requestedQty: Math.max(0, Math.trunc(Number(row.requestedQty) || 0)),
      maxStock,
      stockStatus,
      stockLimited: false,
      porderMinus: String(row.porderMinus || ""),
      isSoldOut: maxStock <= 0 || stockStatus === "OUT_OF_STOCK",
      msg: row.disabled === true ? "옵션 선택 비활성화" : "",
      rowSource: "popup-max-stock",
      ...priceFields,
    });
  }

  return Array.from(inventoryMap.values());
}

/** 재고 팝업의 품절 옵션을 보존하면서 장바구니에서 확인한 재고를 합친다. */
function mergeCheonyuDetailInventoryItems(popupItems = [], cartItems = []) {
  const keyFor = (row) => {
    const optionId = String(row.optionId ?? "0");
    const optionKey = row.hasOption === true && (!optionId || optionId === "0")
      ? `missing:${row.submitOptionId || ""}:${normalizeCoverageOptionText(row.optionText)}`
      : optionId;
    return `${row.productId}::${optionKey}`;
  };
  const rows = new Map(popupItems.map((row) => [keyFor(row), {
    ...row,
    // 팝업에 있는 상품 대표 바코드를 옵션 바코드로 사용하지 않는다.
    ...(row.hasOption === true ? { barcode: null } : {}),
  }]));
  for (const row of cartItems) {
    const key = keyFor(row);
    rows.set(key, { ...rows.get(key), ...row });
  }
  return Array.from(rows.values());
}

/** 상품 상세 정보 팝업의 바코드를 옵션 ID로 연결하고 재고 관측값을 보존한다. */
function mergeCheonyuOptionBarcodes(inventoryItems = [], detailItems = []) {
  const detailOptions = new Map();
  for (const detail of detailItems) {
    if (detail.detailError || !detail.productId) continue;
    for (const { optionId, optionName, barcode } of detail.detailOptionBarcodes || []) {
      detailOptions.set(`${detail.productId}::${optionId}`, {
        sourceMall: detail.sourceMall || "cheonyu",
        categoryCode: detail.categoryCode,
        productId: String(detail.productId),
        productUrl: detail.productUrl,
        productName: detail.productName,
        hasOption: true,
        optionId,
        optionText: optionName,
        barcode: barcode || null,
        ...(detail.isSoldOut === true ? { isSoldOut: true } : {}),
        rowSource: "detail-option-barcode",
      });
    }
  }

  const inventoryKeys = new Set();
  const merged = inventoryItems.map((row) => {
    if (row.hasOption !== true) return row;
    const key = `${row.productId}::${row.optionId}`;
    inventoryKeys.add(key);
    return { ...row, barcode: detailOptions.get(key)?.barcode ?? null };
  });
  for (const [key, row] of detailOptions) {
    if (!inventoryKeys.has(key)) merged.push(row);
  }
  return merged;
}

module.exports = {
  mergeCheonyuDetailInventoryItems,
  mergeCheonyuOptionBarcodes,
  createCartOptionMatchKey,
  addCheonyuProductsToCart,
  analyzeCheonyuCartCoverage,
  collectCheonyuCartStock,
  createCheonyuPopupInventoryItems,
  groupCheonyuRequestsByProduct,
  probeCheonyuCartStock,
};
