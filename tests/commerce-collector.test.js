process.env.PLAYWRIGHT_BROWSERS_PATH ||= '0';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { chromium } = require('rebrowser-playwright');
const { load } = require('cheerio');
const { createCommerceCollector } = require('../electron/commerce-collector');

const origin = 'https://www.cheonyu.com';
const list = '/commersAPI/cyproduct.html';
const login = '/commersAPI/login.html';
const credentials = { accountId: 'commerce_fixture', password: 'test-secret', count: 3, proxyProfileId: 'proxy-fixture' };
const proxyProfile = { server: 'http://proxy.fixture.invalid:823', username: 'proxy-user', password: 'proxy-secret' };

function productList(number, ids, next) {
  const columns = ['col-w-1', 'col-w-2', 'col-w-3', 'col-option', 'col-stock', 'col-price', 'col-discount', 'col-store-price'];
  return '<table id="productTable" class="product-list-table"><thead><tr>' +
    columns.map(name => '<th class="' + name + '"></th>').join('') + '</tr></thead><tbody>' +
    ids.map(id => '<tr><td><input type="checkbox"></td><td>' + id + '</td><td><img src="/img/' + id + '.jpg"><span>[미피]</span> 스티커 ' + id +
      '</td><td>블루</td><td>재고안정</td><td>6,000원</td><td><div>1개+ 40% 3,600원</div><div>4개+ 45% 3,300원</div></td><td><input value="5,400"><span>+10%</span></td></tr>').join('') +
    '</tbody></table><nav class="pagination-wrapper"><li class="page-item active">' + number + '</li>' +
    (next ? '<a href="?page=' + (number + 1) + '&listSize=500">›</a>' : '') + '</nav>';
}

