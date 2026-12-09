const { canUseAccountForMall } = require("../src/config");
const { createCollectionProxy, inferProxyProvider } = require("../src/utils/collection-proxy");
const { classifyCollectionFailure } = require("../src/utils/collection-failure");
const { isAbortError, sleepWithSignal } = require("../src/utils/site-safety");

/** Snapshot registered accounts for this run, deduplicating by actual login ID. */
function getRetryAccounts(config, input = []) {
    const accounts = new Map();
    const sources = [config, ...(Array.isArray(input) ? input : [])];
    for (const source of sources) {
        if (!source || (source.mall && source.mall !== config.mall)) continue;
        if (!canUseAccountForMall(source.accountMall, config.mall)) continue;
        const accountId = String(source.accountId || "").trim();
        const accountPw = String(source.accountPw || "");
        if (!accountId || !accountPw || accounts.has(accountId)) continue;
        accounts.set(accountId, {
            accountId, accountPw,
            accountMall: source.accountMall ?? "",
            accountName: String(source.accountName || "등록 계정"),
            localCredentialId: String(source.localCredentialId || ""),
        });
    }
    return [...accounts.values()];
}

/** Keep the task's DataImpulse assignment when replacing an account. */
function createRetryConfig(config, account) {
    const renew = proxy => {
        const provider = inferProxyProvider(proxy?.server);
        return provider === "decodo" ? createCollectionProxy(proxy, !config.anonymousCollection, provider) : proxy;
    };
    return {
        ...config,
        ...account,
        newProductOptionAccount: config.collectionKind === "newProducts"
            ? true : config.newProductOptionAccount,
        proxy: renew(config.proxy),
        proxyRotation: config.proxyRotation?.map(profile => ({ ...profile, proxy: renew(profile.proxy) })),
    };
}

/** Each account gets at most one attempt per run. Acquisition must synchronously reserve its locks. */
async function runWithAccountRetry({ config, accounts, signal, runAttempt, acquire, release,
    onFailure = () => {}, onRetry = () => {}, onWaiting = () => {},
    wait = sleepWithSignal, retryDelayMs = 3000, pollMs = 1000 }) {
    const attempted = new Set([String(config.accountId || "").trim()]);
    let current = config;
    let attempt = 1;
    try {
        while (true) {
            signal?.throwIfAborted();
            try {
                return await runAttempt(current, attempt);
            } catch (error) {
                const failure = classifyCollectionFailure(error);
                if (failure.kind !== "cart-state" && (signal?.aborted || isAbortError(error))) throw error;
                onFailure({ error, config: current, attempt });
                // A login deadline may pass without a response. A refusal or unsafe cart must stop the run.
                if (failure.stopAutoRepeat && failure.kind !== "site-login-timeout") throw error;
                // runAttempt has closed its browser before releasing the account/cart lease.
                release();
                const remaining = accounts.filter(account => !attempted.has(account.accountId));
                if (!remaining.length) {
                    throw Object.assign(new Error(
                        "재시도할 다른 계정이 없습니다. 모든 계정의 시도를 마쳤으며 저장한 결과는 유지됩니다.",
                        { cause: error },
                    ), { code: "ACCOUNT_RETRY_EXHAUSTED" });
                }
                let next;
                let waiting = false;
                while (!next) {
                    signal?.throwIfAborted();
                    for (const account of remaining) {
                        next = acquire(account);
                        if (next) {
                            attempted.add(account.accountId);
                            break;
                        }
                    }
                    if (!next) {
                        if (!waiting) onWaiting({ attempt, error });
                        waiting = true;
                        await wait(pollMs, signal);
                    }
                }
                current = next;
                attempt++;
                onRetry({ config: current, attempt, error });
                await wait(retryDelayMs, signal);
            }
        }
    } finally {
        release();
    }
}

module.exports = { getRetryAccounts, createRetryConfig, runWithAccountRetry };
