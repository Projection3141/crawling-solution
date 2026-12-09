const cheerio = require("cheerio");
const { chromium } = require("rebrowser-playwright");
const { loginCcdome, parseProductList } = require("../malls/ccdome/site");
const { CCDOME_DETAIL, readCcdomeDetailPage } = require("../malls/ccdome/detail");
const { buildCcdomeProductUrl } = require("../malls/ccdome/cart-stock");
const { bindAbortToBrowser, getLightweightLaunchArgs, installLightweightNetworkPolicy } = require("../utils/browser");
const { createBackendProducts } = require("../utils/backend-product");
const { verifyProductImages } = require("../utils/product-image-verification");
const { mergeCollectedArchiveProduct } = require("../utils/product-archive");
const { ensureDataImpulseTaskProxy } = require("../utils/collection-proxy");
const { isTerminalStickyConnectionError } = require("../utils/collection-failure");
const { isRetryableSiteError, withSiteRetry } = require("../utils/site-safety");

function failure(statusCode, message, code) {
  return Object.assign(new Error(message), { statusCode, code });
}

async function openPage(page, url, config, signal) {
  await withSiteRetry(async () => {
    const response = await page.goto(url.toString(), { waitUntil: "domcontentloaded", timeout: config.navigationTimeoutMs });
    if (!response) throw failure(502, "과자생각 페이지 응답을 확인하지 못했습니다.");
    const status = response.status();
    if ([404, 410].includes(status)) {
      if (url.pathname === "/goods/goods_view.php") throw failure(404, "과자생각에서 해당 상품을 찾을 수 없습니다.");
      throw Object.assign(failure(502, "과자생각 검색 페이지를 열 수 없습니다."), { retryable: false });
    }
    if ([403, 429].includes(status)) throw failure(status, "과자생각에서 접속을 제한했습니다.", "SITE_ACCESS_BLOCKED");
    if (status === 407) throw failure(status, "프록시 인증이 거절되었습니다.", "PROXY_AUTHENTICATION_REQUIRED");
    if (!response.ok()) throw failure(status, "과자생각 상품 페이지 응답을 확인해 주세요.");
  }, { label: "과자생각 상품 확인", signal, maxAttempts: 4,
    shouldRetry: error => !isTerminalStickyConnectionError(error) &&
      isRetryableSiteError(error, { signal, retryUnknownErrors: false }),
  });
  const current = new URL(page.url());
  if (current.origin !== url.origin) {
    throw failure(502, "과자생각 로그인 세션 또는 상품 페이지 응답을 확인해 주세요.");
  }
  if (current.pathname === "/member/login.php") {
    throw failure(502, "과자생각에서 로그인이 다시 필요합니다.", "CCDOME_LOGIN_REQUIRED");
  }
  return current;
}

async function searchExact(page, id, keyword, config, signal) {
  const url = new URL("/goods/goods_search.php", config.baseUrl);
  url.searchParams.set("keyword", keyword);
  const current = await openPage(page, url, config, signal);
  if (current.pathname !== url.pathname) return null;
  return parseProductList(await page.content(), 1, config).find((row) => row.productId === id) || null;
}

// The store alerts on the requested goodsNo and immediately navigates back.
// Scope the alert to this navigation so login and other product dialogs cannot change inventory.
async function openDetail(page, url, config, signal) {
  let unavailable = false;
  function observeDialog(dialog) {
    const location = new URL(page.url());
    const message = dialog.message().replace(/\s+/g, " ").trim();
    if (location.origin === url.origin && location.pathname === url.pathname &&
        location.searchParams.get("goodsNo") === url.searchParams.get("goodsNo") &&
        dialog.type() === "alert" && /^해당 상품은 현재 구매가 불가한 상품입니다[.!]?$/.test(message)) {
      unavailable = true;
    }
  }
  page.on("dialog", observeDialog);
  try {
    const current = await openPage(page, url, config, signal);
    return { current, unavailable };
  } finally {
    page.off("dialog", observeDialog);
  }
}

function statusFields(row) {
  return {
    saleStatus: row.isSoldOut ? "SOLD_OUT" : "ON_SALE",
    stockStatus: row.isSoldOut ? "OUT_OF_STOCK" : "IN_STOCK",
  };
}

async function detailAvailability(page) {
  const form = page.locator("form#frmView");
  const soldOut = form.locator("button, a").filter({ hasText: /^(일시\s*)?품절$|^SOLD\s*OUT$/i });
  for (const mark of await soldOut.all()) {
    if (await mark.isVisible()) return { isSoldOut: true };
  }
  for (const button of await form.locator(".btn_add_cart").all()) {
    if (await button.isVisible() && await button.isEnabled() && await button.getAttribute("aria-disabled") !== "true") {
      return { isSoldOut: false };
    }
  }
  return null;
}

