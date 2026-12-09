const assert = require("node:assert/strict");
const { test } = require("node:test");
const { serveDocs } = require("../src/archive-api/docs");
const { schemas, requestSchemas } = require("../src/archive-api/validation");
const { PRODUCT_FIELDS } = require("../src/utils/product-schema");
const http = require("node:http");

function requestAsset(path, method = "GET") {
  const response = {
    writeHead(status, headers) { this.status = status; this.headers = headers; },
    end(body) { this.body = body.toString("utf8"); },
  };
  return serveDocs({ method }, response, path) ? response : null;
}

test("첫 방문 쿠키를 확인하는 터널에서도 명세와 테스트 요청을 읽을 수 있다", async (t) => {
  process.env.PLAYWRIGHT_BROWSERS_PATH ||= "0";
  const { chromium } = require("rebrowser-playwright");
  const calls = [];
  const server = http.createServer(async (request, response) => {
    if (request.url === "/docs") response.setHeader("Set-Cookie", "visited=1; HttpOnly; Path=/; SameSite=Lax");
    if (request.url !== "/docs" && !request.headers.cookie?.includes("visited=1")) {
      response.writeHead(200, { "Content-Type": "text/html" });
      return response.end("<p>Visit site</p>");
    }
    if (serveDocs(request, response, request.url)) return;
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    calls.push({ path: request.url, method: request.method, body: Buffer.concat(chunks).toString("utf8") });
    if (request.url === "/api/v1/cheonyu/products/collect-stock") {
      response.writeHead(200, { "Content-Type": "application/json" });
      return response.end(JSON.stringify({ data: { id: "95371", sourceMall: "cheonyu", stockQuantity: 4 } }));
    }
    response.writeHead(401, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ error: { code: "UNAUTHENTICATED", message: "discard-raw-error" } }));
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:" + server.address().port + "/docs");
  await page.locator("#getProduct").waitFor({ timeout: 5000 });
  assert.equal(await page.locator("#operations button").count(), 16);
  await page.locator("#token").fill("invalid-fixture-token");
  await page.locator("#send").click();
  await page.getByText("HTTP 401", { exact: true }).waitFor({ timeout: 5000 });
  assert.match(await page.locator("#output").innerText(), /UNAUTHENTICATED/);
  const account = { id: "case-Sensitive-999", password: "test-password-321" };
  const proxy = { server: "http://private-fixture.invalid:5000", username: "test-proxy-user", password: "test-proxy-password" };
  for (const [operation, route, site, withProxy] of [
    ["collectStock", "collect-stock", "cheonyu", true],
    ["collectInfo", "collect-info", "ccdome", false],
    ["collectStock", "collect-stock", "ccdome", true],
  ]) {
    await page.locator("#" + operation).click();
    await page.locator("#site").selectOption(site);
    await page.locator("#collect-id").fill("95371");
    const withAccount = site === "ccdome";
    assert.equal(await page.locator("#collect-account").isVisible(), withAccount);
    assert.equal(await page.locator("#collect-account").isEnabled(), withAccount);
    if (withAccount) {
      await page.locator("#collect-account").fill(account.id);
      await page.locator("#collect-password").fill(account.password);
      await page.locator("#use-proxy").setChecked(withProxy);
    }
    if (withProxy) {
      await page.locator("#proxy-server").fill(proxy.server);
      await page.locator("#proxy-user").fill(proxy.username);
      await page.locator("#proxy-password").fill(proxy.password);
    }
    const curl = await page.locator("#curl").textContent();
    assert.equal(curl.includes('"account"'), withAccount);
    for (const value of [...Object.values(account), ...Object.values(proxy)]) assert.equal(curl.includes(value), false);
    await page.locator("#send").click();
    await page.getByText(withAccount ? "HTTP 401" : "HTTP 200", { exact: true }).waitFor({ timeout: 5000 });
    assert.equal(calls.at(-1).path, "/api/v1/" + site + "/products/" + route);
    assert.equal(calls.at(-1).method, "POST");
    assert.deepEqual(JSON.parse(calls.at(-1).body), { id: "95371", ...(withAccount && { account }), ...(withProxy && { proxy }) });
    const output = await page.locator("#output").textContent();
    if (withAccount) assert.doesNotMatch(output, /discard-raw-error/);
    else assert.deepEqual(JSON.parse(output), { data: { id: "95371", sourceMall: "cheonyu", stockQuantity: 4 } });
    assert.equal(await page.locator("[data-secret]").evaluateAll(inputs => inputs.every(input => !input.value)), true);
  }
  await page.locator("#collect-password").fill(account.password);
  await page.locator("#getProduct").click();
  assert.equal(await page.locator("#collect-password").inputValue(), "");

  await page.locator("#listTranslationRules").click();
  await page.locator("#send").click();
  await page.getByText("HTTP 401", { exact: true }).waitFor({ timeout: 5000 });
  assert.deepEqual(calls.at(-1), { path: "/api/v1/translation-rules", method: "GET", body: "" });
  await page.locator("#addTranslationRule").click();
  const ruleBody = page.locator("#body");
  assert.equal(await ruleBody.isVisible(), true);
  assert.equal(await ruleBody.getAttribute("placeholder"), await ruleBody.inputValue());
  await page.locator("#send").click();
  await page.getByText("HTTP 401", { exact: true }).waitFor({ timeout: 5000 });
  assert.equal(calls.at(-1).path, "/api/v1/translation-rules");
  assert.equal(calls.at(-1).method, "POST");
  assert.deepEqual(JSON.parse(calls.at(-1).body), {
    sourceText: "사과",
    targetLanguage: "ja",
    instruction: "‘사과’가 과일을 뜻할 때만 일본어로 ‘林檎’로 표기하세요. ‘사과드립니다’처럼 사죄를 뜻하거나 ‘독사과에 속한다’처럼 생물 분류를 나타내는 경우에는 문맥에 맞게 번역하세요.",
  });
  await page.locator("#deleteTranslationRule").click();
  const ruleId = "bd0272e2-e97a-4df1-ad75-18a14156c4a4";
  assert.equal(await page.locator("#item-id").isVisible(), false);
  assert.equal(await page.locator("#body").isVisible(), false);
  await page.locator("#rule-id").fill(ruleId);
  await page.locator("#send").click();
  await page.getByText("HTTP 401", { exact: true }).waitFor({ timeout: 5000 });
  assert.deepEqual(calls.at(-1), { path: "/api/v1/translation-rules/" + ruleId, method: "DELETE", body: "" });

  await page.locator("#startAutoSignup").click();
  assert.equal(await ruleBody.isVisible(), true);
  await page.locator("#send").click();
  await page.getByText("HTTP 401", { exact: true }).waitFor({ timeout: 5000 });
  assert.equal(calls.at(-1).path, "/api/v1/cheonyu/auto-signup/start");
  assert.equal(calls.at(-1).method, "POST");
  assert.deepEqual(JSON.parse(calls.at(-1).body), { weeklyCount: 3 });
  await ruleBody.fill("");
  await page.locator("#send").click();
  await page.getByText("HTTP 401", { exact: true }).waitFor({ timeout: 5000 });
  assert.deepEqual(calls.at(-1), { path: "/api/v1/cheonyu/auto-signup/start", method: "POST", body: "" });

  await page.locator("#stopAutoSignup").click();
  assert.equal(await page.locator("#body").isVisible(), false);
  await page.locator("#send").click();
  await page.getByText("HTTP 401", { exact: true }).waitFor({ timeout: 5000 });
  assert.deepEqual(calls.at(-1), { path: "/api/v1/cheonyu/auto-signup/stop", method: "POST", body: "" });

  await page.locator("#setShippingAutoSend").click();
  assert.equal(await ruleBody.isVisible(), true);
  assert.deepEqual(JSON.parse(await ruleBody.inputValue()), { enabled: true });
  await ruleBody.fill('{"enabled":false}');
  await page.locator("#send").click();
  await page.getByText("HTTP 401", { exact: true }).waitFor({ timeout: 5000 });
  assert.equal(calls.at(-1).path, "/api/v1/kse/shipping/auto-send");
  assert.equal(calls.at(-1).method, "POST");
  assert.deepEqual(JSON.parse(calls.at(-1).body), { enabled: false });

  await page.locator("#collectAndSendShipping").click();
  assert.equal(await ruleBody.isVisible(), false);
  await page.locator("#send").click();
  await page.getByText("HTTP 401", { exact: true }).waitFor({ timeout: 5000 });
  assert.deepEqual(calls.at(-1), { path: "/api/v1/kse/shipping/collect-and-send", method: "POST", body: "" });
});

