// src/malls/cheonyu/site.js
// 목적: 천유 로그인, 상품 목록 탐색과 일괄 장바구니 담기 및 옵션 팝업 처리를 담당한다.

const cheerio = require("cheerio");
const { extractPageNumber } = require("../shared/parsing");
const { performance } = require("node:perf_hooks");
const { fillFirstAvailable } = require("../../utils/browser");
const { recordDiagnostic, describeDiagnosticPage } = require("../../utils/collection-diagnostics");
const { beginLoginDiagnostics, watchLoginRejection } = require("./login-diagnostics");
const { withLoginDeadline } = require("./login-deadline");
const {
  classifyCheonyuOptionRows,
  EXPLICIT_NO_OPTION_LABELS,
  MATCHED_DEFAULT_OPTION_STOCK,
  isDefaultOptionCandidate,
  parseObservedCheonyuStock,
} = require("./option-classification");
const { isRecoverableStickySessionError, isTerminalStickyConnectionError } = require("../../utils/collection-failure");
const {
  formatMs,
  normalizeWhitespace,
  sleep,
  throwIfAborted,
  toNumber,
} = require("../../utils/common");
const {
  inferBrand,
  inferCategory,
  normalizeProductName,
  parsePackageInfo,
} = require("../../utils/inventory");
const {
  createNonRetryableError,
  getSafetyNumber,
  isRetryableSiteError,
  markSiteError,
  resetPageState,
  withSiteRetry,
} = require("../../utils/site-safety");
const { gotoCheonyuWithRetry, observeCheonyuRateLimit, waitForCheonyuCooldown } = require("./request-limiter");

const {
  logCheonyuWarn,
  logCheonyuSuccess,
  logCheonyuInfo,
} = require("./logger");

const CHEONYU_PAGE_PACING_BUDGET_MS = 2 * 60 * 1000;
const isAuthenticatedNewOptionProbe = config =>
  (config.newProductOptionAccount === true || config.optionBarcodeOnly === true) && config.anonymousCollection === false;
const isProductIdOptionProbe = config => config.collectionKind === "newProducts" && config.newProductScope === "productIds";
const CHEONYU_PAGE_HARD_COOLDOWN_MS = 30 * 1000;
const CHEONYU_POPUP_PROGRESS_POLL_MS = 2000;
const CHEONYU_POPUP_MAX_ADAPTIVE_WAIT_MS = 20 * 1000;
const CHEONYU_PAGE_POPUP_ADAPTIVE_BUDGET_MS =
  CHEONYU_PAGE_PACING_BUDGET_MS - CHEONYU_PAGE_HARD_COOLDOWN_MS;
const CHEONYU_POPUP_NO_PROGRESS_POLL_LIMIT = 3;
const CHEONYU_HIGH_POPUP_MISSING_RATIO = 0.1;
const CHEONYU_DEFERRED_RETRY_BATCH_SIZE = 20;
const CHEONYU_POPULAR_RETRY_BATCH_SIZES = [CHEONYU_DEFERRED_RETRY_BATCH_SIZE, 5, 1];

// 천유닷컴 페이지에서 성능·DOM 상태를 읽는다.
async function readCheonyuPageRuntimeSnapshot(page) {
  try {
    return await page.evaluate(() => {
      const memory =
        typeof performance !== "undefined" && performance?.memory
          ? {
              usedJSHeapSizeMB: +(
                (performance.memory.usedJSHeapSize || 0) / 1024 / 1024
              ).toFixed(2),
              totalJSHeapSizeMB: +(
                (performance.memory.totalJSHeapSize || 0) / 1024 / 1024
              ).toFixed(2),
              jsHeapSizeLimitMB: +(
                (performance.memory.jsHeapSizeLimit || 0) / 1024 / 1024
              ).toFixed(2),
            }
          : null;

      return {
        readyState: document.readyState,
        location: String(location?.href || ""),
        domNodeCount: document.querySelectorAll("*").length,
        visibleNodeCount: document.querySelectorAll(":not(style):not(script)").length,
        manyAddCount: document.querySelectorAll(".many_add, .many_add_wrap")
          .length,
        popupCount: document.querySelectorAll("table#opSelectedList").length,
        memory,
      };
    });
  } catch {
    return null;
  }
}

const CHEONYU_SITE = {
  urls: {
    login: "/member/login.html",
    list: "/product/list.html",
    cart: "/order/cart.html",
  },
  selectors: {
    login: {
      idInputs: [
        "input[name='inMID']",
        "input[name='userID']",
        "input[name='memberID']",
        "input[name='id']",
        "input[name='loginID']",
        "input[type='text']",
      ],
      passwordInputs: [
        "input[name='inMPW']",
        "input[name='userPW']",
        "input[name='memberPW']",
        "input[name='pw']",
        "input[name='password']",
        "input[type='password']",
      ],
      submitButtons: [
        "input[type='submit']",
        "button[type='submit']",
        "input[type='image']",
        "button:has-text('로그인')",
        "a:has-text('로그인')",
      ],
      logoutLink:
        'a[href="/member/logout.html"], a[href*="/member/logout"]',
    },
    list: {
      productCount: "#ProductCount",
      productCheck: 'input[name="inPcheck"][id="inPcheck"]',
      productLink: 'a.pLink[href*="/product/view.html?qIDX="]',
      productName: ".m_pdt_list_name",
      consumerPrice: ".m_pdt_list_icon .sale",
      optionBadge: '.m_pdt_list_icon img[src*="/btn_option.gif"]',
      productImage: "a.pLink img",
      soldOut: ".soldout_bg",
      addButton: "#btn_addCart",
      countInput: 'input[name="inPcount"][id="inPcount"]',
      maxStockInput: 'input[name="inMaxStock"][id="inMaxStock"]',
      porderMinusInput:
        'input[name="inPorderMinus"][id="inPorderMinus"]',
      bulkButton: ".all_add_btn",
      optionTable: "table#opSelectedList",
      manyAddWrap: ".many_add_wrap",
    },
  },
};

/** 로그인 완료 HTML에서 로그인 상태를 판독한다. */
function parseLoginState(html) {
  const $ = cheerio.load(html);
  const bodyText = normalizeWhitespace($("body").text());
  const hasLogoutLink =
    $(CHEONYU_SITE.selectors.login.logoutLink).length > 0;

  if (!bodyText) {
    logCheonyuWarn(
      "[LOGIN] 천유닷컴 로그인 상태 판독 실패: body 비어 있음",
    );
  }
  
  return {
    loggedIn: hasLogoutLink,
    bodyText: bodyText.slice(0, 500),
  };
}

/** 공통 사이트 안전 모듈로 천유 페이지 이동을 복구한다. */
async function gotoCheonyuSafely(
  page,
  url,
  config,
  label,
  signal,
  {
    readySelector = "",
    maxAttempts = null,
    waitUntil = "domcontentloaded",
    acceptReadySelectorAfterNavigationError = true,
    listRequest = false,
  } = {},
) {
  const attempts =
    Number(maxAttempts) ||
    getSafetyNumber(config, "navigationRetryCount", 4, 2, 8);
  const hardResetEvery = getSafetyNumber(
    config,
    "navigationHardResetEvery",
    3,
    2,
    10,
  );

  return gotoCheonyuWithRetry(page, url, {
    label: `[CHEONYU] ${label}`,
    signal,
    listRequest,
    maxAttempts: attempts,
    timeoutMs: config.navigationTimeoutMs,
    waitUntil,
    readySelector,
    readyTimeoutMs: config.navigationTimeoutMs,
    acceptReadySelectorAfterNavigationError,
    handoffProxyFailure: ["shortTerm", "inventory", "changes"].includes(config.collectionKind) || isAuthenticatedNewOptionProbe(config),
    onNavigationErrorReady: ({ error }) => {
      logCheonyuWarn(
        `[CHEONYU] ${label} 이동은 완료 신호 전에 실패했지만 ` +
          `필수 목록 요소가 이미 생성되어 현재 문서로 계속 진행합니다. ` +
          `(${error?.message || error})`,
      );
    },
    baseDelayMs: 900,
    maxDelayMs: 15000,
    multiplier: 1.6,
    beforeAttempt: async ({ attempt }) => {
      if (attempt > 1 && (attempt - 1) % hardResetEvery === 0) {
        logCheonyuWarn(
          `[CHEONYU] ${label} 이동 상태를 초기화합니다. (${attempt}/${attempts})`,
        );
        await resetPageState(page, {
          signal,
          delayMs: 700,
        });
      }
    },
  });
}

/** 공통 계정 설정으로 천유닷컴에 로그인한다. */
async function loginCheonyuSteps(
  page,
  config,
  signal,
  {
    verificationTarget = "list",
  } = {},
  diagnostics,
) {
  const selectors = CHEONYU_SITE.selectors.login;
  const loginRequestTimeoutMs = Math.max(
    5000,
    Math.min(Number(config.navigationTimeoutMs) || 60000, 30000),
  );

  logCheonyuInfo("[LOGIN] 천유닷컴 로그인 시작");

  /** 메인 페이지를 열지 않아도 프록시 접속 시 한국어 모드를 유지한다. */
  await page.context().addCookies([
    {
      name: "is_korean_mode",
      value: "Y",
      url: new URL("/", config.baseUrl).toString(),
    },
  ]);

  await gotoCheonyuSafely(
    page,
    new URL(CHEONYU_SITE.urls.login, config.baseUrl).toString(),
    config,
    "로그인 페이지",
    signal,
    {
      readySelector: selectors.passwordInputs.join(", "),
    },
  );

  throwIfAborted(signal);
  await fillFirstAvailable(page, selectors.idInputs, config.accountId, "ID");
  throwIfAborted(signal);
  await fillFirstAvailable(page, selectors.passwordInputs, config.accountPw, "PW");
  throwIfAborted(signal);

  let submitted = false;

  for (const selector of selectors.submitButtons) {
    const locator = page.locator(selector).first();

    if ((await locator.count()) < 1) continue;
    await diagnostics?.beforeSubmit();
    await waitForCheonyuCooldown(signal);

    const [loginResponse] = await Promise.all([
      page.waitForResponse(
        (response) => {
          const request = response.request();

          try {
            return (
              request.method() === "POST" &&
              new URL(response.url()).pathname.endsWith(
                "/member/loginResult.html",
              )
            );
          } catch {
            return false;
          }
        },
        {
          timeout: loginRequestTimeoutMs,
        },
      ),
      locator.click({ noWaitAfter: true }),
    ]);

    observeCheonyuRateLimit(loginResponse);
    throwIfAborted(signal);
    if (loginResponse.status() >= 400) {
      diagnostics?.afterResponse(loginResponse);
      throw new Error(
        `천유닷컴 로그인 요청 실패: HTTP ${loginResponse.status()}`,
      );
    }

    let loginResponseTimer = null;
    let loginResponseError;

    try {
      loginResponseError = await Promise.race([
        loginResponse.finished(),
        new Promise((_, reject) => {
          loginResponseTimer = setTimeout(
            () => reject(new Error("천유닷컴 로그인 응답 완료 대기 시간초과")),
            loginRequestTimeoutMs,
          );
        }),
      ]);
    } finally {
      if (loginResponseTimer) clearTimeout(loginResponseTimer);
      diagnostics?.afterResponse(loginResponse, !loginResponseError);
    }

    if (loginResponseError) throw loginResponseError;
    throwIfAborted(signal);

    submitted = true;
    break;
  }

  if (!submitted) {
    throw new Error("천유닷컴 로그인 버튼을 찾지 못했습니다.");
  }

  const verifyOnCart = verificationTarget === "cart";
  const verifyOnBrands = verificationTarget === "brands";
  const verifyOnHome = verificationTarget === "home";
  const listSelectors = CHEONYU_SITE.selectors.list;
  const verificationUrl = verifyOnCart
    ? new URL(CHEONYU_SITE.urls.cart, config.baseUrl).toString()
    : verifyOnHome ? new URL("/", config.baseUrl).toString() : verifyOnBrands
      ? new URL("/brand/brand.html", config.baseUrl).toString()
      : buildListUrl(1, config);
  const verificationReadySelector = verifyOnCart
    ? [
        "#cartTable",
        'a[href*="/member/login"]',
        ...selectors.passwordInputs,
      ].join(", ")
    : verifyOnHome ? `${selectors.logoutLink}, ${selectors.passwordInputs.join(", ")}` : verifyOnBrands
      ? `.brand-list-view, ${selectors.passwordInputs.join(", ")}`
      : [
        selectors.logoutLink,
        listSelectors.productCount,
        listSelectors.productCheck,
        listSelectors.productLink,
        ...selectors.passwordInputs,
      ].join(", ");

  logCheonyuInfo(
    verifyOnCart
      ? "[LOGIN] 장바구니 페이지에서 로그인 확인 및 정리 준비"
      : verifyOnHome ? "[LOGIN] 메인 페이지에서 로그인 확인" : verifyOnBrands ? "[LOGIN] 브랜드 목록에서 로그인 확인" : "[LOGIN] 메인 페이지를 건너뛰고 전체 상품 목록으로 이동",
  );

  diagnostics?.markVerification(verificationTarget);
  await gotoCheonyuSafely(
    page,
    verificationUrl,
    config,
    verifyOnCart ? "로그인 확인 및 장바구니" : verifyOnHome ? "로그인 확인 및 메인 페이지"
      : verifyOnBrands ? "로그인 확인 및 브랜드 목록" : "로그인 확인 및 상품 목록",
    signal,
    { readySelector: verificationReadySelector, listRequest: !verifyOnCart && !verifyOnHome },
  );

  let verificationHtml;

  if (verifyOnCart) {
    if ((await page.locator(selectors.logoutLink).count()) < 1) {
      throw new Error("천유닷컴 로그인 성공 확인에 실패했습니다.");
    }

    /** 기존 장바구니 읽기와 같은 table 확인·렌더링 안정화를 보존한다. */
    await page.waitForSelector("#cartTable", {
      timeout: config.navigationTimeoutMs,
    });
    await sleep(config.collectionMode === "general" ? 300 : 1500);

    if ((await page.locator(selectors.logoutLink).count()) < 1) {
      throw new Error("천유닷컴 장바구니에서 로그인 상태가 해제되었습니다.");
    }

    verificationHtml = await page.content();
  } else {
    verificationHtml = await page.content();

    if (!parseLoginState(verificationHtml).loggedIn) {
      throw new Error("천유닷컴 로그인 성공 확인에 실패했습니다.");
    }
  }

  throwIfAborted(signal);
  logCheonyuSuccess("[LOGIN] 천유닷컴 로그인 성공");

  return {
    verificationTarget: verifyOnCart ? "cart" : verifyOnBrands ? "brands" : "list",
    verificationUrl,
    html: verificationHtml,
  };
}

/** 로그인 시도와 결과를 실제 페이지의 프록시·세션에 연결해 남긴다. */
async function loginCheonyu(page, config, signal, options) {
  await waitForCheonyuCooldown(signal);
  recordDiagnostic("login-start", describeDiagnosticPage(page));
  const diagnostics = beginLoginDiagnostics(page, config, CHEONYU_SITE.selectors.login);
  const rejection = watchLoginRejection(page);
  const rejected = new AbortController();
  const denied = rejection.rejected.catch(error => {
    rejected.abort(error);
    // Interrupt the pending verification/action so it cannot navigate after the handoff.
    void Promise.resolve().then(() => page.close({ runBeforeUnload: false })).catch(() => {});
    throw error;
  });
  try {
    let result;
    try {
      result = await withLoginDeadline(page, signal, loginSignal => Promise.race([
        loginCheonyuSteps(page, config, AbortSignal.any([loginSignal, rejected.signal]), options, diagnostics), denied,
      ]));
    } finally {
      await diagnostics?.finish();
    }
    recordDiagnostic("login-succeeded", describeDiagnosticPage(page));
    return result;
  } catch (error) {
    const failure = signal?.aborted ? error : rejection.getError() || error;
    recordDiagnostic("login-failed", { ...describeDiagnosticPage(page), error: failure });
    throw failure;
  } finally {
    rejection.dispose();
  }
}

/** 공통 카테고리·페이지 설정으로 천유 상품 목록 URL을 생성한다. */
function buildListUrl(pageNo, config) {
  const url = new URL(config.listUrl || CHEONYU_SITE.urls.list, config.baseUrl);

  url.searchParams.set("page", String(pageNo));
  url.searchParams.set("cateIDX", String(config.category));
  url.searchParams.set("listSize", String(config.pageSize));

  return url.toString();
}

/** 현재 탭이 요청한 천유 상품 목록인지 판독한다. */
function isSameCheonyuListUrl(currentUrl, expectedUrl) {
  try {
    const current = new URL(currentUrl);
    const expected = new URL(expectedUrl);
    const normalizeHost = (value) =>
      String(value || "").toLowerCase().replace(/^www\./, "");
    const comparedSearchParams = expected.searchParams.has("s2")
      ? [...expected.searchParams.keys()]
      : ["page", "cateIDX", "listSize"];

    return (
      normalizeHost(current.hostname) === normalizeHost(expected.hostname) &&
      current.protocol === expected.protocol && current.port === expected.port &&
      current.pathname === expected.pathname &&
      comparedSearchParams.every(
        (key) => (current.searchParams.get(key) ?? "") === (expected.searchParams.get(key) ?? ""),
      )
    );
  } catch {
    return false;
  }
}

/** 목록 HTML에서 전체 상품 수를 추출한다. */
function parseTotalProductCount(html) {
  const $ = cheerio.load(html);
  const countNode = $(CHEONYU_SITE.selectors.list.productCount).first();
  const selectorCount = toNumber(
    countNode.text() || countNode.attr("value") || "",
  );

  if (selectorCount > 0) return selectorCount;

  const bodyText = normalizeWhitespace($("body").text());
  const patterns = [
    /전체\s*([\d,]+)\s*개\s*의\s*상품이\s*등록되어\s*있습니다/i,
    /전체\s*([\d,]+)\s*개의\s*상품이\s*등록되어\s*있습니다/i,
    /전체\s*([\d,]+)\s*개\s*의\s*상품/i,
    /전체\s*([\d,]+)\s*개의\s*상품/i,
  ];

  for (const pattern of patterns) {
    const count = toNumber(bodyText.match(pattern)?.[1]);
    if (count > 0) return count;
  }

  return 0;
}

/** 이미 확보한 상품 목록을 페이지별로 묶는다. */
function groupProductsByPage(products) {
  const groups = new Map();

  for (const product of products) {
    const pageNo = Number(product.page || 0);

    if (!pageNo) continue;

    if (!groups.has(pageNo)) {
      groups.set(pageNo, []);
    }

    groups.get(pageNo).push(product);
  }

  return Array.from(groups.entries()).sort((a, b) => a[0] - b[0]);
}

/**
 * 일반 수집으로 확보한 상품 목록을 이용해
 * 지정 상품만 목록 페이지에서 체크 후 장바구니에 담는다.
 */
