// src/malls/cheonyu/detail.js
// 목적: 천유 상품 상세 페이지에서 카테고리·특별상품 마크·이미지·가격·옵션·스펙을 추출하고 상세정보 수집을 실행한다.

const cheerio = require("cheerio");
const { classifyCheonyuOptionRows, isExplicitNoOptionName, parseObservedCheonyuStock } = require("./option-classification");
const { readCheonyuDetailOptionBarcodes } = require("./detail-option-barcodes");
const { describeDiagnosticContext } = require("../../utils/collection-diagnostics");
const { classifyCollectionFailure } = require("../../utils/collection-failure");
const { verifyProductImages } = require("../../utils/product-image-verification");
const { toAbsoluteUrl, pickByIncludes } = require("../shared/parsing");
const { normalizeCategoryId } = require("../../utils/product-schema");
const {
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
  getSafetyNumber,
  isRetryableSiteError,
  markSiteError,
  replacePage,
  resetPageState,
  sleepWithSignal,
  withSiteRetry,
} = require("../../utils/site-safety");
const { gotoCheonyuWithRetry } = require("./request-limiter");

// 상세 본문 ID가 바뀌어도 탭·상세정보 표와의 관계로 이미지 영역을 찾는다.
const DETAIL_IMAGE_CONTAINERS = [
  "#viewContent",
  "#viewPcontent",
  "#productView #tab_01 .pic",
  '#productView :has(> .info[alt="제품상세정보"]) > .pic',
];
const IMAGE_SOURCE_ATTRIBUTES = [
  "src", "data-src", "data-original", "data-lazy", "data-url", "lazy",
];
const DETAIL_IMAGE_HOSTS = [1, 2, 3, 4, 5].map((number) => `image${number}.cheonyu.com`);

const CHEONYU_DETAIL = {
  selectors: {
    root: "#productView",
    category1: "#navCateTit1",
    category2: "#navCateTit2",
    category3: "#navCateTit3",
    category4: "#navCateTit4",
    category5: "#navCateTit5",
    specialPhoto:
      "#productView > .detaile_info_wrap > .photo_wrap > .large_photo, " +
      "#productView > .detail_info_wrap > .photo_wrap > .large_photo",
    productName: ".info_wrap .pdt_name span",
    topInfo: ".pdt-top-info",
    infoNumber: ".pdt-top-info .info-number",
    outerBox: ".pdt-top-info .inbox",
    consumerPrice: ".pdt_code .pdt_code_last strong",
    smallPhotoLinks: "#viewSmallPhoto a, .small_photo a",
    smallPhotoImages: "#viewSmallPhoto img, .small_photo img",
    mainImages:
      "#productView .photo_wrap .main_photo img, " +
      "#productView .photo_wrap .big_img img, " +
      "#productView .view_photo img, " +
      "#productView img#mainImg, " +
      "#productView img[id*='mainImage'], " +
      "#productView .pdt_photo img",
    introImageContainers: DETAIL_IMAGE_CONTAINERS.join(", "),
    introImages: DETAIL_IMAGE_CONTAINERS.map((selector) => `${selector} img`).join(", "),
    // 상세 영역을 식별하지 못하는 이전 페이지에만 적용한다.
    legacyIntroImages: DETAIL_IMAGE_HOSTS.flatMap((host) =>
      [...IMAGE_SOURCE_ATTRIBUTES, "srcset", "data-srcset"].map((attribute) =>
        `img[${attribute}*='//${host}/']`,
      ),
    ).join(", "),
    excludedIntroImageAreas:
      "#viewItemWith, #viewBrandPop, #viewSmallPhoto, .small_photo, " +
      ".photo_wrap, .view_photo, .pdt_photo, .tab_design",
    detailSpecTable: '#productView #tab_01 .info[alt="제품상세정보"] > table',
    detailSpecRows: '#productView #tab_01 .info[alt="제품상세정보"] > table tr',
  },
};

const CHEONYU_BLOCKING_HTTP_STATUS_CODES = new Set([403, 407, 429]);
const CHEONYU_SPECIAL_MARKS = Object.freeze({
  5: "가챠",
  6: "super 초특가",
  7: "도전최저가",
  8: "핫템",
  10: "눈물의 땡처리",
  11: "시즌오프",
  12: "블랙딜",
  14: "마지막 반값",
  15: "랜덤가챠",
  16: "착한 상품",
  17: "반짝할인",
  18: "직수입",
  20: "크리스마스",
});

