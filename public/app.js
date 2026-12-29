import { createMainAccount } from './main-account.js?v=2.1.4';
import { createFavorites } from './favorites.js'
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const onlineRequestPrefix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;

// The backend file survives the desktop server's changing localhost port.
let uiPreferenceValues = null;
let uiPreferenceQueue = Promise.resolve();
const uiStorage = {
  getItem(key) { return uiPreferenceValues ? (uiPreferenceValues[key] ?? null) : localStorage.getItem(key); },
  setItem(key, value) {
    const text = String(value);
    if (uiPreferenceValues) uiPreferenceValues[key] = text;
    try { localStorage.setItem(key, text); } catch (_) {}
    persistUiPreference(key, text);
  },
  removeItem(key) {
    if (uiPreferenceValues) delete uiPreferenceValues[key];
    try { localStorage.removeItem(key); } catch (_) {}
    persistUiPreference(key, null);
  },
};

function persistUiPreference(key, value) {
  uiPreferenceQueue = uiPreferenceQueue.catch(() => {}).then(() => api('/api/ui/preferences', {
    method: 'PATCH', body: { values: { [key]: value } },
  })).catch((error) => toast(`偏好保存失败：${error.message}`, 'error'));
}

async function loadUiPreferences() {
  const saved = await api('/api/ui/preferences');
  uiPreferenceValues = saved.values || {};
  if (!saved.persisted) {
    try {
      for (let index = 0; index < localStorage.length; index += 1) {
        const key = localStorage.key(index);
        if (key?.startsWith('jmshelf-')) uiPreferenceValues[key] = localStorage.getItem(key);
      }
      await api('/api/ui/preferences', { method: 'PATCH', body: { values: uiPreferenceValues } });
    } catch (_) {}
  }
}

const state = {
  comics: [],
  collections: [],
  provider: null,
  jmFavorites: null,
  jmFavoritesRequestId: 0,
  settings: {},
  series: [],
  activeCollection: '',
  homeOpen: true,
  picks: [],
  pickIndex: 0,
  pickLabel: '',
  libraryFilter: 'all',
  librarySort: 'updated',
  librarySearch: '',
  online: {
    view: 'home',
    query: '',
    scrollByView: {},
    resultsByView: {},
    pendingActions: new Set(),
    results: [],
    recommendations: [],
    response: null,
    recommendationSeed: null,
    recommendationProfile: null,
    recommendationReason: '',
    recommendationBatch: 0,
    recommendationBatchCount: 1,
    recommendationSort: 'diverse',
    excludedRecommendationTags: [],
    recommendationExcludedCount: 0,
    recommendationFilterRevision: 0,
    recommendationLoading: false,
    recommendationUpdatedAt: '',
    recommendationRefreshing: false,
    recommendationPollTimer: null,
    homeSections: [],
    homeUpdatedAt: '',
    homeLoading: false,
    homeLoaded: false,
    homeReason: '',
    homePollTimer: null,
    homeCheckedAt: 0,
    queryController: null,
    queryToken: '',
    metadataControllers: new Map(),
    metadataRevision: 0,
    browseCategory: null,
    metadataLoading: new Set(),
    metadataQueued: new Set(),
    metadataQueue: [],
    metadataActive: 0,
    metadataObserver: null,
    loading: false,
    recommendationLoaded: false,
    hasSearched: false,
    recentSearches: [],
  },
  activeComic: null,
  activeSeries: null,
  seriesSelection: [],
  seriesCandidateComics: [],
  queryMetadata: null,
  editingCollectionId: null,
  confirmResolve: null,
  readerComic: null,
  readerSeries: null,
  readerPages: [],
  readerPageIndex: 0,
  readerMode: 'scroll',
  readerObserver: null,
  readerProgressTimer: null,
  readerStreamTimer: null,
  readerLoadingTimer: null,
  readerTurnTimer: null,
  readerAutoMode: 'continuous',
  readerAutoPace: 'normal',
  readerAutoRunning: false,
  readerAutoFrame: null,
  readerAutoTimer: null,
  readerAutoLastFrame: 0,
  readerAutoPosition: null,
  readerAutoSettingsOpen: false,
  readerBookLeftForward: false,
  readerPrefetchLinks: [],
  readerPreview: false,
  readerPreviewAlbumId: '',
  readerPendingComic: null,
  readerRequestToken: 0,
  readerReturnDetailId: null,
  readerResumePage: null,
  searchTimer: null,
  contextActions: [],
  downloads: [],
  downloadStateReady: false,
  downloadPollBusy: false,
  caches: [],
  cacheStateReady: false,
  cachePollBusy: false,
  appUpdate: { state: 'idle', currentVersion: '—', available: false, progress: 0 },
  about: null,
  appUpdatePoll: null,
  libraryCheck: null,
  featuredSeries: null,
  dragPayload: null,
  suppressCardClickUntil: 0
};

const modalCloseTimers = new Map();
const modalStack = [];
const modalOpeners = new WeakMap();
const modalFocusSelector = 'button:not(:disabled), input:not([type="hidden"]):not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, a[href], [tabindex="0"]';

function focusModal(modal) {
  const candidates = $$(modalFocusSelector, modal).filter((element) => element.getClientRects().length);
  const first = $('[autofocus]', modal) || candidates[0];
  (first || modal).focus({ preventScroll: true });
}
const THEME_STORAGE_KEY = 'jmshelf-theme';
const ONLINE_SEARCH_HISTORY_KEY = 'jmshelf-online-search-history';
const ONLINE_RECOMMEND_SORT_KEY = 'jmshelf-online-recommend-sort';
const ONLINE_RECOMMEND_EXCLUDED_TAGS_KEY = 'jmshelf-online-recommend-excluded-tags';
const ONLINE_CATEGORY_LABELS = {
  all: '全部', doujin: '同人', single: '单本', short: '短篇', hanman: '韩漫', meiman: '美漫',
  cosplay: 'Cosplay', '3d': '3D', another: '其他', english: '英文站'
};
const READER_AUTO_SPEEDS = { slow: 24, normal: 42, fast: 68 };
const READER_AUTO_PAUSES = { slow: 7000, normal: 5000, fast: 3000 };
let nativeWindowWasMinimized = false;
let nativeWindowRestoreTimer = null;
let nativeWindowTransformTimer = null;
let nativeWindowTransforming = false;
let panicHideInFlight = false;

function applyTheme(theme, { persist = true } = {}) {
  const selected = theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = selected;
  if (persist) {
    try { uiStorage.setItem(THEME_STORAGE_KEY, selected); } catch (_) {}
  }
  const toggle = $('#theme-toggle');
  if (toggle) {
    const nextThemeLabel = selected === 'dark' ? '亮色' : '暗色';
    toggle.setAttribute('aria-label', `切换到${nextThemeLabel}主题`);
    toggle.setAttribute('title', `切换到${nextThemeLabel}主题`);
  }
  const themeColor = $('meta[name="theme-color"]');
  if (themeColor) themeColor.content = selected === 'light' ? '#f4e8c8' : '#101116';
  try { window.AndroidBridge?.setTheme?.(selected); } catch (_) {}
}

function toggleTheme() {
  applyTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light');
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>'"]/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
  })[char]);
}

function icon(name, className = '') {
  return `<span class="icon icon-${name}${className ? ` ${className}` : ''}" aria-hidden="true"></span>`;
}

function ratingKey(comic) {
  const source = comic.seriesId || comic.favoriteAlbumId || comic.sourceId || comic.albumId;
  return source ? 'jm:' + source : 'local:' + comic.id;
}

function hasNonHTag(comic) {
  return (comic.tags || []).some(tag => String(tag).normalize('NFKC').replace(/\s+/g, '').toLowerCase() === '非h');
}

function visibleComic(comic) {
  if (!state.settings.sanityMode) return true;
  const override = state.settings.contentRatings?.[ratingKey(comic)];
  return override ? override === 'safe' : hasNonHTag(comic);
}

function renderRating(comic) {
  const select = $('#detail-rating');
  select.options[0].textContent = hasNonHTag(comic) ? '自动 · 非 H' : 'R18';
  select.value = state.settings.contentRatings?.[ratingKey(comic)] || 'auto';
}

async function refreshVisibility() {
  $('#sanity-mode').setAttribute('aria-checked', String(Boolean(state.settings.sanityMode)));
  renderLibrary();
  renderOnlineResults();
  renderOnlineHome();
  renderOnlineRecommendations();
  if (state.homeOpen && state.settings.sanityMode) {
    hydrateOnlineMetadata(state.picks.filter(item => !item.tags.length).slice(0, 8));
  }
  await Promise.all([loadSeries(), loadLibrary()]);
}

$('#detail-rating').addEventListener('change', async (event) => {
  const comic = state.activeComic;
  if (!comic) return;
  const select = event.target;
  const key = ratingKey(comic);
  const rating = select.value;
  select.disabled = true;
  try {
    await api('/api/content-rating', { method: 'PUT', body: { key, rating } });
    state.settings.contentRatings ??= {};
    if (rating === 'auto') delete state.settings.contentRatings[key];
    else state.settings.contentRatings[key] = rating;
    if (state.activeComic === comic && !visibleComic(comic)) closeDetail();
    await refreshVisibility();
    toast('作品分级已保存');
  } catch (error) {
    if (state.activeComic === comic) renderRating(comic);
    toast(error.message, 'error');
  } finally { select.disabled = false; }
});

$('#sanity-mode').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    state.settings = await api('/api/settings', { method: 'PATCH', body: { sanityMode: !state.settings.sanityMode } });
    await refreshVisibility();
  } catch (error) { toast(error.message, 'error'); }
  finally { button.disabled = false; }
});

function recentBooks() {
  const seen = new Set();
  return state.comics.filter(book => book.lastReadAt && visibleComic(book))
    .sort((a,b) => Date.parse(b.lastReadAt) - Date.parse(a.lastReadAt))
    .filter(book => {
      const key = ratingKey(book);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).slice(0, 8);
}

function renderRecent() {
  const books = recentBooks();
  $('#home-recent').innerHTML = books.map(book => {
    const page = Number(book.progressPage || 0) + 1;
    const total = Math.max(page, Number(book.pageCount || 0));
    return `<button class="history-book" type="button" data-action="resume-book" data-comic-id="${escapeHtml(book.id)}">
      <span class="history-cover">${book.coverPath ? `<img src="${comicCoverUrl(book)}" alt="">` : icon('book')}
        <progress value="${page}" max="${total}" aria-label="阅读进度"></progress></span>
      <strong>${escapeHtml(book.displayName)}</strong><small>${page} / ${total} 页</small></button>`;
  }).join('') || '<p class="home-empty">阅读过的作品会在这里显示。</p>';
}

async function loadPicks() {
  if (!state.libraryCheck || homeUpdates().length) return;
  if (['waiting', 'checking'].includes(state.libraryCheck.state) && recentBooks().length) return;
  if (state.pickLoading) return;
  if (Date.now() - (state.picksAt || 0) < 15 * 60_000) {
    renderFeature();
    return;
  }
  state.pickLoading = true;
  state.pickError = '';
  renderFeature();
  try {
    const response = await api('/api/online/categories?page=1&category=all&sort=latest&timeRange=month&background=true');
    const ranked = (response.items || []).filter(item => Number.isFinite(item.favoriteCount) && item.favoriteCount > 0);
    ranked.sort((a, b) => b.favoriteCount - a.favoriteCount);
    state.pickLabel = '本月新作 · 收藏量优先';
    if (!ranked.length) {
      const params = new URLSearchParams({ limit: '12', sort: state.online.recommendationSort });
      state.online.excludedRecommendationTags.forEach(tag => params.append('excludeTag', tag));
      const suggestions = await api('/api/online/recommendations?' + params);
      ranked.push(...(suggestions.items || []));
      state.pickLabel = '为你推荐';
    }
    state.picks = ranked.map(remoteOnlineComic);
    if (state.settings.sanityMode) hydrateOnlineMetadata(state.picks.filter(item => !item.tags.length).slice(0, 8));
    state.picksAt = Date.now();
    state.pickIndex = 0;
  } catch {
    state.pickError = '暂时无法连接 JM';
  } finally {
    state.pickLoading = false;
    if (state.homeOpen) renderFeature();
  }
}

function homeBookAction(book) {
  return book.remoteOnline
    ? 'data-action="online-detail" data-online-id="' + escapeHtml(book.sourceId) + '"'
    : 'data-action="resume-book" data-comic-id="' + escapeHtml(book.id) + '"';
}

function renderFeature() {
  const updates = homeUpdates();
  $('#home-updates').classList.toggle('hidden', !updates.length);
  $('#home-feature').classList.toggle('hidden', Boolean(updates.length));
  if (updates.length) {
    renderHomeUpdates(updates);
    return;
  }
  const snapshot = state.libraryCheck;
  const checking = !snapshot || ['waiting', 'checking'].includes(snapshot.state);
  if (checking && !recentBooks().length && !state.picks.some(visibleComic)) {
    $('#home-section h1').textContent = '书架动态';
    const done = (snapshot?.checkedCount || 0) + (snapshot?.failedCount || 0);
    $('#home-period').textContent = snapshot?.eligibleCount ? done + ' / ' + snapshot.eligibleCount : '';
    $('#home-feature').innerHTML = '<div class="home-empty">正在检查禁漫书库…</div>';
    return;
  }
  const ranked = state.picks.filter(visibleComic).slice(0, 8);
  const items = ranked.length ? ranked : recentBooks();
  $('#home-section h1').textContent = !ranked.length && items.length ? '继续阅读' : '近期推荐';
  const feature = $('#home-feature');
  $('#home-period').textContent = checking ? '正在检查禁漫书库…' : ranked.length ? state.pickLabel
    : state.pickLoading ? '正在加载推荐…' : state.pickError || '';
  if (!items.length) {
    const message = state.pickLoading ? '正在读取近期推荐…' : state.pickError || (state.settings.sanityMode ? '近期推荐中暂无已标记非 H 的作品' : '暂时没有近期推荐');
    $('#home-period').textContent = '';
    feature.innerHTML = `<div class="home-empty">${escapeHtml(message)}${state.pickLoading ? '' : '<button type="button" data-action="retry-picks">重新加载</button>'}</div>`;
    return;
  }
  const current = state.pickIndex % items.length;
  const book = items[current];
  const stack = Array.from({ length: Math.min(3, items.length) }, (_, index) => items[(current + index) % items.length]);
  feature.innerHTML = `<div class="feature-copy">
    <div class="feature-author">${icon('book')}${escapeHtml(book.authors.join(' · ') || '未知作者')}</div>
    <h2>${escapeHtml(book.displayName)}</h2>
    <div class="feature-tags">${book.tags.slice(0, 4).map(tag => '<span>' + escapeHtml(tag) + '</span>').join('')}</div>
    <div class="feature-controls"><button type="button" class="button primary" ${homeBookAction(book)}>${book.remoteOnline ? '查看作品' : '继续阅读'} ${icon('arrow-right')}</button>
    ${items.length > 1 ? `<button type="button" data-step="-1" aria-label="上一部">←</button><small>${current + 1} / ${items.length}</small><button type="button" data-step="1" aria-label="下一部">→</button>` : ''}</div>
    </div><div class="feature-stack">${stack.map((item, i) => `<button type="button" ${homeBookAction(item)} aria-label="${escapeHtml(item.displayName)}"><img src="${escapeHtml(item.remoteOnline ? item.coverUrl : item.coverPath ? comicCoverUrl(item) : '/ukp.png')}" fetchpriority="${i ? 'low' : 'high'}" alt=""></button>`).join('')}</div>`;
}

$('#home-feature').addEventListener('click', event => {
  const step = event.target.closest('[data-step]');
  if (step) {
    const count = Math.min(8, state.picks.filter(visibleComic).length || recentBooks().length);
    state.pickIndex = (state.pickIndex + Number(step.dataset.step) + count) % count;
    renderFeature();
    $('#home-feature [data-step="' + step.dataset.step + '"]').focus({ preventScroll: true });
  }
  if (event.target.closest('[data-action="retry-picks"]')) {
    state.picksAt = 0;
    loadPicks();
  }
});

$('#home-link').addEventListener('click', () => selectCollection('home').catch(error => toast(error.message, 'error')));

function comicCoverUrl(comic) {
  return `/media/cover/${comic.id}?v=${encodeURIComponent(comic.updatedAt || '')}`;
}

function isRemoteComic(comic) {
  return Boolean(comic?.remoteFavorite || comic?.remoteOnline);
}

function libraryCover(container, comic, albumId, label, { lazy = false } = {}) {
  const image = document.createElement('img');
  const sources = [];
  if (comic?.coverPath) sources.push(comicCoverUrl(comic));
  for (const id of new Set([comic?.sourceId, albumId])) {
    if (id && /^\d+$/.test(id)) sources.push('/media/source-cover/' + id);
  }
  sources.push('/ukp.png');
  image.alt = label;
  image.decoding = 'async';
  image.loading = lazy ? 'lazy' : 'eager';
  image.fetchPriority = lazy ? 'auto' : 'high';
  image.dataset.managedCover = '';
  image.onload = () => image.classList.add('loaded');
  image.onerror = () => {
    if (sources.length) image.src = sources.shift();
    else image.onerror = null;
  };
  image.src = sources.shift();
  container.prepend(image);
}

function renderDetailCover(comic = state.activeComic) {
  if (!comic) return;
  const remoteComic = isRemoteComic(comic);
  const container = $('#detail-cover');
  container.innerHTML = `<button type="button" class="detail-cover-picker ${remoteComic ? 'hidden' : ''}" data-action="choose-comic-cover" title="选择本地图片作为封面">${icon('edit')}<span>选择封面</span></button>`;
  if (remoteComic) {
    const image = document.createElement('img');
    image.alt = '封面';
    image.src = comic.coverUrl || '/ukp.png';
    container.prepend(image);
  } else {
    libraryCover(container, comic, comic.seriesId, '封面');
  }
}


function setNativeMaximized(maximized) {
  const target = $('#window-maximize-icon');
  if (!target) return;
  document.body.classList.toggle('is-window-maximized', Boolean(maximized));
  target.classList.toggle('icon-window-restore', Boolean(maximized));
  target.classList.toggle('icon-window-maximize', !maximized);
  const button = $('#window-maximize');
  button?.setAttribute('aria-label', maximized ? '还原窗口' : '最大化窗口');
  button?.setAttribute('title', maximized ? '还原窗口' : '最大化窗口');
}

function finishNativeWindowTransform() {
  document.body.classList.remove('is-window-transforming-out');
  void document.body.offsetWidth;
  document.body.classList.add('is-window-transforming-in');
  clearTimeout(nativeWindowTransformTimer);
  nativeWindowTransformTimer = setTimeout(() => {
    document.body.classList.remove('is-window-transforming-in');
    nativeWindowTransforming = false;
  }, 240);
}

async function nativeWindowAction(action) {
  const isTransform = action === 'toggle-maximize';
  if (isTransform && nativeWindowTransforming) return;
  const button = $({ minimize: '#window-minimize', 'toggle-maximize': '#window-maximize', close: '#window-close' }[action]);
  button?.classList.remove('is-window-action');
  void button?.offsetWidth;
  button?.classList.add('is-window-action');
  if (action === 'minimize') {
    nativeWindowWasMinimized = true;
    document.body.classList.add('is-window-minimizing');
    await new Promise((resolve) => setTimeout(resolve, 125));
  }
  if (isTransform) {
    nativeWindowTransforming = true;
    clearTimeout(nativeWindowTransformTimer);
    document.body.classList.remove('is-window-transforming-in');
    document.body.classList.add('is-window-transforming-out');
    await new Promise((resolve) => setTimeout(resolve, 105));
  }
  if (window.pywebview?.api?.window_action) {
    try {
      const result = await window.pywebview.api.window_action(action);
      if (typeof result?.maximized === 'boolean') setNativeMaximized(result.maximized);
      return;
    } finally {
      setTimeout(() => button?.classList.remove('is-window-action'), 360);
      if (isTransform) finishNativeWindowTransform();
    }
  }
  if (action === 'minimize') await api('/api/window/minimize', { method: 'POST' });
  if (action === 'close') {
    await api('/api/app/exit', { method: 'POST' }).catch(() => {});
    window.close();
  }
  if (isTransform) finishNativeWindowTransform();
  setTimeout(() => button?.classList.remove('is-window-action'), 360);
}

async function activateNativeShell() {
  document.body.classList.add('native-window');
  try {
    const state = await window.pywebview.api.window_state();
    setNativeMaximized(state.maximized);
  } catch (_) { setNativeMaximized(false); }
}

if (new URLSearchParams(window.location.search).get('desktop') === '1') {
  document.body.classList.add('native-window', 'launch-focus');
  window.addEventListener('keydown', () => document.body.classList.remove('launch-focus'), { once: true });
}
window.addEventListener('pywebviewready', activateNativeShell);

window.addEventListener('focus', () => {
  if (!nativeWindowWasMinimized) return;
  nativeWindowWasMinimized = false;
  document.body.classList.remove('is-window-minimizing');
  document.body.classList.remove('is-window-restoring');
  void document.body.offsetWidth;
  document.body.classList.add('is-window-restoring');
  clearTimeout(nativeWindowRestoreTimer);
  nativeWindowRestoreTimer = setTimeout(() => document.body.classList.remove('is-window-restoring'), 260);
});

$$('.topbar .search-box, .topbar .window-controls').forEach((control) => {
  control.addEventListener('mousedown', (event) => event.stopPropagation());
});

$$('[data-native-drag-region]').forEach((region) => {
  region.addEventListener('mousedown', (event) => {
    if (event.button !== 0 || event.target.closest('button, input, select, textarea, a, .search-box, .window-controls, .download-queue-panel')) return;
    event.preventDefault();
    event.stopPropagation();
    if (document.body.classList.contains('is-window-maximized')) return;
    window.pywebview?.api?.begin_drag?.();
  });
});

$$('[data-native-resize]').forEach((handle) => {
  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || document.body.classList.contains('is-window-maximized')) return;
    const bridge = window.pywebview?.api;
    if (!bridge?.begin_resize) return;
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    const ready = bridge.begin_resize(handle.dataset.nativeResize, event.screenX, event.screenY, window.devicePixelRatio || 1);
    const session = { latest: null, busy: false, finished: false };

    const pump = async () => {
      if (session.busy || !session.latest || session.finished) return;
      session.busy = true;
      const point = session.latest;
      session.latest = null;
      try {
        await ready;
        await bridge.resize_window(point.x, point.y);
      } finally {
        session.busy = false;
        if (session.latest) pump();
      }
    };
    const move = (moveEvent) => {
      session.latest = { x: moveEvent.screenX, y: moveEvent.screenY };
      pump();
    };
    const finish = async () => {
      session.finished = true;
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', finish);
      handle.removeEventListener('pointercancel', finish);
      await ready.catch(() => {});
      await bridge.end_resize?.().catch(() => {});
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', finish);
    handle.addEventListener('pointercancel', finish);
  });
});

$('.topbar').addEventListener('dblclick', (event) => {
  if (event.target.closest('button, input, select, textarea, a, .search-box, .window-controls, .download-queue-panel')) return;
  nativeWindowAction('toggle-maximize');
});

const favoritesUI = createFavorites({
  state, api, toast, openAccount: () => openAccount('jm'), reload: () => loadJmFavorites({refresh:true, internal:true})
})

async function api(url, options = {}) {
  const config = { ...options, headers: { 'X-JmShelf-Request': '1', ...(options.headers || {}) } };
  if (config.body && typeof config.body !== 'string') {
    config.headers['Content-Type'] = 'application/json';
    config.body = JSON.stringify(config.body);
  }
  const response = await fetch(url, config);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error || `请求失败 (${response.status})`), { status: response.status });
  if (options.method && /^(POST|PATCH|DELETE|PUT)$/i.test(options.method) &&
      /^\/api\/(comics|library-series|collections|content-ratings?|(online|provider\/favorites)\/[^/]+\/shelf)(\/|\?|$)/.test(url) && !url.endsWith('/metadata')) {
    window.dispatchEvent(new Event('shelf-changed'));
  }
  return data;
}

function cancelOnlineQueries() {
  const prefetch = state.online.prefetchRequest;
  if (prefetch) {
    clearTimeout(prefetch.timer);
    prefetch.controller.abort();
    state.online.prefetchRequest = null;
  }
  const tokens = [state.online.queryToken, prefetch?.token, ...state.online.metadataControllers.keys()].filter(Boolean);
  state.online.queryController?.abort();
  state.online.queryController = null;
  state.online.queryToken = '';
  state.online.metadataControllers.forEach((controller) => controller.abort());
  state.online.metadataControllers.clear();
  state.online.metadataRevision += 1;
  state.online.metadataLoading.clear();
  state.online.metadataActive = 0;
  state.online.metadataQueue = [];
  state.online.metadataQueued.clear();
  state.online.metadataObserver?.disconnect();
  tokens.forEach((requestToken) => api('/api/online/cancel', { method: 'POST', body: { requestToken } }).catch(() => {}));
}

function beginOnlineQuery(requestId) {
  cancelOnlineQueries();
  const controller = new AbortController();
  const requestToken = `${onlineRequestPrefix}-query-${requestId}`;
  state.online.queryController = controller;
  state.online.queryToken = requestToken;
  return { signal: controller.signal, requestToken };
}

async function fetchOnlinePage(path, params, request) {
  const key = `${path}?${new URLSearchParams([...params].filter(([name]) => name !== 'requestToken'))}`;
  const cached = state.online.prefetchedPage;
  if (cached?.key === key && Date.now() - cached.at < 30_000) {
    state.online.prefetchedPage = null;
    return cached.data;
  }
  const started = performance.now();
  try {
    return await api(`${path}?${params}`, { signal: request.signal });
  } finally {
    if (!request.signal.aborted) {
      recordOnlineTiming(path.endsWith('search') ? '搜索' : '分类', started);
    }
  }
}

function prefetchNextOnlinePage(path, params, response) {
  const next = Number(params.get('page')) + 1;
  if (next > Number(response.pageCount) || next > 500 || !response.pageCount) return;
  const query = new URLSearchParams(params);
  query.delete('requestToken');
  query.set('page', String(next));
  const key = `${path}?${query}`;
  const controller = new AbortController();
  const token = `${onlineRequestPrefix}-next-${state.online.requestId}`;
  const pending = { controller, token };
  query.set('requestToken', token);
  query.set('background', 'true');
  pending.timer = setTimeout(async () => {
    if (state.activeCollection !== 'jm-online' || document.body.classList.contains('reader-open') || navigator.connection?.saveData) {
      if (state.online.prefetchRequest === pending) state.online.prefetchRequest = null;
      return;
    }
    try {
      const data = await api(`${path}?${query}`, { signal: controller.signal });
      if (!controller.signal.aborted) state.online.prefetchedPage = { key, data, at: Date.now() };
    } catch (_) {
      // Pagination still uses the ordinary foreground path after a failed prefetch.
    } finally {
      if (state.online.prefetchRequest === pending) state.online.prefetchRequest = null;
    }
  }, 1500);
  state.online.prefetchRequest = pending;
}

function setActivityFocus(scope, comicId = '', previewAlbumId = '') {
  api('/api/activity/focus', { method: 'POST', body: { scope, comicId, previewAlbumId } }).catch(() => {});
}

function cancelOnlinePreview(albumId) {
  const sourceId = String(albumId || '');
  if (!sourceId) return;
  api(`/api/online/${encodeURIComponent(sourceId)}/preview/cancel`, { method: 'POST' }).catch(() => {});
}

async function clearOnlineTempCache() {
  const button = $('#online-clear-temp-cache');
  setBusy(button, true, '清理中…');
  try {
    state.online.metadataQueue = [];
    state.online.metadataQueued.clear();
    state.online.metadataObserver?.disconnect();
    state.online.metadataObserver = null;
    const result = await api('/api/online/cache', { method: 'DELETE' });
    state.online.prefetchedPage = null;
    toast(`已清理 ${Number(result.metadataRows || 0)} 条索引、${Number(result.thumbnails || 0)} 张缩略图和 ${Number(result.previewFolders || 0)} 个预览缓存`);
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    setBusy(button, false);
  }
}

function toast(message, type = 'info', duration = 3200) {
  const item = document.createElement('div');
  item.className = `toast ${type}`;
  item.textContent = message;
  $('#toast-stack').append(item);
  setTimeout(() => item.classList.add('is-leaving'), Math.max(0, duration - 220));
  setTimeout(() => item.remove(), duration);
}

function openModal(id) {
  const modal = document.getElementById(id);
  if (!modal) return;
  clearTimeout(modalCloseTimers.get(id));
  modalCloseTimers.delete(id);
  modal.classList.remove('is-closing');
  modal.classList.remove('hidden');
  modal.setAttribute('aria-hidden', 'false');
  const position = modalStack.indexOf(modal);
  if (position < 0 || !modal.contains(document.activeElement)) {
    modalOpeners.set(modal, document.activeElement);
  }
  if (position >= 0) modalStack.splice(position, 1);
  modalStack.push(modal);
  modalStack.forEach((item, index) => { item.style.zIndex = 70 + index; });
  if (!modal.contains(document.activeElement)) focusModal(modal);
  document.body.classList.add('modal-open');
}

function closeModal(id, result = false) {
  if (id === 'account-dialog' && !mainAccount.close()) return;
  const modal = document.getElementById(id);
  if (!modal || modal.classList.contains('hidden') || modal.classList.contains('is-closing')) return;
  const finish = () => {
    modal.classList.add('hidden');
    modal.classList.remove('is-closing');
    modal.setAttribute('aria-hidden', 'true');
    modalCloseTimers.delete(id);
    if (id === 'confirm-dialog' && state.confirmResolve) {
      const resolve = state.confirmResolve;
      state.confirmResolve = null;
      resolve(result);
    }
    const position = modalStack.indexOf(modal);
    const wasTop = modalStack.at(-1) === modal;
    if (position >= 0) modalStack.splice(position, 1);
    if (!modalStack.length) document.body.classList.remove('modal-open');
    const opener = modalOpeners.get(modal);
    modalOpeners.delete(modal);
    if (!wasTop) return;
    const top = modalStack.at(-1);
    if (opener?.getClientRects().length && (!top || top.contains(opener))) opener.focus({ preventScroll: true });
    else if (top) focusModal(top);
  };
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return finish();
  modal.classList.add('is-closing');
  modalCloseTimers.set(id, setTimeout(finish, 170));
}

const deleteHandle = $('#delete-handle');
const deleteTrack = $('.delete-track');
const deleteRest = 22;
let deleteDrag = null;

function setDeletePosition(value) {
  const position = Math.max(0, Math.min(100, value));
  const intent = position >= 95 ? 'delete' : position <= 5 ? 'cancel' : 'waiting';
  deleteTrack.style.setProperty('--slide', position + '%');
  deleteTrack.dataset.intent = intent;
  const symbol = { cancel: 'close', delete: 'trash', waiting: 'arrow-right' }[intent];
  deleteHandle.firstElementChild.className = 'icon icon-' + symbol;
  deleteHandle.setAttribute('aria-valuenow', Math.round(position));
  deleteHandle.setAttribute('aria-valuetext', { delete: deleteTrack.dataset.slideResult === 'unlink' ? '解散' : '删除', cancel: '取消', waiting: '待确认' }[intent]);
}

function resetDeleteSlider() {
  deleteDrag = null;
  deleteTrack.classList.remove('dragging');
  setDeletePosition(deleteRest);
}

function finishDeleteSlide() {
  const intent = deleteTrack.dataset.intent;
  if (intent === 'waiting') return resetDeleteSlider();
  deleteDrag = null;
  deleteTrack.classList.remove('dragging');
  setDeletePosition(intent === 'delete' ? 100 : 0);
  closeModal('confirm-dialog', intent === 'delete' ? deleteTrack.dataset.slideResult : false);
}

deleteHandle.addEventListener('pointerdown', event => {
  if (event.button !== 0 || !event.isPrimary || deleteDrag) return;
  if (deleteTrack.dataset.intent !== 'waiting') resetDeleteSlider();
  deleteHandle.setPointerCapture(event.pointerId);
  deleteDrag = {
    id: event.pointerId, x: event.clientX, start: Number(deleteHandle.getAttribute('aria-valuenow')),
    travel: deleteHandle.parentElement.clientWidth
  };
  deleteTrack.classList.add('dragging');
});

deleteHandle.addEventListener('pointermove', event => {
  if (deleteDrag?.id !== event.pointerId) return;
  setDeletePosition(deleteDrag.start + (event.clientX - deleteDrag.x) * 100 / deleteDrag.travel);
});
deleteHandle.addEventListener('pointerup', event => {
  if (deleteDrag?.id === event.pointerId) finishDeleteSlide();
});
for (const type of ['pointercancel', 'lostpointercapture']) {
  deleteHandle.addEventListener(type, event => {
    if (deleteDrag?.id === event.pointerId) resetDeleteSlider();
  });
}
deleteHandle.addEventListener('keydown', event => {
  if (deleteDrag || event.repeat) return;
  if (['ArrowLeft', 'Home'].includes(event.key)) setDeletePosition(0);
  else if (['ArrowRight', 'End'].includes(event.key)) setDeletePosition(100);
  else if (['Enter', ' '].includes(event.key)) finishDeleteSlide();
  else return;
  event.preventDefault();
  event.stopPropagation();
});
deleteHandle.addEventListener('blur', resetDeleteSlider);
$('#delete-keep').addEventListener('click', () => closeModal('confirm-dialog', true));

