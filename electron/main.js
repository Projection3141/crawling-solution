// electron/main.js
// 목적: Electron 앱의 창과 IPC를 관리하고 상품 수집·장바구니 처리·운송장 전송 및 설정을 연결한다.

process.env.PLAYWRIGHT_BROWSERS_PATH ||= "0";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { createHash, randomUUID } = require("node:crypto");
const {
    app,
    BrowserWindow,
    dialog,
    ipcMain,
    Menu,
    MessageChannelMain,
    net,
    protocol,
    safeStorage,
    session,
    shell,
} = require("electron");

// 상품 파일명과 아카이브 디렉터리는 모듈을 읽을 때 결정된다.
const { loadEnvironment } = require("./environment");
const environmentInfo = loadEnvironment(app);

const {
    formatMs,
    getErrorMessage,
    isAbortError,
} = require("../src/utils/common");
const { ensureDir, isFile } = require("../src/utils/files");
const { writeJsonAtomically } = require("../src/utils/detail-checkpoint");
const {
    getPublicDefaults,
    normalizeProxyCredentials,
    resolveOpenAiConfig,
    resolveOutputDir,
    resolveRunConfig,
} = require("../src/config");
const {
    runCartUpload,
} = require("../src/cart-uploader");
const { runCollection } = require("../src/crawler");
const {
    CHEONYU_REQUEST_LIMIT_BOUNDS,
    configureCheonyuRequestLimits,
    getCheonyuRequestLimits,
    validateCheonyuRequestLimits,
} = require("../src/malls/cheonyu/request-limiter");
const { startDesktopWorker, getArchiveApiStatus } = require("../src/archive-api/desktop-worker");
const { collectIndividual, individualAccountRegistry, matchIndividualRequest, prepareIndividual, individualError, publicIndividualError } = require("./individual-collection");
const { runCheonyuOptionBarcodeCollection } = require("../src/malls/cheonyu/option-barcode-collection");
const { readPopularSurplus } = require("../src/utils/popular-surplus");
const { createCollectionDiagnostics, createSanitizer } = require("../src/utils/collection-diagnostics");
const { classifyCollectionFailure } = require("../src/utils/collection-failure");
const { getRetryAccounts, createRetryConfig, runWithAccountRetry } = require("./collection-retry");
const { setResultUploadLogRoot } = require("../src/utils/result-uploader");
const {
    cleanupResultUploadLogs,
    RESULT_UPLOAD_LOG_CLEANUP_INTERVAL_MS,
} = require("../src/utils/result-upload-log-cleanup");
const { sendTestNotification } = require("../src/utils/test-notification");
const collectionUploadLogFs = require("node:fs/promises");
const {
    createWonToYenRateScheduler,
} = require("../translate/convert");
const { queueTranslationOperation, retranslateProductTexts } = require("../translate/translate");
const {
    createTranslationRule, listTranslationRules, addTranslationRule, deleteTranslationRule, withTranslationRuleLock,
} = require("../translate/rules");
const {
    createShippingScheduler,
    initializeShippingArchive,
} = require("../src/shipping-scheduler");
const { createProductUploadScheduler } = require("../src/product-upload-scheduler");
const { initializeProductArchives, retranslateArchiveProducts } = require("../src/utils/product-archive");
const { createCredentialStore } = require("./credential-store");
const { createConnectionTester } = require("./connection-test");
const { createBrowserTester } = require("./browser-test");
const { sendGmailTest } = require("./gmail-test");
const { createHtmlProductTester } = require("./html-product-test");
const { createTestAccountStore } = require("./test-account-store");
const { runTestAccountSignup } = require("./test-account-signup");
const testAccountSignupShutdown = new AbortController();
const { createBrandCollector } = require("./brand-collector");
const { createCommerceCollector } = require("./commerce-collector");
const { createOliveYoungCollector } = require("./oliveyoung-collector");
const { inferProxyProvider } = require("../src/utils/collection-proxy");
const { requireProxy } = require("../src/utils/required-proxy");
const commerceDirectory = () => path.join(app.getPath("userData"), "commerce-products");
const commerceCollector = createCommerceCollector({
    directory: commerceDirectory,
    getProxy: id => ensureCredentialStore().getProxy(id),
    onProgress: (progress) => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(CHANNELS.commerceProgress, progress);
    },
});
const oliveYoungCollector = createOliveYoungCollector({
    getProxy: id => ensureCredentialStore().getProxy(id),
    getOpenAi: id => resolveOpenAiProfile(id).config,
    getOutputDirectory: () => selectedOutputRoot,
    createRunId: () => activeOliveYoungCollection.id,
    onProgress: reportOliveYoungProgress,
});
const brandCollector = createBrandCollector({
    directory: () => path.join(app.getPath("userData"), "brand-collection"),
    getProxy: (id) => ensureCredentialStore().getProxy(id),
});
const htmlProductTester = createHtmlProductTester({
    getProxy: (id) => ensureCredentialStore().getProxy(id),
    archiveDirectory: () => process.env.PRODUCT_ARCHIVE_DIRECTORY || path.join(os.homedir(), "MallCollector", "archive"),
    diagnosticDirectory: () => path.join(app.getPath("userData"), "connection-diagnostics"),
});
const connectionTester = createConnectionTester({
    getProxy: (id) => ensureCredentialStore().getProxy(id),
    diagnosticDirectory: () => path.join(app.getPath("userData"), "connection-diagnostics"),
});
const browserTester = createBrowserTester({ getProxy: id => ensureCredentialStore().getProxy(id) });
const { createUploadApiSettingsStore } = require("./upload-api-settings-store");
const { listCollectionUploadLogs } = require("./collection-upload-logs");
const { getUploadApiUrl } = require("../src/utils/upload-api-settings");

const APP_SCHEME = "mall-collector";
const APP_ORIGIN = `${APP_SCHEME}://app`;
const APP_URL = `${APP_ORIGIN}/index.html`;
const RENDERER_DIR = path.resolve(__dirname, "..", "public");

const CHANNELS = Object.freeze({
    getDefaults: "collector:get-defaults",
    getState: "collector:get-state",
    testConnection: "collector:test-connection",
    openBrowserTest: "collector:open-browser-test",
    sendGmailTest: "collector:send-gmail-test",
    openGoogleSignup: "collector:open-google-signup",
    testProductHtml: "collector:test-product-html",
    runTestAccountSignup: "collector:run-test-account-signup",
    startAutoSignup: "collector:start-auto-signup",
    stopAutoSignup: "collector:stop-auto-signup",
    runOptionBarcodeCollection: "collector:run-option-barcode-collection",
    cancelOptionBarcodeCollection: "collector:cancel-option-barcode-collection",
    optionBarcodeProgress: "collector:option-barcode-progress",
    collectOliveYoung: "collector:collect-olive-young",
    cancelOliveYoung: "collector:cancel-olive-young",
    oliveYoungProgress: "collector:olive-young-progress",
    getBrands: "collector:get-brands",
    collectCommerce: "collector:collect-commerce",
    commerceProgress: "collector:commerce-progress",
    openCommerceDirectory: "collector:open-commerce-directory",
    refreshBrands: "collector:refresh-brands",
    collectBrands: "collector:collect-brands",
    openBrandDirectory: "collector:open-brand-directory",
    start: "collector:start",
    setIndividualAccountRegistry: "collector:set-individual-account-registry",
    startBatch: "collector:start-batch",
    cancel: "collector:cancel",
    deleteRun: "collector:delete-run",
    uploadCartItems:
        "collector:upload-cart-items",
    setShippingEnabled:
        "collector:set-shipping-enabled",
    chooseOutputDirectory: "collector:choose-output-directory",
    saveResultFile: "collector:save-result-file",
    openResultDirectory: "collector:open-result-directory",
    showResultFile: "collector:show-result-file",
    openSettingsDirectory: "collector:open-settings-directory",
    getCredentialProfiles: "collector:get-credential-profiles",
    getUploadApiSettings: "collector:get-upload-api-settings",
    saveUploadApiSettings: "collector:save-upload-api-settings",
    saveCheonyuRequestLimits: "collector:save-cheonyu-request-limits",
    sendTestNotification: "collector:send-test-notification",
    saveShippingAccount: "collector:save-shipping-account",
    deleteShippingAccount: "collector:delete-shipping-account",
    selectShippingAccount: "collector:select-shipping-account",
    getCollectionUploadLogs: "collector:get-collection-upload-logs",
    openCollectionUploadLogDirectory: "collector:open-collection-upload-log-directory",
    saveProxyProfile: "collector:save-proxy-profile",
    deleteProxyProfile: "collector:delete-proxy-profile",
    saveOpenAiProfile: "collector:save-openai-profile",
    deleteOpenAiProfile: "collector:delete-openai-profile",
    listTranslationRules: "collector:list-translation-rules",
    addTranslationRule: "collector:add-translation-rule",
    deleteTranslationRule: "collector:delete-translation-rule",
    stateChanged: "collector:state-changed",
});

const RESULT_FILE_TYPES = Object.freeze({
    inventory: {
        label: "재고 CSV",
        defaultName: "inventory.csv",
    },
    summary: {
        label: "상품 요약 CSV",
        defaultName: "summary.csv",
    },
    products: {
        label: "전체 상품 CSV",
        defaultName: "products.csv",
    },
    details: {
        label: "상세 CSV",
        defaultName: "details.csv",
    },
    imageReview: {
        label: "이미지 점검 JSON",
        defaultName: "image-review.json",
    },
    oliveYoungResult: {
        label: "상품 JSON",
        defaultName: "result.json",
    },
});

protocol.registerSchemesAsPrivileged([
    {
        scheme: APP_SCHEME,
        privileges: {
            standard: true,
            secure: true,
            supportFetchAPI: true,
            codeCache: true,
        },
    },
]);

let mainWindow = null;
let selectedOutputRoot = "";
let closePromptOpen = false;
let quitAfterRun = false;
let allowImmediateQuit = false;
let shippingScheduler = null;
let productUploadScheduler = null;
let wonToYenRateScheduler = null;
let credentialStore = null;
let registeredIndividualAccounts = null;
let desktopWorker;
let archiveWorkerPoll;
let archiveWorkerRefresh;
let archiveWorkerClosing = false;
const archiveWorkerState = { serverReady: false, workerConnected: false, message: "" };
const translationRuleShutdown = new AbortController();
let activeTranslationRuleOperation;

const { loadUploadApiSettings, saveUploadApiSettings } = createUploadApiSettingsStore({
    getUserDataDir: () => environmentInfo?.userDataDir || app.getPath("userData"),
});

const cheonyuRequestLimitsPath = path.join(environmentInfo.userDataDir, "cheonyu-request-limits.json");
let cheonyuRequestLimitsSave = Promise.resolve();

async function loadCheonyuRequestLimits() {
    try {
        const stored = await fs.promises.readFile(cheonyuRequestLimitsPath, "utf8");
        configureCheonyuRequestLimits(JSON.parse(stored));
    } catch (error) {
        if (error.code !== "ENOENT") {
            console.warn(`[CHEONYU] 저장한 목록 조회 한도를 읽지 못했습니다: ${getErrorMessage(error)}`);
        }
    }
}

function saveCheonyuRequestLimits(input) {
    const limits = validateCheonyuRequestLimits(input);
    const save = cheonyuRequestLimitsSave.then(async () => {
        await writeJsonAtomically(cheonyuRequestLimitsPath, limits);
        configureCheonyuRequestLimits(limits);
        return getCheonyuRequestLimits();
    });
    cheonyuRequestLimitsSave = save.catch(() => {});
    return save;
}

const COLLECTION_UPLOAD_LOG_DIRECTORY_NAME = "collection-upload-logs";
let collectionUploadLogRoot = "";
let collectionUploadLogCleanupTimer = null;

function getCollectionUploadLogRoot() {
    if (collectionUploadLogRoot) return collectionUploadLogRoot;

    const baseDirectory = app.isPackaged
        ? app.getPath("userData")
        : path.join(app.getPath("home"), "MallCollector");

    return path.join(
        baseDirectory,
        COLLECTION_UPLOAD_LOG_DIRECTORY_NAME,
    );
}

/**
 * 여러 수집 작업을 동시에 실행하기 위한 상태 저장소.
 *
 * activeRuns: 현재 실행 중인 작업
 * runStates: Renderer에 표시할 전체 실행 이력
 * runResults: 실행별 결과 파일 경로
 */
const activeRuns = new Map();
const runStates = new Map();
const runResults = new Map();

/**
 * 장바구니 작업 중인 계정만 수집 시작을 제한한다.
 *
 * Map을 사용해 잠금 여부뿐 아니라 화면에 표시할 계정 정보도 함께 보관한다.
 * key 형식은 계정 ID를 우선 사용하고, ID가 없을 때만 로컬 계정 식별자를 사용한다.
 */
const cartAccountLocks = new Map();
/**
 * 수집 작업에서 동일 사이트·계정 동시 실행을 제한한다.
 */
const collectionAccountLocks = new Map();

let activeCartUpload = null;
let activeOptionBarcodeCollection = null;
let activeOliveYoungCollection = null;
let latestCompletedRunId = "";

/** 결과 파일의 공개 가능 상태만 생성한다. */
function createPublicFileState(files = null) {
    return Object.fromEntries(
        Object.entries(RESULT_FILE_TYPES).map(([key, metadata]) => [
            key,
            {
                key,
                label: metadata.label,
                name: metadata.defaultName,
                available: Boolean(files?.[key] && isFile(files[key])),
            },
        ]),
    );
}

