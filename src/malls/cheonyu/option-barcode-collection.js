const fs = require("node:fs/promises");
const { createHash } = require("node:crypto");
const { chromium } = require("rebrowser-playwright");
const { ARCHIVE_PATH, updateCheonyuOptionBarcodes } = require("../../utils/product-archive");
const { ensureArchiveLayout } = require("../../utils/archive-layout");
const { writeJsonAtomically } = require("../../utils/detail-checkpoint");
const { bindAbortToBrowser, getLightweightLaunchArgs } = require("../../utils/browser");
const { classifyCollectionFailure } = require("../../utils/collection-failure");
const { createCollectionProxy, inferProxyProvider, ensureDataImpulseTaskProxy, isDataImpulseTaskProxy } = require("../../utils/collection-proxy");
const { throwIfAborted } = require("../../utils/common");
const { requireProxy } = require("../../utils/required-proxy");
const { CHEONYU_SITE, collectListCandidates, resolvePageRange } = require("./site");
const { createLifecycleConnection, requireLifecycleLogin } = require("./lifecycle-connection");
const { createNewProductOptionProbe } = require("./new-product-options");

const LABEL = "옵션상품 바코드 수집";
const BATCH_SIZE = 10;
const ARCHIVE_COUNTS = [
  "newOptionCount", "updatedOptionCount", "unchangedOptionCount", "missingProductCount", "skippedOptionCount",
];

function uniqueAccounts(accounts) {
  const unique = new Map();
  for (const account of accounts || []) {
    const id = String(account?.accountId || "").trim();
    if (!id || !String(account?.accountPw || "")) continue;
    const key = createHash("sha256").update(id.toLowerCase()).digest("hex");
    if (!unique.has(key)) unique.set(key, { key, accountId: id, accountPw: account.accountPw });
  }
  if (!unique.size) throw new Error("천유 로그인 계정을 선택하세요.");
  return [...unique.values()];
}

