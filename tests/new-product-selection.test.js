const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { parseNewProductIds } = require("../src/utils/new-product-selection");
const { resolveRunConfig, toSafeConfig } = require("../src/config");

test("explicit product selection accepts up to fifty entries and preserves the first occurrence order", () => {
  assert.deepEqual(parseNewProductIds("97382, 93213,97382"), ["97382", "93213"]);
  const ids = Array.from({ length: 50 }, (_, index) => String(93200 + index));
  assert.deepEqual(parseNewProductIds(ids.join(", ")), ids);
  assert.throws(() => parseNewProductIds([...ids, "97382"]), /50/);
  assert.throws(() => parseNewProductIds(Array(51).fill("93213")), /50/);
});

test("invalid or empty product selection is rejected before starting a collection", () => {
  for (const input of [undefined, "", [], "93213,", "93213,,97382", "-1", "0", "001", "93213abc", "93213 97382", "1.2", "1e3"]) {
    assert.throws(() => parseNewProductIds(input));
  }
});

test("new-product scope and IDs survive safe config serialization and default to the two-month scope", () => {
  const base = { mall: "cheonyu", collectionKind: "newProducts", cheonyuProxyServer: "http://gw.dataimpulse.com:823",
    cheonyuProxyUsername: "fixture", cheonyuProxyPassword: "fixture" };
  const defaultConfig = resolveRunConfig(base, {}, process.cwd());
  assert.equal(defaultConfig.newProductScope, "recentMonths");
  assert.deepEqual(defaultConfig.newProductIds, []);
  const selected = resolveRunConfig({ ...base, newProductScope: "productIds", newProductIds: "97382,93213" }, {}, process.cwd());
  assert.equal(selected.collectionMode, "detail");
  assert.equal(selected.anonymousCollection, true);
  assert.equal(toSafeConfig(selected).newProductScope, "productIds");
  assert.deepEqual(toSafeConfig(selected).newProductIds, ["97382", "93213"]);
  assert.throws(() => resolveRunConfig({ ...base, newProductScope: "productIds", newProductIds: "" }, {}, process.cwd()), /상품번호/);
  assert.throws(() => resolveRunConfig({ ...base, newProductScope: "unknown" }, {}, process.cwd()), /수집 범위/);
  const inventory = resolveRunConfig({ ...base, collectionKind: "inventory", accountId: "member", accountPw: "fixture",
    newProductScope: "productIds", newProductIds: "bad" }, {}, process.cwd());
  assert.equal(inventory.newProductScope, "");
  assert.deepEqual(inventory.newProductIds, []);
});

test("Electron input filtering preserves explicit product selection for execution and repeat runs", () => {
  const source = fs.readFileSync(path.join(__dirname, "../electron/main.js"), "utf8");
  const start = source.indexOf("function normalizeRunInput(");
  const implementation = source.slice(start, source.indexOf("\n}\n", start) + 2);
  const input = { collectionKind: "newProducts", newProductScope: "productIds", newProductIds: ["97382", "93213"],
    localCredentialId: "registered", unexpected: "discard" };
  const filtered = vm.runInNewContext(`${implementation}\nnormalizeRunInput(input)`, { input });
  assert.equal(filtered.newProductScope, "productIds");
  assert.deepEqual(filtered.newProductIds, input.newProductIds);
  assert.equal(filtered.localCredentialId, "registered");
  assert.equal(filtered.unexpected, undefined);
});
