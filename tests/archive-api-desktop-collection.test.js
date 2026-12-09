const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createHash } = require("node:crypto");
const { createSanitizer } = require("../src/utils/collection-diagnostics");
const { prepareIndividual, individualAccountRegistry, matchIndividualRequest, individualError, publicIndividualError } = require("../electron/individual-collection");
const { requireProxy } = require("../src/utils/required-proxy");
const source = fs.readFileSync(path.join(__dirname, "../electron/main.js"), "utf8");
const selected = { localCredentialId: "registered-test", accountId: "test-member", accountPw: "test-secret",
    accountName: "테스트용", accountMall: "cheonyu", proxyProfileId: "test-proxy" };
const request = { mall: "cheonyu", collectionMode: "individual", productId: "001", collectKind: "stock", ...selected };
const validRequest = { ...request, productId: "101" };
const profile = { cheonyuProxyServer: "http://127.0.0.1:9001", cheonyuProxyUsername: "proxy-login",
    cheonyuProxyPassword: "proxy-secret", cheonyuProxyProfileId: "test-proxy", cheonyuProxyProvider: "other" };
const savedProxy = { id: profile.cheonyuProxyProfileId, name: "프록시", provider: "other",
    server: profile.cheonyuProxyServer, username: profile.cheonyuProxyUsername, password: profile.cheonyuProxyPassword };
const selectedCredentials = { id: selected.accountId, password: selected.accountPw };
const remoteRequest = { site: "cheonyu", id: "101", kind: "info",
    proxy: { server: "127.0.0.1:9001/", username: savedProxy.username, password: savedProxy.password } };

test("개별 수집은 결과 폴더에 이미지 점검 기록을 저장하고 기록 저장 오류는 수집 실패로 처리하지 않는다", async () => {
    const product = { id: "1000002644" };
    const imageVerification = { issues: [{ status: "duplicate" }] };
    const config = { mall: "ccdome", baseOutDir: path.resolve("results") };
    const run = { id: "image-review", startedAtMs: Date.now(), controller: new AbortController() };
    const directory = path.join(config.baseOutDir, config.mall, run.id);
    const expected = path.join(directory, "image-review.json");
    const records = [], states = [], writes = [], runResults = new Map();
    let failWrite = false;
    const execute = vm.runInNewContext(
        `(${source.match(/^async function executeIndividual\([^]*?^\}/m)[0]})`,
        {
            path, environmentInfo: { userDataDir: "." }, createSanitizer, runResults,
            createCollectionDiagnostics: () => ({
                run: task => task(), record: event => records.push(event), flush: async () => {},
            }),
            collectIndividual: async (_run, _config, { onProgress }) => {
                onProgress({ stage: "image-verification", message: "확인", imageVerification });
                return product;
            },
            async writeJsonAtomically(file, details) {
                writes.push([file, details.productId]);
                if (failWrite) throw new Error("disk error");
            },
            updateRunProgress() {}, updateRunState: (_id, state) => states.push(state),
            createPublicFileState: files => files, formatMs: String, releaseCollectionLease() {},
            activeRuns: new Map(), emitState() {}, maybeQuitAfterWork() {},
        },
    );
    assert.equal(await execute(run, config), product);
    assert.deepEqual(writes, [[expected, product.id]]);
    assert.equal(runResults.get(run.id).directory, directory);
    assert.equal(states.at(-1).status, "completed");
    failWrite = true;
    assert.equal(await execute(run, config), product);
    assert.equal(states.at(-1).status, "completed");
    assert.equal(states.at(-1).summary.imageReviewSaveError, true);
    assert.deepEqual(records, ["image-review.save-failed"]);
});

