(function () {
  window.createLifecycleCollectionView = function ({ document, getState, start, chooseOutput, getOutputDirectory }) {
    const element = name => document.getElementById(`lifecycle${name}`);
    const form = element("Form");
    const descriptions = {
      inventory: "로그인 필요 · 메인 페이지에서 선택한 베스트 목록에 들어가 상품·옵션별 재고를 팝업으로 확인합니다.",
      popular: "로그인 필요 · 천유 전체상품을 인기상품순으로 정렬해 상품·옵션별 재고를 확인합니다.",
      newProducts: "이번 달·지난달 신상품의 목록과 상세를 비로그인으로 읽습니다. 새 옵션 상품의 바코드는 선택한 계정으로 장바구니에서 확인합니다.",
      changes: "로그인 필요 · 품절 상태를 반영하거나 최근 재입고 상품의 팝업 재고를 확인합니다.",
    };
    const selectedAccounts = { popular: new Set(), changes: new Set() };
    let submitting = false;

    function parallelMode() {
      const kind = element("Kind").value;
      if (kind === "changes") return "changes";
      if (kind === "inventory" && element("Best").value === "popular") return "popular";
      return null;
    }

    function isValidProductLimit(limit) {
      return Number.isSafeInteger(limit) && limit >= 100 && limit % 100 === 0;
    }

    function updateScope() {
      const mode = parallelMode();
      if (!mode) {
        element("Scope").textContent = element("Kind").value === "inventory" ? "선택한 베스트 목록 전체"
          : element("NewProductScope").value === "productIds" ? "입력한 상품 번호의 상세정보와 옵션을 확인합니다."
          : "전체 카테고리 · 이번 달과 지난달의 모든 페이지 (한국 시간 기준)";
        return;
      }

      if (mode === "changes") {
        const change = element("Change").value;
        element("Scope").textContent = change === "soldOut" ? "전체 상품 목록 · 10페이지씩 자동 배정"
          : `최근 ${change === "restock90" ? 90 : 30}일 · 최신 재입고순 · 1페이지씩 자동 배정`;
        const accounts = getAccountsForSelection(getState());
        const first = accounts.find(account => account.id === selectedAccounts.changes.values().next().value);
        element("AccountsHelp").textContent = change === "soldOut" ? "계정이 작업을 끝내면 다음 페이지 묶음을 맡습니다."
          : first ? `기준 계정은 ${accountLabel(first, accounts)}입니다. 이 계정의 이전 확인 기록을 사용합니다.`
          : "첫 번째로 선택한 계정의 목록과 이전 확인 기록을 기준으로 확인합니다.";
        return;
      }

      const accountCount = selectedAccounts.popular.size;
      const input = element("ProductLimit");
      const limit = Number(input.value);
      const total = accountCount * limit;
      const valid = isValidProductLimit(limit);
      const limitHelp = "계정당 수집 개수를 100개 단위로 입력하세요.";
      input.setCustomValidity(input.value && !valid ? limitHelp : "");
      element("AccountsHelp").textContent = "선택한 순서대로 인기상품 순위 구간을 배정합니다.";
      element("Scope").textContent = accountCount > 0 && valid && Number.isSafeInteger(total)
        ? `${accountCount}개 계정이 인기상품 1~${total.toLocaleString("ko-KR")}위를 동시에 나눠 수집합니다.`
        : limitHelp;
    }

    function updateMode() {
      const kind = element("Kind").value;
      const mode = parallelMode();
      const popular = mode === "popular";
      const loginRequired = kind !== "newProducts";
      const selectedProducts = kind === "newProducts" && element("NewProductScope").value === "productIds";
      element("KindHelp").textContent = selectedProducts
        ? "입력한 상품 번호의 상세를 비로그인으로 읽습니다. 옵션 상품의 바코드는 선택한 계정으로 장바구니에서 확인합니다."
        : descriptions[popular ? "popular" : kind];
      element("NewProductScope").hidden = kind !== "newProducts";
      element("NewProductScope").disabled = kind !== "newProducts" || submitting;
      element("NewProductIdsField").hidden = !selectedProducts;
      element("NewProductIds").disabled = !selectedProducts || submitting;
      element("Best").disabled = kind !== "inventory";
      element("BestField").hidden = kind !== "inventory";
      element("BestHelp").hidden = popular;
      element("SurplusExclusion").hidden = !popular;
      element("SurplusExclusion").disabled = !popular || submitting;
      element("SurplusExclusionHelp").hidden = !popular;
      element("AccountField").hidden = Boolean(mode);
      element("Account").disabled = Boolean(mode);
      element("AccountsField").hidden = !mode;
      if (mode) renderAccountSelection(getAccountsForSelection(getState()), selectedAccounts[mode]);
      element("Change").disabled = kind !== "changes";
      element("ChangeField").hidden = kind !== "changes";
      const soldOut = element("Change").value === "soldOut";
      element("ChangeHelp").textContent = soldOut
        ? "전체 상품 목록의 품절 표시를 확인해 아카이브의 판매 상태만 품절로 바꿉니다."
        : "처음에는 선택 기간 전체를 확인하고, 이후에는 기준 계정의 마지막 확인 기록 이후에 재입고된 상품을 확인합니다.";
      element("ProductLimit").hidden = !popular;
      element("ProductLimit").disabled = !popular;
      element("ScopeLabel").textContent = popular ? "계정당 수집 개수" : mode === "changes" ? "페이지 배정" : "수집 범위";
      updateScope();
      element("OpenAi").disabled = loginRequired;
      element("Delay").disabled = loginRequired;
      element("RepeatDays").disabled = element("RunMode").value !== "repeat";
      element("Submit").disabled = submitting;
    }
    function options(select, items, placeholder, label = item => item.name) {
      const selected = select.value;
      select.replaceChildren();
      const blank = document.createElement("option");
      blank.value = "";
      blank.textContent = placeholder;
      select.append(blank);
      for (const item of items) {
        const option = document.createElement("option");
        option.value = item.id;
        option.textContent = label(item);
        select.append(option);
      }
      if (items.some(item => item.id === selected)) select.value = selected;
    }

    function getCheonyuAccounts(state) {
      return state.accounts.filter(account => !account.mall || account.mall === "cheonyu");
    }

    function getAccountsForSelection(state) {
      return getCheonyuAccounts(state);
    }

    function accountLabel(account, accounts) {
      return account.id && accounts.some(item => item.id !== account.id && item.name === account.name)
        ? `${account.name} (${account.loginId})`
        : account.name;
    }

    function renderAccountSelection(accounts, selectedIds) {
      const validIds = new Set(accounts.map(account => account.id));
      for (const id of selectedIds) {
        if (!validIds.has(id)) selectedIds.delete(id);
      }
      const fields = accounts.map(account => {
        const label = document.createElement("label");
        const name = document.createElement("span");
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.name = "lifecycleAccountSelection";
        checkbox.value = account.id;
        checkbox.checked = selectedIds.has(account.id);
        name.append(checkbox, ` ${accountLabel(account, accounts)}`);
        label.append(name);
        return label;
      });
      element("Accounts").replaceChildren(...fields);
      if (!fields.length) element("Accounts").textContent = "천유 계정을 등록하세요.";
    }

    function refresh() {
      const state = getState();
      options(element("Proxy"), state.credentialProfiles.proxies.filter(profile => {
        if (profile.provider) return ["decodo", "dataimpulse"].includes(profile.provider);
        try { return ["gate.decodo.com", "gw.dataimpulse.com"].includes(new URL(profile.server).hostname); } catch { return false; }
      }), "Decodo / DataImpulse 프록시 선택");
      const accounts = getCheonyuAccounts(state);
      options(element("Account"), accounts, accounts.length ? "등록 계정 선택" : "천유 계정을 먼저 등록하세요", account => accountLabel(account, accounts));
      options(element("OpenAi"), state.credentialProfiles.openAiKeys, "한국어 원문 수집");
      element("Output").value = getOutputDirectory();
      updateMode();
    }
    function integer(name, minimum) {
      const value = Number(element(name).value);
      if (!Number.isSafeInteger(value) || value < minimum) throw new Error("수집 범위와 주기는 올바른 정수로 입력하세요.");
      return value;
    }

    function newProductIds() {
      const ids = element("NewProductIds").value.split(",").map(value => value.trim());
      if (ids.length > 50) throw new Error("상품 번호는 중복을 포함해 최대 50개 입력할 수 있습니다.");
      if (ids.some(value => !/^[1-9]\d*$/.test(value))) {
        throw new Error("상품 번호를 쉼표로 구분해 입력하세요. 빈 항목, 0으로 시작하는 번호, 음수와 숫자가 아닌 값은 사용할 수 없습니다.");
      }
      return [...new Set(ids)];
    }

    function accountFields(account) {
      return account?.id ? { accountId: account.loginId, accountPw: account.password,
        accountName: account.name, localCredentialId: account.id } : {};
    }

    function batchPayloads(input, mode) {
      const accounts = new Map(getAccountsForSelection(getState()).map(account => [account.id, account]));
      const selected = [...selectedAccounts[mode]].map(id => accounts.get(id));
      if (!selected.length || selected.some(account => !account)) throw new Error("수집에 사용할 천유 계정을 한 개 이상 선택하세요.");
      const payloads = selected.map(account => ({ ...input, ...accountFields(account) }));
      if (mode === "changes") return payloads;
      const limit = Number(element("ProductLimit").value);
      if (!isValidProductLimit(limit)) throw new Error("계정당 수집 개수를 100개 단위로 입력하세요.");
      if (!Number.isSafeInteger(selected.length * limit)) throw new Error("계정당 수집 개수를 줄여 전체 수집 개수가 입력 한도를 넘지 않도록 하세요.");
      const excludeSurplus = element("SurplusExclusion").getAttribute("aria-pressed") === "true";
      return payloads.map((payload, index) => ({ ...payload,
        ...(excludeSurplus && { excludePreviousSurplusStock: true }),
        inventoryProductLimit: limit, inventoryProductOffset: index * limit }));
    }

    function payload() {
      const kind = element("Kind").value;
      const input = { mall: "cheonyu", collectionKind: kind,
        collectionMode: kind === "newProducts" ? "detail" : "general",
        category: "ALL", proxyProfileId: element("Proxy").value,
        detailRequestDelayMs: kind === "newProducts" ? integer("Delay", 0) : 0,
        showBrowser: element("Browser").value !== "hide",
        blockImages: element("Browser").value === "show-no-images",
        executionOptions: { runMode: element("RunMode").value, repeatScheduleType: "interval",
          repeatValue: integer("RepeatDays", 1), repeatUnit: "day" },
      };
      if (kind !== "changes") Object.assign(input, { pageStart: 1, pageEnd: 0 });
      if (kind === "inventory") input.inventoryBest = element("Best").value;
      if (kind === "changes") input.changeType = element("Change").value;
      if (kind === "newProducts") {
        input.newProductScope = element("NewProductScope").value;
        if (!["recentMonths", "productIds"].includes(input.newProductScope)) throw new Error("새 제품 수집 범위를 선택하세요.");
        if (input.newProductScope === "productIds") input.newProductIds = newProductIds();
      }
      if (!input.proxyProfileId) throw new Error("Decodo 또는 DataImpulse 프록시를 등록하고 선택하세요.");
      const mode = parallelMode();
      if (mode) return batchPayloads(input, mode);
      const account = getCheonyuAccounts(getState()).find(item => item.id === element("Account").value);
      if (!account) throw new Error("천유 계정을 한 개 이상 등록하고 수집에 사용할 계정을 선택하세요.");
      Object.assign(input, accountFields(account));
      if (kind === "newProducts" && element("OpenAi").value) input.openAiProfileId = element("OpenAi").value;
      return input;
    }
    form.addEventListener("submit", async event => {
      event.preventDefault();
      submitting = true;
      updateMode();
      element("Message").textContent = "수집을 준비하고 있습니다.";
      try {
        const input = payload();
        await start(input);
        if (Array.isArray(input) && input[0]?.excludePreviousSurplusStock) {
          element("SurplusExclusion").setAttribute("aria-pressed", "false");
        }
        element("Message").textContent = "실행 현황에 수집 작업을 추가했습니다.";
      } catch (error) { element("Message").textContent = error.message; }
      finally { submitting = false; updateMode(); }
    });
    element("Kind").addEventListener("change", () => {
      element("Message").textContent = "";
      updateMode();
    });
    element("RunMode").addEventListener("change", updateMode);
    element("NewProductScope").addEventListener("change", updateMode);
    element("Best").addEventListener("change", updateMode);
    element("SurplusExclusion").addEventListener("click", event => {
      const button = event.currentTarget;
      button.setAttribute("aria-pressed", String(button.getAttribute("aria-pressed") !== "true"));
    });
    element("Change").addEventListener("change", updateMode);
    element("ProductLimit").addEventListener("input", updateScope);
    element("Accounts").addEventListener("change", event => {
      const checkbox = event.target;
      if (checkbox.name !== "lifecycleAccountSelection") return;
      const selectedIds = selectedAccounts[parallelMode()];
      if (!selectedIds) return;
      if (checkbox.checked) selectedIds.add(checkbox.value);
      else selectedIds.delete(checkbox.value);
      updateScope();
    });
    element("ChooseOutput").addEventListener("click", async () => {
      await chooseOutput();
      element("Output").value = getOutputDirectory();
    });
    updateMode();
    return { refresh };
  };
})();
