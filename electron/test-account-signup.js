const { randomInt, randomUUID } = require("node:crypto");
const { chromium } = require("rebrowser-playwright");
const { createCollectionProxy, ensureDataImpulseTaskProxy, inferProxyProvider, isDataImpulseTaskProxy } = require("../src/utils/collection-proxy");
const { requireProxy } = require("../src/utils/required-proxy");
const { createCollectionDiagnostics } = require("../src/utils/collection-diagnostics");
const { canonicalIp } = require("../src/utils/decodo");

const HOME_URL = "https://cheonyu.com/";
const HOME_OPEN_ATTEMPTS = 3;
const SIGNUP_IP_CHECK_URL = "https://api.ipify.org?format=json";
const SIGNUP_IP_CHECK_TIMEOUT = 5000;
const SIGNUP_EMAIL_PATH = "/member/signup_email.php";
const TEMP_MAIL_URL = "https://smailpro.com/temporary-email";
const MAILBOX_ADDRESS = 'ul > li div[x-text="email.address"]';
const MAILBOX_COPY = String.raw`ul > li button[\@click\.stop^="copyTextToClipboard("]`;
const MAILBOX_MESSAGES = '.mt-2 > .px-2 h3[x-text="message.textSubject"]';
const SIGNUP_PATH = "/member/join_step012.html";
const COMPLETE_PATH = "/member/join_step023.html";
const NAME_GENERATOR_URL = new URL("https://fanmooz.com/현대-이름생성기/");
const NAME_GENERATOR_ATTEMPTS = 3;
const NAME_GENERATOR_TIMEOUT = 15000;
const POSTCODE_ORIGIN = "https://postcode.map.kakao.com";
const POSTCODE_GUIDE = "아래와 같은 조합으로 검색을 하시면 더욱 정확한 결과가 검색됩니다.";
const POSTCODE_READY_TIMEOUT = 15000;
const POSTCODE_CLICK_RESULT_TIMEOUT = 3000;
const POSTCODE_ADDRESS_TIMEOUT = 8000;
const POSTCODE_SELECTION_ATTEMPTS = 3;
const POSTCODE_ATTEMPTS = 15;
const POSTCODE_RETRY_DELAY = 2000;
const POSTCODE_MAX_RETRY_DELAY = 30000;
const POSTCODE_RETRY_STATUS_ID = "signup-postcode-retry";
const ID_CHECK_ATTEMPTS = 5;
const ADDRESS_LOOKUP = "a.find-addr.chk_addr.ptsans";
const CHEONYU_HOSTS = ["cheonyu.com", "www.cheonyu.com"];
const LETTERS = "abcdefghijklmnopqrstuvwxyz";
const DIGITS = "0123456789";
const SYMBOLS = "!@#$%";

function randomText(characters, length) {
    return Array.from({ length }, () => characters[randomInt(characters.length)]).join("");
}

function randomId() {
    const letters = randomText(LETTERS, randomInt(3, 7));
    const digits = randomText(DIGITS, randomInt(1, 4));
    // The live form requires a lowercase first character.
    return letters + digits;
}

function randomPassword() {
    const groups = [
        randomText(LETTERS, randomInt(4, 7)),
        randomText(DIGITS, randomInt(2, 5)),
        randomText(SYMBOLS, 2),
    ];
    for (let index = groups.length - 1; index > 0; index--) {
        const other = randomInt(index + 1);
        [groups[index], groups[other]] = [groups[other], groups[index]];
    }
    return groups.join("");
}

function unusedLocalId(savedIds) {
    const taken = new Set(savedIds.map(id => id.toLowerCase()));
    for (let attempt = 0; attempt < 30; attempt++) {
        const id = randomId();
        if (!taken.has(id)) return id;
    }
    throw new Error("새 아이디를 만들지 못했습니다.");
}

function isCheonyuPath(value, pathname) {
    const url = new URL(value);
    return url.protocol === "https:" && !url.port && !url.username && !url.password &&
        CHEONYU_HOSTS.includes(url.hostname) && url.pathname === pathname;
}

function isCompleteUrl(value) {
    const url = new URL(value);
    return isCheonyuPath(url, COMPLETE_PATH) && Boolean(url.searchParams.get("inname")?.trim());
}

async function openNameGenerator(page) {
    const response = await page.goto(NAME_GENERATOR_URL.href, { waitUntil: "domcontentloaded", timeout: 60000 });
    const current = new URL(page.url());
    if (!response?.ok() || current.origin !== NAME_GENERATOR_URL.origin || current.pathname !== NAME_GENERATOR_URL.pathname) {
        throw new Error("이름 생성기를 열 수 없습니다.");
    }
}

async function generateName(page, { signal, diagnostics } = {}) {
    for (let attempt = 1; attempt <= NAME_GENERATOR_ATTEMPTS; attempt++) {
        try {
            signal?.throwIfAborted();
            if (attempt > 1) await openNameGenerator(page);
            await page.bringToFront();
            await page.locator('input[type="button"][value="남자 이름 생성"]').click({ timeout: NAME_GENERATOR_TIMEOUT });
            const output = page.locator("#random_name").filter({ hasText: /^[가-힣]{2,6}$/ });
            await output.waitFor({ timeout: NAME_GENERATOR_TIMEOUT });
            return (await output.textContent({ timeout: NAME_GENERATOR_TIMEOUT })).trim();
        } catch (error) {
            if (attempt === NAME_GENERATOR_ATTEMPTS || page.isClosed() || signal?.aborted) throw error;
            diagnostics?.record("signup.name-generation-retry", { attempt, ...describeSignupError(error) });
        }
    }
}

