const { setTimeout: delay } = require("node:timers/promises");
const { normalizeWhitespace } = require("../../utils/common");

const SINGLE_OPTION = '[class*="OptionSelector_single-option"]:visible';
const OPTION_SELECTOR = '[class*="OptionSelector_option-selector"]:visible';
const DROPDOWN = 'button[class*="OptionSelector_btn-option"]:visible';
const OPTION_LIST = 'ul[class*="OptionSelector_option-list"]:visible';
const SELECTED_ROW = 'ul[class*="OptionSelector_selected-list"] > li:visible';
const SELECTED_TITLE = '[class*="OptionSelector_selected-item-tit"]';
const REMOVE_SELECTION = 'button[class*="OptionSelector_btn-delete"]';
const QUANTITY = 'input[data-qa-name="input-product-number"]:visible, input[aria-label="수량 입력"]:visible';
const PRICE = '[class*="OptionSelector_price-box"] .price';
const SOLD_OUT_BUTTON = /^(?:(?:일시\s*)?품절|재입고\s*알림(?:\s*신청)?)$/u;
const TOASTS = '[class*="Toast_"], [class*="Snackbar_"], [data-sonner-toast]';
const STOCK_LABEL = /최대\s*(?:(?:구매|주문|입력)\s*)?(?:가능(?:한)?\s*)?(?:개수|수량|재고(?:\s*수량)?)|(?:현재|남은|(?:구매|주문)\s*가능(?:한)?)\s*(?:개수|수량|재고(?:\s*수량)?)/u;
const LABELED_COUNT = new RegExp(`(?:${STOCK_LABEL.source})\\s*(?:가|은|는|이|:|：)?\\s*(\\d[\\d,]*)\\s*개`, "u");
const LIMITED_COUNT = /(?:최대\s*|재고\s*부족[^\d]{0,40})(\d[\d,]*)\s*개\s*(?:까지(?:만)?|만)\s*(?:구매|주문|입력)/u;
const QUANTITY_CAP = /최대\s*구매\s*(?:개수|수량)\s*(?:가|은|는|이)?\s*100\s*개\s*(?:까지만|까지\s*만)\s*입력/u;
const SOLD_OUT_NOTICE = /(?:품절된\s*상품|상품(?:이|은)\s*품절|남은\s*재고가\s*없)/u;
const STOCK_NOTICE = new RegExp(`${LABELED_COUNT.source}|${LIMITED_COUNT.source}|${QUANTITY_CAP.source}|${SOLD_OUT_NOTICE.source}`, "u");
const UI_TIMEOUT = 5000;
const NOTICE_TIMEOUT = 2500;

function parsePrice(text) {
  const match = normalizeWhitespace(text).match(/^(\d[\d,]*)\s*(?:원)?$/u);
  const value = match ? Number(match[1].replaceAll(",", "")) : NaN;
  return Number.isSafeInteger(value) ? value : null;
}

function readStockNotice(text) {
  const normalized = normalizeWhitespace(text);
  if (QUANTITY_CAP.test(normalized)) return { stockQuantity: 100, stockQuantityLowerBound: true };
  if (SOLD_OUT_NOTICE.test(normalized)) return { stockQuantity: 0, stockQuantityLowerBound: false };
  const match = normalized.match(LABELED_COUNT) || normalized.match(LIMITED_COUNT);
  const quantity = match ? Number(match[1].replaceAll(",", "")) : NaN;
  return Number.isSafeInteger(quantity) ? { stockQuantity: quantity, stockQuantityLowerBound: false } : null;
}

