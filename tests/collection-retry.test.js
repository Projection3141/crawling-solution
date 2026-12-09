const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createHash } = require("node:crypto");
const { test } = require("node:test");
const { getRetryAccounts, createRetryConfig, runWithAccountRetry } = require("../electron/collection-retry");

const account = id => ({ accountId: id, accountPw: `password-${id}`, accountName: `계정 ${id}`, localCredentialId: id });
const config = { ...account("a"), mall: "cheonyu", collectionKind: "inventory", inventoryBest: "popular",
    inventoryProductOffset: 500, inventoryProductLimit: 500, pageStart: 1, pageEnd: 0, blockImages: true };

test("retry accounts keep registered credentials without adding environment accounts, deduplicated by login ID", () => {
    const accounts = getRetryAccounts(config, [account("a"), account("b"),
        { ...account("b"), localCredentialId: "duplicate", pageStart: 99 },
        { ...account("c"), mall: "ccdome" }, { accountId: "no-password" }, null],
    { ACCOUNT_ID: "env-member", ACCOUNT_PW: "env-secret" });
    assert.deepEqual(accounts.map(value => value.accountId), ["a", "b"]);
    assert.equal(accounts[0].localCredentialId, "a", "the selected registration is retained in the snapshot");
    assert.equal(accounts[1].localCredentialId, "b");
    assert.equal(Object.hasOwn(accounts[1], "pageStart"), false);
    assert.deepEqual(getRetryAccounts(config, "bad-input", {}).map(value => value.accountId), ["a"]);
    assert.deepEqual(getRetryAccounts({ mall: "cheonyu" }, [],
        { ACCOUNT_ID: "env-member", ACCOUNT_PW: "env-secret" }), [], "environment credentials never become retry candidates");
});

test("retry and barcode candidates respect both account classification and the requested site", () => {
    for (const mall of ["cheonyu", "ccdome"]) {
        const otherMall = mall === "cheonyu" ? "ccdome" : "cheonyu";
        const candidates = [
            { ...account("wrong"), mall, accountMall: otherMall },
            { ...account("unknown"), accountMall: "unknown" },
            { ...account("other-request"), mall: otherMall, accountMall: "" },
            { ...account("matching"), mall, accountMall: mall },
            account("existing"), { ...account("common"), accountMall: "" },
        ];
        const primary = { ...account("selected"), accountMall: mall, mall };
        const result = getRetryAccounts(primary, candidates);
        assert.deepEqual(result.map(a => [a.accountId, a.accountMall]),
            [["selected", mall], ["matching", mall], ["existing", ""], ["common", ""]]);
        assert.deepEqual(getRetryAccounts({ ...primary, accountMall: otherMall }, candidates), result.slice(1));
    }
});

test("option barcode IPC passes only Cheonyu and shared registrations to the worker", async () => {
    const mainSource = fs.readFileSync(path.join(__dirname, "../electron/main.js"), "utf8");
    const context = vm.createContext({
        activeOptionBarcodeCollection: null, getRetryAccounts, AbortController,
        resolveRunConfig: input => ({ ...input, proxy: {} }),
        resolveProxyProfileInput: () => ({}), selectedOutputRoot: "", getDefaultOutputRoot: () => "",
        process: { env: {} }, createProxySlotLockKey: () => "proxy", createAccountLockKey: (_, id) => id,
        assertCollectionAvailable() {}, cartAccountLocks: new Map(), collectionAccountLocks: new Map(),
        findActiveRunByAccountKey: () => null, createSanitizer: () => value => value, maybeQuitAfterWork() {},
        runCheonyuOptionBarcodeCollection: async config => Array.from(config.accounts, a => a.accountId),
    });
    vm.runInContext(mainSource.match(/^async function runOptionBarcodeCollection\([^]*?^\}/m)[0], context);
    const wrong = { ...account("other"), accountMall: "ccdome" };
    await assert.rejects(context.runOptionBarcodeCollection({ accounts: [wrong] }), /천유 계정/);
    const ids = await context.runOptionBarcodeCollection({ proxyProfileId: "proxy", accounts: [
        wrong, { ...account("cheonyu"), accountMall: "cheonyu" }, account("existing"),
        { ...account("other-backup"), accountMall: "ccdome" },
    ] });
    assert.deepEqual(ids, ["cheonyu", "existing"]);
});

