const { createArchiveProduct, updateArchiveInventory, lookupArchiveProducts } = require("../utils/product-archive");
const { schemas, validate, validateCollection, validateTranslationRule, view } = require("./validation");

const sites = ["cheonyu", "ccdome"];
const translationRulesPath = "/api/v1/translation-rules";
const shippingPath = "/api/v1/kse/shipping";
const maxBodyBytes = 1024 * 1024;
const errorCodes = {
  400: "INVALID_REQUEST", 401: "UNAUTHENTICATED", 403: "FORBIDDEN", 404: "NOT_FOUND",
  405: "METHOD_NOT_ALLOWED", 409: "CONFLICT", 413: "PAYLOAD_TOO_LARGE",
  415: "UNSUPPORTED_MEDIA_TYPE", 422: "UNSUPPORTED_WORKFLOW", 502: "COLLECTION_FAILED",
  503: "SERVICE_UNAVAILABLE",
};

function fail(statusCode, message) {
  throw Object.assign(new Error(message), { statusCode });
}

function json(response, status, data) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(JSON.stringify(data));
}

async function jsonBody(request) {
  const media = (request.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
  if (media !== "application/json") fail(415, "Content-Type을 application/json으로 지정하세요.");
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBodyBytes) {
      request.resume();
      fail(413, "JSON 본문은 1 MiB까지 허용됩니다.");
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    fail(400, "올바른 JSON 본문이 필요합니다.");
  }
}

function isSoldOut(status) {
  if (status === "SOLD_OUT") return true;
  if (status === "ON_SALE") return false;
  return null;
}

function present(product, mode) {
  const options = product.options.map((option) => {
    const { id, sku, nameKo, status, stockQuantity } = option;
    const fields = mode === "inventory" ? { id, sku, nameKo, status, stockQuantity } : option;
    return { ...fields, isSoldOut: isSoldOut(status) };
  });
  const { id, sourceMall, saleStatus, stockStatus, stockQuantity, updatedAt } = product;
  const fields = mode === "inventory"
    ? { id, sourceMall, saleStatus, stockStatus, stockQuantity, updatedAt }
    : product;
  return { ...fields, options, isSoldOut: isSoldOut(saleStatus) };
}

async function lookup(ids, selectedSites, mode) {
  const entries = ids.flatMap((id) => selectedSites.map((site) => ({ site, id })));
  const products = (await lookupArchiveProducts(entries)).filter(Boolean);
  const found = new Set(products.map(({ id }) => id));
  return { data: products.map((product) => present(product, mode)), missingIds: ids.filter((id) => !found.has(id)) };
}

function route(pathname) {
  if (pathname === "/api/v1/products") return { methods: ["GET"], action: "search" };
  if (pathname === "/api/v1/products/lookup") return { methods: ["POST"], action: "batch" };
  if (pathname === translationRulesPath) return { methods: ["GET", "POST"], action: "translationRules" };
  if (pathname === "/api/v1/cheonyu/auto-signup/start") return { methods: ["POST"], action: "startAutoSignup" };
  if (pathname === "/api/v1/cheonyu/auto-signup/stop") return { methods: ["POST"], action: "stopAutoSignup" };
  if (pathname === `${shippingPath}/auto-send`) return { methods: ["POST"], action: "setShippingAutoSend" };
  if (pathname === `${shippingPath}/collect-and-send`) return { methods: ["POST"], action: "collectAndSendShipping" };
  const rule = /^\/api\/v1\/translation-rules\/([^/]+)$/.exec(pathname);
  if (rule) return { methods: ["DELETE"], action: "translationRule", segment: rule[1] };
  const match = /^\/api\/v1\/([^/]+)\/products\/([^/]+)(\/inventory)?$/.exec(pathname);
  if (!match || !sites.includes(match[1])) return null;
  const [, site, segment, inventory] = match;
  if (segment === "lookup" && !inventory) return { methods: ["POST"], action: "batch", site };
  if (segment === "collect-stock" || segment === "collect-info") {
    if (inventory) return null;
    return { methods: ["POST"], action: "collect", site, kind: segment === "collect-stock" ? "stock" : "info" };
  }
  return { methods: inventory ? ["GET", "PUT"] : ["GET", "POST"], action: inventory ? "inventory" : "product", site, segment };
}

function parseId(segment, schema = schemas.ProductId, label = "상품") {
  try {
    return validate(schema, decodeURIComponent(segment));
  } catch (error) {
    if (error instanceof URIError) fail(400, `${label} ID 인코딩이 올바르지 않습니다.`);
    throw error;
  }
}

function hasBody(request) {
  return Number(request.headers["content-length"]) > 0 || Boolean(request.headers["transfer-encoding"]);
}

function requireEmptyBody(request) {
  if (hasBody(request)) {
    request.resume();
    fail(400, "이 메서드는 요청 본문을 받지 않습니다.");
  }
}

