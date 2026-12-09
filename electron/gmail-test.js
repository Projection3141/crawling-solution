const mailer = require("../src/common/email/sendGmail");

const SMTP_ERROR_MESSAGES = new Map([
  ["EMAIL_ENV_MISSING", "환경변수 EMAIL_USER와 EMAIL_PASS에 Gmail 주소와 앱 비밀번호를 설정해 주세요."],
  ["EMAIL_INPUT_INVALID", "수신 이메일 주소를 확인해 주세요."],
  ["EAUTH", "Gmail SMTP 인증에 실패했습니다. 발신 주소와 앱 비밀번호를 확인해 주세요."],
  ["ETIMEDOUT", "Gmail SMTP 연결 또는 응답 시간이 초과되었습니다."],
  ["EENVELOPE", "Gmail SMTP 서버가 발신 또는 수신 주소를 거부했습니다."],
]);

let gmailTestRunning = false;

async function sendGmailTest(input) {
  if (gmailTestRunning) throw new Error("Gmail 발송 테스트가 진행 중입니다.");

  gmailTestRunning = true;
  let result;
  try {
    result = await mailer.sendGmail(
      "Mall Collector",
      input?.toEmail,
      "Mall Collector Gmail 발송 테스트",
      "<p>Mall Collector에서 보낸 Gmail 발송 테스트 메일입니다.</p>",
    );
  } catch (error) {
    // 원본 응답에는 메일 주소 등 SMTP 세부 정보가 포함될 수 있다.
    const message = SMTP_ERROR_MESSAGES.get(error?.code) || "Gmail 테스트 메일 발송에 실패했습니다.";
    throw new Error(message);
  } finally {
    gmailTestRunning = false;
  }

  if (!result?.accepted?.length) {
    throw new Error("Gmail SMTP 서버가 수신 주소를 받아들이지 않았습니다.");
  }
}

module.exports = { sendGmailTest };