/** 객체를 IPC structured clone에 안전한 순수 데이터로 복제한다. */
function cloneForRenderer(value) {
    return JSON.parse(JSON.stringify(value));
}

/** 전체 실행 상태를 Renderer 전용 객체로 변환한다. */
function createPublicApplicationState() {
    const runs = Array.from(runStates.values()).sort(
        (a, b) => Number(b.startedAtMs || 0) - Number(a.startedAtMs || 0),
    );

    return {
        runs,
        archiveWorker: { ...archiveWorkerState },
        activeRunCount: activeRuns.size,
        latestCompletedRunId,
        outputDirectory: selectedOutputRoot,
        cart: {
            running: Boolean(activeCartUpload),
            startedAtMs: activeCartUpload?.startedAtMs || null,
            lockedAccountCount: cartAccountLocks.size,
        },
        productUpload: productUploadScheduler?.getState() || {
            enabled: true, running: false, pending: false,
            nextRetryAt: null, lastSuccessAt: null, lastError: "",
        },
        shipping: shippingScheduler ? {
            ...shippingScheduler.getState(),
            upload: productUploadScheduler?.getState("shipping"),
        } : {
            enabled: false,
            running: false,
            intervalMs: 60 * 60 * 1000,
            lastStartedAt: null,
            lastFinishedAt: null,
            lastSuccessAt: null,
            lastRecordCount: 0,
            lastError: "",
            nextRunAt: null,
        },
    };
}

/** 현재 전체 상태를 Renderer에 전송한다. */
function emitState() {
    if (!mainWindow || mainWindow.isDestroyed()) return;

    mainWindow.webContents.send(
        CHANNELS.stateChanged,
        cloneForRenderer(createPublicApplicationState()),
    );
}

/** 특정 실행 상태 일부를 갱신하고 Renderer에 전달한다. */
function updateRunState(runId, patch) {
    const current = runStates.get(runId);

    if (!current) return;

    runStates.set(runId, {
        ...current,
        ...patch,
    });

    emitState();
}

/** 특정 실행의 진행 상태를 갱신한다. */
function updateRunProgress(runId, progress) {
    const current = runStates.get(runId);

    if (!current) return;

    const elapsedMs =
        Number(progress?.elapsedMs) ||
        (current.startedAtMs ? Date.now() - current.startedAtMs : 0);

    updateRunState(runId, {
        progress: {
            ...current.progress,
            ...progress,
            elapsedMs,
            elapsedText: progress?.elapsedText || formatMs(elapsedMs),
        },
    });
}

/** 사이트와 계정으로 동시 실행 충돌 검사에 사용할 key를 만든다. */
function createAccountLockKey(site, localCredentialId, accountId) {
    const normalizedSite = String(site || "").trim().toLowerCase();
    const credentialId = String(localCredentialId || "").trim();
    const loginId = String(accountId || "").trim();

    if (!normalizedSite) return "";

    /**
     * 같은 로그인 계정을 로컬 계정 목록에 중복 저장해도 같은 계정으로 판정해야 한다.
     * 따라서 localCredentialId보다 실제 로그인 ID를 우선한다.
     */
    if (loginId) return `${normalizedSite}:login:${loginId}`;
    if (credentialId) return `${normalizedSite}:credential:${credentialId}`;

    return `${normalizedSite}:env`;
}

/** 쇼핑몰 key를 사용자에게 표시할 한글 이름으로 바꾼다. */
function getMallLabel(site) {
    return site === "cheonyu"
        ? "천유닷컴"
        : site === "ccdome"
            ? "과자생각"
            : String(site || "쇼핑몰");
}

/** 충돌 안내에 사용할 계정 이름을 만든다. */
function formatAccountLabel(site, accountName, accountId) {
    const mallLabel = getMallLabel(site);
    const name = String(accountName || "").trim();
    const loginId = String(accountId || "").trim();

    if (name && loginId) {
        return `${mallLabel} 계정 '${name}' (ID: ${loginId})`;
    }

    if (name) return `${mallLabel} 계정 '${name}'`;
    if (loginId) return `${mallLabel} 계정 (ID: ${loginId})`;

    return `${mallLabel} 계정`;
}

/** 장바구니 계정 잠금을 등록하고 안내용 계정 정보도 저장한다. */
function lockCartAccount(accountKey, site, account) {
    if (!accountKey) return;

    cartAccountLocks.set(accountKey, {
        site,
        accountName: String(account?.accountName || ""),
        accountId: String(account?.accountId || ""),
    });
}

/** 수집 계정 잠금을 등록한다. */
function lockCollectionAccount(accountKey, site, account) {
    if (!accountKey) return;

    collectionAccountLocks.set(accountKey, {
        site,
        accountName: String(account?.accountName || ""),
        accountId: String(account?.accountId || ""),
        startedAtMs: Date.now(),
    });
}

/** 같은 계정을 사용 중인 수집 작업을 찾는다. */
function findActiveRunByAccountKey(accountKey) {
    if (!accountKey) return null;
    if (activeOptionBarcodeCollection?.accountKeys.has(accountKey)) return activeOptionBarcodeCollection;

    return (
        Array.from(activeRuns.values()).find(
            (run) => run.accountKey === accountKey || run.workers?.some(worker => worker.accountKey === accountKey),
        ) || null
    );
}

/** 고정 연결·스티키 세션 단위로 잠그며 새 수집의 비로그인 회전 연결은 공유한다. */
function createProxySlotLockKey(config) {
    if (config?.mall !== "cheonyu" && !(config?.mall === "ccdome" && config.proxy)) return "";

    if (!config?.proxy) {
        return "cheonyu:direct";
    }

    // Decodo 비로그인 회전 연결만 여러 실행에서 공유한다.
    if (config.anonymousCollection &&
        ["initial", "longTerm", "newProducts"].includes(config.collectionKind) &&
        config.proxyProvider === "decodo") {
        return "";
    }

    const fingerprint = createHash("sha256")
        .update(String(config.proxy.server || ""))
        .update("\0")
        .update(String(config.proxy.username || ""))
        .digest("hex")
        .slice(0, 16);

    return `cheonyu:proxy:profile:${fingerprint}`;
}

/** 천유 네트워크 잠금 key를 사용자용 이름으로 바꾼다. */
function formatProxySlotLockLabel(proxySlotKey) {
    if (proxySlotKey === "cheonyu:direct") return "천유 직접 연결";
    if (String(proxySlotKey || "").startsWith("cheonyu:proxy:profile:")) {
        return "등록 프록시";
    }

    return "천유 프록시";
}

/** 같은 천유 프록시 연결을 사용 중인 수집 작업을 찾는다. */
function findActiveRunByProxySlotKey(proxySlotKey) {
    if (!proxySlotKey) return null;
    if (activeOptionBarcodeCollection?.proxySlotKey === proxySlotKey) return activeOptionBarcodeCollection;

    return (
        Array.from(activeRuns.values()).find(
            (run) => run.proxySlotKey === proxySlotKey || run.workers?.some(worker => worker.proxySlotKey === proxySlotKey),
        ) || null
    );
}

/** 종료 대기 중이며 모든 작업이 끝났으면 앱을 종료한다. */
function maybeQuitAfterWork() {
    if (!quitAfterRun) return;
    if (activeRuns.size > 0 || activeCartUpload || activeOptionBarcodeCollection || activeOliveYoungCollection) return;

    allowImmediateQuit = true;
    app.quit();
}

/** IPC 요청이 로컬 Renderer 창에서 발생했는지 확인한다. */
function assertTrustedSender(event) {
    const senderUrl =
        event.senderFrame?.url ||
        event.sender?.getURL?.() ||
        "";

    if (
        !mainWindow ||
        event.sender !== mainWindow.webContents ||
        !senderUrl.startsWith(`${APP_ORIGIN}/`)
    ) {
        throw new Error("허용되지 않은 Electron IPC 요청입니다.");
    }
}

/** IPC 오류를 직렬화 가능한 표준 응답으로 변환한다. */
function registerIpcHandler(channel, handler) {
    ipcMain.handle(channel, async (event, payload) => {
        try {
            assertTrustedSender(event);

            return {
                ok: true,
                data: await handler(payload),
            };
        } catch (error) {
            return {
                ok: false,
                error: getErrorMessage(error),
            };
        }
    });
}

/** 실행 ID를 사람이 구분하기 쉬운 문자열로 만든다. */
function createRunId() {
    const time = new Date()
        .toISOString()
        .replace(/[-:]/g, "")
        .replace(/\.\d{3}Z$/, "");

    return `${time}-${randomUUID().slice(0, 8)}`;
}

/** 실행 입력에서 허용할 필드만 새 객체로 복사한다. */
function normalizeRunInput(input) {
    const source = input && typeof input === "object" ? input : {};

    const allowedKeys = [
        "mall",
        "category",

        "accountId",
        "accountPw",
        "accountName",
        "accountMall",
        "localCredentialId",
        "retryAccounts",

        "showBrowser",
        "blockImages",

        "collectionMode",
        "collectKind",
        "productId",
        "collectionKind",
        "inventoryBest",
        "newProductScope",
        "newProductIds",
        "inventoryProductLimit",
        "inventoryProductOffset",
        "excludePreviousSurplusStock",
        "changeType",
        "longTermDays",
        "executionOptions",

        "pageStart",
        "pageEnd",
        "maxPerPage",

        "detailTargetMode",
        "detailRequestDelayMs",
        "proxyRotationPages",
        "proxyProfileId",
        "cheonyuUserAgent",
        "openAiProfileId",

        "cartQty",
        "clearCartBefore",
        "clearCartAfter",
        "lowStockThreshold",
        "requestDelayMs",
        "navigationTimeoutMs",
    ];

    return Object.fromEntries(
        allowedKeys
            .filter((key) => Object.hasOwn(source, key))
            .map((key) => [key, source[key]]),
    );
}

function ensureCredentialStore() {
    if (!credentialStore) {
        throw new Error("프록시/API 키 저장소가 초기화되지 않았습니다.");
    }

    return credentialStore;
}

/** 프로필 ID를 main process 내부에서만 실제 프록시 인증정보로 변환한다. */
function resolveProxyProfileInput(profileId, matchedProfile) {
    const normalizedId = String(profileId || "").trim();
    if (!normalizedId) return {};

    const profile = matchedProfile || ensureCredentialStore().getProxy(normalizedId);
    if (profile.id !== normalizedId) throw new Error("등록 프록시를 확인하세요.");
    const proxy = requireProxy(profile);

    return {
        cheonyuProxyProfileId: profile.id,
        cheonyuProxyProfileName: profile.name,
        cheonyuProxyProvider: profile.provider,
        cheonyuProxyServer: proxy.server,
        cheonyuProxyUsername: proxy.username,
        cheonyuProxyPassword: proxy.password,
    };
}

/** 선택 프로필부터 등록 순서대로 순환할 천유 프록시 목록을 만든다. */
function resolveProxyRotationInput(profileId) {
    const selected = resolveProxyProfileInput(profileId);

    if (!selected.cheonyuProxyProfileId) return selected;
    if (inferProxyProvider(selected.cheonyuProxyServer) === "dataimpulse") return selected;

    const profiles = ensureCredentialStore().getProxies()
        .filter((profile) => profile.includeInRotation !== false);
    const startIndex = profiles.findIndex(
        (profile) => profile.id === selected.cheonyuProxyProfileId,
    );

    if (startIndex < 0) {
        throw new Error("수집 순환에서 제외된 프록시입니다. 포함 설정을 켜거나 다른 프록시를 선택하세요.");
    }

    const orderedProfiles = [
        ...profiles.slice(startIndex),
        ...profiles.slice(0, startIndex),
    ];

    return {
        ...selected,
        cheonyuProxyRotation: orderedProfiles.map((profile) => ({
            profileId: profile.id,
            profileName: profile.name,
            server: profile.server,
            username: profile.username,
            password: profile.password,
        })),
    };
}

/** 선택된 API 키 프로필을 main process 내부 OpenAI 설정으로 고정한다. */
function resolveOpenAiProfile(profileId) {
    const normalizedId = String(profileId || "").trim();

    if (!normalizedId) {
        throw new Error("OpenAI API 키를 선택하세요.");
    }

    const profile = ensureCredentialStore().getOpenAiKey(normalizedId);

    return {
        profileId: profile.id,
        profileName: profile.name,
        config: Object.freeze(
            resolveOpenAiConfig({
                openaiApiKey: profile.apiKey,
            }),
        ),
    };
}

function manageTranslationRule(operation, requestSignal) {
    const shutdown = translationRuleShutdown.signal;
    const signal = requestSignal ? AbortSignal.any([shutdown, requestSignal]) : shutdown;
    return queueTranslationOperation(async () => {
        signal.throwIfAborted();
        activeTranslationRuleOperation = withTranslationRuleLock(() => operation(signal), { signal });
        try {
            return await activeTranslationRuleOperation;
        } finally {
            activeTranslationRuleOperation = undefined;
        }
    });
}

