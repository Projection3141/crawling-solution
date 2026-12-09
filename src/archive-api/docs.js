"use strict";

const fs = require("node:fs");
const path = require("node:path");
const spec = require("./docs/spec");

const assets = new Map();
for (const [route, name, type] of [
  ["/docs", "index.html", "text/html"],
  ["/docs/assets/style.css", "style.css", "text/css"],
  ["/docs/assets/app.js", "app.js", "application/javascript"],
]) {
  assets.set(route, { type, body: fs.readFileSync(path.join(__dirname, "docs", name)) });
}
assets.set("/docs/", assets.get("/docs"));
assets.set("/openapi.json", { type: "application/json", body: Buffer.from(JSON.stringify(spec, null, 2)) });

function serveDocs(req, res, pathname) {
  const asset = assets.get(pathname);
  if (!asset || req.method !== "GET") return false;
  res.writeHead(200, {
    "Content-Type": asset.type + "; charset=utf-8",
    "Content-Length": asset.body.length,
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  });
  res.end(asset.body);
  return true;
}

module.exports = { serveDocs };
