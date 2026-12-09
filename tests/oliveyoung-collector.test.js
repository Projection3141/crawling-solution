process.env.PLAYWRIGHT_BROWSERS_PATH ||= "0";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { chromium } = require("rebrowser-playwright");
const { createOliveYoungCollector } = require("../electron/oliveyoung-collector");
const { createOliveYoungTranslator } = require("../src/malls/oliveyoung/translation");

const ORIGIN = "https://www.oliveyoung.co.kr";
const MAIN_URL = `${ORIGIN}/store/main/main.do?oy=0`;
const RANKING_URL = `${ORIGIN}/store/main/getBestList.do?t_page=%EB%9E%AD%ED%82%B9&t_click=GNB&t_gnb_type=%EB%9E%AD%ED%82%B9&t_swiping_type=N`;
const DETAIL_PATH = "/store/goods/getGoodsDetail.do";
const FIRST_DETAIL = `${DETAIL_PATH}?goodsNo=A001&t_number=1`;
const SECOND_DETAIL = `${ORIGIN}${DETAIL_PATH}?t_number=2&goodsNo=A002`;
const DESCRIPTION_URLS = [`${ORIGIN}/description-front.jpg`, `${ORIGIN}/description-back.jpg`, `${ORIGIN}/description.jpg?version=2`];
const PROXY = { server: "http://proxy.fixture.invalid:8080", username: "fixture", password: "fixture-password" };
const INPUT = { proxyProfileId: "saved-proxy", browserMode: "headless", requestDelayMs: 0 };

function rankingItem(href) {
  return `<li><div class="prd_info"><a href="${href.replaceAll("&", "&amp;")}">상품</a></div></li>`;
}

const RANKING_HTML = `<div class="TabsConts on">
  <ul class="cate_prd_list">
    ${rankingItem(FIRST_DETAIL)}
    ${rankingItem(`https://other.fixture.invalid${DETAIL_PATH}?goodsNo=A004`)}
    ${rankingItem(`${DETAIL_PATH}?t_number=3`)}
  </ul>
  <ul class="cate_prd_list">
    ${rankingItem(`${DETAIL_PATH}?goodsNo=A001&t_number=4`)}
    ${rankingItem(SECOND_DETAIL)}
    <li><a href="${DETAIL_PATH}?goodsNo=A003">상품 영역 외 링크</a></li>
  </ul>
</div>
<div class="TabsConts" hidden>
  <ul class="cate_prd_list">${rankingItem(`${DETAIL_PATH}?goodsNo=A005`)}</ul>