test("terminal errors never switch to a replacement account on either mall", async () => {
    for (const error of [
        Object.assign(new Error("HTTP 403"), { code: "SITE_ACCESS_BLOCKED", statusCode: 403 }),
        Object.assign(new Error("HTTP 429"), { statusCode: 429 }),
        Object.assign(new Error("login required"), { code: "CHEONYU_LOGIN_REQUIRED" }),
        Object.assign(new Error("login failed"), { code: "SITE_LOGIN_FAILED" }),
        Object.assign(new Error("HTTP 401"), { statusCode: 401 }),
        Object.assign(new Error("HTTP 407"), { statusCode: 407 }),
        new Error("net::ERR_TUNNEL_CONNECTION_FAILED"),
        Object.assign(new Error("cleanup incomplete"), { code: "CART_CLEANUP_INCOMPLETE" }),
        Object.assign(new Error("login timed out", { cause: { code: "SITE_LOGIN_FAILED" } }), { code: "SITE_LOGIN_TIMEOUT" }),
    ]) {
        for (const mall of ["cheonyu", "ccdome"]) {
            let releases = 0;
            const failures = [];
            await assert.rejects(runWithAccountRetry({ config: { ...config, mall }, accounts: [account("a"), account("b")],
                runAttempt: async () => { throw error; },
                acquire: () => assert.fail("must not switch accounts"), release: () => releases++,
                onFailure: attempt => failures.push(attempt),
            }), cause => cause === error);
            assert.equal(failures.length, 1);
            assert.equal(failures[0].config.accountName, "계정 a");
            assert.equal(failures[0].error, error);
            assert.equal(releases, 1);
        }
    }
});

test("an unanswered login or temporary collection error hands off its unchanged range", async () => {
    for (const error of [
        Object.assign(new Error("login exceeded 60 seconds"), { code: "SITE_LOGIN_TIMEOUT" }),
        new Error("popup missing"),
    ]) {
        const calls = [];
        let held = "a";
        const result = await runWithAccountRetry({ config, accounts: [account("a"), account("b")],
            runAttempt: async (next, attempt) => {
                calls.push([next.accountId, attempt, next.inventoryProductOffset, next.inventoryProductLimit]);
                if (attempt === 1) throw error;
                return "saved";
            },
            acquire: next => { assert.equal(held, ""); held = next.accountId; return createRetryConfig(config, next); },
            release: () => { held = ""; }, wait: async () => {},
        });
        assert.equal(result, "saved");
        assert.deepEqual(calls, [["a", 1, 500, 500], ["b", 2, 500, 500]]);
        assert.equal(held, "");
    }
});

test("all modes preserve their scope and settings across account replacement", () => {
    for (const mode of [
        { mall: "cheonyu", collectionMode: "general" }, { mall: "ccdome", collectionMode: "detail" },
        ...["initial", "longTerm", "shortTerm", "newProducts", "changes", "inventory"].map(collectionKind => ({ collectionKind })),
    ]) {
        const original = { ...config, ...mode, category: "17", pageStart: 3, pageEnd: 7, pageOrder: "reverse",
            detailTargetMode: "pending", changeType: "restock90", anonymousCollection: mode.collectionKind === "newProducts" };
        const next = createRetryConfig(original, account("b"));
        for (const key of ["mall", "collectionKind", "collectionMode", "category", "pageStart", "pageEnd", "pageOrder",
            "inventoryProductOffset", "inventoryProductLimit", "blockImages", "detailTargetMode", "changeType", "anonymousCollection"]) {
            assert.equal(next[key], original[key], key);
        }
        assert.equal(next.accountId, "b");
        assert.equal(original.accountId, "a");
    }
});

test("DataImpulse and static proxies retain their settings across account replacement", () => {
    for (const server of ["http://gw.dataimpulse.com:823", "http://gate.decodo.com:7000", "http://proxy.test:8000"]) {
        const original = { ...config, proxy: { server, username: "fixture", password: "fixture-secret" } };
        const first = createRetryConfig(original, account("b"));
        const second = createRetryConfig(first, account("c"));
        if (server.includes("decodo")) assert.notEqual(first.proxy.username, second.proxy.username);
        else assert.deepEqual(second.proxy, original.proxy);
        assert.equal(original.proxy.server, server);
    }
});

test("idle accounts are preferred over busy accounts", async () => {
    const attempts = [];
    await runWithAccountRetry({ config, accounts: [account("a"), account("b"), account("c")],
        runAttempt: async next => { attempts.push(next.accountId); if (next.accountId === "a") throw new Error("offline"); },
        acquire: next => next.accountId === "b" ? null : createRetryConfig(config, next),
        release() {}, wait: async () => {},
    });
    assert.deepEqual(attempts, ["a", "c"]);
});

test("waits for a busy account to finish without retrying the failed account", async () => {
    let busy = true;
    let notices = 0;
    let polls = 0;
    const attempts = [];
    await runWithAccountRetry({ config, accounts: [account("a"), account("b")],
        runAttempt: async next => { attempts.push(next.accountId); if (next.accountId === "a") throw new Error("failed"); },
        acquire: next => busy ? null : createRetryConfig(config, next), release() {},
        onWaiting: () => notices++, wait: async ms => { if (ms === 1000 && ++polls === 2) busy = false; },
    });
    assert.deepEqual(attempts, ["a", "b"]);
    assert.equal(notices, 1);
    assert.equal(polls, 2);
});

