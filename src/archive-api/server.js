const http = require("node:http");
const path = require("node:path");

if (require.main === module) require("dotenv").config({ quiet: true });
const { host, pages, pagePort } = require("./pages");
const { createAdminHandler } = require("./admin");
const { createTokenStore } = require("./tokens");
const { serveDocs } = require("./docs");
const { handleProducts, handleError } = require("./products");
const { connectedWorkerId, createAutoSignupStarter, createAutoSignupStopper, createProductCollector, createShippingController,
  createTranslationRuleAdder, defaultStateDirectory } = require("./collect-products");
const { listTranslationRules, deleteTranslationRule, withTranslationRuleLock } = require("../../translate/rules");

function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
}

function closeServer(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
}

async function startArchiveApi({
  publicPort = pagePort("docs"),
  adminPort = pagePort("tokens"),
  stateDirectory = defaultStateDirectory(),
  adminSecret = process.env.ARCHIVE_ADMIN_SECRET || undefined,
  collectProduct = createProductCollector({ stateDirectory }),
  startAutoSignup = createAutoSignupStarter({ stateDirectory }),
  stopAutoSignup = createAutoSignupStopper({ stateDirectory }),
  shipping = createShippingController({ stateDirectory }),
  translationRules = {
    list: listTranslationRules,
    add: createTranslationRuleAdder({ stateDirectory }),
    delete: id => withTranslationRuleLock(() => deleteTranslationRule(id)),
  },
} = {}) {
  if (publicPort && publicPort === adminPort) throw new Error("공개 포트와 관리자 포트는 서로 달라야 합니다.");
  const tokenStore = createTokenStore(path.join(stateDirectory, "tokens"));
  const admin = createAdminHandler({ tokenStore, adminSecret, connectedWorkerId: () => connectedWorkerId(stateDirectory) });
  const config = { requestTimeout: 30000, headersTimeout: 15000 };
  const adminServer = http.createServer(config, admin);
  const apiServer = http.createServer(config, async (request, response) => {
    try {
      // Route by a fixed local base. Public Host and forwarding headers are untrusted.
      const url = new URL(request.url, `http://${host}`);
      if (request.method === "GET" && url.pathname === "/") {
        response.writeHead(302, { Location: pages.docs.pathname, "Cache-Control": "no-store" });
        return response.end();
      }
      if (await serveDocs(request, response, url.pathname)) return;
      await handleProducts(request, response, url, { tokenStore, collectProduct, translationRules, startAutoSignup, stopAutoSignup, shipping });
    } catch (error) {
      handleError(error, response);
    }
  });
  await listen(adminServer, adminPort);
  try {
    await listen(apiServer, publicPort);
  } catch (error) {
    await closeServer(adminServer);
    throw error;
  }
  return {
    publicUrl: `http://${host}:${apiServer.address().port}`,
    adminUrl: `http://${host}:${adminServer.address().port}`,
    close: () => Promise.all([closeServer(apiServer), closeServer(adminServer)]),
  };
}

if (require.main === module) {
  startArchiveApi().then((server) => {
    console.log("API 문서", server.publicUrl + pages.docs.pathname);
    console.log("로컬 토큰 관리", server.adminUrl + pages.tokens.pathname);
    if (!process.env.ARCHIVE_ADMIN_SECRET) {
      console.log("토큰을 관리하려면 .env에 ARCHIVE_ADMIN_SECRET을 설정하고 서버를 재시작하세요.");
    }
  }).catch((error) => {
    console.error("아카이브 API 시작 실패", error.message);
    process.exitCode = 1;
  });
}

module.exports = { startArchiveApi };
