process.env.PLAYWRIGHT_BROWSERS_PATH ||= "0";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { chromium } = require("rebrowser-playwright");

const origin = "https://www.kseoms.com";
const gridPath = "/cs_partner/xhr/getGridData";
const otpPath = "/login/setup_otp";
const records = [{ id: "fixture-id", mft_itemName: "테스트 품목" }];

test("운송정보 서버 전송은 KSE OTP 설정을 마친 뒤 원래 URL에서 수집한다", async (t) => {
  const archiveDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "shipping-login-"));
  process.env.PRODUCT_ARCHIVE_DIRECTORY = archiveDirectory;
  const { collectAndUploadOnce } = require("../src/shipping-scheduler");
  t.after(() => fs.rm(archiveDirectory, { recursive: true, force: true }));
  const browser = await chromium.launch({ args: ["--host-resolver-rules=MAP * ~NOTFOUND"] });
  t.after(() => browser.close());

  async function runFixture(t, { firstPath, showLogoutEarly = false, returnToOtp = false, staysOnLogin = false }) {
    const context = await browser.newContext();
    t.after(() => context.close());
    const page = await context.newPage();
    t.mock.method(chromium, "launchPersistentContext", async () => context);
    const account = { loginId: "fixture-user", password: "fixture-password" };
    const navigationUrls = [];
    const collectionUrls = [];
    const uploaded = [];
    const response = { rows: records };

    const goto = page.goto.bind(page);
    t.mock.method(page, "goto", async (url, options) => {
      const cookies = await context.cookies(origin);
      const skipped = cookies.some(({ name, value }) => name === "otpSkipped" && value === "yes");
      if (firstPath && (returnToOtp || !skipped)) {
        // Playwright routes the first request in an HTTP redirect chain. Model the redirect at goto.
        const redirect = navigationUrls.length === 0 ? firstPath : otpPath;
        navigationUrls.push(url);
        return goto(origin + redirect, options);
      }
      return goto(url, options);
    });

    await context.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      navigationUrls.push(url.href);
      if (url.pathname === gridPath) return route.fulfill({ json: response });
      if (url.pathname === "/login") {
        return route.fulfill({ contentType: "text/html", body: `
          <form action="${otpPath}" method="post">
            <input name="user_id"><input name="password" type="password">
            <button type="submit">로그인</button>
          </form>
          ${staysOnLogin ? `<script>
            document.querySelector("form").onsubmit = (event) => {
              event.preventDefault();
              event.currentTarget.outerHTML = '<a href="/logout">로그아웃</a>';
            };
          </script>` : ""}` });
      }
      if (url.pathname === otpPath) {
        return route.fulfill({ contentType: "text/html", body: `
          <a id="logout" href="${origin}/logout" ${showLogoutEarly ? "" : "hidden"}>로그아웃</a>
          <button id="btn_otp_skip">Skip</button>
          <script>
            document.getElementById("btn_otp_skip").onclick = () => {
              if (!confirm("OTP 설정을 건너뛰시겠습니까?")) return;
              setTimeout(() => {
                if (${showLogoutEarly}) {
                  alert("OTP 설정을 건너뛰었습니다.");
                  document.cookie = "otpSkipped=yes; path=/";
                } else if (confirm("OTP 설정을 건너뛰었습니다.")) {
                  setTimeout(() => {
                    document.cookie = "otpSkipped=yes; path=/";
                    document.getElementById("logout").hidden = false;
                  }, 100);
                }
              }, 100);
            };
          </script>` });
      }
      return route.abort();
    });

    t.mock.method(context.request, "get", async (url) => {
      collectionUrls.push(url);
      return {
        ok: () => true,
        headers: () => ({ "content-type": "application/json" }),
        text: async () => JSON.stringify(response),
      };
    });

    const collection = collectAndUploadOnce(archiveDirectory, {
      account,
      enqueue: async (data) => uploaded.push(...data),
    });
    if (firstPath === "/login") {
      await Promise.all([collection, (async () => {
        const password = page.locator('input[name="password"]');
        await password.waitFor();
        await page.waitForFunction(() => document.querySelector('input[name="password"]')?.value === "fixture-password");
        assert.equal(await page.locator('input[name="user_id"]').inputValue(), account.loginId);
        assert.equal(await password.inputValue(), account.password);
        await page.locator('button[type="submit"]').click();
      })()]);
    }

    if (returnToOtp) {
      await assert.rejects(collection, /운송정보 조회 페이지로 돌아가지 못했습니다/);
      assert.deepEqual(collectionUrls, []);
      assert.deepEqual(uploaded, []);
    } else {
      assert.equal((await collection).count, records.length);
      assert.deepEqual(collectionUrls, [navigationUrls[0]]);
      assert.deepEqual(uploaded, records);
    }

    for (const url of navigationUrls.filter((url) => new URL(url).pathname === gridPath)) {
      assert.equal(url, navigationUrls[0]);
    }
    return navigationUrls.map((url) => new URL(url).pathname);
  }

  await t.test("이미 OTP 설정으로 이동하면 로그아웃 표시가 있어도 두 확인창을 기다린다", async (t) => {
    assert.deepEqual(await runFixture(t, { firstPath: otpPath, showLogoutEarly: true }), [gridPath, otpPath, gridPath]);
  });
  await t.test("사용자가 로그인하면 두 확인창과 뒤늦게 표시되는 로그아웃을 기다린다", async (t) => {
    assert.deepEqual(await runFixture(t, { firstPath: "/login" }), [gridPath, "/login", otpPath, gridPath]);
  });
  await t.test("기존 로그인 세션에서 바로 수집한다", async (t) => {
    assert.deepEqual(await runFixture(t, {}), [gridPath]);
  });
  await t.test("일반 로그인 후 URL이 유지되어도 로그아웃 표시가 나오면 수집한다", async (t) => {
    assert.deepEqual(await runFixture(t, { firstPath: "/login", staysOnLogin: true }), [gridPath, "/login"]);
  });
  await t.test("복귀 시 OTP 설정으로 다시 이동하면 수집을 중단한다", async (t) => {
    assert.deepEqual(await runFixture(t, { firstPath: otpPath, showLogoutEarly: true, returnToOtp: true }),
      [gridPath, otpPath, gridPath, otpPath]);
  });
});
