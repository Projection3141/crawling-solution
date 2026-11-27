process.env.PLAYWRIGHT_BROWSERS_PATH ||= "0";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { chromium } = require("playwright");
const { runTestAccountSignup } = require("../electron/test-account-signup");
const { createTestAccountStore } = require("../electron/test-account-store");

const NAME_GENERATOR = new URL("https://fanmooz.com/현대-이름생성기/").href;
const HOME = "https://cheonyu.com/";
const JOIN = "https://cheonyu.com/member/join.html";
const EMAIL_VERIFY = "https://cheonyu.com/member/signup_email.php?target=pc_pre";
const EMAIL_BUSINESS = "https://cheonyu.com/member/signup_email.php?target=pc_business";
const TEMP_MAIL = "https://tmailor.com/ko/";
const FIXTURE_PROXY = { server: "http://proxy.fixture.test:823" };
const runFixtureSignup = (ids, options = {}) => runTestAccountSignup(ids, { proxy: FIXTURE_PROXY, ...options });
const VERIFIED_EMAIL = "verified-address@fixture-mail.test";
const EMAIL_CODE = "012345";
const mailDetailUrl = (id, email = VERIFIED_EMAIL) => `https://tmailor.com/ko/inbox?${new URLSearchParams({ emailid: id, source: "home", email })}`;
const MAIL_DETAIL = mailDetailUrl("new-code");
const AD_OUTER = "https://googleads.g.doubleclick.net/pagead/fixture-overlay";
const AD_INNER = "https://tpc.googlesyndication.com/safeframe/fixture-close";
const SIGNUP = "https://cheonyu.com/member/join_step012.html";
const COMPLETE = "https://cheonyu.com/member/join_step023.html?inname=fixture";
const SIGNUP_ORIGIN = new URL(SIGNUP).origin;
const POSTCODE = "https://postcode.map.kakao.com/search";
const POSTCODE_ORIGIN = new URL(POSTCODE).origin;
const POSTCODE_INITIAL = `${POSTCODE}?origin=${encodeURIComponent(SIGNUP_ORIGIN)}&mode=transmit&vt=popup`;
const FIRST_ADDRESS = "첫 번째 도로명 주소";
const SECOND_ADDRESS = "두 번째 도로명 주소";
const POSTCODE_WRAPPER = `<!doctype html><script>
  addEventListener('message', event => {
    if (event.origin !== '${POSTCODE_ORIGIN}') return;
    if (event.data?.type === 'fixture-address-selected') {
      opener.postMessage(event.data, '${SIGNUP_ORIGIN}');
      close();
    } else if (event.data?.type === 'fixture-close-postcode') {
      close();
    }
  });
</script><iframe src="${POSTCODE_INITIAL.replaceAll("&", "&amp;")}"></iframe>`;
const FORM = `<!doctype html><script>
  window.fixtureDuplicateFirst = false;
  window.fixtureBlockSubmission = false;
  function checkId() {
    const count = Number(document.querySelector('#fixtureIdCheckCount').value) + 1;
    document.querySelector('#fixtureIdCheckCount').value = String(count);
    if (window.fixtureDuplicateFirst && count === 1) {
      document.querySelector('#msgID').textContent = '이미 사용되어진 아이디입니다.';
      return;
    }
    document.querySelector('#inMid2').value = document.querySelector('#inMid').value;
    document.querySelector('#msgID').textContent = '사용할 수 있는 아이디입니다.';
  }
  function copyTel() {
    document.querySelector('#inMHP1').value = document.querySelector('#inMTEL1').value;
    document.querySelector('#inMHP2').value = document.querySelector('#inMTEL2').value;
    document.querySelector('#inMHP3').value = document.querySelector('#inMTEL3').value;
  }
  function openPostcode() {
    const popup = window.open('');
    popup.document.write(${JSON.stringify(POSTCODE_WRAPPER).replaceAll("</script>", "<\\/script>")});
    popup.document.close();
  }
  addEventListener('message', event => {
    if (event.origin !== '${SIGNUP_ORIGIN}' || event.data?.type !== 'fixture-address-selected') return;
    document.querySelector('#inMpost').value = event.data.postcode;
    document.querySelector('#inMaddr1').value = event.data.address;
  });
 </script><style>
  .ckbox label { display:inline-block; position:relative; }
  .ckbox label input { position:absolute; top:0; left:0; z-index:-1; width:1px; height:1px; opacity:.01; }
 </style><form method="post" onsubmit="return !window.fixtureBlockSubmission &&
     document.querySelector('#inMid2').value === document.querySelector('#inMid').value &&
    document.querySelector('#chkCopyTel').checked && document.querySelector('#inMHP3').value &&
    document.querySelector('#chkTerm').checked && document.querySelector('#chkPrivacy').checked">
  <input id="inMid" name="inMid" maxlength="12">
  <input id="inMid2" name="inMid2">
  <input id="fixtureIdCheckCount" name="fixtureIdCheckCount" value="0">
  <p id="msgID"></p>
  <a href="javascript:void(0)" class="chk_id ptsans" onclick="checkId()">중복확인</a>
  <input id="inMpw1" name="inMpw1" type="password">
  <input id="inMpw2" name="inMpw2" type="password">
  <input id="inMname" name="inMname" required>
  <input id="inMTEL1" name="inMTEL1" maxlength="4">
  <input id="inMTEL2" name="inMTEL2" required>
  <input id="inMTEL3" name="inMTEL3" maxlength="4">
  <input id="inMHP1" name="inMHP1">
  <input id="inMHP2" name="inMHP2">
  <input id="inMHP3" name="inMHP3">
  <span class="ckbox"><label><input id="chkCopyTel" type="checkbox" onclick="copyTel()"><em class="mbradio02"></em><em>전화번호와 동일</em></label></span>
  <input name="inMemail1" value="${VERIFIED_EMAIL.split("@")[0]}" readonly required>
  <input name="inMemail2" value="${VERIFIED_EMAIL.split("@")[1]}" readonly>
  <input id="inMpost" name="inMpost" readonly>
  <input id="inMaddr1" name="inMaddr1" readonly>
  <input id="inMaddr2" name="inMaddr2">
  <a href="javascript:void(0)" class="find-addr chk_addr ptsans" onclick="openPostcode()">주소 검색</a>
  <span class="ckbox"><label><input id="chkTerm" name="chkTerm" type="checkbox" required><em class="mbradio02"></em><em>이용약관 동의</em></label></span>
  <span class="ckbox"><label><input id="chkPrivacy" name="chkPrivacy" type="checkbox" required><em class="mbradio02"></em><em>개인정보 보호정책 동의</em></label></span>
  <button id="btnJoin" type="submit" onclick="this.dataset.clicked='yes'">가입</button>
</form>`;
const NAME_FORM = `<!doctype html>
  <h4 id="random_name"></h4>
  <input type="button" value="남자 이름 생성" onclick="window.recordNameGeneration().then(() => document.querySelector('#random_name').textContent='이름테스트')">`;

