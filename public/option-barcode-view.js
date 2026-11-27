(() => {
  window.createOptionBarcodeView = function ({ document, getApi, getAccounts }) {
    const get = id => document.getElementById(id);
    const form = get("optionBarcodeForm");
    const accountSelect = get("optionBarcodeAccount");
    const accountsNote = get("optionBarcodeAccountsNote");
    const start = get("optionBarcodeStart");
    const cancel = get("optionBarcodeCancel");
    const status = get("optionBarcodeStatus");
    const summary = get("optionBarcodeSummary");
    const proxy = get("connectionTestProxy");
    const browserMode = get("connectionTestBrowserMode");
    const connectionButton = get("connectionTestButton");
    const count = value => value.toLocaleString("ko-KR");
    let running = false;
    let progress = {};

    function cheonyuAccounts() {
      return getAccounts().filter(account => (!account.mall || account.mall === "cheonyu") &&
        account.loginId && account.password);
    }

    function accountOrder() {
      const accounts = cheonyuAccounts();
      const primary = accounts.find(account => account.id === accountSelect.value);
      if (!primary) return [];
      const unique = new Map();
      for (const account of [primary, ...accounts]) {
        const key = account.loginId.trim().toLowerCase();
        if (!unique.has(key)) unique.set(key, account);
      }
      return [...unique.values()];
    }

    function renderAccountsNote() {
      const fallbackCount = accountOrder().length - 1;
      let message = "같은 계정으로 새 브라우저에서 재시도한 후 다른 등록 계정을 사용합니다.";
      if (fallbackCount > 0) {
        message = `새 브라우저에서도 실패하면 다른 천유 계정 ${count(fallbackCount)}개를 등록 순서대로 사용합니다.`;
      } else if (fallbackCount === 0) {
        message = "같은 계정으로 새 브라우저에서 재시도합니다. 전환할 다른 천유 계정이 없습니다.";
      }
      accountsNote.textContent = message;
    }

    function setAccounts() {
      const accounts = cheonyuAccounts();
      const previous = accountSelect.value;
      accountSelect.replaceChildren();
      for (const [id, label] of [
        ["", accounts.length ? "천유 계정 선택" : "천유 계정을 먼저 등록하세요"],
        ...accounts.map(account => [account.id, `${account.name} (${account.loginId})`]),
      ]) {
        const option = document.createElement("option");
        option.value = id;
        option.textContent = label;
        accountSelect.append(option);
      }
      if (accounts.some(account => account.id === previous)) accountSelect.value = previous;
      renderAccountsNote();
    }

    function updateProgress(update) {
      const details = [];
      for (const key of ["savedThroughPage", "totalPages"]) {
        if (Number.isFinite(update[key])) progress[key] = update[key];
      }
      if (progress.savedThroughPage > 0) {
        const total = progress.totalPages > 0 ? ` / ${count(progress.totalPages)}` : "";
        details.push(`저장한 페이지 ${count(progress.savedThroughPage)}${total}`);
      }
      for (const [key, label, unit] of [
        ["optionBarcodeCount", "확인한 바코드", "건"],
        ["newOptionCount", "추가한 옵션", "개"],
        ["updatedOptionCount", "바코드를 갱신한 옵션", "개"],
        ["missingProductCount", "아카이브에 없는 상품", "개"],
        ["reviewProductCount", "옵션 확인이 필요한 상품", "개"],
      ]) {
        if (Number.isFinite(update[key])) progress[key] = update[key];
        if (Number.isFinite(progress[key])) details.push(`${label} ${count(progress[key])}${unit}`);
      }
      if (typeof update.cleanupPending === "boolean") progress.cleanupPending = update.cleanupPending;
      if (progress.cleanupPending) details.push("장바구니 정리가 남아 있습니다.");
      summary.textContent = details.join(" · ");
      if (update.message) status.textContent = update.message;
    }

    async function submit(event) {
      event.preventDefault();
      if (running) return;
      if (connectionButton.disabled) {
        status.textContent = "진행 중인 접속 테스트가 끝난 후 실행하세요.";
        return;
      }
      if (!proxy.value) {
        status.textContent = "위 접속 테스트에서 프록시를 먼저 선택하세요.";
        proxy.focus();
        return;
      }
      const accounts = accountOrder().map(account => ({
        accountId: account.loginId,
        accountPw: account.password,
        accountName: account.name,
        localCredentialId: account.id,
      }));
      if (!accounts.length) {
        status.textContent = "등록한 천유 계정을 선택하세요.";
        accountSelect.focus();
        return;
      }
      const controls = [start, accountSelect, proxy, browserMode, connectionButton];
      running = true;
      progress = {};
      summary.textContent = "";
      status.textContent = "천유에 로그인하고 전체 상품 목록을 확인합니다.";
      cancel.hidden = false;
      cancel.disabled = false;
      for (const control of controls) control.disabled = true;
      let unsubscribe;
      try {
        const api = getApi();
        unsubscribe = api.onOptionBarcodeProgress(updateProgress);
        const result = await api.runOptionBarcodeCollection({
          accounts,
          proxyProfileId: proxy.value,
          showBrowser: browserMode.value === "show",
        });
        updateProgress(result);
        if (!result.message) {
          status.textContent = result.canceled ? "옵션 바코드 수집을 취소했습니다." : "옵션 바코드 수집을 완료했습니다.";
        }
      } catch (error) {
        status.textContent = `옵션 바코드 수집을 종료했습니다. ${error.message}`;
      } finally {
        unsubscribe?.();
        for (const control of controls) control.disabled = false;
        cancel.hidden = true;
        running = false;
      }
    }

    async function requestCancel() {
      if (!running || cancel.disabled) return;
      cancel.disabled = true;
      status.textContent = "수집 취소를 요청했습니다.";
      try {
        const { canceled } = await getApi().cancelOptionBarcodeCollection();
        if (!canceled && running) cancel.disabled = false;
      } catch (error) {
        if (!running) return;
        status.textContent = error.message;
        cancel.disabled = false;
      }
    }

    return {
      setAccounts,
      bindEvents() {
        accountSelect.addEventListener("change", renderAccountsNote);
        form.addEventListener("submit", submit);
        cancel.addEventListener("click", requestCancel);
      },
    };
  };
})();