function addProductTranslationRule(input, { signal: requestSignal } = {}) {
    return manageTranslationRule(async signal => {
        const candidate = createTranslationRule(input);
        const savedRules = await listTranslationRules();
        const latestForLanguage = savedRules.find(rule => rule.targetLanguage === candidate.targetLanguage);
        const reapplied = latestForLanguage?.sourceText === candidate.sourceText &&
            latestForLanguage.instruction === candidate.instruction;
        const rule = reapplied ? latestForLanguage : candidate;
        const rules = reapplied ? savedRules : [rule, ...savedRules];
        let openAi;
        const translateProducts = (products, targetLanguage) => {
            if (!openAi) {
                try {
                    const profileId = input?.openAiProfileId || ensureCredentialStore().getSummary().openAiKeys[0]?.id;
                    if (!profileId) throw new Error("기존 상품을 재번역하려면 환경설정에서 OpenAI API 키를 등록하세요.");
                    openAi = resolveOpenAiProfile(profileId).config;
                } catch (error) {
                    throw Object.assign(error, { apiCode: "APP_TRANSLATION_PROFILE_REQUIRED" });
                }
            }
            return retranslateProductTexts(products, { targetLanguage, openAi, rules, signal });
        };
        let ruleSaved = false;
        let result;
        try {
            result = await retranslateArchiveProducts(rule, translateProducts, {
                beforeCommit: async () => {
                    signal.throwIfAborted();
                    if (!reapplied) {
                        await addTranslationRule(rule);
                        ruleSaved = true;
                    }
                },
            });
        } catch (error) {
            if (ruleSaved) await deleteTranslationRule(rule.id);
            throw error;
        }
        return {
            rule,
            rules,
            reapplied,
            retranslation: {
                matched: result.matchedProductCount,
                updated: result.updatedProductCount,
                unchanged: result.unchangedProductCount,
                failed: result.failedProductCount,
                skipped: result.skippedProductCount,
                ...(result.collectionSyncPending && { error: "수집 아카이브 저장이 지연됐습니다. 다음 아카이브 조회 시 다시 동기화합니다." }),
            },
        };
    }, requestSignal);
}

/** 수집 설정에서 장바구니 계정 잠금용 key를 만든다. */
function createCollectionAccountKey(config, safeInput) {
    if (config.anonymousCollection && !config.newProductOptionAccount) return "";
    return createAccountLockKey(
        config.mall,
        safeInput.localCredentialId,
        config.accountId,
    );
}

/** Renderer에 노출할 실행 요청 요약을 만든다. */
function createPublicRunRequest(config, safeInput) {
    return {
        mall: config.mall,
        collectionKind: config.collectionKind,
        inventoryBest: config.inventoryBest,
        inventoryProductLimit: config.inventoryProductLimit,
        inventoryProductOffset: config.inventoryProductOffset,
        excludePreviousSurplusStock: config.excludePreviousSurplusStock,
        changeType: config.changeType,
        anonymousCollection: config.anonymousCollection,
        newProductOptionAccount: config.newProductOptionAccount,
        newProductScope: config.newProductScope,
        newProductIds: config.newProductIds,
        collectionMode:
            config.collectionMode,
        ...(safeInput.collectionMode === "individual" && {
            collectionMode: "individual", productId: safeInput.productId, collectKind: safeInput.collectKind, source: safeInput.source,
            browserMode: config.headless ? "hide" : config.blockImages ? "show-no-images" : "show",
        }),
        detailTargetMode:
            config.collectionMode === "detail"
                ? config.detailTargetMode === "pending"
                    ? "pending"
                    : "all"
                : null,
        accountName:
            (config.anonymousCollection && !config.newProductOptionAccount
                ? "비로그인" : String(safeInput.accountName || "").trim()) ||
            "등록 계정",
        localCredentialId: String(safeInput.localCredentialId || ""),
        proxyEnabled: Boolean(config.proxy),
        proxySource: config.proxySource || "none",
        proxyProfileName: config.proxyProfileName || "",
        executionOptions: safeInput.executionOptions || {
            runMode: "once",
        },
    };
}

const SUPPORTED_CART_SITES = new Set(["cheonyu", "ccdome"]);

/** 일괄 요청에 포함된 상품 한 건을 검증한다. */
function normalizeCartItem(item, index = 0) {
    const source = item && typeof item === "object" ? item : {};
    const site = String(source.site || "").trim();
    const productId = String(source.productId || "").trim();
    const optionId = String(source.optionId ?? "").trim();
    const quantity = Math.trunc(Number(source.quantity));

    if (!SUPPORTED_CART_SITES.has(site)) {
        throw new Error(`${index + 1}번째 상품의 site가 올바르지 않습니다.`);
    }

    if (!/^\d+$/.test(productId)) {
        throw new Error(`${index + 1}번째 상품 ID가 올바르지 않습니다.`);
    }

    if (site === "cheonyu" && !/^\d+$/.test(optionId)) {
        throw new Error(`${index + 1}번째 천유 옵션 ID가 올바르지 않습니다.`);
    }

    if (site === "ccdome" && optionId) {
        throw new Error(`${index + 1}번째 과자생각 상품의 optionId는 비워야 합니다.`);
    }

    if (!Number.isInteger(quantity) || quantity < 1) {
        throw new Error(`${index + 1}번째 수량은 1 이상의 정수여야 합니다.`);
    }

    return {
        productId,
        optionId,
        quantity,
        site,
    };
}

/** 같은 사이트·상품·옵션 요청이 중복되면 수량을 합친다. */
function mergeDuplicateCartItems(items) {
    const map = new Map();

    for (const item of items) {
        const key = `${item.site}:${item.productId}:${item.optionId}`;
        const previous = map.get(key);

        if (previous) {
            previous.quantity += item.quantity;
        } else {
            map.set(key, { ...item });
        }
    }

    return Array.from(map.values());
}

/** 상품 목록을 사이트별 배열로 분리한다. */
function splitCartItemsBySite(items) {
    const result = {
        cheonyu: [],
        ccdome: [],
    };

    for (const item of items) {
        result[item.site].push(item);
    }

    return result;
}

/** 사이트별 로컬 로그인 계정을 검증한다. */
function getCartAccount(accounts, site, optional = false) {
    const source = accounts?.[site];
    const accountId = String(source?.accountId || "").trim();
    const accountPw = String(source?.accountPw || "");

    if (!accountId || !accountPw) {
        if (optional) return null;
        throw new Error(`${site} 장바구니 계정이 선택되지 않았습니다.`);
    }

    return {
        accountId,
        accountPw,
        accountName: String(source?.accountName || ""),
        accountMall: source.accountMall,
        localCredentialId: String(source?.localCredentialId || ""),
    };
}

/** uploader 응답에서 상품 배열을 추출하고 각 항목을 검증한다. */
function extractUploaderCartItems(responseData) {
    const candidate = Array.isArray(responseData)
        ? responseData
        : Array.isArray(responseData?.data)
            ? responseData.data
            : Array.isArray(responseData?.items)
                ? responseData.items
                : Array.isArray(responseData?.data?.items)
                    ? responseData.data.items
                    : null;

    if (!candidate) {
        throw new Error("Uploader 응답이 상품 배열 형식이 아닙니다.");
    }

    if (candidate.length < 1) {
        throw new Error("Uploader에서 받은 장바구니 상품이 없습니다.");
    }

    return candidate.map((item, index) => normalizeCartItem(item, index));
}

/** uploader API를 한 번 호출해 전체 장바구니 상품 배열을 가져온다. */
async function fetchUploaderCartItems(signal) {
    const url = new URL(getUploadApiUrl());

    console.log("[CART UPLOADER GET]", url.toString());

    const controller = new AbortController();
    const abortFromParent = () => controller.abort();
    const timeoutId = setTimeout(() => controller.abort(), 20000);

    signal?.addEventListener("abort", abortFromParent, {
        once: true,
    });

    try {
        const response = await net.fetch(url.toString(), {
            method: "GET",
            headers: {
                Accept: "application/json, text/plain, */*",
            },
            redirect: "follow",
            signal: controller.signal,
        });
        const responseText = await response.text();
        let responseData = responseText;

        try {
            responseData = responseText ? JSON.parse(responseText) : null;
        } catch {
            throw new Error("Uploader 응답이 올바른 JSON 형식이 아닙니다.");
        }

        if (!response.ok) {
            const serverMessage =
                responseData && typeof responseData === "object"
                    ? responseData?.message || responseData?.error
                    : responseData;

            throw new Error(
                serverMessage || `Uploader 요청 실패: HTTP ${response.status}`,
            );
        }

        const items = extractUploaderCartItems(responseData);

        console.log("[CART UPLOADER RESPONSE]", items);

        return {
            items,
            status: response.status,
            response: responseData,
        };
    } catch (error) {
        if (error?.name === "AbortError") {
            throw new Error("Uploader 요청이 취소되었거나 시간이 초과되었습니다.");
        }

        throw error;
    } finally {
        clearTimeout(timeoutId);
        signal?.removeEventListener("abort", abortFromParent);
    }
}

/** 장바구니용 공통 실행 설정을 생성한다. */
function createCartRunConfig(site, account, input, proxyProfileInput = {}) {
    if (!String(account.localCredentialId || "").trim()) {
        throw new Error("계정을 한 개 이상 등록한 뒤 장바구니에 사용할 등록 계정을 선택하세요.");
    }
    return resolveRunConfig(
        {
            mall: site,
            category: site === "cheonyu" ? "-1" : "017",
            accountId: account.accountId,
            accountPw: account.accountPw,
            accountName: account.accountName,
            accountMall: account.accountMall,
            localCredentialId: account.localCredentialId,
            ...(site === "cheonyu" ? proxyProfileInput : {}),
            cheonyuUserAgent: input?.cheonyuUserAgent,
            showBrowser: input?.showBrowser === true,
            blockImages: input?.blockImages === true,
            pageStart: 1,
            pageEnd: 0,
            clearCartBefore: false,
            clearCartAfter: false,
            outDir: selectedOutputRoot,
        },
        process.env,
        getDefaultOutputRoot(),
    );
}

/** GET 응답 배열을 사이트별로 분리해 실제 장바구니에 담는다. */
async function uploadCartItems(input) {
    if (activeCartUpload) {
        throw new Error("이미 다른 장바구니 담기 작업이 실행 중입니다.");
    }

    const controller = new AbortController();
    const lockedAccountKeys = new Set();
    const lockedProxySlotKeys = new Set();
    const preselectedAccounts = {};
    const preselectedAccountKeys = {};
    const preselectedConfigs = {};
    const proxyProfileInput = resolveProxyProfileInput(input?.proxyProfileId);

    /**
     * 1) 화면에서 선택된 계정을 먼저 정규화한다.
     *
     * 이 단계에서는 아직 잠금을 걸지 않는다. 여러 사이트 계정 중 하나라도
     * 이미 수집에 사용 중이면 중간에 생성된 잠금이 남지 않도록 하기 위함이다.
     */
    for (const site of ["cheonyu", "ccdome"]) {
        const account = getCartAccount(input?.accounts, site, true);
        if (!account) continue;
        const accountKey = createAccountLockKey(
            site,
            account.localCredentialId,
            account.accountId,
        );

        preselectedAccounts[site] = account;
        preselectedAccountKeys[site] = accountKey;

        const config = createCartRunConfig(site, account, input, proxyProfileInput);
        const proxySlotKey = createProxySlotLockKey(config);

        preselectedConfigs[site] = config;
        if (proxySlotKey) lockedProxySlotKeys.add(proxySlotKey);
    }

    if (!Object.keys(preselectedConfigs).length) {
        throw new Error("계정을 한 개 이상 등록한 뒤 장바구니에 사용할 등록 계정을 선택하세요.");
    }

    for (const proxySlotKey of lockedProxySlotKeys) {
        const conflictingRun = findActiveRunByProxySlotKey(proxySlotKey);

        if (!conflictingRun) continue;

        throw new Error(
            `${formatProxySlotLockLabel(proxySlotKey)}에서 이미 수집 작업이 진행 중입니다. ` +
            "동일한 고정 연결 또는 스티키 세션을 사용 중이므로 기존 작업이 끝난 후 다시 실행하세요.",
        );
    }

    /**
     * 2) Uploader GET 요청 전에 같은 계정의 수집 작업을 검사한다.
     *
     * 이전에는 Uploader 응답을 받은 뒤 충돌을 검사했기 때문에, 수집 중에
     * 장바구니 담기를 누르면 계정 충돌 문구보다 Uploader 응답 오류가 먼저
     * 표시될 수 있었다. 이제 동시 실행 시도를 즉시 차단한다.
     */
    for (const site of ["cheonyu", "ccdome"]) {
        const account = preselectedAccounts[site];
        const accountKey = preselectedAccountKeys[site];

        if (!account || !accountKey) continue;

        const conflictingRun = findActiveRunByAccountKey(accountKey);

        if (!conflictingRun) continue;

        const runState = runStates.get(conflictingRun.id);
        const modeLabel =
            runState?.request?.collectionMode === "detail"
                ? "상세 수집"
                : "일반 수집";
        const accountLabel = formatAccountLabel(
            site,
            account.accountName,
            account.accountId,
        );

        throw new Error(
            `${accountLabel}으로 현재 ${modeLabel}이 진행 중입니다. ` +
            `같은 계정으로 수집과 장바구니 담기를 동시에 실행할 수 없어 ` +
            `장바구니 담기에 실패했습니다. ` +
            `해당 수집이 끝난 후 다시 시도하거나 다른 계정을 선택하세요.`,
        );
    }

    /**
     * 3) 충돌이 없으면 선택된 계정을 즉시 잠근다.
     * Uploader GET 대기 중에도 같은 계정으로 새 수집을 시작할 수 없다.
     */
    for (const site of ["cheonyu", "ccdome"]) {
        const account = preselectedAccounts[site];
        const accountKey = preselectedAccountKeys[site];

        if (!account || !accountKey) continue;

        lockedAccountKeys.add(accountKey);
        lockCartAccount(accountKey, site, account);
    }

    activeCartUpload = {
        controller,
        startedAtMs: Date.now(),
        accountKeys: lockedAccountKeys,
        proxySlotKeys: lockedProxySlotKeys,
    };
    emitState();

    try {
        const fetched = await fetchUploaderCartItems(controller.signal);
        const normalizedItems = fetched.items;
        const grouped = splitCartItemsBySite(normalizedItems);
        const accounts = {};

        /**
         * 실제 Uploader 응답에 포함되지 않은 사이트 계정은 더 이상 잠글 필요가 없다.
         */
        for (const site of ["cheonyu", "ccdome"]) {
            if (grouped[site].length > 0) continue;

            const account = preselectedAccounts[site];
            if (!account) continue;

            const unusedKey = createAccountLockKey(
                site,
                account.localCredentialId,
                account.accountId,
            );

            lockedAccountKeys.delete(unusedKey);
            cartAccountLocks.delete(unusedKey);

            const unusedProxySlotKey = createProxySlotLockKey(
                preselectedConfigs[site],
            );
            if (unusedProxySlotKey) {
                lockedProxySlotKeys.delete(unusedProxySlotKey);
            }
        }
        emitState();

        /**
         * 응답에 실제로 포함된 사이트의 계정을 검증한다.
         * 같은 계정으로 수집 중이면 장바구니 담기를 시작하지 않는다.
         */
        for (const site of ["cheonyu", "ccdome"]) {
            if (grouped[site].length < 1) continue;

            const account = preselectedAccounts[site] ||
                getCartAccount(input?.accounts, site);
            const accountKey = createAccountLockKey(
                site,
                account.localCredentialId,
                account.accountId,
            );
            const conflictingRun = findActiveRunByAccountKey(accountKey);

            if (conflictingRun) {
                const runState = runStates.get(conflictingRun.id);
                const modeLabel =
                    runState?.request?.collectionMode === "detail"
                        ? "상세 수집"
                        : "일반 수집";
                const accountLabel = formatAccountLabel(
                    site,
                    account.accountName,
                    account.accountId,
                );

                throw new Error(
                    `${accountLabel}으로 현재 ${modeLabel}이 진행 중입니다. ` +
                    `같은 계정으로 수집과 장바구니 담기를 동시에 실행할 수 없어 ` +
                    `장바구니 담기에 실패했습니다. ` +
                    `해당 수집이 끝난 후 다시 시도하거나 다른 계정을 선택하세요.`,
                );
            }

            accounts[site] = account;
            lockedAccountKeys.add(accountKey);
            lockCartAccount(accountKey, site, account);

            const config =
                preselectedConfigs[site] ||
                createCartRunConfig(site, account, input, proxyProfileInput);
            const proxySlotKey = createProxySlotLockKey(config);

            preselectedConfigs[site] = config;
            if (proxySlotKey) lockedProxySlotKeys.add(proxySlotKey);
        }
        emitState();

        const results = {};

        for (const site of ["cheonyu", "ccdome"]) {
            const siteItems = grouped[site];

            if (siteItems.length < 1) continue;

            const account = accounts[site];
            const config = preselectedConfigs[site];

            const cartItems = mergeDuplicateCartItems(siteItems);
            const cartResult = await runCartUpload(config, cartItems, {
                signal: controller.signal,
                onProgress: (progress) => {
                    console.log(`[CART ${site}]`, progress.message);
                },
            });

            results[site] = {
                ...cartResult,
                requestCount: siteItems.length,
            };
        }

        return {
            success: true,
            requestCount: normalizedItems.length,
            items: normalizedItems,
            uploader: {
                status: fetched.status,
            },
            results,
        };
    } finally {
        for (const key of lockedAccountKeys) {
            cartAccountLocks.delete(key);
        }

        activeCartUpload = null;
        emitState();
        maybeQuitAfterWork();
    }
}