test("exhaustion stops after one attempt per account and retains the last cause", async () => {
    const attempts = [];
    const failure = new Error("last failure");
    await assert.rejects(runWithAccountRetry({ config, accounts: [account("a"), account("b")],
        runAttempt: async next => { attempts.push(next.accountId); throw failure; },
        acquire: next => createRetryConfig(config, next), release() {}, wait: async () => {},
    }), error => error.code === "ACCOUNT_RETRY_EXHAUSTED" && error.cause === failure);
    assert.deepEqual(attempts, ["a", "b"]);
});

test("cancellation during collection, account wait or retry delay releases leases without restarting", async () => {
    for (const phase of ["collection", "waiting", "delay"]) {
        const controller = new AbortController();
        let calls = 0;
        let held = "a";
        await assert.rejects(runWithAccountRetry({ config, accounts: [account("a"), account("b")], signal: controller.signal,
            runAttempt: async () => { calls++; if (phase === "collection") controller.abort(); throw new Error("failed"); },
            acquire: next => { if (phase === "waiting") return null; held = next.accountId; return createRetryConfig(config, next); },
            release: () => { held = ""; }, wait: async () => { controller.abort(); controller.signal.throwIfAborted(); },
        }));
        assert.equal(calls, 1);
        assert.equal(held, "");
    }
});

test("main account leases are atomic across concurrent collections and cart tasks", () => {
    const mainSource = fs.readFileSync(path.join(__dirname, "../electron/main.js"), "utf8");
    const runs = [{ id: "one" }, { id: "two" }];
    const context = vm.createContext({ createHash, createRetryConfig,
        activeRuns: new Map(runs.map(run => [run.id, run])), collectionAccountLocks: new Map(), cartAccountLocks: new Map(),
        activeCartUpload: null, activeOptionBarcodeCollection: null });
    for (const name of ["createAccountLockKey", "lockCollectionAccount", "findActiveRunByAccountKey",
        "createProxySlotLockKey", "findActiveRunByProxySlotKey", "releaseCollectionLease", "acquireCollectionRetry"]) {
        vm.runInContext(mainSource.match(new RegExp(`^function ${name}\\([^]*?^\\}`, "m"))[0], context);
    }
    const candidate = account("spare");
    assert.ok(context.acquireCollectionRetry(runs[0], config, candidate));
    assert.equal(context.acquireCollectionRetry(runs[1], config, candidate), null);
    context.releaseCollectionLease(runs[0]);
    assert.ok(context.acquireCollectionRetry(runs[1], config, candidate));
    context.releaseCollectionLease(runs[0]);
    assert.equal(context.collectionAccountLocks.size, 1, "late release must not remove a new owner's lease");
    context.releaseCollectionLease(runs[1]);
    const key = context.createAccountLockKey("cheonyu", "spare", "spare");
    context.cartAccountLocks.set(key, {});
    assert.equal(context.acquireCollectionRetry(runs[0], config, candidate), null);
    assert.equal(context.collectionAccountLocks.size, 0);
    context.cartAccountLocks.delete(key);
    context.activeOptionBarcodeCollection = { accountKeys: new Set([key]), proxySlotKey: "cheonyu:direct" };
    assert.equal(context.acquireCollectionRetry(runs[0], config, candidate), null, "option barcode collection reserves its fallback accounts");
    assert.equal(context.acquireCollectionRetry(runs[0], config, account("other")), null, "option barcode collection reserves its proxy");
    assert.equal(context.collectionAccountLocks.size, 0);
});

test("renderer attaches all same-mall accounts without changing each assigned range", () => {
    const appSource = fs.readFileSync(path.join(__dirname, "../public/app.js"), "utf8");
    const context = vm.createContext({ state: { accounts: [
        { id: "a", loginId: "a", password: "secret-a", name: "A" },
        { id: "b", loginId: "b", password: "secret-b", name: "B", mall: "cheonyu" },
        { id: "c", loginId: "c", password: "secret-c", mall: "ccdome" },
    ] } });
    for (const name of ["getAccountsForMall", "withCollectionRetryAccounts"]) {
        vm.runInContext(appSource.match(new RegExp(`^function ${name}\\([^]*?^\\}`, "m"))[0], context);
    }
    const payload = context.withCollectionRetryAccounts(config);
    assert.deepEqual(Array.from(payload.retryAccounts, item => item.accountId), ["a", "b"]);
    assert.equal(payload.inventoryProductOffset, 500);
    assert.equal(payload.inventoryProductLimit, 500);
});
