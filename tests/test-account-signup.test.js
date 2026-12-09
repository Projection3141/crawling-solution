process.env.PLAYWRIGHT_BROWSERS_PATH ||= "0";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { chromium } = require("rebrowser-playwright");
const { runTestAccountSignup } = require("../electron/test-account-signup");
const { createTestAccountStore } = require("../electron/test-account-store");
const { ensureDataImpulseTaskProxy } = require("../src/utils/collection-proxy");

const NAME_GENERATOR = new URL("https://fanmooz.com/현대-이름생성기/").href;
const HOME = "https://cheonyu.com/";
const JOIN = "https://cheonyu.com/member/join.html";
const EMAIL_VERIFY = "https://cheonyu.com/member/signup_email.php?target=pc_pre";
const EMAIL_BUSINESS = "https://cheonyu.com/member/signup_email.php?target=pc_business";
const TEMP_MAIL = "https://smailpro.com/temporary-email";
const TEMP_MAIL_ORIGIN = new URL(TEMP_MAIL).origin;
const FIXTURE_PROXY = { server: "http://proxy.fixture.test:823" };
const DATAIMPULSE_PROXY = { server: "http://gw.dataimpulse.com:823", username: "fixture__cr.kr", password: "fixture-proxy-password" };
const EGRESS_IP_URL = "https://api.ipify.org?format=json";
const FIXTURE_EGRESS_IP = "192.0.2.100";
const CHANGED_EGRESS_IP = "192.0.2.101";
const runFixtureSignup = (ids, options = {}) => runTestAccountSignup(ids, { proxy: FIXTURE_PROXY, ...options });
const VERIFIED_EMAIL = "verified-address@fixture-mail.test";
const EMAIL_CODE = "012345";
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
  window.fixtureClientSubmitAlert = "";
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
    document.querySelector('#fixturePostcodeSelections').value = JSON.stringify(event.data.selections);
  });
 </script><style>
  .ckbox label { display:inline-block; position:relative; }
  .ckbox label input { position:absolute; top:0; left:0; z-index:-1; width:1px; height:1px; opacity:.01; }
 </style><form method="post" onsubmit="if (window.fixtureClientSubmitAlert) { alert(window.fixtureClientSubmitAlert); return false; }
    return !window.fixtureBlockSubmission &&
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
  <input id="fixturePostcodeSelections" name="fixturePostcodeSelections" type="hidden">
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

function inboxForm({ address = VERIFIED_EMAIL, subject = "", loading = false, duplicateControls = "", adMode = "", refreshButton = false } = {}) {
    const copyButton = `<button @click.stop="copyTextToClipboard(email.address)"
      onclick="this.dataset.copyCount = Number(this.dataset.copyCount || 0) + 1">주소 복사</button>`;
    const duplicate = duplicateControls ? `<li ${duplicateControls === "visible" ? "" : "hidden"}>
      ${duplicateControls === "copy" ? "" : `<div x-text="email.address">${address}</div>`}${copyButton}</li>` : "";
    return `<!doctype html><ul>
      <li><div id="fixture-mail-address" x-text="email.address">${loading ? "" : address}</div>${copyButton}</li>
      ${duplicate}</ul>
      ${refreshButton ? `<button onclick="location.href='${TEMP_MAIL}'">새로고침</button>` : ""}
      <div class="mt-2"><div id="fixture-mail-subject" class="px-2">${subject ? `<h3 x-text="message.textSubject">${subject}</h3>` : ""}</div></div>
      <script>
        window.fixtureSetSubject = subject => {
          const heading = document.createElement('h3');
          heading.setAttribute('x-text', 'message.textSubject');
          heading.textContent = subject;
          document.querySelector('#fixture-mail-subject').replaceChildren(heading);
        };
        window.fixtureShowAd = () => {
          if (document.getElementById('fixture-ad-overlay')) return;
          history.replaceState(null, '', '#google_vignette');
          const frame = document.createElement('iframe');
          frame.id = 'fixture-ad-overlay'; frame.src = '${AD_OUTER}';
          frame.style = 'position:fixed;inset:0;width:100vw;height:100vh;border:0;z-index:2147483647;background:white';
          document.body.append(frame);
        };
        addEventListener('message', event => {
          if (event.origin !== '${new URL(AD_OUTER).origin}' || event.data?.type !== 'fixture-dismiss-ad') return;
          window.recordAdClose(); document.getElementById('fixture-ad-overlay')?.remove();
          history.replaceState(null, '', '${TEMP_MAIL}');
          if (window.fixturePendingSubject) window.fixtureSetSubject(window.fixturePendingSubject);
        });
        ${adMode === "before-copy" ? "window.fixtureShowAd();" : ""}
        ${loading ? `setTimeout(() => { document.querySelector('#fixture-mail-address').textContent = '${address}'; }, 150);` : ""}
      </script>`;
}

