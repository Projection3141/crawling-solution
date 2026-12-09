const { randomUUID } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { chromium } = require("rebrowser-playwright");
const { normalizeProxyCredentials } = require("../src/config");
const { readOliveYoungProductHeader, readOliveYoungDescription } = require("../src/malls/oliveyoung/detail");
const { readOliveYoungOptions } = require("../src/malls/oliveyoung/options");
const { createOliveYoungProduct } = require("../src/malls/oliveyoung/product");
const { createOliveYoungTranslator } = require("../src/malls/oliveyoung/translation");
const { bindAbortToBrowser, getLightweightLaunchArgs } = require("../src/utils/browser");
const { createCollectionProxy, ensureDataImpulseTaskProxy, inferProxyProvider } = require("../src/utils/collection-proxy");
const { isTerminalStickyConnectionError } = require("../src/utils/collection-failure");
const { createAbortError, getErrorMessage } = require("../src/utils/common");
const { writeJsonAtomically } = require("../src/utils/detail-checkpoint");
const { createRunFiles } = require("../src/utils/files");
const { isRetryableSiteError, withSiteRetry } = require("../src/utils/site-safety");

const ORIGIN = "https://www.oliveyoung.co.kr";
const MAIN_URL = new URL("/store/main/main.do?oy=0", ORIGIN);
const RANKING_URL = new URL("/store/main/getBestList.do?t_page=%EB%9E%AD%ED%82%B9&t_click=GNB&t_gnb_type=%EB%9E%AD%ED%82%B9&t_swiping_type=N", ORIGIN);
const DETAIL_PATH = "/store/goods/getGoodsDetail.do";
const RANKING_LINKS = "ul.cate_prd_list > li .prd_info a[href]:not(.TabsConts:not(.on) a)";
const RANKING_LIMITS = [1, 10, 50, 100];
const BROWSER_MODES = ["headed", "headed-no-images", "headless"];
const NAVIGATION_TIMEOUT_MS = 60_000;
const DEFAULT_REQUEST_DELAY_MS = 1_000;
const MAX_REQUEST_DELAY_MS = 60_000;

async function visit(page, url, label, referer) {
  let response;
  try {
    response = await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: NAVIGATION_TIMEOUT_MS, referer });
  } catch (error) {
    throw new Error(`${label}에 접속하지 못했습니다. ${getErrorMessage(error).split("\n", 1)[0]}`, { cause: error });
  }

  if (!response?.ok()) {
    const status = response ? `HTTP ${response.status()}` : "응답 없음";
    throw Object.assign(new Error(`${label}에 접속하지 못했습니다. (${status})`), {
      statusCode: response?.status(),
    });
  }

  const location = new URL(page.url());
  if (location.origin !== ORIGIN || location.pathname !== url.pathname ||
      location.searchParams.get("goodsNo") !== url.searchParams.get("goodsNo")) {
    throw new Error(`${label} 요청이 다른 페이지로 이동했습니다.`);
  }
  return location;
}

async function readDetailLinks(page) {
  const links = page.locator(RANKING_LINKS);
  try {
    await links.first().waitFor({ state: "attached" });
  } catch (error) {
    if (error.name !== "TimeoutError") throw error;
    throw new Error("올리브영 랭킹에서 상품 상세 링크를 찾지 못했습니다.");
  }

  const hrefs = await links.evaluateAll((anchors) => anchors.map((anchor) => anchor.href));
  const details = new Map();
  for (const href of hrefs) {
    if (!URL.canParse(href)) continue;
    const url = new URL(href);
    if (url.origin !== ORIGIN || url.pathname !== DETAIL_PATH || url.username || url.password) continue;
    const goodsNo = url.searchParams.get("goodsNo")?.trim();
    if (goodsNo && !details.has(goodsNo)) details.set(goodsNo, url);
  }
  if (!details.size) throw new Error("올리브영 랭킹에서 상품 상세 링크를 찾지 못했습니다.");
  return Array.from(details.values());
}