const EMAIL_SEND_FORM = `<!doctype html><form method="post" action="${EMAIL_VERIFY}">
  <input id="signup-email-address" name="email" type="email" required>
  <button type="submit" name="action" value="send" class="primary">인증번호 보내기</button>
</form>`;
const EMAIL_CODE_FORM = `<!doctype html><form method="post" action="${EMAIL_VERIFY}">
  <input id="signup-email-code" name="code" inputmode="numeric" required>
  <button id="verify-code" type="submit" name="action" value="verify" class="primary">인증번호 확인</button>
</form>`;

function mailRow(id, { href = mailDetailUrl(id), interstitial = false } = {}) {
    const escape = text => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    return `<li><a href="${escape(href)}" ${interstitial ? 'onclick="window.fixtureOpenMail(event, this)"' : ""}>
      <span>[천유닷컴] 인증번호 [*****] · 회원가입</span></a></li>`;
}

function inboxForm({ address = VERIFIED_EMAIL, rows = "", loading = false, duplicateControls = "", legacyInbox = false, adMode = "", refreshButton = false } = {}) {
    const extraInput = duplicateControls && duplicateControls !== "copy"
        ? `<input name="currentEmailAddress" aria-label="내 임시 이메일 주소" readonly value="${duplicateControls === "visible" ? address : ""}" ${duplicateControls === "visible" ? "" : 'style="display:none"'}>` : "";
    const extraCopy = duplicateControls
        ? `<button aria-label="현재 이메일 주소 복사" onclick="window.recordMailCopy()" ${duplicateControls === "visible" ? "" : 'style="display:none"'}>모바일 주소 복사</button>` : "";
    return `<!doctype html>${extraInput}${extraCopy}<input data-mailbox="desktop" name="currentEmailAddress" aria-label="내 임시 이메일 주소" readonly value="${loading ? "" : address}">
      <button aria-label="현재 이메일 주소 복사" onclick="window.recordMailCopy()">주소 복사</button>
      ${refreshButton ? `<button onclick="location.href='${TEMP_MAIL}'">새로고침</button>` : ""}
      <ul id="${legacyInbox ? "inbox" : "inboxs"}">${rows}</ul>
      <script>
        window.fixtureShowAd = () => {
          if (document.getElementById('fixture-ad-overlay')) return;
          history.replaceState(null, '', '#google_vignette');
          const frame = document.createElement('iframe');
          frame.id = 'fixture-ad-overlay'; frame.src = '${AD_OUTER}';
          frame.style = 'position:fixed;inset:0;width:100vw;height:100vh;border:0;z-index:2147483647;background:white';
          document.body.append(frame);
        };
        window.fixtureOpenMail = (event, link) => {
          event.preventDefault(); window.fixturePendingMail = link.href; window.fixtureShowAd();
        };
        addEventListener('message', event => {
          if (event.origin !== '${new URL(AD_OUTER).origin}' || event.data?.type !== 'fixture-dismiss-ad') return;
          window.recordAdClose(); document.getElementById('fixture-ad-overlay')?.remove();
          if (window.fixturePendingMail) location.href = window.fixturePendingMail;
          else history.replaceState(null, '', '${TEMP_MAIL}');
        });
        ${adMode === "before-copy" ? "window.fixtureShowAd();" : ""}
        ${loading ? `setTimeout(() => { document.querySelector('input[data-mailbox="desktop"]').value = '${address}'; }, 150);` : ""}
      </script>`;
}

function postalForm(query, hasResults) {
    const result = hasResults
        ? `<ul class="list_post">${[FIRST_ADDRESS, SECOND_ADDRESS].map(address => `
            <li><button type="button" class="link_post" onclick="parent.postMessage({type:'fixture-address-selected',postcode:'${query}',address:'${address}'}, '${SIGNUP_ORIGIN}')">${address}</button></li>`).join("")}</ul>`
        : query ? '<div class="desc_post"><span class="emph_bold">검색결과가 없습니다.</span></div>' : "";
    return `<!doctype html><form id="searchForm" method="get" action="/search">
  <input name="region_name" value="${query}"><button class="btn_search" type="submit">검색</button>
</form>${result}`;
}

