const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { ARCHIVE_PATH } = require("../utils/archive-layout");
const { host } = require("./pages");
const { requestKey, sealJob } = require("./worker-credentials");

const translationTimeoutMs = 5 * 60 * 1000;
const autoSignupTimeoutMs = 5000;
const autoSignupStartWorkerPath = "/auto-signup/start";
const autoSignupStopWorkerPath = "/auto-signup/stop";
const shippingAutoSendTimeoutMs = 5000;
const shippingCollectTimeoutMs = 10 * 60_000;
const shippingAutoSendWorkerPath = "/shipping/auto-send";
const shippingCollectWorkerPath = "/shipping/collect-and-send";
const autoSignupErrors = {
  APP_AUTO_SIGNUP_BUSY: [409, "현재 생성 작업이 끝난 후 다시 요청하세요."],
  APP_AUTO_SIGNUP_TARGET_REQUIRED: [409, "저장된 주간 목표가 없습니다. weeklyCount를 지정하세요."],
  APP_AUTO_SIGNUP_START_UNAVAILABLE: [503, "Mall Collector 앱에서 천유 계정 자동생성 시작을 확인하지 못했습니다."],
  APP_AUTO_SIGNUP_STOP_UNAVAILABLE: [503, "Mall Collector 앱에서 천유 계정 자동생성 중지를 확인하지 못했습니다."],
};
const collectionErrors = {
  APP_WORKER_DISCONNECTED: [503, "수집 앱에 연결되지 않았습니다. 같은 PC에서 Mall Collector 앱을 실행하고 연결 상태를 확인하세요."],
  APP_ARCHIVE_MISMATCH: [503, "서버와 앱의 아카이브 폴더 또는 버전이 다릅니다. 같은 아카이브를 지정하고 다시 실행하세요."],
  APP_BACKEND_UNAVAILABLE: [503, "아카이브 API 서버를 실행하고 앱의 연결 상태를 확인하세요."],
  APP_ACCOUNT_REQUIRED: [503, "Mall Collector 앱에 해당 사이트의 수집 계정을 등록하세요."],
  APP_PROXY_REQUIRED: [503, "Mall Collector 앱에 사용할 수집용 프록시를 등록하세요."],
  APP_ACCOUNT_MISMATCH: [403, "앱에 해당 사이트 계정을 등록하거나 요청의 계정 ID와 비밀번호를 확인하세요."],
  APP_PROXY_MISMATCH: [403, "앱에 프록시를 등록하거나 요청의 서버 주소와 프록시 인증 정보를 확인하세요."],
  APP_CREDENTIALS_UNAVAILABLE: [503, "Mall Collector 앱에서 저장한 계정과 프록시 자격 정보를 확인하세요."],
  APP_COLLECTION_BUSY: [409, "해당 계정이나 사이트에서 수집 중입니다. 작업을 마친 뒤 다시 시도하세요."],
  APP_PRODUCT_NOT_FOUND: [404, "아카이브 또는 사이트에서 해당 상품을 찾을 수 없습니다."],
  APP_COLLECTION_UNSUPPORTED: [422, "해당 상품의 재수집 방식을 지원하지 않습니다."],
  APP_COLLECTION_TIMEOUT: [502, "앱에서 재수집 제한 시간을 초과했습니다. 앱의 작업 상태를 확인하세요."],
  APP_COLLECTION_FAILED: [502, "앱에서 상품을 다시 수집하지 못했습니다. 앱의 작업 상태를 확인하세요."],
  OPTION_CLASSIFICATION_AMBIGUOUS: [502, "천유 상세페이지와 재고 팝업의 옵션 정보가 일치하지 않습니다."],
  DATAIMPULSE_SESSION_LOST: [502, "DataImpulse 스티키 연결에서 IP 변경 또는 세션 손실을 감지해 수집을 중단했습니다."],
  PROXY_AUTHENTICATION_REQUIRED: [502, "천유 프록시 인증에 실패했습니다. 앱의 프록시 설정을 확인하세요."],
  CART_CLEANUP_INCOMPLETE: [502, "천유 옵션 확인 후 장바구니 정리를 완료하지 못했습니다. 수집 계정의 장바구니를 확인하세요."],
  SITE_ACCESS_BLOCKED: [502, "쇼핑몰에서 접속을 거부하거나 제한했습니다."],
};

