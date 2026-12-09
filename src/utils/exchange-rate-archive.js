const fs = require("node:fs/promises");
const { EXCHANGE_ARCHIVE_PATH, ensureArchiveLayout, previousArchiveFiles } = require("./archive-layout");
const { writeJsonAtomically } = require("./detail-checkpoint");

let writes = Promise.resolve();
let lastPrunedDay;

function koreaDay(value) {
  return new Date(new Date(value).getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
}

function expiryDay(date) {
  if (typeof date !== "string" || !/^\d{6}$/.test(date)) throw new Error(`잘못된 환율 날짜: ${date}`);
  const year = 2000 + Number(date.slice(0, 2));
  const month = Number(date.slice(2, 4)) - 1;
  const day = Number(date.slice(4));
  const observed = new Date(Date.UTC(year, month, day)).toISOString().slice(2, 10).replaceAll("-", "");
  if (observed !== date) throw new Error(`잘못된 환율 날짜: ${date}`);
  const lastDay = new Date(Date.UTC(year, month + 3, 0)).getUTCDate();
  return new Date(Date.UTC(year, month + 2, Math.min(day, lastDay))).toISOString().slice(0, 10);
}

function retainExchangeRates(records, now = new Date()) {
  if (!Array.isArray(records)) throw new Error("환율 아카이브는 날짜별 배열이어야 합니다.");
  const today = koreaDay(now);
  const daily = new Map();
  for (const record of records) {
    if (expiryDay(record?.date) > today) daily.set(record.date, record);
  }
  return [...daily.values()].sort((left, right) => left.date.localeCompare(right.date));
}

async function readHistory(file) {
  try {
    return JSON.parse((await fs.readFile(file, "utf8")).trim() || "[]");
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

/** 자정 환율 또는 그날 처음 성공한 환율을 기록하고, 새 환율이 없어도 만료분은 정리한다. */
function updateExchangeArchive(now = new Date(), rateInfo, { replaceToday = false } = {}) {
  const task = writes.then(async () => {
    await ensureArchiveLayout();
    const today = koreaDay(now);
    if (today !== lastPrunedDay) {
      for (const file of await previousArchiveFiles(EXCHANGE_ARCHIVE_PATH)) {
        const history = await readHistory(file);
        if (!history) continue;
        const retained = retainExchangeRates(history, now);
        if (retained.length !== history.length) await writeJsonAtomically(file, retained);
      }
      lastPrunedDay = today;
    }
    const current = await readHistory(EXCHANGE_ARCHIVE_PATH);
    const records = retainExchangeRates(current ?? [], now);
    const date = today.slice(2).replaceAll("-", "");
    const index = records.findIndex(record => record.date === date);
    if (rateInfo && (index < 0 || replaceToday)) {
      const { rate, revRate } = rateInfo;
      if (![rate, revRate].every(value => Number.isFinite(Number(value)) && Number(value) > 0)) {
        throw new Error("유효한 원·엔 환율을 확인하지 못했습니다.");
      }
      const daily = { date, rate, revRate };
      if (index < 0) records.push(daily);
      else records[index] = daily;
      records.sort((left, right) => left.date.localeCompare(right.date));
    }
    if (current === undefined || JSON.stringify(records) !== JSON.stringify(current)) {
      await writeJsonAtomically(EXCHANGE_ARCHIVE_PATH, records);
    }
    return records;
  });
  writes = task.catch(() => {});
  return task;
}

module.exports = { retainExchangeRates, updateExchangeArchive };
