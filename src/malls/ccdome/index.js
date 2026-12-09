// src/malls/ccdome/index.js
// 목적: 과자생각 상품 목록·판매 상태·상세정보 수집 흐름과 브라우저 세션 및 결과 집계를 관리한다.

const { performance } = require("node:perf_hooks");
const { chromium } = require("rebrowser-playwright");
const {
  bindAbortToBrowser,
  installDialogAutoAccept,
  getLightweightLaunchArgs,
  installLightweightNetworkPolicy,
} = require("../../utils/browser");
const {
  formatMs,
  getMemoryMb,
  throwIfAborted,
} = require("../../utils/common");
const {
  buildAvailabilityInventory,
  buildAvailabilitySummaries,
} = require("../../utils/inventory");
const { createNetworkUsageTracker } = require("../../utils/network-usage");
const { registerDiagnosticContext } = require("../../utils/collection-diagnostics");
const { collectCcdomeDetails } = require("./detail");
const { collectCcdomeProducts, loginCcdome } = require("./site");

/** 과자생각 전체·판매중·품절·상세 상품 수집을 실행한다. */
async function runCcdome(
  config,
  {
    browserType = chromium,
    onProgress = () => { },
    onCycleArchive,
    onDetailPage,
    signal,
  } = {},
) {
  const startedAt = performance.now();
  const memoryStart = getMemoryMb();
  let browser = null;
  let context = null;
  let releaseAbort = () => { };
  const networkUsageTracker = createNetworkUsageTracker({
    label: "과자생각 수집",
  });
  const directUsage = {
    proxyProfileName: "직접 연결",
  };
  const ensureNotAborted = () => throwIfAborted(signal);

  try {
    ensureNotAborted();
    onProgress({
      stage: "starting",
      message: "과자생각 브라우저를 준비하고 있습니다.",
    });

    browser = await browserType.launch({
      headless: config.headless,
      args: getLightweightLaunchArgs(config),
    });
    releaseAbort = bindAbortToBrowser(signal, browser);
    ensureNotAborted();

    context = await browser.newContext({
      viewport: config.viewport,
      userAgent: config.userAgent,
    });
    registerDiagnosticContext(context, { proxyProfileName: "직접 연결" });
    await networkUsageTracker.trackContext(context, directUsage);

    await installLightweightNetworkPolicy(context, {
      showBrowser: config.showBrowser,
      blockImages: config.blockImages,
    });

    const page = await context.newPage();
    await networkUsageTracker.trackPage(page, directUsage);

    installDialogAutoAccept(page);

    onProgress({
      stage: "login",
      message: "과자생각에 로그인하고 있습니다.",
    });
    await loginCcdome(page, config);
    ensureNotAborted();

    const result = await collectCcdomeProducts(
      page,
      config,
      (progress) => {
        onProgress({
          ...progress,
          elapsedMs: performance.now() - startedAt,
        });
      },
      signal,
      async ({ pageNo, products, pageRange }) => {
        if (typeof onCycleArchive === "function") {
          await onCycleArchive({ cycleNo: pageNo, products, pageRange,
            inventoryItems: buildAvailabilityInventory(products) });
        }
      },
    );

    ensureNotAborted();

    const detailTargetCount =
      config.collectionMode === "detail"
        ? result.allProducts.length
        : 0;

    const inventoryItems = buildAvailabilityInventory(result.allProducts);
    const productSummaries = buildAvailabilitySummaries(result.allProducts);
    let detailItems = [];

    if (config.collectionMode === "detail") {
      onProgress({
        stage: "detail",
        message: "과자생각 상품 상세페이지 정보를 수집하고 있습니다.",
        pageRange: result.pageRange,
        detectedTotalProductCount:
          result.pageRange.detectedTotalProductCount,
        collectedProductCount: result.allProducts.length,
        targetProductCount: result.activeProducts.length,
        productSummaryCount: productSummaries.length,
        soldOutProductCount: result.soldOutProducts.length,
        detailTargetCount,
        currentDetailIndex: 0,
        elapsedMs: performance.now() - startedAt,
      });

      detailItems = await collectCcdomeDetails(
        page,
        result.allProducts,
        config,
        (progress) => {
          onProgress({
            ...progress,
            elapsedMs: performance.now() - startedAt,
          });
        },
        signal,
        typeof onDetailPage === "function"
          ? ({ pageNo, products, detailItems }) => onDetailPage({
            pageNo, products, detailItems, pageRange: result.pageRange,
            inventoryItems: buildAvailabilityInventory(products),
          })
          : null,
      );

      ensureNotAborted();
    }

    onProgress({
      stage: "summarizing",
      message: "재고 상태와 상품 요약을 생성하고 있습니다.",
      pageRange: result.pageRange,
      detectedTotalProductCount: result.pageRange.detectedTotalProductCount,
      collectedProductCount: result.allProducts.length,
      targetProductCount: result.activeProducts.length,
      productSummaryCount: result.allProducts.length,
      soldOutProductCount: result.soldOutProducts.length,
      elapsedMs: performance.now() - startedAt,
    });

    const elapsedMs = performance.now() - startedAt;
    const fullRangeCollected =
      result.pageRange.pageStart === 1 &&
      result.pageRange.collectedLastPage === result.pageRange.pageEnd &&
      result.pageRange.stopReason === "completed-range";
    const detectedTotalProductCount = result.pageRange.detectedTotalProductCount;

    const summary = {
      mall: config.mall,
      mallLabel: config.mallLabel,
      category: config.category,
      collectionMode: config.collectionMode,
      detailTargetCount,
      detailItemCount: detailItems.length,
      startedAt: new Date(Date.now() - elapsedMs).toISOString(),
      finishedAt: new Date().toISOString(),
      elapsedMs: +elapsedMs.toFixed(2),
      elapsedText: formatMs(elapsedMs),
      memoryStart,
      memoryEnd: getMemoryMb(),
      pageRange: result.pageRange,
      collectedPages: result.pageResults.map((item) => item.page),
      detectedTotalProductCount,
      collectedProductCount: result.allProducts.length,
      targetProductCount: result.activeProducts.length,
      productSummaryCount: productSummaries.length,
      inventoryRowCount: inventoryItems.length,
      imageBackedProductCount: result.pageResults.reduce(
        (sum, item) => sum + Number(item.imageBackedProductCount || 0),
        0,
      ),
      detailItemCount: detailItems.length,
      soldOutProductCount: result.soldOutProducts.length,
      countMatched:
        detectedTotalProductCount != null && fullRangeCollected
          ? detectedTotalProductCount === result.allProducts.length
          : null,
    };

    onProgress({
      stage: "completed",
      message: "과자생각 수집이 완료되었습니다.",
      pageRange: result.pageRange,
      detectedTotalProductCount,
      collectedProductCount: summary.collectedProductCount,
      targetProductCount: summary.targetProductCount,
      productSummaryCount: summary.productSummaryCount,
      soldOutProductCount: summary.soldOutProductCount,
      elapsedMs,
      elapsedText: summary.elapsedText,
    });

    return {
      summary,
      inventoryItems,
      productSummaries,
      products: result.allProducts,
      activeProducts: result.activeProducts,
      soldOutProducts: result.soldOutProducts,
      detailItems,
      debugFiles: result.debugFiles,
    };
  } finally {
    releaseAbort();
    if (context) await context.close().catch(() => null);
    if (browser) await browser.close().catch(() => null);
    await networkUsageTracker.finishAndLog();
  }
}

module.exports = {
  run: runCcdome,
  runCcdome,
};