function postalForm({ query, hasResults, enterOnly, inertFirstAddress }) {
    const guide = query ? "" : "<p>아래와 같은 조합으로 검색을 하시면 더욱 정확한 결과가 검색됩니다.</p>";
    const selectAddress = `if (!event.isTrusted) return;
        event.preventDefault();
        const selections = window.fixturePostcodeSelections ??= [];
        const address = this.textContent;
        selections.push(address);
        if (this.hasAttribute('data-inert')) { this.closest('li').remove(); return; }
        parent.postMessage({type:'fixture-address-selected',postcode:'${query}',address,selections}, '${SIGNUP_ORIGIN}')`;
    const nonAddressButtons = inertFirstAddress ? `<li>
        <button type="button" class="link_post" disabled>선택 불가</button>
        <button type="button" class="link_post link_english" onclick="${selectAddress}">영문 주소 보기</button>
        <button type="button" class="link_post link_btn_map" onclick="${selectAddress}">지도 보기</button>
        <button type="button" class="link_post" onclick="${selectAddress}">선택 안함</button>
      </li>` : "";
    const result = hasResults
        ? `<ul class="list_post">${nonAddressButtons}${[FIRST_ADDRESS, SECOND_ADDRESS].map(address => `
            <li>${inertFirstAddress && address === SECOND_ADDRESS
                ? `<a href="#" class="link_post" onclick="${selectAddress}">${address}</a>`
                : `<button type="button" class="link_post" ${inertFirstAddress ? "data-inert" : ""}
                    onclick="${selectAddress}">${address}</button>`}</li>`).join("")}</ul>`
        : query ? '<div class="desc_post"><span class="emph_bold">검색결과가 없습니다.</span></div>' : "";
    const keyHandler = enterOnly ? `onkeydown="if (/^[0-9]$/.test(event.key) || event.key === 'Enter') this.form.elements.fixtureActions.value += event.key + ' ';
        if (event.key === 'Enter') { event.preventDefault(); this.form.requestSubmit(); }"` : "";
    const button = enterOnly ? 'type="button" onclick="this.form.elements.fixtureActions.value += \'click \'"' : 'type="submit"';
    return `<!doctype html><form id="searchForm" method="${enterOnly ? "post" : "get"}" action="/search">
  ${enterOnly ? '<input type="hidden" name="fixtureActions">' : ""}
  <input name="region_name" value="${query}" ${keyHandler}><button class="btn_search" ${button}>검색</button>
</form>${guide}${result}`;
}

