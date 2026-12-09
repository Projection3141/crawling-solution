process.env.PLAYWRIGHT_BROWSERS_PATH ||= "0";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { chromium } = require("rebrowser-playwright");
const { readOliveYoungProductHeader, readOliveYoungDescription } = require("../src/malls/oliveyoung/detail");
const { createOliveYoungProduct } = require("../src/malls/oliveyoung/product");

test("올리브영 상품 상세에서 이미지, 카테고리, 가격과 제공고시를 읽는다", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext();
  await context.setOffline(true);
  const page = await context.newPage();
  await page.setContent(`
    <base href="https://www.oliveyoung.co.kr/store/goods/">
    <div class="Breadcrumb_breadcrumb-inner__fixture">
      <a>홈</a><span>&gt;</span><a>스킨케어</a><span>&gt;</span><a>크림</a><span>&gt;</span><a>크림</a>
    </div>
    <div class="GoodsDetailCarousel_visual-container__fixture">
      <div class="swiper-slide"><img src="//image.oliveyoung.co.kr/main.jpg?l=ko"></div>
      <div class="swiper-slide"><img src="/main2.jpg"></div>
      <div class="swiper-slide"><img src="//image.oliveyoung.co.kr/main.jpg?l=ko"></div>
    </div>
    <div class="GoodsDetailInfo_goods-info__fixture">
      <button data-qa-name="button-brand">바이오힐보</button>
      <div data-qa-name="text-product-title"><h3>기획   상품</h3></div>
      <div class="GoodsDetailInfo_price-area__fixture"><del>70,200 원</del> <span>46%</span> <b>37,900원</b><p>(100ml당 18,950원)</p></div>
    </div>
    <button class="GoodsDetailTabs_btn-more__fixture" onclick="setTimeout(() => {document.querySelector('.product-info-container').innerHTML = document.querySelector('#images').innerHTML; this.textContent = '상품설명 접기';}, 250)">상품설명 더보기</button>
    <div class="product-info-container"></div>
    <template id="images">
      <div class="speedycat-container"><img src="../detail1.jpg?width=500"></div>
      <div class="speedycat-container"><img src="/detail2.jpg"></div>
      <div class="speedycat-container"><img src="data:image/jpeg;base64,ABC"></div>
      <img src="/unrelated.jpg">
    </template>
    <ul class="accordion">
      <li><button aria-expanded="false" onclick="this.setAttribute('aria-expanded', 'true'); this.parentElement.append(document.querySelector('#disclosure').content.cloneNode(true));">상품정보 제공고시</button></li>
      <li><button aria-expanded="false">배송 안내</button><table><caption>배송 안내 표</caption><tr><th>주소</th><td>수집하지 않음</td></tr></table></li>
    </ul>
    <template id="disclosure">
      <table><caption>상품정보 제공고시 표</caption>
        <tr><th colspan="2">화장품</th></tr>
        <tr><th scope="row">내용물의 용량</th><td>50ml<br>리필기획</td></tr>
        <tr><th scope="row">제조국</th><td>대한민국</td></tr>
      </table>
    </template>
  `);

  const header = await readOliveYoungProductHeader(page);
  assert.equal(header.nameKo, "기획 상품");
  assert.equal(header.brandId, "바이오힐보");
  assert.deepEqual(header.category, { depth1: "스킨케어", depth2: "크림", depth3: "크림", depth4: null, depth5: null });
  assert.deepEqual(header.imageUrls, ["https://image.oliveyoung.co.kr/main.jpg?l=ko", "https://www.oliveyoung.co.kr/main2.jpg"]);
  assert.equal(header.thumbnailUrl, header.imageUrls[0]);
  assert.equal(header.originalPrice, 70200);
  assert.equal(header.salePrice, 37900);
  assert.equal(header.discountRate, 46);
  assert.equal(await page.getByRole("button", { name: "상품정보 제공고시" }).getAttribute("aria-expanded"), "false");

  const description = await readOliveYoungDescription(page);
  assert.deepEqual(description.descriptionImageUrls, ["https://www.oliveyoung.co.kr/store/detail1.jpg?width=500", "https://www.oliveyoung.co.kr/detail2.jpg"]);
  assert.deepEqual(description.specs, [
    { labelKo: "내용물의 용량", labelJa: "내용물의 용량", valueKo: "50ml 리필기획", valueJa: "50ml 리필기획", sortOrder: 0 },
    { labelKo: "제조국", labelJa: "제조국", valueKo: "대한민국", valueJa: "대한민국", sortOrder: 10 },
  ]);
  assert.equal(description.descriptionKo, "내용물의 용량: 50ml 리필기획\n제조국: 대한민국");
  assert.equal(await page.getByRole("button", { name: "배송 안내" }).getAttribute("aria-expanded"), "false");
});