function fixtureBrowser({ closePostcodePopup = false, duplicateFirstId = false, blockSubmission = false, deliverCode = true, submitAlert = "",
    joinRedirect = false, joinRedirectTarget = EMAIL_VERIFY, relativePreLink = false, manualEmailEntry = false,
    manualEmailTarget = EMAIL_VERIFY, homePreLink = false, emailMethodChoice = false, changeMailboxAddress = false,
    badCodeFirst = false, duplicateMailboxControls = "", emailMethodDelay = 0, legacyInbox = false,
    adMode = "", adCloseDelay = 600, adDismissId = "dismiss-button", alternateMailPath = false,
    preexistingMessage = false, refreshOnly = false, refreshButton = false } = {}) {
    const requests = [];
    const postalQueries = [];
    const signupBodies = [];
    const emailBodies = [];
    const emailPageVisits = [];
    const openedPages = [];
    const nameSnapshots = [];
    const entrySnapshots = [];
    let contextOptions;
    let contextCount = 0;
    let browserClosed = false;
    let mailCopyClicks = 0;
    let adCloses = 0;
    let mailboxRefreshes = 0;
    const mailDetailVisits = [];
    let emailRequested = false;
    const row = id => mailRow(id, { interstitial: adMode === "after-link",
        href: alternateMailPath ? `https://tmailor.com/ko/mail/${id}` : mailDetailUrl(id) });
    const deliveredRows = () => (badCodeFirst ? row("too-many-digits") : "") + row("new-code");
    const { promise: emailSent, resolve: onEmailSent } = Promise.withResolvers();
    const { promise: pageReady, resolve: onPage } = Promise.withResolvers();
    const { promise: adReady, resolve: onAdReady } = Promise.withResolvers();
    const browserType = {
        async launch(options) {
            assert.equal(options.headless, false, "the app opens a visible browser");
            const browser = await chromium.launch({ ...options, headless: true });
            return {
                close: () => { browserClosed = true; return browser.close(); },
                isConnected: () => browser.isConnected(),
                async newContext(options) {
                    contextOptions = options;
                    contextCount++;
                    const context = await browser.newContext();
                    await context.setOffline(true);
                    // Intercept every request, including the real site's URL, so the
                    // simulated user's click can never submit to an external site.
                    await context.route("**/*", async route => {
                        const request = route.request();
                        const url = request.url();
                        const method = request.method();
                        requests.push({ url, method });
                        assert.ok(!url.startsWith("https://advertiser.fixture.test/"), "only the ad's close control may be clicked");
                        if (url === AD_OUTER && method === "GET") {
                            return route.fulfill({ contentType: "text/html; charset=utf-8", body: `<script>
                                addEventListener('message', event => {
                                  if (event.origin === '${new URL(AD_INNER).origin}' && event.data?.type === 'fixture-dismiss-ad')
                                    parent.postMessage(event.data, 'https://tmailor.com');
                                });
                              </script><iframe src="${AD_INNER}" style="position:fixed;inset:0;width:100%;height:100%;border:0"></iframe>` });
                        }
                        if (url === AD_INNER && method === "GET") {
                            await route.fulfill({ contentType: "text/html; charset=utf-8", body: `
                              <a href="https://advertiser.fixture.test/offer">광고 내용</a>
                              <div id="${adDismissId}" role="button" aria-label="광고 닫기" style="display:none;width:200px;height:80px"
                                onclick="parent.postMessage({type:'fixture-dismiss-ad'}, '${new URL(AD_OUTER).origin}')">
                                <span ${adDismissId === "dismiss-button" ? 'id="dismiss-button-element"' : ""} class="continue-prompt-text">닫기</span>
                              </div><script>setTimeout(() => document.getElementById('${adDismissId}').style.display='block', ${adCloseDelay});</script>` });
                            onAdReady();
                            return;
                        }
                        if (url === NAME_GENERATOR && method === "GET") {
                            if (manualEmailEntry) await openedPages[0].goto(manualEmailTarget, { waitUntil: "domcontentloaded" });
                            return route.fulfill({ contentType: "text/html; charset=utf-8", body: NAME_FORM });
                        }
                        if (url === HOME && method === "GET") {
                            return route.fulfill({ contentType: "text/html", body: '<a href="/member/join.html">회원등록</a>' +
                                (homePreLink ? '<a href="/member/join_step012.html">예비사업자 안내</a>' : "") });
                        }
                        if (url === JOIN && method === "GET") {
                            if (homePreLink) await new Promise(resolve => setTimeout(resolve, 100));
                            entrySnapshots.push({
                                mailboxReady: openedPages[1]?.url() === TEMP_MAIL && !openedPages[1].isClosed(),
                                nameReady: openedPages[2]?.url() === NAME_GENERATOR && !openedPages[2].isClosed(),
                                nameGenerated: nameSnapshots.length > 0,
                            });
                            if (joinRedirect) {
                                return route.fulfill({ contentType: "text/html", body: `<script>location.replace(${JSON.stringify(joinRedirectTarget)})</script>` });
                            }
                            return route.fulfill({ contentType: "text/html", body: `<a href="${relativePreLink ? "" : "/member/"}signup_email.php?target=pc_pre">예비사업자 회원등록</a>` });
                        }
                        if ([EMAIL_VERIFY, EMAIL_BUSINESS, `${EMAIL_VERIFY}&method=email`].includes(url) && method === "GET") {
                            emailPageVisits.push({ url, referer: request.headers().referer || "" });
                            if (emailMethodChoice && !url.includes("method=email")) {
                                return route.fulfill({ contentType: "text/html; charset=utf-8",
                                    body: `<p>문자 인증</p><input id="signup-phone-number"><a href="${url}&method=email" ${emailMethodDelay
                                        ? `onclick="event.preventDefault();setTimeout(() => location.href = this.href, ${emailMethodDelay});"` : ""}>이메일 인증</a>` });
                            }
                            return route.fulfill({ contentType: "text/html; charset=utf-8", body: EMAIL_SEND_FORM });
                        }
                        if (url === TEMP_MAIL && method === "GET") {
                            if (emailRequested) mailboxRefreshes++;
                            const rows = preexistingMessage || (emailRequested && deliverCode && (!refreshOnly || mailboxRefreshes > 0))
                                ? deliveredRows() : "";
                            return route.fulfill({ contentType: "text/html; charset=utf-8", body: inboxForm({ rows,
                                address: emailRequested && changeMailboxAddress ? "changed-address@fixture-mail.test" : VERIFIED_EMAIL,
                                loading: !emailRequested, duplicateControls: duplicateMailboxControls, legacyInbox, adMode, refreshButton }) });
                        }
                        if (new URL(url).origin === "https://tmailor.com" &&
                            (new URL(url).pathname === "/ko/inbox" || new URL(url).pathname.startsWith("/ko/mail/")) && method === "GET") {
                            const parsed = new URL(url);
                            const id = parsed.pathname === "/ko/inbox" ? parsed.searchParams.get("emailid") : parsed.pathname.split("/").at(-1);
                            assert.equal(request.frame().page(), openedPages[1], "message details reuse the mailbox tab");
                            assert.ok(["too-many-digits", "new-code"].includes(id), "a same-site inbox link must open its message detail");
                            mailDetailVisits.push(id);
                            return route.fulfill({ contentType: "text/html; charset=utf-8", body:
                                `<h1 id="read-page-h1">[천유닷컴] 인증번호 ${id === "too-many-digits" ? "1234567" : EMAIL_CODE} · 회원가입</h1>` });
                        }
                        if (url === EMAIL_VERIFY && method === "POST") {
                            const values = new URLSearchParams(request.postData());
                            emailBodies.push(Object.fromEntries(values));
                            if (values.get("action") === "send") {
                                assert.equal(values.get("email"), VERIFIED_EMAIL);
                                assert.equal(mailCopyClicks, 1, "copy is clicked once before sending the verification request");
                                emailRequested = true;
                                const mailbox = openedPages[1];
                                await mailbox.evaluate(({ rows, changeAddress }) => {
                                    setTimeout(() => {
                                        if (changeAddress) {
                                            document.querySelector('input[data-mailbox="desktop"]').value = "changed-address@fixture-mail.test";
                                        } else document.querySelector("#inboxs, #inbox").insertAdjacentHTML("beforeend", rows);
                                    }, 150);
                                }, { rows: deliverCode && !refreshOnly && !preexistingMessage ? deliveredRows() : "", changeAddress: changeMailboxAddress });
                                onEmailSent();
                                return route.fulfill({ contentType: "text/html; charset=utf-8", body: EMAIL_CODE_FORM });
                            }
                            assert.equal(values.get("action"), "verify");
                            assert.equal(values.get("code"), EMAIL_CODE);
                            assert.ok(mailDetailVisits.includes("new-code"), "a masked list subject cannot supply the verification code");
                            return route.fulfill({ contentType: "text/html", body: '<script>location.replace("/member/join_step012.html")</script>' });
                        }
                        if (new URL(url).origin + new URL(url).pathname === POSTCODE && method === "GET") {
                            const query = new URL(url).searchParams.get("region_name") || "";
                            assert.match(query, /^(?:\d{5})?$/);
                            if (query) postalQueries.push(query);
                            if (closePostcodePopup) {
                                return route.fulfill({ contentType: "text/html", body: `<script>
                                    parent.postMessage({type:'fixture-close-postcode'}, '${SIGNUP_ORIGIN}');
                                </script>` });
                            }
                            return route.fulfill({ contentType: "text/html; charset=utf-8", body: postalForm(query, postalQueries.length >= 2) });
                        }
                        if (url === SIGNUP && method === "GET") {
                            const body = FORM.replace(
                                "window.fixtureDuplicateFirst = false;",
                                `window.fixtureDuplicateFirst = ${duplicateFirstId};`,
                            ).replace("window.fixtureBlockSubmission = false;", `window.fixtureBlockSubmission = ${blockSubmission};`);
                            return route.fulfill({ contentType: "text/html; charset=utf-8", body });
                        }
                        if (url === SIGNUP && method === "POST") {
                            signupBodies.push(request.postData());
                            if (submitAlert) {
                                return route.fulfill({ contentType: "text/html; charset=utf-8",
                                    body: `<script>alert(${JSON.stringify(submitAlert)});location.replace(${JSON.stringify(EMAIL_VERIFY)});</script>` });
                            }
                            return route.fulfill({
                                contentType: "text/html",
                                body: '<script>location.replace("/member/join_step023.html?inname=fixture")</script>',
                            });
                        }
                        if (url === COMPLETE) {
                            return route.fulfill({ contentType: "text/html", body: "<h1>가입 완료</h1>" });
                        }
                        return route.abort();
                    });
                    return {
                        async newPage() {
                            const page = await context.newPage();
                            openedPages.push(page);
                            if (openedPages.length === 2) {
                                await page.exposeBinding("recordMailCopy", () => { mailCopyClicks++; });
                                await page.exposeBinding("recordAdClose", () => { adCloses++; });
                            }
                            if (openedPages.length === 3) {
                                await page.exposeBinding("recordNameGeneration", async () => {
                                    const signup = openedPages[0];
                                    nameSnapshots.push({
                                        pageUrls: openedPages.map(page => page.url()),
                                        pagesOpen: openedPages.map(page => !page.isClosed()),
                                        verified: emailBodies.some(values => values.action === "verify" && values.code === EMAIL_CODE),
                                        signupNameBefore: signup && !signup.isClosed()
                                            ? await signup.evaluate(() => document.querySelector('#inMname')?.value ?? null) : null,
                                    });
                                });
                            }
                            if (openedPages.length === 1) onPage(page);
                            return page;
                        },
                    };
                },
            };
        },
    };
    return {
        browserType, pageReady, adReady, requests, postalQueries, signupBodies, emailBodies, emailPageVisits, emailSent, openedPages, nameSnapshots, entrySnapshots,
        get contextOptions() { return contextOptions; },
        get contextCount() { return contextCount; },
        get browserClosed() { return browserClosed; },
        get mailCopyClicks() { return mailCopyClicks; },
        get adCloses() { return adCloses; },
        get mailboxRefreshes() { return mailboxRefreshes; },
        mailDetailVisits,
    };
}