function fixtureBrowser({ closePostcodePopup = false, postcodeEnterOnRetry = false, inertFirstAddress = false,
    duplicateFirstId = false, blockSubmission = false, deliverCode = true, submitAlert = "", clientSubmitAlert = "", signupPostUrl = SIGNUP,
    joinRedirect = false, joinRedirectTarget = EMAIL_VERIFY, relativePreLink = false, manualEmailEntry = false,
    manualEmailTarget = EMAIL_VERIFY, homePreLink = false, emailMethodChoice = false, changeMailboxAddress = false,
    badCodeFirst = false, duplicateMailboxControls = "", emailMethodDelay = 0,
    adMode = "", adCloseDelay = 600, adDismissId = "dismiss-button", localizedSubject = false,
    preexistingMessage = false, refreshOnly = false, refreshButton = false,
    egressIps = [FIXTURE_EGRESS_IP, FIXTURE_EGRESS_IP, FIXTURE_EGRESS_IP] } = {}) {
    const requests = [];
    const egressChecks = [];
    const postalQueries = [];
    const postcodeActions = [];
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
    let postcodePopups = 0;
    let emailRequested = false;
    const subject = localizedSubject ? `[천유닷컴] 인증번호： ${EMAIL_CODE} · 회원가입` : `[천유닷컴] 인증번호 ${EMAIL_CODE} · 회원가입`;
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
                                    parent.postMessage(event.data, '${TEMP_MAIL_ORIGIN}');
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
                            const visibleSubject = preexistingMessage || (emailRequested && deliverCode && (!refreshOnly || mailboxRefreshes > 0))
                                ? subject : "";
                            return route.fulfill({ contentType: "text/html; charset=utf-8", body: inboxForm({ subject: visibleSubject,
                                address: emailRequested && changeMailboxAddress ? "changed-address@fixture-mail.test" : VERIFIED_EMAIL,
                                loading: !emailRequested, duplicateControls: duplicateMailboxControls, adMode, refreshButton }) });
                        }
                        if (url === EMAIL_VERIFY && method === "POST") {
                            const values = new URLSearchParams(request.postData());
                            emailBodies.push(Object.fromEntries(values));
                            if (values.get("action") === "send") {
                                assert.equal(values.get("email"), VERIFIED_EMAIL);
                                const mailbox = openedPages[1];
                                mailCopyClicks = await mailbox.locator("button[data-copy-count]").evaluateAll(buttons =>
                                    buttons.reduce((count, button) => count + Number(button.dataset.copyCount), 0));
                                assert.equal(mailCopyClicks, 1, "copy is clicked once before sending the verification request");
                                emailRequested = true;
                                await mailbox.evaluate(({ subject, changeAddress, showAd, badCodeFirst }) => {
                                    setTimeout(() => {
                                        if (changeAddress) {
                                            document.querySelector("#fixture-mail-address").textContent = "changed-address@fixture-mail.test";
                                        } else if (showAd) {
                                            window.fixturePendingSubject = subject;
                                            window.fixtureShowAd();
                                        } else if (badCodeFirst) window.fixtureSetSubject("[천유닷컴] 인증번호 1234567 · 회원가입");
                                        else if (subject) window.fixtureSetSubject(subject);
                                    }, 150);
                                }, { subject: deliverCode && !refreshOnly && !preexistingMessage ? subject : "",
                                    changeAddress: changeMailboxAddress, showAd: adMode === "after-send", badCodeFirst });
                                onEmailSent();
                                return route.fulfill({ contentType: "text/html; charset=utf-8", body: EMAIL_CODE_FORM });
                            }
                            assert.equal(values.get("action"), "verify");
                            assert.equal(values.get("code"), EMAIL_CODE);
                            return route.fulfill({ contentType: "text/html", body: '<script>location.replace("/member/join_step012.html")</script>' });
                        }
                        if (new URL(url).origin + new URL(url).pathname === POSTCODE && ["GET", "POST"].includes(method)) {
                            const params = method === "POST" ? new URLSearchParams(request.postData()) : new URL(url).searchParams;
                            const query = params.get("region_name") || "";
                            if (method === "POST") postcodeActions.push(...params.get("fixtureActions").trim().split(" "));
                            assert.match(query, /^(?:\d{5})?$/);
                            if (query) postalQueries.push(query);
                            else postcodePopups++;
                            if (closePostcodePopup || (postcodeEnterOnRetry && postcodePopups === 1)) {
                                return route.fulfill({ contentType: "text/html", body: `<script>
                                    parent.postMessage({type:'fixture-close-postcode'}, '${SIGNUP_ORIGIN}');
                                </script>` });
                            }
                            const hasResults = postcodeEnterOnRetry ? Boolean(query) : postalQueries.length >= 2;
                            return route.fulfill({ contentType: "text/html; charset=utf-8", body: postalForm({
                                query, hasResults, enterOnly: postcodeEnterOnRetry, inertFirstAddress,
                            }) });
                        }
                        if (url === SIGNUP && method === "GET") {
                            const body = FORM.replace(
                                "window.fixtureDuplicateFirst = false;",
                                `window.fixtureDuplicateFirst = ${duplicateFirstId};`,
                            ).replace("window.fixtureBlockSubmission = false;", `window.fixtureBlockSubmission = ${blockSubmission};`)
                                .replace('window.fixtureClientSubmitAlert = "";', `window.fixtureClientSubmitAlert = ${JSON.stringify(clientSubmitAlert)};`)
                                .replace('<form method="post"', `<form method="post" action="${signupPostUrl}"`);
                            return route.fulfill({ contentType: "text/html; charset=utf-8", body });
                        }
                        if (url === signupPostUrl && method === "POST") {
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
                        request: {
                            async get(url) {
                                assert.equal(url, EGRESS_IP_URL);
                                const ip = egressIps[egressChecks.length];
                                assert.notEqual(ip, undefined, "the fixture expects at most one probe per checkpoint");
                                egressChecks.push({ pageUrl: openedPages[0]?.url(), postcodePopups, signupPosts: signupBodies.length });
                                if (ip instanceof Error) throw ip;
                                return {
                                    ok: () => ip !== null,
                                    status: () => ip === null ? 503 : 200,
                                    json: async () => ({ ip }),
                                    dispose: async () => { },
                                };
                            },
                        },
                        async newPage() {
                            const page = await context.newPage();
                            openedPages.push(page);
                            if (openedPages.length === 2) {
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
                            if (openedPages.length === 1) {
                                // The offline fixture does not need the randomized live submission delay.
                                page.waitForTimeout = () => Promise.resolve();
                                onPage(page);
                            }
                            return page;
                        },
                    };
                },
            };
        },
    };
    return {
        browserType, pageReady, adReady, requests, egressChecks, postalQueries, postcodeActions, signupBodies, emailBodies, emailPageVisits, emailSent, openedPages, nameSnapshots, entrySnapshots,
        get contextOptions() { return contextOptions; },
        get contextCount() { return contextCount; },
        get browserClosed() { return browserClosed; },
        get mailCopyClicks() { return mailCopyClicks; },
        get adCloses() { return adCloses; },
        get mailboxRefreshes() { return mailboxRefreshes; },
        get postcodePopups() { return postcodePopups; },
    };
}