async function addProductsFromListPagesToCart(
  page,
  products,
  config,
  onProgress = () => { },
  signal,
) {
  throwIfAborted(signal);

  if (isProductIdOptionProbe(config)) {
    const allTargets = [];
    const pageResults = [];
    for (const product of products) {
      throwIfAborted(signal);
      const pageNo = Number(product.page) || 1;
      onProgress({ stage: "cart", currentPage: pageNo,
        message: `천유 상품 ${product.productId}의 옵션을 장바구니에서 확인합니다.` });
      const bulkResult = await addCheonyuProductBatchesToCart(
        page, pageNo, config, [product], signal,
      );
      allTargets.push(product);
      pageResults.push({ page: pageNo, targetCount: 1, bulkResult });
    }
    return { allTargets, pageResults };
  }

  const groups = groupProductsByPage(products);
  const pageResults = [];
  const allTargets = [];

  for (const [pageNo, pageProducts] of groups) {
    throwIfAborted(signal);

    onProgress({
      stage: "cart",
      message: `천유 ${pageNo}페이지 상품 ${pageProducts.length}개 장바구니 담기`,
      currentPage: pageNo,
    });

    const { candidates, html } = await collectListCandidates(
      page,
      pageNo,
      config,
      null,
      signal,
    );
    if (isAuthenticatedNewOptionProbe(config) && !parseLoginState(html).loggedIn) {
      throw Object.assign(new Error("상품 목록에서 천유 로그인 상태를 확인하지 못했습니다."),
        { code: "CHEONYU_LOGIN_REQUIRED" });
    }
    const requestMap = new Map(
      pageProducts.map((item) => [String(item.productId), item]),
    );
    const targets = candidates
      .filter((candidate) => requestMap.has(String(candidate.productId)))
      .map((candidate) => ({
        ...candidate,
        ...requestMap.get(String(candidate.productId)),
      }));

    if (targets.length !== pageProducts.length) {
      const foundIds = new Set(targets.map((item) => String(item.productId)));
      const missingIds = pageProducts
        .filter((item) => !foundIds.has(String(item.productId)))
        .map((item) => item.productId);

      throw new Error(`천유 목록에서 상품을 찾지 못했습니다: ${missingIds.join(", ")}`);
    }

    const bulkResult = await addCheonyuProductBatchesToCart(
      page,
      pageNo,
      config,
      targets,
      signal,
    );

    allTargets.push(...targets);
    pageResults.push({
      page: pageNo,
      targetCount: targets.length,
      bulkResult,
    });
  }

  return {
    allTargets,
    pageResults,
  };
}

/** 명시적인 마지막 페이지 이동 링크를 찾는다. */
function parseExplicitLastPage(html, config) {
  const $ = cheerio.load(html);
  let lastPage = 0;

  $("a, button").each((_, element) => {
    const item = $(element);
    const marker = normalizeWhitespace(
      [
        item.text(),
        item.attr("class"),
        item.attr("title"),
        item.attr("aria-label"),
        item.attr("rel"),
        item.find("img").first().attr("alt"),
      ]
        .filter(Boolean)
        .join(" "),
    );

    if (
      !/마지막|맨끝|끝으로|last\b|btn[_-]?last|page[_-]?last|≫|»|>>/i.test(
        marker,
      )
    ) {
      return;
    }

    lastPage = Math.max(
      lastPage,
      extractPageNumber(item.attr("href"), config.baseUrl),
      extractPageNumber(item.attr("onclick"), config.baseUrl),
      extractPageNumber(item.attr("data-page"), config.baseUrl),
    );
  });

  return lastPage;
}

/** 첫 목록 HTML을 전체 상품 수와 마지막 페이지 정보로 변환한다. */
function parseCatalogInfo(html, config) {
  const totalProductCount = parseTotalProductCount(html);

  if (totalProductCount > 0) {
    return {
      totalProductCount,
      lastPage: Math.max(1, Math.ceil(totalProductCount / config.pageSize)),
      source: "product-count",
    };
  }

  const explicitLastPage = parseExplicitLastPage(html, config);

  if (explicitLastPage > 0) {
    return {
      totalProductCount: null,
      lastPage: explicitLastPage,
      source: "last-page-link",
    };
  }

  return {
    totalProductCount: null,
    lastPage: 0,
    source: "not-detected",
  };
}

/** 첫 목록 페이지에서 전체 상품 수와 마지막 페이지를 감지한다. */
async function detectCatalog(page, config, signal) {
  const url = buildListUrl(1, config);
  const selectors = CHEONYU_SITE.selectors.list;
  const readySelector = [
    CHEONYU_SITE.selectors.login.logoutLink,
    selectors.productCount,
    selectors.productCheck,
    selectors.productLink,
  ].join(", ");

  logCheonyuInfo(`[PAGE DETECT] ${url}`);

  let canReuseCurrentPage = false;

  if (isSameCheonyuListUrl(page.url(), url)) {
    canReuseCurrentPage = (await page.locator(readySelector).count()) > 0;
  }

  if (canReuseCurrentPage) {
    logCheonyuSuccess("[PAGE DETECT] 현재 상품 목록 1페이지 재사용");
  } else {
    await gotoCheonyuSafely(
      page,
      url,
      config,
      "상품 목록 감지",
      signal,
      {
        readySelector,
        listRequest: true,
      },
    );
  }

  /** ProductCount가 비동기로 채워지는 경우를 최대 30초까지 기다린다. */
  await page
    .waitForFunction(
      (selector) => {
        const element = document.querySelector(selector);
        const value = String(
          element?.textContent || element?.value || "",
        ).replace(/[^\d]/g, "");

        return Number(value) > 0;
      },
      selectors.productCount,
      { timeout: Math.min(config.navigationTimeoutMs, 30000) },
    )
    .catch(() => null);

  const html = await page.content();
  const info = parseCatalogInfo(html, config);

  if (config.pageEnd === 0 && info.lastPage < 1) {
    throw new Error(
      "PAGE_END=0 자동 모드에서 천유닷컴 마지막 페이지를 감지하지 못했습니다.",
    );
  }

  if (info.lastPage > config.maxSafePages) {
    throw new Error(
      `감지된 마지막 페이지(${info.lastPage})가 안전 한도(${config.maxSafePages})를 초과했습니다.`,
    );
  }

  return {
    ...info,
    html,
    url,
  };
}

/** 수동 또는 자동 설정을 실제 수집 범위로 변환한다. */
async function resolvePageRange(page, config, signal) {
  const detection = await detectCatalog(page, config, signal);
  const detectedLastPage = detection.lastPage || null;
  let pageEnd = config.pageEnd;
  let mode = "manual";

  if (config.pageEnd === 0) {
    pageEnd = detection.lastPage;
    mode = "auto";
  } else if (detectedLastPage && config.pageEnd > detectedLastPage) {
    pageEnd = detectedLastPage;
    mode = "manual-capped";
  }

  if (config.pageStart > pageEnd) {
    throw new Error(
      `PAGE_START(${config.pageStart})가 마지막 페이지(${pageEnd})보다 큽니다.`,
    );
  }

  return {
    pageRange: {
      mode,
      pageStart: config.pageStart,
      pageEnd,
      requestedPageEnd: config.pageEnd,
      detectedLastPage,
      detectedTotalProductCount: detection.totalProductCount,
      detectionSource: detection.source,
      collectedLastPage: null,
      collectedPageCount: 0,
      stopReason: "completed-range",
    },
    firstPageHtml: detection.html,
  };
}

/** 상품 목록 HTML을 Cheerio로 파싱한다. */
function parseListHtml(html, pageNo, config) {
  const $ = cheerio.load(html);
  const selectors = CHEONYU_SITE.selectors.list;
  const collectDetailFields = config.collectionMode === "detail";
  const candidates = [];

  const popular = config.inventoryBest === "popular";
  const rankedCards = new Set();
  const listScope = $("#sub_list").first();
  const rankedSelector = `${selectors.productLink}, ${selectors.productCheck}`;
  const listElements = popular ? (listScope.length ? listScope.find(rankedSelector) : $(rankedSelector)).toArray()
    : config.anonymousCollection
    ? $(selectors.productLink).toArray().filter((element, index, elements) =>
      elements.findIndex(other => $(other).closest("li")[0] === $(element).closest("li")[0]) === index)
    : $(selectors.productCheck).toArray();
  $(listElements).each((index, check) => {
    const item = $(check).closest("li");
    if (!item.length || (popular && rankedCards.has(item[0]))) return;
    if (popular) rankedCards.add(item[0]);

    const href = item.find(selectors.productLink).first().attr("href") || "";
    let productId = popular ? item.find(selectors.productCheck).first().attr("value") : $(check).attr("value");
    if (config.anonymousCollection || (popular && !productId)) {
      const link = config.anonymousCollection ? $(check).attr("href") : href;
      productId = link && new URL(link, config.baseUrl).searchParams.get("qIDX");
    }
    if (!productId) return;
    const productName = normalizeProductName(
      item.find(selectors.productName).first().text() ||
      item.find(selectors.productImage).first().attr("alt") ||
      "",
    );
    const productUrl = href
      ? new URL(href, config.baseUrl).toString()
      : "";
    const consumerPrice = toNumber(item.find(selectors.consumerPrice).first().text());
    const packageInfo = collectDetailFields
      ? parsePackageInfo(productName)
      : null;
    const isSoldOut =
      item.find(selectors.soldOut).length > 0 ||
      item.closest(selectors.soldOut).length > 0;
    const hasOptionHint = item.find(selectors.optionBadge).length > 0;
    const hasAddButton = item.find(selectors.addButton).length > 0;
    const hasCountInput = item.find(selectors.countInput).length > 0;
    const cartAddable = !isSoldOut && hasAddButton && hasCountInput;

    candidates.push({
      sourceMall: config.mall,
      categoryCode: config.category,
      page: pageNo,
      index: popular ? candidates.length : index,
      productId,
      productName,
      productUrl,
      consumerPrice: Number.isFinite(consumerPrice) && consumerPrice > 0 ? consumerPrice : null,
      imageUrl: "",
      isSoldOut,
      ...(collectDetailFields || config.optionBarcodeOnly ? { hasOptionHint } : {}),
      // Anonymous pages hide purchase controls; absence is not evidence of sold-out stock.
      ...(!config.anonymousCollection ? {
        unavailableInCart: false,
        hasAddButton,
        hasCountInput,
        cartAddable,
        listMaxStock: item.find(selectors.maxStockInput).first().attr("value") || "",
        listPorderMinus: item.find(selectors.porderMinusInput).first().attr("value") || "",
      } : {}),
      ...(collectDetailFields
        ? {
            brandHint: inferBrand(productName),
            categoryHint: inferCategory(productName),
            packageQty: packageInfo.packageQty,
            packageUnit: packageInfo.packageUnit,
            packageText: packageInfo.packageText,
          }
        : {}),
      saleStatus: config.anonymousCollection ? (isSoldOut ? "SOLD_OUT" : null) : cartAddable ? "ON_SALE" : "SOLD_OUT",
    });
  });

  return candidates;
}

async function readCheonyuListHtml(page, pageNo, config, signal) {
  const selectors = CHEONYU_SITE.selectors.list;
  const listUrl = buildListUrl(pageNo, config);
  const readySelector = config.saleStatusOnly ? 'li a[href*="/product/view.html"]'
    : `${selectors.productCheck}, ${selectors.productLink}`;
  logCheonyuInfo(`[LIST ${pageNo}] 이동: ${listUrl}`);
  await gotoCheonyuSafely(page, listUrl, config, `${pageNo}페이지 목록`, signal, {
    readySelector,
    listRequest: true,
    acceptReadySelectorAfterNavigationError: !config.saleStatusOnly,
  });
  return page.content();
}

/** 한 상품 목록 페이지에서 장바구니 담기 가능한 상품을 추출한다. */
async function collectListCandidates(page, pageNo, config, cachedHtml = null, signal) {
  const html = cachedHtml || await readCheonyuListHtml(page, pageNo, config, signal);
  const candidates = parseListHtml(html, pageNo, config);
  const targets = candidates
    .filter(
      (item) => !item.isSoldOut && item.hasAddButton && item.hasCountInput,
    )
    .slice(0, config.maxPerPage);

  logCheonyuInfo(
    `[LIST ${pageNo}] 전체 ${candidates.length} | 대상 ${targets.length}`,
  );

  return {
    html,
    candidates,
    targets,
  };
}

/** 여러 상품번호를 천유 전체 목록에서 한 번의 순회로 찾는다. */
async function findCheonyuProductsByIds(
  page,
  productIds,
  config,
  onProgress = () => { },
  signal,
) {
  throwIfAborted(signal);

  const pendingIds = new Set(
    productIds.map((value) => String(value || "").trim()).filter(Boolean),
  );

  if (pendingIds.size < 1) {
    return [];
  }

  const searchConfig = {
    ...config,
    category: "-1",
    pageStart: 1,
    pageEnd: 0,
  };
  const { pageRange, firstPageHtml } = await resolvePageRange(
    page,
    searchConfig,
    signal,
  );
  const foundMap = new Map();

  for (
    let pageNo = pageRange.pageStart;
    pageNo <= pageRange.pageEnd && pendingIds.size > 0;
    pageNo += 1
  ) {
    throwIfAborted(signal);

    onProgress({
      stage: "cart-product-search",
      message: `천유 장바구니 상품 검색 ${pageNo}/${pageRange.pageEnd}페이지`,
      currentPage: pageNo,
      pageRange,
      remainingProductCount: pendingIds.size,
    });

    const { candidates } = await collectListCandidates(
      page,
      pageNo,
      searchConfig,
      pageNo === 1 ? firstPageHtml : null,
      signal,
    );

    for (const candidate of candidates) {
      const productId = String(candidate.productId);

      if (!pendingIds.has(productId)) continue;

      foundMap.set(productId, {
        ...candidate,
        page: pageNo,
      });
      pendingIds.delete(productId);
    }

    if (
      searchConfig.requestDelayMs > 0 &&
      pageNo < pageRange.pageEnd &&
      pendingIds.size > 0
    ) {
      await sleep(searchConfig.requestDelayMs);
    }
  }

  if (pendingIds.size > 0) {
    throw new Error(
      `천유 상품 목록에서 찾지 못한 상품번호: ${Array.from(pendingIds).join(", ")}`,
    );
  }

  return Array.from(foundMap.values());
}

function createCheonyuBulkRequests(targets, config) {
  const seenProductIds = new Set();

  return targets.map((item) => {
    const productId = String(item.productId || "").trim();

    if (!productId) {
      throw createNonRetryableError(
        "천유 일괄담기 대상의 상품번호가 비어 있습니다.",
        {
          code: "CHEONYU_BULK_PRODUCT_ID_INVALID",
          stage: "cheonyu-popup",
        },
      );
    }

    if (seenProductIds.has(productId)) {
      throw createNonRetryableError(
        `천유 일괄담기 대상 상품번호가 중복됐습니다: ${productId}`,
        {
          code: "CHEONYU_BULK_PRODUCT_ID_DUPLICATED",
          stage: "cheonyu-popup",
        },
      );
    }

    seenProductIds.add(productId);
    const cartRequests = Array.isArray(item.cartRequests)
      ? item.cartRequests
      : [];
    const directRequest = cartRequests.find((request) => {
      const optionId = String(request.optionId ?? "0");
      return optionId === "0" || optionId === String(item.productId);
    });

    return {
      productId,
      quantity: Math.max(
        1,
        Math.trunc(
          Number(
            directRequest?.quantity ||
            item.quantity ||
            config.cartQty ||
            1,
          ),
        ),
      ),
    };
  });
}

/** 현재 목록 페이지에서 대상 상품의 수량과 체크 상태를 지정한다. */
async function markProductsForBulkCart(page, targets, config) {
  const selectors = CHEONYU_SITE.selectors.list;
  const requests = createCheonyuBulkRequests(targets, config);

  const result = await page.evaluate(
    ({ requests, productCheck, countInput }) => {
      const requestMap = new Map(
        requests.map((request) => [String(request.productId), request]),
      );
      const selected = [];
      const blocked = [];

      const dispatchControlEvents = (control) => {
        control.dispatchEvent(new Event("input", { bubbles: true }));
        control.dispatchEvent(new Event("change", { bubbles: true }));
      };

      for (const check of document.querySelectorAll(productCheck)) {
        const productId = String(check.value || "");
        const request = requestMap.get(productId);
        const item = check.closest("li");

        if (!request) {
          if (check.checked) {
            if (!check.disabled) check.click();

            if (check.checked) {
              check.checked = false;
              dispatchControlEvents(check);
            }
          }

          continue;
        }

        if (check.disabled) {
          blocked.push({
            productId,
            checkboxDisabled: true,
          });
          continue;
        }

        /**
         * 매 시도마다 false -> click으로 전환해 사이트의 click/change handler가
         * 실제 제출 목록을 다시 만들게 한다.
         */
        if (check.checked) check.checked = false;
        check.click();

        /** click handler가 수량 input을 교체하거나 활성화할 수 있어 다시 찾는다. */
        const input = item?.querySelector(countInput);

        if (!input || input.disabled) {
          blocked.push({
            productId,
            countInputMissing: !input,
            countInputDisabled: Boolean(input?.disabled),
          });
          continue;
        }

        input.value = String(request.quantity);
        dispatchControlEvents(input);

        if (check.checked) {
          selected.push({ productId, quantity: request.quantity });
        } else {
          blocked.push({
            productId,
            checkboxRejected: true,
          });
        }
      }

      return {
        requested: requests.length,
        checked: selected.length,
        selected,
        blocked,
      };
    },
    {
      requests,
      productCheck: selectors.productCheck,
      countInput: selectors.countInput,
    },
  );

  return result;
}

async function readCheonyuBulkSelectionState(page, requests) {
  const selectors = CHEONYU_SITE.selectors.list;

  return page.evaluate(
    ({ requests, productCheck, countInput, bulkButton }) => {
      const requestMap = new Map(
        requests.map((request) => [
          String(request.productId),
          String(request.quantity),
        ]),
      );
      const seenCounts = new Map();
      const effectiveSelectedIds = [];
      const missingProductIds = [];
      const disabledProductIds = [];
      const missingCountInputIds = [];
      const disabledCountInputIds = [];
      const uncheckedProductIds = [];
      const quantityMismatchIds = [];
      const unexpectedCheckedIds = [];

      for (const check of document.querySelectorAll(productCheck)) {
        const productId = String(check.value || "");

        if (!requestMap.has(productId)) {
          if (check.checked) {
            unexpectedCheckedIds.push(productId);
          }

          continue;
        }

        seenCounts.set(productId, (seenCounts.get(productId) || 0) + 1);
        const input = check.closest("li")?.querySelector(countInput);
        let valid = true;

        if (check.disabled) {
          disabledProductIds.push(productId);
          valid = false;
        }

        if (!input) {
          missingCountInputIds.push(productId);
          valid = false;
        } else {
          if (input.disabled) {
            disabledCountInputIds.push(productId);
            valid = false;
          }

          if (String(input.value || "") !== requestMap.get(productId)) {
            quantityMismatchIds.push(productId);
            valid = false;
          }
        }

        if (!check.checked) {
          uncheckedProductIds.push(productId);
          valid = false;
        }

        if (valid) effectiveSelectedIds.push(productId);
      }

      for (const productId of requestMap.keys()) {
        if (!seenCounts.has(productId)) missingProductIds.push(productId);
      }

      const duplicateProductIds = Array.from(seenCounts.entries())
        .filter(([, count]) => count !== 1)
        .map(([productId]) => productId);
      const isVisible = (element) => {
        if (!element) return false;

        const style = window.getComputedStyle(element);
        const rect = element.getBoundingClientRect();

        return (
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          Number(style.opacity || "1") > 0 &&
          rect.width > 0 &&
          rect.height > 0
        );
      };
      const button = Array.from(document.querySelectorAll(bulkButton)).find(
        isVisible,
      );
      const bulkButtonReady = Boolean(
        button &&
        !button.disabled &&
        !button.hasAttribute("disabled") &&
        button.getAttribute("aria-disabled") !== "true",
      );
      const uniqueEffectiveIds = Array.from(new Set(effectiveSelectedIds));
      const complete =
        requestMap.size > 0 &&
        uniqueEffectiveIds.length === requestMap.size &&
        missingProductIds.length === 0 &&
        duplicateProductIds.length === 0 &&
        disabledProductIds.length === 0 &&
        missingCountInputIds.length === 0 &&
        disabledCountInputIds.length === 0 &&
        uncheckedProductIds.length === 0 &&
        quantityMismatchIds.length === 0 &&
        unexpectedCheckedIds.length === 0 &&
        bulkButtonReady;

      return {
        complete,
        requestedCount: requestMap.size,
        effectiveSelectedCount: uniqueEffectiveIds.length,
        effectiveSelectedIds: uniqueEffectiveIds.sort(),
        missingProductIds,
        duplicateProductIds,
        disabledProductIds,
        missingCountInputIds,
        disabledCountInputIds,
        uncheckedProductIds,
        quantityMismatchIds,
        unexpectedCheckedIds,
        bulkButtonReady,
      };
    },
    {
      requests,
      productCheck: selectors.productCheck,
      countInput: selectors.countInput,
      bulkButton: selectors.bulkButton,
    },
  );
}