async function openMailbox(mailbox) {
    const response = await mailbox.goto(TEMP_MAIL_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
    if (!response?.ok() || new URL(mailbox.url()).origin !== new URL(TEMP_MAIL_URL).origin) {
        throw new Error("임시 이메일 페이지를 열 수 없습니다.");
    }
    await mailbox.locator(`${MAILBOX_ADDRESS}:visible`).first().waitFor({ state: "visible", timeout: 60000 });
}

async function openSignupEmail(page, setPhase) {
    await page.bringToFront();
    setPhase("천유 회원등록 화면 연결");
    const isEmailUrl = url => isCheonyuPath(url, SIGNUP_EMAIL_PATH) && new URL(url).searchParams.get("target") === "pc_pre";
    if (!isCheonyuPath(page.url(), "/member/join.html") && !isCheonyuPath(page.url(), SIGNUP_EMAIL_PATH)) {
        await page.locator('a[href$="member/join.html"]:visible').first().click({ timeout: 5000, noWaitAfter: true });
    }
    await page.waitForURL(url => isCheonyuPath(url, "/member/join.html") || isCheonyuPath(url, SIGNUP_EMAIL_PATH),
        { waitUntil: "domcontentloaded", timeout: 60000 });

    setPhase("천유 이메일 인증 화면 진입");
    const address = page.locator("#signup-email-address:visible").first();
    const emailMethod = page.getByRole("link", { name: "이메일 인증", exact: true })
        .or(page.getByRole("button", { name: "이메일 인증", exact: true }));
    const preSignup = page.locator('a[href*="signup_email.php"][href*="target=pc_pre"]:visible, a[href$="join_step012.html"]:visible').first();
    // join.html can redirect straight to email verification instead of showing a choice page.
    await address.or(preSignup).or(emailMethod).first().waitFor({ state: "visible", timeout: 60000 });
    if (!isCheonyuPath(page.url(), SIGNUP_EMAIL_PATH)) await preSignup.click({ timeout: 5000, noWaitAfter: true });
    await page.waitForURL(url => isCheonyuPath(url, SIGNUP_EMAIL_PATH),
        { waitUntil: "domcontentloaded", timeout: 60000 });
    if (!isEmailUrl(page.url())) {
        // The main registration link currently defaults to pc_business; this flow uses pc_pre.
        setPhase("천유 예비사업자 이메일 인증 화면 연결");
        const destination = new URL(page.url());
        destination.searchParams.set("target", "pc_pre");
        await page.goto(destination.href,
            { referer: page.url(), waitUntil: "domcontentloaded", timeout: 60000 });
    }
    await page.waitForURL(isEmailUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
    await address.or(emailMethod).first().waitFor({ state: "visible", timeout: 60000 });
    if (!(await address.isVisible())) {
        setPhase("천유 이메일 인증 방식 선택");
        await emailMethod.first().click({ timeout: 5000, noWaitAfter: true });
    }
    await address.waitFor({ state: "visible", timeout: 60000 });
}

function watchMailboxAds(mailbox, onDismiss) {
    let stopped = false;
    let timer;
    let pending;
    const closeSelector = '#dismiss-button:visible, #dismiss-button-element:visible, ' +
        '[role="button"][aria-label="광고 닫기"]:visible, [role="button"][aria-label="Close ad"]:visible';
    const isAdFrame = frame => {
        for (let current = frame; current && current !== mailbox.mainFrame(); current = current.parentFrame()) {
            try {
                const host = new URL(current.url()).hostname;
                if (["doubleclick.net", "googlesyndication.com", "googleadservices.com"]
                    .some(domain => host === domain || host.endsWith(`.${domain}`))) return true;
            } catch { /* An ad's inner frame may still be about:blank. Inspect its parent. */ }
        }
        return false;
    };
    const scan = async () => {
        try {
            if (stopped || mailbox.isClosed()) return;
            for (const frame of mailbox.frames()) {
                if (stopped) break;
                if (!isAdFrame(frame)) continue;
                try {
                    const close = frame.locator(closeSelector).first();
                    if (!(await close.isVisible())) continue;
                    // Only use the ad's dismiss control, never the creative or its destination link.
                    await close.click({ timeout: 1500, noWaitAfter: true });
                    onDismiss();
                    break;
                } catch { /* Closing an ad can detach its iframe or navigate the mailbox. */ }
            }
        } catch { /* A closed mailbox must not leave a failing background task. */ }
        finally {
            if (!stopped && !mailbox.isClosed()) timer = setTimeout(() => { pending = scan(); }, 500);
        }
    };
    const stop = () => { stopped = true; clearTimeout(timer); };
    mailbox.on("close", stop);
    pending = scan();
    return async () => {
        stop();
        mailbox.off("close", stop);
        await pending;
    };
}

async function verifySignupEmail(page, mailbox, setPhase, onAdDismiss = () => { }) {
    // The watcher runs alongside click/navigation waits, including #google_vignette redirects.
    const stopAds = watchMailboxAds(mailbox, onAdDismiss);
    try { return await verifySignupEmailFlow(page, mailbox, setPhase); }
    finally { await stopAds(); }
}

async function refreshMailbox(mailbox, timeout) {
    const refresh = mailbox.getByRole("button", { name: /새로고침|refresh/i })
        .or(mailbox.getByRole("link", { name: /새로고침|refresh/i })).first();
    if (await refresh.isVisible()) await refresh.click({ timeout, noWaitAfter: true });
    else await mailbox.reload({ waitUntil: "domcontentloaded", timeout });
}

async function verifySignupEmailFlow(page, mailbox, setPhase) {
    setPhase("임시 이메일 주소 확인");
    await mailbox.bringToFront();
    const addressHandle = await mailbox.waitForFunction(() => {
        const field = document.querySelector('div[x-text="email.address"]');
        const value = field?.textContent?.trim() || "";
        return value.length <= 50 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value : false;
    }, null, { polling: 500, timeout: 120000 });
    let address;
    try { address = await addressHandle.jsonValue(); }
    finally { await addressHandle.dispose(); }

    setPhase("임시 이메일 주소 복사");
    await mailbox.locator(`${MAILBOX_COPY}:visible`).first().click({ timeout: 30000 });
    // Use the copied field's value so verification does not depend on OS clipboard permissions.
    if ((await mailbox.locator(`${MAILBOX_ADDRESS}:visible`).first().innerText()).trim() !== address) {
        throw new Error("인증 도중 임시 이메일 주소가 변경되었습니다.");
    }
    const inboxUrl = mailbox.url();
    const mailOrigin = new URL(TEMP_MAIL_URL).origin;
    setPhase("천유 인증 이메일 입력");
    await page.bringToFront();
    await page.locator("#signup-email-address:visible").first().fill(address, { timeout: 5000 });
    setPhase("가입 이메일 인증번호 발송");
    await page.locator('button[name="action"][value="send"]').click({ timeout: 5000, noWaitAfter: true });
    await page.locator("#signup-email-code").waitFor({ state: "visible", timeout: 60000 });

    setPhase("가입 이메일 인증번호 수신 대기");
    await mailbox.bringToFront();
    let verification;
    const visitedMessages = [];
    const deadline = performance.now() + 180000;
    while (!verification && performance.now() < deadline) {
        let messageHandle;
        let message;
        try {
            messageHandle = await mailbox.waitForFunction(({ visitedMessages, address, selector, mailOrigin }) => {
                const field = [...document.querySelectorAll('div[x-text="email.address"]')].find(div => {
                    const rect = div.getBoundingClientRect();
                    return rect.width > 0 && rect.height > 0 && getComputedStyle(div).visibility === "visible";
                });
                const currentAddress = field?.textContent?.trim();
                // A navigation can temporarily clear the DOM. A different real address cancels verification.
                if (currentAddress && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(currentAddress) && currentAddress !== address) {
                    return { mailboxChanged: true };
                }
                // Wait for a list item, not sender/preview metadata or an emailid query parameter.
                const links = [...document.querySelectorAll(selector)];
                for (const [index, link] of links.entries()) {
                    const href = link.getAttribute("href");
                    let key = `item:${index}`;
                    if (href) {
                        let url;
                        try { url = new URL(href, document.baseURI); } catch { continue; }
                        if (url.origin !== mailOrigin || url.username || url.password) continue;
                        key = url.href;
                    }
                    if (visitedMessages.includes(key)) continue;
                    const rect = link.getBoundingClientRect();
                    if (!rect.width || !rect.height || getComputedStyle(link).visibility !== "visible") continue;
                    return { key, href, index };
                }
                return false;
            }, { visitedMessages, address, selector: MAILBOX_MESSAGES, mailOrigin },
                { polling: 250, timeout: Math.min(3000, Math.max(1, deadline - performance.now())) });
            message = await messageHandle.jsonValue();
        } catch (error) {
            if (error.name !== "TimeoutError") throw error;
            if (performance.now() >= deadline) break;
            setPhase("가입 이메일 받은편지함 새로고침");
            await refreshMailbox(mailbox, Math.min(30000, Math.max(1, deadline - performance.now())));
            setPhase("가입 이메일 인증번호 수신 대기");
            continue;
        } finally {
            await messageHandle?.dispose();
        }
        if (message.mailboxChanged) throw new Error("인증 도중 임시 이메일 주소가 변경되었습니다.");
        // visitedMessages.push(message.key);
        // setPhase("가입 이메일 인증메일 열기");
        // const link = message.href
        //     ? mailbox.locator(`${MAILBOX_MESSAGES}[href=${JSON.stringify(message.href)}]`).first()
        //     : mailbox.locator(MAILBOX_MESSAGES).nth(message.index);
        // await link.click({ timeout: Math.min(30000, Math.max(1, deadline - performance.now())) });
        setPhase("가입 이메일 상세 인증번호 확인");
        let codeHandle;
        try {
            codeHandle = await mailbox.waitForFunction(mailOrigin => {
                if (location.origin !== mailOrigin) return false;
                const title = document.querySelector('.mt-2 > .px-2 h3[x-text="message.textSubject"]')?.textContent || "";
                const match = title.match(/인증번호\s*[:：]?\s*(\d+)/);
                return match ? { code: /^\d{6}$/.test(match[1]) ? match[1] : null } : false;
            }, mailOrigin, { polling: 250, timeout: Math.min(30000, Math.max(1, deadline - performance.now())) });
            const result = await codeHandle.jsonValue();
            if (result.code) verification = result;
        } catch (error) {
            if (error.name !== "TimeoutError") throw error;
        } finally {
            await codeHandle?.dispose();
        }
        if (!verification && performance.now() < deadline) {
            setPhase("가입 이메일 인증번호 수신 대기");
            await mailbox.goto(inboxUrl, { waitUntil: "domcontentloaded", timeout: Math.min(30000, Math.max(1, deadline - performance.now())) });
        }
    }
    if (!verification) throw new Error("3분 동안 천유 가입 인증 메일을 확인하지 못했습니다.");

    setPhase("가입 이메일 인증번호 확인");
    await page.bringToFront();
    await page.locator("#signup-email-code").fill(verification.code, { timeout: 5000 });
    const [verifiedResponse] = await Promise.all([
        page.waitForResponse(response => response.request().isNavigationRequest() &&
            response.request().frame() === page.mainFrame() && isCheonyuPath(response.url(), SIGNUP_PATH),
            { timeout: 60000 }),
        page.locator("#verify-code").click({ timeout: 5000, noWaitAfter: true }),
    ]);
    await page.waitForURL(url => isCheonyuPath(url, SIGNUP_PATH),
        { waitUntil: "domcontentloaded", timeout: 60000 });
    return verifiedResponse;
}

function isPostcodeSearch(url) {
    return url.origin === POSTCODE_ORIGIN && url.pathname === "/search";
}

function nextPostcode(used) {
    let code;
    do {
        code = String(randomInt(1000, 64000)).padStart(5, "0");
    } while (used.has(code));
    used.add(code);
    return code;
}

async function postcodeFrame(popup) {
    const isSearchFrame = frame => Boolean(frame.url()) && isPostcodeSearch(new URL(frame.url()));
    return popup.frames().find(isSearchFrame) ?? popup.waitForEvent("framenavigated", {
        predicate: isSearchFrame, timeout: POSTCODE_READY_TIMEOUT,
    });
}

function hasSignupAddress() {
    return /^\d{5}$/.test(document.getElementById("inMpost")?.value) &&
        Boolean(document.getElementById("inMaddr1")?.value.trim());
}

async function waitForSignupAddress(page, timeout) {
    const address = await page.waitForFunction(hasSignupAddress, null, { polling: 250, timeout });
    await address.dispose();
}

async function submitPostcodeSearch(frame, { field, search, results, code, signal, setStage }) {
    const popup = frame.page();
    let submitted = false;
    const onRequest = request => {
        if (request.isNavigationRequest() && isPostcodeSearch(new URL(request.url())) && request.frame() === frame) {
            submitted = true;
        }
    };
    popup.on("request", onRequest);
    try {
        setStage("검색 버튼 클릭");
        await search.click({ timeout: 5000 });
        setStage("검색 결과 대기");
        await results.waitFor({ state: "visible", timeout: POSTCODE_CLICK_RESULT_TIMEOUT });
    } catch (error) {
        if (error?.name !== "TimeoutError") throw error;
        signal?.throwIfAborted();
        const stillShowingQuery = !submitted && !(await results.isVisible()) &&
            (await field.inputValue({ timeout: 5000 })) === code;
        if (stillShowingQuery && !submitted) {
            setStage("Enter 검색 제출");
            await field.press("Enter", { timeout: 5000 });
            setStage("Enter 검색 결과 대기");
        } else {
            setStage("검색 결과 대기");
        }
        await results.waitFor({ state: "visible", timeout: POSTCODE_READY_TIMEOUT });
    } finally {
        popup.off("request", onRequest);
    }
}

async function selectPostcodeResult(page, frame, addresses, signal, setStage) {
    const popup = frame.page();
    const triedAttribute = "data-signup-postcode-tried";
    const remaining = addresses.and(frame.locator(`:not([${triedAttribute}])`)).first();
    let selectionError;
    setStage("주소 선택");
    await frame.waitForLoadState("domcontentloaded", { timeout: POSTCODE_READY_TIMEOUT });
    for (let index = 0; index < POSTCODE_SELECTION_ATTEMPTS; index++) {
        signal?.throwIfAborted();
        if (await page.evaluate(hasSignupAddress)) return;
        if (!(await remaining.isVisible())) break;
        try {
            setStage("주소 선택");
            try {
                // Keep track of the element itself so removing a row does not skip the next address.
                await remaining.evaluate((element, { attribute, index }) => element.setAttribute(attribute, index),
                    { attribute: triedAttribute, index }, { timeout: 5000 });
                await addresses.and(frame.locator(`[${triedAttribute}="${index}"]`)).click({ timeout: 5000 });
            } catch (error) {
                // The selected result can close Kakao before the click finishes reporting.
                if (!popup.isClosed() && !frame.isDetached()) throw error;
            }
            setStage("가입 양식 주소 반영 대기");
            await waitForSignupAddress(page, POSTCODE_ADDRESS_TIMEOUT);
            return;
        } catch (error) {
            if (error?.name !== "TimeoutError" || page.isClosed() || signal?.aborted) throw error;
            selectionError = error;
            if (popup.isClosed() || frame.isDetached()) break;
        }
    }
    throw selectionError ?? new Error("선택할 수 있는 주소 검색 결과를 찾지 못했습니다.");
}

async function searchSignupPostcode(page, frame, signal, setStage) {
    const field = frame.locator('#searchForm input[name="region_name"]');
    const search = frame.locator("#searchForm .btn_search");
    const addresses = frame.locator(
        'ul.list_post > li :is(button, a).link_post:not(.link_english, .link_btn_map, :disabled, [aria-disabled="true"]):visible',
    ).filter({ hasNotText: /^\s*(?:선택\s*안\s*함|영문\s*보기|지도(?:\s*보기)?|주소\s*복사)\s*$/ });
    const noResults = frame.locator(".desc_post .emph_bold:not([data-signup-postcode-checked]):visible")
        .filter({ hasText: /^검색\s*결과가 없습니다\.?$/ }).first();
    const results = addresses.or(noResults).first();

    await frame.getByText(POSTCODE_GUIDE, { exact: true }).filter({ visible: true }).first()
        .waitFor({ state: "visible", timeout: POSTCODE_READY_TIMEOUT });
    await field.click({ trial: true, timeout: POSTCODE_READY_TIMEOUT });

    const used = new Set();
    for (let attempt = 0; attempt < POSTCODE_ATTEMPTS; attempt++) {
        signal?.throwIfAborted();
        const code = nextPostcode(used);
        setStage("우편번호 입력");
        await field.fill("", { timeout: 5000 });
        await field.pressSequentially(code, { delay: 50, timeout: 5000 });
        await submitPostcodeSearch(frame, { field, search, results, code, signal, setStage });
        if (await noResults.isVisible()) {
            // The same result can stay visible while the next search loads without navigating.
            await noResults.evaluate(result => result.setAttribute("data-signup-postcode-checked", ""), null, { timeout: 5000 });
            continue;
        }

        await selectPostcodeResult(page, frame, addresses, signal, setStage);
        return;
    }
    setStage("우편번호 검색 결과 없음");
    throw new Error("검색 결과가 있는 우편번호를 찾지 못했습니다.");
}

async function selectSignupAddress(page, { signal, diagnostics } = {}) {
    const lookup = page.locator(ADDRESS_LOOKUP);
    for (let attempt = 1; ; attempt++) {
        signal?.throwIfAborted();
        if (!isCheonyuPath(page.url(), SIGNUP_PATH)) throw new Error("천유 가입 페이지에서 주소를 검색할 수 없습니다.");
        if (await page.evaluate(hasSignupAddress)) break;

        let opening;
        let stage = "주소 검색창 열기";
        try {
            await page.bringToFront();
            opening = page.waitForEvent("popup", { timeout: 10000 });
            const [popup] = await Promise.all([opening, lookup.click({ timeout: 5000 })]);
            stage = "주소 검색 화면 준비";
            const frame = await postcodeFrame(popup);
            await searchSignupPostcode(page, frame, signal, value => { stage = value; });
            if (!popup.isClosed()) await popup.close().catch(() => { });
            break;
        } catch (error) {
            // The click can fail after opening the window. Wait for its event before starting another attempt.
            const popup = await opening?.catch(() => null);
            const popupClosed = popup?.isClosed();
            if (popup && !popupClosed) await popup.close();
            if (page.isClosed() || signal?.aborted || !isCheonyuPath(page.url(), SIGNUP_PATH)) throw error;
            diagnostics?.record("signup.postcode-retry", { attempt, stage, popupClosed, ...describeSignupError(error) });
            await lookup.evaluate((link, statusId) => {
                if (document.getElementById(statusId)) return;
                const status = document.createElement("p");
                status.id = statusId;
                status.setAttribute("role", "status");
                status.textContent = "주소를 자동으로 선택하지 못했습니다. 주소 검색을 다시 시도합니다.";
                link.insertAdjacentElement("afterend", status);
            }, POSTCODE_RETRY_STATUS_ID, { timeout: 2000 }).catch(() => { });

            const retryDelay = Math.min(attempt * POSTCODE_RETRY_DELAY, POSTCODE_MAX_RETRY_DELAY);
            try {
                await waitForSignupAddress(page, retryDelay);
                break;
            } catch (error) {
                if (error?.name !== "TimeoutError") throw error;
            }
        }
    }
    await page.evaluate(statusId => document.getElementById(statusId)?.remove(), POSTCODE_RETRY_STATUS_ID);
    await page.bringToFront();
}

async function checkSignupId(page, savedIds, initialId) {
    const checkedIds = [];
    let id = initialId;
    for (let attempt = 0; attempt < ID_CHECK_ATTEMPTS; attempt++) {
        await page.locator("#inMid").fill(id, { timeout: 5000 });
        // Keep the verified email when an already-used ID is replaced.
        // if (attempt > 0) {
        //     await page.locator('input[name="inMemail1"]').fill(id, { timeout: 5000 });
        // }
        await page.locator(".chk_id").click({ timeout: 5000 });
        await page.waitForFunction(expectedId => {
            const confirmedId = document.getElementById("inMid2")?.value;
            const message = document.getElementById("msgID")?.textContent || "";
            return confirmedId === expectedId || message.includes("이미 사용되어진 아이디입니다.");
        }, id, { timeout: 15000 });

        if (await page.locator("#inMid2").inputValue() === id) return id;
        checkedIds.push(id);
        id = unusedLocalId([...savedIds, ...checkedIds]);
    }
    throw new Error("사용할 수 있는 아이디를 확인하지 못했습니다.");
}

async function clickSignupCheckbox(page, selector) {
    const checkbox = page.locator(selector);
    if (await checkbox.isChecked()) return;

    await checkbox.locator("xpath=..").click({ timeout: 5000 });
    if (!(await checkbox.isChecked())) {
        throw new Error("필수 체크 항목을 선택하지 못했습니다.");
    }
}
/**
 * 1. 천유 가입 HTTP 응답 오류 분석
 * - HTTP 4xx/5xx 감지
 * - HTTP 200이어도 JSON 실패 응답 감지
 * - HTML 전체 대신 오류 메시지만 추출
 */
async function getSignupHttpError(response) {
    const failed = !response.ok();
    const contentType = response.headers()["content-type"] || "";

    if (!failed && !contentType.includes("json")) return "";

    let detail = "";

    try {
        if (contentType.includes("json")) {
            const data = await response.json();

            const isFailure =
                data?.success === false ||
                data?.result === false ||
                data?.status === "error" ||
                data?.status === "fail" ||
                Boolean(data?.error);

            if (!failed && !isFailure) return "";

            detail = String(
                data?.message ||
                data?.msg ||
                data?.error?.message ||
                data?.error ||
                data?.detail ||
                "서버가 가입 요청을 거부했습니다."
            );
        } else if (contentType.includes("html")) {
            const html = (await response.text()).slice(0, 20000);

            detail =
                html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ||
                "";
        } else if (contentType.includes("text/plain")) {
            detail = await response.text();
        }
    } catch {
        /** 응답 본문을 읽지 못해도 HTTP 상태는 유지 */
    }

    detail = String(detail)
        .replace(/<[^>]*>/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 300);

    return failed
        ? `HTTP ${response.status()} ${response.statusText()}${detail ? `: ${detail}` : ""}`
        : `서버 가입 오류: ${detail}`;
}

/** 2. 제출 과정에서 확인된 오류를 구분 */
class SignupSubmitError extends Error {
    constructor(message) {
        super(message);
        this.name = "SignupSubmitError";
    }
}

function describeSignupError(error) {
    return {
        errorType: String(error?.name || "Error"),
        operation: String(error?.message || "").match(/^([a-zA-Z]+\.[a-zA-Z]+):/)?.[1] || "",
    };
}

async function readSignupEgressIp(context) {
    let response;
    try {
        response = await context.request.get(SIGNUP_IP_CHECK_URL, {
            timeout: SIGNUP_IP_CHECK_TIMEOUT,
            maxRedirects: 0,
            headers: { "Cache-Control": "no-cache, no-store", Pragma: "no-cache" },
        });
        if (!response.ok()) return { reason: "http-error", statusCode: response.status() };
        const ip = canonicalIp((await response.json())?.ip);
        return ip ? { ip } : { reason: "invalid-ip" };
    } catch (error) {
        return { reason: "probe-error", ...describeSignupError(error) };
    } finally {
        await response?.dispose().catch(() => { });
    }
}

function signupEgressCheck(context, signal, diagnostics) {
    let baselineIp;
    let baselineCheckpoint;
    return async checkpoint => {
        signal?.throwIfAborted();
        const { ip, ...failure } = await readSignupEgressIp(context);
        signal?.throwIfAborted();
        if (!ip) {
            diagnostics?.record("signup.egress-ip", { checkpoint, status: "unavailable", ...failure });
            return;
        }

        const matchesBaseline = baselineIp ? ip === baselineIp : null;
        const status = matchesBaseline === null ? "baseline" : matchesBaseline ? "unchanged" : "changed";
        diagnostics?.record("signup.egress-ip", { checkpoint, status, baselineCheckpoint: baselineCheckpoint ?? checkpoint, matchesBaseline });
        if (matchesBaseline === false) {
            throw new SignupSubmitError("출구 IP가 변경되어 가입 제출을 중단했습니다. 가입 화면을 다시 열어 주세요.");
        }
        baselineIp ??= ip;
        baselineCheckpoint ??= checkpoint;
    };
}

// Record only control counts and page paths, never field values or message contents.
async function inspectSignupControls(page, selectors) {
    if (!page || page.isClosed()) return { closed: true };
    let url;
    try { const current = new URL(page.url()); url = current.origin + current.pathname; } catch { url = ""; }
    let timer;
    try {
        const controls = await Promise.race([
            page.evaluate(selectors => Object.fromEntries(Object.entries(selectors).map(([name, selector]) => {
                const nodes = [...document.querySelectorAll(selector)];
                const visible = nodes.filter(node => {
                    const rect = node.getBoundingClientRect();
                    return rect.width > 0 && rect.height > 0 && getComputedStyle(node).visibility === "visible";
                });
                return [name, { total: nodes.length, visible: visible.length }];
            })), selectors),
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("snapshot timeout")), 1500); }),
        ]);
        return { url, controls };
    } catch { return { url, unavailable: true }; }
    finally { clearTimeout(timer); }
}

