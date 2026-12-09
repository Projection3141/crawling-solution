// KSE 배송상태 아카이브 수신 확인용 임시 서버입니다.
const http = require("node:http");

const host = "127.0.0.1";
const port = Number(process.argv[2] ?? 4320);
const maxBodyBytes = 32 * 1024 * 1024;
const shippingType = "배송상태 아카이브";

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("포트는 1~65535 사이의 정수여야 합니다.");
}

let latest = { receivedAt: null, count: 0, payload: null };

function sendJson(response, status, data) {
  if (response.destroyed) return;
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(JSON.stringify(data, null, 2) + "\n");
}

async function receive(request, response) {
  const mediaType = request.headers["content-type"]?.split(";")[0].trim().toLowerCase();
  if (mediaType !== "application/json") {
    request.resume();
    return sendJson(response, 415, { success: false, message: "Content-Type에 application/json을 지정하세요." });
  }

  let payload;
  try {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
      bytes += chunk.length;
      if (bytes > maxBodyBytes) {
        request.resume();
        return sendJson(response, 413, { success: false, message: "본문은 최대 32 MiB까지 받을 수 있습니다." });
      }
      chunks.push(chunk);
    }
    payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return sendJson(response, 400, { success: false, message: "올바른 JSON 본문을 보내세요." });
  }

  if (payload?.type !== shippingType || !Array.isArray(payload.data) ||
      payload.data.some(row => typeof row?.id !== "string" || typeof row.mft_itemName !== "string")) {
    return sendJson(response, 400, { success: false, message: "배송상태 아카이브 형식을 확인하세요." });
  }

  latest = { receivedAt: new Date().toISOString(), count: payload.data.length, payload };
  sendJson(response, 200, { success: true, count: latest.count });
}

const server = http.createServer((request, response) => {
  if (request.method === "GET" && request.url === "/") return sendJson(response, 200, latest);
  if (request.method === "POST" && request.url === "/upload") return void receive(request, response);
  request.resume();
  sendJson(response, 404, { success: false, message: "POST /upload 또는 GET /을 사용하세요." });
});

server.on("error", error => {
  console.error(`임시 수신 서버를 시작하지 못했습니다. ${error.message}`);
  process.exitCode = 1;
});

server.listen(port, host, () => {
  const baseUrl = `http://${host}:${port}`;
  console.log(`프로세스 ID  ${process.pid}`);
  console.log(`수신 확인  ${baseUrl}/`);
  console.log(`전송 주소  ${baseUrl}/upload`);
});