test('커머스 전용 로그인, 페이지 이동·중복 제거·요청 개수, 저장 분리, 로그인 오류와 부분 결과', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'commerce-products-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  let secondPageFault = '';
  let activeProfile = proxyProfile;
  let loginAttempts = 0;
  const visited = [];
  const progress = [];
  const contexts = [];
  const browserType = { async launch(options) {
    assert.equal(options.headless, false);
    const browser = await chromium.launch({ ...options, headless: true });
    return {
      close: () => browser.close(),
      async newContext(opts) {
        contexts.push(opts);
        const context = await browser.newContext(opts);
        await context.setOffline(true);
        context.request.get = () => assert.fail('커머스 수집 중 IP 확인 요청');
        let authorized = false;
        await context.route('**/*', async route => {
          const url = new URL(route.request().url());
          const respond = body => route.fulfill({ contentType: 'text/html; charset=utf-8', body });
          if (url.pathname === login) return respond('<form id="frm"><input id="username"><input type="password" id="userpassword"><button type="button" id="btLogin">로그인</button></form><script>btLogin.onclick=async()=>{const r=await fetch("/auth",{method:"POST",body:JSON.stringify([username.value,userpassword.value])}); if(r.ok) location.replace("cyproduct.html");else alert("계정 정보 확인");};</script>');
          if (url.pathname === '/auth') {
            loginAttempts++;
            authorized = route.request().postData() === JSON.stringify([credentials.accountId, credentials.password]);
            return route.fulfill({ status: authorized ? 200 : 401, body: '' });
          }
          assert.equal(url.pathname, list, '이미지를 포함한 별도 네트워크 요청이 발생하면 안 된다.');
          if (!authorized) return respond('<script>location.replace("/commersAPI/login.html");</script>');
          if (!url.search) return respond('로그인 성공');
          assert.equal(url.searchParams.get('listSize'), '500');
          const n = Number(url.searchParams.get('page'));
          visited.push(n);
          if (n === 2 && secondPageFault === 'blocked') return route.fulfill({ status: 403, body: '권한 오류' });
          if (n === 2 && secondPageFault === 'unavailable') {
            secondPageFault = 'expired';
            return route.fulfill({ status: 503, body: '일시 오류' });
          }
          if (n === 2 && secondPageFault === 'expired') {
            secondPageFault = '';
            authorized = false;
            return respond('<script>location.replace("/commersAPI/login.html");</script>');
          }
          return respond(productList(n, n === 1 ? ['001', '002'] : ['002', '003', '004'], n === 1));
        });
        return context;
      },
    };
  } };
  const collector = createCommerceCollector({ directory: () => directory,
    getProxy: id => { assert.equal(id, credentials.proxyProfileId); return activeProfile; },
    browserType, onProgress: value => progress.push(value) });
  const first = collector.run(credentials);
  await assert.rejects(collector.run(credentials), /진행 중/);
  const result = await first;
  assert.deepEqual(contexts[0], { serviceWorkers: 'block', proxy: proxyProfile });
  assert.equal(result.stopReason, 'targetReached');
  assert.deepEqual(visited, [1, 2]);
  assert.equal(progress.at(-1).collected, 2);
  const text = await fs.readFile(result.filePath, 'utf8');
  assert.ok(!text.includes(credentials.accountId) && !text.includes(credentials.password));
  assert.ok(!text.includes(proxyProfile.username) && !text.includes(proxyProfile.password));
  const data = JSON.parse(text);
  assert.deepEqual(data.products.map(item => item.productNumber), ['001', '002', '003']);
  assert.deepEqual(data.products[0], {
    productNumber: '001', productInfo: '[미피] 스티커 001', imageUrls: [origin + '/img/001.jpg'],
    options: '블루', stock: '재고안정', consumerPrice: '6,000원',
    supplyPrice: '1개+ 40% 3,600원\n4개+ 45% 3,300원', storeSalePrice: '5,400',
  });
  assert.equal((await collector.run({ ...credentials, count: 1 })).pagesRead, 1);
  const exhausted = await collector.run({ ...credentials, count: 9 });
  assert.equal(exhausted.stopReason, 'endOfList'); assert.equal(exhausted.collected, 4);
  secondPageFault = 'blocked';
  const partial = await collector.run(credentials);
  assert.equal(partial.stopReason, 'partialError'); assert.equal(partial.collected, 2);
  assert.match(partial.detail, /2페이지.*403/);
  const files = await fs.readdir(directory);
  await assert.rejects(collector.run({ ...credentials, password: 'wrong-secret' }), /커머스 로그인에 실패/);
  assert.deepEqual(await fs.readdir(directory), files);

  activeProfile = { ...proxyProfile, server: 'http://gw.dataimpulse.com:823' };
  secondPageFault = 'unavailable';
  const beforeRecovery = { contexts: contexts.length, visits: visited.length, logins: loginAttempts };
  const recovered = await collector.run(credentials);
  assert.equal(recovered.stopReason, 'targetReached');
  assert.equal(recovered.collected, 3);
  assert.equal(contexts.length, beforeRecovery.contexts + 1);
  assert.ok(Number(new URL(contexts.at(-1).proxy.server).port) >= 10000);
  assert.deepEqual(visited.slice(beforeRecovery.visits), [1, 2, 2, 2]);
  assert.equal(loginAttempts - beforeRecovery.logins, 2);
});

test('커머스는 미선택·삭제·손상된 프록시에서 브라우저를 열지 않는다', async () => {
  let launches = 0;
  const browserType = { launch: async () => { launches++; throw new Error('must not launch'); } };
  for (const { id, profile, resolveError } of [
    { id: '' },
    { id: 'deleted', profile: null },
    { id: 'missing-server', profile: {} },
    { id: 'bad-server', profile: { server: 'file:///private.txt' } },
    { id: 'incomplete-auth', profile: { server: proxyProfile.server, username: 'user' } },
    { id: 'deleted-by-store', resolveError: true },
  ]) {
    const collector = createCommerceCollector({ directory: () => 'unused', browserType,
      getProxy: () => { if (resolveError) throw new Error('선택한 프록시가 삭제되었습니다.'); return profile; } });
    await assert.rejects(collector.run({ ...credentials, proxyProfileId: id }));
  }
  assert.equal(launches, 0);
});