/** 모든 대상의 실제 제출 가능 상태가 일정 시간 유지된 뒤에만 진행한다. */
async function waitForStableCheonyuBulkSelection(
  page,
  pageNo,
  targets,
  config,
  signal,
) {
  const requests = createCheonyuBulkRequests(targets, config);
  // 안정화 유지 시간
  const stableMs = getSafetyNumber(
    config,
    "bulkSelectionStableMs",
    config.collectionMode === "general" ? 500 : 1000,
    config.collectionMode === "general" ? 300 : 500,
    3000,
  );
  // 폴링 간격
  const pollMs = getSafetyNumber(
    config,
    "bulkSelectionPollMs",
    100,
    50,
    500,
  );
  // 타임아웃 (전체 안정화 + 폴링 시간보다 크거나 같아야 함)
  const configuredTimeout = getSafetyNumber(
    config,
    "bulkSelectionTimeoutMs",
    5000,
    2000,
    10000,
  );
  const timeoutMs = Math.max(
    stableMs + pollMs,
    Math.min(
      Number(config.navigationTimeoutMs) || configuredTimeout,
      configuredTimeout,
    ),
  );
  const deadline = Date.now() + timeoutMs;
  let stableSince = 0;
  let stableSignature = "";
  let lastMarkAt = 0;
  let lastState = null;
  let reapplyWhenControlsReady = false;
  let disabledSignature = "";
  let disabledSince = 0;

  await markProductsForBulkCart(page, targets, config);
  lastMarkAt = Date.now();

  while (Date.now() < deadline) {
    throwIfAborted(signal);
    lastState = await readCheonyuBulkSelectionState(page, requests);
    const currentDisabledSignature = Array.from(
      new Set([
        ...(lastState.disabledProductIds || []),
        ...(lastState.disabledCountInputIds || []),
      ].map(String).filter(Boolean)),
    ).sort().join("|");

    if (!currentDisabledSignature) {
      disabledSignature = "";
      disabledSince = 0;
    } else if (disabledSignature !== currentDisabledSignature) {
      disabledSignature = currentDisabledSignature;
      disabledSince = Date.now();
    }

    if (lastState.complete) {
      if (reapplyWhenControlsReady) {
        await markProductsForBulkCart(page, targets, config);
        lastMarkAt = Date.now();
        reapplyWhenControlsReady = false;
        await page.waitForTimeout(pollMs);
        continue;
      }

      const signature = lastState.effectiveSelectedIds.join("|");

      if (stableSignature !== signature) {
        stableSignature = signature;
        stableSince = Date.now();
      }

      if (Date.now() - stableSince >= stableMs) {
        const finalState = await readCheonyuBulkSelectionState(page, requests);

        if (finalState.complete) {
          logCheonyuSuccess(
            `[BULK ${pageNo}] 상품 체크 안정화 확인 ` +
            `${finalState.effectiveSelectedCount}/${finalState.requestedCount} ` +
            `(${stableMs}ms)`,
          );

          return finalState;
        }

        lastState = finalState;
        stableSince = 0;
        stableSignature = "";
      }
    } else {
      stableSince = 0;
      stableSignature = "";
      const hasControlBlockers =
        lastState.disabledProductIds.length > 0 ||
        lastState.missingCountInputIds.length > 0 ||
        lastState.disabledCountInputIds.length > 0;

      if (hasControlBlockers) reapplyWhenControlsReady = true;

      const canReapply =
        lastState.uncheckedProductIds.length > 0 ||
        lastState.quantityMismatchIds.length > 0 ||
        lastState.unexpectedCheckedIds.length > 0;

      if (
        !hasControlBlockers &&
        canReapply &&
        Date.now() - lastMarkAt >= Math.max(750, pollMs * 4)
      ) {
        await markProductsForBulkCart(page, targets, config);
        lastMarkAt = Date.now();

        if (!hasControlBlockers) reapplyWhenControlsReady = false;
      }
    }

    await page.waitForTimeout(pollMs);
  }

  const disabledProductIds = Array.from(
    new Set([
      ...(lastState?.disabledProductIds || []),
      ...(lastState?.disabledCountInputIds || []),
    ].map(String).filter(Boolean)),
  );
  const disabledProductIdSet = new Set(disabledProductIds);
  const effectiveSelectedIdSet = new Set(
    (lastState?.effectiveSelectedIds || []).map(String),
  );
  const unresolvedProductIds = requests
    .map((request) => String(request.productId))
    .filter((productId) => !effectiveSelectedIdSet.has(productId));
  const onlyDisabledControlsAreBlocking = [
    ...(lastState?.missingCountInputIds || []),
    ...(lastState?.uncheckedProductIds || []),
    ...(lastState?.quantityMismatchIds || []),
  ].every((productId) => disabledProductIdSet.has(String(productId)));
  const canExcludeDisabledProducts =
    disabledProductIds.length > 0 &&
    disabledSignature === disabledProductIds.slice().sort().join("|") &&
    disabledSince > 0 &&
    Date.now() - disabledSince >= stableMs &&
    unresolvedProductIds.length === disabledProductIds.length &&
    unresolvedProductIds.every((productId) =>
      disabledProductIdSet.has(productId),
    ) &&
    (lastState?.missingProductIds || []).length === 0 &&
    (lastState?.duplicateProductIds || []).length === 0 &&
    (lastState?.unexpectedCheckedIds || []).length === 0 &&
    lastState?.bulkButtonReady === true &&
    onlyDisabledControlsAreBlocking;

  /**
   * 목록 자체에서 체크박스나 수량 입력이 계속 disabled인 상품은
   * 재시도해도 선택할 수 없다. 개수에 관계없이 식별된 상품만 제외하고,
   * 상위 batch가 나머지 상품의 선택 상태를 다시 확인하게 한다.
   */
  if (canExcludeDisabledProducts) {
    throw markSiteError(
      new Error(
        `천유 일괄담기 대상 중 체크박스 또는 수량 입력이 비활성화된 ` +
        `${disabledProductIds.length}개 상품이 있습니다: ` +
        disabledProductIds.join(", "),
      ),
      {
        retryable: false,
        code: "CHEONYU_BULK_PRODUCTS_DISABLED",
        stage: "cheonyu-popup",
        details: {
          ...(lastState || {}),
          excludedProductIds: disabledProductIds,
        },
      },
    );
  }

  throw markSiteError(
    new Error(
      `천유 일괄담기 상품 체크가 안정되지 않았습니다: ` +
      `${lastState?.effectiveSelectedCount || 0}/${requests.length}`,
    ),
    {
      retryable: true,
      code: "CHEONYU_BULK_SELECTION_NOT_STABLE",
      stage: "cheonyu-popup",
      details: lastState,
    },
  );
}

function splitCheonyuProductBatches(products, batchSize) {
  const batches = [];

  for (let index = 0; index < products.length; index += batchSize) {
    batches.push(products.slice(index, index + batchSize));
  }

  return batches;
}

function mergeCheonyuBulkBatchResults(pageNo, batchResults, confirmedPopupOnly) {
  const popupOptionRows = [];
  const unavailableProductIds = new Set();
  const popupDirectProductIds = new Set();
  const cartSubmittedProductIds = new Set();
  const unresolvedMessages = [];
  let confirmedCount = 0;
  let selectedCount = 0;

  for (const batch of batchResults) {
    const result = batch.result || {};
    const unavailable = result.unavailablePopupResult || {};

    const directIds = new Set((result.popupDirectProductIds || []).map(String));
    // 재시도로 완성된 상품에 이전 팝업의 불완전한 옵션 행을 합치지 않는다.
    for (const row of result.popupOptionRows || []) {
      if (!confirmedPopupOnly || directIds.has(String(row.productId))) popupOptionRows.push(row);
    }
    selectedCount += Number(result.selectedCount) || 0;
    confirmedCount += Number(unavailable.confirmedCount) || 0;

    for (const productId of result.unavailableProductIds || []) {
      unavailableProductIds.add(String(productId));
    }

    for (const productId of directIds) {
      popupDirectProductIds.add(productId);
    }

    for (const productId of result.cartSubmittedProductIds || []) {
      cartSubmittedProductIds.add(String(productId));
    }

    unresolvedMessages.push(...(unavailable.unresolvedMessages || []));
  }

  const unavailableIds = Array.from(unavailableProductIds);

  return {
    page: pageNo,
    mode: "popup-setOption-batches",
    batchCount: batchResults.length,
    popupOptionRows,
    selectedCount,
    popupDirectProductIds: Array.from(popupDirectProductIds),
    cartSubmittedProductIds: Array.from(cartSubmittedProductIds),
    unavailableProductIds: unavailableIds,
    unavailablePopupResult: {
      confirmedCount,
      unavailableProductIds: unavailableIds,
      unresolvedMessages,
    },
    batchResults: batchResults.map((batch) => ({
      batchIndex: batch.batchIndex,
      requestedProductIds: batch.requestedProductIds,
      selectedCount: batch.result?.selectedCount || 0,
      unavailableProductIds:
        batch.result?.unavailableProductIds || [],
      attempt: batch.result?.attempt || 1,
      maxAttempts: batch.result?.maxAttempts || 1,
      popupState: batch.result?.popupState || null,
    })),
  };
}

async function addCheonyuProductBatchesToCart(
  page,
  pageNo,
  config,
  targets,
  signal,
  {
    popupStockMode = false,
    popupOnly = false,
    recoverDeferredPage = null,
  } = {},
) {
  const rankedStock = popupOnly && config.inventoryBest === "popular";
  const batchSize = getSafetyNumber(
    config,
    "bulkCartBatchSize",
    config.collectionMode === "general" ? 75 : 50,
    5,
    80,
  );
  const initialBatches = splitCheonyuProductBatches(targets, batchSize);
  const pendingBatches = initialBatches.map((products, index) => ({
    products,
    path: String(index + 1),
    deferredAttempt: 0,
    submitToCart: !popupStockMode,
  }));
  const deferredBatches = [];
  const deferredProductIds = new Set();
  const maxDeferredAttempts = getSafetyNumber(
    config,
    "bulkPartialPopupRetryCount",
    rankedStock ? CHEONYU_POPULAR_RETRY_BATCH_SIZES.length : 2,
    1,
    5,
  );
  let deferredRound = 0;
  let highMissingRecoveryCompleted = false;
  const batchResults = [];
  const knownUnavailableProductIds = new Set();
  const excludedProducts = [];
  const excludedProductIds = new Set();
  const toProductId = (value) => String(value || "").trim();
  const toIdSet = (values) => {
    const list = Array.isArray(values) ? values : [];

    return new Set(
      list
        .map((value) => toProductId(value))
        .filter(Boolean),
    );
  };
  const parseIdsFromMessage = (message = "") => {
    const ids = new Set();
    const text = String(message || "");
    const matcher = /상품\s*([0-9]{3,})/g;

    let match;
    while ((match = matcher.exec(text)) !== null) {
      const value = toProductId(match[1]);

      if (value) {
        ids.add(value);
      }
    }

    return ids;
  };
  const getRecoverableReasonMessage = (code) => {
    switch (code) {
      case "CHEONYU_POPUP_COVERAGE_INCOMPLETE":
        return "옵션 팝업 표시된 상품과 요청 상품 일치 실패";
      case "CHEONYU_BULK_SELECTION_NOT_STABLE":
        return "상품 체크 상태 안정화 실패";
      case "UNRESOLVED_UNAVAILABLE_PRODUCTS":
        return "품절 팝업 식별 실패";
      case "REQUESTED_OPTION_NOT_FOUND":
        return "요청한 옵션을 찾지 못함";
      case "OPTION_SELECTION_FAILED":
        return "옵션 선택 실패";
      case "OPTION_CLASSIFICATION_AMBIGUOUS":
        return "옵션 구성을 확정하지 못함";
      case "NO_SELECTABLE_OPTIONS":
        return "상품의 선택 가능한 옵션 없음";
      case "OPTION_NOT_PURCHASABLE":
        return "옵션 구매 불가";
      case "QUANTITY_EXCEEDS_STOCK":
        return "요청 수량이 재고를 초과";
      default:
        return "장바구니 담기 처리에서 예외 발생";
    }
  };
  const addExcludedProducts = (products, batchPath, reasonCode, reason) => {
    const newlyExcluded = [];
    for (const product of products) {
      const productId = toProductId(product?.productId);

      if (!productId) continue;

      const normalized = {
        page: pageNo,
        batch: batchPath,
        productId,
        productName: String(product?.productName || ""),
        reasonCode,
        reason,
      };

      if (!excludedProductIds.has(productId)) {
        excludedProductIds.add(productId);
        excludedProducts.push(normalized);
      }

      newlyExcluded.push(normalized);
    }

    return newlyExcluded;
  };
  const rememberUnavailableProducts = (products) => {
    for (const product of products) {
      if (product?.unavailableInCart === true) {
        knownUnavailableProductIds.add(String(product.productId));
      }
    }
  };

  while (pendingBatches.length > 0 || deferredBatches.length > 0) {
    throwIfAborted(signal);

    if (pendingBatches.length < 1) {
      deferredRound += 1;
      const retryEntries = deferredBatches.splice(0);
      const retryProducts = retryEntries.flatMap((entry) => entry.products);
      const missingRatio = targets.length > 0
        ? retryProducts.length / targets.length
        : 0;
      const retryBatchSize = rankedStock
        ? CHEONYU_POPULAR_RETRY_BATCH_SIZES[deferredRound - 1] ?? 1
        : CHEONYU_DEFERRED_RETRY_BATCH_SIZE;
      const retryQueueEntries =
        rankedStock || missingRatio > CHEONYU_HIGH_POPUP_MISSING_RATIO
          ? retryEntries.flatMap((entry) =>
              splitCheonyuProductBatches(
                entry.products,
                Math.min(batchSize, retryBatchSize),
              ).map((products, index) => ({
                ...entry,
                products,
                path: `${entry.path}.chunk${index + 1}`,
              })),
            )
          : retryEntries;
      deferredProductIds.clear();
      logCheonyuWarn(
        `[BULK ${pageNo}] 페이지 최초 배치 완료 · 팝업 누락 ${retryProducts.length}개만 재시도합니다. (${deferredRound}/${maxDeferredAttempts})`,
      );

      if (
        !highMissingRecoveryCompleted &&
        missingRatio > CHEONYU_HIGH_POPUP_MISSING_RATIO &&
        typeof recoverDeferredPage === "function"
      ) {
        highMissingRecoveryCompleted = true;
        // A partially processed cart must retain its login and sticky proxy.
        const keepStickySession = ["shortTerm", "inventory"].includes(config.collectionKind);
        const recoveryMode = keepStickySession ? "popup-overload" : "popup-overload-next-proxy";
        recordDiagnostic("popup-recovery-start", {
          ...describeDiagnosticPage(page), pageNo, missingRatio,
          recovery: recoveryMode, missingProductCount: retryProducts.length,
          targetProductCount: targets.length,
          missingProductIds: retryProducts.map(product => String(product.productId)),
        });
        logCheonyuWarn(
          `[BULK ${pageNo}] 팝업 누락률 ${(missingRatio * 100).toFixed(1)}% · ` +
            `30초 휴식 후 ` +
            (keepStickySession
              ? `로그인·스티키 세션을 유지한 새 탭에서 `
              : `다음 프록시의 새 컨텍스트에서 `) +
            `${retryProducts.length}개를 ` +
            `최대 ${retryBatchSize}개씩 재시도합니다.`,
        );
        await closeCheonyuOptionPopup(page).catch(() => null);
        await page
          .goto("about:blank", {
            waitUntil: "commit",
            timeout: 5000,
          })
          .catch(() => null);
        await page.waitForTimeout(CHEONYU_PAGE_HARD_COOLDOWN_MS);
        throwIfAborted(signal);
        page = await recoverDeferredPage({
          currentPage: page,
          pageNo,
          mode: recoveryMode,
          error: new Error(
            `천유 ${pageNo}페이지 팝업 누락률 ${(missingRatio * 100).toFixed(1)}%`,
          ),
        });
        throwIfAborted(signal);
      }

      await resetCheonyuBulkListPage(
        page,
        pageNo,
        config,
        retryProducts,
        signal,
      );
      pendingBatches.push(...retryQueueEntries);
    }

    const {
      products: queuedBatch,
      path: batchPath,
      deferredAttempt = 0,
      submitToCart = true,
    } = pendingBatches.shift();
    for (const product of queuedBatch) {
      deferredProductIds.delete(String(product?.productId || ""));
    }
    rememberUnavailableProducts(queuedBatch);
    const batch = queuedBatch.filter(
      (product) => product?.unavailableInCart !== true,
    );

    if (batch.length < 1) continue;

    logCheonyuInfo(
      `[BULK ${pageNo}] batch ${batchPath}: ` +
      `${batch.length} products`,
    );

    let result;

      try {
      result = await clickBulkCartAndConfirm(
        page,
        pageNo,
        config,
        batch,
        signal,
        { submitToCart, openByProductId: isProductIdOptionProbe(config) },
      );
    } catch (error) {
      rememberUnavailableProducts(batch);
      const retryableBatch = batch.filter(
        (product) => product?.unavailableInCart !== true,
      );
      const disabledIdSet = new Set(
        error?.code === "CHEONYU_BULK_PRODUCTS_DISABLED"
          ? toIdSet(error?.details?.excludedProductIds || [])
          : [],
      );

        if (disabledIdSet.size > 0) {
          const newlyExcluded = retryableBatch.filter((product) =>
            disabledIdSet.has(toProductId(product?.productId)),
          );
          const remainingProducts = retryableBatch.filter(
            (product) => !disabledIdSet.has(toProductId(product?.productId)),
          );
          const skippedIds = new Set(
            addExcludedProducts(
              newlyExcluded,
              batchPath,
              "LIST_CONTROLS_DISABLED",
              "상품 체크박스 또는 수량 입력 비활성화",
            ).map((product) => product.productId),
          );

          if (skippedIds.size < 1) throw error;

          logCheonyuWarn(
            `[BULK ${pageNo}] 상품 체크박스 또는 수량 입력 비활성화로 ` +
            `${skippedIds.size}개 상품의 장바구니 재고 수집을 제외하고 ` +
            `나머지 ${remainingProducts.length}개를 계속 수집합니다: ` +
            Array.from(skippedIds).join(", "),
          );

          /**
           * count input이 disabled인 경우 checkbox click handler가 사이트 내부
           * 선택 목록을 이미 갱신했을 수 있어 문서를 새로 열어 잔여 상태를 없앤다.
           */
          await resetCheonyuBulkListPage(
            page,
            pageNo,
            config,
            remainingProducts,
            signal,
          );

          if (remainingProducts.length > 0) {
            pendingBatches.unshift({
              products: remainingProducts,
              path: `${batchPath}.remaining`,
              deferredAttempt,
              submitToCart,
            });
          }

          continue;
        }

        const recoverableCodes = new Set([
          "CHEONYU_POPUP_COVERAGE_INCOMPLETE",
          "CHEONYU_BULK_SELECTION_NOT_STABLE",
          "UNRESOLVED_UNAVAILABLE_PRODUCTS",
          "REQUESTED_OPTION_NOT_FOUND",
          "OPTION_SELECTION_FAILED",
          "OPTION_CLASSIFICATION_AMBIGUOUS",
          "NO_SELECTABLE_OPTIONS",
          "OPTION_NOT_PURCHASABLE",
          "QUANTITY_EXCEEDS_STOCK",
        ]);
        const recoveryDetails = error?.details || {};
        const recoveryCode = String(error?.code || "");
        const recoveryIdSet = toIdSet(
          recoveryDetails.excludedProductIds || [],
        );

        if (
          recoveryIdSet.size < 1 &&
          recoveryCode === "CHEONYU_POPUP_COVERAGE_INCOMPLETE"
        ) {
          const coverageIds = [
            ...toIdSet(recoveryDetails.missingPopupProductIds),
            ...toIdSet(recoveryDetails.missingProductIds),
            ...(Array.isArray(
              recoveryDetails.preClickSelection?.missingProductIds,
            )
              ? Array.from(
                toIdSet(recoveryDetails.preClickSelection.missingProductIds),
              )
              : []),
          ];
          for (const productId of coverageIds) {
            recoveryIdSet.add(toProductId(productId));
          }
        }

        if (
          recoveryIdSet.size < 1 &&
          recoveryCode === "CHEONYU_BULK_SELECTION_NOT_STABLE"
        ) {
          // 선택에 성공한 상품까지 배치 전체 보류로 번지지 않도록,
          // 마지막 확인에서 문제가 식별된 상품만 분리한다.
          for (const productId of toIdSet([
            ...(recoveryDetails.missingProductIds || []),
            ...(recoveryDetails.duplicateProductIds || []),
            ...(recoveryDetails.disabledProductIds || []),
            ...(recoveryDetails.missingCountInputIds || []),
            ...(recoveryDetails.disabledCountInputIds || []),
            ...(recoveryDetails.uncheckedProductIds || []),
            ...(recoveryDetails.quantityMismatchIds || []),
          ])) {
            recoveryIdSet.add(productId);
          }
        }

        if (
          recoveryIdSet.size < 1 &&
          recoveryCode === "UNRESOLVED_UNAVAILABLE_PRODUCTS"
        ) {
          for (const productId of toIdSet([
            ...(recoveryDetails.unavailableProductIds || []),
            ...(recoveryDetails.unavailablePopupResult?.unavailableProductIds || []),
          ])) {
            recoveryIdSet.add(productId);
          }
        }

        if (
          recoveryIdSet.size < 1 &&
          recoveryCode === "NO_SELECTABLE_OPTIONS"
        ) {
          for (const productId of toIdSet(recoveryDetails.unselectedProductIds)) {
            recoveryIdSet.add(productId);
          }
        }

        if (
          recoveryIdSet.size < 1 &&
          [
            "REQUESTED_OPTION_NOT_FOUND",
            "OPTION_SELECTION_FAILED",
            "OPTION_NOT_PURCHASABLE",
            "QUANTITY_EXCEEDS_STOCK",
          ].includes(recoveryCode)
        ) {
          for (const productId of parseIdsFromMessage(error?.message)) {
            recoveryIdSet.add(productId);
          }
        }

        if (recoveryIdSet.size > 0) {
          const skippableProducts = retryableBatch.filter((product) =>
            recoveryIdSet.has(toProductId(product?.productId)),
          );
          const remainingProducts = retryableBatch.filter(
            (product) => !recoveryIdSet.has(toProductId(product?.productId)),
          );
          const skippedIds = new Set(
            addExcludedProducts(
              skippableProducts,
              batchPath,
              recoveryCode,
              getRecoverableReasonMessage(recoveryCode),
            ).map((product) => product.productId),
          );

          if (skippedIds.size > 0) {
            await closeCheonyuOptionPopup(page).catch(() => null);
            if (
              recoveryCode === "CHEONYU_BULK_SELECTION_NOT_STABLE" &&
              remainingProducts.length > 0
            ) {
              await resetCheonyuBulkListPage(
                page,
                pageNo,
                config,
                remainingProducts,
                signal,
              );
            }
            logCheonyuWarn(
              `[BULK ${pageNo}] ${recoveryCode}로 ${skippedIds.size}개 ` +
              `상품의 장바구니 재고 수집을 제외하고 ` +
              `나머지 ${remainingProducts.length}개를 계속 수집합니다: ` +
              Array.from(skippedIds).join(", "),
            );

            if (remainingProducts.length > 0) {
              pendingBatches.unshift({
                products: remainingProducts,
                path: `${batchPath}.remaining`,
                deferredAttempt,
                submitToCart,
              });
            }

            continue;
          }
        }

      const canSplitForIdentification =
        error?.code === "CHEONYU_POPUP_COVERAGE_INCOMPLETE" &&
        retryableBatch.length > 1;

        if (
          !canSplitForIdentification &&
          recoverableCodes.has(recoveryCode) &&
          retryableBatch.length > 0
        ) {
          const skippedIds = addExcludedProducts(
            retryableBatch,
            batchPath,
            recoveryCode,
            getRecoverableReasonMessage(recoveryCode),
          ).map((product) => product.productId);

            if (skippedIds.length > 0) {
            await closeCheonyuOptionPopup(page).catch(() => null);
            logCheonyuWarn(
              `[BULK ${pageNo}] ${recoveryCode}로 ${skippedIds.length}개 ` +
              `상품을 제외하고 배치 처리를 계속합니다: ` +
              skippedIds.join(", "),
            );

            continue;
          }
        }

      if (
        error?.code === "CHEONYU_POPUP_COVERAGE_INCOMPLETE" &&
        retryableBatch.length < 1
      ) {
        await closeCheonyuOptionPopup(page);
        continue;
      }

      if (!canSplitForIdentification) throw error;

      const middle = Math.ceil(retryableBatch.length / 2);
      const left = retryableBatch.slice(0, middle);
      const right = retryableBatch.slice(middle);

      logCheonyuWarn(
        `[BULK ${pageNo}] popup product identification failed for ` +
        `${retryableBatch.length} products; retrying as ${left.length} + ` +
        `${right.length}.`,
        {
          batchPath,
          identificationStage:
            error?.details?.identificationStage || "unknown",
          expectedProductIds:
            error?.details?.expectedProductIds ||
            retryableBatch.map((product) => String(product.productId)),
          parsedProductIds: error?.details?.parsedProductIds || [],
          missingPopupProductIds:
            error?.details?.missingPopupProductIds || [],
          unexpectedPopupProductIds:
            error?.details?.unexpectedPopupProductIds || [],
          popupMatchDiagnostics:
            error?.details?.popupMatchDiagnostics || [],
          popupCounts: error?.details?.popupState
            ? {
                visibleWrapperCount:
                  error.details.popupState.visibleWrapperCount,
                optionTableCount: error.details.popupState.optionTableCount,
                optionRowCount: error.details.popupState.optionRowCount,
                completeRowCount: error.details.popupState.completeRowCount,
                selectableRowCount:
                  error.details.popupState.selectableRowCount,
              }
            : null,
          timings: error?.details?.timings || null,
        },
      );

      await closeCheonyuOptionPopup(page);
      pendingBatches.unshift(
        {
          products: left,
          path: `${batchPath}.1`,
          deferredAttempt,
          submitToCart,
        },
        {
          products: right,
          path: `${batchPath}.2`,
          deferredAttempt,
          submitToCart,
        },
      );
      continue;
    }

    const observedIds = toIdSet(result.popupDirectProductIds);
    const unavailableIds = toIdSet(result.unavailableProductIds);
    const missingPopupProductIds = rankedStock
      ? batch.map(product => String(product.productId)).filter(id => !observedIds.has(id) && !unavailableIds.has(id))
      : [...toIdSet(result.missingPopupProductIds)];
    const missingPopupProductIdSet = new Set(missingPopupProductIds);
    const missingPopupProducts = batch.filter((product) =>
      missingPopupProductIdSet.has(String(product.productId)),
    );
    recordDiagnostic("popup-batch-result", {
      ...describeDiagnosticPage(page), pageNo, batchPath, deferredAttempt, submitToCart,
      requestedProductCount: batch.length,
      loadedProductCount: result.loadedProductIds?.length ?? null,
      missingProductCount: missingPopupProducts.length, missingProductIds: missingPopupProductIds,
      visibleWrapperCount: result.popupState?.visibleWrapperCount ?? null,
      optionRowCount: result.popupState?.optionRowCount ?? null,
      cartSubmittedProductIds: result.cartSubmittedProductIds || [],
    });

    if (missingPopupProducts.length > 0) {
      if (deferredAttempt < maxDeferredAttempts) {
        const retryProducts = missingPopupProducts.filter((product) => {
          const productId = String(product.productId);
          if (deferredProductIds.has(productId)) {
            return false;
          }
          deferredProductIds.add(productId);
          return true;
        });
        if (retryProducts.length > 0) {
          deferredBatches.push({
            products: retryProducts,
            path: `${batchPath}.deferred${deferredAttempt + 1}`,
            deferredAttempt: deferredAttempt + 1,
            submitToCart,
          });
        }
      } else {
        addExcludedProducts(
          missingPopupProducts,
          batchPath,
          "CHEONYU_POPUP_PARTIAL_DEFERRED_FAILED",
          `페이지 완료 후 누락 상품만 ${maxDeferredAttempts}회 재시도했지만 팝업 재고를 확인하지 못했습니다.`,
        );
        logCheonyuWarn(
          `[BULK ${pageNo}] 팝업 누락 ${missingPopupProducts.length}개 재시도 한도 초과 · 제외 후 계속 진행: ${missingPopupProductIds.join(", ")}`,
        );
      }
    }

    rememberUnavailableProducts(batch);
    for (const productId of result.unavailableProductIds || []) {
      knownUnavailableProductIds.add(String(productId));
    }

    batchResults.push({
      batchIndex: batchResults.length + 1,
      batchPath,
      requestedProductIds: batch.map((item) => String(item.productId)),
      result,
    });

    if (!popupOnly && !submitToCart && result.cartFallbackProductIds?.length > 0) {
      const fallbackProductIdSet = new Set(
        result.cartFallbackProductIds.map((productId) => String(productId)),
      );
      const fallbackProducts = batch.filter((product) =>
        fallbackProductIdSet.has(String(product.productId || "")),
      );

      if (fallbackProducts.length > 0) {
        const logCartCheck = config.collectionMode === "detail"
          ? logCheonyuInfo : logCheonyuWarn;
        logCartCheck(
          `[BULK ${pageNo}] ` +
            (config.collectionMode === "detail"
              ? "옵션 바코드 수집 또는 팝업 재고 보완을 위해 "
              : "팝업 재고가 불완전한 ") +
            `${fallbackProducts.length}개 상품을 장바구니로 확인합니다.`,
        );
        pendingBatches.push({
          products: fallbackProducts,
          path: `${batchPath}.cart-fallback`,
          deferredAttempt: 0,
          submitToCart: true,
        });
      }
    }

    if (pendingBatches.length > 0) {
    await page.waitForTimeout(
      config.collectionMode === "general" ? 25 : 100,
    );
    }
  }

  const mergedResult = mergeCheonyuBulkBatchResults(pageNo, batchResults, rankedStock);
  const unavailableProductIds = Array.from(
    new Set([
      ...mergedResult.unavailableProductIds.map(String),
      ...knownUnavailableProductIds,
    ]),
  );

  return {
    ...mergedResult,
    activePage: page,
    excludedProductIds: Array.from(excludedProductIds),
    excludedProducts,
    unavailableProductIds,
    unavailablePopupResult: {
      ...mergedResult.unavailablePopupResult,
      unavailableProductIds,
    },
  };
}

