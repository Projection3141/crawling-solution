const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const vm = require("node:vm");
const {
  createCollectionDiagnostics, recordDiagnostic, registerDiagnosticContext,
} = require("../src/utils/collection-diagnostics");
const { gotoWithSiteRetry, resetPageState, replacePage, getSafetyNumber, withSiteRetry } = require("../src/utils/site-safety");
const { loginCheonyu } = require("../src/malls/cheonyu/site");
const { recordLoginDialog, watchLoginRejection } = require("../src/malls/cheonyu/login-diagnostics");
const { LOGIN_TIMEOUT_MS, withLoginDeadline } = require("../src/malls/cheonyu/login-deadline");

test("전체 로그인 제한시간은 60초이며 시간초과는 취소 오류와 구분하고 진행 중인 탭을 닫는다", async () => {
  assert.equal(LOGIN_TIMEOUT_MS, 60000);
  let localSignal;
  let actionRejected = false;
  let closeCount = 0;
  let rejectAction;
  const page = { close: async () => {
    closeCount++;
    rejectAction(new Error("page closed during click"));
  } };
  const controller = new AbortController();
  const run = withLoginDeadline(page, controller.signal, signal => {
    localSignal = signal;
    return new Promise((_, reject) => { rejectAction = reject; }).catch(error => {
      actionRejected = true;
      throw error;
    });
  }, 10);
  await assert.rejects(run, error => error.code === "SITE_LOGIN_TIMEOUT" && error.name !== "AbortError");
  await Promise.resolve();
  assert.equal(localSignal.aborted, true);
  assert.equal(controller.signal.aborted, false, "deadline must not cancel the entire collection");
  assert.equal(closeCount, 1);
  assert.equal(actionRejected, true, "closing the page interrupts the pending Playwright action");
});

test("로그인 중 사용자 취소는 타임아웃으로 바뀌지 않고, 정상 완료한 탭은 유지한다", async () => {
  let closeCount = 0;
  const page = { close: async () => { closeCount++; } };
  const controller = new AbortController();
  const run = withLoginDeadline(page, controller.signal, async () => {
    controller.abort();
    return "late login";
  });
  await assert.rejects(run, { name: "AbortError", code: "ABORT_ERR" });
  await Promise.resolve();
  assert.equal(closeCount, 1);
  assert.equal(await withLoginDeadline(page, undefined, async () => "logged in"), "logged in");
  assert.equal(closeCount, 1);
});

test("진단 기록기가 없어도 실제 로그인 거절 알림을 즉시 식별하고 감시를 정리한다", async () => {
  const page = new EventEmitter();
  const rejection = watchLoginRejection(page);
  const denied = assert.rejects(rejection.rejected, error => {
    assert.equal(error.code, "SITE_LOGIN_FAILED");
    assert.equal(error.details.responseSignal, "credentials-rejected");
    assert.equal(error.details.reason, "SITE_LOGIN_REJECTED");
    assert.ok(!error.message.includes("private-account-or-password"));
    return true;
  });
  page.emit("dialog", { type: () => "alert", message: () => "아이디 또는 비밀번호가 일치하지 않습니다. private-account-or-password" });
  await denied;
  assert.equal(rejection.getError().code, "SITE_LOGIN_FAILED");
  rejection.dispose();
  assert.equal(page.listenerCount("dialog"), 0);
});

test("미실행 자바스크립트의 오류 문구나 일반 알림은 로그인 거절로 판정하지 않는다", async () => {
  const page = new EventEmitter();
  const rejection = watchLoginRejection(page);
  // A successful page may define validation messages in JavaScript without executing them.
  page.emit("response", {
    status: () => 200,
    text: async () => '<script>function validate(){alert("아이디 또는 비밀번호가 일치하지 않습니다.")}</script><a href="/member/logout.html">로그아웃</a>',
  });
  page.emit("dialog", { type: () => "alert", message: () => "로그인 페이지를 확인해 주세요." });
  await Promise.resolve();
  assert.ok(!rejection.getError());
  rejection.dispose();
  assert.equal(page.listenerCount("dialog"), 0);
});

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "collection-diagnostics-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return { directory, read: async (logger) => {
    await logger.flush();
    return (await fs.readFile(logger.filePath, "utf8")).trim().split("\n").map(JSON.parse);
  } };
}