/** Playwright 수집을 백그라운드 Promise로 실행한다. */
async function executeCollection(run, config) {
    const workerConfigs = run.workers?.map(worker => worker.config);
    const retryAccounts = config.saleStatusOnly ? [] : getRetryAccounts(config, run.safeInput.retryAccounts);
    const timedOutAccounts = new Set();
    const workerSecrets = workerConfigs?.flatMap(worker => [
        worker.accountId, worker.accountPw, worker.proxy?.username, worker.proxy?.password,
    ]) || [];
    let attemptSavedResult;
    const diagnostics = createCollectionDiagnostics({
        directory: path.join(
            environmentInfo?.userDataDir || app.getPath("userData"),
            "collection-diagnostics",
        ),
        runId: run.id,
        secrets: [
            config.accountId,
            config.accountPw,
            ...retryAccounts.flatMap(account => [account.accountId, account.accountPw]),
            ...workerSecrets,
            run.openAi?.apiKey,
            config.proxy?.username,
            config.proxy?.password,
            ...(config.proxyRotation || []).flatMap(({ proxy }) => [
                proxy?.username,
                proxy?.password,
            ]),
        ],
    });
    updateRunState(run.id, { diagnosticLogPath: diagnostics.filePath });
    diagnostics.record("run.start", {
        mall: config.mall,
        collectionKind: config.collectionKind,
        newProductScope: config.newProductScope,
        newProductIds: config.newProductIds,
        newProductOptionAccount: config.newProductOptionAccount,
        collectionMode: config.collectionMode,
        pageStart: config.pageStart,
        pageEnd: config.pageEnd,
        proxyProfileId: config.proxyProfileId,
        proxyProfileName: config.proxyProfileName || "직접 연결",
        proxyRotationPages: config.proxyRotationPages,
        showBrowser: config.showBrowser,
        excludePreviousSurplusStock: config.excludePreviousSurplusStock,
    });
    try {
        const runAttempt = (attemptConfig, attempt = 1) => {
            attemptSavedResult = null;
            return runCollection(attemptConfig, {
                runId: attempt === 1 ? run.id : `${run.id}-retry-${attempt - 1}`,
                signal: run.controller.signal,
                openAi: run.openAi,
                workerConfigs,
                onWorkerLoginTimeout: workerConfigs ? (index, error) => {
                    run.controller.signal.throwIfAborted();
                    const worker = run.workers[index];
                    timedOutAccounts.add(worker.config.accountId);
                    const state = runStates.get(run.id);
                    const accountName = state.request.workerAccounts[index];
                    const retryHistory = [...(state.retryHistory || []), {
                        attempt: (state.retryHistory?.length || 0) + 1,
                        accountName, error: getErrorMessage(error), outputDirectory: attemptSavedResult?.directory || "",
                    }];
                    // The connection closes its expired context before asking for a new lease.
                    if (run.accountKey === worker.accountKey) {
                        run.accountKey = "";
                        run.proxySlotKey = "";
                    }
                    collectionAccountLocks.delete(worker.accountKey);
                    worker.accountKey = "";
                    worker.proxySlotKey = "";
                    updateRunState(run.id, { retryHistory });
                    diagnostics.record("worker.login-timeout", { index, error });
                    for (const account of retryAccounts) {
                        if (timedOutAccounts.has(account.accountId)) continue;
                        const next = acquireCollectionRetry(worker, worker.config, account);
                        if (!next) continue;
                        worker.config = next;
                        worker.safeInput = { ...worker.safeInput, ...account };
                        workerConfigs[index] = next;
                        const workerAccounts = [...runStates.get(run.id).request.workerAccounts];
                        workerAccounts[index] = account.accountName;
                        updateRunState(run.id, {
                            request: { ...runStates.get(run.id).request, workerAccounts },
                        });
                        updateRunProgress(run.id, { stage: "account-retry",
                            message: `로그인 60초 시간 초과 · ${account.accountName}으로 담당 페이지를 이어서 확인합니다.` });
                        diagnostics.record("worker.login-retry", { index });
                        return next;
                    }
                    throw Object.assign(new Error("로그인 시간이 초과되었고 재시도할 미사용 계정이 없습니다. 저장한 결과는 유지됩니다.",
                        { cause: error }), { code: "SITE_LOGIN_TIMEOUT" });
                } : undefined,
                popularSurplusSnapshot: run.popularSurplusSnapshot,
                onProgress: (progress) => {
                    if (!activeRuns.has(run.id)) return;
                    const checkpoint = progress.savedCheckpoint;
                    if (checkpoint?.outputDirectory) {
                        const savedFiles = { ...attemptSavedResult?.files, ...checkpoint.files };
                        attemptSavedResult = { files: savedFiles, directory: checkpoint.outputDirectory };
                        runResults.set(run.id, attemptSavedResult);
                        updateRunState(run.id, {
                            outputDirectory: checkpoint.outputDirectory,
                            files: createPublicFileState(savedFiles),
                        });
                        diagnostics.record("checkpoint.saved", checkpoint);
                    }
                    updateRunProgress(run.id, progress);
                },
            });
        };
        const result = await diagnostics.run(() => workerConfigs || config.saleStatusOnly ? runAttempt(config) : runWithAccountRetry({
            config, accounts: retryAccounts, signal: run.controller.signal,
            acquire: account => acquireCollectionRetry(run, config, account),
            release: () => releaseCollectionLease(run),
            onFailure: ({ error, config: attemptConfig, attempt }) => {
                const saved = attemptSavedResult;
                const history = [...(runStates.get(run.id)?.retryHistory || []), {
                    attempt, accountName: attemptConfig.accountName || "등록 계정",
                    error: getErrorMessage(error), outputDirectory: saved?.directory || "",
                }];
                updateRunState(run.id, { retryHistory: history });
                diagnostics.record("attempt.failed", { attempt, error, outputDirectory: saved?.directory });
            },
            onWaiting: () => updateRunProgress(run.id, {
                stage: "account-wait", message: "재시도할 계정이 사용 중입니다. 빈 계정이 생기면 같은 수집 범위를 다시 실행합니다.",
            }),
            onRetry: ({ config: nextConfig, attempt }) => {
                updateRunState(run.id, {
                    request: createPublicRunRequest(nextConfig, { ...run.safeInput, ...nextConfig }),
                    progress: { stage: "account-retry", message: `${nextConfig.accountName || "등록 계정"}으로 같은 수집 범위를 다시 실행합니다. (${attempt}번째 시도)` },
                });
                diagnostics.record("attempt.retry", { attempt });
            },
            runAttempt,
        }));

        run.controller.signal.throwIfAborted();
        const resultDirectory = path.dirname(result.files.inventory);
        const finishedAtMs = Date.now();
        const excludedProductCount = Math.max(
            0,
            Number(result.payload.summary?.excludedProductCount) || 0,
        );

        runResults.set(run.id, {
            files: result.files,
            directory: resultDirectory,
        });
        latestCompletedRunId = run.id;

        const current = runStates.get(run.id);

        updateRunState(run.id, {
            status: "completed",
            finishedAtMs,
            summary: result.payload.summary,
            outputDirectory: resultDirectory,
            files: createPublicFileState(result.files),
            error: "",
            failure: null,
            progress: {
                ...current?.progress,
                stage: "completed",
                message: excludedProductCount > 0
                    ? `수집과 파일 저장이 완료되었습니다. 상품 체크박스 또는 ` +
                      `수량 입력 비활성화로 장바구니 재고 수집에서 ` +
                      `${excludedProductCount}개 상품을 제외했습니다.`
                    : "수집과 파일 저장이 완료되었습니다.",
                elapsedMs: finishedAtMs - run.startedAtMs,
                elapsedText: formatMs(finishedAtMs - run.startedAtMs),
            },
        });
        diagnostics.record("run.completed", {
            outputDirectory: resultDirectory,
            elapsedMs: finishedAtMs - run.startedAtMs,
        });
        // 최종 아카이브·결과 파일 저장이 성공한 실행만 전송 대기열에 넣는다.
        // 서버 장애는 수집 성공을 실패로 바꾸지 않고 전송 상태/내역으로 표시한다.
        try {
            await productUploadScheduler?.notifyCollectionCompleted(config.mall);
        } catch (error) {
            console.error("[PRODUCT UPLOAD QUEUE]", getErrorMessage(error));
        }
    } catch (error) {
        const classification = classifyCollectionFailure(error);
        const canceled = classification.kind !== "cart-state" &&
            (run.controller.signal.aborted || isAbortError(error));
        const finishedAtMs = Date.now();
        const current = runStates.get(run.id);
        const savedResult = runResults.get(run.id);
        const failure = canceled ? null : error?.code === "ACCOUNT_RETRY_EXHAUSTED"
            ? { ...classification, code: error.code, message: error.message }
            : classification;
        diagnostics.record(canceled ? "run.canceled" : "run.failed", {
            error,
            failure,
            savedCheckpoint: current?.progress?.savedCheckpoint,
            elapsedMs: finishedAtMs - run.startedAtMs,
        });

        updateRunState(run.id, {
            status: canceled ? "canceled" : "failed",
            finishedAtMs,
            summary: null,
            files: createPublicFileState(savedResult?.files),
            outputDirectory: savedResult?.directory || "",
            error: canceled ? "" : getErrorMessage(error),
            failure,
            progress: {
                ...current?.progress,
                stage: canceled ? "canceled" : "failed",
                message: canceled
                    ? "사용자 요청으로 수집을 취소했습니다."
                    : "수집 작업이 실패했습니다.",
                elapsedMs: finishedAtMs - run.startedAtMs,
                elapsedText: formatMs(finishedAtMs - run.startedAtMs),
            },
        });
    } finally {
        await diagnostics.flush();
        if (diagnostics.error) {
            updateRunState(run.id, {
                diagnosticLogError: "진단 기록 파일을 저장하지 못했습니다.",
            });
        }
        releaseCollectionLease(run);
        activeRuns.delete(run.id);
        emitState();
        maybeQuitAfterWork();
    }
}

