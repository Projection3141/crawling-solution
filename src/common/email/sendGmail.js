const nodemailer = require("nodemailer");

const EMAIL_PATTERN = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

/** Gmail SMTP로 한 명에게 HTML 메일을 보내고 발송 결과를 반환한다. */
async function sendGmail(fromName, toEmail, subject, html) {
  if ([fromName, toEmail, subject, html].some(value => typeof value !== "string" || !value.trim())) {
    throw Object.assign(new Error("메일 발송 필수값은 비어 있지 않은 문자열이어야 합니다."), {
      code: "EMAIL_INPUT_INVALID",
    });
  }

  const recipient = toEmail.trim();
  if (recipient.length > 254 || !EMAIL_PATTERN.test(recipient) || /[\r\n]/.test(fromName + subject)) {
    throw Object.assign(new Error("수신 이메일 주소와 발신명, 제목을 확인하세요."), {
      code: "EMAIL_INPUT_INVALID",
    });
  }

  // Electron의 환경 설정 로더가 .env를 읽고 프로세스 환경에 반영한다.
  const user = process.env.EMAIL_USER?.trim();
  const pass = process.env.EMAIL_PASS?.trim();
  if (!user || !pass) {
    throw Object.assign(new Error("EMAIL_USER 또는 EMAIL_PASS 환경변수가 없습니다."), {
      code: "EMAIL_ENV_MISSING",
    });
  }

  const transporter = nodemailer.createTransport({
    service: "gmail",
    auth: { user, pass },
    dnsTimeout: 10_000,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });

  return transporter.sendMail({
    from: { name: fromName.trim(), address: user },
    to: recipient,
    subject,
    html,
  });
}

module.exports = { sendGmail };