async function handleTranslationRules(request, response, target, rules) {
  if (request.method === "POST") {
    const input = validateTranslationRule(await jsonBody(request));
    const disconnected = new AbortController();
    response.once("close", () => disconnected.abort());
    const { rule, retranslation, reapplied } = await rules.add(input, { signal: disconnected.signal });
    if (response.destroyed) return;
    if (!reapplied) response.setHeader("Location", `${translationRulesPath}/${encodeURIComponent(rule.id)}`);
    return json(response, reapplied ? 200 : 201, { data: rule, retranslation, reapplied });
  }
  requireEmptyBody(request);
  if (request.method === "GET") return json(response, 200, { data: await rules.list() });

  const id = parseId(target.segment, schemas.TranslationRuleId, "번역 규칙");
  if (!await rules.delete(id)) fail(404, "해당 번역 규칙이 없습니다.");
  return json(response, 200, { data: { id } });
}

async function handleProducts(request, response, url, { tokenStore, collectProduct, translationRules, startAutoSignup, stopAutoSignup, shipping }) {
  const target = route(url.pathname);
  if (!target) fail(404, "요청 경로가 없습니다.");
  if (!target.methods.includes(request.method)) {
    response.setHeader("Allow", target.methods.join(", "));
    fail(405, "이 경로에서 지원하지 않는 메서드입니다.");
  }
  const bearer = /^Bearer ([^\s]+)$/i.exec(request.headers.authorization || "");
  const token = bearer && await tokenStore.authenticate(bearer[1]);
  if (!token) {
    response.setHeader("WWW-Authenticate", 'Bearer realm="archive-api"');
    fail(401, "유효한 API 토큰이 필요합니다.");
  }
  const { action, site } = target;
  const translation = action === "translationRules" || action === "translationRule";
  const autoSignup = action === "startAutoSignup" || action === "stopAutoSignup";
  const shippingAction = action === "setShippingAutoSend" || action === "collectAndSendShipping";
  const writes = action === "collect" || autoSignup || shippingAction || (action === "product" && request.method === "POST") ||
    request.method === "PUT" || (translation && request.method !== "GET");
  if (writes && token.scope !== "write") fail(403, "쓰기 권한이 필요한 요청입니다.");

  const params = url.searchParams;
  if (action === "search") {
    if ([...params.keys()].some((key) => !["id", "view"].includes(key))
        || params.getAll("id").length !== 1 || params.getAll("view").length > 1) {
      fail(400, "id 하나와 선택 항목 view를 지정하세요.");
    }
    const id = validate(schemas.ProductId, params.get("id"));
    const mode = validate(view, params.get("view") ?? "full");
    return json(response, 200, await lookup([id], sites, mode));
  }
  if (params.size) fail(400, "이 경로는 쿼리 매개변수를 받지 않습니다.");
  if (shippingAction) {
    let result;
    if (action === "setShippingAutoSend") {
      const input = validate(schemas.ShippingAutoSend, await jsonBody(request));
      result = await shipping.setAutoSend(input);
    } else {
      requireEmptyBody(request);
      const disconnected = new AbortController();
      response.once("close", () => disconnected.abort());
      result = await shipping.collectAndSend({ signal: disconnected.signal });
    }
    if (response.destroyed) return;
    return json(response, 200, { data: result });
  }
  if (autoSignup) {
    let state;
    if (action === "startAutoSignup") {
      const input = hasBody(request) ? validate(schemas.AutoSignupStart, await jsonBody(request)) : {};
      state = await startAutoSignup(input);
    } else {
      requireEmptyBody(request);
      state = await stopAutoSignup();
    }
    if (response.destroyed) return;
    return json(response, 200, { data: state });
  }
  if (translation) return handleTranslationRules(request, response, target, translationRules);
  if (action === "batch") {
    const body = validate(schemas.Lookup, await jsonBody(request));
    return json(response, 200, await lookup(body.ids, site ? [site] : sites, body.view || "full"));
  }
  if (action === "collect") {
    const fields = validateCollection(site, await jsonBody(request));
    const disconnected = new AbortController();
    response.once("close", () => disconnected.abort());
    const product = await collectProduct({ site, ...fields, kind: target.kind, signal: disconnected.signal });
    return json(response, 200, { data: present(product, target.kind === "stock" ? "inventory" : "full") });
  }

  const id = parseId(target.segment);
  if (request.method === "GET") {
    const [product] = await lookupArchiveProducts([{ site, id }]);
    if (!product) fail(404, "해당 사이트에 상품이 없습니다.");
    return json(response, 200, { data: present(product, action) });
  }
  if (action === "inventory") {
    const changes = validate(schemas.InventoryUpdate, await jsonBody(request));
    return json(response, 200, { data: present(await updateArchiveInventory(site, id, changes), "inventory") });
  }
  const fields = validate(schemas.ProductCreate, await jsonBody(request));
  const product = await createArchiveProduct(site, id, fields);
  response.setHeader("Location", `/api/v1/${site}/products/${encodeURIComponent(id)}`);
  return json(response, 201, { data: present(product, "full") });
}

function handleError(error, response) {
  if (response.headersSent || response.destroyed) return;
  const status = Object.hasOwn(errorCodes, error.statusCode) ? error.statusCode : 500;
  if (status === 500) console.error("[Archive API]", error);
  json(response, status, {
    error: {
      code: error.apiCode || errorCodes[status] || "INTERNAL_ERROR",
      message: status === 500 ? "요청을 처리할 수 없습니다. 서버 로그를 확인하세요." : error.message,
      ...(error.lastStage && { stage: error.lastStage }),
    },
  });
}

module.exports = { handleProducts, handleError };