class Context extends EventEmitter {
  constructor() { super(); this.openPages = []; }
  pages() { return this.openPages; }
  async newPage() {
    const page = new EventEmitter();
    page.context = () => this;
    page.currentUrl = "about:blank";
    page.url = () => page.currentUrl;
    page.mainFrame = () => page.frame;
    page.frame = { url: page.url };
    page.goto = async (url) => {
      page.currentUrl = url;
      page.emit("framenavigated", page.frame);
      page.emit("domcontentloaded");
      return { ok: () => true };
    };
    page.close = async () => { page.emit("close"); };
    this.openPages.push(page);
    this.emit("page", page);
    return page;
  }
}

test("동시 실행의 진단 파일과 프록시·탭 이력을 분리하고 인증정보를 제거한다", async (t) => {
  const { directory, read } = await fixture(t);
  const first = createCollectionDiagnostics({ directory, runId: "run-a", secrets: ["private-password", "private-user"] });
  const second = createCollectionDiagnostics({ directory, runId: "run-b" });
  const a = new Context();
  const b = new Context();
  await Promise.all([
    first.run(async () => {
      registerDiagnosticContext(a, { proxyProfileId: "p1", proxyProfileName: "프록시 1", server: "http://private-user:private-password@proxy.invalid:80?token=hidden" });
      recordDiagnostic("credential-test", {
        password: "unlisted-secret", cookie: "private-cookie",
        error: new Error("private-password https://private-user:private-password@site.invalid/login?token=hidden#secret"),
      });
      await Promise.resolve();
      recordDiagnostic("a-only", {});
    }),
    second.run(async () => {
      registerDiagnosticContext(b, { proxyProfileId: "p2", proxyProfileName: "프록시 2" });
      await Promise.resolve();
      recordDiagnostic("b-only", {});
    }),
  ]);
  // 실제 브라우저처럼 ALS 범위 밖에서 발생하는 이벤트도 원래 실행에 귀속되어야 한다.
  const pageA = await a.newPage();
  await b.newPage();
  pageA.emit("requestfailed", {
    resourceType: () => "document", url: () => "https://site.invalid/member/login.html?token=hidden",
    failure: () => ({ errorText: "net::ERR_TUNNEL_CONNECTION_FAILED" }),
  });
  const entriesA = await read(first);
  const entriesB = await read(second);
  assert.ok(entriesA.some((entry) => entry.event === "a-only"));
  assert.ok(!entriesA.some((entry) => entry.event === "b-only"));
  assert.ok(!entriesB.some((entry) => entry.event === "a-only"));
  const failed = entriesA.find((entry) => entry.event === "request-failed");
  assert.equal(failed.details.proxyProfileId, "p1");
  assert.equal(failed.details.pageId, "page-1");
  assert.equal(failed.details.requestUrl, "https://site.invalid/member/login.html");
  assert.deepEqual(entriesA.map((entry) => entry.sequence), entriesA.map((_, index) => index + 1));
  const raw = JSON.stringify(entriesA);
  for (const secret of ["private-password", "private-user", "unlisted-secret", "private-cookie", "token=hidden", "#secret"]) {
    assert.ok(!raw.includes(secret), secret);
  }
});