async function preparedPage(fixture, run) {
    const page = await Promise.race([fixture.pageReady, run.then(() => {
        throw new Error("가입 양식을 열기 전에 종료했습니다.");
    })]);
    await Promise.race([page.waitForFunction(() => document.querySelector("#inMpw2")?.value &&
        document.querySelector("#inMaddr1")?.value), run.then(() => {
        throw new Error("주소 자동 입력을 끝내기 전에 종료했습니다.");
    })]);
    return page;
}

test("signup rejects absent or malformed proxies before launching any site", async () => {
    let launches = 0;
    const browserType = { launch: async () => { launches++; throw new Error("Unexpected browser launch"); } };
    for (const proxy of [undefined, {}, { server: " " }, { server: "file:///tmp/proxy" }, { server: "http://proxy.test", username: "user" }]) {
        await assert.rejects(runTestAccountSignup([], { browserType, proxy }), /프록시/);
    }
    assert.equal(launches, 0);
});

test("three signup tabs stay open while email verification finishes before name generation and form input", { timeout: 15000 }, async t => {
    const fixture = fixtureBrowser();
    const proxy = { server: "http://127.0.0.1:8080", username: "proxy-user", password: "proxy-password" };
    const run = runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal, proxy });
    const { id, pw } = await run;
    assert.match(id, /^[a-z]{3,6}\d{1,3}$/);
    const groups = pw.match(/[a-z]+|\d+|[!@#$%]+/g);
    assert.equal(groups.join(""), pw);
    assert.equal(groups.length, 3);
    assert.equal(groups.filter(group => /^[a-z]{4,6}$/.test(group)).length, 1);
    assert.equal(groups.filter(group => /^\d{2,4}$/.test(group)).length, 1);
    assert.equal(groups.filter(group => /^[!@#$%]{2}$/.test(group)).length, 1);

    assert.equal(fixture.signupBodies.length, 1);
    const submitted = new URLSearchParams(fixture.signupBodies[0]);
    assert.equal(submitted.get("inMid2"), id);
    assert.equal(submitted.get("inMpw1"), pw);
    assert.equal(submitted.get("inMpw2"), pw);
    assert.equal(submitted.get("inMname"), "이름테스트");
    assert.equal(submitted.get("inMTEL1"), "010");
    assert.match(submitted.get("inMTEL2"), /^\d{4}$/);
    assert.match(submitted.get("inMTEL3"), /^\d{4}$/);
    assert.equal(submitted.get("inMHP1"), submitted.get("inMTEL1"));
    assert.equal(submitted.get("inMHP2"), submitted.get("inMTEL2"));
    assert.equal(submitted.get("inMHP3"), submitted.get("inMTEL3"));
    assert.equal(submitted.get("inMemail1"), VERIFIED_EMAIL.split("@")[0]);
    assert.equal(submitted.get("inMemail2"), VERIFIED_EMAIL.split("@")[1]);
    assert.equal(submitted.get("chkTerm"), "on");
    assert.equal(submitted.get("chkPrivacy"), "on");
    assert.equal(submitted.get("inMpost"), fixture.postalQueries[1]);
    assert.equal(submitted.get("inMaddr1"), FIRST_ADDRESS);
    assert.equal(submitted.get("fixtureIdCheckCount"), "1");
    assert.equal(fixture.requests.filter(request => request.method === "POST").length, 3);
    assert.deepEqual(fixture.emailBodies, [{ email: VERIFIED_EMAIL, action: "send" }, { code: EMAIL_CODE, action: "verify" }]);
    assert.deepEqual(fixture.contextOptions, { proxy });
    assert.equal(fixture.contextCount, 1);
    assert.equal(fixture.openedPages.length, 3, "signup, mailbox, and name use three pages of the existing proxy context");
    assert.deepEqual(fixture.nameSnapshots, [{
        pageUrls: [SIGNUP, MAIL_DETAIL, NAME_GENERATOR],
        pagesOpen: [true, true, true],
        verified: true,
        signupNameBefore: "",
    }]);
    assert.deepEqual(fixture.requests.slice(0, 5), [HOME, TEMP_MAIL, NAME_GENERATOR, JOIN, EMAIL_VERIFY]
        .map(url => ({ url, method: "GET" })));
    assert.equal(fixture.mailCopyClicks, 1);
    assert.deepEqual(fixture.mailDetailVisits, ["new-code"]);
    assert.equal(fixture.requests.some(({ url }) => /temp-mail\.org|moakt\.com|outside\.fixture\.test/.test(url)), false);
    assert.deepEqual(fixture.entrySnapshots, [{ mailboxReady: true, nameReady: true, nameGenerated: false }]);
    assert.equal(fixture.postalQueries.length, 2);
    assert.notEqual(fixture.postalQueries[0], fixture.postalQueries[1]);
    for (const code of fixture.postalQueries) {
        assert.match(code, /^\d{5}$/);
        assert.ok(Number(code) >= 1000 && Number(code) <= 63999, code);
    }
});

test("signup shares one DataImpulse sticky session across verification and final submission", { timeout: 15000 }, async t => {
    const fixture = fixtureBrowser();
    const proxy = { server: "http://gw.dataimpulse.com:823", username: "fixture__cr.kr", password: "fixture-proxy-password" };
    await runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal, proxy });
    const selected = fixture.contextOptions.proxy;
    assert.equal(new URL(selected.server).hostname, "gw.dataimpulse.com");
    assert.ok(Number(new URL(selected.server).port) >= 10000 && Number(new URL(selected.server).port) <= 20000);
    assert.equal(selected.username, "fixture__cr.kr;sessttl.60");
    assert.equal(selected.password, proxy.password);
    assert.equal(fixture.contextCount, 1);
    assert.equal(fixture.openedPages.length, 3);
    assert.deepEqual(fixture.emailBodies.map(value => value.action), ["send", "verify"]);
    assert.equal(fixture.signupBodies.length, 1);
});

test("Tmailor opens the first inbox link and skips an invalid seven-digit code before using the next link", { timeout: 15000 }, async t => {
    const fixture = fixtureBrowser({ badCodeFirst: true });
    await runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal });
    assert.equal(fixture.mailCopyClicks, 1);
    assert.deepEqual(fixture.mailDetailVisits, ["too-many-digits", "new-code"]);
    assert.ok(fixture.requests.filter(({ url }) => url === TEMP_MAIL).length >= 2);
    assert.equal(fixture.openedPages.length, 3);
    assert.deepEqual(fixture.emailBodies, [{ email: VERIFIED_EMAIL, action: "send" }, { code: EMAIL_CODE, action: "verify" }]);
    assert.equal(fixture.signupBodies.length, 1);
});

