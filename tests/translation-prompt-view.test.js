const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { test } = require("node:test");
const { load } = require("cheerio");

process.env.PLAYWRIGHT_BROWSERS_PATH ||= "0";
const { chromium } = require("rebrowser-playwright");

test("번역 규칙 관리에서 최신순 조회, 재번역 결과 표시 및 개별 삭제를 지원한다", async t => {
  const publicRoot = path.resolve(__dirname, "../public");
  const $ = load(await fs.readFile(path.join(publicRoot, "index.html"), "utf8"));
  const button = $("#shippingAccountsPanel").prev().find("#openTranslationPromptButton");
  assert.equal(button.text().trim(), "번역 프롬프트 관리");
  assert.equal(button.closest("#settingsView").length, 1);

  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 900, height: 760 } });
  await context.setOffline(true);
  const page = await context.newPage();
  $("#settingsView").addClass("active");
  await page.setContent([
    $("#settingsView").toString(),
    $("#translationPromptDialog").toString(),
    '<select id="openAiProfileSelect" hidden><option value="selected">현재 키</option></select>',
  ].join("\n"));
  await page.addStyleTag({ path: path.join(publicRoot, "style.css") });
  await page.evaluate(() => {
    let rules = [
      { id: "old", sourceText: "우유", targetLanguage: "en", instruction: "Use milk", createdAt: "2026-11-30T15:30:00Z" },
      { id: "newer", sourceText: "과일", targetLanguage: "ja", instruction: "果物로 표기", createdAt: "2026-12-01T15:30:00Z" },
    ];
    window.ruleRequests = [];
    window.collectorApp = {
      listTranslationRules: async () => rules,
      getCredentialProfiles: async () => ({
        openAiKeys: [{ id: "first", name: "기본 키" }, { id: "selected", name: "현재 키" }],
      }),
      addTranslationRule: input => {
        window.ruleRequests.push({ action: "add", input });
        const { openAiProfileId, ...rule } = input;
        return new Promise(resolve => {
          window.finishAddition = () => {
            if (rules.some(({ id }) => id === "latest")) {
              resolve({ rules, reapplied: true, retranslation: { matched: 1, updated: 1 } });
              return;
            }
            rules.push({ ...rule, id: "latest", createdAt: "2026-12-02T15:30:00Z" });
            resolve({ rules, retranslation: { matched: 3, updated: 0, unchanged: 1, skipped: 1, failed: 1 } });
          };
        });
      },
      deleteTranslationRule: async id => {
        window.ruleRequests.push({ action: "delete", id });
        rules = rules.filter(rule => rule.id !== id);
        return rules;
      },
    };
  });
  await page.addScriptTag({ path: path.join(publicRoot, "translation-prompt-view.js") });

  const opener = page.locator("#openTranslationPromptButton");
  const dialog = page.getByRole("dialog", { name: "번역 프롬프트 관리" });
  const ruleNames = dialog.locator("li strong");
  const status = dialog.getByRole("status");
  const add = dialog.getByRole("button", { name: "규칙 추가" });

  await opener.click();
  await ruleNames.nth(1).waitFor();
  assert.deepEqual(await ruleNames.allTextContents(), ["과일", "우유"]);
  assert.match(await dialog.locator("time").first().textContent(), /2026\.\s*12\.\s*2/);
  assert.equal(await dialog.getByLabel("재번역에 사용할 OpenAI API 키").inputValue(), "selected");

  await dialog.getByLabel("찾을 단어").fill(" 사과 ");
  await dialog.getByLabel("번역 규칙", { exact: true }).fill(" 林檎로 표기 <b> ");
  await add.click();
  await status.getByText(/재번역할 상품을 확인/).waitFor();
  assert.equal(await add.isEnabled(), false);
  assert.equal(await dialog.getByRole("button", { name: "과일 일본어 규칙 삭제" }).isEnabled(), false);

  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await opener.click();
  await page.evaluate(() => window.finishAddition());
  await status.getByText(/대상 3건 중 0건 번역 갱신, 1건 기존 번역과 동일, 1건 제외, 1건 실패/).waitFor();
  assert.deepEqual(await ruleNames.allTextContents(), ["사과", "과일", "우유"]);
  assert.equal(await dialog.getByText("林檎로 표기 <b>", { exact: true }).count(), 1);

  await dialog.getByLabel("찾을 단어").fill("사과");
  await dialog.getByLabel("번역 규칙", { exact: true }).fill("林檎로 표기 <b>");
  await add.click();
  await page.evaluate(() => window.finishAddition());
  await status.getByText(/등록된 규칙을 다시 적용했습니다.*대상 1건 중 1건 번역 갱신/).waitFor();
  assert.deepEqual(await ruleNames.allTextContents(), ["사과", "과일", "우유"]);

  await dialog.getByRole("button", { name: "사과 일본어 규칙 삭제" }).click();
  await status.getByText(/규칙을 삭제했습니다/).waitFor();
  assert.deepEqual(await ruleNames.allTextContents(), ["과일", "우유"]);
  assert.deepEqual(await page.evaluate(() => window.ruleRequests), [
    { action: "add", input: { sourceText: "사과", targetLanguage: "ja", instruction: "林檎로 표기 <b>", openAiProfileId: "selected" } },
    { action: "add", input: { sourceText: "사과", targetLanguage: "ja", instruction: "林檎로 표기 <b>", openAiProfileId: "selected" } },
    { action: "delete", id: "latest" },
  ]);
});
