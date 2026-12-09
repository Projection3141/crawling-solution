const assert = require("node:assert/strict");
const { AsyncLocalStorage } = require("node:async_hooks");
const { test } = require("node:test");
const { configureCheonyuRequestLimits, createCheonyuRequestLimiter, gotoCheonyuWithRetry,
  runCheonyuListRequest } = require("../src/malls/cheonyu/request-limiter");

function fixture(t) {
  const start = Date.parse("2026-12-09T00:00:00Z");
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: start });
  const clock = { now: () => Date.now() - start, wallNow: () => Date.now() };
  const limiter = createCheonyuRequestLimiter(undefined, clock);
  const flush = () => new Promise(resolve => setImmediate(resolve));
  return { limiter, clock, flush, tick: ms => t.mock.timers.tick(ms) };
}

const limited = retryAfter => ({ status: () => 429, headers: () => ({ "retry-after": retryAfter }) });

test("list requests use one FIFO, enforcing both start spacing and the in-flight limit", async t => {
  const { limiter, clock, flush, tick } = fixture(t);
  const contexts = new AsyncLocalStorage();
  const starts = [];
  const enqueue = name => {
    const hold = Promise.withResolvers();
    const done = contexts.run(name, () => limiter.runListRequest(() => {
      starts.push([name, contexts.getStore(), clock.now()]);
      return hold.promise;
    }));
    return { ...hold, done };
  };
  const a = enqueue("a"), b = enqueue("b"), c = enqueue("c"), d = enqueue("d");
  assert.deepEqual(starts, [["a", "a", 0]]);
  tick(1999);
  assert.equal(starts.length, 1);
  tick(1);
  assert.deepEqual(starts.at(-1), ["b", "b", 2000]);
  tick(4000);
  assert.equal(starts.length, 2);

  const expectedError = new Error("navigation failed");
  const failure = assert.rejects(a.done, error => error === expectedError);
  a.reject(expectedError);
  await failure;
  assert.deepEqual(starts.at(-1), ["c", "c", 6000]);
  b.resolve();
  await flush();
  tick(1999);
  assert.equal(starts.length, 3);
  tick(1);
  assert.deepEqual(starts.at(-1), ["d", "d", 8000]);
  c.resolve();
  d.resolve();
  await Promise.all([b.done, c.done, d.done]);
});

test("cancellation removes a queued request and current settings apply to the remaining queue", async t => {
  const { limiter, clock, tick } = fixture(t);
  const first = Promise.withResolvers();
  const active = limiter.runListRequest(() => first.promise);
  const controller = new AbortController();
  const canceled = assert.rejects(limiter.runListRequest(() => assert.fail("canceled request started"), controller.signal),
    { name: "AbortError" });
  const next = limiter.runListRequest(() => clock.now());
  controller.abort();
  await canceled;
  limiter.configure({ maxConcurrent: 2, minStartIntervalMs: 250 });
  tick(250);
  assert.equal(await next, 250);
  first.resolve();
  await active;
});

test("an HTTP 429 response delays both queued listings and other requests using the longest Retry-After", async t => {
  const { limiter, clock, flush, tick } = fixture(t);
  const starts = [];
  const first = Promise.withResolvers();
  const active = limiter.runListRequest(() => first.promise);
  const list = limiter.runListRequest(() => starts.push(["list", clock.now()]));
  const response = limited("5");
  first.resolve(response);
  await active;
  const other = limiter.runRequest(() => starts.push(["other", clock.now()]));
  tick(1000);
  limiter.observeRateLimit(limited(new Date(clock.wallNow() + 6000).toUTCString()));
  tick(3000);
  assert.deepEqual(starts, []);
  limiter.observeRateLimit(response);
  limiter.observeRateLimit(limited("1"));
  tick(1000);
  await flush();
  tick(1999);
  assert.deepEqual(starts, []);
  tick(1);
  await Promise.all([list, other]);
  assert.deepEqual(starts.sort(), [["list", 7000], ["other", 7000]]);
});

test("a missing or invalid Retry-After uses the shared fallback and cooldown waits can be canceled", async t => {
  const { limiter, clock, tick } = fixture(t);
  limiter.observeRateLimit(limited("1.5"));
  const controller = new AbortController();
  const canceled = assert.rejects(limiter.runRequest(() => assert.fail("canceled request started"), controller.signal),
    { name: "AbortError" });
  let startedAt;
  const list = limiter.runListRequest(() => { startedAt = clock.now(); });
  controller.abort();
  await canceled;
  tick(59999);
  assert.equal(startedAt, undefined);
  tick(1);
  await list;
  assert.equal(startedAt, 60000);
});

test("a retry queues again behind a list read from a different collection", async t => {
  configureCheonyuRequestLimits({ maxConcurrent: 1, minStartIntervalMs: 250 });
  t.after(() => configureCheonyuRequestLimits());
  const starts = [];
  const first = Promise.withResolvers();
  const page = {
    goto() {
      starts.push("navigation");
      return starts.length === 1 ? first.promise : { ok: () => true, status: () => 200 };
    },
  };
  const navigation = gotoCheonyuWithRetry(page, "https://www.cheonyu.com/product/list.html?page=2", {
    listRequest: true, maxAttempts: 2, baseDelayMs: 1, maxDelayMs: 1, jitterRatio: 0,
  });
  const otherCollection = runCheonyuListRequest(() => { starts.push("other collection"); });
  first.resolve({ ok: () => false, status: () => 500 });
  await Promise.all([navigation, otherCollection]);
  assert.deepEqual(starts, ["navigation", "other collection", "navigation"]);
});
