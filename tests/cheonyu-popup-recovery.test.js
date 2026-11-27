const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { getSafetyNumber, markSiteError } = require("../src/utils/site-safety");
const { throwIfAborted } = require("../src/utils/common");

// Reproduce the observed 70 missing products out of 144, without shop traffic.
async function runBatches({ kind = "inventory", neverLoads = false, cartFallback = false, failRecovery = null,
  selectionFailures = null, selectionFailureCode = "CHEONYU_BULK_SELECTION_NOT_STABLE" } = {}) {
  const filename = path.resolve(__dirname, "../src/malls/cheonyu/site.js");
  const source = fs.readFileSync(filename, "utf8");
  const implementation = source.slice(source.indexOf("function splitCheonyuProductBatches("), source.indexOf("function parsePopupHtml("));
  const targets = Array.from({ length: 144 }, (_, i) => ({ productId: String(10000 + i) }));
  const missingIds = new Set(targets.slice(0, 70).map(product => product.productId));
  const calls = [], diagnostics = [], waits = [], recoveries = [], resets = [];
  const context = { cart: new Set() };
  const makePage = name => ({ name, context: () => context, goto: async () => {}, waitForTimeout: async ms => waits.push(ms) });
  const oldPage = makePage("old"), newPage = makePage("new");
  const sandbox = {
    getSafetyNumber, markSiteError, throwIfAborted,
    CHEONYU_HIGH_POPUP_MISSING_RATIO: 0.1, CHEONYU_DEFERRED_RETRY_BATCH_SIZE: 20, CHEONYU_PAGE_HARD_COOLDOWN_MS: 30000,
    logCheonyuInfo() {}, logCheonyuWarn() {},
    describeDiagnosticPage: page => ({ page: page.name }),
    recordDiagnostic: (event, details) => diagnostics.push({ event, details: structuredClone(details) }),
    closeCheonyuOptionPopup: async () => {},
    resetCheonyuBulkListPage: async (page, _pageNo, _config, products) => resets.push({ page, ids: products.map(p => p.productId) }),
    clickBulkCartAndConfirm: async (page, _pageNo, _config, products, _signal, { submitToCart }) => {
      const ids = products.map(product => product.productId);
      calls.push({ page, ids, submitToCart });
      if (selectionFailures) {
        const failures = Object.fromEntries(Object.entries(selectionFailures)
          .map(([field, failedIds]) => [field, failedIds.filter(id => ids.includes(id))]));
        if (Object.values(failures).some(failedIds => failedIds.length > 0)) {
          throw markSiteError(new Error("fixture selection failed before popup"), {
            code: selectionFailureCode, retryable: true, details: failures,
          });
        }
      }
      const missing = selectionFailures ? [] : ids.filter(id => missingIds.has(id) && (page === oldPage || neverLoads));
      const loaded = ids.filter(id => !missing.includes(id));
      if (submitToCart) for (const id of loaded) {
        assert.equal(context.cart.has(id), false, "must not submit an already processed product again");
        context.cart.add(id);
      }
      return {
        loadedProductIds: loaded, missingPopupProductIds: missing,
        popupOptionRows: loaded.map(productId => ({ productId, optionId: "0", maxStock: 7 })),
        popupDirectProductIds: submitToCart ? [] : loaded,
        cartSubmittedProductIds: submitToCart ? loaded : [],
        cartFallbackProductIds: cartFallback && !submitToCart && loaded.includes("10070") ? ["10070"] : [],
        popupState: { visibleWrapperCount: loaded.length, optionRowCount: loaded.length },
        unavailableProductIds: [],
      };
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(`${source.match(/^const isProductIdOptionProbe = .*$/m)[0]}\n${implementation}`, sandbox, { filename });
  const result = await sandbox.addCheonyuProductBatchesToCart(oldPage, 1, {
    collectionMode: "general", collectionKind: kind,
  }, targets, undefined, { popupStockMode: true, recoverDeferredPage: async request => {
    recoveries.push(request);
    if (failRecovery) throw failRecovery;
    return newPage;
  } });
  return { result, calls, diagnostics, waits, recoveries, resets, context, oldPage, newPage, missingIds };
}

test("48.6% partial popup recovers only the 70 missing products in batches of 20 within the session", async () => {
  const f = await runBatches();
  assert.equal(f.recoveries.length, 1);
  assert.equal(f.recoveries[0].mode, "popup-overload");
  assert.equal(f.result.activePage, f.newPage);
  assert.equal(f.resets[0].page, f.newPage);
  assert.equal(f.resets[0].ids.length, 70);
  assert.deepEqual(f.calls.map(call => call.ids.length), [75, 69, 20, 20, 20, 10]);
  assert.ok(f.calls.slice(2).every(call => call.page === f.newPage && call.ids.every(id => f.missingIds.has(id))));
  assert.equal(new Set(f.result.popupOptionRows.map(row => row.productId)).size, 144);
  assert.equal(f.result.popupOptionRows.length, 144);
  assert.equal(f.result.excludedProductIds.length, 0);
  assert.equal(f.context.cart.size, 0);
  assert.equal(f.waits.filter(ms => ms === 30000).length, 1);
  const start = f.diagnostics.find(item => item.event === "popup-recovery-start").details;
  assert.equal((100 * start.missingRatio).toFixed(1), "48.6");
  assert.equal(start.targetProductCount, 144);
  assert.equal(start.missingProductIds.length, 70);
  assert.equal(f.diagnostics.at(-1).details.missingProductCount, 0);
});

test("partial popup retry retains previous cart results and never repeats completed submissions", async () => {
  const f = await runBatches({ kind: "shortTerm", cartFallback: true });
  assert.equal(f.recoveries[0].mode, "popup-overload");
  assert.deepEqual([...f.context.cart], ["10070"]);
  assert.equal(f.calls.filter(call => call.submitToCart).length, 1);
  assert.equal(f.result.cartSubmittedProductIds.length, 1);
  assert.equal(f.result.popupDirectProductIds.length, 144);
});

test("unresolved popup products stay unknown after bounded retries, rather than becoming zero stock", async () => {
  const f = await runBatches({ neverLoads: true });
  assert.equal(f.recoveries.length, 1);
  assert.equal(f.result.excludedProductIds.length, 70);
  assert.equal(f.result.popupOptionRows.length, 74);
  assert.equal(f.result.unavailableProductIds.length, 0);
  assert.equal(f.calls.length, 10, "initial two batches plus four chunks in each of two retry rounds");
  assert.ok(f.result.excludedProducts.every(item => item.reasonCode === "CHEONYU_POPUP_PARTIAL_DEFERRED_FAILED"));
});

test("session or access failure during popup recovery propagates without bypassing protection", async () => {
  const error = Object.assign(new Error("fixture session lost"), { code: "DATAIMPULSE_SESSION_LOST", retryable: false });
  await assert.rejects(runBatches({ failRecovery: error }), actual => actual === error);
});

test("legacy collection keeps its existing popup recovery policy", async () => {
  const f = await runBatches({ kind: "" });
  assert.equal(f.recoveries[0].mode, "popup-overload-next-proxy");
  assert.equal(f.result.popupOptionRows.length, 144);
});

test("selection recovery defers only identified disabled products and rechecks the healthy remainder", async () => {
  const disabledIds = Array.from({ length: 7 }, (_, i) => String(10000 + i));
  const f = await runBatches({ selectionFailures: {
    disabledProductIds: disabledIds, disabledCountInputIds: disabledIds,
    uncheckedProductIds: disabledIds, missingProductIds: [],
  } });
  assert.deepEqual(Array.from(f.result.excludedProductIds).sort(), disabledIds);
  assert.equal(f.result.popupOptionRows.length, 137);
  assert.deepEqual(f.calls.map(call => call.ids.length), [75, 68, 69]);
  assert.ok(f.calls.slice(1).every(call => call.ids.every(id => !disabledIds.includes(id))));
  assert.equal(f.resets.length, 1);
  assert.deepEqual(f.resets[0].ids, f.calls[1].ids);
  assert.ok(f.result.excludedProducts.every(item => item.reasonCode === "CHEONYU_BULK_SELECTION_NOT_STABLE"));
  assert.equal(f.context.cart.size, 0);
});

test("a missing product and a rejected quantity do not defer the successfully selected products", async () => {
  const f = await runBatches({ selectionFailures: {
    missingProductIds: ["10000"], quantityMismatchIds: ["10001"],
  } });
  assert.deepEqual(Array.from(f.result.excludedProductIds).sort(), ["10000", "10001"]);
  assert.equal(f.result.popupOptionRows.length, 142);
  assert.deepEqual(f.calls.map(call => call.ids.length), [75, 73, 69]);
  assert.equal(f.resets.length, 1);
  assert.deepEqual(f.resets[0].ids, f.calls[1].ids);
});

test("an ambiguous option popup defers only that product and retains all healthy stock rows", async () => {
  const f = await runBatches({ selectionFailureCode: "OPTION_CLASSIFICATION_AMBIGUOUS",
    selectionFailures: { excludedProductIds: ["10000"] } });
  assert.deepEqual(Array.from(f.result.excludedProductIds), ["10000"]);
  assert.equal(f.result.popupOptionRows.length, 143);
  assert.deepEqual(f.calls.map(call => call.ids.length), [75, 74, 69]);
  assert.equal(f.result.excludedProducts[0].reasonCode, "OPTION_CLASSIFICATION_AMBIGUOUS");
  assert.equal(f.context.cart.size, 0);
});
