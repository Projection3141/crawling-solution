const { normalizeWhitespace } = require("../../utils/common");
const { normalizeProductCategory } = require("../../utils/product-schema");
const { toAbsoluteUrl } = require("../shared/parsing");

const PRODUCT_TITLE = '[data-qa-name="text-product-title"], :is(h1,h2,h3)[class*="GoodsDetailInfo_title__"]';
const DISCLOSURE_LABEL = /상품\s*정보\s*제공\s*고시/;
const DETAIL_TIMEOUT_MS = 10_000;
const SUPPLEMENT_TIMEOUT_MS = 3_000;
const HEADER_SELECTORS = {
  breadcrumb: '[class*="Breadcrumb_breadcrumb-inner"] a',
  carousel: '[class*="GoodsDetailCarousel_visual-container"] .swiper-slide img',
  priceArea: '[class*="GoodsDetailInfo_price-area"]',
  currentPrice: '[data-qa-name="text-product-discount-price"]',
  originalPrice: '[data-qa-name="text-product-original-price"]',
};
const DESCRIPTION_IMAGES = ".product-info-container .speedycat-container img";
const DESCRIPTION_IMAGE_ATTRIBUTES = ["data-src", "data-original", "data-lazy-src", "src"];
const DISCLOSURE_CONTENT = '[class*="Accordion_content"], [role="region"]';

async function tryExpansion(action, signal) {
  signal?.throwIfAborted();
  try {
    await action();
  } catch (error) {
    signal?.throwIfAborted();
    if (error.name !== "TimeoutError") throw error;
  }
}

async function openProductInformation(page, signal) {
  const more = page.locator('button[class*="GoodsDetailTabs_btn-more"]:not([aria-expanded="true"])')
    .filter({ hasText: /상품\s*설명\s*(?:더\s*보기|펼치기)/, visible: true }).first();
  if (await more.isVisible()) {
    await tryExpansion(async () => {
      await more.click({ timeout: SUPPLEMENT_TIMEOUT_MS });
      await more.waitFor({ state: "hidden", timeout: SUPPLEMENT_TIMEOUT_MS });
    }, signal);
  }

  const disclosure = page.locator("ul.accordion > li > button[aria-expanded]")
    .filter({ hasText: DISCLOSURE_LABEL, visible: true }).first();
  if (await disclosure.isVisible() && await disclosure.getAttribute("aria-expanded") === "false") {
    const sections = disclosure.locator("..").locator(`table, ${DISCLOSURE_CONTENT}`);
    await tryExpansion(async () => {
      await disclosure.click({ timeout: SUPPLEMENT_TIMEOUT_MS });
      await sections.filter({ hasText: /\S/, visible: true }).first()
        .waitFor({ state: "visible", timeout: SUPPLEMENT_TIMEOUT_MS });
    }, signal);
  }
}

/** 표시된 상품명과 상단 상품 정보를 읽는다. */
function readHeaderDom(titleElement, selectors) {
  const text = (node) => node?.innerText || node?.textContent || "";
  const title = Array.from(titleElement.querySelectorAll("h1, h2, h3"))
    .find((heading) => heading.getClientRects().length && getComputedStyle(heading).visibility === "visible" && heading.textContent.trim()) || titleElement;
  const info = titleElement.closest('[class*="GoodsDetailInfo_goods-info"]');
  const brand = info?.querySelector(
    'button[data-qa-name*="brand"], a[data-qa-name*="brand"], ' +
    '[class*="GoodsDetailInfo_brand"] :is(button, a), :is(button, a)[class*="GoodsDetailInfo_brand"]',
  );
  const price = info?.querySelector(selectors.priceArea) || document.querySelector(selectors.priceArea);
  const priceScope = price || info;
  const currentPrice = priceScope?.querySelector(selectors.currentPrice) || priceScope?.querySelector('[class*="GoodsDetailInfo_price__"]');
  const originalPrice = priceScope?.querySelector(selectors.originalPrice) || price?.querySelector("del, s") ||
    Array.from(price?.querySelectorAll("span, strong") || [])
    .find((node) => getComputedStyle(node).textDecorationLine.includes("line-through"));
  return {
    baseUrl: document.baseURI,
    title: text(title),
    brand: text(brand),
    breadcrumb: Array.from(document.querySelectorAll(selectors.breadcrumb), text),
    images: Array.from(document.querySelectorAll(selectors.carousel), (image) => image.getAttribute("src")),
    originalPrice: text(originalPrice),
    currentPrice: currentPrice ? text(currentPrice) : null,
    priceText: text(price),
  };
}

function readDescriptionDom({ imageSelector, imageAttributes, disclosureLabel, disclosureContent }) {
  const text = (node) => node?.innerText || node?.textContent || "";
  const disclosure = new RegExp(disclosureLabel);
  const disclosureItems = Array.from(document.querySelectorAll("ul.accordion > li"))
    .filter((item) => disclosure.test(text(item.querySelector("button"))));
  const disclosureItem = disclosureItems.find((item) => {
    const button = item.querySelector("button");
    return button.getClientRects().length && getComputedStyle(button).visibility === "visible";
  }) || disclosureItems[0];
  const table = disclosureItem?.querySelector("table") || Array.from(document.querySelectorAll("table"))
    .find((node) => disclosure.test(text(node.caption)));
  const specPairs = [];
  for (const row of table?.rows || []) {
    for (const cell of row.cells) {
      const value = cell.nextElementSibling;
      if (cell.tagName === "TH" && value?.tagName === "TD") specPairs.push([text(cell), text(value)]);
    }
  }

  return {
    baseUrl: document.baseURI,
    images: Array.from(document.querySelectorAll(imageSelector), (image) => [
      ...imageAttributes.map((attribute) => image.getAttribute(attribute)),
      image.currentSrc,
    ]),
    disclosureText: text(disclosureItem?.querySelector(disclosureContent)),
    specPairs,
  };
}

