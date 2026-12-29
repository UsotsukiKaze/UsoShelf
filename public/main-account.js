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
  const cooldowns = new Map();
  let countdown;
  let sending = false;
  const recipient = () => get('account-email').value.trim().toLowerCase();

  function updateSend() {
    clearTimeout(countdown);
    const send = button('send');
    const until = cooldowns.get(recipient());
    const remaining = Math.max(0, Math.ceil(((until || 0) - Date.now()) / 1000));
    send.disabled = sending || remaining > 0;
    send.textContent = sending ? '发送中…' : remaining ? remaining + ' 秒后重发' : until ? '重新发送' : '获取验证码';
    if (remaining && (view === 'register' || view === 'reset')) {
      countdown = setTimeout(updateSend, Math.max(50, until - Date.now() - (remaining - 1) * 1000));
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
    const stats = profile?.role === 'root' && !account.offline && profile.stats;
    show(get('account-overview'), !!stats);
    for (const [id, key] of [['total','registered'],['online','online'],['active','active24h']]) {
      get('users-' + id).textContent = stats ? stats[key].toLocaleString() : '';
    }
    for (const [id, key] of [['login','recentLogin'],['seen','recentSeen']]) {
      const time = get('users-' + id);
      time.textContent = stats ? '暂无记录' : '';
      time.removeAttribute('datetime');
      if (stats?.[key]) {
        const date = new Date(stats[key] * 1000);
        time.dateTime = date.toISOString();
        time.textContent = date.toLocaleString('zh-CN', { month:'2-digit', day:'2-digit',
          hour:'2-digit', minute:'2-digit', hour12:false });
      }
    }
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
    updateSend();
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
    get('sync-label').textContent = account.sync ? syncStatus === '待同步' ? '等待重试' : '自动同步已开启' : '设置同步';
    get('sync-intro').textContent = account.sync ? '已开启自动同步。新作品只加入书架，不自动下载。请妥善保管同步密钥。'
      : '同步书架、进度、目录和自建系列。新作品只加入书架，不自动下载。移出书架会同步，已下载的文件保留在本机。';
    show(get('sync-key'), !account.sync && !syncing);
    show(button('disable'), Boolean(account.sync));
    show(button('key'), Boolean(account.sync));
    button('enable').disabled = syncing;
    button('disable').disabled = syncing;
    button('enable').textContent = syncing ? '同步中…' : account.sync ? '立即同步' : '合并并同步';
    show(get('sync-progress'), !!syncStep && (view === 'sync' || view === 'home'));
  }

  function clear() {
    generation++;
    get('account-code').setCustomValidity('');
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
  }

  async function refresh(validate, force = false) {
    const ticket = generation;
    const result = await request(validate ? '?refresh=true' : '').catch(() => null);
    if (!result || ticket !== generation || (!force && (busy || syncing))) return;
    const signedOut = account.profile && !result.profile;
    account = result;
    if (signedOut) {
      clearTimeout(autoTimer);
      dirty = false;
      syncStatus = '';
      step('');
      navigate('email');
      await refreshJM();
    }
    render();
  }

  let syncDelay = 3000, dirty = false, autoTimer, progressTimer, hideTimer, syncStep = '';
  let refreshPending = false;
  let syncId = 0;
  let detailsTimer, detailsPolling = false, detailsRevision = 0;
  let shelfReload = Promise.resolve();

  function reloadInOrder(options) {
    const result = shelfReload.then(() => reloadShelf(options));
    shelfReload = result.catch(() => {});
    return result;
  }

  function scheduleDetails(delay = 15000) {
    clearTimeout(detailsTimer);
    if (!document.hidden) detailsTimer = setTimeout(checkDetails, delay);
  }

  async function checkDetails() {
    if (detailsPolling || document.hidden) return;
    detailsPolling = true;
    let delay = 15000;
    try {
      const status = await request('/sync/details');
      if (status.working) delay = 1000;
      if (Number.isSafeInteger(status.revision) && status.revision !== detailsRevision) {
        await reloadInOrder({ detailsOnly: true });
        detailsRevision = status.revision;
      }
    } catch {
      // Retry the local refresh independently of the account service.
    } finally {
      detailsPolling = false;
      scheduleDetails(delay);
    }
  }
  function step(phase, done = 0, total = 0) {
    syncStep = phase;
    const meter = get('sync-meter');
    const labels = { connect: '连接云端', pull: '接收书架', merge: '合并书架', push: '上传变更',
      refresh: '刷新书架', complete: '同步完成' };
    get('sync-stage').textContent = labels[phase] || '';
    get('sync-count').textContent = phase === 'complete' ? '100%' : total ? done + ' / ' + total : done ? done + ' 项' : '';
    if (phase === 'complete') meter.value = 1;
    else if (done && total) meter.value = done / total;
    else meter.removeAttribute('value');
    if (account.profile && account.sync && !account.offline) {
      get('provider-label').textContent = labels[phase] || syncStatus || '自动同步已开启';
    }
    show(get('sync-progress'), !!phase && (view === 'sync' || view === 'home'));
  }

  async function monitor(id) {
    if (id !== syncId || !syncing) return;
    if (!document.hidden && !dialog.classList.contains('hidden') && ['home','sync'].includes(view)) {
      const data = await request('/sync/status').catch(() => null);
      if (id !== syncId || !syncing || syncStep === 'refresh') return;
      if (['connect','pull','merge','push'].includes(data?.phase)) step(data.phase, data.done, data.total);
    }
    progressTimer = setTimeout(() => monitor(id), 350);
  }

  function schedule(delay) {
    clearTimeout(autoTimer);
    if (!account.sync || !account.profile || syncing || (document.hidden && !dirty)) return;
    autoTimer = setTimeout(() => {
      if (busy) schedule(500);
      else synchronize();
    }, delay);
  }

  window.addEventListener('shelf-changed', () => {
    if (!dirty) {
      dirty = true;
      schedule(650);
    }
  });
  window.addEventListener('online', () => {
    schedule(0);
    scheduleDetails(0);
  });

  async function synchronize(enable = false) {
    if (syncing || !account.profile || (!account.sync && !enable)) return;
    clearTimeout(autoTimer);
    clearTimeout(hideTimer);
    const owner = account.profile.id;
    const changed = dirty;
    const id = ++syncId;
    syncDelay = changed ? 3000 : syncDelay;
    syncing = true;
    dirty = false;
    render();
    step(enable || changed ? 'connect' : '');
    progressTimer = setTimeout(() => monitor(id), enable || changed ? 180 : 900);
    try {
      const result = await request('/sync', 'POST', { enable, changed, key: enable ? get('sync-key').value.trim() : '' });
      if (owner !== account.profile?.id || id !== syncId) return;
      clearTimeout(progressTimer);
      account = result;
      get('sync-key').value = '';
      syncDelay = result.received || result.updated || result.sent ? 3000 : Math.min(15000, syncDelay * 2);
      syncStatus = '已同步';
      if (result.received || result.updated || refreshPending) {
        refreshPending = true;
        step('refresh');
        await reloadInOrder();
        refreshPending = false;
      }
      if (owner !== account.profile?.id || id !== syncId) return;
      if (syncStep || result.sent) {
        step('complete');
        hideTimer = setTimeout(() => step(''), 1600);
      }
      if (enable) notice('已同步 · 收到 ' + result.received + ' 项，上传 ' + result.sent + ' 项');
      return true;
    } catch (error) {
      if (owner !== account.profile?.id || id !== syncId) return;
      step('');
      syncDelay = Math.min(120000, syncDelay * 2);
      syncStatus = '待同步';
      if (enable) notice(error.message);
      if (error.status === 401 || (enable && !account.sync)) await refresh(error.status === 401, true);
    } finally {
      clearTimeout(progressTimer);
      syncing = false;
      render();
      schedule(dirty ? 350 : syncDelay);
      if (!detailsPolling) scheduleDetails(250);
    }
  }

  async function restore() {
    const owner = account.profile?.id;
    if (!owner || restoring) return;
    restoring = true;
    lastRestore = Date.now();
    try {
      if (account.sync) await synchronize();
      if (account.profile?.id !== owner) return;
      const result = await request('/resume?reuse_binding=true', 'POST');
      if (account.profile?.id !== owner) return;
      account = { ...result, sync: account.sync };
      await refreshJM();
    } catch (error) {
      if (account.profile?.id === owner && error.status === 401) await refresh(true, true);
      else if (account.profile?.id === owner && account.linked) toast(error.message, 'error');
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

  async function perform(task, submitting = false) {
    if (busy) return;
    busy = true;
    notice();
    dialog.setAttribute('aria-busy', 'true');
    const submit = dialog.querySelector('#account-main-form [type=submit]');
    if (submitting) {
      submit.disabled = true;
      submit.textContent = view === 'email' ? '登录中…' : '验证中…';
    }
    try {
      await task();
    } catch (error) {
      notice(error.message);
    } finally {
      busy = false;
      submit.disabled = false;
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
    updateSend();
    otp.value = '';
    otp.setCustomValidity('');
    notice();
  });

  get('account-main-form').addEventListener('submit', event => {
    event.preventDefault();
    perform(async () => {
      const body = { email: get('account-email').value.trim(), password: get('account-main-password').value };
      if (view !== 'email') Object.assign(body, { purpose: view, code: get('account-code').value.trim() });
      account = await request('', 'POST', body);
      navigate('home');
      if (!account.remembered) notice('本次登录有效，设备未能保存会话');
      restore();
    }, true);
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
    if (['register', 'reset', 'home', 'email', 'jm', 'sync', 'bind-jm'].includes(action)) {
      navigate(action);
      if (action === 'bind-jm') get('account-username').value = account.linked || provider()?.username || '';
      return;
    }
    perform(async () => {
      if (action === 'send') {
        if (!get('account-email').reportValidity()) return;
        const address = recipient();
        if (cooldowns.get(address) > Date.now()) return;
        sending = true;
        updateSend();
        try {
          await request('/email', 'POST', { email: address, purpose: view });
          cooldowns.set(address, Date.now() + 60000);
          if (address !== recipient()) return;
          otp.value = '';
          otp.focus();
          notice('若邮箱符合条件，将收到验证码。请在 10 分钟内输入数字和字母，共 10 位。');
        } finally {
          sending = false;
          updateSend();
        }
      } else if (action === 'signout') {
        const result = await request('', 'DELETE');
        account = { available: true };
        clearTimeout(autoTimer);
        dirty = false;
        step('');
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
        clearTimeout(autoTimer);
        dirty = false;
        step('');
        syncStatus = '';
      } else if (action === 'key') {
        await copy((await request('/key')).key);
      }
    });
  });

  function start() {
    if (ready) return;
    ready = refresh(false);
    scheduleDetails(0);
    ready.then(() => {
      if (account.profile) restore();
    });
    document.addEventListener('visibilitychange', () => {
      updateSend();
      scheduleDetails(0);
      if (document.hidden) {
        schedule(0);
        return;
      }
      if (busy) return schedule(500);
      if (!account.profile) refreshJM().catch(() => {});
      else if (Date.now() - lastRestore > 30000) restore();
      else schedule(0);
    });
    setInterval(() => {
      if (!document.hidden && account.profile && !busy && !syncing && !restoring) refresh(true).then(() => {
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
    if (view === 'home' && !syncing && !restoring) refresh(true);
  }

  function close() {
    if (busy) return false;
    clearTimeout(countdown);
    clear();
    return true;
  }

  return { start, render, open, close };
}