/** 기준 상세 지연의 70~160% 범위에서 다음 요청 간격을 선택한다. */
function getRandomCheonyuDetailDelayMs(baseDelayMs, random = Math.random) {
  const baseDelay = Math.max(0, Number(baseDelayMs) || 0);

  if (baseDelay < 1) return 0;

  const minDelay = Math.round(baseDelay * 0.7);
  const maxDelay = Math.round(baseDelay * 1.6);
  const sample = Math.min(Math.max(Number(random()) || 0, 0), 1 - Number.EPSILON);

  return minDelay + Math.floor(sample * (maxDelay - minDelay + 1));
}

/** 천유가 접근을 거부하거나 요청량을 제한한 응답인지 확인한다. */
function isCheonyuBlockingError(error) {
  const statusCode = Number(error?.statusCode || error?.status || 0);
  return CHEONYU_BLOCKING_HTTP_STATUS_CODES.has(statusCode);
}

/** 차단 응답을 자동 IP 변경 없이 전체 상세 수집 중단 오류로 변환한다. */
function createCheonyuCircuitError(error) {
  const statusCode = Number(error?.statusCode || error?.status || 0);
  const proxyAuthenticationFailed = statusCode === 407;

  return markSiteError(
    new Error(
      proxyAuthenticationFailed
        ? "프록시 인증이 거절되었습니다(HTTP 407). 인증정보와 접속 제한을 확인할 때까지 상세 수집을 중단합니다."
        : `천유가 요청을 거부하거나 제한했습니다(HTTP ${statusCode}). ` +
          "IP를 자동 변경하지 않고 상세 수집을 중단합니다.",
    ),
    {
      retryable: false,
      code: proxyAuthenticationFailed ? "PROXY_AUTHENTICATION_REQUIRED" : "CHEONYU_DETAIL_CIRCUIT_OPEN",
      statusCode,
      stage: "cheonyu-detail",
    },
  );
}

