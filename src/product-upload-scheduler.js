// src/product-upload-scheduler.js
// 아카이브별로 완료 당시의 JSON과 목적지를 보관하고 전송·재시도를 관리한다.

const fs = require("node:fs/promises");
const { createHash, randomUUID } = require("node:crypto");
const { readProductArchiveGroups, ARCHIVE_PATH, COLLECTION_ARCHIVE_PATHS } = require("./utils/product-archive");
const { getProductSourceMall } = require("./utils/product-schema");
const { postResultJson } = require("./utils/result-uploader");
const { getUploadApiUrl } = require("./utils/upload-api-settings");

const RETRY_INTERVAL_MS = 60 * 60 * 1000;
const { ARCHIVE_TYPES, EXCHANGE_ARCHIVE_PATH, SHIPPING_ARCHIVE_PATH } = require("./utils/archive-types");
const { relocatedArchivePath } = require("./utils/archive-layout");
const { retainExchangeRates } = require("./utils/exchange-rate-archive");
const { writeJsonAtomically } = require("./utils/detail-checkpoint");

const UPLOAD_STATE_VERSION = 3;
const supportedTypes = new Set(Object.values(ARCHIVE_TYPES));

/** 구형 대기 배열만 쇼핑몰별로 묶고, 새 대기 데이터는 아카이브 구조 그대로 보존한다. */
function normalizeUploadData(value, legacyArray = false) {
  if (legacyArray) {
    if (!Array.isArray(value)) throw new Error("구형 전송 대기 상품 배열이 올바르지 않습니다.");
    const groups = Object.assign(Object.create(null), { cheonyu: [], ccdome: [] });
    for (const product of value) {
      const mall = product && typeof product === "object" && !Array.isArray(product)
        ? getProductSourceMall(product) : "";
      if (!mall) throw new Error("전송 대기 상품의 쇼핑몰을 확인할 수 없습니다.");
      if (!Object.hasOwn(groups, mall)) groups[mall] = [];
      groups[mall].push(product);
    }
    value = { ...groups };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("전송할 쇼핑몰별 상품 아카이브가 올바르지 않습니다.");
  }
  for (const [mall, products] of Object.entries(value)) {
    if (!mall.trim() || !Array.isArray(products) || products.some(product =>
      !product || typeof product !== "object" || Array.isArray(product) ||
      !String(product.id || product.productId || "").trim() ||
      (product.sourceMall && product.sourceMall !== mall))) {
      throw new Error(`전송할 쇼핑몰별 상품 배열이 올바르지 않습니다: ${mall}`);
    }
  }
  return value;
}

function productEntries(groups, mall, metadata) {
  const entries = [{ ...metadata, type: ARCHIVE_TYPES.integrated, data: groups }];
  if (Object.hasOwn(COLLECTION_ARCHIVE_PATHS, mall)) {
    if (!Array.isArray(groups[mall])) throw new Error(`완료된 쇼핑몰의 상품 배열이 없습니다: ${mall}`);
    entries.push({ ...metadata, type: ARCHIVE_TYPES[mall], data: groups[mall],
      archiveRef: COLLECTION_ARCHIVE_PATHS[mall] });
  }
  return entries;
}

function validateEntry(type, entry) {
  if (!supportedTypes.has(type) || entry?.type !== type || !entry.id || typeof entry.url !== "string") {
    throw new Error("전송 대기 항목이 올바르지 않습니다.");
  }
  if (type === ARCHIVE_TYPES.integrated) {
    normalizeUploadData(entry.data);
  } else if (type === ARCHIVE_TYPES.exchange) {
    retainExchangeRates(entry.data);
  } else if (type === ARCHIVE_TYPES.shipping) {
    if (!Array.isArray(entry.data) || entry.data.some(row =>
      typeof row?.id !== "string" || typeof row.mft_itemName !== "string")) {
      throw new Error("배송상태 대기 데이터가 올바르지 않습니다.");
    }
  } else {
    const mall = type === ARCHIVE_TYPES.cheonyu ? "cheonyu" : "ccdome";
    normalizeUploadData({ [mall]: entry.data });
  }
}

