process.env.PLAYWRIGHT_BROWSERS_PATH ||= "0";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { chromium } = require("rebrowser-playwright");
const { readOliveYoungOptions } = require("../src/malls/oliveyoung/options");

test("올리브영 옵션의 선택명, 낱개 가격과 재고 알림을 순서대로 확인한다", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <button data-qa-name="bottomsheet-product-option" type="button">옵션뷰레이어 열기</button>
      <div class="OptionSelector_option-selector__fixture" hidden>
        <button class="OptionSelector_btn-option__fixture" type="button">옵션을 선택해 주세요</button>
        <ul class="OptionSelector_option-list__fixture" hidden>
          <li><button type="button" data-option-id="11">리필 표기</button></li>
          <li><button type="button" data-option-id="12">크림 표기</button></li>
          <li><button type="button" data-option-id="13">미니 표기</button></li>
          <li><button type="button" data-option-id="14" disabled><span class="OptionSelector_option-item-tit__fixture">대용량</span> (품절)</button></li>
          <li><button type="button" data-option-id="15" disabled>단종 여부 미확인</button></li>
        </ul>
        <ul class="OptionSelector_selected-list__fixture"></ul>
      </div>
      <p>현재 재고는 3개입니다.</p>
      <div id="warnings" class="Toast_warning__fixture" hidden></div>
      <button id="cart" type="button">장바구니</button>
      <button id="buy" type="button">바로구매</button>
      <script>
        const options = {
          11: { title: '리필 50ml', price: 37900, stock: 7, message: '최대 구매 가능 수량은 7개입니다.' },
          12: { title: '크림 75ml', price: 48900, stock: 100, message: '최대 구매 개수가 100개까지만 입력할 수 있습니다.' },
          13: { title: '미니 25ml', price: 19900, stock: 100, message: '최대 구매 개수가 100개까지만 입력할 수 있습니다.' },
        };
        window.probes = [];
        window.purchases = 0;
        const optionSheet = document.querySelector('[class*="OptionSelector_option-selector"]');
        document.querySelector('[data-qa-name="bottomsheet-product-option"]').addEventListener('click', () => { optionSheet.hidden = false; });
        const warning = document.querySelector('#warnings');
        let dismissWarning;
        const list = document.querySelector('[class*="OptionSelector_option-list"]');
        const selected = document.querySelector('[class*="OptionSelector_selected-list"]');
        document.querySelector('[class*="OptionSelector_btn-option"]').addEventListener('click', () => { list.hidden = !list.hidden; });
        for (const button of list.querySelectorAll('button')) {
          button.addEventListener('click', () => {
            const option = options[button.dataset.optionId];
            list.hidden = true;
            const row = document.createElement('li');
            row.innerHTML = '<span class="OptionSelector_selected-item-tit__fixture">' + option.title + '</span>' +
              '<input type="number" aria-label="수량 입력" value="1">' +
              '<div class="OptionSelector_price-box__fixture"><span class="price"></span></div>' +
              '<button type="button" class="OptionSelector_btn-delete__fixture">삭제</button>';
            const field = row.querySelector('input');
            const price = row.querySelector('.price');
            price.textContent = option.price.toLocaleString('en-US');
            field.addEventListener('input', () => { price.textContent = (option.price * Number(field.value)).toLocaleString('en-US'); });
            field.addEventListener('blur', () => {
              if (field.value !== '101') return;
              window.probes.push(button.dataset.optionId);
              warning.textContent = option.message;
              warning.hidden = false;
              clearTimeout(dismissWarning);
              dismissWarning = setTimeout(() => { warning.hidden = true; }, 350);
              field.value = option.stock;
            });
            row.querySelector('button').addEventListener('click', () => row.remove());
            selected.append(row);
          });
        }
        for (const button of document.querySelectorAll('#cart, #buy')) button.addEventListener('click', () => { window.purchases++; });
      </script>
    `);

    const result = await readOliveYoungOptions(page);
    assert.deepEqual(result.options, [
      { id: "11", title: "리필 50ml", price: 37900, stockQuantity: 7, stockQuantityLowerBound: false, soldOut: false },
      { id: "12", title: "크림 75ml", price: 48900, stockQuantity: 100, stockQuantityLowerBound: true, soldOut: false },
      { id: "13", title: "미니 25ml", price: 19900, stockQuantity: 100, stockQuantityLowerBound: true, soldOut: false },
      { id: "14", title: "대용량", price: null, stockQuantity: 0, stockQuantityLowerBound: false, soldOut: true },
      { id: "15", title: "단종 여부 미확인", price: null, stockQuantity: null, stockQuantityLowerBound: false, soldOut: null },
    ]);
    assert.deepEqual(await page.evaluate(() => window.probes), ["11", "12", "13"]);
    assert.equal(await page.locator('[class*="OptionSelector_option-selector"]').isVisible(), true);
    assert.equal(await page.evaluate(() => window.purchases), 0);
    assert.equal(await page.locator('[class*="OptionSelector_selected-list"] > li').count(), 0);
  } finally {
    await browser.close();
  }
});

test("올리브영 단일 상품은 구매 가능 수량을 확인하고, 확인할 수 없는 값은 null로 둔다", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <input type="number" aria-label="수량 입력" value="1">
      <p>최대 구매 가능 수량은 99개입니다.</p>
      <output></output>
      <script>
        const field = document.querySelector('input');
        field.addEventListener('blur', () => {
          if (field.value !== '101') return;
          field.value = '6';
          if (!window.noMessage) document.querySelector('output').textContent = '남은 재고는 6개입니다.';
        });
      </script>
    `);
    assert.deepEqual(await readOliveYoungOptions(page), {
      options: [], stockQuantity: 6, stockQuantityLowerBound: false, soldOut: false,
    });
    assert.equal(await page.getByLabel("수량 입력").inputValue(), "1");
    await page.evaluate(() => { window.noMessage = true; });
    assert.deepEqual(await readOliveYoungOptions(page), {
      options: [], stockQuantity: null, stockQuantityLowerBound: false, soldOut: false,
    });

    await page.setContent('<button type="button">재입고 알림 신청</button>');
    assert.deepEqual(await readOliveYoungOptions(page), {
      options: [], stockQuantity: 0, stockQuantityLowerBound: false, soldOut: true,
    });

    await page.setContent('<input type="number" aria-label="수량 입력" value="1" disabled>');
    assert.deepEqual(await readOliveYoungOptions(page), {
      options: [], stockQuantity: null, stockQuantityLowerBound: false, soldOut: null,
    });
  } finally {
    await browser.close();
  }
});