test("Tmailor opens a localized message link without sender, classes, or emailid metadata", { timeout: 15000 }, async t => {
    const fixture = fixtureBrowser({ alternateMailPath: true });
    await runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal });
    assert.deepEqual(fixture.mailDetailVisits, ["new-code"]);
    assert.ok(fixture.requests.some(({ url }) => url === "https://tmailor.com/ko/mail/new-code"));
    assert.equal(fixture.signupBodies.length, 1);
});

test("Tmailor clicks an inbox link that already exists instead of excluding the initial snapshot", { timeout: 15000 }, async t => {
    const fixture = fixtureBrowser({ preexistingMessage: true });
    await runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal });
    assert.deepEqual(fixture.mailDetailVisits, ["new-code"]);
    assert.equal(fixture.mailboxRefreshes, 0);
    assert.equal(fixture.signupBodies.length, 1);
});

for (const refreshButton of [true, false]) {
    test(`Tmailor refreshes an empty inbox using ${refreshButton ? "the visible button" : "page reload"} until a message link appears`, { timeout: 15000 }, async t => {
        const fixture = fixtureBrowser({ refreshOnly: true, refreshButton });
        await runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal });
        assert.equal(fixture.mailboxRefreshes, 1);
        assert.deepEqual(fixture.mailDetailVisits, ["new-code"]);
        assert.equal(fixture.mailCopyClicks, 1);
        assert.equal(fixture.signupBodies.length, 1);
    });
}

test("Tmailor still reads the legacy inbox id when no advertisement is present", { timeout: 15000 }, async t => {
    const fixture = fixtureBrowser({ legacyInbox: true });
    await runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal });
    assert.deepEqual(fixture.mailDetailVisits, ["new-code"]);
    assert.equal(fixture.adCloses, 0);
    assert.equal(fixture.requests.some(({ url }) => url === AD_OUTER || url === AD_INNER), false);
    assert.equal(fixture.signupBodies.length, 1);
});