/** 옵션 팝업 HTML 상태를 Cheerio로 판독한다. */
function parsePopupHtml(html) {
  const $ = cheerio.load(html);
  const selectors = CHEONYU_SITE.selectors.list;

  return {
    optionTableCount: $(selectors.optionTable).length,
    manyAddCount: $(selectors.manyAddWrap).length,
    bodyText: normalizeWhitespace($("body").text()).slice(0, 500),
  };
}


/** 팝업 재고를 보완하거나 단기 갱신에서 미확인 옵션 바코드를 읽을 상품을 고른다. */
function getCheonyuCartFallbackProductIds({
  selectableProducts = [],
  popupOptionRows = [],
  completePopupProductIds = [],
  knownOptionBarcodes = null,
}) {
  const completeIds = new Set(completePopupProductIds.map(String));
  return selectableProducts
    .map((product) => String(product.productId || ""))
    .filter((productId) => !completeIds.has(productId) ||
      (knownOptionBarcodes && popupOptionRows.some(row =>
        String(row.productId) === productId && row.hasOption && row.selectable &&
        !knownOptionBarcodes.has(`${productId}:${row.optionId}`))));
}

/** 옵션 팝업에서 disabled/품절 옵션을 제외하고 선택 가능한 옵션만 체크한다. */
async function parseAndPreparePopupOptions(
  page,
  pageNo,
  config,
  requestedProducts = [],
  submitToCart = true,
  excludedProductIds = [],
) {
  const compareDefaultStock = config.collectionKind === "newProducts" && isAuthenticatedNewOptionProbe(config);
  const requests = requestedProducts.map((item) => ({
    productId: String(item.productId || ""),
    productName: String(item.productName || "").replace(/\s+/g, " ").trim(),
    hasExplicitCartRequests:
      Array.isArray(item.cartRequests) && item.cartRequests.length > 0,
    cartRequests: Array.isArray(item.cartRequests)
      ? item.cartRequests.map((request) => ({
        productId: String(item.productId || ""),
        optionId: String(request.optionId ?? "0"),
        quantity: Math.max(1, Math.trunc(Number(request.quantity) || 1)),
      }))
      : [],
  }));
  const defaultStockByProduct = new Map();
  if (compareDefaultStock) {
    for (const product of requestedProducts) {
      if (product.hasNamedDetailOptions || product.cartRequests?.length) continue;
      const stock = parseObservedCheonyuStock(product.listMaxStock) ??
        parseObservedCheonyuStock(product.representativeStockQuantity);
      if (stock !== null) defaultStockByProduct.set(String(product.productId), stock);
    }
  }

  const rows = await page.evaluate(
    ({ pageNo, requests, defaultOptionQty, lowStockThreshold, submitToCart, excludedProductIds, explicitNoOptionLabels, compareDefaultStock }) => {
      const excluded = new Set(excludedProductIds);
      const normalize = (value) =>
        String(value || "").replace(/\s+/g, " ").trim();
      const normalizeProductLabel = (value) =>
        normalize(value).replace(/^\[[^\]]+\]\s*/, "");
      const toNumber = (value) =>
        Number(String(value || "").replace(/[^\d-]/g, "")) || 0;
      const isExplicitNoOptionName = value => explicitNoOptionLabels.includes(String(value ?? "").replace(/\s+/g, ""));
      const isVisible = (element) => {
        if (!element) return false;
        const style = window.getComputedStyle(element);
        const rect = element.getBoundingClientRect();

        return (
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          Number(style.opacity || "1") > 0 &&
          rect.width > 0 &&
          rect.height > 0
        );
      };
      const rows = [];
      const productIdInputKeys = new Set([
        "qidx",
        "inqidx",
        "qidxpop",
        "inqidxpop",
        "productid",
        "inproductid",
      ]);
      const blocks = Array.from(
        document.querySelectorAll(".many_add"),
      ).filter(isVisible);

      for (let productIndex = 0; productIndex < blocks.length; productIndex += 1) {
        const block = blocks[productIndex];
        const table = block.querySelector("table#opSelectedList");

        if (!table) continue;

        const productNameElement =
          block.querySelector(".subject > p, .subject p") ||
          block.querySelector("p.subject") ||
          block.querySelector(".m_pdt_list_name") ||
          block.querySelector(".subject");
        const subjectText = normalize(productNameElement?.innerText || "");
        const comparableSubjectText = normalizeProductLabel(subjectText);
        const explicitProductIds = new Set();

        for (const image of block.querySelectorAll(
          ".product_info > figure img[src], .product_info figure img[src]",
        )) {
          const source = String(image.getAttribute("src") || "")
            .split(/[?#]/, 1)[0];
          const fileName = source.split("/").pop() || "";
          const productImageMatch = fileName.match(/^(\d+)(?:_|\.|$)/);

          if (productImageMatch) {
            explicitProductIds.add(productImageMatch[1]);
          }
        }

        for (const element of block.querySelectorAll(
          "a[href], [data-product-id], [data-productid], [data-qidx], input[name], input[id]",
        )) {
          const href = element.getAttribute("href") || "";
          const hrefMatch = href.match(/[?&]qIDX=(\d+)/i);

          if (hrefMatch) explicitProductIds.add(hrefMatch[1]);

          for (const attribute of [
            "data-product-id",
            "data-productid",
            "data-qidx",
          ]) {
            const value = normalize(element.getAttribute(attribute));
            if (/^\d+$/.test(value)) explicitProductIds.add(value);
          }

          const inputName = element.getAttribute("name") || "";
          const inputId = element.getAttribute("id") || "";
          const inputValue = normalize(element.getAttribute("value"));
          const inputKeys = [inputName, inputId].map((value) =>
            String(value || "")
              .replace(/[^a-z0-9]/gi, "")
              .toLowerCase(),
          );

          if (
            inputKeys.some((key) => productIdInputKeys.has(key)) &&
            /^\d+$/.test(inputValue)
          ) {
            explicitProductIds.add(inputValue);
          }
        }

        const explicitMatches = requests.filter((request) =>
          explicitProductIds.has(request.productId),
        );
        const exactNameMatches = requests.filter(
          (request) =>
            request.productName &&
            comparableSubjectText &&
            normalizeProductLabel(request.productName) ===
              comparableSubjectText,
        );
        let productMatchMode = "unresolved";
        let requestProduct = null;

        if (explicitMatches.length === 1) {
          requestProduct = explicitMatches[0];
          productMatchMode = "dom-id";
        } else if (exactNameMatches.length === 1) {
          requestProduct = exactNameMatches[0];
          productMatchMode = "exact-name";
        } else if (requests.length === 1 && blocks.length === 1) {
          requestProduct = requests[0];
          productMatchMode = "single-block";
        }
        const cartGroupId = table.querySelector("input#inIDXPOP")?.value || "";
        const brandText = normalize(block.querySelector(".coc_brd_name")?.innerText || "")
          .replace(/^\[/, "")
          .replace(/\]$/, "");
        const iconText = normalize(block.querySelector(".icon")?.innerText || "");
        const outerBoxQty = toNumber(iconText.match(/(\d+)\s*개/)?.[1] || "");
        const optionRows = Array.from(table.querySelectorAll("tr#inOptionTR"));

        for (let optionIndex = 0; optionIndex < optionRows.length; optionIndex += 1) {
          const tr = optionRows[optionIndex];
          const checkbox = tr.querySelector("input#optionCHKPOP") || tr.querySelector("input[name='optionCHKPOP']");
          const countInput = tr.querySelector("input#inOPcount");
          const rawOptionId = normalize(
            checkbox?.value || tr.querySelector("input[name='optionCHKPOP']")?.value || "",
          );
          const primaryLabel = tr.querySelector("td.option_txt, td#tdOption");
          const primaryText = normalize(primaryLabel?.textContent);
          const defaultLabel = Array.from(tr.querySelectorAll("td, label, span")).find(element =>
            (!primaryLabel || element === primaryLabel || !primaryLabel.contains(element)) &&
            isExplicitNoOptionName(normalize(element.textContent)));
          const rawOptionText = primaryText || normalize(defaultLabel?.textContent);
          const rawOptionNameConflict = Boolean(primaryText && !isExplicitNoOptionName(primaryText) && defaultLabel);
          const optionKind = isExplicitNoOptionName(rawOptionText) ? "single" :
            /^[0-9]+$/.test(rawOptionId) && /[1-9]/.test(rawOptionId) && rawOptionText ? "option" : "unknown";
          const hasOption = optionKind === "unknown" ? null : optionKind === "option";
          const optionId = optionKind === "single" ? "0" : rawOptionId;
          const optionText = optionKind === "single" ? "" : rawOptionText;
          const submitOptionId = String(tr.querySelector("input#inOPidx")?.value || "");
          const maxStockInput = tr.querySelector("input#inOPMaxStock");
          const maxStock = toNumber(maxStockInput?.value);
          const disabled = Boolean(checkbox?.disabled);
          const complete =
            Boolean(checkbox) &&
            Boolean(countInput) &&
            Boolean(maxStockInput) &&
            String(maxStockInput.value ?? "").trim() !== "";
          const selectable = complete && !disabled && maxStock > 0 && optionKind !== "unknown";
          const matchedRequest = requestProduct?.cartRequests.find((request) => {
            const requestedOptionId = String(request.optionId ?? "0");
            return requestedOptionId === optionId;
          });
          const selectedForCart = submitToCart && !excluded.has(requestProduct?.productId)
            ? requestProduct?.hasExplicitCartRequests
              ? selectable && Boolean(matchedRequest)
              : selectable
            : false;
          const quantity = matchedRequest?.quantity || defaultOptionQty;

          if (checkbox) {
            checkbox.checked = selectedForCart;
            checkbox.dispatchEvent(new Event("input", { bubbles: true }));
            checkbox.dispatchEvent(new Event("change", { bubbles: true }));
          }

          if (countInput && selectedForCart) {
            countInput.value = String(quantity);
            countInput.dispatchEvent(new Event("input", { bubbles: true }));
            countInput.dispatchEvent(new Event("change", { bubbles: true }));
          }

          let stockStatus = "IN_STOCK";

          if (disabled) stockStatus = "DISABLED";
          else if (maxStock <= 0) stockStatus = "OUT_OF_STOCK";
          else if (maxStock <= lowStockThreshold) stockStatus = "LOW_STOCK";

          rows.push({
            sourceMall: "cheonyu",
            rowSource: "popup",
            page: pageNo,
            productIndex,
            optionIndex,
            productId: requestProduct?.productId || "",
            productMatchMode,
            comparableSubjectText,
            explicitProductIds: Array.from(explicitProductIds),
            explicitMatchProductIds: explicitMatches.map(
              (request) => request.productId,
            ),
            exactNameMatchProductIds: exactNameMatches.map(
              (request) => request.productId,
            ),
            requestedProductCount: requests.length,
            visibleBlockCount: blocks.length,
            productName: requestProduct?.productName || subjectText,
            cartGroupId,
            subjectText,
            brandText,
            optionText,
            optionId,
            rawOptionId,
            rawOptionText,
            rawOptionNameConflict,
            optionKind,
            submitOptionId,
            hasOption,
            maxStock,
            ...(compareDefaultStock ? { rawMaxStock: maxStockInput?.value } : {}),
            disabled,
            complete,
            selectable,
            selectedForCart,
            requestedQty: selectedForCart ? quantity : 0,
            stockStatus,
            outerBoxQty,
            addPriceObserved: Boolean(
              tr.querySelector("input#inOPaddPrice"),
            ),
            addPrice: toNumber(tr.querySelector("input#inOPaddPrice")?.value),
            boxCountOpt: toNumber(tr.querySelector("input#boxCountOpt")?.value),
            boxCountOpt2: toNumber(tr.querySelector("input#boxCountOpt2")?.value),
            inoPer: toNumber(tr.querySelector("input#inoPer")?.value),
            indcPer: toNumber(tr.querySelector("input#indcPer")?.value),
            indcPer2: toNumber(tr.querySelector("input#indcPer2")?.value),
            inoPrice: toNumber(tr.querySelector("input#inoPrice")?.value),
            indcPrice: toNumber(tr.querySelector("input#indcPrice")?.value),
            indcPrice2: toNumber(tr.querySelector("input#indcPrice2")?.value),
            porderMinus: tr.querySelector("input#inPorderMinus")?.value || "",
          });
        }
      }

      if (typeof window.fnSumTotalPrice === "function") {
        window.fnSumTotalPrice();
      }

      return rows;
    },
    {
      pageNo,
      requests,
      defaultOptionQty: config.optionCartQty || config.cartQty || 1,
      lowStockThreshold: config.lowStockThreshold,
      submitToCart,
      excludedProductIds,
      explicitNoOptionLabels: EXPLICIT_NO_OPTION_LABELS,
      compareDefaultStock,
    },
  );
  const blocks = new Map();
  for (const row of rows) {
    if (!blocks.has(row.productIndex)) blocks.set(row.productIndex, []);
    blocks.get(row.productIndex).push(row);
  }
  const blockCountsByProduct = new Map();
  for (const [firstRow] of blocks.values()) {
    const id = firstRow.productId;
    blockCountsByProduct.set(id, (blockCountsByProduct.get(id) || 0) + 1);
  }
  const unselectedBlocks = [];
  for (const [productIndex, blockRows] of blocks) {
    const productId = blockRows[0].productId;
    const representativeStock = defaultStockByProduct.get(productId);
    const stockMatched = representativeStock !== undefined && blockCountsByProduct.get(productId) === 1 && blockRows.every(row =>
      row.complete && !row.rawOptionNameConflict && isDefaultOptionCandidate(row.rawOptionText) &&
      parseObservedCheonyuStock(row.rawMaxStock) === representativeStock);
    let classification = { kind: "single", reason: MATCHED_DEFAULT_OPTION_STOCK };
    if (!stockMatched) {
      classification = classifyCheonyuOptionRows(blockRows.flatMap(row => [
        { optionId: row.rawOptionId, optionName: row.rawOptionText },
        ...(row.rawOptionNameConflict ? [{ optionId: "0", optionName: EXPLICIT_NO_OPTION_LABELS[0] }] : []),
      ]), { hasOptionControls: true });
      if (representativeStock !== undefined && classification.reason === "EXPLICIT_NO_OPTION") {
        classification = { kind: "unknown", reason: "DEFAULT_OPTION_STOCK_UNCONFIRMED" };
      }
    }
    if (stockMatched || classification.kind === "unknown") unselectedBlocks.push(productIndex);
    for (const row of blockRows) {
      row.optionKind = classification.kind;
      row.optionClassificationReason = classification.reason;
      row.hasOption = classification.kind === "unknown" ? null : classification.kind === "option";
      if (classification.kind === "single") {
        row.optionId = "0";
        row.optionText = "";
      }
      if (stockMatched || classification.kind === "unknown") {
        row.selectable = false;
        row.selectedForCart = false;
        row.requestedQty = 0;
      }
    }
  }
  if (submitToCart && unselectedBlocks.length) {
    await page.evaluate(productIndexes => {
      const blocks = Array.from(document.querySelectorAll(".many_add")).filter(element => {
        const style = window.getComputedStyle(element), rect = element.getBoundingClientRect();
        return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity || "1") > 0 && rect.width > 0 && rect.height > 0;
      });
      for (const index of productIndexes) {
        for (const checkbox of blocks[index]?.querySelectorAll("input#optionCHKPOP, input[name='optionCHKPOP']") || []) {
          checkbox.checked = false;
          checkbox.dispatchEvent(new Event("input", { bubbles: true }));
          checkbox.dispatchEvent(new Event("change", { bubbles: true }));
        }
      }
      if (typeof window.fnSumTotalPrice === "function") window.fnSumTotalPrice();
    }, unselectedBlocks);
  }
  return rows;
}

