// src/shipping-scheduler.js
// 목적: KSE 운송장을 수집·전송하고 운송장만 1시간 간격으로 반복 실행한다.

const path = require("node:path");
const fs = require("node:fs/promises");
const { chromium } = require("rebrowser-playwright");
const { bindAbortToBrowser } = require("./utils/browser");
const {
  postResultJson,
} = require("./utils/result-uploader");
const { ensureShippingLogin, getShippingProfileDirectory } = require("./utils/shipping-login");
const { ARCHIVE_TYPES, SHIPPING_ARCHIVE_PATH } = require("./utils/archive-types");
const { ensureArchiveLayout } = require("./utils/archive-layout");
const { writeJsonAtomically } = require("./utils/detail-checkpoint");

const SOURCE_BASE_URL =
  "https://www.kseoms.com/cs_partner/xhr/getGridData";

const INTERVAL_MS = 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 60_000;
const MAX_FETCH_ATTEMPTS = 3;

/** 한국 시간 기준 오늘과 1년 전 날짜를 반환한다. */
function getDateRange() {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });

  const endDate = formatter.format(new Date());
  const [year, month, day] = endDate
    .split("-")
    .map(Number);

  const oneYearAgo = new Date(
    Date.UTC(year - 1, month - 1, day),
  );

  const startDate = [
    oneYearAgo.getUTCFullYear(),
    String(
      oneYearAgo.getUTCMonth() + 1,
    ).padStart(2, "0"),
    String(
      oneYearAgo.getUTCDate(),
    ).padStart(2, "0"),
  ].join("-");

  return {
    startDate,
    endDate,
  };
}

/** KSE 조회용 GET URL을 생성한다. */
function createSourceUrl(
  startDate,
  endDate,
) {
  const url = new URL(
    SOURCE_BASE_URL,
  );

  url.searchParams.set("rtype", "0");
  url.searchParams.set(
    "dtype",
    "req_date",
  );
  url.searchParams.set(
    "sd",
    startDate,
  );
  url.searchParams.set(
    "ed",
    endDate,
  );

  return url.toString();
}

/** 응답에서 id와 mft_itemName만 추출한다. */
function extractShippingRecords(
  source,
) {
  const records = new Map();

  function walk(value) {
    if (Array.isArray(value)) {
      for (const item of value) {
        walk(item);
      }

      return;
    }

    if (
      !value ||
      typeof value !== "object"
    ) {
      return;
    }

    const id = String(
      value.id ?? "",
    ).trim();

    const mftItemName = String(
      value.mft_itemName ?? "",
    ).trim();

    if (id && mftItemName) {
      const key =
        `${id}\u0000${mftItemName}`;

      records.set(key, {
        id,
        mft_itemName:
          mftItemName,
      });
    }

    for (
      const child of
      Object.values(value)
    ) {
      walk(child);
    }
  }

  walk(source);

  return Array.from(
    records.values(),
  );
}

/**
 * 로그인된 Playwright persistent context의 request API로
 * KSE 데이터를 GET 한다.
 */
async function fetchGridData(
  context,
  sourceUrl,
) {
  const response =
    await context.request.get(
      sourceUrl,
      {
        headers: {
          Accept:
            "application/json, text/plain, */*",
          Referer:
            "https://www.kseoms.com/",
          "X-Requested-With":
            "XMLHttpRequest",
        },
        timeout:
          REQUEST_TIMEOUT_MS,
      },
    );

  if (!response.ok()) {
    throw new Error(
      `KSE 조회 실패: HTTP ` +
        `${response.status()} ` +
        `${response.statusText()}`,
    );
  }

  const headers =
    response.headers();

  const contentType = String(
    headers["content-type"] || "",
  ).toLowerCase();

  const responseText = String(
    await response.text(),
  )
    .replace(/^\uFEFF/, "")
    .trim();

  if (
    contentType.includes(
      "text/html",
    ) ||
    /<!doctype\s+html/i.test(
      responseText,
    ) ||
    /<html[\s>]/i.test(
      responseText,
    )
  ) {
    const error = new Error(
      "KSE 로그인이 필요합니다.",
    );

    error.code =
      "KSE_LOGIN_REQUIRED";

    throw error;
  }

  try {
    return JSON.parse(
      responseText,
    );
  } catch {
    console.error(
      "[SHIPPING INVALID RESPONSE]",
      {
        contentType,
        length:
          responseText.length,
        preview:
          responseText.slice(
            0,
            300,
          ),
      },
    );

    throw new Error(
      "KSE 응답을 JSON으로 변환하지 못했습니다.",
    );
  }
}

