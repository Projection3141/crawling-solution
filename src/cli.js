// src/cli.js
// 목적: 명령행 인자와 환경설정으로 상품 수집을 실행하는 CLI 진입점이다.

/** Playwright Chromium을 프로젝트 내부 번들 경로에서 찾도록 고정한다. */
process.env.PLAYWRIGHT_BROWSERS_PATH ||= "0";

require("dotenv").config({ quiet: true });

const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { resolveRunConfig } = require("./config");
const { runCollection } = require("./crawler");
const { requireProxy } = require("./utils/required-proxy");

/** 공통 .env 설정을 이용해 Electron 없이도 CLI 수집을 실행한다. */
async function main() {
  const mall = process.argv[2] || undefined;
  const input = mall ? { mall } : {};
  const proxyArg = process.argv.indexOf("--proxy-env");
  if (proxyArg >= 0) {
    const index = Number(process.argv[proxyArg + 1]);
    if (!Number.isSafeInteger(index) || index < 1) throw new Error("--proxy-env에는 1 이상의 프록시 번호를 지정하세요.");
    const prefix = `CHEONYU_PROXY_${index}_`;
    const proxy = requireProxy({ server: process.env[prefix + "SERVER"],
      username: process.env[prefix + "USERNAME"], password: process.env[prefix + "PASSWORD"] });
    Object.assign(input, { cheonyuProxyProfileId: `env:${index}`, cheonyuProxyServer: proxy.server,
      cheonyuProxyUsername: proxy.username, cheonyuProxyPassword: proxy.password });
  }
  const config = resolveRunConfig(
    input,
    process.env,
    path.resolve(process.cwd(), "out"),
  );

  const runId = `${Date.now()}-${randomUUID().slice(0, 8)}`;
  const result = await runCollection(config, {
    runId,
    onProgress: (progress) => {
      const page = progress.currentPage
        ? ` | page ${progress.currentPage}`
        : "";

      console.log(
        `[${progress.stage || "progress"}] ` +
          `${progress.message || ""}${page}`,
      );
    },
  });

  console.log(JSON.stringify(result.payload.summary, null, 2));
  console.log("inventory:", result.files.inventory);
  console.log("summary  :", result.files.summary);
  console.log("products :", result.files.products);
}

if (require.main === module) {
  main().catch((error) => {
    console.error("[FATAL]", error);
    process.exitCode = 1;
  });
}