function rateSignature(records) {
  return createHash("sha256").update(JSON.stringify(records)).digest("hex");
}

function createProductUploadScheduler({
  statePath,
  readProducts = readProductArchiveGroups,
  uploadProducts = (data, { type, ...options }) => postResultJson(type, data, options),
  getDestination = getUploadApiUrl,
  onStateChanged = () => {},
}) {
  let enabled = true;
  let shippingEnabled = false;
  let stopped = true;
  let runningType = null;
  let pending = {};
  let needsSave = false;
  let exchangeSignature = null;
  let restoreError = "";
  let lastShippingCount = 0;
  let manualShipping = null;
  let operations = Promise.resolve();
  const retries = new Map();
  const errors = new Map();
  const successes = new Map();

  function getState(channel = "collection") {
    const shipping = channel === "shipping";
    const types = [...supportedTypes].filter(type => (type === ARCHIVE_TYPES.shipping) === shipping);
    const entries = types.map(type => pending[type]).filter(Boolean);
    const dates = types.map(type => retries.get(type)?.at).filter(Boolean).sort();
    const lastSuccessAt = types.map(type => successes.get(type)).filter(Boolean).sort().at(-1);
    const groups = pending[ARCHIVE_TYPES.integrated]?.data;
    const productCount = groups ? Object.values(groups).reduce((sum, rows) => sum + rows.length, 0)
      : Object.keys(COLLECTION_ARCHIVE_PATHS).reduce((sum, mall) => sum + (pending[ARCHIVE_TYPES[mall]]?.data.length || 0), 0);
    return {
      enabled: shipping ? shippingEnabled : enabled, running: types.includes(runningType),
      pending: entries.length > 0, pendingTypes: entries.map(entry => entry.type),
      pendingProductCount: shipping ? 0 : productCount, nextRetryAt: dates[0] || null,
      lastSuccessAt: lastSuccessAt || null,
      ...(shipping && { lastRecordCount: lastShippingCount }),
      lastError: types.map(type => errors.get(type)).filter(Boolean).join(" · ") || restoreError,
    };
  }
  const emitState = () => onStateChanged(getState());

  function serialize(action) {
    const result = operations.then(action);
    operations = result.catch(() => {});
    return result;
  }

  async function commit(next, nextEnabled = enabled, signature = exchangeSignature) {
    await writeJsonAtomically(statePath, {
      version: UPLOAD_STATE_VERSION, enabled: nextEnabled, pending: next, exchangeSignature: signature,
    }, 0);
    pending = next;
    needsSave = false;
    enabled = nextEnabled;
    exchangeSignature = signature;
    restoreError = "";
  }

  function clearRetry(type) {
    const retry = retries.get(type);
    if (retry) clearTimeout(retry.timer);
    retries.delete(type);
  }

  function canSend(type) {
    return type === ARCHIVE_TYPES.shipping ? shippingEnabled : enabled;
  }

  function scheduleRetry(type) {
    clearRetry(type);
    if (stopped || !canSend(type)) return;
    const at = new Date(Date.now() + RETRY_INTERVAL_MS).toISOString();
    const timer = setTimeout(() => {
      retries.delete(type);
      void runOnce();
    }, RETRY_INTERVAL_MS);
    retries.set(type, { at, timer });
  }

  async function runOnce() {
    if (stopped || runningType) return;
    while (!stopped) {
      // 1회 전송은 대기 파일에 저장된 뒤 다음 순서로 보낸다.
      const manual = manualShipping?.ready && pending[ARCHIVE_TYPES.shipping] === manualShipping.entry
        ? manualShipping : null;
      const entry = manual?.entry || Object.values(pending).find(item =>
        item !== manualShipping?.entry && canSend(item.type) && !retries.has(item.type));
      if (!entry) break;
      const { type } = entry;
      runningType = type;
      emitState();
      try {
        if (needsSave) {
          await serialize(() => commit(pending));
          if (stopped || pending[type]?.id !== entry.id) {
            if (manual) throw new Error("1회 운송정보 전송 대기 항목을 확인할 수 없습니다.");
            continue;
          }
          if (!manual && !canSend(type)) continue;
        }
        manual?.signal?.throwIfAborted();
        if (entry.url !== getDestination()) {
          throw new Error("대기 데이터의 서버 주소가 현재 설정과 다릅니다. 기존 주소를 복원하거나 다시 수집하세요.");
        }
        const data = type === ARCHIVE_TYPES.exchange ? retainExchangeRates(entry.data) : entry.data;
        await uploadProducts(data, { type, url: entry.url, archiveRef: entry.archiveRef,
          ...(type === ARCHIVE_TYPES.shipping && { timeoutMs: 60_000 }), ...(manual && { signal: manual.signal }) });
        await serialize(async () => {
          if (pending[type]?.id !== entry.id) return;
          const next = { ...pending };
          delete next[type];
          await commit(next, enabled, type === ARCHIVE_TYPES.exchange ? rateSignature(data) : exchangeSignature);
        });
        successes.set(type, new Date().toISOString());
        if (type === ARCHIVE_TYPES.shipping) lastShippingCount = data.length;
        errors.delete(type);
        manual?.finish();
      } catch (error) {
        if (pending[type]?.id === entry.id) {
          errors.set(type, `${type} · ${error?.message || error}`);
          scheduleRetry(type);
          console.error("[ARCHIVE UPLOAD]", errors.get(type));
        }
        manual?.finish({ error });
      }
    }
    runningType = null;
    emitState();
  }

  function metadata(archiveRef) {
    return { id: randomUUID(), url: getDestination(), archiveRef, createdAt: new Date().toISOString() };
  }

  async function enqueue(entries, signature = exchangeSignature) {
    const next = { ...pending };
    const latest = entries.filter(entry => {
      if (entry === manualShipping?.entry) return true;
      const previousTime = Date.parse(pending[entry.type]?.createdAt);
      return !Number.isFinite(previousTime) || Date.parse(entry.createdAt) >= previousTime;
    });
    if (!latest.length) return;
    for (const entry of latest) next[entry.type] = entry;
    try {
      await commit(next, enabled, signature);
    } catch (error) {
      // 디스크 저장을 다시 시도할 때도 완료 시점의 데이터와 목적지를 사용한다.
      pending = next;
      needsSave = true;
      exchangeSignature = signature;
      for (const { type } of latest) {
        errors.set(type, `${type} 대기 저장 실패 · ${error.message}`);
        scheduleRetry(type);
      }
      emitState();
      throw error;
    }
    for (const { type } of latest) {
      clearRetry(type);
      errors.delete(type);
    }
    emitState();
  }

  async function notifyCollectionCompleted(mall) {
    await serialize(async () => {
      const groups = structuredClone(normalizeUploadData(await readProducts()));
      await enqueue(productEntries(groups, mall, metadata(ARCHIVE_PATH)));
    });
    void runOnce();
  }

  function shippingEntry(data) {
    return { ...metadata(SHIPPING_ARCHIVE_PATH), type: ARCHIVE_TYPES.shipping, data: structuredClone(data) };
  }

  async function notifyShippingRecords(data) {
    await serialize(() => enqueue([shippingEntry(data)]));
    void runOnce();
  }

  async function sendShippingRecordsOnce(data, { signal } = {}) {
    if (stopped || manualShipping) throw new Error("1회 운송정보 전송을 시작할 수 없습니다.");
    signal?.throwIfAborted();
    const { promise, resolve } = Promise.withResolvers();
    const manual = {
      signal, entry: null, ready: false,
      finish(result = {}) {
        if (manualShipping === manual) manualShipping = null;
        resolve(result);
      },
    };
    manualShipping = manual;
    const abort = () => manual.finish({ error: signal.reason });
    signal?.addEventListener("abort", abort, { once: true });
    try {
      await serialize(async () => {
        signal?.throwIfAborted();
        if (stopped) throw new Error("운송정보 전송기가 중지되었습니다.");
        manual.entry = shippingEntry(data);
        await enqueue([manual.entry]);
        manual.ready = true;
      });
      void runOnce();
      const result = await promise;
      if (Object.hasOwn(result, "error")) throw result.error;
    } finally {
      signal?.removeEventListener("abort", abort);
      if (manualShipping === manual) manualShipping = null;
    }
  }

  async function notifyExchangeRates(data) {
    await serialize(async () => {
      const records = structuredClone(retainExchangeRates(data));
      const signature = rateSignature(records);
      if (signature !== exchangeSignature && (records.length || exchangeSignature || pending[ARCHIVE_TYPES.exchange])) {
        await enqueue([{ ...metadata(EXCHANGE_ARCHIVE_PATH), type: ARCHIVE_TYPES.exchange, data: records }], signature);
      }
    });
    void runOnce();
  }

  async function setEnabled(value) {
    await serialize(async () => {
      await commit(pending, value === true);
      for (const type of supportedTypes) if (type !== ARCHIVE_TYPES.shipping) clearRetry(type);
      emitState();
    });
    void runOnce();
    return getState();
  }

  function setShippingEnabled(value) {
    shippingEnabled = value === true;
    clearRetry(ARCHIVE_TYPES.shipping);
    void runOnce();
    emitState();
  }

  function restoreLegacy(saved) {
    if (saved.pending === null) return {};
    const item = saved.pending;
    if (!item?.id || typeof item.url !== "string") throw new Error("구버전 전송 대기 항목이 올바르지 않습니다.");
    const groups = normalizeUploadData(saved.version === 1 ? item.products : item.data, saved.version === 1);
    // 구버전에는 완료한 몰 정보가 없다. 당시 대기하던 통합 요청만 복구한다.
    const entries = productEntries(groups, null, {
      id: item.id, url: item.url, createdAt: item.createdAt, archiveRef: relocatedArchivePath(item.archiveRef) || ARCHIVE_PATH,
    });
    return Object.fromEntries(entries.map(entry => [entry.type, entry]));
  }

  async function start() {
    await serialize(async () => {
      let saved;
      try {
        saved = JSON.parse(await fs.readFile(statePath, "utf8"));
        if (![1, 2, UPLOAD_STATE_VERSION].includes(saved.version) || typeof saved.enabled !== "boolean") {
          throw new Error("알 수 없는 전송 대기 파일 형식입니다.");
        }
        enabled = saved.enabled;
        if (saved.version === UPLOAD_STATE_VERSION) {
          if (!saved.pending || typeof saved.pending !== "object" || Array.isArray(saved.pending)) {
            throw new Error("전송 대기 목록이 올바르지 않습니다.");
          }
          for (const [type, item] of Object.entries(saved.pending)) validateEntry(type, item);
          for (const item of Object.values(saved.pending)) {
            const ref = relocatedArchivePath(item.archiveRef);
            if (ref !== item.archiveRef) {
              item.archiveRef = ref;
              needsSave = true;
            }
          }
          pending = saved.pending;
          exchangeSignature = saved.exchangeSignature || null;
        } else {
          pending = restoreLegacy(saved);
          needsSave = true;
        }
      } catch (error) {
        if (error.code !== "ENOENT") {
          restoreError = `전송 대기 복원 실패: ${error.message}`;
          // 이후 새 수집이 대기를 갱신해도 원본을 복구할 수 있게 한다.
          await fs.copyFile(statePath, `${statePath}.restore-${randomUUID()}.bak`);
        }
      }
      if (needsSave) {
        try {
          await commit(pending);
        } catch (error) {
          for (const type of Object.keys(pending)) errors.set(type, `${type} 대기 이전 실패 · ${error.message}`);
        }
      }
      stopped = false;
      emitState();
    });
    void runOnce();
  }

  function stop() {
    stopped = true;
    for (const type of retries.keys()) clearRetry(type);
    manualShipping?.finish({ error: new Error("운송정보 전송기가 중지되었습니다.") });
  }

  return {
    start, stop, runOnce, getState, setEnabled, setShippingEnabled,
    notifyCollectionCompleted, notifyShippingRecords, sendShippingRecordsOnce, notifyExchangeRates,
  };
}

module.exports = { createProductUploadScheduler, RETRY_INTERVAL_MS };
