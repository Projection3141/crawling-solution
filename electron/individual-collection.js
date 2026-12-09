const { canUseAccountForMall, normalizeProxyCredentials, resolveRunConfig } = require("../src/config");
const { lookupArchiveProducts } = require("../src/utils/product-archive");
const { createCollectionProxy, ensureDataImpulseTaskProxy, isDataImpulseTaskProxy } = require("../src/utils/collection-proxy");
const { collectionError } = require("../src/archive-api/collect-products");

const sites = ["cheonyu", "ccdome"];
let selectedSession;

function individualError(code) {
    if (code === "APP_INVALID_PRODUCT_REQUEST") {
        return Object.assign(new Error("사이트, 숫자 상품번호와 조회 유형을 확인하세요."), { statusCode: 400, code });
    }
    const error = collectionError(code);
    error.code = error.apiCode;
    return error;
}

function publicIndividualError(error) {
    if (error?.statusCode === 404) return individualError("APP_PRODUCT_NOT_FOUND");
    if (error?.statusCode === 422) return individualError("APP_COLLECTION_UNSUPPORTED");
    return individualError(error?.apiCode || error?.code);
}

function individualAccountRegistry(snapshot) {
    if (!Array.isArray(snapshot)) return [];
    return snapshot.filter(account =>
        typeof account?.localCredentialId === "string" && account.localCredentialId.trim() &&
        typeof account.accountId === "string" && account.accountId.trim() &&
        typeof account.accountPw === "string" && account.accountPw &&
        ["", ...sites].includes(account.accountMall ?? "")
    ).map(({ localCredentialId, accountId, accountPw, accountName, accountMall }) => ({
        localCredentialId, accountId, accountPw, accountName: typeof accountName === "string" ? accountName : "",
        accountMall: accountMall || "",
    }));
}

function matchIndividualRequest({ site, id, kind, account, proxy }, registry, getProxyProfiles) {
    if (!sites.includes(site)) throw individualError("APP_INVALID_PRODUCT_REQUEST");
    let registered;
    if (site === "cheonyu") {
        // The app appends each new registration to the stored account list.
        registered = registry?.findLast(item => canUseAccountForMall(item.accountMall, site));
        if (!registered) throw individualError("APP_ACCOUNT_REQUIRED");
    } else {
        if (!account?.id || !account.password || !registry) throw individualError("APP_ACCOUNT_REQUIRED");
        registered = registry.find(item => canUseAccountForMall(item.accountMall, site) &&
            item.accountId === account.id && item.accountPw === account.password);
        if (!registered) throw individualError("APP_ACCOUNT_MISMATCH");
    }
    if (site === "cheonyu" && !proxy) throw individualError("APP_PROXY_REQUIRED");
    const input = { ...registered, mall: site, productId: id, collectKind: kind, showBrowser: true, blockImages: true };
    if (!proxy) return { input };

    let requested;
    try {
        requested = normalizeProxyCredentials(proxy, "요청 프록시");
    } catch {
        throw individualError("APP_PROXY_MISMATCH");
    }
    let profiles;
    try {
        profiles = getProxyProfiles();
    } catch {
        throw individualError("APP_CREDENTIALS_UNAVAILABLE");
    }
    const profile = profiles.find(item => item.server === requested.server &&
        (item.username || "") === (requested.username || "") && (item.password || "") === (requested.password || ""));
    if (!profile) throw individualError("APP_PROXY_MISMATCH");
    input.proxyProfileId = profile.id;
    return { input, profile };
}

function prepareIndividual(input, resolveProxy, outputRoot) {
    const { mall, productId, collectKind } = input;
    if (!sites.includes(mall) || typeof productId !== "string" || !/^[1-9]\d{0,127}$/.test(productId) ||
        !["stock", "info"].includes(collectKind)) throw individualError("APP_INVALID_PRODUCT_REQUEST");
    if (typeof input.localCredentialId !== "string" || !input.localCredentialId.trim() ||
        typeof input.accountId !== "string" || !input.accountId.trim() || typeof input.accountPw !== "string" || !input.accountPw) {
        throw individualError("APP_ACCOUNT_REQUIRED");
    }
    if (mall === "cheonyu" && (typeof input.proxyProfileId !== "string" || !input.proxyProfileId.trim())) {
        throw individualError("APP_PROXY_REQUIRED");
    }
    try {
        const useProxy = mall === "cheonyu" || (input.source === "api" && input.proxyProfileId);
        const proxy = useProxy ? resolveProxy(input.proxyProfileId) : {};
        const config = resolveRunConfig({
            ...input, ...proxy, collectionKind: "", collectionMode: collectKind === "stock" ? "general" : "detail",
            detailTargetMode: "all", pageStart: 1, pageEnd: 1, outDir: outputRoot,
        }, {}, outputRoot);
        if (mall === "ccdome" && useProxy) {
            config.proxy = normalizeProxyCredentials({ server: proxy.cheonyuProxyServer,
                username: proxy.cheonyuProxyUsername, password: proxy.cheonyuProxyPassword }, "등록 프록시");
            config.proxySource = "profile";
            config.proxyProfileId = proxy.cheonyuProxyProfileId;
            config.proxyProfileName = proxy.cheonyuProxyProfileName;
        }
        config.proxy = ensureDataImpulseTaskProxy(config.proxy, config.proxyProvider);
        if (isDataImpulseTaskProxy(config.proxy)) config.proxyProvider = "dataimpulse";
        if (mall === "cheonyu" && config.proxyProvider === "decodo") {
            // Preserve the existing Decodo profile session behavior.
            const base = config.proxy;
            if (!selectedSession || selectedSession.id !== input.proxyProfileId ||
                selectedSession.base.server !== base.server || selectedSession.base.username !== base.username ||
                selectedSession.base.password !== base.password) {
                selectedSession = { id: input.proxyProfileId, base, proxy: createCollectionProxy(base, true, config.proxyProvider) };
            }
            config.proxy = selectedSession.proxy;
        }
        return config;
    } catch {
        throw individualError("APP_CREDENTIALS_UNAVAILABLE");
    }
}

async function collectIndividual(run, config, { signal, onProgress }) {
    const { productId: id, collectKind: kind } = run.safeInput;
    onProgress({ stage: "archive", message: "아카이브에서 요청한 상품을 확인하고 있습니다." });
    const [existing] = await lookupArchiveProducts([{ site: config.mall, id }]);
    signal.throwIfAborted();
    if (!existing) throw individualError("APP_PRODUCT_NOT_FOUND");
    const collect = config.mall === "cheonyu"
        ? require("../src/archive-api/collect-cheonyu").collectCheonyuProduct
        : require("../src/archive-api/collect-ccdome").collectCcdomeProduct;
    return collect({ id, kind, config, archivedProduct: existing, signal, onProgress });
}

module.exports = { individualAccountRegistry, matchIndividualRequest, prepareIndividual, collectIndividual, individualError, publicIndividualError };
