const { createCollectionProxy, monitorCollectionSession, ensureDataImpulseTaskProxy, isDataImpulseTaskProxy } = require("../../utils/collection-proxy");
const { requireProxy } = require("../../utils/required-proxy");
const {
  classifyCollectionFailure,
  isRecoverableStickySessionError,
  isTerminalStickyConnectionError,
  needsStickyTunnelConfirmation,
} = require("../../utils/collection-failure");
const { checkStickyTunnelBeforeRecovery } = require("../../utils/proxy-tunnel-probe");
const { installLightweightNetworkPolicy } = require("../../utils/browser");
const { isRetryableSiteError, replacePage, sleepWithSignal } = require("../../utils/site-safety");
const { gotoCheonyuWithRetry, installCheonyuHttpBlockGuard } = require("./request-limiter");
const { registerDiagnosticContext, recordDiagnostic } = require("../../utils/collection-diagnostics");
const { throwIfAborted } = require("../../utils/common");
const { loginCheonyu, parseLoginState } = require("./site");
const { recordLoginDialog } = require("./login-diagnostics");

const RECONNECT_DELAYS_MS = [1000, 3000, 6000];

function requireLifecycleLogin(html, message) {
  if (!parseLoginState(html).loggedIn) {
    throw Object.assign(new Error(message), { code: "CHEONYU_LOGIN_REQUIRED" });
  }
}

