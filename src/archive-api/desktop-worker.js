const http = require("node:http");
const fs = require("node:fs/promises");
const { randomBytes, timingSafeEqual } = require("node:crypto");
const { createArchiveLock } = require("../utils/archive-lock");
const { localRequest } = require("./admin");
const { schemas, validate, validateCollection, validateTranslationRule } = require("./validation");
const { openJob, requestKey } = require("./worker-credentials");
const { host, pagePort } = require("./pages");
const { archiveIdentity, autoSignupError, autoSignupTimeoutMs, autoSignupStartWorkerPath, autoSignupStopWorkerPath,
  collectionError, defaultStateDirectory, requestLocalJson, shippingAutoSendTimeoutMs, shippingAutoSendWorkerPath,
  shippingCollectTimeoutMs, shippingCollectWorkerPath, shippingError, translationTimeoutMs,
  translationWorkerError, workerFile } = require("./collect-products");

function publicFailure(error) {
  const defaults = { 404: "APP_PRODUCT_NOT_FOUND", 409: "APP_COLLECTION_BUSY", 422: "APP_COLLECTION_UNSUPPORTED" };
  const known = collectionError(error?.apiCode || error?.code);
  if (known.apiCode !== "APP_COLLECTION_FAILED") return known;
  return collectionError(defaults[error?.statusCode]);
}

function reply(response, statusCode, data) {
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(statusCode, { "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(data));
}

async function readJob(request, secret, validateJob) {
  if (request.headers["content-type"] !== "application/octet-stream") return null;
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > 64 * 1024) { request.resume(); return null; }
    chunks.push(chunk);
  }
  try {
    return validateJob(openJob(secret, Buffer.concat(chunks)));
  } catch { /* Invalid input has no side effects. */ }
  return null;
}

function validateCollectionJob({ site, kind, ...fields }) {
  if (!["cheonyu", "ccdome"].includes(site) || !["info", "stock"].includes(kind)) return null;
  return { site, kind, ...validateCollection(site, fields) };
}

function isEmptyJob(value) {
  return value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0;
}

async function handleTranslation(request, response, { secret, stopped, addTranslationRule }) {
  if (!addTranslationRule) {
    const error = translationWorkerError("APP_TRANSLATION_UNAVAILABLE");
    return reply(response, error.statusCode, { error: { code: error.apiCode } });
  }
  const disconnected = new AbortController();
  response.once("close", () => disconnected.abort());
  const timeout = AbortSignal.timeout(translationTimeoutMs);
  const signal = AbortSignal.any([stopped, disconnected.signal, timeout]);
  try {
    const input = await readJob(request, secret, validateTranslationRule);
    if (!input) return reply(response, 400, {});
    signal.throwIfAborted();
    const { rule, retranslation, reapplied } = await addTranslationRule(input, { signal });
    signal.throwIfAborted();
    const { id, createdAt, sourceText, targetLanguage, instruction } = rule;
    const { matched, updated, unchanged, failed, skipped, error } = retranslation;
    reply(response, 200, { translation: {
      rule: { id, createdAt, sourceText, targetLanguage, instruction },
      retranslation: { matched, updated, unchanged, failed, skipped, ...(error && { error }) },
      reapplied,
    } });
  } catch (error) {
    const safe = translationWorkerError(timeout.aborted ? "APP_TRANSLATION_TIMEOUT" : error?.apiCode);
    reply(response, safe.statusCode, { error: { code: safe.apiCode } });
  }
}

async function handleAutoSignup(request, response, { secret, stopped, startAutoSignup, stopAutoSignup }) {
  const starting = request.url === autoSignupStartWorkerPath;
  const signal = AbortSignal.any([stopped, AbortSignal.timeout(autoSignupTimeoutMs)]);
  try {
    const job = await readJob(request, secret, starting
      ? value => validate(schemas.AutoSignupStart, value)
      : isEmptyJob);
    if (!job) return reply(response, 400, {});
    signal.throwIfAborted();
    if (starting) {
      const result = await startAutoSignup?.(job, { signal });
      if (result?.enabled !== true) throw autoSignupError(true, result?.code);
    } else {
      if (!stopAutoSignup) throw autoSignupError(false);
      await stopAutoSignup({ signal });
    }
    signal.throwIfAborted();
    reply(response, 200, { enabled: starting });
  } catch (error) {
    const safe = autoSignupError(starting, error?.apiCode);
    reply(response, safe.statusCode, { error: { code: safe.apiCode } });
  }
}

async function handleShipping(request, response, { secret, stopped, shipping }) {
  const setting = request.url === shippingAutoSendWorkerPath;
  const operation = setting ? shipping?.setAutoSend : shipping?.collectAndSend;
  const disconnected = new AbortController();
  response.once("close", () => disconnected.abort());
  const timeout = AbortSignal.timeout(setting ? shippingAutoSendTimeoutMs : shippingCollectTimeoutMs);
  const signal = AbortSignal.any([stopped, disconnected.signal, timeout]);
  try {
    if (!operation) throw shippingError("APP_SHIPPING_UNAVAILABLE");
    const job = await readJob(request, secret, setting ? value => validate(schemas.ShippingAutoSend, value) : isEmptyJob);
    if (!job) return reply(response, 400, {});
    signal.throwIfAborted();
    const result = setting ? await operation(job.enabled) : await operation({ signal });
    signal.throwIfAborted();
    reply(response, 200, { shipping: setting ? { enabled: result?.enabled } : { count: result?.count } });
  } catch (error) {
    const fallback = setting ? "APP_SHIPPING_UNAVAILABLE" : "APP_SHIPPING_COLLECTION_FAILED";
    const code = !setting && timeout.aborted ? "APP_SHIPPING_TIMEOUT" : error?.apiCode || error?.code;
    const safe = shippingError(code, fallback);
    reply(response, safe.statusCode, { error: { code: safe.apiCode } });
  }
}