test('커머스 프록시 Context 생성 실패는 직접 연결로 대체하지 않으며 공급자 세션을 고정한다', async () => {
  for (const profile of [
    { server: 'http://gw.dataimpulse.com:823', username: 'fixture__cr.kr', password: 'proxy-secret' },
    { server: 'http://gate.decodo.com:7000', username: 'fixture', password: 'proxy-secret' },
    { server: 'http://gw.dataimpulse.com:823', username: 'fixture__cr.kr', password: 'proxy-secret', provider: 'other' },
    proxyProfile,
  ]) {
    const calls = [];
    let launches = 0, closes = 0;
    const collector = createCommerceCollector({ directory: () => 'unused', getProxy: () => profile,
      browserType: { launch: async () => {
        launches++;
        return { newContext: async options => { calls.push(options); throw new Error('fixture proxy failed'); },
          close: async () => { closes++; } };
      } } });
    await assert.rejects(collector.run(credentials), /fixture proxy failed/);
    assert.equal(launches, 1);
    assert.equal(closes, 1);
    assert.equal(calls.length, 1);
    const selected = calls[0].proxy;
    assert.ok(selected);
    assert.equal(selected.password, profile.password);
    if (profile.server.includes('dataimpulse')) {
      const port = Number(new URL(selected.server).port);
      assert.ok(port >= 10000 && port <= 20000);
      assert.equal(selected.username, 'fixture__cr.kr;sessttl.60');
    } else if (profile.server.includes('decodo')) {
      assert.match(selected.username, /^user-fixture-session-[a-f0-9]+-sessionduration-60$/);
    } else assert.deepEqual(selected, profile);
  }
});

test('테스트 화면에서 입력한 커머스 계정과 개수를 전송하고 저장 결과를 표시한다', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const publicDir = path.join(__dirname, '../public');
  const $ = load(await fs.readFile(path.join(publicDir, 'index.html'), 'utf8'));
  await page.setContent('<select id="connectionTestProxy"><option value="">프록시 미선택</option>' +
    '<option value="proxy-fixture">프록시</option></select>' + $('section[aria-label="상품 정보 수집(커머스)"]').toString());
  await page.evaluate(() => {
    window.collectorApp = {
      async collectCommerce(input) {
        window.submittedCommerceRequest = input;
        return { collected: 7, requested: 7, pagesRead: 1, stopReason: 'targetReached', filePath: 'fixture.json' };
      },
    };
  });
  await page.addScriptTag({ path: path.join(publicDir, 'commerce-collection-view.js') });
  await page.getByLabel('커머스 ID').fill(credentials.accountId);
  await page.getByLabel('커머스 비밀번호').fill(credentials.password);
  await page.getByLabel('수집할 상품 개수').fill('7');
  await page.getByRole('button', { name: '수집', exact: true }).click();
  assert.equal(await page.evaluate(() => window.submittedCommerceRequest), undefined);
  assert.match(await page.getByRole('status').innerText(), /프록시를 먼저 선택/);
  await page.locator('#connectionTestProxy').selectOption(credentials.proxyProfileId);
  await page.getByRole('button', { name: '수집', exact: true }).click();
  await page.waitForFunction(() => document.getElementById('commerceStatus').textContent.includes('fixture.json'));
  assert.deepEqual(await page.evaluate(() => window.submittedCommerceRequest), { ...credentials, count: 7 });
  assert.match(await page.getByRole('status').innerText(), /수집 완료 · 요청 7개 중 7개 저장/);
  assert.equal(await page.getByLabel('커머스 비밀번호').inputValue(), '');
});