/** Release only this run's current lease, including while waiting for another account. */
function releaseCollectionLease(run) {
    if (run.workers) {
        for (const worker of run.workers) collectionAccountLocks.delete(worker.accountKey);
    } else if (run.accountKey) {
        collectionAccountLocks.delete(run.accountKey);
    }
    run.workers = undefined;
    run.accountKey = "";
    run.proxySlotKey = "";
}

/** No await between checking availability and reserving the replacement account. */
function acquireCollectionRetry(run, initialConfig, account) {
    const accountKey = createAccountLockKey(initialConfig.mall, account.localCredentialId, account.accountId);
    if (cartAccountLocks.has(accountKey) || collectionAccountLocks.has(accountKey) || findActiveRunByAccountKey(accountKey)) return null;
    const config = createRetryConfig(initialConfig, account);
    const proxySlotKey = createProxySlotLockKey(config);
    const owner = findActiveRunByProxySlotKey(proxySlotKey);
    if ((owner && owner !== run && !owner.workers?.includes(run)) ||
        (proxySlotKey && activeCartUpload?.proxySlotKeys?.has(proxySlotKey))) return null;
    lockCollectionAccount(accountKey, config.mall, account);
    run.accountKey = accountKey;
    run.proxySlotKey = proxySlotKey;
    return config;
}

/** 새 수집 작업의 설정과 잠금 키를 확정한다. */
function prepareCollection(input) {
    const safeInput = normalizeRunInput(input);
    const mall = String(safeInput.mall || "cheonyu").trim().toLowerCase();
    const soldOut = mall === "cheonyu" && ["changes", "restock"].includes(safeInput.collectionKind) &&
        (safeInput.changeType || "soldOut") === "soldOut";
    if (soldOut) {
        for (const key of ["accountId", "accountPw", "accountName", "accountMall", "localCredentialId", "retryAccounts"]) {
            delete safeInput[key];
        }
    } else if (!String(safeInput.localCredentialId || "").trim() ||
        !String(safeInput.accountId || "").trim() || !String(safeInput.accountPw || "")) {
        throw new Error("계정을 한 개 이상 등록한 뒤 수집에 사용할 등록 계정을 선택하세요.");
    }
    const proxyProfileInput = mall === "cheonyu"
        ? (safeInput.collectionKind ? resolveProxyProfileInput(safeInput.proxyProfileId) : resolveProxyRotationInput(safeInput.proxyProfileId))
        : {};
    const openAiProfile = safeInput.collectionKind && !safeInput.openAiProfileId
        ? { config: {} } : resolveOpenAiProfile(safeInput.openAiProfileId);
    const openAi = openAiProfile.config;
    const config = resolveRunConfig(
        {
            ...safeInput,
            ...proxyProfileInput,
            outDir: selectedOutputRoot,
        },
        process.env,
        getDefaultOutputRoot(),
    );
    if (config.inventoryBest === "popular" && config.inventoryProductLimit % 100 !== 0) {
        throw new Error("계정당 수집 개수는 100개 단위로 입력하세요.");
    }
    const accountKey = createCollectionAccountKey(config, safeInput);
    const proxySlotKey = createProxySlotLockKey(config);
    return { safeInput, config, openAi, accountKey, proxySlotKey };
}

function assertCollectionAvailable({ safeInput, config, accountKey, proxySlotKey }) {
    if (cartAccountLocks.has(accountKey)) {
        const lockInfo = cartAccountLocks.get(accountKey) || {};
        const accountLabel = formatAccountLabel(
            config.mall,
            safeInput.accountName || lockInfo.accountName,
            config.accountId || lockInfo.accountId,
        );
        const modeLabel =
            safeInput.collectionMode === "detail" ? "상세 수집" : "일반 수집";

        throw new Error(
            `${accountLabel}으로 현재 장바구니 담기 작업이 진행 중입니다. ` +
            `같은 계정으로 장바구니 담기와 ${modeLabel}을 동시에 실행할 수 없어 ` +
            `${modeLabel} 시작에 실패했습니다. ` +
            `장바구니 작업이 끝난 후 다시 시도하거나 다른 계정을 선택하세요.`,
        );
    }

    const conflictingAccountRun = findActiveRunByAccountKey(accountKey);

    if (conflictingAccountRun) {
        const accountLabel = formatAccountLabel(
            config.mall,
            safeInput.accountName,
            config.accountId,
        );

        throw new Error(
            `${accountLabel} 계정으로 이미 수집 작업이 진행 중입니다. ` +
            "같은 계정의 장바구니를 공유하므로 다른 프록시에서도 동시에 실행할 수 없습니다.",
        );
    }

    if (collectionAccountLocks.has(accountKey)) {
        const lockInfo = collectionAccountLocks.get(accountKey) || {};
        const accountLabel = formatAccountLabel(
            config.mall,
            safeInput.accountName || lockInfo.accountName,
            config.accountId || lockInfo.accountId,
        );
        const modeLabel =
            safeInput.collectionMode === "detail" ? "상세 수집" : "일반 수집";

        throw new Error(
            `${accountLabel} 계정으로 이미 수집 작업이 진행 중입니다. ` +
            `같은 계정으로 수집을 동시에 실행할 수 없어 ` +
            `${modeLabel} 시작에 실패했습니다. ` +
            `현재 작업이 끝난 후 다시 시도하세요.`,
        );
    }

    const conflictingProxyRun = findActiveRunByProxySlotKey(proxySlotKey);

    if (conflictingProxyRun) {
        throw new Error(
            `${formatProxySlotLockLabel(proxySlotKey)}에서 이미 수집 작업이 진행 중입니다. ` +
            "같은 IP의 요청이 겹치지 않도록 기존 작업이 끝난 후 다시 실행하세요.",
        );
    }

    if (proxySlotKey && activeCartUpload?.proxySlotKeys?.has(proxySlotKey)) {
        throw new Error(
            `${formatProxySlotLockLabel(proxySlotKey)}에서 장바구니 작업이 진행 중입니다. ` +
            "동일한 고정 연결 또는 스티키 세션을 사용 중이므로 기존 작업이 끝난 후 다시 실행하세요.",
        );
    }
}

async function runOptionBarcodeCollection(input) {
    if (activeOptionBarcodeCollection) throw new Error("옵션상품 바코드 수집이 진행 중입니다.");
    const [primaryAccount, ...backupAccounts] = getRetryAccounts({ mall: "cheonyu" }, input?.accounts);
    if (!primaryAccount) throw new Error("옵션상품 바코드 수집에 사용할 천유 계정을 선택하세요.");
    const proxyProfileId = String(input?.proxyProfileId || "").trim();
    if (!proxyProfileId) throw new Error("옵션상품 바코드 수집에 사용할 프록시를 선택하세요.");
    const config = resolveRunConfig({
        ...primaryAccount,
        ...resolveProxyProfileInput(proxyProfileId),
        mall: "cheonyu",
        category: "-1",
        collectionMode: "general",
        cartQty: 1,
        optionCartQty: 1,
        clearCartBefore: false,
        clearCartAfter: false,
        showBrowser: input?.showBrowser === true,
        blockImages: input?.blockImages === true,
        pageStart: input?.pageStart,
        pageEnd: input?.pageEnd,
        outDir: selectedOutputRoot,
    }, process.env, getDefaultOutputRoot());

    const proxySlotKey = createProxySlotLockKey(config);
    const accountKeyFor = account => createAccountLockKey(config.mall, account.localCredentialId, account.accountId);
    const primaryAccountKey = accountKeyFor(primaryAccount);
    assertCollectionAvailable({ safeInput: primaryAccount, config, accountKey: primaryAccountKey, proxySlotKey });
    const accounts = [primaryAccount];
    const accountKeys = new Set([primaryAccountKey]);
    for (const account of backupAccounts) {
        const accountKey = accountKeyFor(account);
        if (cartAccountLocks.has(accountKey) || collectionAccountLocks.has(accountKey) || findActiveRunByAccountKey(accountKey)) continue;
        accounts.push(account);
        accountKeys.add(accountKey);
    }

    const controller = new AbortController();
    const sanitize = createSanitizer([
        ...accounts.flatMap(account => [account.accountId, account.accountPw]),
        config.proxy.username, config.proxy.password,
    ]);
    const onProgress = ({ stage, accountAttempt, ...details }) => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        mainWindow.webContents.send(CHANNELS.optionBarcodeProgress, {
            ...sanitize(details), stage, accountAttempt,
        });
    };
    const busyBackupCount = backupAccounts.length - (accounts.length - 1);
    const promise = Promise.resolve().then(() => {
        if (busyBackupCount > 0) onProgress({
            stage: "account-availability", level: "warn",
            message: `다른 작업에 사용 중인 예비 계정 ${busyBackupCount}개를 제외하고 수집을 시작합니다.`,
        });
        return runCheonyuOptionBarcodeCollection({ ...config, accounts }, { signal: controller.signal, onProgress });
    });
    activeOptionBarcodeCollection = { controller, accountKeys, proxySlotKey, promise };
    try {
        return sanitize(await promise);
    } catch (error) {
        if (error?.code !== "CART_CLEANUP_INCOMPLETE" && (controller.signal.aborted || isAbortError(error))) {
            return { canceled: true };
        }
        throw new Error(sanitize(getErrorMessage(error)));
    } finally {
        activeOptionBarcodeCollection = null;
        maybeQuitAfterWork();
    }
}

function reportOliveYoungProgress(progress) {
    const id = activeOliveYoungCollection?.id;
    const current = runStates.get(id);
    if (!current) return;

    const { filePath, browserMode, proxyProfileName, ...update } = progress;
    const { stage, processed = 0, total = 0, collected = 0 } = update;
    const messages = {
        main: "올리브영 메인 페이지에 접속하고 있습니다.",
        ranking: "올리브영 랭킹 상품을 확인하고 있습니다.",
        detail: `상품 상세 정보를 수집하고 있습니다. (${processed}/${total}) · ${collected}개 저장`,
        translation: `상품 정보를 번역하고 있습니다. (${processed + 1}/${total}) · ${collected}개 저장`,
    };
    const elapsedMs = Date.now() - current.startedAtMs;
    const patch = {};
    if (stage === "main") {
        patch.request = { ...current.request, browserMode, proxyProfileName };
    }
    if (filePath && !runResults.has(id)) {
        const directory = path.dirname(filePath);
        const files = { oliveYoungResult: filePath };
        runResults.set(id, { directory, files });
        patch.outputDirectory = directory;
        patch.files = createPublicFileState(files);
    }
    patch.progress = {
        ...current.progress,
        ...update,
        retryCount: (current.progress.retryCount || 0) + (stage === "retry" ? 1 : 0),
        elapsedMs,
        elapsedText: formatMs(elapsedMs),
        message: update.message || messages[stage] || current.progress.message,
        ...(current.status === "canceling" && { stage: current.progress.stage, message: current.progress.message }),
    };
    updateRunState(id, patch);

    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(CHANNELS.oliveYoungProgress, progress);
    }
}

function cancelOliveYoungCollection() {
    const id = activeOliveYoungCollection?.id;
    if (!id || !oliveYoungCollector.cancel()) return false;
    const current = runStates.get(id);
    updateRunState(id, {
        status: "canceling",
        progress: { ...current.progress, stage: "canceling", message: "올리브영 수집을 취소하고 있습니다." },
    });
    return true;
}

async function runOliveYoungCollection(input) {
    if (activeOliveYoungCollection) throw new Error("올리브영 수집이 진행 중입니다.");
    const id = createRunId();
    const startedAtMs = Date.now();
    const controller = new AbortController();
    controller.signal.addEventListener("abort", cancelOliveYoungCollection, { once: true });
    const active = { id, promise: null };
    activeOliveYoungCollection = active;
    activeRuns.set(id, { id, startedAtMs, controller });
    runStates.set(id, {
        id, status: "running", startedAtMs, finishedAtMs: null,
        request: {
            mall: "oliveyoung", collectionMode: "detail",
            limit: Number.isSafeInteger(input?.limit) ? input.limit : 100,
            requestDelayMs: Number.isSafeInteger(input?.requestDelayMs) ? input.requestDelayMs : 1000,
        },
        progress: { stage: "queued", message: "올리브영 수집을 준비하고 있습니다.", elapsedMs: 0, elapsedText: "0ms" },
        summary: null, outputDirectory: "", files: createPublicFileState(), error: "",
    });
    emitState();

    let outcome;
    try {
        active.promise = oliveYoungCollector.run(input);
        const { filePath, ...summary } = await active.promise;
        const messages = [`상품 ${summary.collected}개를 저장했습니다.`];
        if (summary.failed) messages.push(`수집 실패 ${summary.failed}개.`);
        if (summary.translationFailed) messages.push(`번역 실패 ${summary.translationFailed}개는 원문으로 저장했습니다.`, summary.translationError);
        outcome = { status: "completed", summary, message: messages.filter(Boolean).join(" "), error: "" };
        latestCompletedRunId = id;
        return { ...summary, filePath };
    } catch (error) {
        const canceled = isAbortError(error);
        outcome = canceled
            ? { status: "canceled", message: "사용자 요청으로 올리브영 수집을 취소했습니다.", error: "" }
            : { status: "failed", message: "올리브영 수집 작업이 실패했습니다.", error: getErrorMessage(error) };
        throw error;
    } finally {
        activeOliveYoungCollection = null;
        activeRuns.delete(id);
        const current = runStates.get(id);
        const finishedAtMs = Date.now();
        const elapsedMs = finishedAtMs - startedAtMs;
        const { message, ...patch } = outcome;
        updateRunState(id, {
            ...patch, finishedAtMs,
            progress: {
                ...current.progress, stage: patch.status, message, elapsedMs, elapsedText: formatMs(elapsedMs),
            },
        });
        maybeQuitAfterWork();
    }
}

