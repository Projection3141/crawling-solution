"use strict";

const field = (id) => document.getElementById(id);
let adminKey = "";
const collectionUrl = "/admin/tokens/data";

async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options, cache: "no-store", credentials: "omit", redirect: "error",
    headers: { Authorization: "Bearer " + adminKey, ...(options.body && { "Content-Type": "application/json" }) },
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "요청에 실패했습니다.");
  return data;
}

function clearIssued() {
  field("token").value = "";
  field("issued").hidden = true;
}

function lock() {
  adminKey = "";
  clearIssued();
  field("secret").value = "";
  field("rows").replaceChildren();
  field("management").hidden = true;
  field("logout").hidden = true;
  field("login").hidden = false;
  field("status").textContent = "";
}

function action(element, eventName, work) {
  element.addEventListener(eventName, async (event) => {
    event.preventDefault();
    const button = event.submitter || element;
    button.disabled = true;
    field("status").textContent = "";
    try {
      await work();
    } catch (error) {
      field("status").textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
}

const formatDate = (iso) => iso ? new Date(iso).toLocaleString("ko-KR") : "—";

async function refresh() {
  const { tokens } = await api(collectionUrl);
  if (!adminKey) return;
  field("rows").replaceChildren();
  field("empty").hidden = tokens.length > 0;
  field("entries").hidden = !tokens.length;
  for (const token of tokens) {
    const row = field("rows").insertRow();
    const expired = Date.parse(token.expiresAt) <= Date.now();
    const state = token.revokedAt ? "폐기" : expired ? "만료" : "사용 가능";
    const values = [token.name, token.scope === "read" ? "조회" : "조회·쓰기", state,
      formatDate(token.expiresAt), formatDate(token.lastUsedAt)];
    for (const value of values) row.insertCell().textContent = value;
    const cell = row.insertCell();
    if (token.revokedAt || expired) continue;
    const button = document.createElement("button");
    button.textContent = "폐기";
    button.className = "secondary";
    action(button, "click", async () => {
      if (!window.confirm("‘" + token.name + "’ 토큰을 폐기할까요? 이 토큰을 사용하는 연동이 즉시 중단됩니다.")) return;
      await api(collectionUrl + "/" + token.id, { method: "DELETE" });
      await refresh();
      field("status").textContent = "토큰을 폐기했습니다.";
    });
    cell.append(button);
  }
}

action(field("unlock"), "submit", async () => {
  adminKey = field("secret").value;
  try {
    await refresh();
  } catch (error) {
    adminKey = "";
    throw error;
  }
  field("secret").value = "";
  field("management").hidden = false;
  field("logout").hidden = false;
  field("login").hidden = true;
  field("name").focus();
});

action(field("issue"), "submit", async () => {
  clearIssued();
  const data = await api(collectionUrl, {
    method: "POST", body: JSON.stringify({
      name: field("name").value, scope: field("scope").value, expiresInDays: Number(field("days").value),
    }),
  });
  if (!adminKey) return;
  field("token").value = data.token;
  field("issued").hidden = false;
  field("name").value = "";
  field("token").focus();
  field("token").select();
  await refresh();
});

action(field("copy"), "click", async () => {
  await navigator.clipboard.writeText(field("token").value);
  field("status").textContent = "토큰을 복사했습니다.";
});
action(field("refresh"), "click", refresh);
field("hide").addEventListener("click", clearIssued);
field("logout").addEventListener("click", lock);
window.addEventListener("pagehide", lock);