</div>`;

const PRODUCT_ONE = `
  <div class="Breadcrumb_breadcrumb-inner__fixture"><a>스킨케어</a><a>크림</a></div>
  <div class="GoodsDetailCarousel_visual-container__fixture">
    <div class="swiper-slide"><img src="/main-image.jpg"></div>
  </div>
  <div class="GoodsDetailInfo_goods-info__fixture">
    <div data-qa-name="text-product-title"><h3>보습 크림</h3></div>
    <div class="GoodsDetailInfo_price-area__fixture"><del>50,000원</del><span>20%</span><strong>40,000원</strong></div>
  </div>
  <div class="OptionSelector_option-selector__fixture">
    <button id="toggle" class="OptionSelector_btn-option__fixture">옵션을 선택해 주세요</button>
    <ul id="choices" class="OptionSelector_option-list__fixture" hidden>
      <li><button data-option-id="001" data-price="40000" data-quantity="7">본품</button></li>
      <li><button data-option-id="002" data-price="42000" data-quantity="100">리필</button></li>
    </ul>
    <ul id="selected" class="OptionSelector_selected-list__fixture"></ul>
  </div>
  <div id="notice" role="alert" hidden></div>
  <div class="product-info-container">
    <div class="speedycat-container"><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-src="/description-front.jpg"></div>
    <div class="speedycat-container"><img src="/description.jpg?version=1" data-src="/description-back.jpg"></div>
    <div class="speedycat-container"><img src="/description.jpg?version=2"></div>
    <table><caption>상품정보 제공고시 표</caption><tbody><tr><th>용량</th><td>50ml</td></tr></tbody></table>
  </div>
  <script>
    toggle.onclick = () => { choices.hidden = !choices.hidden; };
    choices.onclick = ({ target }) => {
      if (target.tagName !== 'BUTTON') return;
      choices.hidden = true;
      selected.innerHTML = '<li class="OptionSelector_selected-item__fixture">' +
        '<span class="OptionSelector_selected-item-tit__fixture">' + target.textContent + '</span>' +
        '<input type="number" aria-label="수량 입력" value="1">' +
        '<div class="OptionSelector_price-box__fixture"><span class="price">' + target.dataset.price + '</span></div>' +
        '<button class="OptionSelector_btn-delete__fixture">삭제</button></li>';
      selected.querySelector('button').onclick = () => { selected.replaceChildren(); notice.hidden = true; };
      selected.querySelector('input').onblur = ({ target: input }) => {
        if (input.value === '101') {
          notice.textContent = target.dataset.quantity === '100'
            ? '최대 구매 개수가 100개까지만 입력할 수 있습니다'
            : '최대 구매 가능 수량은 ' + target.dataset.quantity + '개입니다.';
          notice.hidden = false;
        } else {
          notice.hidden = true;
        }
      };
    };
  </script>`;
const PRODUCT_TWO = '<h3 class="GoodsDetailInfo_title__fixture">클렌저</h3><button type="button" disabled>품절</button>';
const SINGLE_PRODUCT = `
  <div class="GoodsDetailInfo_goods-info__fixture">
    <h3 class="GoodsDetailInfo_title__fixture">더블 기획 세럼</h3>
    <div class="GoodsDetailInfo_price-area__fixture">27,900원</div>
  </div>
  <div class="PurchaseBottom_purchase-bottom-contents__fixture">
    <div class="OptionSelector_single-option__fixture">
      <input id="single-quantity" type="number" data-qa-name="input-product-number" value="1">
      <span id="single-price">26,900원</span>
    </div>
    <div class="OptionSelector_option-selector__fixture OptionSelector_is-initialized__fixture"></div>
  </div>
  <output id="stock-message"></output>
  <script>
    const quantity = document.querySelector('#single-quantity');
    quantity.oninput = () => {
      document.querySelector('#single-price').textContent = (26900 * Number(quantity.value)).toLocaleString('en-US') + '원';
    };
    quantity.onblur = () => {
      document.querySelector('#stock-message').textContent = quantity.value === '101'
        ? '최대 구매 개수가 100개까지만 입력할 수 있습니다' : '';
    };
  </script>`;
const PRODUCT_WITH_TEXT_DISCLOSURE = `${PRODUCT_ONE}
  <button type="button" class="GoodsDetailTabs_btn-more__fixture" id="more">상품설명 더보기</button>
  <ul class="accordion"><li>
    <button type="button" id="disclosure" aria-expanded="false">상품정보 제공고시</button>
    <div id="disclosure-content" role="region" hidden>상품 설명 텍스트</div>
  </li></ul>
  <template id="disclosure-image">
    <div class="speedycat-container"><img src="/disclosure-image.jpg"></div>
  </template>
  <script>
    document.querySelector('#more').onclick = event => {
      document.querySelector('#toggle').disabled = true;
      event.currentTarget.textContent = '상품설명 접기';
    };
    document.querySelector('#disclosure').onclick = event => {
      document.querySelector('#toggle').disabled = true;
      event.currentTarget.setAttribute('aria-expanded', 'true');
      document.querySelector('.product-info-container').append(document.querySelector('#disclosure-image').content.cloneNode(true));
      document.querySelector('#disclosure-content').hidden = false;
    };
  </script>`;

async function createFixtureCollector(t, onProgress = () => {}, {
  rankingHtml = RANKING_HTML,
  detailUrls = new Set(),
  firstProductHtml = PRODUCT_ONE,
  getOpenAi,
  createTranslator,
  proxyProfileId = INPUT.proxyProfileId,
  proxy = PROXY,
  egressByContext,
  mainStatusByContext,
} = {}) {
  const outputDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "oliveyoung-collector-"));
  t.after(() => fs.rm(outputDirectory, { recursive: true, force: true }));
  const requests = [];
  const imageRequests = [];
  const progress = [];
  const options = [];
  const launches = [];
  const browsers = [];
  const statusById = new Map();
  const checkpoints = [];
  const egressChecks = [];
  const collector = createOliveYoungCollector({
    getProxy(id) {
      assert.equal(id, proxyProfileId);
      return proxy;
    },
    getOutputDirectory: () => outputDirectory,
    getOpenAi,
    createTranslator,
    onProgress(event) {
      progress.push(event);
      onProgress(event, collector);
    },
    browserType: {
      async launch(launchOptions) {
        launches.push(launchOptions);
        const browser = await chromium.launch({ ...launchOptions, headless: true });
        browsers.push(browser);
        t.after(() => browser.close());
        return {
          close: () => browser.close(),
          async newContext(contextOptions) {
            const contextIndex = options.length;
            options.push(contextOptions);
            const context = await browser.newContext(contextOptions);
            await context.setOffline(true);
            if (egressByContext) {
              const ip = egressByContext[contextIndex];
              context.request.get = async () => {
                egressChecks.push(ip);
                return { ok: () => true, json: async () => ({ ip }), dispose: async () => {} };
              };
            }
            await context.route("**/*", async (route) => {
              const url = route.request().url();
              if (route.request().resourceType() === "image") imageRequests.push(url);
              if (!route.request().isNavigationRequest()) return route.abort();
              requests.push(url);
              const respond = (body, status = 200) => route.fulfill({
                body,
                status,
                contentType: "text/html; charset=utf-8",
              });
              if (url === MAIN_URL) return respond("<title>올리브영 온라인몰</title>", mainStatusByContext?.[contextIndex]);
              if (url === RANKING_URL) return respond(rankingHtml);
              if (url === `${ORIGIN}${FIRST_DETAIL}`) return respond(firstProductHtml, statusById.get("A001"));
              if (url === SECOND_DETAIL) {
                const filePath = progress.findLast(event => event.filePath)?.filePath;
                if (filePath) checkpoints.push(JSON.parse(await fs.readFile(filePath, "utf8")));
                return respond(PRODUCT_TWO, statusById.get("A002"));
              }
              if (detailUrls.has(url)) {
                const goodsNo = new URL(url).searchParams.get("goodsNo");
                return respond(PRODUCT_TWO, statusById.get(goodsNo));
              }
              return respond("예상하지 못한 페이지", 404);
            });
            return context;
          },
        };
      },
    },
  });
  return { collector, requests, imageRequests, progress, options, launches, browsers, checkpoints, outputDirectory, egressChecks,
    setDetailStatus: (id, status) => statusById.set(id, status) };
}

test("올리브영 메인과 랭킹을 거쳐 각 행의 상품 상세 페이지를 랭킹 순서대로 방문한다", async (t) => {
  const { collector, requests, progress, options, browsers, checkpoints, outputDirectory } = await createFixtureCollector(t);
  const result = await collector.run(INPUT);

  assert.deepEqual(requests, [MAIN_URL, RANKING_URL, `${ORIGIN}${FIRST_DETAIL}`, SECOND_DETAIL]);
  assert.equal(options.length, 1);
  assert.deepEqual(options[0].proxy, PROXY);
  assert.equal(options[0].serviceWorkers, "block");
  assert.equal(result.collected, 2);
  assert.equal(result.total, 2);
  assert.equal(result.failed, 0);
  assert.match(path.relative(outputDirectory, result.filePath), /^oliveyoung[/\\][^/\\]+[/\\]result\.json$/);
  const products = JSON.parse(await fs.readFile(result.filePath, "utf8"));
  assert.deepEqual(products.map(product => product.id), ["A001", "A002"]);
  const [first, second] = products;
  assert.deepEqual(checkpoints, [[first]]);
  assert.equal(first.sourceMall, "oliveyoung");
  assert.equal(first.type, "OPTION");
  assert.equal(first.originalPrice, 50000);
  assert.equal(first.salePrice, 40000);
  assert.deepEqual(first.category, { depth1: "스킨케어", depth2: "크림", depth3: null, depth4: null, depth5: null });
  assert.deepEqual(first.imageUrls, [`${ORIGIN}/main-image.jpg`]);
  assert.deepEqual(first.descriptionImageUrls, DESCRIPTION_URLS);
  assert.equal(first.specs[0].valueKo, "50ml");
  assert.deepEqual(first.options.map(option => [option.nameKo, option.salePrice, option.stockQuantity, option.stockQuantityLabel]), [
    ["보습 크림 본품", 40000, 7, undefined], ["보습 크림 리필", 42000, 100, "100+"],
  ]);
  assert.equal(first.options[1].additionalPrice, 2000);
  assert.equal(second.type, "SINGLE");
  assert.equal(second.saleStatus, "SOLD_OUT");
  assert.deepEqual([...new Set(progress.map(({ stage }) => stage))], ["main", "ranking", "detail"]);
  assert.ok(progress.some(({ stage, total, collected }) => stage === "detail" && total === 2 && collected === 0));
  assert.equal(progress.at(-1).filePath, result.filePath);
  assert.equal(browsers[0].isConnected(), false);
});

test("올리브영은 선택한 프록시와 표시 방식으로 실행하고 이미지 차단 중에도 이미지 주소를 저장한다", async (t) => {
  const proxy = { server: "http://selected.fixture.invalid:8081", username: "selected", password: "fixture-password" };
  const proxyProfileId = "selected-proxy";
  for (const [browserMode, headless, blockImages] of [
    ["headed", false, false],
    ["headed-no-images", false, true],
    ["headless", true, true],
  ]) {
    await t.test(browserMode, async (t) => {
      const fixture = await createFixtureCollector(t, undefined, { proxyProfileId, proxy });
      const { filePath } = await fixture.collector.run({ ...INPUT, proxyProfileId, browserMode, limit: 1 });

      assert.deepEqual(fixture.launches, [{
        headless, args: blockImages ? ["--blink-settings=imagesEnabled=false"] : [],
      }]);
      assert.deepEqual(fixture.options, [{ proxy, serviceWorkers: "block" }]);
      if (blockImages) assert.deepEqual(fixture.imageRequests, []);
      else assert.ok(fixture.imageRequests.includes(`${ORIGIN}/main-image.jpg`));
      const [product] = JSON.parse(await fs.readFile(filePath, "utf8"));
      assert.deepEqual(product.imageUrls, [`${ORIGIN}/main-image.jpg`]);
      assert.deepEqual(product.descriptionImageUrls, DESCRIPTION_URLS);
    });
  }
});

test("옵션을 상품설명보다 먼저 선택하고 제공고시 내부에 표가 없어도 수집한다", async (t) => {
  const { collector, requests } = await createFixtureCollector(t, undefined, {
    firstProductHtml: PRODUCT_WITH_TEXT_DISCLOSURE,
  });
  const { filePath, collected, failed } = await collector.run({ ...INPUT, limit: 1 });
  assert.equal(collected, 1);
  assert.equal(failed, 0);
  assert.deepEqual(requests, [MAIN_URL, RANKING_URL, `${ORIGIN}${FIRST_DETAIL}`]);

  const [product] = JSON.parse(await fs.readFile(filePath, "utf8"));
  assert.deepEqual(product.options.map(option => [option.nameKo, option.stockQuantity]), [
    ["보습 크림 본품", 7], ["보습 크림 리필", 100],
  ]);
  assert.deepEqual(product.descriptionImageUrls, [...DESCRIPTION_URLS, `${ORIGIN}/disclosure-image.jpg`]);
  assert.equal(product.specs[0].valueKo, "50ml");
});

test("올리브영 단일 상품은 상품명과 수량 영역에서 직접 확인한 판매가 및 재고를 저장한다", async (t) => {
  const { collector } = await createFixtureCollector(t, undefined, { firstProductHtml: SINGLE_PRODUCT });
  const { filePath, collected, failed } = await collector.run({ ...INPUT, limit: 1 });
  assert.equal(collected, 1);
  assert.equal(failed, 0);

  const [product] = JSON.parse(await fs.readFile(filePath, "utf8"));
  assert.equal(product.type, "SINGLE");
  assert.equal(product.nameKo, "더블 기획 세럼");
  assert.deepEqual(product.options, []);
  assert.equal(product.salePrice, 26900);
  assert.equal(product.stockQuantity, 100);
  assert.equal(product.stockQuantityLabel, "100+");
});

test("선택한 OpenAI 프로필로 상품명, 옵션명, 설명과 제공고시를 번역해 원문과 함께 저장한다", async (t) => {
  const profile = { apiKey: "fixture-openai-key", model: "fixture-model" };
  const profileIds = [];
  const { collector, progress } = await createFixtureCollector(t, undefined, {
    getOpenAi(id) {
      profileIds.push(id);
      return profile;
    },
    createTranslator(openAi) {
      assert.equal(openAi, profile);
      const client = { responses: { async parse(request, { signal }) {
        assert.equal(request.model, profile.model);
        assert.equal(request.store, false);
        assert.equal(signal.aborted, false);
        const input = JSON.parse(request.input.at(-1).content);
        assert.equal(input.descriptionKo, "용량: 50ml");
        assert.deepEqual(input.specs, [{ index: 0, labelKo: "용량", valueKo: "50ml" }]);
        return { output_parsed: {
          nameEn: "Moisturizing Cream", nameJa: "保湿クリーム",
          descriptionEn: "Volume: 50 ml", descriptionJa: "容量: 50 ml",
          options: [
            { index: 0, nameEn: "Moisturizing Cream Original", nameJa: "保湿クリーム 本体" },
            { index: 1, nameEn: "Moisturizing Cream Refill", nameJa: "保湿クリーム 詰め替え" },
          ],
          specs: [{ index: 0, labelJa: "容量", valueJa: "50 ml" }],
        } };
      } } };
      return createOliveYoungTranslator(openAi, { client });
    },
  });
  const result = await collector.run({ ...INPUT, limit: 1, openAiProfileId: "saved-translation" });

  assert.deepEqual(profileIds, ["saved-translation"]);
  assert.ok(progress.some(({ stage }) => stage === "translation"));
  assert.equal(result.translationFailed, undefined);
  const content = await fs.readFile(result.filePath, "utf8");
  assert.ok(!content.includes(profile.apiKey));
  const [product] = JSON.parse(content);
  assert.deepEqual([product.nameKo, product.nameEn, product.nameJa], ["보습 크림", "Moisturizing Cream", "保湿クリーム"]);
  assert.deepEqual([product.descriptionKo, product.descriptionEn, product.descriptionJa], ["용량: 50ml", "Volume: 50 ml", "容量: 50 ml"]);
  assert.deepEqual(product.specs[0], { labelKo: "용량", valueKo: "50ml", labelJa: "容量", valueJa: "50 ml", sortOrder: 0 });
  const refill = product.options[1];
  assert.deepEqual([refill.nameKo, refill.nameEn, refill.nameJa, refill.name], [
    "보습 크림 리필", "Moisturizing Cream Refill", "保湿クリーム 詰め替え", "保湿クリーム 詰め替え",
  ]);
  assert.equal(refill.additionalPrice, 2000);
});

test("OpenAI API 인증에 실패해도 원문 수집을 마치고 인증정보 없이 실패를 알린다", async (t) => {
  let attempts = 0;
  const { collector } = await createFixtureCollector(t, undefined, {
    getOpenAi: () => ({ apiKey: "fixture-secret-key" }),
    createTranslator: () => async () => {
      attempts++;
      throw Object.assign(new Error("Invalid API key: fixture-secret-key"), { status: 401 });
    },
  });

  const result = await collector.run({ ...INPUT, openAiProfileId: "saved-translation" });
  assert.equal(attempts, 1);
  assert.equal(result.collected, 2);
  assert.equal(result.failed, 0);
  assert.equal(result.translationFailed, 2);
  assert.equal(result.translationError, "OpenAI API 키를 인증하지 못했습니다.");
  const content = await fs.readFile(result.filePath, "utf8");
  assert.ok(!content.includes("fixture-secret-key"));
  assert.deepEqual(JSON.parse(content).map(product => [product.nameKo, product.nameEn]), [["보습 크림", ""], ["클렌저", ""]]);
});

test("올리브영 상세 페이지가 접근을 거부하면 추가 탐색을 중단하고 다시 실행할 수 있다", async (t) => {
  const { collector, requests, browsers, setDetailStatus } = await createFixtureCollector(t);
  setDetailStatus("A001", 403);

  await assert.rejects(collector.run(INPUT), /403/);
  assert.deepEqual(requests, [MAIN_URL, RANKING_URL, `${ORIGIN}${FIRST_DETAIL}`]);
  assert.equal(browsers[0].isConnected(), false);

  setDetailStatus("A001", 200);
  assert.equal((await collector.run(INPUT)).collected, 2);
  assert.equal(browsers[1].isConnected(), false);
});

test("올리브영은 중간 상품에서 접속에 실패하면 새 브라우저로 해당 상품을 재시도하고 이어서 저장한다", async (t) => {
  const thirdDetail = `${ORIGIN}${DETAIL_PATH}?goodsNo=A003`;
  const rankingHtml = `<ul class="cate_prd_list">${[FIRST_DETAIL, SECOND_DETAIL, thirdDetail].map(rankingItem).join("")}</ul>`;
  const fixture = await createFixtureCollector(t, event => {
    if (event.stage === "retry") fixture.setDetailStatus("A002", 200);
  }, { rankingHtml, detailUrls: new Set([thirdDetail]) });
  fixture.setDetailStatus("A002", 503);

  const { collected, failed, filePath } = await fixture.collector.run({ ...INPUT, browserMode: "headed-no-images" });
  assert.deepEqual([collected, failed, fixture.browsers.length], [3, 0, 2]);
  assert.deepEqual(fixture.requests, [MAIN_URL, RANKING_URL, `${ORIGIN}${FIRST_DETAIL}`,
    SECOND_DETAIL, MAIN_URL, RANKING_URL, SECOND_DETAIL, thirdDetail]);
  assert.deepEqual(fixture.options.map(({ proxy }) => proxy), [PROXY, PROXY]);
  assert.deepEqual(fixture.launches, Array.from({ length: 2 }, () => ({
    headless: false, args: ["--blink-settings=imagesEnabled=false"],
  })));
  assert.ok(fixture.browsers.every(browser => !browser.isConnected()));
  const retries = fixture.progress.filter(event => event.stage === "retry");
  assert.equal(retries.length, 1);
  assert.deepEqual([retries[0].productId, retries[0].processed, retries[0].filePath], ["A002", 1, filePath]);
  const products = JSON.parse(await fs.readFile(filePath, "utf8"));
  assert.deepEqual(products.map(product => product.id), ["A001", "A002", "A003"]);
});

test("올리브영 상세 접속 오류가 재시도 후에도 발생하면 멈추고 이전 저장 결과를 보존한다", async (t) => {
  const fixture = await createFixtureCollector(t);
  fixture.setDetailStatus("A002", 503);

  await assert.rejects(fixture.collector.run(INPUT), /A002.*503/);
  assert.equal(fixture.browsers.length, 2);
  const retries = fixture.progress.filter(event => event.stage === "retry");
  assert.equal(retries.length, 1);
  const products = JSON.parse(await fs.readFile(retries[0].filePath, "utf8"));
  assert.deepEqual(products.map(product => product.id), ["A001"]);
});

test("DataImpulse 출구 IP가 바뀌어도 같은 포트로 다시 접속해 수집을 이어간다", async (t) => {
  const profile = { server: "http://gw.dataimpulse.com:823", username: "fixture", password: "fixture" };
  const fixture = await createFixtureCollector(t, event => {
    if (event.stage === "retry") fixture.setDetailStatus("A002", 200);
  }, { proxy: profile, egressByContext: ["192.0.2.1", "192.0.2.2", "192.0.2.3"], mainStatusByContext: [503] });
  fixture.setDetailStatus("A002", 503);
  const { collected, failed } = await fixture.collector.run(INPUT);
  assert.deepEqual([collected, failed], [2, 0]);
  assert.equal(fixture.options.length, 3);
  assert.equal(new Set(fixture.options.map(({ proxy }) => proxy.server)).size, 1);
  assert.equal(fixture.requests.filter(url => url === MAIN_URL).length, 3);
  assert.deepEqual(fixture.egressChecks, []);
});

test("랭킹에서 사라진 상품은 건너뛰고 다음 상품을 저장한다", async (t) => {
  const { collector, setDetailStatus } = await createFixtureCollector(t);
  setDetailStatus("A001", 404);
  const { collected, failed, filePath } = await collector.run(INPUT);
  assert.equal(collected, 1);
  assert.equal(failed, 1);
  assert.deepEqual(JSON.parse(await fs.readFile(filePath, "utf8")).map(product => product.id), ["A002"]);
});

test("올리브영은 선택한 개수만큼 랭킹 상위 상품만 조회한다", async (t) => {
  const rankedIds = Array.from({ length: 101 }, (_, index) => `CAP${index + 1}`);
  const rankedUrls = rankedIds.map(id => `${ORIGIN}${DETAIL_PATH}?goodsNo=${id}`);
  const rankingHtml = `<div class="TabsConts on"><ul class="cate_prd_list">
    ${rankingItem(rankedUrls[0])}
    ${rankingItem(`${rankedUrls[0]}&t_number=2`)}
    ${rankingItem(`https://other.fixture.invalid${DETAIL_PATH}?goodsNo=EXTRA`)}
    ${rankedUrls.slice(1).map(rankingItem).join("\n")}
  </ul></div>`;
  const detailUrls = new Set(rankedUrls);

  for (const limit of [1, 10, 50, 100]) {
    await t.test(`${limit}개`, async (t) => {
      const { collector, requests, setDetailStatus } = await createFixtureCollector(t, undefined, { rankingHtml, detailUrls });
      setDetailStatus("CAP3", 404);

      const { collected, failed, total, filePath } = await collector.run({ ...INPUT, scope: "ranking", limit });

      const expectedIds = rankedIds.slice(0, limit).filter(id => id !== "CAP3");
      assert.deepEqual(requests, [MAIN_URL, RANKING_URL, ...rankedUrls.slice(0, limit)]);
      assert.equal(total, limit);
      assert.equal(collected, expectedIds.length);
      assert.equal(failed, limit - expectedIds.length);
      const saved = JSON.parse(await fs.readFile(filePath, "utf8"));
      assert.deepEqual(saved.map(product => product.id), expectedIds);
    });
  }
});

test("미지원 올리브영 범위와 잘못된 랭킹 개수는 프록시나 브라우저를 사용하기 전에 거절한다", async () => {
  const collector = createOliveYoungCollector({
    getProxy() { assert.fail("검증되지 않은 수집에는 프록시를 사용하지 않아야 합니다."); },
    browserType: { async launch() { assert.fail("검증되지 않은 수집에는 브라우저를 실행하지 않아야 합니다."); } },
  });

  for (const scope of ["today-special", "theme", "unknown"]) {
    await assert.rejects(collector.run({ ...INPUT, scope }), /수집 범위/);
  }
  for (const limit of [0, 11, 101, "10", null]) {
    await assert.rejects(collector.run({ ...INPUT, scope: "ranking", limit }), /수집 개수/);
  }
});

test("올리브영 상품 간 대기는 다음 상품 전에만 적용한다", { timeout: 10_000 }, async (t) => {
  const savedAt = [];
  const { collector } = await createFixtureCollector(t, ({ stage, collected }) => {
    if (stage === "detail" && collected > 0) savedAt.push(performance.now());
  });
  const { collected } = await collector.run({ ...INPUT, requestDelayMs: 200 });
  assert.equal(collected, 2);
  assert.equal(savedAt.length, 2);
  assert.ok(savedAt[1] - savedAt[0] >= 190);
  assert.equal((await collector.run({ ...INPUT, limit: 1, requestDelayMs: 60_000 })).collected, 1);
});

test("올리브영 수집을 도중에 취소해도 먼저 저장한 상품은 보존한다", async (t) => {
  const fixture = await createFixtureCollector(t, (progress, collector) => {
    if (progress.collected === 1) assert.equal(collector.cancel(), true);
  });
  await assert.rejects(fixture.collector.run(INPUT), /올리브영 수집이 취소되었습니다/);
  assert.deepEqual(fixture.requests, [MAIN_URL, RANKING_URL, `${ORIGIN}${FIRST_DETAIL}`]);
  const saved = JSON.parse(await fs.readFile(fixture.progress.at(-1).filePath, "utf8"));
  assert.deepEqual(saved.map(product => product.id), ["A001"]);
});

test("올리브영 상품 간 대기 중 취소하면 다음 상품에 접속하지 않는다", { timeout: 10_000 }, async (t) => {
  const firstSaved = Promise.withResolvers();
  const fixture = await createFixtureCollector(t, ({ collected }) => {
    if (collected === 1) firstSaved.resolve();
  });
  const result = fixture.collector.run({ ...INPUT, requestDelayMs: 60_000 });
  const cancelled = assert.rejects(result, /올리브영 수집이 취소되었습니다/);
  await Promise.race([firstSaved.promise, result]);
  assert.equal(fixture.collector.cancel(), true);
  await cancelled;
  assert.deepEqual(fixture.requests, [MAIN_URL, RANKING_URL, `${ORIGIN}${FIRST_DETAIL}`]);
});

test("올리브영 프록시가 없거나 올바르지 않으면 브라우저를 실행하지 않는다", async () => {
  let launches = 0;
  const profiles = { invalid: { server: "file:///fixture" }, incomplete: { server: PROXY.server, username: "fixture" } };
  const collector = createOliveYoungCollector({
    getProxy: (id) => profiles[id],
    browserType: { async launch() { launches++; throw new Error("브라우저 실행"); } },
  });

  for (const proxyProfileId of ["", "deleted", "invalid", "incomplete"]) {
    await assert.rejects(collector.run({ ...INPUT, proxyProfileId }), /프록시/);
  }
  assert.equal(launches, 0);
});

test("올리브영 수집을 브라우저 실행 중에 취소할 수 있다", async () => {
  const launch = Promise.withResolvers();
  let closed = false;
  let contexts = 0;
  const collector = createOliveYoungCollector({
    getProxy: () => PROXY,
    getOutputDirectory: () => "unused",
    browserType: { launch: () => launch.promise },
  });

  const run = collector.run(INPUT);
  await assert.rejects(collector.run(INPUT), /진행 중/);
  assert.equal(collector.cancel(), true);
  assert.equal(collector.cancel(), false);
  launch.resolve({
    async close() { closed = true; },
    async newContext() { contexts++; },
  });

  await assert.rejects(run, /올리브영 수집이 취소되었습니다/);
  assert.equal(contexts, 0);
  assert.equal(closed, true);
});