function launchCollection({ safeInput, config, openAi, accountKey, proxySlotKey }, workers, popularSurplusSnapshot, clientSignal) {
    const id = createRunId();
    const controller = new AbortController();
    const startedAtMs = Date.now();
    const run = {
        id,
        controller,
        startedAtMs,
        accountKey,
        proxySlotKey,
        openAi,
        safeInput,
        workers,
        popularSurplusSnapshot,
    };
    const runState = {
        id,
        status: "running",
        startedAtMs,
        finishedAtMs: null,
        request: {
            ...createPublicRunRequest(config, safeInput),
            ...(workers && { workerAccounts: workers.map(worker =>
                createPublicRunRequest(worker.config, worker.safeInput).accountName) }),
        },
        progress: {
            stage: "queued",
            message: "수집 작업을 준비하고 있습니다.",
            elapsedMs: 0,
            elapsedText: "0ms",
        },
        summary: null,
        outputDirectory: "",
        files: createPublicFileState(),
        error: "",
        failure: null,
    };

    for (const worker of workers || [{ accountKey, safeInput, config }]) {
        lockCollectionAccount(worker.accountKey, worker.config.mall, {
            accountName: worker.safeInput.accountName,
            accountId: worker.config.accountId,
        });
    }

    activeRuns.set(id, run);
    runStates.set(id, runState);
    emitState();

    if (safeInput.collectionMode === "individual") {
        run.individualPromise = executeIndividual(run, config, clientSignal);
        // The renderer receives the initial state and follows stateChanged. An
        // API request awaits the same promise until the archive write completes.
        run.individualPromise.catch(() => {});
        return { state: cloneForRenderer(runState), result: run.individualPromise };
    }
    void executeCollection(run, config);

    return cloneForRenderer(runState);
}

/** 새 수집 작업을 시작하고 즉시 해당 실행 상태를 반환한다. */
function startCollection(input) {
    if (input?.collectionMode === "individual") {
        return beginIndividual(input, "app").then(job => job.state);
    }
    const prepared = prepareCollection(input);
    assertCollectionAvailable(prepared);
    return launchCollection(prepared);
}

function setIndividualAccountRegistry(snapshot) {
    registeredIndividualAccounts = individualAccountRegistry(snapshot);
    if (archiveWorkerState.message) {
        archiveWorkerState.message = "";
        emitState();
    }
}

async function beginIndividual(input, source, clientSignal) {
    try {
        clientSignal?.throwIfAborted();
        if (source === "app") {
            const status = await refreshArchiveWorker();
            if (!status.serverReady || !status.workerConnected) throw individualError("APP_BACKEND_UNAVAILABLE");
        }
        if (archiveWorkerClosing || quitAfterRun) throw individualError("APP_BACKEND_UNAVAILABLE");
        const matched = source === "api" ? matchIndividualRequest(input, registeredIndividualAccounts,
            () => ensureCredentialStore().getProxies()) : null;
        const safeInput = { ...normalizeRunInput(matched?.input || input), source, collectionMode: "individual", executionOptions: { runMode: "once" } };
        const config = prepareIndividual(safeInput, id => resolveProxyProfileInput(id, matched?.profile), selectedOutputRoot);
        if (matched) {
            const sanitizeLabel = createSanitizer([config.accountId, config.accountPw, matched.profile?.server,
                matched.profile?.username, matched.profile?.password]);
            safeInput.accountName = sanitizeLabel(safeInput.accountName || "");
            config.proxyProfileName = sanitizeLabel(config.proxyProfileName || "");
            delete safeInput.accountId;
            delete safeInput.accountPw;
        }
        const prepared = { safeInput, config, accountKey: createCollectionAccountKey(config, safeInput),
            proxySlotKey: createProxySlotLockKey(config) };
        try {
            assertCollectionAvailable(prepared);
        } catch {
            throw individualError("APP_COLLECTION_BUSY");
        }
        if (Array.from(activeRuns.values()).some(run => run.safeInput?.collectionMode === "individual" &&
            run.safeInput.mall === config.mall)) throw individualError("APP_COLLECTION_BUSY");
        archiveWorkerState.message = "";
        return launchCollection(prepared, undefined, undefined, clientSignal);
    } catch (error) {
        const safe = publicIndividualError(error);
        archiveWorkerState.message = `${source === "api" ? "API 요청" : "개별수집"} · ${safe.message}`;
        emitState();
        throw safe;
    }
}

async function executeIndividual(run, config, clientSignal) {
    const signal = clientSignal ? AbortSignal.any([run.controller.signal, clientSignal]) : run.controller.signal;
    const secrets = [config.accountId, config.accountPw, config.proxy?.username, config.proxy?.password];
    const sanitize = createSanitizer(secrets);
    const diagnostics = createCollectionDiagnostics({
        directory: path.join(environmentInfo.userDataDir, "collection-diagnostics"), runId: run.id, secrets,
    });
    let lastStage = "queued";
    let imageVerification;
    try {
        const product = await diagnostics.run(() => collectIndividual(run, config, { signal, onProgress: progress => {
            const { stage, message } = progress;
            lastStage = stage;
            if (progress.imageVerification) imageVerification = progress.imageVerification;
            updateRunProgress(run.id, { stage, message: sanitize(message) });
        } }));
        let imageResultState;
        let imageReviewSaveError = false;
        if (imageVerification?.issues.length) {
            try {
                const directory = path.join(config.baseOutDir, config.mall, run.id);
                const files = { imageReview: path.join(directory, "image-review.json") };
                await writeJsonAtomically(files.imageReview, { site: config.mall, productId: product.id, ...imageVerification });
                runResults.set(run.id, { directory, files });
                imageResultState = { outputDirectory: directory, files: createPublicFileState(files) };
            } catch (error) {
                imageReviewSaveError = true;
                diagnostics.record("image-review.save-failed", { error });
            }
        }
        const finishedAtMs = Date.now();
        const summary = { product, collectedProductCount: 1, imageVerification, imageReviewSaveError };
        updateRunState(run.id, { status: "completed", finishedAtMs, summary, ...imageResultState,
            progress: { stage: "completed", message: "상품을 확인하고 아카이브를 갱신했습니다.",
                elapsedMs: finishedAtMs - run.startedAtMs, elapsedText: formatMs(finishedAtMs - run.startedAtMs) } });
        return product;
    } catch (error) {
        const finishedAtMs = Date.now();
        const canceled = signal.aborted && error.code !== "CART_CLEANUP_INCOMPLETE";
        const safe = publicIndividualError(error);
        diagnostics.record("individual-collection-failed", { site: config.mall, productId: run.safeInput.productId,
            kind: run.safeInput.collectKind, lastStage, error });
        safe.lastStage = lastStage;
        const message = canceled ? "개별수집 요청을 취소했습니다." : safe.message;
        updateRunState(run.id, { status: canceled ? "canceled" : "failed", finishedAtMs, error: canceled ? "" : message,
            diagnosticLogPath: diagnostics.filePath,
            failure: canceled ? null : { code: safe.code, message, lastStage, stopAutoRepeat: true },
            progress: { stage: canceled ? "canceled" : "failed", message,
                elapsedMs: finishedAtMs - run.startedAtMs, elapsedText: formatMs(finishedAtMs - run.startedAtMs) } });
        throw safe;
    } finally {
        await diagnostics.flush();
        if (diagnostics.error) updateRunState(run.id, { diagnosticLogError: "진단 기록 파일을 저장하지 못했습니다." });
        releaseCollectionLease(run);
        activeRuns.delete(run.id);
        emitState();
        maybeQuitAfterWork();
    }
}

async function runDesktopRequest({ site, id, kind, account, proxy, signal }) {
    const job = await beginIndividual({ site, id, kind, account, proxy }, "api", signal);
    return job.result;
}

function setShippingAutoSend(enabled) {
    if (!shippingScheduler || !productUploadScheduler || archiveWorkerClosing) {
        throw Object.assign(new Error("운송정보 전송기가 준비되지 않았습니다."), { code: "APP_SHIPPING_UNAVAILABLE" });
    }
    return shippingScheduler.setEnabled(enabled);
}

async function requestDesktopAutoSignup(channel, input, { signal } = {}) {
    const contents = mainWindow?.webContents;
    if (!contents || contents.isDestroyed() || contents.getURL() !== APP_URL) {
        throw new Error("자동생성 화면에 연결할 수 없습니다.");
    }

    const timeout = AbortSignal.timeout(2000);
    const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
    deadline.throwIfAborted();

    const { port1, port2 } = new MessageChannelMain();
    const { promise, resolve, reject } = Promise.withResolvers();
    const abort = () => reject(deadline.reason);
    const unavailable = () => reject(new Error("자동생성 화면의 응답을 받지 못했습니다."));

    deadline.addEventListener("abort", abort, { once: true });
    port1.once("message", ({ data }) => resolve(data));
    port1.once("close", unavailable);
    port1.start();
    try {
        contents.postMessage(channel, input, [port2]);
        return await promise;
    } finally {
        deadline.removeEventListener("abort", abort);
        port1.removeListener("close", unavailable);
        port1.close();
    }
}

function refreshArchiveWorker() {
    if (archiveWorkerClosing) return Promise.resolve({ serverReady: false, workerConnected: false });
    if (!archiveWorkerRefresh) {
        archiveWorkerRefresh = (async () => {
            let status;
            try {
                desktopWorker ||= await startDesktopWorker({
                    collectProduct: runDesktopRequest,
                    shipping: {
                        setAutoSend: setShippingAutoSend,
                        collectAndSend: options => shippingScheduler.collectAndSend(options),
                    },
                    startAutoSignup: (input, options) => requestDesktopAutoSignup(CHANNELS.startAutoSignup, input, options),
                    stopAutoSignup: async options => {
                        const confirmed = await requestDesktopAutoSignup(CHANNELS.stopAutoSignup, null, options);
                        if (confirmed !== true) throw new Error("자동생성 중지를 확인할 수 없습니다.");
                    },
                    addTranslationRule: async (input, options) => {
                        const { rule, reapplied, retranslation } = await addProductTranslationRule(input, options);
                        return { rule, reapplied, retranslation };
                    },
                });
                status = await desktopWorker.getStatus();
            } catch {
                const backend = await getArchiveApiStatus().catch(() => ({}));
                status = { serverReady: Boolean(backend.serverReady), workerConnected: false };
            }
            if (status.serverReady !== archiveWorkerState.serverReady || status.workerConnected !== archiveWorkerState.workerConnected) {
                Object.assign(archiveWorkerState, { serverReady: status.serverReady, workerConnected: status.workerConnected });
                emitState();
            }
            return archiveWorkerState;
        })().finally(() => { archiveWorkerRefresh = null; });
    }
    return archiveWorkerRefresh;
}

async function stopArchiveWorker() {
    archiveWorkerClosing = true;
    clearInterval(archiveWorkerPoll);
    const pending = Array.from(activeRuns.values()).filter(run => run.individualPromise);
    for (const run of pending) run.controller.abort();
    await archiveWorkerRefresh;
    await Promise.allSettled([desktopWorker?.close(), ...pending.map(run => run.individualPromise)]);
}

/** 선택 계정과 작업 범위를 모두 검증한 뒤 실행을 등록한다. */
function startCollectionBatch(inputs) {
    if (!Array.isArray(inputs) || !inputs.length) {
        throw new Error("수집할 천유 계정을 선택하세요.");
    }
    const accountKeys = new Set();
    const proxySlotKeys = new Set();
    let first;
    const preparedRuns = inputs.map((input, index) => {
        const prepared = prepareCollection(input);
        const { safeInput, config, accountKey } = prepared;
        first ??= config;
        const sharesDataImpulse = index > 0 && first.collectionKind === "changes" && !first.saleStatusOnly &&
            [first.proxyProvider, config.proxyProvider].includes("dataimpulse");
        if (sharesDataImpulse) {
            if (config.proxyProvider !== first.proxyProvider || config.proxyProfileId !== first.proxyProfileId) {
                throw new Error("한 상품변동 작업에 참여하는 계정은 같은 DataImpulse 프록시를 선택하세요.");
            }
            config.proxy = first.proxy;
            prepared.proxySlotKey = createProxySlotLockKey(config);
        }
        const { proxySlotKey } = prepared;
        if (first.collectionKind === "changes") {
            if (config.collectionKind !== "changes" || config.changeType !== first.changeType ||
                config.headless !== first.headless || config.blockImages !== first.blockImages) {
                throw new Error("상품변동 계정은 같은 수집 유형과 브라우저 설정을 사용해야 합니다.");
            }
            if (first.saleStatusOnly) return prepared;
        } else if (config.collectionKind !== "inventory" || config.inventoryBest !== "popular" ||
            config.inventoryProductLimit !== first.inventoryProductLimit ||
            config.inventoryProductOffset !== index * first.inventoryProductLimit) {
            throw new Error("인기상품 계정별 수집 순위 범위가 올바르지 않습니다.");
        } else if (config.excludePreviousSurplusStock !== first.excludePreviousSurplusStock) {
            throw new Error("인기상품 계정은 같은 재고 여유상품 제외 설정을 사용해야 합니다.");
        }
        if (accountKeys.has(accountKey)) {
            const accountLabel = formatAccountLabel(config.mall, safeInput.accountName, config.accountId);
            throw new Error(`${accountLabel}이 중복 선택되었습니다.`);
        }
        if (proxySlotKey && proxySlotKeys.has(proxySlotKey) && !sharesDataImpulse) {
            throw new Error("계정별 프록시 세션을 확보하지 못했습니다.");
        }
        assertCollectionAvailable(prepared);
        accountKeys.add(accountKey);
        if (proxySlotKey) proxySlotKeys.add(proxySlotKey);
        return prepared;
    });
    if (first.saleStatusOnly) {
        // Saved account-based requests represent one public catalog scan.
        assertCollectionAvailable(preparedRuns[0]);
        return [launchCollection(preparedRuns[0])];
    }
    if (first.collectionKind === "changes") return [launchCollection(preparedRuns[0], preparedRuns)];
    // All shards and retries read the same starting observations.
    const popularSurplusSnapshot = first.excludePreviousSurplusStock ? readPopularSurplus() : undefined;
    // Retain the rejection for each worker while marking the promise handled immediately.
    popularSurplusSnapshot?.catch(() => {});
    return preparedRuns.map(prepared => launchCollection(prepared, undefined, popularSurplusSnapshot));
}