function isCheonyuDetailImageUrl(url) {
  try {
    return DETAIL_IMAGE_HOSTS.includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

function isUsefulImageUrl(url, { allowExtensionless = false } = {}) {
  const value = String(url || "").trim();

  if (!value) return false;
  if (value === "tites") return false;
  if (value.startsWith("data:")) return false;
  if (/blank|noimg|loading|spinner/i.test(value)) return false;

  // 상세 영역의 img는 파일 확장자가 없는 외부 이미지 서비스도 사용한다.
  if (allowExtensionless) {
    try {
      return ["http:", "https:"].includes(new URL(value).protocol);
    } catch {
      return false;
    }
  }

  return /\.(jpg|jpeg|png|gif|webp)(\?|#|$)/i.test(value) ||
    isCheonyuDetailImageUrl(value);
}

function getImageCandidateUrls($, image, baseUrl, options = {}) {
  const item = $(image);
  const urls = [];

  for (const attr of IMAGE_SOURCE_ATTRIBUTES) {
    const url = toAbsoluteUrl(item.attr(attr), baseUrl);

    if (isUsefulImageUrl(url, options)) {
      urls.push(url);
    }
  }

  const srcset = item.attr("srcset") || item.attr("data-srcset") || "";

  if (srcset) {
    for (const part of srcset.split(",")) {
      const url = toAbsoluteUrl(part.trim().split(/\s+/)[0], baseUrl);

      if (isUsefulImageUrl(url, options)) {
        urls.push(url);
      }
    }
  }

  return urls;
}

/** 썸네일 onmouseover="changeImg('...')"에서 원본 이미지 경로를 추출한다. */
function extractChangeImgUrl(onmouseover) {
  const text = String(onmouseover || "");
  const match = text.match(/changeImg\s*\(\s*['"]([^'"]+)['"]/i);
  return match?.[1] || "";
}

/** 중복과 빈 값을 제거한다. */
function unique(values) {
  return Array.from(new Set(values.filter(Boolean)));
}

/** /thumb/ 중복 이미지인지 확인한다. */
function isThumbnailImageUrl(value) {
  return /\/thumb\//i.test(String(value || ""));
}

/**
 * 대표 이미지 selector와 상품번호가 포함된 이미지 URL을 함께 확인한다.
 * 천유 상품 대표 이미지는 /_DATA/product/.../{productId}_*.jpg 형태도 사용한다.
 */
function parseMainImageUrls($, productId, imageBaseUrl) {
  const urls = [];

  $(CHEONYU_DETAIL.selectors.mainImages).each((_, image) => {
    urls.push(...getImageCandidateUrls($, image, imageBaseUrl));
  });

  $("#productView img").each((_, image) => {
    const candidates = getImageCandidateUrls($, image, imageBaseUrl);

    for (const url of candidates) {
      if (
        productId &&
        url.includes(`/${productId}_`) &&
        !isCheonyuDetailImageUrl(url)
      ) {
        urls.push(url);
      }
    }
  });

  return unique(urls).filter(
    (url) => !isThumbnailImageUrl(url),
  );
}

/** th/td가 반복되는 상세 table을 key-value 객체로 변환한다. */
function parseKeyValueTable($, table) {
  const result = {};

  table.find("tr").each((_, tr) => {
    const cells = $(tr).children("th,td").toArray();

    for (let index = 0; index < cells.length - 1; index += 1) {
      const cell = cells[index];

      if (String(cell.tagName).toLowerCase() !== "th") continue;

      const key = normalizeWhitespace($(cell).text());
      const value = normalizeWhitespace($(cells[index + 1]).text());

      if (key) {
        result[key] = value;
      }
    }
  });

  return result;
}


/** 상세 table의 모든 th/td 쌍을 백엔드 specs 원본 row로 변환한다. */
function parseSpecRows($, selector) {
  const rows = [];
  const seen = new Set();

  $(selector).each((_, tr) => {
    const cells = $(tr).children("th,td").toArray();

    for (let index = 0; index < cells.length - 1; index += 1) {
      const cell = cells[index];

      if (String(cell.tagName).toLowerCase() !== "th") {
        continue;
      }

      const nextCell = cells[index + 1];

      if (String(nextCell?.tagName).toLowerCase() !== "td") {
        continue;
      }

      const label = normalizeWhitespace($(cell).text());
      const value = normalizeWhitespace($(nextCell).text());

      if (!label || !value || seen.has(label)) {
        continue;
      }

      seen.add(label);
      rows.push({
        labelKo: label,
        labelJa: label,
        valueKo: value,
        valueJa: value,
        sortOrder: rows.length * 10,
      });
    }
  });

  return rows;
}

/** 상세페이지의 낱개 옵션 ID와 이름을 수집한다. */
function parseDetailOptions($, product) {
  const options = [];
  const seenIds = new Set();
  const controls = $(".option_wrap input[id='optionCHK'], #opSelectedList input[id='optionCHK']");

  controls.each((_, input) => {
    const item = $(input);
    const optionId = normalizeWhitespace(item.attr("value"));
    if (seenIds.has(optionId)) return;
    const namedOption =
      normalizeWhitespace(item.closest("tr").find(".option_txt").first().text()) ||
      normalizeWhitespace(item.attr("title"));
    // Some single products render this marker in an ordinary cell or label.
    // Check complete text nodes/cells, never a substring of a product name.
    const surrounding = item.closest("tr").add(item.closest("label"));
    const explicitDefault = surrounding.find("td, th, label, span").add(surrounding).toArray()
      .some(element => isExplicitNoOptionName($(element).text()) || $(element).contents().toArray()
        .some(node => node.type === "text" && isExplicitNoOptionName($(node).text())));
    const optionName = namedOption || (explicitDefault ? "옵션없음" : normalizeWhitespace(item.closest("label").text()));
    if ((!/^\d+$/.test(optionId) || !/[1-9]/.test(optionId)) && !isExplicitNoOptionName(optionName)) return;

    seenIds.add(optionId);
    options.push({
      optionIndex: options.length,
      optionId,
      optionName,
      // 비로그인 화면의 disabled는 구매 제어 상태이며 품절 여부가 아니다.
      disabled: item.is(":disabled") || item.attr("disabled") !== undefined,
      checked: item.is(":checked") || item.attr("checked") !== undefined,
    });
  });

  return classifyCheonyuOptionRows(options, {
    hasOptionBadge: product?.hasOptionHint === true || $("#productView img[src*='/btn_option.gif']").length > 0,
    hasOptionControls: controls.length > 0 || $("#productView #opSelectedList, #productView .option_wrap table")
      .filter((_, table) => !$(table).find("input[id='optionCHKAdd']").length).length > 0,
  });
}

/** 마이3PL 비용 안내 table을 파싱한다. */
function parseMy3pl($) {
  const table = $("table")
    .filter((_, element) => {
      const text = normalizeWhitespace($(element).text());
      return text.includes("마이3PL 가능여부") || text.includes("입고비용");
    })
    .first();

  if (!table.length) {
    return {
      available: "",
      inboundFee: "",
      outboundFee: "",
      storageFee: "",
      raw: {},
    };
  }

  const raw = parseKeyValueTable($, table);

  return {
    available: pickByIncludes(raw, ["마이3PL 가능여부", "가능여부"]),
    inboundFee: toNumber(pickByIncludes(raw, ["입고비용"])),
    outboundFee: toNumber(pickByIncludes(raw, ["출고비용"])),
    storageFee: toNumber(pickByIncludes(raw, ["보관비용"])),
    raw,
  };
}

async function prepareDetailImages(page) {
  /**
   * 천유 상세 이미지는 하단 상세 영역에 lazy 로딩으로 붙는 경우가 있다.
   * domcontentloaded 직후 바로 page.content()를 읽으면 src가 비어 있거나
   * placeholder 상태일 수 있으므로 상세 영역까지 스크롤을 내려준다.
   */
  await page
    .evaluate(async (selectors) => {
      const targets = Array.from(new Set([
        document.querySelector("#tab_01"),
        ...document.querySelectorAll(selectors.introImageContainers),
        document.body,
      ].filter(Boolean)));

      for (const target of targets) {
        target.scrollIntoView?.({
          block: "center",
          behavior: "instant",
        });

        await new Promise((resolve) => setTimeout(resolve, 300));
      }

      window.scrollTo(0, document.body.scrollHeight);
      await new Promise((resolve) => setTimeout(resolve, 700));
    }, CHEONYU_DETAIL.selectors)
    .catch(() => null);

  await page
    .waitForFunction(
      ({ selectors, attributes }) => {
        // 이미지 크기와 무관하게 숨김 브라우저에서도 URL의 반영을 기다린다.
        const hasContainer = document.querySelector(selectors.introImageContainers);
        const images = document.querySelectorAll(
          hasContainer ? selectors.introImages : selectors.legacyIntroImages,
        );
        return Array.from(images).some((image) =>
          !image.closest(selectors.excludedIntroImageAreas) &&
          attributes.some((attribute) => {
            const value = (image.getAttribute(attribute) || "").trim();
            return value && !/^data:|blank|noimg|loading|spinner/i.test(value);
          }),
        );
      },
      {
        selectors: CHEONYU_DETAIL.selectors,
        attributes: [...IMAGE_SOURCE_ATTRIBUTES, "srcset", "data-srcset"],
      },
      { timeout: 8000 },
    )
    .catch(() => null);
}

/** 현재 카테고리 링크의 cateIDX만 읽는다. 무관한 링크는 undefined, 잘못된 ID는 null이다. */
function readCategoryLinkId(href, baseUrl) {
  if (!href || !/[?&]cateIDX(?:=|&|$)/.test(href)) return undefined;

  try {
    const url = new URL(href, baseUrl);
    const values = url.searchParams.getAll("cateIDX");

    if (
      url.origin !== new URL(baseUrl).origin ||
      url.pathname !== "/product/list.html" ||
      values.length !== 1
    ) return null;

    return normalizeCategoryId(values[0]);
  } catch {
    return null;
  }
}

/** 최심 단계의 선택 드롭다운에서 ID를 읽고, 불명확하면 상위·전체 메뉴로 대체하지 않는다. */
function parseCategoryId($, categoryDepths, baseUrl) {
  const depth = categoryDepths.findLastIndex(Boolean) + 1;
  if (!depth) return null;

  const title = $(`#navCateTit${depth}`);
  if (title.length !== 1) return null;

  const label = categoryDepths[depth - 1];
  const ids = [];
  const titleLinkId = readCategoryLinkId(title.closest("a").attr("href"), baseUrl);
  if (titleLinkId !== undefined) ids.push(titleLinkId);

  const menus = title.closest(".select-list-group").find(`#navCate${depth}`);
  if (menus.length > 1) return null;

  if (menus.length === 1) {
    const items = menus.children("li");
    const selected = items.filter(".selected");
    const itemLabel = (item) => {
      const text = item.find(".txt").first();
      return normalizeWhitespace(text.length ? text.text() : item.children("a").first().text());
    };
    const candidates = selected.length ? selected : items.filter((_, item) => itemLabel($(item)) === label);

    // 같은 이름의 항목이 여럿이면 명시된 선택 표시가 있어야 식별할 수 있다.
    if (candidates.length !== 1 || itemLabel(candidates.first()) !== label) return null;

    const candidate = candidates.first();
    const dataId = candidate.attr("data-cateid");
    if (dataId !== undefined) ids.push(normalizeCategoryId(dataId));

    candidate.find("a[href]").each((_, link) => {
      const id = readCategoryLinkId($(link).attr("href"), baseUrl);
      if (id !== undefined) ids.push(id);
    });
  }

  const uniqueIds = new Set(ids);
  return uniqueIds.size === 1 && !uniqueIds.has(null) ? ids[0] : null;
}

/** 대표 사진 영역의 마크만 읽고 페이지 미확인과 정상적인 마크 없음을 구분한다. */
function parseSpecialMark($, baseUrl) {
  const photos = $(CHEONYU_DETAIL.selectors.specialPhoto);
  if (photos.length !== 1) return { special: null, specialObserved: false };

  const result = { special: null, specialObserved: true };
  const marks = photos.find(".mark_area");
  if (marks.length !== 1) return result;

  const style = marks.attr("style") || "";
  const declarations = Array.from(style.matchAll(/(?:^|;)\s*background-image\s*:\s*([^;]*)/gi));
  if (declarations.length !== 1) return result;

  const value = declarations[0][1].replace(/\s*!important\s*$/i, "").trim();
  const image = value.match(/^url\(\s*(?:"([^"]*)"|'([^']*)'|([^'"()\s]+))\s*\)$/i);
  if (!image) return result;

  try {
    const url = new URL((image[1] ?? image[2] ?? image[3]).trim(), baseUrl);
    if (!["http:", "https:"].includes(url.protocol)) return result;
    const filename = url.pathname.match(/(?:^|\/)circle400_(\d+)\.png$/i);
    result.special = filename ? CHEONYU_SPECIAL_MARKS[filename[1]] ?? null : null;
  } catch {
    // 이미지 주소가 잘못되면 이름을 추측하지 않는다.
  }

  return result;
}

