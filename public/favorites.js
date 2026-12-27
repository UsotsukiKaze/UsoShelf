// Account favorites are independent of the local shelf and downloads.
export function createFavorites({state, api, toast, openAccount, reload}) {
  const root = '/api/provider/favorites'
  const ttl = 300000
  const known = new Map()
  const memberships = new Map()
  const pending = new Set()
  const probes = new Map()
  let username = ''
  let folders = []
  let selected = '0'
  let generation = 0
  let revision = 0
  let total = 0
  let complete = false
  let lastSync = 0
  let timer
  const storageKey = () => 'jm.favorite-index.' + encodeURIComponent(username)
  function album(item) {
    if (!item || item.kind === 'custom') return ''
    const id = [item.sourceSeriesId, item.seriesId, item.favoriteAlbumId, item.albumId, item.sourceId, item.queryId]
      .find(value => /^[1-9]\d*$/.test(String(value)))
    return id ? String(id) : ''
  }
  const value = id => known.has(id) ? known.get(id) : complete ? false : null
  function remember() {
    try {
      const ids = [...known].filter(([, saved]) => saved).map(([id]) => id)
      localStorage.setItem(storageKey(), JSON.stringify({ids, folders, total, complete, lastSync, groups:[...memberships]}))
    } catch { /* Storage may be disabled. */ }
  }
  function connect() {
    const next = state.provider?.authenticated ? state.provider.username : ''
    if (username === next) return
    generation++
    revision++
    clearTimeout(timer)
    closePicker()
    notice.remove()
    username = next
    state.jmFavorites = null
    state.jmFavoritesLoading = false
    state.jmFavoritesRequestId = (state.jmFavoritesRequestId || 0) + 1
    folders = []
    selected = '0'
    complete = false
    lastSync = total = 0
    known.clear()
    pending.clear()
    memberships.clear()
    probes.clear()
    if (username) {
      try {
        const saved = JSON.parse(localStorage.getItem(storageKey()))
        if (saved) {
          saved.ids.forEach(id => known.set(id, true))
          saved.groups.forEach(([id, folder]) => memberships.set(id, folder))
          folders = saved.folders
          total = saved.total
          complete = saved.complete
          lastSync = saved.lastSync
        }
      } catch { /* A fresh index will replace invalid cache entries. */ }
      scheduleSync(900)
    }
    render()
  }
  function scheduleSync(delay) {
    clearTimeout(timer)
    if (username) timer = setTimeout(() => sync().catch(() => {}), delay)
  }
  async function sync() {
    if (!username) return
    const ticket = ++revision
    const ids = new Set()
    let page = 1
    let pages = 1
    do {
      const params = new URLSearchParams({username, page})
      const result = await api(root + '/index?' + params)
      if (ticket !== revision || !Array.isArray(result.ids)) return
      if (page === 1) {
        folders = result.folders || []
        total = result.total
        pages = Math.min(result.pages || 1, 500)
      }
      for (const id of result.ids) {
        ids.add(id)
        known.set(id, true)
      }
      if (page === 1) render()
      page++
    } while (page <= pages)
    complete = ids.size >= total
    if (complete) {
      for (const id of known.keys()) if (!ids.has(id)) known.delete(id)
      for (const id of memberships.keys()) if (!ids.has(id)) memberships.delete(id)
    }
    lastSync = Date.now()
    remember()
    render()
  }
  function resume() {
    if (!username || document.hidden || Date.now() - lastSync < ttl) return
    scheduleSync(200)
    if (state.activeCollection === 'jm-favorites') reload().catch(() => {})
  }
  window.addEventListener('focus', resume)
  document.addEventListener('visibilitychange', resume)

  function absorb(data) {
    if (!username || data.username !== username) return
    if (data.folders) folders = data.folders
    const group = data.folder || '0'
    if (group === '0') total = data.total
    if (selected !== '0' && !folders.some(folder => folder.id === selected)) {
      selected = '0'
      reload().catch(error => toast(error.message, 'error'))
      return
    }
    for (const item of data.items || []) {
      const id = String(item.albumId)
      if (pending.has(id)) continue
      known.set(id, true)
      if (group !== '0') memberships.set(id, group)
    }
    render()
  }
  function draw(el) {
    const id = el.dataset.jmHeart
    const favorite = value(id)
    const busy = pending.has(id)
    const label = !username ? '登录 JM 后收藏' : busy ? '正在同步收藏' :
      favorite == null ? '查询 JM 收藏状态' : favorite ? '取消 JM 收藏' : '加入 JM 收藏'
    el.setAttribute('aria-label', label)
    el.title = label
    el.disabled = busy
    el.setAttribute('aria-busy', String(busy))
    el.setAttribute('aria-pressed', favorite == null ? 'mixed' : String(favorite))
    el.classList.toggle('is-offline', !username)
  }
  function drawMarks() {
    for (const el of document.querySelectorAll('[data-jm-mark]')) {
      el.classList.toggle('jm-marked', value(el.dataset.jmMark) === true)
    }
  }
  function render() {
    document.querySelectorAll('[data-jm-heart]').forEach(draw)
    drawMarks()
    const count = document.getElementById('jm-favorites-count')
    if (count) count.textContent = username ? total : '—'
    renderGroups()
  }
  function renderGroups() {
    const bar = document.getElementById('jm-groups')
    if (!bar) return
    bar.hidden = state.activeCollection !== 'jm-favorites' || !folders.length
    if (bar.hidden) return
    const scroll = bar.scrollLeft
    bar.replaceChildren()
    for (const group of [{id:'0',name:'全部'}, ...folders]) {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = group.name
      button.setAttribute('aria-pressed', String(selected === group.id))
      button.onclick = async () => {
        const old = selected
        selected = group.id
        state.jmFavorites = null
        renderGroups()
        try { await reload() }
        catch (error) {
          if (selected === group.id) selected = old
          renderGroups()
          toast(error.message, 'error')
        }
      }
      bar.append(button)
    }
    bar.scrollLeft = scroll
  }
  function probe(id) {
    if (!username || pending.has(id)) return Promise.resolve()
    if (probes.has(id)) return probes.get(id)
    const session = generation
    const task = api(root + '/' + id + '/status?' + new URLSearchParams({username})).then(result => {
      if (session !== generation || pending.has(id) || probes.get(id) !== task) return
      if (typeof result.favorite !== 'boolean') throw new Error('暂时无法查询收藏状态')
      if (value(id) !== result.favorite && complete) scheduleSync(900)
      known.set(id, result.favorite)
      known.set(result.albumId, result.favorite)
      render()
    }).finally(() => {
      if (probes.get(id) === task) probes.delete(id)
    })
    probes.set(id, task)
    return task
  }
  function bind(el, item) {
    const id = album(item)
    if (!el) return
    if (el.dataset.jmHeart === id && el.isConnected && el.closest(".jo-detail")) return
    el.hidden = !id
    el.dataset.jmHeart = id
    if (!id) return
    el.type = 'button'
    el.classList.add('jm-heart')
    el.innerHTML = '<span class="icon icon-heart" aria-hidden="true"></span>'
    draw(el)
    probe(id).catch(() => {})
  }
  function attach(selector, item) {
    const target = document.querySelector(selector)
    if (!target) return
    const el = target.previousElementSibling?.classList.contains('jm-heart') ?
      target.previousElementSibling : document.createElement('button')
    if (!el.parentNode) target.before(el)
    bind(el, item)
  }
  const notice = document.createElement('div')
  notice.className = 'jm-feedback'
  notice.setAttribute('role','status')
  let dismiss
  function message(text, action, run) {
    clearTimeout(dismiss)
    notice.textContent = text
    if (action) {
      const button = document.createElement('button')
      button.textContent = action
      button.onclick = () => { notice.remove(); run() }
      notice.append(button)
    }
    document.body.append(notice)
    dismiss = setTimeout(() => notice.remove(), 5000)
  }
  async function write(id, favorite, folderId, moveOnly = false) {
    if (!username) return openAccount()
    if (pending.has(id)) return
    const session = generation
    const previous = memberships.get(id)
    let shouldSync = !complete
    pending.add(id)
    probes.delete(id)
    revision++
    state.jmFavoritesRequestId = (state.jmFavoritesRequestId || 0) + 1
    state.jmFavoritesLoading = false
    render()
    try {
      const result = await api(root + '/' + id, {
        method:'PUT', body:{username, favorite, folderId, moveOnly}
      })
      if (generation !== session) return
      if (result.favorite !== favorite) throw new Error('收藏状态待确认')
      revision++
      const canonical = result.albumId
      known.set(id, favorite)
      known.set(canonical, favorite)
      if (result.changed) total = Math.max(0, total + (favorite ? 1 : -1))
      if (!favorite) {
        memberships.delete(id)
        memberships.delete(canonical)
        message('已取消收藏', '撤销', () => write(canonical, true, previous))
      } else if (result.moveFailed) {
        message('已收藏，分组未确认', '重新选择', () => choose(canonical))
      } else {
        if (result.folderId) memberships.set(canonical, result.folderId)
        message(result.folderId ? '已移入收藏夹' : '已收藏', folders.length ? '移动' : '', () => choose(canonical))
      }
      navigator.vibrate?.(12)
      remember()
      state.jmFavorites = null
      if (state.activeCollection === 'jm-favorites') {
        reload().catch(() => toast('收藏已更新，列表刷新失败', 'error'))
      }
    } catch (error) {
      if (session !== generation) return
      shouldSync = true
      known.set(id, null)
      message(error.message, '重新查询', () => probe(id).catch(e => toast(e.message,'error')))
    } finally {
      if (session === generation) {
        pending.delete(id)
        render()
        if (shouldSync) scheduleSync(1200)
      }
    }
  }
  async function toggle(id) {
    if (!username) return openAccount()
    if (pending.has(id)) return
    if (value(id) == null) {
      try { await probe(id) } catch (error) { toast(error.message,'error') }
      return
    }
    return write(id, !value(id))
  }
  const picker = document.createElement('dialog')
  picker.className = 'jm-picker'
  picker.setAttribute('aria-label','JM 收藏')
  document.body.append(picker)
  function closePicker() {
    if (!picker.open) return false
    picker.close()
    return true
  }
  picker.addEventListener('click', event => {
    if (event.target === picker) closePicker()
  })
  async function choose(id, quick = false) {
    if (!username) return openAccount()
    const session = generation
    try {
      if (value(id) == null) await probe(id)
      if (!folders.length && !lastSync) await sync()
    } catch (error) { return toast(error.message, 'error') }
    if (session !== generation || pending.has(id)) return
    const saved = value(id)
    if (saved == null) return
    const content = document.createElement('div')
    const title = document.createElement('strong')
    title.textContent = saved ? 'JM 收藏 · 移动到' : '加入 JM 收藏'
    content.append(title)
    function option(label, icon, run) {
      const button = document.createElement('button')
      const glyph = document.createElement('span')
      glyph.className = 'icon icon-' + icon
      button.append(glyph, label)
      button.onclick = () => { closePicker(); run() }
      content.append(button)
    }
    if (!saved) option('默认收藏', 'heart', () => write(id, true))
    for (const group of folders) {
      option(group.name, memberships.get(id) === group.id ? 'tick' : 'folder',
             () => write(id, true, group.id, saved))
    }
    if (saved && (quick || !folders.length)) option('取消 JM 收藏', 'heart', () => write(id, false))
    option('关闭', 'close', () => {})
    picker.replaceChildren(content)
    picker.showModal()
  }
  function menu(comic) {
    const id = album(comic)
    if (!id) return []
    if (!username) return [{label:'登录 JM 后收藏',icon:'heart',action:openAccount}]
    const account = username
    const saved = value(id)
    const label = saved == null ? 'JM 收藏…' : saved ? '取消 JM 收藏' : '加入 JM 收藏'
    const items = [{label, icon:'heart', disabled:pending.has(id),
      action:() => {
        if (account !== username) return toast('JM 账号已切换，请重新选择')
        return saved == null ? choose(id,true) : write(id,!saved)
      }}]
    if (folders.length && saved != null) items.push({
      label:saved ? '移动到收藏夹' : '选择收藏夹', icon:'folder', action:() => choose(id)
    })
    return items
  }
  let hold
  let origin
  let ignoreUntil = 0
  function cancelHold() { clearTimeout(hold) }
  document.addEventListener('pointerdown', event => {
    cancelHold()
    const el = event.target.closest('[data-jm-heart],[data-jm-quick]')
    if (!el || event.pointerType === 'mouse') return
    origin = {x:event.clientX,y:event.clientY}
    hold = setTimeout(() => {
      ignoreUntil = Date.now() + 750
      choose(el.dataset.jmHeart || el.dataset.jmQuick, true)
    }, 520)
  }, true)
  document.addEventListener('pointermove', event => {
    if (origin && Math.hypot(event.clientX-origin.x, event.clientY-origin.y) > 10) cancelHold()
  }, true)
  for (const event of ['pointerup','pointercancel']) {
    document.addEventListener(event, cancelHold, true)
  }
  document.addEventListener('contextmenu', event => {
    const el = event.target.closest('[data-jm-heart],[data-jm-quick]')
    if (!el) return
    event.preventDefault()
    event.stopImmediatePropagation()
    cancelHold()
    if (Date.now() >= ignoreUntil) choose(el.dataset.jmHeart || el.dataset.jmQuick, true)
  }, true)
  document.addEventListener('click', event => {
    const el = event.target.closest('[data-jm-heart],[data-jm-quick]')
    if (!el || (!el.dataset.jmHeart && Date.now() >= ignoreUntil)) return
    event.preventDefault()
    event.stopImmediatePropagation()
    if (Date.now() >= ignoreUntil) toggle(el.dataset.jmHeart)
  }, true)
  document.addEventListener('keydown', event => {
    if (picker.open && event.key === 'Escape') {
      event.stopImmediatePropagation()
      event.preventDefault()
      closePicker()
    }
  }, true)
  return {marked:id => value(String(id)) === true, connect, bind, attach, menu, absorb, drawMarks, renderGroups, closePicker,
    folder:() => selected, refresh:() => scheduleSync(100)}
}