test("the public docs serve only their own GET assets", () => {
  for (const path of ["/docs", "/docs/", "/docs/assets/style.css", "/docs/assets/app.js", "/openapi.json"]) {
    const response = requestAsset(path);
    assert.equal(response.status, 200);
    assert.ok(response.body.length);
    assert.ok(response.headers["Content-Security-Policy"].includes("connect-src 'self'"));
    assert.equal(requestAsset(path, "POST"), null);
  }
  for (const path of ["/docs/index.html", "/admin/tokens", "/docs/assets/../admin.js", "/public/app.js", "/api/jobs"]) {
    assert.equal(requestAsset(path), null);
  }
});

test("each documented body example passes its production validator", () => {
  const spec = JSON.parse(requestAsset("/openapi.json").body);
  const operations = Object.values(spec.paths).flatMap(path => Object.values(path));
  assert.equal(operations.length, 16);
  assert.deepEqual(spec.security, [{ BearerAuth: [] }]);
  for (const [key, schema] of Object.entries(requestSchemas)) {
    assert.deepEqual(spec.components.schemas[key], schema);
  }
  for (const operation of operations) {
    const body = operation.requestBody?.content["application/json"];
    if (body?.examples) {
      for (const [key, example] of Object.entries(body.examples)) {
        const site = key === "cheonyu" ? "cheonyu" : "ccdome";
        const name = body.schema["x-site-schemas"][site].$ref.split("/").pop();
        assert.ok(schemas[name].safeParse(example.value).success, operation.operationId + " " + key);
      }
    } else if (body) {
      const name = body.schema.$ref.split("/").pop();
      assert.ok(schemas[name].safeParse(body.example).success, operation.operationId);
    }
    for (const response of Object.values(operation.responses)) {
      const name = response.content["application/json"].schema.$ref.split("/").pop();
      assert.ok(spec.components.schemas[name], name);
    }
  }
});

