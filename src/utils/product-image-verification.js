const { createHash } = require("node:crypto");
const { isIP } = require("node:net");
const { getProductImages } = require("./backend-product");
const { throwIfAborted } = require("./common");
const { sleepWithSignal } = require("./site-safety");

const REQUEST_TIMEOUT_MS = 10_000;
const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
const PARALLEL_IMAGES = 3;
const decoderPages = new WeakMap();
const limitedHosts = new WeakMap();

function parseImageUrl(value, productPage) {
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
    const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
    if (url.origin !== productPage.origin &&
        (isIP(host) || !host.includes(".") || /\.(?:localhost|local)$/i.test(host))) return null;
    return url;
  } catch {
    return null;
  }
}

// Decode in a blank tab. This works with the collector's ordinary page images blocked.
async function canDecode(sourcePage, bytes, mimeType) {
  const context = sourcePage.context();
  if (!decoderPages.has(context)) {
    const opening = context.newPage().then(async page => {
      page.once("close", () => decoderPages.delete(context));
      await sourcePage.bringToFront().catch(() => {});
      return page;
    }).catch(error => {
      decoderPages.delete(context);
      throw error;
    });
    decoderPages.set(context, opening);
  }
  const decoder = await decoderPages.get(context);
  return decoder.evaluate(async ({ base64, mimeType }) => {
    const bytes = Uint8Array.from(atob(base64), character => character.charCodeAt(0));
    // Chromium's bitmap decoder handles raster images. Its XML parser reads SVG
    // without running scripts or fetching resources referenced in the file.
    if (mimeType === "image/svg+xml") {
      const xml = new DOMParser().parseFromString(new TextDecoder().decode(bytes), mimeType);
      const root = xml.documentElement;
      return root.localName === "svg" && root.namespaceURI === "http://www.w3.org/2000/svg" &&
        !xml.querySelector("parsererror");
    }
    try {
      const bitmap = await createImageBitmap(new Blob([bytes], { type: mimeType }), {
        resizeWidth: 1, resizeHeight: 1,
      });
      bitmap.close();
      return true;
    } catch {
      return false;
    }
  }, { base64: bytes.toString("base64"), mimeType });
}

async function requestImage(page, source, productPage, signal) {
  const context = page.context();
  const deadline = Date.now() + REQUEST_TIMEOUT_MS;
  let target = parseImageUrl(source, productPage);
  for (let redirects = 0; target && redirects <= 4; redirects++) {
    throwIfAborted(signal);
    const host = target.hostname;
    if (limitedHosts.get(context)?.get(host) > Date.now()) {
      return { code: "HOST_RATE_LIMIT", retryable: false };
    }
    const referrer = target.origin === productPage.origin ? productPage.href : productPage.origin + "/";
    let response;
    try {
      const timeout = deadline - Date.now();
      if (timeout <= 0) return { code: "REQUEST_TIMEOUT" };
      response = await context.request.get(target.href, {
        headers: {
          accept: "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
          // Apply the browser's usual referrer rules to the same collecting session.
          ...(productPage.protocol !== "https:" || target.protocol === "https:" ? { referer: referrer } : {}),
        },
        maxRedirects: 0, timeout,
      });
      throwIfAborted(signal);
      const status = response.status();
      const headers = response.headers();
      if ([301, 302, 303, 307, 308].includes(status) && headers.location) {
        target = parseImageUrl(new URL(headers.location, target).href, productPage);
        continue;
      }
      if (status === 429) {
        const waitSeconds = Number(headers["retry-after"]);
        const retryAfter = waitSeconds > 0 ? Date.now() + waitSeconds * 1000 : Date.parse(headers["retry-after"]);
        if (!limitedHosts.has(context)) limitedHosts.set(context, new Map());
        limitedHosts.get(context).set(host, Math.max(Date.now() + 30_000, retryAfter || 0));
      }
      if (status !== 200) {
        return { code: "HTTP_" + status, missing: status === 404 || status === 410,
          retryable: ![401, 403, 407, 429].includes(status) };
      }
      if (Number(headers["content-length"]) > MAX_IMAGE_BYTES) return { code: "IMAGE_TOO_LARGE", retryable: false };
      const mimeType = (headers["content-type"] || "").split(";")[0].trim().toLowerCase();
      if (mimeType && !mimeType.startsWith("image/") && mimeType !== "application/octet-stream") {
        return { code: "NON_IMAGE_RESPONSE" };
      }
      const bytes = await response.body();
      if (bytes.length > MAX_IMAGE_BYTES) return { code: "IMAGE_TOO_LARGE", retryable: false };
      if (!bytes.length || !await canDecode(page, bytes, mimeType)) return { code: "DECODE_FAILED" };
      throwIfAborted(signal);
      return { hash: createHash("sha256").update(bytes).digest("hex") };
    } catch {
      throwIfAborted(signal);
      return { code: "REQUEST_FAILED" };
    } finally {
      await response?.dispose().catch(() => {});
    }
  }
  return { code: "UNSUPPORTED_IMAGE_URL", retryable: false };
}

