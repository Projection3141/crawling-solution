"use strict";

const byId = id => document.getElementById(id);
const sampleIds = { cheonyu: "95371", ccdome: "1000005467" };
let selected;
let spec;
let inFlight = false;

const idParameter = operation => operation.parameters.find(param => param.name === "id");
const usesRuleId = param => param?.schema.$ref === "#/components/schemas/TranslationRuleId";

function makeElement(tag, value) {
  const element = document.createElement(tag);
  element.textContent = value;
  return element;
}

function table(headers, rows) {
  const element = document.createElement("table");
  const head = element.createTHead().insertRow();
  for (const header of headers) {
    const th = makeElement("th", header);
    th.scope = "col";
    head.append(th);
  }
  const body = element.createTBody();
  for (const values of rows) {
    const row = body.insertRow();
    for (const value of values) row.insertCell().textContent = value;
  }
  return element;
}

function renderNavigation(operations) {
  const container = byId("operations");
  for (const group of ["조회", "단건 수집", "등록·수정", "번역 규칙", "KSE 운송정보"]) {
    container.append(makeElement("h4", group));
    for (const item of operations.filter(item => item.operation.tags.includes(group))) {
      const button = document.createElement("button");
      button.type = "button";
      button.id = item.operation.operationId;
      const method = makeElement("span", item.method);
      method.className = "verb";
      method.dataset.method = item.method;
      button.append(method, makeElement("span", item.operation.summary));
      button.addEventListener("click", () => selectOperation(item));
      container.append(button);
    }
  }
}

function renderErrors(operations) {
  const errors = new Map();
  for (const { operation } of operations) {
    for (const [status, response] of Object.entries(operation.responses)) {
      if (Number(status) >= 400) {
        const media = response.content["application/json"];
        const bodies = media.examples ? Object.values(media.examples).map(item => item.value) : [media.example];
        for (const { error } of bodies) errors.set(error.code, [status, error.code, error.message]);
      }
    }
  }
  errors.set("METHOD_NOT_ALLOWED", ["405", "METHOD_NOT_ALLOWED", "해당 경로에서 지원하는 HTTP 메서드를 확인하세요."]);
  const rows = [...errors.values()].sort(([a], [b]) => Number(a) - Number(b));
  byId("errors").append(table(["HTTP", "오류 코드", "설명"], rows));
}

function fieldType(field) {
  if (field.$ref) return field.$ref.split("/").pop();
  if (field.enum) return field.enum.join(" | ");
  if (field.anyOf) return field.anyOf.map(fieldType).join(" | ");
  if (field.type === "array") return (field.items ? fieldType(field.items) : "item") + "[]";
  return [field.type || "object"].flat().join(" | ");
}

function showSchema(schemaRef) {
  const element = byId("schema-fields");
  element.replaceChildren();
  if (!schemaRef) return;
  const schema = spec.components.schemas[schemaRef.split("/").pop()];
  const rows = Object.entries(schema.properties || {}).map(([name, field]) => {
    const requirement = schema.required?.includes(name) ? "필수" : "선택";
    return [name, fieldType(field), field.deprecated ? "기존 요청 호환용" : requirement];
  });
  element.append(table(["이름", "형식", "입력"], rows));
}

function clearCollectionCredentials(container = byId("collect-fields")) {
  for (const input of container.querySelectorAll("[data-secret]")) input.value = "";
}

function updateProxyFields() {
  const optional = byId("site").value === "ccdome";
  byId("proxy-choice").hidden = !optional;
  const useProxy = !optional || byId("use-proxy").checked;
  const fields = byId("collect-proxy");
  fields.hidden = fields.disabled = !useProxy;
  if (!useProxy) clearCollectionCredentials(fields);
}

function configureCollectionForm() {
  clearCollectionCredentials();
  const site = byId("site").value;
  const accountFields = byId("collect-account-fields");
  accountFields.hidden = accountFields.disabled = site === "cheonyu";
  byId("cheonyu-account-note").hidden = site !== "cheonyu";
  byId("use-proxy").checked = false;
  byId("collect-id").value = sampleIds[site];
  const request = selected.operation.requestBody.content["application/json"];
  showSchema(request.schema["x-site-schemas"][site].$ref);
  updateProxyFields();
}