function requestConfirmation({ title, message, confirmLabel = '确认', confirmTone = 'danger', keepLabel = '', dissolve = false }) {
  if (state.confirmResolve) {
    const previousResolve = state.confirmResolve;
    state.confirmResolve = null;
    previousResolve(false);
  }
  $('#confirm-title').textContent = title;
  $('#confirm-message').textContent = message;
  const accept = $('#confirm-accept');
  accept.querySelector('span:last-child').textContent = confirmLabel;
  accept.classList.toggle('danger', confirmTone === 'danger');
  accept.classList.toggle('primary', confirmTone === 'primary');
  const useSlider = Boolean(keepLabel || dissolve);
  const verb = dissolve ? '解散' : '删除';
  deleteTrack.dataset.slideResult = dissolve ? 'unlink' : 'delete';
  $('.delete-hint', deleteTrack).textContent = '滑动' + verb;
  deleteHandle.setAttribute('aria-label', '左滑取消，右滑到底' + verb);
  deleteHandle.title = '左滑取消，右滑' + verb + '。键盘方向键选择，回车确认';
  $('#delete-slider').classList.toggle('hidden', !useSlider);
  $('.confirm-card .modal-footer').classList.toggle('hidden', useSlider);
  $('#delete-keep').classList.toggle('hidden', !keepLabel);
  $('#delete-keep').textContent = keepLabel;
  resetDeleteSlider();
  openModal('confirm-dialog');
  if (!useSlider) accept.focus();
  return new Promise((resolve) => { state.confirmResolve = resolve; });
}

function setBusy(button, busy, label = '处理中…') {
  if (!button) return;
  if (busy) {
    button.dataset.oldHtml ??= button.innerHTML;
    button.setAttribute('aria-busy', 'true');
    if (button.matches('.dialog-icon-button, .download-retry, #series-refresh, #online-submit')) {
      button.innerHTML = icon('refresh');
    } else {
      button.textContent = label;
    }
    button.disabled = true;
  } else {
    if (button.dataset.oldHtml === undefined) return;
    button.innerHTML = button.dataset.oldHtml;
    button.removeAttribute('aria-busy');
    delete button.dataset.oldHtml;
    button.disabled = false;
  }
}

function currentCollectionName() {
  if (!state.activeCollection) return '我的书架';
  if (state.activeCollection === 'jm-online') return 'JMonline';
  if (state.activeCollection === 'jm-favorites') return 'JM 收藏';
  if (state.activeCollection === 'unfiled') return '未分类';
  return state.collections.find((item) => item.id === state.activeCollection)?.name || '收藏夹';
}

function remoteFavoriteComic(item) {
  return {
    id: `jm-favorite:${item.albumId}`,
    sourceId: item.albumId,
    favoriteAlbumId: item.albumId,
    title: item.title || `JM${item.albumId}`,
    nickname: '',
    displayName: item.title || `JM${item.albumId}`,
    authors: item.authors || [],
    tags: item.tags || [],
    works: item.works || [],
    actors: item.actors || [],
    description: item.description || '',
    coverPath: null,
    coverUrl: item.coverUrl || `/media/source-cover/${item.albumId}`,
    directCoverUrl: item.directCoverUrl || `https://cdn-msp.jmapiproxy1.cc/media/albums/${item.albumId}_3x4.jpg`,
    pageCount: Number(item.pageCount || 0),
    progressPage: 0,
    rootPath: null,
    sourceStatus: 'remote-favorite',
    collections: [],
    remoteFavorite: true,
    updatedAt: state.jmFavorites?.fetchedAt || ''
  };
}

function remoteOnlineComic(item) {
  const previous = onlineItems().find((comic) => String(comic.sourceId) === String(item.albumId));
  const initialAuthors = item.authors || [];
  const initialTags = item.tags || [];
  return {
    id: `jm-online:${item.albumId}`,
    sourceId: item.albumId,
    favoriteAlbumId: item.albumId,
    title: item.title || `JM${item.albumId}`,
    nickname: '',
    displayName: item.title || `JM${item.albumId}`,
    authors: initialAuthors,
    tags: initialTags,
    works: item.works || [],
    actors: item.actors || [],
    description: item.description || '',
    publishedAt: item.publishedAt || '',
    updatedAtSource: item.updatedAtSource || '',
    coverPath: null,
    coverUrl: item.coverUrl || `/media/source-thumbnail/${item.albumId}`,
    directCoverUrl: item.directCoverUrl || `https://cdn-msp.jmapiproxy1.cc/media/albums/${item.albumId}_3x4.jpg`,
    pageCount: Number(item.pageCount || 0),
    progressPage: 0,
    rootPath: null,
    sourceStatus: 'remote-online',
    collections: [],
    remoteOnline: true,
    inShelf: Boolean(item.inShelf),
    cached: Boolean(item.cached),
    saved: Boolean(item.saved),
    fullyAvailable: Boolean(item.fullyAvailable),
    episodeManifest: item.episodeManifest || [],
    episodeCount: Number(item.episodeCount || item.episodeManifest?.length || 0),
    firstPhotoId: String(item.firstPhotoId || ''),
    latestSourceId: String(item.latestSourceId || item.episodeManifest?.at?.(-1)?.sourceId || ''),
    isSourceSeries: Boolean(item.isSourceSeries || (item.episodeManifest?.length > 1)),
    recommendationReason: item.recommendationReason || '',
    recommendationScore: Number(item.recommendationScore || 0),
    metadataLoaded: Boolean(item.metadataLoaded),
    metadataFailed: !item.metadataLoaded && Boolean(previous?.metadataFailed),
    metadataFailedAt: previous?.metadataFailedAt || 0,
    metadataRetries: previous?.metadataRetries || 0,
    detailLoaded: Boolean(item.metadataLoaded || (initialAuthors.length && initialTags.length)),
    updatedAt: item.updatedAtSource || item.publishedAt || '',
  };
}

async function loadJmFavorites({ refresh = false, internal = false, page = 1 } = {}) {
  if (!state.provider?.authenticated) {
    state.jmFavoritesRequestId += 1;
    state.jmFavorites = null;
    $('#jm-favorites-count').textContent = '—';
    if (state.activeCollection === 'jm-favorites') {
      state.comics = [];
      renderLibrary();
    }
    return null;
  }
  const requestId = ++state.jmFavoritesRequestId;
  const params = new URLSearchParams({folder:favoritesUI.folder()});
  const search = $('#search-input').value.trim();
  if (!search) params.set('page', String(page));
  if (search) params.set('search', search);
  if (refresh) params.set('refresh', 'true');
  const moreButton = $('#jm-favorites-more');
  setBusy(moreButton, true, '加载中…');
  let favorites;
  try {
    favorites = await api(`/api/provider/favorites?${params}`);
  } finally {
    setBusy(moreButton, false);
  }
  if (requestId === state.jmFavoritesRequestId) {
    if ((page > 1 || state.jmFavorites?.page > 1) && !refresh && state.jmFavorites?.folder === favorites.folder && state.jmFavorites?.username === favorites.username && state.jmFavorites?.searchQuery === search) {
      const previous = state.jmFavorites;
      if (page === 1) Object.assign(favorites,{page:previous.page,hasMore:previous.hasMore});
      for (const [key, id] of [['items', 'albumId'], ['remoteItems', 'albumId'], ['localComics', 'id']]) {
        favorites[key] = [...new Map([...(previous[key] || []), ...(favorites[key] || [])].map((item) => [item[id], item])).values()];
      }
    }
    favorites.searchQuery = search;
    const localComics = await api('/api/provider/favorites/state', {
      method: 'POST', body: { albumIds: (favorites.items || []).map((item) => item.albumId) },
    });
    if (requestId !== state.jmFavoritesRequestId) return favorites;
    const localSources = new Set(localComics.flatMap((comic) => [String(comic.sourceId || ''), String(comic.seriesId || '')]));
    const localTitles = new Map();
    localComics.forEach((comic) => {
      new Set([String(comic.sourceId || ''), String(comic.seriesId || '')]).forEach((sourceId) => {
        if (!sourceId) return;
        if (!localTitles.has(sourceId)) localTitles.set(sourceId, []);
        localTitles.get(sourceId).push(comic.displayName || '');
      });
    });
    const query = search.toLocaleLowerCase();
    const visibleItems = (favorites.items || []).filter((item) => !query || [item.albumId, item.title, ...(item.authors || []), ...(item.tags || []),
      ...(localTitles.get(String(item.albumId)) || [])].join(' ').toLocaleLowerCase().includes(query));
    const visibleIds = new Set(visibleItems.map((item) => String(item.albumId)));
    favorites.localComics = localComics.filter((comic) => visibleIds.has(String(comic.sourceId)) || visibleIds.has(String(comic.seriesId)));
    favorites.remoteItems = visibleItems.filter((item) => !localSources.has(String(item.albumId)));
    state.jmFavorites = favorites;
    favoritesUI.absorb(favorites);
    if (refresh && !internal) favoritesUI.refresh();
    if (state.activeCollection === 'jm-favorites') {
      state.comics = [
        ...(favorites.localComics || []),
        ...(favorites.remoteItems || []).map(remoteFavoriteComic),
      ];
      renderLibrary();
    }
  }
  return favorites;
}

async function loadLibrary() {
  if (state.activeCollection === 'jm-online') return;
  if (state.activeCollection === 'jm-favorites') {
    await loadJmFavorites();
    return;
  }
  const params = new URLSearchParams();
  const search = $('#search-input').value.trim();
  if (search) params.set('search', search);
  if (state.activeCollection) params.set('collection', state.activeCollection);
  const collection = state.activeCollection;
  const comics = await api(`/api/comics?${params}`);
  if (collection !== state.activeCollection || search !== $('#search-input').value.trim()) return;
  state.comics = comics;
  renderLibrary();
}

function onlineTagButtons(tags, limit = 3) {
  return (tags || []).slice(0, limit).map((tag) =>
    `<button type="button" data-action="online-search-tag" data-online-query="${escapeHtml(tag)}" title="搜索标签 ${escapeHtml(tag)}">${escapeHtml(tag)}</button>`
  ).join('');
}

function onlineCardTemplate(comic, index = 0) {
  const author = comic.authors.join(' · ') || '未知作者';
  const dateLabel = comic.isSourceSeries
    ? (comic.updatedAtSource || comic.publishedAt || '日期读取中…')
    : (comic.publishedAt || comic.updatedAtSource || '日期读取中…');
  const tags = onlineTagButtons(comic.tags);
  const adding = state.online.pendingActions.has(`add:${comic.sourceId}`);
  const downloading = state.online.pendingActions.has(`download:${comic.sourceId}`);
  const shelfAction = comic.inShelf
    ? `<button type="button" class="online-card-button is-saved" disabled>${icon('tick')}已在书架</button>`
    : `<button type="button" class="online-card-button" data-action="online-add" data-online-id="${comic.sourceId}"${adding ? ' disabled aria-busy="true"' : ''}>${icon('plus')}${adding ? '加入中…' : '加入书架'}</button>`;
  const coverFallback = comic.directCoverUrl && comic.coverUrl !== comic.directCoverUrl
    ? ` data-cover-fallback="${escapeHtml(comic.directCoverUrl)}"`
    : '';
  const sourceMark = comic.isSourceSeries && (comic.episodeCount || comic.episodeManifest?.length) > 1
    ? `系列 · ${comic.episodeCount || comic.episodeManifest.length} 话`
    : `JM${comic.sourceId}`;
  const storageMark = comic.saved
    ? `<span class="online-cache-mark is-saved">${icon('save')}已保存</span>`
    : (comic.cached
      ? `<span class="online-cache-mark">${icon('file')}已缓存</span>`
      : (comic.inShelf ? `<span class="online-cache-mark is-shelf">${icon('tick')}已入架</span>` : ''));
  return `<article class="library-card online-card" data-online-id="${comic.sourceId}" data-action="online-detail" style="--reveal-index:${index}" title="查看 JM${comic.sourceId} 详情">
    <h3 class="card-title"><button type="button" class="online-detail-button" data-action="online-detail" data-online-id="${comic.sourceId}" title="${escapeHtml(comic.displayName)}">${escapeHtml(comic.displayName)}</button></h3>
    <div data-jm-mark="${comic.sourceId}" class="card-cover online-card-cover ${favoritesUI.marked(comic.sourceId) ? 'jm-marked' : ''}">
      <div class="card-fallback"></div>
      <img data-cover-src="${escapeHtml(comic.coverUrl)}"${coverFallback} alt="" decoding="async">
      <button type="button" class="online-cover-retry hidden" data-action="retry-online-cover" aria-label="重新加载封面" title="重新加载封面">${icon('refresh')}</button>
      <span class="online-comic-mark">${sourceMark}</span>
      ${storageMark}
      <div class="online-card-actions">
        ${shelfAction}
        <button type="button" class="online-card-button" data-action="online-download" data-online-id="${comic.sourceId}"${downloading ? ' disabled aria-busy="true"' : ''}>${icon('download')}${downloading ? '提交中…' : '下载'}</button>
      </div>
    </div>
    <div class="card-meta"><span>${escapeHtml(author)}</span><span class="online-date">${escapeHtml(dateLabel)}</span></div>
    <div class="online-card-tags ${tags || comic.metadataLoaded || comic.metadataFailed ? '' : 'is-loading'}" data-online-tags="${comic.sourceId}">${tags || `<span>${comic.metadataLoaded ? '暂无标签' : comic.metadataFailed ? '标签暂不可用' : '标签读取中…'}</span>`}</div>
  </article>`;
}

const boundOnlineCovers = new WeakSet();
const coverTimeouts = new WeakMap();
const observedOnlineCovers = new Set();
const onlineCoverObserver = new IntersectionObserver((entries, observer) => {
  let priorityBudget = 4;
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    observer.unobserve(entry.target);
    observedOnlineCovers.delete(entry.target);
    const bounds = entry.boundingClientRect;
    const viewport = $('#online-section').getBoundingClientRect();
    const visible = bounds.top < viewport.bottom && bounds.bottom > viewport.top
      && bounds.right > viewport.left && bounds.left < viewport.right;
    entry.target.fetchPriority = visible && priorityBudget-- > 0 ? 'high' : 'low';
    startOnlineCover(entry.target);
  }
}, { rootMargin: '120px 0px' });

function startOnlineCover(image, source = image.dataset.coverSrc) {
  image.parentElement.querySelector('.online-cover-retry').classList.add('hidden');
  image.dataset.coverAttempt = source;
  image.parentElement.classList.add('is-cover-loading');
  clearTimeout(coverTimeouts.get(image));
  image.src = source;
  coverTimeouts.set(image, setTimeout(() => {
    if (image.isConnected && image.dataset.coverAttempt === source && !image.classList.contains('loaded')) {
      failOnlineCover(image);
    }
  }, 8000));
}

function failOnlineCover(image) {
  clearTimeout(coverTimeouts.get(image));
  const fallback = image.dataset.coverFallback;
  if (fallback && image.dataset.coverAttempt !== fallback) {
    startOnlineCover(image, fallback);
    return;
  }
  image.classList.remove('loaded');
  image.parentElement.classList.remove('is-cover-loading');
  image.removeAttribute('src');
  image.parentElement.querySelector('.online-cover-retry').classList.remove('hidden');
}

function bindOnlineImages(root) {
  for (const image of observedOnlineCovers) {
    if (image.isConnected) continue;
    onlineCoverObserver.unobserve(image);
    observedOnlineCovers.delete(image);
  }
  $$('img[data-cover-src]', root).forEach((image) => {
    if (boundOnlineCovers.has(image)) return;
    boundOnlineCovers.add(image);
    image.addEventListener('load', () => {
      clearTimeout(coverTimeouts.get(image));
      image.classList.add('loaded');
      image.parentElement.classList.remove('is-cover-loading');
    });
    image.addEventListener('error', () => {
      if (image.hasAttribute('src')) failOnlineCover(image);
    });
    observedOnlineCovers.add(image);
    onlineCoverObserver.observe(image);
  });
  syncOnlineDownloadButtons(root);
}

function onlineItems() {
  return [...new Set([
    ...state.online.results,
    ...(state.picks || []),
    ...state.online.recommendations,
    ...state.online.homeSections.flatMap((section) => section.items || []),
    ...Object.entries(state.online.resultsByView).flatMap(([view, saved]) => view === state.online.view ? [] : saved.results),
  ])];
}

function formatSnapshotTime(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function recommendationTagKey(value) {
  return String(value || '').trim().toLocaleLowerCase();
}

function uniqueRecommendationTags(values) {
  const unique = new Map();
  for (const value of values || []) {
    const label = String(value || '').trim();
    const key = recommendationTagKey(label);
    if (key && !unique.has(key)) unique.set(key, label);
  }
  return [...unique.values()];
}

function recommendationTagUniverse() {
  return uniqueRecommendationTags([
    ...(state.online.recommendationProfile?.topTags || []).map((item) => item.name),
    ...state.comics.flatMap((comic) => comic.tags || []),
    ...onlineItems().flatMap((comic) => comic.tags || []),
  ]).sort((left, right) => left.localeCompare(right, 'zh-CN', { sensitivity: 'base' }));
}

async function persistExcludedRecommendationTags() {
  try {
    uiStorage.setItem(ONLINE_RECOMMEND_EXCLUDED_TAGS_KEY, JSON.stringify(state.online.excludedRecommendationTags));
  } catch (_) {}
  await api('/api/online/preferences', {
    method: 'PATCH',
    body: { excludedRecommendationTags: state.online.excludedRecommendationTags },
  });
}

function renderRecommendationTagFilter() {
  const tags = state.online.excludedRecommendationTags;
  const selectedKeys = new Set(tags.map(recommendationTagKey));
  const count = $('#online-exclude-tags-count');
  count.textContent = String(tags.length);
  count.classList.toggle('hidden', tags.length === 0);
  $('#online-exclude-tags-toggle').classList.toggle('is-active', tags.length > 0);
  $('#online-clear-excluded-tags').classList.toggle('hidden', tags.length === 0);
  $('#online-excluded-tag-list').innerHTML = tags.length
    ? tags.map((tag) => `<button type="button" data-remove-excluded-tag="${escapeHtml(tag)}" title="取消排除 ${escapeHtml(tag)}"><span>${escapeHtml(tag)}</span><b aria-hidden="true">×</b></button>`).join('')
    : '<small>尚未排除标签</small>';

  const query = $('#online-exclude-tag-query').value.trim();
  const queryKey = recommendationTagKey(query);
  const known = recommendationTagUniverse().filter((tag) => (
    !selectedKeys.has(recommendationTagKey(tag))
    && (!queryKey || recommendationTagKey(tag).includes(queryKey))
  )).slice(0, 16);
  const exactKnown = known.some((tag) => recommendationTagKey(tag) === queryKey);
  const direct = query && !selectedKeys.has(queryKey) && !exactKnown ? [query] : [];
  const suggestions = uniqueRecommendationTags([...direct, ...known]);
  $('#online-exclude-tag-results').innerHTML = suggestions.length
    ? suggestions.map((tag, index) => `<button type="button" data-add-excluded-tag="${escapeHtml(tag)}"${index === 0 ? ' data-first-excluded-result="true"' : ''}><span>${escapeHtml(tag)}</span><small>排除</small></button>`).join('')
    : `<small>${query ? '没有其他匹配标签' : '暂无可选标签，可输入名称后按回车添加'}</small>`;
}

async function setExcludedRecommendationTags(tags) {
  state.online.excludedRecommendationTags = uniqueRecommendationTags(tags);
  state.online.recommendationBatch = 0;
  state.online.recommendationFilterRevision += 1;
  renderRecommendationTagFilter();
  try { await persistExcludedRecommendationTags(); }
  catch (error) { toast(`偏好保存失败：${error.message}`, 'error'); }
  loadOnlineRecommendations({ poll: true }).catch((error) => toast(error.message, 'error'));
}

function addExcludedRecommendationTag(tag) {
  const label = String(tag || '').trim();
  if (!label) return;
  const key = recommendationTagKey(label);
  if (state.online.excludedRecommendationTags.some((item) => recommendationTagKey(item) === key)) return;
  setExcludedRecommendationTags([...state.online.excludedRecommendationTags, label]);
  $('#online-exclude-tag-query').value = '';
  renderRecommendationTagFilter();
}

function removeExcludedRecommendationTag(tag) {
  const key = recommendationTagKey(tag);
  setExcludedRecommendationTags(state.online.excludedRecommendationTags.filter((item) => recommendationTagKey(item) !== key));
}

function needsOnlineMetadata(comic) {
  if (comic?.metadataFailed && Date.now() - (comic.metadataFailedAt || 0) >= 120_000) {
    comic.metadataFailed = false;
    comic.metadataRetries = 0;
  }
  return Boolean(comic?.sourceId && !comic.metadataLoaded && !comic.metadataFailed);
}

async function hydrateOnlineMetadataBatch(albumIds, priority) {
  const revision = state.online.metadataRevision;
  const requestToken = `${onlineRequestPrefix}-metadata-${albumIds[0]}-${Date.now()}`;
  const controller = new AbortController();
  state.online.metadataControllers.set(requestToken, controller);
  const missing = new Set(albumIds);
  try {
    const response = await api('/api/online/metadata', {
      method: 'POST',
      body: { albumIds, priority, requestToken }, signal: controller.signal,
    });
    if (revision !== state.online.metadataRevision) return;
    for (const metadata of response.items || []) {
      const resolvedSourceId = String(metadata.albumId || '');
      if (!(metadata.metadataFresh ?? metadata.detailsComplete) || !missing.delete(resolvedSourceId)) continue;
      for (const comic of onlineItems()) {
        if (String(comic.sourceId) !== resolvedSourceId) continue;
        comic.publishedAt = metadata.publishedAt || comic.publishedAt || '';
        comic.updatedAtSource = metadata.updatedAtSource || comic.updatedAtSource || '';
        comic.updatedAt = comic.updatedAtSource || comic.publishedAt || comic.updatedAt;
        comic.pageCount = Number(metadata.pageCount || comic.pageCount || 0);
        if (metadata.authors?.length) comic.authors = metadata.authors;
        if (metadata.tags?.length) comic.tags = metadata.tags;
        if (metadata.works?.length) comic.works = metadata.works;
        if (metadata.actors?.length) comic.actors = metadata.actors;
        if (metadata.description) comic.description = metadata.description;
        comic.episodeManifest = metadata.episodeManifest || comic.episodeManifest || [];
        comic.episodeCount = comic.episodeManifest.length;
        comic.firstPhotoId = String(metadata.firstPhotoId || comic.episodeManifest[0]?.sourceId || comic.firstPhotoId || '');
        comic.latestSourceId = String(comic.episodeManifest.at(-1)?.sourceId || comic.latestSourceId || '');
        comic.isSourceSeries = comic.episodeManifest.length > 1;
        comic.metadataLoaded = Boolean(metadata.metadataFresh ?? metadata.detailsComplete);
        comic.metadataFailed = !comic.metadataLoaded;
        if (comic.metadataLoaded) comic.metadataRetries = 0;
        comic.detailLoaded = comic.metadataLoaded;
      }
      const isSourceSeries = (metadata.episodeManifest || []).length > 1;
      const dateLabel = isSourceSeries
        ? (metadata.updatedAtSource || metadata.publishedAt || '日期暂不可用')
        : (metadata.publishedAt || metadata.updatedAtSource || '日期暂不可用');
      $$(`[data-online-id="${resolvedSourceId}"] .online-date`).forEach((node) => { node.textContent = dateLabel; });
      $$(`[data-online-id="${resolvedSourceId}"] .online-comic-mark`).forEach((node) => {
        node.textContent = isSourceSeries ? `系列 · ${metadata.episodeManifest.length} 话` : `JM${resolvedSourceId}`;
      });
      const tagButtons = onlineTagButtons(metadata.tags || []);
      $$(`[data-online-tags="${resolvedSourceId}"]`).forEach((node) => {
        node.innerHTML = tagButtons || '<span>暂无标签</span>';
        node.classList.remove('is-loading');
      });
      if (state.activeComic?.remoteOnline && String(state.activeComic.sourceId) === resolvedSourceId) {
        if (visibleComic(state.activeComic)) {
          renderRating(state.activeComic);
          renderDetailMetadata(state.activeComic);
          configureOnlineDetailActions(state.activeComic);
        } else closeDetail();
      }
    }
    if (state.settings.sanityMode) {
      renderOnlineResults();
      renderOnlineHome();
      renderOnlineRecommendations();
      if (state.homeOpen) renderFeature();
    } else if (state.online.excludedRecommendationTags.length) renderOnlineRecommendations();
  } catch (error) {
    if (error.name === 'AbortError' || revision !== state.online.metadataRevision) return;
  } finally {
    state.online.metadataControllers.delete(requestToken);
  }
  for (const sourceId of missing) {
    for (const comic of onlineItems()) {
      if (String(comic.sourceId) === sourceId) {
        comic.metadataFailed = true;
        comic.metadataFailedAt = Date.now();
        comic.metadataRetries = (comic.metadataRetries || 0) + 1;
      }
    }
    $$(`[data-online-id="${sourceId}"] .online-date`).forEach((node) => { node.textContent = '日期暂不可用'; });
    $$(`[data-online-tags="${sourceId}"]`).forEach((node) => {
      node.innerHTML = '<span>标签暂不可用</span>';
      node.classList.remove('is-loading');
    });
    const retry = onlineItems().find((comic) => String(comic.sourceId) === sourceId);
    if (retry && retry.metadataRetries <= 2) setTimeout(() => {
      if (revision !== state.online.metadataRevision || state.activeCollection !== 'jm-online') return;
      onlineItems().filter((comic) => String(comic.sourceId) === sourceId).forEach((comic) => { comic.metadataFailed = false; });
      queueOnlineMetadata(sourceId, priority);
    }, retry.metadataRetries * 30_000);
  }
}

function pumpOnlineMetadataQueue() {
  const online = state.online;
  while (online.metadataActive < 4 && online.metadataQueue.length) {
    const {sourceId, priority} = online.metadataQueue[0];
    if (!priority && online.metadataActive >= 2) break;
    online.metadataQueue.shift();
    online.metadataQueued.delete(sourceId);
    if (!onlineItems().some(c => String(c.sourceId) === sourceId && needsOnlineMetadata(c))) continue;
    const revision = online.metadataRevision;
    online.metadataLoading.add(sourceId);
    online.metadataActive++;
    hydrateOnlineMetadataBatch([sourceId], priority).finally(() => {
      if (revision !== online.metadataRevision) return;
      online.metadataLoading.delete(sourceId);
      online.metadataActive--;
      pumpOnlineMetadataQueue();
    });
  }
}

function queueOnlineMetadata(sourceId, priority = false) {
  const id = String(sourceId || '');
  if (!id || state.online.metadataLoading.has(id)) return;
  if (state.online.metadataQueued.has(id)) {
    if (!priority) return;
    const index = state.online.metadataQueue.findIndex(task => task.sourceId === id);
    if (index < 0 || state.online.metadataQueue[index].priority) return;
    state.online.metadataQueue.splice(index,1);
  }
  state.online.metadataQueued.add(id);
  const task = { sourceId: id, priority: Boolean(priority) };
  if (priority) {
    const insertAt = state.online.metadataQueue.findIndex((item) => !item.priority);
    state.online.metadataQueue.splice(insertAt < 0 ? state.online.metadataQueue.length : insertAt, 0, task);
  } else {
    state.online.metadataQueue.push(task);
  }
  queueMicrotask(pumpOnlineMetadataQueue);
}

function onlineMetadataObserver() {
  if (!state.online.metadataObserver && 'IntersectionObserver' in window) {
    state.online.metadataObserver = new IntersectionObserver((entries, observer) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        observer.unobserve(entry.target);
        queueOnlineMetadata(entry.target.dataset.onlineId, true);
      });
    }, { rootMargin: '900px 0px' });
  }
  return state.online.metadataObserver;
}

function hydrateOnlineMetadata(items, { eagerCount = 10 } = {}) {
  const sourceIds = [...new Set((items || []).filter(needsOnlineMetadata).map((comic) => String(comic.sourceId)))];
  sourceIds.slice(0, eagerCount).forEach((sourceId) => queueOnlineMetadata(sourceId, true));
  const observer = onlineMetadataObserver();
  sourceIds.slice(eagerCount).forEach((sourceId) => {
    const cards = $$(`.online-card[data-online-id="${sourceId}"]`);
    if (observer && cards.length) cards.forEach((card) => observer.observe(card));
    else queueOnlineMetadata(sourceId, false);
  });
}

function renderOnlineRecommendations() {
  const items = state.online.recommendations;
  const excluded = new Set(state.online.excludedRecommendationTags.map(recommendationTagKey));
  const visibleItems = items.filter(visibleComic).filter((comic) => !excluded.size || (comic.metadataLoaded
    && !(comic.tags || []).some((tag) => excluded.has(recommendationTagKey(tag)))));
  const profile = state.online.recommendationProfile;
  const markup = visibleItems.map((comic, index) => onlineCardTemplate(comic, index)).join('');
  if (state.online.recommendationMarkup !== markup) {
    $('#online-recommend-grid').innerHTML = markup;
    state.online.recommendationMarkup = markup;
  }
  const updatedLabel = formatSnapshotTime(state.online.recommendationUpdatedAt);
  $('#online-recommendation-seed').textContent = profile
    ? `${updatedLabel ? `${updatedLabel} · ` : ''}${state.online.recommendationBatch + 1}/${state.online.recommendationBatchCount}`
    : (state.online.recommendationLoading ? '正在加载…' : '');
  const profileSignals = [
    ...(profile?.topTags || []).slice(0, 10).map((item) => ({ ...item, mode: 'tag', kind: '标签' })),
  ];
  $('#online-taste-profile').classList.toggle('hidden', !profileSignals.length);
  $('#online-profile-tags').innerHTML = profileSignals.map((item) =>
    `<button type="button" data-profile-tag="${escapeHtml(item.name)}" data-profile-mode="${item.mode}" title="搜索 ${escapeHtml(item.name)}">#${escapeHtml(item.name)}</button>`
  ).join('');
  const status = $('#online-recommend-status');
  status.classList.toggle('hidden', visibleItems.length > 0);
  status.textContent = state.online.recommendationLoading
    ? '正在加载推荐…'
    : (profile
      ? (state.online.excludedRecommendationTags.length ? '没有符合当前标签过滤的推荐' : '暂时没有更多推荐')
      : '暂无推荐');
  $('#online-refresh-recommendations').disabled = state.online.recommendationLoading;
  $('#online-rebuild-recommendations').disabled = state.online.recommendationLoading;
  $('#online-recommendation-sort').disabled = state.online.recommendationLoading;
  bindOnlineImages($('#online-recommend-grid'));
  renderRecommendationTagFilter();
  hydrateOnlineMetadata(items);
  renderOnlineSearchAssists();
}