async function verifyUrl(page, url, productPage, signal) {
  const first = await requestImage(page, url, productPage, signal);
  if (first.hash) return { status: "verified", hash: first.hash };
  const checks = [first.code];
  if (first.retryable === false) return { status: "unverified", checks };
  await sleepWithSignal(300, signal);
  const second = await requestImage(page, url, productPage, signal);
  if (second.hash) return { status: "verified", hash: second.hash };
  checks.push(second.code);
  return { status: first.missing && second.missing ? "missing" : "unverified", checks };
}

/** Verify only URLs collected for this product and keep the first valid file in source order. */
async function verifyProductImages(page, detail, product, signal) {
  const images = getProductImages(detail, product);
  const input = {
    thumbnailUrl: images.thumbnailCandidates.length ? [images.thumbnailCandidates] : [],
    imageUrls: images.imageUrls.map(url => [url]),
    descriptionImageUrls: detail.descriptionImageCandidates ?? images.detailImages.map(url => [url]),
  };
  const slots = Object.entries(input).flatMap(([field, candidates]) =>
    candidates.map((urls, index) => ({ field, position: index + 1, urls })));
  const responses = new Map();
  const fields = {};
  const pendingFields = [];
  const issues = [];
  if (!slots.length) return { fields, pendingFields, issues, checkedUrlCount: 0 };

  const productPage = new URL(page.url());
  productPage.username = "";
  productPage.password = "";
  productPage.hash = "";
  let nextSlot = 0;
  await Promise.all(Array.from({ length: Math.min(PARALLEL_IMAGES, slots.length) }, async () => {
    while (nextSlot < slots.length) {
      throwIfAborted(signal);
      const slot = slots[nextSlot++];
      slot.rejected = [];
      for (const url of slot.urls) {
        if (!responses.has(url)) responses.set(url, verifyUrl(page, url, productPage, signal));
        const result = await responses.get(url);
        if (result.status === "verified") {
          slot.image = { url, hash: result.hash };
          break;
        }
        slot.rejected.push({ url, ...result });
      }
    }
  }));

  const stored = new Map();
  for (const { field, position, image, rejected } of slots) {
    if (!stored.has(field)) stored.set(field, new Map());
    const seen = stored.get(field);
    for (const rejection of rejected) {
      issues.push({ field, position, ...rejection, ...(image && { keptUrl: image.url }) });
    }
    if (!image) {
      if (rejected.some(result => result.status === "unverified") && !pendingFields.includes(field)) pendingFields.push(field);
      continue;
    }
    const keptUrl = seen.get(image.hash);
    if (keptUrl) issues.push({ field, position, status: "duplicate", url: image.url, keptUrl });
    else seen.set(image.hash, image.url);
  }
  for (const [field, seen] of stored) {
    if (pendingFields.includes(field)) continue;
    const urls = [...seen.values()];
    fields[field] = field === "thumbnailUrl" ? urls[0] || "" : urls;
  }
  return { fields, pendingFields, issues, checkedUrlCount: responses.size };
}

module.exports = { verifyProductImages };