async function createSignupDiagnosticDirectory(t) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "signup-diagnostics-test-"));
    t.after(async () => {
        assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
        assert.ok(path.basename(directory).startsWith("signup-diagnostics-test-"));
        await fs.rm(directory, { recursive: true, force: true });
    });
    return directory;
}

async function readSignupDiagnostics(directory) {
    const files = await fs.readdir(directory);
    assert.equal(files.length, 1);
    assert.match(files[0], /^signup-.*\.jsonl$/);
    const raw = await fs.readFile(path.join(directory, files[0]), "utf8");
    const records = raw.trim().split("\n").map(line => JSON.parse(line));
    return { raw, records };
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
        pageUrls: [SIGNUP, TEMP_MAIL, NAME_GENERATOR],
        pagesOpen: [true, true, true],
        verified: true,
        signupNameBefore: "",
    }]);
    assert.deepEqual(fixture.requests.slice(0, 5), [HOME, TEMP_MAIL, NAME_GENERATOR, JOIN, EMAIL_VERIFY]
        .map(url => ({ url, method: "GET" })));
    assert.equal(fixture.mailCopyClicks, 1);
    assert.deepEqual(fixture.requests.filter(({ url }) => new URL(url).origin === TEMP_MAIL_ORIGIN), [{ url: TEMP_MAIL, method: "GET" }]);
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
    await runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal, proxy: DATAIMPULSE_PROXY });
    const selected = fixture.contextOptions.proxy;
    assert.equal(new URL(selected.server).hostname, "gw.dataimpulse.com");
    assert.ok(Number(new URL(selected.server).port) >= 10000 && Number(new URL(selected.server).port) <= 20000);
    assert.equal(selected.username, "fixture__cr.kr;sessttl.60");
    assert.equal(selected.password, DATAIMPULSE_PROXY.password);
    assert.equal(fixture.contextCount, 1);
    assert.equal(fixture.openedPages.length, 3);
    assert.equal(fixture.egressChecks[0].pageUrl, undefined);
    assert.deepEqual(fixture.emailBodies.map(value => value.action), ["send", "verify"]);
    assert.equal(fixture.signupBodies.length, 1);
});