test("재시도 횟수와 원래 예외를 유지하면서 원인과 실제 프록시를 기록한다", async (t) => {
  const { directory, read } = await fixture(t);
  const logger = createCollectionDiagnostics({ directory, runId: "retry" });
  const context = new Context();
  let attempts = 0;
  const error = new Error("page.goto: net::ERR_TUNNEL_CONNECTION_FAILED");
  const retryCalls = [];
  await logger.run(async () => {
    registerDiagnosticContext(context, { proxyProfileId: "p6", proxyProfileName: "프록시 6" });
    const page = await context.newPage();
    page.goto = async () => { attempts++; throw error; };
    await assert.rejects(gotoWithSiteRetry(page, "https://site.invalid/member/login.html", {
      maxAttempts: 3, baseDelayMs: 0, jitterRatio: 0,
      onRetry: ({ nextAttempt }) => { retryCalls.push(nextAttempt); },
    }), (caught) => caught === error);
  });
  const entries = await read(logger);
  assert.equal(attempts, 3);
  assert.deepEqual(retryCalls, [2, 3]);
  const scheduled = entries.filter((entry) => entry.event === "retry-scheduled");
  assert.deepEqual(scheduled.map((entry) => entry.details.nextAttempt), [2, 3]);
  assert.ok(scheduled.every((entry) => entry.details.proxyProfileId === "p6"));
  assert.equal(entries.find((entry) => entry.event === "retry-exhausted").details.attempt, 3);
  assert.ok(entries.some((entry) => entry.details.error?.message === error.message));
});

test("로그 쓰기 실패와 순환 객체가 있어도 수집 결과와 예외를 바꾸지 않는다", async () => {
  const logger = createCollectionDiagnostics({
    directory: "unused", runId: "unavailable",
    fileSystem: { mkdir: async () => { throw new Error("disk unavailable"); } },
  });
  const circular = {};
  circular.self = circular;
  const result = await logger.run(async () => {
    recordDiagnostic("circular", circular);
    return "collected";
  });
  await logger.flush();
  assert.equal(result, "collected");
  assert.equal(logger.error.message, "disk unavailable");
  const original = new Error("collection failed");
  await assert.rejects(logger.run(async () => { recordDiagnostic("later", {}); throw original; }), (error) => error === original);
});

test("진단 기록 유무와 무관하게 재시도 지연과 성공 반환값을 유지한다", async (t) => {
  const { directory, read } = await fixture(t);
  const logger = createCollectionDiagnostics({ directory, runId: "cadence" });
  async function exercise() {
    let attempts = 0;
    const delays = [];
    const result = await withSiteRetry(async () => {
      if (++attempts < 4) throw new Error("temporary fixture failure");
      return "success";
    }, {
      maxAttempts: 4, baseDelayMs: 1, maxDelayMs: 4, multiplier: 2, jitterRatio: 0,
      onRetry: ({ delayMs }) => { delays.push(delayMs); },
    });
    return { attempts, delays, result };
  }
  const without = await exercise();
  const withDiagnostics = await logger.run(exercise);
  assert.deepEqual(withDiagnostics, without);
  assert.deepEqual(withDiagnostics, { attempts: 4, delays: [1, 2, 4], result: "success" });
  const entries = await read(logger);
  assert.deepEqual(entries.filter((entry) => entry.event === "retry-scheduled").map((entry) => entry.details.delayMs), [1, 2, 4]);
  assert.equal(entries.at(-1).event, "attempt-succeeded");
});

test("탭 초기화·교체 및 로그인 실패를 같은 세션에 연결한다", async (t) => {
  const { directory, read } = await fixture(t);
  const logger = createCollectionDiagnostics({ directory, runId: "tabs" });
  await logger.run(async () => {
    const context = new Context();
    registerDiagnosticContext(context, { proxyProfileName: "프록시 1" });
    const page = await context.newPage();
    await resetPageState(page, { delayMs: 0 });
    const replacement = await replacePage(page);
    const loginError = new Error("context closed during login");
    context.addCookies = async () => { throw loginError; };
    await assert.rejects(loginCheonyu(replacement, { baseUrl: "https://site.invalid" }), (error) => error === loginError);
    context.emit("close");
  });
  const entries = await read(logger);
  const replacement = entries.find((entry) => entry.event === "tab-replacement-complete");
  assert.equal(replacement.details.previousPageId, "page-1");
  assert.equal(replacement.details.pageId, "page-2");
  assert.equal(replacement.details.contextId, "context-1");
  assert.ok(entries.some((entry) => entry.event === "tab-reset"));
  assert.ok(entries.some((entry) => entry.event === "tab-closed" && entry.details.pageId === "page-1"));
  assert.equal(entries.find((entry) => entry.event === "login-failed").details.pageId, "page-2");
  assert.ok(entries.some((entry) => entry.event === "session-closed"));
});

