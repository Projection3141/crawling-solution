const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

test("장바구니 바코드는 천유 기존 상품의 옵션에만 반영된다", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "cheonyu-option-barcode-archive-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  process.env.PRODUCT_ARCHIVE_DIRECTORY = directory;
  const { ARCHIVE_PATH, COLLECTION_ARCHIVE_PATHS, updateCheonyuOptionBarcodes, updateProductArchive } = require("../src/utils/product-archive");
  const read = async () => JSON.parse(await fs.readFile(ARCHIVE_PATH, "utf8"));
  await fs.mkdir(path.dirname(ARCHIVE_PATH), { recursive: true });
  await fs.writeFile(ARCHIVE_PATH, JSON.stringify({
    cheonyu: [
      { id: "101", type: "OPTION", barcode: "8800000000101", originalPrice: 1000,
        updatedAt: "2026-09-08T05:15:00.000Z", options: [
          { id: "11", name: "赤", nameKo: "빨강", nameJa: "赤", barcode: null,
            stockQuantity: 3, additionalPrice: 200, status: "ON_SALE" },
        ] },
      { id: "102", type: "SINGLE", barcode: "8800000000102", options: [] },
    ],
    ccdome: [{ id: "999", type: "SINGLE", barcode: null, options: [] }],
  }));
  await updateProductArchive([]);
  const expected = await read();
  assert.equal(expected.cheonyu[0].sourceMall, "cheonyu", "normalize legacy product fields even on an empty update");
  const files = [ARCHIVE_PATH, ...Object.values(COLLECTION_ARCHIVE_PATHS)];
  const baselineTime = new Date("2001-01-01T00:00:00Z");
  for (const file of files) await fs.utimes(file, baselineTime, baselineTime);
  await updateProductArchive([], { source: "detail" });
  for (const file of files) assert.equal((await fs.stat(file)).mtimeMs, baselineTime.getTime());
  await fs.unlink(COLLECTION_ARCHIVE_PATHS.cheonyu);
  await updateProductArchive([], { source: "detail" });
  assert.deepEqual(JSON.parse(await fs.readFile(COLLECTION_ARCHIVE_PATHS.cheonyu, "utf8")), expected.cheonyu);
  assert.equal((await fs.stat(ARCHIVE_PATH)).mtimeMs, baselineTime.getTime());

  const updated = { productId: "101", optionId: "11", optionText: "다른 이름", barcode: "0012345678901" };
  const newRow = { productId: "101", optionId: "12", optionText: "  파란색  ", barcode: "8800000000012" };
  const staleSingle = { productId: "102", optionId: "13", optionText: "초록색", barcode: "8800000000013" };
  const [result, concurrentResult] = await Promise.all([
    updateCheonyuOptionBarcodes([
      updated, newRow,
      { ...newRow, productId: "999" },
      { ...newRow, productId: "999", optionId: "15" },
      { ...newRow, optionId: "0" },
      { ...newRow, optionId: "16", optionText: "" },
      { ...updated, barcode: "123" },
    ]),
    updateCheonyuOptionBarcodes([staleSingle]),
  ]);
  assert.deepEqual(result, {
    updatedOptionCount: 1, newOptionCount: 1, unchangedOptionCount: 0, skippedOptionCount: 3, missingProductCount: 1,
  });
  assert.equal(concurrentResult.newOptionCount, 1);

  expected.cheonyu[0].options[0].barcode = updated.barcode;
  const newOption = (row, nameKo) => ({
    id: row.optionId, sku: `CHEONYU-${row.productId}-${row.optionId}`, barcode: row.barcode,
    name: "", nameKo, nameJa: "", nameEn: "", additionalPrice: 0, stockQuantity: null, status: "",
  });
  expected.cheonyu[0].options.push(newOption(newRow, "파란색"));
  expected.cheonyu[1].type = "OPTION";
  expected.cheonyu[1].sku = "";
  expected.cheonyu[1].options.push(newOption(staleSingle, "초록색"));
  assert.deepEqual(await read(), expected);

  const originalFile = await fs.readFile(ARCHIVE_PATH, "utf8");
  const retried = await updateCheonyuOptionBarcodes([updated, newRow, staleSingle]);
  assert.equal(retried.unchangedOptionCount, 3);
  assert.equal(await fs.readFile(ARCHIVE_PATH, "utf8"), originalFile);
});