function imageUrls(sources, baseUrl) {
  const urls = new Set();
  for (const source of sources) {
    const candidates = Array.isArray(source) ? source : [source];
    const url = candidates.map((candidate) => toAbsoluteUrl(candidate, baseUrl))
      .find((candidate) => /^https?:\/\//i.test(candidate));
    if (url) urls.add(url);
  }
  return [...urls];
}

function readWonPrices(text) {
  return Array.from(text.matchAll(/(\d[\d,]*)\s*원/g), (match) => Number(match[1].replaceAll(",", "")))
    .filter(Number.isSafeInteger);
}

function readPriceLabel(text) {
  const amount = normalizeWhitespace(text).match(/^(\d[\d,]*)\s*(?:원\s*)?[~～]?$/u)?.[1];
  const price = amount ? Number(amount.replaceAll(",", "")) : NaN;
  return Number.isSafeInteger(price) ? price : null;
}

function parsePrices({ originalPrice: originalText, currentPrice: currentText, priceText: displayedPrices }) {
  const priceText = displayedPrices.replace(/\([^()]*당\s*\d[\d,]*\s*원[^()]*\)/g, "");
  const prices = readWonPrices(priceText);
  const displayedDiscount = priceText.match(/(?<!\d)(\d{1,3})\s*%/);
  const crossedOut = readPriceLabel(originalText) ?? readWonPrices(originalText)[0];
  const currentPrice = readPriceLabel(currentText);
  if (displayedDiscount) {
    const before = priceText.slice(0, displayedDiscount.index);
    const after = priceText.slice(displayedDiscount.index + displayedDiscount[0].length);
    const legacyPrice = readWonPrices(after)[0] ?? prices[crossedOut === undefined ? 0 : 1] ?? null;
    return {
      originalPrice: crossedOut ?? readWonPrices(before)[0] ?? null,
      salePrice: currentText === null ? legacyPrice : currentPrice,
      discountRate: Number(displayedDiscount[1]),
    };
  }
  return {
    originalPrice: crossedOut ?? currentPrice ?? prices[0] ?? null,
    salePrice: currentText === null ? prices[crossedOut === undefined ? 0 : 1] ?? null : currentPrice,
    discountRate: null,
  };
}

function createSpecs(pairs) {
  const specs = [];
  const seen = new Set();
  for (const [label, value] of pairs) {
    const labelKo = normalizeWhitespace(label);
    const valueKo = normalizeWhitespace(value);
    if (!labelKo || !valueKo || seen.has(labelKo)) continue;
    seen.add(labelKo);
    specs.push({ labelKo, labelJa: labelKo, valueKo, valueJa: valueKo, sortOrder: specs.length * 10 });
  }
  return specs;
}

async function readOliveYoungProductHeader(page, { signal } = {}) {
  signal?.throwIfAborted();
  const title = page.locator(PRODUCT_TITLE).filter({ visible: true, hasText: /\S/ }).first();
  let raw;
  try {
    raw = await title.evaluate(readHeaderDom, HEADER_SELECTORS, { timeout: DETAIL_TIMEOUT_MS });
  } catch (error) {
    if (error.name !== "TimeoutError") throw error;
    throw new Error("올리브영 상품명을 찾지 못했습니다.", { cause: error });
  }

  const categories = raw.breadcrumb.map(normalizeWhitespace).filter(Boolean);
  if (/^(홈|home)$/i.test(categories[0])) categories.shift();
  const category = normalizeProductCategory(Object.fromEntries(categories.map((label, index) => [`depth${index + 1}`, label])));
  const productImages = imageUrls(raw.images, raw.baseUrl);
  const nameKo = normalizeWhitespace(raw.title);
  if (!nameKo) throw new Error("올리브영 상품명을 읽지 못했습니다.");
  return {
    nameKo,
    brandId: normalizeWhitespace(raw.brand),
    category,
    imageUrls: productImages,
    thumbnailUrl: productImages[0] || "",
    ...parsePrices(raw),
  };
}

async function readOliveYoungDescription(page, { signal } = {}) {
  await openProductInformation(page, signal);
  signal?.throwIfAborted();
  const raw = await page.evaluate(readDescriptionDom, {
    imageSelector: DESCRIPTION_IMAGES,
    imageAttributes: DESCRIPTION_IMAGE_ATTRIBUTES,
    disclosureLabel: DISCLOSURE_LABEL.source,
    disclosureContent: DISCLOSURE_CONTENT,
  });
  const specs = createSpecs(raw.specPairs);
  return {
    descriptionImageUrls: imageUrls(raw.images, raw.baseUrl),
    descriptionKo: specs.length
      ? specs.map(({ labelKo, valueKo }) => `${labelKo}: ${valueKo}`).join("\n")
      : normalizeWhitespace(raw.disclosureText),
    specs,
  };
}

module.exports = { readOliveYoungProductHeader, readOliveYoungDescription };