test("Smailpro reloads the inbox after rejecting a seven-digit subject code", { timeout: 15000 }, async t => {
    const fixture = fixtureBrowser({ badCodeFirst: true });
    await runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal });
    assert.equal(fixture.mailCopyClicks, 1);
    assert.equal(fixture.mailboxRefreshes, 1);
    assert.equal(fixture.openedPages.length, 3);
    assert.deepEqual(fixture.emailBodies, [{ email: VERIFIED_EMAIL, action: "send" }, { code: EMAIL_CODE, action: "verify" }]);
    assert.equal(fixture.signupBodies.length, 1);
});

test("Smailpro reads a localized subject with a full-width separator", { timeout: 15000 }, async t => {
    const fixture = fixtureBrowser({ localizedSubject: true });
    await runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal });
    assert.deepEqual(fixture.emailBodies, [{ email: VERIFIED_EMAIL, action: "send" }, { code: EMAIL_CODE, action: "verify" }]);
    assert.equal(fixture.signupBodies.length, 1);
});

test("Smailpro reads a subject already visible when verification begins", { timeout: 15000 }, async t => {
    const fixture = fixtureBrowser({ preexistingMessage: true });
    await runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal });
    assert.deepEqual(fixture.emailBodies, [{ email: VERIFIED_EMAIL, action: "send" }, { code: EMAIL_CODE, action: "verify" }]);
    assert.equal(fixture.mailboxRefreshes, 0);
    assert.equal(fixture.signupBodies.length, 1);
});

for (const refreshButton of [true, false]) {
    test(`Smailpro refreshes an empty inbox using ${refreshButton ? "the visible button" : "page reload"} until a subject appears`, { timeout: 15000 }, async t => {
        const fixture = fixtureBrowser({ refreshOnly: true, refreshButton });
        await runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal });
        assert.equal(fixture.mailboxRefreshes, 1);
        assert.deepEqual(fixture.emailBodies, [{ email: VERIFIED_EMAIL, action: "send" }, { code: EMAIL_CODE, action: "verify" }]);
        assert.equal(fixture.mailCopyClicks, 1);
        assert.equal(fixture.signupBodies.length, 1);
    });
}

for (const adMode of ["after-send", "before-copy"]) {
    test(`Smailpro closes a nested cross-origin advertisement ${adMode} and continues in the same mailbox tab`, { timeout: 15000 }, async t => {
        const fixture = fixtureBrowser({ adMode, adCloseDelay: 800,
            adDismissId: adMode === "before-copy" ? "dismiss-button-element" : "dismiss-button" });
        await runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal });
        assert.equal(fixture.adCloses, 1);
        assert.equal(fixture.requests.filter(({ url }) => url === AD_OUTER).length, 1);
        assert.equal(fixture.requests.filter(({ url }) => url === AD_INNER).length, 1);
        assert.equal(fixture.requests.some(({ url }) => url.startsWith("https://advertiser.fixture.test/")), false);
        assert.deepEqual(fixture.emailBodies, [{ email: VERIFIED_EMAIL, action: "send" }, { code: EMAIL_CODE, action: "verify" }]);
        assert.equal(fixture.contextCount, 1);
        assert.equal(fixture.openedPages.length, 3);
        assert.equal(fixture.mailCopyClicks, 1);
        assert.equal(fixture.signupBodies.length, 1);
    });
}

test("canceling while the interstitial close control is unavailable stops mailbox watching and closes every signup tab", { timeout: 15000 }, async t => {
    const fixture = fixtureBrowser({ adMode: "after-send", adCloseDelay: 60000 });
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
    assert.deepEqual(fixture.signupBodies, []);
});

for (const duplicates of ["copy", "all", "visible"]) {
    test(`Smailpro completes signup when ${duplicates} controls have duplicate desktop and mobile selectors`, { timeout: 15000 }, async t => {
        const fixture = fixtureBrowser({ duplicateMailboxControls: duplicates });
        await runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal });
        assert.equal(fixture.mailCopyClicks, 1);
        assert.deepEqual(fixture.emailBodies, [{ email: VERIFIED_EMAIL, action: "send" }, { code: EMAIL_CODE, action: "verify" }]);
        assert.equal(fixture.signupBodies.length, 1);
    });
}

