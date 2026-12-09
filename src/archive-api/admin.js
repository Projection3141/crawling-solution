const { createHash, timingSafeEqual } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { pages } = require("./pages");

const assets = new Map([
  [pages.tokens.pathname, ["admin.html", "text/html"]],
  ["/admin/tokens/app.js", ["admin-client.js", "text/javascript"]],
  ["/admin/tokens/style.css", ["admin.css", "text/css"]],
]);
const headers = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};

function sendJson(response, status, body) {
  response.writeHead(status, { ...headers, "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

function localRequest(request) {
  const address = request.socket.remoteAddress;
  const host = request.headers.host || "";
  const validHosts = ["localhost", "127.0.0.1", "[::1]"];
  const port = request.socket.localPort;
  const validHost = validHosts.some((name) => host === name + ":" + port || (port === 80 && host === name));
  return validHost &&
    ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(address) &&
    !["forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto"].some((key) => key in request.headers) &&
    (!request.headers.origin || request.headers.origin === "http://" + host);
}

async function readJson(request) {
  if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw Object.assign(new Error("application/json 본문이 필요합니다."), { statusCode: 415 });
  }
  let length = 0;
  const chunks = [];
  for await (const chunk of request) {
    length += chunk.length;
    if (length <= 8192) chunks.push(chunk);
  }
  if (length > 8192) throw Object.assign(new Error("요청 본문이 너무 큽니다."), { statusCode: 413 });
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch { /* Report the same input error for all invalid JSON bodies. */ }
  throw Object.assign(new Error("JSON 객체를 입력해 주세요."), { statusCode: 400 });
}

function createAdminHandler({ tokenStore, adminSecret, connectedWorkerId }) {
  if (adminSecret !== undefined && (typeof adminSecret !== "string" || !/^[!-~]{32,256}$/.test(adminSecret))) {
    throw new Error("ARCHIVE_ADMIN_SECRET은 공백 없는 ASCII 32~256자여야 합니다.");
  }
  const digest = (value) => createHash("sha256").update(value).digest();
  const expected = adminSecret === undefined ? null : digest(adminSecret);

  return async function handleAdmin(request, response) {
    try {
      if (!localRequest(request)) return sendJson(response, 403, { error: "로컬 관리 주소에서 접속해 주세요." });
      const url = request.url;
      if (request.method === "GET" && url === "/admin/desktop/status" && connectedWorkerId) {
        const workerId = await connectedWorkerId();
        return sendJson(response, 200, { service: "mall-archive-api", serverReady: true, workerConnected: Boolean(workerId), workerId });
      }
      if (request.method === "GET" && url === "/") {
        response.writeHead(302, { ...headers, Location: pages.tokens.pathname });
        return response.end();
      }
      const asset = assets.get(url);
      if (request.method === "GET" && asset) {
        const content = await fs.readFile(path.join(__dirname, asset[0]));
        response.writeHead(200, { ...headers, "Content-Type": asset[1] + "; charset=utf-8" });
        return response.end(content);
      }
      const revokeMatch = /^\/admin\/tokens\/data\/([a-f0-9]{32})$/.exec(url);
      const collection = url === "/admin/tokens/data";
      if (!collection && !revokeMatch) return sendJson(response, 404, { error: "경로를 찾을 수 없습니다." });
      if (!expected) {
        return sendJson(response, 503, { error: "토큰을 관리하려면 .env에 ARCHIVE_ADMIN_SECRET을 설정하고 서버를 재시작하세요." });
      }
      const supplied = /^Bearer ([!-~]{32,256})$/i.exec(request.headers.authorization || "");
      if (!supplied || !timingSafeEqual(expected, digest(supplied[1]))) {
        return sendJson(response, 401, { error: "관리자 비밀키를 확인해 주세요." });
      }
      if (collection && request.method === "GET") return sendJson(response, 200, { tokens: await tokenStore.list() });
      if (collection && request.method === "POST") {
        return sendJson(response, 201, await tokenStore.issue(await readJson(request)));
      }
      if (revokeMatch && request.method === "DELETE") {
        if (!await tokenStore.revoke(revokeMatch[1])) return sendJson(response, 404, { error: "토큰을 찾을 수 없습니다." });
        return sendJson(response, 200, { ok: true });
      }
      response.setHeader("Allow", collection ? "GET, POST" : "DELETE");
      return sendJson(response, 405, { error: "지원하지 않는 메서드입니다." });
    } catch (error) {
      return sendJson(response, error.statusCode || 500, {
        error: error.statusCode ? error.message : "토큰 저장소를 처리할 수 없습니다.",
      });
    }
  };
}

module.exports = { createAdminHandler, localRequest };