/** 현재 화면에 표시된 천유 옵션 팝업 상태를 수집한다. */
async function readCheonyuOptionPopupState(page) {
  return page.evaluate(() => {
    const normalize = (value) =>
      String(value || "").replace(/\s+/g, " ").trim();
    const isVisible = (element) => {
      if (!element) return false;

      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();

      return (
        style.display !== "none" &&
        style.visibility !== "hidden" &&
        Number(style.opacity || "1") > 0 &&
        rect.width > 0 &&
        rect.height > 0
      );
    };

    const blocks = Array.from(
      document.querySelectorAll(".many_add"),
    ).filter(isVisible);

    const tables = blocks
      .map((block) => block.querySelector("table#opSelectedList"))
      .filter(Boolean);

    const rows = tables.flatMap((table) =>
      Array.from(table.querySelectorAll("tr#inOptionTR")),
    );

    const completeRows = rows.filter((row) => {
      const checkbox = row.querySelector("input#optionCHKPOP");
      const maxStock = row.querySelector("input#inOPMaxStock");
      const countInput = row.querySelector("input#inOPcount");

      return (
        Boolean(checkbox) &&
        Boolean(maxStock) &&
        String(maxStock.value ?? "").trim() !== "" &&
        Boolean(countInput)
      );
    });

    const selectableRows = completeRows.filter((row) => {
      const checkbox = row.querySelector("input#optionCHKPOP");
      const maxStock = Number(
        row.querySelector("input#inOPMaxStock")?.value || 0,
      );

      return Boolean(checkbox) && !checkbox.disabled && maxStock > 0;
    });
    const blockDiagnostics = blocks.map((block, productIndex) => {
      const table = block.querySelector("table#opSelectedList");
      const subjectElement =
        block.querySelector(".subject > p, .subject p") ||
        block.querySelector("p.subject") ||
        block.querySelector(".m_pdt_list_name") ||
        block.querySelector(".subject");
      const identityInputs = Array.from(block.querySelectorAll("input"))
        .map((input) => ({
          name: input.getAttribute("name") || "",
          id: input.getAttribute("id") || "",
          value: normalize(input.getAttribute("value")),
        }))
        .filter((input) =>
          /qidx|product|idxpop/i.test(`${input.name} ${input.id}`),
        )
        .slice(0, 12);
      const productLinks = Array.from(block.querySelectorAll("a[href]"))
        .map((link) => link.getAttribute("href") || "")
        .filter((href) => /[?&]qIDX=\d+/i.test(href))
        .slice(0, 5);
      const imageSources = Array.from(
        block.querySelectorAll(".product_info figure img[src], img[src]"),
      )
        .map((image) => image.getAttribute("src") || "")
        .filter(Boolean)
        .slice(0, 5);

      return {
        productIndex,
        subjectText: normalize(subjectElement?.innerText),
        cartGroupId: table?.querySelector("input#inIDXPOP")?.value || "",
        optionRowCount:
          table?.querySelectorAll("tr#inOptionTR").length || 0,
        identityInputs,
        productLinks,
        imageSources,
      };
    });
    const recentAjaxResources = performance
      .getEntriesByType("resource")
      .filter((entry) =>
        ["fetch", "xmlhttprequest"].includes(entry.initiatorType),
      )
      .slice(-12)
      .map((entry) => ({
        url: String(entry.name || ""),
        initiatorType: entry.initiatorType,
        durationMs: Number(entry.duration || 0).toFixed(1),
        transferSize: Number(entry.transferSize || 0),
        responseBodySize: Number(entry.decodedBodySize || 0),
      }));

    return {
      visibleWrapperCount: blocks.length,
      optionTableCount: tables.length,
      optionRowCount: rows.length,
      completeRowCount: completeRows.length,
      selectableRowCount: selectableRows.length,
      blockDiagnostics,
      recentAjaxResources,
    };
  });
}

/** 이전 옵션 팝업이 남아 있으면 안전하게 닫는다. */
async function closeCheonyuOptionPopup(page, { discardSelection = false } = {}) {
  await page
    .evaluate((discard) => {
      if (discard && typeof window.disablePopup === "function") {
        window.disablePopup();
        return;
      }
      if (discard && typeof window.fnClosePopup === "function") {
        window.fnClosePopup();
        return;
      }
      if (typeof window.closeCartIn === "function") {
        window.closeCartIn();
        return;
      }

      const cancelButton = document.querySelector(
        ".many_add_cancle, .many_add_cancel",
      );

      if (cancelButton instanceof HTMLElement) {
        cancelButton.click();
      }
    }, discardSelection)
    .catch(() => null);

  await page.waitForTimeout(500);
}

/**
 * 품절 상태가 목록에 아직 반영되지 않은 상품의
 * 장바구니 확인 팝업을 모두 닫는다.
 */
async function confirmCheonyuUnavailableProductPopups(
  page,
  pageNo,
  requestedProducts = [],
) {
  const confirmSelector =
    '#popContent img[alt="확인"][onclick*="fnCheckCartIn"]';
  const requestedMap = new Map(
    requestedProducts.map((product) => [
      String(product?.productId || ""),
      product,
    ]),
  );
  const unavailableProductIds = new Set();
  const observedUncheckedIds = new Set();
  const unresolvedMessages = [];
  let confirmedCount = 0;

  const normalizeComparable = (value) =>
    String(value || "")
      .replace(/^\[[^\]]+\]/, "")
      .replace(/\s+/g, "")
      .toLowerCase();

  /**
   * 여러 품절 상품이 연속으로 팝업을 띄우는 경우까지 처리한다.
   */
  while (confirmedCount < 100) {
    const confirmButton = page.locator(confirmSelector).first();
    const visible = await confirmButton
      .waitFor({
        state: "visible",
        timeout: confirmedCount === 0 ? 3000 : 1200,
      })
      .then(() => true)
      .catch(() => false);

    if (!visible) {
      break;
    }

    const snapshot = await page.evaluate(
      ({ productCheck, requestedIds }) => {
        const requestedIdSet = new Set(requestedIds);
        const popup = document.querySelector("#popContent");
        const uncheckedRequestedIds = [];

        for (const check of document.querySelectorAll(productCheck)) {
          const productId = String(check.value || "");

          if (requestedIdSet.has(productId) && !check.checked) {
            uncheckedRequestedIds.push(productId);
          }
        }

        return {
          text: String(popup?.innerText || "").replace(/\s+/g, " ").trim(),
          html: String(popup?.innerHTML || ""),
          uncheckedRequestedIds,
        };
      },
      {
        productCheck: CHEONYU_SITE.selectors.list.productCheck,
        requestedIds: Array.from(requestedMap.keys()),
      },
    );

    const popupText = normalizeComparable(snapshot.text);
    const popupHtml = String(snapshot.html || "");
    const matchedIds = new Set();

    for (const [productId, product] of requestedMap) {
      const productName = normalizeComparable(
        product?.normalizedName || product?.productName,
      );

      if (
        popupHtml.includes(productId) ||
        (productName && popupText.includes(productName))
      ) {
        matchedIds.add(productId);
      }
    }

    const newUncheckedIds = snapshot.uncheckedRequestedIds.filter(
      (productId) => !observedUncheckedIds.has(productId),
    );

    for (const productId of snapshot.uncheckedRequestedIds) {
      observedUncheckedIds.add(productId);
    }

    /**
     * 팝업 문구에 상품 식별값이 없을 때는 이번 팝업 시점에
     * 새로 체크 해제된 상품이 정확히 1개인 경우에만 해당 상품으로 본다.
     */
    if (matchedIds.size < 1 && newUncheckedIds.length === 1) {
      matchedIds.add(newUncheckedIds[0]);
    }

    for (const productId of matchedIds) {
      const product = requestedMap.get(productId);

      if (!product) {
        continue;
      }

      product.unavailableInCart = true;
      product.isSoldOut = true;
      product.cartAddable = false;
      product.saleStatus = "SOLD_OUT";
      unavailableProductIds.add(productId);
    }

    if (matchedIds.size < 1) {
      unresolvedMessages.push(snapshot.text || "품절 확인 팝업 식별 실패");
    }

    await confirmButton.click({ force: true });
    confirmedCount += 1;

    /**
     * 팝업이 닫히고 다음 품절 팝업이 생성될 시간을 기다린다.
     */
    await page.waitForTimeout(500);
  }

  if (confirmedCount > 0) {
    logCheonyuWarn(
      `[BULK ${pageNo}] 품절 상품 확인 팝업 ${confirmedCount}건 처리`,
      {
        unavailableProductIds: Array.from(unavailableProductIds),
        unresolvedPopupCount: unresolvedMessages.length,
      },
    );
  }

  return {
    confirmedCount,
    unavailableProductIds: Array.from(unavailableProductIds),
    unresolvedMessages,
  };
}

/**
 * 옵션 팝업 wrapper가 아니라 실제 옵션 row와 재고값이 준비될 때까지 기다린다.
 *
 * 기존 코드는 window.setOption 또는 wrapper 존재만 확인했기 때문에
 * AJAX 옵션 데이터가 들어오기 전에 파싱하는 race condition이 발생할 수 있었다.
 */
async function waitForReadyCheonyuOptionPopup(
  page,
  config,
  timeoutOverrideMs = null,
  expectedProductCount = 1,
  pageNo = 0,
) {
  const popupOpenWaitExtensionMs = 1000;
  const configuredTimeout =
    (Number(timeoutOverrideMs) ||
      Number(config.optionPopupWaitTimeoutMs) ||
      Number(config.navigationTimeoutMs) ||
      60000) + popupOpenWaitExtensionMs;
  const timeout =
    config.collectionMode === "general"
      ? Math.max(
          500,
          Math.min(
            (Number(timeoutOverrideMs) ||
              getSafetyNumber(
                  config,
                  "optionPopupPartialWaitMs",
                  2000,
                  500,
                  120000,
                )) + popupOpenWaitExtensionMs,
            120000,
          ),
        )
      : Math.max(15000, Math.min(configuredTimeout, 120000));
  let timedOutWithPartialPopup = false;
  let adaptiveWaitedMs = 0;
  let adaptiveStopReason = "not-needed";

  try {
    await page.waitForFunction(
      (expectedCount) => {
        const isVisible = (element) => {
          if (!element) return false;

          const style = window.getComputedStyle(element);
          const rect = element.getBoundingClientRect();

          return (
            style.display !== "none" &&
            style.visibility !== "hidden" &&
            Number(style.opacity || "1") > 0 &&
            rect.width > 0 &&
            rect.height > 0
          );
        };

        const blocks = Array.from(
          document.querySelectorAll(".many_add"),
        ).filter(isVisible);

        if (blocks.length !== expectedCount) return false;

        return blocks.every((block) => {
          const table = block.querySelector("table#opSelectedList");
          if (!table) return false;

          const rows = Array.from(table.querySelectorAll("tr#inOptionTR"));
          if (rows.length < 1) return false;

          const allRowsComplete = rows.every((row) => {
            const checkbox = row.querySelector("input#optionCHKPOP");
            const maxStock = row.querySelector("input#inOPMaxStock");
            const countInput = row.querySelector("input#inOPcount");

            return (
              Boolean(checkbox) &&
              Boolean(maxStock) &&
              String(maxStock.value ?? "").trim() !== "" &&
              Boolean(countInput)
            );
          });

          return allRowsComplete;
        });
      },
      expectedProductCount,
      { timeout },
    );
  } catch (error) {
    /**
     * 상세수집도 상세 페이지 진입 전에 같은 목록 팝업 수집을 수행한다.
     * 수집 모드와 관계없이 완성된 부분 팝업은 처리하고, 누락 상품만
     * 상위 batch의 deferred 재시도 대상으로 넘긴다.
     */
    const isCompletePopupState = (state) =>
      state.visibleWrapperCount === expectedProductCount &&
      state.optionTableCount === expectedProductCount &&
      state.optionRowCount > 0 &&
      state.completeRowCount === state.optionRowCount;
    let partialState = await readCheonyuOptionPopupState(page);
    const pacingState = config.pagePacingState;
    const remainingPagePacingMs = pacingState
      ? Math.max(0, Number(pacingState.nextPageNotBeforeAt || 0) - Date.now())
      : 0;
    const remainingPopupBudgetMs = pacingState
      ? Math.max(
          0,
          Number(pacingState.popupAdaptiveBudgetRemainingMs || 0),
        )
      : 0;
    const adaptiveWaitLimitMs = Math.min(
      CHEONYU_POPUP_MAX_ADAPTIVE_WAIT_MS,
      remainingPagePacingMs,
      remainingPopupBudgetMs,
    );

    if (!isCompletePopupState(partialState) && adaptiveWaitLimitMs > 0) {
      const adaptiveStartedAt = Date.now();
      let previousState = partialState;
      let noProgressPollCount = 0;
      adaptiveStopReason = "limit-reached";

      while (Date.now() - adaptiveStartedAt < adaptiveWaitLimitMs) {
        const remainingMs = adaptiveWaitLimitMs - (Date.now() - adaptiveStartedAt);
        await page.waitForTimeout(
          Math.min(CHEONYU_POPUP_PROGRESS_POLL_MS, remainingMs),
        );
        partialState = await readCheonyuOptionPopupState(page);
        adaptiveWaitedMs = Date.now() - adaptiveStartedAt;

        const progressed = [
          "visibleWrapperCount",
          "optionTableCount",
          "optionRowCount",
          "completeRowCount",
          "selectableRowCount",
        ].some(
          (key) => Number(partialState[key] || 0) > Number(previousState[key] || 0),
        );
        noProgressPollCount = progressed ? 0 : noProgressPollCount + 1;

        if (isCompletePopupState(partialState)) {
          adaptiveStopReason = "completed";
          break;
        }
        if (noProgressPollCount >= CHEONYU_POPUP_NO_PROGRESS_POLL_LIMIT) {
          adaptiveStopReason = "no-progress";
          break;
        }
        previousState = partialState;
      }
    } else if (!isCompletePopupState(partialState)) {
      adaptiveStopReason = "budget-exhausted";
    }

    if (pacingState && adaptiveWaitedMs > 0) {
      pacingState.popupAdaptiveBudgetRemainingMs = Math.max(
        0,
        remainingPopupBudgetMs - adaptiveWaitedMs,
      );
      logCheonyuInfo(
        `[BULK ${pageNo}] 옵션 팝업 추가 대기 ${Math.ceil(
          adaptiveWaitedMs / 1000,
        )}초 종료(${adaptiveStopReason}) · 완성 ` +
          `${partialState.completeRowCount}/${partialState.optionRowCount} · ` +
          `상품 ${partialState.visibleWrapperCount}/${expectedProductCount}`,
      );
    }

    const hasUsablePartialPopup =
      partialState.visibleWrapperCount > 0 &&
      (config.inventoryBest === "popular" && config.popupInventoryOnly
        ? partialState.optionTableCount > 0
        : partialState.optionTableCount === partialState.visibleWrapperCount) &&
      partialState.optionRowCount > 0 &&
      (config.popupInventoryOnly || partialState.completeRowCount === partialState.optionRowCount);

    if (!hasUsablePartialPopup) {
      throw error;
    }

    timedOutWithPartialPopup = true;
  }

  /** DOM이 생성된 직후 계산 스크립트가 끝날 짧은 안정화 시간을 둔다. */
  await page.waitForTimeout(
    config.collectionMode === "general" ? 50 : 200,
  );

  const popupState = await readCheonyuOptionPopupState(page);
  return {
    ...popupState,
    completeCoverage: popupState.visibleWrapperCount === expectedProductCount,
    timedOutWithPartialPopup,
    waitLimitMs: timeout,
    adaptiveWaitedMs,
    adaptiveStopReason,
  };
}

