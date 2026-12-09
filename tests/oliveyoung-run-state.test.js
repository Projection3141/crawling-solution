const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");
const { createAbortError, formatMs, getErrorMessage, isAbortError } = require("../src/utils/common");

const mainSource = fs.readFileSync(path.resolve(__dirname, "../electron/main.js"), "utf8");
const mainFunctions = [
  "createPublicFileState", "cloneForRenderer", "createPublicApplicationState", "emitState", "updateRunState",
  "reportOliveYoungProgress", "cancelOliveYoungCollection", "runOliveYoungCollection", "cancelCollection",
  "refreshLatestCompletedRunId", "deleteRunFromList", "getResultFile",
];
const source = [
  mainSource.match(/^const RESULT_FILE_TYPES = Object\.freeze\(\{[^]*?^\}\);/m)[0],
  ...mainFunctions.map(name => mainSource.match(new RegExp(`^(?:async )?function ${name}\\([^]*?^\\}`, "m"))[0]),
].join("\n\n");

function fixture() {
  const id = "oliveyoung-fixture";
  const outputRoot = path.resolve("fixture-run-results");
  const directory = path.join(outputRoot, "oliveyoung", id);
  const filePath = path.join(directory, "result.json");
  const { promise, resolve, reject } = Promise.withResolvers();
  const events = [];
  const paths = new Set();
  let cancelCount = 0;
  let quitChecks = 0;
  const main = vm.createContext({
    path, AbortController, formatMs, getErrorMessage, isAbortError,
    activeRuns: new Map(), runStates: new Map(), runResults: new Map(),
    activeOliveYoungCollection: null, activeCartUpload: null, cartAccountLocks: new Map(),
    latestCompletedRunId: "", selectedOutputRoot: outputRoot, archiveWorkerState: {},
    shippingScheduler: null, productUploadScheduler: null,
    CHANNELS: { stateChanged: "state", oliveYoungProgress: "oliveyoung-progress" },
    mainWindow: { isDestroyed: () => false, webContents: { send(channel, payload) { events.push({ channel, payload }); } } },
    createRunId: () => id,
    isFile: value => paths.has(value),
    maybeQuitAfterWork() { quitChecks++; },
    oliveYoungCollector: {
      run(input) {
        main.reportOliveYoungProgress({ stage: "main", browserMode: input.browserMode, proxyProfileName: "선택한 프록시" });
        return promise;
      },
      cancel() {
        cancelCount++;
        reject(createAbortError("올리브영 수집이 취소되었습니다."));
        return true;
      },
    },
  });
  vm.runInContext(source, main);
  return {
    id, directory, filePath, main, events, resolve, reject,
    get cancelCount() { return cancelCount; },
    get quitChecks() { return quitChecks; },
    state: () => main.createPublicApplicationState(),
    run: () => main.runStates.get(id),
    saveProgress(progress) {
      paths.add(filePath);
      main.reportOliveYoungProgress({ ...progress, filePath });
    },
  };
}

test("올리브영 실행 상태는 첫 진행 알림부터 표시하고 재시도와 저장 결과를 갱신한다", async () => {
  const app = fixture();
  const execution = app.main.runOliveYoungCollection({ limit: 10, requestDelayMs: 800, browserMode: "headed-no-images" });
  assert.equal(app.state().activeRunCount, 1);
  assert.equal(app.run().status, "running");
  assert.equal(app.run().request.mall, "oliveyoung");
  assert.equal(app.run().request.limit, 10);
  assert.equal(app.run().request.requestDelayMs, 800);
  assert.equal(app.run().request.browserMode, "headed-no-images");
  assert.equal(app.run().request.proxyProfileName, "선택한 프록시");
  assert.equal(app.run().progress.stage, "main");
  assert.equal(app.events.at(-1).channel, "oliveyoung-progress");

  app.saveProgress({ stage: "detail", processed: 2, collected: 2, total: 10 });
  app.main.reportOliveYoungProgress({ stage: "retry", message: "3위 상품 재시도", processed: 2, collected: 2, total: 10 });
  assert.equal(app.run().progress.retryCount, 1);
  assert.equal(app.run().progress.message, "3위 상품 재시도");
  assert.equal(app.run().progress.processed, 2);
  assert.equal(app.run().outputDirectory, app.directory);
  assert.equal(app.run().files.oliveYoungResult.available, true);
  assert.equal(app.main.getResultFile("oliveYoungResult", app.id).filePath, app.filePath);

  app.saveProgress({ stage: "detail", processed: 10, collected: 9, total: 10 });
  app.resolve({ processed: 10, collected: 9, total: 10, failed: 1, filePath: app.filePath });
  assert.equal((await execution).filePath, app.filePath);
  assert.equal(app.state().activeRunCount, 0);
  assert.equal(app.run().status, "completed");
  assert.equal(app.run().progress.retryCount, 1);
  assert.equal(app.run().summary.collected, 9);
  assert.equal(app.run().summary.failed, 1);
  assert.ok(app.run().finishedAtMs >= app.run().startedAtMs);
  assert.equal(app.quitChecks, 1);
});

test("실행 현황에서 올리브영을 ID로 취소해도 중간 저장한 JSON을 열 수 있다", async () => {
  const app = fixture();
  const canceled = assert.rejects(app.main.runOliveYoungCollection({}), { name: "AbortError" });
  app.saveProgress({ stage: "detail", processed: 1, collected: 1, total: 10 });

  assert.throws(() => app.main.deleteRunFromList({ runId: app.id }), /실행 중인 작업/);
  app.main.cancelCollection({ runId: "missing-id" });
  assert.equal(app.cancelCount, 0);
  assert.equal(app.run().status, "running");

  const canceling = app.main.cancelCollection({ runId: app.id });
  assert.equal(canceling.runs[0].status, "canceling");
  assert.equal(app.cancelCount, 1);
  await canceled;
  assert.equal(app.state().activeRunCount, 0);
  assert.equal(app.run().status, "canceled");
  assert.equal(app.run().progress.collected, 1);
  assert.equal(app.run().outputDirectory, app.directory);
  assert.equal(app.main.getResultFile("oliveYoungResult", app.id).filePath, app.filePath);
});

test("올리브영 실패 실행은 실패 원인과 중간 저장 경로를 표시한다", async () => {
  const app = fixture();
  const execution = assert.rejects(app.main.runOliveYoungCollection({}), /브라우저 연결 종료/);
  app.saveProgress({ stage: "detail", processed: 2, collected: 2, total: 10 });
  app.reject(new Error("브라우저 연결 종료"));

  await execution;
  assert.equal(app.state().activeRunCount, 0);
  assert.equal(app.run().status, "failed");
  assert.equal(app.run().error, "브라우저 연결 종료");
  assert.equal(app.run().outputDirectory, app.directory);
  assert.equal(app.run().files.oliveYoungResult.available, true);
});