async function readProduct(page, detailUrl, { goodsNo, number, total, referer, signal }) {
  let navigated = false;
  let stage = "상세 페이지 접속";
  try {
    await visit(page, detailUrl, `올리브영 상품 상세 페이지 ${number}/${total}`, referer);
    navigated = true;
    stage = "상품 기본 정보";
    const header = await readOliveYoungProductHeader(page, { signal });
    stage = "옵션 선택 및 재고 확인";
    const inventory = await readOliveYoungOptions(page, { signal });
    stage = "상품 설명 및 제공고시";
    const description = await readOliveYoungDescription(page, { signal });
    return createOliveYoungProduct(goodsNo, { ...header, ...description }, inventory);
  } catch (error) {
    signal.throwIfAborted();
    const message = `${goodsNo} · ${stage} · ${getErrorMessage(error).split("\n", 1)[0]}`;
    throw Object.assign(new Error(message, { cause: error }), { navigated, statusCode: error?.statusCode });
  }
}

function isRetryableProductError(error, signal) {
  if ([401, 451].includes(error.statusCode) || isTerminalStickyConnectionError(error)) return false;
  return error.navigated || isRetryableSiteError(error, {
    signal,
    retryUnknownErrors: false,
    extraPatterns: [/net::ERR_(?:TIMED_OUT|EMPTY_RESPONSE|PROXY_CONNECTION_FAILED|TUNNEL_CONNECTION_FAILED)\b/i],
  });
}

function translationFailure(error) {
  if (error?.code === "insufficient_quota") {
    return { message: "OpenAI API 사용 한도에 도달했습니다.", stop: true };
  }
  const status = error?.status;
  if (status === 401) return { message: "OpenAI API 키를 인증하지 못했습니다.", stop: true };
  if (status === 403 || status === 404) return { message: "이 OpenAI API 키로 번역 모델을 사용할 수 없습니다.", stop: true };
  if (status === 429) return { message: "OpenAI API 요청 한도에 도달했습니다.", stop: true };
  return { message: "OpenAI API에서 상품 번역을 완료하지 못했습니다.", stop: false };
}

