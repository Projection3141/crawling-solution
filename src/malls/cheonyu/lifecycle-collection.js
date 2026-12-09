const cheerio = require("cheerio");
const { chromium } = require("rebrowser-playwright");
const { requireProxy } = require("../../utils/required-proxy");
const { performance } = require("node:perf_hooks");
const { buildListUrl, isSameCheonyuListUrl, parseListHtml, parseTotalProductCount,
  collectCheonyuPopupStock } = require("./site");
const { collectCheonyuDetails } = require("./detail");
const { createCheonyuPopupInventoryItems } = require("./cart-stock");
const { getDetailOptionHints } = require("./new-product-options");
const { readNewProductOptionEvidence, buildNewProductOptionResults } = require("./new-product-detail-options");
const { MATCHED_DEFAULT_OPTION_STOCK } = require("./option-classification");
const { bindAbortToBrowser, getLightweightLaunchArgs } = require("../../utils/browser");
const { sleepWithSignal } = require("../../utils/site-safety");
const { gotoCheonyuWithRetry } = require("./request-limiter");
const { createLifecycleConnection, requireLifecycleLogin } = require("./lifecycle-connection");
const { readProductArchive } = require("../../utils/product-archive");
const { qualifiesPopularSurplus, readPopularSurplus } = require("../../utils/popular-surplus");
const { getProductSourceMall } = require("../../utils/product-schema");
const { createCollectionProxy, ensureDataImpulseTaskProxy, isDataImpulseTaskProxy } = require("../../utils/collection-proxy");
const { classifyCollectionFailure } = require("../../utils/collection-failure");
const { recordDiagnostic } = require("../../utils/collection-diagnostics");
const { recordDetailAttempts, recordDetailOutcomes } = require("../../utils/detail-collection-state");
const { throwIfAborted, formatMs } = require("../../utils/common");
const { parseNewProductIds } = require("../../utils/new-product-selection");
const { searchCheonyuProductById } = require("./product-id-search");

const BEST_COLLECTIONS = Object.freeze({
  attention: { label: "주목받는 베스트", path: "/product/bests.html" },
  stationery: { label: "문구점 베스트", path: "/product/bests_offline.html" },
  snack: { label: "과자 베스트", path: "/product/bests_snack.html" },
});
const POPULAR_LIST = "/product/list.html?viewType=1&s1=&s2=2&s3=&s4=&s5=&searchKind=&searchDate=";

function getRecentMonths(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en", { timeZone: "Asia/Seoul", year: "numeric", month: "numeric" })
    .formatToParts(now);
  const year = Number(parts.find(part => part.type === "year").value);
  const month = Number(parts.find(part => part.type === "month").value);
  return [`${year}-${month}`, month === 1 ? `${year - 1}-12` : `${year}-${month - 1}`];
}

// Read the actual anchor on the home page; do not silently fall back to the full catalog.
function findLifecycleEntry(html, config) {
  const $ = cheerio.load(html);
  const best = BEST_COLLECTIONS[config.inventoryBest];
  const isNew = config.collectionKind === "newProducts";
  let found;
  $(isNew ? "a:has(img[alt])" : "a[href]").each((_, element) => {
    const anchor = $(element);
    if (isNew && !anchor.find("img").toArray().some(img => /신상품\s*더보기/.test($(img).attr("alt") || ""))) return;
    try {
      const url = new URL(anchor.attr("href"), config.baseUrl);
      if (url.origin !== new URL(config.baseUrl).origin || url.username || url.password) return;
      if (url.pathname !== (isNew ? "/product/news.html" : best?.path)) return;
      found ||= url.toString();
    } catch {}
  });
  if (!found) throw new Error(`천유 메인 페이지에서 ${isNew ? "신상품 더보기" : best?.label || "베스트"} 링크를 찾지 못했습니다.`);
  return found;
}

function buildLifecycleListUrl(entry, month, pageNo, pageSize) {
  const url = new URL(entry);
  url.search = "";
  url.hash = "";
  url.searchParams.set("cateIDX", "ALL");
  if (month) url.searchParams.set("searchDate", month);
  url.searchParams.set("page", String(pageNo));
  url.searchParams.set("listSize", String(pageSize));
  return url.toString();
}