function replayAnimation(element, className) {
  if (!element || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  element.classList.remove(className);
  void element.offsetWidth;
  element.classList.add(className);
}

function setOnlineView(view, { focus = false, animate = true } = {}) {
  const selected = ['search', 'categories'].includes(view) ? view : 'home';
  const previous = state.online.view;
  const section = $('#online-section');
  const changed = selected !== previous;
  if (changed) {
    if (previous === 'search') {
      state.online.query = $('#search-input').value;
      $('#search-input').value = '';
    } else if (selected === 'search' && !$('#search-input').value) {
      $('#search-input').value = state.online.query;
    }
    state.online.scrollByView[previous] = section.scrollTop;
    state.online.resultsByView[previous] = {
      results: state.online.results, response: state.online.response,
      browseCategory: state.online.browseCategory, hasSearched: state.online.hasSearched,
    };
    Object.assign(state.online, state.online.resultsByView[selected] || {
      results: [], response: null, browseCategory: null, hasSearched: false,
    });
  }
  state.online.view = selected;
  renderSearchControls();
  $$('[data-online-view]').forEach((button) => {
    if (button.dataset.onlineView === selected) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  const visiblePanels = [];
  $$('[data-online-panel]').forEach((panel) => {
    const visible = panel.dataset.onlinePanel.split(/\s+/).includes(selected);
    panel.classList.toggle('hidden', !visible);
    panel.classList.remove('is-online-panel-entering');
    if (visible) visiblePanels.push(panel);
  });
  if (animate && state.activeCollection === 'jm-online') {
    requestAnimationFrame(() => visiblePanels.forEach((panel) => panel.classList.add('is-online-panel-entering')));
  }
  if (changed) {
    $('#online-status').classList.add('hidden');
    renderOnlineResults();
    section.scrollTop = state.online.scrollByView[selected] || 0;
  }
  if (selected === 'search') {
    renderOnlineSearchAssists();
    if (focus) requestAnimationFrame(() => $('#search-input').focus({ preventScroll: true }));
  }
  renderQuickAction();
}

function navigateOnlineView(view, options) {
  if (view !== state.online.view) {
    state.online.requestId = (state.online.requestId || 0) + 1;
    cancelOnlineQueries();
    clearTimeout(state.searchTimer);
    state.online.loading = false;
    setBusy($('#online-submit'), false);
    $('#online-grid').classList.remove('is-loading');
  }
  setOnlineView(view, options);
  if (view === 'home') {
    renderOnlineHome();
    renderOnlineRecommendations();
  }
}

function renderOnlineSearchAssists() {
  const profile = state.online.recommendationProfile;
  const suggestions = [
    ...(profile?.topTags || []).slice(0, 10).map((item) => ({ ...item, mode: 'tag', kind: '标签' })),
    ...(profile?.topAuthors || []).slice(0, 6).map((item) => ({ ...item, mode: 'author', kind: '作者' })),
  ];
  $('#online-search-suggestions').innerHTML = suggestions.length
    ? suggestions.map((item) => `<button type="button" data-online-suggestion="${escapeHtml(item.name)}" data-online-suggestion-mode="${item.mode}" title="搜索 ${escapeHtml(item.name)}">${item.mode === 'author' ? '@' : '#'}${escapeHtml(item.name)}</button>`).join('')
    : '';
  $('#online-suggestion-group').classList.toggle('hidden', !suggestions.length);
  $('#online-recent-searches').innerHTML = state.online.recentSearches.length
    ? state.online.recentSearches.map((item) => `<button type="button" data-online-recent="${escapeHtml(item.query)}" data-online-recent-mode="${escapeHtml(item.mode)}">${escapeHtml(item.query)}</button>`).join('')
    : '';
  $('#online-recent-search-group').classList.toggle('hidden', !state.online.recentSearches.length);
  $('#online-clear-history').classList.toggle('hidden', !state.online.recentSearches.length);
}

function rememberOnlineSearch(query, mode) {
  const clean = String(query || '').trim();
  if (!clean) return;
  state.online.recentSearches = [
    { query: clean, mode: String(mode || 'site') },
    ...state.online.recentSearches.filter((item) => item.query.toLocaleLowerCase() !== clean.toLocaleLowerCase()),
  ].slice(0, 8);
  try { uiStorage.setItem(ONLINE_SEARCH_HISTORY_KEY, JSON.stringify(state.online.recentSearches)); } catch (_) {}
  renderOnlineSearchAssists();
}

const searchTrail = [];
const searchFilters = ['mode','sort','time','category','date-from','date-to','category-time','category-sort'];
let submittedQuery = '', restoringSearch = false;

function renderSearchControls() {
  $('#search-back').classList.toggle('hidden', !searchTrail.length && !$('#search-input').value);
}

function rememberSearchScreen() {
  const o = state.online, online = state.activeCollection === 'jm-online';
  const series = !$('#series-dialog').classList.contains('hidden');
  searchTrail.push({
    collection: state.homeOpen ? 'home' : state.activeCollection,
    text: online ? (o.view === 'search' ? submittedQuery : '') : $('#search-input').value,
    scroll: $(online ? '#online-section' : '#library-section').scrollTop,
    detail: $('#detail-drawer').classList.contains('open') ? state.activeComic?.id : null,
    series: series && !online ? state.activeSeries?.id : null,
    onlineSeries: series && online ? state.activeComic : null,
    chapterScroll: $('#series-chapter-scroll').scrollTop,
    view:o.view, results:o.results, response:o.response, hasSearched:o.hasSearched, browseCategory:o.browseCategory,
    filters:searchFilters.map(key => $('#online-'+key).value)
  });
  if (searchTrail.length > 24) searchTrail.shift();
  renderSearchControls();
}

async function backFromSearch() {
  if (restoringSearch) return;
  clearTimeout(state.searchTimer);
  const prev = searchTrail.pop(), input = $('#search-input');
  restoringSearch = true;
  try {
    if (!prev) {
      input.value = '';
      input.dispatchEvent(new Event('input'));
      return;
    }
    state.online.requestId++;
    cancelOnlineQueries();
    state.online.loading = false;
    $('#online-grid').classList.remove('is-loading');
    $('#online-status').classList.add('hidden');
    setBusy($('#online-submit'), false);
    const online = prev.collection === 'jm-online';
    if (!online) {
      state.librarySearch = input.value = prev.text;
      await selectCollection(prev.collection);
    } else {
      navigateOnlineView(prev.view);
      const {results,response,hasSearched,browseCategory} = prev;
      Object.assign(state.online,{results,response,hasSearched,browseCategory,query:prev.text});
      submittedQuery = input.value = prev.text;
      searchFilters.forEach((key,i)=>{ $('#online-'+key).value = prev.filters[i]; });
      $('#online-custom-dates').classList.toggle('hidden',$('#online-time').value !== 'custom');
      renderOnlineCategorySelection();
      renderOnlineResults();
    }
    $(online ? '#online-section' : '#library-section').scrollTop = prev.scroll;
    if (prev.detail) showDetail(prev.detail);
    if (prev.series) showSeries(prev.series);
    if (prev.onlineSeries) showOnlineSeries(prev.onlineSeries);
    if (prev.series || prev.onlineSeries) $('#series-chapter-scroll').scrollTop = prev.chapterScroll;
  } finally {
    restoringSearch = false;
    renderSearchControls();
  }
}

function startOnlineSearch(query, mode = 'site', remember = true) {
  clearTimeout(state.searchTimer);
  if (remember) rememberSearchScreen();
  submittedQuery = query;
  $('#search-input').value = query;
  $('#online-mode').value = [...$('#online-mode').options].some((option) => option.value === mode) ? mode : 'site';
  setOnlineView('search');
  searchOnline(1);
}

function renderOnlineResults() {
  const response = state.online.response;
  $('.online-results-block').classList.toggle('hidden', state.online.view === 'home' || !state.online.hasSearched);
  const items = state.online.results.filter(visibleComic);
  const markup = items.map((comic, index) => onlineCardTemplate(comic, index)).join('');
  if (state.online.resultsMarkup !== markup) {
    $('#online-grid').innerHTML = markup;
    state.online.resultsMarkup = markup;
  }
  bindOnlineImages($('#online-grid'));
  $('#online-empty').classList.toggle('hidden', !state.online.hasSearched || items.length > 0 || state.online.loading);
  if (!response) {
    $('#online-results-title').textContent = '搜索结果';
    $('#online-result-meta').textContent = '';
    $('#online-pagination').classList.add('hidden');
    return;
  }
  $('#online-results-title').textContent = response.resultKind === 'category'
    ? `${ONLINE_CATEGORY_LABELS[response.category] || '分类'}作品`
    : `“${response.query}” 的结果`;
  const pageCount = Math.max(1, Number(response.pageCount || 1));
  const page = Math.max(1, Number(response.page || 1));
  $('#online-result-meta').textContent = response.timeFilterMode === 'page-post-filter'
    ? `本页 ${Number(response.matchedOnPage || 0)} 项 · 第 ${page}/${pageCount} 页`
    : `${Number(response.total || 0).toLocaleString('zh-CN')} 项 · 第 ${page}/${pageCount} 页`;
  $('#online-page-label').textContent = `第 ${page} / ${pageCount} 页`;
  $('#online-prev').disabled = page <= 1;
  $('#online-next').disabled = page >= pageCount;
  $('#online-pagination').classList.toggle('hidden', pageCount <= 1);
  hydrateOnlineMetadata(state.online.results);
}

function renderOnlineCategorySelection() {
  $$('[data-online-category-browse]').forEach((button) => {
    const active = button.dataset.onlineCategoryBrowse === state.online.browseCategory;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  });
}

function renderOnlineHome() {
  const container = $('#online-home-sections');
  const sections = state.online.homeSections;
  const existing = new Map([...container.children].map((node) => [node.dataset.rankingKey, node]));
  sections.forEach((section, index) => {
    const key = String(section.key || index);
    const markup = `<div class="online-ranking-heading"><div><strong>${escapeHtml(section.title)}</strong><small>${escapeHtml(section.subtitle || '')}</small></div></div>
      <div class="online-grid online-ranking-grid">${(section.items || []).filter(visibleComic).map((comic, cardIndex) => onlineCardTemplate(comic, cardIndex)).join('')}</div>`;
    const node = existing.get(key) || document.createElement('section');
    node.dataset.rankingKey = key;
    node.className = 'online-ranking-section';
    if (node.rankingMarkup !== markup) {
      const scroll = node.querySelector('.online-ranking-grid')?.scrollLeft || 0;
      node.innerHTML = markup;
      node.rankingMarkup = markup;
      node.querySelector('.online-ranking-grid').scrollLeft = scroll;
    }
    if (container.children[index] !== node) container.insertBefore(node, container.children[index] || null);
    existing.delete(key);
  });
  existing.forEach((node) => node.remove());
  const status = $('#online-home-status');
  status.classList.toggle('hidden', sections.length > 0);
  status.textContent = state.online.homeLoading ? '正在加载榜单…' : (state.online.homeReason || '暂无榜单');
  const updated = formatSnapshotTime(state.online.homeUpdatedAt);
  $('#online-home-updated').textContent = updated ? `更新 ${updated}` : (state.online.homeLoading ? '正在加载…' : '');
  bindOnlineImages(container);
  const items = sections.flatMap((section) => section.items || []);
  hydrateOnlineMetadata(items);
}

async function loadOnlineHome({ poll = false } = {}) {
  if (!poll && state.online.homeSections?.length === 0) state.online.homeStarted = performance.now();
  if (state.online.homeLoaded && !poll && Date.now() - state.online.homeCheckedAt < 60_000) return;
  if (state.online.homeLoading) return;
  state.online.homeLoading = true;
  renderOnlineHome();
  try {
    const response = await api('/api/online/home');
    state.online.homeLoaded = true;
    state.online.homeCheckedAt = Date.now();
    state.online.homeUpdatedAt = response.updatedAt || '';
    state.online.homeReason = response.reason || '';
    const previousSections = state.online.homeSections || [];
    if (!previousSections.length && response.sections?.length && state.online.homeStarted !== undefined) {
      recordOnlineTiming('首页首个榜单', state.online.homeStarted);
    }
    state.online.homeSections = (response.sections || []).map((section, index) => {
      const signature = JSON.stringify(section);
      const previous = section.key ? previousSections.find((item) => item.key === section.key) : previousSections[index];
      if (previous?.signature === signature) return previous;
      return { ...section, signature, items: (section.items || []).map(remoteOnlineComic) };
    });
    clearTimeout(state.online.homePollTimer);
    if (response.refreshing && state.activeCollection === 'jm-online') {
      state.online.homePollTimer = setTimeout(() => loadOnlineHome({ poll: true }).catch(() => {}), 650);
    }
  } catch (error) {
    state.online.homeReason = `榜单读取失败：${error.message}`;
  } finally {
    state.online.homeLoading = false;
    renderOnlineHome();
  }
}

async function browseOnlineCategory(category, page = 1) {
  clearTimeout(state.searchTimer);
  const selected = Object.prototype.hasOwnProperty.call(ONLINE_CATEGORY_LABELS, category) ? category : 'all';
  const requestId = (state.online.requestId || 0) + 1;
  const request = beginOnlineQuery(requestId);
  state.online.requestId = requestId;
  setOnlineView('categories');
  state.online.browseCategory = selected;
  setBusy($('#online-submit'), false);
  state.online.loading = true;
  state.online.hasSearched = true;
  state.online.response = { resultKind: 'category', category: selected, page, pageCount: 1, total: 0 };
  state.online.results = [];
  renderOnlineCategorySelection();
  renderOnlineResults();
  $('#online-status').classList.remove('hidden');
  $('#online-status').textContent = `正在读取${ONLINE_CATEGORY_LABELS[selected]}分类…`;
  $('#online-grid').classList.add('is-loading');
  const selectedTime = $('#online-category-time').value;
  const params = new URLSearchParams({
    page: String(page),
    category: selected,
    sort: $('#online-category-sort').value,
    timeRange: ['all', 'today', 'week', 'month'].includes(selectedTime) ? selectedTime : 'all',
    requestToken: request.requestToken,
  });
  try {
    const response = await fetchOnlinePage('/api/online/categories', params, request);
    if (requestId !== state.online.requestId) return;
    prefetchNextOnlinePage('/api/online/categories', params, response);
    state.online.response = response;
    state.online.results = (response.items || []).map(remoteOnlineComic);
    markProviderReachability(true);
    $('#online-status').classList.add('hidden');

  } catch (error) {
    if (requestId !== state.online.requestId) return;
    state.online.results = [];
    loadProvider().catch(() => {});
    $('#online-status').textContent = `分类读取失败：${error.message}`;
  } finally {
    if (requestId === state.online.requestId) {
      state.online.loading = false;
      $('#online-grid').classList.remove('is-loading');
      renderOnlineResults();
      if (page > 1 && $('#online-status').classList.contains('hidden')) $('.online-results-block').scrollIntoView({ block: 'start' });
    }
  }
}

function openOnlineCategories() {
  setOnlineView('categories');
  if (state.online.browseCategory) {
    renderOnlineCategorySelection();
    renderOnlineResults();
    return;
  }
  browseOnlineCategory('all', 1);
}

function loadOnlinePage(page = 1) {
  if (state.online.browseCategory) return browseOnlineCategory(state.online.browseCategory, page);
  return searchOnline(page);
}

function rerunOnlineResults() {
  if (!state.online.hasSearched) return;
  return loadOnlinePage(1);
}

async function loadOnlineRecommendations({ refresh = false, poll = false, rebuild = false } = {}) {
  if (state.online.recommendationLoaded && !refresh && !poll) return;
  if (state.online.recommendationLoading) return;
  if (refresh) state.online.recommendationBatch += 1;
  state.online.recommendationLoading = true;
  const filterRevision = state.online.recommendationFilterRevision;
  $('#online-recommend-status').classList.remove('hidden');
  $('#online-recommend-status').textContent = '正在加载推荐…';
  setBusy($('#online-refresh-recommendations'), true, '加载中…');
  try {
    const params = new URLSearchParams({
      limit: '12',
      batch: String(state.online.recommendationBatch),
      sort: state.online.recommendationSort,
    });
    if (rebuild) params.set('refresh', 'true');
    state.online.excludedRecommendationTags.forEach((tag) => params.append('excludeTag', tag));
    const response = await api(`/api/online/recommendations?${params}`);
    state.online.recommendationLoaded = true;
    state.online.recommendationSeed = response.seed;
    state.online.recommendationProfile = response.profile;
    state.online.recommendationReason = response.reason || '';
    state.online.recommendationUpdatedAt = response.updatedAt || '';
    state.online.recommendationRefreshing = Boolean(response.refreshing);
    state.online.recommendationBatch = Number(response.batch ?? state.online.recommendationBatch);
    state.online.recommendationBatchCount = Math.max(1, Number(response.batchCount || 1));
    state.online.recommendationExcludedCount = Math.max(0, Number(response.excludedCount || 0));
    const signature = JSON.stringify(response.items || []);
    if (state.online.recommendationSignature !== signature) {
      state.online.recommendations = (response.items || []).map(remoteOnlineComic);
      state.online.recommendationSignature = signature;
    }
    clearTimeout(state.online.recommendationPollTimer);
    if (response.refreshing && state.activeCollection === 'jm-online') {
      state.online.recommendationPollTimer = setTimeout(() => loadOnlineRecommendations({ poll: true }).catch(() => {}), 2500);
    }
  } catch (error) {
    if (refresh) state.online.recommendationBatch = Math.max(0, state.online.recommendationBatch - 1);
    state.online.recommendationReason = `推荐读取失败：${error.message}`;
    if (state.activeCollection === 'jm-online') toast(`推荐读取失败：${error.message}`, 'error', 5200);
  } finally {
    state.online.recommendationLoading = false;
    setBusy($('#online-refresh-recommendations'), false);
    renderOnlineRecommendations();
    if (filterRevision !== state.online.recommendationFilterRevision) {
      loadOnlineRecommendations({ poll: true }).catch(() => {});
    }
  }
}

async function searchOnline(page = 1) {
  clearTimeout(state.searchTimer);
  const query = $('#search-input').value.trim();
  if (!query) {
    $('#search-input').focus();
    return toast('请输入在线搜索关键词', 'error');
  }
  const requestId = (state.online.requestId || 0) + 1;
  const request = beginOnlineQuery(requestId);
  setOnlineView('search');
  state.online.browseCategory = null;
  renderOnlineCategorySelection();
  state.online.requestId = requestId;
  state.online.loading = true;
  state.online.hasSearched = true;
  $('#online-status').classList.remove('hidden');
  $('.online-results-block').classList.remove('hidden');
  $('#online-status').textContent = '正在连接 JM 并检索…';
  $('#online-grid').classList.add('is-loading');
  setBusy($('#online-submit'), true, '搜索中…');
  const params = new URLSearchParams({
    q: query,
    page: String(page),
    mode: $('#online-mode').value,
    sort: $('#online-sort').value,
    timeRange: $('#online-time').value,
    category: $('#online-category').value,
    requestToken: request.requestToken,
  });
  if ($('#online-time').value === 'custom') {
    if ($('#online-date-from').value) params.set('dateFrom', $('#online-date-from').value);
    if ($('#online-date-to').value) params.set('dateTo', $('#online-date-to').value);
  }
  try {
    const response = await fetchOnlinePage('/api/online/search', params, request);
    if (requestId !== state.online.requestId) return;
    prefetchNextOnlinePage('/api/online/search', params, response);
    state.online.response = response;
    state.online.results = (response.items || []).map(remoteOnlineComic);
    markProviderReachability(true);
    rememberOnlineSearch(query, $('#online-mode').value);
    $('#online-status').classList.add('hidden');

  } catch (error) {
    if (requestId !== state.online.requestId) return;
    state.online.results = [];
    loadProvider().catch(() => {});
    $('#online-status').textContent = `搜索失败：${error.message}`;
  } finally {
    if (requestId === state.online.requestId) {
      state.online.loading = false;
      $('#online-grid').classList.remove('is-loading');
      setBusy($('#online-submit'), false);
      renderOnlineResults();
      if ($('#online-status').classList.contains('hidden')) $('.online-results-block').scrollIntoView({ block: 'start' });
    }
  }
}

function onlineComicById(sourceId) {
  return onlineItems()
    .find((comic) => String(comic.sourceId) === String(sourceId));
}

function updateOnlineShelfState(sourceId, patch = {}) {
  state.online.prefetchedPage = null;
  for (const comic of onlineItems()) {
    if (String(comic.sourceId) === String(sourceId)) Object.assign(comic, { inShelf: true, ...patch });
  }
  renderOnlineResults();
  renderOnlineRecommendations();
  renderOnlineHome();
}

async function loadCollections() {
  state.collections = await api('/api/collections');
  renderCollections();
}

function seriesStateSignature(seriesItems) {
  return JSON.stringify(seriesItems.map((series) => [
    series.id,
    series.kind,
    series.displayName,
    series.memberIds,
    series.updateAvailableCount,
    series.lastCheckedAt,
    series.updateError,
    series.members[0]?.coverPath,
    series.members[0]?.updatedAt,
  ]));
}

async function loadSeries({ onlyIfChanged = false } = {}) {
  const previousSignature = seriesStateSignature(state.series);
  const nextSeries = await api('/api/library-series');
  state.series = state.settings.sanityMode ? nextSeries.flatMap(series => {
    const members = series.members.filter(visibleComic);
    if (!members.length) return [];
    const memberIds = members.map(member => member.id);
    return [{ ...series, members, memberIds,
      displayName: series.customName || (members.length === series.members.length ? series.displayName : members[0].displayName),
      resumeComicId: memberIds.includes(series.resumeComicId) ? series.resumeComicId : null }];
  }) : nextSeries;
  if (!onlyIfChanged || seriesStateSignature(nextSeries) !== previousSignature) renderLibrary();
}

function renderProviderStatus() {
  favoritesUI.connect();
  if (!state.provider) return;
  const connected = state.provider.available && state.provider.reachable === true;
  const failed = !state.provider.available || state.provider.reachable === false;
  $('#provider-dot').classList.toggle('online', connected);
  $('#provider-name').textContent = state.provider.authenticated ? state.provider.username || 'JM 账号' : 'JM 登录';
  $('#provider-label').textContent = failed
    ? 'JM 连接失败'
    : (connected ? '已连接 JM' : 'JM 已就绪');
  $('#settings-status').textContent = !state.provider.available
    ? state.provider.reason
    : (state.provider.reachable === false
      ? `无法连接 JM${state.provider.connectionError ? ` · ${state.provider.connectionError}` : ''}`
      : `${connected ? '已连接 JM' : 'JM 组件已就绪'}${state.provider.version ? ` · jmcomic ${state.provider.version}` : ''}`);
  $('#settings-status').classList.toggle('error', failed);
  mainAccount.render();
}

function markProviderReachability(reachable, error = '') {
  if (!state.provider) return;
  state.provider.reachable = reachable;
  state.provider.connectionError = reachable ? '' : String(error || '连接失败');
  renderProviderStatus();
}

async function loadProvider({ probe = false } = {}) {
  state.provider = await api(`/api/provider/status${probe ? '?probe=true' : ''}`);
  renderProviderStatus();
}

async function loginProviderAccount() {
  const button = $('#account-login');
  const username = $('#account-username').value.trim();
  const password = $('#account-password').value;
  if (!username || !password) return toast('请输入 JM 账号和密码', 'error');
  setBusy(button, true, '登录中…');
  try {
    const account = await api('/api/provider/login', { method: 'POST', body: { username, password } });
    $('#account-password').value = '';
    state.provider = { ...(state.provider || {}), ...account };
    renderProviderStatus();
    toast(`已登录 JM 账号 ${username}`);
  } catch (error) { toast(`登录失败：${error.message}`, 'error', 6500); return; }
  finally { setBusy(button, false); }
  try {
    await loadJmFavorites({ refresh: true });
  } catch (error) { toast(`已登录，但 JM 收藏读取失败：${error.message}`, 'error', 6500); }
}

async function logoutProviderAccount() {
  try {
    await api('/api/provider/login', { method: 'DELETE' });
    state.jmFavoritesRequestId += 1;
    $('#account-username').value = '';
    $('#account-password').value = '';
    await loadProvider();
    state.jmFavorites = null;
    $('#jm-favorites-count').textContent = '—';
    if (state.activeCollection === 'jm-favorites') await loadLibrary();
    toast('已退出 JM 账号');
  } catch (error) { toast(error.message, 'error'); }
}

function renderDownloadQueue() {
  const anchor = $('#download-queue-anchor');
  const active = state.downloads.filter((task) => ['queued', 'running'].includes(task.status));
  const failed = state.downloads.filter((task) => task.status === 'failed');
  const items = [...active, ...failed];
  const returnFocus = !items.length && anchor.contains(document.activeElement);
  anchor.classList.toggle('hidden', !items.length);
  if (!items.length) {
    setQueueOpen(false);
    anchor.classList.remove('is-peeking');
    if (returnFocus) $('#quick-add-ball').focus();
  }
  anchor.classList.toggle('has-downloads', items.length > 0);
  anchor.classList.toggle('is-active', active.length > 0);
  $('#download-queue-summary').textContent = active.length ? `${active.length} 项进行中` : (failed.length ? '待处理' : '暂无任务');
  const badge = $('#download-queue-badge');
  badge.textContent = String(active.length);
  badge.classList.toggle('hidden', active.length === 0);
  const list = $('#download-queue-list');
  const existing = new Map($$('[data-download-task]', list).map((item) => [item.dataset.downloadTask, item]));
  const visibleIds = new Set(items.map((task) => task.id));
  existing.forEach((item, taskId) => {
    if (visibleIds.has(taskId)) return;
    if (items.length && item.contains(document.activeElement)) $('#queue-toggle').focus({ preventScroll: true });
    item.remove();
  });
  $('.download-queue-empty', list)?.remove();
  items.forEach((task, index) => {
    const statusIcon = task.status === 'failed' ? 'close' : task.status === 'queued' ? 'list' : 'download';
    const statusLabel = task.status === 'queued' && task.queuePosition ? `队列第 ${task.queuePosition} 项` : task.phase;
    let item = existing.get(task.id);
    if (!item) {
      item = document.createElement('article');
      item.dataset.downloadTask = task.id;
      item.className = 'download-queue-item';
      item.innerHTML = `<span class="download-task-icon"></span>
        <span class="download-task-body"><strong></strong><small></small><span class="download-progress"><i></i></span></span>
        <span class="download-task-tail"><b></b><button type="button" class="download-cancel download-retry hidden" data-action="cancel-download" aria-label="取消下载" title="取消下载">${icon('close')}</button><button type="button" class="download-retry hidden" data-action="retry-download" aria-label="重试下载" title="重试">${icon('refresh')}</button><button type="button" class="download-retry download-dismiss hidden" data-action="dismiss-download" aria-label="移除失败任务" title="移除任务">${icon('close')}</button></span>`;
    }
    item.style.setProperty('--reveal-index', index);
    item.className = `download-queue-item is-${task.status}`;
    const taskIcon = $('.download-task-icon', item);
    if (taskIcon.dataset.icon !== statusIcon) {
      taskIcon.dataset.icon = statusIcon;
      taskIcon.innerHTML = icon(statusIcon);
    }
    const title = $('strong', item);
    title.textContent = task.title;
    title.title = task.title;
    const detail = $('small', item);
    detail.textContent = task.error || statusLabel;
    detail.title = task.error || statusLabel;
    $('.download-progress i', item).style.width = `${Number(task.progress || 0)}%`;
    $('.download-task-tail b', item).textContent = `${Number(task.progress || 0)}%`;
    const cancel = $('.download-cancel', item);
    cancel.classList.toggle('hidden', task.status === 'failed');
    cancel.disabled = Boolean(task.cancelRequested);
    $$('.download-retry:not(.download-cancel)', item).forEach((button) => button.classList.toggle('hidden', task.status !== 'failed'));
    if (list.children[index] !== item) list.insertBefore(item, list.children[index] || null);
  });
  if (!items.length) {
    const empty = document.createElement('p');
    empty.className = 'download-queue-empty';
    empty.textContent = '选择下载后，任务进度会显示在这里';
    list.append(empty);
  }
}

function syncOnlineDownloadButtons(root = document) {
  const working = new Map(state.downloads.filter((task) =>
    ['queued', 'running'].includes(task.status)).map((task) => [String(task.sourceId), task]));
  $$('[data-action="online-download"]', root).forEach((button) => {
    const id = button.dataset.onlineId;
    if (state.online.pendingActions.has(`download:${id}`)) return;
    const task = working.get(id);
    const comic = onlineComicById(id);
    const saved = comic?.saved && comic.fullyAvailable;
    const label = task ? (task.status === 'queued' ? '已排队' : `${Number(task.progress || 0)}%`) : (saved ? '已保存' : '下载');
    if (button.dataset.downloadLabel !== label) {
      button.dataset.downloadLabel = label;
      button.innerHTML = `${icon(saved && !task ? 'tick' : 'download')}${label}`;
    }
    button.disabled = Boolean(task || saved);
  });
}

async function retryDownload(taskId, button = null) {
  if (button?.disabled) return;
  setBusy(button, true, '重试中…');
  try {
    const response = await api(`/api/downloads/${taskId}/retry`, { method: 'POST' });
    await dismissDownloads([taskId], { refresh: false });
    await loadDownloads({ notify: false });
    toast(response.created ? '已重新加入下载队列' : '该任务已经在队列中');
  } finally {
    setBusy(button, false);
  }
}

async function dismissDownloads(taskIds, { refresh = true } = {}) {
  await api('/api/downloads/dismiss', { method: 'POST', body: taskIds });
  if (refresh) await loadDownloads({ notify: false });
}

async function loadDownloads({ notify = true } = {}) {
  if (state.downloadPollBusy) return;
  state.downloadPollBusy = true;
  try {
    const previous = new Map(state.downloads.map((task) => [task.id, task.status]));
    const previousImported = new Map(state.downloads.map((task) => [task.id, Number(task.importedItems || 0)]));
    const snapshot = await api('/api/downloads');
    state.downloads = snapshot.items || [];
    if (JSON.stringify(state.downloads) !== state.downloadSnapshot) {
      state.downloadSnapshot = JSON.stringify(state.downloads);
      renderDownloadQueue();
      syncOnlineDownloadButtons();
    }
    const finished = state.downloads.filter((task) => task.status === 'completed');
    if (state.downloadStateReady) {
      const completed = finished.filter((task) => previous.get(task.id) !== 'completed');
      const newlyImported = state.downloads.some((task) => Number(task.importedItems || 0) > (previousImported.get(task.id) || 0));
      if (finished.length || newlyImported) {
        await Promise.all([loadLibrary(), loadCollections(), loadSeries()]);
      }
      completed.filter(task => !startupTask(task)).forEach((task) => toast('「' + task.title + '」下载完成并已加入书架'));
      if (notify) {
        const failed = state.downloads.filter((task) => task.status === 'failed' && previous.get(task.id) !== 'failed');
        if (failed.length) {
          const reason = String(failed[0].error || '未知错误').slice(0, 90);
          const count = failed.length > 1 ? failed.length + ' 项' : '';
          toast(count + '下载失败：' + reason, 'error', 6500);
        }
      }
    }
    if (finished.length) {
      await dismissDownloads(finished.map((task) => task.id), { refresh: false });
    }
    state.downloadStateReady = true;
  } catch (error) {
    if (notify) toast(`下载队列更新失败：${error.message}`, 'error');
  } finally {
    state.downloadPollBusy = false;
  }
}

function activeCacheTaskForComic(comic) {
  if (!comic?.sourceId) return null;
  return state.caches.find((task) => {
    if (!['queued', 'running'].includes(task.status)) return false;
    const selected = task.context?.selectedSourceIds || [];
    return String(task.sourceId) === String(comic.sourceId)
      || selected.some((sourceId) => String(sourceId) === String(comic.sourceId));
  }) || null;
}

async function loadCaches({ notify = true } = {}) {
  if (state.cachePollBusy) return;
  state.cachePollBusy = true;
  try {
    const previous = new Map(state.caches.map((task) => [task.id, task.status]));
    const snapshot = await api('/api/caches');
    state.caches = snapshot.items || [];
    if (notify && state.cacheStateReady) {
      const completed = state.caches.filter((task) => task.status === 'completed' && previous.get(task.id) !== 'completed');
      const failed = state.caches.filter((task) => task.status === 'failed' && previous.get(task.id) !== 'failed');
      if (completed.length) {
        await Promise.all([loadLibrary(), loadCollections(), loadSeries()]);
        completed.filter(task => !startupTask(task)).forEach((task) => toast(`「${task.title}」已缓存，可以直接阅读`));
      }
      if (failed.length) {
        const reason = String(failed[0].error || '未知错误').slice(0, 90);
        const count = failed.length > 1 ? failed.length + ' 项' : '';
        toast(count + '缓存失败：' + reason, 'error', 6500);
      }
    }
    state.cacheStateReady = true;
  } catch (error) {
    if (notify) toast(`缓存状态更新失败：${error.message}`, 'error');
  } finally {
    state.cachePollBusy = false;
  }
}

async function cacheComics(comics, { notify = true, priority = false, progressive = false } = {}) {
  const comicIds = [...new Set((comics || []).filter((comic) => comic?.sourceId).map((comic) => comic.id))];
  if (!comicIds.length) return { tasks: [], createdCount: 0, skippedCount: 0 };
  const result = await api('/api/caches', {
    method: 'POST',
    body: {
      comicIds,
      progressive: progressive || priority,
      priorityComicId: priority ? comicIds[0] : null,
    }
  });
  await loadCaches({ notify: false });
  if (notify) toast(result.createdCount ? '已加入阅读缓存队列' : '这些条目已缓存或正在缓存');
  return result;
}

async function clearComicCaches(comics) {
  const cached = (comics || []).filter((comic) => comic?.storageKind === 'cache');
  if (!cached.length) return;
  const result = await api('/api/caches/clear', {
    method: 'POST',
    body: { comicIds: cached.map((comic) => comic.id) }
  });
  await Promise.all([loadLibrary(), loadSeries()]);
  toast(result.clearedCount > 1 ? `已清理 ${result.clearedCount} 话阅读缓存` : '阅读缓存已清理');
}

function renderCollections() {
  const byParent = new Map();
  for (const item of state.collections) {
    const key = item.parentId || 'root';
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key).push(item);
  }
  const visited = new Set();
  let revealIndex = 0;
  const branch = (parentId = 'root', depth = 0) => (byParent.get(parentId) || []).map((item) => {
    if (visited.has(item.id)) return '';
    visited.add(item.id);
    const itemRevealIndex = revealIndex++;
    return `<div class="collection-row" data-collection-row="${item.id}" style="--reveal-index:${itemRevealIndex}">
      <button class="collection-item ${state.activeCollection === item.id ? 'is-active' : ''}" data-collection="${item.id}" style="--depth:${depth}">${icon('folder', 'collection-folder')}<span>${escapeHtml(item.name)}</span><small>${item.comicCount}</small></button>
      <button class="collection-manage" data-action="manage-collection" data-collection-id="${item.id}" aria-label="管理目录 ${escapeHtml(item.name)}" title="重命名、移动或删除">${icon('settings')}</button>
    </div>${branch(item.id, depth + 1)}`;
  }).join('');
  $('#collection-tree').innerHTML = branch() || '<p class="collection-empty">暂无目录</p>';
  $$('.nav-item').forEach((item) => item.classList.toggle('is-active', !state.homeOpen && item.dataset.collection === state.activeCollection));
}

function libraryStorageBadge(items) {
  const comics = Array.isArray(items) ? items : [items];
  const saved = comics.some((comic) => comic?.rootPath && ['local', 'download'].includes(comic.storageKind));
  const cached = comics.some((comic) => comic?.rootPath && comic.storageKind === 'cache');
  if (saved) return `<span class="library-storage-mark" title="已保存到本地">${icon('save')}</span>`;
  if (cached) return `<span class="library-storage-mark is-cache" title="应用阅读缓存">${icon('file')}</span>`;
  return '';
}

function cardTemplate(comic, revealIndex = 0) {
  const remoteFavorite = Boolean(comic.remoteFavorite);
  const author = comic.authors.join(' · ') || (comic.sourceStatus === 'pending' ? '等待匹配信息' : '未知作者');
  const progress = comic.lastReadAt && comic.pageCount ? Math.min(100, Math.round(((comic.progressPage + 1) / comic.pageCount) * 100)) : 0;
  const pages = comic.lastReadAt && comic.pageCount ? `${Math.min(comic.progressPage + 1, comic.pageCount)} / ${comic.pageCount} 页` : (comic.pageCount ? `${comic.pageCount} 页` : '');
  const coverUrl = remoteFavorite ? comic.coverUrl : (!comic.sourceId && comic.coverPath ? comicCoverUrl(comic) : '');
  return `<article class="library-card comic-card ${remoteFavorite ? 'remote-favorite-card' : ''}" data-comic-id="${comic.id}" draggable="${remoteFavorite ? 'false' : 'true'}" tabindex="0" title="${remoteFavorite ? 'JM 收藏 · 尚未下载，点击查看详情' : '拖到左侧收藏目录，或点击查看详情'}" style="--reveal-index:${revealIndex}">
    <div class="card-cover">
      <div class="card-fallback"></div>
      ${coverUrl ? `<img src="${coverUrl}" alt="${escapeHtml(comic.displayName)} 的封面" loading="lazy">` : ''}

      ${remoteFavorite ? '' : libraryStorageBadge(comic)}
      ${remoteFavorite ? `<span class="remote-favorite-mark">${icon('download')}尚未下载</span>` : ''}
      ${progress ? `<span class="progress-track"><i style="width:${progress}%"></i></span>` : ''}
    </div>
    <h3 class="card-title" title="${escapeHtml(comic.displayName)}">${escapeHtml(comic.displayName)}</h3>
    <div class="card-meta"><span title="${escapeHtml(author)}">${escapeHtml(author)}</span><span>${pages}</span></div>
  </article>`;
}

function seriesResumeComic(series) {
  if (!series?.members?.length) return null;
  return series.members.find((comic) => comic.id === series.resumeComicId)
    || series.members.filter((comic) => comic.lastReadAt).sort((a, b) => String(b.lastReadAt).localeCompare(String(a.lastReadAt)))[0]
    || series.members[0];
}

function seriesResumeLabel(series, comic = seriesResumeComic(series)) {
  if (!comic) return '暂无可阅读章节';
  if (series.kind === 'source' && series.memberIds.length === 1 && comic.lastReadAt) {
    return `上次看到 第 ${Number(comic.progressPage || 0) + 1} 页`;
  }
  const chapter = Math.max(1, series.memberIds.indexOf(comic.id) + 1);
  return comic.lastReadAt ? `上次看到 第 ${chapter} 话 · 第 ${Number(comic.progressPage || 0) + 1} 页` : '尚未开始阅读';
}

function seriesCheckLabel(value) {
  if (!value) return '等待首次自动检查';
  const checked = new Date(value);
  if (Number.isNaN(checked.getTime())) return '已检查';
  const elapsedMinutes = Math.max(0, Math.floor((Date.now() - checked.getTime()) / 60000));
  if (elapsedMinutes < 1) return '刚刚检查';
  if (elapsedMinutes < 60) return `${elapsedMinutes} 分钟前检查`;
  if (elapsedMinutes < 24 * 60) return `${Math.floor(elapsedMinutes / 60)} 小时前检查`;
  return `${checked.toLocaleDateString('zh-CN')} 检查`;
}

function seriesCardTemplate(series, revealIndex = 0) {
  const resume = seriesResumeComic(series);
  const updateCount = Number(series.updateAvailableCount || 0);
  const isSourceSeries = series.kind === 'source' || Boolean(series.isSourceSeries);
  if (isSourceSeries) {
    return `<article class="library-card series-card source-series-card ${updateCount ? 'has-series-update' : ''}" data-series-id="${series.id}" draggable="true" tabindex="0" title="JM 原生多 P 作品 · 可拖到左侧收藏目录" style="--reveal-index:${revealIndex}">
      <div class="source-series-card-cover card-cover">
        <div class="card-fallback"></div>
        <span class="source-series-mark">禁漫书库</span>
        ${libraryStorageBadge(series.members)}
        ${updateCount ? `<span class="series-update-badge">${icon('refresh')}${updateCount} P 更新</span>` : ''}
        ${series.members.length > 1 ? `<span class="series-count">${series.members.length} P</span>` : ''}
      </div>
      <h3 class="card-title" title="${escapeHtml(series.displayName)}">${escapeHtml(series.displayName)}</h3>
      <div class="series-progress-note source-series-progress">${icon('book')}<span>${escapeHtml(seriesResumeLabel(series, resume))}</span></div>
    </article>`;
  }
  const covers = series.members.slice(0, 3).map((comic, index) => `<div class="series-cover-layer" style="--stack:${index}">
    ${comic.coverPath ? `<img src="${comicCoverUrl(comic)}" alt="${escapeHtml(comic.displayName)} 的封面" loading="lazy">` : '<div class="series-cover-empty"></div>'}
  </div>`).join('');
  return `<article class="library-card series-card ${updateCount ? 'has-series-update' : ''}" data-series-id="${series.id}" draggable="true" tabindex="0" title="拖到左侧收藏目录，或点击打开系列" style="--reveal-index:${revealIndex}">
    <div class="series-cover-stack">${covers}${libraryStorageBadge(series.members)}${updateCount ? `<span class="series-update-badge">${icon('refresh')}${updateCount} 话更新</span>` : ''}<span class="series-count">${series.members.length} 话</span></div>
    <h3 class="card-title" title="${escapeHtml(series.displayName)}">${escapeHtml(series.displayName)}</h3>
    ${resume ? `<div class="series-progress-note">${icon(resume.lastReadAt ? 'bookmark' : 'book')}<span>${escapeHtml(seriesResumeLabel(series, resume))}</span></div>` : ''}
  </article>`;
}

function librarySortMetrics(item) {
  const comics = item.kind === 'series' ? (item.value.members || []) : [item.value];
  const dates = (key) => comics.map((comic) => Date.parse(comic[key] || '') || 0);
  return {
    title: String(item.value.displayName || item.value.title || '').toLocaleLowerCase('zh-CN'),
    updated: Math.max(0, ...comics.map(comic =>
      Date.parse(comic.updatedAtSource) || Date.parse(comic.publishedAt) || Date.parse(comic.createdAt) || 0)),
    added: Math.max(0, ...dates('createdAt')),
    lastRead: Math.max(0, ...dates('lastReadAt')),
    readCount: comics.reduce((sum, comic) => sum + Number(comic.readCount || 0), 0),
    unreadCount: comics.filter((comic) => !comic.lastReadAt).length,
    pages: comics.reduce((sum, comic) => sum + Number(comic.pageCount || 0), 0),
  };
}

function sortLibraryItems(items) {
  if (state.librarySort === 'default') return items;
  return items.map((item, index) => ({ ...item, index, metrics: librarySortMetrics(item) })).sort((a, b) => {
    if (state.librarySort === 'title') return a.metrics.title.localeCompare(b.metrics.title, 'zh-CN') || a.index - b.index;
    if (state.librarySort === 'unread') {
      return (Number(b.metrics.unreadCount > 0) - Number(a.metrics.unreadCount > 0))
        || (b.metrics.unreadCount - a.metrics.unreadCount)
        || (b.metrics.updated - a.metrics.updated)
        || a.index - b.index;
    }
    const key = ({
      updated: 'updated',
      added: 'added',
      'recent-read': 'lastRead',
      'most-read': 'readCount',
      pages: 'pages',
    })[state.librarySort] || 'updated';
    if (key === 'updated') {
      return b.metrics.updated - a.metrics.updated || b.metrics.added - a.metrics.added
        || String(a.value.id).localeCompare(String(b.value.id));
    }
    return (b.metrics[key] - a.metrics[key]) || (b.metrics.updated - a.metrics.updated) || a.index - b.index;
  });
}

function renderLibraryEmptyState() {
  const signedOut = state.activeCollection === 'jm-favorites' && !state.provider?.authenticated;
  const filtered = state.libraryFilter !== 'all' || $('#search-input').value.trim();
  const action = (name, glyph, text, style = 'primary') =>
    `<button type="button" class="button ${style}" data-action="${name}">${icon(glyph)}${text}</button>`;
  let title = '书架还是空的';
  let description = '导入本地漫画文件夹，或输入车牌查找作品。';
  let buttons = action('empty-import', 'import', '导入文件夹') + action('empty-query', 'search', '查车牌', 'ghost');
  if (signedOut) {
    title = '登录后查看 JM 收藏';
    description = '登录后会自动读取你的收藏。';
    buttons = action('empty-login', 'user', '登录 JM');
  } else if (filtered) {
    title = '没有符合条件的作品';
    description = '试试其他关键词，或清除当前筛选。';
    buttons = action('empty-reset', 'refresh', '清除筛选');
  } else if (state.activeCollection) {
    const favorites = state.activeCollection === 'jm-favorites';
    title = favorites ? '暂无 JM 收藏' : '这里还没有作品';
    description = favorites ? '收藏列表可以随时刷新。' : '可以在书架中拖动作品到左侧目录。';
    buttons = favorites ? action('empty-refresh', 'refresh', '刷新收藏') : action('empty-home', 'grid', '返回书架');
  }
  $('#empty-state h2').textContent = title;
  $('#empty-state p').textContent = description;
  $('#empty-actions').innerHTML = buttons;
}

function renderLibrary() {
  const visibleIds = new Set(state.comics.filter(visibleComic).map((comic) => comic.id));
  const displaySeries = state.series.filter((series) => series.displayAsSeries !== false
    && (state.activeCollection !== 'jm-favorites' || series.kind === 'source' || series.isSourceSeries)
    && series.members.every(visibleComic));
  const groupedIds = new Set(displaySeries.flatMap((series) => series.memberIds));
  let visibleSeries = displaySeries.filter((series) => series.memberIds.some((comicId) => visibleIds.has(comicId)));
  let standalone = state.comics.filter((comic) => visibleIds.has(comic.id) && !groupedIds.has(comic.id));
  const allItemCount = visibleSeries.length + standalone.length;
  if (state.libraryFilter === 'custom') {
    visibleSeries = visibleSeries.filter((series) => series.kind !== 'source' && !series.isSourceSeries);
    standalone = [];
  } else if (state.libraryFilter === 'source') {
    visibleSeries = visibleSeries.filter((series) => series.kind === 'source' || series.isSourceSeries);
    standalone = [];
  } else if (state.libraryFilter === 'standalone') {
    visibleSeries = [];
  }
  const sortedItems = sortLibraryItems([
    ...visibleSeries.map((value) => ({ kind: 'series', value })),
    ...standalone.map((value) => ({ kind: 'comic', value })),
  ]);
  $('#comic-grid').innerHTML = sortedItems.map((item, index) => item.kind === 'series'
    ? seriesCardTemplate(item.value, index)
    : cardTemplate(item.value, index)).join('');
  $('#comic-grid').classList.toggle('compact', $('#density-select').value === 'compact');
  const itemCount = visibleSeries.length + standalone.length;
  $('#empty-state').classList.toggle('hidden', itemCount > 0);
  if (!itemCount) renderLibraryEmptyState();
  if (state.homeOpen) {
    renderRecent();
    renderFeature();
  }
  $('#result-count').textContent = `${itemCount} 本`;
  $('#jm-favorites-more').classList.toggle('hidden', state.activeCollection !== 'jm-favorites' || !state.jmFavorites?.hasMore);
  $('#all-count').textContent = state.activeCollection ? '—' : allItemCount;
  $('#view-title').textContent = currentCollectionName();
  $$('.library-filter-button').forEach((button) => {
    const active = button.dataset.libraryFilter === state.libraryFilter;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  const seriesById = new Map(visibleSeries.map(series => [series.id, series]));
  for (const cover of $$('#comic-grid .source-series-card-cover')) {
    const series = seriesById.get(cover.closest('.source-series-card').dataset.seriesId);
    const main = series.members[0];
    libraryCover(cover, main, series.sourceSeriesId || main?.seriesId, series.displayName + ' 的默认封面', { lazy: true });
  }
  const comicsById = new Map(standalone.filter(comic => comic.sourceId && !comic.remoteFavorite).map(comic => [comic.id, comic]));
  for (const card of $$('#comic-grid .comic-card:not(.remote-favorite-card)')) {
    const comic = comicsById.get(card.dataset.comicId);
    if (comic) libraryCover($('.card-cover', card), comic, comic.seriesId, comic.displayName + ' 的封面', { lazy: true });
  }
  $$('#comic-grid img:not([data-managed-cover])').forEach((image) => {
    if (image.complete && image.naturalWidth) image.classList.add('loaded');
    image.addEventListener('load', () => image.classList.add('loaded'), { once: true });
    image.addEventListener('error', () => image.remove(), { once: true });
  });
}

function setLibraryFilter(filter) {
  const allowed = new Set(['all', 'custom', 'source', 'standalone']);
  state.libraryFilter = allowed.has(filter) ? filter : 'all';
  uiStorage.setItem('jmshelf-library-filter', state.libraryFilter);
  renderLibrary();
}

function findComic(comicId) {
  return state.comics.find((item) => item.id === comicId)
    || state.series.flatMap((series) => series.members).find((item) => item.id === comicId)
    || onlineItems().find((item) => item.id === comicId);
}

function detailSearchMarkup(values, mode, emptyLabel) {
  return (values || []).length
    ? values.map((item, index) => `<button type="button" class="chip chip-button" data-action="online-search-metadata" data-online-mode="${mode}" data-online-query="${escapeHtml(item)}" style="--reveal-index:${index}" title="搜索 ${escapeHtml(item)}">${escapeHtml(item)}</button>`).join('')
    : `<span class="chip">${emptyLabel}</span>`;
}

function detailTagMarkup(tags) {
  return detailSearchMarkup(tags, 'tag', '暂无标签');
}

function renderDetailMetadata(comic) {
  $('#detail-authors').innerHTML = detailSearchMarkup(comic.authors, 'author', '未知作者');
  $('#detail-tags').innerHTML = detailTagMarkup(comic.tags);
  $('#detail-works-block').classList.toggle('hidden', !comic.works?.length);
  $('#detail-actors-block').classList.toggle('hidden', !comic.actors?.length);
  $('#detail-works').innerHTML = detailSearchMarkup(comic.works, 'work', '暂无作品标签');
  $('#detail-actors').innerHTML = detailSearchMarkup(comic.actors, 'actor', '暂无登场人物');
}

function configureOnlineDetailActions(comic) {
  const sourceSeries = Boolean(comic?.remoteOnline && comic.isSourceSeries && comic.episodeManifest?.length > 1);
  $('#detail-preview').classList.toggle('hidden', !comic?.remoteOnline || sourceSeries);
  $('#detail-online-chapters').classList.toggle('hidden', !sourceSeries);
  $('#detail-online-latest').classList.toggle('hidden', !sourceSeries);
  if (sourceSeries) {
    const latest = comic.episodeManifest.at(-1);
    $('#detail-online-latest').title = latest?.title ? `最新一话：${latest.title}` : '查看最新一话';
  }
}

async function searchOnlineMetadata(value, mode = 'tag') {
  const query = String(value || '').trim();
  if (!query) return;
  rememberSearchScreen();
  if (!$('#series-dialog').classList.contains('hidden')) closeModal('series-dialog');
  if ($('#detail-drawer').classList.contains('open')) closeDetail();
  if (state.activeCollection !== 'jm-online') await selectCollection('jm-online', true);
  $('#online-category').selectedIndex = 0;
  $('#online-time').selectedIndex = 0;
  $('#online-custom-dates').classList.add('hidden');
  startOnlineSearch(query, mode, false);
}

const enrichedAt = new Map(), enriching = new Map();
async function enrichLibrary(comic, render) {
  if (!comic?.sourceId || comic.remoteOnline || comic.remoteFavorite) return;
  if (Date.now() - (enrichedAt.get(comic.id) || 0) < 1800000) return;
  try {
    if (!enriching.has(comic.id)) enriching.set(comic.id,
      api('/api/comics/' + encodeURIComponent(comic.id) + '/metadata', {method:'POST'}).finally(()=>enriching.delete(comic.id)));
    const data = await enriching.get(comic.id);
    Object.assign(comic, data);
    enrichedAt.set(comic.id, Date.now());
    render();
  } catch { /* Keep the local copy available offline. */ }
}

function seriesChips(comic) {
  const groups = [
    ['作者', comic?.authors, 'author', 2],
    ['标签', comic?.tags, 'tag', 2],
    ['作品', comic?.works, 'work', 0],
    ['登场人物', comic?.actors, 'actor', 0],
  ];
  const compact = [];
  const extra = [];
  const renderGroup = (label, values, mode) =>
    '<section><small>' + label + '</small>' + detailSearchMarkup(values, mode, '') + '</section>';
  for (const [label, items, mode, limit] of groups) {
    const values = [...new Set((items || []).map(item => String(item).trim()).filter(Boolean))];
    const visible = values.slice(0, limit);
    const hidden = values.slice(limit);
    if (visible.length) compact.push(renderGroup(label, visible, mode));
    if (hidden.length) extra.push(renderGroup(label, hidden, mode));
  }
  if (extra.length) {
    compact.push('<details class="series-more-tags"><summary>更多标签</summary>' + extra.join('') + '</details>');
  }
  return compact.join('');
}

function renderDetailSource(comic, remoteFavorite) {
  const series = comic.seriesId && comic.seriesId !== comic.sourceId ? ` · 系列 JM${comic.seriesId} 第${comic.chapterIndex}话` : '';
  $('#detail-source').textContent = remoteFavorite
    ? `JM${comic.favoriteAlbumId || comic.sourceId} · ${comic.remoteOnline ? 'JMonline' : 'JM 收藏'} · ${comic.inShelf ? '已在书架' : '尚未加入书架'}`
    : (comic.sourceId ? `JM${comic.sourceId}${series}${comic.pageCount > 0 ? ` · ${comic.pageCount} 页` : ''}` : `本地作品 · ${comic.pageCount || 0} 页`);
}

function showDetail(comicId) {
  const comic = findComic(comicId);
  if (!comic || !visibleComic(comic)) return;
  state.activeComic = comic;
  favoritesUI.attach('#detail-favorite-download', comic);
  const remoteFavorite = isRemoteComic(comic);
  const isSourceSeriesDetail = state.series.some((series) =>
    (series.kind === 'source' || series.isSourceSeries) && series.members.some((member) => member.id === comic.id)
  );
  $('#detail-drawer').classList.toggle('is-source-series-detail', isSourceSeriesDetail);
  $('#detail-drawer').classList.toggle('is-remote-favorite', remoteFavorite);
  $('#detail-display-name').textContent = comic.displayName;
  $('#detail-original-title').textContent = comic.nickname && comic.title ? comic.title : '';
  renderDetailSource(comic, remoteFavorite);
  $('#detail-read').classList.toggle('hidden', remoteFavorite);
  $('#detail-read').innerHTML = `${icon('play')}${comic.lastReadAt ? '继续阅读' : '开始阅读'}`;
  configureOnlineDetailActions(comic);
  $('#detail-rematch').classList.toggle('hidden', remoteFavorite);
  $('#detail-favorite-add').classList.toggle('hidden', !remoteFavorite);
  $('#detail-favorite-download').classList.toggle('hidden', !remoteFavorite);
  setBusy($('#detail-favorite-add'), false);
  setBusy($('#detail-favorite-download'), false);
  $('#detail-favorite-add').disabled = Boolean(comic.inShelf);
  $('#detail-favorite-add').innerHTML = comic.inShelf
    ? `${icon('tick')}已在书架`
    : `${icon('plus')}加入书架`;
  $$('.detail-local-only', $('#detail-drawer')).forEach((item) => item.classList.toggle('hidden', remoteFavorite));
  renderRating(comic);
  $('#detail-nickname').value = comic.nickname || '';
  $('#detail-note').value = comic.note || '';
  $('#detail-path').textContent = comic.rootPath || '尚未关联本地文件';
  renderDetailMetadata(comic);
  if (!remoteFavorite) enrichLibrary(comic, () => {
    if (state.activeComic?.id === comic.id) renderDetailMetadata(comic);
  });
  $('#detail-collections').innerHTML = state.collections.length ? state.collections.map((item, index) => `<label style="--reveal-index:${index}"><input type="checkbox" value="${item.id}" ${comic.collections.includes(item.id) ? 'checked' : ''}>${escapeHtml(item.name)}</label>`).join('') : '<span class="muted">还没有收藏夹</span>';
  renderDetailCover(comic);
  $('#detail-scrim').classList.remove('hidden');
  $('.detail-body', $('#detail-form')).scrollTop = 0;
  if ($('#detail-drawer').inert) state.detailOpener = document.activeElement;
  $('#detail-drawer').inert = false;
  $('#detail-drawer').classList.add('open');
  $('#detail-drawer').setAttribute('aria-hidden', 'false');
  $('.drawer-close').focus({ preventScroll: true });
  if (remoteFavorite && !comic.detailLoaded) enrichRemoteFavorite(comic);
}

async function enrichRemoteFavorite(comic) {
  try {
    const metadata = await api('/api/online/metadata', {
      method: 'POST', body: { albumIds: [comic.favoriteAlbumId || comic.sourceId], priority: true }
    });
    if (state.activeComic?.id !== comic.id) return;
    const first = metadata.items?.[0];
    if (!first?.albumId) throw new Error('在线详情暂时不可用');
    const episodeCount = first.episodeManifest?.length || Number(comic.favoriteEpisodeCount || 1);
    Object.assign(comic, {
      title: metadata.seriesTitle || first.title || comic.title,
      displayName: metadata.seriesTitle || first.title || comic.displayName,
      authors: first.authors || comic.authors,
      tags: first.tags || comic.tags,
      works: first.works || comic.works || [],
      actors: first.actors || comic.actors || [],
      description: first.description || comic.description,
      episodeManifest: first.episodeManifest || metadata.episodeManifest || comic.episodeManifest || [],
      favoriteEpisodeCount: episodeCount,
      metadataLoaded: true,
      detailLoaded: true,
    });
    comic.episodeCount = comic.episodeManifest.length || episodeCount;
    comic.firstPhotoId = String(first.firstPhotoId || comic.episodeManifest[0]?.sourceId || comic.firstPhotoId || '');
    comic.latestSourceId = String(comic.episodeManifest.at(-1)?.sourceId || comic.latestSourceId || '');
    comic.isSourceSeries = comic.episodeManifest.length > 1;
    $('#detail-display-name').textContent = comic.displayName;
    const episodeLabel = comic.favoriteEpisodeCount ? ` · ${comic.favoriteEpisodeCount} 话` : '';
    $('#detail-source').textContent = `JM${comic.favoriteAlbumId || comic.sourceId} · ${comic.remoteOnline ? 'JMonline' : 'JM 收藏'}${episodeLabel} · ${comic.inShelf ? '已在书架' : '尚未加入书架'}`;
    if (!visibleComic(comic)) {
      closeDetail();
      await refreshVisibility();
      return;
    }
    renderRating(comic);
    renderDetailMetadata(comic);
    configureOnlineDetailActions(comic);
  } catch (error) {
    if (state.activeComic?.id === comic.id) toast(`详情补全失败：${error.message}`, 'error', 5200);
  }
}

function closeDetail() {
  if ($('#detail-drawer').contains(document.activeElement)) state.detailOpener?.focus({ preventScroll: true });
  state.detailOpener = null;
  $('#detail-drawer').inert = true;
  $('#detail-drawer').classList.remove('open');
  $('#detail-drawer').setAttribute('aria-hidden', 'true');
  $('#detail-scrim').classList.add('hidden');
  state.activeComic = null;
}

async function importFolder() {
  const button = $('[data-action="empty-import"]');
  setBusy(button, true, '选择中…');
  try {
    const selected = await api('/api/dialog/folder', { method: 'POST' });
    if (!selected.path) return;
    setBusy(button, true, '扫描中…');
    const imported = await api('/api/import/folder', { method: 'POST', body: { path: selected.path } });
    toast(`已导入 ${imported.length} 个本子目录`);
    await loadLibrary();
    const pending = imported.filter((item) => item.sourceId && item.sourceStatus === 'pending');
    if (pending.length) autoMatch(pending);
  } catch (error) {
    toast(error.message, 'error', 5000);
  } finally {
    setBusy(button, false);
  }
}

async function autoMatch(comics) {
  if (!state.provider?.available) {
    toast(`发现 ${comics.length} 个纯数字目录；配置 JM 信息源后可自动补全`, 'error', 5200);
    return;
  }
  toast(`正在后台匹配 ${comics.length} 个纯数字目录…`, 'info', 4500);
  let matched = 0;
  for (const comic of comics) {
    try {
      await api('/api/source/lookup', { method: 'POST', body: { plate: comic.sourceId, comicId: comic.id } });
      matched += 1;
    } catch (error) {
      await api(`/api/comics/${comic.id}`, { method: 'PATCH', body: { sourceStatus: 'pending', sourceError: error.message } }).catch(() => {});
    }
  }
  await Promise.all([loadLibrary(), loadSeries()]);
  toast(`自动匹配完成：${matched}/${comics.length}`);
}

function openQuery() {
  state.queryMetadata = null;
  $('#query-result').classList.add('hidden');
  $('#query-status').classList.add('hidden');
  openModal('query-dialog');
  setTimeout(() => $('#plate-input').focus(), 50);
}

function renderQueryResult(metadata) {
  const items = metadata.items?.length ? metadata.items : [metadata];
  const downloadLabel = state.settings.downloadPath ? '加入下载队列' : '选择目录并加入队列';
  const existingCount = items.filter((item) => item.inShelf).length;
  const allExisting = existingCount === items.length;
  const shelfNotice = existingCount
    ? `<p class="series-notice">${allExisting ? '这部作品已在书架中' : `已有 ${existingCount}/${items.length} 话在书架中，加入时只补齐缺少章节`}</p>`
    : '';
  if (items.length > 1) {
    const cover = items[0];
    const preview = items.length <= 5
      ? items.map((item, index) => ({ item, index }))
      : [
          ...items.slice(0, 4).map((item, index) => ({ item, index })),
          { gap: true },
          { item: items.at(-1), index: items.length - 1 },
        ];
    const chapterNames = preview.map((entry) => entry.gap
      ? `<li class="query-series-gap">${icon('list')}<span>还有 ${items.length - 5} P</span></li>`
      : `<li><b>P${escapeHtml(entry.item.chapterIndex || entry.index + 1)}</b><span title="${escapeHtml(entry.item.title)}">${escapeHtml(entry.item.title)}</span>${entry.index === items.length - 1 ? '<em>最新</em>' : ''}</li>`
    ).join('');
    $('#query-result').innerHTML = `${shelfNotice}<div class="query-source-series">
      <div class="query-series-cover"><img class="query-cover-fallback" src="/ukp.png" alt="">${cover.coverUrl ? `<img src="${escapeHtml(cover.coverUrl)}" alt="${escapeHtml(metadata.seriesTitle || cover.title)} 的默认封面" loading="eager" decoding="async">` : ''}<span>${items.length} P</span></div>
      <div class="query-series-copy"><p class="eyebrow">JM${escapeHtml(metadata.seriesId || metadata.queryId || cover.sourceId)} · 原生多 P</p><h3>${escapeHtml(metadata.seriesTitle || cover.title)}</h3><ol>${chapterNames}</ol></div>
    </div><div class="query-actions">
      <button type="button" class="button primary" data-action="add-query-result"${allExisting ? ' disabled' : ''}>${icon(allExisting ? 'tick' : 'plus')}${allExisting ? '已在书架' : (existingCount ? '补齐到书架' : '全部加入书架')}</button>
      <button type="button" class="button ghost" data-action="download-query-result" aria-label="${downloadLabel}" title="${downloadLabel}">${icon('download')}</button>
    </div>`;
    favoritesUI.attach('#query-result [data-action=download-query-result]', metadata);
    $('#query-result').classList.remove('hidden');
    $$('.query-series-cover img:not(.query-cover-fallback)').forEach(image => image.addEventListener('error', () => image.remove(), { once: true }));
    return;
  }
  const cards = items.map((item, index) => {
    const tags = (item.tags || []).slice(0, 6).map((tag) => `<span class="chip">${escapeHtml(tag)}</span>`).join('');
    const authors = (item.authors || []).join(' · ') || '未知作者';
    const pages = Number(item.pageCount || 0) > 0 ? `${Number(item.pageCount)} 页` : '页数未知';
    const warning = item.sourceWarning ? `<p class="query-warning">${escapeHtml(item.sourceWarning)}</p>` : '';
    return `<article class="query-item" style="--reveal-index:${index}">
      <div class="query-cover"><img class="query-cover-fallback" src="/ukp.png" alt="">${item.coverUrl ? `<img src="${escapeHtml(item.coverUrl)}" alt="JM${escapeHtml(item.sourceId)} 默认封面" loading="lazy" decoding="async">` : ''}</div>
      <div class="query-item-body">
        <p class="eyebrow">JM${escapeHtml(item.sourceId)}${items.length > 1 ? ` · 第 ${Number(item.chapterIndex || index + 1)} 话` : ''}${item.inShelf ? ' · 已在书架' : ''}</p>
        <h3>${escapeHtml(item.title)}</h3>
        <p>${escapeHtml(authors)} · ${pages}</p>
        <div class="chip-list">${tags}</div>${warning}
      </div>
      ${items.length > 1 ? `<button type="button" class="button ghost query-add-one" data-action="add-query-item" data-query-index="${index}">${icon('plus')}只加入这话</button>` : ''}
    </article>`;
  }).join('');
  const countText = '';
  $('#query-result').innerHTML = `${shelfNotice}<div class="query-summary">
    ${countText ? `<p class="series-notice">${countText}</p>` : ''}
    <div class="query-item-list">${cards}</div>
  </div><div class="query-actions">
    <button type="button" class="button primary" data-action="add-query-result"${allExisting ? ' disabled' : ''}>${icon(allExisting ? 'tick' : 'plus')}${allExisting ? '已在书架' : (items.length > 1 ? '全部加入书架' : '加入书架')}</button>
    <button type="button" class="button ghost" data-action="download-query-result" aria-label="${downloadLabel}" title="${downloadLabel}">${icon('download')}</button>
  </div>`;
  favoritesUI.attach('#query-result [data-action=download-query-result]', metadata);
  $('#query-result').classList.remove('hidden');
  $$('.query-cover img:not(.query-cover-fallback)').forEach(image => image.addEventListener('error', () => image.remove(), { once: true }));
}

async function queryPlate(event) {
  event.preventDefault();
  const button = $('#query-form button[type="submit"]');
  setBusy(button, true, '查询中…');
  $('#query-result').classList.add('hidden');
  $('#query-status').classList.remove('hidden', 'error');
  $('#query-status').textContent = '正在获取标题与章节信息…';
  try {
    state.queryMetadata = await api('/api/source/lookup', { method: 'POST', body: { plate: $('#plate-input').value } });
    markProviderReachability(true);
    $('#query-status').classList.add('hidden');
    const matches = state.queryMetadata.items?.length ? state.queryMetadata.items : [state.queryMetadata];
    if (!matches.every(visibleComic)) {
      state.queryMetadata = null;
      $('#query-status').classList.remove('hidden');
      $('#query-status').textContent = '仅显示非 H 作品，当前结果已隐藏';
      return;
    }
    renderQueryResult(state.queryMetadata);
  } catch (error) {
    loadProvider().catch(() => {});
    $('#query-status').textContent = error.message;
    $('#query-status').classList.add('error');
  } finally {
    setBusy(button, false);
  }
}

async function addQueryResult(index = null) {
  if (!state.queryMetadata) return;
  try {
    const items = state.queryMetadata.items?.length ? state.queryMetadata.items : [state.queryMetadata];
    const requested = index === null ? items : [items[index]];
    const selected = requested.filter((item) => !item.inShelf);
    if (!selected.length) return toast('这部作品已经在书架中');
    const comics = [];
    for (const item of selected) {
      comics.push(await api('/api/comics', { method: 'POST', body: { ...item, sourceStatus: 'matched' } }));
    }
    let cacheError = null;
    try { await cacheComics(comics.slice(0, 2), { notify: false, progressive: true }); }
    catch (error) { cacheError = error; }
    closeModal('query-dialog');
    await Promise.all([loadLibrary(), loadSeries()]);
    toast(selected.length > 1 ? `已将 ${selected.length} 话分别加入书架` : `已将「${comics[0].displayName}」加入书架`);
    if (cacheError) toast(`后台缓存失败：${cacheError.message}`, 'error', 6000);
  } catch (error) { toast(error.message, 'error'); }
}

async function downloadQueryResult() {
  if (!state.queryMetadata) return;
  const button = $('[data-action="download-query-result"]');
  setBusy(button, true, '加入中…');
  try {
    const body = { plate: state.queryMetadata.queryId || state.queryMetadata.sourceId };
    if (!state.settings.downloadPath) {
      const selected = await api('/api/dialog/folder', { method: 'POST' });
      if (!selected.path) return;
      body.outputPath = selected.path;
    }
    body.title = state.queryMetadata.seriesTitle || state.queryMetadata.title || '';
    const response = await api('/api/downloads', { method: 'POST', body });
    closeModal('query-dialog');
    await loadDownloads();
    const anchor = $('#download-queue-anchor');
    anchor.classList.add('is-peeking');
    setTimeout(() => anchor.classList.remove('is-peeking'), 2600);
    toast(response.created ? '已加入下载队列，可以继续查找其他本子' : '相同任务已在下载队列中');
  } catch (error) { toast(error.message, 'error', 6000); }
  finally { setBusy(button, false); }
}

function startRemoteAction(comic, action, label, trigger) {
  const key = `${action}:${comic.sourceId}`;
  if (state.online.pendingActions.has(key)) return null;
  state.online.pendingActions.add(key);
  const button = trigger || $(`#detail-favorite-${action}`);
  setBusy(button, true, label);
  return () => {
    state.online.pendingActions.delete(key);
    if (trigger || state.activeComic?.id === comic.id) setBusy(button, false);
    if (comic.remoteOnline) {
      renderOnlineResults();
      renderOnlineRecommendations();
      renderOnlineHome();
    }
  };
}

async function downloadFavorite(comic = state.activeComic, trigger = null) {
  if (!isRemoteComic(comic)) return;
  const finish = startRemoteAction(comic, 'download', '提交中…', trigger);
  if (!finish) return;
  try {
    const body = {
      plate: comic.favoriteAlbumId || comic.sourceId,
      title: comic.displayName || comic.title || '',
    };
    if (!state.settings.downloadPath) {
      const selected = await api('/api/dialog/folder', { method: 'POST' });
      if (!selected.path) return;
      body.outputPath = selected.path;
    }
    const response = await api('/api/downloads', { method: 'POST', body });
    if (state.activeComic?.id === comic.id) closeDetail();
    await loadDownloads({ notify: false });
    const anchor = $('#download-queue-anchor');
    anchor.classList.add('is-peeking');
    setTimeout(() => anchor.classList.remove('is-peeking'), 2600);
    toast(response.created ? '已加入下载队列' : '这个作品已经在下载队列中');
  } catch (error) {
    toast(`加入下载失败：${error.message}`, 'error', 6000);
  } finally {
    finish();
  }
}

async function addFavoriteToShelf(comic = state.activeComic, trigger = null) {
  if (!isRemoteComic(comic)) return;
  if (comic.inShelf) return;
  const finish = startRemoteAction(comic, 'add', '加入中…', trigger);
  if (!finish) return;
  const albumId = comic.favoriteAlbumId || comic.sourceId;
  try {
    const shelfUrl = comic.remoteOnline
      ? `/api/online/${encodeURIComponent(albumId)}/shelf`
      : `/api/provider/favorites/${encodeURIComponent(albumId)}/shelf`;
    const response = await api(shelfUrl, { method: 'POST' });
    if (state.activeComic?.id === comic.id) closeDetail();
    if (comic.remoteOnline) updateOnlineShelfState(albumId);
    await Promise.all([loadLibrary(), loadSeries(), loadCaches({ notify: false })]);
    const count = Number(response.comicCount || 1);
    toast(response.createdCount
      ? (count > 1 ? `已将 ${count} 话加入书架，正在缓存` : '已加入书架，正在缓存')
      : '这个收藏已经在书架或缓存队列中');
  } catch (error) {
    toast(`加入书架失败：${error.message}`, 'error', 6000);
  } finally {
    finish();
  }
}

async function saveDetail(event) {
  event.preventDefault();
  if (!state.activeComic) return;
  const submit = $('#detail-form button[type="submit"]');
  setBusy(submit, true, '保存中…');
  try {
    const collectionIds = $$('#detail-collections input:checked').map((input) => input.value);
    await api(`/api/comics/${state.activeComic.id}`, { method: 'PATCH', body: {
      nickname: $('#detail-nickname').value.trim(),
      note: $('#detail-note').value.trim(),
    } });
    await api(`/api/comics/${state.activeComic.id}/collections`, { method: 'PUT', body: { collectionIds } });
    closeDetail();
    await Promise.all([loadLibrary(), loadCollections(), loadSeries()]);
    toast('修改已保存');
  } catch (error) { toast(error.message, 'error'); }
  finally { setBusy(submit, false); }
}

async function chooseComicCover() {
  const comic = state.activeComic;
  if (!comic) return;
  try {
    const selected = await api('/api/dialog/image', { method: 'POST' });
    if (!selected.path) return;
    const updated = await api(`/api/comics/${comic.id}`, {
      method: 'PATCH',
      body: { coverPath: selected.path }
    });
    Object.assign(comic, updated);
    updateDetailPrivacyPreview();
    await Promise.all([loadLibrary(), loadSeries()]);
    toast('封面已更新');
  } catch (error) { toast(error.message, 'error', 5200); }
}

async function rematchComic() {
  const comic = state.activeComic;
  if (!comic?.sourceId) return toast('这个条目没有可匹配的车牌', 'error');
  const button = $('[data-action="rematch"]');
  setBusy(button, true, '更新中…');
  try {
    const updated = await api('/api/source/lookup', { method: 'POST', body: { plate: comic.sourceId, comicId: comic.id } });
    await Promise.all([loadLibrary(), loadSeries()]);
    closeDetail();
    showDetail(updated.id);
    toast('元数据已更新');
  } catch (error) { toast(error.message, 'error', 5200); }
  finally { setBusy(button, false); }
}

async function removeComic(comic = state.activeComic) {
  if (!comic) return;
  const decision = await requestConfirmation({
    title: '删除这部作品？',
    message: `右滑将永久删除「${comic.displayName}」和本地文件。左滑取消。`,
    keepLabel: '仅移出书架'
  });
  if (!decision) return;
  const deleteFiles = decision === 'delete';
  try {
    await api(`/api/comics/${comic.id}?deleteFiles=${deleteFiles}`, { method: 'DELETE' });
    if (state.activeComic?.id === comic.id) closeDetail();
    await Promise.all([loadLibrary(), loadCollections(), loadSeries()]);
    toast(deleteFiles ? '已删除' : '已移出书架');
  } catch (error) { toast(error.message, 'error'); }
}

function readerSeriesForComic(comic) {
  return comic ? state.series.find(series=>series.kind==='custom' && series.memberIds.includes(comic.id)) || state.series.find((series) => series.memberIds.includes(comic.id)) || null : null;
}

function readerChapterState() {
  const series = state.readerSeries;
  const index = series && state.readerComic ? series.memberIds.indexOf(state.readerComic.id) : -1;
  return {
    index,
    previous: index > 0 ? series.members[index - 1] : null,
    next: series && index >= 0 && index < series.members.length - 1 ? series.members[index + 1] : null,
  };
}

function renderReaderDirectory() {
  const chapters = state.readerSeries?.members || (state.readerComic ? [state.readerComic] : []);
  $('#reader-directory-title').textContent = state.readerSeries?.displayName || state.readerComic?.displayName || '章节目录';
  $('#reader-directory-list').innerHTML = chapters.map((comic, index) => `<button type="button" class="reader-directory-item ${comic.id === state.readerComic?.id ? 'is-current' : ''}" data-action="select-reader-chapter" data-comic-id="${comic.id}" style="--reveal-index:${index}">
    <span>${String(index + 1).padStart(2, '0')}</span><span><strong>${escapeHtml(comic.displayName)}</strong><small>${comic.pageCount || 0} 页${comic.sourceId ? ` · JM${escapeHtml(comic.sourceId)}` : ''}</small></span>${comic.id === state.readerComic?.id ? icon('play') : ''}
  </button>`).join('');
}

function setReaderDirectory(open) {
  const directory = $('#reader-directory');
  directory.classList.toggle('is-open', open);
  directory.setAttribute('aria-hidden', String(!open));
  $('#reader-directory-scrim').classList.toggle('hidden', !open);
  $('.reader-directory-toggle').classList.toggle('is-active', open);
}

function clearReaderPrefetch() {
  state.readerPrefetchLinks.forEach((link) => link.remove());
  state.readerPrefetchLinks = [];
}

async function preloadNextReaderChapter() {
  clearReaderPrefetch();
  const currentComicId = state.readerComic?.id;
  const next = readerChapterState().next;
  if (!next) return;
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (state.readerComic?.id !== currentComicId || $('#reader').classList.contains('hidden')) return;
    const pages = await api(`/api/comics/${next.id}/pages`).catch(() => []);
    if (state.readerComic?.id !== currentComicId || $('#reader').classList.contains('hidden')) return;
    if (pages.length) {
      state.readerPrefetchLinks = pages.slice(0, 4).map((page) => {
        const link = document.createElement('link');
        link.rel = 'prefetch';
        link.as = 'image';
        link.href = `/media/page/${next.id}/${page.index}`;
        document.head.append(link);
        return link;
      });
      return;
    }
    await readerDelay(1000);
  }
}

function updateReaderChapterNavigation() {
  const chapter = readerChapterState();
  $('#reader-chapter-prev').disabled = !chapter.previous;
  $('#reader-chapter-next').disabled = !chapter.next;
  $('#reader-chapter-prev').title = chapter.previous ? `上一话：${chapter.previous.displayName}` : '已经是第一话';
  $('#reader-chapter-next').title = chapter.next ? `下一话：${chapter.next.displayName}` : '已经是最后一话';
  $('.reader-chapter-nav').classList.toggle('hidden', !state.readerSeries);
}

function readerDelay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function stopReaderLoadingMotion() {
  clearInterval(state.readerLoadingTimer);
  state.readerLoadingTimer = null;
}

function updateReaderLoadingMessage(message) {
  const title = $('#reader-loading-title');
  if (title && message) title.textContent = message;
}

function showReaderLoading(comic, message, { preview = false } = {}) {
  const retry = $('#preview-retry');
  retry.classList.add('hidden');
  retry.onclick = null;
  stopReaderLoadingMotion();
  setActivityFocus(preview ? 'preview' : 'library', preview ? '' : comic.id, preview ? state.readerPreviewAlbumId : '');
  closeDetail();
  state.readerPendingComic = comic;
  state.readerComic = null;
  state.readerSeries = null;
  state.readerPages = [];
  const reader = $('#reader');
  reader.classList.remove('hidden', 'page-mode', 'book-mode');
  reader.classList.add('is-loading');
  reader.setAttribute('aria-hidden', 'false');
  $('#reader-title').textContent = comic.displayName;
  $('#reader-progress').textContent = '准备中';
  $('#reader-pages').innerHTML = `<div class="reader-loading-state ${preview ? 'is-preview' : ''}">
    <div class="reader-loading-visual" aria-hidden="true"><span class="loading-sheet sheet-one"></span><span class="loading-sheet sheet-two"></span><span class="loading-route"><i></i><i></i><i></i></span></div>
    <strong id="reader-loading-title">${escapeHtml(message)}</strong>
    <span class="reader-loading-steps" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
  </div>`;
  const messages = preview
    ? ['正在选取最优链路…', '正在加载章节信息…', '正在加载首批四页…']
    : [message, '正在加载前几页…', '正在加载后续页面…'];
  let index = 0;
  state.readerLoadingTimer = setInterval(() => {
    if (!$('#reader').classList.contains('is-loading')) return stopReaderLoadingMotion();
    index = (index + 1) % messages.length;
    updateReaderLoadingMessage(messages[index]);
  }, 1100);
  $('.reader-chapter-nav').classList.add('hidden');
  document.body.classList.add('reader-open');
  document.body.style.overflow = 'hidden';
  setReaderDirectory(false);
}

function showReaderLoadError(message) {
  stopReaderLoadingMotion();
  $('#reader-pages').innerHTML = `<div class="reader-loading-state is-error"><strong>暂时无法打开</strong><small>${escapeHtml(message)}</small><button type="button" class="button primary" data-action="retry-reader-pending">重新加载</button></div>`;
}

function readerPageTemplate(comic, page, preview = false) {
  const source = preview ? page.url : `/media/page/${comic.id}/${page.index}`;
  const eager = Math.abs(page.index - state.readerPageIndex) < 3 ? 'eager' : 'lazy';
  return `<div class="reader-page" data-page="${page.index}"><span class="page-number">${page.index + 1}</span><img src="${source}" loading="${eager}" alt="第 ${page.index + 1} 页"></div>`;
}

function readerStreamingSuffix(available = state.readerPages.length) {
  const expected = Math.max(0, Number(state.readerComic?.pageCount || 0));
  return expected > available ? ` · 已载 ${available}/${expected}` : '';
}

function appendReaderPages(comic, pages, { preview = state.readerPreview } = {}) {
  const known = new Set(state.readerPages.map((page) => Number(page.index)));
  const additions = pages.filter((page) => !known.has(Number(page.index)));
  state.readerPages = pages;
  if (additions.length) {
    const streamState = $('#reader-stream-state');
    const html = additions.map((page) => readerPageTemplate(comic, page, preview)).join('');
    if (streamState) streamState.insertAdjacentHTML('beforebegin', html);
    else $('#reader-pages').insertAdjacentHTML('beforeend', html);
    additions.forEach((page) => {
      const image = $(`.reader-page[data-page="${page.index}"] img`);
      image?.addEventListener('load', () => image.classList.add('loaded'), { once: true });
    });
  }
  if (state.readerResumePage !== null && pages.length > state.readerResumePage) {
    state.readerPageIndex = state.readerResumePage;
    state.readerResumePage = null;
    if (state.readerMode === 'scroll') {
      requestAnimationFrame(() => $(`.reader-page[data-page="${state.readerPageIndex}"]`)?.scrollIntoView({ block: 'start' }));
    }
  }
  if (state.readerMode === 'scroll') {
    observeReaderPages(state.readerPages.length);
    $('#reader-progress').textContent = `${state.readerPageIndex + 1} / ${state.readerPages.length}${readerStreamingSuffix()}`;
  } else {
    updatePagedReader(false);
  }
}

function previewStreamMessage(response) {
  if (response.phase) return response.phase;
  const group = Math.floor(Number(response.availablePages || 0) / 4) % 3;
  return [
    '下一组四页正在接力抵达…',
    '后台正在填充后续页面…',
    '保持阅读，后页会持续跟上…',
  ][group];
}

function updatePreviewStreamState(response) {
  const available = Number(response.availablePages || 0);
  const expected = Number(response.pageCount || 0);
  let streamState = $('#reader-stream-state');
  if (response.status === 'ready' || expected && available >= expected) {
    streamState?.classList.add('is-complete');
    setTimeout(() => streamState?.remove(), 360);
    return;
  }
  if (!streamState) {
    $('#reader-pages').insertAdjacentHTML('beforeend', '<div id="reader-stream-state" class="reader-stream-state"><span class="stream-orbit" aria-hidden="true"><i></i><i></i><i></i></span><div><strong></strong><small></small></div></div>');
    streamState = $('#reader-stream-state');
  }
  $('strong', streamState).textContent = previewStreamMessage(response);
  $('small', streamState).textContent = expected ? `已准备 ${available} / ${expected} 页 · 每四页一组送达` : `已准备 ${available} 页 · 每四页一组送达`;
  streamState.classList.toggle('is-switching', Boolean(response.phase?.includes('切换')));
}

function startPreviewStreamUpdates(comic, albumId) {
  clearTimeout(state.readerStreamTimer);
  let interval = 240;
  let failures = 0;
  const token = state.readerRequestToken;
  const active = () => token === state.readerRequestToken && state.readerPreview
    && state.readerPreviewAlbumId === albumId && !$('#reader').classList.contains('hidden');
  const showRetry = (message, reloadChapter = false) => {
    const button = $('#preview-retry');
    button.classList.remove('hidden');
    button.onclick = () => {
      button.classList.add('hidden');
      if (reloadChapter) {
        const original = findComic(state.readerReturnDetailId) || comic;
        previewOnlineComic(original, state.readerPreviewChapter);
      } else {
        startPreviewStreamUpdates(comic, albumId);
      }
    };
    toast(message, 'error', 6200);
  };
  const poll = async () => {
    if (!active()) return;
    const response = await api(`/api/online/${encodeURIComponent(albumId)}/preview`).catch(() => null);
    if (!active()) return;
    if (!response) {
      failures += 1;
      if (failures <= 3) state.readerStreamTimer = setTimeout(poll, 350 * failures);
      else showRetry('预览连接中断，可重试获取后续页面');
      return;
    }
    failures = 0;
    if (response.status === 'failed') {
      showRetry(`预览后续页面加载失败：${response.error || '未知错误'}`, true);
      return;
    }
    comic.pageCount = Math.max(Number(comic.pageCount || 0), Number(response.pageCount || 0));
    const rawPages = response.pages || [];
    const visibleCount = response.status === 'ready' || rawPages.length >= comic.pageCount
      ? rawPages.length : Math.floor(rawPages.length / 4) * 4;
    response.pages = rawPages.slice(0, visibleCount);
    if (response.pages.length > state.readerPages.length) {
      interval = 240;
      appendReaderPages(comic, response.pages || [], { preview: true });
    }
    updatePreviewStreamState(response);
    if (response.status !== 'ready' || state.readerPages.length < Number(response.pageCount || 0)) {
      interval = Math.min(500, interval + 40);
      state.readerStreamTimer = setTimeout(poll, interval);
    }
  };
  state.readerStreamTimer = setTimeout(poll, 220);
}

function startReaderStreamUpdates(comic) {
  clearTimeout(state.readerStreamTimer);
  if (state.readerPreview || !comic?.sourceId) return;
  const expected = Math.max(0, Number(comic.pageCount || 0));
  if (expected && state.readerPages.length >= expected) return;
  const comicId = comic.id;
  let idlePolls = 0;
  const poll = async () => {
    if (state.readerPreview || state.readerComic?.id !== comicId || $('#reader').classList.contains('hidden')) return;
    const pages = await api(`/api/comics/${comicId}/pages`).catch(() => []);
    if (state.readerComic?.id !== comicId) return;
    const previousCount = state.readerPages.length;
    if (pages.length >= previousCount) appendReaderPages(comic, pages);
    const total = Math.max(0, Number(comic.pageCount || 0));
    if (!total || state.readerPages.length < total) {
      const active = activeCacheTaskForComic(comic);
      idlePolls = pages.length > previousCount || active ? 0 : idlePolls + 1;
      if (idlePolls >= 4) {
        toast('后续页面缓存已暂停，可退出后再次点击继续', 'error', 5200);
        return;
      }
      state.readerStreamTimer = setTimeout(poll, 850);
    }
  };
  state.readerStreamTimer = setTimeout(poll, 650);
}

function activateReader(comic, pages, { preview = false } = {}) {
  stopReaderLoadingMotion();
  clearTimeout(state.readerStreamTimer);
  state.readerPendingComic = null;
  state.readerPreview = preview;
  setActivityFocus(preview ? 'preview' : 'library', preview ? '' : comic.id, preview ? state.readerPreviewAlbumId : '');
  state.readerComic = comic;
  favoritesUI.attach('#reader .reader-heading', comic);
  state.readerSeries = preview ? null : readerSeriesForComic(comic);
  state.readerPages = pages;
  const savedPage = Math.max(0, Number(preview ? 0 : comic.progressPage || 0));
  state.readerResumePage = !preview && savedPage >= pages.length ? savedPage : null;
  state.readerPageIndex = Math.min(savedPage, pages.length - 1);
  state.readerMode = uiStorage.getItem('jmshelf-reader-mode') || 'scroll';
  state.readerAutoMode = ['continuous', 'stepped'].includes(uiStorage.getItem('jmshelf-reader-auto-mode'))
    ? uiStorage.getItem('jmshelf-reader-auto-mode')
    : 'continuous';
  state.readerAutoPace = ['slow', 'normal', 'fast'].includes(uiStorage.getItem('jmshelf-reader-auto-pace'))
    ? uiStorage.getItem('jmshelf-reader-auto-pace')
    : 'normal';
  state.readerBookLeftForward = uiStorage.getItem('jmshelf-reader-book-left-forward') === 'true';
  closeDetail();
  $('#reader-title').textContent = preview ? `${comic.displayName} · 在线预览` : comic.displayName;
  $('#reader-pages').innerHTML = pages.map((page) => readerPageTemplate(comic, page, preview)).join('');
  $('#reader').classList.remove('hidden', 'is-loading');
  $('#reader').setAttribute('aria-hidden', 'false');
  document.body.classList.add('reader-open');
  document.body.style.overflow = 'hidden';
  $$('#reader-pages img').forEach((image) => image.addEventListener('load', () => image.classList.add('loaded'), { once: true }));
  renderReaderDirectory();
  updateReaderChapterNavigation();
  setReaderDirectory(false);
  setReaderMode(state.readerMode, false);
  if (!preview) {
    preloadNextReaderChapter();
    startReaderStreamUpdates(comic);
  } else if (state.readerPreviewAlbumId) {
    updatePreviewStreamState({
      status: Number(comic.pageCount || 0) > 0 && pages.length >= Number(comic.pageCount || 0) ? 'ready' : 'loading',
      availablePages: pages.length,
      pageCount: comic.pageCount,
      phase: '首批页面已就绪，后续继续加载…',
    });
    startPreviewStreamUpdates(comic, state.readerPreviewAlbumId);
  }
}

async function waitForPrioritizedCache(comic, token, taskIds) {
  for (let attempt = 0; attempt < 900; attempt += 1) {
    if (token !== state.readerRequestToken || $('#reader').classList.contains('hidden')) return;
    const pages = await api(`/api/comics/${comic.id}/pages`).catch(() => []);
    if (pages.length) {
      const fresh = await api(`/api/comics/${comic.id}`).catch(() => comic);
      Object.assign(comic, fresh);
      api(`/api/comics/${comic.id}/read`, { method: 'POST' }).then((recorded) => {
        comic.readCount = recorded.readCount;
        comic.lastReadAt = recorded.lastReadAt;
      }).catch(() => {});
      if (token === state.readerRequestToken) activateReader(comic, pages);
      return;
    }
    const snapshot = await api('/api/caches').catch(() => null);
    const failed = (snapshot?.items || []).find((task) => taskIds.has(String(task.id)) && task.status === 'failed');
    if (failed) throw new Error(failed.error || '缓存失败');
    await readerDelay(850);
  }
  throw new Error('缓存等待时间过长，请稍后重试');
}

async function openReader(comic = state.activeComic) {
  if (!comic) return;
  stopReaderAutoScroll();
  clearTimeout(state.readerStreamTimer);
  const token = ++state.readerRequestToken;
  const previousWasPreview = state.readerPreview;
  const previousPreviewAlbumId = state.readerPreviewAlbumId;
  state.readerReturnDetailId = null;
  state.readerPreviewAlbumId = '';
  if (previousWasPreview && previousPreviewAlbumId) cancelOnlinePreview(previousPreviewAlbumId);
  try {
    if (state.readerComic && !previousWasPreview && state.readerComic.id !== comic.id && state.readerResumePage === null) {
      clearTimeout(state.readerProgressTimer);
      state.readerComic.progressPage = state.readerPageIndex;
      state.readerComic.lastReadAt = new Date().toISOString();
      await api(`/api/comics/${state.readerComic.id}/progress`, {
        method: 'PUT',
        body: { page: state.readerPageIndex }
      }).catch(() => {});
    }
    state.readerPreview = false;
    const pages = await api(`/api/comics/${comic.id}/pages`);
    if (!pages.length) {
      if (comic.sourceId && (!comic.rootPath || comic.storageKind === 'cache' || comic.storageKind === 'remote')) {
        showReaderLoading(comic, '正在优先加载这一话…');
        const queued = await cacheComics([comic], { notify: false, priority: true });
        const taskIds = new Set((queued.tasks || []).map((task) => String(task.id)));
        await waitForPrioritizedCache(comic, token, taskIds);
        return;
      }
      return toast('尚未关联可阅读的本地图片', 'error');
    }
    if (comic.sourceId && Number(comic.pageCount || 0) > pages.length) {
      cacheComics([comic], { notify: false, priority: true }).catch(() => {});
    }
    api(`/api/comics/${comic.id}/read`, { method: 'POST' }).then((recorded) => {
      comic.readCount = recorded.readCount;
      comic.lastReadAt = recorded.lastReadAt;
    }).catch(() => {});
    if (token === state.readerRequestToken) activateReader(comic, pages);
  } catch (error) {
    if (token === state.readerRequestToken && !$('#reader').classList.contains('hidden')) showReaderLoadError(error.message);
    toast(error.message, 'error');
  }
}

async function previewOnlineComic(comic = state.activeComic, chapter = null) {
  if (!comic?.sourceId) return;
  const token = ++state.readerRequestToken;
  const albumId = String(comic.favoriteAlbumId || comic.sourceId);
  const chapterId = String(chapter?.sourceId || '');
  const readerComic = chapter ? {
    ...comic,
    displayName: chapter.title || `${comic.displayName} · 第 ${chapter.chapterIndex || ''} 话`,
    title: chapter.title || comic.title,
    previewChapterId: chapterId,
  } : comic;
  state.readerReturnDetailId = comic.id;
  state.readerPreview = true;
  state.readerPreviewAlbumId = albumId;
  state.readerPreviewChapter = chapter;
  showReaderLoading(readerComic, '正在选取最优链路…', { preview: true });
  try {
    let preview = await api(`/api/online/${encodeURIComponent(albumId)}/preview`, {
      method: 'POST',
      body: { chapterId },
    });
    let wait = 100;
    while (preview.status === 'loading' && !(preview.pages || []).length) {
      await readerDelay(wait);
      if (token !== state.readerRequestToken || $('#reader').classList.contains('hidden')) return;
      let failure;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          preview = await api(`/api/online/${encodeURIComponent(albumId)}/preview`);
          failure = null;
          break;
        } catch (error) {
          failure = error;
          if (attempt < 2) await readerDelay(350 * (attempt + 1));
          if (token !== state.readerRequestToken) return;
        }
      }
      if (failure) throw failure;
      updateReaderLoadingMessage(preview.phase || '正在加载首批四页…');
      wait = Math.min(220, wait + 20);
    }
    if (preview.status === 'failed') throw new Error(preview.error || '在线预览加载失败');
    if (!(preview.pages || []).length) throw new Error('在线预览暂时没有可阅读页面');
    if (token !== state.readerRequestToken || $('#reader').classList.contains('hidden')) return;
    readerComic.pageCount = Number(preview.pageCount || readerComic.pageCount || 0);
    activateReader(readerComic, preview.pages || [], { preview: true });
  } catch (error) {
    if (token === state.readerRequestToken) showReaderLoadError(error.message);
    toast(`预览读取失败：${error.message}`, 'error', 6200);
  }
}

async function switchReaderChapter(directionOrId) {
  let target = null;
  if (typeof directionOrId === 'string') {
    target = state.readerSeries?.members.find((comic) => comic.id === directionOrId) || null;
  } else {
    const chapter = readerChapterState();
    target = directionOrId < 0 ? chapter.previous : chapter.next;
  }
  if (!target || target.id === state.readerComic?.id) return;
  setReaderDirectory(false);
  await openReader(target);
}

function saveReaderProgress(page, delay = 250) {
  if (!state.readerComic || state.readerPreview || state.readerResumePage !== null) return;
  const comicId = state.readerComic.id;
  state.readerComic.progressPage = page;
  state.readerComic.lastReadAt = new Date().toISOString();
  clearTimeout(state.readerProgressTimer);
  state.readerProgressTimer = setTimeout(() => {
    api(`/api/comics/${comicId}/progress`, { method: 'PUT', body: { page } }).catch(() => {});
  }, delay);
}

function observeReaderPages(total) {
  state.readerObserver?.disconnect();
  state.readerObserver = new IntersectionObserver((entries) => {
    const visible = entries.filter((entry) => entry.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
    if (!visible || !state.readerComic) return;
    const page = Number(visible.target.dataset.page);
    state.readerPageIndex = page;
    $('#reader-progress').textContent = `${page + 1} / ${total}${readerStreamingSuffix(total)}`;
    saveReaderProgress(page, 600);
  }, { root: $('#reader'), threshold: [0.35, 0.65] });
  $$('.reader-page').forEach((page) => state.readerObserver.observe(page));
}

function updateReaderAutoControls() {
  const toggle = $('#reader-auto-toggle');
  const toggleIcon = $('.icon', toggle);
  $('#reader-auto-mode').value = state.readerAutoMode;
  $('#reader-auto-pace').value = state.readerAutoPace;
  $('#reader-auto-settings').classList.toggle('is-active', state.readerAutoSettingsOpen);
  $('#reader-auto-settings').setAttribute('aria-expanded', String(state.readerAutoSettingsOpen));
  $('#reader-auto-popover').classList.toggle('hidden', !state.readerAutoSettingsOpen);
  toggle.classList.toggle('is-active', state.readerAutoRunning);
  toggle.setAttribute('aria-pressed', String(state.readerAutoRunning));
  toggle.setAttribute('title', state.readerAutoRunning ? '暂停自动滑动' : '开始自动滑动');
  toggleIcon.classList.toggle('icon-play', !state.readerAutoRunning);
  toggleIcon.classList.toggle('icon-pause', state.readerAutoRunning);
  $('#reader-auto-label').textContent = state.readerAutoRunning ? '暂停' : '自动';
}

function stopReaderAutoScroll(notify = false) {
  const wasRunning = state.readerAutoRunning;
  state.readerAutoRunning = false;
  state.readerAutoLastFrame = 0;
  state.readerAutoPosition = null;
  if (state.readerAutoFrame !== null) cancelAnimationFrame(state.readerAutoFrame);
  clearTimeout(state.readerAutoTimer);
  state.readerAutoFrame = null;
  state.readerAutoTimer = null;
  updateReaderAutoControls();
  if (notify && wasRunning) toast('自动滑动已暂停');
}

function readerScrollLimit() {
  const reader = $('#reader');
  return Math.max(0, reader.scrollHeight - reader.clientHeight);
}

function finishReaderAutoScroll() {
  stopReaderAutoScroll();
  toast('已到本章末尾');
}

function runContinuousReaderAutoScroll(timestamp) {
  if (!state.readerAutoRunning || state.readerMode !== 'scroll' || state.readerAutoMode !== 'continuous') return;
  const reader = $('#reader');
  const limit = readerScrollLimit();
  if (reader.scrollTop >= limit - 1) return finishReaderAutoScroll();
  if (!state.readerAutoLastFrame) state.readerAutoLastFrame = timestamp;
  const elapsed = Math.min(100, timestamp - state.readerAutoLastFrame);
  state.readerAutoLastFrame = timestamp;
  if (state.readerAutoPosition === null) state.readerAutoPosition = reader.scrollTop;
  state.readerAutoPosition = Math.min(limit, state.readerAutoPosition + READER_AUTO_SPEEDS[state.readerAutoPace] * elapsed / 1000);
  reader.scrollTop = Math.floor(state.readerAutoPosition);
  state.readerAutoFrame = requestAnimationFrame(runContinuousReaderAutoScroll);
}

function scheduleSteppedReaderAutoScroll(delay = 350) {
  clearTimeout(state.readerAutoTimer);
  state.readerAutoTimer = setTimeout(() => {
    if (!state.readerAutoRunning || state.readerMode !== 'scroll' || state.readerAutoMode !== 'stepped') return;
    const reader = $('#reader');
    const limit = readerScrollLimit();
    if (reader.scrollTop >= limit - 1) return finishReaderAutoScroll();
    const distance = Math.max(240, Math.round(reader.clientHeight - 28));
    reader.scrollTo({ top: Math.min(limit, reader.scrollTop + distance), behavior: 'smooth' });
    scheduleSteppedReaderAutoScroll(READER_AUTO_PAUSES[state.readerAutoPace]);
  }, delay);
}

function startReaderAutoScroll() {
  if (state.readerMode !== 'scroll') return toast('自动滑动仅在连续滑动模式可用', 'error');
  if (readerScrollLimit() <= 1) return toast('当前页面无需滑动', 'error');
  state.readerAutoRunning = true;
  state.readerAutoLastFrame = 0;
  state.readerAutoPosition = $('#reader').scrollTop;
  updateReaderAutoControls();
  if (state.readerAutoMode === 'continuous') {
    state.readerAutoFrame = requestAnimationFrame(runContinuousReaderAutoScroll);
  } else {
    scheduleSteppedReaderAutoScroll();
  }
}

function toggleReaderAutoScroll() {
  if (state.readerAutoRunning) stopReaderAutoScroll();
  else startReaderAutoScroll();
}

function setReaderAutoSettings(open) {
  state.readerAutoSettingsOpen = Boolean(open);
  updateReaderAutoControls();
}

function restartReaderAutoScrollIfNeeded(update) {
  const wasRunning = state.readerAutoRunning;
  stopReaderAutoScroll();
  update();
  updateReaderAutoControls();
  if (wasRunning) startReaderAutoScroll();
}

function setReaderAutoMode(mode) {
  restartReaderAutoScrollIfNeeded(() => {
    state.readerAutoMode = mode === 'stepped' ? 'stepped' : 'continuous';
    uiStorage.setItem('jmshelf-reader-auto-mode', state.readerAutoMode);
  });
}

function setReaderAutoPace(pace) {
  restartReaderAutoScrollIfNeeded(() => {
    state.readerAutoPace = ['slow', 'fast'].includes(pace) ? pace : 'normal';
    uiStorage.setItem('jmshelf-reader-auto-pace', state.readerAutoPace);
  });
}

function updateReaderBookDirection() {
  const reverseActive = state.readerMode === 'book' && state.readerBookLeftForward;
  const button = $('#reader-book-direction');
  const buttonIcon = $('.icon', button);
  const previousIcon = $('.reader-prev .icon');
  const nextIcon = $('.reader-next .icon');
  $('#reader').classList.toggle('book-left-forward', reverseActive);
  button.setAttribute('aria-pressed', String(state.readerBookLeftForward));
  button.setAttribute('title', state.readerBookLeftForward ? '当前为左页前进，点击切换' : '当前为右页前进，点击切换');
  button.querySelector('span:last-child').textContent = state.readerBookLeftForward ? '左页前进' : '右页前进';
  buttonIcon.classList.toggle('icon-arrow-left', state.readerBookLeftForward);
  buttonIcon.classList.toggle('icon-arrow-right', !state.readerBookLeftForward);
  previousIcon.classList.toggle('icon-arrow-left', !reverseActive);
  previousIcon.classList.toggle('icon-arrow-right', reverseActive);
  nextIcon.classList.toggle('icon-arrow-right', !reverseActive);
  nextIcon.classList.toggle('icon-arrow-left', reverseActive);
}

function toggleReaderBookDirection() {
  state.readerBookLeftForward = !state.readerBookLeftForward;
  uiStorage.setItem('jmshelf-reader-book-left-forward', String(state.readerBookLeftForward));
  updateReaderBookDirection();
  if (state.readerMode === 'book') updatePagedReader(false);
}

function updatePagedReader(save = true) {
  const total = state.readerPages.length;
  if (!total) return;
  const isBook = state.readerMode === 'book';
  if (isBook) state.readerPageIndex = Math.floor(state.readerPageIndex / 2) * 2;
  state.readerPageIndex = Math.max(0, Math.min(state.readerPageIndex, total - 1));
  const secondPage = isBook && state.readerPageIndex + 1 < total ? state.readerPageIndex + 1 : null;
  $$('.reader-page').forEach((page) => page.classList.remove('is-current', 'spread-left', 'spread-right'));
  const first = $(`.reader-page[data-page="${state.readerPageIndex}"]`);
  const firstSide = state.readerBookLeftForward ? 'spread-right' : 'spread-left';
  const secondSide = state.readerBookLeftForward ? 'spread-left' : 'spread-right';
  first?.classList.add('is-current', ...(isBook ? [firstSide] : []));
  if (secondPage !== null) $(`.reader-page[data-page="${secondPage}"]`)?.classList.add('is-current', secondSide);
  $('#reader-progress').textContent = secondPage === null
    ? `${state.readerPageIndex + 1} / ${total}${readerStreamingSuffix(total)}`
    : `${state.readerPageIndex + 1}–${secondPage + 1} / ${total}${readerStreamingSuffix(total)}`;
  $('.reader-prev').disabled = state.readerPageIndex <= 0;
  $('.reader-next').disabled = isBook ? state.readerPageIndex + 2 >= total : state.readerPageIndex + 1 >= total;
  if (save) saveReaderProgress(state.readerPageIndex);
}

function setReaderMode(mode, savePreference = true) {
  stopReaderAutoScroll();
  state.readerMode = ['scroll', 'page', 'book'].includes(mode) ? mode : 'scroll';
  if (savePreference) uiStorage.setItem('jmshelf-reader-mode', state.readerMode);
  $$('.reader-mode-button').forEach((button) => {
    const active = button.dataset.readerMode === state.readerMode;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  $('#reader').classList.toggle('page-mode', state.readerMode === 'page');
  $('#reader').classList.toggle('book-mode', state.readerMode === 'book');
  $('#reader-width-control').classList.toggle('hidden', state.readerMode !== 'scroll');
  $('#reader-auto-controls').classList.toggle('hidden', state.readerMode !== 'scroll');
  $('#reader-book-direction').classList.toggle('hidden', state.readerMode !== 'book');
  updateReaderBookDirection();
  const firstPageButton = $('[data-action="reader-top"]');
  firstPageButton.title = state.readerMode === 'scroll' ? '回到顶部' : '第一页';
  firstPageButton.setAttribute('aria-label', firstPageButton.title);
  $('span:last-child', firstPageButton).textContent = firstPageButton.title;
  state.readerObserver?.disconnect();
  if (state.readerMode === 'scroll') {
    $$('.reader-page').forEach((page) => page.classList.remove('is-current', 'spread-left', 'spread-right'));
    observeReaderPages(state.readerPages.length);
    requestAnimationFrame(() => {
      const target = $(`.reader-page[data-page="${state.readerPageIndex}"]`);
      if (target && state.readerPageIndex > 0) target.scrollIntoView({ block: 'start' });
      else $('#reader').scrollTop = 0;
    });
  } else {
    $('#reader').scrollTop = 0;
    updatePagedReader(false);
  }
}

function turnReaderPage(direction) {
  state.readerResumePage = null;
  if (state.readerMode === 'scroll') return;
  const step = state.readerMode === 'book' ? 2 : 1;
  const previousPage = state.readerPageIndex;
  state.readerPageIndex += direction * step;
  updatePagedReader();
  if (state.readerPageIndex === previousPage) {
    if (direction > 0 && readerChapterState().next) switchReaderChapter(1);
    else if (direction < 0 && readerChapterState().previous) switchReaderChapter(-1);
    return;
  }
  const reader = $('#reader');
  clearTimeout(state.readerTurnTimer);
  reader.classList.remove('turn-forward', 'turn-backward');
  void reader.offsetWidth;
  const visuallyForward = state.readerMode === 'book' && state.readerBookLeftForward ? direction < 0 : direction > 0;
  reader.classList.add(visuallyForward ? 'turn-forward' : 'turn-backward');
  state.readerTurnTimer = setTimeout(() => reader.classList.remove('turn-forward', 'turn-backward'), 380);
}

function readerToFirstPage() {
  state.readerResumePage = null;
  if (state.readerMode === 'scroll') $('#reader').scrollTo({ top: 0, behavior: 'smooth' });
  else {
    state.readerPageIndex = 0;
    updatePagedReader();
  }
}

function closeReader() {
  const returnDetailId = state.readerReturnDetailId;
  const previewAlbumId = state.readerPreview ? state.readerPreviewAlbumId : '';
  state.readerReturnDetailId = null;
  state.readerRequestToken += 1;
  stopReaderAutoScroll();
  state.readerObserver?.disconnect();
  clearTimeout(state.readerProgressTimer);
  clearTimeout(state.readerStreamTimer);
  clearTimeout(state.readerTurnTimer);
  stopReaderLoadingMotion();
  if (state.readerComic && !state.readerPreview && state.readerResumePage === null) {
    const comic = state.readerComic;
    comic.progressPage = state.readerPageIndex;
    comic.lastReadAt = new Date().toISOString();
    api(`/api/comics/${comic.id}/progress`, { method: 'PUT', body: { page: state.readerPageIndex } })
      .catch(() => {})
      .finally(() => Promise.all([loadLibrary(), loadSeries()]).catch(() => {}));
  }
  clearReaderPrefetch();
  setReaderDirectory(false);
  $('#reader').classList.remove('turn-forward', 'turn-backward', 'is-loading');
  $('#reader').classList.add('hidden');
  $('#reader').setAttribute('aria-hidden', 'true');
  document.body.classList.remove('reader-open');
  document.body.style.overflow = '';
  state.readerComic = null;
  state.readerPendingComic = null;
  state.readerPreview = false;
  state.readerPreviewAlbumId = '';
  state.readerSeries = null;
  state.readerPages = [];
  state.readerResumePage = null;
  if (previewAlbumId) cancelOnlinePreview(previewAlbumId);
  setActivityFocus(state.activeCollection === 'jm-online' ? 'online' : 'library');
  if (returnDetailId) requestAnimationFrame(() => showDetail(returnDetailId));
}

function panicHideApp() {
  if (panicHideInFlight) return;
  panicHideInFlight = true;
  if (state.readerComic && !state.readerPreview) {
    clearTimeout(state.readerProgressTimer);
    state.readerComic.progressPage = state.readerPageIndex;
    state.readerComic.lastReadAt = new Date().toISOString();
    api(`/api/comics/${state.readerComic.id}/progress`, { method: 'PUT', body: { page: state.readerPageIndex } }).catch(() => {});
  }
  api('/api/window/to-tray', { method: 'POST' })
    .catch((error) => toast(error.message, 'error'))
    .finally(() => setTimeout(() => { panicHideInFlight = false; }, 450));
}

let editingSeries = null
let seriesMembersLocked = false
let seriesById = new Map()

function seriesThumb(comic) {
  const src = comic.coverPath ? comicCoverUrl(comic) : comic.sourceId ? '/media/source-cover/' + encodeURIComponent(comic.sourceId) : ''
  return '<span class="series-mini-cover">' + (src ? '<img loading="lazy" decoding="async" alt="" src="' + escapeHtml(src) + '">' : icon('book')) + '</span>'
}

function renderSeriesCandidates() {
  const term = $('#series-search').value.trim().normalize('NFKC').toLowerCase()
  const rows = state.seriesCandidateComics.filter(c => !term ||
    [c.displayName,c.title,...(c.authors || []),'JM'+(c.sourceId || '')].join(' ').normalize('NFKC').toLowerCase().includes(term))
  $('#series-available').textContent = rows.length + ' 本'
  $('#series-match-count').textContent = rows.length
  $('#series-candidate-list').innerHTML = rows.map(c => {
    const meta = [c.sourceId && 'JM'+c.sourceId, c.authors?.join(' / '), c.pageCount && c.pageCount+' 页'].filter(Boolean).join(' · ')
    return `<button type="button" class="series-candidate" data-action="select-series-comic" data-comic-id="${escapeHtml(c.id)}" title="${escapeHtml(c.displayName)}">
      ${seriesThumb(c)}<span><strong>${escapeHtml(c.displayName)}</strong><small>${escapeHtml(meta || '单行本')}</small></span><b></b>
    </button>`
  }).join('') || '<p class="series-empty">'+(term ? '没有匹配的单行本' : '暂无可选单行本')+'</p>'
  $('#series-candidate-list').scrollTop = 0
  markSeriesSelection()
}

function markSeriesSelection() {
  const places = new Map(state.seriesSelection.map((id,i)=>[id,i+1]))
  for (const button of $$('#series-candidate-list button')) {
    const place = places.get(button.dataset.comicId)
    if (button.dataset.place === String(place || 0)) continue
    button.dataset.place = place || 0
    button.setAttribute('aria-pressed',String(!!place))
    button.classList.toggle('is-selected',!!place)
    $('b',button).innerHTML = place || icon('plus')
  }
}

function renderSeriesBuilder() {
  const count = state.seriesSelection.length
  $('#series-selected-count').textContent = count
  $('#series-summary').textContent = seriesMembersLocked ? '当前仅可改名' : count < 2 ? '还需选择 ' + (2-count) + ' 本' : '已选 ' + count + ' 本'
  $('#series-name').placeholder = seriesById.get(state.seriesSelection[0])?.seriesTitle || seriesById.get(state.seriesSelection[0])?.displayName || '留空时使用第一本的名称'
  $('#series-builder-form button[type="submit"]').disabled = !seriesMembersLocked && count<2
  markSeriesSelection()
  $('#series-selected-list').innerHTML = state.seriesSelection.map((id,i)=>{
    const comic=seriesById.get(id)
    if (!comic) return ''
    return `<div class="series-order-slot" data-member="${escapeHtml(id)}">
      <button type="button" class="series-remove" data-action="remove-series-selection" data-comic-id="${escapeHtml(id)}" aria-label="移出系列" title="移出系列">${icon('trash')}<span>移出</span></button>
      <div class="series-selected-item">
        <span class="series-order">${i+1}</span>${seriesThumb(comic)}
        <strong title="${escapeHtml(comic.displayName)}">${escapeHtml(comic.displayName)}</strong>
        <span class="series-order-actions">
          <button type="button" class="series-grip" aria-label="拖动排序，或按上下方向键" title="拖动排序">${icon('menu')}</button>
        </span>
      </div></div>`
  }).join('') || '<p class="series-empty">选中后，可在这里调整顺序</p>'
}

function seriesPane(pane) {
  $('#series-builder-form').dataset.pane = pane
  for (const button of $$('.series-tabs button')) button.setAttribute('aria-pressed',String(button.dataset.pane===pane))
}
for (const button of $$('.series-tabs button')) button.addEventListener('click',()=>seriesPane(button.dataset.pane))
$('#series-search').addEventListener('input',renderSeriesCandidates)
$('#series-search').addEventListener('keydown',event=>{if (event.key==='Enter') event.preventDefault()})

async function openSeriesBuilder(preselectedComicId = null, editId = null) {
  try {
    const [comics, groups] = await Promise.all([api('/api/comics'),api('/api/library-series')])
    const editing = groups.find(group=>group.id===editId)
    if (editId && editing?.kind!=='custom') return toast('未找到自建系列','error')
    const used = new Set(groups.filter(group=>group.id!==editId && group.displayAsSeries!==false).flatMap(group=>group.memberIds))
    const selected = new Set(editing?.memberIds || [])
    state.seriesCandidateComics = comics.filter(visibleComic).filter(c=>selected.has(c.id)||!used.has(c.id))
    seriesById = new Map(state.seriesCandidateComics.map(c=>[c.id,c]))
    editingSeries = editing || null
    seriesMembersLocked = [...selected].some(id=>!seriesById.has(id))
    if (seriesById.has(preselectedComicId)) selected.add(preselectedComicId)
    state.seriesSelection = [...selected]
    $('#series-name').value = editing?.customName || ''
    $('#series-search').value = ''
    $('#series-builder-title').textContent = editing ? '编辑系列' : '新建系列'
    $('#series-builder-form button[type="submit"]').textContent = editing ? '保存修改' : '创建系列'
    $('#series-builder-form').classList.toggle('name-only',seriesMembersLocked)
    $('#series-builder-status').textContent = seriesMembersLocked ? '部分作品在当前分级下不可见，已保留原有成员和顺序。' : ''
    $('#series-builder-status').classList.toggle('hidden',!seriesMembersLocked)
    seriesPane(editing ? 'order' : 'pick')
    renderSeriesCandidates()
    renderSeriesBuilder()
    $('#series-selected-list').scrollTop = 0
    if (editing) closeModal('series-dialog')
    openModal('series-builder-dialog')
  } catch (error) { toast(error.message,'error') }
}

function selectSeriesComic(id) {
  if (state.seriesSelection.includes(id)) return removeSeriesSelection(id)
  state.seriesSelection.push(id)
  renderSeriesBuilder()
  const list = $('#series-selected-list')
  list.scrollTop = list.scrollHeight
}

function removeSeriesSelection(id) {
  state.seriesSelection = state.seriesSelection.filter(item=>item!==id)
  renderSeriesBuilder()
}

const orderList = $('#series-selected-list')
let reordering = null

function saveSeriesOrder(id) {
  state.seriesSelection = [...orderList.children].map(row=>row.dataset.member)
  renderSeriesBuilder()
  const grip = orderList.children[state.seriesSelection.indexOf(id)]?.querySelector('.series-grip')
  grip?.focus({preventScroll:true})
  grip?.scrollIntoView({block:'nearest'})
}

function positionSeriesRow() {
  const drag = reordering
  const bounds = orderList.getBoundingClientRect()
  const center = Math.min(bounds.bottom,Math.max(bounds.top,drag.y-drag.offset))
  drag.row.style.transform = ''
  const other = [...orderList.children].filter(el=>el!==drag.row)
  const before = other.find(el=>{
    const rect=el.getBoundingClientRect()
    return center < rect.top + rect.height/2
  }) || null
  if (before!==drag.row.nextElementSibling) orderList.insertBefore(drag.row,before)
  const rect=drag.row.getBoundingClientRect()
  drag.row.style.transform = 'translateY('+(center-rect.top-rect.height/2)+'px)'
  const edge=Math.min(46,bounds.height/4)
  const speed=Math.max(-14,Math.min(14, (Math.min(0,drag.y-bounds.top-edge)+Math.max(0,drag.y-bounds.bottom+edge))*.32))
  if (speed && !drag.frame) {
    drag.frame=requestAnimationFrame(()=>{
      drag.frame=0
      const top=orderList.scrollTop
      orderList.scrollTop+=speed
      if(orderList.scrollTop!==top) positionSeriesRow()
    })
  }
}

orderList.addEventListener('pointerdown',event=>{
  const grip=event.target.closest('.series-grip')
  if (!grip || !event.isPrimary || event.button!==0 || reordering) return
  event.preventDefault()
  const row=grip.closest('.series-order-slot')
  const rect=row.getBoundingClientRect()
  reordering={row,pointer:event.pointerId,y:event.clientY,offset:event.clientY-rect.top-rect.height/2,frame:0}
  orderList.setPointerCapture(event.pointerId)
  orderList.classList.add('is-sorting')
  row.classList.add('dragging')
})
orderList.addEventListener('pointermove',event=>{
  if (event.pointerId!==reordering?.pointer) return
  reordering.y=event.clientY
  positionSeriesRow()
})
function finishSeriesDrag(event) {
  if (!reordering || (event.pointerId!=null && event.pointerId!==reordering.pointer)) return
  const drag=reordering
  reordering=null
  cancelAnimationFrame(drag.frame)
  orderList.classList.remove('is-sorting')
  if(orderList.hasPointerCapture(drag.pointer)) orderList.releasePointerCapture(drag.pointer)
  if(event.type==='pointerup') saveSeriesOrder(drag.row.dataset.member)
  else renderSeriesBuilder()
}
for (const type of ['pointerup','pointercancel','lostpointercapture']) orderList.addEventListener(type,finishSeriesDrag)
window.addEventListener('blur',finishSeriesDrag)
orderList.addEventListener('keydown',event=>{
  if(reordering || !event.target.closest('.series-grip') || !['ArrowUp','ArrowDown'].includes(event.key)) return
  event.preventDefault()
  const row=event.target.closest('.series-order-slot')
  if(event.key==='ArrowUp' && row.previousElementSibling) row.previousElementSibling.before(row)
  if(event.key==='ArrowDown' && row.nextElementSibling) row.nextElementSibling.after(row)
  saveSeriesOrder(row.dataset.member)
})


async function createSeries(event) {
  event.preventDefault()
  const submit = $('#series-builder-form button[type="submit"]')
  if (submit.disabled) return
  const editing = editingSeries
  const body = {name:$('#series-name').value.trim()}
  if (!seriesMembersLocked && (!editing || JSON.stringify(editing.memberIds)!==JSON.stringify(state.seriesSelection))) body.comicIds = [...state.seriesSelection]
  setBusy(submit,true,'保存中…')
  try {
    const result = await api('/api/library-series'+(editing ? '/'+editing.id : ''),{method:editing?'PATCH':'POST',body})
    closeModal('series-builder-dialog')
    await Promise.all([loadSeries(),loadCollections(),loadLibrary()])
    if (editing) showSeries(result.id)
    toast(editing ? '系列已更新' : '系列已创建')
  } catch (error) {
    $('#series-builder-status').textContent = error.message
    $('#series-builder-status').classList.remove('hidden')
  } finally { setBusy(submit,false) }
}

function chapterSummary(comic) {
  return [
    comic.sourceId && 'JM' + escapeHtml(comic.sourceId),
    comic.pageCount > 0 && comic.pageCount + ' 页',
    comic.lastReadAt && `读到 ${Number(comic.progressPage || 0) + 1} 页`,
  ].filter(Boolean).join(' · ');
}

function showSeries(seriesId, { preserveScroll = false } = {}) {
  const series = state.series.find((item) => item.id === seriesId);
  if (!series) return;
  const isSourceSeries = series.kind === 'source' || Boolean(series.isSourceSeries);
  const chapterScroll = $('#series-chapter-scroll');
  const previousList = $('.source-series-chapter-list', chapterScroll) || chapterScroll;
  const scrollTop = preserveScroll && state.activeSeries?.id === seriesId ? previousList.scrollTop : 0;
  state.activeSeries = series;
  const resume = seriesResumeComic(series);
  const latest = series.members.at(-1);
  $('#series-title').textContent = series.displayName;
  $('#series-title').title = series.displayName;
  $('.series-view-card').classList.toggle('is-source-series', isSourceSeries);
  const updateCount = Number(series.updateAvailableCount || 0);
  const checkLabel = seriesCheckLabel(series.lastCheckedAt);
  $('#series-subtitle').textContent = isSourceSeries
    ? (series.members.length > 1 ? `${series.members.length} P · 点击右侧分 P 直接阅读` : '点击章节直接阅读')
    : (resume ? seriesResumeLabel(series, resume) : '选择一本查看详情');
  const updateStatus = $('#series-update-status');
  updateStatus.title = series.updateError || '';
  updateStatus.classList.toggle('hidden', !series.updateSupported);
  updateStatus.classList.toggle('has-update', updateCount > 0);
  updateStatus.classList.toggle('has-error', Boolean(series.updateError));
  if (series.updateSupported) {
    if (updateCount) {
      updateStatus.innerHTML = `${icon('refresh')}<span><strong>发现 ${updateCount} 话更新</strong><small>${escapeHtml(checkLabel)} · 正在自动更新，失败时可点击重试</small></span>`;
    } else if (series.updateError) {
      updateStatus.innerHTML = `${icon('close')}<span><strong>上次检查失败</strong><small>${escapeHtml(series.updateError)}</small></span>`;
    } else {
      updateStatus.innerHTML = `${icon('tick')}<span><strong>启动及每日检查</strong><small>${escapeHtml(checkLabel)} · 当前没有发现新话</small></span>`;
    }
  }
  if (isSourceSeries && series.updateSupported && series.members.length > 1 && latest) {
    updateStatus.insertAdjacentHTML('beforeend', `<span class="series-latest-info"><small>最新话</small><strong>P${escapeHtml(latest.chapterIndex || series.members.length)} · ${escapeHtml(latest.displayName)}</strong></span>`);
  }
  const refreshButton = $('#series-refresh');
  refreshButton.classList.toggle('hidden', !series.updateSupported);
  refreshButton.dataset.seriesId = series.id;
  const refreshLabel = updateCount ? '更新 ' + updateCount + ' 话' : '检查更新';
  refreshButton.innerHTML = icon(updateCount ? 'download' : 'refresh');
  refreshButton.title = refreshLabel;
  refreshButton.setAttribute('aria-label', refreshLabel);
  $('#series-footer').classList.remove('hidden');
  $('.series-more').open = false;
  const continueButton = $('#series-continue-reading');
  continueButton.dataset.seriesId = series.id;
  continueButton.disabled = !resume;
  continueButton.querySelector('span:last-child').textContent = resume?.lastReadAt ? '继续上次阅读' : '从第一话开始';
  $('#series-edit').classList.toggle('hidden', isSourceSeries);
  $('#series-dissolve').classList.toggle('hidden', isSourceSeries);
  $('.series-more').classList.toggle('hidden', !isSourceSeries);
  const mainDetail = $('.series-more [data-action="show-series-comic-detail"]');
  mainDetail.dataset.comicId = series.members[0]?.id || '';
  mainDetail.disabled = !mainDetail.dataset.comicId;
  continueButton.classList.remove('hidden');
  $('.series-more [data-action="dissolve-series"] span:last-child').textContent = '移除书库';
  const bookList = $('#series-book-list');
  bookList.classList.toggle('is-source-series', isSourceSeries);
  if (isSourceSeries) {
    const cover = series.members[0];
    const tags = seriesChips(cover);
    enrichLibrary(cover, () => {
      if (state.activeSeries?.id === series.id && bookList.querySelector('.series-chips'))
        bookList.querySelector('.series-chips').innerHTML = seriesChips(cover);
    });
    bookList.innerHTML = `<div class="source-series-hero">
      <div class="source-series-hero-cover">${series.members.length > 1 ? `<span>${series.members.length} P</span>` : ''}</div>
      <div class="source-series-hero-info"><strong>JM${escapeHtml(series.sourceSeriesId || cover?.seriesId || cover?.sourceId || '')}</strong><div class="series-chips">${tags}</div></div>
    </div><div class="source-series-chapter-list">${series.members.map((comic, index) => `<button type="button" class="source-series-chapter ${comic.id === resume?.id && comic.lastReadAt ? 'is-resume-chapter' : comic.lastReadAt && comic.pageCount > 0 && comic.progressPage + 1 >= comic.pageCount ? 'is-read-chapter' : ''}" data-action="read-source-series-comic" data-comic-id="${comic.id}" style="--reveal-index:${index}">
      ${series.members.length > 1 ? `<b>P${escapeHtml(comic.chapterIndex || index + 1)}</b>` : ''}<span><strong>${escapeHtml(comic.displayName)}</strong><small>${chapterSummary(comic)}</small></span>${icon(comic.lastReadAt ? 'bookmark' : 'arrow-right')}
    </button>`).join('')}</div>`;
    libraryCover(bookList.querySelector('.source-series-hero-cover'), cover,
      series.sourceSeriesId || cover?.seriesId, series.displayName + ' 的默认封面');
  } else {
    bookList.innerHTML = series.members.map((comic, index) => `<div class="custom-volume">
      <button type="button" class="series-book-entry" data-action="show-series-comic-detail" data-comic-id="${comic.id}">
        <span class="vol-number">${index+1}</span>${seriesThumb(comic)}
        <span class="series-book-copy"><strong>${escapeHtml(comic.displayName)}</strong><small>${comic.lastReadAt ? '读到第 '+(Number(comic.progressPage || 0)+1)+' 页 · ' : ''}${comic.pageCount || 0} 页</small></span>
      </button>
      <button type="button" class="icon-button" data-action="read-source-series-comic" data-comic-id="${comic.id}" aria-label="阅读第 ${index+1} 本">${icon('play')}</button>
    </div>`).join('');
  }
  favoritesUI.attach('#series-book-list .source-series-hero-info', isSourceSeries ? series : null);
  if (!preserveScroll) openModal('series-dialog');
  const currentList = $('.source-series-chapter-list', chapterScroll) || chapterScroll;
  currentList.scrollTop = scrollTop;
  if (!preserveScroll && isSourceSeries) {
    const resumeChapter = $('.is-resume-chapter', currentList);
    if (resumeChapter) {
      const row = resumeChapter.getBoundingClientRect();
      const list = currentList.getBoundingClientRect();
      currentList.scrollTop += Math.max(0, row.bottom - list.bottom);
    }
  }
}

function onlineSeriesChapters(comic) {
  return [...(comic?.episodeManifest || [])].sort((left, right) => (
    Number(left.chapterIndex || 0) - Number(right.chapterIndex || 0)
    || String(left.sourceId || '').localeCompare(String(right.sourceId || ''))
  ));
}

function showOnlineSeries(comic = state.activeComic) {
  if (!comic?.remoteOnline || !comic.episodeManifest?.length) return;
  $('#series-edit').classList.add('hidden');
  const chapters = onlineSeriesChapters(comic);
  const latest = chapters.at(-1);
  closeDetail();
  state.activeSeries = { id: `online:${comic.sourceId}`, remoteOnline: true, parentComicId: comic.id, members: chapters };
  $('.series-view-card').classList.add('is-source-series');
  $('#series-title').textContent = comic.displayName;
  $('#series-title').title = comic.displayName;
  $('#series-subtitle').textContent = `${chapters.length} 话 · 选择后再开始加载`;
  $('#series-update-status').classList.add('hidden');
  $('#series-refresh').classList.add('hidden');
  $('#series-continue-reading').classList.add('hidden');
  $('#series-footer').classList.add('hidden');
  $('.series-more').open = false;
  const tags = seriesChips(comic);
  const coverSource = comic.directCoverUrl || comic.coverUrl;
  const chapterButton = (chapter, index, pinned = false) => `<button type="button" class="source-series-chapter ${pinned ? 'is-latest-online' : ''}" data-action="preview-online-chapter" data-online-album-id="${comic.sourceId}" data-online-chapter-id="${chapter.sourceId}" style="--reveal-index:${index}">
    <b>${pinned ? '最新' : `P${escapeHtml(chapter.chapterIndex || index + 1)}`}</b><span><strong>${escapeHtml(chapter.title || `第 ${chapter.chapterIndex || index + 1} 话`)}</strong><small>JM${escapeHtml(chapter.sourceId)}${pinned && comic.updatedAtSource ? ` · ${escapeHtml(comic.updatedAtSource)}` : ''}</small></span>${icon('play')}
  </button>`;
  $('#series-book-list').classList.add('is-source-series');
  $('#series-book-list').innerHTML = `<div class="source-series-hero">
    <div class="source-series-hero-cover">${coverSource ? `<img src="${escapeHtml(coverSource)}" alt="${escapeHtml(comic.displayName)} 的封面" loading="eager" decoding="async">` : '<span class="series-book-cover-empty"></span>'}<span>${chapters.length} 话</span></div>
    <div class="source-series-hero-info"><strong>JM${escapeHtml(comic.sourceId)}</strong><div class="series-chips">${tags}</div></div>
  </div><div class="source-series-chapter-list">${latest ? chapterButton(latest, 0, true) : ''}<div class="online-chapter-divider">全部章节 · 正序</div>${chapters.map((chapter, index) => chapterButton(chapter, index + 1)).join('')}</div>`;
  favoritesUI.attach('#series-book-list .source-series-hero-info', comic);
  openModal('series-dialog');
  $('#series-chapter-scroll').scrollTop = 0;
}

async function refreshSeries(seriesId) {
  const button = $('#series-refresh');
  let refreshed = false;
  setBusy(button, true, '检查中…');
  try {
    const result = await api(`/api/library-series/${seriesId}/refresh`, { method: 'POST' });
    await Promise.all([loadSeries(), loadDownloads({ notify: false }), loadCaches({ notify: false })]);
    refreshed = true;
    if (result.updateError) {
      toast(`已加入 ${result.tasks?.length || 0} 个更新任务，部分失败：${result.updateError}`, 'error', 6500);
    } else if (result.newCount === 0) {
      toast('检查完成，这个系列已是最新');
    } else if (result.online) {
      await loadLibrary();
      toast('新章节已加入书架');
    } else if (result.queuedCount > 0) {
      toast(`发现 ${result.newCount} 话更新，已加入下载队列`);
    } else {
      toast(`发现 ${result.newCount} 话更新，下载任务已在队列中`);
    }
  } catch (error) {
    await loadSeries().catch(() => {});
    toast(`系列更新失败：${error.message}`, 'error', 6500);
  } finally {
    setBusy(button, false);
  }
  if (refreshed && state.activeSeries?.id === seriesId && !$('#series-dialog').classList.contains('hidden') && !$('#series-dialog').classList.contains('is-closing')) {
    showSeries(seriesId, { preserveScroll: true });
  }
}

function continueSeries(seriesId) {
  const series = state.series.find((item) => item.id === seriesId) || state.activeSeries;
  const comic = seriesResumeComic(series);
  if (!comic) return toast('这个系列暂时没有可阅读章节', 'error');
  closeModal('series-dialog');
  openReader(comic);
}

async function dissolveSeries(selectedSeries = state.activeSeries) {
  const series = selectedSeries;
  if (!series) return;
  if (series.remoteOnline) return
  closeModal('series-dialog');
  if (series.kind === 'custom') {
    const confirmed = await requestConfirmation({
      title:'解散自建系列？',
      message:'「'+series.displayName+'」将解散。所有作品、文件和阅读进度都会保留。',
      dissolve:true
    })
    if (confirmed !== 'unlink') return
    try {
      await api('/api/library-series/'+series.id,{method:'DELETE'})
      state.activeSeries=null
      const query = $('#search-input').value.trim().toLowerCase()
      if (query && series.customName?.toLowerCase().includes(query)) $('#search-input').value = ''
      if (state.libraryFilter==='custom') setLibraryFilter('all')
      await Promise.all([loadLibrary(),loadCollections(),loadSeries()])
      toast('系列已解散，作品已保留')
    } catch (error) {toast(error.message,'error')}
    return
  }
  if (series.kind !== 'source' && !series.isSourceSeries) return
  const choice = await requestConfirmation({
    title: '删除全部作品？',
    message: `右滑将永久删除「${series.displayName}」中的 ${series.members.length} 本作品和本地文件。左滑取消。`,
    keepLabel: '仅移除书库分组'
  });
  if (!choice) return;
  const deleteComics = choice === 'delete';
  try {
    const suffix = deleteComics ? '?deleteComics=true' : '';
    await api(`/api/library-series/${series.id}${suffix}`, { method: 'DELETE' });
    state.activeSeries = null;
    await Promise.all([loadLibrary(), loadCollections(), loadSeries()]);
    toast(deleteComics ? '已删除' : '系列已解散，本子保持不变');
  } catch (error) { toast(error.message, 'error'); }
}

function collectionDescendants(collectionId) {
  const found = new Set();
  const visit = (parentId) => state.collections.filter((item) => item.parentId === parentId).forEach((item) => {
    if (found.has(item.id)) return;
    found.add(item.id);
    visit(item.id);
  });
  visit(collectionId);
  return found;
}

function openCollectionDialog(collectionId = null, parentOverride = null) {
  state.editingCollectionId = collectionId;
  const editing = collectionId ? state.collections.find((item) => item.id === collectionId) : null;
  const excluded = editing ? collectionDescendants(editing.id) : new Set();
  if (editing) excluded.add(editing.id);
  const suggestedParent = editing?.parentId
    || parentOverride
    || (!editing && state.activeCollection && state.activeCollection !== 'unfiled' ? state.activeCollection : '');
  $('#collection-dialog-title').textContent = editing ? '管理收藏夹' : '新建收藏夹';
  $('#collection-name').value = editing?.name || '';
  $('#collection-parent').innerHTML = '<option value="">顶层目录</option>' + state.collections
    .filter((item) => !excluded.has(item.id))
    .map((item) => `<option value="${item.id}">${escapeHtml(item.name)}</option>`).join('');
  $('#collection-parent').value = suggestedParent || '';
  $('#delete-collection').classList.toggle('hidden', !editing);
  $('#collection-hint').classList.toggle('hidden', Boolean(editing));
  $('#save-collection span:last-child').textContent = editing ? '保存目录' : '创建目录';
  openModal('collection-dialog');
  setTimeout(() => $('#collection-name').focus(), 50);
}

async function saveCollection(event) {
  event.preventDefault();
  const name = $('#collection-name').value.trim();
  if (!name) return;
  const parentId = $('#collection-parent').value || null;
  const submit = $('#collection-form button[type="submit"]');
  const editingId = state.editingCollectionId;
  setBusy(submit, true, editingId ? '保存中…' : '创建中…');
  try {
    if (editingId) await api(`/api/collections/${editingId}`, { method: 'PATCH', body: { name, parentId } });
    else await api('/api/collections', { method: 'POST', body: { name, parentId } });
    await loadCollections();
    closeModal('collection-dialog');
    $('#view-title').textContent = currentCollectionName();
    toast(editingId ? '目录修改已保存' : (parentId ? '已创建子目录' : '已创建收藏夹'));
  } catch (error) { toast(error.message, 'error'); }
  finally { setBusy(submit, false); }
}

async function deleteCollection(collectionId = state.editingCollectionId) {
  const collection = state.collections.find((item) => item.id === collectionId);
  if (!collection) return;
  const removedIds = collectionDescendants(collection.id);
  removedIds.add(collection.id);
  closeModal('collection-dialog');
  const approved = await requestConfirmation({
    title: `删除目录「${collection.name}」？`,
    message: '目录及其子目录会被删除；其中的本子只会解除归类，不会从书架或磁盘删除。',
    confirmLabel: '删除目录'
  });
  if (!approved) return;
  try {
    await api(`/api/collections/${collection.id}`, { method: 'DELETE' });
    if (removedIds.has(state.activeCollection)) state.activeCollection = '';
    await Promise.all([loadCollections(), loadLibrary()]);
    toast('目录已删除，本子文件保持不变');
  } catch (error) { toast(error.message, 'error'); }
}

const onlineTimings = new Map();
function recordOnlineTiming(label, started) {
  const samples = onlineTimings.get(label) || [];
  samples.push(Math.round(performance.now() - started));
  onlineTimings.set(label, samples.slice(-10));
}

async function loadOnlineDiagnostics() {
  const status = $('#online-diagnostics-status');
  const timings = [...onlineTimings].map(([label, samples]) => {
    const ordered = [...samples].sort((a, b) => a - b);
    return `${label} ${ordered[Math.floor(ordered.length / 2)]} ms（${samples.length} 次）`;
  });
  $('#online-timing-stats').textContent = timings.join(' · ') || '本次启动暂无加载记录';
  status.textContent = '正在统计缓存…';
  try {
    const { mediaBytes } = await api('/api/online/cache');
    status.textContent = `JM 缩略图和预览占用 ${(Number(mediaBytes || 0) / 1024 ** 2).toFixed(1)} MB`;
  } catch (_) {
    status.textContent = '暂时无法读取缓存占用';
  }
}

$('#online-diagnostics').addEventListener('toggle', (event) => {
  if (event.currentTarget.open) loadOnlineDiagnostics();
});

function openSettings() {
  $('#proxy-address').value = state.settings.proxy || '';
  $('#download-path').value = state.settings.downloadPath || '';
  renderAppUpdate();
  openModal('settings-dialog');
  if ($('#online-diagnostics').open) loadOnlineDiagnostics();
}

function openAccount(source) {
  mainAccount.open(source === 'jm');
}

function openAppUpdate() {
  renderAppUpdate();
  openModal('app-update-dialog');
}

async function openAbout() {
  try {
    state.about ||= await api('/api/app/about');
    $('#about-version').textContent = `版本 ${state.about.version}`;
    $('#about-description').textContent = state.about.description;
  } catch (error) {
    $('#about-version').textContent = `版本 ${state.appUpdate?.currentVersion || '—'}`;
  }
  openModal('about-dialog');
}

function renderAppUpdate() {
  const update = state.appUpdate || {};
  const release = update.release || {};
  $('#app-update-version').textContent = `当前版本 ${update.currentVersion || '—'}`;
  $('#app-update-current').textContent = update.currentVersion ? `v${update.currentVersion}` : '—';
  $('#app-update-target').textContent = update.latestVersion ? `v${update.latestVersion}` : '—';
  const newBadge = $('#app-update-new');
  const hasUpdate = Boolean(update.available) && ['available', 'downloading', 'ready'].includes(update.state);
  newBadge.classList.toggle('hidden', !hasUpdate);
  newBadge.title = hasUpdate ? `JmShelf ${update.latestVersion || ''} 可用` : '发现新版本';
  let message = 'JmShelf 会在每次启动时自动检查更新。';
  if (update.state === 'checking') message = '正在连接个人应用下载站…';
  if (update.state === 'available') message = `JmShelf ${update.latestVersion} 已可用。更新只替换程序文件，不会重新运行安装包。`;
  if (update.state === 'up-to-date') message = `当前已经是最新版本 ${update.currentVersion}。`;
  if (update.state === 'downloading') message = `正在加载并校验 JmShelf ${update.latestVersion} 的更新文件…`;
  if (update.state === 'ready') message = `JmShelf ${update.latestVersion} 已校验并解压完成，可以重启应用进行替换。`;
  if (update.state === 'applying') message = 'JmShelf 即将退出、替换程序文件并自动重新启动。';
  if (update.state === 'error') message = update.error || '更新检查失败，请稍后重试。';
  $('#app-update-message').textContent = message;
  const notes = Array.isArray(release.releaseNotes) ? release.releaseNotes : [];
  $('#app-update-notes').innerHTML = notes.map((note) => `<li>${escapeHtml(note)}</li>`).join('');
  $('#app-update-notes').classList.toggle('hidden', notes.length === 0 || update.state === 'up-to-date');
  $('#app-update-notes-empty').classList.toggle('hidden', notes.length > 0 && update.state !== 'up-to-date');
  const progress = Math.max(0, Math.min(100, Number(update.progress || 0)));
  const progressBar = $('#app-update-progress');
  progressBar.style.setProperty('--update-progress', `${progress}%`);
  progressBar.querySelector('span').textContent = `${progress}%`;
  progressBar.classList.toggle('hidden', !['downloading', 'ready'].includes(update.state));
  $('#app-update-check').disabled = ['checking', 'downloading', 'applying'].includes(update.state);
  $('#app-update-retry').disabled = ['checking', 'downloading', 'applying'].includes(update.state);
  $('#app-update-download').classList.toggle('hidden', update.state !== 'available');
  $('#app-update-apply').classList.toggle('hidden', update.state !== 'ready');
}

function showLastAppUpdateResult(update) {
  const result = update?.lastApply;
  if (!result?.operationId || !['completed', 'failed'].includes(result.state)) return;
  const storageKey = `jmshelf-update-result-${result.operationId}`;
  if (uiStorage.getItem(storageKey)) return;
  uiStorage.setItem(storageKey, 'shown');
  if (result.state === 'completed') {
    toast(result.message || `JmShelf ${result.version || ''} 更新完成`, 'info', 5200);
  } else {
    toast(result.message || '上次应用更新失败，旧版本已恢复', 'error', 9000);
  }
}

async function checkAppUpdate({ silent = false } = {}) {
  if (['checking','downloading','applying'].includes(state.appUpdate.state)) return
  const previousAvailable = Boolean(state.appUpdate?.available);
  state.appUpdate = { ...state.appUpdate, state: 'checking', error: null };
  renderAppUpdate();
  try {
    state.appUpdate = await api('/api/app/update/check', { method: 'POST' });
    if (['downloading','checking'].includes(state.appUpdate.state)) return handleUpdateProgress(state.appUpdate)
    renderAppUpdate();
    showLastAppUpdateResult(state.appUpdate);
    if (state.appUpdate.available && !previousAvailable) {
      toast(`发现 JmShelf ${state.appUpdate.latestVersion}，点击左上角 NEW 查看`, 'info', 5200);
      if (!silent) {
        closeModal('settings-dialog');
        openAppUpdate();
      }
    } else if (!silent && state.appUpdate.available) {
      closeModal('settings-dialog');
      openAppUpdate();
    } else if (!silent && state.appUpdate.state === 'up-to-date') {
      toast('当前已经是最新版本');
    } else if (!silent && state.appUpdate.state === 'error') {
      toast(state.appUpdate.error, 'error', 6000);
    }
  } catch (error) {
    state.appUpdate = { ...state.appUpdate, state: 'error', error: error.message };
    renderAppUpdate();
    if (!silent) toast(error.message, 'error', 6000);
  }
}

// Issue one request at a time, including when a cached download is already ready.
function handleUpdateProgress(update) {
  state.appUpdate = update
  renderAppUpdate()
  clearTimeout(state.appUpdatePoll)
  state.appUpdatePoll = null
  if (update.state === 'downloading' || update.state === 'checking') {
    state.appUpdatePoll = setTimeout(pollAppUpdate, 700)
  } else {
    if (update.state === 'ready') toast('更新文件已校验完成，可以重启更新')
    if (update.state === 'error') toast(update.error, 'error', 6000)
  }
}

async function pollAppUpdate() {
  try {
    handleUpdateProgress(await api('/api/app/update'))
  } catch (error) {
    handleUpdateProgress({...state.appUpdate, state:'error', error:error.message})
  }
}

async function downloadAppUpdate() {
  if (state.appUpdate.state !== 'available') return
  state.appUpdate = {...state.appUpdate, state:'downloading', progress:0}
  renderAppUpdate()
  try {
    handleUpdateProgress(await api('/api/app/update/download', {method:'POST'}))
  } catch (error) {
    handleUpdateProgress({...state.appUpdate, state:'error', error:error.message})
  }
}

async function applyAppUpdate() {
  const approved = await requestConfirmation({
    title: `更新到 JmShelf ${state.appUpdate.latestVersion || ''}？`,
    message: 'JmShelf 将退出，原位替换程序文件后自动重启。书库数据库、设置和下载文件不会被改动。',
    confirmLabel: '重启并更新',
    confirmTone: 'primary'
  });
  if (!approved) return;
  try {
    state.appUpdate = { ...state.appUpdate, state: 'applying' };
    renderAppUpdate();
    await api('/api/app/update/apply', { method: 'POST' });
  } catch (error) {
    state.appUpdate = { ...state.appUpdate, state: 'error', error: error.message };
    renderAppUpdate();
    toast(error.message, 'error', 6000);
  }
}

function homeUpdates() {
  const series = new Map(state.series.map(item => [item.id, item]));
  const discovered = new Map((state.libraryCheck?.updates || []).map(update => [update.seriesId, update]));
  for (const entry of series.values()) {
    if (entry.autoUpdateEnabled && entry.updateItems?.length && !discovered.has(entry.id)) {
      discovered.set(entry.id, {
        seriesId: entry.id, items: entry.updateItems, newCount: entry.updateItems.length, error: entry.updateError
      });
    }
  }
  return [...discovered.values()].flatMap(update => {
    const entry = series.get(update.seriesId);
    if (!entry || !(entry.kind === 'source' || entry.isSourceSeries) || !entry.members.length || !entry.members.every(visibleComic)) return [];
    return [{ ...update, entry }];
  });
}

function updateProgress(update) {
  const tasks = update.tasks || [];
  const completed = tasks.filter(task => task.status === 'completed').length;
  const failed = tasks.filter(task => task.status === 'failed').length;
  const progress = tasks.reduce((sum, task) => sum + (task.status === 'completed' ? 100 : Number(task.progress || 0)), 0);
  const percent = Math.floor(progress / Math.max(1, update.newCount));
  const pending = tasks.length - completed - failed;
  const label = pending ? '更新中 · ' + percent + '%' : failed || update.error ? '部分更新失败' : completed ? '已更新' : '发现更新';
  return { label, completed, pending, percent };
}

function renderHomeUpdates(updates) {
  const host = $('#home-updates');
  const index = Math.max(0, updates.findIndex(item => item.seriesId === state.featuredSeries));
  const update = updates[index];
  const latest = update.items.at(-1);
  const cover = update.entry.members[0];
  const progress = updateProgress(update);
  const target = `data-action="open-startup-series" data-series-id="${escapeHtml(update.seriesId)}"`;
  $('#home-section h1').textContent = '书架更新';
  $('#home-period').textContent = `${updates.length} 部作品 · ${updates.reduce((sum, item) => sum + item.newCount, 0)} 话更新`;
  const status = `${progress.label} · ${progress.completed} / ${update.newCount} 话`;
  if (host.dataset.latest !== latest?.title || host.dataset.current !== update.seriesId || host.dataset.cover !== (cover.coverPath || '') || host.dataset.title !== update.entry.displayName) {
    host.dataset.latest = latest?.title || '';
    host.dataset.current = update.seriesId;
    host.dataset.cover = cover.coverPath || '';
    host.dataset.title = update.entry.displayName;
    host.innerHTML = `<article class="update-lead">
      <div class="update-info">
        <div class="update-kicker">${icon('book')} 新增 ${update.newCount} 话</div>
        <h2>${escapeHtml(update.entry.displayName)}</h2>
        <p>${escapeHtml(latest?.title || '最新章节')}</p>
        <div class="update-track"><span></span><progress max="100" aria-label="章节更新进度"></progress></div>
        <button type="button" class="button primary" ${target}>查看章节 ${icon('arrow-right')}</button>
      </div>
      <button class="update-art" type="button" ${target} aria-label="查看更新章节"><img src="${escapeHtml(cover.coverPath ? comicCoverUrl(cover) : '/ukp.png')}" alt=""></button>
    </article><div class="update-strip"></div>`;
  }
  $('.update-track span', host).textContent = status;
  const bar = $('.update-track progress', host);
  bar.value = progress.percent;
  bar.hidden = !progress.pending;
  const strip = $('.update-strip', host);
  strip.hidden = updates.length < 2;
  const markup = updates.map((item, i) => {
    const detail = updateProgress(item);
    return `<button type="button" data-feature-id="${escapeHtml(item.seriesId)}" aria-pressed="${i === index}">
      <strong>${escapeHtml(item.entry.displayName)}</strong><small>+${item.newCount} 话 · ${detail.label}</small></button>`;
  }).join('');
  if (strip.dataset.markup !== markup) {
    const focus = document.activeElement?.dataset.featureId;
    strip.dataset.markup = markup;
    strip.innerHTML = markup;
    if (focus) $$('button', strip).find(button => button.dataset.featureId === focus)?.focus({ preventScroll: true });
  }
}

$('#home-updates').addEventListener('click', event => {
  const button = event.target.closest('[data-feature-id]');
  if (!button) return;
  state.featuredSeries = button.dataset.featureId;
  renderFeature();
});

function startupTask(task) {
  return state.libraryCheck?.updates?.some(item => item.tasks?.some(ref => ref.id === task.id));
}

async function pollLibraryCheck() {
  let delay = 1500;
  try {
    const snapshot = await api('/api/library-series/startup-check');
    const previous = state.libraryCheck;
    state.libraryCheck = snapshot;
    const ready = snapshot.state === 'complete' || snapshot.state === 'updating';
    const changed = previous && (previous.completedAt !== snapshot.completedAt ||
      previous.updateCompletedCount !== snapshot.updateCompletedCount);
    if (state.homeOpen) {
      const statusOnly = previous && !ready && !homeUpdates().length && recentBooks().length;
      if (!statusOnly) renderFeature();
      if (!state.picksAt && !state.pickError) loadPicks();
    }
    const checked = Number(snapshot.checkedCount || 0) + Number(snapshot.failedCount || 0);
    const launchStatus = $('#launch-status');
    if (launchStatus) launchStatus.textContent = snapshot.eligibleCount && !ready
      ? `正在检查书架更新 · ${checked} / ${snapshot.eligibleCount}` : '正在检查更新…';
    if (changed && (ready || previous.updateCompletedCount !== snapshot.updateCompletedCount)) {
      await Promise.all([loadLibrary(), loadSeries()]);
    }
    if (!ready) delay = snapshot.updates?.length ? 1200 : 600;
    if (ready && !snapshot.updatePendingCount) delay = 60000;
  } catch {
    delay = 10000;
    if (state.homeOpen && !state.libraryCheck) {
      state.libraryCheck = { state: 'unavailable' };
      loadPicks();
    }
  } finally {
    setTimeout(pollLibraryCheck, delay);
  }
}

function enterApplication() {
  const launch = $('#launch-screen');
  $('.app-shell').inert = false;
  if (!launch) return;
  launch.remove();
  if (document.body.classList.contains('native-window')) {
    const notify = () => window.pywebview?.api?.launch_ready?.().catch(() => {});
    if (window.pywebview?.api) notify();
    else window.addEventListener('pywebviewready', notify, { once: true });
  }
}

async function saveSettings(event) {
  event.preventDefault();
  const submit = $('#settings-form button[type="submit"]');
  setBusy(submit, true, '检测中…');
  try {
    state.settings = await api('/api/settings', { method: 'PATCH', body: {
      proxy: $('#proxy-address').value.trim(),
      downloadPath: $('#download-path').value.trim(),
    } });
    delete state.settings.ok;
    renderLibrary();
    await loadProvider();
    if (state.provider.available) {
      closeModal('settings-dialog');
      toast('信息源连接成功');
    }
  } catch (error) { toast(error.message, 'error'); }
  finally { setBusy(submit, false); }
}

function collectionPath(collection) {
  const names = [collection.name];
  const visited = new Set([collection.id]);
  let parentId = collection.parentId;
  while (parentId && !visited.has(parentId)) {
    visited.add(parentId);
    const parent = state.collections.find((item) => item.id === parentId);
    if (!parent) break;
    names.unshift(parent.name);
    parentId = parent.parentId;
  }
  return names.join(' / ');
}

async function selectCollection(collectionId, searching = false) {
  if (!searching && !restoringSearch) searchTrail.length = 0;
  const wasOnline = state.activeCollection === 'jm-online';
  if (!wasOnline) state.librarySearch = $('#search-input').value;
  state.homeOpen = collectionId === 'home';
  if (state.homeOpen) {
    state.comics = [];
    renderRecent();
    collectionId = '';
    state.librarySearch = '';
    $('#search-input').value = '';
    $('#home-section').scrollTop = 0;
    loadPicks();
  }
  state.activeCollection = collectionId;
  requestAnimationFrame(favoritesUI.renderGroups);
  const isOnline = collectionId === 'jm-online';
  if (wasOnline && !isOnline) {
    if (state.online.view === 'search') state.online.query = $('#search-input').value;
    clearTimeout(state.searchTimer);
    state.online.requestId = (state.online.requestId || 0) + 1;
    cancelOnlineQueries();
    state.online.loading = false;
    setBusy($('#online-submit'), false);
    clearTimeout(state.online.homePollTimer);
    clearTimeout(state.online.recommendationPollTimer);
  }
  setActivityFocus(isOnline ? 'online' : 'library');
  renderQuickAction();
  $('#home-section').classList.toggle('hidden', !state.homeOpen);
  $('#library-section').classList.toggle('hidden', isOnline || state.homeOpen);
  $('#online-section').classList.toggle('hidden', !isOnline);
  const search = $('#search-input');
  search.setAttribute('form', 'online-search-form');
  search.setAttribute('aria-label', isOnline ? '搜索 JMonline' : '搜索书架');
  renderSearchControls();
  $('#search-input').placeholder = isOnline
    ? '搜索 JMonline…'
    : '搜索书名、作者、标签或车牌…';
  if (isOnline) {
    if (!wasOnline) $('#search-input').value = state.online.view === 'search' ? state.online.query : '';
    renderCollections();
    if (!wasOnline) replayAnimation($('#online-section'), 'is-online-section-entering');
    if (searching) return;
    loadProvider({ probe: true }).catch(() => {});
    loadOnlineRecommendations({ poll: true }).catch(() => {});
    loadOnlineHome().catch(() => {});
    return;
  }
  if (wasOnline) $('#search-input').value = state.librarySearch;
  if (collectionId === 'jm-favorites') {
    setLibraryFilter('all');
    if (!state.provider?.authenticated) {
      state.comics = [];
      renderCollections();
      renderLibrary();
      openAccount('jm');
      return;
    }
  }
  renderCollections();
  try {
    await loadLibrary();
  } catch (error) {
    if (collectionId === 'jm-favorites') {
      state.comics = [];
      await loadProvider().catch(() => {});
      renderLibrary();
      toast(`JM 收藏读取失败：${error.message}`, 'error', 6000);
      return;
    }
    throw error;
  }
}

async function toggleComicCollection(comic, collectionId) {
  const memberships = new Set(comic.collections || []);
  const adding = !memberships.has(collectionId);
  if (adding) memberships.add(collectionId);
  else memberships.delete(collectionId);
  await api(`/api/comics/${comic.id}/collections`, {
    method: 'PUT',
    body: { collectionIds: [...memberships] }
  });
  comic.collections = [...memberships];
  await Promise.all([loadCollections(), loadLibrary(), loadSeries()]);
  renderLibrary();
  const collection = state.collections.find((item) => item.id === collectionId);
  toast(`${adding ? '已加入' : '已移出'}「${collection?.name || '目录'}」`);
}

async function toggleReadLater(comic) {
  let collection = state.collections.find((item) => item.name.trim() === '待读');
  if (!collection) {
    collection = await api('/api/collections', { method: 'POST', body: { name: '待读', parentId: null } });
    await loadCollections();
  }
  await toggleComicCollection(comic, collection.id);
}

function clearLibraryDrag() {
  state.dragPayload = null;
  document.body.classList.remove('is-library-dragging');
  $$('.is-dragging, .is-drop-target').forEach((item) => item.classList.remove('is-dragging', 'is-drop-target'));
}

function libraryDragPayload(card) {
  const comicId = card?.dataset.comicId;
  if (comicId) {
    const comic = findComic(comicId);
    if (isRemoteComic(comic)) return null;
    return comic ? { type: 'comic', id: comic.id, comicIds: [comic.id], label: comic.displayName } : null;
  }
  const seriesId = card?.dataset.seriesId;
  if (seriesId) {
    const series = state.series.find((item) => item.id === seriesId);
    return series ? { type: 'series', id: series.id, comicIds: series.memberIds, label: series.displayName } : null;
  }
  return null;
}

async function addDraggedItemsToCollection(collectionId, payload) {
  const collection = state.collections.find((item) => item.id === collectionId);
  if (!collection || !payload?.comicIds?.length) return;
  const result = await api(`/api/collections/${collectionId}/items`, {
    method: 'POST',
    body: { comicIds: payload.comicIds }
  });
  await Promise.all([loadCollections(), loadLibrary(), loadSeries()]);
  const count = payload.type === 'series' ? ` · ${payload.comicIds.length} 本` : '';
  toast(result.addedCount ? `已将「${payload.label}」加入「${collection.name}」${count}` : `「${payload.label}」已在「${collection.name}」中`);
}

function hideContextMenu() {
  const menu = $('#context-menu');
  menu.classList.add('hidden');
  menu.setAttribute('aria-hidden', 'true');
  menu.innerHTML = '';
  state.contextActions = [];
  $('#quick-add-ball').setAttribute('aria-expanded', 'false');
  $('#quick-add-ball').classList.remove('is-open');
}

function showContextMenu(items, x, y, { alignRight = false, alignBottom = false } = {}) {
  const menu = $('#context-menu');
  $('#quick-add-ball').setAttribute('aria-expanded', 'false');
  $('#quick-add-ball').classList.remove('is-open');
  state.contextActions = items.map((item) => item.action || null);
  menu.innerHTML = items.map((item, index) => {
    if (item.section) return `<div class="context-menu-section">${escapeHtml(item.section)}</div>`;
    return `<button type="button" class="context-menu-item${item.danger ? ' is-danger' : ''}" data-context-index="${index}" role="menuitem" style="--reveal-index:${index}" ${item.disabled ? 'disabled' : ''}>
      ${icon(item.icon || 'list')}<span>${escapeHtml(item.label)}</span>${item.checked ? icon('tick', 'context-menu-check') : ''}
    </button>`;
  }).join('');
  menu.classList.remove('hidden');
  menu.setAttribute('aria-hidden', 'false');
  menu.style.left = '0px';
  menu.style.top = '0px';
  requestAnimationFrame(() => {
    const rect = menu.getBoundingClientRect();
    const margin = 8;
    const desiredLeft = alignRight ? x - rect.width : x;
    const desiredTop = alignBottom ? y - rect.height : y;
    menu.style.left = `${Math.max(margin, Math.min(desiredLeft, window.innerWidth - rect.width - margin))}px`;
    menu.style.top = `${Math.max(margin, Math.min(desiredTop, window.innerHeight - rect.height - margin))}px`;
  });
}

async function copyContextText(value, successMessage) {
  await navigator.clipboard.writeText(String(value || ''));
  toast(successMessage);
}

function seriesHasCollection(series, collectionId) {
  return Boolean(series?.members?.length) && series.members.every((comic) => (comic.collections || []).includes(collectionId));
}

async function toggleSeriesCollection(series, collectionId) {
  const adding = !seriesHasCollection(series, collectionId);
  await Promise.all(series.members.map((comic) => {
    const memberships = new Set(comic.collections || []);
    if (adding) memberships.add(collectionId);
    else memberships.delete(collectionId);
    return api(`/api/comics/${comic.id}/collections`, {
      method: 'PUT',
      body: { collectionIds: [...memberships] }
    });
  }));
  await Promise.all([loadCollections(), loadLibrary(), loadSeries()]);
  const collection = state.collections.find((item) => item.id === collectionId);
  toast(`系列已${adding ? '加入' : '移出'}「${collection?.name || '目录'}」`);
}

async function toggleSeriesReadLater(series) {
  let collection = state.collections.find((item) => item.name.trim() === '待读');
  if (!collection) {
    collection = await api('/api/collections', { method: 'POST', body: { name: '待读', parentId: null } });
    await loadCollections();
  }
  await toggleSeriesCollection(series, collection.id);
}

function showComicContextMenu(event, comic) {
  if (isRemoteComic(comic)) {
    showContextMenu([
      { section: comic.displayName },
      ...favoritesUI.menu(comic),
      { label: '查看详情', icon: 'info', action: () => showDetail(comic.id) },
      { label: comic.inShelf ? '已在书架' : '加入书架', icon: comic.inShelf ? 'tick' : 'plus', disabled: Boolean(comic.inShelf), action: () => addFavoriteToShelf(comic) },
      { label: '下载到书架', icon: 'download', action: () => { state.activeComic = comic; return downloadFavorite(); } },
      { label: `复制车牌 JM${comic.favoriteAlbumId || comic.sourceId}`, icon: 'copy', action: async () => {
        await navigator.clipboard.writeText(`JM${comic.favoriteAlbumId || comic.sourceId}`);
        toast('车牌已复制');
      } },
    ], event.clientX, event.clientY);
    return;
  }
  const readLater = state.collections.find((item) => item.name.trim() === '待读');
  const cacheTask = activeCacheTaskForComic(comic);
  const items = [
    { section: comic.displayName },
    ...favoritesUI.menu(comic),
    { label: '开始阅读', icon: 'play', action: () => openReader(comic) },
    { label: '查看详情', icon: 'info', action: () => showDetail(comic.id) },
    { label: '加入系列…', icon: 'grid-add', action: () => openSeriesBuilder(comic.id) },
    { label: readLater && comic.collections.includes(readLater.id) ? '移出待读' : '加入待读', icon: 'bookmark', checked: Boolean(readLater && comic.collections.includes(readLater.id)), action: () => toggleReadLater(comic) },
    { section: '添加到目录' },
    ...state.collections.map((collection) => ({
      label: collectionPath(collection),
      icon: 'folder',
      checked: comic.collections.includes(collection.id),
      action: () => toggleComicCollection(comic, collection.id)
    })),
    { label: '新建收藏夹…', icon: 'plus', action: () => openCollectionDialog() },
  ];
  if (comic.sourceId && (!comic.rootPath || comic.storageKind === 'cache' || cacheTask)) {
    items.push({ section: '缓存管理' });
    if (cacheTask) {
      items.push({ label: '正在缓存…', icon: 'download', disabled: true });
    } else if (comic.storageKind === 'cache' && comic.rootPath) {
      items.push({ label: '清除阅读缓存', icon: 'trash', action: () => clearComicCaches([comic]) });
    } else {
      items.push({ label: '缓存以供阅读', icon: 'download', action: () => cacheComics([comic]) });
    }
  }
  items.push(
    { section: '其他操作' },
    { label: '在资源管理器中显示', icon: 'folder', disabled: !comic.rootPath, action: () => api(`/api/comics/${comic.id}/reveal`, { method: 'POST' }) },
    { label: '更新 JM 信息', icon: 'refresh', disabled: !comic.sourceId, action: () => { state.activeComic = comic; return rematchComic(); } },
    { label: comic.sourceId ? `复制车牌 JM${comic.sourceId}` : '复制本地路径', icon: 'copy', disabled: !comic.sourceId && !comic.rootPath, action: () => copyContextText(comic.sourceId ? `JM${comic.sourceId}` : comic.rootPath, comic.sourceId ? '车牌已复制' : '本地路径已复制') },
    ...(comic.sourceId && comic.rootPath ? [{ label: '复制本地路径', icon: 'copy', action: () => copyContextText(comic.rootPath, '本地路径已复制') }] : []),
    { label: '移出书架…', icon: 'trash', danger: true, action: () => removeComic(comic) }
  );
  showContextMenu(items, event.clientX, event.clientY);
}

function showSeriesContextMenu(event, series) {
  const resume = seriesResumeComic(series);
  const isSourceSeries = series.kind === 'source' || Boolean(series.isSourceSeries);
  const items = [
    { section: series.displayName },
    ...(isSourceSeries ? favoritesUI.menu(series) : []),
    { label: isSourceSeries ? '打开禁漫书库' : '打开系列', icon: 'book', action: () => showSeries(series.id) },
    { label: resume?.lastReadAt ? '继续上次阅读' : '从第一章开始', icon: 'play', disabled: !resume, action: () => continueSeries(series.id) },
    { label: '查看主本详情', icon: 'info', disabled: !series.members[0], action: () => showDetail(series.members[0].id) },
  ];
  const readLater = state.collections.find((item) => item.name.trim() === '待读');
  items.push({
    label: readLater && seriesHasCollection(series, readLater.id) ? '移出待读' : '加入待读',
    icon: 'bookmark',
    checked: Boolean(readLater && seriesHasCollection(series, readLater.id)),
    action: () => toggleSeriesReadLater(series),
  });
  items.push({ section: '添加到目录' });
  for (const collection of state.collections) {
    items.push({
      label: collectionPath(collection),
      icon: 'folder',
      checked: seriesHasCollection(series, collection.id),
      action: () => toggleSeriesCollection(series, collection.id),
    });
  }
  items.push({ label: '新建收藏夹…', icon: 'plus', action: () => openCollectionDialog() });
  const cachedMembers = series.members.filter((comic) => comic.storageKind === 'cache');
  const uncachedMembers = series.members.filter((comic) => comic.sourceId && !comic.rootPath);
  const caching = series.members.some((comic) => activeCacheTaskForComic(comic));
  if (cachedMembers.length || uncachedMembers.length || caching) {
    items.push({ section: '缓存管理' });
    if (caching) {
      items.push({ label: '正在缓存…', icon: 'download', disabled: true });
    } else if (uncachedMembers.length) {
      items.push({ label: '缓存未下载章节', icon: 'download', action: () => cacheComics(uncachedMembers) });
    }
    if (!caching && cachedMembers.length) {
      items.push({ label: '清除系列缓存', icon: 'trash', action: () => clearComicCaches(cachedMembers) });
    }
  }
  items.push({ section: '其他操作' });
  if (series.updateSupported) {
    items.push({ label: '检查更新', icon: 'refresh', action: () => refreshSeries(series.id) });
  }
  if (isSourceSeries && series.sourceSeriesId) {
    items.push({ label: `复制系列车牌 JM${series.sourceSeriesId}`, icon: 'copy', action: () => copyContextText(`JM${series.sourceSeriesId}`, '系列车牌已复制') });
  }
  if (!isSourceSeries) items.splice(2, 0, {label:'编辑系列', icon:'edit', action:()=>openSeriesBuilder(null,series.id)})
  items.push({ label: isSourceSeries ? '移除禁漫书库' : '解散系列', icon: 'trash', danger: true, action: () => dissolveSeries(series) });
  showContextMenu(items, event.clientX, event.clientY);
}

function showCollectionContextMenu(event, collection) {
  const siblingParent = collection.parentId || null;
  showContextMenu([
    { section: collectionPath(collection) },
    { label: '打开目录', icon: 'folder', action: () => selectCollection(collection.id) },
    { label: '新建子目录', icon: 'plus', action: () => openCollectionDialog(null, collection.id) },
    { label: '新建同级目录', icon: 'grid-add', action: () => openCollectionDialog(null, siblingParent) },
    { label: '重命名或移动', icon: 'edit', action: () => openCollectionDialog(collection.id) },
    { label: '删除目录', icon: 'trash', danger: true, action: () => deleteCollection(collection.id) }
  ], event.clientX, event.clientY);
}

function showSmartCollectionContextMenu(event, collectionId) {
  const smartName = collectionId === 'jm-favorites' ? 'JM 收藏' : (collectionId === 'unfiled' ? '未分类' : '全部本子');
  const items = [{ section: smartName }];
  if (collectionId === 'jm-favorites') {
    items.push({ label: '刷新 JM 收藏', icon: 'refresh', action: () => loadJmFavorites({ refresh: true }) });
    items.push({ label: '登录与账号', icon: 'user', action: () => openAccount('jm') });
  } else {
    items.push({ label: '打开此分类', icon: collectionId === 'unfiled' ? 'document' : 'grid', action: () => selectCollection(collectionId) });
    items.push({ label: '导入文件夹', icon: 'import', action: importFolder });
    items.push({ label: '查车牌', icon: 'search', action: openQuery });
    items.push({ label: '添加系列', icon: 'grid-add', action: () => openSeriesBuilder() });
    items.push({ label: '新建收藏夹', icon: 'plus', action: () => openCollectionDialog() });
  }
  showContextMenu(items, event.clientX, event.clientY);
}

function showQuickAddMenu() {
  const rect = $('#quick-add-ball').getBoundingClientRect();
  showContextMenu([
    { section: '快捷添加' },
    { label: '添加系列', icon: 'grid-add', action: () => openSeriesBuilder() },
    { label: '查车牌', icon: 'search', action: openQuery },
    { label: '导入文件夹', icon: 'import', action: importFolder }
  ], rect.right, rect.bottom + 8, { alignRight: true });
  $('#quick-add-ball').setAttribute('aria-expanded', 'true');
  $('#quick-add-ball').classList.add('is-open');
}

function renderQuickAction() {
  const button = $('#quick-add-ball');
  if (!button) return;
  const isOnline = state.activeCollection === 'jm-online';
  button.classList.toggle('is-online-top-action', isOnline);
  button.classList.toggle('primary', !isOnline);
  button.classList.toggle('ghost', isOnline);
  button.title = isOnline ? '返回 JMonline 顶部' : '快捷添加';
  button.setAttribute('aria-label', isOnline ? button.title : '打开添加菜单');
  button.setAttribute('aria-haspopup', isOnline ? 'false' : 'menu');
  button.innerHTML = icon(isOnline ? 'arrow-up' : 'plus');
}

$('#context-menu').addEventListener('click', async (event) => {
  const button = event.target.closest('[data-context-index]');
  if (!button || button.disabled) return;
  event.stopPropagation();
  const action = state.contextActions[Number(button.dataset.contextIndex)];
  hideContextMenu();
  try { await action?.(); }
  catch (error) { toast(error.message, 'error', 5200); }
});

document.addEventListener('click', async (event) => {
  if (!event.target.closest('#quick-add-ball')) hideContextMenu();
  if (!event.target.closest('#reader-auto-controls') && state.readerAutoSettingsOpen) setReaderAutoSettings(false);
  const closeButton = event.target.closest('[data-close-modal]');
  if (closeButton) {
    closeModal(closeButton.dataset.closeModal);
    return;
  }
  if (event.target.classList.contains('modal')) {
    closeModal(event.target.id);
    return;
  }
  const collection = event.target.closest('[data-collection]');
  if (collection) {
    await selectCollection(collection.dataset.collection);
    return;
  }
  const actionTarget = event.target.closest('[data-action]');
  const action = actionTarget?.dataset.action;
  if (action === 'online-search-tag') {
    await searchOnlineMetadata(actionTarget.dataset.onlineQuery, 'tag');
    return;
  }
  if (action === 'online-search-metadata') {
    await searchOnlineMetadata(actionTarget.dataset.onlineQuery, actionTarget.dataset.onlineMode || 'tag');
    return;
  }
  if (action === 'retry-online-cover') {
    startOnlineCover(actionTarget.parentElement.querySelector('img'));
    return;
  }
  if (action === 'online-detail') {
    showDetail(`jm-online:${actionTarget.dataset.onlineId}`);
    return;
  }
  if (action === 'online-add') {
    const comic = onlineComicById(actionTarget.dataset.onlineId);
    if (comic) await addFavoriteToShelf(comic, actionTarget);
    return;
  }
  if (action === 'online-download') {
    const comic = onlineComicById(actionTarget.dataset.onlineId);
    if (comic) await downloadFavorite(comic, actionTarget);
    return;
  }
  if (action === 'continue-series') {
    continueSeries(actionTarget.dataset.seriesId);
    return;
  }
  if (action === 'refresh-series') {
    refreshSeries(actionTarget.dataset.seriesId);
    return;
  }
  const card = event.target.closest('.comic-card');
  if (card) return Date.now() < state.suppressCardClickUntil ? undefined : showDetail(card.dataset.comicId);
  const seriesCard = event.target.closest('.series-card');
  if (seriesCard) return Date.now() < state.suppressCardClickUntil ? undefined : showSeries(seriesCard.dataset.seriesId);
  const readerPage = event.target.closest('.reader-page');
  if (readerPage && state.readerMode === 'book') {
    const leftPage = readerPage.classList.contains('spread-left');
    turnReaderPage(state.readerBookLeftForward === leftPage ? 1 : -1);
    return;
  }
  if (action === 'close-detail') closeDetail();
  if (action === 'resume-book') {
    const comic = findComic(actionTarget.dataset.comicId);
    if (comic) openReader(comic);
    return;
  }
  if (action === 'empty-import') importFolder();
  if (action === 'empty-query') openQuery();
  if (action === 'empty-login') openAccount('jm');
  if (action === 'empty-home') selectCollection('');
  if (action === 'empty-refresh') loadJmFavorites({ refresh: true }).catch((error) => toast(error.message, 'error'));
  if (action === 'empty-reset') {
    $('#search-input').value = '';
    state.librarySearch = '';
    clearTimeout(state.searchTimer);
    setLibraryFilter('all');
    loadLibrary().catch((error) => toast(error.message, 'error'));
  }
  if (action === 'read') openReader();
  if (action === 'preview-online') previewOnlineComic();
  if (action === 'select-online-chapter') showOnlineSeries();
  if (action === 'preview-online-latest') {
    const comic = state.activeComic;
    const latest = onlineSeriesChapters(comic).at(-1);
    if (comic && latest) previewOnlineComic(comic, latest);
  }
  if (action === 'preview-online-chapter') {
    const parent = onlineItems().find((item) => String(item.sourceId) === String(actionTarget.dataset.onlineAlbumId));
    const chapter = parent?.episodeManifest?.find((item) => String(item.sourceId) === String(actionTarget.dataset.onlineChapterId));
    closeModal('series-dialog');
    if (parent && chapter) previewOnlineComic(parent, chapter);
  }
  if (action === 'retry-reader-pending' && state.readerPreview) {
    const comic = findComic(state.readerReturnDetailId);
    if (comic) previewOnlineComic(comic, state.readerPreviewChapter);
    return;
  }
  if (action === 'retry-reader-pending' && state.readerPendingComic) {
    if (state.readerPreview) previewOnlineComic(state.readerPendingComic);
    else openReader(state.readerPendingComic);
  }
  if (action === 'rematch') rematchComic();
  if (action === 'remove-comic') removeComic();
  if (action === 'choose-comic-cover') chooseComicCover();
  if (action === 'add-query-result') addQueryResult();
  if (action === 'add-query-item') addQueryResult(Number(event.target.closest('[data-query-index]').dataset.queryIndex));
  if (action === 'download-query-result') downloadQueryResult();
  if (action === 'download-favorite') downloadFavorite();
  if (action === 'add-favorite-to-shelf') addFavoriteToShelf();
  if (action === 'open-startup-series') {
    showSeries(actionTarget.dataset.seriesId);
  }
  if (action === 'cancel-download') {
    const taskId = actionTarget.closest('[data-download-task]').dataset.downloadTask;
    actionTarget.disabled = true;
    try {
      await api('/api/downloads/' + encodeURIComponent(taskId) + '/cancel', { method: 'POST' });
      await loadDownloads({ notify: false });
    } catch (error) {
      actionTarget.disabled = false;
      toast(error.message, 'error');
    }
  }
  if (action === 'dismiss-download') {
    const taskId = actionTarget.closest('[data-download-task]').dataset.downloadTask;
    dismissDownloads([taskId]).catch((error) => toast(error.message, 'error'));
  }
  if (action === 'retry-download') retryDownload(actionTarget.closest('[data-download-task]').dataset.downloadTask, actionTarget).catch((error) => toast(error.message, 'error'));
  if (action === 'panic-hide') panicHideApp();
  if (action === 'close-reader') closeReader();
  if (action === 'toggle-reader-directory') setReaderDirectory(!$('#reader-directory').classList.contains('is-open'));
  if (action === 'reader-chapter-prev') switchReaderChapter(-1);
  if (action === 'reader-chapter-next') switchReaderChapter(1);
  if (action === 'select-reader-chapter') switchReaderChapter(event.target.closest('[data-comic-id]').dataset.comicId);
  if (action === 'reader-top') readerToFirstPage();
  if (action === 'reader-prev') turnReaderPage(-1);
  if (action === 'reader-next') turnReaderPage(1);
  if (action === 'toggle-reader-auto') toggleReaderAutoScroll();
  if (action === 'toggle-reader-auto-settings') setReaderAutoSettings(!state.readerAutoSettingsOpen);
  if (action === 'toggle-book-direction') toggleReaderBookDirection();
  if (action === 'select-series-comic') selectSeriesComic(event.target.closest('[data-comic-id]').dataset.comicId);
  if (action === 'remove-series-selection') removeSeriesSelection(event.target.closest('[data-comic-id]').dataset.comicId);
  if (action === 'show-series-comic-detail') {
    $('.series-more').open = false;
    const comicId = event.target.closest('[data-comic-id]').dataset.comicId;
    const comic = state.activeSeries?.members.find((item) => item.id === comicId);
    closeModal('series-dialog');
    if (comic) showDetail(comic.id);
  }
  if (action === 'read-source-series-comic') {
    const comicId = event.target.closest('[data-comic-id]').dataset.comicId;
    const comic = state.activeSeries?.members.find((item) => item.id === comicId);
    closeModal('series-dialog');
    if (comic) openReader(comic);
  }
  if (action === 'edit-series') openSeriesBuilder(null,state.activeSeries?.id);
  if (action === 'dissolve-series') dissolveSeries();
  if (action === 'manage-collection') openCollectionDialog(event.target.closest('[data-collection-id]').dataset.collectionId);
  if (action === 'confirm-cancel') closeModal('confirm-dialog', false);
  if (action === 'confirm-accept') closeModal('confirm-dialog', true);
});

$('#comic-grid').addEventListener('dragstart', (event) => {
  const card = event.target.closest('.comic-card, .series-card');
  const payload = libraryDragPayload(card);
  if (!card || !payload || !event.dataTransfer) return;
  state.dragPayload = payload;
  event.dataTransfer.effectAllowed = 'copy';
  event.dataTransfer.setData('application/x-jmshelf-library-item', JSON.stringify(payload));
  event.dataTransfer.setData('text/plain', payload.label);
  document.body.classList.add('is-library-dragging');
  requestAnimationFrame(() => card.classList.add('is-dragging'));
});

$('#comic-grid').addEventListener('dragend', () => {
  state.suppressCardClickUntil = Date.now() + 180;
  clearLibraryDrag();
});

$('#collection-tree').addEventListener('dragover', (event) => {
  const row = event.target.closest('[data-collection-row]');
  if (!row || !state.dragPayload) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  $$('.collection-row.is-drop-target').forEach((item) => item !== row && item.classList.remove('is-drop-target'));
  row.classList.add('is-drop-target');
});

$('#collection-tree').addEventListener('dragleave', (event) => {
  const row = event.target.closest('[data-collection-row]');
  if (row && !row.contains(event.relatedTarget)) row.classList.remove('is-drop-target');
});

$('#collection-tree').addEventListener('drop', async (event) => {
  const row = event.target.closest('[data-collection-row]');
  if (!row) return;
  event.preventDefault();
  event.stopPropagation();
  const payload = state.dragPayload;
  clearLibraryDrag();
  try { await addDraggedItemsToCollection(row.dataset.collectionRow, payload); }
  catch (error) { toast(error.message, 'error', 5200); }
});

$('#detail-scrim').addEventListener('click', closeDetail);
$('#query-form').addEventListener('submit', queryPlate);
$('#detail-form').addEventListener('submit', saveDetail);
$('#add-collection').addEventListener('click', () => openCollectionDialog());
$('#collection-form').addEventListener('submit', saveCollection);
$('#series-builder-form').addEventListener('submit', createSeries);
$('#delete-collection').addEventListener('click', () => deleteCollection());
$('#open-account').addEventListener('click', openAccount);
$('#open-settings').addEventListener('click', openSettings);
$('#theme-toggle').addEventListener('click', toggleTheme);
$('#settings-form').addEventListener('submit', saveSettings);
$('#app-update-check').addEventListener('click', () => checkAppUpdate());
$('#app-update-retry').addEventListener('click', () => checkAppUpdate());
$('#app-update-new').addEventListener('click', openAppUpdate);
$('#app-update-download').addEventListener('click', downloadAppUpdate);
$('#app-update-apply').addEventListener('click', applyAppUpdate);
$('#open-about').addEventListener('click', openAbout);
const mainAccount = createMainAccount({
  api, provider: () => state.provider, openModal, toast,
  loginJM: loginProviderAccount,
  async refreshJM() {
    const before = state.provider?.username;
    await loadProvider();
    if (before === state.provider?.username) return;
    state.jmFavoritesRequestId += 1;
    state.jmFavorites = null;
    state.jmFavoritesLoading = false;
    $('#jm-favorites-count').textContent = '—';
    if (state.activeCollection === 'jm-favorites') {
      state.comics = [];
      await loadLibrary();
    }
  },
  async reloadShelf({ detailsOnly = false } = {}) {
    if (!detailsOnly) {
      state.settings = await api('/api/settings');
    }
    const loads = [loadSeries(), loadLibrary()];
    if (!detailsOnly) loads.push(loadCollections());
    await Promise.all(loads);
    if (!detailsOnly) return;

    const active = state.activeComic;
    if (active?.sourceId && !active.remoteFavorite && !active.remoteOnline && $('#detail-drawer').classList.contains('open')) {
      const updated = findComic(active.id);
      if (updated && updated.updatedAt !== active.updatedAt) {
        state.activeComic = updated;
        $('#detail-display-name').textContent = updated.displayName;
        $('#detail-original-title').textContent = updated.nickname ? updated.title : '';
        renderDetailSource(updated, false);
        renderDetailMetadata(updated);
        if (updated.coverPath !== active.coverPath) renderDetailCover(updated);
      }
    }
    const current = state.activeSeries;
    if (current?.kind === 'source' && $('#series-dialog:not(.hidden):not(.is-closing)')) {
      const updated = state.series.find(item => item.id === current.id);
      if (updated?.members.some((member, index) => member.updatedAt !== current.members[index]?.updatedAt)) {
        const tagsOpen = Boolean($('#series-dialog .series-more-tags[open]'));
        showSeries(updated.id, { preserveScroll: true });
        const tags = $('#series-dialog .series-more-tags');
        if (tags) tags.open = tagsOpen;
      }
    }
  }
});
$('#account-logout').addEventListener('click', logoutProviderAccount);
$('#select-download-path').addEventListener('click', async () => {
  try {
    const selected = await api('/api/dialog/folder', { method: 'POST' });
    if (selected.path) $('#download-path').value = selected.path;
  } catch (error) { toast(error.message, 'error'); }
});
$('#quick-add-ball').addEventListener('click', (event) => {
  event.stopPropagation();
  if (state.activeCollection === 'jm-online') {
    hideContextMenu();
    const behavior = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
    $('#online-section').scrollTo({ top: 0, behavior });
    return;
  }
  if ($('#context-menu').classList.contains('hidden')) {
    showQuickAddMenu();
    if (event.detail === 0) $('#context-menu button:not(:disabled)')?.focus({ preventScroll: true });
  } else hideContextMenu();
});

const queueAnchor = $('#download-queue-anchor');
function setQueueOpen(open) {
  queueAnchor.classList.toggle('is-open', open);
  $('#queue-toggle').setAttribute('aria-expanded', String(open));
}
$('#queue-toggle').addEventListener('click', () => setQueueOpen(!queueAnchor.classList.contains('is-open')));
document.addEventListener('pointerdown', (event) => {
  if (!queueAnchor.contains(event.target)) setQueueOpen(false);
  if (!event.target.closest('.series-more')) $('.series-more').open = false;
  if (!event.target.closest('#online-recommendation-more')) $('#online-recommendation-more').open = false;
});
queueAnchor.addEventListener('focusout', (event) => {
  if (event.relatedTarget && !queueAnchor.contains(event.relatedTarget)) setQueueOpen(false);
});
$('#panic-ball').addEventListener('click', panicHideApp);
$('#window-minimize').addEventListener('click', () => nativeWindowAction('minimize'));
$('#window-maximize').addEventListener('click', () => nativeWindowAction('toggle-maximize'));
$('#window-close').addEventListener('click', () => nativeWindowAction('close'));
$('#reader-width').addEventListener('input', (event) => $('#reader-pages').style.setProperty('--reader-width', `${event.target.value}px`));
$$('.reader-mode-button').forEach((button) => button.addEventListener('click', () => setReaderMode(button.dataset.readerMode)));
$('#reader-auto-mode').addEventListener('change', (event) => setReaderAutoMode(event.target.value));
$('#reader-auto-pace').addEventListener('change', (event) => setReaderAutoPace(event.target.value));
$('#reader-pages').addEventListener('pointerdown', () => stopReaderAutoScroll(true));
$('#reader').addEventListener('wheel', () => stopReaderAutoScroll(true), { passive: true });
$('#density-select').addEventListener('change', (event) => {
  uiStorage.setItem('jmshelf-density', event.target.value);
  renderLibrary();
});
$('#library-sort').addEventListener('change', (event) => {
  state.librarySort = event.target.value;
  uiStorage.setItem('jmshelf-library-sort', state.librarySort);
  renderLibrary();
});
$('#library-filter').addEventListener('click', (event) => {
  const button = event.target.closest('[data-library-filter]');
  if (button) setLibraryFilter(button.dataset.libraryFilter);
});
$('#search-back').addEventListener('click', backFromSearch);
document.addEventListener('mouseup', event => {
  if (event.button === 3 && searchTrail.length && !modalStack.length && $('#reader').classList.contains('hidden')) backFromSearch();
});
$('#search-input').addEventListener('input', () => {
  renderSearchControls();
  clearTimeout(state.searchTimer);
  if (state.activeCollection === 'jm-online') {
    if (state.online.view !== 'search') rememberSearchScreen();
    navigateOnlineView('search');
    if (!$('#search-input').value.trim()) {
      if (state.online.hasSearched && submittedQuery) rememberSearchScreen();
      submittedQuery = '';
      state.online.requestId = (state.online.requestId || 0) + 1;
      cancelOnlineQueries();
      state.online.loading = false;
      state.online.hasSearched = false;
      state.online.response = null;
      state.online.results = [];
      $('#online-grid').classList.remove('is-loading');
      setBusy($('#online-submit'), false);
      renderOnlineResults();
      $('#online-section').scrollTop = 0;
      return;
    }
    return;
  }
  if (state.homeOpen) {
    selectCollection('').catch(error => toast(error.message, 'error'));
    return;
  }
  state.librarySearch = $('#search-input').value;
  state.searchTimer = setTimeout(() => loadLibrary().catch((error) => toast(error.message, 'error')), 180);
});
$('#online-search-form').addEventListener('submit', (event) => {
  event.preventDefault();
  clearTimeout(state.searchTimer);
  const query = $('#search-input').value.trim();
  if (!query) return $('#search-input').focus();
  if (state.activeCollection !== 'jm-online') return loadLibrary();
  if (query !== submittedQuery || !state.online.hasSearched) rememberSearchScreen();
  submittedQuery = query;
  searchOnline(1);
});
$('#online-time').addEventListener('change', () => {
  $('#online-custom-dates').classList.toggle('hidden', $('#online-time').value !== 'custom');
  if (state.online.hasSearched && $('#online-time').value !== 'custom') rerunOnlineResults();
});
['online-mode', 'online-sort', 'online-category'].forEach((id) => {
  $(`#${id}`).addEventListener('change', () => {
    if (id === 'online-category' && state.online.browseCategory) state.online.browseCategory = $(`#${id}`).value;
    renderOnlineCategorySelection();
    if (state.online.hasSearched) rerunOnlineResults();
  });
});
['online-category-sort', 'online-category-time'].forEach((id) => {
  $(`#${id}`).addEventListener('change', () => {
    if (state.online.browseCategory) browseOnlineCategory(state.online.browseCategory, 1);
  });
});
['online-date-from', 'online-date-to'].forEach((id) => {
  $(`#${id}`).addEventListener('change', () => {
    if (state.online.hasSearched && $('#online-time').value === 'custom') rerunOnlineResults();
  });
});
$$('[data-online-token]').forEach((button) => button.addEventListener('click', () => {
  const input = $('#search-input');
  const separator = input.value.trim() ? ' ' : '';
  input.value = `${input.value.trim()}${separator}${button.dataset.onlineToken}`;
  input.focus();
}));
$('#online-prev').addEventListener('click', () => loadOnlinePage(Math.max(1, Number(state.online.response?.page || 1) - 1)));
$('#online-next').addEventListener('click', () => loadOnlinePage(Number(state.online.response?.page || 1) + 1));
$('#online-refresh-recommendations').addEventListener('click', () => loadOnlineRecommendations({ refresh: true }));
$('#online-rebuild-recommendations').addEventListener('click', () => {
  $('#online-recommendation-more').open = false;
  loadOnlineRecommendations({ rebuild: true, poll: true });
});
$('#jm-favorites-more').addEventListener('click', () => loadJmFavorites({ page: (state.jmFavorites?.page || 1) + 1 }).catch((error) => toast(`收藏读取失败：${error.message}`, 'error')));
$('#online-exclude-tags-toggle').addEventListener('click', () => {
  const panel = $('#online-exclude-tags-panel');
  const open = panel.classList.contains('hidden');
  panel.classList.toggle('hidden', !open);
  $('#online-exclude-tags-toggle').setAttribute('aria-expanded', String(open));
  renderRecommendationTagFilter();
  if (open) requestAnimationFrame(() => $('#online-exclude-tag-query').focus());
});
$('#online-exclude-tag-query').addEventListener('input', renderRecommendationTagFilter);
$('#online-exclude-tag-query').addEventListener('keydown', (event) => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  const first = $('#online-exclude-tag-results [data-first-excluded-result]');
  addExcludedRecommendationTag(first?.dataset.addExcludedTag || event.currentTarget.value);
});
$('#online-exclude-tags-panel').addEventListener('click', (event) => {
  const add = event.target.closest('[data-add-excluded-tag]');
  if (add) {
    addExcludedRecommendationTag(add.dataset.addExcludedTag);
    return;
  }
  const remove = event.target.closest('[data-remove-excluded-tag]');
  if (remove) removeExcludedRecommendationTag(remove.dataset.removeExcludedTag);
});
$('#online-clear-excluded-tags').addEventListener('click', () => setExcludedRecommendationTags([]));
$('#online-clear-temp-cache').addEventListener('click', clearOnlineTempCache);
$('#online-recommendation-sort').addEventListener('change', (event) => {
  state.online.recommendationSort = event.target.value;
  state.online.recommendationBatch = 0;
  try { uiStorage.setItem(ONLINE_RECOMMEND_SORT_KEY, state.online.recommendationSort); } catch (_) {}
  loadOnlineRecommendations({ poll: true }).catch((error) => toast(error.message, 'error'));
});
$('#online-profile-tags').addEventListener('click', (event) => {
  const button = event.target.closest('[data-profile-tag]');
  if (!button) return;
  startOnlineSearch(button.dataset.profileTag, button.dataset.profileMode || 'tag');
});
$('#online-section').addEventListener('click', (event) => {
  const view = event.target.closest('[data-online-view]')?.dataset.onlineView;
  if (view) {
    navigateOnlineView(view, { focus: view === 'search' });
    if (view === 'categories') openOnlineCategories();
    return;
  }
  const category = event.target.closest('[data-online-category-browse]');
  if (!category) return;
  browseOnlineCategory(category.dataset.onlineCategoryBrowse, 1);
});
$('#online-search-form').addEventListener('click', (event) => {
  const suggestion = event.target.closest('[data-online-suggestion]');
  if (suggestion) {
    startOnlineSearch(suggestion.dataset.onlineSuggestion, suggestion.dataset.onlineSuggestionMode || 'site');
    return;
  }
  const recent = event.target.closest('[data-online-recent]');
  if (recent) {
    startOnlineSearch(recent.dataset.onlineRecent, recent.dataset.onlineRecentMode || 'site');
    return;
  }
  if (event.target.closest('#online-clear-history')) {
    state.online.recentSearches = [];
    try { uiStorage.removeItem(ONLINE_SEARCH_HISTORY_KEY); } catch (_) {}
    renderOnlineSearchAssists();
    return;
  }
});
$('#exit-app').addEventListener('click', async () => {
  if (window.pywebview?.api?.window_action) await nativeWindowAction('close');
  else {
    await api('/api/app/exit', { method: 'POST' }).catch(() => {});
    window.close();
  }
});

document.addEventListener('keydown', (event) => {
  if (event.target.matches('.comic-card, .series-card') && ['Enter', ' '].includes(event.key)) {
    event.preventDefault();
    if (!event.repeat) event.target.click();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    $('#search-input').focus();
  }
  if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'h') {
    event.preventDefault();
    panicHideApp();
    return;
  }
  const topModal = modalStack.at(-1);
  if (event.key === 'Tab' && topModal) {
    const controls = $$(modalFocusSelector, topModal).filter((node) => node.getClientRects().length);
    const first = controls[0];
    const last = controls.at(-1);
    if (first && (!topModal.contains(document.activeElement) ||
        (event.shiftKey ? document.activeElement === first : document.activeElement === last))) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
    return;
  }
  if (event.key === 'Escape') {
    if (topModal) {
      if ($('.series-more[open]', topModal)) {
        $('.series-more', topModal).open = false;
        $('.series-more summary', topModal).focus();
      } else closeModal(topModal.id);
      return;
    }
    if (queueAnchor.classList.contains('is-open')) {
      setQueueOpen(false);
      $('#queue-toggle').focus();
    }
    else if ($('#online-recommendation-more').open) $('#online-recommendation-more').open = false;
    else if (!$('#context-menu').classList.contains('hidden')) {
      if ($('#quick-add-ball').classList.contains('is-open')) $('#quick-add-ball').focus();
      hideContextMenu();
    }
    else if (state.readerAutoSettingsOpen) setReaderAutoSettings(false);
    else {
      if (!$('#reader').classList.contains('hidden')) closeReader();
      else if ($('#detail-drawer').classList.contains('open')) closeDetail();
      else if (searchTrail.length) { event.preventDefault(); backFromSearch(); }
    }
  }
  const readerOpen = !$('#reader').classList.contains('hidden');
  const typing = event.target.matches('input, textarea, select');
  if (readerOpen && !typing && state.readerMode !== 'scroll' && ['ArrowLeft', 'PageUp', 'ArrowRight', 'PageDown'].includes(event.key)) {
    event.preventDefault();
    let direction = ['ArrowLeft', 'PageUp'].includes(event.key) ? -1 : 1;
    if (state.readerMode === 'book' && state.readerBookLeftForward && ['ArrowLeft', 'ArrowRight'].includes(event.key)) direction *= -1;
    turnReaderPage(direction);
  }
  if (readerOpen && state.readerAutoRunning && ['ArrowDown', 'ArrowUp', 'Home', 'End', 'PageDown', 'PageUp', ' '].includes(event.key)) stopReaderAutoScroll(true);
  if (readerOpen && !typing && event.key === '[') switchReaderChapter(-1);
  if (readerOpen && !typing && event.key === ']') switchReaderChapter(1);
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopReaderAutoScroll();
});

document.addEventListener('mousedown', (event) => {
  if (event.button !== 1) return;
  event.preventDefault();
}, true);

document.addEventListener('auxclick', (event) => {
  if (event.button !== 1) return;
  event.preventDefault();
  panicHideApp();
});

document.addEventListener('contextmenu', (event) => {
  const onlineCard = event.target.closest('.online-card');
  if (onlineCard) {
    const comic = onlineComicById(onlineCard.dataset.onlineId);
    if (!comic) return;
    event.preventDefault();
    showComicContextMenu(event, comic);
    return;
  }
  const comicCard = event.target.closest('.comic-card');
  if (comicCard) {
    const comic = findComic(comicCard.dataset.comicId);
    if (!comic) return;
    event.preventDefault();
    showComicContextMenu(event, comic);
    return;
  }
  const seriesCard = event.target.closest('.series-card');
  if (seriesCard) {
    const series = state.series.find((item) => item.id === seriesCard.dataset.seriesId);
    if (!series) return;
    event.preventDefault();
    showSeriesContextMenu(event, series);
    return;
  }
  const seriesMember = event.target.closest('.series-book-entry, .source-series-chapter');
  if (seriesMember) {
    const comic = state.activeSeries?.members?.find((item) => item.id === seriesMember.dataset.comicId);
    if (!comic) return;
    event.preventDefault();
    showComicContextMenu(event, comic);
    return;
  }
  const collectionRow = event.target.closest('[data-collection-row]');
  if (collectionRow) {
    const collection = state.collections.find((item) => item.id === collectionRow.dataset.collectionRow);
    if (!collection) return;
    event.preventDefault();
    showCollectionContextMenu(event, collection);
    return;
  }
  const smartCollection = event.target.closest('.nav-item[data-collection]');
  if (smartCollection) {
    event.preventDefault();
    showSmartCollectionContextMenu(event, smartCollection.dataset.collection || '');
  }
});

function pollTaskQueues() {
  Promise.allSettled([loadDownloads(), loadCaches()]).finally(() => {
    const active = [...state.downloads, ...state.caches].some((task) => ['queued', 'running'].includes(task.status));
    setTimeout(pollTaskQueues, active ? 1100 : 10_000);
  });
}

async function init() {
  await loadUiPreferences().catch((error) => toast(`偏好读取失败：${error.message}`, 'error'));
  applyTheme(uiStorage.getItem(THEME_STORAGE_KEY) || document.documentElement.dataset.theme, { persist: false });
  try {
    const savedOnlineSearches = JSON.parse(uiStorage.getItem(ONLINE_SEARCH_HISTORY_KEY) || '[]');
    state.online.recentSearches = Array.isArray(savedOnlineSearches)
      ? savedOnlineSearches.filter((item) => item && typeof item.query === 'string').slice(0, 8).map((item) => ({ query: item.query, mode: item.mode || 'site' }))
      : [];
  } catch (_) {
    state.online.recentSearches = [];
  }
  try {
    const savedExcludedTags = JSON.parse(uiStorage.getItem(ONLINE_RECOMMEND_EXCLUDED_TAGS_KEY) || '[]');
    state.online.excludedRecommendationTags = Array.isArray(savedExcludedTags)
      ? uniqueRecommendationTags(savedExcludedTags)
      : [];
  } catch (_) {
    state.online.excludedRecommendationTags = [];
  }
  $('#density-select').value = uiStorage.getItem('jmshelf-density') || 'comfortable';
  const savedRecommendationSort = uiStorage.getItem(ONLINE_RECOMMEND_SORT_KEY) || 'diverse';
  state.online.recommendationSort = [...$('#online-recommendation-sort').options].some((option) => option.value === savedRecommendationSort)
    ? savedRecommendationSort
    : 'diverse';
  $('#online-recommendation-sort').value = state.online.recommendationSort;
  renderRecommendationTagFilter();
  state.libraryFilter = uiStorage.getItem('jmshelf-library-filter') || 'all';
  const savedSort = uiStorage.getItem('jmshelf-library-sort') || 'updated';
  state.librarySort = [...$('#library-sort').options].some((option) => option.value === savedSort) ? savedSort : 'updated';
  $('#library-sort').value = state.librarySort;
  setOnlineView(state.online.view);
  setActivityFocus('library');
  renderOnlineSearchAssists();
  try {
    state.settings = await api('/api/settings');
    $('#sanity-mode').setAttribute('aria-checked', String(Boolean(state.settings.sanityMode)));
    const [onlinePreferences] = await Promise.all([
      api('/api/online/preferences'), loadCollections(), loadLibrary(), loadSeries(), loadProvider(), loadDownloads({ notify: false }), loadCaches({ notify: false })
    ]);
    if (onlinePreferences.persisted) {
      state.online.excludedRecommendationTags = uniqueRecommendationTags(onlinePreferences.excludedRecommendationTags || []);
    } else if (state.online.excludedRecommendationTags.length) {
      persistExcludedRecommendationTags().catch(() => {});
    }
    renderRecommendationTagFilter();
    renderLibrary();
  } catch (error) {
    toast(`初始化失败：${error.message}`, 'error', 8000);
  }
  setInterval(() => api('/api/heartbeat', { method: 'POST' }).catch(() => {}), 15_000);
  setTimeout(pollTaskQueues, 1100);
  if (state.provider?.authenticated) loadJmFavorites().catch(() => {});
  setInterval(() => loadSeries({ onlyIfChanged: true }).catch(() => {}), 60_000);
  api('/api/heartbeat', { method: 'POST' }).catch(() => {});
}

const desktopDeadline = Number(new URLSearchParams(location.search).get('deadline'));
const launchWait = desktopDeadline ? Math.max(0, Math.min(3000, desktopDeadline - Date.now())) : 3000;
const launchDeadline = setTimeout(enterApplication, launchWait);
const localReady = init();
Promise.allSettled([
  localReady,
  checkAppUpdate({ silent: true }),
  localReady.then(pollLibraryCheck),
  $('.launch-mark img').decode(),
]).finally(() => {
  clearTimeout(launchDeadline);
  enterApplication();
  mainAccount.start();
});
