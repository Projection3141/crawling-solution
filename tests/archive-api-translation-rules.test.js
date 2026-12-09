const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const root = require("node:fs").mkdtempSync(path.join(os.tmpdir(), "archive-api-translation-rules-"));
process.env.PRODUCT_ARCHIVE_DIRECTORY = path.join(root, "archive");
const { startArchiveApi } = require("../src/archive-api/server");
const { startDesktopWorker } = require("../src/archive-api/desktop-worker");
const { createTokenStore } = require("../src/archive-api/tokens");
const rules = require("../translate/rules");

after(async () => {
  assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
  assert.ok(path.basename(root).startsWith("archive-api-translation-rules-"));
  await fs.rm(root, { recursive: true, force: true });
});

test("번역 규칙의 조회·등록·삭제 권한과 응답 형식을 제공한다", async t => {
  const stateDirectory = path.join(root, "state");
  const server = await startArchiveApi({ publicPort: 0, adminPort: 0, stateDirectory });
  t.after(() => server.close());
  const tokenStore = createTokenStore(path.join(stateDirectory, "tokens"));
  const { token: read } = await tokenStore.issue({ name: "규칙 조회", scope: "read" });
  const { token: write } = await tokenStore.issue({ name: "규칙 변경", scope: "write" });
  const route = "/api/v1/translation-rules";
  const openAiProfileId = "openai_11111111-1111-4111-8111-111111111111";
  const ruleInput = { sourceText: "사과", targetLanguage: "ja", instruction: "林檎로 표기" };
  const count = { matched: 1, updated: 1, unchanged: 0, failed: 0, skipped: 0 };
  const request = async (method, token, { suffix = "", input, media = "application/json" } = {}) => {
    const response = await fetch(server.publicUrl + route + suffix, {
      method,
      headers: {
        ...(token && { authorization: `Bearer ${token}` }),
        ...(input !== undefined && { "content-type": media }),
      },
      body: input === undefined ? undefined : JSON.stringify(input),
    });
    return { status: response.status, headers: response.headers, body: await response.json() };
  };

  assert.equal((await request("GET")).status, 401);
  assert.deepEqual((await request("GET", read)).body, { data: [] });
  assert.equal((await request("GET", read, { suffix: "?limit=1" })).status, 400);
  assert.equal((await request("POST", read, { input: ruleInput })).status, 403);
  const invalid = await request("POST", write, { input: { ...ruleInput, "sensitive-extra-field": "secret" } });
  assert.equal(invalid.status, 400);
  assert.doesNotMatch(JSON.stringify(invalid.body), /sensitive-extra-field|secret/);
  assert.equal((await request("POST", write, { input: { ...ruleInput, targetLanguage: "ko" } })).status, 400);
  assert.equal((await request("POST", write, { input: { ...ruleInput, openAiProfileId: "sk-example" } })).status, 400);
  assert.equal((await request("POST", write, { input: ruleInput, media: "text/plain" })).status, 415);
  const offline = await request("POST", write, { input: ruleInput });
  assert.equal(offline.status, 503);
  assert.equal(offline.body.error.code, "APP_WORKER_DISCONNECTED");

  const additions = [];
  const worker = await startDesktopWorker({
    stateDirectory, adminPort: Number(new URL(server.adminUrl).port),
    collectProduct: () => assert.fail("번역 규칙은 상품 재수집을 호출하지 않아야 합니다."),
    addTranslationRule: async (input, { signal }) => {
      assert.equal(signal.aborted, false);
      additions.push(input);
      const current = await rules.listTranslationRules();
      const existing = current.find(rule => rule.targetLanguage === input.targetLanguage);
      if (existing?.sourceText === input.sourceText && existing.instruction === input.instruction) {
        return { rule: existing, reapplied: true, retranslation: count };
      }
      const rule = await rules.addTranslationRule(rules.createTranslationRule(input));
      return { rule, reapplied: false, retranslation: count };
    },
  });
  let workerRunning = true;
  t.after(async () => { if (workerRunning) await worker.close(); });

  const created = await request("POST", write, { input: { ...ruleInput, sourceText: " 사과 ", openAiProfileId } });
  assert.equal(created.status, 201);
  const rule = created.body.data;
  assert.deepEqual(rule, { ...ruleInput, id: rule.id, createdAt: rule.createdAt });
  assert.equal(created.headers.get("location"), `${route}/${rule.id}`);
  assert.deepEqual(created.body.retranslation, count);
  assert.equal(created.body.reapplied, false);
  assert.deepEqual(additions, [{ ...ruleInput, openAiProfileId }]);

  const repeated = await request("POST", write, { input: ruleInput });
  assert.equal(repeated.status, 200);
  assert.deepEqual(repeated.body, { data: rule, retranslation: count, reapplied: true });
  const newer = await request("POST", write, { input: { ...ruleInput, instruction: "リンゴ로 표기" } });
  assert.equal(newer.status, 201);
  assert.deepEqual((await request("GET", read)).body, { data: [newer.body.data, rule] });

  const suffix = `/${rule.id}`;
  assert.equal((await request("DELETE", read, { suffix })).status, 403);
  assert.equal((await request("DELETE", write, { suffix, input: {} })).status, 400);
  assert.equal((await request("DELETE", write, { suffix: "/invalid-id" })).status, 400);
  const method = await request("PUT", write, { input: ruleInput });
  assert.equal(method.status, 405);
  assert.equal(method.headers.get("allow"), "GET, POST");

  await worker.close();
  workerRunning = false;
  assert.deepEqual((await request("GET", read)).body, { data: [newer.body.data, rule] });
  const deleted = await request("DELETE", write, { suffix });
  assert.equal(deleted.status, 200);
  assert.deepEqual(deleted.body, { data: { id: rule.id } });
  assert.equal((await request("DELETE", write, { suffix })).status, 404);
  assert.deepEqual((await request("GET", read)).body, { data: [newer.body.data] });
  assert.equal(additions.length, 3);
});
