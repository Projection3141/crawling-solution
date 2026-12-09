const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");
const { classifyCollectionFailure } = require("../src/utils/collection-failure");
const { createHash } = require("node:crypto");
const { getRetryAccounts, createRetryConfig, runWithAccountRetry } = require("../electron/collection-retry");

const mainSource = fs.readFileSync(path.join(__dirname, "../electron/main.js"), "utf8");
const start = mainSource.indexOf("async function executeCollection(");
const source = mainSource.slice(start, mainSource.indexOf("/** 새 수집 작업", start));

function fixture(collect, { loggerError = null, retryAccounts = [], workers, onUpload, config = {} } = {}) {
  const run = { id: "fixture-run", startedAtMs: Date.now(), controller: new AbortController(), accountKey: "account", openAi: { apiKey: "test-api-secret" }, safeInput: { retryAccounts }, workers };
  const runStates = new Map([[run.id, { progress: {}, files: {}, status: "running",
    request: { workerAccounts: workers?.map(worker => worker.config.accountName || worker.config.accountId) } }]]);
  const activeRuns = new Map([[run.id, run]]);
  const runResults = new Map();
  const collectionAccountLocks = new Map([[run.accountKey, {}], ...(workers || []).map(worker => [worker.accountKey, {}])]);
  const events = [];
  let options;
  let wrapped = false;
  let flushed = false;
  let notified = 0;
  const sandbox = {
    path, console, Date, classifyCollectionFailure, createHash, getRetryAccounts, createRetryConfig,
    runWithAccountRetry: options => runWithAccountRetry({ ...options, wait: async () => {} }),
    process: { env: {} }, cartAccountLocks: new Map(), activeCartUpload: null, activeOptionBarcodeCollection: null,
    environmentInfo: { userDataDir: path.resolve("fixture-user-data") },
    app: { getPath() { throw new Error("should use loaded environment user directory"); } },
    activeRuns, runStates, runResults, collectionAccountLocks,
    createCollectionDiagnostics(value) {
      options = value;
      return {
        filePath: path.join(value.directory, `${value.runId}.jsonl`),
        error: loggerError,
        async run(task) { wrapped = true; return task(); },
        record(event, details) { events.push({ event, details }); },
        async flush() { flushed = true; },
      };
    },
    runCollection: collect,
    updateRunState(id, patch) { runStates.set(id, { ...runStates.get(id), ...patch }); },
    updateRunProgress(id, progress) { const state = runStates.get(id); state.progress = { ...state.progress, ...progress }; },
    createPublicFileState(files) { return { details: { available: Boolean(files?.details) } }; },
    formatMs: String,
    getErrorMessage: (error) => error.message,
    isAbortError: (error) => error.name === "AbortError",
    activeOliveYoungCollection: null,
    createPublicApplicationState: () => ({ runs: [...runStates.values()] }), cloneForRenderer: structuredClone,
    productUploadScheduler: { async notifyCollectionCompleted() { notified++; await onUpload?.(); } },
    emitState() {}, maybeQuitAfterWork() {}, latestCompletedRunId: "",
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  for (const name of ["createAccountLockKey", "lockCollectionAccount", "findActiveRunByAccountKey",
    "createProxySlotLockKey", "findActiveRunByProxySlotKey", "createPublicRunRequest", "cancelCollection"]) {
    vm.runInContext(mainSource.match(new RegExp(`^function ${name}\\([^]*?^\\}`, "m"))[0], sandbox);
  }
  return {
    run: () => sandbox.executeCollection(run, {
      mall: "cheonyu", accountId: "test-account", accountPw: "test-password", accountName: "선택 계정",
      proxy: { username: "proxy-user", password: "proxy-password" },
      proxyRotation: [{ proxy: { username: "other-user", password: "other-password" } }],
      ...config,
    }),
    state: () => runStates.get(run.id),
    cancel: () => sandbox.cancelCollection(run.id),
    inspect: () => ({ options, wrapped, flushed, notified, events, activeRuns, collectionAccountLocks, runResults }),
  };
}

test("public sold-out scans preserve saved pages and fail without switching accounts", async () => {
  const directory = path.resolve("sold-out-partial");
  let calls = 0;
  const app = fixture(async (_, { runId, onWorkerLoginTimeout, onProgress }) => {
    calls++;
    assert.equal(runId, "fixture-run");
    assert.equal(onWorkerLoginTimeout, undefined);
    onProgress({ savedCheckpoint: { outputDirectory: directory, files: { result: path.join(directory, "result.json") }, savedPages: [1] } });
    throw new Error("second list page failed");
  }, {
    config: { saleStatusOnly: true, anonymousCollection: true, accountId: "", accountPw: "" },
    retryAccounts: [{ accountId: "unused", accountPw: "unused-secret" }],
  });
  await app.run();
  assert.equal(calls, 1);
  assert.equal(app.state().status, "failed");
  assert.equal(app.state().error, "second list page failed");
  assert.equal(app.state().outputDirectory, directory);
  assert.equal(app.inspect().notified, 0);
});

test("parallel login timeout chooses an idle account without replaying saved pages", async () => {
  const workers = ["first", "busy"].map(id => ({ accountKey: `cheonyu:login:${id}`, safeInput: {},
    config: { mall: "cheonyu", accountId: id, accountPw: `${id}-secret`, accountName: id,
      collectionKind: "changes", changeType: "restock30" } }));
  const directory = path.resolve("group-timeout-results");
  const timeout = Object.assign(new Error("login exceeded 60 seconds"), { code: "SITE_LOGIN_TIMEOUT" });
  let calls = 0;
  const app = fixture(async (_, { onWorkerLoginTimeout, workerConfigs, onProgress }) => {
    calls++;
    onProgress({ savedCheckpoint: { outputDirectory: directory, files: { result: path.join(directory, "result.json") }, savedPages: [1] } });
    const next = await onWorkerLoginTimeout(0, timeout);
    assert.equal(next.accountId, "spare");
    assert.equal(next.changeType, "restock30");
    assert.equal(workerConfigs[0].accountId, "spare");
    assert.equal(workerConfigs[1].accountId, "busy");
    assert.equal(app.inspect().collectionAccountLocks.has("cheonyu:login:first"), false);
    assert.equal(app.inspect().collectionAccountLocks.has("cheonyu:login:spare"), true);
    assert.equal(app.inspect().collectionAccountLocks.has("cheonyu:login:busy"), true);
    assert.equal(app.state().request.workerAccounts[0], "Spare account");
    assert.equal(app.state().progress.savedCheckpoint.savedPages[0], 1);
    return { files: { inventory: path.join(directory, "inventory.csv") }, payload: { summary: {} } };
  }, { workers, retryAccounts: [
    { accountId: "first", accountPw: "first-secret" },
    { accountId: "busy", accountPw: "busy-secret" },
    { accountId: "spare", accountPw: "spare-secret", accountName: "Spare account" },
  ] });
  // Exclude the fixture's .env-like initial account from this test's candidate pool.
  app.inspect().collectionAccountLocks.set("cheonyu:login:test-account", {});
  await app.run();
  assert.equal(calls, 1);
  assert.equal(app.state().status, "completed");
  assert.equal(app.state().retryHistory.length, 1);
  assert.equal(app.state().retryHistory[0].outputDirectory, directory);
  assert.ok(app.inspect().options.secrets.includes("spare-secret"));
  assert.equal(app.inspect().collectionAccountLocks.size, 2, "only unrelated fixture leases remain");
});

test("parallel login timeout fails clearly when all other accounts are in use", async () => {
  const workers = ["test-account", "busy"].map(id => ({ accountKey: `cheonyu:login:${id}`, safeInput: {},
    config: { mall: "cheonyu", accountId: id, accountPw: `${id}-secret` } }));
  const app = fixture(async (_, { onWorkerLoginTimeout }) => {
    await onWorkerLoginTimeout(0, Object.assign(new Error("login exceeded 60 seconds"), { code: "SITE_LOGIN_TIMEOUT" }));
  }, { workers, retryAccounts: [{ accountId: "busy", accountPw: "busy-secret" }] });
  await app.run();
  assert.equal(app.state().status, "failed");
  assert.equal(app.state().failure.code, "SITE_LOGIN_TIMEOUT");
  assert.equal(app.state().failure.stopAutoRepeat, true);
  assert.match(app.state().error, /미사용 계정이 없습니다/);
});

test("one failed product-change group preserves pages and releases every selected account", async () => {
  const workers = ["account", "secondary"].map(accountKey => ({ accountKey,
    config: { accountId: accountKey, accountPw: `${accountKey}-secret` } }));
  const directory = path.resolve("fixture-group-results");
  let calls = 0;
  const app = fixture(async (_, { workerConfigs, onProgress }) => {
    calls++;
    assert.deepEqual(Array.from(workerConfigs, worker => worker.accountId), ["account", "secondary"]);
    onProgress({ savedCheckpoint: { outputDirectory: directory, files: { result: path.join(directory, "result.json") }, savedPages: [1, 11] } });
    throw Object.assign(new Error("HTTP 403"), { code: "SITE_ACCESS_BLOCKED" });
  }, { workers });
  await app.run();
  assert.equal(calls, 1);
  assert.equal(app.state().status, "failed");
  assert.equal(app.state().failure.stopAutoRepeat, true);
  assert.equal(app.state().outputDirectory, directory);
  assert.deepEqual(app.state().progress.savedCheckpoint.savedPages, [1, 11]);
  assert.equal(app.inspect().collectionAccountLocks.size, 0);
  assert.ok(app.inspect().options.secrets.includes("secondary-secret"));
});

test("installed-run failure preserves durable page checkpoint and diagnostic path", async () => {
  const directory = path.resolve("fixture-results");
  const checkpoint = { phase: "detail", pageStart: 1, pageEnd: 10, savedThroughPage: 3, savedPages: [1, 2, 3], outputDirectory: directory, files: { details: path.join(directory, "details.csv") } };
  const app = fixture(async (_, { onProgress }) => {
    onProgress({ savedCheckpoint: checkpoint, stage: "detail-checkpoint" });
    onProgress({ stage: "detail", currentPage: 4 });
    throw new Error("fixture page 4 failure");
  });
  await app.run();
  const state = app.state();
  const info = app.inspect();
  assert.equal(state.status, "failed");
  assert.equal(state.outputDirectory, directory);
  assert.equal(state.files.details.available, true);
  assert.equal(state.progress.savedCheckpoint.savedThroughPage, 3);
  assert.match(state.error, /재시도할 다른 계정이 없습니다/);
  assert.equal(state.retryHistory[0].error, "fixture page 4 failure");
  assert.equal(path.dirname(state.diagnosticLogPath), path.join(path.resolve("fixture-user-data"), "collection-diagnostics"));
  assert.equal(info.wrapped, true);
  assert.equal(info.flushed, true);
  assert.equal(info.notified, 0);
  assert.equal(info.activeRuns.size, 0);
  assert.equal(info.collectionAccountLocks.size, 0);
  assert.equal(info.events.at(-1).event, "run.failed");
  assert.ok(info.options.secrets.includes("other-password"));
  assert.ok(info.options.secrets.includes("test-api-secret"));
});

test("failure before checkpoint does not claim saved results; logging error is nonfatal", async () => {
  const app = fixture(async () => { throw new Error("login failed"); }, { loggerError: new Error("disk denied") });
  await app.run();
  assert.equal(app.state().status, "failed");
  assert.equal(app.state().outputDirectory, "");
  assert.equal(app.state().files.details.available, false);
  assert.equal(app.state().progress.savedCheckpoint, undefined);
  assert.match(app.state().diagnosticLogError, /저장하지 못/);
  assert.equal(app.inspect().activeRuns.size, 0);
});

test("a raw list checkpoint after an archived cycle preserves the completed result file on failure", async () => {
  const directory = path.resolve("fixture-mixed-checkpoints");
  const resultFile = path.join(directory, "result.json");
  const listFile = path.join(directory, "list-checkpoint.json");
  const app = fixture(async (_, { onProgress }) => {
    onProgress({ stage: "cycle-archived", savedCheckpoint: {
      phase: "general", pageStart: 1, pageEnd: 30,
      savedThroughPage: 14, savedPages: Array.from({ length: 14 }, (_, index) => index + 1),
      outputDirectory: directory, files: { result: resultFile },
    } });
    onProgress({ stage: "list-page-saved", savedCheckpoint: {
      phase: "list", dataKind: "raw-list", inventoryComplete: false, detailComplete: false,
      pageStart: 1, pageEnd: 30, savedThroughPage: 15,
      savedPages: Array.from({ length: 15 }, (_, index) => index + 1),
      outputDirectory: directory, files: { listCheckpoint: listFile },
    } });
    throw new Error("page.goto: net::ERR_TUNNEL_CONNECTION_FAILED at page 16");
  });
  await app.run();
  const state = app.state();
  const savedResult = app.inspect().runResults.get("fixture-run");
  assert.equal(state.status, "failed");
  assert.equal(state.outputDirectory, directory);
  assert.equal(savedResult.directory, directory);
  assert.equal(savedResult.files.result, resultFile, "new raw-only saves must retain the earlier final result path");
  assert.equal(savedResult.files.listCheckpoint, listFile);
  assert.equal(state.progress.savedCheckpoint.phase, "list");
  assert.equal(state.progress.savedCheckpoint.savedThroughPage, 15);
  assert.equal(state.progress.savedCheckpoint.inventoryComplete, false);
  assert.equal(state.files.details.available, false, "raw list data must not advertise completed detail CSV");
  assert.equal(app.inspect().notified, 0, "partial results must not trigger a successful collection upload");
});

test("successful run retains final outputs and existing upload notification", async () => {
  const directory = path.resolve("final-results");
  const app = fixture(async () => ({ files: { inventory: path.join(directory, "inventory.csv"), details: path.join(directory, "details.csv") }, payload: { summary: {} } }));
  await app.run();
  assert.equal(app.state().status, "completed");
  assert.equal(app.state().outputDirectory, directory);
  assert.equal(app.inspect().notified, 1);
  assert.equal(app.inspect().events.at(-1).event, "run.completed");
  assert.equal(app.inspect().flushed, true);
});

test("cancel after completion during the upload notification leaves the saved run completed", async () => {
  const directory = path.resolve("final-results");
  const notifying = Promise.withResolvers();
  const queued = Promise.withResolvers();
  let signal;
  const app = fixture(async (_config, options) => {
    signal = options.signal;
    return { files: { inventory: path.join(directory, "inventory.csv") }, payload: { summary: { collectedProductCount: 1 } } };
  }, { onUpload() {
    notifying.resolve();
    return queued.promise;
  } });
  const finished = app.run();
  await notifying.promise;
  try {
    assert.equal(app.inspect().activeRuns.size, 1);
    assert.equal(app.cancel().runs[0].status, "completed");
    assert.equal(signal.aborted, false);
  } finally {
    queued.resolve();
    await finished;
  }
  assert.equal(app.inspect().activeRuns.size, 0);
  assert.equal(app.state().status, "completed");
  assert.equal(app.state().summary.collectedProductCount, 1);
  assert.equal(app.cancel().runs[0].status, "completed");
});

test("terminal failures reach the renderer with the original cause and account even when a spare is available", async () => {
  for (const error of [
    Object.assign(new Error("HTTP 403"), { code: "SITE_ACCESS_BLOCKED", statusCode: 403, retryable: false }),
    new Error("page.goto: net::ERR_TUNNEL_CONNECTION_FAILED"),
    Object.assign(new Error("장바구니 확인 필요"), { code: "CART_CLEANUP_INCOMPLETE" }),
  ]) {
    const app = fixture(async () => { throw error; }, {
      retryAccounts: [{ accountId: "spare", accountPw: "secret", accountName: "예비 계정" }],
    });
    await app.run();
    assert.equal(app.state().status, "failed");
    assert.equal(app.state().failure.stopAutoRepeat, true);
    assert.equal(app.state().failure.code, classifyCollectionFailure(error).code);
    assert.equal(app.state().error, error.message);
    assert.equal(app.state().retryHistory.length, 1);
    assert.equal(app.state().retryHistory[0].accountName, "선택 계정");
    assert.equal(app.inspect().events.at(-1).details.failure.stopAutoRepeat, true);
    assert.equal(app.inspect().notified, 0);
  }
});

test("main retries an unanswered login under the same run and preserves each attempt's checkpoint", async () => {
  const calls = [];
  const firstDir = path.resolve("attempt-one");
  const finalDir = path.resolve("attempt-two");
  const app = fixture(async (config, { runId, onProgress }) => {
    calls.push({ account: config.accountId, runId });
    if (calls.length === 1) {
      onProgress({ savedCheckpoint: { outputDirectory: firstDir, files: { details: path.join(firstDir, "details.csv") } } });
      throw Object.assign(new Error("login timed out"), { code: "SITE_LOGIN_TIMEOUT" });
    }
    onProgress({ savedCheckpoint: { outputDirectory: finalDir, files: { result: path.join(finalDir, "result.json") } } });
    return { files: { inventory: path.join(finalDir, "inventory.csv") }, payload: { summary: {} } };
  }, { retryAccounts: [{ accountId: "spare-member", accountPw: "spare-secret", accountName: "예비 계정", localCredentialId: "spare" }] });
  await app.run();
  assert.deepEqual(calls, [{ account: "test-account", runId: "fixture-run" }, { account: "spare-member", runId: "fixture-run-retry-1" }]);
  assert.equal(app.state().status, "completed");
  assert.equal(app.state().request.accountName, "예비 계정");
  assert.equal(app.state().request.localCredentialId, "spare");
  assert.equal(app.state().retryHistory[0].outputDirectory, firstDir);
  assert.equal(app.state().outputDirectory, finalDir);
  assert.equal(app.state().files.details.available, false);
  assert.equal(app.inspect().notified, 1);
  assert.ok(app.inspect().options.secrets.includes("spare-secret"));
  assert.equal(JSON.stringify(app.state()).includes("spare-secret"), false);
  assert.equal(app.inspect().collectionAccountLocks.size, 0);
});

test("cancel while cleaning a cart retains the failed account and the wrapped cleanup cause", async () => {
  const app = fixture(async () => {
    app.cancel();
    throw new Error("옵션 확인 중단", { cause: Object.assign(new Error("장바구니 정리 미확인"), {
      code: "CART_CLEANUP_INCOMPLETE",
    }) });
  }, { retryAccounts: [{ accountId: "spare", accountPw: "secret" }] });
  await app.run();
  assert.equal(app.state().status, "failed");
  assert.equal(app.state().failure.code, "CART_CLEANUP_INCOMPLETE");
  assert.equal(app.state().retryHistory.length, 1);
  assert.equal(app.state().retryHistory[0].accountName, "선택 계정");
  assert.equal(app.inspect().notified, 0);
});

test("failed replacement before its first save keeps the earlier result without claiming a new checkpoint", async () => {
  let attempts = 0;
  const directory = path.resolve("saved-before-retry");
  const app = fixture(async (_, { onProgress }) => {
    if (++attempts === 1) onProgress({ savedCheckpoint: { outputDirectory: directory, files: { details: path.join(directory, "details.csv") } } });
    throw new Error("connection failed");
  }, { retryAccounts: [{ accountId: "spare-member", accountPw: "spare-secret" }] });
  await app.run();
  assert.equal(attempts, 2);
  assert.equal(app.state().status, "failed");
  assert.equal(app.state().outputDirectory, directory);
  assert.equal(app.state().retryHistory[0].outputDirectory, directory);
  assert.equal(app.state().retryHistory[1].outputDirectory, "");
  assert.equal(app.state().failure.code, "ACCOUNT_RETRY_EXHAUSTED");
  assert.equal(app.state().failure.stopAutoRepeat, false);
});
