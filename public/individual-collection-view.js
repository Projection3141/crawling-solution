(() => {
  window.createIndividualCollectionView = function ({ form, elements, getState, getMall }) {
    const sites = { cheonyu: "천유", ccdome: "과자생각" };
    const key = site => "mall-collector-individual-account-" + site;
    let initialized = false;
    let syncVersion = 0;
    let syncError = "";
    let worker;

    function accountFor(site) {
      const id = localStorage.getItem(key(site));
      return getState().accounts.find(account => account.id === id && (!account.mall || account.mall === site));
    }

    function status() {
      const connection = document.getElementById("individualWorkerStatus");
      connection.textContent = worker?.workerConnected ? "백엔드에 연결됨"
        : worker?.serverReady ? "백엔드 실행 중 · 앱 연결 대기" : "백엔드 연결 대기";
      if (worker?.message) connection.textContent += " · " + worker.message;
      const profile = document.getElementById("individualProfileStatus");
      if (syncError) { profile.textContent = syncError; return; }
      const site = getMall();
      const state = getState();
      const accounts = state.accounts.filter(account => !account.mall || account.mall === site);
      if (!accounts.length) profile.textContent = sites[site] + " 수집에 사용할 계정을 등록하세요.";
      else if (site === "cheonyu" && !state.credentialProfiles.proxies.length) profile.textContent = "천유 수집에 사용할 프록시를 등록하세요.";
      else {
        const accountGuide = site === "cheonyu"
          ? "API 수집은 천유에서 사용할 수 있는 가장 최근 등록 계정으로 실행합니다."
          : "API 수집은 요청에 지정한 등록 계정으로 실행합니다.";
        profile.textContent = `${sites[site]} 등록 계정 ${accounts.length}개 · ${accountGuide} 브라우저를 표시하고 이미지를 차단합니다.`;
      }
    }

    async function sync() {
      if (!initialized) return;
      const version = ++syncVersion;
      for (const site of Object.keys(sites)) {
        if (!accountFor(site)) localStorage.removeItem(key(site));
      }
      try {
        await window.collectorApp.setIndividualAccountRegistry(getState().accounts.map(account => ({
          localCredentialId: account.id, accountId: account.loginId, accountPw: account.password,
          accountName: account.name, accountMall: account.mall || "",
        })));
        if (version === syncVersion) syncError = "";
      } catch {
        if (version === syncVersion) syncError = "등록 계정을 앱에 동기화하지 못했습니다. 앱을 다시 열어 연결 상태를 확인하세요.";
      }
      if (version === syncVersion) status();
    }

    function rememberAccount() {
      const site = getMall();
      const id = elements.accountSelect.value;
      if (id) localStorage.setItem(key(site), id);
      else localStorage.removeItem(key(site));
      status();
    }

    function display() {
      const enabled = elements.collectionMode.value === "individual";
      for (const group of form.querySelectorAll("[data-bulk-field], [data-individual-field]")) {
        group.hidden = group.hasAttribute("data-bulk-field") ? enabled : !enabled;
        for (const control of group.querySelectorAll("input,select,button")) control.disabled = group.hidden;
      }
      elements.individualProductId.required = enabled;
      document.getElementById("collectionProxyField").hidden = enabled && getMall() !== "cheonyu";
      if (enabled) status();
    }

    function restoreAccount() {
      if (elements.collectionMode.value !== "individual") return;
      const previous = accountFor(getMall());
      elements.accountSelect.value = previous?.id || "";
    }

    return {
      sync, rememberAccount, display, restoreAccount,
      initialize() {
        initialized = true;
        if (elements.accountSelect.value && !localStorage.getItem(key(getMall()))) rememberAccount();
        void sync();
      },
      setWorker(value) { worker = value; status(); },
    };
  };
})();
