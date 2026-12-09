// electron/preload.js
// 목적: 렌더러에서 사용할 앱 기능과 상태 알림을 제한된 IPC API로 공개한다.

const { contextBridge, ipcRenderer } = require("electron");

const CHANNELS = Object.freeze({
  getDefaults: "collector:get-defaults",
  getState: "collector:get-state",
  testConnection: "collector:test-connection",
  openBrowserTest: "collector:open-browser-test",
  sendGmailTest: "collector:send-gmail-test",
  openGoogleSignup: "collector:open-google-signup",
  testProductHtml: "collector:test-product-html",
  runTestAccountSignup: "collector:run-test-account-signup",
  startAutoSignup: "collector:start-auto-signup",
  stopAutoSignup: "collector:stop-auto-signup",
  runOptionBarcodeCollection: "collector:run-option-barcode-collection",
  cancelOptionBarcodeCollection: "collector:cancel-option-barcode-collection",
  optionBarcodeProgress: "collector:option-barcode-progress",
  collectOliveYoung: "collector:collect-olive-young",
  cancelOliveYoung: "collector:cancel-olive-young",
  oliveYoungProgress: "collector:olive-young-progress",
  getBrands: "collector:get-brands",
  collectCommerce: "collector:collect-commerce",
  commerceProgress: "collector:commerce-progress",
  openCommerceDirectory: "collector:open-commerce-directory",
  refreshBrands: "collector:refresh-brands",
  collectBrands: "collector:collect-brands",
  openBrandDirectory: "collector:open-brand-directory",
  start: "collector:start",
  setIndividualAccountRegistry: "collector:set-individual-account-registry",
  startBatch: "collector:start-batch",
  cancel: "collector:cancel",
  deleteRun: "collector:delete-run",
  uploadCartItems: "collector:upload-cart-items",
  setShippingEnabled: "collector:set-shipping-enabled",
  chooseOutputDirectory: "collector:choose-output-directory",
  saveResultFile: "collector:save-result-file",
  openResultDirectory: "collector:open-result-directory",
  showResultFile: "collector:show-result-file",
  openSettingsDirectory: "collector:open-settings-directory",
  getCredentialProfiles: "collector:get-credential-profiles",
  getUploadApiSettings: "collector:get-upload-api-settings",
  saveUploadApiSettings: "collector:save-upload-api-settings",
  saveCheonyuRequestLimits: "collector:save-cheonyu-request-limits",
  sendTestNotification: "collector:send-test-notification",
  saveShippingAccount: "collector:save-shipping-account",
  deleteShippingAccount: "collector:delete-shipping-account",
  selectShippingAccount: "collector:select-shipping-account",
  getCollectionUploadLogs: "collector:get-collection-upload-logs",
  openCollectionUploadLogDirectory: "collector:open-collection-upload-log-directory",
  saveProxyProfile: "collector:save-proxy-profile",
  deleteProxyProfile: "collector:delete-proxy-profile",
  saveOpenAiProfile: "collector:save-openai-profile",
  deleteOpenAiProfile: "collector:delete-openai-profile",
  listTranslationRules: "collector:list-translation-rules",
  addTranslationRule: "collector:add-translation-rule",
  deleteTranslationRule: "collector:delete-translation-rule",
  stateChanged: "collector:state-changed",
});

/** main process의 표준 응답을 값 또는 Error로 변환한다. */
async function invoke(channel, payload) {
  const response = await ipcRenderer.invoke(channel, payload);

  if (!response?.ok) {
    throw new Error(response?.error || "Electron IPC 요청이 실패했습니다.");
  }

  return response.data;
}

function onAutoSignup(channel, callback) {
  ipcRenderer.on(channel, async ({ ports: [port] }, input) => {
    if (!port) return;
    let result = null;
    try {
      result = await callback(input);
    } catch {
      // A failed save leaves the request unconfirmed.
    }
    port.postMessage(result);
    port.close();
  });
}