for (const adMode of ["after-link", "before-copy"]) {
    test(`Tmailor closes a nested cross-origin advertisement ${adMode} and continues in the same mailbox tab`, { timeout: 15000 }, async t => {
        const fixture = fixtureBrowser({ adMode, adCloseDelay: 800,
            adDismissId: adMode === "before-copy" ? "dismiss-button-element" : "dismiss-button" });
        await runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal });
        assert.equal(fixture.adCloses, 1);
        assert.equal(fixture.requests.filter(({ url }) => url === AD_OUTER).length, 1);
        assert.equal(fixture.requests.filter(({ url }) => url === AD_INNER).length, 1);
        assert.equal(fixture.requests.some(({ url }) => url.startsWith("https://advertiser.fixture.test/")), false);
        assert.deepEqual(fixture.mailDetailVisits, ["new-code"]);
        assert.equal(fixture.contextCount, 1);
        assert.equal(fixture.openedPages.length, 3);
        assert.equal(fixture.mailCopyClicks, 1);
        assert.equal(fixture.signupBodies.length, 1);
    });
}

test("canceling while the interstitial close control is unavailable stops mailbox watching and closes every signup tab", { timeout: 15000 }, async t => {
    const fixture = fixtureBrowser({ adMode: "after-link", adCloseDelay: 60000 });
    const controller = new AbortController();
    const run = runFixtureSignup([], { browserType: fixture.browserType, signal: AbortSignal.any([controller.signal, t.signal]) });
    await Promise.race([fixture.adReady, run.then(() => { throw new Error("광고가 열리기 전에 종료했습니다."); })]);
    const stoppedAt = performance.now();
    controller.abort();
    assert.deepEqual(await run, { canceled: true });
    assert.ok(performance.now() - stoppedAt < 3000, "ad watching must stop without waiting for the delayed close control");
    assert.equal(fixture.adCloses, 0);
    assert.equal(fixture.browserClosed, true);
    assert.ok(fixture.openedPages.every(page => page.isClosed()));
    assert.deepEqual(fixture.emailBodies.map(values => values.action), ["send"]);
    assert.deepEqual(fixture.mailDetailVisits, []);
    assert.deepEqual(fixture.signupBodies, []);
});

for (const duplicates of ["copy", "all", "visible"]) {
    test(`Tmailor completes signup when ${duplicates} controls have duplicate desktop and mobile selectors`, { timeout: 15000 }, async t => {
        const fixture = fixtureBrowser({ duplicateMailboxControls: duplicates });
        await runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal });
        assert.equal(fixture.mailCopyClicks, 1);
        assert.deepEqual(fixture.emailBodies, [{ email: VERIFIED_EMAIL, action: "send" }, { code: EMAIL_CODE, action: "verify" }]);
        assert.equal(fixture.signupBodies.length, 1);
    });
}

test("a site environment-rejection alert after HTTP 200 submission never becomes a successful account", { timeout: 15000 }, async t => {
    const message = "접속 환경이 바뀌어 가입 화면을 새로 열어야 합니다. 가입 화면을 다시 열어 주세요.";
    const fixture = fixtureBrowser({ submitAlert: message });
    await assert.rejects(runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal }), error => {
        assert.ok(error.message.includes(message));
        return true;
    });
    assert.equal(fixture.signupBodies.length, 1);
    assert.equal(fixture.browserClosed, true);
    assert.equal(fixture.requests.some(({ url }) => url === COMPLETE), false);
});

test("signup waits for the registration page before selecting a pre-registration link", { timeout: 15000 }, async t => {
    const fixture = fixtureBrowser({ homePreLink: true });
    await runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal });
    const verifiedAt = fixture.requests.findIndex(({ url, method }) => url === EMAIL_VERIFY && method === "POST");
    const formAt = fixture.requests.findIndex(({ url, method }) => url === SIGNUP && method === "GET");
    assert.ok(verifiedAt >= 0 && formAt > verifiedAt);
    assert.equal(fixture.signupBodies.length, 1);
});

test("signup accepts an immediate JavaScript redirect from join.html to email verification", { timeout: 15000 }, async t => {
    const fixture = fixtureBrowser({ joinRedirect: true });
    const result = await runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal });
    assert.equal(fixture.signupBodies.length, 1);
    assert.equal(new URLSearchParams(fixture.signupBodies[0]).get("inMid"), result.id);
    assert.equal(fixture.requests.filter(({ url, method }) => url === TEMP_MAIL && method === "GET").length, 1);
    assert.deepEqual(fixture.entrySnapshots, [{ mailboxReady: true, nameReady: true, nameGenerated: false }]);
    assert.deepEqual(fixture.nameSnapshots[0].pageUrls, [SIGNUP, MAIL_DETAIL, NAME_GENERATOR]);
    assert.deepEqual(fixture.nameSnapshots[0].pagesOpen, [true, true, true]);
});

test("signup switches the business email verification redirect to the pre-business flow before sending a code", { timeout: 15000 }, async t => {
    const fixture = fixtureBrowser({ joinRedirect: true, joinRedirectTarget: EMAIL_BUSINESS });
    const result = await runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal });
    assert.deepEqual(fixture.emailPageVisits.map(({ url }) => url), [EMAIL_BUSINESS, EMAIL_VERIFY]);
    assert.equal(fixture.emailPageVisits[1].referer, EMAIL_BUSINESS);
    assert.deepEqual(fixture.emailBodies, [{ email: VERIFIED_EMAIL, action: "send" }, { code: EMAIL_CODE, action: "verify" }]);
    assert.equal(fixture.signupBodies.length, 1);
    assert.equal(new URLSearchParams(fixture.signupBodies[0]).get("inMid"), result.id);
    assert.deepEqual(fixture.nameSnapshots[0].pageUrls, [SIGNUP, MAIL_DETAIL, NAME_GENERATOR]);
    assert.deepEqual(fixture.nameSnapshots[0].pagesOpen, [true, true, true]);
});

test("signup selects email verification when the site initially offers SMS verification", { timeout: 15000 }, async t => {
    const fixture = fixtureBrowser({ joinRedirect: true, joinRedirectTarget: EMAIL_BUSINESS, emailMethodChoice: true });
    await runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal });
    assert.deepEqual(fixture.emailPageVisits.map(value => value.url), [EMAIL_BUSINESS, EMAIL_VERIFY, `${EMAIL_VERIFY}&method=email`]);
    assert.deepEqual(fixture.emailBodies.map(value => value.action), ["send", "verify"]);
    assert.equal(fixture.signupBodies.length, 1);
});

