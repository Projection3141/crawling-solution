// src/utils/shipping-login.js
// 목적: KSE 로그인 및 OTP 설정 화면을 처리하고 계정별 브라우저 프로필을 분리한다.

const path = require("node:path");
const { createHash } = require("node:crypto");

const KSE_ORIGINS = new Set(["https://www.kseoms.com", "https://kseoms.com"]);
const LOGIN_ID_SELECTORS = ['input[name="user_id"]'];
const PASSWORD_SELECTORS = ['input[name="password"]', 'input[type="password"]'];
const LOGIN_INPUT_SELECTORS = [...LOGIN_ID_SELECTORS, ...PASSWORD_SELECTORS];
const OTP_SETUP_PATH = "/login/setup_otp";
const LOGOUT_SELECTOR = 'a[href="/logout"], a[href="https://www.kseoms.com/logout"], a[href="https://kseoms.com/logout"]';
const NAVIGATION_TIMEOUT_MS = 60_000;
const LOGIN_TIMEOUT_MS = 5 * 60_000;

function isShippingLoginOrigin(page) {
  try {
    return KSE_ORIGINS.has(new URL(page.url()).origin);
  } catch {
    return false;
  }
}

async function firstVisibleInput(page, selectors) {
  for (const selector of selectors) {
    const candidates = page.locator(selector);
    const count = await candidates.count();
    for (let index = 0; index < count; index += 1) {
      const candidate = candidates.nth(index);
      if (await candidate.isVisible()) return candidate;
    }
  }
  return null;
}

/** KSE 로그인 화면에만 등록 정보를 입력하고 로그인 제출은 사용자에게 맡긴다. */
async function fillShippingLogin(page, account) {
  if (!account?.loginId || !account?.password || !isShippingLoginOrigin(page)) return false;
  const loginInput = await firstVisibleInput(page, LOGIN_ID_SELECTORS);
  const passwordInput = await firstVisibleInput(page, PASSWORD_SELECTORS);
  if (!loginInput || !passwordInput || !isShippingLoginOrigin(page)) return false;

  try {
    await loginInput.fill(account.loginId, { timeout: 5000 });
    if (!isShippingLoginOrigin(page)) return false;
    await passwordInput.fill(account.password, { timeout: 5000 });
    return true;
  } catch {
    // Playwright 오류에는 입력값이 포함될 수 있으므로 원문 오류를 전달하지 않는다.
    throw new Error("KSE 로그인 정보 자동 입력에 실패했습니다. 열린 브라우저에서 직접 입력해 주세요.");
  }
}

function isShippingOtpSetup(page) {
  return isShippingLoginOrigin(page) && new URL(page.url()).pathname.replace(/\/$/, "") === OTP_SETUP_PATH;
}

async function skipShippingOtpSetup(page) {
  const timeout = NAVIGATION_TIMEOUT_MS;
  const skip = page.locator("#btn_otp_skip");
  await skip.waitFor({ state: "visible", timeout });
  if (!isShippingOtpSetup(page)) throw new Error("KSE OTP 설정 화면이 변경되었습니다.");

  const { promise: confirmations, resolve, reject } = Promise.withResolvers();
  let received = 0;
  let accepted = 0;
  const onDialog = async (dialog) => {
    received += 1;
    try {
      if (received > 2 || !isShippingLoginOrigin(page) || !["confirm", "alert"].includes(dialog.type())) {
        await dialog.dismiss();
        reject(new Error("KSE OTP 설정에서 예상하지 못한 확인창이 열렸습니다."));
        return;
      }
      await dialog.accept();
      accepted += 1;
      if (accepted === 2) resolve();
    } catch {
      reject(new Error("KSE OTP 설정 확인창을 처리하지 못했습니다."));
    }
  };

  const timer = setTimeout(() => reject(new Error("KSE OTP 설정 확인창 두 개가 열리지 않았습니다.")), timeout);
  page.on("dialog", onDialog);
  try {
    await Promise.all([confirmations, skip.click({ timeout })]);
  } finally {
    page.off("dialog", onDialog);
    clearTimeout(timer);
  }

  await page.locator(`:is(${LOGOUT_SELECTOR}):visible`).first().waitFor({ state: "visible", timeout });
  if (!isShippingLoginOrigin(page)) throw new Error("KSE 로그아웃 표시를 확인하지 못했습니다.");
}

/** 기존 세션을 사용하거나 사용자 로그인과 OTP 설정 화면 처리를 기다린다. */
async function ensureShippingLogin(page, sourceUrl, account) {
  const navigation = { waitUntil: "domcontentloaded", timeout: NAVIGATION_TIMEOUT_MS };
  await page.goto(sourceUrl, navigation);

  if (!isShippingOtpSetup(page)) {
    const visibleInputs = LOGIN_INPUT_SELECTORS.map((selector) => `${selector}:visible`).join(", ");
    const hasLoginForm = await page.locator(visibleInputs).first().isVisible().catch(() => false);
    const initialLoginPath = new URL(page.url()).pathname;
    if (!initialLoginPath.toLowerCase().includes("login") && !hasLoginForm) return;

    const filled = await fillShippingLogin(page, account).catch(() => {
      console.warn("[SHIPPING LOGIN] 자동 입력하지 못했습니다. 열린 브라우저에서 직접 로그인해 주세요.");
      return false;
    });
    console.log(filled
      ? "[SHIPPING LOGIN] 등록한 계정을 입력했습니다. 열린 브라우저에서 로그인 버튼을 눌러주세요."
      : "[SHIPPING LOGIN] 열린 브라우저에서 KSE OMS 로그인을 완료해주세요.");

    await page.waitForFunction(({ origins, otpSetupPath, loginInputSelector, initialLoginPath, logoutSelector }) => {
      if (!origins.includes(location.origin)) return false;
      const pathname = location.pathname.replace(/\/$/, "");
      if (pathname === otpSetupPath) return true;
      const isVisible = (element) =>
        element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden";
      if (Array.from(document.querySelectorAll(loginInputSelector)).some(isVisible)) return false;
      return !pathname.toLowerCase().includes("login") ||
        (location.pathname === initialLoginPath && Array.from(document.querySelectorAll(logoutSelector)).some(isVisible));
    }, {
      origins: [...KSE_ORIGINS],
      otpSetupPath: OTP_SETUP_PATH,
      loginInputSelector: LOGIN_INPUT_SELECTORS.join(", "),
      initialLoginPath,
      logoutSelector: LOGOUT_SELECTOR,
    }, { timeout: LOGIN_TIMEOUT_MS });
    await page.waitForLoadState(navigation.waitUntil, { timeout: navigation.timeout });
  }

  if (isShippingOtpSetup(page)) {
    await skipShippingOtpSetup(page);
    await page.goto(sourceUrl, navigation);
    if (!isShippingLoginOrigin(page) || new URL(page.url()).pathname !== new URL(sourceUrl).pathname) {
      throw new Error("KSE OTP 설정 화면을 처리한 뒤 운송정보 조회 페이지로 돌아가지 못했습니다.");
    }
  }

  console.log("[SHIPPING LOGIN] 로그인 완료");
}

/** 계정 또는 인증 정보가 바뀌면 해당 계정의 새 세션을 사용한다. */
function getShippingProfileDirectory(baseDirectory, account) {
  if (!account) return path.resolve(baseDirectory);
  const digest = createHash("sha256")
    .update(JSON.stringify([account.id || "", account.loginId || "", account.authRevision || ""]))
    .digest("hex");
  return path.resolve(baseDirectory, `account-${digest}`);
}

module.exports = { ensureShippingLogin, fillShippingLogin, getShippingProfileDirectory };
