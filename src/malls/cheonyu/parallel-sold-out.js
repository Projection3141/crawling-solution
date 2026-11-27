const { performance } = require("node:perf_hooks");
const { buildListUrl, collectListCandidates, isSameCheonyuListUrl, resolvePageRange } = require("./site");
const { requireLifecycleLogin } = require("./lifecycle-connection");
const { parseSoldOutPage } = require("./product-changes");
const { sleepWithSignal } = require("../../utils/site-safety");
const { formatMs, throwIfAborted } = require("../../utils/common");

const PAGES_PER_ASSIGNMENT = 10;

async function collectParallelSoldOut(connections, config, { onProgress = () => {}, onCycleArchive } = {}) {
  const startedAt = performance.now();
  const listConfig = { ...config, category: "-1", pageStart: 1, pageEnd: 0 };
  const validateList = (page, html, pageNo) => {
    requireLifecycleLogin(html, "품절 확인 중 로그인 상태가 해제되었습니다.");
    if (!isSameCheonyuListUrl(page.url(), buildListUrl(pageNo, listConfig))) {
      throw new Error(`요청한 품절 확인 목록 ${pageNo}페이지 대신 다른 페이지로 이동했습니다.`);
    }
  };
  const detection = await connections[0].read(1, async ({ page, signal }) => {
    const result = await resolvePageRange(page, listConfig, signal);
    validateList(page, result.firstPageHtml, 1);
    return result;
  });
  let pageRange = detection.pageRange;
  const workers = connections.map((_, index) => ({
    index, pageStart: null, pageEnd: null, currentPage: null, completedPageCount: 0, status: "idle",
  }));
  let nextPage = 1;
  let failure;
  let archiveFailed = false;
  let archiveQueue = Promise.resolve();
  const seen = new Set();
  const signatures = new Set();
  const soldOutProducts = new Map();

  function publishProgress(message) {
    onProgress({ stage: "collecting", pageRange: { ...pageRange },
      workers: workers.map(worker => ({ ...worker })), collectedProductCount: seen.size,
      soldOutProductCount: soldOutProducts.size, message });
  }

  function savePage(connection, worker, pageNo, products) {
    // The archive callback writes shared result and checkpoint files. Keep those writes serial.
    const saved = archiveQueue.then(async () => {
      if (archiveFailed) return;
      throwIfAborted(connection.signal);
      const signature = products.map(product => product.productId).sort().join(",");
      if (signatures.has(signature)) throw new Error(`품절 확인 ${pageNo}페이지에서 동일한 상품 목록이 반복되었습니다.`);
      const soldOut = products.filter(product => product.isSoldOut && !soldOutProducts.has(product.productId));
      const nextRange = { ...pageRange,
        collectedLastPage: Math.max(pageRange.collectedLastPage || 0, pageNo),
        collectedPageCount: pageRange.collectedPageCount + 1 };
      try {
        await onCycleArchive?.({ cycleNo: pageNo, pageRange: nextRange, completedPages: [pageNo],
          products: soldOut, inventoryItems: [] });
      } catch (error) {
        archiveFailed = true;
        throw error;
      }
      signatures.add(signature);
      for (const product of products) seen.add(product.productId);
      for (const product of soldOut) soldOutProducts.set(product.productId, product);
      pageRange = nextRange;
      worker.completedPageCount++;
      publishProgress(`상품 변동 · 품절 · ${pageNo}페이지 확인 완료 (${pageRange.collectedPageCount}/${pageRange.pageEnd})`);
    });
    archiveQueue = saved.catch(error => { failure ||= connection.getBlockError?.() || error; });
    return saved;
  }

  async function runWorker(connection, worker) {
    try {
      while (!failure && nextPage <= pageRange.pageEnd) {
        const pageStart = nextPage;
        const pageEnd = Math.min(pageStart + PAGES_PER_ASSIGNMENT - 1, pageRange.pageEnd);
        nextPage = pageEnd + 1;
        Object.assign(worker, { pageStart, pageEnd, currentPage: pageStart, status: "running" });
        publishProgress(`상품 변동 · 품절 · ${pageStart}~${pageEnd}페이지 배정`);
        for (let pageNo = pageStart; pageNo <= pageEnd && !failure; pageNo++) {
          throwIfAborted(connection.signal);
          worker.currentPage = pageNo;
          publishProgress(`상품 변동 · 품절 · ${pageNo}페이지 확인 중`);
          if (worker.completedPageCount) await sleepWithSignal(config.requestDelayMs, connection.signal);
          if (failure) break;
          const products = await connection.read(pageNo, async ({ page, signal }) => {
            const { html } = await collectListCandidates(page, pageNo, listConfig,
              pageNo === 1 ? detection.firstPageHtml : null, signal);
            if (pageNo !== 1) validateList(page, html, pageNo);
            return parseSoldOutPage(html, pageNo, config);
          });
          if (!products.length) throw new Error(`${pageNo}페이지에서 전체 상품 목록을 확인하지 못했습니다.`);
          await savePage(connection, worker, pageNo, products);
        }
      }
      worker.status = failure ? "canceled" : "completed";
    } catch (error) {
      const cause = connection.getBlockError?.() || error;
      failure ||= cause;
      worker.status = cause?.name === "AbortError" ? "canceled" : "failed";
    }
    publishProgress(`상품 변동 · 품절 · ${pageRange.collectedPageCount}/${pageRange.pageEnd}페이지 확인 완료`);
  }

  await Promise.all(connections.map((connection, index) => runWorker(connection, workers[index])));
  if (failure) throw failure;
  const products = [...soldOutProducts.values()].sort((left, right) => left.page - right.page);
  const elapsedMs = performance.now() - startedAt;
  return { products, inventoryItems: [], detailItems: [], popupOptionItems: [], productSummaries: [], restockCheckpoint: null,
    summary: { mall: config.mall, collectionKind: "changes", changeType: "soldOut", collectionMode: "general",
      pageRange, collectedProductCount: seen.size, targetProductCount: products.length,
      soldOutProductCount: products.length, productSummaryCount: 0, elapsedMs, elapsedText: formatMs(elapsedMs) } };
}

module.exports = { collectParallelSoldOut };