test("HTTP 200 로그인 거절을 즉시 종료하고 제출·응답 결과를 민감정보 없이 기록한다", async (t) => {
  const { directory, read } = await fixture(t);
  const logger = createCollectionDiagnostics({ directory, runId: "login-denied" });
  const baseUrl = "https://site.invalid";
  const loginEndpoint = `${baseUrl}/member/loginResult.html`;
  const accountId = "diagnostic-test-private-id";
  const accountPw = "diagnostic-test-private-password";
  const secretCookie = "diagnostic-test-private-cookie";
  const secretBody = "diagnostic-test-private-body";
  const secretNotice = "diagnostic-test-private-notice";
  const submittedPw = "diagnostic-test-private-post-value";
  const responseText = `<script>alert('아이디 또는 비밀번호가 일치하지 않습니다.');</script><p>${secretBody}</p>`;
  const responseHeaders = { "content-type": "text/html; charset=utf-8", "set-cookie": `state=${secretCookie}; HttpOnly` };
  const fills = [];
  let clicks = 0;
  let posted = false;
  const navigations = [];
  await logger.run(async () => {
    const context = new Context();
    context.addCookies = async () => {};
    context.cookies = async () => posted ? [{ name: "state", value: secretCookie, domain: "site.invalid", path: "/" }] : [];
    registerDiagnosticContext(context);
    const page = await context.newPage();
    const navigate = page.goto;
    page.goto = async (...args) => { navigations.push(new URL(args[0]).pathname); return navigate(...args); };
    const request = {
      method: () => "POST", url: () => loginEndpoint, frame: () => page.mainFrame(), resourceType: () => "document",
      postDataJSON: () => ({ id: accountId, pw: submittedPw }),
    };
    const response = {
      request: () => request, url: () => loginEndpoint, status: () => 200, finished: async () => null,
      headerValue: async name => responseHeaders[name.toLowerCase()] ?? null,
      headerValues: async name => Object.hasOwn(responseHeaders, name.toLowerCase()) ? [responseHeaders[name.toLowerCase()]] : [],
      text: async () => responseText,
    };
    page.waitForSelector = async () => {};
    page.content = async () => '<a href="/member/login.html">로그인</a><form><input name="inMID"><input name="inMPW" type="password"></form>';
    page.waitForResponse = predicate => new Promise(resolve => page.once("response", incoming => {
      assert.ok(predicate(incoming));
      resolve(incoming);
    }));
    page.locator = selector => {
      const count = async () => Number(selector.includes("input[name='inMPW']") ||
        ["input[name='inMID']", "button[type='submit']", 'a[href*="/member/login.html"]'].includes(selector));
      return { count, first: () => ({ count,
        fill: async value => { fills.push(value); },
        click: async () => {
          clicks++;
          posted = true;
          page.emit("request", request);
          page.currentUrl = loginEndpoint;
          page.emit("framenavigated", page.frame);
          page.emit("domcontentloaded");
          const dialog = { type: () => "alert", message: () => `아이디 또는 비밀번호가 일치하지 않습니다. ${secretNotice}`,
            dismiss: async () => {}, accept: async () => {} };
          recordLoginDialog(page, dialog);
          page.emit("dialog", dialog);
          page.emit("response", response);
          context.emit("response", response);
        },
      }) };
    };
    await assert.rejects(loginCheonyu(page, { baseUrl, accountId, accountPw, navigationTimeoutMs: 100 },
      undefined, { verificationTarget: "home" }), error => {
        assert.equal(error.code, "SITE_LOGIN_FAILED");
        assert.equal(error.details.responseSignal, "credentials-rejected");
        assert.equal(error.details.reason, "SITE_LOGIN_REJECTED");
        return true;
      });
  });

  assert.deepEqual(fills, [accountId, accountPw]);
  assert.equal(clicks, 1);
  assert.deepEqual(navigations, ["/member/login.html"], "a confirmed site rejection must not start home verification or wait for a login deadline");
  const entries = await read(logger);
  const stages = entries.filter(entry => ["login-post-request", "login-post-response", "login-verify-state", "login-failed"].includes(entry.event));
  assert.deepEqual(stages.map(entry => entry.event), ["login-post-request", "login-post-response", "login-failed"]);
  const [post, reply] = stages.map(entry => entry.details);
  assert.equal(post.method, "POST");
  assert.equal(post.submittedIdCheck, "matches-config");
  assert.equal(post.submittedPwCheck, "differs-from-config");
  assert.match(post.endpoint, /\/member\/loginResult\.html$/);
  assert.equal(reply.statusCode, 200);
  assert.equal(reply.stateHeaderCount, 1);
  assert.equal(reply.redirectTarget, null);
  assert.equal(reply.responseSignal, "credentials-rejected");
  const notice = entries.find(entry => entry.event === "login-site-notice").details;
  assert.equal(notice.dialogType, "alert");
  assert.equal(notice.responseSignal, "credentials-rejected");
  assert.deepEqual(entries.filter(entry => entry.event === "login-document-navigation")
    .map(entry => [entry.details.phase, entry.details.currentPageKind]), [["submit-response", "login-result"]]);
  assert.equal(entries.some(entry => entry.event === "login-verification-start" || entry.event === "login-verify-state"), false);
  const raw = JSON.stringify(entries);
  for (const sensitive of [accountId, accountPw, submittedPw, secretCookie, secretBody, secretNotice, "아이디 또는 비밀번호가 일치하지 않습니다."]) {
    assert.ok(!raw.includes(sensitive), sensitive);
  }
});