function fixture({ connected = true, proxyProfile = savedProxy } = {}) {
    const events = [];
    const jobs = [];
    const completion = Promise.withResolvers();
    let sequence = 0;
    const context = vm.createContext({
        individualAccountRegistry, matchIndividualRequest, prepareIndividual, individualError, publicIndividualError,
        requireProxy, createSanitizer, createHash,
        path: require("node:path"), environmentInfo: { userDataDir: "." },
        createCollectionDiagnostics: () => ({ run: task => task(), record() {}, async flush() {} }),
        AbortSignal: { any: AbortSignal.any, timeout() { assert.fail("no job-wide collection deadline"); } },
        AbortController, clearInterval, registeredIndividualAccounts: null,
        archiveWorkerState: { serverReady: false, workerConnected: false, message: "" }, desktopWorker: null,
        archiveWorkerPoll: null, archiveWorkerRefresh: null, archiveWorkerClosing: false, quitAfterRun: false,
        startDesktopWorker: async ({ collectProduct }) => ({
            collectProduct, getStatus: async () => ({ serverReady: connected, workerConnected: connected }), close: async () => {},
        }),
        setShippingAutoSend() {},
        getArchiveApiStatus: async () => ({ serverReady: false, workerConnected: false }),
        activeRuns: new Map(), runStates: new Map(), cartAccountLocks: new Map(), collectionAccountLocks: new Map(),
        activeOptionBarcodeCollection: null, activeCartUpload: null, selectedOutputRoot: ".", createRunId: () => String(++sequence),
        ensureCredentialStore: () => ({ getProxies: () => [proxyProfile], getProxy: id => {
            assert.equal(id, selected.proxyProfileId); return proxyProfile;
        } }),
        createPublicFileState: () => ({}), cloneForRenderer: structuredClone, emitState() {}, maybeQuitAfterWork() {},
        formatMs: String, formatAccountLabel: () => "", formatProxySlotLockLabel: () => "",
        collectIndividual(run, config, { signal, onProgress }) {
            jobs.push({ run, config, signal });
            onProgress({ stage: "search", message: `검색 ${config.accountPw}` });
            signal.addEventListener("abort", () => completion.reject(signal.reason), { once: true });
            return completion.promise;
        },
        updateRunState(id, patch) { context.runStates.set(id, { ...context.runStates.get(id), ...patch }); events.push(patch); },
        updateRunProgress(id, progress) { context.updateRunState(id, { progress }); },
    });
    for (const name of ["normalizeRunInput", "createPublicRunRequest", "createAccountLockKey", "createCollectionAccountKey",
        "createProxySlotLockKey", "assertCollectionAvailable", "findActiveRunByAccountKey", "findActiveRunByProxySlotKey",
        "lockCollectionAccount", "releaseCollectionLease", "launchCollection", "startCollection", "setIndividualAccountRegistry", "resolveProxyProfileInput",
        "beginIndividual", "executeIndividual", "runDesktopRequest", "refreshArchiveWorker", "stopArchiveWorker"]) {
        vm.runInContext(source.match(new RegExp(`^(?:async )?function ${name}\\([^]*?^\\}`, "m"))[0], context);
    }
    return { app: context, events, jobs, completion };
}

test("개별수집은 등록된 프로필을 고정하고 누락된 계정·프록시와 잘못된 ID를 거부한다", () => {
    assert.throws(() => prepareIndividual(request, () => profile, "."), { statusCode: 400 });
    for (const [field, code] of [["accountPw", "APP_ACCOUNT_REQUIRED"], ["proxyProfileId", "APP_PROXY_REQUIRED"]]) {
        assert.throws(() => prepareIndividual({ ...validRequest, [field]: "" }, () => profile, "."), { code });
    }
    const resolve = () => ({ ...profile, cheonyuProxyProvider: "decodo", cheonyuProxyServer: "http://gate.decodo.com:7000" });
    const first = prepareIndividual(validRequest, resolve, ".");
    const next = prepareIndividual(validRequest, resolve, ".");
    assert.deepEqual(first.proxy, next.proxy);
    assert.ok(first.proxy.username.includes("session"));
    assert.deepEqual(next.proxyRotation, []);
});

