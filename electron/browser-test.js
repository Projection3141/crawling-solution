const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { chromium } = require("rebrowser-playwright");
const { normalizeTestUrl } = require("./connection-test");
const { resolveUserAgent } = require("../src/config");
const { createCollectionProxy, ensureDataImpulseTaskProxy, inferProxyProvider } = require("../src/utils/collection-proxy");
const { getLightweightLaunchArgs, installLightweightNetworkPolicy } = require("../src/utils/browser");
const { createBrowserTestProxy } = require("./browser-test-proxy");
const { requireProxy } = require("../src/utils/required-proxy");

const PROFILE_PREFIX = "mall-collector-browser-test-";

async function findInstalledChrome(env, fileSystem) {
  const roots = [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA].filter(Boolean);
  for (const root of roots) {
    const executable = path.join(root, "Google", "Chrome", "Application", "chrome.exe");
    try {
      await fileSystem.access(executable);
      return executable;
    } catch { /* Check the next standard Chrome installation directory. */ }
  }
  throw new Error("PC에 설치된 Chrome을 찾지 못했습니다. Chrome 설치 상태를 확인하세요.");
}

function startChrome(executable, args, spawnProcess) {
  return new Promise((resolve, reject) => {
    const child = spawnProcess(executable, args, { shell: false, stdio: "ignore", windowsHide: false });
    child.once("error", () => reject(new Error("PC Chrome을 실행하지 못했습니다.")));
    child.once("spawn", () => resolve(child));
  });
}

function stopChrome(child) {
  if (child.exitCode !== null || child.signalCode) return Promise.resolve();
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      child.removeListener("exit", finish);
      resolve();
    };
    const timer = setTimeout(finish, 5000);
    child.once("exit", finish);
    try { child.kill(); } catch { finish(); }
  });
}

function createBrowserTester({ getProxy, browserType = chromium, spawnProcess = spawn,
  fileSystem = fs, env = process.env, temporaryDirectory = os.tmpdir(), createRelay = createBrowserTestProxy }) {
  const sessions = new Set();
  const openings = new Set();
  let disposed = false;

  async function removeProfile(profileDirectory) {
    const resolved = path.resolve(profileDirectory);
    if (path.dirname(resolved) !== path.resolve(temporaryDirectory) || !path.basename(resolved).startsWith(PROFILE_PREFIX)) {
      throw new Error("테스트 브라우저 임시 폴더 경로가 올바르지 않습니다.");
    }
    await fileSystem.rm(resolved, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {
      console.warn("[BROWSER TEST] 테스트 Chrome 임시 프로필을 정리하지 못했습니다.");
    });
  }

  async function launch(input = {}) {
    if (disposed) throw new Error("앱이 종료 중입니다.");
    if (!["chromium", "chrome"].includes(input.mode)) throw new Error("열 브라우저를 선택하세요.");
    const url = normalizeTestUrl(input.url);
    const profileId = String(input.proxyProfileId || "").trim();
    if (!profileId) throw new Error("테스트 프록시를 선택하세요.");
    const profile = getProxy(profileId);
    let proxy = requireProxy(profile, "브라우저 테스트");
    const provider = profile.provider || inferProxyProvider(proxy.server);
    proxy = provider === "decodo" ? createCollectionProxy(proxy, true, provider) : ensureDataImpulseTaskProxy(proxy, provider);

    let browser;
    let relay;
    let child;
    let profileDirectory;
    let closing;
    const session = { proxy, close() {
      closing = (closing || Promise.resolve()).then(async () => {
        const currentChild = child;
        const currentRelay = relay;
        const currentBrowser = browser;
        const currentProfile = profileDirectory;
        child = relay = browser = profileDirectory = undefined;
        if (currentChild) await stopChrome(currentChild);
        await currentRelay?.close();
        await currentBrowser?.close().catch(() => {});
        if (currentProfile) await removeProfile(currentProfile);
      }).finally(() => sessions.delete(session));
      return closing;
    } };
    sessions.add(session);
    try {
      if (input.mode === "chrome") {
        const executable = await findInstalledChrome(env, fileSystem);
        if (disposed) throw new Error("앱이 종료 중입니다.");
        relay = await createRelay(session.proxy);
        if (disposed) throw new Error("앱이 종료 중입니다.");
        profileDirectory = await fileSystem.mkdtemp(path.join(temporaryDirectory, PROFILE_PREFIX));
        if (disposed) throw new Error("앱이 종료 중입니다.");
        child = await startChrome(executable, [
          `--user-data-dir=${profileDirectory}`, `--proxy-server=${relay.server}`,
          "--proxy-bypass-list=<-loopback>", "--no-first-run", "--no-default-browser-check", "--new-window", url,
        ], spawnProcess);
        child.once("exit", () => { void session.close().catch(() => {}); });
      } else {
        const settings = { showBrowser: true, blockImages: true };
        browser = await browserType.launch({ headless: false, args: getLightweightLaunchArgs(settings), timeout: 15000 });
        browser.on("disconnected", () => { void session.close().catch(() => {}); });
        if (disposed) throw new Error("앱이 종료 중입니다.");
        const context = await browser.newContext({ proxy: session.proxy, viewport: { width: 1440, height: 1000 },
          userAgent: resolveUserAgent({}, env, "cheonyu") });
        if (disposed) throw new Error("앱이 종료 중입니다.");
        const policy = await installLightweightNetworkPolicy(context, settings);
        const page = await context.newPage();
        page.on("close", () => { void session.close().catch(() => {}); });
        await policy.configurePage(page);
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
      }
      if (disposed) throw new Error("앱이 종료 중입니다.");
      const opened = input.mode === "chrome"
        ? `${profile.name} 프록시를 사용하는 PC Chrome 실행을 요청했습니다. 열린 창에서 직접 확인하세요.`
        : `${profile.name} 프록시를 사용하는 Chromium을 열었습니다. 열린 창에서 직접 확인하세요.`;
      return { mode: input.mode, requestedUrl: url, proxyName: profile.name, message: opened };
    } catch (error) {
      await session.close();
      throw error;
    }
  }

  function open(input) {
    const pending = launch(input);
    openings.add(pending);
    pending.then(() => openings.delete(pending), () => openings.delete(pending));
    return pending;
  }

  async function close() {
    disposed = true;
    await Promise.allSettled([...sessions].map(session => session.close()));
    await Promise.allSettled([...openings]);
  }

  return { open, close };
}

module.exports = { createBrowserTester };
