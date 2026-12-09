const cheerio = require("cheerio");
const { normalizeWhitespace, throwIfAborted } = require("../../utils/common");
const { isDefaultOptionCandidate } = require("./option-classification");
const { waitForCheonyuCooldown } = require("./request-limiter");

function parseCheonyuDetailOptionBarcodes(html, productId) {
  const $ = cheerio.load(html);
  const table = $("table.tb-pdinfo").not(".tb-pdinfo-sub").first();
  const rows = table.children("tr").add(table.children("tbody").children("tr"));
  const label = element => normalizeWhitespace($(element).text()).replace(/\s+/g, "");
  const productNumber = rows.children("th").filter((_, element) => label(element) === "상품번호");
  if (productNumber.length !== 1 || productNumber.next("td").text().trim() !== String(productId)) return [];

  const options = rows.children("th").filter((_, element) => label(element) === "옵션")
    .next("td").find("table.tb-pdinfo-sub").first();
  const optionRows = options.children("tr, tbody, thead");
  const dataRows = optionRows.filter("tr").add(optionRows.children("tr"));
  const columns = dataRows.toArray().map(row => $(row).children().toArray().map(label))
    .find(cells => cells.includes("옵션번호") && cells.includes("항목") && cells.includes("옵션바코드"));
  if (!columns) return [];
  const idColumn = columns.indexOf("옵션번호");
  const nameColumn = columns.indexOf("항목");
  const barcodeColumn = columns.indexOf("옵션바코드");

  const byId = new Map();
  for (const row of dataRows) {
    const cells = $(row).children("td");
    if (cells.length !== columns.length) continue;
    const optionId = cells.eq(idColumn).text().trim();
    const optionName = normalizeWhitespace(cells.eq(nameColumn).text());
    const barcode = cells.eq(barcodeColumn).text().trim();
    if (!/^\d+$/.test(optionId) || !/[1-9]/.test(optionId) || isDefaultOptionCandidate(optionName) || !/^\d{13}$/.test(barcode)) continue;
    if (!byId.has(optionId)) {
      byId.set(optionId, { optionId, optionName, barcode });
    } else {
      const existing = byId.get(optionId);
      if (existing?.optionName !== optionName || existing?.barcode !== barcode) byId.set(optionId, null);
    }
  }
  return [...byId.values()].filter(Boolean);
}

async function readCheonyuDetailOptionBarcodes(page, { productId, timeoutMs = 5000, signal } = {}) {
  throwIfAborted(signal);
  const trigger = page.locator('#productView [onclick*="pop_info"]:visible').first();
  if (!(await trigger.count())) return [];

  const popup = page.locator("#popContent:visible");
  try {
    await waitForCheonyuCooldown(signal);
    await trigger.click({ timeout: timeoutMs });
    await popup.locator("table.tb-pdinfo:visible").first().waitFor({ state: "visible", timeout: timeoutMs });
    throwIfAborted(signal);
    return parseCheonyuDetailOptionBarcodes(await popup.innerHTML({ timeout: timeoutMs }), productId);
  } catch (error) {
    throwIfAborted(signal);
    if (error.name === "TimeoutError") return [];
    throw error;
  }
}

module.exports = { parseCheonyuDetailOptionBarcodes, readCheonyuDetailOptionBarcodes };