test("signup logs matching egress IPs at the three checkpoints and records the registration POST", { timeout: 15000 }, async t => {
    const fixture = fixtureBrowser();
    const diagnosticDirectory = await createSignupDiagnosticDirectory(t);
    await runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal, diagnosticDirectory });

    assert.deepEqual(fixture.egressChecks, [
        { pageUrl: HOME, postcodePopups: 0, signupPosts: 0 },
        { pageUrl: SIGNUP, postcodePopups: 0, signupPosts: 0 },
        { pageUrl: SIGNUP, postcodePopups: 1, signupPosts: 0 },
    ]);
    assert.equal(fixture.signupBodies.length, 1);
    const { raw, records } = await readSignupDiagnostics(diagnosticDirectory);
    assert.deepEqual(records.filter(({ event }) => event === "signup.egress-ip").map(({ details }) => [details.checkpoint, details.status]), [
        ["home", "baseline"], ["email-verified", "unchanged"], ["before-submit", "unchanged"],
    ]);
    const post = records.find(({ event }) => event === "signup.submit-post");
    assert.equal(post.details.host, new URL(SIGNUP).hostname);
    const summary = records.find(({ event }) => event === "signup.submission");
    assert.equal(summary.details.postObserved, true);
    assert.equal(summary.details.requestHost, new URL(SIGNUP).hostname);
    assert.equal(summary.details.responseStatus, 200);
    assert.equal(raw.includes(FIXTURE_EGRESS_IP), false);
});

const stickySignupCheckpoints = ["before-home", "email-verified", "before-submit"];
for (const { checkpoint, egressIps, checkpoints, proxy = FIXTURE_PROXY } of [
    { checkpoint: "email-verified", egressIps: [FIXTURE_EGRESS_IP, CHANGED_EGRESS_IP], checkpoints: ["home", "email-verified"] },
    { checkpoint: "before-submit", egressIps: [FIXTURE_EGRESS_IP, FIXTURE_EGRESS_IP, CHANGED_EGRESS_IP], checkpoints: ["home", "email-verified", "before-submit"] },
    { checkpoint: "before-submit after an unavailable DataImpulse lookup", egressIps: [FIXTURE_EGRESS_IP, null, CHANGED_EGRESS_IP],
        checkpoints: stickySignupCheckpoints, proxy: DATAIMPULSE_PROXY },
]) {
    test(`an egress IP change at ${checkpoint} stops the registration POST`, { timeout: 15000 }, async t => {
        const fixture = fixtureBrowser({ egressIps });
        const diagnosticDirectory = await createSignupDiagnosticDirectory(t);
        await assert.rejects(runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal, diagnosticDirectory, proxy }), /출구 IP.*변경/);

        assert.equal(fixture.egressChecks.length, checkpoints.length);
        assert.equal(fixture.signupBodies.length, 0);
        assert.equal(fixture.browserClosed, true);
        const { raw, records } = await readSignupDiagnostics(diagnosticDirectory);
        const checks = records.filter(({ event }) => event === "signup.egress-ip");
        assert.deepEqual(checks.map(({ details }) => details.checkpoint), checkpoints);
        assert.equal(checks.at(-1).details.status, "changed");
        assert.equal(records.some(({ event }) => event === "signup.submit-post"), false);
        const summary = records.find(({ event }) => event === "signup.submission");
        assert.equal(summary.details.clickStarted, false);
        assert.equal(summary.details.postObserved, false);
        assert.equal(summary.details.requestHost, null);
        assert.equal(summary.details.responseStatus, null);
        assert.equal(raw.includes(FIXTURE_EGRESS_IP) || raw.includes(CHANGED_EGRESS_IP), false);
    });
}