async function runTestAccountSignup(savedIds, { browserType = chromium, signal, proxy, diagnosticDirectory } = {}) {
    if (signal?.aborted) return { canceled: true };
    const taskProxy = isDataImpulseTaskProxy(proxy) ? proxy : null;
    proxy = requireProxy(proxy, "천유 계정 생성");
    let browser;
    let page;
    let mailbox;
    let signupPost;
    let signupRequestHost = null;
    let signupResponseStatus = null;
    let signupPostFailed = false;
    let submitClickStarted = false;
    let phase = "가입 브라우저 준비";
    const diagnostics = diagnosticDirectory ? createCollectionDiagnostics({
        directory: diagnosticDirectory, runId: `signup-${Date.now()}-${randomUUID()}`,
    }) : null;
    const setPhase = value => { phase = value; diagnostics?.record("signup.phase", { phase }); };
    const cancel = () => { void browser?.close().catch(() => { }); };
    try {
        browser = await browserType.launch({ headless: false, timeout: 15000 });
        if (signal?.aborted) return { canceled: true };
        signal?.addEventListener("abort", cancel, { once: true });
        const provider = proxy && inferProxyProvider(proxy.server);
        const sessionProxy = provider === "decodo" ? createCollectionProxy(proxy, true, provider)
            : ensureDataImpulseTaskProxy(taskProxy || proxy, provider);
        const context = await browser.newContext(sessionProxy ? { proxy: sessionProxy } : {});
        const fixedProxy = isDataImpulseTaskProxy(sessionProxy);
        const checkEgressIp = signupEgressCheck(context, signal, diagnostics);
        if (fixedProxy) {
            setPhase("스티키 출구 IP 확인");
            await checkEgressIp("before-home");
        }
        setPhase("천유 메인 페이지 열기");
        for (let attempt = 1; attempt <= HOME_OPEN_ATTEMPTS; attempt++) {
            signal?.throwIfAborted();
            page = await context.newPage();
            try {
                const homeResponse = await page.goto(HOME_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
                if (!homeResponse?.ok() || !isCheonyuPath(page.url(), "/")) {
                    throw new Error("천유 메인 페이지를 열 수 없습니다.");
                }
                break;
            } catch (error) {
                if (error?.name !== "TimeoutError" || attempt === HOME_OPEN_ATTEMPTS || page.isClosed() || signal?.aborted) {
                    throw error;
                }
                await page.close();
                page = undefined;
                diagnostics?.record("signup.home-open-retry", { attempt, ...describeSignupError(error) });
            }
        }
        if (!fixedProxy) await checkEgressIp("home");
        mailbox = await context.newPage();
        phase = "임시 이메일 페이지 열기";
        await openMailbox(mailbox);
        const namePage = await context.newPage();
        phase = "작명 사이트 열기";
        await openNameGenerator(namePage);

        phase = "천유 가입 페이지 열기";
        let submittedCredentials;
        let signupPosted = false;
        let completeResponse;
        await page.exposeBinding("rememberCheonyuSignupCredentials", ({ frame }, values) => {
            if (frame !== page.mainFrame() || !isCheonyuPath(frame.url(), SIGNUP_PATH)) return;
            submittedCredentials = undefined;
            const { id, pw } = values || {};
            if (typeof id === "string" && /^[a-z][a-z0-9_]{3,11}$/.test(id) &&
                typeof pw === "string" && pw.length >= 4 && pw.length <= 20) {
                submittedCredentials = { id, pw };
            }
        });
        await page.addInitScript(({ hosts, pathname }) => {
            if (window.top !== window || location.protocol !== "https:" || location.port ||
                !hosts.includes(location.hostname) || location.pathname !== pathname) return;

            // Capture the final editable credentials only on the user's registration click.
            document.addEventListener("click", event => {
                if (!event.isTrusted || !event.target?.closest?.("#btnJoin")) return;
                const id = document.getElementById("inMid")?.value;
                const pw = document.getElementById("inMpw1")?.value;
                const matchedPassword = pw === document.getElementById("inMpw2")?.value ? pw : null;
                void window.rememberCheonyuSignupCredentials({ id, pw: matchedPassword }).catch(() => { });
            }, true);
        }, { hosts: CHEONYU_HOSTS, pathname: SIGNUP_PATH });
        page.on("request", request => {
            if (request.method() !== "POST") return;
            const url = new URL(request.url());
            const expectedSignupPost = isCheonyuPath(url, SIGNUP_PATH);
            if (!expectedSignupPost && !(submitClickStarted && request.isNavigationRequest())) return;
            if (request.frame() !== page.mainFrame()) return;
            if (expectedSignupPost && request.isNavigationRequest()) signupPosted = true;
            if (!signupPost) {
                signupPost = request;
                signupRequestHost = url.hostname;
            }
            diagnostics?.record("signup.submit-post", { host: url.hostname });
        });
        page.on("response", response => {
            const request = response.request();
            if (request === signupPost) signupResponseStatus = response.status();
            if (request.isNavigationRequest() && isCompleteUrl(response.url()) &&
                request.frame() === page.mainFrame()) {
                completeResponse = response;
            }
        });
        await openSignupEmail(page, setPhase);
        const response = await verifySignupEmail(page, mailbox, setPhase, () => {
            diagnostics?.record("signup.mailbox-ad-dismissed", { phase });
        });
        if (!response?.ok() || !isCheonyuPath(page.url(), SIGNUP_PATH)) {
            throw new Error("가입 페이지를 열 수 없습니다.");
        }
        await checkEgressIp("email-verified");

        setPhase("이름 생성");
        const name = await generateName(namePage, { signal, diagnostics });
        await page.bringToFront();
        phase = "생성한 정보 미리 입력";
        let id = unusedLocalId(savedIds);
        const pw = randomPassword();
        for (const [selector, value] of [
            ["#inMname", name],
            ["#inMTEL1", "010"],
            ["#inMTEL2", randomText(DIGITS, 4)],
            ["#inMTEL3", randomText(DIGITS, 4)],
            // ['input[name="inMemail1"]', id], // Email is already verified in the preceding step.
            ["#inMid", id],
            ["#inMpw1", pw],
            ["#inMpw2", pw],
        ]) {
            await page.locator(selector).fill(value, { timeout: 5000 });
        }
        // await page.locator("#uemail2").click({ timeout: 5000 });
        // await page.locator('[data-id="select_list"] a[dg-data="naver.com"]').click({ timeout: 5000 });

        phase = "아이디 중복 확인";
        id = await checkSignupId(page, savedIds, id);
        phase = "전화번호와 동일 선택";
        await clickSignupCheckbox(page, "#chkCopyTel");
        phase = "이용약관 동의";
        await clickSignupCheckbox(page, "#chkTerm");
        phase = "개인정보 보호정책 동의";
        await clickSignupCheckbox(page, "#chkPrivacy");

        setPhase("우편번호 검색 및 주소 선택");
        await selectSignupAddress(page, { signal, diagnostics });

        // 입력 완료 후 양식을 불필요하게 대기시키지 않고 바로 제출한다.
        if (signal?.aborted) {
            return { canceled: true };
        }

        /**
         * 4. 제출 이후 발생하는 alert / HTTP 오류 감시
         */
        setPhase("가입 제출 및 완료 확인");

        let reportFailure;

        const failurePromise = new Promise(resolve => {
            reportFailure = message => {
                resolve({
                    type: "error",
                    message,
                });
            };
        });

        /** 5. JavaScript alert / confirm 감지 */
        const onSignupDialog = async dialog => {
            const type = dialog.type();
            const message = dialog.message().trim();
            if (type === "alert" && diagnostics) {
                const values = [id, pw, name, submittedCredentials?.id, submittedCredentials?.pw,
                    proxy.username, proxy.password, sessionProxy?.username];
                const withoutEmail = message.replace(/[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+/g, "[REDACTED]");
                const redacted = values.filter(Boolean).reduce((text, value) => text.replaceAll(value, "[REDACTED]"), withoutEmail);
                diagnostics.record("signup.submit-alert", { message: redacted });
            }

            try {
                await dialog.accept();
            } catch {
                /** 브라우저 종료 등으로 다이얼로그가 사라진 경우 */
            }

            /** alert 메시지를 오류로 전달 */
            if (type === "alert") {
                reportFailure(
                    `가입 제출 알림: ${message || "내용 없는 alert가 발생했습니다."}`
                );
            }
        };

        /** 6. 천유 사이트의 가입 HTTP 응답 감지 */
        const onSignupResponse = response => {
            let request;

            try {
                request = response.request();

                const url = new URL(response.url());

                /** 천유 사이트의 메인 프레임 요청만 확인 */
                if (!CHEONYU_HOSTS.includes(url.hostname)) return;
                if (request.frame() !== page.mainFrame()) return;

                /** POST 요청 및 페이지 이동 응답 확인 */
                if (
                    request.method() !== "POST" &&
                    !request.isNavigationRequest()
                ) {
                    return;
                }
            } catch {
                return;
            }

            /** HTTP 및 JSON 응답 내용 분석 */
            void getSignupHttpError(response)
                .then(message => {
                    if (message) {
                        reportFailure(message);
                    }
                })
                .catch(() => {
                    if (!response.ok()) {
                        reportFailure(
                            `HTTP ${response.status()} ${response.statusText()}`
                        );
                    }
                });
        };

        /** 7. 네트워크 요청 실패 감지 */
        const onSignupRequestFailed = request => {
            if (request === signupPost) signupPostFailed = true;
            try {
                const url = new URL(request.url());

                if (!CHEONYU_HOSTS.includes(url.hostname)) return;
                if (request.method() !== "POST") return;

                reportFailure(
                    `가입 요청 실패: ${request.failure()?.errorText || "네트워크 연결 오류"}`
                );
            } catch {
                /** URL 분석이 불가능한 요청은 제외 */
            }
        };

        /** 8. 제출 전에 이벤트 리스너 등록 */
        page.on("dialog", onSignupDialog);
        page.on("response", onSignupResponse);
        page.on("requestfailed", onSignupRequestFailed);

        try {
            // 2~16초 사이 랜덤 지연 후 실제 클릭 직전에 프록시를 확인한다.
            const signupClickDelay = 2000 + randomInt(14001);
            await page.waitForTimeout(signupClickDelay);
            await checkEgressIp("before-submit");

            /**
             * 9. 완료 페이지 이동을 미리 감시
             * - 성공 페이지 이동
             * - alert / HTTP 오류
             * - 30초 타임아웃 중 먼저 발생한 결과 확인
             */
            const completionPromise = page.waitForURL(
                isCompleteUrl,
                {
                    waitUntil: "domcontentloaded",
                    timeout: 30000,
                }
            ).then(
                () => ({ type: "completed" }),
                () => ({ type: "timeout" })
            );

            /**
             * 10. 실제 가입 제출 버튼 클릭
             * - alert로 클릭이 중단될 경우에도 오류 감지
             */
            submitClickStarted = true;
            const clickResult = await Promise.race([
                page.locator("#btnJoin").click({
                    timeout: 5000,
                    noWaitAfter: true,
                }).then(
                    () => ({ type: "clicked" }),
                    () => ({ type: "clickFailed" })
                ),
                failurePromise,
            ]);

            if (clickResult.type === "error") {
                throw new SignupSubmitError(clickResult.message);
            }

            if (clickResult.type === "clickFailed") {
                throw new SignupSubmitError(
                    "가입 제출 버튼을 클릭하지 못했습니다."
                );
            }

            /**
             * 11. 가입 완료 또는 오류 발생 대기
             */
            const result = await Promise.race([
                completionPromise,
                failurePromise,
            ]);

            if (result.type === "error") {
                throw new SignupSubmitError(result.message);
            }

            if (result.type === "timeout") {
                throw new SignupSubmitError(
                    "가입 제출 후 30초 안에 완료 페이지로 이동하지 않았습니다."
                );
            }

            /**
             * 12. 기존 가입 성공 검증 유지
             */
            if (!signupPosted) {
                throw new SignupSubmitError(
                    "가입 POST 요청을 확인하지 못했습니다."
                );
            }

            if (!completeResponse?.ok()) {
                throw new SignupSubmitError(
                    `가입 완료 HTTP 응답 오류: ${completeResponse?.status() || "응답 없음"}`
                );
            }

            if (!submittedCredentials) {
                throw new SignupSubmitError(
                    "가입 완료 후 계정 정보를 확인하지 못했습니다."
                );
            }

            return submittedCredentials;

        } finally {
            /**
             * 13. 제출 감시 이벤트 해제
             */
            page.off("dialog", onSignupDialog);
            page.off("response", onSignupResponse);
            page.off("requestfailed", onSignupRequestFailed);
        }
    } catch (error) {
        /**
         * 14. 사용자가 중단한 작업 구분
         */
        if (signal?.aborted) {
            return { canceled: true };
        }

        /**
         * 15. 가입 제출 중 발생한 실제 오류 전달
         */
        if (error instanceof SignupSubmitError) {
            throw new Error(
                `천유 계정 생성 실패 (${phase}): ${error.message}` +
                (diagnostics ? ` 진단 기록: ${diagnostics.filePath}` : "")
            );
        }

        /**
         * 16. 브라우저가 종료된 경우 취소 처리
         */
        if (
            page?.isClosed() ||
            (browser && !browser.isConnected())
        ) {
            return { canceled: true };
        }

        /**
         * 17. 나머지 오류는 기존과 동일하게 보호 처리
         * - Playwright 내부 로그에 개인정보가 포함될 수 있음
         */
        const duplicate = /strict mode violation/i.test(String(error?.message || ""));
        const reason = duplicate ? "중복된 페이지 요소" : error?.name === "TimeoutError" ? "대기 시간 초과" : "페이지 처리 실패";
        const [signup, email] = await Promise.all([
            inspectSignupControls(page, { emailInput: "#signup-email-address", codeInput: "#signup-email-code" }),
            inspectSignupControls(mailbox, { address: MAILBOX_ADDRESS, copyButton: MAILBOX_COPY, messages: MAILBOX_MESSAGES }),
        ]);
        const details = {
            phase, reason, ...describeSignupError(error), signup, email
        };
        console.error("[SIGNUP] 가입 단계 실패", details);
        diagnostics?.record("signup.failed", details);
        throw new Error(`천유 계정 생성 중 오류가 발생했습니다 (${phase}: ${reason}).` +
            (diagnostics ? ` 진단 기록: ${diagnostics.filePath}` : ""));
    } finally {
        signal?.removeEventListener("abort", cancel);
        await browser?.close().catch(() => { });
        diagnostics?.record("signup.submission", {
            clickStarted: submitClickStarted,
            postObserved: Boolean(signupPost),
            requestHost: signupRequestHost,
            responseStatus: signupResponseStatus,
            requestFailed: signupPostFailed,
        });
        await diagnostics?.flush();
    }
}

module.exports = { runTestAccountSignup };


// const { randomInt, randomUUID } = require("node:crypto");
// const { chromium } = require("rebrowser-playwright");
// const { createCollectionProxy, inferProxyProvider } = require("../src/utils/collection-proxy");
// const { requireProxy } = require("../src/utils/required-proxy");
// const { createCollectionDiagnostics } = require("../src/utils/collection-diagnostics");

// const HOME_URL = "https://cheonyu.com/";
// const SIGNUP_EMAIL_PATH = "/member/signup_email.php";
// const TEMP_MAIL_URL = "https://tmailor.com/ko/";
// const MAILBOX_ADDRESS = 'input[name="currentEmailAddress"]';
// const MAILBOX_COPY = 'button[aria-label="현재 이메일 주소 복사"]';
// const MAILBOX_MESSAGES = ":is(ul#inboxs, ul#inbox) li a";
// const SIGNUP_PATH = "/member/join_step012.html";
// const COMPLETE_PATH = "/member/join_step023.html";
// const NAME_GENERATOR_URL = new URL("https://fanmooz.com/현대-이름생성기/");
// const POSTCODE_ORIGIN = "https://postcode.map.kakao.com";
// const POSTCODE_SEARCH_URL = `${POSTCODE_ORIGIN}/search`;
// const POSTCODE_ATTEMPTS = 15;
// const ID_CHECK_ATTEMPTS = 5;
// const ADDRESS_LOOKUP = "a.find-addr.chk_addr.ptsans";
// const CHEONYU_HOSTS = ["cheonyu.com", "www.cheonyu.com"];
// const LETTERS = "abcdefghijklmnopqrstuvwxyz";
// const DIGITS = "0123456789";
// const SYMBOLS = "!@#$%";

// function randomText(characters, length) {
//     return Array.from({ length }, () => characters[randomInt(characters.length)]).join("");
// }

// function randomId() {
//     const letters = randomText(LETTERS, randomInt(3, 7));
//     const digits = randomText(DIGITS, randomInt(1, 4));
//     // The live form requires a lowercase first character.
//     return letters + digits;
// }

// function randomPassword() {
//     const groups = [
//         randomText(LETTERS, randomInt(4, 7)),
//         randomText(DIGITS, randomInt(2, 5)),
//         randomText(SYMBOLS, 2),
//     ];
//     for (let index = groups.length - 1; index > 0; index--) {
//         const other = randomInt(index + 1);
//         [groups[index], groups[other]] = [groups[other], groups[index]];
//     }
//     return groups.join("");
// }

// function unusedLocalId(savedIds) {
//     const taken = new Set(savedIds.map(id => id.toLowerCase()));
//     for (let attempt = 0; attempt < 30; attempt++) {
//         const id = randomId();
//         if (!taken.has(id)) return id;
//     }
//     throw new Error("새 아이디를 만들지 못했습니다.");
// }

// function isCheonyuPath(value, pathname) {
//     const url = new URL(value);
//     return url.protocol === "https:" && !url.port && !url.username && !url.password &&
//         CHEONYU_HOSTS.includes(url.hostname) && url.pathname === pathname;
// }

// function isCompleteUrl(value) {
//     const url = new URL(value);
//     return isCheonyuPath(url, COMPLETE_PATH) && Boolean(url.searchParams.get("inname")?.trim());
// }

// async function openNameGenerator(page) {
//     const response = await page.goto(NAME_GENERATOR_URL.href, { waitUntil: "domcontentloaded", timeout: 60000 });
//     const current = new URL(page.url());
//     if (!response?.ok() || current.origin !== NAME_GENERATOR_URL.origin || current.pathname !== NAME_GENERATOR_URL.pathname) {
//         throw new Error("이름 생성기를 열 수 없습니다.");
//     }
// }

// async function generateName(page) {
//     await page.bringToFront();
//     await page.locator('input[type="button"][value="남자 이름 생성"]').click({ timeout: 5000 });
//     const output = page.locator("#random_name");
//     await output.filter({ hasText: /^[가-힣]{2,6}$/ }).waitFor({ timeout: 5000 });
//     return (await output.textContent()).trim();
// }

// async function openMailbox(mailbox) {
//     const response = await mailbox.goto(TEMP_MAIL_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
//     if (!response?.ok() || new URL(mailbox.url()).origin !== new URL(TEMP_MAIL_URL).origin) {
//         throw new Error("임시 이메일 페이지를 열 수 없습니다.");
//     }
//     await mailbox.locator(`${MAILBOX_ADDRESS}:visible`).first().waitFor({ state: "visible", timeout: 60000 });
// }

// async function openSignupEmail(page, setPhase) {
//     await page.bringToFront();
//     setPhase("천유 회원등록 화면 연결");
//     const isEmailUrl = url => isCheonyuPath(url, SIGNUP_EMAIL_PATH) && new URL(url).searchParams.get("target") === "pc_pre";
//     if (!isCheonyuPath(page.url(), "/member/join.html") && !isCheonyuPath(page.url(), SIGNUP_EMAIL_PATH)) {
//         await page.locator('a[href$="member/join.html"]:visible').first().click({ timeout: 5000, noWaitAfter: true });
//     }
//     await page.waitForURL(url => isCheonyuPath(url, "/member/join.html") || isCheonyuPath(url, SIGNUP_EMAIL_PATH),
//         { waitUntil: "domcontentloaded", timeout: 60000 });

//     setPhase("천유 이메일 인증 화면 진입");
//     const address = page.locator("#signup-email-address:visible").first();
//     const emailMethod = page.getByRole("link", { name: "이메일 인증", exact: true })
//         .or(page.getByRole("button", { name: "이메일 인증", exact: true }));
//     const preSignup = page.locator('a[href*="signup_email.php"][href*="target=pc_pre"]:visible, a[href$="join_step012.html"]:visible').first();
//     // join.html can redirect straight to email verification instead of showing a choice page.
//     await address.or(preSignup).or(emailMethod).first().waitFor({ state: "visible", timeout: 60000 });
//     if (!isCheonyuPath(page.url(), SIGNUP_EMAIL_PATH)) await preSignup.click({ timeout: 5000, noWaitAfter: true });
//     await page.waitForURL(url => isCheonyuPath(url, SIGNUP_EMAIL_PATH),
//         { waitUntil: "domcontentloaded", timeout: 60000 });
//     if (!isEmailUrl(page.url())) {
//         // The main registration link currently defaults to pc_business; this flow uses pc_pre.
//         setPhase("천유 예비사업자 이메일 인증 화면 연결");
//         const destination = new URL(page.url());
//         destination.searchParams.set("target", "pc_pre");
//         await page.goto(destination.href,
//             { referer: page.url(), waitUntil: "domcontentloaded", timeout: 60000 });
//     }
//     await page.waitForURL(isEmailUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
//     await address.or(emailMethod).first().waitFor({ state: "visible", timeout: 60000 });
//     if (!(await address.isVisible())) {
//         setPhase("천유 이메일 인증 방식 선택");
//         await emailMethod.first().click({ timeout: 5000, noWaitAfter: true });
//     }
//     await address.waitFor({ state: "visible", timeout: 60000 });
// }

// function watchMailboxAds(mailbox, onDismiss) {
//     let stopped = false;
//     let timer;
//     let pending;
//     const closeSelector = '#dismiss-button:visible, #dismiss-button-element:visible, ' +
//         '[role="button"][aria-label="광고 닫기"]:visible, [role="button"][aria-label="Close ad"]:visible';
//     const isAdFrame = frame => {
//         for (let current = frame; current && current !== mailbox.mainFrame(); current = current.parentFrame()) {
//             try {
//                 const host = new URL(current.url()).hostname;
//                 if (["doubleclick.net", "googlesyndication.com", "googleadservices.com"]
//                     .some(domain => host === domain || host.endsWith(`.${domain}`))) return true;
//             } catch { /* An ad's inner frame may still be about:blank. Inspect its parent. */ }
//         }
//         return false;
//     };
//     const scan = async () => {
//         try {
//             if (stopped || mailbox.isClosed()) return;
//             for (const frame of mailbox.frames()) {
//                 if (stopped) break;
//                 if (!isAdFrame(frame)) continue;
//                 try {
//                     const close = frame.locator(closeSelector).first();
//                     if (!(await close.isVisible())) continue;
//                     // Only use the ad's dismiss control, never the creative or its destination link.
//                     await close.click({ timeout: 1500, noWaitAfter: true });
//                     onDismiss();
//                     break;
//                 } catch { /* Closing an ad can detach its iframe or navigate the mailbox. */ }
//             }
//         } catch { /* A closed mailbox must not leave a failing background task. */ }
//         finally {
//             if (!stopped && !mailbox.isClosed()) timer = setTimeout(() => { pending = scan(); }, 500);
//         }
//     };
//     const stop = () => { stopped = true; clearTimeout(timer); };
//     mailbox.on("close", stop);
//     pending = scan();
//     return async () => {
//         stop();
//         mailbox.off("close", stop);
//         await pending;
//     };
// }

// async function verifySignupEmail(page, mailbox, setPhase, onAdDismiss = () => {}) {
//     // The watcher runs alongside click/navigation waits, including #google_vignette redirects.
//     const stopAds = watchMailboxAds(mailbox, onAdDismiss);
//     try { return await verifySignupEmailFlow(page, mailbox, setPhase); }
//     finally { await stopAds(); }
// }

// async function refreshMailbox(mailbox, timeout) {
//     const refresh = mailbox.getByRole("button", { name: /새로고침|refresh/i })
//         .or(mailbox.getByRole("link", { name: /새로고침|refresh/i })).first();
//     if (await refresh.isVisible()) await refresh.click({ timeout, noWaitAfter: true });
//     else await mailbox.reload({ waitUntil: "domcontentloaded", timeout });
// }

// async function verifySignupEmailFlow(page, mailbox, setPhase) {
//     setPhase("임시 이메일 주소 확인");
//     await mailbox.bringToFront();
//     const addressHandle = await mailbox.waitForFunction(() => {
//         const field = [...document.querySelectorAll('input[name="currentEmailAddress"]')].find(input => {
//             const rect = input.getBoundingClientRect();
//             return rect.width > 0 && rect.height > 0 && getComputedStyle(input).visibility === "visible";
//         });
//         const value = field?.value?.trim() || "";
//         return value.length <= 50 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value : false;
//     }, null, { polling: 500, timeout: 120000 });
//     let address;
//     try { address = await addressHandle.jsonValue(); }
//     finally { await addressHandle.dispose(); }

//     setPhase("임시 이메일 주소 복사");
//     await mailbox.locator(`${MAILBOX_COPY}:visible`).first().click({ timeout: 30000 });
//     // Use the copied field's value so verification does not depend on OS clipboard permissions.
//     if ((await mailbox.locator(`${MAILBOX_ADDRESS}:visible`).first().inputValue()).trim() !== address) {
//         throw new Error("인증 도중 임시 이메일 주소가 변경되었습니다.");
//     }
//     const inboxUrl = mailbox.url();
//     const mailOrigin = new URL(TEMP_MAIL_URL).origin;
//     setPhase("천유 인증 이메일 입력");
//     await page.bringToFront();
//     await page.locator("#signup-email-address:visible").first().fill(address, { timeout: 5000 });
//     setPhase("가입 이메일 인증번호 발송");
//     await page.locator('button[name="action"][value="send"]').click({ timeout: 5000, noWaitAfter: true });
//     await page.locator("#signup-email-code").waitFor({ state: "visible", timeout: 60000 });

//     setPhase("가입 이메일 인증번호 수신 대기");
//     await mailbox.bringToFront();
//     let verification;
//     const visitedMessages = [];
//     const deadline = performance.now() + 180000;
//     while (!verification && performance.now() < deadline) {
//         let messageHandle;
//         let message;
//         try {
//             messageHandle = await mailbox.waitForFunction(({ visitedMessages, address, selector, mailOrigin }) => {
//                 const field = [...document.querySelectorAll('input[name="currentEmailAddress"]')].find(input => {
//                     const rect = input.getBoundingClientRect();
//                     return rect.width > 0 && rect.height > 0 && getComputedStyle(input).visibility === "visible";
//                 });
//                 const currentAddress = field?.value?.trim();
//                 // A navigation can temporarily clear the DOM. A different real address cancels verification.
//                 if (currentAddress && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(currentAddress) && currentAddress !== address) {
//                     return { mailboxChanged: true };
//                 }
//                 // Wait for a list item, not sender/preview metadata or an emailid query parameter.
//                 const links = [...document.querySelectorAll(selector)];
//                 for (const [index, link] of links.entries()) {
//                     const href = link.getAttribute("href");
//                     let key = `item:${index}`;
//                     if (href) {
//                         let url;
//                         try { url = new URL(href, document.baseURI); } catch { continue; }
//                         if (url.origin !== mailOrigin || url.username || url.password) continue;
//                         key = url.href;
//                     }
//                     if (visitedMessages.includes(key)) continue;
//                     const rect = link.getBoundingClientRect();
//                     if (!rect.width || !rect.height || getComputedStyle(link).visibility !== "visible") continue;
//                     return { key, href, index };
//                 }
//                 return false;
//             }, { visitedMessages, address, selector: MAILBOX_MESSAGES, mailOrigin },
//             { polling: 250, timeout: Math.min(3000, Math.max(1, deadline - performance.now())) });
//             message = await messageHandle.jsonValue();
//         } catch (error) {
//             if (error.name !== "TimeoutError") throw error;
//             if (performance.now() >= deadline) break;
//             setPhase("가입 이메일 받은편지함 새로고침");
//             await refreshMailbox(mailbox, Math.min(30000, Math.max(1, deadline - performance.now())));
//             setPhase("가입 이메일 인증번호 수신 대기");
//             continue;
//         } finally {
//             await messageHandle?.dispose();
//         }
//         if (message.mailboxChanged) throw new Error("인증 도중 임시 이메일 주소가 변경되었습니다.");
//         visitedMessages.push(message.key);
//         setPhase("가입 이메일 인증메일 열기");
//         const link = message.href
//             ? mailbox.locator(`${MAILBOX_MESSAGES}[href=${JSON.stringify(message.href)}]`).first()
//             : mailbox.locator(MAILBOX_MESSAGES).nth(message.index);
//         await link.click({ timeout: Math.min(30000, Math.max(1, deadline - performance.now())) });
//         setPhase("가입 이메일 상세 인증번호 확인");
//         let codeHandle;
//         try {
//             codeHandle = await mailbox.waitForFunction(mailOrigin => {
//                 if (location.origin !== mailOrigin) return false;
//                 const title = document.getElementById("read-page-h1")?.textContent || "";
//                 const match = title.match(/인증번호\s*[:：]?\s*(\d+)/);
//                 return match ? { code: /^\d{6}$/.test(match[1]) ? match[1] : null } : false;
//             }, mailOrigin, { polling: 250, timeout: Math.min(30000, Math.max(1, deadline - performance.now())) });
//             const result = await codeHandle.jsonValue();
//             if (result.code) verification = result;
//         } catch (error) {
//             if (error.name !== "TimeoutError") throw error;
//         } finally {
//             await codeHandle?.dispose();
//         }
//         if (!verification && performance.now() < deadline) {
//             setPhase("가입 이메일 인증번호 수신 대기");
//             await mailbox.goto(inboxUrl, { waitUntil: "domcontentloaded", timeout: Math.min(30000, Math.max(1, deadline - performance.now())) });
//         }
//     }
//     if (!verification) throw new Error("3분 동안 천유 가입 인증 메일을 확인하지 못했습니다.");

//     setPhase("가입 이메일 인증번호 확인");
//     await page.bringToFront();
//     await page.locator("#signup-email-code").fill(verification.code, { timeout: 5000 });
//     const [verifiedResponse] = await Promise.all([
//         page.waitForResponse(response => response.request().isNavigationRequest() &&
//             response.request().frame() === page.mainFrame() && isCheonyuPath(response.url(), SIGNUP_PATH),
//             { timeout: 60000 }),
//         page.locator("#verify-code").click({ timeout: 5000, noWaitAfter: true }),
//     ]);
//     await page.waitForURL(url => isCheonyuPath(url, SIGNUP_PATH),
//         { waitUntil: "domcontentloaded", timeout: 60000 });
//     return verifiedResponse;
// }

// function isPostcodeSearch(url) {
//     return url.origin === POSTCODE_ORIGIN && url.pathname === "/search";
// }

// function nextPostcode(used) {
//     let code;
//     do {
//         code = String(randomInt(1000, 64000)).padStart(5, "0");
//     } while (used.has(code));
//     used.add(code);
//     return code;
// }

// async function postcodeFrame(popup) {
//     if (isPostcodeSearch(new URL(popup.url()))) return popup.mainFrame();

//     // Kakao opens a wrapper window and navigates a child frame to the search form.
//     const iframe = await popup.locator(`iframe[src^="${POSTCODE_SEARCH_URL}?"]`).elementHandle({ timeout: 10000 });
//     try {
//         const frame = await iframe.contentFrame();
//         if (!frame) throw new Error("카카오 주소 검색 화면을 찾지 못했습니다.");
//         await frame.waitForURL(isPostcodeSearch, { waitUntil: "domcontentloaded", timeout: 10000 });
//         return frame;
//     } finally {
//         await iframe.dispose().catch(() => {});
//     }
// }

// async function selectSignupAddress(page) {
//     const [popup] = await Promise.all([
//         page.waitForEvent("popup", { timeout: 10000 }),
//         page.locator(ADDRESS_LOOKUP).click({ timeout: 5000 }),
//     ]);
//     const frame = await postcodeFrame(popup);
//     const field = frame.locator('#searchForm input[name="region_name"]');
//     const search = frame.locator("#searchForm .btn_search");
//     const firstAddress = frame.locator(
//         "ul.list_post > li:first-child button.link_post:not(.link_english):not(.link_btn_map):visible",
//     ).first();
//     const noResults = frame.locator(".desc_post .emph_bold:visible").filter({ hasText: /^검색결과가 없습니다\.$/ }).first();
//     const used = new Set();

//     for (let attempt = 0; attempt < POSTCODE_ATTEMPTS; attempt++) {
//         const code = nextPostcode(used);
//         await field.fill(code, { timeout: 5000 });
//         await Promise.all([
//             frame.waitForURL(url => isPostcodeSearch(url) && url.searchParams.get("region_name") === code,
//                 { waitUntil: "domcontentloaded", timeout: 10000 }),
//             search.click({ timeout: 5000 }),
//         ]);
//         await firstAddress.or(noResults).first().waitFor({ state: "visible", timeout: 8000 });
//         if (await noResults.isVisible()) continue;

//         await firstAddress.click({ timeout: 5000 });
//         // Kakao sends the selected address back to the original Cheonyu form.
//         await page.waitForFunction(() => /^\d{5}$/.test(document.getElementById("inMpost")?.value) &&
//             Boolean(document.getElementById("inMaddr1")?.value.trim()), null, { timeout: 5000 });
//         return;
//     }
//     throw new Error("검색 결과가 있는 우편번호를 찾지 못했습니다.");
// }

// async function checkSignupId(page, savedIds, initialId) {
//     const checkedIds = [];
//     let id = initialId;
//     for (let attempt = 0; attempt < ID_CHECK_ATTEMPTS; attempt++) {
//         await page.locator("#inMid").fill(id, { timeout: 5000 });
//         // Keep the verified email when an already-used ID is replaced.
//         // if (attempt > 0) {
//         //     await page.locator('input[name="inMemail1"]').fill(id, { timeout: 5000 });
//         // }
//         await page.locator(".chk_id").click({ timeout: 5000 });
//         await page.waitForFunction(expectedId => {
//             const confirmedId = document.getElementById("inMid2")?.value;
//             const message = document.getElementById("msgID")?.textContent || "";
//             return confirmedId === expectedId || message.includes("이미 사용되어진 아이디입니다.");
//         }, id, { timeout: 15000 });

//         if (await page.locator("#inMid2").inputValue() === id) return id;
//         checkedIds.push(id);
//         id = unusedLocalId([...savedIds, ...checkedIds]);
//     }
//     throw new Error("사용할 수 있는 아이디를 확인하지 못했습니다.");
// }

// async function clickSignupCheckbox(page, selector) {
//     const checkbox = page.locator(selector);
//     if (await checkbox.isChecked()) return;

//     await checkbox.locator("xpath=..").click({ timeout: 5000 });
//     if (!(await checkbox.isChecked())) {
//         throw new Error("필수 체크 항목을 선택하지 못했습니다.");
//     }
// }
// /**
//  * 1. 천유 가입 HTTP 응답 오류 분석
//  * - HTTP 4xx/5xx 감지
//  * - HTTP 200이어도 JSON 실패 응답 감지
//  * - HTML 전체 대신 오류 메시지만 추출
//  */
// async function getSignupHttpError(response) {
//     const failed = !response.ok();
//     const contentType = response.headers()["content-type"] || "";

//     if (!failed && !contentType.includes("json")) return "";

//     let detail = "";

//     try {
//         if (contentType.includes("json")) {
//             const data = await response.json();

//             const isFailure =
//                 data?.success === false ||
//                 data?.result === false ||
//                 data?.status === "error" ||
//                 data?.status === "fail" ||
//                 Boolean(data?.error);

//             if (!failed && !isFailure) return "";

//             detail = String(
//                 data?.message ||
//                 data?.msg ||
//                 data?.error?.message ||
//                 data?.error ||
//                 data?.detail ||
//                 "서버가 가입 요청을 거부했습니다."
//             );
//         } else if (contentType.includes("html")) {
//             const html = (await response.text()).slice(0, 20000);

//             detail =
//                 html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ||
//                 "";
//         } else if (contentType.includes("text/plain")) {
//             detail = await response.text();
//         }
//     } catch {
//         /** 응답 본문을 읽지 못해도 HTTP 상태는 유지 */
//     }

//     detail = String(detail)
//         .replace(/<[^>]*>/g, " ")
//         .replace(/\s+/g, " ")
//         .trim()
//         .slice(0, 300);

//     return failed
//         ? `HTTP ${response.status()} ${response.statusText()}${detail ? `: ${detail}` : ""}`
//         : `서버 가입 오류: ${detail}`;
// }

// /** 2. 제출 과정에서 확인된 오류를 구분 */
// class SignupSubmitError extends Error {
//     constructor(message) {
//         super(message);
//         this.name = "SignupSubmitError";
//     }
// }

// // Record only control counts and page paths, never field values or message contents.
// async function inspectSignupControls(page, selectors) {
//     if (!page || page.isClosed()) return { closed: true };
//     let url;
//     try { const current = new URL(page.url()); url = current.origin + current.pathname; } catch { url = ""; }
//     let timer;
//     try {
//         const controls = await Promise.race([
//             page.evaluate(selectors => Object.fromEntries(Object.entries(selectors).map(([name, selector]) => {
//                 const nodes = [...document.querySelectorAll(selector)];
//                 const visible = nodes.filter(node => {
//                     const rect = node.getBoundingClientRect();
//                     return rect.width > 0 && rect.height > 0 && getComputedStyle(node).visibility === "visible";
//                 });
//                 return [name, { total: nodes.length, visible: visible.length }];
//             })), selectors),
//             new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("snapshot timeout")), 1500); }),
//         ]);
//         return { url, controls };
//     } catch { return { url, unavailable: true }; }
//     finally { clearTimeout(timer); }
// }

// async function runTestAccountSignup(savedIds, { browserType = chromium, signal, proxy, diagnosticDirectory } = {}) {
//     if (signal?.aborted) return { canceled: true };
//     proxy = requireProxy(proxy, "천유 계정 생성");
//     let browser;
//     let page;
//     let mailbox;
//     let phase = "가입 브라우저 준비";
//     const diagnostics = diagnosticDirectory ? createCollectionDiagnostics({
//         directory: diagnosticDirectory, runId: `signup-${Date.now()}-${randomUUID()}`,
//     }) : null;
//     const setPhase = value => { phase = value; diagnostics?.record("signup.phase", { phase }); };
//     const cancel = () => { void browser?.close().catch(() => {}); };
//     try {
//         browser = await browserType.launch({ headless: false, timeout: 15000 });
//         if (signal?.aborted) return { canceled: true };
//         signal?.addEventListener("abort", cancel, { once: true });
//         const provider = proxy && inferProxyProvider(proxy.server);
//         const sessionProxy = ["decodo", "dataimpulse"].includes(provider)
//             ? createCollectionProxy(proxy, true, provider) : proxy;
//         const context = await browser.newContext(sessionProxy ? { proxy: sessionProxy } : {});
//         page = await context.newPage();
//         phase = "천유 메인 페이지 열기";
//         const homeResponse = await page.goto(HOME_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
//         if (!homeResponse?.ok() || !isCheonyuPath(page.url(), "/")) {
//             throw new Error("천유 메인 페이지를 열 수 없습니다.");
//         }
//         mailbox = await context.newPage();
//         phase = "임시 이메일 페이지 열기";
//         await openMailbox(mailbox);
//         const namePage = await context.newPage();
//         phase = "작명 사이트 열기";
//         await openNameGenerator(namePage);

//         phase = "천유 가입 페이지 열기";
//         let submittedCredentials;
//         let signupPosted = false;
//         let completeResponse;
//         await page.exposeBinding("rememberCheonyuSignupCredentials", ({ frame }, values) => {
//             if (frame !== page.mainFrame() || !isCheonyuPath(frame.url(), SIGNUP_PATH)) return;
//             submittedCredentials = undefined;
//             const { id, pw } = values || {};
//             if (typeof id === "string" && /^[a-z][a-z0-9_]{3,11}$/.test(id) &&
//                 typeof pw === "string" && pw.length >= 4 && pw.length <= 20) {
//                 submittedCredentials = { id, pw };
//             }
//         });
//         await page.addInitScript(({ hosts, pathname }) => {
//             if (window.top !== window || location.protocol !== "https:" || location.port ||
//                 !hosts.includes(location.hostname) || location.pathname !== pathname) return;

//             // Capture the final editable credentials only on the user's registration click.
//             document.addEventListener("click", event => {
//                 if (!event.isTrusted || !event.target?.closest?.("#btnJoin")) return;
//                 const id = document.getElementById("inMid")?.value;
//                 const pw = document.getElementById("inMpw1")?.value;
//                 const matchedPassword = pw === document.getElementById("inMpw2")?.value ? pw : null;
//                 void window.rememberCheonyuSignupCredentials({ id, pw: matchedPassword }).catch(() => {});
//             }, true);
//         }, { hosts: CHEONYU_HOSTS, pathname: SIGNUP_PATH });
//         page.on("request", request => {
//             if (request.isNavigationRequest() && isCheonyuPath(request.url(), SIGNUP_PATH) &&
//                 request.frame() === page.mainFrame()) {
//                 signupPosted = request.method() === "POST";
//             }
//         });
//         page.on("response", response => {
//             const request = response.request();
//             if (request.isNavigationRequest() && isCompleteUrl(response.url()) &&
//                 request.frame() === page.mainFrame()) {
//                 completeResponse = response;
//             }
//         });
//         await openSignupEmail(page, setPhase);
//         const response = await verifySignupEmail(page, mailbox, setPhase, () => {
//             diagnostics?.record("signup.mailbox-ad-dismissed", { phase });
//         });
//         if (!response?.ok() || !isCheonyuPath(page.url(), SIGNUP_PATH)) {
//             throw new Error("가입 페이지를 열 수 없습니다.");
//         }

//         phase = "이름 생성";
//         const name = await generateName(namePage);
//         await page.bringToFront();
//         phase = "생성한 정보 미리 입력";
//         let id = unusedLocalId(savedIds);
//         const pw = randomPassword();
//         for (const [selector, value] of [
//             ["#inMname", name],
//             ["#inMTEL1", "010"],
//             ["#inMTEL2", randomText(DIGITS, 4)],
//             ["#inMTEL3", randomText(DIGITS, 4)],
//             // ['input[name="inMemail1"]', id], // Email is already verified in the preceding step.
//             ["#inMid", id],
//             ["#inMpw1", pw],
//             ["#inMpw2", pw],
//         ]) {
//             await page.locator(selector).fill(value, { timeout: 5000 });
//         }
//         // await page.locator("#uemail2").click({ timeout: 5000 });
//         // await page.locator('[data-id="select_list"] a[dg-data="naver.com"]').click({ timeout: 5000 });

//         phase = "아이디 중복 확인";
//         id = await checkSignupId(page, savedIds, id);
//         phase = "전화번호와 동일 선택";
//         await clickSignupCheckbox(page, "#chkCopyTel");
//         phase = "이용약관 동의";
//         await clickSignupCheckbox(page, "#chkTerm");
//         phase = "개인정보 보호정책 동의";
//         await clickSignupCheckbox(page, "#chkPrivacy");

//         phase = "우편번호 검색 및 주소 선택";
//         try {
//             await selectSignupAddress(page);
//         } catch {
//             if (page.isClosed() || signal?.aborted) return { canceled: true };
//             await page.locator(ADDRESS_LOOKUP).evaluate(link => {
//                 const status = document.createElement("p");
//                 status.setAttribute("role", "status");
//                 status.textContent = "주소를 자동으로 선택하지 못했습니다. 주소 검색에서 직접 선택해 주세요.";
//                 link.insertAdjacentElement("afterend", status);
//             }, undefined, { timeout: 2000 }).catch(() => {});
//         }

//         await page.waitForFunction(() => /^\d{5}$/.test(document.getElementById("inMpost")?.value) &&
//             Boolean(document.getElementById("inMaddr1")?.value.trim()), null, { timeout: 0 });

//         // 입력 완료 후 양식을 불필요하게 대기시키지 않고 바로 제출한다.
// if (signal?.aborted) {
//     return { canceled: true };
// }

// /**
//  * 4. 제출 이후 발생하는 alert / HTTP 오류 감시
//  */
// phase = "가입 제출 및 완료 확인";

// let reportFailure;

// const failurePromise = new Promise(resolve => {
//     reportFailure = message => {
//         resolve({
//             type: "error",
//             message,
//         });
//     };
// });

// /** 5. JavaScript alert / confirm 감지 */
// const onSignupDialog = async dialog => {
//     const type = dialog.type();
//     const message = dialog.message().trim();

//     try {
//         await dialog.accept();
//     } catch {
//         /** 브라우저 종료 등으로 다이얼로그가 사라진 경우 */
//     }

//     /** alert 메시지를 오류로 전달 */
//     if (type === "alert") {
//         reportFailure(
//             `가입 제출 알림: ${message || "내용 없는 alert가 발생했습니다."}`
//         );
//     }
// };

// /** 6. 천유 사이트의 가입 HTTP 응답 감지 */
// const onSignupResponse = response => {
//     let request;

//     try {
//         request = response.request();

//         const url = new URL(response.url());

//         /** 천유 사이트의 메인 프레임 요청만 확인 */
//         if (!CHEONYU_HOSTS.includes(url.hostname)) return;
//         if (request.frame() !== page.mainFrame()) return;

//         /** POST 요청 및 페이지 이동 응답 확인 */
//         if (
//             request.method() !== "POST" &&
//             !request.isNavigationRequest()
//         ) {
//             return;
//         }
//     } catch {
//         return;
//     }

//     /** HTTP 및 JSON 응답 내용 분석 */
//     void getSignupHttpError(response)
//         .then(message => {
//             if (message) {
//                 reportFailure(message);
//             }
//         })
//         .catch(() => {
//             if (!response.ok()) {
//                 reportFailure(
//                     `HTTP ${response.status()} ${response.statusText()}`
//                 );
//             }
//         });
// };

// /** 7. 네트워크 요청 실패 감지 */
// const onSignupRequestFailed = request => {
//     try {
//         const url = new URL(request.url());

//         if (!CHEONYU_HOSTS.includes(url.hostname)) return;
//         if (request.method() !== "POST") return;

//         reportFailure(
//             `가입 요청 실패: ${request.failure()?.errorText || "네트워크 연결 오류"}`
//         );
//     } catch {
//         /** URL 분석이 불가능한 요청은 제외 */
//     }
// };

// /** 8. 제출 전에 이벤트 리스너 등록 */
// page.on("dialog", onSignupDialog);
// page.on("response", onSignupResponse);
// page.on("requestfailed", onSignupRequestFailed);

// try {
//     /**
//      * 9. 완료 페이지 이동을 미리 감시
//      * - 성공 페이지 이동
//      * - alert / HTTP 오류
//      * - 30초 타임아웃 중 먼저 발생한 결과 확인
//      */
//     const completionPromise = page.waitForURL(
//         isCompleteUrl,
//         {
//             waitUntil: "domcontentloaded",
//             timeout: 30000,
//         }
//     ).then(
//         () => ({ type: "completed" }),
//         () => ({ type: "timeout" })
//     );

//     /**
//      * 10. 실제 가입 제출 버튼 클릭
//      * - alert로 클릭이 중단될 경우에도 오류 감지
//      */
//     const clickResult = await Promise.race([
//         page.locator("#btnJoin").click({
//             timeout: 5000,
//             noWaitAfter: true,
//         }).then(
//             () => ({ type: "clicked" }),
//             () => ({ type: "clickFailed" })
//         ),
//         failurePromise,
//     ]);

//     if (clickResult.type === "error") {
//         throw new SignupSubmitError(clickResult.message);
//     }

//     if (clickResult.type === "clickFailed") {
//         throw new SignupSubmitError(
//             "가입 제출 버튼을 클릭하지 못했습니다."
//         );
//     }

//     /**
//      * 11. 가입 완료 또는 오류 발생 대기
//      */
//     const result = await Promise.race([
//         completionPromise,
//         failurePromise,
//     ]);

//     if (result.type === "error") {
//         throw new SignupSubmitError(result.message);
//     }

//     if (result.type === "timeout") {
//         throw new SignupSubmitError(
//             "가입 제출 후 30초 안에 완료 페이지로 이동하지 않았습니다."
//         );
//     }

//     /**
//      * 12. 기존 가입 성공 검증 유지
//      */
//     if (!signupPosted) {
//         throw new SignupSubmitError(
//             "가입 POST 요청을 확인하지 못했습니다."
//         );
//     }

//     if (!completeResponse?.ok()) {
//         throw new SignupSubmitError(
//             `가입 완료 HTTP 응답 오류: ${completeResponse?.status() || "응답 없음"}`
//         );
//     }

//     if (!submittedCredentials) {
//         throw new SignupSubmitError(
//             "가입 완료 후 계정 정보를 확인하지 못했습니다."
//         );
//     }

//     return submittedCredentials;

// } finally {
//     /**
//      * 13. 제출 감시 이벤트 해제
//      */
//     page.off("dialog", onSignupDialog);
//     page.off("response", onSignupResponse);
//     page.off("requestfailed", onSignupRequestFailed);
// }
// } catch (error) {
//     /**
//      * 14. 사용자가 중단한 작업 구분
//      */
//     if (signal?.aborted) {
//         return { canceled: true };
//     }

//     /**
//      * 15. 가입 제출 중 발생한 실제 오류 전달
//      */
//     if (error instanceof SignupSubmitError) {
//         throw new Error(
//             `천유 계정 생성 실패 (${phase}): ${error.message}`
//         );
//     }

//     /**
//      * 16. 브라우저가 종료된 경우 취소 처리
//      */
//     if (
//         page?.isClosed() ||
//         (browser && !browser.isConnected())
//     ) {
//         return { canceled: true };
//     }

//     /**
//      * 17. 나머지 오류는 기존과 동일하게 보호 처리
//      * - Playwright 내부 로그에 개인정보가 포함될 수 있음
//      */
//     const duplicate = /strict mode violation/i.test(String(error?.message || ""));
//     const reason = duplicate ? "중복된 페이지 요소" : error?.name === "TimeoutError" ? "대기 시간 초과" : "페이지 처리 실패";
//     const [signup, email] = await Promise.all([
//         inspectSignupControls(page, { emailInput: "#signup-email-address", codeInput: "#signup-email-code" }),
//         inspectSignupControls(mailbox, { address: MAILBOX_ADDRESS, copyButton: MAILBOX_COPY, messages: MAILBOX_MESSAGES }),
//     ]);
//     const details = { phase, reason, errorType: String(error?.name || "Error"),
//         operation: String(error?.message || "").match(/^([a-zA-Z]+\.[a-zA-Z]+):/)?.[1] || "",
//         signup, email };
//     console.error("[SIGNUP] 가입 단계 실패", details);
//     diagnostics?.record("signup.failed", details);
//     throw new Error(`천유 계정 생성 중 오류가 발생했습니다 (${phase}: ${reason}).` +
//         (diagnostics ? ` 진단 기록: ${diagnostics.filePath}` : ""));
//     } finally {
//         signal?.removeEventListener("abort", cancel);
//         await browser?.close().catch(() => {});
//         await diagnostics?.flush();
//     }
// }

// module.exports = { runTestAccountSignup };
