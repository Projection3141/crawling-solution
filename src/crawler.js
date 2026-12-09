// src/crawler.js
// 목적: 쇼핑몰별 상품 수집부터 결과 정규화·번역·아카이브 및 파일 저장까지 전체 흐름을 조율한다.

const path = require("node:path");
const { toSafeConfig } = require("./config");
const { throwIfAborted } = require("./utils/common");
const { createDetailCheckpointWriter, writeJsonAtomically, getCompletedCyclePages } = require("./utils/detail-checkpoint");
const { createListCheckpointWriter } = require("./utils/list-checkpoint");
const { keepConsumerPrices, TRADE_PRICE_FIELDS } = require("./utils/consumer-price");
const { keepInventoryData, INVENTORY_FIELDS } = require("./utils/inventory-only");
const {
  createRunFiles,
  saveCsv,
  writeJson,
  writeText,
} = require("./utils/files");
const {
  translateResultData,
} = require("../translate/translate");
const {
  createConversionSnapshot,
} = require("../translate/convert");
const {
  createBackendProducts,
} = require("./utils/backend-product");
const {
  readProductArchive,
  updateProductArchive,
  lookupArchiveProducts,
} = require("./utils/product-archive");
const { getProductSourceMall } = require("./utils/product-schema");
const { isFullCatalogRequested, getCompletedFullCatalogScan } = require("./utils/full-catalog-scan");
const {
  observeDetailProducts,
  recordDetailOutcomes,
  getPendingNewProductTranslations,
} = require("./utils/detail-collection-state");

const ADAPTERS = {
  cheonyu: require("./malls/cheonyu"),
  ccdome: require("./malls/ccdome"),
};

const CSV_HEADERS = {
  inventory: [
    "sourceMall",
    "categoryCode",
    "productId",
    "productName",
    "brandHint",
    "categoryHint",
    "optionText",
    "barcode",
    "hasOption",
    "requestedQty",
    "maxStock",
    "stockStatus",
    "stockLimited",
    "onePrice",
    "boxPrice",
    "effectivePrice",
    "hasBoxDiscount",
    "packageQty",
    "packageUnit",
    "packageText",
    "isSoldOut",
    "msg",
    "productUrl",
  ],
  summary: [
    "sourceMall",
    "categoryCode",
    "productId",
    "productName",
    "brandHint",
    "categoryHint",
    "stockStatus",
    "totalStock",
    "minStock",
    "maxStock",
    "rowCount",
    "optionCount",
    "hasOptions",
    "limitedRowCount",
    "lowStockRowCount",
    "outOfStockRowCount",
    "priceMin",
    "priceMax",
    "hasBoxDiscount",
    "packageQty",
    "packageUnit",
    "packageText",
    "isSoldOut",
    "optionNames",
    "productUrl",
  ],
  products: [
    "sourceMall",
    "categoryCode",
    "page",
    "index",
    "productId",
    "productName",
    "brandHint",
    "categoryHint",
    "isSoldOut",
    "saleStatus",
    "price",
    "priceText",
    "consumerPrice",
    "listMaxStock",
    "listPorderMinus",
    "packageQty",
    "packageUnit",
    "packageText",
    "productUrl",
    "imageUrl",
  ],
  details: [
    "sourceMall",
    "categoryCode",
    "productId",
    "productUrl",
    "productName",
    "brandHint",
    "categoryHint",
    "categoryDepth1",
    "categoryDepth2",
    "categoryDepth3",
    "categoryDepth4",
    "categoryDepth5",
    "categoryId",
    "special",
    "productNo",
    "barcode",
    "outerBoxText",
    "outerBoxQty",
    "consumerPrice",
    "manufacturer",
    "material",
    "packageSize",
    "weight",
    "origin",
    "certification",
    "warehouse",
    "targetAge",
    "warranty",
    "asContact",
    "my3plAvailable",
    "my3plInboundFee",
    "my3plOutboundFee",
    "my3plStorageFee",
    "packageQty",
    "packageUnit",
    "packageText",
    "thumbnailImageUrlsText",
    "introImageUrlsText",
    "detailOptions",
    "detailError",
  ],
};

