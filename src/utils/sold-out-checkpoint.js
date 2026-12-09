const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createArchiveLock } = require("./archive-lock");
const { writeJsonAtomically } = require("./detail-checkpoint");
const { throwIfAborted } = require("./common");

async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function withSoldOutCheckpoint(config, { signal }, collect) {
  // The public list and its page size determine which page numbers are reusable.
  const scope = createHash("sha256").update(JSON.stringify([config.baseUrl, config.listUrl, config.pageSize])).digest("hex");
  const directory = path.resolve(config.baseOutDir, ".sold-out-checkpoints", scope);
  const rangeFile = path.join(directory, "range.json");

  return createArchiveLock(directory)(async () => {
    const metadata = await readJson(rangeFile);
    const pages = new Map();
    let generation;
    if (metadata) {
      const { id, pageRange, version } = metadata;
      if (version !== 1 || typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id) ||
          pageRange?.pageStart !== 1 || !Number.isSafeInteger(pageRange.pageEnd) || pageRange.pageEnd < 1) {
        throw new Error("품절 확인 저장 기록의 페이지 범위가 올바르지 않습니다.");
      }
      if (pageRange.pageEnd > config.maxSafePages) {
        throw new Error(`저장된 마지막 페이지(${pageRange.pageEnd})가 안전 한도(${config.maxSafePages})를 초과했습니다.`);
      }
      const prefix = `page-${id}-`;
      const files = (await fs.readdir(directory)).filter(file => file.startsWith(prefix) && file.endsWith(".json"));
      for (const file of files) {
        throwIfAborted(signal);
        const pageNo = Number(file.slice(prefix.length, -5));
        const { products, archivedProducts } = await readJson(path.join(directory, file)) || {};
        if (!Number.isInteger(pageNo) || pageNo < 1 || pageNo > pageRange.pageEnd || !Array.isArray(products) ||
            !products.length || products.some(product => !product || typeof product.productId !== "string" || !/^\d+$/.test(product.productId) ||
              product.page !== pageNo || product.sourceMall !== config.mall || typeof product.isSoldOut !== "boolean" ||
              product.saleStatus !== (product.isSoldOut ? "SOLD_OUT" : null)) || !Array.isArray(archivedProducts)) {
          throw new Error(`품절 확인 ${pageNo}페이지의 저장 기록이 올바르지 않습니다.`);
        }
        const soldOutIds = new Set(products.filter(product => product.isSoldOut).map(product => product.productId));
        if (archivedProducts.some(product => !product || !soldOutIds.has(product.id) ||
            product.sourceMall !== config.mall || product.saleStatus !== "SOLD_OUT")) {
          throw new Error(`품절 확인 ${pageNo}페이지의 판매 상태 기록이 올바르지 않습니다.`);
        }
        pages.set(pageNo, { products, archivedProducts });
      }
      if (pages.size) generation = id;
    }

    const writtenFiles = new Set([...pages.keys()].map(pageNo => `page-${generation}-${pageNo}.json`));
    const resume = pages.size ? { pageRange: metadata.pageRange, pages } : null;
    const result = await collect({
      resume,
      async savePage(pageNo, pageRange, pageResult) {
        if (!generation) {
          generation = randomUUID();
          await writeJsonAtomically(rangeFile, { version: 1, id: generation, pageRange: {
            ...pageRange, collectedLastPage: null, collectedPageCount: 0,
          } });
        }
        const name = `page-${generation}-${pageNo}.json`;
        await writeJsonAtomically(path.join(directory, name), pageResult, 0);
        writtenFiles.add(name);
      },
    });

    // Remove the active pointer first so an interruption during cleanup cannot
    // resurrect pages from the completed scan.
    await fs.rm(rangeFile, { force: true });
    await Promise.allSettled([...writtenFiles].map(file => fs.rm(path.join(directory, file), { force: true })));
    return result;
  }, { signal });
}

module.exports = { withSoldOutCheckpoint };
