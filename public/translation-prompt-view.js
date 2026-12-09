(() => {
  const api = window.collectorApp;
  const openButton = document.querySelector("#openTranslationPromptButton");
  const closeButton = document.querySelector("#closeTranslationPromptButton");
  const dialog = document.querySelector("#translationPromptDialog");
  const form = document.querySelector("#translationPromptForm");
  const fields = document.querySelector("#translationPromptFields");
  const sourceInput = document.querySelector("#translationRuleSourceText");
  const languageSelect = document.querySelector("#translationRuleTargetLanguage");
  const instructionInput = document.querySelector("#translationRuleInstruction");
  const profileSelect = document.querySelector("#translationRuleOpenAiProfile");
  const status = document.querySelector("#translationPromptStatus");
  const empty = document.querySelector("#translationPromptEmpty");
  const list = document.querySelector("#translationPromptList");
  const languages = { ja: "일본어", en: "영어" };
  const dateFormat = new Intl.DateTimeFormat("ko-KR", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Seoul",
  });
  const numberFormat = new Intl.NumberFormat("ko-KR");
  let busy = false;
  let rulesLoaded = false;

  function setStatus(message, failed = false) {
    status.hidden = !message;
    status.textContent = message;
    status.classList.toggle("is-error", failed);
  }

  function setBusy(value) {
    busy = value;
    fields.disabled = busy || !rulesLoaded;
    for (const button of list.querySelectorAll("button")) {
      button.disabled = busy || !rulesLoaded;
    }
  }

  function renderProfiles(profiles, unavailable) {
    const currentId = document.querySelector("#openAiProfileSelect")?.value;
    const firstOption = document.createElement("option");
    firstOption.value = "";
    firstOption.textContent = unavailable
      ? "API 키 목록 조회 실패"
      : profiles.length ? "기본 API 키 사용" : "등록된 API 키 없음";
    profileSelect.replaceChildren(firstOption);

    for (const profile of profiles) {
      const option = document.createElement("option");
      option.value = profile.id;
      option.textContent = profile.keyHint ? `${profile.name} (${profile.keyHint})` : profile.name;
      profileSelect.append(option);
    }

    profileSelect.disabled = profiles.length === 0;
    profileSelect.value = profiles.find(profile => profile.id === currentId)?.id || profiles[0]?.id || "";
  }

  function renderRules(rules) {
    list.replaceChildren();
    empty.hidden = rules.length > 0;

    const newestFirst = [...rules].sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt));
    for (const rule of newestFirst) {
      const item = document.createElement("li");
      item.className = "account-item";

      const details = document.createElement("div");
      const source = document.createElement("strong");
      source.textContent = rule.sourceText;
      const metadata = document.createElement("span");
      const time = document.createElement("time");
      time.dateTime = rule.createdAt;
      time.textContent = dateFormat.format(new Date(rule.createdAt));
      metadata.append(`${languages[rule.targetLanguage]} · `, time);
      const instruction = document.createElement("p");
      instruction.className = "translation-prompt-instruction";
      instruction.textContent = rule.instruction;
      details.append(source, metadata, instruction);

      const actions = document.createElement("div");
      actions.className = "account-actions";
      const deleteButton = document.createElement("button");
      deleteButton.type = "button";
      deleteButton.className = "danger-button";
      deleteButton.disabled = busy;
      deleteButton.textContent = "삭제";
      deleteButton.setAttribute("aria-label", `${rule.sourceText} ${languages[rule.targetLanguage]} 규칙 삭제`);
      deleteButton.addEventListener("click", () => deleteRule(rule.id));
      actions.append(deleteButton);
      item.append(details, actions);
      list.append(item);
    }
  }

  async function openManager() {
    if (dialog.open) return;
    dialog.showModal();
    if (busy) return;

    setBusy(true);
    const needsFirstLoad = !rulesLoaded;
    if (needsFirstLoad) setStatus("등록된 규칙을 불러오는 중입니다.");
    const [rulesResult, profilesResult] = await Promise.allSettled([
      api.listTranslationRules(),
      api.getCredentialProfiles(),
    ]);

    rulesLoaded = rulesResult.status === "fulfilled";
    if (rulesLoaded) {
      renderRules(rulesResult.value);
      if (needsFirstLoad) setStatus("");
    } else {
      list.replaceChildren();
      empty.hidden = true;
      setStatus(rulesResult.reason.message, true);
    }
    renderProfiles(profilesResult.value?.openAiKeys || [], profilesResult.status === "rejected");
    setBusy(false);
    if (dialog.open && document.activeElement === closeButton) sourceInput.focus();
  }

  async function addRule(event) {
    event.preventDefault();
    if (busy || !rulesLoaded) return;

    const sourceText = sourceInput.value.trim();
    const instruction = instructionInput.value.trim();
    if (!sourceText || !instruction) {
      setStatus("찾을 단어와 번역 규칙을 모두 입력하세요.", true);
      return;
    }

    setBusy(true);
    setStatus("아카이브에서 재번역할 상품을 확인하고 있습니다.");
    try {
      const { rules, reapplied, retranslation } = await api.addTranslationRule({
        sourceText,
        targetLanguage: languageSelect.value,
        instruction,
        openAiProfileId: profileSelect.value,
      });
      renderRules(rules);
      sourceInput.value = "";
      instructionInput.value = "";

      const savedMessage = reapplied ? "등록된 규칙을 다시 적용했습니다." : "규칙을 추가했습니다.";
      const { matched, updated, unchanged, skipped, failed, error } = retranslation;
      if (matched > 0) {
        const counts = [`대상 ${numberFormat.format(matched)}건 중 ${numberFormat.format(updated)}건 번역 갱신`];
        if (unchanged > 0) counts.push(`${numberFormat.format(unchanged)}건 기존 번역과 동일`);
        if (skipped > 0) counts.push(`${numberFormat.format(skipped)}건 제외`);
        if (failed > 0) counts.push(`${numberFormat.format(failed)}건 실패`);
        const details = error ? ` ${error}` : "";
        setStatus(`${savedMessage} ${counts.join(", ")}.${details}`, failed > 0 || Boolean(error));
      } else if (error) {
        setStatus(`${savedMessage} 아카이브 재번역 중 오류가 발생했습니다. ${error}`, true);
      } else {
        setStatus(`${savedMessage} 아카이브에 재번역할 상품이 없습니다.`);
      }
    } catch (error) {
      setStatus(error.message, true);
    } finally {
      setBusy(false);
      if (dialog.open) sourceInput.focus();
    }
  }

  async function deleteRule(id) {
    if (busy || !rulesLoaded) return;

    setBusy(true);
    try {
      renderRules(await api.deleteTranslationRule(id));
      setStatus("규칙을 삭제했습니다. 이후 상품 번역에 적용되지 않습니다.");
    } catch (error) {
      setStatus(error.message, true);
    } finally {
      setBusy(false);
      if (dialog.open) (list.querySelector("button") || sourceInput).focus();
    }
  }

  openButton.addEventListener("click", openManager);
  closeButton.addEventListener("click", () => dialog.close());
  form.addEventListener("submit", addRule);
})();
