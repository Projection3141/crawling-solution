const { getCollectionDiagnosticRecorder, describeDiagnosticPage } = require("../../utils/collection-diagnostics");

const LOGIN_PATH = "/member/login.html";
const SUBMIT_PATH = "/member/loginResult.html";
const active = new WeakMap();
const ID_FIELDS = new Set(["inmid", "userid", "memberid", "id", "loginid"]);
const SECRET_FIELDS = new Set(["inmpw", "userpw", "memberpw", "pw", "password"]);

// Record only known signals. Response bodies, dialog messages and cookie values stay out of the log.
function classifyLoginNotice(text) {
  const message = String(text || "").slice(0, 65536).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
  if (/자동\s*(?:화|프로그램).{0,45}(?:로그인할\s*수\s*없|차단|금지|제한)|비정상\s*(?:적인\s*)?접근/i.test(message)) return "automation-restricted";
  if (/접속\s*제한|접근\s*(?:이\s*)?(?:제한|차단)|요청\s*(?:이\s*)?너무\s*많|too many requests|access denied/i.test(message)) return "access-restricted";
  if (/(?:계정|회원|로그인).{0,25}(?:잠겼|잠금|정지|이용\s*제한)/i.test(message)) return "account-locked";
  if (/(?:아이디|비밀번호).{0,70}(?:일치하지\s*않|올바르지\s*않|잘못|틀렸|틀립|다릅|확인해)|invalid (?:credentials|password)/i.test(message)) return "credentials-rejected";
  if (/로그인(?:에|이)?\s*실패|로그인할\s*수\s*없|login failed/i.test(message)) return "login-rejected";
  return "none-detected";
}

/** Only a displayed site notice is authoritative; dormant HTML/JS text is not a rejection. */
function watchLoginRejection(page) {
  let error;
  let reject;
  const rejected = new Promise((_, fail) => { reject = fail; });
  const onDialog = dialog => {
    if (dialog.type() !== "alert") return;
    const responseSignal = classifyLoginNotice(dialog.message());
    if (responseSignal === "none-detected" || error) return;
    const descriptions = {
      "credentials-rejected": "천유 사이트가 아이디 또는 비밀번호 확인 알림으로 로그인을 거부했습니다.",
      "account-locked": "천유 사이트가 계정 이용 제한 알림으로 로그인을 거부했습니다.",
      "automation-restricted": "천유 사이트가 자동화 접속 제한 알림으로 로그인을 거부했습니다.",
      "access-restricted": "천유 사이트가 접근 제한 알림으로 로그인을 거부했습니다.",
      "login-rejected": "천유 사이트가 로그인 실패 알림을 반환했습니다.",
    };
    error = Object.assign(new Error(descriptions[responseSignal]), {
      code: "SITE_LOGIN_FAILED", stage: "login", details: { reason: "SITE_LOGIN_REJECTED", responseSignal },
    });
    reject(error);
  };
  page.on("dialog", onDialog);
  return { rejected, getError: () => error, dispose: () => page.off("dialog", onDialog) };
}

function pageKind(value, base) {
  if (!value) return null;
  try {
    const url = new URL(value, base);
    if (!["http:", "https:"].includes(url.protocol)) return "browser-document";
    if (url.hostname.replace(/^www\./, "") !== new URL(base).hostname.replace(/^www\./, "")) return "external";
    if (url.pathname === LOGIN_PATH) return "login";
    if (url.pathname === SUBMIT_PATH) return "login-result";
    if (url.pathname === "/") return "home";
    return "other";
  } catch {
    return null;
  }
}