/** 번역 입력에 사용할 상품·옵션 row를 생성한다. */
function createTranslationInput(result, collectionMode, collectedProducts) {
  const inventoryItems = Array.isArray(result.inventoryItems)
    ? result.inventoryItems
    : [];
  const products = Array.isArray(result.products)
    ? result.products
    : [];
  const detailItems = Array.isArray(result.detailItems)
    ? result.detailItems
    : [];
  const sourceItems =
    collectionMode === "detail" && detailItems.length > 0
      ? detailItems
      : products;
  const sourceMap = new Map(
    sourceItems
      .map((item) => [
        String(item?.productId || item?.id || item?.productNo || "").trim(),
        item,
      ])
      .filter(([id]) => Boolean(id)),
  );
  const specsById = new Map(collectedProducts.map(product => [product.id, product.specs]));
  const inventoryIds = new Set();
  const rows = [];

  for (const item of inventoryItems) {
    const productId = String(item?.productId || "").trim();

    if (!productId) {
      continue;
    }

    if (collectionMode === "detail" && !sourceMap.has(productId)) {
      continue;
    }

    const specs = !inventoryIds.has(productId) && specsById.get(productId);
    inventoryIds.add(productId);
    const sourceItem = sourceMap.get(productId) || {};
    const normalizedName = String(
      collectionMode === "detail"
        ? sourceItem?.normalizedName ||
          sourceItem?.nameKo ||
          sourceItem?.productName ||
          item?.normalizedName ||
          item?.nameKo ||
          item?.productName ||
          ""
        : item?.normalizedName ||
          item?.nameKo ||
          sourceItem?.normalizedName ||
          sourceItem?.nameKo ||
          sourceItem?.productName ||
          item?.productName ||
          "",
    ).trim();

    rows.push({
      ...item,
      productId,
      normalizedName,
      descriptionKo: sourceItem.descriptionKo || item.descriptionKo,
      ...(specs?.length ? { specs } : {}),
    });
  }

  /** 재고 row가 없는 품절·장바구니 불가 상품도 상품명 번역 대상으로 남긴다. */
  for (const [productId, item] of sourceMap) {
    if (inventoryIds.has(productId)) {
      continue;
    }

    rows.push({
      ...item,
      productId,
      specs: specsById.get(productId) || item.specs,
      normalizedName: String(
        item?.normalizedName ||
          item?.nameKo ||
          item?.productName ||
          "",
      ).trim(),
      options: Array.isArray(item?.options)
        ? item.options
        : undefined,
      hasOption:
        Array.isArray(item?.options) &&
        item.options.length > 0,
      optionId: "0",
      optionText: "",
    });
  }

  return {
    inventoryItems: rows,
  };
}

/** 선택한 쇼핑몰 adapter를 실행하고 공통 CSV/JSON 파일을 저장한다. */
async function runCollection(config, options) {
  if (config.mall === "cheonyu" && config.collectionKind === "changes" && config.changeType === "soldOut") {
    const { withSoldOutCheckpoint } = require("./utils/sold-out-checkpoint");
    return withSoldOutCheckpoint(config, options, checkpoint => runCollectionAttempt(config, options, checkpoint));
  }
  return runCollectionAttempt(config, options);
}