function selectOperation(item) {
  if (inFlight) return;
  if (selected) byId(selected.operation.operationId).removeAttribute("aria-current");
  selected = item;
  const { operation, path, method } = item;
  byId(operation.operationId).setAttribute("aria-current", "true");
  byId("title").textContent = operation.summary;
  byId("description").textContent = operation.description;
  byId("method").textContent = method;
  byId("path").textContent = path;
  const has = name => operation.parameters.some(param => param.name === name);
  byId("site-row").hidden = !has("site");
  const id = idParameter(operation);
  const ruleId = usesRuleId(id);
  byId("id-row").hidden = !id || ruleId;
  byId("item-id").required = !byId("id-row").hidden;
  byId("rule-id-row").hidden = !ruleId;
  byId("rule-id").required = ruleId;
  if (ruleId && !byId("rule-id").value) byId("rule-id").value = id.example;
  byId("view-row").hidden = !has("view");
  const request = operation.requestBody?.content["application/json"];
  const collect = operation.tags.includes("단건 수집");
  byId("body-row").hidden = !request || collect;
  byId("collect-fields").disabled = byId("collect-fields").hidden = !collect;
  byId("schema-row").hidden = !request;
  const body = byId("body");
  body.value = request && !collect ? JSON.stringify(request.example, null, 2) : "";
  body.placeholder = operation.operationId === "addTranslationRule" ? body.value : "";
  if (collect) configureCollectionForm();
  else {
    clearCollectionCredentials();
    showSchema(request?.schema.$ref);
  }
  byId("example").textContent = JSON.stringify((operation.responses["201"] || operation.responses["200"]).content["application/json"].example, null, 2);
  const write = operation["x-scope"] === "write";
  byId("scope").textContent = write ? "쓰기 권한이 필요합니다." : "읽기 또는 쓰기 권한으로 조회할 수 있습니다.";
  byId("send").textContent = write ? operation.summary + "하기" : "조회하기";
  byId("result").hidden = true;
  updateExample();
}

function requestAddress() {
  const site = byId("site").value;
  const id = byId(usesRuleId(idParameter(selected.operation)) ? "rule-id" : "item-id").value.trim();
  const pathname = selected.path.replace("{site}", site).replace("{id}", encodeURIComponent(id));
  const url = new URL(pathname, location.origin);
  for (const param of selected.operation.parameters.filter(param => param.in === "query")) {
    url.searchParams.set(param.name, param.name === "id" ? id : byId("view").value);
  }
  return url;
}

function updateExample() {
  if (!selected) return;
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
  const command = ["curl -X " + selected.method, quote(requestAddress().href), "-H 'Authorization: Bearer <API_TOKEN>'"];
  if (selected.operation.requestBody) {
    const request = selected.operation.requestBody.content["application/json"];
    let example = request.example;
    if (selected.operation.tags.includes("단건 수집")) {
      const site = byId("site").value;
      const key = site === "ccdome" && byId("use-proxy").checked ? "ccdomeProxy" : site;
      example = request.examples[key].value;
    }
    // Build the displayed command only from public documentation examples.
    command.push("-H 'Content-Type: application/json'", "--data " + quote(JSON.stringify(example)));
  }
  byId("curl").textContent = command.join(" ");
}

function showResult(status, body, failed) {
  const header = byId("http-status");
  header.dataset.error = String(failed);
  header.textContent = status;
  byId("output").textContent = body;
  byId("result").hidden = false;
}

function collectionResponse(response, raw, request) {
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return "서버에서 JSON 응답을 받지 못했습니다."; }
  if (!response.ok) {
    const media = selected.operation.responses[String(response.status)]?.content["application/json"];
    const code = parsed?.error?.code;
    const example = typeof code === "string" && media?.examples && Object.hasOwn(media.examples, code)
      ? media.examples[code].value : media?.example;
    return example ? JSON.stringify(example, null, 2) : "수집 요청을 완료하지 못했습니다. 앱 실행 내역을 확인하세요.";
  }
  const product = parsed?.data;
  if (!product || product.id !== request.id || product.sourceMall !== byId("site").value) return "예상한 상품 응답을 받지 못했습니다.";
  const secrets = [...Object.values(request.account || {}), ...Object.values(request.proxy || {})].filter(Boolean);
  return JSON.stringify({ data: product }, (field, value) => {
    if (["account", "proxy", "password", "authorization"].includes(field.toLowerCase())) return undefined;
    if (typeof value === "string" && secrets.some(secret => value.includes(secret))) return "[가림]";
    return value;
  }, 2);
}