function parseLifecyclePage(html, url, pageNo, config) {
  const $ = cheerio.load(html);
  const current = new URL(url);
  const popular = config.inventoryBest === "popular";
  const products = parseListHtml(html, pageNo, { ...config, category: popular ? config.category : "ALL" });
  const total = popular ? parseTotalProductCount(html) : 0;
  let lastPage = total ? Math.max(pageNo, Math.ceil(total / config.pageSize)) : pageNo;
  $(".pagination a[href], .paging a[href], a[rel='last']").each((_, element) => {
    try {
      const next = new URL($(element).attr("href"), current);
      if (next.origin !== current.origin || next.pathname !== current.pathname) return;
      if (popular) {
        if ([...current.searchParams].some(([key, value]) =>
          key !== "page" && next.searchParams.has(key) && next.searchParams.get(key) !== value)) return;
      } else if (next.searchParams.get("searchDate") !== current.searchParams.get("searchDate") ||
          (next.searchParams.get("cateIDX") || "ALL") !== "ALL") return;
      const number = Number(next.searchParams.get("page"));
      if (Number.isSafeInteger(number) && number > lastPage) lastPage = number;
    } catch {}
  });
  if (lastPage > config.maxSafePages) throw new Error(`목록 페이지 ${lastPage}가 안전 한도 ${config.maxSafePages}를 초과했습니다.`);
  const text = $("#sub_list, .m_list").text().replace(/\s+/g, " ");
  const empty = /(?:상품|제품)(?:이|은|가|\s)*없습니다|(?:등록된|검색된|검색 결과).*없습니다/.test(text) ||
    ($("#ProductCount").length > 0 && /^0$/.test($("#ProductCount").text().trim()));
  const emptyRankedPage = popular && config.inventoryProductOffset !== undefined &&
    pageNo > 1 && total <= (pageNo - 1) * config.pageSize;
  if (!products.length && (!empty || (!emptyRankedPage && (pageNo !== 1 || lastPage > 1)))) {
    throw new Error(`${popular ? "인기상품" : current.searchParams.get("searchDate") || "베스트"} ${pageNo}페이지의 상품 목록을 확인하지 못했습니다.`);
  }
  return { products, lastPage, empty, totalProductCount: total || null };
}

async function openPage(page, url, config, signal) {
  await gotoCheonyuWithRetry(page, url, { signal, listRequest: true, label: "천유 신규 수집 목록", waitUntil: "domcontentloaded",
    timeoutMs: config.navigationTimeoutMs, maxAttempts: 2, handoffProxyFailure: config.collectionKind === "inventory" });
  throwIfAborted(signal);
  const html = await page.content();
  if (config.collectionKind === "inventory") requireLifecycleLogin(html, "재고 파악 목록에서 로그인 상태가 해제되었습니다.");
  const current = new URL(page.url());
  const expected = new URL(url);
  const matches = config.inventoryBest === "popular" ? isSameCheonyuListUrl(current, expected)
    : current.origin === expected.origin && current.pathname === expected.pathname &&
      ["searchDate", "page", "cateIDX"].every(key => current.searchParams.get(key) === expected.searchParams.get(key));
  if (!matches) {
    throw new Error("요청한 천유 목록 대신 다른 페이지로 이동했습니다. 로그인과 목록 주소를 확인하세요.");
  }
  return html;
}