async function readCheckpoint(file, scope, pageStart) {
  let checkpoint;
  try {
    checkpoint = JSON.parse(await fs.readFile(file, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw new Error("옵션 바코드 수집 저장 기록을 읽을 수 없습니다.", { cause: error });
    }
  }
  if (checkpoint && (checkpoint.version !== 1 || !checkpoint.carts || Array.isArray(checkpoint.carts) ||
      !Number.isSafeInteger(checkpoint.savedThroughPage) || !checkpoint.totals ||
      (checkpoint.pageSignatures !== undefined && !Array.isArray(checkpoint.pageSignatures)) ||
      !Object.values(checkpoint.carts).every(cart => Array.isArray(cart?.baseline) && Array.isArray(cart?.pending)))) {
    throw new Error("옵션 바코드 수집 저장 기록의 형식이 올바르지 않습니다.");
  }
  if (checkpoint?.scope === scope) return checkpoint;
  return {
    version: 1,
    scope,
    savedThroughPage: pageStart - 1,
    carts: checkpoint?.carts || {},
    totals: Object.fromEntries([...ARCHIVE_COUNTS, "optionBarcodeCount", "reviewProductCount"].map(key => [key, 0])),
  };
}

function localSaveFailure(message, cause) {
  return Object.assign(new Error(message, { cause }), { code: "OPTION_BARCODE_SAVE_FAILED" });
}

function canRetry(error) {
  for (let depth = 0; error && depth < 6; depth++, error = error.cause) {
    if (error.code === "OPTION_BARCODE_SAVE_FAILED") return false;
    if (["site-access-blocked", "proxy-authentication"].includes(classifyCollectionFailure(error).kind)) return false;
  }
  return true;
}

async function runCheonyuOptionBarcodeCollection(input, {
  signal, onProgress = () => {}, browserType = chromium,
  checkpointPath = `${ARCHIVE_PATH}.option-barcode-checkpoint.json`,
} = {}) {
  const accounts = uniqueAccounts(input.accounts);
  const checkedProxy = requireProxy(input.proxy, LABEL);
  const proxy = isDataImpulseTaskProxy(input.proxy) ? input.proxy : ensureDataImpulseTaskProxy(checkedProxy, input.proxyProvider);
  const proxyProvider = input.proxyProvider || inferProxyProvider(proxy.server);
  const useSticky = ["decodo", "dataimpulse"].includes(proxyProvider);
  const config = {
    ...input,
    mall: "cheonyu",
    category: "-1",
    listUrl: CHEONYU_SITE.urls.list,
    collectionMode: "general",
    anonymousCollection: false,
    optionBarcodeOnly: true,
    pageStart: input.pageStart ?? 1,
    pageEnd: input.pageEnd ?? 0,
    proxyProvider,
  };
  const scope = JSON.stringify([config.pageStart, config.pageEnd, config.pageSize]);
  if (checkpointPath === `${ARCHIVE_PATH}.option-barcode-checkpoint.json`) await ensureArchiveLayout();
  let state = await readCheckpoint(checkpointPath, scope, config.pageStart);
  let totalPages = state.totalPages;
  let preferred = 0;
  let session;
  let accountAttempt = 1;

  const summary = () => ({
    ...state.totals,
    savedThroughPage: state.savedThroughPage,
    totalPages,
    cleanupPending: Object.keys(state.carts).length > 0,
  });
  const report = progress => onProgress({ ...summary(), accountAttempt, ...progress });

  async function commit(nextState) {
    try {
      await writeJsonAtomically(checkpointPath, nextState);
    } catch (error) {
      throw localSaveFailure("옵션 바코드 수집 저장 기록을 쓸 수 없습니다.", error);
    }
    state = nextState;
  }

  async function saveArchive(rows) {
    if (!rows.length) return {};
    try {
      return await updateCheonyuOptionBarcodes(rows);
    } catch (error) {
      throw localSaveFailure("옵션 바코드를 아카이브에 저장하지 못했습니다.", error);
    }
  }

  function addArchiveCounts(stats) {
    return Object.fromEntries(ARCHIVE_COUNTS.map(key => [key, state.totals[key] + (stats[key] || 0)]));
  }

  function makeProbe(account, pageStart, products, pageEnd, pageSignatures) {
    return createNewProductOptionProbe(config, {
      listUrl: config.listUrl,
      sourcePage: pageStart,
      products,
      onProgress: report,
      barcodeBatch: {
        async trackCart(journal) {
          const carts = { ...state.carts };
          if (journal) carts[account.key] = journal;
          else delete carts[account.key];
          await commit({ ...state, carts });
          if (!journal) report({ stage: "cart-cleaned", message: "이번 구간에 추가한 장바구니 행을 정리했습니다." });
        },
        async save(rows, reviewProductCount) {
          const stats = await saveArchive(rows);
          const carts = { ...state.carts };
          if (carts[account.key]) carts[account.key] = { ...carts[account.key], archiveSaved: true };
          const totals = {
            ...addArchiveCounts(stats),
            optionBarcodeCount: state.totals.optionBarcodeCount + rows.length,
            reviewProductCount: state.totals.reviewProductCount + reviewProductCount,
          };
          await commit({ ...state, carts, totals, totalPages, savedThroughPage: pageEnd, pageSignatures });
          report({ stage: "saved", currentPage: pageEnd,
            message: `${pageStart}~${pageEnd}페이지 바코드 ${rows.length}건 확인 · 아카이브 저장 단계 완료` });
        },
        async saveRecovered(rows) {
          if (!rows.length) return;
          const stats = await saveArchive(rows);
          const { newOptionCount, updatedOptionCount } = addArchiveCounts(stats);
          await commit({ ...state, totals: { ...state.totals, newOptionCount, updatedOptionCount } });
          report({ stage: "cart-recovery", message: `장바구니에서 확인한 바코드 ${rows.length}건을 먼저 처리했습니다.` });
        },
      },
    });
  }

  async function closeSession() {
    const current = session;
    session = undefined;
    if (!current) return;
    current.release();
    try {
      await current.connection.close();
    } finally {
      await current.browser.close().catch(() => {});
    }
  }

  async function openSession(index, activeSignal) {
    if (session?.index === index) return session.connection;
    await closeSession();
    throwIfAborted(activeSignal);
    const account = accounts[index];
    const sessionConfig = {
      ...config, accountId: account.accountId, accountPw: account.accountPw,
      proxy: useSticky && !isDataImpulseTaskProxy(proxy) ? createCollectionProxy(proxy, true, proxyProvider) : proxy,
    };
    const browser = await browserType.launch({ headless: config.headless, args: getLightweightLaunchArgs(config) });
    const release = bindAbortToBrowser(activeSignal, browser);
    const connection = createLifecycleConnection(browser, sessionConfig, {
      signal: activeSignal,
      label: LABEL,
      onProgress: report,
      loggedIn: true,
      monitorSticky: useSticky,
      reconnectDelays: [],
    });
    session = { index, browser, release, connection };
    return connection;
  }

  async function recoverCart(index, current, pageNo) {
    const account = accounts[index];
    const journal = state.carts[account.key];
    if (!journal) return;
    report({ stage: "cart-recovery", currentPage: pageNo, message: "이전에 담은 장바구니 행을 확인합니다." });
    const probe = makeProbe(account, pageNo, [], pageNo);
    await probe.recoverCart(current, journal, { archiveSaved: journal.archiveSaved === true });
  }

  async function readWithRetry(pageNo, operation) {
    let failure;
    const first = preferred;
    for (let offset = 0; offset < accounts.length; offset++) {
      const index = (first + offset) % accounts.length;
      accountAttempt = offset + 1;
      for (let browserAttempt = 0; browserAttempt < 2; browserAttempt++) {
        try {
          const connection = await openSession(index, signal);
          const result = await connection.read(pageNo, async current => {
            await recoverCart(index, current, pageNo);
            return operation(current, accounts[index]);
          });
          preferred = index;
          return result;
        } catch (error) {
          failure = error;
          await closeSession();
          throwIfAborted(signal);
          if (!canRetry(error)) throw error;
          if (browserAttempt === 0 || offset + 1 < accounts.length) {
            report({ stage: "retry", level: "warn", currentPage: pageNo, message: browserAttempt === 0
              ? `수집 오류로 새 브라우저에서 ${pageNo}페이지 구간을 다시 확인합니다.`
              : `다음 천유 계정으로 ${pageNo}페이지 구간을 다시 확인합니다.` });
          }
        }
      }
    }
    throw failure;
  }

  async function recoverRemainingCarts(activeSignal) {
    for (const [index, account] of accounts.entries()) {
      if (!state.carts[account.key] || activeSignal?.aborted) continue;
      try {
        const connection = await openSession(index, activeSignal);
        const pageNo = state.savedThroughPage + 1;
        await connection.read(pageNo, current => recoverCart(index, current, pageNo));
      } catch (error) {
        report({ stage: "cart-recovery", level: "warn", message: "장바구니에 남은 수집 행을 확인하지 못했습니다." });
        if (!canRetry(error)) break;
      } finally {
        await closeSession();
      }
    }
  }

  async function collectBatch(current, account, start, end) {
    if (state.savedThroughPage >= end) return;
    const targets = new Map();
    const pageSignatures = new Set(state.pageSignatures);
    for (let pageNo = start; pageNo <= end; pageNo++) {
      throwIfAborted(current.signal);
      report({ stage: "list", currentPage: pageNo, message: `전체 상품 ${pageNo}페이지의 옵션 상품을 확인합니다.` });
      const { candidates, html } = await collectListCandidates(current.page, pageNo, config, null, current.signal);
      requireLifecycleLogin(html, "상품 목록에서 천유 로그인 상태를 확인하지 못했습니다.");
      if (!candidates.length) throw new Error(`천유 ${pageNo}페이지에서 상품 목록을 읽지 못했습니다.`);
      const signature = createHash("sha256").update(JSON.stringify(candidates.map(product => product.productId).sort())).digest("hex");
      if (pageSignatures.has(signature)) throw new Error(`천유 ${pageNo}페이지에서 같은 상품 목록이 반복되었습니다.`);
      pageSignatures.add(signature);
      for (const product of candidates) {
        if (product.hasOptionHint && !product.isSoldOut && !targets.has(product.productId)) {
          targets.set(product.productId, product);
        }
      }
    }
    const probe = makeProbe(account, start, [...targets.values()], end, [...pageSignatures]);
    await probe(current);
  }

  try {
    if (!state.finished) {
      const { pageRange } = await readWithRetry(config.pageStart, async current => {
        const range = await resolvePageRange(current.page, config, current.signal);
        requireLifecycleLogin(range.firstPageHtml, "전체 상품 목록에서 천유 로그인 상태를 확인하지 못했습니다.");
        return range;
      });
      totalPages = pageRange.pageEnd;
      if (state.savedThroughPage >= config.pageStart) {
        report({ stage: "resume", currentPage: state.savedThroughPage + 1,
          message: `${state.savedThroughPage}페이지까지 저장된 결과를 이어서 수집합니다.` });
      }
      for (let start = state.savedThroughPage + 1; start <= totalPages;) {
        const end = Math.min(start + BATCH_SIZE - 1, totalPages);
        await readWithRetry(start, (current, account) => collectBatch(current, account, start, end));
        start = end + 1;
      }
      await commit({ ...state, totalPages, finished: true });
    }
    await recoverRemainingCarts(signal);
    throwIfAborted(signal);
    if (!summary().cleanupPending) await fs.rm(checkpointPath, { force: true });
    return { status: "completed", ...summary() };
  } catch (error) {
    if (signal?.aborted) {
      await closeSession();
      await recoverRemainingCarts(AbortSignal.timeout(30_000));
      if (summary().cleanupPending) {
        throw Object.assign(new Error("중지했습니다. 다음 실행에서 이 계정의 장바구니 정리를 다시 확인합니다."),
          { code: "CART_CLEANUP_INCOMPLETE" });
      }
    }
    throw error;
  } finally {
    await closeSession();
  }
}

module.exports = { runCheonyuOptionBarcodeCollection };
