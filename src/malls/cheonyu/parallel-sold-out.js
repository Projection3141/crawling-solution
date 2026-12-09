const { performance } = require("node:perf_hooks");
const { buildListUrl, isSameCheonyuListUrl, readCheonyuListHtml, resolvePageRange } = require("./site");
const { parseSoldOutPage } = require("./product-changes");
const { formatMs, isAbortError, throwIfAborted } = require("../../utils/common");

const TAB_COUNT = 5;
const PAGES_PER_ASSIGNMENT = 10;

async function collectParallelSoldOut(connection, config, { onProgress, onCycleArchive, soldOutResume }) {
  const startedAt = performance.now();
  const listConfig = { ...config, category: "-1", pageStart: 1, pageEnd: 0 };
  function verifyPage(page, pageNo) {
    if (!isSameCheonyuListUrl(page.url(), buildListUrl(pageNo, listConfig))) {
      throw new Error(`요청한 품절 확인 목록 ${pageNo}페이지 대신 다른 페이지로 이동했습니다.`);
    }
  }
  const detection = soldOutResume || await connection.read(1, async current => {
    const result = await resolvePageRange(current.page, listConfig, current.signal);
    verifyPage(current.page, 1);
    return { ...result, session: current };
  });
  const { firstPageHtml } = detection;
  const pageRange = { ...detection.pageRange, collectedLastPage: null, collectedPageCount: 0 };
  const savedPages = soldOutResume?.pages || new Map();
  const seen = new Set();
  const signatures = new Set();
  const soldOutProducts = new Map();

  function preparePage(pageNo, products) {
    const signature = products.map(product => product.productId).sort().join(",");
    if (signatures.has(signature)) throw new Error(`품절 확인 ${pageNo}페이지에서 동일한 상품 목록이 반복되었습니다.`);
    const soldOut = products.filter(product => product.isSoldOut && !soldOutProducts.has(product.productId));
    const nextRange = { ...pageRange,
      collectedLastPage: Math.max(pageRange.collectedLastPage || 0, pageNo),
      collectedPageCount: pageRange.collectedPageCount + 1 };
    return { signature, soldOut, nextRange };
  }

  function recordPage(products, { signature, soldOut, nextRange }) {
    signatures.add(signature);
    for (const product of products) seen.add(product.productId);
    for (const product of soldOut) soldOutProducts.set(product.productId, product);
    Object.assign(pageRange, nextRange);
  }

  if (savedPages.size) {
    const completedPages = [...savedPages.keys()].sort((a, b) => a - b);
    for (const pageNo of completedPages) {
      const { products } = savedPages.get(pageNo);
      recordPage(products, preparePage(pageNo, products));
    }
    await onCycleArchive?.({ pageRange: { ...pageRange }, completedPages,
      resumedArchivedProducts: completedPages.flatMap(pageNo => savedPages.get(pageNo).archivedProducts) });
  }

  const needsPages = pageRange.collectedPageCount < pageRange.pageEnd;
  let session = detection.session;
  if (needsPages && !session) session = await connection.read(1, current => current);
  const pages = needsPages ? [session.page, ...await Promise.all(
    Array.from({ length: TAB_COUNT - 1 }, () => session.openTab()),
  )] : [];
  const workers = pages.map((_, index) => ({
    index, pageStart: null, pageEnd: null, currentPage: null, completedPageCount: 0, status: "idle",
  }));
  const stop = new AbortController();
  const signal = AbortSignal.any([session?.signal || connection.signal, stop.signal]);
  let nextPage = 1;
  let archiveQueue = Promise.resolve();
  let failedWorker;
  let closing;

  function stopWorkers(worker, error) {
    if (stop.signal.aborted) return;
    const reason = connection.getBlockError() || (session.signal.aborted ? session.signal.reason : error);
    if (!isAbortError(reason)) failedWorker = worker;
    stop.abort(reason);
    closing = connection.close();
  }

  function report(message) {
    onProgress({ stage: "collecting", pageRange: { ...pageRange }, message,
      workers: workers.map(worker => ({ ...worker })), collectedProductCount: seen.size,
      soldOutProductCount: soldOutProducts.size });
  }

  function savePage(worker, pageNo, products) {
    // Archive checkpoints share files, so only one tab may commit at a time.
    const saved = archiveQueue.then(async () => {
      throwIfAborted(signal);
      const result = preparePage(pageNo, products);
      await onCycleArchive?.({ cycleNo: pageNo, pageRange: result.nextRange, completedPages: [pageNo],
        products: result.soldOut, inventoryItems: [], soldOutPageProducts: products });
      recordPage(products, result);
      worker.completedPageCount++;
      report(`상품 변동 · 품절 · ${pageNo}페이지 확인 완료 (${pageRange.collectedPageCount}/${pageRange.pageEnd})`);
    });
    archiveQueue = saved.catch(error => stopWorkers(worker, error));
    return saved;
  }

  async function runWorker(page, worker) {
    try {
      while (!signal.aborted && nextPage <= pageRange.pageEnd) {
        const pageStart = nextPage;
        const pageEnd = Math.min(pageStart + PAGES_PER_ASSIGNMENT - 1, pageRange.pageEnd);
        nextPage = pageEnd + 1;
        Object.assign(worker, { pageStart, pageEnd, currentPage: pageStart, status: "running" });
        report(`상품 변동 · 품절 · ${pageStart}~${pageEnd}페이지 배정`);
        for (let pageNo = pageStart; pageNo <= pageEnd; pageNo++) {
          throwIfAborted(signal);
          if (savedPages.has(pageNo)) continue;
          worker.currentPage = pageNo;
          report(`상품 변동 · 품절 · ${pageNo}페이지 확인 중`);
          const html = pageNo === 1 && firstPageHtml ? firstPageHtml : await readCheonyuListHtml(page, pageNo, listConfig, signal);
          verifyPage(page, pageNo);
          const products = parseSoldOutPage(html, pageNo, config);
          if (!products.length) throw new Error(`${pageNo}페이지에서 전체 상품 목록을 확인하지 못했습니다.`);
          await savePage(worker, pageNo, products);
        }
      }
      if (worker.status === "running") worker.status = signal.aborted ? "canceled" : "completed";
    } catch (error) {
      stopWorkers(worker, error);
      worker.status = failedWorker === worker ? "failed" : "canceled";
    }
    report(`상품 변동 · 품절 · ${pageRange.collectedPageCount}/${pageRange.pageEnd}페이지 확인 완료`);
  }

  await Promise.all(pages.map((page, index) => runWorker(page, workers[index])));
  await closing;
  const error = connection.getBlockError() || stop.signal.reason;
  if (error) throw error;
  throwIfAborted(signal);
  const products = [...soldOutProducts.values()].sort((left, right) => left.page - right.page);
  const elapsedMs = performance.now() - startedAt;
  return { products, inventoryItems: [], detailItems: [], popupOptionItems: [], productSummaries: [], restockCheckpoint: null,
    summary: { mall: config.mall, collectionKind: "changes", changeType: "soldOut", collectionMode: "general",
      pageRange, collectedProductCount: seen.size, targetProductCount: products.length,
      soldOutProductCount: products.length, resumedPageCount: savedPages.size, productSummaryCount: 0,
      elapsedMs, elapsedText: formatMs(elapsedMs) } };
}

module.exports = { collectParallelSoldOut };