async function collectBestInventory(connection, config, { label, onProgress, onCycleArchive, startedAt, popularSurplusSnapshot }) {
  const popular = config.inventoryBest === "popular";
  const skipSurplus = popular && config.excludePreviousSurplusStock;
  const previousSurplus = skipSurplus ? await (popularSurplusSnapshot ?? readPopularSurplus()) : new Map();
  const surplusExcluded = new Map();
  const listConfig = popular ? { ...config, category: "17", listUrl: POPULAR_LIST } : config;
  const limit = popular ? config.inventoryProductLimit : Infinity;
  const offset = config.inventoryProductOffset;
  const rankedRange = popular && offset !== undefined;
  const rankEnd = rankedRange ? offset + limit : 0;
  const firstPage = rankedRange ? Math.floor(offset / config.pageSize) + 1 : 1;
  const requestedLastPage = Math.ceil(rankEnd / config.pageSize);
  const entry = popular ? null : await connection.read(1, ({ home }) => findLifecycleEntry(home, config));
  const products = [], inventoryItems = [], popupOptionItems = [];
  const seen = new Set(), signatures = new Set();
  let scannedCount = 0;
  const cumulativeCounts = { inventoryRowCount: 0, soldOutProductCount: 0, targetProductCount: 0 };
  if (popular) cumulativeCounts.surplusExcludedProductCount = 0;
  const pageRange = { mode: rankedRange ? "manual" : "auto", pageStart: firstPage, pageEnd: firstPage,
    requestedPageEnd: requestedLastPage,
    collectedPageCount: 0, collectedLastPage: null, stopReason: "completed-range",
    scope: config.inventoryBest, months: [] };
  if (firstPage > 1) {
    const catalog = await connection.read(firstPage, async ({ page, signal }) => {
      const url = buildListUrl(1, listConfig);
      return parseLifecyclePage(await openPage(page, url, config, signal), url, 1, listConfig);
    });
    if (!catalog.products.length || (catalog.totalProductCount != null && offset >= catalog.totalProductCount)) {
      pageRange.stopReason = "catalog-exhausted";
    }
  }
  for (let pageNo = firstPage; pageNo <= pageRange.pageEnd && pageRange.stopReason !== "catalog-exhausted"; pageNo++) {
    if (pageNo > firstPage) await sleepWithSignal(config.requestDelayMs, connection.signal);
    if (pageNo > config.maxSafePages) throw new Error(`목록 페이지 ${pageNo}가 안전 한도 ${config.maxSafePages}를 초과했습니다.`);
    const url = popular ? buildListUrl(pageNo, listConfig) : buildLifecycleListUrl(entry, null, pageNo, config.pageSize);
    let pendingTargets;
    const { listing, signature, unique, skipped, popup, rows, lastPage } = await connection.read(pageNo, async ({ page, signal, replaceTab }) => {
      const html = await openPage(page, url, config, signal);
      const listing = parseLifecyclePage(html, url, pageNo, listConfig);
      const signature = listing.products.map(product => String(product.productId)).sort().join(",");
      if (signature && signatures.has(signature)) throw new Error(`${label} ${pageNo}페이지에서 같은 상품 목록이 반복되었습니다.`);
      const pageOffset = (pageNo - 1) * config.pageSize;
      // Apply rank bounds before filtering duplicates so a repeat cannot extend the assigned range.
      const candidates = rankedRange
        ? listing.products.slice(Math.max(0, offset - pageOffset), Math.min(config.pageSize, rankEnd - pageOffset))
        : listing.products;
      const pageIds = popular ? new Set() : null;
      const unique = candidates.filter(product => {
        const id = String(product.productId);
        if (seen.has(id) || pageIds?.has(id)) return false;
        pageIds?.add(id);
        return true;
      }).slice(0, limit - scannedCount)
        .map(product => ({ ...product, page: pageNo, sourcePage: pageNo, sourceMonth: null, listUrl: url,
          ...(popular && { popularityRank: pageOffset + product.index + 1 }) }));
      const targetIds = unique.map(product => String(product.productId));
      if (popular) {
        const targets = unique.map(product => `${product.productId}:${product.popularityRank}`).join(",");
        if (pendingTargets !== undefined && targets !== pendingTargets) {
          throw new Error(`${label} · 재연결 중 ${pageNo}페이지의 상품 순위가 변경되었습니다. 저장된 결과를 확인하세요.`);
        }
        pendingTargets = targets;
      }
      const lastPage = rankedRange ? Math.min(requestedLastPage, listing.lastPage) : listing.lastPage;
      onProgress({ stage: "collecting", message: `${label} · ${pageNo}페이지 ${unique.length}개 확인`,
        currentPage: pageNo, pageRange: { ...pageRange, pageEnd: Math.max(pageRange.pageEnd, lastPage) },
        collectedProductCount: scannedCount + unique.length });
      const skipped = new Map();
      const available = unique.filter(product => {
        if (product.isSoldOut) return false;
        const id = String(product.productId);
        const previous = previousSurplus.get(id);
        if (!previous || !qualifiesPopularSurplus(product.popularityRank, previous.stockQuantity)) return true;
        skipped.set(id, previous);
        return false;
      });
      const popup = available.length ? await collectCheonyuPopupStock(page, pageNo, { ...listConfig, listUrl: url }, available, signal, {
        recoverDeferredPage: popular ? async () => {
          onProgress({ stage: "page-recovery", currentPage: pageNo,
            message: `${label} · ${pageNo}페이지 누락 상품을 같은 세션의 새 탭에서 다시 확인합니다.` });
          return replaceTab();
        } : undefined,
      }) : { popupOptionRows: [], popupDirectProductIds: [] };
      const rows = createCheonyuPopupInventoryItems({ products: unique, popupOptionRows: popup.popupOptionRows,
        directProductIds: popup.popupDirectProductIds, config });
      if (popular) {
        const order = new Map(targetIds.map((id, index) => [id, index]));
        rows.sort((left, right) => order.get(left.productId) - order.get(right.productId));
      }
      return { listing, signature, unique, skipped, popup, rows, lastPage };
    });
    if (rankedRange && (listing.empty && !listing.products.length ||
        (pageNo === firstPage && listing.totalProductCount != null && offset >= listing.totalProductCount))) {
      pageRange.stopReason = "catalog-exhausted";
      pageRange.pageEnd = Math.max(firstPage, pageNo - 1);
      break;
    }
    const confirmed = new Set(rows.map(row => String(row.productId)));
    const unavailable = new Set((popup.unavailableProductIds || []).map(String));
    const verifiedProducts = [], missing = [];
    for (const product of unique) {
      const id = String(product.productId);
      if (skipped.has(id)) {
        surplusExcluded.set(id, skipped.get(id));
        continue;
      }
      if (product.isSoldOut || unavailable.has(id)) {
        cumulativeCounts.soldOutProductCount++;
      } else if (confirmed.has(id)) {
        cumulativeCounts.targetProductCount++;
      } else {
        missing.push(product);
        continue;
      }
      verifiedProducts.push(product);
    }
    if (popular) cumulativeCounts.surplusExcludedProductCount = surplusExcluded.size;
    cumulativeCounts.inventoryRowCount += rows.length;
    const complete = missing.length === 0;
    pageRange.pageEnd = Math.max(pageRange.pageEnd, lastPage);
    if (complete) {
      Object.assign(pageRange, { collectedLastPage: pageNo, collectedPageCount: pageNo - firstPage + 1 });
    }
    if (complete && (rankedRange ? pageNo === requestedLastPage : scannedCount + unique.length >= limit)) {
      Object.assign(pageRange, { pageEnd: pageNo, stopReason: "limit-reached" });
    }
    const checkpointRange = { ...pageRange, sourceMonth: null, sourcePage: pageNo, sourceUrl: url };
    throwIfAborted(connection.signal);
    await onCycleArchive?.({ cycleNo: pageNo, pageRange: checkpointRange,
      completedPages: complete ? [pageNo] : [],
      coverage: complete ? null : { partialPage: pageNo, missingProductIds: missing.map(product => String(product.productId)) },
      products: verifiedProducts, inventoryItems: rows, cumulativeCounts: { ...cumulativeCounts } });
    if (missing.length) throw new Error(`팝업에서 ${missing.length}개 상품의 재고를 확인하지 못했습니다 (${missing.map(p => p.productId).join(", ")}). 확인한 재고는 저장했습니다.`);
    signatures.add(signature);
    for (const product of unique) seen.add(String(product.productId));
    scannedCount += unique.length;
    products.push(...verifiedProducts);
    inventoryItems.push(...rows);
    popupOptionItems.push(...popup.popupOptionRows);
  }
  throwIfAborted(connection.signal);
  const elapsedMs = performance.now() - startedAt;
  return { products, inventoryItems, detailItems: [], popupOptionItems, productSummaries: [],
    ...(popular && { surplusExcluded }),
    summary: { mall: config.mall, collectionKind: config.collectionKind, collectionMode: config.collectionMode,
      anonymousCollection: false, inventoryBest: config.inventoryBest, inventoryProductLimit: config.inventoryProductLimit,
      inventoryProductOffset: config.inventoryProductOffset,
      months: [], pageRange,
      collectedProductCount: scannedCount, ...cumulativeCounts,
      detailTargetCount: 0, detailCandidateCount: 0, detailItemCount: 0, productSummaryCount: 0,
      elapsedMs, elapsedText: formatMs(elapsedMs) } };
}

