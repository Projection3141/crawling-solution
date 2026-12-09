const cheerio = require("cheerio");
const { parseDetailHtml, prepareDetailImages, CHEONYU_DETAIL } = require("./detail");
const { parseObservedCheonyuStock } = require("./option-classification");
const { CHEONYU_SITE, parseLoginState } = require("./site");
const { gotoCheonyuWithRetry, runCheonyuListRequest, runCheonyuRequest } = require("./request-limiter");
const { throwIfAborted } = require("../../utils/common");
const { createHttpStatusError } = require("../../utils/site-safety");

function searchError(message, code) {
  return Object.assign(new Error(message), { code, stage: "cheonyu-product-search" });
}

async function withAbort(signal, operation) {
  throwIfAborted(signal);
  if (!signal) return operation();
  let abort;
  const interrupted = new Promise((_, reject) => {
    abort = () => {
      try { throwIfAborted(signal); } catch (error) { reject(error); }
    };
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([operation(), interrupted]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

/** Search through the site's own form, validating both the destination and visible product ID. */
async function searchCheonyuProductById(page, productId, config, signal, {
  onProgress = () => {}, includeDetail = false, loadDetailImages = includeDetail, requireLogin = false,
} = {}) {
  const id = String(productId).trim();
  if (!/^[1-9]\d*$/.test(id)) throw searchError("검색할 상품번호가 올바르지 않습니다.", "CHEONYU_PRODUCT_ID_INVALID");
  const base = new URL(config.baseUrl);
  const normalizeHost = host => host.toLowerCase().replace(/^www\./, "");
  const sameSite = url => normalizeHost(url.hostname) === normalizeHost(base.hostname) &&
    url.protocol === base.protocol && url.port === base.port && !url.username && !url.password;
  const timeout = Math.max(1000, Number(config.navigationTimeoutMs) || 60000);

  return withAbort(signal, async () => {
    for (let attempt = 1; attempt <= 2; attempt++) {
      await gotoCheonyuWithRetry(page, new URL("/", base).toString(), {
        signal, label: `천유 상품번호 ${id} 검색`, timeoutMs: timeout,
        waitUntil: "domcontentloaded", maxAttempts: 2, handoffProxyFailure: true,
      });
      throwIfAborted(signal);
      if (!sameSite(new URL(page.url()))) {
        throw searchError("천유 메인 페이지가 다른 사이트로 이동했습니다.", "CHEONYU_PRODUCT_SEARCH_REDIRECT");
      }
      if (requireLogin && !parseLoginState(await page.content()).loggedIn) {
        throw searchError("천유 상품 검색 전에 로그인 상태를 확인하지 못했습니다.", "CHEONYU_LOGIN_REQUIRED");
      }
      const search = page.locator('#searchForm input#s1[name="s1"]:visible').first();
      const kind = page.locator("#searchKind").first();
      if (await kind.count()) await kind.evaluate(control => { control.value = "barcode"; });
      await search.fill(id, { timeout });
      const response = await runCheonyuListRequest(async () => {
        const [navigation] = await Promise.all([
          page.waitForNavigation({ waitUntil: "domcontentloaded", timeout }),
          search.press("Enter", { timeout }),
        ]);
        return navigation;
      }, signal);
      throwIfAborted(signal);
      if (response && !response.ok()) {
        throw createHttpStatusError(response, `천유 상품번호 ${id} 검색`, page.url());
      }
      let url = new URL(page.url());
      if (!sameSite(url)) {
        throw searchError(`상품번호 ${id} 검색이 다른 사이트로 이동했습니다.`, "CHEONYU_PRODUCT_SEARCH_REDIRECT");
      }
      if (/^\/member\//.test(url.pathname)) {
        throw searchError(`상품번호 ${id} 검색 중 인증 페이지로 이동했습니다.`, "CHEONYU_LOGIN_REQUIRED");
      }
      let html = await page.content();
      let $ = cheerio.load(html);
      let listingSoldOut = false;
      let listingStock = null;
      let listingHasOptionHint = false;
      if (url.pathname === "/product/list.html") {
        if (url.searchParams.get("s1") !== id) {
          throw searchError(`상품번호 ${id}의 검색 목록과 검색어가 일치하지 않습니다.`, "CHEONYU_PRODUCT_SEARCH_MISMATCH");
        }
        const links = [];
        $("#sub_list a[href], .m_list a[href]").each((_, element) => {
          const href = $(element).attr("href");
          try {
            const target = new URL(href, url);
            if (sameSite(target) && target.pathname === "/product/view.html" &&
                target.searchParams.getAll("qIDX").length === 1 && /^[1-9]\d*$/.test(target.searchParams.get("qIDX"))) {
              const card = $(element).closest("li");
              links.push({ href, id: target.searchParams.get("qIDX"),
                soldOut: card.find(".soldout_bg").length > 0,
                hasOptionHint: card.find(CHEONYU_SITE.selectors.list.optionBadge).length > 0,
                stock: parseObservedCheonyuStock(card.find("input#inMaxStock[name='inMaxStock']").first().attr("value")) });
            }
          } catch {}
        });
        // Barcode fragments can produce other products, and sold-out items can be sorted last.
        const match = links.find(link => link.id === id);
        if (!match) {
          const empty = /^0$/.test($("#ProductCount").text().trim()) ||
            /(?:등록된|검색된|검색 결과).*없습니다|(?:상품|제품)(?:이|은|가|\s)*없습니다/.test($("#sub_list, .m_list").text());
          if (!empty && !links.length) {
            throw searchError(`상품번호 ${id}의 검색 목록을 확인하지 못했습니다.`, "CHEONYU_PRODUCT_SEARCH_MISMATCH");
          }
          if (attempt === 1) {
            onProgress({ stage: "search-retry", message: `${id} 검색 결과에서 일치하는 상품번호를 찾지 못해 한 번 더 검색합니다.` });
            continue;
          }
          throw searchError(`${id}로 검색한 상품이 없습니다`, "CHEONYU_PRODUCT_SEARCH_NOT_FOUND");
        }
        listingSoldOut = match.soldOut;
        listingStock = match.stock;
        listingHasOptionHint = match.hasOptionHint;
        const link = page.locator("#sub_list, .m_list").locator(`a[href=${JSON.stringify(match.href)}]:visible`).last();
        const detailResponse = await runCheonyuRequest(async () => {
          const [navigation] = await Promise.all([
            page.waitForNavigation({ waitUntil: "domcontentloaded", timeout }),
            link.click({ timeout }),
          ]);
          return navigation;
        }, signal);
        throwIfAborted(signal);
        if (detailResponse && !detailResponse.ok()) {
          throw createHttpStatusError(detailResponse, `천유 상품번호 ${id} 상세 열기`, page.url());
        }
        url = new URL(page.url());
        if (!sameSite(url)) throw searchError(`상품번호 ${id} 상세가 다른 사이트로 이동했습니다.`, "CHEONYU_PRODUCT_SEARCH_REDIRECT");
        if (/^\/member\//.test(url.pathname)) throw searchError(`상품번호 ${id} 상세 열기 중 인증 페이지로 이동했습니다.`, "CHEONYU_LOGIN_REQUIRED");
        html = await page.content();
        $ = cheerio.load(html);
      }
      if (url.pathname !== "/product/view.html" || url.searchParams.getAll("qIDX").length !== 1 ||
          url.searchParams.get("qIDX") !== id) {
        throw searchError(`상품번호 ${id}의 상세 페이지로 이동하지 못했습니다.`, "CHEONYU_PRODUCT_SEARCH_MISMATCH");
      }
      if (loadDetailImages) {
        onProgress({ stage: "detail", message: `천유 상품번호 ${id}의 상세 정보와 이미지를 확인하고 있습니다.` });
        await prepareDetailImages(page);
        throwIfAborted(signal);
        if (page.url() !== url.toString()) throw searchError("상세 정보 확인 중 페이지가 바뀌었습니다.", "CHEONYU_PRODUCT_SEARCH_MISMATCH");
        html = await page.content();
        $ = cheerio.load(html);
      }
      const displayedId = $("#productView .pdt-top-info .info-number").first().text().trim();
      const actualName = $(CHEONYU_DETAIL.selectors.productName).toArray()
        .map(element => $(element).text().trim()).find(Boolean);
      if (displayedId !== id || !actualName) {
        throw searchError(`상품번호 ${id}의 상세 페이지에서 상품번호와 상품명을 확인하지 못했습니다.`,
          "CHEONYU_PRODUCT_SEARCH_MISMATCH");
      }
      const seed = { sourceMall: "cheonyu", categoryCode: "ALL", productId: id,
        productUrl: url.toString(), productName: actualName, hasOptionHint: listingHasOptionHint };
      const detail = parseDetailHtml(html, seed, config);
      return { ...seed, hasOptionHint: listingHasOptionHint || JSON.parse(detail.detailOptions || "[]").length > 0,
        ...(includeDetail ? { detail } : {}),
        ...(listingStock !== null ? { representativeStockQuantity: listingStock } : {}),
        isSoldOut: listingSoldOut || $("#productView .soldout_bg").length > 0 };
    }
  });
}

module.exports = { searchCheonyuProductById };
