const { performance } = require("node:perf_hooks");
const { AsyncLocalStorage } = require("node:async_hooks");
const { throwIfAborted } = require("../../utils/common");
const { gotoWithSiteRetry, installHttpBlockGuard, sleepWithSignal } = require("../../utils/site-safety");
const { recordDiagnostic } = require("../../utils/collection-diagnostics");

const DEFAULT_CHEONYU_REQUEST_LIMITS = Object.freeze({ maxConcurrent: 2, minStartIntervalMs: 2000 });
const CHEONYU_REQUEST_LIMIT_BOUNDS = Object.freeze({
  maxConcurrent: Object.freeze({ min: 1, max: 5 }),
  minStartIntervalMs: Object.freeze({ min: 250, max: 30000 }),
});
const LIMIT_LABELS = { maxConcurrent: "동시 목록 조회 수", minStartIntervalMs: "조회 시작 간격(ms)" };
const DEFAULT_RETRY_AFTER_MS = 60000;
const MAX_TIMER_MS = 2 ** 31 - 1;

function validateCheonyuRequestLimits(limits) {
  return Object.fromEntries(Object.entries(CHEONYU_REQUEST_LIMIT_BOUNDS).map(([key, { min, max }]) => {
    const value = limits?.[key];
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new Error(`천유 ${LIMIT_LABELS[key]}는 ${min}~${max} 범위의 정수여야 합니다.`);
    }
    return [key, value];
  }));
}

function readEnvironmentLimits(env) {
  const keys = { maxConcurrent: "CHEONYU_LIST_CONCURRENCY", minStartIntervalMs: "CHEONYU_LIST_START_INTERVAL_MS" };
  return Object.fromEntries(Object.entries(keys).map(([key, envKey]) => {
    const value = Number(env[envKey]);
    const { min, max } = CHEONYU_REQUEST_LIMIT_BOUNDS[key];
    return [key, Number.isInteger(value) && value >= min && value <= max ? value : DEFAULT_CHEONYU_REQUEST_LIMITS[key]];
  }));
}

function retryAfterMs(value, wallTime) {
  const header = String(value ?? "").trim();
  if (/^\d+$/.test(header)) {
    const delayMs = Number(header) * 1000;
    return Number.isSafeInteger(delayMs) ? delayMs : DEFAULT_RETRY_AFTER_MS;
  }
  const deadline = /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)/i.test(header) ? Date.parse(header) : NaN;
  return Number.isFinite(deadline) ? Math.max(0, deadline - wallTime) : DEFAULT_RETRY_AFTER_MS;
}

function createCheonyuRequestLimiter(initialLimits = DEFAULT_CHEONYU_REQUEST_LIMITS, {
  now = () => performance.now(), wallNow = () => Date.now(),
} = {}) {
  let limits = validateCheonyuRequestLimits(initialLimits);
  let inFlight = 0;
  let lastStart = -Infinity;
  let pausedUntil = 0;
  let timer;
  const queue = [];
  const observedResponses = new WeakSet();

  function drain() {
    clearTimeout(timer);
    timer = undefined;
    if (!queue.length || inFlight >= limits.maxConcurrent) return;

    const startedAt = now();
    const waitMs = Math.max(pausedUntil, lastStart + limits.minStartIntervalMs) - startedAt;
    if (waitMs > 0) {
      timer = setTimeout(drain, Math.min(MAX_TIMER_MS, Math.ceil(waitMs)));
      return;
    }

    const request = queue.shift();
    request.signal?.removeEventListener("abort", request.cancel);
    lastStart = startedAt;
    inFlight++;
    void request.runInContext(run, request);
    drain();
  }

  async function run({ operation, signal, resolve, reject }) {
    try {
      throwIfAborted(signal);
      const response = await operation();
      observeRateLimit(response);
      resolve(response);
    } catch (error) {
      reject(error);
    } finally {
      inFlight--;
      drain();
    }
  }

  async function runListRequest(operation, signal) {
    throwIfAborted(signal);
    return new Promise((resolve, reject) => {
      const request = {
        operation, signal, resolve, reject,
        runInContext: AsyncLocalStorage.snapshot(),
        cancel() {
          queue.splice(queue.indexOf(request), 1);
          try { throwIfAborted(signal); } catch (error) { reject(error); }
          drain();
        },
      };
      queue.push(request);
      signal?.addEventListener("abort", request.cancel, { once: true });
      drain();
    });
  }

  function observeRateLimit(response) {
    if (response?.status?.() !== 429 || observedResponses.has(response)) return;
    observedResponses.add(response);
    const headers = response.headers?.() || {};
    const delayMs = retryAfterMs(headers["retry-after"] ?? headers["Retry-After"], wallNow());
    pausedUntil = Math.max(pausedUntil, now() + delayMs);
    recordDiagnostic("cheonyu-rate-limit", { delayMs, remainingMs: Math.ceil(pausedUntil - now()) });
    drain();
  }

  async function waitForCooldown(signal) {
    throwIfAborted(signal);
    while (pausedUntil > now()) {
      await sleepWithSignal(Math.min(MAX_TIMER_MS, Math.ceil(pausedUntil - now())), signal);
    }
  }

  async function runRequest(operation, signal) {
    while (pausedUntil > now()) await waitForCooldown(signal);
    throwIfAborted(signal);
    const response = await operation();
    observeRateLimit(response);
    return response;
  }

  return {
    configure(next = DEFAULT_CHEONYU_REQUEST_LIMITS) {
      limits = validateCheonyuRequestLimits(next);
      drain();
      return { ...limits };
    },
    getLimits: () => ({ ...limits }),
    observeRateLimit,
    runRequest,
    runListRequest,
    waitForCooldown,
  };
}

const cheonyuRequests = createCheonyuRequestLimiter(readEnvironmentLimits(process.env));

function gotoCheonyuWithRetry(page, url, { listRequest = false, ...options } = {}) {
  const runRequest = listRequest ? cheonyuRequests.runListRequest : cheonyuRequests.runRequest;
  return gotoWithSiteRetry(page, url, {
    ...options,
    runNavigation: operation => runRequest(operation, options.signal),
  });
}

function installCheonyuHttpBlockGuard(context, { onBlocked, ...options } = {}) {
  const runInContext = AsyncLocalStorage.snapshot();
  return installHttpBlockGuard(context, {
    ...options,
    onBlocked(error, response) {
      runInContext(cheonyuRequests.observeRateLimit, response);
      return onBlocked?.(error);
    },
  });
}

module.exports = {
  DEFAULT_CHEONYU_REQUEST_LIMITS,
  CHEONYU_REQUEST_LIMIT_BOUNDS,
  validateCheonyuRequestLimits,
  createCheonyuRequestLimiter,
  configureCheonyuRequestLimits: cheonyuRequests.configure,
  getCheonyuRequestLimits: cheonyuRequests.getLimits,
  observeCheonyuRateLimit: cheonyuRequests.observeRateLimit,
  runCheonyuListRequest: cheonyuRequests.runListRequest,
  waitForCheonyuCooldown: cheonyuRequests.waitForCooldown,
  runCheonyuRequest: cheonyuRequests.runRequest,
  gotoCheonyuWithRetry,
  installCheonyuHttpBlockGuard,
};