/**
 * 여러 차례 팝업 AJAX가 비어 있으면 목록 문서 자체를 다시 불러온다.
 *
 * wrapper만 남고 option table이 없는 상태는 같은 DOM에서 재클릭만 반복해도
 * 이전 요청 상태가 남을 수 있으므로, 목록 페이지를 새로 열고 대상 체크를 복원한다.
 */
async function resetCheonyuBulkListPage(
  page,
  pageNo,
  config,
  requestedProducts,
  signal,
) {
  if (isProductIdOptionProbe(config)) {
    await prepareCheonyuProductIdCartPage(page, config, signal);
    return;
  }
  logCheonyuWarn(
    `[BULK ${pageNo}] 옵션 요청 상태 초기화를 위해 목록 페이지를 새로 불러옵니다.`,
  );

  await closeCheonyuOptionPopup(page, { discardSelection: config.inventoryBest === "popular" });

  const listUrl = buildListUrl(pageNo, config);
  await gotoCheonyuSafely(
    page,
    listUrl,
    config,
    `${pageNo}페이지 하드 리셋`,
    signal,
    {
      listRequest: true,
      readySelector: config.inventoryBest === "popular" ? "" :
        `${CHEONYU_SITE.selectors.list.productCheck}, ` +
        `${CHEONYU_SITE.selectors.list.productLink}`,
      maxAttempts: 6,
    },
  );
  if (config.inventoryBest === "popular") {
    if (!parseLoginState(await page.content()).loggedIn) {
      throw Object.assign(new Error("인기상품 목록에서 로그인 상태가 해제되었습니다."), { code: "CHEONYU_LOGIN_REQUIRED" });
    }
    if (!isSameCheonyuListUrl(page.url(), listUrl)) {
      throw new Error("요청한 천유 인기상품 목록 대신 다른 페이지로 이동했습니다.");
    }
  }
}

/** 상세의 옵션 표와 팝업 표가 섞이지 않도록 로그인한 홈에서 시작한다. */
async function prepareCheonyuProductIdCartPage(page, config, signal) {
  const homeUrl = new URL("/", config.baseUrl).toString();
  await gotoCheonyuSafely(page, homeUrl, config, "상품번호 옵션 확인 준비", signal, {
    readySelector: `#s1, ${CHEONYU_SITE.selectors.login.logoutLink}`,
  });
  if (!parseLoginState(await page.content()).loggedIn) {
    throw Object.assign(new Error("상품번호 옵션 확인 전에 천유 로그인 상태가 해제되었습니다."),
      { code: "CHEONYU_LOGIN_REQUIRED" });
  }
  const currentUrl = new URL(page.url());
  if (currentUrl.pathname !== "/" ||
      currentUrl.hostname.replace(/^www\./i, "") !== new URL(homeUrl).hostname.replace(/^www\./i, "")) {
    throw markSiteError(new Error("상품번호 옵션 확인을 위한 천유 메인 페이지로 이동하지 못했습니다."), {
      retryable: false, code: "CHEONYU_CART_HOME_MISMATCH", stage: "cheonyu-popup",
    });
  }
  try {
    await page.waitForFunction(() => typeof window.fnCheckCartIn === "function", null, {
      timeout: config.navigationTimeoutMs,
    });
  } catch (cause) {
    throw markSiteError(new Error("천유 메인 페이지에서 장바구니 옵션 확인 함수 fnCheckCartIn을 찾지 못했습니다.", { cause }), {
      retryable: false, code: "CHEONYU_CART_RUNTIME_UNAVAILABLE", stage: "cheonyu-popup",
    });
  }
  throwIfAborted(signal);
}

const cheonyuPopupWorkloadTrackers = new WeakMap();

function resetCheonyuPopupWorkloadTracker(signal, page = null) {
  const trackerKey =
    signal && (typeof signal === "object" || typeof signal === "function")
      ? signal
      : page;

  if (trackerKey) {
    cheonyuPopupWorkloadTrackers.delete(trackerKey);
  }
}

function getCheonyuPopupWorkloadTracker(signal, page) {
  const trackerKey =
    signal && (typeof signal === "object" || typeof signal === "function")
      ? signal
      : page;
  let tracker = cheonyuPopupWorkloadTrackers.get(trackerKey);

  if (!tracker) {
    tracker = { stockUnitKeys: new Set() };
    cheonyuPopupWorkloadTrackers.set(trackerKey, tracker);
  }

  return tracker;
}

function getCheonyuProgressivePopupWaitMs(tracker) {
  const collectedStockUnitCount = tracker?.stockUnitKeys?.size || 0;
  return (Math.floor(collectedStockUnitCount / 1000) + 1) * 2000;
}

function rememberCheonyuPopupStockUnits(tracker, popupOptionRows) {
  for (const row of popupOptionRows || []) {
    const productId = String(row.productId || "").trim();
    if (!productId) continue;

    const optionIdentity =
      String(row.optionId ?? "").trim() ||
      String(row.submitOptionId ?? "").trim() ||
      String(row.optionText || "").trim() ||
      String(row.optionIndex ?? "0");
    tracker.stockUnitKeys.add(`${productId}::${optionIdentity}`);
  }
}

