(() => {
  window.createOliveYoungCollectionView = function ({ document, getApi }) {
    const form = document.getElementById("oliveYoungCollectionForm");
    const scope = document.getElementById("oliveYoungScope");
    const limitField = document.getElementById("oliveYoungLimitField");
    const limit = document.getElementById("oliveYoungLimit");
    const proxy = document.getElementById("oliveYoungProxy");
    const browserMode = document.getElementById("oliveYoungBrowserMode");
    const delay = document.getElementById("oliveYoungDelay");
    const openAi = document.getElementById("oliveYoungOpenAi");
    const submit = document.getElementById("oliveYoungSubmit");
    const cancel = document.getElementById("oliveYoungCancel");
    const status = document.getElementById("oliveYoungStatus");
    const result = document.getElementById("oliveYoungResult");
    const resultPath = document.getElementById("oliveYoungResultPath");
    const controls = [scope, proxy, browserMode, delay, openAi];
    let activeRun = null;

    function refreshControls() {
      const running = activeRun !== null;
      const ranking = scope.value === "ranking";
      for (const control of controls) control.disabled = running;
      limitField.hidden = !ranking;
      limit.disabled = running || !ranking;
      submit.disabled = running || !ranking;
    }

    function setProfiles(select, profiles) {
      const selected = select.value;
      select.replaceChildren(select.options[0]);
      for (const profile of profiles) {
        const option = document.createElement("option");
        option.value = profile.id;
        option.textContent = profile.name;
        select.append(option);
      }
      select.value = profiles.some(profile => profile.id === selected) ? selected : "";
    }

    function setCredentialProfiles({ proxies, openAiKeys }) {
      setProfiles(proxy, proxies);
      setProfiles(openAi, openAiKeys);
    }

    function showResultPath(filePath) {
      resultPath.value = filePath || "";
      result.hidden = !filePath;
    }

    function showProgress({ stage, total, collected, processed, message }) {
      if (stage === "main") status.textContent = "올리브영 메인 페이지에 접속 중입니다.";
      if (stage === "ranking") status.textContent = "올리브영 랭킹 상품을 확인 중입니다.";
      if (stage === "detail") status.textContent = `상품 상세 정보를 수집 중입니다. (${processed}/${total}) · ${collected}개 저장`;
      if (stage === "retry") status.textContent = message || "새 브라우저에서 상품을 재시도 중입니다.";
      if (stage === "translation") status.textContent = `상품 정보를 번역 중입니다. (${processed + 1}/${total}) · ${collected}개 저장`;
    }

    scope.addEventListener("change", refreshControls);
    refreshControls();

    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (activeRun || scope.value !== "ranking" || !limit.value || !proxy.value) return;

      const run = { canceling: false };
      activeRun = run;
      const input = {
        proxyProfileId: proxy.value,
        openAiProfileId: openAi.value,
        browserMode: browserMode.value,
        requestDelayMs: delay.valueAsNumber,
        scope: scope.value,
        limit: Number(limit.value),
      };
      refreshControls();
      cancel.disabled = false;
      status.textContent = "올리브영 수집을 준비 중입니다.";
      showResultPath();
      let unsubscribe;
      try {
        const api = getApi();
        unsubscribe = api.onOliveYoungProgress(progress => {
          if (activeRun !== run) return;
          if (progress.filePath) showResultPath(progress.filePath);
          if (!run.canceling) showProgress(progress);
        });
        const { collected, total, filePath, failed, translationFailed, translationError } = await api.collectOliveYoung(input);
        const summary = total < input.limit
          ? `랭킹 상품 ${collected}개를 수집했습니다. 요청한 ${input.limit}개 중 ${total}개를 확인할 수 있었습니다.`
          : `랭킹 상품 ${total}개 중 ${collected}개를 수집했습니다.`;
        const notices = [summary];
        if (failed) notices.push(`수집 실패 ${failed}개.`);
        if (translationFailed) {
          notices.push(`번역에 실패한 ${translationFailed}개는 한국어 원문으로 저장했습니다.`);
          if (translationError) notices.push(translationError);
        }
        status.textContent = notices.join(" ");
        showResultPath(filePath);
      } catch (error) {
        status.textContent = error.message;
      } finally {
        unsubscribe?.();
        activeRun = null;
        refreshControls();
        cancel.disabled = true;
      }
    });

    cancel.addEventListener("click", async () => {
      const run = activeRun;
      if (!run || run.canceling) return;
      run.canceling = true;
      cancel.disabled = true;
      status.textContent = "올리브영 수집을 취소 중입니다.";
      try {
        await getApi().cancelOliveYoung();
      } catch (error) {
        if (activeRun !== run) return;
        run.canceling = false;
        cancel.disabled = false;
        status.textContent = error.message;
      }
    });

    return { setCredentialProfiles };
  };
})();