async function readStock(page, input, signal) {
  const initialValue = await input.inputValue();
  const notices = page.getByText(STOCK_NOTICE).filter({ visible: true });
  const toast = page.locator(TOASTS).filter({ hasText: STOCK_NOTICE, visible: true }).first();
  if (await toast.isVisible()) {
    // Some notifications reuse the same element and message for the next option.
    try {
      await toast.waitFor({ state: "hidden", timeout: 2000 });
    } catch (error) {
      if (error.name !== "TimeoutError") throw error;
    }
  }
  const previousNodes = await notices.elementHandles();
  const previousNotices = await Promise.all(previousNodes.map(async (node) => [node, await node.textContent()]));
  let changed = false;
  try {
    signal?.throwIfAborted();
    await input.fill("101", { timeout: UI_TIMEOUT });
    changed = true;
    await input.blur({ timeout: UI_TIMEOUT });

    const deadline = Date.now() + NOTICE_TIMEOUT;
    // A prior option can leave a toast visible while the new option is being checked.
    while (Date.now() < deadline) {
      signal?.throwIfAborted();
      const texts = await notices.evaluateAll((nodes, previous) => nodes
        .filter((node) => !previous.some(([oldNode, oldText]) => node === oldNode && node.textContent === oldText))
        .map((node) => node.textContent), previousNotices);
      const observed = texts.map(readStockNotice).filter(Boolean);
      if (observed.length) return observed.find((value) => !value.stockQuantityLowerBound) || observed[0];
      await delay(75, undefined, { signal });
    }
    return { stockQuantity: null, stockQuantityLowerBound: false };
  } finally {
    await Promise.all(previousNodes.map((node) => node.dispose()));
    if (changed && !signal?.aborted && await input.isVisible() && await input.isEnabled()) {
      await input.fill(initialValue, { timeout: UI_TIMEOUT });
      await input.blur({ timeout: UI_TIMEOUT });
    }
  }
}

async function openOptions(panel, button) {
  const list = panel.locator(OPTION_LIST).first();
  if (!await list.isVisible()) await button.click({ timeout: UI_TIMEOUT });
  const items = list.locator(":scope > li > button");
  await items.first().waitFor({ state: "visible", timeout: UI_TIMEOUT });
  return items;
}

async function removeSelection(rows) {
  const row = rows.nth(await rows.count() - 1);
  const remove = row.locator(REMOVE_SELECTION).first();
  await remove.click({ timeout: UI_TIMEOUT });
  await row.waitFor({ state: "hidden", timeout: UI_TIMEOUT });
}

async function readSingleInventory(page, quantity, soldOutButton, signal) {
  if (await quantity.isVisible() && await quantity.isEnabled()) {
    const stock = await readStock(page, quantity, signal);
    return { options: [], ...stock, soldOut: stock.stockQuantity === 0 };
  }
  const soldOut = await soldOutButton.isVisible();
  return { options: [], stockQuantity: soldOut ? 0 : null, stockQuantityLowerBound: false, soldOut: soldOut || null };
}

