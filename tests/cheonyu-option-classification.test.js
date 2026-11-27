const { test } = require("node:test");
const assert = require("node:assert/strict");
const { classifyCheonyuOptionRows, isExplicitNoOptionName } = require("../src/malls/cheonyu/option-classification");
const { parseDetailHtml } = require("../src/malls/cheonyu/detail");

const product = { productId: "93264", productUrl: "https://www.cheonyu.com/product/view.html?qIDX=93264" };
const config = { mall: "cheonyu", category: "ALL", baseUrl: "https://www.cheonyu.com" };
function parse(content, extra = {}) {
  return parseDetailHtml(`<div id="productView"><div class="info_wrap"><div class="pdt_name"><span>상품</span></div></div>
    <div class="pdt-top-info"><span class="info-number">93264</span><span class="info-number">8801234567890</span></div>
    ${content}</div>`, { ...product, ...extra }, config);
}
function row(name, { id = "117600", disabled = false, extra = "" } = {}) {
  return `<tr><td><input id="optionCHK" value="${id}" ${disabled ? "disabled" : ""}></td>
    <td class="option_txt">${name}</td>${extra}</tr>`;
}
function table(rows) { return `<div class="option_wrap"><table id="opSelectedList">${rows}</table></div>`; }

test("explicit no-option labels require a complete match after whitespace normalization", () => {
  for (const value of ["옵션없음", "옵션 없음", " 옵션\n 없음\t "]) assert.equal(isExplicitNoOptionName(value), true);
  for (const value of ["", null, "옵션없음 상품", "상품 옵션없음", "옵션없음(67개)", "옵션 없음 1개"])
    assert.equal(isExplicitNoOptionName(value), false);
  assert.deepEqual(classifyCheonyuOptionRows([{ optionId: "117600", optionName: "옵션 없음" }],
    { hasOptionBadge: true, hasOptionControls: true }), { kind: "single", options: [], reason: "EXPLICIT_NO_OPTION" });
});

test("one real option remains an option, with its server ID and metadata preserved", () => {
  const actual = { optionId: "00117600", optionName: "블루", disabled: true, stockQuantity: 0 };
  const result = classifyCheonyuOptionRows([actual]);
  assert.equal(result.kind, "option");
  assert.equal(result.reason, "VALID_OPTION_ROWS");
  assert.deepEqual(result.options, [actual]);
  assert.equal(result.options[0], actual);
  const productNamedLikeMarker = classifyCheonyuOptionRows([{ optionId: "77", optionName: "옵션없음 노트" }]);
  assert.equal(productNamedLikeMarker.kind, "option");
});

test("contradictory, unnamed and invalid option rows remain unknown", () => {
  const actual = { optionId: "117600", optionName: "블루" };
  const mixed = classifyCheonyuOptionRows([actual, { optionId: "117601", optionName: "옵션없음" }]);
  assert.equal(mixed.kind, "unknown");
  assert.equal(mixed.reason, "MIXED_DEFAULT_AND_OPTION");
  assert.deepEqual(mixed.options, [actual]);
  const unnamed = classifyCheonyuOptionRows([{ optionId: "117600", optionName: "" }]);
  assert.equal(unnamed.kind, "unknown");
  assert.equal(unnamed.reason, "UNNAMED_OPTION_ROW");
  assert.equal(classifyCheonyuOptionRows([{ optionId: "", optionName: "블루" }]).kind, "unknown");
  assert.equal(classifyCheonyuOptionRows([{ optionId: "0", optionName: "블루" }]).kind, "unknown");
});

test("missing rows distinguish absent option signals from unconfirmed options", () => {
  assert.equal(classifyCheonyuOptionRows([]).kind, "single");
  assert.equal(classifyCheonyuOptionRows([], { hasOptionBadge: true }).kind, "unknown");
  assert.equal(classifyCheonyuOptionRows([], { hasOptionControls: true }).kind, "unknown");
});

test("detail default rows are single despite a server ID and a stale list option badge", () => {
  const result = parse(table(row("옵션 없음", { disabled: true })), { hasOptionHint: true });
  assert.equal(result.detailOptionKind, "single");
  assert.equal(result.detailOptionReason, "EXPLICIT_NO_OPTION");
  assert.deepEqual(JSON.parse(result.detailOptions), []);
});

test("detail recognizes a standalone default marker outside option_txt without substring guesses", () => {
  for (const content of [
    table('<tr><td><input id="optionCHK" value="117600"></td><td>옵션 없음</td><td>재고 67개</td></tr>'),
    '<div class="option_wrap"><label><input id="optionCHK" value="117600"> 옵션 없음 </label></div>',
    table('<tr><td><input id="optionCHK" value="0"></td><td><span>옵션없음</span></td></tr>'),
  ]) {
    assert.equal(parse(content).detailOptionKind, "single");
    assert.deepEqual(JSON.parse(parse(content).detailOptions), []);
  }
  const ambiguous = parse(table('<tr><td><input id="optionCHK" value="117600"></td><td>옵션없음 노트 상품명</td></tr>'));
  assert.equal(ambiguous.detailOptionKind, "unknown");
});

test("detail preserves a single disabled real option instead of treating it as no option or sold out", () => {
  const result = parse(table(row("블루", { id: "00117600", disabled: true })));
  assert.equal(result.detailOptionKind, "option");
  assert.deepEqual(JSON.parse(result.detailOptions), [{ optionIndex: 0, optionId: "00117600", optionName: "블루",
    disabled: true, checked: false }]);
});

test("detail without option markup is single, while an empty table, badge or unnamed row is unknown", () => {
  assert.equal(parse("").detailOptionKind, "single");
  assert.equal(parse("", { hasOptionHint: true }).detailOptionKind, "unknown");
  assert.equal(parse(table("")).detailOptionKind, "unknown");
  const unnamed = parse(table(row("")));
  assert.equal(unnamed.detailOptionKind, "unknown");
  assert.equal(unnamed.detailOptionReason, "UNNAMED_OPTION_ROW");
  assert.deepEqual(JSON.parse(unnamed.detailOptions), []);
  const mixed = parse(table(row("옵션없음") + row("블루", { id: "117601" })));
  assert.equal(mixed.detailOptionKind, "unknown");
  assert.deepEqual(JSON.parse(mixed.detailOptions).map(option => option.optionId), ["117601"]);
});

test("additional-product controls cannot become product variants", () => {
  const additional = `<div class="option_wrap"><table id="opSelectedListAdd"><tr><td><input id="optionCHKAdd" value="99999"></td>
    <td class="option_txt">추가 상품</td></tr></table></div>`;
  const noOptions = parse(additional);
  assert.equal(noOptions.detailOptionKind, "single");
  assert.deepEqual(JSON.parse(noOptions.detailOptions), []);
  const actual = parse(table(row("블루")) + additional);
  assert.equal(actual.detailOptionKind, "option");
  assert.deepEqual(JSON.parse(actual.detailOptions).map(option => option.optionId), ["117600"]);
});
