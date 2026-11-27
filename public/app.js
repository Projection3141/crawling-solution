// public/app.js

const ACCOUNT_STORAGE_KEY = "mall-collector-accounts-v1";
const SELECTED_ACCOUNT_STORAGE_KEY = "mall-collector-selected-account-id";
const PROXY_PROFILE_STORAGE_KEY = "mall-collector-proxy-profile-id";
const OPENAI_PROFILE_STORAGE_KEY = "mall-collector-openai-profile-id";

const CART_ACCOUNT_STORAGE_KEYS = Object.freeze({
  cheonyu: "mall-collector-cart-account-cheonyu",
  ccdome: "mall-collector-cart-account-ccdome",
});

const elements = {
  form: document.querySelector("#collectorForm"),
  mall: document.querySelector("#mall"),
  category: document.querySelector("#category"),
  accountSelect: document.querySelector("#accountSelect"),
  accountHelp: document.querySelector("#accountHelp"),
  openAccountManagerButton: document.querySelector("#openAccountManagerButton"),
  accountManagerModal: document.querySelector("#accountManagerModal"),
  closeAccountManagerButton: document.querySelector("#closeAccountManagerButton"),
  cancelAccountManagerButton: document.querySelector("#cancelAccountManagerButton"),
  accountRegisterName: document.querySelector("#accountRegisterName"),
  accountRegisterId: document.querySelector("#accountRegisterId"),
  accountRegisterPw: document.querySelector("#accountRegisterPw"),
  registerAccountButton: document.querySelector("#registerAccountButton"),
  accountList: document.querySelector("#accountList"),
  collectionMode: document.querySelector("#collectionMode"),
  collectionModeHelp: document.querySelector("#collectionModeHelp"),
  generalGuide: document.querySelector("#generalGuide"),
  detailGuide: document.querySelector("#detailGuide"),
  runMode: document.querySelector("#runMode"),
  runModeHelp: document.querySelector("#runModeHelp"),
  repeatSettings: document.querySelector("#repeatSettings"),
  repeatScheduleType: document.querySelector("#repeatScheduleType"),
  repeatIntervalControl: document.querySelector("#repeatIntervalControl"),
  repeatValue: document.querySelector("#repeatValue"),
  repeatUnit: document.querySelector("#repeatUnit"),
  repeatTimeControl: document.querySelector("#repeatTimeControl"),
  repeatTime: document.querySelector("#repeatTime"),
  repeatScheduleHelp: document.querySelector("#repeatScheduleHelp"),
  browserMode: document.querySelector("#browserMode"),
  cheonyuProxyProfileSelect: document.querySelector("#cheonyuProxyProfileSelect"),
  cheonyuProxyHelp: document.querySelector("#cheonyuProxyHelp"),
  openProxyManagerButton: document.querySelector("#openProxyManagerButton"),
  proxyManagerModal: document.querySelector("#proxyManagerModal"),
  closeProxyManagerButton: document.querySelector("#closeProxyManagerButton"),
  proxyFormTitle: document.querySelector("#proxyFormTitle"),
  proxyRegisterProvider: document.querySelector("#proxyRegisterProvider"),
  proxyProviderHelp: document.querySelector("#proxyProviderHelp"),
  proxyRegisterName: document.querySelector("#proxyRegisterName"),
  proxyRegisterServer: document.querySelector("#proxyRegisterServer"),
  proxyRegisterUsername: document.querySelector("#proxyRegisterUsername"),
  proxyRegisterPassword: document.querySelector("#proxyRegisterPassword"),
  proxyIncludeInRotation: document.querySelector("#proxyIncludeInRotation"),
  saveProxyProfileButton: document.querySelector("#saveProxyProfileButton"),
  proxyProfileList: document.querySelector("#proxyProfileList"),
  proxyManagerMessage: document.querySelector("#proxyManagerMessage"),
  openAiProfileSelect: document.querySelector("#openAiProfileSelect"),
  openAiProfileHelp: document.querySelector("#openAiProfileHelp"),
  openOpenAiManagerButton: document.querySelector("#openOpenAiManagerButton"),
  openAiManagerModal: document.querySelector("#openAiManagerModal"),
  closeOpenAiManagerButton: document.querySelector("#closeOpenAiManagerButton"),
  cancelOpenAiManagerButton: document.querySelector("#cancelOpenAiManagerButton"),
  openAiFormTitle: document.querySelector("#openAiFormTitle"),
  openAiRegisterName: document.querySelector("#openAiRegisterName"),
  openAiRegisterKey: document.querySelector("#openAiRegisterKey"),
  saveOpenAiProfileButton: document.querySelector("#saveOpenAiProfileButton"),
  openAiProfileList: document.querySelector("#openAiProfileList"),
  openAiManagerMessage: document.querySelector("#openAiManagerMessage"),
  outputDirectory: document.querySelector("#outputDirectory"),
  chooseOutputButton: document.querySelector("#chooseOutputButton"),
  openSettingsButton: document.querySelector("#openSettingsButton"),
  uploadApiSettingsForm: document.querySelector("#uploadApiSettingsForm"),
  uploadApiUrl: document.querySelector("#uploadApiUrl"),
  uploadApiUrlHelp: document.querySelector("#uploadApiUrlHelp"),
  saveUploadApiUrlButton: document.querySelector("#saveUploadApiUrlButton"),
  sendTestNotificationButton: document.querySelector("#sendTestNotificationButton"),
  testNotificationStatus: document.querySelector("#testNotificationStatus"),
  pageStart: document.querySelector("#pageStart"),
  pageEnd: document.querySelector("#pageEnd"),
  pageEndHelp: document.querySelector("#pageEndHelp"),
  detailTargetMode: document.querySelector("#detailTargetMode"),
  detailTargetModeHelp: document.querySelector("#detailTargetModeHelp"),
  detailRequestDelayMs: document.querySelector("#detailRequestDelayMs"),
  proxyRotationPages: document.querySelector("#proxyRotationPages"),
  runButton: document.querySelector("#runButton"),
  mallHelp: document.querySelector("#mallHelp"),
  categoryHelp: document.querySelector("#categoryHelp"),
  appBadge: document.querySelector("#appBadge"),
  shippingToggleButton: document.querySelector("#shippingToggleButton"),
  shippingStatusText: document.querySelector("#shippingStatusText"),
  collectionUploadToggleButton: document.querySelector("#collectionUploadToggleButton"),
  collectionUploadStatusText: document.querySelector("#collectionUploadStatusText"),

  activeRunCount: document.querySelector("#activeRunCount"),
  runList: document.querySelector("#runList"),
  errorMessage: document.querySelector("#errorMessage"),
  successMessage: document.querySelector("#successMessage"),

  cartCheonyuAccountSelect:
    document.querySelector("#cartCheonyuAccountSelect"),
  cartCheonyuProxyProfileSelect:
    document.querySelector("#cartCheonyuProxyProfileSelect"),
  cartCcdomeAccountSelect:
    document.querySelector("#cartCcdomeAccountSelect"),
  cartUploadButton:
    document.querySelector("#cartUploadButton"),
  cartUploadMessage:
    document.querySelector("#cartUploadMessage"),
};

const state = {
  defaults: null,
  savedUploadSettings: null,
  accounts: [],
  credentialProfiles: {
    proxies: [],
    openAiKeys: [],
  },
  editingProxyProfileId: "",
  editingOpenAiProfileId: "",
  applicationState: {
    runs: [],
    activeRunCount: 0,
    latestCompletedRunId: "",
    cart: {
      running: false,
      lockedAccountKeys: [],
    },
    productUpload: {
      enabled: true, running: false, pending: false,
      lastError: "", lastSuccessAt: null, nextRetryAt: null,
    },
    shipping: {
      enabled: false,
      running: false,
      lastError: "",
      lastRecordCount: 0,
      nextRunAt: null,
    },
  },
  unsubscribe: null,
  elapsedTimer: null,
  latestResultRunId: "",
  repeatPlans: new Map(),
  repeatTimers: new Map(),
  repeatLaunching: new Set(),
};

const collectionUploadLogView = window.createCollectionUploadLogView({
  document,
  getApi: () => window.collectorApp,
  showError,
});

const connectionTestView = window.createConnectionTestView({
  document,
  getApi: () => window.collectorApp,
});

const brandCollectionView = window.createBrandCollectionView({
  document,
  getApi: () => window.collectorApp,
  getAccounts: () => state.accounts,
});

const optionBarcodeView = window.createOptionBarcodeView({
  document,
  getApi: () => window.collectorApp,
  getAccounts: () => state.accounts,
});

const RUNNING_STATUSES = new Set([
  "queued",
  "running",
  "canceling",
]);
const lifecycleCollectionView = window.createLifecycleCollectionView({
  document, getState: () => state, chooseOutput: chooseOutputDirectory,
  getOutputDirectory: () => elements.outputDirectory.value,
  start: async payload => {
    if (Array.isArray(payload)) await startCollectionBatch(payload);
    else await startCollectionPayload(payload);
    switchView("runs");
  },
});

