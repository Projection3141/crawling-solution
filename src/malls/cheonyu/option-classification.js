const EXPLICIT_NO_OPTION_LABELS = Object.freeze(["옵션없음"]);
const MATCHED_DEFAULT_OPTION_STOCK = "MATCHED_DEFAULT_OPTION_STOCK";

function isExplicitNoOptionName(value) {
  return EXPLICIT_NO_OPTION_LABELS.includes(String(value ?? "").replace(/\s+/g, ""));
}

function isDefaultOptionCandidate(value) {
  const name = String(value ?? "").normalize("NFKC").trim();
  return !name || /^옵션\s*없음(?:\s*\(\s*(?:현\s*재고\s*)?\d[\d,]*\s*개\s*\))?(?:\s*-\s*품절)?$/u.test(name);
}

function parseObservedCheonyuStock(value) {
  const text = String(value ?? "").trim();
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(text)) return null;
  const stock = Number(text.replace(/,/g, ""));
  return Number.isSafeInteger(stock) ? stock : null;
}

/** A default purchase row can carry a server ID without representing a product variant. */
function classifyCheonyuOptionRows(rows, { hasOptionBadge = false, hasOptionControls = false } = {}) {
  const options = [];
  let defaults = 0;
  let unnamed = false;
  let invalid = !Array.isArray(rows);
  for (const row of Array.isArray(rows) ? rows : []) {
    const id = String(row?.optionId ?? "").trim();
    const name = String(row?.optionName ?? "").replace(/\s+/g, " ").trim();
    if (isExplicitNoOptionName(name)) {
      defaults++;
      continue;
    }
    if (!/^[0-9]+$/.test(id) || !/[1-9]/.test(id)) {
      invalid = true;
    } else if (!name) {
      unnamed = true;
    } else {
      options.push(row);
    }
  }
  if (defaults && options.length) return { kind: "unknown", options, reason: "MIXED_DEFAULT_AND_OPTION" };
  if (unnamed) return { kind: "unknown", options, reason: "UNNAMED_OPTION_ROW" };
  if (invalid) return { kind: "unknown", options, reason: "INVALID_OPTION_ROW" };
  if (defaults) return { kind: "single", options: [], reason: "EXPLICIT_NO_OPTION" };
  if (options.length) return { kind: "option", options, reason: "VALID_OPTION_ROWS" };
  if (hasOptionBadge || hasOptionControls) return { kind: "unknown", options: [], reason: "OPTION_SIGNALS_WITHOUT_ROWS" };
  return { kind: "single", options: [], reason: "NO_OPTION_SIGNALS" };
}

module.exports = { EXPLICIT_NO_OPTION_LABELS, MATCHED_DEFAULT_OPTION_STOCK, isExplicitNoOptionName,
  isDefaultOptionCandidate, parseObservedCheonyuStock, classifyCheonyuOptionRows };