test("API와 앱이 동일한 실행과 계정 잠금을 사용하고 공개 실행 상태에서 인증 정보를 제거한다", async () => {
    const { app, completion, jobs, events } = fixture();
    app.setIndividualAccountRegistry([{ ...selected, accountMall: "ccdome", accountPw: "other" },
        { ...selected, accountName: selected.accountId }]);
    const remote = app.runDesktopRequest({ ...remoteRequest, showBrowser: false, blockImages: false, proxyProfileId: "ignore" });
    assert.equal(app.activeRuns.size, 1);
    assert.equal(jobs[0].config.accountId, selected.accountId);
    assert.equal(jobs[0].config.proxy.password, profile.cheonyuProxyPassword);
    assert.equal(jobs[0].config.showBrowser, true);
    assert.equal(Object.hasOwn(jobs[0].run.safeInput, "accountPw"), false);
    assert.equal(Object.hasOwn(jobs[0].run.safeInput, "accountId"), false);
    assert.equal(jobs[0].config.headless, false);
    assert.equal(jobs[0].config.blockImages, true);
    assert.equal(app.runStates.get("1").request.source, "api");
    assert.equal(app.runStates.get("1").request.collectionMode, "individual");
    assert.equal(app.runStates.get("1").request.productId, "101");
    assert.equal(app.runStates.get("1").request.browserMode, "show-no-images");
    const publicState = JSON.stringify([...events, app.runStates.get("1")]);
    for (const sensitive of [selected.accountId, selected.accountPw, savedProxy.server, savedProxy.username, savedProxy.password]) {
        assert.ok(!publicState.includes(sensitive));
    }
    await assert.rejects(app.startCollection(validRequest), { code: "APP_COLLECTION_BUSY", statusCode: 409 });
    assert.equal(jobs.length, 1);
    completion.resolve({ sourceMall: "cheonyu", id: "101", stockQuantity: 0 });
    assert.equal((await remote).stockQuantity, 0);
    assert.equal(app.activeRuns.size, 0);
    assert.equal(app.collectionAccountLocks.size, 0);
    assert.equal(app.runStates.get("1").summary.product.stockQuantity, 0);
});

test("앱 직접 실행과 API 요청은 등록된 DataImpulse 프로필에서 각 실행용 포트를 받는다", async () => {
    const proxyProfile = { ...savedProxy, provider: "dataimpulse", server: "http://gw.dataimpulse.com:823" };
    const { app, completion, jobs } = fixture({ proxyProfile });
    app.setIndividualAccountRegistry([selected]);
    await app.refreshArchiveWorker();
    await app.startCollection(validRequest);
    completion.resolve({ id: "101" });
    await jobs[0].run.individualPromise;
    await app.runDesktopRequest({ ...remoteRequest, proxy: { ...remoteRequest.proxy, server: proxyProfile.server } });
    assert.equal(jobs.length, 2);
    const [manual, api] = jobs.map(({ config }) => config.proxy);
    assert.notEqual(manual.server, api.server);
    for (const proxy of [manual, api]) {
        const port = Number(new URL(proxy.server).port);
        assert.ok(port >= 10000 && port <= 20000);
        assert.match(proxy.username, /__sessttl\.60$/);
    }
});

test("천유 API는 요청마다 최신 등록 계정을 읽고 천유에서 사용할 수 없는 계정을 건너뛴다", async () => {
    const { app, jobs, completion } = fixture();
    const latest = { ...selected, localCredentialId: "latest-common", accountId: "latest-member",
        accountPw: "latest-secret", accountMall: "" };
    const ccdome = { ...selected, localCredentialId: "ccdome-only", accountMall: "ccdome" };
    const incomplete = { ...selected, localCredentialId: "no-password", accountPw: "" };

    app.setIndividualAccountRegistry([selected]);
    const first = app.runDesktopRequest({ ...remoteRequest, kind: "stock" });
    completion.resolve({ id: "101" });
    await first;
    assert.equal(jobs[0].config.accountId, selected.accountId);

    app.setIndividualAccountRegistry([selected, latest, ccdome, incomplete]);
    await app.runDesktopRequest({ ...remoteRequest, account: selectedCredentials });
    assert.equal(jobs[1].config.accountId, latest.accountId);
    assert.equal(jobs[1].config.accountPw, latest.accountPw);
    assert.equal(jobs[1].config.accountMall, "");

    app.setIndividualAccountRegistry([ccdome, incomplete]);
    await assert.rejects(app.runDesktopRequest(remoteRequest), { code: "APP_ACCOUNT_REQUIRED", statusCode: 503 });
    assert.equal(jobs.length, 2);
});

