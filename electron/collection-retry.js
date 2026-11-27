const { createCollectionProxy, inferProxyProvider } = require("../src/utils/collection-proxy");
const { isAbortError, sleepWithSignal } = require("../src/utils/site-safety");

/** Snapshot registered accounts for this run, deduplicating by actual login ID. */
function getRetryAccounts(config, input = []) {
    const accounts = new Map();
    const sources = [
        { accountId: config.accountId, accountPw: config.accountPw, accountName: config.accountName,
            localCredentialId: config.localCredentialId },
        ...(Array.isArray(input) ? input : []),
    ];
    for (const source of sources) {
        if (!source || (source.mall && source.mall !== config.mall)) continue;
        const accountId = String(source.accountId || "").trim();
        const accountPw = String(source.accountPw || "");
        if (!accountId || !accountPw || accounts.has(accountId)) continue;
        accounts.set(accountId, {
            accountId, accountPw,
            accountName: String(source.accountName || "등록 계정"),
            localCredentialId: String(source.localCredentialId || ""),
        });
    }
    return [...accounts.values()];
}

/** Keep the assigned scope and settings; only replace credentials and the provider session. */
function createRetryConfig(config, account) {
    const renew = proxy => {
        const provider = inferProxyProvider(proxy?.server);
        return ["decodo", "dataimpulse"].includes(provider)
            ? createCollectionProxy(proxy, !config.anonymousCollection, provider) : proxy;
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
                if (signal?.aborted || isAbortError(error)) throw error;
                onFailure({ error, config: current, attempt });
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