function createLifecycleConnection(browser, config, {
  signal, label, onProgress, probeTunnel, loggedIn = config.collectionKind !== "newProducts", onLoginTimeout,
  monitorSticky = true, reconnectDelays = RECONNECT_DELAYS_MS, startAtHome = false,
}) {
  requireProxy(config.proxy, "천유 수집");
  const blocked = new AbortController();
  const taskSignal = signal ? AbortSignal.any([signal, blocked.signal]) : blocked.signal;
  let active;
  let proxy = ensureDataImpulseTaskProxy(config.proxy, config.proxyProvider);
  const fixedProxy = isDataImpulseTaskProxy(proxy);
  if (fixedProxy) config = { ...config, proxy, proxyProvider: "dataimpulse" };
  const shouldMonitor = !fixedProxy && loggedIn && monitorSticky;

  async function close() {
    const connection = active;
    active = undefined;
    if (!connection) return;
    connection.monitor?.stop();
    connection.guard?.dispose();
    await connection.context.close().catch(() => {});
  }

  async function connect() {
    requireProxy(proxy, "천유 수집");
    const context = await browser.newContext({ viewport: config.viewport, userAgent: config.userAgent, proxy });
    const interrupted = new AbortController();
    const connection = { context, interrupted, signal: AbortSignal.any([taskSignal, interrupted.signal]) };
    active = connection;
    registerDiagnosticContext(context, {
      proxyProfileId: config.proxyProfileId,
      proxyProfileName: config.proxyProfileName,
      server: proxy?.server,
    });
    connection.guard = installCheonyuHttpBlockGuard(context, {
      hostname: new URL(config.baseUrl).hostname,
      label: "천유",
      statusCodes: [403, 407, 429],
      onBlocked: error => {
        blocked.abort(error);
        void context.close().catch(() => {});
      },
    });
    const policy = await installLightweightNetworkPolicy(context, config);
    const configurePage = async page => {
      await policy.configurePage(page);
      page.on("dialog", dialog => {
        recordLoginDialog(page, dialog);
        void dialog.dismiss().catch(() => {});
      });
    };
    connection.openTab = async () => {
      throwIfAborted(connection.signal);
      const page = await context.newPage();
      await configurePage(page);
      return page;
    };
    const page = await connection.openTab();
    connection.page = page;
    connection.replaceTab = async () => {
      await connection.monitor?.check();
      connection.page = await replacePage(connection.page, { signal: connection.signal, setupPage: configurePage });
      return connection.page;
    };
    await context.addCookies([{ name: "is_korean_mode", value: "Y", url: config.baseUrl }]);
    if (shouldMonitor) {
      connection.monitor = await monitorCollectionSession(context, error => {
        interrupted.abort(error);
        void context.close().catch(() => {});
      }, config.proxyProvider, { allowIpChanges: true });
    }
    if (!loggedIn) return;
    onProgress({ stage: "login", message: `${label} · 로그인하고 있습니다.` });
    if (startAtHome) {
      await gotoCheonyuWithRetry(page, new URL("/", config.baseUrl).toString(), {
        signal: connection.signal, label: "천유 메인", timeoutMs: config.navigationTimeoutMs, maxAttempts: 1,
        waitUntil: "domcontentloaded",
      });
    }
    const login = await loginCheonyu(page, config, connection.signal, { verificationTarget: "home" });
    connection.home = login.html;
  }

  async function renew() {
    await close();
    throwIfAborted(taskSignal);
    if (config.proxyProvider === "decodo") proxy = createCollectionProxy(proxy, true, config.proxyProvider);
  }

  // A caller persists the result only after this returns. A cart-reading
  // operation must reconcile any rows it added before replaying an attempt.
  async function read(pageNo, operation) {
    for (let retries = 0; ; retries++) {
      try {
        throwIfAborted(taskSignal);
        if (active?.monitor?.needsRenewal() && !active.signal.aborted) {
          await renew();
          onProgress({ stage: "proxy-session", currentPage: pageNo,
            message: `${label} · 세션 만료 전에 다시 연결하고 ${pageNo}페이지를 확인합니다.` });
        }
        if (!active) await connect();
        await active.monitor?.check();
        throwIfAborted(active.signal);
        let result;
        try {
          result = await operation(active);
        } catch (error) {
          if (error?.code === "CHEONYU_LOGIN_REQUIRED") await active.monitor?.check();
          throw error;
        }
        await active.monitor?.check();
        throwIfAborted(active.signal);
        return result;
      } catch (error) {
        if (blocked.signal.aborted) throw blocked.signal.reason;
        throwIfAborted(taskSignal);
        const interrupted = active?.interrupted.signal.reason;
        if (isTerminalStickyConnectionError(interrupted)) throw interrupted;
        if (error?.code === "SITE_LOGIN_TIMEOUT" && onLoginTimeout &&
            classifyCollectionFailure(error).kind === "site-login-timeout") {
          await close();
          config = await onLoginTimeout(error);
          throwIfAborted(taskSignal);
          if (!fixedProxy) proxy = config.proxy;
          else config = { ...config, proxy };
          continue;
        }
        const loginExpired = active?.home != null && error?.code === "CHEONYU_LOGIN_REQUIRED";
        if (!loginExpired && isTerminalStickyConnectionError(error)) throw error;
        const tunnel = classifyCollectionFailure(error).kind === "proxy-connection";
        const failure = tunnel ? error : interrupted || error;
        const recoverable = loginExpired || isRecoverableStickySessionError(failure) ||
          isRetryableSiteError(failure, { signal: taskSignal, retryUnknownErrors: false });
        if (!recoverable || retries >= reconnectDelays.length) {
          throw failure;
        }
        let tunnelObservation;
        if (needsStickyTunnelConfirmation(failure)) {
          tunnelObservation = await checkStickyTunnelBeforeRecovery({
            proxy, url: config.baseUrl, signal: taskSignal, probe: probeTunnel,
          });
        }
        if (blocked.signal.aborted) throw blocked.signal.reason;
        recordDiagnostic("sticky-checkpoint-renewal", {
          pageNo, attempt: retries + 1,
          reason: failure.details?.reason || classifyCollectionFailure(failure).code,
          tunnel: tunnelObservation,
        });
        await renew();
        const connectionAction = config.proxyProvider === "decodo"
          ? "새 스티키 세션으로 다시 로그인해" : "같은 프록시 포트로 다시 연결해";
        onProgress({ stage: "proxy-session", currentPage: pageNo,
          message: `${label} · ${connectionAction} ${pageNo}페이지부터 이어갑니다 (${retries + 1}/${reconnectDelays.length}).` });
        await sleepWithSignal(reconnectDelays[retries], taskSignal);
      }
    }
  }

  return { read, close, signal: taskSignal, getBlockError: () => blocked.signal.reason };
}

module.exports = { createLifecycleConnection, requireLifecycleLogin };