test("올리브영 일반 판매가는 단위당 가격과 구분한다", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<h3 class="GoodsDetailInfo_title__fixture">단일 상품</h3>' +
    '<div class="GoodsDetailInfo_price-area__fixture">29,800 원 <span>(100ml당 14,900원)</span></div>');
  const { originalPrice, salePrice, discountRate, imageUrls } = await readOliveYoungProductHeader(page);
  assert.deepEqual({ originalPrice, salePrice, discountRate, imageUrls }, {
    originalPrice: 29800, salePrice: 29800, discountRate: null, imageUrls: [],
  });

  await page.locator('[class*="GoodsDetailInfo_price-area"]').evaluate((priceArea) => {
    priceArea.innerHTML = "<del>29,800 원</del><span>20%</span><span>(100ml당 14,900원~)</span>";
  });
  const discounted = await readOliveYoungProductHeader(page);
  assert.equal(discounted.originalPrice, 29800);
  assert.equal(discounted.salePrice, null);
  assert.equal(discounted.discountRate, 20);
});

test("올리브영 옵션 추가가는 표시된 대표 판매가와 옵션 판매가의 차이다", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(`
    <div class="GoodsDetailInfo_goods-info__fixture">
      <h3 data-qa-name="text-product-title">옵션 상품</h3>
      <div class="GoodsDetailInfo_price-area__fixture">
        <s data-qa-name="text-product-original-price">20,000원</s>
        <em>50%</em>
        <span>최대 1,000원 적립</span>
        <span class="GoodsDetailInfo_price__fixture" data-qa-name="text-product-discount-price">
          <span>9,900</span><span>원~</span>
        </span>
        <span>(1매당 990원~)</span>
      </div>
    </div>
  `);

  const header = await readOliveYoungProductHeader(page);
  assert.equal(header.originalPrice, 20000);
  assert.equal(header.salePrice, 9900);
  const inventory = {
    options: [
      { id: "1", price: 9900, stockQuantity: null },
      { id: "2", price: 12900, stockQuantity: null },
      { id: "3", price: 8900, stockQuantity: null },
      { id: "4", price: null, stockQuantity: null },
    ],
  };
  const product = createOliveYoungProduct("A001", header, inventory);
  assert.equal(product.salePrice, 9900);
  assert.deepEqual(product.options.map(({ additionalPrice }) => additionalPrice), [0, 3000, -1000, null]);

  const missingRepresentative = createOliveYoungProduct("A001", { ...header, salePrice: null }, inventory);
  assert.equal(missingRepresentative.salePrice, null);
  assert.ok(missingRepresentative.options.every(({ additionalPrice }) => additionalPrice === null));
});

test("올리브영은 숨겨진 반응형 제목을 지나 실제 상품 제목을 읽는다", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(`
    <div hidden data-qa-name="text-product-title"><h3>숨겨진 복제 상품 제목</h3></div>
    <div class="GoodsDetailInfo_goods-info__fixture">
      <h2 data-qa-name="text-product-title">화면에 표시된 상품 제목</h2>
      <div class="GoodsDetailInfo_price-area__fixture">15,000원</div>
    </div>
  `);

  const { nameKo, salePrice } = await readOliveYoungProductHeader(page);
  assert.equal(nameKo, "화면에 표시된 상품 제목");
  assert.equal(salePrice, 15000);
});

test("올리브영 제공고시 표가 나타나지 않아도 확인한 상세 이미지를 반환한다", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true });
  await page.setContent(`
    <base href="https://www.oliveyoung.co.kr/store/goods/">
    <div class="product-info-container"><div class="speedycat-container"><img src="/detail.jpg"></div></div>
    <ul class="accordion">
      <li><button aria-expanded="false" onclick="this.setAttribute('aria-expanded', 'true')">상품정보 제공고시</button></li>
    </ul>
  `);

  assert.deepEqual(await readOliveYoungDescription(page), {
    descriptionImageUrls: ["https://www.oliveyoung.co.kr/detail.jpg"], descriptionKo: "", specs: [],
  });
  assert.equal(await page.getByRole("button", { name: "상품정보 제공고시" }).getAttribute("aria-expanded"), "true");
});

test("올리브영은 모든 스피디캣 블록의 원본 이미지를 문서 순서대로 읽는다", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true });
  await page.setContent(`
    <base href="https://www.oliveyoung.co.kr/store/goods/">
    <div class="speedycat-container"><img src="/unrelated-outside.jpg"></div>
    <div class="product-info-container">
      <div class="speedycat-container"><img src="/eager.jpg"></div>
      <div class="speedycat-container">
        <img src="/placeholder.jpg" data-src="../detail1.jpg?width=500">
        <div class="speedycat-container">
          <img src="/placeholder.jpg" data-src="/detail2.jpg">
        </div>
      </div>
      <div class="speedycat-container"><img src="../detail1.jpg?width=500"></div>
      <div class="speedycat-container"><img src="/last.jpg" loading="lazy"></div>
      <img src="/unrelated-inside.jpg">
    </div>
  `);

  const { descriptionImageUrls } = await readOliveYoungDescription(page);
  assert.deepEqual(descriptionImageUrls, [
    "https://www.oliveyoung.co.kr/eager.jpg",
    "https://www.oliveyoung.co.kr/store/detail1.jpg?width=500",
    "https://www.oliveyoung.co.kr/detail2.jpg",
    "https://www.oliveyoung.co.kr/last.jpg",
  ]);
});