async function bounded(read) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(read).catch(() => null),
      new Promise(resolve => { timer = setTimeout(() => resolve(null), 1000); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function compareFormFields(request, expectedId, expectedSecret) {
  try {
    const entries = Object.entries(request.postDataJSON?.() || {});
    const compare = (names, expected) => {
      const fields = entries.filter(([name]) => names.has(name.toLowerCase()));
      if (fields.length === 0) return "missing";
      if (fields.length > 1 || typeof fields[0][1] !== "string") return "ambiguous";
      return fields[0][1] === String(expected ?? "") ? "matches-config" : "differs-from-config";
    };
    if (entries.length) return { submittedIdCheck: compare(ID_FIELDS, expectedId), submittedPwCheck: compare(SECRET_FIELDS, expectedSecret) };
  } catch { /* The body may be unavailable or encoded in an unrecognized format. */ }
  return { submittedIdCheck: "unavailable", submittedPwCheck: "unavailable" };
}

function beginLoginDiagnostics(page, { baseUrl, accountId, accountPw }, selectors) {
  const write = getCollectionDiagnosticRecorder();
  if (!write) return null;
  const record = (event, details) => write(event, { ...describeDiagnosticPage(page), ...details });
  const readState = () => bounded(async () => {
    const entries = await page.context().cookies([baseUrl, new URL(LOGIN_PATH, baseUrl).href]);
    return new Map(entries.filter(item => item.name !== "is_korean_mode")
      .map(item => [JSON.stringify([item.name, item.domain, item.path]), item.value]));
  });
  let before;
  let responseObservation;
  let verification;
  let posted = false;
  let navigation = 0;
  const documentObservations = [];
  const observedResponses = new WeakSet();
  const onRequest = request => {
    if (request.method() === "POST" && pageKind(request.url(), baseUrl) === "login-result") {
      posted = true;
      record("login-post-request", { method: "POST", endpoint: SUBMIT_PATH,
        ...compareFormFields(request, accountId, accountPw) });
    }
  };
  const onNavigation = frame => {
    if (!posted || frame !== page.mainFrame()) return;
    record("login-document-navigation", { navigation: ++navigation, currentPageKind: pageKind(frame.url(), baseUrl),
      phase: verification ? "verification" : "submit-response" });
  };
  const onDocument = () => {
    if (!posted) return;
    const sample = navigation;
    const kind = pageKind(page.url(), baseUrl);
    const phase = verification ? "verification" : "submit-response";
    const task = readDocument(selectors).then(details => {
      record("login-document-ready", { navigation: sample, currentPageKind: kind,
        phase, sameNavigation: navigation === sample, ...details });
    }).catch(() => {});
    documentObservations.push(task);
  };
  page.on?.("request", onRequest);
  page.on?.("framenavigated", onNavigation);
  page.on?.("domcontentloaded", onDocument);
  const onResponse = response => {
    try {
      if (response.request().method() === "POST" && pageKind(response.url(), baseUrl) === "login-result") {
        afterResponse(response, true);
      }
    } catch { /* A page can close immediately after the site's rejection notice. */ }
  };
  page.on?.("response", onResponse);
  active.set(page, record);
  async function observeResponse(response, readBody) {
    const statusCode = response.status();
    const inspectBody = readBody && statusCode >= 200 && (statusCode < 300 || statusCode >= 400);
    const [stateHeaders, location, body, state] = await Promise.all([
      bounded(() => response.headerValues("set-cookie")),
      bounded(() => response.headerValue("location")),
      inspectBody ? bounded(() => response.text()) : null,
      readState(),
    ]);
    record("login-post-response", {
      statusCode, stateHeaderCount: stateHeaders?.length ?? null,
      redirectTarget: pageKind(location, baseUrl),
      responseSignal: body === null ? "unavailable" : classifyLoginNotice(body),
      ...summarizeState(before, state),
    });
  }
  async function readDocument(selectors) {
    const [state, markers] = await Promise.all([
      readState(),
      bounded(async () => {
        const [logout, login, form] = await Promise.all([
          page.locator(selectors.logoutLink).count(),
          page.locator('a[href*="/member/login.html"]').count(),
          page.locator(selectors.passwordInputs.join(", ")).count(),
        ]);
        return { hasLogoutLink: logout > 0, hasLoginLink: login > 0, hasLoginForm: form > 0 };
      }),
    ]);
    return { ...summarizeState(before, state),
      hasLogoutLink: markers?.hasLogoutLink ?? null,
      hasLoginLink: markers?.hasLoginLink ?? null,
      hasLoginForm: markers?.hasLoginForm ?? null,
    };
  }
  function afterResponse(response, readBody = true) {
    if (observedResponses.has(response)) return;
    observedResponses.add(response);
    responseObservation = observeResponse(response, readBody).catch(() => {});
  }
  return {
    async beforeSubmit() { before = await readState(); },
    afterResponse,
    markVerification(verificationTarget) {
      verification = { verificationTarget };
      record("login-verification-start", { verificationTarget, currentPageKind: pageKind(page.url(), baseUrl) });
    },
    async finish() {
      page.off?.("request", onRequest);
      page.off?.("framenavigated", onNavigation);
      page.off?.("domcontentloaded", onDocument);
      page.off?.("response", onResponse);
      active.delete(page);
      const [details] = await Promise.all([
        verification ? readDocument(selectors) : null,
        responseObservation,
        ...documentObservations,
      ]);
      if (verification) record("login-verify-state", {
        verificationTarget: verification.verificationTarget, currentPageKind: pageKind(page.url(), baseUrl), ...details,
      });
    },
  };
}

function summarizeState(before, after) {
  const changed = before && after && [...new Set([...before.keys(), ...after.keys()])]
    .filter(key => before.get(key) !== after.get(key));
  return { stateItemCount: after?.size ?? null, stateChangedCount: changed ? changed.length : null };
}

function recordLoginDialog(page, dialog) {
  active.get(page)?.("login-site-notice", { dialogType: dialog.type(), responseSignal: classifyLoginNotice(dialog.message()) });
}

module.exports = { beginLoginDiagnostics, recordLoginDialog, watchLoginRejection };
