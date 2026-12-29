const { chromium } = require(process.env.JMSHELF_PLAYWRIGHT_PATH || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

async function check(browser, assets, width, mobile) {
  const page = await browser.newPage({ viewport: { width, height: 760 }, isMobile: mobile, hasTouch: mobile });
  const errors = [];
  const chapters = Array.from({length:14},(_,i)=>i+1).map(index => ({
    id:'chapter-'+index, sourceId:'4000'+index, seriesId:'40001', title:'测试章节 '+index,
    displayName:'青空物语 · 第 '+index+' 话', chapterIndex:index, pageCount:12, coverPath:'cover',
    authors:['青石','月桂'], tags:['旅行','晴天','日常','故事'], works:['海岸线'],
    actors:['小夏'], collections:[], lastReadAt:index===2?'2025-12-12T00:00:00Z':null,
  }));
  const series = {id:'preview-demo',kind:'source',sourceSeriesId:'40001',displayName:'青空物语 · 一起去看海', updateSupported:true,
    members:chapters,memberIds:chapters.map(chapter=>chapter.id),resumeComicId:chapters[1].id};
  page.on('pageerror', error => errors.push(error.message));
  const profile = { id: 'test-uid', email:'reader@example.test', qq: '200001234', nickname: '山野来信', profileVersion: 1 };
  let mainProfile = null;
  let jmUser = null;
  let cancelled = false;
  let avatarRequests = 0;
  let sync = false, uploads = 0;
  let detailsReady = false, detailsReloads = 0;
  const syncedChapter = { ...chapters[0], id:'synced-chapter', sourceId:'50001', seriesId:'50001',
    coverPath:null, displayName:'同步来的系列 · 第一话', pageCount:0 };
  const syncedSeries = { ...series, id:'synced-series', sourceSeriesId:'50001',
    displayName:'同步来的系列', members:[syncedChapter], memberIds:[syncedChapter.id], resumeComicId:syncedChapter.id };
  let releaseSync;
  const waitForUpload = new Promise(resolve => { releaseSync = resolve; });
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const name = url.pathname;
    if (url.hostname === 'q1.qlogo.cn') {
      avatarRequests++;
      return route.fulfill({ path: path.resolve('public/ukp.png'), contentType: 'image/png' });
    }
    if (name.startsWith('/media/cover/') || name === '/media/source-cover/50001') {
      return route.fulfill({ contentType:'image/svg+xml', body:'<svg xmlns="http://www.w3.org/2000/svg" width="240" height="320"><rect width="240" height="320" fill="#578490"/><circle cx="144" cy="98" r="47" fill="#fae4bb"/><path d="M0 209L80 110L210 265L240 200V320H0Z" fill="#182b4a"/><path d="M0 258L168 149L240 230V320H0Z" fill="#1a3042"/></svg>' });
    }
    if (name.startsWith('/api/')) {
      assert.notEqual(name, '/api/account/main/captcha');
      if (name === '/api/account/main/sync/details') {
        return route.fulfill({json:{ revision: detailsReady ? 1 : 0, working: sync && !detailsReady }});
      }
      if (name === '/api/library-series' && detailsReady) detailsReloads++;
      if (name === '/api/account/main/sync/status') {
        return route.fulfill({ json:{phase:'push',done:500,total:720} });
      }
      if (name === '/api/account/main/sync') {
        const options = request.postDataJSON();
        if (options.disable) sync = false;
        else {
          uploads++;
          if (uploads === 1) {
            assert.equal(options.enable,true);
            await waitForUpload;
          } else {
            assert.equal(options.enable,false);
            assert(options.changed || uploads === 3);
          }
          if (uploads === 2) return route.fulfill({ status:503, json:{error:'offline'} });
          sync = true;
        }
        return route.fulfill({ json:{available:true,profile:mainProfile,sync,received:sync && uploads===1?1:0,sent:sync?1:0} });
      }
      if (name === '/api/account/main/email') {
        const body = request.postDataJSON();
        assert.ok(!('captchaId' in body || 'captchaAnswer' in body));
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
            assert.ok(!('captchaId' in body || 'captchaAnswer' in body));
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
        if (cancelled) mainProfile = {...profile, role:'root', stats:{
          registered:123,online:7,active24h:42,recentLogin:1798505100,recentSeen:1798505800
        }};
        return route.fulfill({ json: { available:true, confirmed:cancelled, profile:mainProfile } });
      }
      if (name === '/api/provider/login') jmUser = request.postDataJSON().username;
      if (name === '/api/account/main/resume') return route.fulfill({ json: { available:true, profile: mainProfile } });
      const tables = {
        '/api/comics': sync ? [...chapters, syncedChapter] : chapters, '/api/collections': [],
        '/api/library-series': sync ? [series, syncedSeries] : [series],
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
    if (!mobile) {
      await page.locator('.nav-item[data-collection=""]').click();
      await page.locator('.series-card[data-series-id="preview-demo"]').click();
      const preview = page.locator('#series-dialog');
      const chips = preview.locator('.series-chips');
      await chips.waitFor();
      assert.equal(await chips.locator('[data-online-mode="tag"]:visible').count(),2);
      const chapterList = preview.locator('.source-series-chapter-list');
      await preview.locator('.series-view-card').evaluate(el =>
        Promise.all(el.getAnimations().map(animation => animation.finished)));
      const height = await chapterList.evaluate(el => el.clientHeight);
      await chips.locator('summary').click();
      assert.equal(await chips.locator('[data-online-mode="tag"]:visible').count(),4);
      assert.equal(await chips.locator('[data-online-mode="work"]:visible').count(),1);
      assert.equal(await chapterList.evaluate(el => el.clientHeight),height);
      const bounds = await preview.locator('.series-view-card').boundingBox();
      assert(bounds.width >= 900 && bounds.height > 600);
      assert(await chapterList.evaluate(el => el.scrollHeight > el.clientHeight));
      const cover = preview.locator('.source-series-hero-cover img');
      await page.waitForFunction(() => document.querySelector('.source-series-hero-cover img')?.naturalWidth);
      assert.equal(await cover.evaluate(img => getComputedStyle(img).objectFit), 'contain');
      await preview.locator('.source-series-hero').evaluate(hero => { hero.scrollTop = 0; });
      assert((await cover.boundingBox()).y - (await chapterList.boundingBox()).y >= 10);
      assert(await preview.locator('.source-series-hero').evaluate(hero => hero.scrollHeight <= hero.clientHeight + 1));
      await preview.locator('.series-view-card').screenshot({ path:'build/library-desktop.png' });
      await preview.locator('.series-more summary').click();
      await preview.getByRole('button', { name: '本子详情' }).click();
      await page.locator('#detail-drawer.open').waitFor();
      assert.equal(await page.locator('#detail-display-name').innerText(), chapters[0].displayName);
      await page.locator('#detail-drawer [data-action="close-detail"]').click();
      await preview.waitFor({state:'hidden'});
    }
    if (mobile) await page.locator('#mobile-nav-toggle').click();
    const card = page.locator('#account-dialog');
    await page.locator('#open-account').click();
    await card.locator('[data-main=register]').click();
    await card.locator('#account-email').fill(profile.email);
    assert.equal(await card.locator('.human-check, #human-answer').count(), 0);
    await card.locator('[data-main=send]').click();
    const send = card.locator('[data-main=send]');
    await card.getByText(/60 秒后重发/).waitFor();
    assert(await send.isDisabled());
    await card.locator('#account-email').fill('other@example.test');
    assert(await send.isEnabled());
    await card.locator('#account-email').fill(profile.email.toUpperCase());
    assert(await send.isDisabled());
    await card.locator('#account-email').fill(profile.email);
    await page.evaluate(() => {
      const now = Date.now;
      Date.now = () => now() + 61000;
    });
    await card.getByText('重新发送',{exact:true}).waitFor();
    assert(await send.isEnabled());
    await send.click();
    await card.getByText(/60 秒后重发/).waitFor();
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
    assert(await card.locator('#account-overview').isHidden());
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
    assert.equal(await card.locator('#users-total').innerText(),'123');
    await card.locator('.account-card').screenshot({ path: 'build/root-profile-' + width + '.png' });
    await card.locator('[data-main=sync]').click();
    await card.locator('[data-main=enable]').click();
    await card.getByText('500 / 720').waitFor();
    assert(await card.locator('[data-main=enable]').isDisabled());
    await card.locator('.account-card').screenshot({ path:'build/sync-'+width+'.png' });
    const edit = () => page.evaluate(() => window.dispatchEvent(new Event('shelf-changed')));
    await edit();
    await edit();
    releaseSync();
    await card.getByText('同步完成',{exact:true}).waitFor();
    await card.getByText('待同步',{exact:true}).waitFor();
    assert.equal(uploads,2);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await card.getByText('同步完成',{exact:true}).waitFor();
    assert.equal(uploads,3);
    const uploaded = page.waitForResponse(r => r.url().endsWith('/sync'));
    await edit();
    await uploaded;
    assert.equal(uploads,4);
    if (!mobile) {
      const cover = page.locator('.series-card[data-series-id="synced-series"] img');
      await cover.waitFor({ state: 'attached' });
      assert(new URL(await cover.getAttribute('src'), page.url()).pathname === '/media/source-cover/50001');
      await cover.evaluate(image => { image.loading = 'eager'; });
      await page.waitForFunction(() => document.querySelector('.series-card[data-series-id="synced-series"] img')?.naturalWidth);
    }
    // The local metadata worker can finish after the cloud operation completes.
    Object.assign(syncedChapter, { title:'海边来信', displayName:'海边来信', updatedAt:'2026-06-11', tags:['旅行'] });
    syncedSeries.displayName = '海边来信';
    detailsReady = true;
    if (mobile) {
      await page.waitForResponse(r => new URL(r.url()).pathname === '/api/library-series', {timeout: 12000});
    } else {
      await page.waitForFunction(() => document.querySelector('.series-card[data-series-id="synced-series"] .card-title')?.textContent === '海边来信',
        null, {timeout: 12000});
    }
    assert(detailsReloads > 0);
    await card.locator('[data-main=disable]').click();
    await card.locator('#sync-key').waitFor();
    await edit();
    await page.waitForTimeout(750);
    assert.equal(uploads,4);
    await card.locator('[data-main=home]:visible').click();
    await card.locator('.account-card').screenshot({ path: 'build/account-verified-' + width + '.png' });
    await card.locator('[data-main=signout]').click();
    assert.equal(await card.locator('.human-check, #human-answer').count(), 0);
    await card.locator('#account-email').fill(profile.email);
    await card.locator('#account-main-password').fill('test password for login');
    await card.locator('#account-main-form [type=submit]').click();
    await card.locator('[data-main=signout]').click();
    await card.locator('[data-main=reset]').click();
    await card.locator('#account-email').fill('reset@example.test');
    await card.locator('[data-main=send]').click();
    await card.getByText(/若邮箱符合条件/).waitFor();
    await card.locator('#account-code').fill('1234567-KWM');
    await card.locator('#account-main-password').fill('test reset password');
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
