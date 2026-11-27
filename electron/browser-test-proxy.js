const http = require("node:http");
const https = require("node:https");

const CONNECTION_TIMEOUT_MS = 15000;
const MAX_HEADER_BYTES = 16384;
const HOP_HEADERS = new Set(["connection", "proxy-connection", "proxy-authorization", "keep-alive", "upgrade", "te", "trailer", "transfer-encoding"]);

function forwardedHeaders(headers) {
  const omitted = new Set([...HOP_HEADERS, ...String(headers.connection || "").toLowerCase().split(",").map(value => value.trim())]);
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !omitted.has(name.toLowerCase())));
}

/** Local-only relay so a normal Chrome process can use a saved, authenticated HTTP proxy. */
async function createBrowserTestProxy(proxy) {
  let gateway;
  try { gateway = new URL(proxy?.server); } catch { throw new Error("브라우저 테스트 프록시 주소가 올바르지 않습니다."); }
  if (!["http:", "https:"].includes(gateway.protocol) || gateway.username || gateway.password ||
      gateway.pathname !== "/" || gateway.search || gateway.hash) {
    throw new Error("PC Chrome 브라우저 테스트는 HTTP 또는 HTTPS 프록시 주소를 선택하세요.");
  }
  const transport = gateway.protocol === "https:" ? https : http;
  const authorization = proxy.username ? `Basic ${Buffer.from(`${proxy.username}:${proxy.password || ""}`).toString("base64")}` : null;
  const sockets = new Set();
  let closing = false;
  const track = socket => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.once("close", () => sockets.delete(socket));
    return socket;
  };
  function upstreamOptions(method, target, headers) {
    const outgoing = forwardedHeaders(headers);
    if (authorization) outgoing["proxy-authorization"] = authorization;
    return {
      hostname: gateway.hostname.replace(/^\[|\]$/g, ""),
      port: gateway.port || (gateway.protocol === "https:" ? 443 : 80),
      method, path: target, headers: outgoing, agent: false, maxHeaderSize: MAX_HEADER_BYTES,
    };
  }
  const server = http.createServer({ maxHeaderSize: MAX_HEADER_BYTES }, (request, response) => {
    let target;
    try { target = new URL(request.url); } catch { response.writeHead(400).end(); return; }
    if (closing || target.protocol !== "http:" || target.username || target.password) {
      response.writeHead(closing ? 503 : 400).end();
      return;
    }
    const upstream = transport.request(upstreamOptions(request.method, target.href, { ...request.headers, host: target.host }), incoming => {
      response.writeHead(incoming.statusCode, forwardedHeaders(incoming.headers));
      incoming.on("error", () => response.destroy());
      incoming.pipe(response);
    });
    upstream.on("socket", track);
    upstream.setTimeout(CONNECTION_TIMEOUT_MS, () => upstream.destroy(new Error("Proxy response timeout")));
    upstream.on("error", () => {
      if (!response.headersSent) response.writeHead(502).end();
      else response.destroy();
    });
    request.on("aborted", () => upstream.destroy());
    request.on("error", () => upstream.destroy());
    response.on("close", () => upstream.destroy());
    request.pipe(upstream);
  });
  server.on("connection", track);
  server.on("connect", (request, client, head) => {
    let target;
    try { target = new URL(`https://${request.url}`); } catch { client.end("HTTP/1.1 400 Bad Request\r\n\r\n"); return; }
    if (closing || target.username || target.password || !/^(?:\[[^\]]+\]|[^:/?#\s]+):\d+$/.test(request.url) ||
        target.pathname !== "/" || target.search || target.hash) {
      client.end(`HTTP/1.1 ${closing ? 503 : 400} Proxy Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
      return;
    }
    const upstream = transport.request(upstreamOptions("CONNECT", request.url, { host: request.url }));
    let tunnel;
    upstream.on("socket", track);
    upstream.setTimeout(CONNECTION_TIMEOUT_MS, () => upstream.destroy(new Error("Proxy tunnel timeout")));
    upstream.on("connect", (response, socket, initial) => {
      tunnel = socket;
      if (response.statusCode !== 200 || closing || client.destroyed) {
        const status = closing ? 503 : response.statusCode;
        if (!client.destroyed) client.end(`HTTP/1.1 ${status} Proxy Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
        socket.destroy();
        return;
      }
      socket.setTimeout(0);
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (initial.length) client.write(initial);
      if (head.length) socket.write(head);
      client.pipe(socket);
      socket.pipe(client);
      socket.once("close", () => client.destroy());
    });
    upstream.on("error", () => {
      if (!client.destroyed) client.end("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    });
    client.once("close", () => { upstream.destroy(); tunnel?.destroy(); });
    upstream.end();
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  let closePromise;
  return {
    server: `http://127.0.0.1:${server.address().port}`,
    close() {
      if (!closePromise) {
        closing = true;
        closePromise = new Promise(resolve => {
          server.close(resolve);
          for (const socket of sockets) socket.destroy();
        });
      }
      return closePromise;
    },
  };
}

module.exports = { createBrowserTestProxy };
