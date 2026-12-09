const assert = require("node:assert/strict");
const test = require("node:test");
const { chromium } = require("rebrowser-playwright");
const { collectCheonyuDetails } = require("../src/malls/cheonyu/detail");
const { parseCheonyuDetailOptionBarcodes } = require("../src/malls/cheonyu/detail-option-barcodes");

function popupHtml(productId, optionRows) {
  return `<div class="popwrap"><table class="tb-pdinfo"><tbody>
    <tr><th>상품번호</th><td>${productId}</td><th>대표바코드</th><td>8800293776437</td></tr>
    <tr><th>옵션</th><td colspan="3"><table class="tb-pdinfo-sub tb-pdinfo"><tbody>
      <tr><th>옵션번호</th><th>항목</th><th>옵션바코드</th><th>낱개바코드</th></tr>${optionRows}
    </tbody></table></td></tr>
  </tbody></table></div>`;
}

const validOption = "<tr><td>120557</td><td>시로우사</td><td>0123456789012</td><td>8800293776437</td></tr>";
const expected = [{ optionId: "120557", optionName: "시로우사", barcode: "0123456789012" }];

test("상세 정보 팝업의 상품번호와 옵션 ID가 맞는 13자리 옵션바코드를 읽는다", () => {
  const invalid = "<tr><td>120558</td><td>쿠로우사</td><td>-</td><td>8800293776444</td></tr>";
  const defaultOption = "<tr><td>120559</td><td>옵션없음</td><td>8800293776444</td><td>-</td></tr>";
  const conflict = "<tr><td>120557</td><td>다른 옵션</td><td>8800293776444</td><td>-</td></tr>";
  assert.deepEqual(parseCheonyuDetailOptionBarcodes(popupHtml("97775", validOption + invalid + defaultOption), "97775"), expected);
  assert.deepEqual(parseCheonyuDetailOptionBarcodes(popupHtml("97775", validOption), "97776"), []);
  assert.deepEqual(parseCheonyuDetailOptionBarcodes(popupHtml("97775", validOption + conflict), "97775"), []);
});

test("로그인 상세 수집에서 옵션바코드 팝업을 열고 공개 상세 단계에서는 열지 않는다", async t => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext();
  const requests = [];
  const baseUrl = "https://cheonyu.test";
  const product = { productId: "97775", productUrl: `${baseUrl}/product/view.html?qIDX=97775`, hasOptionHint: true };
  await context.route("**/*", async route => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    requests.push(pathname);
    if (pathname === "/product/view.html") {
      return route.fulfill({ contentType: "text/html; charset=utf-8", body: `<div id="productView">
        <div class="info_wrap"><div class="pdt_name"><span>여권케이스</span></div></div>
        <div class="pdt-top-info"><span class="info-number">97775</span><span class="info-number">8800293776437</span></div>
        <div class="option_wrap"><table><tr><td><input id="optionCHK" value="120557"></td><td class="option_txt">시로우사</td></tr></table></div>
        <a href="#" onclick="fnViewPopup('pop_info','qIDX=97775'); return false">상품 상세 정보 및 이미지 다운로드</a>
      </div><div id="popContent"></div><script>
        async function fnViewPopup(kind, data) {
          const response = await fetch('/_Include/pop/' + kind + '.html', { method: 'POST', body: data });
          document.querySelector('#popContent').innerHTML = await response.text();
        }
      </script>` });
    }
    assert.equal(pathname, "/_Include/pop/pop_info.html");
    assert.equal(request.method(), "POST");
    assert.equal(request.postData(), "qIDX=97775");
    return route.fulfill({ contentType: "text/html; charset=utf-8", body: popupHtml("97775", validOption) });
  });
  const page = await context.newPage();
  const config = { mall: "cheonyu", baseUrl, collectionMode: "detail", navigationTimeoutMs: 3000 };
  const [legacy] = await collectCheonyuDetails(page, [product], config);
  const [newProduct] = await collectCheonyuDetails(page, [product], { ...config, collectionKind: "newProducts", anonymousCollection: true });
  assert.deepEqual(legacy.detailOptionBarcodes, expected);
  assert.equal(newProduct.detailOptionBarcodes, undefined);
  assert.deepEqual(requests, ["/product/view.html", "/_Include/pop/pop_info.html", "/product/view.html"]);
});