/** 일괄담기 버튼을 누르고 요청된 옵션만 안전하게 장바구니에 담는다. */
async function clickBulkCartAndConfirm(
  page,
  pageNo,
  config,
  requestedProducts = [],
  signal,
  { submitToCart = true, openByProductId = false } = {},
) {
  if (openByProductId) {
    const requests = createCheonyuBulkRequests(requestedProducts, config);
    if (requests.length !== 1 || !/^\d+$/.test(requests[0].productId) || requests[0].quantity !== 1) {
      throw markSiteError(new Error("상품번호 옵션 확인은 한 상품을 수량 1로 요청해야 합니다."), {
        retryable: false, code: "CHEONYU_PRODUCT_ID_CART_REQUEST_INVALID", stage: "cheonyu-popup",
      });
    }
  }
  const popupWorkloadTracker = getCheonyuPopupWorkloadTracker(signal, page);
  const selectors = CHEONYU_SITE.selectors.list;
  const rankedStock = config.inventoryBest === "popular" && config.popupInventoryOnly && !submitToCart;
  const maxAttempts = getSafetyNumber(
    config,
    "optionPopupMaxAttempts",
    5,
    2,
    10,
  );
  const hardResetEvery = getSafetyNumber(
    config,
    "optionPopupHardResetEvery",
    3,
    2,
    10,
  );
  let lastPopupState = null;
  let lastSelectionState = null;
  let lastError = null;

  try {
    return await withSiteRetry(
      async ({ attempt }) => {
        const attemptStartedAt = performance.now();
        const previouslyUnavailableProductIds = requestedProducts
          .filter((product) => product?.unavailableInCart === true)
          .map((product) => String(product.productId));
        const attemptRequestedProducts = requestedProducts.filter(
          (product) => product?.unavailableInCart !== true,
        );

        if (attemptRequestedProducts.length < 1) {
          return {
            page: pageNo,
            mode: "all-products-unavailable",
            popupState: null,
            popupOptionRows: [],
            selectedCount: 0,
            unavailablePopupResult: {
              confirmedCount: 0,
              unavailableProductIds: previouslyUnavailableProductIds,
              unresolvedMessages: [],
            },
            unavailableProductIds: previouslyUnavailableProductIds,
            attempt,
            maxAttempts,
          };
        }

        let selectionStableAt;
        let clickStartedAt;
        let clickCompletedAt;
        const popupWaitTimeoutMs =
          attempt <= 5 ? 30000 : attempt <= 10 ? 45000 : 60000;

        if (openByProductId) {
          await prepareCheonyuProductIdCartPage(page, config, signal);
          const productId = String(attemptRequestedProducts[0].productId);
          lastSelectionState = { mode: "product-id", requestedProductIds: [productId] };
          selectionStableAt = performance.now();
          logCheonyuInfo(`[BULK ${pageNo}] 상품번호 ${productId} 옵션 확인` +
            (attempt > 1 ? ` (${attempt}차 시도)` : ""));
          await waitForCheonyuCooldown(signal);
          clickStartedAt = performance.now();
          await page.evaluate(id => {
            window.fnCheckCartIn("", "", "", `inIDX=${encodeURIComponent(id)}&inCount=1`);
          }, productId);
          clickCompletedAt = performance.now();
        } else {
        const stalePopup = rankedStock &&
          await page.locator(`#popupContact ${selectors.manyAddWrap}:visible`).first().count() > 0;
        if (stalePopup || attempt > 1) {
          const shouldHardReset = stalePopup || (attempt - 1) % hardResetEvery === 0;

          if (shouldHardReset) {
            await resetCheonyuBulkListPage(
              page,
              pageNo,
              config,
              attemptRequestedProducts,
              signal,
            );
          } else {
            await closeCheonyuOptionPopup(page, { discardSelection: rankedStock });
          }
        }

        let bulkButton = page
          .locator(`${selectors.bulkButton}:visible`)
          .first();

        if ((await bulkButton.count()) < 1) {
          logCheonyuWarn(
            `[BULK ${pageNo}] ${selectors.bulkButton} 버튼을 찾지 못해 ` +
            `목록 페이지를 새로 불러온 뒤 다시 찾습니다.`,
          );

          await resetCheonyuBulkListPage(
            page,
            pageNo,
            config,
            attemptRequestedProducts,
            signal,
          );
          throwIfAborted(signal);

          await page
            .waitForSelector(`${selectors.bulkButton}:visible`, {
              timeout: config.navigationTimeoutMs,
            })
            .catch(() => null);

          bulkButton = page
            .locator(`${selectors.bulkButton}:visible`)
            .first();

          if ((await bulkButton.count()) > 0) {
            logCheonyuSuccess(
              `[BULK ${pageNo}] 페이지 새로고침 후 ` +
              `${selectors.bulkButton} 버튼을 다시 찾았습니다.`,
            );
          }
        }

        if ((await bulkButton.count()) < 1) {
          throw markSiteError(
            new Error(
              `${selectors.bulkButton} 버튼을 페이지 새로고침 후에도 ` +
              `찾지 못했습니다.`,
            ),
            {
              retryable: true,
              code: "BULK_BUTTON_NOT_FOUND",
              stage: "cheonyu-popup",
            },
          );
        }

        lastSelectionState = await waitForStableCheonyuBulkSelection(
          page,
          pageNo,
          attemptRequestedProducts,
          config,
          signal,
        );
        selectionStableAt = performance.now();

        /** 실제 클릭 전에 scroll/actionability 대기를 먼저 끝낸다. */
        await bulkButton.click({
          trial: true,
          timeout: config.navigationTimeoutMs,
        });

        lastSelectionState = await readCheonyuBulkSelectionState(
          page,
          createCheonyuBulkRequests(attemptRequestedProducts, config),
        );

        if (!lastSelectionState.complete) {
          throw markSiteError(
            new Error(
              "천유 일괄담기 클릭 직전에 상품 체크 상태가 변경됐습니다.",
            ),
            {
              retryable: true,
              code: "CHEONYU_BULK_SELECTION_CHANGED_BEFORE_CLICK",
              stage: "cheonyu-popup",
              details: lastSelectionState,
            },
          );
        }

          logCheonyuInfo(
            `[BULK ${pageNo}] 장바구니 일괄담기` +
            (attempt > 1 ? ` (${attempt}차 시도)` : ""),
          );

        await waitForCheonyuCooldown(signal);
        clickStartedAt = performance.now();

        await bulkButton.click({
          timeout: config.navigationTimeoutMs,
        });
        clickCompletedAt = performance.now();
        }

        /**
         * 목록에서는 판매 중으로 표시되지만
         * 실제 장바구니에서는 품절인 상품 팝업을 처리한다.
         */
        const unavailablePopupResult =
          await confirmCheonyuUnavailableProductPopups(
            page,
            pageNo,
            attemptRequestedProducts,
          );
        const unavailableProductIds = new Set([
          ...previouslyUnavailableProductIds,
          ...unavailablePopupResult.unavailableProductIds.map(String),
        ]);
        const activeRequestedProducts = attemptRequestedProducts.filter(
          (product) =>
            !unavailableProductIds.has(String(product.productId)),
        );
        const combinedDetectedUnavailablePopupResult = {
          ...unavailablePopupResult,
          unavailableProductIds: Array.from(unavailableProductIds),
        };

        if (unavailablePopupResult.unresolvedMessages.length > 0) {
          throw markSiteError(
            new Error(
              "Could not identify every unavailable Cheonyu product.",
            ),
            {
              retryable: true,
              code: "UNRESOLVED_UNAVAILABLE_PRODUCTS",
              stage: "cheonyu-popup",
              details: combinedDetectedUnavailablePopupResult,
            },
          );
        }

        if (activeRequestedProducts.length < 1) {
          return {
            page: pageNo,
            mode: "all-products-unavailable",
            popupState: null,
            popupOptionRows: [],
            selectedCount: 0,
            unavailablePopupResult: combinedDetectedUnavailablePopupResult,
            unavailableProductIds: Array.from(unavailableProductIds),
            attempt,
            maxAttempts,
          };
        }

        const effectivePopupWaitTimeoutMs = config.popupInventoryOnly
          ? getSafetyNumber(config, "inventoryPopupWaitMs", 30000, 500, 60000)
          : Math.max(
          popupWaitTimeoutMs,
          getCheonyuProgressivePopupWaitMs(popupWorkloadTracker),
        );
        const popupReadiness = await waitForReadyCheonyuOptionPopup(
          page,
          config,
          effectivePopupWaitTimeoutMs,
          activeRequestedProducts.length,
          pageNo,
        ).catch(error => {
          if (!rankedStock || error.name !== "TimeoutError") throw error;
          throw markSiteError(error, {
            retryable: false, code: "CHEONYU_POPUP_STOCK_TIMEOUT", stage: "cheonyu-popup",
          });
        });

        if (!popupReadiness.completeCoverage) {
          logCheonyuWarn(
            `[BULK ${pageNo}] 팝업 ` +
              `${Math.ceil(effectivePopupWaitTimeoutMs / 1000)}초 부분 생성 ` +
              `${popupReadiness.visibleWrapperCount}/` +
              `${activeRequestedProducts.length} · 정상 상품은 처리하고 ` +
              `누락 상품만 페이지 완료 후 재시도합니다.`,
          );
        }

        logCheonyuSuccess(
          `[BULK ${pageNo}] 옵션 팝업 준비 확인`
        );

        const hasSetOption = await page.evaluate(
          () => typeof window.setOption === "function",
        );

        const popupRuntimeState = await readCheonyuOptionPopupState(page);
        lastPopupState = {
          hasSetOption,
          visibleWrapperCount: popupRuntimeState.visibleWrapperCount,
          optionTableCount: popupRuntimeState.optionTableCount,
          optionRowCount: popupRuntimeState.optionRowCount,
          completeRowCount: popupRuntimeState.completeRowCount,
          selectableRowCount: popupRuntimeState.selectableRowCount,
          preClickSelection: lastSelectionState,
        };
        const popupReadyAt = performance.now();
        const popupTimings = {
          selectionElapsedMs: +(
            selectionStableAt - attemptStartedAt
          ).toFixed(1),
          clickElapsedMs: +(clickCompletedAt - clickStartedAt).toFixed(1),
          popupReadyElapsedMs: +(
            popupReadyAt - clickCompletedAt
          ).toFixed(1),
          totalElapsedMs: +(popupReadyAt - attemptStartedAt).toFixed(1),
        };

        if (submitToCart && !hasSetOption) {
          throw markSiteError(
            new Error("천유 옵션 확정 함수 setOption을 찾지 못했습니다."),
            {
              retryable: true,
              code: "SET_OPTION_NOT_FOUND",
              stage: "cheonyu-popup",
              details: lastPopupState,
            },
          );
        }

        const popupOptionRows = await parseAndPreparePopupOptions(
          page,
          pageNo,
          config,
          activeRequestedProducts,
          submitToCart,
        );
        const ambiguousOptionRows = popupOptionRows.filter(row => row.optionKind === "unknown");
        const ambiguousProductIds = [...new Set(ambiguousOptionRows.map(row => String(row.productId)))]
          .filter(productId => activeRequestedProducts.some(product => String(product.productId) === productId));
        if (ambiguousProductIds.length) {
          throw markSiteError(new Error(`천유 상품의 옵션 구성을 확정하지 못했습니다: ${ambiguousProductIds.join(", ")}`), {
            retryable: false, code: "OPTION_CLASSIFICATION_AMBIGUOUS", stage: "cheonyu-popup",
            details: { excludedProductIds: ambiguousProductIds, optionRows: ambiguousOptionRows.map(row => ({
              productId: row.productId, rawOptionId: row.rawOptionId, rawOptionText: row.rawOptionText,
              optionKind: row.optionKind, optionClassificationReason: row.optionClassificationReason,
            })) },
          });
        }
        if (openByProductId) {
          const productId = String(activeRequestedProducts[0].productId);
          if (config.requireObservedPopupStock && popupOptionRows.some(row =>
            parseObservedCheonyuStock(row.rawMaxStock) !== row.maxStock)) {
            throw markSiteError(new Error(`상품번호 ${productId}의 팝업에 유효한 재고 수량이 없습니다.`), {
              retryable: false, code: "CHEONYU_POPUP_STOCK_INVALID", stage: "cheonyu-popup",
            });
          }
          if (!popupOptionRows.length || popupOptionRows.some(row =>
            row.productId !== productId || !row.complete || row.productMatchMode !== "dom-id" ||
            !row.explicitProductIds.includes(productId))) {
            throw markSiteError(new Error(`상품번호 ${productId}와 옵션 팝업의 상품 식별자가 일치하지 않습니다.`), {
              retryable: false, code: "CHEONYU_POPUP_COVERAGE_INCOMPLETE", stage: "cheonyu-popup",
              details: { identificationStage: "product-id-popup-mapping", expectedProductIds: [productId],
                missingPopupProductIds: [productId] },
            });
          }
        }
        rememberCheonyuPopupStockUnits(
          popupWorkloadTracker,
          popupOptionRows,
        );

        const expectedProductIds = activeRequestedProducts.map(
          (product) => String(product.productId),
        );
        const expectedProductIdSet = new Set(expectedProductIds);
        const parsedProductIds = new Set(
          popupOptionRows
            .map((row) => String(row.productId || ""))
            .filter(Boolean),
        );
        const missingPopupProductIds = expectedProductIds.filter(
          (productId) => !parsedProductIds.has(productId),
        );
        const unexpectedPopupProductIds = Array.from(parsedProductIds).filter(
          (productId) => !expectedProductIdSet.has(productId),
        );
        const popupMatchDiagnosticMap = new Map();

        for (const row of popupOptionRows) {
          const key = String(row.productIndex);
          const current = popupMatchDiagnosticMap.get(key) || {
            productIndex: row.productIndex,
            productId: String(row.productId || ""),
            productMatchMode: row.productMatchMode || "unresolved",
            comparableSubjectText: row.comparableSubjectText || "",
            explicitProductIds: row.explicitProductIds || [],
            explicitMatchProductIds: row.explicitMatchProductIds || [],
            exactNameMatchProductIds: row.exactNameMatchProductIds || [],
            subjectText: row.subjectText || "",
            cartGroupId: row.cartGroupId || "",
            optionRowCount: 0,
          };

          current.optionRowCount += 1;
          popupMatchDiagnosticMap.set(key, current);
        }
        const popupMatchDiagnostics = Array.from(
          popupMatchDiagnosticMap.values(),
        );
        const matchModeCounts = popupMatchDiagnostics.reduce(
          (counts, diagnostic) => {
            const mode = diagnostic.productMatchMode || "unresolved";
            counts[mode] = (counts[mode] || 0) + 1;
            return counts;
          },
          {},
        );
        const identificationFailed =
          missingPopupProductIds.length > 0 ||
          unexpectedPopupProductIds.length > 0;
        if (identificationFailed) {
          const unresolvedDiagnostics = popupMatchDiagnostics
            .filter(
              (diagnostic) =>
                diagnostic.productMatchMode === "unresolved" ||
                !diagnostic.productId,
            )
            .slice(0, 10);

          recordDiagnostic("popup-coverage-incomplete", {
            ...describeDiagnosticPage(page), pageNo, attempt,
            expectedProductCount: expectedProductIds.length,
            parsedProductCount: parsedProductIds.size,
            missingPopupProductIds, unexpectedPopupProductIds,
            visibleWrapperCount: lastPopupState.visibleWrapperCount,
            optionRowCount: lastPopupState.optionRowCount,
            completeRowCount: lastPopupState.completeRowCount,
            matchModeCounts, unresolvedDiagnostics, timings: popupTimings,
            adaptiveStopReason: popupReadiness.adaptiveStopReason,
          });

          logCheonyuWarn(
            `[BULK ${pageNo}] 팝업 상품 식별 불일치 ` +
              `${parsedProductIds.size}/${expectedProductIds.length}`,
            {
              attempt,
              missingPopupProductIds,
              unexpectedPopupProductIds,
              matchModeCounts,
              unresolvedDiagnostics,
              popupCounts: {
                visibleWrapperCount: lastPopupState.visibleWrapperCount,
                optionTableCount: lastPopupState.optionTableCount,
                optionRowCount: lastPopupState.optionRowCount,
                completeRowCount: lastPopupState.completeRowCount,
                selectableRowCount: lastPopupState.selectableRowCount,
              },
              recentAjaxResources:
                popupRuntimeState.recentAjaxResources?.slice(-5) || [],
              timings: popupTimings,
            },
          );
        } else {
          logCheonyuSuccess(
            `[BULK ${pageNo}] 팝업 식별 ${parsedProductIds.size}/` +
              `${expectedProductIds.length} · 옵션행 ` +
              `${lastPopupState.selectableRowCount}/` +
              `${lastPopupState.optionRowCount} · ` +
              `${popupTimings.totalElapsedMs}ms`,
          );
        }

        if (unexpectedPopupProductIds.length > 0) {
          throw markSiteError(
            new Error(
              `Cheonyu option popup coverage mismatch: ` +
              `${parsedProductIds.size}/${expectedProductIds.length} products`,
            ),
            {
              retryable: false,
              code: "CHEONYU_POPUP_COVERAGE_INCOMPLETE",
              stage: "cheonyu-popup",
              details: {
                identificationStage: "popup-product-mapping",
                expectedProductIds,
                parsedProductIds: Array.from(parsedProductIds),
                missingPopupProductIds,
                unexpectedPopupProductIds,
                popupMatchDiagnostics: popupMatchDiagnostics
                  .filter(
                    (diagnostic) =>
                      diagnostic.productMatchMode === "unresolved" ||
                      !diagnostic.productId,
                  )
                  .slice(0, 10),
                matchModeCounts,
                popupState: lastPopupState,
                timings: popupTimings,
              },
            },
          );
        }

        const loadedRequestedProducts = activeRequestedProducts.filter(
          (product) => parsedProductIds.has(String(product.productId)),
        );
        const verifiedSingleIds = new Set(popupOptionRows
          .filter(row => row.optionClassificationReason === MATCHED_DEFAULT_OPTION_STOCK)
          .map(row => String(row.productId)));
        const optionUnavailableProductIds = loadedRequestedProducts
          .filter(
            (product) =>
              !verifiedSingleIds.has(String(product.productId)) &&
              (!Array.isArray(product.cartRequests) || product.cartRequests.length < 1),
          )
          .filter((product) => {
            const productRows = popupOptionRows.filter(
              (row) => String(row.productId) === String(product.productId),
            );

            return (
              productRows.length > 0 &&
              productRows.every((row) => row.complete === true && row.selectable !== true)
            );
          })
          .map((product) => String(product.productId));

        for (const productId of optionUnavailableProductIds) {
          unavailableProductIds.add(productId);
          const product = requestedProducts.find(
            (item) => String(item.productId) === productId,
          );

          if (product) {
            product.unavailableInCart = true;
            product.isSoldOut = true;
            product.cartAddable = false;
            product.saleStatus = "SOLD_OUT";
          }
        }

        const selectableRequestedProducts = loadedRequestedProducts.filter(
          (product) =>
            !unavailableProductIds.has(String(product.productId)) &&
            !verifiedSingleIds.has(String(product.productId)),
        );
        const completePopupProductIds = loadedRequestedProducts
          .filter((product) => {
            const productId = String(product.productId || "");
            const productRows = popupOptionRows.filter(
              (row) => String(row.productId || "") === productId,
            );
            return (
              productRows.length > 0 &&
              productRows.every(
                (row) =>
                  row.complete === true &&
                  row.productMatchMode !== "unresolved",
              )
            );
          })
          .map((product) => String(product.productId || ""));
        const cartFallbackProductIds = getCheonyuCartFallbackProductIds({
          knownOptionBarcodes: config.knownOptionBarcodes,
          selectableProducts: selectableRequestedProducts,
          popupOptionRows,
          completePopupProductIds,
        });
        const combinedUnavailablePopupResult = {
          ...unavailablePopupResult,
          unavailableProductIds: Array.from(unavailableProductIds),
        };

        if (selectableRequestedProducts.length < 1) {
          await closeCheonyuOptionPopup(page, { discardSelection: rankedStock });
          return {
            page: pageNo,
            mode:
              loadedRequestedProducts.length < 1
                ? "partial-popup-empty"
                : "all-options-unavailable",
            popupState: lastPopupState,
            popupOptionRows,
            selectedCount: 0,
            popupDirectProductIds: submitToCart
              ? []
              : completePopupProductIds,
            cartFallbackProductIds: [],
            cartSubmittedProductIds: [],
            missingPopupProductIds,
            loadedProductIds: loadedRequestedProducts.map((product) =>
              String(product.productId),
            ),
            unavailablePopupResult: combinedUnavailablePopupResult,
            unavailableProductIds: Array.from(unavailableProductIds),
            attempt,
            maxAttempts,
          };
        }

        if (!submitToCart) {
          await closeCheonyuOptionPopup(page, { discardSelection: rankedStock });
          return {
            page: pageNo,
            mode: "popup-stock-direct",
            popupState: lastPopupState,
            popupOptionRows,
            selectedCount: 0,
            popupDirectProductIds: completePopupProductIds,
            cartFallbackProductIds,
            cartSubmittedProductIds: [],
            missingPopupProductIds,
            loadedProductIds: loadedRequestedProducts.map((product) =>
              String(product.productId),
            ),
            unavailablePopupResult: combinedUnavailablePopupResult,
            unavailableProductIds: Array.from(unavailableProductIds),
            attempt,
            maxAttempts,
          };
        }

        if (selectableRequestedProducts.length > 0) {
          for (const product of selectableRequestedProducts) {
            for (const request of product.cartRequests || []) {
              const requestedOptionId = String(request.optionId ?? "0");
              const matchedRow = popupOptionRows.find((row) => {
                if (String(row.productId) !== String(product.productId)) {
                  return false;
                }

                return (
                  String(row.optionId) === requestedOptionId ||
                  (requestedOptionId === String(product.productId) &&
                    String(row.optionId) === "0")
                );
              });

              if (!matchedRow) {
                throw markSiteError(
                  new Error(
                    `천유 상품 ${product.productId}에서 옵션 ` +
                    `${requestedOptionId}를 찾지 못했습니다.`,
                  ),
                  {
                    retryable: true,
                    code: "REQUESTED_OPTION_NOT_FOUND",
                    stage: "cheonyu-popup",
                  },
                );
              }

              if (!matchedRow.selectable) {
                throw createNonRetryableError(
                  `천유 상품 ${product.productId}의 옵션 ` +
                  `${requestedOptionId}는 구매할 수 없습니다.`,
                  {
                    code: "OPTION_NOT_PURCHASABLE",
                    stage: "cheonyu-popup",
                  },
                );
              }

              if (
                matchedRow.maxStock > 0 &&
                request.quantity > matchedRow.maxStock
              ) {
                throw createNonRetryableError(
                  `천유 상품 ${product.productId} 옵션 ${requestedOptionId}: ` +
                  `요청 ${request.quantity}개, 구매 가능 ` +
                  `${matchedRow.maxStock}개`,
                  {
                    code: "QUANTITY_EXCEEDS_STOCK",
                    stage: "cheonyu-popup",
                  },
                );
              }

              if (!matchedRow.selectedForCart) {
                throw markSiteError(
                  new Error(
                    `천유 상품 ${product.productId}의 옵션 ` +
                    `${requestedOptionId} 선택에 실패했습니다.`,
                  ),
                  {
                    retryable: true,
                    code: "OPTION_SELECTION_FAILED",
                    stage: "cheonyu-popup",
                  },
                );
              }
            }
          }
        }

        let selectedCount = popupOptionRows.filter(
          (item) => item.selectedForCart,
        ).length;
        const selectedProductIds = new Set(
          popupOptionRows
            .filter((item) => item.selectedForCart)
            .map((item) => String(item.productId)),
        );
        let selectableExpectedProductIds = selectableRequestedProducts.map(
          (product) => String(product.productId),
        );
        const unselectedProductIds = selectableExpectedProductIds.filter(
          (productId) => !selectedProductIds.has(productId),
        );

        if (selectedCount < 1 || unselectedProductIds.length > 0) {
          lastPopupState = {
            ...lastPopupState,
            parsedRowCount: popupOptionRows.length,
            selectedCount,
            unselectedProductIds,
          };

          throw markSiteError(
            new Error(
              "옵션 row는 생성됐지만 선택 가능한 천유 옵션이 없습니다.",
            ),
            {
              retryable: true,
              code: "NO_SELECTABLE_OPTIONS",
              stage: "cheonyu-popup",
              details: lastPopupState,
            },
          );
        }

        await page.waitForTimeout(
          config.collectionMode === "general" ? 200 : 1000,
        );

        try {
          throwIfAborted(signal);
          // Record intent before dispatch: the server may commit even if the
          // response is lost when a proxy session disconnects.
          const excludedIds = await config.onCartSubmission?.(
            selectableExpectedProductIds,
            popupOptionRows.filter(row => row.selectedForCart),
            popupOptionRows,
          );
          if (excludedIds?.length) {
            const excluded = new Set(excludedIds);
            selectableExpectedProductIds = selectableExpectedProductIds.filter(id => !excluded.has(id));
            const selection = await parseAndPreparePopupOptions(page, pageNo, config, activeRequestedProducts, true, excludedIds);
            selectedCount = selection.filter(row => row.selectedForCart).length;
          }
          throwIfAborted(signal);
          if (selectedCount) await page.evaluate(() => window.setOption());
          else await closeCheonyuOptionPopup(page, { discardSelection: true });
          await page.waitForFunction(
            () => {
              const wrappers = Array.from(
                document.querySelectorAll(".many_add"),
              );

              return wrappers.every((element) => {
                const style = window.getComputedStyle(element);
                const rect = element.getBoundingClientRect();

                return (
                  style.display === "none" ||
                  style.visibility === "hidden" ||
                  Number(style.opacity || "1") === 0 ||
                  rect.width === 0 ||
                  rect.height === 0
                );
              });
            },
            null,
            { timeout: 30000 },
          );

          await page.evaluate(() => {
            if (typeof window.disablePopup === "function") {
              window.disablePopup();
              return;
            }

            if (typeof window.fnClosePopup === "function") {
              window.fnClosePopup();
            }
          });
          await page.waitForFunction(
            () => {
              const isHidden = (element) => {
                if (!element) return true;

                const style = window.getComputedStyle(element);
                const rect = element.getBoundingClientRect();

                return (
                  style.display === "none" ||
                  style.visibility === "hidden" ||
                  Number(style.opacity || "1") === 0 ||
                  rect.width === 0 ||
                  rect.height === 0
                );
              };

              return (
                isHidden(document.querySelector("#popupContact")) &&
                isHidden(document.querySelector("#backgroundPopup"))
              );
            },
            null,
            { timeout: 10000 },
          );
        } catch (error) {
          const failure = createNonRetryableError(
            "Cheonyu cart submission or popup cleanup did not finish.",
            {
              code: "SET_OPTION_COMPLETION_TIMEOUT",
              stage: "cheonyu-popup",
              details: {
                cause: error?.message || String(error),
              },
            },
          );
          if (isAuthenticatedNewOptionProbe(config)) failure.cause = error;
          throw failure;
        }

        await sleep(config.collectionMode === "general" ? 25 : 100);

        return {
          page: pageNo,
          mode: "popup-setOption",
          popupState: lastPopupState,
          popupOptionRows,
          selectedCount,
          popupDirectProductIds: [],
          cartFallbackProductIds: [],
          cartSubmittedProductIds: selectableExpectedProductIds,
          missingPopupProductIds,
          loadedProductIds: loadedRequestedProducts.map((product) =>
            String(product.productId),
          ),
          unavailablePopupResult: combinedUnavailablePopupResult,
          unavailableProductIds:
            Array.from(unavailableProductIds),
          attempt,
          maxAttempts,
        };
      },
      {
        label: `천유 ${pageNo}페이지 옵션 팝업`,
        diagnosticDetails: { ...describeDiagnosticPage(page), pageNo },
        maxAttempts,
        signal,
        shouldRetry: (error) =>
          !((rankedStock || isAuthenticatedNewOptionProbe(config)) &&
            (isRecoverableStickySessionError(error) || isTerminalStickyConnectionError(error))) &&
          isRetryableSiteError(error, {
            signal,
            retryUnknownErrors: true,
          }),
        baseDelayMs: 1000,
        maxDelayMs: 15000,
        multiplier: 1.45,
        onRetry: async ({ error, nextAttempt }) => {
          lastError = error;
          const popupState = await readCheonyuOptionPopupState(page).catch(
            () => null,
          );
          lastPopupState = {
            ...(popupState || lastPopupState || {}),
            preClickSelection:
              error?.code === "CHEONYU_BULK_SELECTION_NOT_STABLE"
                ? error?.details || lastSelectionState
                : lastSelectionState,
          };

            logCheonyuWarn(
              `[BULK ${pageNo}] 옵션 팝업 재시도 ` +
              `${nextAttempt}/${maxAttempts}`,
              {
                code: error?.code || "UNKNOWN",
                missingProductIds:
                  error?.details?.missingPopupProductIds ||
                  error?.details?.missingProductIds ||
                  [],
                popupCounts: {
                  visibleWrapperCount: lastPopupState.visibleWrapperCount,
                  optionTableCount: lastPopupState.optionTableCount,
                  optionRowCount: lastPopupState.optionRowCount,
                  completeRowCount: lastPopupState.completeRowCount,
                  selectableRowCount: lastPopupState.selectableRowCount,
                },
              },
            );
        },
      },
    );
  } catch (error) {
    lastError = error;
  }

  if (rankedStock && lastError?.code === "CHEONYU_POPUP_STOCK_TIMEOUT") {
    throwIfAborted(signal);
    await closeCheonyuOptionPopup(page, { discardSelection: true });
    return {
      mode: "popup-stock-timeout", loadedProductIds: [],
      unavailableProductIds: requestedProducts.filter(product => product.unavailableInCart)
        .map(product => String(product.productId)),
    };
  }

  if (lastError?.code || ((rankedStock || isAuthenticatedNewOptionProbe(config)) &&
      (isRecoverableStickySessionError(lastError) || isTerminalStickyConnectionError(lastError)))) {
    throw lastError;
  }

  if (lastError?.retryable === false) {
    throw lastError;
  }

  const diagnostic = lastPopupState
    ? ` 상태=${JSON.stringify(lastPopupState)}`
    : "";

  throw markSiteError(
    new Error(
    `천유 ${pageNo}페이지 옵션 팝업 준비에 ${maxAttempts}회 실패했습니다.` +
    `${lastError ? ` 원인: ${lastError.message}` : ""}` +
      diagnostic,
    ),
    {
      retryable: true,
      code: "CHEONYU_OPTION_POPUP_PREPARATION_FAILED",
      stage: "cheonyu-popup",
      details: {
        maxAttempts,
        ...(lastPopupState || {}),
        ...(lastError?.details || {}),
      },
    },
  );
}