async function runRequest(event) {
  event.preventDefault();
  if (!selected || inFlight) return;
  const token = byId("token").value.trim();
  if (!token || /\s/u.test(token)) {
    showResult("토큰 확인", "발급받은 토큰 값만 입력하세요.", true);
    return;
  }
  const idParam = idParameter(selected.operation);
  if (idParam) {
    const ruleId = usesRuleId(idParam);
    const id = byId(ruleId ? "rule-id" : "item-id").value.trim();
    const rules = spec.components.schemas[idParam.schema.$ref.split("/").pop()];
    if (!(rules.allOf || [rules]).every(rule => !rule.pattern || new RegExp(rule.pattern).test(id))) {
      showResult("ID 확인", ruleId ? "목록에 표시된 규칙 ID를 입력하세요."
        : "영문·숫자로 시작하는 1~128자 상품 ID를 입력하세요. lookup, collect-stock, collect-info는 예약된 경로입니다.", true);
      return;
    }
  }
  const headers = { Authorization: "Bearer " + token, Accept: "application/json" };
  const options = { method: selected.method, headers, credentials: "same-origin", cache: "no-store", redirect: "error" };
  const collect = selected.operation.tags.includes("단건 수집");
  const requestBody = selected.operation.requestBody;
  const input = byId("body").value;
  if (collect) {
    if (!window.isSecureContext) {
      clearCollectionCredentials();
      showResult("보안 연결 필요", "HTTPS 주소 또는 이 PC의 로컬 문서를 사용하세요.", true);
      return;
    }
    const body = { id: byId("collect-id").value };
    if (!byId("collect-account-fields").disabled) {
      body.account = { id: byId("collect-account").value, password: byId("collect-password").value };
    }
    if (!byId("collect-proxy").disabled) {
      body.proxy = { server: byId("proxy-server").value, username: byId("proxy-user").value, password: byId("proxy-password").value };
    }
    options.body = JSON.stringify(body);
    headers["Content-Type"] = "application/json";
    clearCollectionCredentials();
  } else if (requestBody && (requestBody.required || input.trim())) {
    try {
      JSON.parse(input);
      options.body = input;
      headers["Content-Type"] = "application/json";
    } catch {
      showResult("JSON 형식 확인", "따옴표, 쉼표, 괄호가 올바른지 확인하세요.", true);
      return;
    }
  }
  const buttons = [...byId("operations").querySelectorAll("button"), byId("send")];
  if (collect) buttons.push(byId("site"), byId("collect-fields"));
  inFlight = true;
  buttons.forEach(button => { button.disabled = true; });
  showResult("응답 대기 중", "", false);
  try {
    const response = await fetch(requestAddress(), options);
    const raw = await response.text();
    let body;
    if (collect) body = collectionResponse(response, raw, JSON.parse(options.body));
    else {
      try { body = JSON.stringify(JSON.parse(raw), null, 2); } catch { body = raw; }
    }
    showResult("HTTP " + response.status, body, !response.ok);
  } catch {
    showResult("응답을 받지 못했습니다", "연결 상태를 확인하세요. 변경 요청이었다면 조회 API에서 저장 결과를 확인하세요.", true);
  } finally {
    inFlight = false;
    buttons.forEach(button => { button.disabled = false; });
  }
}

async function start() {
  // The ngrok first-visit cookie also applies to same-origin JSON requests.
  const response = await fetch("/openapi.json", { credentials: "same-origin", redirect: "error", headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error("명세 요청 실패");
  spec = await response.json();
  const operations = Object.entries(spec.paths).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, operation]) => ({ path, method: method.toUpperCase(), operation })));
  renderNavigation(operations);
  renderErrors(operations);
  selectOperation(operations[0]);
  byId("loading").hidden = true;
  byId("reference-content").hidden = false;
  byId("tester").addEventListener("submit", runRequest);
  byId("tester").addEventListener("input", updateExample);
  byId("site").addEventListener("change", () => {
    const input = byId("item-id");
    if (Object.values(sampleIds).includes(input.value)) input.value = sampleIds[byId("site").value];
    if (selected.operation.tags.includes("단건 수집")) {
      configureCollectionForm();
    }
    updateExample();
  });
  byId("use-proxy").addEventListener("change", () => { updateProxyFields(); updateExample(); });
  window.addEventListener("pagehide", () => { byId("token").value = ""; clearCollectionCredentials(); });
}

start().catch(() => {
  byId("loading").textContent = "API 명세를 불러오지 못했습니다. 페이지를 새로고침하거나 상단의 OpenAPI JSON을 확인하세요.";
});