test("signup waits for delayed email navigation after clicking the SMS screen's email link", { timeout: 15000 }, async t => {
    const fixture = fixtureBrowser({ joinRedirect: true, emailMethodChoice: true, emailMethodDelay: 200 });
    await runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal });
    assert.deepEqual(fixture.emailPageVisits.map(value => value.url), [EMAIL_VERIFY, `${EMAIL_VERIFY}&method=email`]);
    assert.deepEqual(fixture.emailBodies.map(value => value.action), ["send", "verify"]);
    assert.equal(fixture.signupBodies.length, 1);
});

test("signup follows a document-relative pre-registration email link", { timeout: 15000 }, async t => {
    const fixture = fixtureBrowser({ relativePreLink: true });
    await runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal });
    assert.equal(fixture.signupBodies.length, 1);
    assert.deepEqual(fixture.emailBodies.map(values => values.action), ["send", "verify"]);
    assert.deepEqual(fixture.entrySnapshots, [{ mailboxReady: true, nameReady: true, nameGenerated: false }]);
});

test("signup continues when the user already opened email verification while the other tabs initialize", { timeout: 15000 }, async t => {
    const fixture = fixtureBrowser({ manualEmailEntry: true });
    await runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal });
    assert.equal(fixture.signupBodies.length, 1);
    assert.equal(fixture.requests.filter(({ url, method }) => url === EMAIL_VERIFY && method === "GET").length, 1);
    assert.equal(fixture.requests.filter(({ url }) => url === JOIN).length, 0, "an already-open email verification page is not restarted");
    assert.deepEqual(fixture.nameSnapshots, [{
        pageUrls: [SIGNUP, MAIL_DETAIL, NAME_GENERATOR],
        pagesOpen: [true, true, true],
        verified: true,
        signupNameBefore: "",
    }]);
});

test("signup selects the pre-business target when the user already opened business email verification", { timeout: 15000 }, async t => {
    const fixture = fixtureBrowser({ manualEmailEntry: true, manualEmailTarget: EMAIL_BUSINESS });
    await runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal });
    assert.equal(fixture.signupBodies.length, 1);
    assert.equal(fixture.requests.filter(({ url }) => url === JOIN).length, 0, "an already-open business verification page does not require a missing home link");
    assert.deepEqual(fixture.emailPageVisits.map(({ url }) => url), [EMAIL_BUSINESS, EMAIL_VERIFY]);
    assert.equal(fixture.emailPageVisits[1].referer, EMAIL_BUSINESS);
    assert.deepEqual(fixture.emailBodies.map(values => values.action), ["send", "verify"]);
    assert.deepEqual(fixture.nameSnapshots[0].pageUrls, [SIGNUP, MAIL_DETAIL, NAME_GENERATOR]);
    assert.deepEqual(fixture.nameSnapshots[0].pagesOpen, [true, true, true]);
});

test("an already-used ID is replaced and checked again before submission", { timeout: 15000 }, async t => {
    const fixture = fixtureBrowser({ duplicateFirstId: true });
    const result = await runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal });
    const submitted = new URLSearchParams(fixture.signupBodies[0]);
    assert.equal(submitted.get("fixtureIdCheckCount"), "2");
    assert.equal(submitted.get("inMid2"), result.id);
    assert.equal(submitted.get("inMemail1"), VERIFIED_EMAIL.split("@")[0]);
    assert.equal(submitted.get("inMemail2"), VERIFIED_EMAIL.split("@")[1]);
});

test("canceling while waiting for verification closes the signup and mailbox without a registration POST", { timeout: 15000 }, async t => {
    const fixture = fixtureBrowser({ deliverCode: false });
    const controller = new AbortController();
    const run = runFixtureSignup([], { browserType: fixture.browserType, signal: AbortSignal.any([controller.signal, t.signal]) });
    await Promise.race([fixture.emailSent, run.then(() => { throw new Error("인증번호 발송 전에 종료했습니다."); })]);
    controller.abort();
    assert.deepEqual(await run, { canceled: true });
    assert.equal(fixture.browserClosed, true);
    assert.equal(fixture.openedPages.length, 3);
    assert.ok(fixture.openedPages.every(page => page.isClosed()));
    assert.deepEqual(fixture.nameSnapshots, [], "name generation never starts before verification succeeds");
    assert.deepEqual(fixture.signupBodies, []);
    assert.equal(fixture.emailBodies.length, 1);
});

test("a changed Tmailor mailbox stops verification before using another address's messages", { timeout: 15000 }, async t => {
    const fixture = fixtureBrowser({ changeMailboxAddress: true, duplicateMailboxControls: "all" });
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "signup-diagnostics-test-"));
    t.after(async () => {
        assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
        assert.ok(path.basename(directory).startsWith("signup-diagnostics-test-"));
        await fs.rm(directory, { recursive: true, force: true });
    });
    const proxy = { server: FIXTURE_PROXY.server, username: "sensitive-proxy-user", password: "sensitive-proxy-password" };
    await assert.rejects(runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal, proxy, diagnosticDirectory: directory }), error => {
        assert.match(error.message, /인증번호 수신 대기/);
        assert.ok(error.message.includes(directory));
        return true;
    });
    assert.equal(fixture.mailCopyClicks, 1);
    assert.deepEqual(fixture.mailDetailVisits, []);
    assert.deepEqual(fixture.emailBodies, [{ email: VERIFIED_EMAIL, action: "send" }]);
    assert.deepEqual(fixture.signupBodies, []);
    assert.deepEqual(fixture.nameSnapshots, []);
    assert.equal(fixture.browserClosed, true);
    const files = await fs.readdir(directory);
    assert.equal(files.length, 1);
    assert.match(files[0], /^signup-.*\.jsonl$/);
    const raw = await fs.readFile(path.join(directory, files[0]), "utf8");
    const records = raw.trim().split("\n").map(line => JSON.parse(line));
    const failed = records.find(record => record.event === "signup.failed");
    assert.equal(failed.details.phase, "가입 이메일 인증번호 수신 대기");
    assert.equal(failed.details.signup.url, EMAIL_VERIFY.split("?")[0]);
    assert.deepEqual(failed.details.signup.controls, { emailInput: { total: 0, visible: 0 }, codeInput: { total: 1, visible: 1 } });
    assert.equal(failed.details.email.url, TEMP_MAIL);
    assert.deepEqual(failed.details.email.controls, { address: { total: 2, visible: 1 }, copyButton: { total: 2, visible: 1 }, messages: { total: 0, visible: 0 } });
    assert.ok(records.some(record => record.event === "signup.phase" && record.details.phase === "임시 이메일 주소 복사"));
    for (const secret of [VERIFIED_EMAIL, "changed-address@fixture-mail.test", proxy.username, proxy.password]) {
        assert.equal(raw.includes(secret), false, "diagnostics contain paths and counts, never form values or proxy credentials");
    }
});

