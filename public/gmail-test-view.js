(() => {
  const form = document.querySelector("#gmailTestForm");
  const recipient = document.querySelector("#gmailTestToEmail");
  const sendButton = document.querySelector("#gmailTestButton");
  const sendStatus = document.querySelector("#gmailTestStatus");
  const signupButton = document.querySelector("#openGoogleSignupButton");
  const signupStatus = document.querySelector("#googleSignupStatus");

  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (sendButton.disabled || !form.reportValidity()) return;

    const toEmail = recipient.value.trim();
    sendButton.disabled = true;
    recipient.disabled = true;
    sendStatus.textContent = "Gmail로 테스트 메일을 보내고 있습니다.";
    try {
      await window.collectorApp.sendGmailTest({ toEmail });
      sendStatus.textContent = "Gmail SMTP에서 메시지를 접수했습니다. 수신 계정의 받은편지함을 확인하세요.";
    } catch (error) {
      sendStatus.textContent = error.message;
    } finally {
      sendButton.disabled = false;
      recipient.disabled = false;
    }
  });

  signupButton.addEventListener("click", async () => {
    signupButton.disabled = true;
    signupStatus.textContent = "Google 공식 가입 화면을 열고 있습니다.";
    try {
      await window.collectorApp.openGoogleSignup();
      signupStatus.textContent = "기본 브라우저에서 Google 가입을 진행하세요.";
    } catch (error) {
      signupStatus.textContent = error.message;
    } finally {
      signupButton.disabled = false;
    }
  });
})();