/** 실행 ID에 해당하는 수집 작업만 취소한다. */
function cancelCollection(payload) {
    const requestedRunId = String(
        typeof payload === "string" ? payload : payload?.runId || "",
    ).trim();
    const run = requestedRunId ? activeRuns.get(requestedRunId) : Array.from(activeRuns.values())
        .filter(candidate => runStates.get(candidate.id)?.status === "running")
        .sort((a, b) => b.startedAtMs - a.startedAtMs)[0];
    const current = run && runStates.get(run.id);
    // Files can be complete while the upload notification or final diagnostic flush is still pending.
    if (current?.status !== "running") {
        return cloneForRenderer(createPublicApplicationState());
    }

    if (run.id === activeOliveYoungCollection?.id) {
        cancelOliveYoungCollection();
        return cloneForRenderer(createPublicApplicationState());
    }

    updateRunState(run.id, {
        status: "canceling",
        progress: {
            ...current?.progress,
            stage: "canceling",
            message: "브라우저를 종료하고 수집을 취소하고 있습니다.",
        },
    });

    run.controller.abort();

    return cloneForRenderer(createPublicApplicationState());
}

/** 삭제 후 남은 완료 실행 중 가장 최근 실행 ID를 다시 계산한다. */
function refreshLatestCompletedRunId() {
    latestCompletedRunId =
        Array.from(runStates.values())
            .filter(
                (runState) =>
                    runState.status === "completed" &&
                    runResults.has(runState.id),
            )
            .sort(
                (a, b) =>
                    Number(b.finishedAtMs || b.startedAtMs || 0) -
                    Number(a.finishedAtMs || a.startedAtMs || 0),
            )[0]?.id || "";
}

/**
 * 완료·실패·취소된 실행을 실행 목록에서 제거한다.
 *
 * 결과 디렉터리와 실제 파일은 삭제하지 않는다.
 * Renderer가 더 이상 해당 실행을 표시하거나 저장 버튼으로 접근하지 않도록
 * 메모리 상태와 결과 경로 참조만 정리한다.
 */
function deleteRunFromList(payload) {
    const runId = String(
        typeof payload === "string" ? payload : payload?.runId || "",
    ).trim();

    if (!runId) {
        throw new Error("삭제할 실행 ID가 없습니다.");
    }

    if (activeRuns.has(runId)) {
        throw new Error(
            "실행 중인 작업은 목록에서 삭제할 수 없습니다. 먼저 실행을 취소하세요.",
        );
    }

    const runState = runStates.get(runId);

    if (!runState) {
        return cloneForRenderer(createPublicApplicationState());
    }

    if (["queued", "running", "canceling"].includes(runState.status)) {
        throw new Error(
            "실행 중인 작업은 목록에서 삭제할 수 없습니다. 먼저 실행을 취소하세요.",
        );
    }

    runStates.delete(runId);
    runResults.delete(runId);

    if (latestCompletedRunId === runId) {
        refreshLatestCompletedRunId();
    }

    emitState();

    return cloneForRenderer(createPublicApplicationState());
}

/**
 * Electron 특수 폴더를 순서대로 조회합니다.
 *
 * Windows의 문서 폴더가 삭제되거나 OneDrive 리디렉션,
 * 레지스트리 설정 문제 등으로 조회되지 않을 수 있으므로
 * 하나의 app.getPath() 실패가 앱 전체 실행을 막지 않게 합니다.
 */
function getAvailableSystemPath(pathNames) {
    for (const pathName of pathNames) {
        try {
            const systemPath = app.getPath(pathName);

            if (systemPath) {
                return systemPath;
            }
        } catch (error) {
            console.warn(
                `[PATH] '${pathName}' 경로를 가져오지 못했습니다:`,
                error.message,
            );
        }
    }

    /**
     * Electron 특수 폴더를 모두 가져오지 못했을 때의 최종 fallback입니다.
     */
    return (
        process.env.USERPROFILE ||
        process.env.HOME ||
        os.homedir() ||
        process.cwd()
    );
}

/**
 * 결과 파일 기본 저장 폴더를 반환합니다.
 *
 * Windows에서 Documents 특수 폴더 조회가 실패하는 환경을 고려해
 * 사용자 홈 폴더를 우선 사용합니다.
 */
function getDefaultOutputRoot() {
    const baseDirectory =
        process.env.USERPROFILE ||
        process.env.HOME ||
        os.homedir() ||
        getAvailableSystemPath([
            "downloads",
            "userData",
        ]);

    return path.resolve(
        baseDirectory,
        "MallCollector",
    );
}

/** CSV 개별 저장 대화상자의 기본 폴더를 반환합니다. */
function getDefaultDownloadRoot() {
    return getAvailableSystemPath([
        "downloads",
        "documents",
        "home",
        "userData",
    ]);
}

/** 실행별 결과 파일 유형을 검증하고 실제 경로를 반환한다. */
function getResultFile(fileType, runId = "") {
    if (!RESULT_FILE_TYPES[fileType]) {
        throw new Error(`지원하지 않는 결과 파일입니다: ${fileType}`);
    }

    const targetRunId =
        String(runId || "").trim() ||
        latestCompletedRunId;
    const resultInfo = runResults.get(targetRunId);
    const filePath = resultInfo?.files?.[fileType];

    if (!filePath || !isFile(filePath)) {
        throw new Error("해당 실행에서 저장할 결과 파일이 없습니다.");
    }

    return {
        runId: targetRunId,
        filePath,
        metadata: RESULT_FILE_TYPES[fileType],
    };
}

/** 실행별 결과 파일을 사용자가 선택한 경로로 복사한다. */
async function saveResultFile(payload) {
    const { filePath, metadata } = getResultFile(
        payload?.fileType,
        payload?.runId,
    );
    const extension = path.extname(metadata.defaultName).slice(1);

    const result = await dialog.showSaveDialog(mainWindow, {
        title: `${metadata.label} 저장`,
        defaultPath: path.resolve(
            getDefaultDownloadRoot(),
            metadata.defaultName,
        ),
        buttonLabel: "저장",
        filters: [
            {
                name: extension.toUpperCase(),
                extensions: [extension],
            },
        ],
    });

    if (result.canceled || !result.filePath) {
        return {
            canceled: true,
        };
    }

    if (path.resolve(result.filePath) !== path.resolve(filePath)) {
        await fs.promises.copyFile(filePath, result.filePath);
    }

    return {
        canceled: false,
        saved: true,
        fileName: path.basename(result.filePath),
    };
}

/** 로컬 Renderer 파일만 제공하는 custom protocol을 등록한다. */
function registerRendererProtocol() {
    protocol.handle(APP_SCHEME, (request) => {
        const requestUrl = new URL(request.url);
        const requestedPath =
            decodeURIComponent(requestUrl.pathname).replace(/^\/+/, "") ||
            "index.html";
        const resolvedPath = path.resolve(RENDERER_DIR, requestedPath);
        const relativePath = path.relative(RENDERER_DIR, resolvedPath);

        if (
            relativePath.startsWith("..") ||
            path.isAbsolute(relativePath)
        ) {
            return new Response("Not Found", {
                status: 404,
            });
        }

        return net.fetch(
            pathToFileURL(resolvedPath).toString(),
        );
    });
}