/** 계산된 범위를 순회하며 대상 상품을 장바구니에 담는다. */
async function bulkAddPages(
  page,
  config,
  onProgress = () => { },
  signal,
  {
    maxProductCount = 0,
    skipProductIds = [],
    rotatePage = null,
    resetPage = null,
    recoverListPage = null,
    proxyPageStart = null,
    startPage = null,
    waitBeforeFirstPage = false,
    pagePacingNotBeforeAt = 0,
    resolvedPageRange = null,
    getProxyPageStart = null,
    onListPage = null,
  } = {},
) {
  throwIfAborted(signal);

  const reusablePageStart = Number(resolvedPageRange?.pageStart);
  const reusablePageEnd = Number(resolvedPageRange?.pageEnd);
  const canReusePageRange =
    Number.isInteger(reusablePageStart) &&
    Number.isInteger(reusablePageEnd) &&
    reusablePageStart >= 1 &&
    reusablePageEnd >= reusablePageStart &&
    reusablePageEnd <= Number(config.maxSafePages || 1000);
  let pageRange;
  let firstPageHtml = null;

  if (canReusePageRange) {
    pageRange = { ...resolvedPageRange };
    for (const transientKey of [
      "collectedLastPage",
      "collectedPageCount",
      "pageOrder",
      "resumePage",
      "stopReason",
      "traversalStartPage",
    ]) {
      delete pageRange[transientKey];
    }
    pageRange.pageStart = reusablePageStart;
    pageRange.pageEnd = reusablePageEnd;
    logCheonyuInfo(
      `[PAGE DETECT] 실행 시작 시 확정한 ${reusablePageStart}~${reusablePageEnd}페이지 범위를 재사용합니다.`,
    );
  } else {
    const rangeResolution = await resolvePageRange(page, config, signal);
    pageRange = rangeResolution.pageRange;
    firstPageHtml = rangeResolution.firstPageHtml;
  }
  throwIfAborted(signal);
  const allTargets = [];
  const allPopupOptionRows = [];
  const allProductsMap = new Map();
  const allExcludedProductsMap = new Map();
  const pageResults = [];
  const collectedLimit = Number(maxProductCount);
  const enforceLimit = Number.isFinite(collectedLimit) && collectedLimit > 0;
  const skipProductIdSet = new Set(
    (Array.isArray(skipProductIds) ? skipProductIds : [])
      .map((value) => String(value || "").trim())
      .filter(Boolean),
  );
  const reversePageOrder = config.pageOrder === "reverse";
  const pageStep = reversePageOrder ? -1 : 1;
  const defaultTraversalStart = reversePageOrder
    ? pageRange.pageEnd
    : pageRange.pageStart;
  const requestedTraversalStart = Number(startPage);
  const traversalStartPage =
    startPage !== null &&
    startPage !== undefined &&
    Number.isInteger(requestedTraversalStart) &&
    requestedTraversalStart >= pageRange.pageStart &&
    requestedTraversalStart <= pageRange.pageEnd
      ? requestedTraversalStart
      : defaultTraversalStart;
  pageRange.pageOrder = reversePageOrder ? "reverse" : "forward";
  pageRange.traversalStartPage = traversalStartPage;
  let collectedProductCount = 0;
  let previousSignature = "";
  let resumePage = traversalStartPage;
  let nextPageNotBeforeAt = Math.max(0, Number(pagePacingNotBeforeAt) || 0);
  const toValidProxyPageStart = (value) => {
    if (value === null || value === undefined || value === "") return null;

    const normalized = Number(value);
    return Number.isInteger(normalized) && normalized >= 1
      ? normalized
      : null;
  };
  let activeProxyPageStart = toValidProxyPageStart(proxyPageStart);
  if (activeProxyPageStart === null) {
    activeProxyPageStart = traversalStartPage;
  }

  onProgress({
    stage: "collecting",
    message: reversePageOrder
      ? `상품 목록 ${pageRange.pageEnd} → ${pageRange.pageStart}페이지 역순 수집`
      : `상품 목록 ${pageRange.pageStart} → ${pageRange.pageEnd}페이지 정순 수집`,
    pageRange,
    detectedTotalProductCount: pageRange.detectedTotalProductCount,
  });

  for (
    let pageNo = traversalStartPage;
    reversePageOrder
      ? pageNo >= pageRange.pageStart
      : pageNo <= pageRange.pageEnd;
    pageNo += pageStep
  ) {
    throwIfAborted(signal);

    // 다음 페이지로 이동하기 전 사이트 문서를 비워 백그라운드 요청을 멈춘다.
    if (pageNo !== traversalStartPage || waitBeforeFirstPage) {
      const previousPageNo = pageNo - pageStep;
      const remainingPacingMs = config.collectionKind === "inventory" ? 0 : nextPageNotBeforeAt
        ? Math.max(
            CHEONYU_PAGE_HARD_COOLDOWN_MS,
            nextPageNotBeforeAt - Date.now(),
          )
        : CHEONYU_PAGE_PACING_BUDGET_MS;
      if (remainingPacingMs > 0) {
        onProgress({
          stage: "waiting",
          message:
            `${previousPageNo}페이지 완료 · 2분 처리 예산 중 남은 ` +
            `${Math.ceil(remainingPacingMs / 1000)}초 대기 후 ${pageNo}페이지 진행`,
          currentPage: previousPageNo,
          pageRange,
        });
      }
      recordDiagnostic("page-cooldown", {
        ...describeDiagnosticPage(page), previousPageNo, nextPageNo: pageNo,
        delayMs: remainingPacingMs,
      });
      await page
        .goto("about:blank", {
          waitUntil: "commit",
          timeout: 5000,
        })
        .catch(() => null);
      if (remainingPacingMs > 0) {
        await page.waitForTimeout(remainingPacingMs);
      }
      throwIfAborted(signal);
    }

    const pagePacingStartedAt = Date.now();
    nextPageNotBeforeAt = pagePacingStartedAt + CHEONYU_PAGE_PACING_BUDGET_MS;
    const pagePacingState = {
      nextPageNotBeforeAt,
      popupAdaptiveBudgetRemainingMs: CHEONYU_PAGE_POPUP_ADAPTIVE_BUDGET_MS,
    };
    config = { ...config, pagePacingState };

    const reportedProxyPageStart = toValidProxyPageStart(
      typeof getProxyPageStart === "function"
        ? getProxyPageStart()
        : null,
    );
    if (reportedProxyPageStart !== null) {
      activeProxyPageStart = reportedProxyPageStart;
    }
    const pageOffset = Math.abs(pageNo - activeProxyPageStart);
    const proxyRotationPages = getSafetyNumber(config, "proxyRotationPages", 10, 1, 1000);
    const isProxyRotationBoundary =
      typeof rotatePage === "function" &&
      pageOffset >= 0 &&
      pageOffset % proxyRotationPages === 0;
    if (
      typeof rotatePage === "function" &&
      isProxyRotationBoundary
    ) {
      page = await rotatePage({
        currentPage: page,
        pageNo,
        pageRange,
        rotationIndex: Math.floor(pageOffset / proxyRotationPages),
        forceRestart: pageOffset > 0,
      });
      const rotatedProxyPageStart = toValidProxyPageStart(
        typeof getProxyPageStart === "function"
          ? getProxyPageStart()
          : null,
      );
      if (rotatedProxyPageStart !== null) {
        activeProxyPageStart = rotatedProxyPageStart;
      }
      throwIfAborted(signal);
    }

    if (
      typeof resetPage === "function" &&
      pageOffset > 0 &&
      pageOffset % 5 === 0 &&
      !isProxyRotationBoundary
    ) {
      page = await resetPage({
        currentPage: page,
        pageNo,
        pageRange,
        pageOffset,
      });
      throwIfAborted(signal);
    }

    const startedAt = performance.now();
    const pageHealthBefore = await readCheonyuPageRuntimeSnapshot(page).catch(() => null);
    let pageExcludedProducts = [];
    let pageResult;
    const cachedHtml =
      pageNo === pageRange.pageStart ? firstPageHtml : null;
    let listCollection = null;

    try {
      listCollection = await collectListCandidates(
        page,
        pageNo,
        config,
        cachedHtml,
        signal,
      );
    } catch (initialError) {
      if (typeof recoverListPage !== "function") throw initialError;

      logCheonyuWarn(
        `[LIST ${pageNo}] 기존 탭의 목록 이동 재시도가 모두 실패했습니다. ` +
          `같은 프록시 컨텍스트에서 탭을 교체합니다. ` +
          `(${initialError?.message || initialError})`,
      );

      let tabRecoveryError = null;

      try {
        page = await recoverListPage({
          currentPage: page,
          pageNo,
          pageRange,
          mode: "replace-tab",
          error: initialError,
        });
        listCollection = await collectListCandidates(
          page,
          pageNo,
          config,
          null,
          signal,
        );
        logCheonyuSuccess(
          `[LIST ${pageNo}] 같은 프록시의 새 탭에서 목록 수집을 복구했습니다.`,
        );
      } catch (error) {
        tabRecoveryError = error;
      }

      if (!listCollection) {
        logCheonyuWarn(
          `[LIST ${pageNo}] 새 탭에서도 목록을 불러오지 못해 ` +
            `다음 프록시 컨텍스트로 교체합니다. ` +
            `(${tabRecoveryError?.message || tabRecoveryError})`,
        );

        try {
          page = await recoverListPage({
            currentPage: page,
            pageNo,
            pageRange,
            mode: "next-proxy",
            error: tabRecoveryError || initialError,
          });
          listCollection = await collectListCandidates(
            page,
            pageNo,
            config,
            null,
            signal,
          );
          logCheonyuSuccess(
            `[LIST ${pageNo}] 다음 프록시 컨텍스트에서 목록 수집을 복구했습니다.`,
          );
        } catch (proxyRecoveryError) {
          throw markSiteError(
            new Error(
              `천유 ${pageNo}페이지 목록 복구가 모두 실패했습니다. ` +
                `기존 탭: ${initialError?.message || initialError} / ` +
                `새 탭: ${tabRecoveryError?.message || tabRecoveryError} / ` +
                `다음 프록시: ${proxyRecoveryError?.message || proxyRecoveryError}`,
            ),
            {
              retryable: false,
              code: "CHEONYU_LIST_PAGE_RECOVERY_FAILED",
              stage: "cheonyu-list",
              details: {
                pageNo,
                initialError: initialError?.message || String(initialError),
                tabRecoveryError:
                  tabRecoveryError?.message || String(tabRecoveryError),
                proxyRecoveryError:
                  proxyRecoveryError?.message || String(proxyRecoveryError),
              },
            },
          );
        }
      }
    }

    const { candidates, targets } = listCollection;
    throwIfAborted(signal);

    if (enforceLimit && collectedProductCount >= collectedLimit) {
      pageRange.stopReason = "limit-reached";
      break;
    }

    const selectableCandidates = candidates.filter((candidate) => {
      const productId = String(candidate?.productId || "").trim();

      if (!productId) return false;

      return !skipProductIdSet.has(productId);
    });
    /**
     * 2,000개 제한은 페이지 중간을 자르는 하드 제한이 아니라 페이지 단위
     * 소프트 제한이다. 현재 페이지에 진입했다면 마지막 상품까지 처리하고,
     * 페이지 완료 후 다음 차수로 넘겨 같은 페이지가 중복 수집되지 않게 한다.
     */
    const selectedCandidates = selectableCandidates;
    const selectedCandidateIds = new Set(
      selectedCandidates.map((candidate) => String(candidate.productId)),
    );
    const selectedTargets = targets.filter((target) =>
      selectedCandidateIds.has(String(target.productId)),
    );

    const signature = candidates
      .map((item) => item.productId)
      .sort()
      .join(",");

    if (!candidates.length) {
      pageRange.stopReason = "empty-page";
      break;
    }

    if (previousSignature && signature === previousSignature) {
      pageRange.stopReason = "duplicate-page";
      break;
    }

    for (const candidate of selectedCandidates) {
      if (!allProductsMap.has(String(candidate.productId))) {
        allProductsMap.set(String(candidate.productId), candidate);
        skipProductIdSet.add(String(candidate.productId));
        collectedProductCount += 1;
      }
    }

    if (selectedTargets.length > 0) {
      const bulkExecutionResult = await addCheonyuProductBatchesToCart(
        page,
        pageNo,
        config,
        selectedTargets,
        signal,
        {
          popupStockMode: true,
          recoverDeferredPage: recoverListPage,
        },
      );
      page = bulkExecutionResult.activePage || page;
      const { activePage: _activePage, ...bulkResult } = bulkExecutionResult;
      throwIfAborted(signal);

      for (const productId of bulkResult.unavailableProductIds || []) {
        const product = allProductsMap.get(String(productId));

        if (!product) {
          continue;
        }

        product.unavailableInCart = true;
        product.isSoldOut = true;
        product.cartAddable = false;
        product.saleStatus = "SOLD_OUT";
      }

      pageExcludedProducts = bulkResult.excludedProducts || [];

      for (const excludedProduct of pageExcludedProducts) {
        const productId = String(excludedProduct?.productId || "");

        if (productId && !allExcludedProductsMap.has(productId)) {
          allExcludedProductsMap.set(productId, excludedProduct);
        }
      }

      const excludedIdSet = new Set(
        (bulkResult.excludedProductIds || []).map(String),
      );

      /** 제외 상품은 전체 상품에는 유지하되 장바구니 coverage 대상에서만 뺀다. */
      allTargets.push(
        ...selectedTargets.filter(
          (target) => !excludedIdSet.has(String(target?.productId || "")),
        ),
      );
      allPopupOptionRows.push(...(bulkResult.popupOptionRows || []));
      pageResult = {
        page: pageNo,
        candidateCount: selectedCandidates.length,
        targetCount: selectedTargets.length,
        effectiveTargetCount: selectedTargets.length - excludedIdSet.size,
        excludedProducts: pageExcludedProducts,
        bulkResult,
      };
    } else {
      pageResult = {
        page: pageNo,
        candidateCount: selectedCandidates.length,
        targetCount: 0,
        skipped: true,
      };
    }

    const pageHealthAfter = await readCheonyuPageRuntimeSnapshot(page).catch(() => null);
    pageResults.push({
      ...pageResult,
      elapsedMs: +(performance.now() - startedAt).toFixed(2),
      health: {
        before: pageHealthBefore,
        after: pageHealthAfter,
      },
    });

    previousSignature = signature;
    pageRange.collectedLastPage = pageNo;
    pageRange.collectedPageCount = pageResults.length;
    resumePage = pageNo + pageStep;
    pageRange.resumePage = resumePage;

    const pageExcludedIds = pageExcludedProducts.map((item) =>
      String(item.productId),
    );
    const pageCollectionWarningGroups = new Map();

    for (const item of pageExcludedProducts) {
      const reasonCode = String(item?.reasonCode || "");
      const rawReason = String(item?.reason || "").trim();
      const reason = reasonCode === "LIST_CONTROLS_DISABLED"
        ? "상품 체크박스 또는 수량 입력 비활성화"
        : reasonCode === "CHEONYU_POPUP_PARTIAL_DEFERRED_FAILED" ||
            rawReason.includes("팝업에 생성되지")
          ? "팝업에 생성되지 않음"
          : rawReason || reasonCode || "사유 미확인";
      const group = pageCollectionWarningGroups.get(reason) || {
        code: reasonCode || "UNKNOWN",
        reason,
        productIds: new Set(),
      };
      const productId = String(item?.productId || "").trim();

      if (productId) {
        group.productIds.add(productId);
      }

      pageCollectionWarningGroups.set(reason, group);
    }

    const pageCollectionWarnings = Array.from(
      pageCollectionWarningGroups.values(),
    ).map((group) => {
      const productIds = Array.from(group.productIds);

      return {
        code: group.code,
        page: pageNo,
        reason: group.reason,
        count: productIds.length,
        productIds,
        message: `예외: ${group.reason} (${productIds.join(", ")})`,
      };
    });
    const excludedProductCount = allExcludedProductsMap.size;

    // Commit before starting another page/context. A later login failure must
    // not discard this page while the larger cart-reconciliation cycle is pending.
    if (typeof onListPage === "function") {
      await onListPage({
        pageNo,
        pageRange: { ...pageRange },
        products: selectedCandidates,
        targets: selectedTargets,
        popupOptionItems: pageResult.bulkResult?.popupOptionRows || [],
        excludedProducts: pageExcludedProducts,
        pageResult: pageResults[pageResults.length - 1],
      });
    }

    onProgress({
      stage: "collecting",
      message: pageExcludedIds.length > 0
        ? `${pageNo}페이지 완료 · 예외 ${pageExcludedIds.length}개`
        : `${pageNo}페이지 완료`,
      currentPage: pageNo,
      pageRange,
      detectedTotalProductCount: pageRange.detectedTotalProductCount,
      collectedProductCount: allProductsMap.size,
      targetProductCount: new Set(
        allTargets.map((item) => String(item.productId)),
      ).size,
      excludedProductCount,
      excludedProducts: pageExcludedProducts,
      collectionWarnings: pageCollectionWarnings,
      elapsedText: formatMs(performance.now() - startedAt),
    });

    if (
      config.collectionMode !== "general" &&
      config.requestDelayMs > 0 &&
      (reversePageOrder
        ? pageNo > pageRange.pageStart
        : pageNo < pageRange.pageEnd)
    ) {
      await sleep(config.requestDelayMs);
      throwIfAborted(signal);
    }

    if (enforceLimit && collectedProductCount >= collectedLimit) {
      pageRange.stopReason = "limit-reached";
      break;
    }
  }

  throwIfAborted(signal);

  return {
    allTargets,
    allPopupOptionRows,
    allProducts: Array.from(allProductsMap.values()),
    allExcludedProducts: Array.from(allExcludedProductsMap.values()),
    pageResults,
    collectedProductCount,
    resumePage,
    pageRange,
    nextPageNotBeforeAt,
    proxyPageStart: activeProxyPageStart,
  };
}

/** 재입고 상품 한 건의 담기 버튼으로 팝업을 열고 확정 버튼 없이 재고만 읽는다. */
async function collectCheonyuRestockPopup(page, product, config, signal) {
  throwIfAborted(signal);
  await closeCheonyuOptionPopup(page);
  await waitForCheonyuCooldown(signal);
  const clicked = await page.evaluate(productId => {
    const anchors = Array.from(document.querySelectorAll('a[href*="/product/view.html"]'));
    const matches = anchors.filter(element => {
      try { return new URL(element.href).searchParams.get("qIDX") === productId; } catch { return false; }
    });
    const buttons = matches.flatMap(anchor => {
      const item = anchor.closest("tr") || anchor.closest("li");
      return item ? Array.from(item.querySelectorAll('button, a, input[type="button"], input[type="image"], img[onclick]')) : [];
    });
    const button = buttons
      .find(element => element.id === "btn_addCart" || /담기|장바구니/.test([
        element.textContent, element.getAttribute("alt"), element.getAttribute("title"),
        element.getAttribute("aria-label"), element.getAttribute("value"),
      ].join(" ")));
    if (!button || button.disabled || button.getAttribute("aria-disabled") === "true") return false;
    button.click();
    return true;
  }, String(product.productId));
  if (!clicked) throw new Error(`재입고 상품 ${product.productId}의 담기 버튼을 사용할 수 없습니다.`);
  try {
    const unavailable = await confirmCheonyuUnavailableProductPopups(page, product.page, [product]);
    if (unavailable.unresolvedMessages.length) throw new Error(`재입고 상품 ${product.productId}의 품절 팝업을 식별하지 못했습니다.`);
    if (unavailable.unavailableProductIds.map(String).includes(String(product.productId))) {
      Object.assign(product, { isSoldOut: true, unavailableInCart: true, saleStatus: "SOLD_OUT" });
      return { popupOptionRows: [], popupDirectProductIds: [] };
    }
    try {
      await waitForReadyCheonyuOptionPopup(page, { ...config, popupInventoryOnly: true },
        getSafetyNumber(config, "inventoryPopupWaitMs", 15000, 500, 60000), 1, product.page);
    } catch (error) {
      if (error?.name !== "TimeoutError") throw error;
      throw Object.assign(new Error(
        `재입고 ${product.page}페이지 상품 ${product.productId}의 재고 팝업 대기 시간이 초과되었습니다.`,
        { cause: error },
      ), { code: "CHEONYU_RESTOCK_POPUP_TIMEOUT" });
    }
    throwIfAborted(signal);
    const rows = await parseAndPreparePopupOptions(page, product.page, config, [product], false);
    if (rows.some(row => row.optionKind === "unknown")) {
      throw markSiteError(new Error(`재입고 상품 ${product.productId}의 옵션 구성을 확정하지 못했습니다.`), {
        retryable: false, code: "OPTION_CLASSIFICATION_AMBIGUOUS", stage: "cheonyu-popup",
        details: { excludedProductIds: [String(product.productId)] },
      });
    }
    if (!rows.length || rows.some(row => row.productId !== String(product.productId) || !row.complete || row.productMatchMode === "unresolved")) {
      throw new Error(`재입고 상품 ${product.productId}의 팝업 재고가 불완전합니다. 확인 기록은 갱신하지 않습니다.`);
    }
    return { popupOptionRows: rows, popupDirectProductIds: [String(product.productId)] };
  } finally {
    await closeCheonyuOptionPopup(page);
  }
}

module.exports = {
  collectCheonyuRestockPopup,
  collectCheonyuPopupStock: (page, pageNo, config, products, signal, { recoverDeferredPage } = {}) =>
    addCheonyuProductBatchesToCart(page, pageNo, { ...config, popupInventoryOnly: true }, products, signal,
      { popupStockMode: true, popupOnly: true, recoverDeferredPage }),
  CHEONYU_SITE,
  buildListUrl,
  bulkAddPages,
  collectListCandidates,
  detectCatalog,
  findCheonyuProductsByIds,
  getCheonyuCartFallbackProductIds,
  isSameCheonyuListUrl,
  loginCheonyu,
  parseCatalogInfo,
  parseListHtml,
  parseLoginState,
  parseAndPreparePopupOptions,
  resetCheonyuPopupWorkloadTracker,
  parseTotalProductCount,
  readCheonyuListHtml,
  resolvePageRange,
  addProductsFromListPagesToCart,
};