async function observeProduct(page, { id, kind, config, signal, onProgress }, readDetail) {
  onProgress({ stage: "search", message: "과자생각에서 상품번호를 검색합니다." });
  let listing = await searchExact(page, id, id, config, signal);
  if (kind === "stock" && listing) {
    onProgress({ stage: "stock", message: "상품 목록에서 판매·품절 상태를 확인했습니다." });
    return statusFields(listing);
  }
  onProgress({ stage: kind === "stock" ? "stock" : "detail", message: "과자생각 상품 상세 화면을 확인합니다." });
  const url = new URL(buildCcdomeProductUrl(id, config));
  const { current, unavailable } = await openDetail(page, url, config, signal);
  if (unavailable) return statusFields({ isSoldOut: true });
  const $ = cheerio.load(await page.content());
  const name = $(CCDOME_DETAIL.selectors.title).first().text().trim();
  if (!name && /(?:존재하지\s*않는|삭제된|찾을\s*수\s*없는)\s*상품/.test($("body").text())) {
    throw failure(404, "과자생각에서 해당 상품을 찾을 수 없습니다.");
  }
  const formIds = $("form#frmView input[name='goodsNo'], form#frmView input[name='goodsNo[]']")
    .map((_, input) => $(input).attr("value")).get().filter(Boolean);
  if (current.pathname !== url.pathname || current.searchParams.get("goodsNo") !== id ||
      !name || formIds.some((formId) => formId !== id)) {
    throw failure(502, "과자생각 상세 페이지의 상품번호와 상품명을 확인하지 못했습니다.");
  }
  const product = { ...listing, sourceMall: "ccdome", productId: id, productName: name, productUrl: url.href };
  const availability = listing || await detailAvailability(page);
  const detail = kind === "info" ? await readDetail(page, product, config) : null;
  if (detail) {
    onProgress({ stage: "image-verification", message: "상품 이미지 파일을 내려받아 열리는지 확인합니다." });
    detail.imageVerification = await verifyProductImages(page, detail, product, signal);
    onProgress({ stage: "image-verification", imageVerification: detail.imageVerification,
      message: "이미지 URL의 파일 확인을 마쳤습니다." });
  }
  if (!availability) listing = await searchExact(page, id, name, config, signal);
  const verified = availability || listing;
  if (!verified && kind === "stock") throw failure(502, "과자생각에서 해당 상품의 판매·품절 상태를 확인하지 못했습니다.");
  if (kind === "stock") return statusFields(verified);
  const fields = { nameKo: name, ...(verified && statusFields(verified)) };
  if (detail) {
    const [normalized] = await createBackendProducts({
      collectionMode: "detail", products: [product], detailItems: [detail],
    });
    for (const field of ["nameKo", "categoryId", "brandId", "originalPrice", "wholesalePrice"]) {
      if (normalized[field]) fields[field] = normalized[field];
    }
    if (Object.values(normalized.category).some(Boolean)) fields.category = normalized.category;
    if (normalized.specs?.length) fields.specs = normalized.specs;
    for (const field of normalized.verifiedImageFields) fields[field] = normalized[field];
    if (normalized.verifiedImageFields.length) fields.verifiedImageFields = normalized.verifiedImageFields;
  }
  return fields;
}

async function collectCcdomeProduct({ id, kind, config, signal, onProgress = () => {} }, {
  browserType = chromium, login = loginCcdome, readDetail = readCcdomeDetailPage, merge = mergeCollectedArchiveProduct,
} = {}) {
  if (typeof id !== "string" || !/^\d+$/.test(id)) throw failure(400, "과자생각 상품번호는 숫자 문자열입니다.");
  if (!["stock", "info"].includes(kind)) throw failure(400, "지원하지 않는 수집 종류입니다.");
  if (config?.mall !== "ccdome" || !config.accountId || !config.accountPw) {
    throw failure(503, "과자생각 조회용 로그인 계정이 필요합니다.");
  }
  signal?.throwIfAborted();
  const proxy = ensureDataImpulseTaskProxy(config.proxy, config.proxyProvider);
  const browser = await browserType.launch({ headless: config.headless, args: getLightweightLaunchArgs(config) });
  const unbind = bindAbortToBrowser(signal, browser);
  try {
    const context = await browser.newContext({ viewport: config.viewport, userAgent: config.userAgent,
      ...(proxy && { proxy }) });
    await installLightweightNetworkPolicy(context, config);
    const page = await context.newPage();
    page.on("dialog", (dialog) => dialog.dismiss().catch(() => {}));
    const observed = await withSiteRetry(async ({ attempt }) => {
      onProgress({ stage: "login", message: attempt === 1 ? "과자생각에 로그인합니다." : "과자생각에 다시 로그인합니다." });
      await login(page, config, signal);
      return observeProduct(page, { id, kind, config, signal, onProgress }, readDetail);
    }, { label: "과자생각 로그인 세션 갱신", signal, maxAttempts: 2,
      shouldRetry: error => error.code === "CCDOME_LOGIN_REQUIRED",
    });
    signal?.throwIfAborted();
    onProgress({ stage: "archive", message: "확인한 상품 정보를 아카이브에 저장합니다." });
    return await merge("ccdome", id, observed);
  } finally {
    unbind();
    await browser.close().catch(() => {});
  }
}

module.exports = { collectCcdomeProduct };