const translationWorkerErrors = {
  APP_TRANSLATION_PROFILE_REQUIRED: [503, "Mall Collector 앱에서 재번역에 사용할 OpenAI API 키 프로필을 확인하세요."],
  APP_TRANSLATION_UNAVAILABLE: [503, "번역 규칙 API를 지원하는 Mall Collector 앱을 실행하세요."],
  APP_TRANSLATION_TIMEOUT: [502, "아카이브 재번역 제한 시간을 초과했습니다."],
  APP_TRANSLATION_FAILED: [502, "아카이브 상품을 재번역하지 못했습니다. 앱의 번역 설정을 확인하세요."],
};
const shippingErrors = {
  APP_SHIPPING_UNAVAILABLE: [503, "KSE 운송정보 API를 지원하는 Mall Collector 앱을 실행하세요."],
  APP_SHIPPING_BUSY: [409, "운송정보 작업이 진행 중입니다. 완료된 뒤 다시 요청하세요."],
  APP_SHIPPING_COLLECTION_FAILED: [502, "KSE 운송정보를 수집하거나 저장하지 못했습니다. 앱의 작업 상태와 KSE 로그인을 확인하세요."],
  APP_SHIPPING_UPLOAD_FAILED: [502, "배송상태 아카이브를 백엔드에 전송하지 못했습니다. 앱의 Upload API 설정과 전송 내역을 확인하세요."],
  APP_SHIPPING_TIMEOUT: [502, "KSE 운송정보 수집·전송 제한 시간을 초과했습니다."],
};

function collectionError(code) {
  const key = Object.hasOwn(collectionErrors, code) ? code : "APP_COLLECTION_FAILED";
  const [statusCode, message] = collectionErrors[key];
  return Object.assign(new Error(message), { statusCode, apiCode: key });
}

function translationWorkerError(code) {
  const key = Object.hasOwn(translationWorkerErrors, code) ? code : "APP_TRANSLATION_FAILED";
  const [statusCode, message] = translationWorkerErrors[key];
  return Object.assign(new Error(message), { statusCode, apiCode: key });
}

function shippingError(code, fallback = "APP_SHIPPING_UNAVAILABLE") {
  const apiCode = Object.hasOwn(shippingErrors, code) ? code : fallback;
  const [statusCode, message] = shippingErrors[apiCode];
  return Object.assign(new Error(message), { statusCode, apiCode });
}

function defaultStateDirectory() {
  return path.resolve(process.env.ARCHIVE_API_STATE_DIR || path.join(os.homedir(), "MallCollector", "api"));
}

function workerFile(directory) {
  return path.join(directory, "desktop-worker.json");
}

function archiveIdentity() {
  const file = path.normalize(path.resolve(ARCHIVE_PATH));
  return createHash("sha256").update(process.platform === "win32" ? file.toLowerCase() : file).digest("hex");
}

// The private desktop credential must stay on a direct loopback connection,
// including when the process uses a proxy for storefront or upload requests.
function requestLocalJson(port, pathname, { headers, body, signal } = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      hostname: host, port, path: pathname, method: body ? "POST" : "GET", headers, signal, agent: false,
    }, response => {
      const chunks = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("error", reject);
      response.on("end", () => {
        try {
          resolve({ status: response.statusCode, headers: response.headers, data: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
        } catch (error) { reject(error); }
      });
    });
    request.on("error", reject);
    request.end(body);
  });
}