for (const [checkpoint, probe, reason, statuses] of [
    ["before-home", null, "http-error", ["unavailable", "baseline", "unchanged"]],
    ["email-verified", new Error("apiRequestContext.get: fixture timeout"), "probe-error", ["baseline", "unavailable", "unchanged"]],
    ["before-submit", "invalid", "invalid-ip", ["baseline", "unchanged", "unavailable"]],
]) {
    test(`DataImpulse signup continues when the ${checkpoint} IP lookup fails: ${reason}`, { timeout: 15000 }, async t => {
        const proxy = ensureDataImpulseTaskProxy(DATAIMPULSE_PROXY);
        const egressIps = stickySignupCheckpoints.map(stage => stage === checkpoint ? probe : FIXTURE_EGRESS_IP);
        const fixture = fixtureBrowser({ egressIps });
        const diagnosticDirectory = await createSignupDiagnosticDirectory(t);
        await runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal, diagnosticDirectory, proxy });

        assert.equal(fixture.contextOptions.proxy, proxy);
        assert.equal(fixture.browserClosed, true);
        assert.equal(fixture.signupBodies.length, 1);
        const { records } = await readSignupDiagnostics(diagnosticDirectory);
        const checks = records.filter(({ event }) => event === "signup.egress-ip");
        assert.deepEqual(checks.map(({ details }) => details.checkpoint), stickySignupCheckpoints);
        assert.deepEqual(checks.map(({ details }) => details.status), statuses);
        assert.equal(checks.find(({ details }) => details.checkpoint === checkpoint).details.reason, reason);
        const summary = records.find(({ event }) => event === "signup.submission");
        assert.equal(summary.details.clickStarted, true);
        assert.equal(summary.details.postObserved, true);
    });
}

for (const [checkpoint, egressIps] of [
    ["email-verified", [FIXTURE_EGRESS_IP, null, FIXTURE_EGRESS_IP]],
    ["before-submit", [FIXTURE_EGRESS_IP, FIXTURE_EGRESS_IP, null]],
]) {
    test(`an unavailable ${checkpoint} check is recorded after a valid initial IP`, { timeout: 15000 }, async t => {
        const fixture = fixtureBrowser({ egressIps });
        const diagnosticDirectory = await createSignupDiagnosticDirectory(t);
        await runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal, diagnosticDirectory });

        const { records } = await readSignupDiagnostics(diagnosticDirectory);
        const check = records.find(row => row.event === "signup.egress-ip" && row.details.checkpoint === checkpoint);
        assert.equal(check.details.status, "unavailable");
        assert.equal(fixture.signupBodies.length, 1);
    });
}

test("a site environment-rejection alert after HTTP 200 submission is recorded as a failure", { timeout: 15000 }, async t => {
    const message = "접속 환경이 바뀌어 가입 화면을 새로 열어야 합니다. 가입 화면을 다시 열어 주세요.";
    const signupPostUrl = new URL(SIGNUP);
    signupPostUrl.hostname = "www.cheonyu.com";
    const fixture = fixtureBrowser({ submitAlert: message, signupPostUrl: signupPostUrl.href });
    const diagnosticDirectory = await createSignupDiagnosticDirectory(t);
    await assert.rejects(runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal, diagnosticDirectory }), error => {
        assert.ok(error.message.includes(message));
        return true;
    });
    assert.equal(fixture.signupBodies.length, 1);
    assert.equal(fixture.browserClosed, true);
    assert.equal(fixture.requests.some(({ url }) => url === COMPLETE), false);
    const { records } = await readSignupDiagnostics(diagnosticDirectory);
    const post = records.find(({ event }) => event === "signup.submit-post");
    const alert = records.find(({ event }) => event === "signup.submit-alert");
    const summary = records.find(({ event }) => event === "signup.submission");
    assert.equal(post.details.host, signupPostUrl.hostname);
    assert.equal(alert.details.message, message);
    assert.equal(summary.details.postObserved, true);
    assert.equal(summary.details.requestHost, signupPostUrl.hostname);
    assert.equal(summary.details.responseStatus, 200);
    assert.ok(post.sequence < alert.sequence && alert.sequence < summary.sequence);
});

test("signup records a client-side alert before any registration POST", { timeout: 15000 }, async t => {
    const message = "가입 화면을 다시 열어 주세요.";
    const fixture = fixtureBrowser({ clientSubmitAlert: message });
    const diagnosticDirectory = await createSignupDiagnosticDirectory(t);
    await assert.rejects(runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal, diagnosticDirectory }), new RegExp(message));

    assert.equal(fixture.signupBodies.length, 0);
    const { records } = await readSignupDiagnostics(diagnosticDirectory);
    const alert = records.find(({ event }) => event === "signup.submit-alert");
    const summary = records.find(({ event }) => event === "signup.submission");
    assert.equal(alert.details.message, message);
    assert.equal(summary.details.clickStarted, true);
    assert.equal(summary.details.postObserved, false);
    assert.equal(summary.details.requestHost, null);
    assert.equal(summary.details.responseStatus, null);
    assert.equal(records.some(({ event }) => event === "signup.submit-post"), false);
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
    assert.deepEqual(fixture.nameSnapshots[0].pageUrls, [SIGNUP, TEMP_MAIL, NAME_GENERATOR]);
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
    assert.deepEqual(fixture.nameSnapshots[0].pageUrls, [SIGNUP, TEMP_MAIL, NAME_GENERATOR]);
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
        pageUrls: [SIGNUP, TEMP_MAIL, NAME_GENERATOR],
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
    assert.deepEqual(fixture.nameSnapshots[0].pageUrls, [SIGNUP, TEMP_MAIL, NAME_GENERATOR]);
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