test("과자생각 API는 앱에 등록된 해당 사이트의 계정 ID와 비밀번호를 확인한다", async () => {
    const { app, jobs } = fixture();
    const check = async (patch, code) => {
        const request = { ...remoteRequest, site: "ccdome", account: selectedCredentials, ...patch };
        await assert.rejects(app.runDesktopRequest(request), { code, statusCode: 403 });
        assert.equal(jobs.length, 0);
    };
    app.setIndividualAccountRegistry([selected]);
    await check({}, "APP_ACCOUNT_MISMATCH");
    app.setIndividualAccountRegistry([{ ...selected, accountMall: "" }]);
    await check({ account: { id: selected.accountId, password: "incorrect" } }, "APP_ACCOUNT_MISMATCH");
    await check({ account: { id: "unregistered", password: selected.accountPw } }, "APP_ACCOUNT_MISMATCH");
    app.setIndividualAccountRegistry([]);
    await check({}, "APP_ACCOUNT_MISMATCH");
});

test("천유 API는 요청한 프록시를 앱에 등록된 프록시와 대조한다", async () => {
    const { app, jobs } = fixture();
    app.setIndividualAccountRegistry([selected]);
    for (const [key, value] of [["server", "127.0.0.1:9002"], ["username", "different"], ["password", "different"]]) {
        const request = { ...remoteRequest, proxy: { ...remoteRequest.proxy, [key]: value } };
        await assert.rejects(app.runDesktopRequest(request), { code: "APP_PROXY_MISMATCH", statusCode: 403 });
    }
    assert.equal(jobs.length, 0);
});

test("과자생각 API는 선택 프록시로 실행하고 공통 계정을 사용할 수 있다", async () => {
    for (const proxy of [undefined, remoteRequest.proxy]) {
        const { app, jobs, completion } = fixture();
        app.setIndividualAccountRegistry([{ ...selected, accountMall: "" }]);
        const result = app.runDesktopRequest({ ...remoteRequest, site: "ccdome", account: selectedCredentials, proxy });
        const { config, run } = jobs[0];
        assert.equal(config.proxy?.server, proxy && savedProxy.server);
        assert.equal(config.proxy?.password, proxy && savedProxy.password);
        assert.equal(config.blockImages, true);
        if (proxy) {
            const cheonyuLock = app.createProxySlotLockKey({ ...config, mall: "cheonyu" });
            assert.equal(run.proxySlotKey, cheonyuLock);
            assert.ok(cheonyuLock);
        } else {
            assert.equal(run.proxySlotKey, "");
        }
        completion.resolve({ id: "101" });
        assert.equal((await result).id, "101");
    }
});

test("앱 요청은 백엔드가 끊기면 시작을 거부하고 API 요청의 설정 누락을 화면 상태로 남긴다", async () => {
    const { app, jobs } = fixture({ connected: false });
    await assert.rejects(app.startCollection(validRequest), { code: "APP_BACKEND_UNAVAILABLE", statusCode: 503 });
    assert.match(app.archiveWorkerState.message, /API 서버/);
    await assert.rejects(app.runDesktopRequest({ site: "cheonyu", id: "101", kind: "stock" }), { code: "APP_ACCOUNT_REQUIRED" });
    assert.match(app.archiveWorkerState.message, /API 요청.*계정/);
    assert.equal(jobs.length, 0);
});

test("앱 종료 시 직접 시작한 작업도 취소하고 실행 잠금과 작업자를 정리한다", async () => {
    const { app } = fixture();
    const state = await app.startCollection(validRequest);
    assert.equal(state.request.source, "app");
    await app.stopArchiveWorker();
    assert.equal(app.runStates.get(state.id).status, "canceled");
    assert.equal(app.collectionAccountLocks.size, 0);
    assert.equal(app.activeRuns.size, 0);
});