// Discovery stores only a short-lived IPC credential. Requests always go to loopback.
async function contactWorker(directory, endpoint, job, signal) {
  const translating = endpoint === "/translation-rules";
  const startingAutoSignup = endpoint === autoSignupStartWorkerPath;
  const autoSignup = startingAutoSignup || endpoint === autoSignupStopWorkerPath;
  const settingShipping = endpoint === shippingAutoSendWorkerPath;
  const shipping = settingShipping || endpoint === shippingCollectWorkerPath;
  let response, session;
  try {
    session = JSON.parse(await fs.readFile(workerFile(directory), "utf8"));
    if (session.protocol !== 2 || !Number.isInteger(session.port) || session.port < 1 || session.port > 65535 ||
        !/^[a-f0-9]{64}$/.test(session.secret) || !/^[a-f0-9]{32}$/.test(session.id)) {
      throw new Error("Invalid desktop registration");
    }
    if (session.archiveId !== archiveIdentity()) throw collectionError("APP_ARCHIVE_MISMATCH");
    response = await requestLocalJson(session.port, endpoint, {
      signal,
      headers: { Authorization: "Bearer " + requestKey(session.secret), ...(job && { "Content-Type": "application/octet-stream" }) },
      body: job ? sealJob(session.secret, job) : undefined,
    });
    if (response.headers["x-mall-worker-id"] !== session.id) throw new Error("Desktop session changed");
  } catch (error) {
    if (error.apiCode === "APP_ARCHIVE_MISMATCH") throw error;
    if (signal?.reason?.name === "TimeoutError" && job) {
      if (autoSignup) throw autoSignupError(startingAutoSignup);
      if (shipping) throw shippingError(settingShipping ? "APP_SHIPPING_UNAVAILABLE" : "APP_SHIPPING_TIMEOUT");
      throw translating ? translationWorkerError("APP_TRANSLATION_TIMEOUT") : collectionError("APP_COLLECTION_TIMEOUT");
    }
    throw collectionError("APP_WORKER_DISCONNECTED");
  }
  if (autoSignup) {
    if (response.status !== 200 || response.data?.enabled !== startingAutoSignup) {
      throw autoSignupError(startingAutoSignup, response.data?.error?.code);
    }
    return { enabled: startingAutoSignup };
  }
  if (shipping) {
    if (response.status !== 200) throw shippingError(response.data?.error?.code);
    const data = response.data?.shipping;
    if (settingShipping && data?.enabled === job.enabled) return { enabled: job.enabled };
    if (!settingShipping && Number.isSafeInteger(data?.count) && data.count > 0) return { count: data.count };
    throw shippingError("APP_SHIPPING_UNAVAILABLE");
  }
  if (response.status !== 200) {
    if (translating) {
      throw translationWorkerError(response.status === 404 ? "APP_TRANSLATION_UNAVAILABLE" : response.data?.error?.code);
    }
    const error = collectionError(response.data?.error?.code);
    const stage = response.data?.error?.stage;
    if (typeof stage === "string" && /^[a-z0-9-]{1,32}$/.test(stage)) error.lastStage = stage;
    throw error;
  }
  if (translating) return response.data.translation;
  return job ? response.data.product : session.id;
}

function autoSignupError(starting, code) {
  const unavailable = starting ? "APP_AUTO_SIGNUP_START_UNAVAILABLE" : "APP_AUTO_SIGNUP_STOP_UNAVAILABLE";
  const apiCode = starting && (code === "APP_AUTO_SIGNUP_BUSY" || code === "APP_AUTO_SIGNUP_TARGET_REQUIRED") ? code : unavailable;
  const [statusCode, message] = autoSignupErrors[apiCode];
  return Object.assign(new Error(message), { statusCode, apiCode });
}

function createProductCollector({ stateDirectory = defaultStateDirectory() } = {}) {
  return ({ site, id, kind, account, proxy, signal }) =>
    contactWorker(stateDirectory, "/collect", { site, id, kind, account, proxy }, signal);
}

function createTranslationRuleAdder({ stateDirectory = defaultStateDirectory() } = {}) {
  return (input, { signal } = {}) => {
    const timeout = AbortSignal.timeout(translationTimeoutMs);
    return contactWorker(stateDirectory, "/translation-rules", input,
      signal ? AbortSignal.any([signal, timeout]) : timeout);
  };
}

function createAutoSignupStarter({ stateDirectory = defaultStateDirectory() } = {}) {
  return input => contactWorker(stateDirectory, autoSignupStartWorkerPath, input, AbortSignal.timeout(autoSignupTimeoutMs));
}

function createAutoSignupStopper({ stateDirectory = defaultStateDirectory() } = {}) {
  return () => contactWorker(stateDirectory, autoSignupStopWorkerPath, {}, AbortSignal.timeout(autoSignupTimeoutMs));
}

function createShippingController({ stateDirectory = defaultStateDirectory() } = {}) {
  return {
    setAutoSend: input => contactWorker(stateDirectory, shippingAutoSendWorkerPath, input,
      AbortSignal.timeout(shippingAutoSendTimeoutMs)),
    collectAndSend: ({ signal } = {}) => {
      const timeout = AbortSignal.timeout(shippingCollectTimeoutMs);
      return contactWorker(stateDirectory, shippingCollectWorkerPath, {}, signal ? AbortSignal.any([signal, timeout]) : timeout);
    },
  };
}

async function connectedWorkerId(directory) {
  return contactWorker(directory, "/ready", null, AbortSignal.timeout(1500)).catch(() => null);
}

module.exports = {
  autoSignupError, autoSignupErrors, autoSignupTimeoutMs, autoSignupStartWorkerPath, autoSignupStopWorkerPath,
  createAutoSignupStarter, createAutoSignupStopper,
  archiveIdentity, collectionError, collectionErrors, connectedWorkerId, createProductCollector,
  createShippingController, createTranslationRuleAdder, defaultStateDirectory, requestLocalJson,
  shippingAutoSendTimeoutMs, shippingAutoSendWorkerPath, shippingCollectTimeoutMs, shippingCollectWorkerPath,
  shippingError, shippingErrors, translationTimeoutMs,
  translationWorkerError, translationWorkerErrors, workerFile,
};