test("목록 순회는 설정한 페이지 간격으로 프록시를 교체하고 기존 페이지 대기를 유지한다", async () => {
  const source = await fs.readFile(path.join(__dirname, "../src/malls/cheonyu/site.js"), "utf8");
  const implementation = source.slice(source.indexOf("async function bulkAddPages("), source.lastIndexOf("module.exports ="));
  async function traverse(proxyRotationPages, pageOrder = "forward") {
    const rotations = [];
    const resets = [];
    const waits = [];
    let proxyStart = pageOrder === "reverse" ? 12 : 1;
    const page = { goto: async () => null, waitForTimeout: async (ms) => { waits.push(ms); } };
    const sandbox = {
      getSafetyNumber, recordDiagnostic: () => {}, describeDiagnosticPage: () => ({}),
      throwIfAborted: () => {}, logCheonyuInfo: () => {}, logCheonyuWarn: () => {},
      CHEONYU_PAGE_HARD_COOLDOWN_MS: 30000, CHEONYU_PAGE_PACING_BUDGET_MS: 120000,
      CHEONYU_PAGE_POPUP_ADAPTIVE_BUDGET_MS: 90000,
      performance: { now: () => 0 }, Date: { now: () => 1000 }, formatMs: String,
      readCheonyuPageRuntimeSnapshot: async () => ({}),
      collectListCandidates: async (_, pageNo) => ({ candidates: [{ productId: String(pageNo) }], targets: [] }),
    };
    vm.createContext(sandbox);
    vm.runInContext(implementation, sandbox);
    const result = await sandbox.bulkAddPages(page, {
      collectionMode: "general", pageOrder, ...(proxyRotationPages === undefined ? {} : { proxyRotationPages }),
    }, undefined, undefined, {
      resolvedPageRange: { pageStart: 1, pageEnd: 12 },
      getProxyPageStart: () => proxyStart,
      rotatePage: async ({ pageNo, forceRestart }) => {
        rotations.push(pageNo);
        if (forceRestart) proxyStart = pageNo;
        return page;
      },
      resetPage: async ({ pageNo }) => { resets.push(pageNo); return page; },
    });
    assert.equal(result.collectedProductCount, 12);
    assert.equal(waits.length, 11);
    assert.ok(waits.every((ms) => ms === 120000));
    return { rotations, resets };
  }
  assert.deepEqual(await traverse(), { rotations: [1, 11], resets: [6] });
  assert.deepEqual((await traverse(3)).rotations, [1, 4, 7, 10]);
  assert.deepEqual((await traverse(3, "reverse")).rotations, [12, 9, 6, 3]);
});
