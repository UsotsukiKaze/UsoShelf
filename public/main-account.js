export function createMainAccount({ api, provider, openModal, toast, refreshJM, reloadShelf, loginJM }) {
  const dialog = document.getElementById('account-dialog');
  const get = id => document.getElementById(id);
  const button = action => dialog.querySelector('[data-main="' + action + '"]');
  const root = '/api/account/main';
  const request = (path, method = 'GET', body) => api(root + path, { method, body });
  const show = (element, visible) => element.classList.toggle('hidden', !visible);
  let account = {};
  let view = 'jm';
  let generation = 0;
  let challenge;
  let poll;
  let syncStatus = '';
  let busy = false;
  let syncing = false;
  let restoring = false;
  let lastRestore = 0;
  let lastCode = 0;
  let lastRecipient = '';
  let imageTicket = 0;
  let imageProof;
  const human = dialog.querySelector('.human-check');
  const answer = get('human-answer');

  function resetImage() {
    imageTicket++;
    imageProof = null;
    answer.value = '';
    answer.required = false;
    show(human, false);
    const image = human.querySelector('img');
    image.hidden = true;
    image.removeAttribute('src');
    human.querySelector('span').hidden = false;
  }

  async function loadImage() {
    resetImage();
    const ticket = imageTicket;
    const purpose = view === 'email' ? 'login' : view;
    const label = human.querySelector('span');
    show(human, true);
    answer.required = view === 'email';
    label.textContent = '加载中…';
    try {
      const data = await request('/captcha?purpose=' + purpose);
      if (ticket !== imageTicket) return;
      if (!data.id || !data.image?.startsWith('data:image/png;base64,')) throw new Error();
      const image = human.querySelector('img');
      image.src = data.image;
      image.hidden = false;
      label.hidden = true;
      imageProof = { id: data.id, expires: Date.now() + data.expiresIn * 1000 };
    } catch {
      if (ticket === imageTicket) label.textContent = '点击重试';
    }
  }

  async function checkedRequest(path, body) {
    if (!imageProof || imageProof.expires <= Date.now()) {
      await loadImage();
      answer.focus();
      throw new Error('请填写新的图形验证码');
    }
    const captchaAnswer = answer.value.trim().toUpperCase();
    if (!/^[A-Z2-9]{4}$/.test(captchaAnswer)) {
      answer.focus();
      throw new Error('请输入图中 4 位字符，点击图片可更换');
    }
    try {
      return await request(path, 'POST', { ...body, captchaId: imageProof.id, captchaAnswer });
    } catch (error) {
      loadImage();
      throw error;
    }
  }
  let ready;

  function avatar(slot, profile) {
    if (!slot) return;
    const key = profile?.qq ? [profile.id, profile.qq, profile.profileVersion].join(':') : '';
    if ((slot.dataset.avatar || '') === key) return;
    slot.dataset.avatar = key;
    slot.querySelector('.qq-avatar')?.remove();
    if (!key || !/^[1-9]\d{4,14}$/.test(profile.qq)) return;
    const image = new Image();
    image.className = 'qq-avatar';
    image.alt = '';
    image.referrerPolicy = 'no-referrer';
    image.onload = () => {
      if (slot.dataset.avatar === key && image.naturalWidth) {
        slot.querySelector('.qq-avatar')?.remove();
        slot.prepend(image);
      }
    };
    image.src = 'https://q1.qlogo.cn/g?' + new URLSearchParams({
      b: 'qq', nk: profile.qq, s: '100', v: String(profile.profileVersion)
    });
  }

  function notice(message = '') {
    get('account-notice').textContent = message;
    show(get('account-notice'), Boolean(message));
  }

  function render() {
    const profile = account.profile;
    const jm = provider();
    const name = profile?.nickname || profile?.email?.split('@')[0] || 'JmShelf';
    const jmName = jm?.authenticated ? jm.username : '登录 JM';
    const identity = profile ? name : jm?.authenticated ? jm.username : account.available ? '登录账号' : 'JM 登录';
    const jmPanel = view === 'jm' || view === 'bind-jm';
    const emailForm = ['email', 'register', 'reset'].includes(view);
    const verify = view === 'register' || view === 'reset';
    const titles = { email: '登录 JmShelf', register: '创建账号', reset: '重置密码', home: name,
      jm: jmName, 'bind-jm': '关联 JM 账号', 'bind-qq': profile?.qq ? '更新 QQ 资料' : '绑定 QQ', sync: '云端书架' };
    const subtitles = { email: '使用邮箱登录', register: '通过邮箱验证注册', reset: '验证邮箱后设置新密码',
      home: profile?.email, jm: jm?.authenticated ? 'JM 已连接 · 仅本机' : '仅在本机加密保存 JM 凭据，用于自动续登',
      'bind-jm': '在此设备记住登录，凭据保存在本机', 'bind-qq': '绑定后同步头像和昵称', sync: syncStatus };
    get('account-title').textContent = titles[view] || '登录账号';
    get('account-status').textContent = subtitles[view] || '';
    get('provider-name').textContent = identity;
    get('provider-label').textContent = profile ? (account.offline ? '离线' : account.sync ? syncStatus || '同步已开启' : 'JmShelf 已登录')
      : jm?.authenticated ? 'JM 已连接 · 仅本机' : jm?.reachable === false ? 'JM 连接失败' : '本机书架';
    avatar(dialog.querySelector('.account-portrait'), jmPanel ? null : profile);
    avatar(document.querySelector('#open-account .account-avatar'), profile);
    show(dialog.querySelector('.account-tabs'), account.available && !profile);
    dialog.querySelectorAll('[data-mode]').forEach(tab => tab.setAttribute('aria-pressed',
      String((tab.dataset.mode === 'jm') === jmPanel)));
    show(get('account-main-panel'), !jmPanel);
    show(get('account-main-form'), emailForm);
    show(get('account-signed-in'), view === 'home');
    show(get('account-bind-qq'), view === 'bind-qq');
    show(get('account-sync'), view === 'sync');
    show(get('account-jm-panel'), jmPanel);
    show(get('account-jm-form'), !jm?.authenticated || view === 'bind-jm');
    show(get('account-logout'), Boolean(jm?.authenticated));
    get('account-login').textContent = view === 'bind-jm' ? '验证并关联' : '登录';
    show(dialog.querySelector('#account-jm-panel [data-main=home]'), Boolean(profile));
    show(button('unlink-jm'), Boolean(account.linked || account.needsLogin));
    show(button('unlink-qq'), Boolean(profile?.qq));
    show(dialog.querySelector('.mail-verify'), verify);
    get('account-code').required = verify;
    if (!get('account-code').value) get('account-code').setCustomValidity('');
    const password = get('account-main-password');
    password.placeholder = verify ? '设置密码，至少 12 个字符' : 'JmShelf 密码';
    password.minLength = verify ? 12 : 1;
    password.autocomplete = verify ? 'new-password' : 'current-password';
    dialog.querySelector('#account-main-form [type=submit]').textContent =
      view === 'register' ? '验证并注册' : view === 'reset' ? '验证并重置' : '登录';
    show(button('register'), !verify);
    show(button('reset'), !verify);
    show(button('email'), verify);
    get('linked-qq').textContent = profile?.qq ? '· · · ' + profile.qq.slice(-4) : '通过 UBot 绑定';
    get('linked-jm').textContent = account.needsLogin ? '在此设备登录' : account.linked || '关联';
    get('sync-label').textContent = account.sync ? syncStatus || '已开启' : '设置同步';
    get('sync-intro').textContent = account.sync ? '同步的作品只加入书架，不自动下载。请妥善保管同步密钥。'
      : '同步书架、进度、目录和自建系列。新作品只加入书架，不自动下载。移出书架会同步，已下载的文件保留在本机。';
    show(get('sync-key'), !account.sync);
    show(button('disable'), Boolean(account.sync));
    show(button('key'), Boolean(account.sync));
    button('enable').textContent = account.sync ? '立即同步' : '合并并同步';
  }

  function clear() {
    generation++;
    resetImage();
    clearTimeout(poll);
    const previous = challenge;
    challenge = null;
    if (previous) request('/challenge/' + previous.id, 'DELETE').catch(() => {});
    for (const id of ['account-main-password', 'account-password', 'account-code', 'sync-key']) get(id).value = '';
    notice();
  }

  function navigate(next) {
    clear();
    view = next;
    render();
    if (['email', 'register', 'reset'].includes(view)) loadImage();
  }

  async function refresh(validate) {
    const ticket = generation;
    const result = await request(validate ? '?refresh=true' : '').catch(() => null);
    if (!result || ticket !== generation || busy) return;
    if (account.profile && !result.profile) {
      navigate('email');
      await refreshJM();
    }
    account = result;
    render();
  }

  let syncDelay = 3000, nextSync = 0, dirty = false;
  window.addEventListener('shelf-changed', () => { dirty = true; nextSync = 0; syncDelay = 3000; });
  async function synchronize(enable = false) {
    if (syncing || !account.profile || (!account.sync && !enable)) return;
    const owner = account.profile.id;
    syncing = true;
    dirty = false;
    try {
      const result = await request('/sync', 'POST', { enable, key: get('sync-key').value.trim() });
      if (owner !== account.profile?.id) return;
      account = result;
      get('sync-key').value = '';
      syncDelay = result.received || result.updated || result.sent ? 3000 : Math.min(30000, syncDelay * 2);
      syncStatus = '已同步';
      if (result.received || result.updated) await reloadShelf();
      if (enable) notice('已同步 · 收到 ' + result.received + ' 项，上传 ' + result.sent + ' 项');
    } catch (error) {
      syncDelay = Math.min(120000, syncDelay * 2);
      syncStatus = '待同步';
      if (enable) notice(error.message);
      if (error.status === 401) await refresh(true);
    } finally {
      nextSync = dirty ? 0 : Date.now() + syncDelay;
      syncing = false;
      render();
    }
  }

  async function restore() {
    const owner = account.profile?.id;
    if (!owner || restoring) return;
    restoring = true;
    lastRestore = Date.now();
    synchronize();
    try {
      const result = await request('/resume', 'POST');
      if (account.profile?.id !== owner) return;
      account = result;
      await refreshJM();
    } catch (error) {
      if (account.profile?.id === owner && account.linked) toast(error.message, 'error');
    } finally {
      restoring = false;
    }
    render();
  }

  async function check(ticket) {
    if (!challenge || ticket !== generation) return;
    const remaining = Math.ceil((challenge.until - Date.now()) / 1000);
    if (remaining <= 0) {
      get('account-challenge-status').textContent = '已过期，请返回重新获取';
      return;
    }
    get('account-challenge-status').textContent = '等待确认 · ' + remaining + ' 秒';
    try {
      const result = await request('/challenge/' + challenge.id);
      if (ticket !== generation) return;
      if (result.confirmed) {
        challenge = null;
        account = result;
        navigate('home');
        notice('已绑定 QQ');
        return;
      }
    } catch (error) {
      if (ticket !== generation) return;
      notice(error.message);
      if (error.status === 404) return;
    }
    poll = setTimeout(() => check(ticket), 2000);
  }

  async function bindQQ() {
    navigate('bind-qq');
    const ticket = generation;
    get('account-command').hidden = true;
    get('account-challenge-status').textContent = '正在获取指令…';
    const result = await request('/challenge', 'POST');
    if (ticket !== generation) {
      await request('/challenge/' + result.id, 'DELETE');
      return;
    }
    challenge = { ...result, until: Date.now() + result.expiresIn * 1000 };
    get('account-command').querySelector('code').textContent = result.command + ' ' + result.code;
    get('account-command').hidden = false;
    check(ticket);
  }

  async function perform(task) {
    if (busy) return;
    busy = true;
    notice();
    dialog.setAttribute('aria-busy', 'true');
    try {
      await task();
    } catch (error) {
      notice(error.message);
    } finally {
      busy = false;
      dialog.removeAttribute('aria-busy');
      render();
    }
  }

  // Keep the JM label outside the value. Accept formatted or compact codes.
  const otp = get('account-code');
  function readCode(text) {
    const parts = text.normalize('NFKC').trim().replace(/[‐‑–—−]/g, '-')
      .match(/^(?:JM\s*-\s*)?([0-9]{1,7})\s*-?\s*([A-HJ-NP-Z]{3,9})$/i);
    if (parts && parts[1].length + parts[2].length === 10) {
      return parts[1] + '-' + parts[2].toUpperCase();
    }
  }
  otp.addEventListener('paste', event => {
    const text = event.clipboardData?.getData('text/plain');
    if (!text) return;
    const code = readCode(text);
    if (!code && /^(?:[0-9]{1,7}|[A-HJ-NP-Z]{1,9})$/i.test(text)) return;
    event.preventDefault();
    otp.value = code || '';
    otp.dispatchEvent(new Event('input', { bubbles: true }));
    if (!code) notice('请粘贴完整验证码，数字和字母共 10 位');
  });
  otp.addEventListener('input', () => {
    const code = readCode(otp.value);
    otp.setCustomValidity(otp.value && !code ? '请输入 JM 后的数字和字母，共 10 位' : '');
    if (code) {
      if (otp.value !== code) otp.value = code;
      notice();
    }
  });

  get('account-email').addEventListener('input', () => {
    if (view !== 'register' && view !== 'reset') return;
    if (human.classList.contains('hidden')) {
      get('account-code').value = '';
      notice();
      loadImage();
    }
  });

  get('account-main-form').addEventListener('submit', event => {
    event.preventDefault();
    perform(async () => {
      const body = { email: get('account-email').value.trim(), password: get('account-main-password').value };
      if (view !== 'email') Object.assign(body, { purpose: view, code: get('account-code').value.trim() });
      account = view === 'email' ? await checkedRequest('', body) : await request('', 'POST', body);
      navigate('home');
      if (!account.remembered) notice('本次登录有效，设备未能保存会话');
      restore();
    });
  });

  get('account-jm-form').addEventListener('submit', event => {
    event.preventDefault();
    if (view === 'jm') return loginJM();
    perform(async () => {
      account = await request('/jm', 'POST', {
        username: get('account-username').value.trim(), password: get('account-password').value
      });
      await refreshJM();
      navigate('home');
    });
  });

  async function copy(value) {
    try {
      await navigator.clipboard.writeText(value);
      notice('已复制');
    } catch {
      window.prompt('请复制以下内容', value);
    }
  }

  dialog.addEventListener('click', event => {
    const target = event.target.closest('button');
    const action = target?.dataset.main || target?.dataset.mode;
    if (!action || busy) return;
    if (action === 'captcha') {
      notice();
      loadImage();
      answer.focus();
      return;
    }
    if (['register', 'reset', 'home', 'email', 'jm', 'sync', 'bind-jm'].includes(action)) {
      navigate(action);
      if (action === 'bind-jm') get('account-username').value = account.linked || provider()?.username || '';
      return;
    }
    perform(async () => {
      if (action === 'send') {
        if (!get('account-email').reportValidity()) return;
        const recipient = get('account-email').value.trim().toLowerCase();
        if (recipient === lastRecipient && lastCode > Date.now()) {
          return notice('请在 ' + Math.ceil((lastCode - Date.now()) / 1000) + ' 秒后重新发送');
        }
        await checkedRequest('/email', { email: get('account-email').value.trim(), purpose: view });
        resetImage();
        get('account-code').focus();
        get('account-code').value = '';
        lastRecipient = recipient;
        lastCode = Date.now() + 60000;
        notice('若邮箱符合条件，将收到验证码。请在 10 分钟内输入数字和字母，共 10 位。');
      } else if (action === 'signout') {
        const result = await request('', 'DELETE');
        account = { available: true };
        syncStatus = '';
        get('account-email').value = '';
        navigate('email');
        await refreshJM();
        if (!result.serverRevoked) notice('本机已退出，服务端会话暂未撤销');
      } else if (action === 'bind-qq') {
        await bindQQ();
      } else if (action === 'copy') {
        await copy(get('account-command').querySelector('code').textContent);
      } else if (action === 'unlink-qq' || action === 'unlink-jm') {
        account = await request(action === 'unlink-qq' ? '/qq' : '/jm', 'DELETE');
        navigate('home');
        await refreshJM();
      } else if (action === 'enable') {
        await synchronize(true);
      } else if (action === 'disable') {
        account = await request('/sync', 'POST', { disable: true });
        syncStatus = '';
      } else if (action === 'key') {
        await copy((await request('/key')).key);
      }
    });
  });

  function start() {
    if (ready) return;
    ready = refresh(false);
    ready.then(async () => {
      if (account.profile) {
        await refresh(true);
        restore();
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && !account.profile && !busy) refreshJM().catch(() => {});
      if (!document.hidden && account.profile) refresh(true).then(() => {
        if (Date.now() - lastRestore > 30000) restore();
        else synchronize();
      });
    });
    setInterval(() => {
      if (!document.hidden && account.profile && !busy && Date.now() >= nextSync) synchronize();
    }, 3000);
    setInterval(() => {
      if (!document.hidden && account.profile && !busy) refresh(true).then(() => {
        if (Date.now() - lastRestore >= 300000) restore();
      });
    }, 60000);
  }

  async function open(jmOnly) {
    if (!ready) start();
    await ready;
    const home = account.profile ? 'home' : 'email';
    navigate(jmOnly || !account.available ? (account.profile ? 'bind-jm' : 'jm') : home);
    if (view === 'bind-jm') get('account-username').value = account.linked || '';
    openModal('account-dialog');
  }

  function close() {
    if (busy) return false;
    clear();
    return true;
  }

  return { start, render, open, close };
}