test("closing or visiting the completion URL without submitting cannot produce a saved account", { timeout: 15000 }, async t => {
    const cancelFixture = fixtureBrowser();
    const cancelController = new AbortController();
    const canceled = runFixtureSignup([], { browserType: cancelFixture.browserType, signal: cancelController.signal });
    await cancelFixture.pageReady;
    cancelController.abort();
    assert.deepEqual(await canceled, { canceled: true });

    const visitFixture = fixtureBrowser({ blockSubmission: true });
    const visit = runFixtureSignup([], { browserType: visitFixture.browserType, signal: t.signal });
    const visitPage = await preparedPage(visitFixture, visit);
    await visitPage.locator('#btnJoin[data-clicked="yes"]').waitFor({ timeout: 5000 });
    const rejected = assert.rejects(visit, /가입 제출 및 완료 확인/);
    await visitPage.goto(COMPLETE).catch(error => {
        if (!visitPage.isClosed()) throw error;
    });
    await rejected;
});

test("an unavailable address popup leaves the signup page open with manual lookup instructions", { timeout: 15000 }, async t => {
    const fixture = fixtureBrowser({ closePostcodePopup: true });
    const run = runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal });
    const page = await fixture.pageReady;
    try {
        await page.getByRole("status").getByText("주소를 자동으로 선택하지 못했습니다.", { exact: false }).waitFor({ timeout: 10000 });
        assert.equal(await page.locator("#inMpost").inputValue(), "");
        assert.equal(await page.locator("#inMaddr1").inputValue(), "");
        assert.ok(await page.locator("#inMid").inputValue());
        assert.equal(fixture.signupBodies.length, 0);
    } finally {
        await page.close();
    }
    assert.deepEqual(await run, { canceled: true });
});

test("completed signups appear in registered accounts, including multiple accounts on the same Korean date", async t => {
    const browser = await chromium.launch({ headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const defaults = require("../src/config").getPublicDefaults({}, "fixture-output");
    await page.route("**/*", async route => {
        const url = new URL(route.request().url());
        if (url.origin !== "https://collector.invalid") return route.abort();
        const filename = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
        if (!/^[\w.-]+$/.test(filename)) return route.fulfill({ status: 404 });
        await route.fulfill({ path: path.join(__dirname, "../public", filename) });
    });
    await page.clock.setFixedTime(new Date("2026-11-12T15:05:00Z"));
    await page.addInitScript(defaults => {
        let count = 0;
        window.signupProxySelections = [];
        window.collectorApp = {
            getBrands: async () => ({ brands: [], recent: [], used: 0, remaining: 10, limit: 10 }),
            getDefaults: async () => ({ ...defaults, app: { version: "fixture" } }),
            getState: async () => ({ runs: [], activeRuns: [], shipping: {} }),
            getCredentialProfiles: async () => ({
              proxies: [{ id: "signup-proxy", name: "가입 프록시", includeInRotation: true }],
              openAiKeys: [], shippingAccounts: [],
            }),
            getUploadApiSettings: async () => ({ uploadApiUrl: "https://fixture.invalid/" }),
            getCollectionUploadLogs: async () => ({ items: [], page: 1, totalPages: 1, totalCount: 0 }),
            onStateChanged: () => () => {},
            runTestAccountSignup: async input => {
              window.signupProxySelections.push(input?.proxyProfileId || "");
              return { id: `signup${++count}`, pw: "fixture-registered-pw" };
            },
        };
    }, defaults);
    await page.goto("https://collector.invalid/");
    await page.waitForFunction(() => Array.from(
      document.querySelector("#cheonyuProxyProfileSelect")?.options || [],
    ).some(option => option.value === "signup-proxy"));
    await page.locator("#cheonyuProxyProfileSelect").selectOption("signup-proxy");
    await page.locator('[data-view="settings"]').click();
    for (const loginId of ["signup1", "signup2"]) {
        await page.locator("#runTestAccountSignupButton").click();
        await page.locator("#testAccountSignupStatus").filter({ hasText: loginId }).waitFor();
    }
    assert.deepEqual(await page.evaluate(() => window.signupProxySelections), ["signup-proxy", "signup-proxy"]);
    await page.reload();
    await page.locator('[data-view="settings"]').click();
    await page.locator("#openAccountManagerButton").click();
    assert.deepEqual(await page.locator("#accountList .account-item strong").allTextContents(),
        ["천유_261113", "천유_261113"]);
    const select = page.locator("#accountSelect option");
    assert.deepEqual((await select.allTextContents()).slice(1),
        ["천유_261113 (signup1)", "천유_261113 (signup2)"]);
    await page.locator("#closeAccountManagerButton").click();
    await page.locator('[data-view="lifecycle-collection"]').click();
    assert.deepEqual((await page.locator("#lifecycleAccount option").allTextContents()).slice(1),
        ["천유_261113 (signup1)", "천유_261113 (signup2)"]);
    const accounts = await page.evaluate(() => JSON.parse(localStorage.getItem("mall-collector-accounts-v1")));
    assert.deepEqual(accounts.map(({ loginId, password }) => ({ loginId, password })), [
        { loginId: "signup1", password: "fixture-registered-pw" },
        { loginId: "signup2", password: "fixture-registered-pw" },
    ]);
});

test("confirmed passwords are encrypted in JSON and legacy local accounts remain readable", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mall-test-accounts-"));
    try {
        const legacy = createTestAccountStore(dir);
        const old = await legacy.add({ id: "local2", pw: "legacy-test-password" });
        const safeStorage = {
            isEncryptionAvailable: () => true,
            encryptString: text => Buffer.from(text).reverse(),
            decryptString: buffer => Buffer.from(buffer).reverse().toString(),
        };
        const store = createTestAccountStore(dir, { safeStorage });
        store.assertCanStoreRealAccount();
        const pw = "fixture-confirmed-password";
        const saved = await store.add({ id: "confirmed7", pw }, { encryptPassword: true });
        const raw = await fs.readFile(path.join(dir, "test-accounts.json"), "utf8");
        assert.equal(raw.includes(pw), false);
        const reopened = createTestAccountStore(dir, { safeStorage });
        assert.deepEqual(await reopened.list(), [old, saved]);
        assert.deepEqual(await reopened.remove(saved.key), [old]);
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
});
