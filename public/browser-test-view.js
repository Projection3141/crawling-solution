(() => {
  window.createBrowserTestView = function createBrowserTestView({ document, getApi }) {
    const form = document.querySelector("#browserTestForm");
    const url = document.querySelector("#browserTestUrl");
    const chromium = document.querySelector("#browserTestChromium");
    const chrome = document.querySelector("#browserTestChrome");
    const proxy = document.querySelector("#connectionTestProxy");
    const status = document.querySelector("#browserTestStatus");
    let running = false;

    async function open(mode) {
      if (running || !form.reportValidity()) return;
      if (!proxy.value) {
        status.textContent = "아래 접속 테스트에서 사용할 프록시를 먼저 선택하세요.";
        proxy.focus();
        return;
      }
      running = true;
      for (const control of [url, chromium, chrome]) control.disabled = true;
      status.textContent = mode === "chrome" ? "PC Chrome을 열고 있습니다." : "Chromium을 열고 있습니다.";
      try {
        const result = await getApi().openBrowserTest({ mode, url: url.value.trim(), proxyProfileId: proxy.value });
        status.textContent = result.message;
      } catch (error) {
        status.textContent = `브라우저를 열지 못했습니다: ${error.message}`;
      } finally {
        running = false;
        for (const control of [url, chromium, chrome]) control.disabled = false;
      }
    }

    return {
      bindEvents() {
        form.addEventListener("submit", event => event.preventDefault());
        chromium.addEventListener("click", () => { void open("chromium"); });
        chrome.addEventListener("click", () => { void open("chrome"); });
      },
    };
  };
})();