async function initializeShippingArchive() {
  await ensureArchiveLayout();
  try {
    await fs.writeFile(SHIPPING_ARCHIVE_PATH, "[]\n", { flag: "wx" });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
}

/** 기존 KSE 추출 배열을 그대로 저장하고 같은 배열을 배송상태 아카이브로 전송한다. */
async function uploadShippingRecords(records, enqueue, signal) {
  signal?.throwIfAborted();
  await ensureArchiveLayout();
  await writeJsonAtomically(SHIPPING_ARCHIVE_PATH, records);
  signal?.throwIfAborted();
  if (enqueue) return enqueue(records);
  const result = await postResultJson(ARCHIVE_TYPES.shipping, records, {
    archiveRef: SHIPPING_ARCHIVE_PATH, timeoutMs: REQUEST_TIMEOUT_MS, signal,
  });
  return result.response;
}

/** 운송정보를 한 번 GET하고 POST한다. */
async function collectAndUploadOnce(
  profileDirectory,
  {
    account = null,
    enqueue,
    signal,
  } = {},
) {
  signal?.throwIfAborted();
  const {
    startDate,
    endDate,
  } = getDateRange();

  const sourceUrl =
    createSourceUrl(
      startDate,
      endDate,
    );

  console.log(
    `[SHIPPING DATE] ` +
      `${startDate} ~ ${endDate}`,
  );

  console.log(
    `[SHIPPING SOURCE] ${sourceUrl}`,
  );

  const context =
    await chromium.launchPersistentContext(
      getShippingProfileDirectory(profileDirectory, account),
      {
        headless: false,
        viewport: {
          width: 1400,
          height: 900,
        },
      },
    );

  const unbindAbort = bindAbortToBrowser(signal, context);
  try {
    signal?.throwIfAborted();
    const pages =
      context.pages();

    const page =
      pages[0] ||
      (await context.newPage());

    /**
     * 사용자 로그인이 필요한 경우 먼저 기다린다.
     */
    await ensureShippingLogin(
      page,
      sourceUrl,
      account,
    );

    /**
     * 첨부 코드와 동일하게 로그인된 context.request로
     * sourceUrl을 GET한다.
     */
    let shippingRecords = [];
    let lastFetchError = null;
    let fetchAttempt = 0;

    while (shippingRecords.length < 1 && fetchAttempt < MAX_FETCH_ATTEMPTS) {
      fetchAttempt += 1;

      try {
        if (fetchAttempt > 1) {
          console.warn(
            `[WARN] [SHIPPING AUTH] 로그인 세션 재확인 ${fetchAttempt - 1}회 · ` +
              "재로그인을 진행합니다.",
          );
          await ensureShippingLogin(
            page,
            sourceUrl,
            account,
          );
        }

        const gridData =
          await fetchGridData(
            context,
            sourceUrl,
          );

        shippingRecords =
          extractShippingRecords(
            gridData,
          );

        if (shippingRecords.length > 0) {
          if (fetchAttempt > 1) {
            console.log(
              `[SUCCESS] [SHIPPING AUTH] 재로그인 후 운송정보 ` +
                `${shippingRecords.length}건을 다시 확인했습니다.`,
            );
          }
          lastFetchError = null;
          break;
        }

        lastFetchError = new Error(
          "응답에서 id와 mft_itemName을 가진 운송정보를 찾지 못했습니다.",
        );
      } catch (error) {
        signal?.throwIfAborted();
        lastFetchError = error;
      }

      if (shippingRecords.length < 1 && fetchAttempt < MAX_FETCH_ATTEMPTS) {
        console.warn(
          `[WARN] [SHIPPING AUTH] 운송정보 재조회 실패 · 5초 후 다시 로그인합니다: ` +
            `${lastFetchError?.message || lastFetchError || "유효 데이터 없음"}`,
        );
        await page.waitForTimeout(5000);
      }
    }
    if (shippingRecords.length < 1) {
      throw lastFetchError || new Error("운송정보를 확인하지 못했습니다. 다음 주기에 재시도합니다.");
    }

    console.log(
      `[SHIPPING EXTRACT] ` +
        `${shippingRecords.length}건`,
    );

    const uploadResult =
      await uploadShippingRecords(
        shippingRecords,
        enqueue,
        signal,
      );

    console.log(
      `[SHIPPING UPLOAD] ` +
        `${shippingRecords.length}건 배송상태 아카이브 저장 완료`,
    );

    return {
      count:
        shippingRecords.length,
      response:
        uploadResult,
    };
  } finally {
    unbindAbort();
    await context.close();
  }
}

/**
 * 운송장 전송을 켜면 즉시 한 번 실행하고,
 * 성공·실패에 관계없이 작업 종료 1시간 후 다시 실행한다.
 */
function createShippingScheduler({
  profileDirectory,
  getAccount = () => null,
  collectShipping = collectAndUploadOnce,
  enqueue,
  sendOnce,
  onEnabledChanged = () => {},
  onStateChanged = () => {},
}) {
  const resolvedProfileDirectory =
    path.resolve(
      profileDirectory,
    );

  let enabled = false;
  let running = false;
  let timer = null;
  let stopped = false;
  let nextRunAt = null;
  let lastStartedAt = null;
  let lastFinishedAt = null;
  let lastSuccessAt = null;
  let lastRecordCount = 0;
  let lastError = "";

  function emitState(
    patch = {},
  ) {
    onStateChanged({
      enabled,
      running,
      ...patch,
    });
  }

  function clearTimer() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    nextRunAt = null;
  }

  function scheduleNext() {
    clearTimer();

    if (
      stopped ||
      !enabled
    ) {
      return;
    }

    timer = setTimeout(
      () => {
        void runOnce();
      },
      INTERVAL_MS,
    );

    emitState({
      nextRunAt: (nextRunAt =
        new Date(
          Date.now() +
            INTERVAL_MS,
        ).toISOString()),
    });
  }

  async function execute(deliver, signal) {
    running = true;
    lastError = "";
    clearTimer();

    emitState({
      lastError: "",
      lastStartedAt: (lastStartedAt = new Date().toISOString()),
    });

    try {
      const result = await collectShipping(resolvedProfileDirectory, {
        account: await getAccount(),
        enqueue: deliver,
        signal,
      });

      emitState({
        lastError: "",
        lastSuccessAt:
          (lastSuccessAt = new Date().toISOString()),
        lastRecordCount:
          (lastRecordCount = result.count),
      });
      return result;
    } catch (error) {
      lastError = error?.message || String(error);
      console.error(
        "[SHIPPING ERROR]",
        error?.message || error,
      );

      emitState({
        lastError,
      });
      throw error;
    } finally {
      running = false;
      emitState({
        lastFinishedAt: (lastFinishedAt = new Date().toISOString()),
      });
      emitState({
        lastCount: lastRecordCount,
        startedAt: lastStartedAt,
      });
      scheduleNext();
    }
  }

  async function runOnce() {
    if (stopped || !enabled || running) return;
    await execute(enqueue).catch(() => {});
  }

  async function collectAndSend({ signal } = {}) {
    if (stopped || !sendOnce) {
      throw Object.assign(new Error("운송정보 전송기가 준비되지 않았습니다."), { code: "APP_SHIPPING_UNAVAILABLE" });
    }
    if (running) {
      throw Object.assign(new Error("운송정보 작업이 진행 중입니다."), { code: "APP_SHIPPING_BUSY" });
    }
    signal?.throwIfAborted();
    return execute(async records => {
      try {
        return await sendOnce(records, { signal });
      } catch (error) {
        throw Object.assign(new Error(error?.message || String(error), { cause: error }), { code: "APP_SHIPPING_UPLOAD_FAILED" });
      }
    }, signal);
  }

  function setEnabled(nextEnabled) {
    const next = nextEnabled === true;
    if (enabled === next) return { enabled };
    enabled = next;
    clearTimer();
    onEnabledChanged(enabled);
    emitState();
    if (enabled) void runOnce();
    return { enabled };
  }

  function start() {
    stopped = false;

    if (enabled) {
      /**
       * Electron 앱이 켜지면 즉시 한 번 실행한다.
       */
      void runOnce();
    }
  }

  function stop() {
    stopped = true;
    clearTimer();
  }

  return {
    start,
    stop,
    setEnabled,
    runOnce,
    collectAndSend,
    getState: () => ({
      enabled,
      running,
      lastStartedAt,
      lastFinishedAt,
      lastSuccessAt,
      lastRecordCount,
      lastError,
      nextRunAt,
      startedAt: lastStartedAt,
      lastCount: lastRecordCount,
    }),
  };
}

module.exports = {
  collectAndUploadOnce,
  createShippingScheduler,
  extractShippingRecords,
  fetchGridData,
  initializeShippingArchive,
  uploadShippingRecords,
};