/** 천유 상품 상세 HTML을 허브용 상세 row로 정규화한다. */
function parseDetailHtml(html, product, config) {
  const $ = cheerio.load(html);
  const selectors = CHEONYU_DETAIL.selectors;
  const verifyImages = config.collectionKind === "newProducts";
  const productPageUrl = product.productUrl || config.baseUrl;
  const imageBaseUrl = verifyImages
    ? toAbsoluteUrl($("base[href]").first().attr("href"), productPageUrl) || productPageUrl
    : config.baseUrl;

  const categoryDepth1 = normalizeWhitespace($(selectors.category1).first().text());
  const categoryDepth2 = normalizeWhitespace($(selectors.category2).first().text());
  const categoryDepth3 = normalizeWhitespace($(selectors.category3).first().text());
  const categoryDepth4 = normalizeWhitespace($(selectors.category4).first().text());
  const categoryDepth5 = normalizeWhitespace($(selectors.category5).first().text());

  const infoNumbers = $(selectors.infoNumber)
    .map((_, element) => normalizeWhitespace($(element).text()))
    .get()
    .filter(Boolean);

  const productNo = infoNumbers[0] || product.productId || "";
  const barcode = infoNumbers[1] || "";
  const productName =
    normalizeProductName($(selectors.productName).toArray().map(element => $(element).text().trim()).find(Boolean)) ||
    normalizeProductName(product.productName);
  const outerBoxText = normalizeWhitespace($(selectors.outerBox).first().text());
  const outerBoxQty = toNumber(outerBoxText.match(/(\d+)\s*EA/i)?.[1] || "");
  const consumerPrice = toNumber($(selectors.consumerPrice).first().text());

  const thumbnailImageUrls = unique(
    $(selectors.smallPhotoLinks)
      .map((_, element) =>
        toAbsoluteUrl(
          extractChangeImgUrl($(element).attr("onmouseover")),
          imageBaseUrl,
        ),
      )
      .get()
      .concat(
        $(selectors.smallPhotoImages)
          .map((_, element) => getImageCandidateUrls($, element, imageBaseUrl))
          .get()
          .flat(),
      ),
  );

  const mainImageUrls = unique([
    ...parseMainImageUrls(
      $,
      String(product.productId || productNo || ""),
      imageBaseUrl,
    ),
    ...thumbnailImageUrls.filter(
      (url) => !isThumbnailImageUrl(url),
    ),
  ]);

  // 식별한 상세 영역이 비어 있어도 다른 상품의 이미지로 채우지 않는다.
  const hasIntroContainer = $(selectors.introImageContainers).length > 0;
  const introSelector = hasIntroContainer
    ? selectors.introImages
    : selectors.legacyIntroImages;
  const introImageCandidates = $(introSelector)
    .filter((_, image) => !$(image).closest(selectors.excludedIntroImageAreas).length)
    .toArray()
    .map(image => getImageCandidateUrls($, image, imageBaseUrl, { allowExtensionless: hasIntroContainer }));
  const introImageUrls = unique(introImageCandidates.flat());
  // In the verified paths each HTML image contributes at most one URL. Lazy
  // attributes and responsive variants are alternatives for that same position.
  const descriptionImageCandidates = verifyImages
    ? introImageCandidates.map(urls => unique(urls).filter(url => !isThumbnailImageUrl(url))).filter(urls => urls.length)
    : undefined;

  const specRows = parseSpecRows($, selectors.detailSpecRows);
  const detailSpecRaw = Object.fromEntries(
    specRows.map((row) => [row.labelKo, row.valueKo]),
  );
  const my3pl = parseMy3pl($);
  const packageInfo = parsePackageInfo(productName);
  const optionClassification = parseDetailOptions($, product);
  const representativeStockInputs = config.collectionKind === "newProducts"
    ? $("#productView input#inMaxStock").filter((_, input) => !$(input).closest(".option_wrap, #opSelectedList").length)
    : null;
  const representativeStockQuantity = representativeStockInputs?.length === 1
    ? parseObservedCheonyuStock(representativeStockInputs.attr("value"))
    : null;

  return {
    sourceMall: config.mall,
    categoryCode: config.category,
    productId: String(product.productId || productNo || ""),
    productUrl: product.productUrl,
    productName,
    ...parseSpecialMark($, config.baseUrl),
    brandHint: product.brandHint || inferBrand(productName),
    categoryHint: inferCategory(productName),
    categoryDepth1,
    categoryDepth2,
    categoryDepth3,
    categoryDepth4,
    categoryDepth5,
    categoryId: parseCategoryId($, [
      categoryDepth1, categoryDepth2, categoryDepth3, categoryDepth4, categoryDepth5,
    ], config.baseUrl),
    productNo,
    barcode,
    outerBoxText,
    outerBoxQty,
    consumerPrice,
    manufacturer: pickByIncludes(detailSpecRaw, ["제조사/수입사", "제조사"]),
    material: pickByIncludes(detailSpecRaw, ["소재"]),
    packageSize: pickByIncludes(detailSpecRaw, ["포장 사이즈", "포장사이즈"]),
    weight: pickByIncludes(detailSpecRaw, ["무게"]),
    origin: pickByIncludes(detailSpecRaw, ["원산지"]),
    certification: pickByIncludes(detailSpecRaw, ["인증", "허가"]),
    warehouse: pickByIncludes(detailSpecRaw, ["물류 창고", "물류창고"]),
    targetAge: pickByIncludes(detailSpecRaw, ["사용 대상 연령", "대상 연령"]),
    warranty: pickByIncludes(detailSpecRaw, ["품질보증기준"]),
    asContact: pickByIncludes(detailSpecRaw, ["A/S", "전화번호"]),
    my3plAvailable: my3pl.available,
    my3plInboundFee: my3pl.inboundFee,
    my3plOutboundFee: my3pl.outboundFee,
    my3plStorageFee: my3pl.storageFee,
    packageQty: packageInfo.packageQty,
    packageUnit: packageInfo.packageUnit,
    packageText: packageInfo.packageText,
    detailOptions: JSON.stringify(optionClassification.options),
    detailOptionKind: optionClassification.kind,
    detailOptionReason: optionClassification.reason,
    ...(representativeStockQuantity !== null ? { representativeStockQuantity } : {}),
    specRows,

    /** 백엔드 상품 이미지 구조의 원본 필드다. */
    mainImageUrls,
    detailImageUrls: introImageUrls,
    ...(descriptionImageCandidates && { descriptionImageCandidates }),
    thumbnailImageUrls,
    introImageUrls,
    images: {
      main_img: mainImageUrls,
      detail_img: introImageUrls,
    },
    mainImageUrlsText: mainImageUrls.join(" | "),
    thumbnailImageUrlsText: thumbnailImageUrls.join(" | "),
    introImageUrlsText: introImageUrls.join(" | "),
    rawDetailSpec: detailSpecRaw,
    rawMy3pl: my3pl.raw,
  };
}