test("single-item collection documents scoped requests, archived results and collection failures", () => {
  const spec = JSON.parse(requestAsset("/openapi.json").body);
  const { CollectCheonyu, CollectCcdome } = spec.components.schemas;
  assert.deepEqual(CollectCheonyu.required, ["id", "proxy"]);
  assert.equal(CollectCheonyu.properties.account.deprecated, true);
  assert.deepEqual(CollectCcdome.required, ["id", "account"]);
  const path = "/api/v1/{site}/products/";
  for (const [route, schema] of [["collect-stock", "InventoryResponse"], ["collect-info", "ProductResponse"]]) {
    const operation = spec.paths[path + route].post;
    assert.equal(operation["x-scope"], "write");
    const schemaBySite = operation.requestBody.content["application/json"].schema["x-site-schemas"];
    assert.equal(schemaBySite.cheonyu.$ref, "#/components/schemas/CollectCheonyu");
    assert.equal(schemaBySite.ccdome.$ref, "#/components/schemas/CollectCcdome");
    assert.equal(operation.responses["200"].content["application/json"].schema.$ref, "#/components/schemas/" + schema);
    const denied = operation.responses["403"].content["application/json"].examples;
    for (const code of ["FORBIDDEN", "APP_ACCOUNT_MISMATCH", "APP_PROXY_MISMATCH"]) assert.equal(denied[code].value.error.code, code);
    for (const [status, code] of Object.entries({ 404: "APP_PRODUCT_NOT_FOUND", 409: "APP_COLLECTION_BUSY",
      422: "APP_COLLECTION_UNSUPPORTED", 502: "APP_COLLECTION_FAILED", 503: "APP_WORKER_DISCONNECTED" })) {
      assert.equal(operation.responses[status].content["application/json"].examples[code].value.error.code, code);
    }
  }
});

test("product response documents every archive field and permits incomplete legacy data", () => {
  const spec = JSON.parse(requestAsset("/openapi.json").body);
  const product = spec.components.schemas.Product;
  assert.deepEqual(Object.keys(product.properties).sort(), [...PRODUCT_FIELDS, "isSoldOut"].sort());
  assert.deepEqual(product.properties.nameKo, { type: "string" });
  assert.deepEqual(product.properties.currency, { type: "string" });
  assert.deepEqual(product.properties.salePrice.type, ["number", "null"]);
  const response = spec.paths["/api/v1/{site}/products/{id}"].get.responses;
  assert.equal(response["503"].content["application/json"].example.error.code, "SERVICE_UNAVAILABLE");
});

test("translation rule operations document access, body and retranslation result", () => {
  const spec = JSON.parse(requestAsset("/openapi.json").body);
  const rules = "/api/v1/translation-rules";
  const { get, post } = spec.paths[rules];
  const { delete: remove } = spec.paths[`${rules}/{id}`];
  assert.equal(get["x-scope"], "read");
  assert.equal(post["x-scope"], "write");
  assert.equal(remove["x-scope"], "write");
  assert.equal(get.requestBody, undefined);
  assert.equal(remove.requestBody, undefined);
  assert.ok(schemas.TranslationRuleId.safeParse(remove.parameters[0].example).success);
  const response = status => post.responses[status].content["application/json"].example;
  assert.equal(response(201).reapplied, false);
  assert.equal(response(200).reapplied, true);
  assert.deepEqual(spec.components.schemas.TranslationRuleAddResponse.properties.retranslation.required,
    ["matched", "updated", "unchanged", "failed", "skipped"]);
  assert.ok(post.responses[503].content["application/json"].examples.APP_TRANSLATION_PROFILE_REQUIRED);
  assert.ok(post.responses[502].content["application/json"].examples.APP_TRANSLATION_TIMEOUT);
  assert.equal(remove.responses[404].content["application/json"].example.error.code, "NOT_FOUND");
});