/** 앱에 필요한 IPC 채널을 한 번 등록한다. */
function registerIpcHandlers() {
    registerIpcHandler(CHANNELS.collectOliveYoung, runOliveYoungCollection);
    registerIpcHandler(CHANNELS.cancelOliveYoung, cancelOliveYoungCollection);
    registerIpcHandler(CHANNELS.collectCommerce, (input) => commerceCollector.run(input));
    registerIpcHandler(CHANNELS.openCommerceDirectory, async () => {
        const directory = commerceDirectory();
        await fs.promises.mkdir(directory, { recursive: true });
        const error = await shell.openPath(directory);
        if (error) throw new Error(error);
        return directory;
    });
    registerIpcHandler(CHANNELS.getBrands, () => brandCollector.snapshot());
    registerIpcHandler(CHANNELS.refreshBrands, (input) => brandCollector.refresh(input));
    registerIpcHandler(CHANNELS.collectBrands, (input) => brandCollector.collect(input));
    registerIpcHandler(CHANNELS.openBrandDirectory, async () => {
        const directory = brandCollector.snapshot().directory;
        await fs.promises.mkdir(directory, { recursive: true });
        const error = await shell.openPath(directory);
        if (error) throw new Error(error);
        return directory;
    });
    registerIpcHandler(CHANNELS.testConnection, (input) => connectionTester.run(input));
    registerIpcHandler(CHANNELS.openBrowserTest, input => browserTester.open(input));
    registerIpcHandler(CHANNELS.sendGmailTest, sendGmailTest);
    registerIpcHandler(CHANNELS.openGoogleSignup, () => shell.openExternal("https://accounts.google.com/signup"));
    registerIpcHandler(CHANNELS.testProductHtml, (input) => htmlProductTester.run(input));
    registerIpcHandler(CHANNELS.runOptionBarcodeCollection, runOptionBarcodeCollection);
    registerIpcHandler(CHANNELS.cancelOptionBarcodeCollection, () => {
        if (!activeOptionBarcodeCollection) return { canceled: false };
        activeOptionBarcodeCollection.controller.abort();
        return { canceled: true };
    });
    const testAccountStore = createTestAccountStore(environmentInfo.userDataDir, { safeStorage });
    let testSignupRunning = false;
    registerIpcHandler(CHANNELS.runTestAccountSignup, async (input = {}) => {
        if (testSignupRunning) throw new Error("천유 가입 테스트가 진행 중입니다.");
        testSignupRunning = true;
        try {
            testAccountStore.assertCanStoreRealAccount();
            const accounts = await testAccountStore.list();
            const proxyProfileId = String(input?.proxyProfileId || "").trim();
            if (!proxyProfileId) throw new Error("천유 계정 생성에 사용할 프록시를 선택하세요.");
            const proxyProfile = proxyProfileId
                ? ensureCredentialStore().getProxy(proxyProfileId)
                : null;
            if (proxyProfileId && !proxyProfile) throw new Error("선택한 프록시를 찾을 수 없습니다.");
            const result = await runTestAccountSignup(accounts.map(account => account.id), {
                signal: testAccountSignupShutdown.signal,
                proxy: requireProxy(proxyProfile, "천유 계정 생성"),
                diagnosticDirectory: path.join(environmentInfo.userDataDir, "signup-diagnostics"),
            });
            if (result.canceled) return result;
            const { id, pw } = await testAccountStore.add(result, { encryptPassword: true });
            return { id, pw };
        } finally {
            testSignupRunning = false;
        }
    });
    registerIpcHandler(CHANNELS.getDefaults, () => ({
        ...getPublicDefaults(
            process.env,
            selectedOutputRoot,
        ),
        app: {
            name: app.getName(),
            version: app.getVersion(),
            isPackaged: app.isPackaged,
        },
        outputDirectory: selectedOutputRoot,
        settingsDirectory: environmentInfo.userDataDir,
        userEnvPath: environmentInfo.userEnvPath,
        loadedEnvFiles: environmentInfo.loadedPaths,
        cheonyuRequestLimits: getCheonyuRequestLimits(),
        cheonyuRequestLimitBounds: CHEONYU_REQUEST_LIMIT_BOUNDS,
    }));

    registerIpcHandler(CHANNELS.getState, () =>
        cloneForRenderer(createPublicApplicationState()),
    );

    registerIpcHandler(CHANNELS.getCredentialProfiles, () =>
        ensureCredentialStore().getSummary(),
    );

    for (const method of ["saveShippingAccount", "deleteShippingAccount", "selectShippingAccount"]) {
        registerIpcHandler(CHANNELS[method], (payload) => {
            if (shippingScheduler?.getState().running) {
                throw new Error("운송정보 작업이 진행 중입니다. 완료 후 운송장 계정을 변경하세요.");
            }
            return ensureCredentialStore()[method](
                method === "saveShippingAccount" ? payload : payload?.id,
            );
        });
    }

    registerIpcHandler(CHANNELS.getUploadApiSettings, () =>
        loadUploadApiSettings(),
    );

    registerIpcHandler(CHANNELS.saveUploadApiSettings, (payload) =>
        saveUploadApiSettings(payload),
    );
    registerIpcHandler(CHANNELS.saveCheonyuRequestLimits, saveCheonyuRequestLimits);

    registerIpcHandler(CHANNELS.sendTestNotification, () =>
        sendTestNotification({ appVersion: app.getVersion() }),
    );

    registerIpcHandler(CHANNELS.getCollectionUploadLogs, (payload) =>
        listCollectionUploadLogs(getCollectionUploadLogRoot(), payload),
    );

    registerIpcHandler(
        CHANNELS.openCollectionUploadLogDirectory,
        async () => {
            const directory = getCollectionUploadLogRoot();
            await collectionUploadLogFs.mkdir(directory, {
                recursive: true,
            });
            const errorMessage = await shell.openPath(directory);

            if (errorMessage) throw new Error(errorMessage);

            return { directory };
        },
    );

    registerIpcHandler(CHANNELS.saveProxyProfile, (payload) =>
        ensureCredentialStore().saveProxy(payload),
    );

    registerIpcHandler(CHANNELS.deleteProxyProfile, (payload) =>
        ensureCredentialStore().deleteProxy(payload?.id),
    );

    registerIpcHandler(CHANNELS.saveOpenAiProfile, (payload) =>
        ensureCredentialStore().saveOpenAiKey(payload),
    );

    registerIpcHandler(CHANNELS.deleteOpenAiProfile, (payload) =>
        ensureCredentialStore().deleteOpenAiKey(payload?.id),
    );

    registerIpcHandler(CHANNELS.listTranslationRules, () => listTranslationRules());
    registerIpcHandler(CHANNELS.addTranslationRule, addProductTranslationRule);
    registerIpcHandler(CHANNELS.deleteTranslationRule, payload => manageTranslationRule(async () => {
        await deleteTranslationRule(payload?.id);
        return listTranslationRules();
    }));

    registerIpcHandler(CHANNELS.start, (input) =>
        startCollection(input),
    );
    registerIpcHandler(CHANNELS.startBatch, startCollectionBatch);
    registerIpcHandler(CHANNELS.setIndividualAccountRegistry, setIndividualAccountRegistry);

    registerIpcHandler(CHANNELS.cancel, (payload) =>
        cancelCollection(payload),
    );

    registerIpcHandler(CHANNELS.deleteRun, (payload) =>
        deleteRunFromList(payload),
    );

    registerIpcHandler(
        CHANNELS.uploadCartItems,
        uploadCartItems,
    );

    registerIpcHandler(
        CHANNELS.setShippingEnabled,
        async (payload) => {
            if (!shippingScheduler) {
                throw new Error("운송정보 전송기가 초기화되지 않았습니다.");
            }

            if (typeof payload?.collectionUploadEnabled === "boolean") {
                return productUploadScheduler.setEnabled(
                    payload.collectionUploadEnabled,
                );
            }

            return setShippingAutoSend(payload?.enabled === true);
        },
    );

    registerIpcHandler(
        CHANNELS.chooseOutputDirectory,
        async () => {
            const result = await dialog.showOpenDialog(mainWindow, {
                title: "수집 결과 저장 폴더 선택",
                defaultPath: selectedOutputRoot,
                buttonLabel: "이 폴더 사용",
                properties: [
                    "openDirectory",
                    "createDirectory",
                ],
            });

            if (!result.canceled && result.filePaths[0]) {
                selectedOutputRoot = path.resolve(
                    result.filePaths[0],
                );

                ensureDir(selectedOutputRoot);
            }

            return {
                canceled: result.canceled,
                outputDirectory: selectedOutputRoot,
            };
        },
    );

    registerIpcHandler(
        CHANNELS.saveResultFile,
        saveResultFile,
    );

    registerIpcHandler(
        CHANNELS.openResultDirectory,
        async (payload) => {
            const runId =
                String(payload?.runId || "").trim() ||
                latestCompletedRunId;
            const directory = runResults.get(runId)?.directory;

            if (!directory) {
                throw new Error("열 수 있는 결과 폴더가 없습니다.");
            }

            const error = await shell.openPath(directory);

            if (error) {
                throw new Error(error);
            }

            return {
                opened: true,
                runId,
            };
        },
    );

    registerIpcHandler(
        CHANNELS.showResultFile,
        (payload) => {
            const { filePath } = getResultFile(
                payload?.fileType,
                payload?.runId,
            );

            shell.showItemInFolder(filePath);

            return {
                opened: true,
            };
        },
    );

    registerIpcHandler(
        CHANNELS.openSettingsDirectory,
        async () => {
            ensureDir(environmentInfo.userDataDir);

            const error = await shell.openPath(
                environmentInfo.userDataDir,
            );

            if (error) {
                throw new Error(error);
            }

            return {
                opened: true,
            };
        },
    );
}

/** Electron 보안 기본값과 navigation 제한을 적용한다. */
function hardenSessionAndWindow(window) {
    session.defaultSession.setPermissionRequestHandler(
        (_webContents, _permission, callback) => {
            callback(false);
        },
    );

    session.defaultSession.setPermissionCheckHandler(
        () => false,
    );

    window.webContents.setWindowOpenHandler(() => ({
        action: "deny",
    }));

    window.webContents.on(
        "will-navigate",
        (event, targetUrl) => {
            if (!targetUrl.startsWith(`${APP_ORIGIN}/`)) {
                event.preventDefault();
            }
        },
    );
}

/** 메인 BrowserWindow를 생성한다. */
function createMainWindow() {
    mainWindow = new BrowserWindow({
        title: "쇼핑몰 상품 수집기",
        width: 1440,
        height: 1080,
        minWidth: 920,
        minHeight: 720,
        show: false,
        backgroundColor: "#f4f6fa",
        icon: path.resolve(
            __dirname,
            "..",
            "public",
            "assets",
            "icon.ico",
        ),
        webPreferences: {
            preload: path.resolve(
                __dirname,
                "preload.js",
            ),
            nodeIntegration: false,
            contextIsolation: true,
            // 최소화 상태에서도 일반·상세 반복 타이머를 정상 실행한다.
            backgroundThrottling: false,
            sandbox: true,
            webSecurity: true,
            allowRunningInsecureContent: false,
            devTools:
                process.env.ELECTRON_DEVTOOLS === "true" ||
                !app.isPackaged,
        },
    });

    const fakeChromeUA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

    mainWindow.webContents.setUserAgent(fakeChromeUA);
    console.log("현재 설정된 웹 브라우저 명찰:", mainWindow.webContents.getUserAgent());

    hardenSessionAndWindow(mainWindow);

    mainWindow.once("ready-to-show", () => {
        mainWindow.show();
    });

    mainWindow.webContents.on("render-process-gone", () => { registeredIndividualAccounts = null; });
    mainWindow.on("closed", () => {
        registeredIndividualAccounts = null;
        mainWindow = null;
    });

    mainWindow.on("close", (event) => {
        if (
            (activeRuns.size === 0 && !activeCartUpload && !activeOptionBarcodeCollection && !activeOliveYoungCollection) ||
            allowImmediateQuit
        ) {
            return;
        }

        /** prompt가 열려 있는 동안 반복 close 요청도 계속 차단한다. */
        event.preventDefault();

        if (closePromptOpen) {
            return;
        }

        closePromptOpen = true;

        void dialog
            .showMessageBox(mainWindow, {
                type: "warning",
                title: "수집 작업 실행 중",
                message: "수집을 취소하고 앱을 종료하시겠습니까?",
                detail:
                    "현재 Playwright 브라우저를 정상 종료한 뒤 앱을 닫습니다.",
                buttons: [
                    "수집 취소 후 종료",
                    "계속 사용",
                ],
                defaultId: 1,
                cancelId: 1,
                noLink: true,
            })
            .then(({ response }) => {
                if (response === 0) {
                    quitAfterRun = true;

                    for (const run of activeRuns.values()) {
                        run.controller.abort();
                    }

                    activeCartUpload?.controller?.abort();
                    activeOptionBarcodeCollection?.controller.abort();
                    maybeQuitAfterWork();
                }
            })
            .finally(() => {
                closePromptOpen = false;
            });
    });

    void mainWindow.loadURL(APP_URL);
}

/** Electron 앱을 초기화한다. */
async function bootstrap() {
    app.setAppUserModelId(
        "com.squirrel.MallCollector.MallCollector",
    );

    Menu.setApplicationMenu(null);

    collectionUploadLogRoot = getCollectionUploadLogRoot();
    // 대기 데이터 복구·재전송보다 먼저 오래된 로그를 정리해 공간을 확보한다.
    await cleanupResultUploadLogs(collectionUploadLogRoot);
    await collectionUploadLogFs.mkdir(collectionUploadLogRoot, {
        recursive: true,
    });
    setResultUploadLogRoot(collectionUploadLogRoot);
    collectionUploadLogCleanupTimer = setInterval(() => {
        void cleanupResultUploadLogs(collectionUploadLogRoot);
    }, RESULT_UPLOAD_LOG_CLEANUP_INTERVAL_MS);
    collectionUploadLogCleanupTimer.unref();

    loadUploadApiSettings();
    await loadCheonyuRequestLimits();

    credentialStore = createCredentialStore({
        safeStorage,
        userDataDir: environmentInfo.userDataDir,
        normalizeProxyCredentials,
    });

    selectedOutputRoot = resolveOutputDir(
        {},
        process.env,
        getDefaultOutputRoot(),
    );

    ensureDir(selectedOutputRoot);

    shippingScheduler =
        createShippingScheduler({
            /**
             * KSE 로그인 세션을 앱 사용자 데이터 폴더에 저장합니다.
             */
            profileDirectory: path.join(
                environmentInfo.userDataDir,
                "kse-profile",
            ),
            getAccount: () => ensureCredentialStore().getSelectedShippingAccount(),
            enqueue: records => productUploadScheduler.notifyShippingRecords(records),
            sendOnce: (records, options) => productUploadScheduler.sendShippingRecordsOnce(records, options),
            onEnabledChanged: enabled => productUploadScheduler.setShippingEnabled(enabled),

            onStateChanged: () => {
                emitState();
            },
        });

    productUploadScheduler = createProductUploadScheduler({
        statePath: path.join(environmentInfo.userDataDir, "product-upload-state.json"),
        onStateChanged: () => emitState(),
    });

    wonToYenRateScheduler =
        createWonToYenRateScheduler({
            onArchiveSaved: records => productUploadScheduler.notifyExchangeRates(records),
        });

    await initializeProductArchives().catch(error => console.error("[PRODUCT ARCHIVE]", error));
    await initializeShippingArchive().catch(error => console.error("[SHIPPING ARCHIVE]", error));
    await productUploadScheduler.start();
    registerRendererProtocol();
    registerIpcHandlers();
    createMainWindow();
    void refreshArchiveWorker();
    archiveWorkerPoll = setInterval(() => void refreshArchiveWorker(), 5_000);
    archiveWorkerPoll.unref();

    shippingScheduler.start();
    wonToYenRateScheduler.start();
}

const isSquirrelStartup = require(
    "electron-squirrel-startup",
);

if (isSquirrelStartup) {
    app.quit();
} else {
    const hasSingleInstanceLock =
        app.requestSingleInstanceLock();

    if (!hasSingleInstanceLock) {
        app.quit();
    } else {
        app.on("second-instance", () => {
            if (!mainWindow) return;

            if (mainWindow.isMinimized()) {
                mainWindow.restore();
            }

            mainWindow.show();
            mainWindow.focus();
        });

        app
            .whenReady()
            .then(bootstrap)
            .catch((error) => {
                console.error("[BOOTSTRAP FATAL]", error);

                dialog.showErrorBox(
                    "Mall Collector 실행 오류",
                    [
                        "앱 초기화 중 오류가 발생했습니다.",
                        "",
                        error.message,
                        "",
                        "문서 또는 다운로드 폴더 설정을 확인해 주세요.",
                    ].join("\n"),
                );

                app.quit();
            });

        app.on("activate", () => {
            if (!mainWindow) {
                createMainWindow();
            }
        });

        let browserTestShutdownStarted = false;
        let browserTestShutdownComplete = false;
        app.on("before-quit", event => {
            if (browserTestShutdownComplete) return;
            event.preventDefault();
            if (browserTestShutdownStarted) return;
            browserTestShutdownStarted = true;
            testAccountSignupShutdown.abort();
            translationRuleShutdown.abort();
            const optionBarcodeCollection = activeOptionBarcodeCollection;
            optionBarcodeCollection?.controller.abort();
            const oliveYoungCollection = activeOliveYoungCollection?.promise;
            cancelOliveYoungCollection();
            void commerceCollector.close().catch(() => {});
            void brandCollector.close().catch(() => {});
            void connectionTester.close();
            htmlProductTester.close();
            clearInterval(collectionUploadLogCleanupTimer);
            shippingScheduler?.stop();
            productUploadScheduler?.stop();
            wonToYenRateScheduler?.stop();
            void Promise.allSettled([
                stopArchiveWorker(), browserTester.close(), optionBarcodeCollection?.promise, oliveYoungCollection,
                activeTranslationRuleOperation,
            ]).then(() => {
                browserTestShutdownComplete = true;
                app.quit();
            });
        });

        app.on("window-all-closed", () => {
            if (process.platform !== "darwin") {
                app.quit();
            }
        });
    }
}