async function runCheonyuLifecycle(config, { browserType = chromium, signal, onProgress = () => {},
  onListPage, onDetailPage, onCycleArchive, deferDetailSuccess = false, now = () => new Date(), probeTunnel, workerConfigs,
  popularSurplusSnapshot, onWorkerLoginTimeout, newProductTranslationRunId, soldOutResume } = {}) {
  requireProxy(config.proxy, "천유 수집");
  const soldOut = config.changeType === "soldOut";
  const workers = soldOut ? [] : workerConfigs || [];
  for (const worker of workers) requireProxy(worker?.proxy, "천유 병렬 수집");
  config = { ...config, proxy: ensureDataImpulseTaskProxy(config.proxy, config.proxyProvider) };
  const fixedProxy = isDataImpulseTaskProxy(config.proxy);
  if (!["inventory", "newProducts", "changes"].includes(config.collectionKind)) throw new Error("실행할 수 없는 신규 수집 분류입니다.");
  const inventory = config.collectionKind === "inventory";
  const newProducts = config.collectionKind === "newProducts";
  const selectedIds = newProducts && config.newProductScope === "productIds"
    ? parseNewProductIds(config.newProductIds) : null;
  const inventoryLabel = config.inventoryBest === "popular" ? "인기상품" : BEST_COLLECTIONS[config.inventoryBest]?.label;
  const label = inventory ? `재고 파악 · ${inventoryLabel}` : config.collectionKind === "changes" ? "상품 변동 확인" : "새 제품 수집";
  const startedAt = performance.now();
  throwIfAborted(signal);
  const archive = newProducts ? await readProductArchive() : null;
  const existingIds = new Set(Object.values(archive?.products || {})
    .filter(product => getProductSourceMall(product) === "cheonyu").map(product => String(product.id)));
  const browser = await browserType.launch({ headless: config.headless, args: getLightweightLaunchArgs(config) });
  const release = bindAbortToBrowser(signal, browser);
  const connection = createLifecycleConnection(browser, config, { signal, label, onProgress, probeTunnel,
    loggedIn: !newProducts && !soldOut,
    onLoginTimeout: !soldOut && onWorkerLoginTimeout ? error => onWorkerLoginTimeout(0, error) : undefined });
  const connections = [connection];
  let optionConnection;
  try {
    if (inventory) return await collectBestInventory(connection, config, {
      label, onProgress, onCycleArchive, startedAt, popularSurplusSnapshot,
    });
    if (config.collectionKind === "changes") {
      const handlers = { onProgress, onCycleArchive, now };
      if (soldOut) {
        return await require("./parallel-sold-out").collectParallelSoldOut(connection, config, { ...handlers, soldOutResume });
      }
      if (workers.length) {
        for (const [offset, workerConfig] of workers.slice(1).entries()) {
          const index = offset + 1;
          const worker = fixedProxy ? { ...workerConfig, proxy: config.proxy } : workerConfig;
          connections.push(createLifecycleConnection(browser, worker, { signal, label, onProgress, probeTunnel,
            onLoginTimeout: onWorkerLoginTimeout ? error => onWorkerLoginTimeout(index, error) : undefined }));
        }
        return await require("./product-changes").collectParallelRestock(connections, config, handlers);
      }
      return await require("./product-changes").collectRestock(connection, config, handlers);
    }
    const { page, signal: runSignal } = await connection.read(1, current => current);
    const months = selectedIds ? [] : getRecentMonths(now());
    let entry;
    const scopes = [];
    if (selectedIds) {
      scopes.push(...selectedIds.map(productId => ({ productId, month: null, lastPage: 1 })));
    } else {
      const home = await openPage(page, new URL("/", config.baseUrl).toString(), config, runSignal);
      entry = findLifecycleEntry(home, config);
      // Pin the two calendar months once per run, including across New Year's Day.
      for (const month of months) {
        const url = buildLifecycleListUrl(entry, month, 1, config.pageSize);
        const html = await openPage(page, url, config, runSignal);
        scopes.push({ month, url, html, ...parseLifecyclePage(html, url, 1, config) });
      }
    }
    const pageRange = { mode: "auto", pageStart: 1, pageEnd: scopes.reduce((sum, scope) => sum + scope.lastPage, 0),
      requestedPageEnd: 0, collectedPageCount: 0, collectedLastPage: null, stopReason: "completed-range",
      scope: selectedIds ? "product-ids" : "recent-months", months,
      ...(selectedIds && { requestedProductIds: selectedIds }) };
    const products = [], detailItems = [], inventoryItems = [], popupOptionItems = [], optionReviewItems = [];
    const imageReviewItems = [];
    const notFoundProductIds = [];
    const seen = new Set();
    let pageNo = 0, targetCount = 0, optionTargetCount = 0, optionPendingCount = 0, imagePendingCount = 0;
    for (const scope of scopes) {
      const pageSignatures = new Set();
      for (let sourcePage = 1; sourcePage <= scope.lastPage; sourcePage++) {
        throwIfAborted(runSignal);
        if (pageNo) await sleepWithSignal(config.requestDelayMs, runSignal);
        let url, listing;
        if (selectedIds) {
          onProgress({ stage: "collecting", currentPage: pageNo + 1, pageRange,
            message: `${label} · 상품번호 ${scope.productId} 검색 (${pageNo + 1}/${selectedIds.length})` });
          let found;
          try {
            found = await connection.read(pageNo + 1, current =>
              searchCheonyuProductById(current.page, scope.productId, config, current.signal, {
                onProgress: progress => onProgress({ ...progress, currentPage: pageNo + 1, pageRange }),
              }));
          } catch (error) {
            if (error.code !== "CHEONYU_PRODUCT_SEARCH_NOT_FOUND") throw error;
            notFoundProductIds.push(scope.productId);
            onProgress({ stage: "search-missing", level: "warn", currentPage: pageNo + 1,
              message: `${scope.productId}로 검색한 상품이 없습니다`, notFoundProductIds: [...notFoundProductIds] });
          }
          url = found?.productUrl || new URL(`product/view.html?qIDX=${scope.productId}`, config.baseUrl + "/").toString();
          listing = { products: found ? [found] : [], lastPage: 1 };
        } else {
          url = buildLifecycleListUrl(entry, scope.month, sourcePage, config.pageSize);
          const html = sourcePage === 1 ? scope.html : await openPage(page, url, config, runSignal);
          listing = parseLifecyclePage(html, url, sourcePage, config);
        }
        if (listing.lastPage > scope.lastPage) {
          pageRange.pageEnd += listing.lastPage - scope.lastPage;
          scope.lastPage = listing.lastPage;
        }
        if (pageRange.pageEnd > config.maxSafePages) throw new Error("수집할 전체 페이지가 안전 한도를 초과했습니다.");
        const signature = listing.products.map(product => String(product.productId)).sort().join(",");
        if (signature && pageSignatures.has(signature)) throw new Error(`${scope.month || label} ${sourcePage}페이지에서 같은 상품 목록이 반복되었습니다.`);
        pageSignatures.add(signature);
        pageNo++;
        const unique = listing.products.filter(product => !seen.has(String(product.productId)))
          .map(product => ({ ...product, page: pageNo, sourcePage, sourceMonth: scope.month, listUrl: url }));
        for (const product of unique) seen.add(String(product.productId));
        products.push(...unique);
        pageRange.collectedLastPage = pageNo;
        pageRange.collectedPageCount = pageNo;
        const checkpointRange = { ...pageRange, sourceMonth: scope.month, sourcePage, sourceUrl: url };
        onProgress({ stage: "collecting", message: selectedIds
          ? `${label} · 상품번호 ${scope.productId} 확인 (${pageNo}/${selectedIds.length})`
          : `${label} · ${scope.month ? `${scope.month} · ` : ""}${sourcePage}페이지 ${unique.length}개 확인`,
          currentPage: pageNo, pageRange: checkpointRange, collectedProductCount: products.length });
        const targets = selectedIds ? unique : unique.filter(product => !existingIds.has(String(product.productId)));
        await onListPage?.({ pageNo, pageRange: checkpointRange, products: unique, targets });
        targetCount += targets.length;
        await recordDetailAttempts({ mall: config.mall, products: targets, newProductTranslationRunId });
        const details = await collectCheonyuDetails(page, targets, config, progress => onProgress({ ...progress,
          message: `${scope.productId ? `상품번호 ${scope.productId}` : scope.month} · ${progress.message || "새 제품 상세정보 수집"}`,
          currentPage: pageNo, pageRange: checkpointRange, detailTargetCount: targetCount,
          currentDetailIndex: detailItems.length + (Number(progress.currentDetailIndex) || 0) }), runSignal);
        throwIfAborted(runSignal);
        const failures = details.filter(detail => detail.detailError);
        const parsedDetails = details.filter(detail => !detail.detailError);
        const imagePending = [];
        const pageImageReview = [];
        const imageReady = parsedDetails.filter(detail => {
          const { checkedUrlCount, issues, pendingFields } = detail.imageVerification;
          if (issues.length) pageImageReview.push({ productId: detail.productId, productUrl: detail.productUrl,
            checkedUrlCount, pendingFields, issues });
          if (!pendingFields.length) return true;
          imagePending.push({ ...detail, detailError: "이미지 로드를 확인하지 못해 상품 저장을 보류했습니다." });
          return false;
        });
        imageReviewItems.push(...pageImageReview);
        imagePendingCount += imagePending.length;
        if (imagePending.length) onProgress({ stage: "image-verification", level: "warn", currentPage: pageNo,
          imagePendingCount, message: `상품 ${imagePending.length}개의 저장을 이미지 확인까지 보류합니다. 옵션이 있는 상품은 바코드 확인을 계속합니다.` });
        const detailsById = new Map(parsedDetails.map(detail => [String(detail.productId), detail]));
        const optionTargets = [];
        for (const product of targets) {
          const detail = detailsById.get(String(product.productId));
          if (!detail || detail.detailOptionKind === "single" || (!detail.detailOptionBarcodes?.length &&
              !product.hasOptionHint && detail.detailOptionKind !== "unknown" && !getDetailOptionHints(detail).length)) continue;
          optionTargets.push({ ...product, detailOptions: detail.detailOptions,
            detailOptionKind: detail.detailOptionKind, detailOptionReason: detail.detailOptionReason,
            detailOptionBarcodes: detail.detailOptionBarcodes,
            representativeStockQuantity: detail.representativeStockQuantity ?? product.representativeStockQuantity,
            barcode: detail.barcode,
            isSoldOut: product.isSoldOut || detail.saleStatus === "SOLD_OUT" });
        }
        optionTargetCount += optionTargets.length;
        const optionProductIds = new Set(optionTargets.map(product => String(product.productId)));
        let evidence = {};
        let optionFailure;
        if (config.newProductOptionAccount && optionTargets.some(product => !product.isSoldOut || !product.detailOptionBarcodes?.length)) {
          const stockConfig = { ...config, anonymousCollection: false, listUrl: url };
          try {
            optionConnection ||= createLifecycleConnection(browser, {
              ...stockConfig, proxy: fixedProxy ? config.proxy : createCollectionProxy(config.proxy, true, config.proxyProvider),
            }, { signal: runSignal, label: "새 제품 옵션", onProgress, probeTunnel, loggedIn: true });
            onProgress({ stage: "option-verification", currentPage: pageNo, pageRange: checkpointRange,
              message: `새 상품 ${optionTargets.length}개의 상세 팝업과 옵션 재고를 확인합니다.` });
            evidence = await optionConnection.read(pageNo, current => readNewProductOptionEvidence(current, {
              stockConfig, sourcePage, products: optionTargets,
            }));
          } catch (error) {
            optionFailure = error;
          }
        }
        throwIfAborted(runSignal);
        const pageOptions = buildNewProductOptionResults(optionTargets, evidence, config);
        const pageReview = new Map((pageOptions.optionReviewItems || []).map(item => [item.productId, item]));
        optionReviewItems.push(...pageReview.values());
        const verified = new Set(pageOptions.inventoryItems.map(row => String(row.productId)));
        const matchedStockSingles = new Set(pageOptions.inventoryItems
          .filter(row => row.hasOption === false && row.optionClassificationReason === MATCHED_DEFAULT_OPTION_STOCK)
          .map(row => String(row.productId)));
        const completed = [], pending = [];
        for (const detail of imageReady) {
          const id = String(detail.productId);
          const detailOptionBarcodes = evidence.detailById?.get(id);
          if (optionProductIds.has(id) && !verified.has(id)) {
            pending.push({ ...detail, detailError: pageReview.has(id)
              ? "옵션 정보를 검토할 때까지 상품 저장을 보류했습니다."
              : "옵션 바코드 확인을 완료하지 못했습니다." });
          } else completed.push(pageOptions.singleProductIds?.includes(id)
            ? { ...detail, detailOptions: "[]", detailOptionKind: "single",
              detailOptionReason: matchedStockSingles.has(id) ? MATCHED_DEFAULT_OPTION_STOCK : "EXPLICIT_NO_OPTION" }
            : detailOptionBarcodes ? { ...detail, detailOptionBarcodes } : detail);
        }
        optionPendingCount += pending.length;
        if (pending.length) onProgress({ stage: "option-pending", level: "warn", currentPage: pageNo, optionPendingCount,
          message: `옵션 정보 확인을 마치지 못한 상품 ${pending.length}개를 보류했습니다.` });
        // Keep pending option products out of the archive so the next run can retry them.
        try {
          await onDetailPage?.({ pageNo, pageRange: checkpointRange, products: targets,
            inventoryItems: pageOptions.inventoryItems, detailItems: completed, imageReviewItems: pageImageReview });
          if (onDetailPage) await recordDetailOutcomes({ mall: config.mall,
            detailItems: [...failures, ...imagePending, ...pending, ...(deferDetailSuccess ? [] : completed)] });
        } catch (saveError) {
          if (!optionFailure || !classifyCollectionFailure(optionFailure).stopAutoRepeat) throw saveError;
          recordDiagnostic("checkpoint.failed", { pageNo, error: saveError });
          throw optionFailure;
        }
        if (optionFailure) throw optionFailure;
        if (failures.length) throw new Error(`${scope.productId ? `상품번호 ${scope.productId}` : `${scope.month} ${sourcePage}페이지`} 새 상품 ${failures.length}개의 상세 수집에 실패했습니다. 다음 실행에서 다시 확인합니다.`);
        detailItems.push(...completed);
        inventoryItems.push(...pageOptions.inventoryItems);
        popupOptionItems.push(...pageOptions.popupOptionItems);
      }
    }
    const elapsedMs = performance.now() - startedAt;
    return { products, inventoryItems, detailItems, popupOptionItems, productSummaries: [],
      summary: { mall: config.mall, collectionKind: config.collectionKind, collectionMode: config.collectionMode,
        anonymousCollection: true, inventoryBest: config.inventoryBest, months, pageRange,
        newProductScope: config.newProductScope || "recentMonths", notFoundProductIds,
        collectedProductCount: products.length, targetProductCount: targetCount,
        optionTargetCount, optionPendingCount, optionBarcodeCount: inventoryItems.filter(row => row.hasOption && row.barcode).length,
        optionReviewCount: optionReviewItems.length, optionReviewItems,
         imageReviewCount: imageReviewItems.length, imageReviewItems, imagePendingCount,
        detailTargetCount: targetCount, detailCandidateCount: products.length,
        detailItemCount: detailItems.length, productSummaryCount: 0, elapsedMs, elapsedText: formatMs(elapsedMs) } };
  } catch (error) {
    if (classifyCollectionFailure(error).kind === "cart-state") throw error;
    throw connection.getBlockError() || error;
  } finally {
    await optionConnection?.close();
    await Promise.all(connections.map(current => current.close()));
    release();
    await browser.close().catch(() => {});
  }
}

module.exports = { BEST_COLLECTIONS, getRecentMonths, findLifecycleEntry, buildLifecycleListUrl,
  parseLifecyclePage, runCheonyuLifecycle };