function createAccountId() {
  return `account_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

function normalizeText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function readStoredAccounts() {
  try {
    const parsed = JSON.parse(localStorage.getItem(ACCOUNT_STORAGE_KEY) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function formatDetailProgress(progress, summary) {
  const target =
    progress?.detailTargetCount ??
    summary?.detailTargetCount ??
    0;

  if (!target) return "-";

  const current =
    progress?.currentDetailIndex ??
    summary?.detailItemCount ??
    0;

  return `${displayNumber(current)} / ${displayNumber(target)}`;
}

function writeStoredAccounts(accounts) {
  localStorage.setItem(ACCOUNT_STORAGE_KEY, JSON.stringify(accounts));
}

function getProxyProfile(profileId) {
  return state.credentialProfiles.proxies.find(
    (profile) => profile.id === profileId,
  ) || null;
}

function getOpenAiProfile(profileId) {
  return state.credentialProfiles.openAiKeys.find(
    (profile) => profile.id === profileId,
  ) || null;
}

function setManagerMessage(element, message = "", type = "error") {
  if (!element) return;

  element.hidden = !message;
  element.textContent = message;
  element.className = type === "success" ? "success-message" : "error-message";
}

function isProfileUsedByRepeatPlans(fieldName, profileId) {
  return Array.from(state.repeatPlans.values()).some(
    (plan) => String(plan?.basePayload?.[fieldName] || "") === profileId,
  );
}

/** 등록된 프록시를 수집·장바구니 선택 목록에 동일하게 표시한다. */
function renderProxyProfileSelects(preferredId = null) {
  const profiles = state.credentialProfiles.proxies;
  const hasPreferredId = preferredId !== null && preferredId !== undefined;
  const savedId = hasPreferredId
    ? String(preferredId || "")
    : localStorage.getItem(PROXY_PROFILE_STORAGE_KEY) ||
      elements.cheonyuProxyProfileSelect?.value ||
      "";
  const selectedId = profiles.some((profile) => profile.id === savedId)
    ? savedId
    : "";

  for (const select of [
    elements.cheonyuProxyProfileSelect,
    elements.cartCheonyuProxyProfileSelect,
  ].filter(Boolean)) {
    select.replaceChildren();

    const emptyOption = document.createElement("option");
    emptyOption.value = "";
    emptyOption.textContent = "프록시 선택 (필수)";
    select.append(emptyOption);

    for (const profile of profiles) {
      const option = document.createElement("option");
      option.value = profile.id;
      option.textContent = profile.name + (profile.includeInRotation === false ? " (수집 순환 제외)" : "");
      select.append(option);
    }

    select.value = selectedId;
  }

  if (selectedId) {
    localStorage.setItem(PROXY_PROFILE_STORAGE_KEY, selectedId);
  } else {
    localStorage.removeItem(PROXY_PROFILE_STORAGE_KEY);
  }

  const selected = getProxyProfile(selectedId);
  elements.cheonyuProxyHelp.textContent = selected
    ? selected.includeInRotation === false
      ? `수집 순환에서 제외된 프록시지만 천유 계정 생성에는 사용됩니다. 수집에 사용하려면 포함 설정을 켜거나 다른 프록시를 선택하세요.`
      : `${selected.name}은 천유 계정 생성에 사용되며 수집은 이 프록시부터 순환합니다. 교체 간격은 고급 공통 설정에서 지정합니다.`
    : "천유 수집·장바구니·계정 생성에는 프록시 선택이 필수입니다. 미선택 시 실행하지 않습니다.";
}

/** 수집과 장바구니의 프록시 선택을 동일하게 유지한다. */
function syncProxyProfileSelection(source) {
  const value = String(source?.value || "");
  renderProxyProfileSelects(value);
}

function renderOpenAiProfileSelect(preferredId = null) {
  const profiles = state.credentialProfiles.openAiKeys;
  const hasPreferredId = preferredId !== null && preferredId !== undefined;
  const savedId = hasPreferredId
    ? String(preferredId || "")
    : localStorage.getItem(OPENAI_PROFILE_STORAGE_KEY) ||
      elements.openAiProfileSelect?.value ||
      "";
  const selectedId = profiles.some((profile) => profile.id === savedId)
    ? savedId
    : "";

  elements.openAiProfileSelect.replaceChildren();
  const emptyOption = document.createElement("option");
  emptyOption.value = "";
  emptyOption.textContent = "API 키 선택";
  elements.openAiProfileSelect.append(emptyOption);

  for (const profile of profiles) {
    const option = document.createElement("option");
    option.value = profile.id;
    option.textContent = `${profile.name} (${profile.keyHint})`;
    elements.openAiProfileSelect.append(option);
  }

  elements.openAiProfileSelect.value = selectedId;

  if (selectedId) {
    localStorage.setItem(OPENAI_PROFILE_STORAGE_KEY, selectedId);
  } else {
    localStorage.removeItem(OPENAI_PROFILE_STORAGE_KEY);
  }

  const selected = getOpenAiProfile(selectedId);
  elements.openAiProfileHelp.textContent = selected
    ? `${selected.name} API 키로 번역합니다.`
    : "번역에 사용할 API 키를 선택하세요.";
}

/** 사이트별 장바구니 계정 선택 목록을 갱신한다. */
function renderCartAccountSelects() {
  const targets = [
    {
      site: "cheonyu",
      label: "천유닷컴",
      select: elements.cartCheonyuAccountSelect,
    },
    {
      site: "ccdome",
      label: "과자생각",
      select: elements.cartCcdomeAccountSelect,
    },
  ];

  for (const target of targets) {
    if (!target.select) continue;

    const previousValue =
      target.select.value ||
      localStorage.getItem(CART_ACCOUNT_STORAGE_KEYS[target.site]) ||
      "";

    target.select.replaceChildren();

    const emptyOption = document.createElement("option");
    emptyOption.value = "";
    emptyOption.textContent = `${target.label} 계정 선택 안 함`;
    target.select.append(emptyOption);

    for (const account of state.accounts) {
      const option = document.createElement("option");
      option.value = account.id;
      option.textContent = `${account.name} (${account.loginId})`;
      target.select.append(option);
    }

    if (state.accounts.some((account) => account.id === previousValue)) {
      target.select.value = previousValue;
    }
  }
}

function loadAccounts() {
  state.accounts = readStoredAccounts();
  renderAccountSelect();
  renderAccountList();
  renderCartAccountSelects();
}

function getSelectedAccount() {
  const selectedId = elements.accountSelect.value;
  if (!selectedId) return null;
  return state.accounts.find((account) => account.id === selectedId) || null;
}

function renderAccountSelect() {
  brandCollectionView.setAccounts();
  optionBarcodeView.setAccounts();
  const savedSelectedId = localStorage.getItem(SELECTED_ACCOUNT_STORAGE_KEY) || "";
  const currentValue = elements.accountSelect.value || savedSelectedId;
  const hasSavedAccount = state.accounts.some((account) => account.id === currentValue);

  elements.accountSelect.replaceChildren();

  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = state.accounts.length ? "등록 계정 선택" : "계정을 먼저 등록하세요";
  elements.accountSelect.append(placeholder);

  for (const account of state.accounts) {
    const option = document.createElement("option");
    option.value = account.id;
    const duplicateName = state.accounts.some(item => item.id !== account.id && item.name === account.name);
    option.textContent = duplicateName ? `${account.name} (${account.loginId})` : account.name;
    elements.accountSelect.append(option);
  }

  elements.accountSelect.value = hasSavedAccount ? currentValue : "";
  updateAccountHelp();
}

function renderAccountList() {
  elements.accountList.replaceChildren();

  if (state.accounts.length === 0) {
    const empty = document.createElement("p");
    empty.className = "empty-list";
    empty.textContent = "등록된 계정이 없습니다.";
    elements.accountList.append(empty);
    return;
  }

  for (const account of state.accounts) {
    const item = document.createElement("article");
    item.className = "account-item";

    const info = document.createElement("div");
    const name = document.createElement("strong");
    const loginId = document.createElement("span");
    const password = document.createElement("span");

    name.textContent = account.name;
    loginId.textContent = `ID: ${account.loginId}`;
    password.textContent = `PW: ${String(account.password ?? "")}`;

    info.append(name, loginId, password);

    const actions = document.createElement("div");
    actions.className = "account-actions";

    const renameButton = document.createElement("button");
    renameButton.type = "button";
    renameButton.className = "secondary-button";
    renameButton.textContent = "이름 변경";
    renameButton.addEventListener("click", () => renameAccount(account.id));

    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "danger-button";
    deleteButton.textContent = "삭제";
    deleteButton.addEventListener("click", () => deleteAccount(account.id));

    actions.append(renameButton, deleteButton);
    item.append(info, actions);
    elements.accountList.append(item);
  }
}

function updateAccountHelp() {
  const account = getSelectedAccount();

  if (account) {
    elements.accountHelp.textContent = `${account.name} 계정으로 실행합니다. ID: ${account.loginId}`;
    localStorage.setItem(SELECTED_ACCOUNT_STORAGE_KEY, account.id);
    return;
  }

  localStorage.removeItem(SELECTED_ACCOUNT_STORAGE_KEY);

  elements.accountHelp.textContent = state.accounts.length
    ? "수집에 사용할 등록 계정을 선택하세요."
    : "계정을 한 개 이상 등록한 뒤 선택해야 수집할 수 있습니다.";
}

function saveRegisteredAccount({ name, loginId, password }, { select = false, date = new Date() } = {}) {
  const timestamp = date.toISOString();
  const account = {
    id: createAccountId(),
    name,
    loginId,
    password,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  const accounts = [...readStoredAccounts(), account];
  writeStoredAccounts(accounts);
  state.accounts = accounts;

  renderAccountSelect();
  if (select) {
    elements.accountSelect.value = account.id;
    updateAccountHelp();
  }
  renderAccountList();
  renderCartAccountSelects();
  return account;
}

function registerCreatedCheonyuAccount({ id, pw }) {
  const date = new Date();
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: "Asia/Seoul",
    year: "2-digit",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const dateCode = ["year", "month", "day"].map(type => parts.find(part => part.type === type).value).join("");
  return saveRegisteredAccount({ name: `천유_${dateCode}`, loginId: id, password: pw }, { date });
}


/**
 * 1. 천유 계정 생성 공통 함수
 * - 기존 수동 생성 버튼과 자동생성이 동일한 로직 사용
 * - 중복 실행 방지
 * - 생성 결과 반환
 */
async function createCheonyuAccount(event) {
  const button = event.currentTarget;
  const status = document.querySelector("#testAccountSignupStatus");

  if (button.disabled) {
    return { outcome: "busy" };
  }

  if (!elements.cheonyuProxyProfileSelect.value) {
    status.hidden = false;
    status.textContent = "천유 계정 생성에 사용할 프록시를 먼저 선택하세요.";
    elements.cheonyuProxyProfileSelect.focus();
    return { outcome: "failed" };
  }

  button.disabled = true;
  status.hidden = false;
  status.textContent = "천유 계정 생성을 진행합니다.";

  try {
    /** 2. 기존 Electron 계정 생성 API 호출 */
    const { id, pw, canceled } =
      await window.collectorApp.runTestAccountSignup({
        proxyProfileId: elements.cheonyuProxyProfileSelect.value,
      });

    if (canceled) {
      status.textContent = "가입 확인이 취소되었습니다.";
      return { outcome: "canceled" };
    }

    /** 3. 생성된 계정을 기존 목록에 등록 */
    try {
      const account = registerCreatedCheonyuAccount({ id, pw });

      status.textContent =
        `"${account.name}" 계정을 등록했습니다. ID ${id}`;

      return {
        outcome: "success",
        account,
      };
    } catch {
      status.textContent =
        `가입을 완료했지만 등록 계정 목록에 추가하지 못했습니다. ID ${id}`;

      return { outcome: "failed" };
    }
  } catch (error) {
    status.textContent =
      error.message || "천유 가입을 완료하지 못했습니다.";

    return {
      outcome: "failed",
      error: status.textContent,
    };
  } finally {
    /** 4. 수동 버튼 잠금 해제 */
    button.disabled = false;
  }
}


function registerAccount() {
  clearError();
  clearSuccess();

  const name = normalizeText(elements.accountRegisterName.value);
  const loginId = normalizeText(elements.accountRegisterId.value);
  const password = String(elements.accountRegisterPw.value || "");

  if (!name) {
    showError("등록할 이름을 입력하세요.");
    return;
  }

  if (!loginId) {
    showError("계정 ID를 입력하세요.");
    return;
  }

  if (!password) {
    showError("계정 비밀번호를 입력하세요.");
    return;
  }

  if (state.accounts.some((account) => account.name === name)) {
    showError("이미 같은 이름의 계정이 있습니다.");
    return;
  }

  saveRegisteredAccount({ name, loginId, password }, { select: true });

  elements.accountRegisterName.value = "";
  elements.accountRegisterId.value = "";
  elements.accountRegisterPw.value = "";

  showSuccess(`"${name}" 계정을 등록했습니다.`);
}

function renameAccount(accountId) {
  clearError();
  clearSuccess();

  const account = state.accounts.find((item) => item.id === accountId);
  if (!account) return;

  const nextName = normalizeText(window.prompt("변경할 이름을 입력하세요.", account.name));

  if (!nextName || nextName === account.name) return;

  if (state.accounts.some((item) => item.id !== accountId && item.name === nextName)) {
    showError("이미 같은 이름의 계정이 있습니다.");
    return;
  }

  state.accounts = state.accounts.map((item) =>
    item.id === accountId
      ? {
        ...item,
        name: nextName,
        updatedAt: new Date().toISOString(),
      }
      : item,
  );

  writeStoredAccounts(state.accounts);
  renderAccountSelect();
  elements.accountSelect.value = accountId;
  updateAccountHelp();
  renderAccountList();
  renderCartAccountSelects();
  showSuccess("계정 이름을 변경했습니다.");
}

function deleteAccount(accountId) {
  clearError();
  clearSuccess();

  const account = state.accounts.find((item) => item.id === accountId);
  if (!account) return;

  if (!window.confirm(`"${account.name}" 계정을 삭제하시겠습니까?`)) {
    return;
  }

  state.accounts = state.accounts.filter((item) => item.id !== accountId);
  writeStoredAccounts(state.accounts);

  if (elements.accountSelect.value === accountId) {
    elements.accountSelect.value = "";
    localStorage.removeItem(SELECTED_ACCOUNT_STORAGE_KEY);
  }

  renderAccountSelect();
  renderAccountList();
  renderCartAccountSelects();
  updateAccountHelp();
  showSuccess("계정을 삭제했습니다.");
}

function openAccountManager() {
  clearError();
  clearSuccess();
  elements.accountManagerModal.hidden = false;
  elements.accountRegisterName.focus();
}

function closeAccountManager() {
  elements.accountManagerModal.hidden = true;
}

function applyCredentialProfiles(summary, selections = {}) {
  state.credentialProfiles = {
    proxies: Array.isArray(summary?.proxies) ? summary.proxies : [],
    openAiKeys: Array.isArray(summary?.openAiKeys) ? summary.openAiKeys : [],
  };
  for (const [runId, plan] of state.repeatPlans) {
    const selected = state.credentialProfiles.proxies.find(
      (profile) => profile.id === plan.basePayload?.proxyProfileId,
    );
    if (selected?.includeInRotation === false) clearRepeatPlan(runId);
  }

  renderProxyProfileSelects(
    Object.hasOwn(selections, "proxyProfileId")
      ? selections.proxyProfileId
      : null,
  );
  renderOpenAiProfileSelect(
    Object.hasOwn(selections, "openAiProfileId")
      ? selections.openAiProfileId
      : null,
  );
  renderProxyProfileList();
  renderOpenAiProfileList();
  connectionTestView.setProxies(state.credentialProfiles.proxies);
}

async function loadCredentialProfiles() {
  const summary = await window.collectorApp.getCredentialProfiles();
  applyCredentialProfiles(summary);
}

function updateProxyProviderForm(setDefaultServer = false) {
  const provider = elements.proxyRegisterProvider.value;
  const server = provider === "decodo" ? "gate.decodo.com:7000"
    : provider === "dataimpulse" ? "gw.dataimpulse.com:823" : "";
  elements.proxyRegisterServer.placeholder = server || "host:port";
  if (setDefaultServer) elements.proxyRegisterServer.value = server;
  elements.proxyProviderHelp.textContent = provider === "other"
    ? "기존 ISP 등 다른 프록시를 등록합니다. 새 수집은 Decodo와 DataImpulse만 지원합니다."
    : `${provider === "decodo" ? "Decodo" : "DataImpulse"}: ${server} · 로그인 수집은 60분 스티키 세션을 자동 적용합니다.`;
}

function resetProxyProfileForm() {
  state.editingProxyProfileId = "";
  elements.proxyFormTitle.textContent = "프록시 등록";
  elements.saveProxyProfileButton.textContent = "등록";
  elements.proxyRegisterName.value = "";
  elements.proxyRegisterServer.value = "";
  elements.proxyRegisterProvider.value = "decodo";
  updateProxyProviderForm(true);
  elements.proxyRegisterUsername.value = "";
  elements.proxyRegisterPassword.value = "";
  elements.proxyIncludeInRotation.checked = true;
}

function editProxyProfile(profileId) {
  const profile = getProxyProfile(profileId);
  if (!profile) return;

  state.editingProxyProfileId = profile.id;
  elements.proxyFormTitle.textContent = "프록시 수정";
  elements.saveProxyProfileButton.textContent = "수정 저장";
  elements.proxyRegisterName.value = profile.name;
  elements.proxyRegisterServer.value = profile.server;
  elements.proxyRegisterProvider.value = profile.provider || (profile.server.includes("gate.decodo.com") ? "decodo" : profile.server.includes("gw.dataimpulse.com") ? "dataimpulse" : "other");
  updateProxyProviderForm();
  elements.proxyRegisterUsername.value = profile.username || "";
  elements.proxyRegisterPassword.value = "";
  elements.proxyIncludeInRotation.checked = profile.includeInRotation !== false;
  setManagerMessage(elements.proxyManagerMessage);
  elements.proxyRegisterName.focus();
}

function renderProxyProfileList() {
  elements.proxyProfileList.replaceChildren();

  if (state.credentialProfiles.proxies.length < 1) {
    const empty = document.createElement("p");
    empty.className = "empty-list";
    empty.textContent = "등록된 프록시가 없습니다.";
    elements.proxyProfileList.append(empty);
    return;
  }

  for (const profile of state.credentialProfiles.proxies) {
    const item = document.createElement("article");
    item.className = "account-item";

    const info = document.createElement("div");
    const name = document.createElement("strong");
    const server = document.createElement("span");
    const authentication = document.createElement("span");
    name.textContent = profile.name;
    server.textContent = `${({ decodo: "Decodo", dataimpulse: "DataImpulse", other: "기타 / 기존 ISP" })[profile.provider] || "프록시"} · 주소: ${profile.server}`;
    authentication.textContent = profile.username
      ? `인증: ${profile.username} / 비밀번호 설정됨`
      : "인증: 사용 안 함";
    info.append(name, server, authentication);
    const rotation = document.createElement("span");
    rotation.textContent = profile.includeInRotation === false
      ? "수집 순환 제외 · 테스트 가능"
      : "수집 순환 포함";
    info.append(rotation);

    const actions = document.createElement("div");
    actions.className = "account-actions";
    const editButton = document.createElement("button");
    editButton.type = "button";
    editButton.className = "secondary-button";
    editButton.textContent = "수정";
    editButton.addEventListener("click", () => editProxyProfile(profile.id));
    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "danger-button";
    deleteButton.textContent = "삭제";
    deleteButton.addEventListener("click", () => deleteProxyProfile(profile.id));
    actions.append(editButton, deleteButton);
    item.append(info, actions);
    elements.proxyProfileList.append(item);
  }
}

async function saveProxyProfile() {
  clearError();
  clearSuccess();
  setManagerMessage(elements.proxyManagerMessage);

  const editingProfile = Boolean(state.editingProxyProfileId);
  const previouslySelectedId = elements.cheonyuProxyProfileSelect?.value || "";

  const profile = {
    ...(state.editingProxyProfileId ? { id: state.editingProxyProfileId } : {}),
    name: normalizeText(elements.proxyRegisterName.value),
    provider: elements.proxyRegisterProvider.value,
    server: elements.proxyRegisterServer.value.trim(),
    username: elements.proxyRegisterUsername.value.trim(),
    includeInRotation: elements.proxyIncludeInRotation.checked,
  };
  const password = String(elements.proxyRegisterPassword.value || "");
  if (password) profile.password = password;

  try {
    const result = await window.collectorApp.saveProxyProfile(profile);
    applyCredentialProfiles(result.summary, {
      proxyProfileId: editingProfile
        ? previouslySelectedId
        : result.selectedId,
    });
    resetProxyProfileForm();
    setManagerMessage(
      elements.proxyManagerMessage,
      "프록시 정보를 저장했습니다. 수집 순환 설정은 다음 수집 시작부터 적용됩니다.",
      "success",
    );
  } catch (error) {
    setManagerMessage(elements.proxyManagerMessage, error.message);
  }
}

async function deleteProxyProfile(profileId) {
  const profile = getProxyProfile(profileId);

  if (isProfileUsedByRepeatPlans("proxyProfileId", profileId)) {
    setManagerMessage(
      elements.proxyManagerMessage,
      "반복 수집에서 사용 중인 프록시입니다. 해당 반복 수집을 먼저 중지하세요.",
    );
    return;
  }

  if (!profile || !window.confirm(`"${profile.name}" 프록시를 삭제하시겠습니까?`)) return;

  try {
    const summary = await window.collectorApp.deleteProxyProfile(profileId);
    applyCredentialProfiles(summary);
    if (state.editingProxyProfileId === profileId) resetProxyProfileForm();
    setManagerMessage(
      elements.proxyManagerMessage,
      "프록시를 삭제했습니다.",
      "success",
    );
  } catch (error) {
    setManagerMessage(elements.proxyManagerMessage, error.message);
  }
}

function openProxyManager() {
  clearError();
  clearSuccess();
  setManagerMessage(elements.proxyManagerMessage);
  elements.proxyManagerModal.hidden = false;
  updateProxyProviderForm(!elements.proxyRegisterServer.value);
  elements.proxyRegisterName.focus();
}

function closeProxyManager() {
  elements.proxyManagerModal.hidden = true;
  setManagerMessage(elements.proxyManagerMessage);
  resetProxyProfileForm();
}

function resetOpenAiProfileForm() {
  state.editingOpenAiProfileId = "";
  elements.openAiFormTitle.textContent = "API 키 등록";
  elements.saveOpenAiProfileButton.textContent = "등록";
  elements.openAiRegisterName.value = "";
  elements.openAiRegisterKey.value = "";
}

function editOpenAiProfile(profileId) {
  const profile = getOpenAiProfile(profileId);
  if (!profile) return;

  state.editingOpenAiProfileId = profile.id;
  elements.openAiFormTitle.textContent = "API 키 수정";
  elements.saveOpenAiProfileButton.textContent = "수정 저장";
  elements.openAiRegisterName.value = profile.name;
  elements.openAiRegisterKey.value = "";
  setManagerMessage(elements.openAiManagerMessage);
  elements.openAiRegisterName.focus();
}

function renderOpenAiProfileList() {
  elements.openAiProfileList.replaceChildren();

  if (state.credentialProfiles.openAiKeys.length < 1) {
    const empty = document.createElement("p");
    empty.className = "empty-list";
    empty.textContent = "등록된 API 키가 없습니다.";
    elements.openAiProfileList.append(empty);
    return;
  }

  for (const profile of state.credentialProfiles.openAiKeys) {
    const item = document.createElement("article");
    item.className = "account-item";
    const info = document.createElement("div");
    const name = document.createElement("strong");
    const keyHint = document.createElement("span");
    name.textContent = profile.name;
    keyHint.textContent = `키: ${profile.keyHint}`;
    info.append(name, keyHint);

    const actions = document.createElement("div");
    actions.className = "account-actions";
    const editButton = document.createElement("button");
    editButton.type = "button";
    editButton.className = "secondary-button";
    editButton.textContent = "수정";
    editButton.addEventListener("click", () => editOpenAiProfile(profile.id));
    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "danger-button";
    deleteButton.textContent = "삭제";
    deleteButton.addEventListener("click", () => deleteOpenAiProfile(profile.id));
    actions.append(editButton, deleteButton);
    item.append(info, actions);
    elements.openAiProfileList.append(item);
  }
}

async function saveOpenAiProfile() {
  clearError();
  clearSuccess();
  setManagerMessage(elements.openAiManagerMessage);

  const editingProfile = Boolean(state.editingOpenAiProfileId);
  const previouslySelectedId = elements.openAiProfileSelect?.value || "";

  const profile = {
    ...(state.editingOpenAiProfileId ? { id: state.editingOpenAiProfileId } : {}),
    name: normalizeText(elements.openAiRegisterName.value),
  };
  const apiKey = elements.openAiRegisterKey.value.trim();
  if (apiKey) profile.apiKey = apiKey;

  try {
    const result = await window.collectorApp.saveOpenAiProfile(profile);
    applyCredentialProfiles(result.summary, {
      openAiProfileId: editingProfile
        ? previouslySelectedId
        : result.selectedId,
    });
    resetOpenAiProfileForm();
    setManagerMessage(
      elements.openAiManagerMessage,
      "OpenAI API 키를 저장했습니다.",
      "success",
    );
  } catch (error) {
    setManagerMessage(elements.openAiManagerMessage, error.message);
  }
}

async function deleteOpenAiProfile(profileId) {
  const profile = getOpenAiProfile(profileId);

  if (isProfileUsedByRepeatPlans("openAiProfileId", profileId)) {
    setManagerMessage(
      elements.openAiManagerMessage,
      "반복 수집에서 사용 중인 API 키입니다. 해당 반복 수집을 먼저 중지하세요.",
    );
    return;
  }

  if (!profile || !window.confirm(`"${profile.name}" API 키를 삭제하시겠습니까?`)) return;

  try {
    const summary = await window.collectorApp.deleteOpenAiProfile(profileId);
    applyCredentialProfiles(summary);
    if (state.editingOpenAiProfileId === profileId) resetOpenAiProfileForm();
    setManagerMessage(
      elements.openAiManagerMessage,
      "OpenAI API 키를 삭제했습니다.",
      "success",
    );
  } catch (error) {
    setManagerMessage(elements.openAiManagerMessage, error.message);
  }
}

function openOpenAiManager() {
  clearError();
  clearSuccess();
  setManagerMessage(elements.openAiManagerMessage);
  elements.openAiManagerModal.hidden = false;
  elements.openAiRegisterName.focus();
}

function closeOpenAiManager() {
  elements.openAiManagerModal.hidden = true;
  setManagerMessage(elements.openAiManagerMessage);
  resetOpenAiProfileForm();
}

/** 숫자형 입력이 비어 있지 않을 때만 payload에 추가한다. */
function setNumberIfPresent(payload, key, input) {
  if (!input || input.value.trim() === "") return;
  payload[key] = Number(input.value);
}

function getExecutionOptions() {
  const runMode = elements.runMode.value === "repeat" ? "repeat" : "once";
  const repeatScheduleType = elements.repeatScheduleType.value === "dailyTime"
    ? "dailyTime"
    : "interval";
  const repeatUnit = ["minute", "hour", "day", "week"].includes(
    elements.repeatUnit.value,
  )
    ? elements.repeatUnit.value
    : "hour";
  const repeatValue = Math.max(1, Math.trunc(Number(elements.repeatValue.value || 1)));
  const repeatTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(elements.repeatTime.value)
    ? elements.repeatTime.value
    : "09:00";

  return {
    runMode,
    repeatScheduleType,
    repeatUnit,
    repeatValue,
    repeatTime,
  };
}

function getRepeatIntervalMs(options) {
  const value = Math.max(1, Number(options.repeatValue || 1));

  if (options.repeatUnit === "minute") return value * 60 * 1000;
  if (options.repeatUnit === "day") return value * 24 * 60 * 60 * 1000;
  if (options.repeatUnit === "week") return value * 7 * 24 * 60 * 60 * 1000;

  return value * 60 * 60 * 1000;
}

/** 반복 방식에 따라 현재 시점 이후의 정확한 다음 실행 시각을 계산한다. */
function getNextRepeatRunAt(options, fromMs = Date.now(), anchorMs = fromMs) {
  if (options.repeatScheduleType === "dailyTime") {
    const [hour, minute] = String(options.repeatTime || "09:00")
      .split(":")
      .map(Number);
    const nextRunAt = new Date(fromMs);

    nextRunAt.setHours(
      Number.isInteger(hour) ? hour : 9,
      Number.isInteger(minute) ? minute : 0,
      0,
      0,
    );

    if (nextRunAt.getTime() <= fromMs) {
      nextRunAt.setDate(nextRunAt.getDate() + 1);
    }

    return nextRunAt;
  }

  const intervalMs = getRepeatIntervalMs(options);
  const periods = Math.max(1, Math.floor((fromMs - anchorMs) / intervalMs) + 1);
  return new Date(anchorMs + periods * intervalMs);
}

function formatRepeatUnit(unit) {
  if (unit === "minute") return "분";
  if (unit === "day") return "일";
  if (unit === "week") return "주";
  return "시간";
}

const DETAIL_COLLECTION_MAX_PAGES = 20;

/** 상세수집 범위를 제출 전에 한 번 더 검증한다. */
function validateDetailPageRange(payload) {
  if (payload.collectionMode !== "detail") return;

  const pageStart = Number(payload.pageStart ?? 1);
  const pageEnd = Number(payload.pageEnd ?? 0);
  const isPendingDetail = payload.detailTargetMode === "pending";

  if (!Number.isInteger(pageStart) || pageStart < 1) {
    throw new Error("상세수집 시작 페이지는 1 이상의 정수여야 합니다.");
  }

  if (
    !Number.isInteger(pageEnd) ||
    pageEnd < 0 ||
    (pageEnd > 0 && pageEnd < pageStart)
  ) {
    throw new Error(
      "상세수집 종료 페이지는 0 또는 시작 페이지 이상의 정수여야 합니다.",
    );
  }

  if (isPendingDetail) return;

  if (pageEnd < 1) {
    throw new Error(
      "전체 상품 상세수집은 종료 페이지를 직접 입력해야 합니다.",
    );
  }

  const pageCount = pageEnd - pageStart + 1;

  if (pageCount > DETAIL_COLLECTION_MAX_PAGES) {
    throw new Error(
      `상세수집은 한 번에 최대 ${DETAIL_COLLECTION_MAX_PAGES}페이지까지만 실행할 수 있습니다. ` +
      `현재 범위는 ${pageCount}페이지입니다.`,
    );
  }
}

/**
 * 화면 입력값으로 수집 payload를 생성한다.
 *
 * 비어 있는 일반 설정은 코드 기본값을 사용한다.
 * 프록시와 OpenAI API 키는 등록 프로필 ID만 전달한다.
 */
function buildPayload() {
  const payload = {};

  if (elements.mall.value) {
    payload.mall = elements.mall.value;
  }

  if (elements.category.value.trim()) {
    payload.category = elements.category.value.trim();
  }

  const selectedAccount = getSelectedAccount();
  if (!selectedAccount) throw new Error("계정을 한 개 이상 등록하고 수집에 사용할 계정을 선택하세요.");

  if (selectedAccount) {
    payload.accountId = selectedAccount.loginId;
    payload.accountPw = selectedAccount.password;
    payload.accountName = selectedAccount.name;
    payload.localCredentialId = selectedAccount.id;
  }

  payload.collectionMode = elements.collectionMode.value === "detail" ? "detail" : "general";
  payload.executionOptions = getExecutionOptions();

  if (["show", "show-no-images"].includes(elements.browserMode.value)) {
    payload.showBrowser = true;
  }
  payload.blockImages = elements.browserMode.value === "show-no-images";

  if (elements.browserMode.value === "hide") {
    payload.showBrowser = false;
  }

  setNumberIfPresent(payload, "pageStart", elements.pageStart);
  setNumberIfPresent(payload, "pageEnd", elements.pageEnd);

  const effectiveMall =
    elements.mall.value || state.defaults?.envDefaults?.mall || "cheonyu";

  if (effectiveMall === "cheonyu") {
    setNumberIfPresent(payload, "proxyRotationPages", elements.proxyRotationPages);
  }

  if (payload.collectionMode === "detail") {
    payload.detailTargetMode =
      effectiveMall === "cheonyu" &&
      elements.detailTargetMode.value === "pending"
        ? "pending"
        : "all";
    setNumberIfPresent(payload, "detailRequestDelayMs", elements.detailRequestDelayMs);
  }

  validateDetailPageRange(payload);

  if (effectiveMall === "cheonyu" && elements.cheonyuProxyProfileSelect?.value) {
    payload.proxyProfileId = elements.cheonyuProxyProfileSelect.value;
  }

  if (!elements.openAiProfileSelect?.value) {
    throw new Error("번역에 사용할 OpenAI API 키를 선택하세요.");
  }

  payload.openAiProfileId = elements.openAiProfileSelect.value;

  return payload;
}

/** 쇼핑몰 선택에 따라 카테고리 안내를 갱신한다. */
function updateMallHelp() {
  const selectedKey = elements.mall.value || state.defaults?.envDefaults?.mall;
  const mall = state.defaults?.malls?.find((item) => item.key === selectedKey);

  if (!mall) return;

  elements.mallHelp.textContent = `${mall.label} · ${mall.baseUrl}`;
  elements.category.placeholder = `비우면 전체 카테고리 ${mall.defaultCategory} 사용`;
  elements.categoryHelp.textContent = `${mall.categoryLabel}: ${mall.categoryPlaceholder}`;
}

/** 상세수집 모드에 맞춰 종료 페이지 입력 범위를 갱신한다. */
function updateDetailPageRangeLimit() {
  const isDetail = elements.collectionMode.value === "detail";
  const isPendingDetail =
    isDetail && elements.detailTargetMode.value === "pending";

  if (!isDetail) {
    elements.pageEnd.min = "0";
    elements.pageEnd.removeAttribute("max");
    elements.pageEnd.required = false;
    elements.pageEnd.title = "";
    elements.pageEndHelp.innerHTML =
      "<strong>0</strong>이면 마지막 페이지를 자동 감지합니다.";
    return;
  }

  if (isPendingDetail) {
    elements.pageEnd.min = "0";
    elements.pageEnd.removeAttribute("max");
    elements.pageEnd.required = false;
    elements.pageEnd.title =
      "신규·상세 미수집 상품 모드는 페이지 수 제한이 없으며, 0이면 마지막 페이지까지 수집합니다.";
    elements.pageEndHelp.innerHTML =
      "<strong>0</strong>이면 마지막 페이지를 자동 감지합니다. 신규·상세 미수집 상품 모드는 20페이지 제한이 없습니다.";
    return;
  }

  const pageStart = Math.max(1, Number(elements.pageStart.value) || 1);
  const maximumPageEnd = pageStart + DETAIL_COLLECTION_MAX_PAGES - 1;

  elements.pageEnd.min = String(pageStart);
  elements.pageEnd.max = String(maximumPageEnd);
  elements.pageEnd.required = true;
  elements.pageEnd.title =
    `상세수집은 ${pageStart}~${maximumPageEnd}페이지 범위에서 ` +
    `최대 ${DETAIL_COLLECTION_MAX_PAGES}페이지까지 가능합니다.`;

  elements.pageEndHelp.textContent =
    `종료 페이지를 직접 입력하세요. 선택 범위의 모든 상품을 수집하며, 최대 ${DETAIL_COLLECTION_MAX_PAGES}페이지까지 가능합니다.`;
}

function updateCollectionModeGuide() {
  const isDetail = elements.collectionMode.value === "detail";
  const selectedMall =
    elements.mall.value || state.defaults?.envDefaults?.mall || "cheonyu";
  const supportsPendingDetail = selectedMall === "cheonyu";

  if (!supportsPendingDetail && elements.detailTargetMode.value !== "all") {
    elements.detailTargetMode.value = "all";
  }

  const isPendingDetail = elements.detailTargetMode.value === "pending";

  elements.collectionModeHelp.textContent = isDetail
    ? isPendingDetail
      ? "신규·상세 미수집 상품 수집은 페이지 수 제한이 없으며, 종료 페이지가 0이면 마지막 페이지까지 수집합니다."
      : "전체 상품 상세 수집은 최대 20페이지이며, 목록 페이지별 상세 작업마다 프록시와 브라우저 컨텍스트를 교체합니다."
    : selectedMall === "cheonyu"
      ? "일반 수집은 주문 가능 여부·재고와 함께 장바구니·팝업의 effectivePrice를 갱신합니다."
      : "일반 수집은 목록과 장바구니 기반 주문 가능 여부·재고 데이터를 빠르게 수집합니다.";

  elements.generalGuide.classList.toggle("active", !isDetail);
  elements.detailGuide.classList.toggle("active", isDetail);
  elements.detailTargetMode.disabled = !isDetail || !supportsPendingDetail;
  elements.detailRequestDelayMs.disabled = !isDetail;
  elements.proxyRotationPages.disabled = selectedMall !== "cheonyu";
  elements.detailTargetModeHelp.textContent = !supportsPendingDetail
    ? "신규·미수집 상품 모드는 현재 천유닷컴에서만 지원합니다."
    : isPendingDetail
      ? "선택 범위 중 상세 수집 성공 이력이 없는 신규·미수집 상품만 수집하고, 이전 실패 상품도 재시도합니다. 기능 도입 후 첫 실행에는 기존 상품도 한 번 포함될 수 있습니다."
      : "선택 범위의 모든 상품 상세 정보를 다시 수집합니다.";
  updateDetailPageRangeLimit();
}

function updateRunModeGuide() {
  const isRepeat = elements.runMode.value === "repeat";

  elements.repeatSettings.hidden = !isRepeat;
  elements.runModeHelp.textContent = isRepeat
    ? "수집이 성공하거나 실패해도 중지 전까지 다음 실행을 계속 예약합니다."
    : "1회 실행은 수집 완료 후 자동 종료됩니다.";

  updateRepeatScheduleGuide();
}

function updateRepeatScheduleGuide() {
  const usesDailyTime = elements.repeatScheduleType.value === "dailyTime";

  elements.repeatIntervalControl.hidden = usesDailyTime;
  elements.repeatTimeControl.hidden = !usesDailyTime;
  elements.repeatScheduleHelp.textContent = usesDailyTime
    ? "매일 선택한 시각에 실행합니다. 수집 중 해당 시각이 지나면 다음 날 실행합니다."
    : "첫 실행 시각을 기준으로 지정한 주기마다 실행합니다. 수집이 주기를 넘기면 지난 일정은 건너뜁니다.";
}

/** 수집 시작 IPC를 요청하는 짧은 동안만 시작 버튼을 잠근다. */
function setSubmitting(submitting) {
  elements.runButton.disabled = submitting;
  elements.runButton.textContent = submitting
    ? "실행 추가 중..."
    : "수집 실행 추가";
}

/** 실행 상태명을 사용자용 문자열로 변환한다. */
function getStatusLabel(status) {
  const labels = {
    idle: "대기",
    queued: "대기 중",
    waiting: "대기 중",
    running: "실행 중",
    canceling: "취소 중",
    canceled: "취소됨",
    completed: "완료",
    failed: "실패",
  };

  return labels[status] || status || "대기";
}

/** 값이 없으면 하이픈을 표시한다. */
function displayNumber(value) {
  return value === null || value === undefined || value === ""
    ? "-"
    : Number(value).toLocaleString("ko-KR");
}

/** 밀리초를 사용자용 실행 시간 문자열로 변환한다. */
function formatElapsed(ms) {
  const value = Number(ms) || 0;

  if (value < 1000) return `${Math.floor(value)}ms`;
  if (value < 60000) return `${(value / 1000).toFixed(1)}s`;

  const minutes = Math.floor(value / 60000);
  const seconds = Math.floor((value % 60000) / 1000);

  return `${minutes}m ${seconds}s`;
}

/** 수집 페이지 범위를 사용자 친화적인 문자열로 변환한다. */
function formatPageRange(progress, summary) {
  const range = progress?.pageRange || summary?.pageRange;

  if (!range) return "-";

  const current = progress?.currentPage || range.collectedLastPage;
  const start = range.pageStart ?? "-";
  const end = range.pageEnd ?? "-";

  if (range.pageOrder === "reverse") {
    return current ? `${end} → ${current} / ${start}` : `${end} → ${start}`;
  }

  return current ? `${start} → ${current} / ${end}` : `${start} → ${end}`;
}

/** 실행 카드의 진행률을 계산한다. */
function getProgressPercent(run) {
  const status = run?.status;

  if (status === "completed") return 100;

  const progress = run?.progress || {};
  const summary = run?.summary || {};
  const range = progress.pageRange || summary.pageRange;
  if (run?.request?.workerAccounts?.length) {
    const total = range?.pageEnd - range?.pageStart + 1;
    return total > 0 ? Math.min(99, (range.collectedPageCount || 0) / total * 100) : 0;
  }
  if (["canceled", "failed"].includes(status)) return 0;

  if (
    progress.stage === "detail" &&
    progress.detailTargetCount
  ) {
    const current = Number(progress.currentDetailIndex || 0);
    const total = Number(progress.detailTargetCount || 1);

    return Math.min(99, Math.max(5, (current / total) * 100));
  }

  const current = progress.currentPage || range?.collectedLastPage;

  if (!range || !current || !range.pageEnd) {
    return RUNNING_STATUSES.has(status) ? 8 : 0;
  }

  const total = Math.max(1, range.pageEnd - range.pageStart + 1);
  const done = range.pageOrder === "reverse"
    ? Math.max(0, range.pageEnd - current + 1)
    : Math.max(0, current - range.pageStart + 1);

  return Math.min(98, Math.max(5, (done / total) * 100));
}

/** 최근 완료 실행의 결과 파일 버튼을 갱신한다. */
function updateResultFiles(files, runId = "") {
  const anyAvailable = Object.values(files || {}).some(
    (file) => file?.available === true,
  );

  state.latestResultRunId = anyAvailable ? runId : "";
}

/** 오류 메시지를 표시한다. */
function showError(message) {
  clearSuccess();
  elements.errorMessage.hidden = false;
  elements.errorMessage.textContent = message;
}

/** 오류 메시지를 숨긴다. */
function clearError() {
  elements.errorMessage.hidden = true;
  elements.errorMessage.textContent = "";
}

/** 성공 메시지를 표시한다. */
function showSuccess(message) {
  clearError();
  elements.successMessage.hidden = false;
  elements.successMessage.textContent = message;
}

/** 성공 메시지를 숨긴다. */
function clearSuccess() {
  elements.successMessage.hidden = true;
  elements.successMessage.textContent = "";
}

/** 운송정보 자동 전송 ON/OFF 상태를 버튼에 표시한다. */
function renderShippingState(shipping = {}) {
  if (!elements.shippingToggleButton) return;

  const enabled = shipping.enabled === true;
  const running = shipping.running === true;

  elements.shippingToggleButton.classList.toggle(
    "enabled",
    enabled,
  );
  elements.shippingToggleButton.classList.toggle(
    "shipping-off",
    !enabled,
  );
  elements.shippingToggleButton.setAttribute(
    "aria-pressed",
    String(enabled),
  );

  if (running && enabled) {
    elements.shippingToggleButton.textContent =
      "운송정보 서버 전송 중...";
  } else {
    elements.shippingToggleButton.textContent =
      `운송정보 서버 전송 ${enabled ? "ON" : "OFF"}`;
  }

  if (shipping.lastError) {
    elements.shippingToggleButton.title =
      `마지막 전송 오류: ${shipping.lastError}`;
    if (elements.shippingStatusText) {
      elements.shippingStatusText.textContent = "운송 자동전송 오류";
    }
    return;
  }

  if (shipping.lastSuccessAt) {
    const successTime = new Date(
      shipping.lastSuccessAt,
    ).toLocaleString("ko-KR");

    elements.shippingToggleButton.title =
      `마지막 성공: ${successTime} · ${Number(
        shipping.lastRecordCount || 0,
      ).toLocaleString("ko-KR")}건`;
    if (elements.shippingStatusText) {
      elements.shippingStatusText.textContent = enabled
        ? "운송 자동전송 동작 중"
        : "운송 자동전송 중지";
    }
    return;
  }

  elements.shippingToggleButton.title = enabled
    ? "전송을 켜면 즉시 실행하고, 작업 종료 1시간 후 다시 실행합니다."
    : "운송정보 자동 전송이 꺼져 있습니다.";

  if (elements.shippingStatusText) {
    elements.shippingStatusText.textContent = enabled
      ? ""
      : "";
  }
}

/** 수집정보 아카이브 자동 전송 ON/OFF 상태를 표시한다. */
function renderCollectionUploadState(upload = {}) {
  if (!elements.collectionUploadToggleButton) return;

  const enabled = upload.enabled !== false;
  const running = upload.running === true;

  elements.collectionUploadToggleButton.classList.toggle(
    "enabled",
    enabled,
  );
  elements.collectionUploadToggleButton.classList.toggle(
    "shipping-off",
    !enabled,
  );
  elements.collectionUploadToggleButton.setAttribute(
    "aria-pressed",
    String(enabled),
  );
  elements.collectionUploadToggleButton.textContent = running
    ? "수집정보 서버 전송 중..."
    : `수집정보 서버 전송 ${enabled ? "ON" : "OFF"}`;
  const retryText = upload.nextRetryAt
    ? new Date(upload.nextRetryAt).toLocaleString("ko-KR", { hour12: false })
    : "";
  elements.collectionUploadToggleButton.title = upload.lastError
    ? `마지막 상품 전송 오류: ${upload.lastError}${retryText ? ` · 재시도: ${retryText}` : ""}`
    : enabled
      ? "수집 정상 완료 후 전체 아카이브를 1회 전송합니다. 실패하면 60분 뒤 재시도합니다."
      : "자동 전송이 꺼져 있습니다. 완료 데이터는 보관하고 ON으로 바꾸면 전송합니다.";

  if (elements.collectionUploadStatusText) {
    elements.collectionUploadStatusText.textContent = running
      ? "수집정보 전송 중"
      : !enabled
        ? (upload.pending ? "수집정보 전송 중지 · 대기 데이터 있음" : "수집정보 자동전송 중지")
        : upload.lastError
          ? (retryText ? `상품 전송 오류 · ${retryText} 재시도` : "상품 전송 오류 · 확인 필요")
          : upload.pending
            ? "수집정보 전송 대기"
            : upload.lastSuccessAt
              ? "수집정보 전송 완료 · 다음 수집 대기"
              : "수집 완료 후 전송 대기";
  }
}

/** 수집정보 아카이브 자동 전송 ON/OFF를 변경한다. */
async function toggleCollectionUploadEnabled() {
  clearError();
  clearSuccess();

  const currentEnabled =
    state.applicationState?.productUpload?.enabled !== false;
  const nextEnabled = !currentEnabled;

  elements.collectionUploadToggleButton.disabled = true;

  try {
    await window.collectorApp.setCollectionUploadEnabled(
      nextEnabled,
    );
    handleStateChanged(
      await window.collectorApp.getState(),
    );
    showSuccess(
      `수집정보 서버 전송을 ${nextEnabled ? "켰습니다" : "껐습니다"}.`,
    );
  } catch (error) {
    showError(error.message);
  } finally {
    elements.collectionUploadToggleButton.disabled = false;
  }
}

/** 운송정보 자동 전송 ON/OFF를 변경한다. */
async function toggleShippingEnabled() {
  clearError();
  clearSuccess();

  const currentEnabled =
    state.applicationState?.shipping?.enabled === true;
  const nextEnabled = !currentEnabled;

  elements.shippingToggleButton.disabled = true;

  try {
    await window.collectorApp.setShippingEnabled(
      nextEnabled,
    );

    const applicationState =
      await window.collectorApp.getState();

    handleStateChanged(applicationState);
    showSuccess(
      `운송정보 서버 전송을 ${nextEnabled ? "켰습니다" : "껐습니다"}.`,
    );
  } catch (error) {
    showError(error.message);
  } finally {
    elements.shippingToggleButton.disabled = false;
  }
}

/** 특정 실행의 반복 타이머와 계획을 제거한다. */
function clearRepeatPlan(runId) {
  const timerId = state.repeatTimers.get(runId);

  if (timerId) {
    window.clearTimeout(timerId);
    state.repeatTimers.delete(runId);
  }

  state.repeatLaunching.delete(runId);
  state.repeatPlans.delete(runId);
}

/** 모든 반복 타이머를 정리한다. */
function clearAllRepeatPlans() {
  for (const timerId of state.repeatTimers.values()) {
    window.clearTimeout(timerId);
  }

  state.repeatTimers.clear();
  state.repeatLaunching.clear();
  state.repeatPlans.clear();
}

/** 새 실행의 구조화된 오류를 우선 사용하고 기존 오류 문자열도 안전하게 처리한다. */
function getRunRepeatStopReason(run) {
  if (run.status !== "failed") return "";
  if (run.failure && typeof run.failure.stopAutoRepeat === "boolean") {
    return run.failure.stopAutoRepeat
      ? String(run.failure.message || "연결 상태 확인이 필요해 자동 반복을 중단했습니다. 확인 후 수동으로 다시 실행하세요.")
      : "";
  }

  // 이전 형식의 실행 이력에는 실패 분류가 없으므로 확실한 차단·프록시 오류만 중단한다.
  const message = String(run.error || "");
  if (/SITE_ACCESS_BLOCKED|\bHTTP\s*[:=]?\s*(403|429)\b/i.test(message)) {
    return "사이트 접근 제한으로 자동 반복을 중단했습니다. 접속 상태를 확인한 후 수동으로 다시 실행하세요.";
  }
  if (/ERR_PROXY_AUTH|ERR_INVALID_AUTH_CREDENTIALS|\bHTTP(?:\s+code)?\s*[:=]?\s*407\b|\bCONNECT\s*=\s*407\b|Proxy Authentication Required/i.test(message)) {
    return "프록시 인증 실패로 자동 반복을 중단했습니다. 현재 프록시 주소와 인증정보를 확인한 후 수동으로 다시 실행하세요.";
  }
  if (/ERR_TUNNEL_CONNECTION_FAILED|ERR_PROXY_CONNECTION_FAILED|\bCONNECT\s*=\s*502\b|Received HTTP code 502 from proxy after CONNECT/i.test(message)) {
    return "프록시 연결 실패로 자동 반복을 중단했습니다. 테스트 화면에서 연결을 확인한 후 수동으로 다시 실행하세요.";
  }
  return "";
}

/** 성공 또는 실패로 끝난 반복 실행별로 다음 실행을 예약한다. */
function scheduleRepeatRuns(applicationState) {
  const runs = Array.isArray(applicationState?.runs)
    ? applicationState.runs
    : [];

  for (const run of runs) {
    const plan = state.repeatPlans.get(run.id);

    if (!plan) continue;

    if (getRunRepeatStopReason(run)) {
      clearRepeatPlan(run.id);
      continue;
    }

    if (run.status === "canceled") {
      clearRepeatPlan(run.id);
      continue;
    }

    if (!["completed", "failed"].includes(run.status)) continue;

    if (!plan.terminalStatusHandled) {
      if (run.status === "failed") {
        plan.consecutiveFailureCount =
          Number(plan.consecutiveFailureCount || 0) + 1;
      } else {
        plan.consecutiveFailureCount = 0;
      }

      const mall = String(
        plan.basePayload.mall ||
          state.defaults?.envDefaults?.mall ||
          "cheonyu",
      ).toLowerCase();
      plan.nextPageOrder =
        !plan.batchPayloads &&
        run.status === "failed" &&
        plan.consecutiveFailureCount >= 2 &&
        mall === "cheonyu"
          ? "reverse"
          : "forward";
      plan.terminalStatusHandled = true;

      if (plan.nextPageOrder === "reverse") {
        console.warn(
          `[REPEAT] 천유 수집이 ${plan.consecutiveFailureCount}회 연속 실패해 ` +
            "다음 실행은 마지막 페이지부터 역순으로 진행합니다.",
        );
      }
    }

    if (
      state.repeatTimers.has(run.id) ||
      state.repeatLaunching.has(run.id)
    ) continue;

    const executionOptions =
      plan.basePayload.executionOptions || {
        repeatScheduleType: "interval",
        repeatValue: 1,
        repeatUnit: "hour",
      };
    plan.anchorAtMs ||= Number(run.startedAtMs) || Date.now();
    const nextRunAt = plan.retryAtMs
      ? new Date(plan.retryAtMs)
      : getNextRepeatRunAt(executionOptions, Date.now(), plan.anchorAtMs);
    const delayMs = Math.max(0, nextRunAt.getTime() - Date.now());

    plan.nextRunAt = nextRunAt.toISOString();

    const timerId = window.setTimeout(async () => {
      // Browser timers overflow beyond ~24.8 days. Re-arm long schedules
      // without starting a collection before its actual scheduled date.
      if (Date.now() < nextRunAt.getTime()) {
        state.repeatTimers.delete(run.id);
        scheduleRepeatRuns(state.applicationState);
        renderRunList(state.applicationState);
        return;
      }
      state.repeatLaunching.add(run.id);
      let launchError = null;

      try {
        if (state.repeatPlans.get(run.id) !== plan) return;

        const nextPageOrder =
          plan.nextPageOrder === "reverse" ? "reverse" : "forward";
        const nextRunPayload = withCollectionRetryAccounts({
          ...plan.basePayload,
          pageOrder: nextPageOrder,
        });
        const nextBatchPayloads = plan.batchPayloads?.map(withCollectionRetryAccounts);
        if (nextBatchPayloads) {
          nextBatchPayloads.forEach(requireRegisteredAccountPayload);
          nextBatchPayloads.forEach(requireCheonyuProxyPayload);
        } else {
          requireRegisteredAccountPayload(nextRunPayload);
          requireCheonyuProxyPayload(nextRunPayload);
        }
        const nextRun = nextBatchPayloads
          ? (await window.collectorApp.startBatch(nextBatchPayloads))[0]
          : await window.collectorApp.start(nextRunPayload);
        const carriedFailureCount =
          nextPageOrder === "reverse"
            ? 0
            : Number(plan.consecutiveFailureCount || 0);

        state.repeatPlans.delete(run.id);
        state.repeatPlans.set(nextRun.id, {
          anchorAtMs: plan.anchorAtMs,
          basePayload: {
            ...nextRunPayload,
            pageOrder: "forward",
          },
          batchPayloads: nextBatchPayloads,
          nextRunAt: null,
          consecutiveFailureCount: carriedFailureCount,
          nextPageOrder: "forward",
          terminalStatusHandled: false,
        });

        handleStateChanged(await window.collectorApp.getState());
      } catch (error) {
        launchError = error;
        plan.launchFailureCount = Number(plan.launchFailureCount || 0) + 1;
        const retryMs = Math.min(300000, 60000 * (2 ** Math.min(plan.launchFailureCount - 1, 3)));
        plan.retryAtMs = Date.now() + retryMs;
        plan.nextRunAt = null;
        showError(
          `반복 수집 실행 요청 실패: ${error.message} ${retryMs / 60000}분 후 다시 시도합니다.`,
        );
      } finally {
        state.repeatTimers.delete(run.id);
        state.repeatLaunching.delete(run.id);
      }

      if (launchError) {
        scheduleRepeatRuns(state.applicationState);
        renderRunList(state.applicationState);
      }
    }, Math.min(delayMs, 2147483647));

    state.repeatTimers.set(run.id, timerId);
  }
}

/** 실행 카드에 표시할 소요 시간을 계산한다. */
function getRunElapsedText(run) {
  if (
    RUNNING_STATUSES.has(run?.status) &&
    run?.startedAtMs
  ) {
    return formatElapsed(Date.now() - run.startedAtMs);
  }

  return (
    run?.progress?.elapsedText ||
    run?.summary?.elapsedText ||
    formatElapsed(run?.progress?.elapsedMs)
  );
}

/** 지표 카드 DOM을 생성한다. */
function createMetricCard(label, value) {
  const article = document.createElement("article");
  article.className = "metric-card";

  const title = document.createElement("span");
  title.textContent = label;

  const strong = document.createElement("strong");
  strong.textContent = value;

  article.append(title, strong);
  return article;
}

/** 실행 한 건을 독립적인 상태 카드로 렌더링한다. */
/** 실패해도 실제 저장이 완료된 페이지만 안내한다. 역순·누락 페이지는 범위로 묶는다. */
function getRunCheckpointMessage(run) {
  if (!["failed", "canceled"].includes(run.status)) return "";
  if (run.progress?.checkpointMessage) return String(run.progress.checkpointMessage);

  const checkpoint = run.progress?.savedCheckpoint;
  if (!checkpoint) return "";
  const pageStart = Number(checkpoint.pageStart);
  const pageEnd = Number(checkpoint.pageEnd);
  const savedPages = Array.from(new Set((checkpoint.savedPages || [])
    .map(Number).filter((page) => Number.isInteger(page) && page > 0)))
    .sort((a, b) => a - b);
  if (!Number.isInteger(pageStart) || pageStart < 1 ||
      !Number.isInteger(pageEnd) || pageEnd < pageStart || savedPages.length < 1) return "";

  const cause = run.status === "canceled" ? "취소" : "실패";
  const requestedRange = `${pageStart}페이지부터 ${pageEnd}페이지까지 작업 도중 ${cause}`;
  const phaseNotice = checkpoint.phase === "list"
    ? " 목록 원본 저장이며, 장바구니 재고·상세 수집은 완료되지 않았습니다."
    : run.request?.collectionMode === "detail" && checkpoint.phase === "general"
      ? " 일반·재고 수집 결과입니다. 상세 페이지 저장은 아직 완료되지 않았습니다."
      : "";
  const savedThroughPage = Number(checkpoint.savedThroughPage);
  const isContiguousForward = checkpoint.pageOrder !== "desc" &&
    checkpoint.pageOrder !== "reverse" &&
    savedThroughPage === savedPages[savedPages.length - 1] &&
    savedPages.every((page, index) => page === pageStart + index);
  if (isContiguousForward) {
    return `${requestedRange}로 ${savedThroughPage}페이지까지 저장되었습니다.${phaseNotice}`;
  }

  const ranges = [];
  for (const page of savedPages) {
    const last = ranges[ranges.length - 1];
    if (last && page === last[1] + 1) last[1] = page;
    else ranges.push([page, page]);
  }
  const savedRange = ranges.map(([start, end]) => start === end ? String(start) : `${start}~${end}`).join(", ");
  const label = checkpoint.phase === "detail" ? "상세 페이지" : "페이지";
  return `${requestedRange}했습니다. 저장된 ${label}: ${savedRange}페이지.${phaseNotice}`;
}

function appendOptionReviewFields(parent, fields) {
  const values = document.createElement("dl");
  values.className = "run-option-review-fields";
  for (const [label, value] of fields) {
    if (value == null || value === "") continue;
    const term = document.createElement("dt");
    term.textContent = label;
    const description = document.createElement("dd");
    description.textContent = value;
    values.append(term, description);
  }
  if (values.childElementCount) parent.append(values);
}

function createOptionReviewList(items, isOpen) {
  const details = document.createElement("details");
  details.className = "warning-message run-option-review";
  details.open = isOpen;

  const heading = document.createElement("summary");
  heading.textContent = `보류한 옵션 상품 ${displayNumber(items.length)}개`;
  const list = document.createElement("ul");
  list.className = "run-option-review-list";
  details.append(heading, list);

  const reasonLabels = {
    CART_OPTION_LABEL_MISMATCH: "장바구니 옵션명 불일치",
    CART_OPTION_QUANTITY_MISMATCH: "장바구니 주문 수량 불일치",
    DUPLICATE_CART_OPTION_ROW: "같은 옵션에 해당하는 장바구니 행이 여러 개",
    AMBIGUOUS_OPTION_LABEL: "같은 이름이 여러 옵션에 해당",
    MISSING_CART_OPTION: "장바구니 옵션 행을 찾지 못함",
    MISSING_OPTION_BARCODE: "옵션 바코드를 확인하지 못함",
    CART_PRODUCT_ALREADY_PRESENT: "같은 상품이 이미 장바구니에 있음",
    POPUP_OPTION_ID_MISMATCH: "상세페이지와 팝업의 옵션을 대조하지 못함",
    LIST_CONTROLS_DISABLED: "상품 체크박스 또는 수량 입력 비활성화",
    OPTION_CLASSIFICATION_AMBIGUOUS: "옵션 여부를 명확하게 확인하지 못함",
    OPTION_POPUP_UNAVAILABLE: "목록에서 상품 선택 또는 옵션 확인 불가",
  };

  for (const item of items) {
    const entry = document.createElement("li");
    entry.dataset.productId = item.productId;
    const title = document.createElement("strong");
    title.textContent = [
      `상품 ${item.productId}`,
      item.productName,
      item.sourceMonth,
      item.sourcePage && `${item.sourcePage}페이지`,
    ].filter(Boolean).join(" · ");
    entry.append(title);

    for (const reason of item.reasons || []) {
      const section = document.createElement("div");
      section.className = "run-option-review-reason";
      const reasonTitle = document.createElement("strong");
      reasonTitle.textContent = reasonLabels[reason.code] || reason.message || "옵션 대조 확인 필요";
      section.append(reasonTitle);
      appendOptionReviewFields(section, [
        ["장바구니 옵션명", reason.cartOption],
        ["장바구니 표기 바코드", reason.cartBarcode],
        ["옵션 ID", reason.optionId],
        ["일괄담기 팝업 옵션명", reason.popupOption || reason.option],
        ["상세페이지 옵션명", reason.detailOption],
        ["요청 수량", reason.expectedQuantity == null ? null : `${reason.expectedQuantity}개`],
        ["장바구니 주문 수량", reason.cartQuantity == null ? null : `${reason.cartQuantity}개`],
      ]);

      if (reason.expectedOptions?.length) {
        const label = document.createElement("p");
        label.className = "run-option-review-candidate-label";
        label.textContent = "비교한 옵션 후보";
        const candidates = document.createElement("ol");
        candidates.className = "run-option-review-candidates";
        for (const option of reason.expectedOptions) {
          const candidate = document.createElement("li");
          appendOptionReviewFields(candidate, [
            ["옵션 ID", option.optionId],
            ["일괄담기 팝업 옵션명", option.popupOption || option.option],
            ["상세페이지 옵션명", option.detailOption],
          ]);
          candidates.append(candidate);
        }
        section.append(label, candidates);
      }
      entry.append(section);
    }

    if (item.cartRowsRemain) {
      const cartNotice = document.createElement("p");
      cartNotice.textContent = "이 상품의 행이 장바구니에 남아 있습니다.";
      entry.append(cartNotice);
    }
    list.append(entry);
  }

  return details;
}

function createRunCard(run, optionReviewOpen = true) {
  const summary = run.summary || {};
  const workerAccounts = run.request?.workerAccounts || [];
  const optionReviewItems = Array.isArray(summary.optionReviewItems) ? summary.optionReviewItems : [];
  const optionReviewCount = run.status === "completed" && run.request?.collectionKind === "newProducts"
    ? Math.max(Number(summary.optionReviewCount) || 0, optionReviewItems.length)
    : 0;
  const card = document.createElement("article");
  card.className = "run-card";
  card.dataset.runId = run.id;

  const header = document.createElement("div");
  header.className = "status-header";

  const titleWrap = document.createElement("div");
  const kicker = document.createElement("p");
  kicker.className = "section-kicker";
  kicker.textContent = run.id;

  const title = document.createElement("h3");
  const mallLabel =
    run.request?.mall === "cheonyu"
      ? "천유닷컴"
      : run.request?.mall === "ccdome"
        ? "과자생각"
        : run.request?.mall || "쇼핑몰";
  const modeLabel =
    ({ initial: "최초 등록", longTerm: "장기 갱신", shortTerm: "단기 갱신", inventory: `재고 파악 · ${({ attention: "주목받는 베스트", stationery: "문구점 베스트", snack: "과자 베스트", popular: "인기상품" })[run.request?.inventoryBest] || "베스트"}`, newProducts: "새 제품 수집", changes: `상품 변동 확인 · ${({ soldOut: "품절", restock30: "재입고 30일", restock90: "재입고 90일" })[run.request?.changeType] || "품절"}`, restock: "상품 변동 확인" })[run.request?.collectionKind] || (run.request?.collectionMode === "detail"
      ? `상세 수집 (${run.request?.detailTargetMode === "pending" ? "신규·미수집" : "전체"})`
      : "일반 수집");
  const offset = run.request?.inventoryProductOffset;
  const limit = run.request?.inventoryProductLimit;
  const rankScope = Number.isSafeInteger(offset) && Number.isSafeInteger(limit)
    ? ` · ${displayNumber(offset + 1)}~${displayNumber(offset + limit)}위` : "";
  title.textContent =
    `${mallLabel} · ${modeLabel} · ` +
    (workerAccounts.length ? `${displayNumber(workerAccounts.length)}개 계정` : run.request?.accountName || "등록 계정") +
    (run.request?.collectionKind === "newProducts" ? ` · ${run.request.newProductScope === "productIds" ? "상품 번호로 선택" : "신규 출시(2달)"}` : "") +
    rankScope +
    (run.request?.proxyEnabled
      ? ` · 프록시 ${run.request?.proxyProfileName || "등록 프로필"}`
      : "");

  titleWrap.append(kicker, title);

  const badge = document.createElement("span");
  badge.className = `status-badge ${run.status || "idle"}`;
  badge.textContent = getStatusLabel(run.status);
  if (optionReviewCount > 0) {
    badge.classList.add("review");
    badge.textContent = "완료 · 옵션 검토 필요";
  }

  header.append(titleWrap, badge);

  const progressBar = document.createElement("progress");
  progressBar.className = "progress-bar";
  progressBar.max = 100;
  progressBar.value = getProgressPercent(run);
  progressBar.setAttribute("aria-label", `${title.textContent} 진행률`);

  const message = document.createElement("p");
  message.className = "status-message";
  message.textContent =
    run.progress?.message ||
    (run.status === "completed"
      ? "수집이 완료되었습니다."
      : "수집을 준비하고 있습니다.");

  if (optionReviewCount > 0) {
    message.textContent = `수집 결과를 저장했습니다. 옵션 확인이 필요한 상품 ${displayNumber(optionReviewCount)}개는 등록을 보류했습니다.`;
  }
  card.append(header, progressBar, message);
  if (workerAccounts.length) {
    const list = document.createElement("ul");
    list.className = "run-workers";
    list.setAttribute("aria-label", "계정별 페이지 진행 상황");
    workerAccounts.forEach((account, index) => {
      const worker = run.progress?.workers?.find(item => item.index === index);
      const item = document.createElement("li");
      const start = worker?.pageStart;
      const end = worker?.pageEnd;
      const page = worker?.currentPage;
      const parts = [account];
      if (start && end) {
        const range = start === end ? displayNumber(start) : `${displayNumber(start)}~${displayNumber(end)}`;
        parts.push(`${range}페이지 배정`);
      }
      if (page && start !== end) parts.push(`현재 ${displayNumber(page)}페이지`);
      const workerStatus = worker?.status || "queued";
      const stopped = ["failed", "canceled"].includes(run.status) &&
        !["failed", "canceled", "completed"].includes(workerStatus);
      parts.push(getStatusLabel(stopped ? "canceled" : workerStatus));
      parts.push(`${displayNumber(worker?.completedPageCount ?? 0)}페이지 완료`);
      item.textContent = parts.join(" · ");
      list.append(item);
    });
    card.append(list);
  }
  if (run.retryHistory?.length) {
    const history = document.createElement("details");
    history.className = "warning-message";
    const heading = document.createElement("summary");
    heading.textContent = `계정 재시도 이력 · 실패 ${run.retryHistory.length}회`;
    history.append(heading);
    for (const attempt of run.retryHistory) {
      const line = document.createElement("p");
      line.textContent = `${attempt.attempt}번째 · ${attempt.accountName} · ${attempt.error}` +
        (attempt.outputDirectory ? ` · 저장 위치 ${attempt.outputDirectory}` : "");
      history.append(line);
    }
    card.append(history);
  }
  if (optionReviewCount > 0 && optionReviewItems.length > 0) {
    card.append(createOptionReviewList(optionReviewItems, optionReviewOpen));
  }

  const checkpointMessage = getRunCheckpointMessage(run);
  if (checkpointMessage) {
    const checkpoint = document.createElement("p");
    checkpoint.className = "warning-message";
    checkpoint.textContent = checkpointMessage;
    card.append(checkpoint);
  }

  if (["failed", "canceled"].includes(run.status) && (run.diagnosticLogPath || run.diagnosticLogError)) {
    const diagnostic = document.createElement("p");
    diagnostic.className = run.diagnosticLogError ? "warning-message" : "status-message";
    diagnostic.textContent = run.diagnosticLogError ||
      `진단 기록 경로: ${run.diagnosticLogPath} (설정 폴더에서 확인)`;
    card.append(diagnostic);
  }

  if (run.error) {
    const error = document.createElement("p");
    error.className = "error-message";
    error.textContent = run.error;
    card.append(error);
  }

  const repeatStopReason = getRunRepeatStopReason(run);
  if (repeatStopReason) {
    const repeatNotice = document.createElement("p");
    repeatNotice.className = "warning-message";
    repeatNotice.textContent = repeatStopReason;
    card.append(repeatNotice);
  }

  const progressExcludedProducts = Array.isArray(run.progress?.excludedProducts)
    ? run.progress.excludedProducts
    : [];
  const collectionWarnings = Array.isArray(run.summary?.collectionWarnings)
    ? run.summary.collectionWarnings
    : Array.isArray(run.progress?.collectionWarnings)
      ? run.progress.collectionWarnings
      : progressExcludedProducts.map((item) => ({
          message:
            `${Number(item?.page) || "해당"}페이지에서 ` +
            `${String(item?.reason || "상품 체크박스 또는 수량 입력 비활성화")} ` +
            `상태인 상품(${String(item?.productId || "번호 미확인")})의 ` +
            `장바구니 재고 수집을 제외하고 계속 진행합니다.`,
        }));

  if (collectionWarnings.length > 0) {
    const warning = document.createElement("div");
    warning.className = "warning-message";

    for (const item of collectionWarnings) {
      const line = document.createElement("p");
      line.textContent = String(item?.message || item || "").trim();

      if (line.textContent) warning.append(line);
    }

    if (warning.childElementCount > 0) card.append(warning);
  }

  const metrics = document.createElement("div");
  metrics.className = "metrics-grid";
  const progress = run.progress || {};
  const isInventory = run.request?.collectionKind === "inventory";
  const byProductId = run.request?.newProductScope === "productIds";
  const pageRange = progress.pageRange || summary.pageRange;
  const totalPages = pageRange?.pageEnd - pageRange?.pageStart + 1;

  metrics.append(
    byProductId
      ? createMetricCard("상품번호 확인", `${displayNumber(pageRange?.collectedPageCount ?? 0)} / ${displayNumber(run.request.newProductIds?.length ?? 0)}개`)
      : workerAccounts.length
      ? createMetricCard("전체 완료 페이지", `${displayNumber(pageRange?.collectedPageCount ?? 0)} / ${displayNumber(totalPages >= 0 ? totalPages : null)}`)
      : createMetricCard("수집 페이지", formatPageRange(progress, summary)),
    createMetricCard(
      "전체 상품 감지 수",
      displayNumber(
        summary.detectedTotalProductCount ??
        progress.detectedTotalProductCount,
      ),
    ),
    createMetricCard(
      "수집할 상품 개수",
      displayNumber(
        summary.collectedProductCount ??
        progress.collectedProductCount,
      ),
    ),
    createMetricCard(
      isInventory ? "수집 가능한 상품 수" : "수집 가능한 상품 수(일반)",
      displayNumber(
        summary.targetProductCount ??
        progress.targetProductCount,
      ),
    ),
    createMetricCard(
      "상세 수집 진행 수",
      formatDetailProgress(progress, summary),
    ),
    createMetricCard(
      isInventory ? "수집한 재고 행 수(옵션 포함)" : "수집한 상품 수(품절 제외, 옵션 포함)",
      displayNumber(
        summary.inventoryRowCount ?? progress.inventoryRowCount ??
        summary.productSummaryCount ?? progress.productSummaryCount,
      ),
    ),
    createMetricCard(
      "품절 상품 수",
      displayNumber(
        summary.soldOutProductCount ??
        progress.soldOutProductCount,
      ),
    ),
  );

  if (run.request?.mall === "cheonyu") {
    metrics.append(
      createMetricCard(
        "장바구니 재고 수집 제외 상품 수",
        displayNumber(
          summary.excludedProductCount ??
          progress.excludedProductCount ??
          0,
        ),
      ),
    );
  }

  const surplusExcluded = summary.surplusExcludedProductCount ?? progress.surplusExcludedProductCount;
  const notFoundIds = summary.notFoundProductIds ?? progress.notFoundProductIds ?? [];
  if (byProductId && notFoundIds.length) {
    metrics.append(createMetricCard("검색 결과 없는 상품번호", notFoundIds.join(", ")));
  }
  if (run.request?.excludePreviousSurplusStock || surplusExcluded > 0) {
    metrics.append(createMetricCard("재고 여유로 제외한 상품 수", displayNumber(surplusExcluded ?? 0)));
  }

  if (run.request?.collectionKind === "newProducts" && (summary.optionTargetCount || progress.optionPendingCount)) {
    metrics.append(
      createMetricCard("확인한 옵션 바코드", displayNumber(summary.optionBarcodeCount ?? 0)),
      createMetricCard("보류한 옵션 상품", displayNumber(summary.optionPendingCount ?? progress.optionPendingCount ?? 0)),
    );
  }

  metrics.append(createMetricCard("소요 시간", getRunElapsedText(run)));

  card.append(metrics);

  const actions = document.createElement("div");
  actions.className = "form-actions";

  if (RUNNING_STATUSES.has(run.status)) {
    const cancelButton = document.createElement("button");
    cancelButton.type = "button";
    cancelButton.className = "danger-button";
    cancelButton.textContent = "이 실행 취소";
    cancelButton.addEventListener("click", () => cancelRun(run.id));
    actions.append(cancelButton);
  }

  const repeatPlan = state.repeatPlans.get(run.id);

  if (repeatPlan && state.repeatTimers.has(run.id)) {
    const stopRepeatButton = document.createElement("button");
    stopRepeatButton.type = "button";
    stopRepeatButton.className = "secondary-button";
    stopRepeatButton.textContent = "반복 예약 중지";
    stopRepeatButton.addEventListener("click", () => {
      clearRepeatPlan(run.id);
      renderRunList(state.applicationState);
      showSuccess("해당 실행의 반복 예약을 중지했습니다.");
    });

    const repeatText = document.createElement("p");
    repeatText.className = "form-note";
    repeatText.textContent =
      `다음 실행: ${new Date(repeatPlan.nextRunAt).toLocaleString("ko-KR")}` +
      (repeatPlan.nextPageOrder === "reverse"
        ? " · 마지막 페이지부터 역순 수집"
        : "");

    actions.append(stopRepeatButton, repeatText);
  }

  if (!RUNNING_STATUSES.has(run.status)) {
    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "danger-button run-delete-button";
    deleteButton.textContent = "목록에서 삭제";
    deleteButton.addEventListener("click", () =>
      deleteRunFromList(run.id),
    );
    actions.append(deleteButton);
  }

  if (run.outputDirectory) {
    const openButton = document.createElement("button");
    openButton.type = "button";
    openButton.className = "secondary-button";
    openButton.textContent = "결과 폴더 열기";
    openButton.addEventListener("click", () =>
      openResultDirectory(run.id),
    );
    actions.append(openButton);
  }

  for (const [fileType, file] of Object.entries(run.files || {})) {
    if (!file?.available) continue;

    const saveButton = document.createElement("button");
    saveButton.type = "button";
    saveButton.className = "secondary-button";
    saveButton.textContent = `${file.label} 저장`;
    saveButton.addEventListener("click", () =>
      saveResultFile(fileType, run.id),
    );
    actions.append(saveButton);
  }

  if (actions.childElementCount > 0) {
    card.append(actions);
  }

  return card;
}

/** 전체 실행 목록을 렌더링한다. */
function renderRunList(applicationState) {
  const runs = Array.isArray(applicationState?.runs)
    ? applicationState.runs
    : [];
  const activeCount = runs.filter((run) =>
    RUNNING_STATUSES.has(run.status),
  ).length;

  elements.activeRunCount.textContent =
    `실행 중 ${activeCount}건 · 전체 ${runs.length}건`;

  const reviewStates = new Map(Array.from(elements.runList.querySelectorAll(".run-option-review"),
    review => [review.closest(".run-card").dataset.runId, review.open]));
  elements.runList.replaceChildren();

  if (runs.length < 1) {
    const empty = document.createElement("p");
    empty.className = "empty-list";
    empty.textContent = "아직 실행한 수집 작업이 없습니다.";
    elements.runList.append(empty);
  } else {
    for (const run of runs) {
      elements.runList.append(createRunCard(run, reviewStates.get(run.id)));
    }
  }

  const latestCompletedRun =
    runs.find(
      (run) =>
        run.id === applicationState?.latestCompletedRunId &&
        run.status === "completed",
    ) ||
    runs.find((run) => run.status === "completed") ||
    null;

  updateResultFiles(
    latestCompletedRun?.files,
    latestCompletedRun?.id || "",
  );

  const cartRunning = Boolean(applicationState?.cart?.running);
  elements.cartUploadButton.disabled = cartRunning;
  elements.cartUploadButton.textContent = cartRunning
    ? "장바구니 처리 중..."
    : "장바구니 담기";
}

/** 실행 상태 이벤트를 처리한다. */
function handleStateChanged(applicationState) {
  state.applicationState = applicationState || {
    runs: [],
  };

  scheduleRepeatRuns(state.applicationState);
  renderRunList(state.applicationState);
  renderShippingState(state.applicationState.shipping);
  renderCollectionUploadState(state.applicationState.productUpload);
}

/** 실행 중 카드의 시간을 계속 갱신한다. */
function startElapsedTicker() {
  if (state.elapsedTimer) {
    window.clearInterval(state.elapsedTimer);
  }

  state.elapsedTimer = window.setInterval(() => {
    if (
      state.applicationState?.runs?.some((run) =>
        RUNNING_STATUSES.has(run.status),
      )
    ) {
      renderRunList(state.applicationState);
    }
  }, 500);
}

/** Electron main process에서 기본값과 앱 정보를 불러온다. */
async function loadDefaults() {
  const defaults = await window.collectorApp.getDefaults();
  state.defaults = defaults;

  for (const mall of defaults.malls) {
    const option = document.createElement("option");
    option.value = mall.key;
    option.textContent = `${mall.label} (${mall.baseUrl})`;
    elements.mall.append(option);
  }

  elements.outputDirectory.value = defaults.outputDirectory;
  elements.appBadge.textContent = `v${defaults.app.version}`;
  elements.appBadge.classList.add("connected");

  elements.proxyRotationPages.placeholder = String(defaults.envDefaults?.proxyRotationPages || 10);

  updateMallHelp();
  updateAccountHelp();
}

/** 이후 실행에 적용할 결과 기본 폴더를 변경한다. */
async function chooseOutputDirectory() {
  clearError();
  clearSuccess();

  try {
    const result = await window.collectorApp.chooseOutputDirectory();
    elements.outputDirectory.value = result.outputDirectory;

    if (!result.canceled) {
      showSuccess(
        "결과 기본 폴더를 변경했습니다. 이미 실행 중인 작업에는 기존 폴더가 유지됩니다.",
      );
    }
  } catch (error) {
    showError(error.message);
  }
}

/** 현재 설정으로 새 수집 작업을 하나 추가한다. */
async function handleSubmit(event) {
  event.preventDefault();

  clearError();
  clearSuccess();
  setSubmitting(true);

  let payload;

  try {
    payload = buildPayload();
    await startCollectionPayload(payload);

  } catch (error) {
    showError(error.message);
  } finally {
    setSubmitting(false);
  }
}

function registerCollectionRepeatPlan(run, payload, batchPayloads) {
  if (payload.executionOptions?.runMode !== "repeat") return;
  const basePayload = { ...payload, pageOrder: "forward" };
  delete basePayload.excludePreviousSurplusStock;
  state.repeatPlans.set(run.id, {
    basePayload,
    batchPayloads,
    nextRunAt: null,
    consecutiveFailureCount: 0,
    nextPageOrder: "forward",
    terminalStatusHandled: false,
  });
}

function withCollectionRetryAccounts(payload) {
  const mall = payload.mall || state.defaults?.envDefaults?.mall || "cheonyu";
  return { ...payload, retryAccounts: state.accounts
    .filter(account => !account.mall || account.mall === mall)
    .map(account => ({ mall, accountId: account.loginId, accountPw: account.password,
      accountName: account.name, localCredentialId: account.id })) };
}

function requireRegisteredAccountPayload(payload) {
  const account = state.accounts.find(item => item.id && item.id === payload.localCredentialId);
  if (!account || !String(account.loginId || "").trim() || !String(account.password || "") ||
      account.loginId !== payload.accountId || account.password !== payload.accountPw) {
    throw new Error("계정을 한 개 이상 등록하고 수집에 사용할 등록 계정을 선택하세요.");
  }
}

function requireCheonyuProxyPayload(payload) {
  const mall = payload.mall || state.defaults?.envDefaults?.mall || "cheonyu";
  if (mall === "cheonyu" && !String(payload.proxyProfileId || "").trim()) {
    throw new Error("천유 작업에 사용할 프록시를 먼저 선택하세요.");
  }
}

async function startCollectionPayload(payload) {
    requireRegisteredAccountPayload(payload);
    requireCheonyuProxyPayload(payload);
    payload = withCollectionRetryAccounts(payload);
    const run = await window.collectorApp.start(payload);
    registerCollectionRepeatPlan(run, payload);

    handleStateChanged(await window.collectorApp.getState());

    showSuccess(
      `${({ initial: "최초 등록", longTerm: "장기 갱신", shortTerm: "단기 갱신", inventory: "재고 파악", newProducts: "새 제품 수집", changes: "상품 변동 확인", restock: "상품 변동 확인" })[payload.collectionKind] || (payload.collectionMode === "detail" ? "상세 수집" : "일반 수집")} 실행을 추가했습니다.`,
    );
    return run;
}

async function startCollectionBatch(payloads) {
  if (!Array.isArray(payloads) || !payloads.length) throw new Error("실행할 수집 요청이 없습니다.");
  payloads.forEach(requireRegisteredAccountPayload);
  payloads.forEach(requireCheonyuProxyPayload);
  if (payloads[0].collectionKind === "changes") {
    payloads = payloads.map(withCollectionRetryAccounts);
    const [run] = await window.collectorApp.startBatch(payloads);
    registerCollectionRepeatPlan(run, payloads[0], payloads);
    handleStateChanged(await window.collectorApp.getState());
    showSuccess(`${displayNumber(payloads.length)}개 계정으로 상품 변동 확인을 시작했습니다.`);
    return;
  }
  payloads = payloads.map(withCollectionRetryAccounts);
  const runs = await window.collectorApp.startBatch(payloads);
  runs.forEach((run, index) => registerCollectionRepeatPlan(run, payloads[index]));
  handleStateChanged(await window.collectorApp.getState());
  showSuccess(`${displayNumber(runs.length)}개 계정의 인기상품 재고 파악을 시작했습니다.`);
}

/** 특정 실행만 취소한다. */
async function cancelRun(runId) {
  clearError();
  clearSuccess();
  clearRepeatPlan(runId);

  try {
    const applicationState = await window.collectorApp.cancel(runId);
    handleStateChanged(applicationState);
  } catch (error) {
    showError(error.message);
  }
}

/**
 * 완료·실패·취소된 실행을 화면 목록에서 제거한다.
 * 실제 결과 폴더와 파일은 유지한다.
 */
async function deleteRunFromList(runId) {
  clearError();
  clearSuccess();

  const run = state.applicationState?.runs?.find(
    (item) => item.id === runId,
  );

  if (!run) {
    return;
  }

  if (RUNNING_STATUSES.has(run.status)) {
    showError(
      "실행 중인 작업은 목록에서 삭제할 수 없습니다. 먼저 실행을 취소하세요.",
    );
    return;
  }

  const confirmed = window.confirm(
    `실행 결과 ${runId}을(를) 목록에서 삭제하시겠습니까?\n\n` +
      "결과 폴더와 실제 파일은 삭제되지 않습니다.",
  );

  if (!confirmed) return;

  clearRepeatPlan(runId);

  try {
    const applicationState = await window.collectorApp.deleteRun(runId);
    handleStateChanged(applicationState);
    showSuccess("실행 결과를 목록에서 삭제했습니다. 결과 파일은 유지됩니다.");
  } catch (error) {
    showError(error.message);
  }
}

/** 로컬 계정 식별자로 등록 계정을 찾는다. */
function getAccountByLocalId(accountId) {
  return state.accounts.find((account) => account.id === accountId) || null;
}

/** 선택된 사이트별 로그인 계정으로 장바구니 요청 payload를 만든다. */
function buildCartBatchPayload() {
  const accounts = {};
  const cheonyuAccount = getAccountByLocalId(
    elements.cartCheonyuAccountSelect.value,
  );
  const ccdomeAccount = getAccountByLocalId(
    elements.cartCcdomeAccountSelect.value,
  );

  if (cheonyuAccount) {
    accounts.cheonyu = {
      accountId: cheonyuAccount.loginId,
      accountPw: cheonyuAccount.password,
      accountName: cheonyuAccount.name,
      localCredentialId: cheonyuAccount.id,
    };
  }

  if (ccdomeAccount) {
    accounts.ccdome = {
      accountId: ccdomeAccount.loginId,
      accountPw: ccdomeAccount.password,
      accountName: ccdomeAccount.name,
      localCredentialId: ccdomeAccount.id,
    };
  }

  if (!accounts.cheonyu && !accounts.ccdome) {
    throw new Error("천유닷컴 또는 과자생각 계정을 선택하세요.");
  }

  const payload = {
    accounts,
    showBrowser: ["show", "show-no-images"].includes(elements.browserMode.value),
    blockImages: elements.browserMode.value === "show-no-images",
  };

  if (accounts.cheonyu) {
    payload.proxyProfileId = elements.cartCheonyuProxyProfileSelect?.value || "";
    if (!payload.proxyProfileId) throw new Error("천유 장바구니 작업에 사용할 프록시를 먼저 선택하세요.");
  }

  return payload;
}

/** uploader GET 응답을 받아 사이트별 실제 장바구니 작업을 실행한다. */
async function submitCartUpload() {
  clearError();
  clearSuccess();

  let payload;

  try {
    payload = buildCartBatchPayload();
  } catch (error) {
    elements.cartUploadMessage.textContent = error.message;
    showError(error.message);
    return;
  }

  elements.cartUploadButton.disabled = true;
  elements.cartUploadButton.textContent = "장바구니 처리 중...";
  elements.cartUploadMessage.textContent =
    "Uploader에서 장바구니 상품 목록을 불러오고 있습니다.";

  try {
    const result = await window.collectorApp.uploadCartItems(payload);

    /** 개발자 도구에서 uploader GET 응답 전체를 확인한다. */
    console.log("[CART UPLOADER RESPONSE]", result?.items || []);

    const cheonyuCount = result?.results?.cheonyu?.requestCount || 0;
    const ccdomeCount = result?.results?.ccdome?.requestCount || 0;
    const message =
      `장바구니 처리가 완료되었습니다. ` +
      `천유 ${cheonyuCount}건, 과자생각 ${ccdomeCount}건`;

    elements.cartUploadMessage.textContent = message;
    showSuccess(message);
  } catch (error) {
    elements.cartUploadMessage.textContent =
      `장바구니 처리 실패: ${error.message}`;
    showError(error.message);
  } finally {
    elements.cartUploadButton.disabled = false;
    elements.cartUploadButton.textContent = "장바구니 담기";
  }
}

/** 결과 CSV 하나를 사용자 선택 경로로 복사한다. */
async function saveResultFile(
  fileType,
  runId = state.latestResultRunId,
) {
  clearError();
  clearSuccess();

  try {
    const result = await window.collectorApp.saveResultFile(
      fileType,
      runId,
    );

    if (!result.canceled) {
      showSuccess(`${result.fileName} 파일을 저장했습니다.`);
    }
  } catch (error) {
    showError(error.message);
  }
}

/** 원본 결과 폴더를 파일 탐색기로 연다. */
async function openResultDirectory(
  runId = state.latestResultRunId,
) {
  clearError();
  clearSuccess();

  try {
    await window.collectorApp.openResultDirectory(runId);
  } catch (error) {
    showError(error.message);
  }
}

/** 사용자 .env 파일이 위치하는 설정 폴더를 연다. */
async function openSettingsDirectory() {
  clearError();
  clearSuccess();

  try {
    await window.collectorApp.openSettingsDirectory();
    showSuccess("설정 폴더를 열었습니다. 사용자별 값을 덮어쓰려면 이 폴더에 .env를 만드세요.");
  } catch (error) {
    showError(error.message);
  }
}

function renderUploadApiSettings(settings = {}) {
  const uploadApiUrl = String(settings.uploadApiUrl || "").trim();
  elements.uploadApiUrl.value = uploadApiUrl;
  state.savedUploadSettings = readUploadSettingsForm();
  elements.uploadApiUrlHelp.textContent = settings.isDefault
    ? "기본 URL입니다. 장바구니 조회와 서버 전송에 공통으로 사용합니다."
    : "저장한 URL입니다. 장바구니 조회와 서버 전송에 공통으로 사용합니다.";
  elements.testNotificationStatus.textContent = `저장된 전송 API: ${uploadApiUrl}`;
}

function readUploadSettingsForm() {
  return {
    uploadApiUrl: elements.uploadApiUrl.value.trim(),
  };
}

async function sendTestNotification() {
  if (elements.sendTestNotificationButton.disabled) return;
  if (JSON.stringify(readUploadSettingsForm()) !== JSON.stringify(state.savedUploadSettings)) {
    elements.testNotificationStatus.textContent = "변경한 전송 설정을 먼저 저장한 뒤 테스트하세요.";
    return;
  }
  elements.sendTestNotificationButton.disabled = true;
  elements.testNotificationStatus.textContent = "테스트 알림 전송 중…";
  try {
    const result = await window.collectorApp.sendTestNotification();
    elements.testNotificationStatus.textContent = `서버 응답 수신 완료 · HTTP ${result.status}`;
  } catch (error) {
    elements.testNotificationStatus.textContent = `테스트 알림 실패: ${error.message}`;
  } finally {
    elements.sendTestNotificationButton.disabled = false;
    await collectionUploadLogView.load(1);
  }
}

async function loadUploadApiSettings() {
  const settings = await window.collectorApp.getUploadApiSettings();
  renderUploadApiSettings(settings);
}

async function saveUploadApiSettings(event) {
  event.preventDefault();
  clearError();
  clearSuccess();

  const requestedUrl = elements.uploadApiUrl.value.trim();
  const requestedSettings = readUploadSettingsForm();

  if (requestedUrl) {
    let parsed;

    try {
      parsed = new URL(requestedUrl);
    } catch {
      showError("Upload API URL 형식을 확인해 주세요.");
      elements.uploadApiUrl.focus();
      return;
    }

    if (!["http:", "https:"].includes(parsed.protocol)) {
      showError("Upload API URL은 HTTP 또는 HTTPS 주소만 사용할 수 있습니다.");
      elements.uploadApiUrl.focus();
      return;
    }
  }

  elements.saveUploadApiUrlButton.disabled = true;
  elements.saveUploadApiUrlButton.textContent = "저장 중";

  try {
    const settings = await window.collectorApp.saveUploadApiSettings(requestedSettings);
    renderUploadApiSettings(settings);
    showSuccess("서버 전송 설정을 저장했습니다.");
  } catch (error) {
    showError(error.message);
  } finally {
    elements.saveUploadApiUrlButton.disabled = false;
    elements.saveUploadApiUrlButton.textContent = "전송 설정 저장";
  }
}

/** Electron preload API 존재 여부를 확인하고 화면을 초기화한다. */
async function initialize() {
  if (!window.collectorApp) {
    throw new Error("Electron preload API를 찾지 못했습니다.");
  }

  state.unsubscribe = window.collectorApp.onStateChanged(handleStateChanged);

  await loadDefaults();
  await loadCredentialProfiles();
  await loadUploadApiSettings();
  await collectionUploadLogView.load(1);
  loadAccounts();
  updateCollectionModeGuide();
  updateRunModeGuide();

  const currentState = await window.collectorApp.getState();
  handleStateChanged(currentState);
  startElapsedTicker();
}

elements.form.addEventListener("submit", handleSubmit);
elements.mall.addEventListener("change", () => {
  updateMallHelp();
  updateCollectionModeGuide();
});
elements.accountSelect.addEventListener("change", updateAccountHelp);
elements.openAccountManagerButton.addEventListener("click", openAccountManager);
elements.closeAccountManagerButton.addEventListener("click", closeAccountManager);
elements.cancelAccountManagerButton.addEventListener("click", closeAccountManager);
elements.registerAccountButton.addEventListener("click", registerAccount);
document.querySelector("#runTestAccountSignupButton").addEventListener("click", createCheonyuAccount);
elements.openProxyManagerButton.addEventListener("click", openProxyManager);
elements.closeProxyManagerButton.addEventListener("click", closeProxyManager);
elements.saveProxyProfileButton.addEventListener("click", saveProxyProfile);
elements.proxyRegisterProvider.addEventListener("change", () => updateProxyProviderForm(true));
elements.openOpenAiManagerButton.addEventListener("click", openOpenAiManager);
elements.closeOpenAiManagerButton.addEventListener("click", closeOpenAiManager);
elements.cancelOpenAiManagerButton.addEventListener("click", closeOpenAiManager);
elements.saveOpenAiProfileButton.addEventListener("click", saveOpenAiProfile);
elements.uploadApiSettingsForm.addEventListener("submit", saveUploadApiSettings);
elements.sendTestNotificationButton.addEventListener("click", sendTestNotification);
collectionUploadLogView.bindEvents();
connectionTestView.bindEvents();
brandCollectionView.bindEvents();
optionBarcodeView.bindEvents();

elements.collectionMode.addEventListener("change", updateCollectionModeGuide);
elements.detailTargetMode.addEventListener("change", updateCollectionModeGuide);
elements.pageStart.addEventListener("input", updateDetailPageRangeLimit);
elements.runMode.addEventListener("change", updateRunModeGuide);
elements.repeatScheduleType.addEventListener("change", updateRepeatScheduleGuide);
elements.cheonyuProxyProfileSelect.addEventListener("change", (event) => {
  syncProxyProfileSelection(event.currentTarget);
});
elements.cartCheonyuProxyProfileSelect.addEventListener("change", (event) => {
  syncProxyProfileSelection(event.currentTarget);
});
elements.openAiProfileSelect.addEventListener("change", (event) => {
  renderOpenAiProfileSelect(event.currentTarget.value);
});
elements.chooseOutputButton.addEventListener("click", chooseOutputDirectory);
elements.openSettingsButton?.addEventListener(
  "click",
  openSettingsDirectory,
);
elements.cartUploadButton.addEventListener(
  "click",
  submitCartUpload,
);

elements.shippingToggleButton.addEventListener(
  "click",
  toggleShippingEnabled,
);
elements.collectionUploadToggleButton.addEventListener(
  "click",
  toggleCollectionUploadEnabled,
);

elements.cartCheonyuAccountSelect.addEventListener("change", () => {
  localStorage.setItem(
    CART_ACCOUNT_STORAGE_KEYS.cheonyu,
    elements.cartCheonyuAccountSelect.value,
  );
});

elements.cartCcdomeAccountSelect.addEventListener("change", () => {
  localStorage.setItem(
    CART_ACCOUNT_STORAGE_KEYS.ccdome,
    elements.cartCcdomeAccountSelect.value,
  );
});

elements.accountManagerModal.addEventListener("click", (event) => {
  if (event.target === elements.accountManagerModal) {
    closeAccountManager();
  }
});

elements.openAiManagerModal.addEventListener("click", (event) => {
  if (event.target === elements.openAiManagerModal) closeOpenAiManager();
});

window.addEventListener("beforeunload", () => {
  state.unsubscribe?.();
  clearAllRepeatPlans();

  if (state.elapsedTimer) {
    window.clearInterval(state.elapsedTimer);
  }
});

// 사이드바 뷰 전환 기능
function switchView(viewName) {
  const viewMap = {
    dashboard: "collectionView",
    "new-collection": "collectionView",
    "lifecycle-collection": "lifecycleCollectionView",
    runs: "runsView",
    cart: "cartView",
    results: "downloadView",
    test: "testView",
    settings: "settingsView",
  };

  const targetViewId = viewMap[viewName];
  if (!targetViewId) return;

  // 모든 뷰 섹션 숨기기
  document.querySelectorAll(".view-section").forEach((section) => {
    section.classList.remove("active");
  });

  // 해당 뷰 표시
  const targetView = document.getElementById(targetViewId);
  if (targetView) {
    targetView.classList.add("active");
  }

  // 네비게이션 항목 활성화 상태 업데이트
  document.querySelectorAll(".nav-item").forEach((item) => {
    item.classList.remove("active");
  });
  document
    .querySelector(`.nav-item[data-view="${viewName}"]`)
    ?.classList.add("active");

  if (viewName === "results") {
    void collectionUploadLogView.load(1);
  }
  if (viewName === "lifecycle-collection") {
    lifecycleCollectionView.refresh();
    document.querySelector(".content-wrapper").scrollTop = 0;
  }
}

// 사이드바 네비게이션 이벤트 처리
document.querySelectorAll(".nav-item").forEach((item) => {
  item.addEventListener("click", (event) => {
    event.preventDefault();
    const viewName = item.getAttribute("data-view");
    switchView(viewName);
  });
});

initialize().catch((error) => {
  elements.appBadge.textContent = "초기화 실패";
  showError(error.message);
});



/** 1. 자동생성 저장 키 및 시간 설정 */
const AUTO_SIGNUP_STORAGE_KEY =
  "mall-collector-cheonyu-auto-signup-v2";

const AUTO_SIGNUP_MIN_MS = 2 * 60 * 1000;
const AUTO_SIGNUP_MAX_MS = 2 * 60 * 60 * 1000;
const AUTO_SIGNUP_DAY_MS = 24 * 60 * 60 * 1000;
const AUTO_SIGNUP_KST_OFFSET_MS = 9 * 60 * 60 * 1000;


/** 1. 화면 요소 */
const autoSignupUI = {
  openButton: document.querySelector("#openAutoSignupButton"),
  stopButton: document.querySelector("#stopAutoSignupButton"),
  modal: document.querySelector("#autoSignupModal"),
  closeButton: document.querySelector("#closeAutoSignupModalButton"),
  cancelButton: document.querySelector("#cancelAutoSignupModalButton"),
  executeButton: document.querySelector("#executeAutoSignupButton"),
  countInput: document.querySelector("#autoSignupDailyCount"),
  countHelp: document.querySelector("#autoSignupCountHelp"),
  modalMessage: document.querySelector("#autoSignupModalMessage"),
  status: document.querySelector("#autoSignupScheduleStatus"),
  signupButton: document.querySelector("#runTestAccountSignupButton"),
};

/** 2. 한국 시간 기준 날짜 시작 */
function getAutoSignupDayStart(timestamp = Date.now()) {
  return (
    Math.floor(
      (timestamp + AUTO_SIGNUP_KST_OFFSET_MS) /
      AUTO_SIGNUP_DAY_MS
    ) *
      AUTO_SIGNUP_DAY_MS -
    AUTO_SIGNUP_KST_OFFSET_MS
  );
}

/** 3. 한국 시간 기준 날짜 키 */
function getAutoSignupDayKey(timestamp = Date.now()) {
  return new Date(timestamp + AUTO_SIGNUP_KST_OFFSET_MS)
    .toISOString()
    .slice(0, 10);
}


/** 2. 범위 내 무작위 정수 */
function autoSignupRandom(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

/** 3. 하루 목표 및 시작 시각 생성 */
function createAutoSignupDailyPlan(now = Date.now(), immediate = false) {
  const dayStart = getAutoSignupDayStart(now);
  const target = autoSignupRandom(0, 4);

  /** 첫날은 즉시, 이후에는 09~18시 사이 무작위 시작 */
  const remaining = Math.max(0, target - 1);
  const lastMinute = 18 * 60 - 1 - remaining * 2;

  const randomMinute = autoSignupRandom(9 * 60, lastMinute);
  const startAtMs = immediate
    ? now
    : dayStart + randomMinute * 60 * 1000;

  return {
    enabled: true,
    target,
    dayKey: getAutoSignupDayKey(now),
    attempts: 0,
    successes: 0,
    lastAttemptAtMs: 0,
    nextAtMs: target > 0 ? startAtMs : 0,
    initialDay: immediate,
  };
}

/** 4. 다음 실행 간격을 2~120분 사이에서 결정 */
function getRandomAutoSignupNextAt(now, plan) {
  const dayStart = getAutoSignupDayStart(now);

  /** 첫날은 자정까지, 이후에는 18시까지만 실행 */
  const cutoff = plan.initialDay
    ? dayStart + AUTO_SIGNUP_DAY_MS
    : dayStart + 18 * 60 * 60 * 1000;

  /** 남은 계정들이 최소 2분 간격으로 실행될 시간 확보 */
  const remainingAfterNext = Math.max(
    0,
    plan.target - plan.attempts - 1
  );

  const latestPossible = (
    cutoff -
    60 * 1000 -
    remainingAfterNext * AUTO_SIGNUP_MIN_MS
  );

  const maxDelay = Math.min(
    AUTO_SIGNUP_MAX_MS,
    latestPossible - now
  );

  /** 남은 시간이 부족하면 당일 추가 실행하지 않음 */
  if (maxDelay < AUTO_SIGNUP_MIN_MS) return 0;

  const randomMinutes = autoSignupRandom(
    2,
    Math.floor(maxDelay / 60000)
  );

  return now + randomMinutes * 60000;
}


/** 4. 한국 시간 표시 */
function formatAutoSignupTime(timestamp) {
  return new Date(timestamp).toLocaleString("ko-KR", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

/** 5. 저장된 자동생성 일정 복원 */
function readAutoSignupPlan() {
  try {
    const raw = JSON.parse(
      localStorage.getItem(AUTO_SIGNUP_STORAGE_KEY) || "null"
    );

    if (!raw || typeof raw !== "object") return null;

    const target = Number(raw.target);

    if (
      !Number.isInteger(target) ||
      target < 0 ||
      target > 4 ||
      !/^\d{4}-\d{2}-\d{2}$/.test(String(raw.dayKey || ""))
    ) {
      return null;
    }

    return {
      enabled: raw.enabled === true,
      target,
      dayKey: raw.dayKey,
      attempts: Math.max(0, Number(raw.attempts) || 0),
      successes: Math.max(0, Number(raw.successes) || 0),
      lastAttemptAtMs: Number(raw.lastAttemptAtMs) || 0,
      nextAtMs: Number(raw.nextAtMs) || 0,
      initialDay: raw.initialDay === true,
    };
  } catch {
    return null;
  }
}


/** 6. 실행 상태 */
const autoSignupState = {
  plan: readAutoSignupPlan(),
  timerId: null,
  running: false,
  lastResult: "",
};

/** 7. 계획 저장 */
function saveAutoSignupPlan() {
  if (!autoSignupState.plan) return;

  localStorage.setItem(
    AUTO_SIGNUP_STORAGE_KEY,
    JSON.stringify(autoSignupState.plan)
  );
}


/** 6. 매일 한국 시간 00시에 목표와 시작 시각 재설정 */
function syncAutoSignupDay(now = Date.now()) {
  const plan = autoSignupState.plan;

  if (!plan) return;

  const today = getAutoSignupDayKey(now);

  /** 이미 오늘의 목표가 설정되어 있다면 유지 */
  if (plan.dayKey === today) return;

  /** 자동생성 활성화 여부만 이전 설정에서 유지 */
  const enabled = plan.enabled;

  autoSignupState.plan = {
    ...createAutoSignupDailyPlan(now, false),
    enabled,
  };

  autoSignupState.lastResult = "";
  saveAutoSignupPlan();
}



/** 7. 다음 예약 시각 계산 */
function getAutoSignupNextTime(now = Date.now()) {
  const plan = autoSignupState.plan;

  if (!plan?.enabled) return null;

  const dayStart = getAutoSignupDayStart(now);
  const nextMidnight = dayStart + AUTO_SIGNUP_DAY_MS;

  const cutoff = plan.initialDay
    ? nextMidnight
    : dayStart + 18 * 60 * 60 * 1000;

  /** 목표 달성 또는 당일 생성 시간 종료 시 자정까지 대기 */
  if (
    plan.target === 0 ||
    plan.attempts >= plan.target ||
    !plan.nextAtMs ||
    plan.nextAtMs >= cutoff ||
    now >= cutoff
  ) {
    return nextMidnight;
  }

  return Math.max(now, plan.nextAtMs);
}



/** 8. 오늘 생성 현황과 다음 실행 시각 표시 */
function renderAutoSignupStatus() {
  const plan = autoSignupState.plan;
  const status = autoSignupUI.status;

  if (!plan) {
    status.textContent = "자동생성이 설정되지 않았습니다.";
    autoSignupUI.stopButton.hidden = true;
    return;
  }

  autoSignupUI.stopButton.hidden = !plan.enabled;

  const progress =
    `오늘 실행 ${plan.attempts}/${plan.target}회` +
    ` · 등록 성공 ${plan.successes}개`;

  if (!plan.enabled) {
    status.textContent = `자동생성 중지됨 · ${progress}`;
    return;
  }

  if (autoSignupState.running) {
    status.textContent = `자동생성 진행 중 · ${progress}`;
    return;
  }

  /** 당일 목표를 모두 실행한 경우 */
  if (plan.attempts >= plan.target) {
    status.textContent =
      `오늘 ${plan.attempts}회 생성을 완료했습니다.` +
      ` · 등록 성공 ${plan.successes}개` +
      ` · 다음 생성시간: 익일 00시 목표 확정 후 표시`;
    return;
  }

  const nextAt = getAutoSignupNextTime();

  /** 오늘 남은 작업을 실행할 수 없는 경우 */
  if (
    nextAt ===
    getAutoSignupDayStart() + AUTO_SIGNUP_DAY_MS
  ) {
    status.textContent =
      `${progress} · 오늘 생성 가능 시간 종료` +
      ` · 다음 생성시간: 익일 00시 목표 확정 후 표시`;
    return;
  }

  status.textContent =
    `자동생성 활성 · ${progress}` +
    ` · 다음 생성시간: ${formatAutoSignupTime(nextAt)}` +
    (autoSignupState.lastResult
      ? ` · ${autoSignupState.lastResult}`
      : "");
}


/** 11. 실행 타이머 정리 */
function clearAutoSignupTimer() {
  if (autoSignupState.timerId !== null) {
    window.clearTimeout(autoSignupState.timerId);
    autoSignupState.timerId = null;
  }
}

/** 12. 다음 자동생성 예약 */
function scheduleAutoSignup() {
  clearAutoSignupTimer();
  syncAutoSignupDay();

  renderAutoSignupStatus();

  const plan = autoSignupState.plan;

  if (!plan?.enabled || autoSignupState.running) return;

  const now = Date.now();
  const nextAt = getAutoSignupNextTime(now);

  if (nextAt === null) return;

  /** 자정에 일일 카운터를 갱신하도록 중간 점검 */
  const midnight =
    getAutoSignupDayStart(now) + AUTO_SIGNUP_DAY_MS;

  const wakeAt = Math.min(nextAt, midnight);
  const delay = Math.max(0, wakeAt - now);

  autoSignupState.timerId = window.setTimeout(() => {
    autoSignupState.timerId = null;
    void executeAutoSignupStep();
  }, delay);
}


/** 9. 무작위 간격에 따른 계정 생성 실행 */
async function executeAutoSignupStep() {
  syncAutoSignupDay();

  const plan = autoSignupState.plan;

  if (!plan?.enabled || autoSignupState.running) {
    scheduleAutoSignup();
    return;
  }

  const now = Date.now();
  const nextAt = getAutoSignupNextTime(now);
  const dayStart = getAutoSignupDayStart(now);

  const cutoff = plan.initialDay
    ? dayStart + AUTO_SIGNUP_DAY_MS
    : dayStart + 18 * 60 * 60 * 1000;

  /** 목표 달성 또는 예약 시각 미도달 */
  if (
    plan.attempts >= plan.target ||
    nextAt === null ||
    now < nextAt ||
    now >= cutoff
  ) {
    scheduleAutoSignup();
    return;
  }

  /** 수동 계정 생성과 충돌하면 무작위 간격으로 연기 */
  if (autoSignupUI.signupButton.disabled) {
    plan.nextAtMs = getRandomAutoSignupNextAt(now, plan);
    autoSignupState.lastResult = "기존 작업 진행으로 실행 연기";

    saveAutoSignupPlan();
    scheduleAutoSignup();
    return;
  }

  /** 실행 횟수를 먼저 저장하여 중복 실행 방지 */
  plan.attempts += 1;
  plan.lastAttemptAtMs = now;

  plan.nextAtMs = plan.attempts < plan.target
    ? getRandomAutoSignupNextAt(now, plan)
    : 0;

  const executionDay = plan.dayKey;

  autoSignupState.running = true;
  autoSignupState.lastResult = "";

  saveAutoSignupPlan();
  renderAutoSignupStatus();

  try {
    /** 기존 계정 생성 함수 재사용 */
    const result = await createCheonyuAccount({
      currentTarget: autoSignupUI.signupButton,
    });

    if (result?.outcome === "success") {
      if (plan.dayKey === executionDay) {
        plan.successes += 1;
      }

      autoSignupState.lastResult = "최근 계정 등록 완료";
    } else if (result?.outcome === "canceled") {
      autoSignupState.lastResult = "최근 가입 취소";
    } else {
      autoSignupState.lastResult = "최근 생성 실패";
    }
  } catch (error) {
    autoSignupState.lastResult =
      `생성 오류: ${error.message || "알 수 없는 오류"}`;
  } finally {
    autoSignupState.running = false;

    /** 실제 작업 종료 후 다음 무작위 간격 다시 계산 */
    if (
      plan.dayKey === getAutoSignupDayKey() &&
      plan.attempts < plan.target
    ) {
      plan.nextAtMs = getRandomAutoSignupNextAt(
        Date.now(),
        plan
      );
    }

    saveAutoSignupPlan();
    scheduleAutoSignup();
  }
}



/** 10. 자동생성 모달 열기 */
function openAutoSignupModal() {
  syncAutoSignupDay();

  const plan = autoSignupState.plan;

  autoSignupUI.countHelp.textContent = plan
    ? `오늘 무작위 생성 목표: ${plan.target}회` +
      ` · 현재 실행 ${plan.attempts}회` +
      ` · 등록 성공 ${plan.successes}개`
    : "실행 시 오늘 목표 0~4회를 무작위로 결정합니다. 다음 날부터 매일 00시에 새로운 목표를 정합니다.";

  autoSignupUI.modalMessage.textContent = "";
  autoSignupUI.modal.hidden = false;
  autoSignupUI.executeButton.focus();
}

/** 11. 자동생성 실행 */
function startAutoSignup() {
  if (autoSignupState.running) {
    autoSignupUI.modalMessage.textContent =
      "현재 생성 작업이 끝난 후 실행할 수 있습니다.";
    return;
  }

  const now = Date.now();
  const today = getAutoSignupDayKey(now);
  const existing = autoSignupState.plan;

  /** 같은 날 재실행해도 기존 목표와 실행 횟수 유지 */
  if (existing?.dayKey === today) {
    existing.enabled = true;
  } else {
    /** 최초 실행일만 즉시 시작 */
    autoSignupState.plan = createAutoSignupDailyPlan(
      now,
      !existing
    );
  }

  autoSignupState.lastResult = "";

  saveAutoSignupPlan();
  closeAutoSignupModal();
  scheduleAutoSignup();
}


/** 15. 모달 닫기 */
function closeAutoSignupModal() {
  autoSignupUI.modal.hidden = true;
  autoSignupUI.openButton.focus();
}



/** 17. 중지 버튼 클릭 */
function stopAutoSignup() {
  const plan = autoSignupState.plan;

  if (!plan) return;

  plan.enabled = false;

  clearAutoSignupTimer();
  saveAutoSignupPlan();
  renderAutoSignupStatus();
}

/** 18. 화면 이벤트 연결 */
autoSignupUI.openButton.addEventListener(
  "click",
  openAutoSignupModal
);

autoSignupUI.closeButton.addEventListener(
  "click",
  closeAutoSignupModal
);

autoSignupUI.cancelButton.addEventListener(
  "click",
  closeAutoSignupModal
);

autoSignupUI.executeButton.addEventListener(
  "click",
  startAutoSignup
);

autoSignupUI.stopButton.addEventListener(
  "click",
  stopAutoSignup
);

/** 19. 모달 바깥쪽 클릭 시 닫기 */
autoSignupUI.modal.addEventListener("click", (event) => {
  if (event.target === autoSignupUI.modal) {
    closeAutoSignupModal();
  }
});

/** 20. ESC 키로 모달 닫기 */
document.addEventListener("keydown", (event) => {
  if (
    event.key === "Escape" &&
    !autoSignupUI.modal.hidden
  ) {
    closeAutoSignupModal();
  }
});

/** 21. 페이지 종료 시 타이머 정리 */
window.addEventListener("beforeunload", () => {
  clearAutoSignupTimer();
});

/** 22. 저장된 계획 자동 복원 */
scheduleAutoSignup();