async function readOliveYoungOptions(page, { signal } = {}) {
  signal?.throwIfAborted();
  const single = page.locator(SINGLE_OPTION).first();
  const panel = page.locator(OPTION_SELECTOR).filter({ has: page.locator(`${DROPDOWN}, ${QUANTITY}`) }).first();
  const pageQuantity = page.locator(QUANTITY).first();
  const soldOutButton = page.getByRole("button", { name: SOLD_OUT_BUTTON }).filter({ visible: true }).first();
  const controls = single.or(panel).or(pageQuantity).or(soldOutButton).first();
  const openSheet = page.locator('button[data-qa-name="bottomsheet-product-option"]:visible')
    .or(page.getByRole("button", { name: "옵션뷰레이어 열기", exact: true }).filter({ visible: true })).first();
  try {
    await controls.or(openSheet).first().waitFor({ state: "visible", timeout: UI_TIMEOUT });
  } catch (error) {
    if (error.name !== "TimeoutError") throw error;
  }
  if (!await controls.isVisible() && await openSheet.isVisible() && await openSheet.isEnabled()) {
    await openSheet.click({ timeout: UI_TIMEOUT });
    await controls.waitFor({ state: "visible", timeout: UI_TIMEOUT });
  }

  if (await single.isVisible()) {
    const [priceText] = await single.locator(".price:visible").first().allTextContents();
    const price = parsePrice(priceText) ??
      parsePrice((await single.innerText({ timeout: UI_TIMEOUT })).match(/\d[\d,]*\s*원/u)?.[0]);
    const quantity = single.locator(QUANTITY).first();
    const inventory = await readSingleInventory(page, quantity, soldOutButton, signal);
    return { ...inventory, price };
  }

  const toggle = panel.locator(DROPDOWN).first();
  if (!await toggle.isVisible() || !await toggle.isEnabled()) {
    return readSingleInventory(page, pageQuantity, soldOutButton, signal);
  }

  const selectedRows = panel.locator(SELECTED_ROW);
  const selected = selectedRows.last();
  while (await selected.isVisible()) await removeSelection(selectedRows);

  let buttons = await openOptions(panel, toggle);
  const choices = await buttons.evaluateAll((nodes, soldOutLabel) => nodes.map((button) => {
    const row = button.parentElement;
    const info = button.querySelector('[class*="OptionSelector_option-item-info"]') || button;
    const titleElement = info.querySelector('[class*="OptionSelector_option-item-tit"], [class*="OptionSelector_option-item-name"]');
    const label = (titleElement || info).cloneNode(true);
    for (const decoration of label.querySelectorAll('.price, .unit, [class*="-flag"], [class*="-price"]')) {
      decoration.remove();
    }
    const id = [button, row].flatMap((element) => [element.dataset.optionId, element.dataset.optionNo,
      element.dataset.itemId, element.dataset.itemNo]).find((value) => value?.trim());
    const soldOut = /OptionSelector_(?:is-)?sold-?out/i.test(`${row.className} ${button.className}`) ||
      /(?:\(품절\)|\[품절\]|(?:^|\s)품절)\s*$/.test(row.textContent) ||
      Array.from(row.querySelectorAll("span, em, strong, small")).some((element) => soldOutLabel.test(element.textContent.trim()));
    return {
      id: id?.trim() || "",
      title: label.textContent,
      price: row.querySelector(".price")?.textContent,
      disabled: button.matches(':disabled, [aria-disabled="true"]') || row.matches('[aria-disabled="true"]'),
      soldOut,
    };
  }), SOLD_OUT_BUTTON);

  const options = [];
  for (const [index, choice] of choices.entries()) {
    signal?.throwIfAborted();
    if (choice.disabled || choice.soldOut) {
      const title = normalizeWhitespace(choice.title).replace(/\s*(?:\(품절\)|\[품절\]|품절)$/u, "").trim();
      options.push({ id: choice.id, title, price: parsePrice(choice.price), stockQuantity: choice.soldOut ? 0 : null,
        stockQuantityLowerBound: false, soldOut: choice.soldOut || null });
      continue;
    }

    buttons = await openOptions(panel, toggle);
    await buttons.nth(index).click({ timeout: UI_TIMEOUT });
    await selected.waitFor({ state: "visible", timeout: UI_TIMEOUT });
    const title = normalizeWhitespace(await selected.locator(SELECTED_TITLE).first().textContent({ timeout: UI_TIMEOUT }));
    if (!title) throw new Error("선택한 올리브영 상품 옵션명을 찾지 못했습니다.");
    const priceText = (await selected.locator(PRICE).allTextContents())[0];
    const input = selected.locator(QUANTITY).first();
    const hasQuantity = await input.isVisible() && await input.isEnabled();
    const stock = hasQuantity ? await readStock(page, input, signal)
      : { stockQuantity: null, stockQuantityLowerBound: false };
    options.push({ id: choice.id, title, price: parsePrice(priceText) ?? parsePrice(choice.price), ...stock,
      soldOut: hasQuantity ? stock.stockQuantity === 0 : null });
    await removeSelection(selectedRows);
  }

  if (await panel.locator(OPTION_LIST).first().isVisible()) await toggle.click({ timeout: UI_TIMEOUT });
  const soldOut = options.every((option) => option.soldOut === true) ? true
    : options.some((option) => option.soldOut === false) ? false : null;
  return { options, stockQuantity: null, stockQuantityLowerBound: false, soldOut };
}

module.exports = { readOliveYoungOptions };