/** Renderer에는 필요한 API만 제한적으로 공개한다. */
contextBridge.exposeInMainWorld(
  "collectorApp",
  Object.freeze({
    getDefaults: () => invoke(CHANNELS.getDefaults),
    getState: () => invoke(CHANNELS.getState),
    setIndividualAccountRegistry: input => invoke(CHANNELS.setIndividualAccountRegistry, input),
    testConnection: (input) => invoke(CHANNELS.testConnection, input),
    openBrowserTest: input => invoke(CHANNELS.openBrowserTest, input),
    sendGmailTest: (input) => invoke(CHANNELS.sendGmailTest, input),
    openGoogleSignup: () => invoke(CHANNELS.openGoogleSignup),
    testProductHtml: (input) => invoke(CHANNELS.testProductHtml, input),
    runTestAccountSignup: (input) => invoke(CHANNELS.runTestAccountSignup, input),
    onAutoSignupStart: callback => onAutoSignup(CHANNELS.startAutoSignup, callback),
    onAutoSignupStop: callback => onAutoSignup(CHANNELS.stopAutoSignup, async () => {
      await callback();
      return true;
    }),
    runOptionBarcodeCollection: (input) => invoke(CHANNELS.runOptionBarcodeCollection, input),
    cancelOptionBarcodeCollection: () => invoke(CHANNELS.cancelOptionBarcodeCollection),
    onOptionBarcodeProgress: (callback) => {
      const listener = (_event, progress) => callback(progress);
      ipcRenderer.on(CHANNELS.optionBarcodeProgress, listener);
      return () => ipcRenderer.removeListener(CHANNELS.optionBarcodeProgress, listener);
    },
    collectOliveYoung: input => invoke(CHANNELS.collectOliveYoung, input),
    cancelOliveYoung: () => invoke(CHANNELS.cancelOliveYoung),
    onOliveYoungProgress: callback => {
      const listener = (_event, progress) => callback(progress);
      ipcRenderer.on(CHANNELS.oliveYoungProgress, listener);
      return () => ipcRenderer.removeListener(CHANNELS.oliveYoungProgress, listener);
    },
    getBrands: () => invoke(CHANNELS.getBrands),
    collectCommerce: (input) => invoke(CHANNELS.collectCommerce, input),
    openCommerceDirectory: () => invoke(CHANNELS.openCommerceDirectory),
    onCommerceProgress: (callback) => {
      const listener = (_event, progress) => callback(progress);
      ipcRenderer.on(CHANNELS.commerceProgress, listener);
      return () => ipcRenderer.removeListener(CHANNELS.commerceProgress, listener);
    },
    refreshBrands: (input) => invoke(CHANNELS.refreshBrands, input),
    collectBrands: (input) => invoke(CHANNELS.collectBrands, input),
    openBrandDirectory: () => invoke(CHANNELS.openBrandDirectory),
    start: (input) => invoke(CHANNELS.start, input),
    startBatch: (inputs) => invoke(CHANNELS.startBatch, inputs),
    cancel: (runId) =>
      invoke(CHANNELS.cancel, {
        runId,
      }),
    deleteRun: (runId) =>
      invoke(CHANNELS.deleteRun, {
        runId,
      }),
    uploadCartItems: (input) => invoke(CHANNELS.uploadCartItems, input),
    setShippingEnabled: (enabled) =>
      invoke(CHANNELS.setShippingEnabled, {
        enabled: enabled === true,
      }),
    setCollectionUploadEnabled: (enabled) =>
      invoke(CHANNELS.setShippingEnabled, {
        collectionUploadEnabled: enabled === true,
      }),
    chooseOutputDirectory: () => invoke(CHANNELS.chooseOutputDirectory),
    saveResultFile: (fileType, runId = "") =>
      invoke(CHANNELS.saveResultFile, {
        fileType,
        runId,
      }),
    openResultDirectory: (runId = "") =>
      invoke(CHANNELS.openResultDirectory, {
        runId,
      }),
    showResultFile: (fileType, runId = "") =>
      invoke(CHANNELS.showResultFile, {
        fileType,
        runId,
      }),
    openSettingsDirectory: () => invoke(CHANNELS.openSettingsDirectory),
    getCredentialProfiles: () => invoke(CHANNELS.getCredentialProfiles),
    getUploadApiSettings: () => invoke(CHANNELS.getUploadApiSettings),
    saveUploadApiSettings: (settings) =>
      invoke(CHANNELS.saveUploadApiSettings, settings),
    saveCheonyuRequestLimits: (limits) => invoke(CHANNELS.saveCheonyuRequestLimits, limits),
    sendTestNotification: () => invoke(CHANNELS.sendTestNotification),
    saveShippingAccount: (account) => invoke(CHANNELS.saveShippingAccount, account),
    deleteShippingAccount: (id) => invoke(CHANNELS.deleteShippingAccount, { id }),
    selectShippingAccount: (id) => invoke(CHANNELS.selectShippingAccount, { id }),
    getCollectionUploadLogs: (page = 1) =>
      invoke(CHANNELS.getCollectionUploadLogs, { page }),
    openCollectionUploadLogDirectory: () =>
      invoke(CHANNELS.openCollectionUploadLogDirectory),
    saveProxyProfile: (profile) =>
      invoke(CHANNELS.saveProxyProfile, profile),
    deleteProxyProfile: (id) =>
      invoke(CHANNELS.deleteProxyProfile, { id }),
    saveOpenAiProfile: (profile) =>
      invoke(CHANNELS.saveOpenAiProfile, profile),
    deleteOpenAiProfile: (id) =>
      invoke(CHANNELS.deleteOpenAiProfile, { id }),
    listTranslationRules: () => invoke(CHANNELS.listTranslationRules),
    addTranslationRule: (rule) => invoke(CHANNELS.addTranslationRule, rule),
    deleteTranslationRule: (id) => invoke(CHANNELS.deleteTranslationRule, { id }),

    onStateChanged: (callback) => {
      if (typeof callback !== "function") {
        throw new TypeError("상태 callback은 함수여야 합니다.");
      }

      const listener = (_event, state) => callback(state);
      ipcRenderer.on(CHANNELS.stateChanged, listener);

      return () => {
        ipcRenderer.removeListener(CHANNELS.stateChanged, listener);
      };
    },
  }),
);