async function runCollectionAttempt(
  config,
  { runId, onProgress = () => { }, signal, openAi, browserType, workerConfigs, popularSurplusSnapshot, onWorkerLoginTimeout },
  soldOutCheckpoint,
) {
  throwIfAborted(signal);
  const collectedData = config.inventoryOnly ? keepInventoryData : config.consumerPriceOnly
    ? keepConsumerPrices : value => value;
  const csvHeaders = config.inventoryOnly
    ? Object.fromEntries(Object.entries(CSV_HEADERS).map(([name, fields]) =>
      [name, Array.from(new Set([...fields.filter(field => INVENTORY_FIELDS.has(field)), "optionId"]))]))
    : config.consumerPriceOnly
    ? Object.fromEntries(Object.entries(CSV_HEADERS).map(([name, fields]) =>
      [name, fields.filter(field => !TRADE_PRICE_FIELDS.has(field))])) : CSV_HEADERS;

  const adapter = ["inventory", "newProducts", "changes"].includes(config.collectionKind)
    ? { run: require("./malls/cheonyu/lifecycle-collection").runCheonyuLifecycle }
    : config.anonymousCollection
    ? { run: require("./malls/cheonyu/public-collection").runCheonyuPublic }
    : ADAPTERS[config.mall];

  if (!adapter) {
    throw new Error(`수집 adapter가 없습니다: ${config.mall}`);
  }

  const files = createRunFiles(config.baseOutDir, config.mall, runId);
  const stockArchiveSource = config.saleStatusOnly ? "sale-status" : "inventory";
  const saleStatusRows = products => products.map(product => ({ id: product.id, sourceMall: product.sourceMall, saleStatus: product.saleStatus }));
  const catalogScanStartedAt = new Date().toISOString();
  // 실행 중 새로 추가된 상품을 오인하지 않도록 시작 시점의 동일 쇼핑몰 상품만 비교한다.
  const missingProductCandidates = !config.inventoryOnly && isFullCatalogRequested(config)
    ? Object.values((await readProductArchive()).products)
      .filter((product) => getProductSourceMall(product) === config.mall)
      .map((product) => String(product.id))
    : [];
  throwIfAborted(signal);
  const cycleArchivedProducts = new Map();
  const generalSavedPages = new Set();
  const missingWholesalePriceIds = new Set();
  const missingConsumerPriceIds = new Set();
  let conversionSnapshotPromise = null;
  const getRunConversionSnapshot = () => {
    if (!conversionSnapshotPromise) {
      conversionSnapshotPromise = createConversionSnapshot({ signal }).catch((error) => {
        throwIfAborted(signal);
        onProgress({ stage: "exchange-rate", level: "warn",
          message: `환율 조회 실패: 원화 수집값은 저장하고 엔화 환산은 다음 실행에서 재시도합니다. ${error.message}` });
        return null;
      });
    }

    return conversionSnapshotPromise;
  };

  const saveGeneralCheckpoint = async ({ completedPages, pageRange, coverage, soldOutPage, cycleNo }) => {
    await writeJsonAtomically(files.resultJson, Array.from(cycleArchivedProducts.values()));
    if (soldOutPage) await soldOutCheckpoint.savePage(cycleNo, pageRange, soldOutPage);
    for (const pageNo of completedPages) generalSavedPages.add(pageNo);
    const savedPages = Array.from(generalSavedPages).sort((a, b) => a - b);
    const pageStart = Number(pageRange?.pageStart) || Number(config.pageStart) || 1;
    const pageEnd = Number(pageRange?.pageEnd) || Number(config.pageEnd) || savedPages.at(-1) || pageStart;
    const reverse = config.mall === "cheonyu" && config.collectionKind !== "changes" && config.pageOrder === "reverse";
    let savedThroughPage = null;
    for (let candidate = reverse ? pageEnd : pageStart;
      reverse ? candidate >= pageStart : candidate <= pageEnd;
      candidate += reverse ? -1 : 1) {
      if (!generalSavedPages.has(candidate)) break;
      savedThroughPage = candidate;
    }
    const savedCheckpoint = {
      phase: "general", pageStart, pageEnd, pageOrder: reverse ? "desc" : "asc",
      savedThroughPage, savedPages, outputDirectory: files.runDir,
      ...(coverage?.partialPage && { partialPage: coverage.partialPage, missingProductIds: coverage.missingProductIds }),
      files: { result: files.resultJson },
    };
    await writeJsonAtomically(path.join(files.runDir, "general-checkpoint.json"), savedCheckpoint);
    return savedCheckpoint;
  };

  const onCycleArchive = async ({
      cycleNo,
      products = [],
      inventoryItems = [],
      coverage = null,
      pageRange = null,
      completedPages,
      cumulativeCounts,
      soldOutPageProducts,
      resumedArchivedProducts,
    } = {}) => {
      throwIfAborted(signal);
      if (resumedArchivedProducts) {
        for (const product of resumedArchivedProducts) cycleArchivedProducts.set(product.id, product);
        const savedCheckpoint = await saveGeneralCheckpoint({ pageRange, completedPages });
        const resumedPageCount = completedPages.length;
        onProgress({ stage: "sold-out-resume", pageRange, resumedPageCount, savedCheckpoint,
          message: `품절 확인에서 저장을 마친 ${resumedPageCount}페이지를 불러왔습니다.` });
        return;
      }
      products = collectedData(products);
      inventoryItems = collectedData(inventoryItems);
      const cycleArchiveProducts = await createBackendProducts({
        saleStatusOnly: config.saleStatusOnly,
        inventoryOnly: config.inventoryOnly,
        consumerPriceOnly: config.consumerPriceOnly,
        collectionMode: "general",
        products,
        inventoryItems,
        detailItems: [],
        translatedItems: [],
        lowStockThreshold: Number(config.lowStockThreshold) || 10,
      });
      if (config.mall === "cheonyu" && !config.inventoryOnly) {
        for (const product of cycleArchiveProducts) {
          if (config.consumerPriceOnly || product.wholesalePrice > 0 || product.inventoryUnavailable) {
            missingWholesalePriceIds.delete(product.id);
          } else {
            missingWholesalePriceIds.add(product.id);
          }
          if (product.originalPrice > 0) {
            missingConsumerPriceIds.delete(product.id);
          } else {
            missingConsumerPriceIds.add(product.id);
          }
        }
        if (missingWholesalePriceIds.size > 0) {
          onProgress({ stage: "price-observation", level: "warn",
            missingWholesalePriceCount: missingWholesalePriceIds.size,
            message: `천유 ${missingWholesalePriceIds.size}개 상품의 낱개 도매가를 확인하지 못했습니다. 기존 가격은 유지하며 다음 일반 수집에서 재확인합니다.` });
        }
        if (missingConsumerPriceIds.size > 0) {
          onProgress({ stage: "price-observation", level: "warn",
            missingConsumerPriceCount: missingConsumerPriceIds.size,
            message: `천유 ${missingConsumerPriceIds.size}개 상품의 목록 소비자가를 확인하지 못했습니다. 기존 소비자가와 엔화 환산값은 유지하며 다음 수집에서 재확인합니다.` });
        }
      }
      const cycleConversion = !config.inventoryOnly && cycleArchiveProducts.length > 0
        ? await getRunConversionSnapshot()
        : null;
      const archiveUpdate = await updateProductArchive(
        cycleArchiveProducts,
        {
          source: config.inventoryOnly ? stockArchiveSource : "general",
          conversion: cycleConversion,
        },
      );
      const detailStateObservation = config.mall === "cheonyu" && !config.inventoryOnly
        ? await observeDetailProducts({ mall: config.mall, products })
        : { pendingProductIds: [], path: null };

      const archivedProducts = (config.saleStatusOnly ? saleStatusRows(archiveUpdate.currentProducts)
        : config.inventoryOnly ? cycleArchiveProducts : archiveUpdate.currentProducts) || [];
      for (const product of archivedProducts) {
        const productId = String(product?.id || product?.productId || "").trim();
        if (productId) cycleArchivedProducts.set(productId, product);
      }
      const savedCheckpoint = await saveGeneralCheckpoint({
        completedPages: completedPages ?? getCompletedCyclePages(products, pageRange),
        pageRange, coverage, cycleNo,
        soldOutPage: soldOutCheckpoint && soldOutPageProducts
          ? { products: soldOutPageProducts, archivedProducts } : null,
      });

      const result = {
        cycleNo,
        productCount: cycleArchiveProducts.length,
        inventoryRowCount: inventoryItems.length,
        missingProductCount: coverage?.missingProductIds?.length || 0,
        optionMismatchProductCount: coverage?.partialProductIds?.length || 0,
        archiveNewProductCount: archiveUpdate.stats.newProductCount,
        archiveUpdatedProductCount: archiveUpdate.stats.updatedProductCount,
        archiveChangedFieldCount: archiveUpdate.stats.changedFieldCount,
        archivePath: archiveUpdate.archivePath,
        pendingDetailProductCount:
          detailStateObservation.pendingProductIds.length,
        detailStatePath: detailStateObservation.path,
      };

      onProgress({
        stage: "cycle-archived",
        message:
          `${config.mallLabel || config.mall} ${cycleNo}차 ${cycleArchiveProducts.length}개 상품의 ` +
          `${config.saleStatusOnly ? "품절 상태 저장" : config.inventoryOnly ? "재고 저장" : config.collectionKind === "shortTerm" ? "단기 갱신 저장" : "일반 수집 아카이빙"}을 완료했습니다.`,
        cycleNo,
        pageRange,
        savedCheckpoint,
        ...result,
        ...cumulativeCounts,
      });
      return result;
    };
  const detailCheckpointWriter = createDetailCheckpointWriter({
    config, files, createBackendProducts, updateProductArchive,
    getConversionSnapshot: getRunConversionSnapshot,
    getGeneralProducts: () => Array.from(cycleArchivedProducts.values()),
    onProgress,
  });
  const listCheckpointWriter = createListCheckpointWriter({ config, files, onProgress });
  const newProductTranslationRunId = config.collectionKind === "newProducts" && openAi?.apiKey ? runId : null;
  const adapterResult = await adapter.run(config, {
    browserType,
    workerConfigs,
    onWorkerLoginTimeout,
    popularSurplusSnapshot,
    soldOutResume: soldOutCheckpoint?.resume,
    deferDetailSuccess: Boolean(openAi?.apiKey),
    newProductTranslationRunId,
    onProgress,
    onCycleArchive,
    onListPage: config.inventoryOnly ? null : (pageResult) => listCheckpointWriter.savePage(collectedData(pageResult)),
    onDetailPage: (pageResult) => detailCheckpointWriter.savePage(collectedData(pageResult)),
    signal,
  });
  const restockCheckpoint = adapterResult.restockCheckpoint;
  const result = collectedData(adapterResult);
  if (config.consumerPriceOnly && result.debugFiles) delete result.debugFiles["debug-cart.html"];
  result.summary.collectionKind = config.collectionKind;
  result.summary.missingWholesalePriceCount = missingWholesalePriceIds.size;

  throwIfAborted(signal);

  const safeConfig = toSafeConfig(config);
  const rawPayload = {
    summary: {
      ...result.summary,
      config: safeConfig,
    },
    inventoryItems: result.inventoryItems,
    productSummaries: result.productSummaries,
    products: result.products,
    activeProducts: result.activeProducts || undefined,
    soldOutProducts: result.soldOutProducts || undefined,
    popupOptionItems: result.popupOptionItems || undefined,
  };

  onProgress({
    stage: "saving",
    message: "CSV와 수집 결과를 정리하고 있습니다.",
    pageRange: result.summary.pageRange,
    detectedTotalProductCount: result.summary.detectedTotalProductCount,
    collectedProductCount: result.summary.collectedProductCount,
    targetProductCount: result.summary.targetProductCount,
    productSummaryCount: result.summary.productSummaryCount,
    soldOutProductCount: result.summary.soldOutProductCount,
    elapsedMs: result.summary.elapsedMs,
  });

  throwIfAborted(signal);

  saveCsv(files.inventoryCsv, csvHeaders.inventory, result.inventoryItems);
  saveCsv(files.summaryCsv, csvHeaders.summary, result.productSummaries);
  saveCsv(files.productsCsv, csvHeaders.products, result.products);

  if (result.detailItems?.length) {
    saveCsv(files.detailsCsv, csvHeaders.details, result.detailItems);
  }

  for (const [fileName, content] of Object.entries(result.debugFiles || {})) {
    if (!content) continue;
    writeText(path.resolve(files.runDir, path.basename(fileName)), content);
  }
  

  const isDetailCollection = config.collectionMode === "detail";
  const includeDetailOptionStock = config.collectionKind === "newProducts";
  const pendingTranslations = newProductTranslationRunId && config.newProductScope === "recentMonths"
    ? await getPendingNewProductTranslations(result.products, result.detailItems) : [];
  const shouldTranslate = isDetailCollection && (result.detailItems?.length > 0 || pendingTranslations.length > 0) &&
    (!config.collectionKind || Boolean(openAi?.apiKey));
  const translatedResultPath = shouldTranslate
    ? path.resolve(files.runDir, "result_translated.json")
    : null;
  let translationResult = {
    translatedItems: [],
    skippedOptions: [],
  };

  let collectedProducts = [];
  // 번역 API 장애와 무관하게 이미 수집한 가격·이미지·스펙을 먼저 보존한다.
  if (isDetailCollection && (result.detailItems || []).length > 0) {
    collectedProducts = await createBackendProducts({
      consumerPriceOnly: config.consumerPriceOnly,
      collectionMode: "detail", products: result.products || [],
      inventoryItems: result.inventoryItems || [], detailItems: result.detailItems,
      lowStockThreshold: Number(config.lowStockThreshold) || 10,
    });
    const collectedArchive = await updateProductArchive(collectedProducts, {
      source: "detail", includeDetailOptionStock, conversion: await getRunConversionSnapshot(),
    });
    writeJson(files.resultJson, collectedArchive.currentProducts);
    writeJson(files.detailResultJson, collectedArchive.currentProducts);
  }

  if (shouldTranslate) {
    const translationInput = result.detailItems?.length ? createTranslationInput(result, config.collectionMode, collectedProducts)
      : { inventoryItems: [] };
    for (const { product } of pendingTranslations) translationInput.inventoryItems.push(product);

    onProgress({
      stage: "translating",
      message: pendingTranslations.length ? `상품 정보를 번역하고 있습니다. 저장한 원문 ${pendingTranslations.length}건의 번역을 재개합니다.`
        : "상품 정보를 번역하고 있습니다.",
      pageRange: result.summary.pageRange,
      detectedTotalProductCount: result.summary.detectedTotalProductCount,
      collectedProductCount: result.summary.collectedProductCount,
      targetProductCount: result.summary.targetProductCount,
      productSummaryCount: result.summary.productSummaryCount,
      soldOutProductCount: result.summary.soldOutProductCount,
      elapsedMs: result.summary.elapsedMs,
    });

    throwIfAborted(signal);

    translationResult = await translateResultData(
      translationInput,
      {
        outputPath: translatedResultPath,
        signal,
        collectionMode: config.collectionMode,
        sourceMall: config.mall,
        openAi,
        expectedTranslationSources: new Map(pendingTranslations.map(({ product }) => [product.id, product])),
      },
    );
  }

  const translatedData = translationResult.translatedItems;
  const translatedIds = new Set(translatedData.map(product => product.id));
  const resumedTranslations = pendingTranslations.filter(({ product }) => translatedIds.has(product.id));
  if (includeDetailOptionStock) {
    rawPayload.summary.resumedTranslationCount = resumedTranslations.length;
    rawPayload.summary.deferredTranslationCount = pendingTranslations.length - resumedTranslations.length;
    if (rawPayload.summary.deferredTranslationCount) onProgress({ stage: "translating", level: "warn",
      message: `원문이 변경된 상품 ${rawPayload.summary.deferredTranslationCount}건은 다음 번역 실행에서 다시 확인합니다.` });
  }

  // ---1차 검수 완---
  // console.log("result.products", result.products);
  // console.log("result.detailItems", result.detailItems);

  /** 일반/상세 모두 동일한 백엔드 상품 타입으로 변환한다. */
  // 번역기는 이미 아카이브에 저장했다. 이후에 갱신된 번역을 수집 결과로 덮어쓰지 않는다.
  const backendProducts = await createBackendProducts({
    saleStatusOnly: config.saleStatusOnly,
    inventoryOnly: config.inventoryOnly,
    consumerPriceOnly: config.consumerPriceOnly,
    collectionMode: config.collectionMode,
    products: result.products || [],
    inventoryItems: result.inventoryItems || [],
    detailItems: result.detailItems || [],
    lowStockThreshold: Number(config.lowStockThreshold) || 10,
  });

  throwIfAborted(signal);

  /**
   * Use one exchange-rate/time snapshot for every product in this run.
   * The archive converts each price observed in this collection after merging:
   * wholesalePrice → yenWholesalePrice, originalPrice → yenOriginalsalePrice
   * independently of collection timestamps. Unobserved prices retain their conversions.
   */
  const needsConversion =
    !config.inventoryOnly && (backendProducts.length > 0 || cycleArchivedProducts.size > 0);
  const conversion = needsConversion
    ? await getRunConversionSnapshot()
    : null;

  throwIfAborted(signal);

  /**
   * 일반·상세·번역 결과를 productId와 optionId 기준으로 통합한다.
   * 현재 수집에서 비어 있는 필드는 기존 archive 값을 유지한다.
   */
  const completedFullCatalogScan = config.inventoryOnly ? null : getCompletedFullCatalogScan(config, result);
  // Sold-out status was committed when each page was saved. Reapplying it can
  // overwrite a newer status observed by another collection.
  const archiveUpdate = soldOutCheckpoint ? null : await updateProductArchive(
    backendProducts,
    {
      source: config.inventoryOnly ? stockArchiveSource : config.collectionMode,
      includeDetailOptionStock,
      conversion,
      missingProductScan: completedFullCatalogScan
        ? { ...completedFullCatalogScan, candidateProductIds: missingProductCandidates, startedAt: catalogScanStartedAt }
        : null,
    },
  );
  const archiveStats = archiveUpdate?.stats || {};
  Object.assign(rawPayload.summary, {
    fullCatalogScanCompleted: Boolean(completedFullCatalogScan),
    hiddenProductCount: archiveStats.hiddenProductCount || 0,
    missingProductCount: archiveStats.missingProductCount || 0,
  });
  if (completedFullCatalogScan) {
    onProgress({
      stage: "missing-products",
      message: `전체 목록 확인을 마쳤습니다. 미발견 상품 ${archiveStats.missingProductCount || 0}개를 HIDDEN으로 반영합니다.`,
      hiddenProductCount: archiveStats.hiddenProductCount || 0,
      missingProductCount: archiveStats.missingProductCount || 0,
    });
  } else if (!config.inventoryOnly && isFullCatalogRequested(config)) {
    onProgress({
      stage: "missing-products", level: "warn",
      message: "전체 페이지와 상품 수가 일치하는지 확인하지 못해 미발견 상품의 판매 상태를 유지합니다.",
    });
  }
  const detailMergedBackendProducts = archiveUpdate?.currentProducts || [];
  if (resumedTranslations.length) {
    // Translation has updated only the names; report the latest inventory and prices from the archive.
    const recovered = await lookupArchiveProducts(resumedTranslations.map(({ product }) => ({ site: config.mall, id: product.id })));
    detailMergedBackendProducts.push(...recovered.filter(Boolean));
  }
  let mergedBackendProducts = soldOutCheckpoint ? backendProducts.map(({ id }) => cycleArchivedProducts.get(id)).filter(Boolean)
    : config.saleStatusOnly ? saleStatusRows(archiveUpdate.currentProducts)
    : config.inventoryOnly ? backendProducts : detailMergedBackendProducts;

  if (config.mall === "cheonyu" && isDetailCollection) {
    /**
     * pending 모드에서는 상세 대상이 전체 일반 수집 범위의 일부이거나 0건일 수 있다.
     * 실행 result는 선행 일반 수집 범위를 유지하고, 이번 상세 병합 결과만 교체한다.
     */
    const resultProductMap = new Map(cycleArchivedProducts);

    for (const product of detailMergedBackendProducts) {
      const productId = String(product?.id || product?.productId || "").trim();
      if (productId) resultProductMap.set(productId, product);
    }

    mergedBackendProducts = Array.from(resultProductMap.values());
  }
  /** result.json은 현재 상품의 통합 archive 결과를 저장한다. */
  writeJson(files.resultJson, mergedBackendProducts);
  const optionReviewFile = result.summary.optionReviewItems?.length
    ? path.join(files.runDir, "option-review.json") : null;
  if (optionReviewFile) writeJson(optionReviewFile, result.summary.optionReviewItems);
  const imageReviewFile = result.summary.imageReviewItems?.length
    ? path.join(files.runDir, "image-review.json") : null;
  if (imageReviewFile) writeJson(imageReviewFile, result.summary.imageReviewItems);

  const hasDetailResult =
    config.collectionMode === "detail" &&
    detailMergedBackendProducts.length > 0;

  /** 이번 실행에서 상세 수집하거나 보관 원문으로 번역을 마친 상품을 저장한다. */
  if (hasDetailResult) {
    writeJson(files.detailResultJson, detailMergedBackendProducts);
  }

  const completedTranslations = new Map(resumedTranslations.map(({ product, requestId }) => [product.id, requestId]));
  if (newProductTranslationRunId) {
    for (const item of result.detailItems) completedTranslations.set(String(item.productId), newProductTranslationRunId);
  }
  const detailStateUpdate = config.mall === "cheonyu" && isDetailCollection
    ? await recordDetailOutcomes({
        mall: config.mall, completedTranslations,
        detailItems: [...(result.detailItems || []), ...resumedTranslations.map(({ product }) => ({
          productId: product.id, consumerPrice: product.originalPrice,
        }))],
      })
    : null;

  console.log("[BACKEND PRODUCT] 변환 완료", {
    collectionMode: config.collectionMode,
    productCount: mergedBackendProducts.length,
    translatedProductCount: translatedData.length,
    skippedOptionCount: translationResult.skippedOptions.length,
    archiveNewProductCount: archiveStats.newProductCount || 0,
    archiveUpdatedProductCount: archiveStats.updatedProductCount || 0,
    archiveChangedFieldCount: archiveStats.changedFieldCount || 0,
    detailSucceededProductCount:
      detailStateUpdate?.succeededProductIds?.length || 0,
    detailFailedProductCount:
      detailStateUpdate?.failedProductIds?.length || 0,
    wonToYenRate: conversion?.rate ?? null,
    yenToWonRate: conversion?.revRate ?? null,
    conversionSnapshotAt: conversion?.createdAt ?? null,
    outputPath: files.resultJson,
  });

  onProgress({
    stage: "archiving",
    message:
      config.saleStatusOnly ? "품절 상태 저장을 완료했습니다." : config.inventoryOnly ? "재고 결과 저장을 완료했습니다." : config.collectionMode === "detail"
        ? "상세 상품 아카이빙과 파일 저장을 완료했습니다."
        : "일반 상품 아카이빙과 파일 저장을 완료했습니다.",
    pageRange: result.summary.pageRange,
    detectedTotalProductCount: result.summary.detectedTotalProductCount,
    collectedProductCount: result.summary.collectedProductCount,
    targetProductCount: result.summary.targetProductCount,
    productSummaryCount: result.summary.productSummaryCount,
    soldOutProductCount: result.summary.soldOutProductCount,
    elapsedMs: result.summary.elapsedMs,
  });

  const uploads = {
    inventory: null,
    detail: null,
    deferredToShippingScheduler: true,
  };

  // Advance the restock boundary only after every archive and result file write
  // has succeeded. A failed/canceled run keeps the previous boundary for retry.
  throwIfAborted(signal);
  if (restockCheckpoint) {
    const cursor = await require("./utils/restock-collection-state").commitRestockCursor(restockCheckpoint);
    rawPayload.summary.restockCursor = cursor;
  }
  if (adapterResult.surplusExcluded) {
    // Use the same normalized totals saved in this run, without pulling in archived stock.
    const stocks = new Map(backendProducts.filter(product => product.saleStatus === "ON_SALE" && product.inventoryObserved)
      .map(product => [product.id, product.stockQuantity]));
    await require("./utils/popular-surplus").commitPopularSurplus({
      checkedAt: catalogScanStartedAt,
      observations: adapterResult.products.map(product => ({ productId: String(product.productId),
        rank: product.popularityRank, stockQuantity: stocks.get(String(product.productId)) ?? null })),
      excluded: adapterResult.surplusExcluded,
    });
  }

  return {
    payload: {
      summary: rawPayload.summary,
      products: mergedBackendProducts,
    },
    translatedData,
    uploads,
    files: {
      inventory: files.inventoryCsv,
      summary: files.summaryCsv,
      products: files.productsCsv,
      details: result.detailItems?.length ? files.detailsCsv : null,
      result: files.resultJson,
      translatedResult: translatedResultPath,
      detailResult: hasDetailResult ? files.detailResultJson : null,
      ...(optionReviewFile ? { optionReview: optionReviewFile } : {}),
      ...(imageReviewFile ? { imageReview: imageReviewFile } : {}),
    },
  };
}

module.exports = {
  CSV_HEADERS,
  runCollection,
};
