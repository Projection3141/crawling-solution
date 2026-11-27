const { createAbortError, throwIfAborted } = require("../../utils/common");

const LOGIN_TIMEOUT_MS = 60_000;

/** Bound the whole login attempt, including retries and Playwright action waits. */
async function withLoginDeadline(page, signal, operation, timeoutMs = LOGIN_TIMEOUT_MS) {
  throwIfAborted(signal);
  const interrupted = new AbortController();
  let timer;
  let onAbort;
  const interruption = new Promise((_, reject) => {
    const stop = error => {
      // Reject first so an AbortError from the interrupted action cannot hide the deadline.
      reject(error);
      interrupted.abort(error);
      // AbortSignal alone does not cancel an in-flight Playwright fill/click/navigation.
      void Promise.resolve().then(() => page.close({ runBeforeUnload: false })).catch(() => {});
    };
    onAbort = () => stop(createAbortError());
    signal?.addEventListener("abort", onAbort, { once: true });
    timer = setTimeout(() => stop(Object.assign(
      new Error("천유 로그인 시작 후 60초 안에 로그인 성공을 확인하지 못했습니다."),
      { code: "SITE_LOGIN_TIMEOUT", stage: "login", details: { timeoutMs } },
    )), timeoutMs);
  });
  const attempt = Promise.resolve().then(() => {
    throwIfAborted(interrupted.signal);
    return operation(interrupted.signal);
  });
  try {
    return await Promise.race([attempt, interruption]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    // Promise.race observes later rejections while the closed page and local signal
    // prevent the abandoned action from navigating or submitting in the background.
  }
}

module.exports = { LOGIN_TIMEOUT_MS, withLoginDeadline };
