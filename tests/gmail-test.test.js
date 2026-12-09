process.env.PLAYWRIGHT_BROWSERS_PATH ||= "0";
const assert = require("node:assert/strict");
const path = require("node:path");
const { test } = require("node:test");
const nodemailer = require("nodemailer");
const { chromium } = require("rebrowser-playwright");
const mailer = require("../src/common/email/sendGmail");
const { sendGmail } = mailer;
const { sendGmailTest } = require("../electron/gmail-test");
const { getPublicDefaults } = require("../src/config");

test("Gmail 발송은 계정 설정을 확인하고 단일 수신자에게 직접 연결한다", async t => {
  const credentials = { EMAIL_USER: "sender@gmail.com", EMAIL_PASS: "fixture-app-password" };
  for (const name of Object.keys(credentials)) {
    const previous = process.env[name];
    delete process.env[name];
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }

  const to = "recipient@example.test";
  const subject = "Gmail 발송 확인";
  const html = "<p>테스트 메일입니다.</p>";
  const response = { messageId: "fixture-id", accepted: [to] };
  const failure = Object.assign(new Error("fixture SMTP failure"), { code: "EAUTH" });
  const sendMail = t.mock.fn(async () => response);
  const createTransport = t.mock.method(nodemailer, "createTransport", () => ({ sendMail }));

  await assert.rejects(sendGmail("테스트", to, subject, html), { code: "EMAIL_ENV_MISSING" });
  Object.assign(process.env, credentials);
  for (const recipient of ["수신자 <recipient@example.test>", `${to}, another@example.test`, `${to}\r\nBcc: another@example.test`]) {
    await assert.rejects(sendGmail("테스트", recipient, subject, html), { code: "EMAIL_INPUT_INVALID" });
  }
  assert.equal(createTransport.mock.callCount(), 0);

  assert.equal(await sendGmail("테스트", to, subject, html), response);
  const [options] = createTransport.mock.calls[0].arguments;
  assert.equal(options.service, "gmail");
  assert.deepEqual(options.auth, { user: credentials.EMAIL_USER, pass: credentials.EMAIL_PASS });
  assert.equal(options.proxy, undefined);
  assert.deepEqual(sendMail.mock.calls[0].arguments, [{
    from: { name: "테스트", address: credentials.EMAIL_USER }, to, subject, html,
  }]);

  sendMail.mock.mockImplementationOnce(async () => { throw failure; });
  await assert.rejects(sendGmail("테스트", to, subject, html), error => error === failure);
});

test("Gmail 테스트 요청은 고정 테스트 메시지를 사용하고 SMTP 오류를 안전하게 표시한다", async t => {
  const toEmail = "recipient@example.test";
  const acceptance = Promise.withResolvers();
  const send = t.mock.method(mailer, "sendGmail", () => acceptance.promise);
  const pending = sendGmailTest({ toEmail, subject: "ignored", html: "ignored", proxyProfileId: "ignored" });
  try {
    await assert.rejects(sendGmailTest({ toEmail }), /진행 중/);
    assert.equal(send.mock.callCount(), 1);
  } finally {
    acceptance.resolve({ accepted: [toEmail] });
  }
  assert.equal(await pending, undefined);
  const [fromName, recipient, subject, html] = send.mock.calls[0].arguments;
  assert.equal(fromName, "Mall Collector");
  assert.equal(recipient, toEmail);
  assert.match(subject, /Gmail 발송 테스트/);
  assert.match(html, /<p>/);
  assert.doesNotMatch(html, /ignored/);

  send.mock.mockImplementationOnce(async () => ({ accepted: [], rejected: [toEmail] }));
  await assert.rejects(sendGmailTest({ toEmail }));
  send.mock.mockImplementationOnce(async () => {
    throw Object.assign(new Error("fixture-raw-secret"), { code: "EAUTH" });
  });
  await assert.rejects(sendGmailTest({ toEmail }), error => {
    assert.match(error.message, /인증/);
    assert.doesNotMatch(error.message, /fixture-raw-secret/);
    return true;
  });
});

test("테스트 탭에서 Gmail 발송과 Google 가입 열기를 프록시 선택과 독립적으로 실행한다", async t => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== "https://collector.invalid") return route.abort();
    const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
    if (!/^[\w.-]+$/.test(file)) return route.fulfill({ status: 404 });
    return route.fulfill({ path: path.join(__dirname, "../public", file) });
  });
  await page.addInitScript(defaults => {
    const fixture = window.gmailFixture = { sends: [], signups: [] };
    window.collectorApp = {
      getDefaults: async () => ({ ...defaults, app: { version: "fixture" } }),
      getState: async () => ({ runs: [], activeRuns: [], shipping: {} }),
      getBrands: async () => ({ brands: [], recent: [], used: 0, remaining: 10, limit: 10 }),
      getCredentialProfiles: async () => ({ proxies: [{ id: "fixture-proxy", name: "테스트 프록시" }], openAiKeys: [], shippingAccounts: [] }),
      getUploadApiSettings: async () => ({ uploadApiUrl: "https://fixture.invalid/" }),
      getCollectionUploadLogs: async () => ({ items: [], page: 1, totalPages: 1, totalCount: 0 }),
      onStateChanged: () => () => {},
      sendGmailTest: async input => {
        fixture.sends.push(input);
        if (fixture.failSend) throw new Error("테스트용 SMTP 오류");
        await new Promise(resolve => { fixture.finishSend = resolve; });
      },
      openGoogleSignup: async (...args) => {
        fixture.signups.push(args);
        if (fixture.failSignup) throw new Error("테스트용 브라우저 오류");
      },
    };
  }, getPublicDefaults({}, "fixture-output"));

  await page.goto("https://collector.invalid/");
  await page.locator('[data-view="test"]').click();
  await page.locator("#connectionTestProxy").selectOption("fixture-proxy");
  const email = page.locator("#gmailTestToEmail");
  const submit = page.locator("#gmailTestButton");
  const sendStatus = page.locator("#gmailTestStatus");
  const signup = page.locator("#openGoogleSignupButton");
  const signupStatus = page.locator("#googleSignupStatus");

  await email.fill("not-an-email");
  await submit.click();
  assert.deepEqual(await page.evaluate(() => window.gmailFixture.sends), []);

  await email.fill("recipient@example.test");
  await submit.click();
  assert.equal(await submit.isDisabled(), true);
  assert.deepEqual(await page.evaluate(() => window.gmailFixture.sends), [{ toEmail: "recipient@example.test" }]);
  await page.evaluate(() => window.gmailFixture.finishSend());
  await sendStatus.filter({ hasText: /받은편지함/ }).waitFor();
  assert.equal(await submit.isEnabled(), true);

  await page.evaluate(() => { window.gmailFixture.failSend = true; });
  await submit.click();
  await sendStatus.filter({ hasText: /테스트용 SMTP 오류/ }).waitFor();
  assert.equal(await submit.isEnabled(), true);

  await signup.click();
  await signupStatus.filter({ hasText: /기본 브라우저/ }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.gmailFixture.signups), [[]]);
  await page.evaluate(() => { window.gmailFixture.failSignup = true; });
  await signup.click();
  await signupStatus.filter({ hasText: /테스트용 브라우저 오류/ }).waitFor();
  assert.equal(await signup.isEnabled(), true);
});