test("a changed Smailpro mailbox stops verification before using another address's messages", { timeout: 15000 }, async t => {
    const fixture = fixtureBrowser({ changeMailboxAddress: true, duplicateMailboxControls: "all" });
    const directory = await createSignupDiagnosticDirectory(t);
    const proxy = { server: FIXTURE_PROXY.server, username: "sensitive-proxy-user", password: "sensitive-proxy-password" };
    await assert.rejects(runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal, proxy, diagnosticDirectory: directory }), error => {
        assert.match(error.message, /인증번호 수신 대기/);
        assert.ok(error.message.includes(directory));
        return true;
    });
    assert.equal(fixture.mailCopyClicks, 1);
    assert.deepEqual(fixture.emailBodies, [{ email: VERIFIED_EMAIL, action: "send" }]);
    assert.deepEqual(fixture.signupBodies, []);
    assert.deepEqual(fixture.nameSnapshots, []);
    assert.equal(fixture.browserClosed, true);
    const { raw, records } = await readSignupDiagnostics(directory);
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

test("an unavailable address popup shows the retry notice and opens a fresh popup", { timeout: 15000 }, async t => {
    const fixture = fixtureBrowser({ closePostcodePopup: true });
    const run = runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal });
    const page = await fixture.pageReady;
    try {
        await page.getByRole("status").filter({ hasText: "주소를 자동으로 선택하지 못했습니다. 주소 검색을 다시 시도합니다." })
            .waitFor({ timeout: 10000 });
        await page.waitForEvent("popup", { timeout: 5000 });
        assert.equal(await page.locator("#inMpost").inputValue(), "");
        assert.equal(await page.locator("#inMaddr1").inputValue(), "");
        assert.ok(await page.locator("#inMid").inputValue());
        assert.equal(fixture.signupBodies.length, 0);
    } finally {
        await page.close();
    }
    assert.deepEqual(await run, { canceled: true });
});

test("the retried address popup submits the typed postcode with Enter when clicking search produces no results", { timeout: 20000 }, async t => {
    const fixture = fixtureBrowser({ postcodeEnterOnRetry: true });
    await runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal });

    assert.equal(fixture.postcodePopups, 2);
    assert.equal(fixture.postalQueries.length, 1);
    const [postcode] = fixture.postalQueries;
    assert.deepEqual(fixture.postcodeActions, [...postcode, "click", "Enter"]);
    assert.ok(fixture.requests.some(({ url, method }) => url === POSTCODE && method === "POST"));
    const submitted = new URLSearchParams(fixture.signupBodies[0]);
    assert.equal(submitted.get("inMpost"), postcode);
    assert.equal(submitted.get("inMaddr1"), FIRST_ADDRESS);
});

test("address selection skips non-address controls and tries the next result in the same popup", { timeout: 20000 }, async t => {
    const fixture = fixtureBrowser({ inertFirstAddress: true });
    await runFixtureSignup([], { browserType: fixture.browserType, signal: t.signal });

    assert.equal(fixture.postcodePopups, 1);
    assert.equal(fixture.postalQueries.length, 2);
    assert.equal(fixture.signupBodies.length, 1);
    const submitted = new URLSearchParams(fixture.signupBodies[0]);
    assert.deepEqual(JSON.parse(submitted.get("fixturePostcodeSelections")), [FIRST_ADDRESS, SECOND_ADDRESS]);
    assert.equal(submitted.get("inMpost"), fixture.postalQueries[1]);
    assert.equal(submitted.get("inMaddr1"), SECOND_ADDRESS);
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