function createOliveYoungCollector({
  getProxy,
  getOutputDirectory,
  getOpenAi,
  createTranslator = createOliveYoungTranslator,
  createRunId = randomUUID,
  onProgress = () => {},
  browserType = chromium,
}) {
  let activeRun = null;

  async function run(input) {
    if (activeRun) throw new Error("올리브영 수집이 진행 중입니다.");
    const {
      proxyProfileId, openAiProfileId = "", browserMode = "headed", scope = "ranking", limit = 100,
      requestDelayMs = DEFAULT_REQUEST_DELAY_MS,
    } = input ?? {};
    if (scope !== "ranking") {
      throw new Error("올리브영 수집 범위는 랭킹만 선택할 수 있습니다.");
    }
    if (!RANKING_LIMITS.includes(limit)) {
      const choices = RANKING_LIMITS.map(count => `${count}개`).join(", ");
      throw new Error(`랭킹 수집 개수는 ${choices} 중에서 선택하세요.`);
    }
    if (typeof proxyProfileId !== "string" || !proxyProfileId.trim()) {
      throw new Error("올리브영 수집에 사용할 프록시를 선택하세요.");
    }
    if (!BROWSER_MODES.includes(browserMode)) {
      throw new Error("올리브영 수집 브라우저 표시 설정이 올바르지 않습니다.");
    }
    if (typeof openAiProfileId !== "string") {
      throw new Error("올리브영 번역에 사용할 OpenAI API 키를 다시 선택하세요.");
    }
    if (!Number.isSafeInteger(requestDelayMs) || requestDelayMs < 0 || requestDelayMs > MAX_REQUEST_DELAY_MS) {
      throw new Error(`상품 간 대기 시간은 0~${MAX_REQUEST_DELAY_MS}ms 범위의 정수로 입력하세요.`);
    }

    const profile = getProxy(proxyProfileId.trim());
    if (!profile) throw new Error("선택한 프록시를 찾을 수 없습니다.");
    let proxy = normalizeProxyCredentials(profile, "올리브영 프록시");
    const provider = profile.provider || inferProxyProvider(proxy.server);
    proxy = provider === "decodo" ? createCollectionProxy(proxy, true, provider) : ensureDataImpulseTaskProxy(proxy, provider);
    const translationProfileId = openAiProfileId.trim();
    const translateProduct = translationProfileId ? createTranslator(getOpenAi(translationProfileId)) : null;
    const outputDirectory = getOutputDirectory();
    const showBrowser = browserMode !== "headless";
    const launchOptions = {
      headless: !showBrowser,
      args: getLightweightLaunchArgs({ showBrowser, blockImages: browserMode !== "headed" }),
    };

    const runState = { controller: new AbortController(), closing: false };
    const { signal } = runState.controller;
    activeRun = runState;
    let browser;
    let unbindAbort;
    async function closeBrowser() {
      unbindAbort?.();
      unbindAbort = undefined;
      await browser?.close().catch(() => {});
      browser = undefined;
    }

    async function openRanking(initial = false) {
      signal.throwIfAborted();
      if (initial) onProgress({ stage: "main", browserMode, proxyProfileName: profile.name });
      return withSiteRetry(async () => {
        browser = await browserType.launch(launchOptions);
        unbindAbort = bindAbortToBrowser(signal, browser);
        signal.throwIfAborted();
        const context = await browser.newContext({ proxy, serviceWorkers: "block" });
        const page = await context.newPage();
        const mainUrl = await visit(page, MAIN_URL, "올리브영 메인 페이지");
        if (initial) onProgress({ stage: "ranking" });
        const rankingUrl = await visit(page, RANKING_URL, "올리브영 랭킹 페이지", mainUrl.href);
        return { page, rankingUrl };
      }, { label: "올리브영 랭킹 접속", maxAttempts: 3, signal,
        shouldRetry: error => isRetryableProductError(error, signal), onRetry: closeBrowser });
    }

    try {
      let { page, rankingUrl } = await openRanking(true);
      const details = (await readDetailLinks(page)).slice(0, limit);
      const total = details.length;
      const products = [];
      let failed = 0;
      let filePath = "";
      let lastFailure = "";
      let translationFailed = 0;
      let translationError = "";
      let translationStopped = false;
      const reportProgress = (stage = "detail", extra = {}) => onProgress({
        stage, total, collected: products.length, processed: products.length + failed, filePath, ...extra,
      });
      reportProgress();

      for (const [index, detailUrl] of details.entries()) {
        signal.throwIfAborted();
        const goodsNo = detailUrl.searchParams.get("goodsNo").trim();
        let product;
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            product = await readProduct(page, detailUrl, {
              goodsNo, number: index + 1, total, referer: rankingUrl.href, signal,
            });
            break;
          } catch (error) {
            signal.throwIfAborted();
            const missing = error.statusCode === 404 || error.statusCode === 410;
            const retryable = !missing && isRetryableProductError(error, signal);
            if (attempt === 0 && retryable) {
              reportProgress("retry", {
                productId: goodsNo,
                message: `상품 번호 ${goodsNo} 수집에 실패했습니다. 새 브라우저에서 다시 시도합니다.`,
              });
              await closeBrowser();
              ({ page, rankingUrl } = await openRanking());
              continue;
            }
            if (!missing && (!retryable || !error.navigated || page.isClosed())) throw error;
            failed++;
            lastFailure = error.message;
            break;
          }
        }
        signal.throwIfAborted();
        if (product) {
          if (translationStopped) {
            translationFailed++;
          } else if (translateProduct) {
            reportProgress("translation");
            try {
              product = await translateProduct(product, { signal });
            } catch (error) {
              signal.throwIfAborted();
              const failure = translationFailure(error);
              translationFailed++;
              translationError = failure.message;
              translationStopped = failure.stop;
            }
          }
          signal.throwIfAborted();
          const nextFile = filePath || createRunFiles(outputDirectory, "oliveyoung", createRunId()).resultJson;
          await writeJsonAtomically(nextFile, [...products, product]);
          filePath = nextFile;
          products.push(product);
        }
        reportProgress();
        if (index + 1 < total && requestDelayMs > 0) {
          await delay(requestDelayMs, undefined, { signal });
        }
      }

      signal.throwIfAborted();
      if (!products.length) throw new Error(`올리브영 상품 상세 정보를 수집하지 못했습니다. ${lastFailure}`);
      return {
        collected: products.length, total, failed, filePath,
        ...(translationFailed ? { translationFailed, translationError } : {}),
      };
    } catch (error) {
      signal.throwIfAborted();
      throw error;
    } finally {
      runState.closing = true;
      await closeBrowser();
      activeRun = null;
    }
  }

  function cancel() {
    if (!activeRun || activeRun.closing || activeRun.controller.signal.aborted) return false;
    activeRun.controller.abort(createAbortError("올리브영 수집이 취소되었습니다."));
    return true;
  }

  return { run, cancel };
}

module.exports = { createOliveYoungCollector };
