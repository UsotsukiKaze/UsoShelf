const { chromium } = require(process.env.JMSHELF_PLAYWRIGHT_PATH || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

async function check(browser, assets, width, mobile) {
  const page = await browser.newPage({ viewport: { width, height: 760 }, isMobile: mobile, hasTouch: mobile });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const profile = { id: 'test-uid', email:'reader@example.test', qq: '200001234', nickname: '山野来信', profileVersion: 1 };
  let mainProfile = null;
  let jmUser = null;
  let cancelled = false;
  let avatarRequests = 0;
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const name = url.pathname;
    if (url.hostname === 'q1.qlogo.cn') {
      avatarRequests++;
      return route.fulfill({ path: path.resolve('public/ukp.png'), contentType: 'image/png' });
    }
    if (name.startsWith('/api/')) {
      if (name === '/api/account/main/captcha') {
        return route.fulfill({json:{id:url.searchParams.get('purpose'),expiresIn:180,
          image:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='}});
      }
      if (name === '/api/account/main/email') {
        const body = request.postDataJSON();
        assert.equal(body.captchaId, 'register');
        assert.equal(body.captchaAnswer, 'X8F3');
        return route.fulfill({json:{sent:true}});
      }
      if (name === '/api/account/main') {
        if (request.method() === 'DELETE') {
          mainProfile = null;
          return route.fulfill({ json: { signedOut: true } });
        }
        if (request.method() === 'POST') {
          const body = request.postDataJSON();
          if (body.purpose) assert.equal(body.code,'1234567-KWM');
          else {
            assert.equal(body.captchaId,'login');
            assert.equal(body.captchaAnswer,'J9KA');
          }
          mainProfile = {...profile, qq: null, nickname: ''};
        }
        return route.fulfill({ json: { available: true, profile: mainProfile, remembered: true } });
      }
      if (name === '/api/account/main/challenge') {
        return route.fulfill({ json: { id: 'request', command: 'jm测试绑定', code: 'K7PF-92MX', expiresIn: 180 } });
      }
      if (name === '/api/account/main/challenge/request') {
        if (request.method() === 'DELETE') {
          cancelled = true;
          return route.fulfill({ json: { cancelled: true } });
        }
        if (request.method() === 'POST') {
          mainProfile = profile;
          return route.fulfill({ json: { available: true, profile, remembered: true } });
        }
        if (cancelled) mainProfile = profile;
        return route.fulfill({ json: { available:true, confirmed:cancelled, profile:mainProfile } });
      }
      if (name === '/api/provider/login') jmUser = request.postDataJSON().username;
      if (name === '/api/account/main/resume') return route.fulfill({ json: { available:true, profile: mainProfile } });
      const tables = {
        '/api/comics': [], '/api/collections': [], '/api/library-series': [],
        '/api/provider/status': { available: true, authenticated: !!jmUser, username: jmUser },
        '/api/provider/login': { authenticated: !!jmUser, username: jmUser },
        '/api/downloads': { items: [] }, '/api/provider/favorites': { localComics: [], remoteItems: [], items: [] },
        '/api/library-series/startup-check': { state: 'complete', updates: [] },
      };
      return route.fulfill({ json: tables[name] ?? {} });
    }
    const file = path.join(assets, name === '/' ? 'index.html' : name);
    return fs.existsSync(file) ? route.fulfill({ path: file }) : route.abort();
  });
  try {
    await page.goto('http://127.0.0.1:18765/' + (mobile ? '?platform=android' : ''));
    await page.locator('#app-launch, #startup-overlay').first().waitFor({ state: 'hidden', timeout: 6000 });
    if (!mobile) {
      page.setDefaultTimeout(5000);
      await page.locator('[data-collection="jm-online"]').first().click();
      await page.locator('[data-online-view="search"]').click();
      const input = page.locator('#search-input');
      await input.fill('海岸');
      await input.press('Enter');
      await page.waitForFunction(()=>!document.querySelector('#online-submit').disabled);
      await input.fill('月光');
      await page.locator('#online-submit').click();
      await page.locator('#search-back').click();
      assert.equal(await input.inputValue(),'海岸');
      await page.locator('#search-back').click();
      assert.equal(await input.inputValue(),'');
    }
    if (mobile) await page.locator('#mobile-nav-toggle').click();
    const card = page.locator('#account-dialog');
    await page.locator('#open-account').click();
    await card.locator('[data-main=register]').click();
    await card.locator('#account-email').fill(profile.email);
    await card.locator('.human-check img').waitFor({state:'visible'});
    await card.locator('#human-answer').fill('x8f3');
    await card.locator('[data-main=send]').click();
    await card.locator('.human-check').waitFor({state:'hidden'});
    const otp = card.locator('#account-code');
    const paste = text => otp.evaluate((input, value) => {
      const transfer = new DataTransfer();
      transfer.setData('text/plain', value);
      input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, cancelable: true, bubbles: true }));
      return input.value;
    }, text);
    assert.equal(await card.locator('.mail-code span').innerText(), 'JM -');
    assert.equal(await paste('12345678'), '');
    assert.equal(await paste('JM - 1234567-KWM'), '1234567-KWM');
    assert.equal(await paste('jm－１２３４５６–ａｂｃｄ'), '123456-ABCD');
    assert.equal(await paste('1234567kwm'), '1234567-KWM');
    assert.equal(await paste('JM - 1234567-KWMX'), '');
    await otp.fill('1234567');
    assert(!(await otp.evaluate(el => el.checkValidity())));
    await otp.pressSequentially('kwm');
    assert.equal(await otp.inputValue(), '1234567-KWM');
    assert.equal(await paste('1234567-KWM'), '1234567-KWM');
    assert(await otp.evaluate(el => el.checkValidity() && el.scrollWidth <= el.clientWidth+1));
    await card.locator('#account-main-password').fill('test password for registration');
    await card.locator('.account-card').screenshot({ path:'build/email-'+width+'.png' });
    await card.locator('#account-main-form [type=submit]').click();
    await card.locator('[data-main=bind-qq]').click();
    await card.locator('#account-command').getByText(/jm测试绑定/).waitFor();
    assert.equal(avatarRequests, 0);
    await card.locator('[data-main=home]:visible').click();
    await page.waitForFunction(async () => document.querySelector('#account-signed-in').getClientRects().length > 0);
    await card.locator('[data-main=bind-qq]').click();
    assert(cancelled);
    await card.getByText('山野来信', {exact:true}).waitFor();
    await card.locator('.qq-avatar').waitFor();
    assert.equal(await card.locator('.account-portrait > .icon').evaluate(el => getComputedStyle(el).visibility), 'hidden');
    assert.equal(await page.locator('#provider-name').innerText(), '山野来信');
    const align = await card.evaluate(el => {
      const center = selector => {
        const box = el.querySelector(selector).getBoundingClientRect();
        return box.left + box.width/2;
      };
      return Math.abs(center('.account-portrait') - center('#account-title'));
    });
    assert(align < 1);
    await card.locator('.account-card').screenshot({ path: 'build/account-verified-' + width + '.png' });
    await card.locator('[data-main=signout]').click();
    await card.locator('.human-check img').waitFor({state:'visible'});
    await card.locator('#account-email').fill(profile.email);
    await card.locator('#human-answer').fill('j9ka');
    await card.locator('#account-main-password').fill('test password for login');
    await card.locator('#account-main-form [type=submit]').click();
    await card.locator('[data-main=signout]').click();
    await card.locator('[data-mode=jm]').click();
    assert.equal(await card.locator('.qq-avatar').count(), 0);
    await card.locator('#account-username').fill('reader_07');
    await card.locator('#account-password').fill('local test password');
    await card.locator('#account-login').click();
    await page.waitForFunction(() => document.getElementById('provider-name').textContent === 'reader_07');
    assert.equal(await page.locator('.provider-login-card .qq-avatar').count(), 0);
    assert.deepEqual(errors, []);
    console.log('Account UI passed', width);
  } finally {
    await page.close();
  }
}

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    await check(browser, path.resolve('public'), 1280, false);
    for (const width of [390, 320]) {
      await check(browser, process.env.JMSHELF_ANDROID_PUBLIC, width, true);
    }
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
