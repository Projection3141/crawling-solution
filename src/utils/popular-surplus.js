const fs = require("node:fs/promises");
const path = require("node:path");
const { ARCHIVE_DIRECTORY } = require("./product-archive");
const { writeJsonAtomically } = require("./detail-checkpoint");

const POPULAR_SURPLUS_PATH = path.join(ARCHIVE_DIRECTORY, "popular-surplus.json");
let queue = Promise.resolve();
// Keep removed IDs out of the file while guarding against older in-flight writes in this process.
const removalTimes = new Map();

function locked(action) {
  const result = queue.then(action);
  queue = result.catch(() => {});
  return result;
}

function qualifiesPopularSurplus(rank, stockQuantity) {
  return Number.isSafeInteger(rank) && rank > 0 && Number.isSafeInteger(stockQuantity) &&
    stockQuantity >= (rank <= 1000 ? 200 : 100);
}

async function readEntries() {
  let text;
  try {
    text = await fs.readFile(POPULAR_SURPLUS_PATH, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return new Map();
    throw error;
  }
  const state = JSON.parse(text);
  if (state?.schemaVersion !== 1 || !state.entries || typeof state.entries !== "object" || Array.isArray(state.entries)) {
    throw new Error("인기상품 여유 재고 기록 형식이 올바르지 않습니다.");
  }
  const entries = Object.entries(state.entries);
  if (entries.some(([id, entry]) => !/^\d+$/.test(id) || !qualifiesPopularSurplus(1001, entry?.stockQuantity) ||
      !Number.isFinite(Date.parse(entry?.observedAt)))) {
    throw new Error("인기상품 여유 재고 기록이 손상되었습니다.");
  }
  return new Map(entries);
}

function readPopularSurplus() {
  return locked(readEntries);
}

function commitPopularSurplus({ checkedAt, observations = [], excluded = new Map() }) {
  return locked(async () => {
    const time = Date.parse(checkedAt);
    if (!Number.isFinite(time)) throw new Error("인기상품 재고 확인 날짜가 올바르지 않습니다.");
    const observedAt = new Date(time).toISOString();
    const entries = await readEntries();
    const removals = new Map();
    let changed = false;

    for (const [id, skipped] of excluded) {
      const current = entries.get(id);
      // Consume only the observation used by this execution. A newer result may already be available.
      if (!current || current.observedAt !== skipped.observedAt || current.stockQuantity !== skipped.stockQuantity) continue;
      if (Date.parse(current.observedAt) > time) continue;
      entries.delete(id);
      removals.set(id, time);
      changed = true;
    }

    for (const { productId, rank, stockQuantity } of observations) {
      const id = String(productId);
      if (!/^\d+$/.test(id) || !Number.isSafeInteger(rank) || rank < 1 ||
          (stockQuantity !== null && (!Number.isSafeInteger(stockQuantity) || stockQuantity < 0))) {
        throw new Error("인기상품 여유 재고를 저장할 순위·수량 정보가 올바르지 않습니다.");
      }
      const current = entries.get(id);
      if ((removalTimes.get(id) ?? -Infinity) > time || Date.parse(current?.observedAt) > time) continue;

      if (qualifiesPopularSurplus(rank, stockQuantity)) {
        entries.set(id, { stockQuantity, observedAt });
        removals.set(id, null);
        changed = true;
      } else {
        changed = entries.delete(id) || changed;
        removals.set(id, time);
      }
    }

    if (changed) {
      await writeJsonAtomically(POPULAR_SURPLUS_PATH, { schemaVersion: 1, entries: Object.fromEntries(entries) });
    }
    for (const [id, removedAt] of removals) {
      if (removedAt === null) removalTimes.delete(id);
      else removalTimes.set(id, removedAt);
    }
  });
}

module.exports = { POPULAR_SURPLUS_PATH, readPopularSurplus, commitPopularSurplus, qualifiesPopularSurplus };