async function getArchiveApiStatus({ adminPort = pagePort("tokens"), workerId } = {}) {
  try {
    const { status, data: result } = await requestLocalJson(adminPort, "/admin/desktop/status", {
      signal: AbortSignal.timeout(2400),
    });
    if (status !== 200 || result.service !== "mall-archive-api") throw new Error("Archive API unavailable");
    return { serverReady: true, workerConnected: Boolean(result.workerId && (!workerId || result.workerId === workerId)) };
  } catch {
    return { serverReady: false, workerConnected: false };
  }
}

async function startDesktopWorker({ collectProduct, addTranslationRule, startAutoSignup, stopAutoSignup, shipping,
  stateDirectory = defaultStateDirectory(), adminPort } = {}) {
  if (typeof collectProduct !== "function") throw new TypeError("Electron 상품 수집 함수가 필요합니다.");
  if (addTranslationRule !== undefined && typeof addTranslationRule !== "function") {
    throw new TypeError("Electron 번역 규칙 등록 함수는 함수여야 합니다.");
  }
  if (startAutoSignup !== undefined && typeof startAutoSignup !== "function") {
    throw new TypeError("Electron 자동생성 시작 함수는 함수여야 합니다.");
  }
  if (stopAutoSignup !== undefined && typeof stopAutoSignup !== "function") {
    throw new TypeError("Electron 자동생성 중지 함수는 함수여야 합니다.");
  }
  const id = randomBytes(16).toString("hex");
  const secret = randomBytes(32).toString("hex");
  const credential = Buffer.from("Bearer " + requestKey(secret));
  const stopped = new AbortController();
  const activeSites = new Set();
  const server = http.createServer({ headersTimeout: 5000, requestTimeout: 10000 }, async (request, response) => {
    const received = Buffer.from(request.headers.authorization || "");
    if (!localRequest(request) || received.length !== credential.length || !timingSafeEqual(received, credential)) {
      return reply(response, 403, {});
    }
    response.setHeader("X-Mall-Worker-Id", id);
    if (request.url === "/ready" && request.method === "GET") return reply(response, 200, { ready: true });
    if (request.url === "/translation-rules" && request.method === "POST") {
      return handleTranslation(request, response, { secret, stopped: stopped.signal, addTranslationRule });
    }
    if ((request.url === autoSignupStartWorkerPath || request.url === autoSignupStopWorkerPath) && request.method === "POST") {
      return handleAutoSignup(request, response, { secret, stopped: stopped.signal, startAutoSignup, stopAutoSignup });
    }
    if ((request.url === shippingAutoSendWorkerPath || request.url === shippingCollectWorkerPath) && request.method === "POST") {
      return handleShipping(request, response, { secret, stopped: stopped.signal, shipping });
    }
    if (request.url !== "/collect" || request.method !== "POST") return reply(response, 404, {});
    let activeSite;
    const disconnected = new AbortController();
    response.once("close", () => disconnected.abort());
    const signal = AbortSignal.any([stopped.signal, disconnected.signal]);
    try {
      const job = await readJob(request, secret, validateCollectionJob);
      if (!job) return reply(response, 400, {});
      signal.throwIfAborted();
      if (activeSites.has(job.site)) throw collectionError("APP_COLLECTION_BUSY");
      activeSite = job.site;
      activeSites.add(activeSite);
      const product = await collectProduct({ ...job, signal });
      signal.throwIfAborted();
      if (product?.id !== job.id || product.sourceMall !== job.site || !Array.isArray(product.options)) {
        throw collectionError("APP_COLLECTION_FAILED");
      }
      reply(response, 200, { product });
    } catch (error) {
      const safe = publicFailure(error);
      reply(response, safe.statusCode, { error: { code: safe.apiCode, stage: error.lastStage } });
    } finally {
      if (activeSite) activeSites.delete(activeSite);
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, () => { server.removeListener("error", reject); resolve(); });
  });
  const file = workerFile(stateDirectory);
  const temporary = file + "." + id + ".tmp";
  const lock = createArchiveLock(stateDirectory);
  try {
    await fs.mkdir(stateDirectory, { recursive: true, mode: 0o700 });
    await lock(async () => {
      await fs.writeFile(temporary, JSON.stringify({ protocol: 2, port: server.address().port, id, secret, archiveId: archiveIdentity() }),
        { mode: 0o600, flag: "wx" });
      try { await fs.rename(temporary, file); } finally { await fs.rm(temporary, { force: true }); }
    });
  } catch (error) {
    server.close();
    throw error;
  }
  let closing;
  async function stop() {
    stopped.abort();
    const closed = new Promise(resolve => server.close(resolve));
    server.closeAllConnections();
    await closed;
    await lock(async () => {
      try {
        if (JSON.parse(await fs.readFile(file, "utf8")).id === id) await fs.unlink(file);
      } catch (error) { if (error.code !== "ENOENT") throw error; }
    });
  }
  return {
    getStatus: () => getArchiveApiStatus({ adminPort, workerId: id }),
    close() { return closing ??= stop(); },
  };
}

module.exports = { getArchiveApiStatus, startDesktopWorker };