test("올리브영 단일 상품은 전용 영역에서 낱개 가격과 재고를 바로 읽는다", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <div><input id="other-quantity" type="number" aria-label="수량 입력" value="9"><span class="price">13,500</span></div>
      <div class="PurchaseBottom_purchase-bottom-contents__fixture">
        <div class="OptionSelector_single-option__fixture">
          <div class="QuantityCounter_count-box__fixture">
            <input id="single-quantity" data-qa-name="input-product-number" type="number" aria-label="수량 입력" value="1">
          </div>
          <div class="OptionSelector_price-box__fixture"><span class="price">26,900</span><span class="unit">원</span></div>
        </div>
        <div class="OptionSelector_option-selector__fixture OptionSelector_is-initialized__fixture">
          <button class="OptionSelector_btn-option__fixture" type="button">옵션을 선택해 주세요</button>
          <ul class="OptionSelector_option-list__fixture" hidden>
            <li><button type="button" disabled>다른 상품 (품절)</button></li>
          </ul>
        </div>
      </div>
      <output id="notice"></output>
      <script>
        window.probes = [];
        window.dropdownClicks = 0;
        const notice = document.querySelector('#notice');
        const field = document.querySelector('#single-quantity');
        const price = field.closest('[class*="OptionSelector_single-option"]').querySelector('.price');
        field.addEventListener('input', () => { price.textContent = (26900 * Number(field.value)).toLocaleString('en-US'); });
        for (const quantity of document.querySelectorAll('input')) {
          quantity.addEventListener('blur', () => {
            if (quantity.value !== '101') return;
            window.probes.push(quantity.id);
            notice.textContent = '최대 구매 가능 수량은 7개입니다.';
            quantity.value = '7';
          });
        }
        const list = document.querySelector('[class*="OptionSelector_option-list"]');
        document.querySelector('[class*="OptionSelector_btn-option"]').addEventListener('click', () => {
          window.dropdownClicks++;
          list.hidden = !list.hidden;
        });
      </script>
    `);

    assert.deepEqual(await readOliveYoungOptions(page), {
      options: [], price: 26900, stockQuantity: 7, stockQuantityLowerBound: false, soldOut: false,
    });
    assert.deepEqual(await page.evaluate(() => window.probes), ["single-quantity"]);
    assert.equal(await page.evaluate(() => window.dropdownClicks), 0);
    assert.equal(await page.locator("#single-quantity").inputValue(), "1");
    assert.equal(await page.locator("#other-quantity").inputValue(), "9");
  } finally {
    await browser.close();
  }
});