/** 신규 상세 작업 탭에 공통 이벤트를 연결한다. */
async function setupCheonyuDetailWorkerPage(workerPage) {
  workerPage.on("dialog", async (dialog) => {
    await dialog.dismiss().catch(() => null);
  });
}

/** 일반 수집으로 확보한 상품 URL을 안전한 병렬 작업자로 수집한다. */
async function collectCheonyuDetails(
  page,
  products,
  config,
  onProgress = () => { },
  signal,
) {
  const targets = Array.from(
    new Map(
      (products || [])
        .filter((item) => item?.productUrl)
        .map((item) => [String(item.productId), item]),
    ).values(),
  );
  const limitedTargets = targets;

  if (limitedTargets.length < 1) return [];

  const concurrency = Math.min(
    limitedTargets.length,
    getSafetyNumber(config, "detailConcurrency", 3, 1, 10)
  );
  const retryCount = getSafetyNumber(
    config,
    "detailRetryCount",
    6,
    2,
    12,
  );
  const hardResetEvery = getSafetyNumber(
    config,
    "detailHardResetEvery",
    3,
    2,
    6,
  );
  const context = page.context();
  const workers = [];
  const details = new Array(limitedTargets.length);
  const circuitController = new AbortController();
  const workerSignal = signal
    ? AbortSignal.any([signal, circuitController.signal])
    : circuitController.signal;
  let nextIndex = 0;
  let completedCount = 0;
  let circuitError = null;
  let nextRequestAt = 0;
  let requestGate = Promise.resolve();

  /** 여러 상세 탭의 최상위 페이지 요청이 한꺼번에 시작되지 않도록 직렬로 간격을 예약한다. */
  async function waitForDetailRequestSlot() {
    let releaseGate;
    const previousGate = requestGate;
    requestGate = new Promise((resolve) => {
      releaseGate = resolve;
    });

    await previousGate;

    try {
      throwIfAborted(workerSignal);

      const remainingMs = Math.max(0, nextRequestAt - Date.now());
      if (remainingMs > 0) {
        await sleepWithSignal(remainingMs, workerSignal);
      }

      nextRequestAt = Date.now() + getRandomCheonyuDetailDelayMs(
        config.detailRequestDelayMs,
      );
    } finally {
      releaseGate();
    }
  }

  async function tripCircuit(error) {
    if (circuitError) return circuitError;

    circuitError = isCheonyuBlockingError(error) ? createCheonyuCircuitError(error) : error;

    onProgress({
      stage: "blocked",
      message: circuitError.message,
      currentDetailIndex: completedCount,
      detailTargetCount: limitedTargets.length,
      detailConcurrency: concurrency,
    });

    circuitController.abort(circuitError);
    await Promise.all(
      workers.map((worker) => worker.page.close().catch(() => null)),
    );

    return circuitError;
  }

  /** 기존 목록 탭은 건드리지 않고 상세 전용 탭만 만든다. */
  for (let index = 0; index < concurrency; index += 1) {
    const workerPage = await context.newPage();
    await setupCheonyuDetailWorkerPage(workerPage);
    workers.push({ page: workerPage, workerIndex: index });
  }

  async function collectOne(worker, product, targetIndex) {
    let lastError = null;

    try {
      return await withSiteRetry(
        async () => {
          await waitForDetailRequestSlot();

          const response = await gotoCheonyuWithRetry(
            worker.page,
            product.productUrl,
            {
              label: `천유 상세 상품 ${product.productId}`,
              signal: workerSignal,
              maxAttempts: 1,
              timeoutMs: config.navigationTimeoutMs,
              readySelector: CHEONYU_DETAIL.selectors.root,
              readyTimeoutMs: config.navigationTimeoutMs,
            },
          );

          if (response && !response.ok()) {
            throw markSiteError(
              new Error(`HTTP ${response.status()}`),
              {
                retryable: response.status() >= 500,
                statusCode: response.status(),
                stage: "cheonyu-detail",
              },
            );
          }

          if (typeof prepareDetailImages === "function") {
            await prepareDetailImages(worker.page);
          }

          const detail = parseDetailHtml(
            await worker.page.content(),
            product,
            config,
          );

          if (!detail?.productId || !detail?.productName) {
            throw markSiteError(
              new Error("천유 상세 핵심 필드가 비어 있습니다."),
              {
                retryable: true,
                code: "DETAIL_VALIDATION_FAILED",
                stage: "cheonyu-detail",
              },
            );
          }

          if (config.collectionKind === "newProducts") {
            onProgress({ stage: "image-verification", productId: product.productId,
              message: `천유 상품 ${product.productId}의 이미지 파일을 확인합니다.` });
            detail.imageVerification = await verifyProductImages(worker.page, detail, product, workerSignal);
            const fields = detail.imageVerification.fields;
            detail.mainImageUrlsText = fields.imageUrls?.join(" | ") || "";
            detail.thumbnailImageUrlsText = fields.thumbnailUrl || "";
            detail.introImageUrlsText = fields.descriptionImageUrls?.join(" | ") || "";
          }
          if (detail.detailOptionKind !== "single" && config.collectionMode === "detail" && !config.anonymousCollection) {
            detail.detailOptionBarcodes = await readCheonyuDetailOptionBarcodes(worker.page, {
              productId: detail.productId,
              signal: workerSignal,
            });
          }
          return detail;
        },
        {
          label: `천유 상세 상품 ${product.productId}`,
          maxAttempts: retryCount,
          diagnosticDetails: { ...describeDiagnosticContext(context), productId: product.productId },
          signal: workerSignal,
          shouldRetry: async (error) => {
            if (classifyCollectionFailure(error).stopAutoRepeat) {
              await tripCircuit(error);
              return false;
            }

            if (circuitError) return false;

            return isRetryableSiteError(error, {
              signal: workerSignal,
              retryUnknownErrors: true,
            });
          },
          baseDelayMs: 800,
          maxDelayMs: 15000,
          multiplier: 1.6,
          onRetry: async ({ error, attempt, nextAttempt }) => {
            lastError = error;

            onProgress({
              stage: "detail",
              message:
                `천유 상세 재시도 ${nextAttempt}/${retryCount} · ` +
                `상품 ${targetIndex + 1}/${limitedTargets.length}`,
              currentDetailIndex: completedCount,
              detailTargetCount: limitedTargets.length,
              productId: product.productId,
              workerIndex: worker.workerIndex + 1,
              detailAttempt: nextAttempt,
            });

            if (attempt % hardResetEvery === 0) {
              console.warn(
                `[CHEONYU DETAIL] 작업자 ${worker.workerIndex + 1} 탭 교체`,
              );
              worker.page = await replacePage(worker.page, {
                signal: workerSignal,
                setupPage: setupCheonyuDetailWorkerPage,
              });
            } else {
              await resetPageState(worker.page, {
                signal: workerSignal,
                delayMs: 500,
              });
            }
          },
        },
      );
    } catch (error) {
      lastError = error;

      if (classifyCollectionFailure(lastError).stopAutoRepeat) {
        await tripCircuit(lastError);
      }

      if (circuitError) {
        throw circuitError;
      }
    }

    return {
      sourceMall: config.mall,
      categoryCode: config.category,
      productId: product.productId,
      productUrl: product.productUrl,
      productName: product.productName,
      detailError: lastError?.message || "상세 수집 실패",
    };
  }

  async function runWorker(worker) {
    try {
      if (worker.workerIndex > 0) {
        await sleepWithSignal(worker.workerIndex * 250, workerSignal);
      }

      while (true) {
        throwIfAborted(workerSignal);

        const targetIndex = nextIndex;
        nextIndex += 1;

        if (targetIndex >= limitedTargets.length) return;

        const product = limitedTargets[targetIndex];

        onProgress({
          stage: "detail",
          message:
            `천유 상세 수집 중: ${completedCount}/${limitedTargets.length} ` +
            `(작업자 ${worker.workerIndex + 1}, 상품 ${targetIndex + 1})`,
          currentDetailIndex: completedCount,
          detailTargetCount: limitedTargets.length,
          productId: product.productId,
          workerIndex: worker.workerIndex + 1,
          detailConcurrency: concurrency,
        });

        details[targetIndex] = await collectOne(worker, product, targetIndex);
        completedCount += 1;

        onProgress({
          stage: "detail",
          message: `천유 상세 수집 중: ${completedCount}/${limitedTargets.length}`,
          currentDetailIndex: completedCount,
          detailTargetCount: limitedTargets.length,
          productId: product.productId,
          workerIndex: worker.workerIndex + 1,
          detailConcurrency: concurrency,
        });

      }
    } catch (error) {
      throw circuitError || error;
    }
  }

  try {
    try {
      await Promise.all(workers.map((worker) => runWorker(worker)));
    } catch (error) {
      throw circuitError || error;
    }
  } finally {
    await Promise.all(
      workers.map((worker) => worker.page.close().catch(() => null)),
    );
  }

  return details.filter(Boolean);
}

module.exports = {
  CHEONYU_DETAIL,
  collectCheonyuDetails,
  getRandomCheonyuDetailDelayMs,
  parseDetailHtml,
  prepareDetailImages,
};
