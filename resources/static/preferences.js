// The renderer presents the same schema as the desktop settings service.
// Browser guests keep a small, local-only subset and never contact administrative tools.
(() => {
  'use strict'

  const $ = id => document.getElementById(id)
  const desktop = !!window.electronAPI
  const windowId = window.electronAPI?.windowId
  const native = (name, args = {}) => window.nativeCall(name, args)
  const root = document.documentElement
  const dark = matchMedia('(prefers-color-scheme: dark)')
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const browserKey = 'md-view:reader'
  const readingKey = 'md-view:position:'
  const layoutKey = 'md-view:layout'
  const text = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char])
  const sections = {
    general: '通用与启动', appearance: '外观与布局', reading: '阅读与文档',
    workspace: '工作空间', agent: 'AI 与 Agent', network: '网络与共享',
    shortcuts: '快捷键与通知', privacy: '隐私与数据', about: '更新与关于'
  }
  const visibleSections = desktop ? Object.keys(sections) : ['appearance', 'reading', 'privacy']
  const descriptions = {
    restoreWorkspace: '关闭后，下次启动将打开默认工作目录。',
    startOnLogin: '仅适用于已安装的 Windows 应用。',
    trayEnabled: '从通知区域打开工作台或复制分享链接。',
    transparency: '关闭后使用不透明面板，适合远程桌面和低性能设备。',
    motion: '遵循系统的减少动态效果偏好。',
    uiScale: desktop ? '' : '小屏幕会自动限制放大倍数，确保操作按钮可见。',
    rememberPanels: '下次打开时恢复文件侧栏和大纲的显示状态。',
    rememberPosition: '阅读位置保存在此设备。带标题链接的文档优先定位标题。',
    defaultWorkspace: '未恢复工作区时使用，留空则打开桌面。',
    ignorePatterns: '用英文逗号分隔目录名。忽略的目录不出现在文件树和搜索中。',
    agentEnabled: '仅限本机已授权客户端，授权范围限定在指定工作区。',
    lanServerEnabled: '访客只能阅读共享内容。关闭共享不影响本机使用。',
    preferredPort: '重启后生效。端口被占用时自动选择可用端口。',
    shareHost: '只影响文档链接，留空使用当前地址。',
    sharePort: '设为 0 时跟随实际服务端口。',
    notifyAgent: '在当前工作台显示连接状态变化。',
    notifyTasks: '在当前工作台提示已完成的任务。'
  }
  const keywords = {
    workspace: '文件夹 目录 路径 最近 工程 忽略 搜索',
    agent: 'MCP 令牌 连接 配置 复制 权限 新增 客户端 授权 撤销 审批 待处理',
    network: 'LAN 访客 权限 地址 IP 分享 端口',
    privacy: '数据位置 历史记录 缓存 清理 配置 导入 导出 日志 脱敏',
    about: '版本 发行说明 检查更新 日志 诊断 GitHub',
    shortcuts: '组合键 热键'
  }
  const labels = {
    ask: '每次询问', 'minimize-to-tray': '最小化到托盘', exit: '退出应用',
    system: '跟随系统', light: '浅色', dark: '深色', yahei: '微软雅黑',
    pingfang: '苹方', lxgw: '霞鹜文楷', segoe: 'Segoe UI', inter: 'Inter'
  }
  const paths = {
    general: 'M4 6h6m4 0h6M4 12h10m4 0h2M4 18h2m4 0h10M10 4v4m6 2v4m-8 2v4',
    appearance: 'M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 2-2l-1-2a2 2 0 0 1 2-3h2a3 3 0 0 0 3-3 9 9 0 0 0-9-8ZM7.5 11h.1M10 7.5h.1M15 8h.1M17 11h.1',
    reading: 'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1Zm0 0v14',
    workspace: 'M3 19V5q0-1 1-1h5l2 3h9q1 0 1 1v11q0 1-1 1H4q-1 0-1-1ZM3 10h18',
    agent: 'M12 2v4M6 6h12a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2ZM1 12v3m22-3v3M9 11v3m6-3v3',
    network: 'M2 8q10-9 20 0M5 12q7-6 14 0M8 16q4-3 8 0M12 20h.1',
    shortcuts: 'M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2ZM6 9h.1M10 9h.1M14 9h.1M18 9h.1M6 12h.1M10 12h.1M14 12h.1M18 12h.1M8 15h8',
    privacy: 'M12 2 3 6v5q0 7 9 11 9-4 9-11V6ZM8 12l3 3 5-6',
    about: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 11v5m0-9v.1',
    close: 'M6 6l12 12M6 18 18 6',
    search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0ZM16 16l5 5',
    reset: 'M3 5v6h6M4 10a8 8 0 1 1 2 8',
    check: 'M5 12l4 4 10-10'
  }
  const icon = key => `<svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[key]}"/></svg>`
  const byKey = (entries, test) => Object.fromEntries(Object.entries(entries).filter(([key, value]) => test(key, value)))
  const defaultsOf = metadata => Object.fromEntries(Object.entries(metadata).map(([key, spec]) => [key, spec.default]))
  const message = err => err?.message || String(err)
  const readStorage = (key, fallback) => {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback } catch { return fallback }
  }
  function writeStorage(key, data) {
    try { localStorage.setItem(key, JSON.stringify(data)); return true } catch { return false }
  }
  let schema = {}, values = {}, revision, info, workspace, clients
  let pendingCount = 0
  let section = desktop ? 'general' : 'appearance'
  let initialized = false, renderSeq = 0, refreshSeq = 0, saveQueue = Promise.resolve()
  let savedTimer, conflict, editing
  const modal = document.createElement('dialog')
  modal.id = 'preferences'
  modal.setAttribute('aria-labelledby', 'pref-title')
  modal.innerHTML = `
    <aside class="pref-nav">
      <div class="pref-heading">设置</div>
      <label class="pref-search">${icon('search')}<input aria-label="搜索设置" type="search" id="pref-query" placeholder="搜索设置" autocomplete="off"></label>
      <nav aria-label="设置分类">${visibleSections.map(key => `<button data-section="${key}">${icon(key)}<span>${sections[key]}</span></button>`).join('')}</nav>
      <div class="pref-scope">${desktop ? '应用偏好 · 所有工作区' : '仅保存在此浏览器'}</div>
    </aside>
    <div class="pref-main">
      <header><h2 id="pref-title" tabindex="-1"></h2>
        <span id="pref-status" role="status"></span>
        <button class="pref-icon" data-action="close" aria-label="关闭设置" title="关闭设置">${icon('close')}</button>
      </header>
      <div id="pref-banner" role="alert" hidden></div>
      <div id="pref-scroll" tabindex="-1"></div>
      <footer><span>${desktop ? '更改自动保存' : '在本机应用中管理工作区和共享权限'}</span><button data-action="reset" hidden>${icon('reset')} 恢复此类默认值</button></footer>
    </div>`
  document.body.append(modal)
  const content = $('pref-scroll'), query = $('pref-query'), banner = $('pref-banner')
  const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key)
  const showStatus = status => {
    clearTimeout(savedTimer)
    $('pref-status').textContent = status
    if (status === '已保存') savedTimer = setTimeout(() => { $('pref-status').textContent = '' }, 2400)
  }
  function report(error) {
    showStatus('')
    banner.hidden = false
    banner.textContent = message(error)
    if (!modal.open) window.pushRequestMessage?.(message(error), 'error')
  }
  function dismiss() {
    conflict = null
    banner.hidden = true
    banner.textContent = ''
  }
  function format(key, value) {
    if (key === 'uiScale') return value + '%'
    if (key === 'fontSize' || key === 'readingWidth') return value + ' px'
    if (typeof value === 'boolean') return value ? '开启' : '关闭'
    return labels[value] || String(value || (key === 'sharePort' ? '自动' : '留空'))
  }
  function input(key) {
    const spec = schema[key], val = values[key], name = text(spec.label)
    const attrs = `id="pref-${key}" data-field="${key}" aria-label="${name}"`
    if (key === 'theme') {
      return `<div class="pref-themes" role="group" aria-label="外观模式">${spec.options.map(mode =>
        `<button data-theme-choice="${mode}" aria-pressed="${val === mode}"><span class="pref-theme-sample"><i></i><i></i><i></i></span><span>${labels[mode]}${icon('check')}</span></button>`).join('')}</div>`
    }
    if (spec.type === 'boolean') return `<input type="checkbox" role="switch" ${attrs} ${val ? 'checked' : ''}>`
    if (spec.options) {
      const choices = spec.options.map(option => `<option value="${text(option)}" ${val === option ? 'selected' : ''} ${option === 'minimize-to-tray' && !values.trayEnabled ? 'disabled' : ''}>${text(format(key, option))}</option>`)
      return `<select ${attrs}>${choices.join('')}</select>`
    }
    if (key.startsWith('shortcut')) return `<button class="pref-binding" data-binding="${key}" aria-label="修改${name}的快捷键">${text(val)}</button>`
    if (spec.type === 'string') return `<input type="text" ${attrs} placeholder="${key === 'defaultWorkspace' ? '系统桌面' : key === 'ignorePatterns' ? '例如 build, target' : '跟随服务地址'}" value="${text(val)}" spellcheck="false">`
    return `<input type="number" ${attrs} min="${spec.min}" max="${spec.max}" step="${spec.step}" value="${text(val)}" required>`
  }

  const button = (action, label, extra = '') => `<button type="button" data-action="${action}" ${extra}>${text(label)}</button>`
  const row = (label, hint = '', controls = '', attrs = '') => `<div class="pref-row" ${attrs}>
    <div class="pref-meta"><strong>${text(label)}</strong>${hint ? `<p>${text(hint)}</p>` : ''}</div>
    ${controls ? `<div class="pref-controls">${controls}</div>` : ''}
  </div>`
  function field(key) {
    const spec = schema[key]
    const reset = `<button class="pref-icon pref-undo" data-reset="${key}" ${values[key] === spec.default ? 'disabled' : ''} title="恢复默认值 · ${text(format(key, spec.default))}" aria-label="恢复${text(spec.label)}的默认值">${icon('reset')}</button>`
    const wide = key === 'theme' || ['ignorePatterns', 'defaultWorkspace'].includes(key)
    const disabled = key === 'startOnLogin' && (!info?.packaged || info?.platform !== 'win32')
    return row(spec.label, descriptions[key], disabled ? '<small>当前不可用</small>' : input(key) + reset, `data-row="${key}" data-size="${wide ? 'wide' : 'compact'}"`)
  }

  const versionText = () => info?.version ? `MDPreviewTool · v${info.version}` : 'MDPreviewTool'
  function extras(key) {
    switch (key) {
      case 'workspace': {
        if (!workspace) return row('工作目录', '正在读取…')
        const recent = (workspace.recent || []).filter(item => item !== workspace.effectivePath)
        return row('当前工作目录', workspace.effectivePath, button('pick', '选择文件夹'))
          + (recent.length ? row('最近打开', '只清除列表，不删除本地文件。', button('forget', '清除记录'))
            + recent.map(item => row(item, '', button('switch', '打开', `data-path="${text(item)}"`))).join('') : '')
      }
      case 'agent': {
        if (!clients) return row('MCP 客户端', '正在读取…')
        return row('MCP 客户端', '使用 Node.js 运行本机适配器，在客户端安全设置 MDP_AGENT_TOKEN。配置不含令牌。',
          (clients.config ? button('copyConfig', '复制配置') : '') + button('refreshAgents', '刷新'))
          + (pendingCount ? row('待处理授权', `有 ${pendingCount} 项操作需要本机确认。`, button('pending', '查看请求')) : '')
          + (values.agentEnabled ? `<section class="pref-create">
            <strong>授权新客户端</strong>
            <p>授权仅适用于当前工作区。请妥善保存首次显示的令牌。</p>
            <div class="pref-create-fields">
              <input id="pref-agent-name" aria-label="客户端名称" placeholder="客户端名称" maxlength="60" autocomplete="off">
              <select id="pref-access" aria-label="授权权限"><option value="read">只读</option><option value="write">允许修改</option></select>
              ${button('authorize', '创建授权', 'class="pref-primary"')}
            </div>
            <div id="pref-token" hidden></div>
          </section>` : '')
          + (clients.clients?.length ? clients.clients.map(client =>
            row(client.label, [client.access === 'write' ? '允许修改' : '只读', client.workspace, client.lastSeen ? '最近连接 ' + new Date(client.lastSeen).toLocaleString() : '尚未连接'].join(' · '),
              button('revoke', '撤销', `data-id="${text(client.id)}"`))).join('') : row('尚未授权客户端'))
      }
      case 'network':
        return row('实际访问地址', values.lanServerEnabled ? info?.lanUrl : `仅本机 · 127.0.0.1:${info?.port || location.port}`,
          values.lanServerEnabled && info?.lanUrl ? button('copyLink', '复制地址') : '')
      case 'shortcuts':
        return row('固定快捷键', 'Ctrl + 1 至 9 切换标签，双击 Shift 搜索，Esc 返回。')
      case 'privacy':
        return (desktop ? row('本机数据目录', info?.dataPath || '正在读取…') + row('应用缓存', '清空后重新解析文件，不更改项目内容。', button('cache', '清空缓存')) : '')
          + row('浏览记录', '清空当前窗口的访问记录和本机阅读位置，保留已打开的标签。', button('clearHistory', '清除记录'))
          + (desktop ? row('迁移偏好设置', '导入和导出不包含密钥、授权、私有路径与敏感开关。',
            button('import', '导入') + button('export', '导出') + '<input id="pref-import" type="file" accept=".json,application/json" hidden>') : '')
      case 'about':
        return row(versionText(), 'Windows 桌面版', button('update', '检查更新') + button('releases', '发行说明'))
          + row('诊断信息', '查看已脱敏的运行信息，不含密钥和文档正文。', button('diagnostics', '查看'))
          + '<div id="pref-result" hidden></div>'
      default: return ''
    }
  }
  const groupKeys = group => Object.keys(schema).filter(key => schema[key].group === group)
  function draw() {
    const search = query.value.trim().toLowerCase()
    const match = terms => !search || terms.join(' ').toLowerCase().includes(search)
    $('pref-title').textContent = search ? '搜索结果' : sections[section]
    modal.querySelectorAll('[data-section]').forEach(item => {
      item.setAttribute('aria-current', String(!search && item.dataset.section === section))
    })
    modal.querySelector('[data-action="reset"]').hidden = !!search || !groupKeys(section).length
    if (!initialized) {
      content.innerHTML = row('正在读取设置…')
      return
    }
    const groups = search ? visibleSections : [section]
    const html = groups.map(group => {
      const matchGroup = match([sections[group]])
      const fields = groupKeys(group).filter(key => matchGroup || match([key, schema[key].label, descriptions[key], format(key, values[key])]))
      const extra = matchGroup || match([keywords[group] || '']) ? extras(group) : ''
      if (!fields.length && !extra) return ''
      const title = search ? `<h3>${sections[group]}</h3>` : ''
      return title + fields.map(field).join('') + extra
    }).join('')
    content.innerHTML = html || row('没有匹配的设置', '换个关键词试试。')
    editing = null
  }
  async function refreshExtras() {
    if (!desktop || !modal.open) return
    const seq = ++renderSeq
    const needed = query.value.trim() ? visibleSections : [section]
    const actions = []
    if (needed.includes('workspace')) actions.push(native('workspace.get').then(data => { if (seq === renderSeq) workspace = data }))
    if (needed.includes('agent')) {
      actions.push(native('agent.list').then(data => { if (seq === renderSeq) clients = data }))
      actions.push(native('approval.list').then(data => { if (seq === renderSeq) pendingCount = data.length }))
    }
    if (needed.some(name => ['network', 'about', 'privacy'].includes(name))) actions.push(native('app.info').then(data => { if (seq === renderSeq) info = data }))
    if (!actions.length) return
    try {
      await Promise.all(actions)
      if (modal.open && seq === renderSeq && !content.contains(document.activeElement) && !$('pref-token')?.textContent) draw()
    } catch (error) { if (seq === renderSeq) report(error) }
  }
  function paint(previous = {}) {
    const theme = values.theme === 'system' ? (dark.matches ? 'dark' : 'light') : values.theme
    if (root.dataset.theme !== theme) {
      root.dataset.theme = theme
      document.body.classList.toggle('theme-light', theme === 'light')
      root.style.colorScheme = theme
    }
    const motion = values.motion && !reduced.matches ? 'on' : 'off'
    if (root.dataset.motion !== motion) root.dataset.motion = motion
    if (previous.transparency !== values.transparency) root.dataset.transparency = values.transparency ? 'on' : 'off'
    if (previous.wrapCode !== values.wrapCode) root.dataset.wrap = values.wrapCode ? 'on' : 'off'
    if (['fontFamily', 'codeFont', 'fontSize', 'lineHeight', 'readingWidth'].some(k => previous[k] !== values[k])) {
      const font = FONT_FAMILY_MAP[values.fontFamily] || FONT_FAMILY_MAP.system
      const codeFont = CODE_FONT_MAP[values.codeFont] || CODE_FONT_MAP.Consolas
      for (const [name, value] of Object.entries({
        '--reading-size': values.fontSize + 'px', '--md-font-size': values.fontSize + 'px',
        '--reading-height': values.lineHeight, '--reading-width': values.readingWidth + 'px',
        '--reading-font': font, '--md-font-family': font,
        '--code-font': codeFont, '--md-code-font': codeFont
      })) root.style.setProperty(name, value)
    }
    if (!desktop && previous.uiScale !== values.uiScale) scaleBrowser()
    if (desktop && Object.keys(bindings).some(k => previous[k] !== values[k])) {
      for (const node of document.querySelectorAll('.menu-shortcut')) {
        node.dataset.defaultKey ??= node.textContent.trim()
        const key = Object.keys(schema).find(key => key.startsWith('shortcut') && schema[key].default === node.dataset.defaultKey)
        if (key) node.textContent = values[key]
      }
      const opener = $('btn-settings')
      if (opener) {
        const label = '设置 · ' + values.shortcutSettings
        if (opener.dataset.tooltip) opener.dataset.tooltip = label
        else opener.title = label
      }
    }
  }
  function scaleBrowser() {
    if (!initialized) return
    const scale = Math.min(values.uiScale / 100, Math.max(1, window.innerWidth / 320))
    root.style.zoom = String(scale)
    document.body.style.height = 'calc(100dvh / ' + scale + ')'
  }
  if (!desktop) window.addEventListener('resize', scaleBrowser)
  function adopt(state) {
    const prev = values
    schema = state.schema || schema
    values = { ...defaultsOf(schema), ...state.values }
    revision = state.revision
    initialized = true
    paint(prev)
    if (desktop && (prev.shareHost !== values.shareHost || prev.sharePort !== values.sharePort)) {
      const host = values.shareHost || ''
      targetLanIp = host.includes(':') && !host.startsWith('[') ? '[' + host + ']' : host
      targetLanPort = values.sharePort ? String(values.sharePort) : ''
      if (currentFilePath) window.syncDesktopUrlBar?.()
    }
    if (prev.rememberPanels && !values.rememberPanels) {
      if (reading) reading.layout = {}
      removeStored(layoutKey)
    }
    if (!prev.rememberPanels && values.rememberPanels) applyLayout()
    if (!prev.rememberPosition && values.rememberPosition) restorePosition()
    if (prev.rememberPosition && !values.rememberPosition) clearPositions()
    if (modal.open) syncFields(prev)
  }
  function syncFields(before) {
    // Update only changed rows; never erase a pending edit, credential or active search.
    for (const node of content.querySelectorAll('[data-row]')) {
      const key = node.dataset.row
      if (editing?.key === key) continue
      if (values[key] === before[key] && !(key === 'closePreference' && before.trayEnabled !== values.trayEnabled)) continue
      const focus = node.contains(document.activeElement)
      node.outerHTML = field(key)
      if (focus) (document.querySelector(`#preferences [data-row="${key}"] [aria-pressed="true"]`) || $('pref-' + key) || content.querySelector(`[data-binding="${key}"]`))?.focus({ preventScroll: true })
    }
    if (before.agentEnabled !== values.agentEnabled || before.lanServerEnabled !== values.lanServerEnabled) {
      if (!editing && !$('pref-token')?.textContent) draw()
    }
  }

  const legacySettings = metadata => {
    const old = readStorage('md_preview_app_settings', null)
    if (!old || typeof old !== 'object') return {}
    const changes = {}
    for (const key of ['theme', 'fontFamily', 'codeFont', 'fontSize']) {
      const value = key === 'fontSize' ? Number.parseInt(old[key], 10)
        : key === 'theme' && old[key] === 'auto' ? 'system' : old[key]
      if (validLocalValue(metadata[key], value)) changes[key] = value
    }
    return changes
  }
  function validLocalValue(def, value) {
    if (!def) return false
    if (def.options) return def.options.includes(value)
    if (def.type === 'boolean') return typeof value === 'boolean'
    if (def.type === 'integer' && !Number.isInteger(value)) return false
    if (typeof value !== 'number' || value < def.min || value > def.max) return false
    const increments = (value - def.min) / def.step
    return Math.abs(increments - Math.round(increments)) < 1e-7
  }
  function readBrowser() {
    const stored = readStorage(browserKey, null)
    const clean = byKey(stored?.values || legacySettings(schema), (key, value) => validLocalValue(schema[key], value))
    return { values: { ...defaultsOf(schema), ...clean }, revision: stored?.revision || 0 }
  }
  async function load() {
    if (desktop) {
      const [state, app] = await Promise.all([native('settings.get'), native('app.info'), loadReading()])
      info = app
      const changes = state.legacy && legacySettings(state.schema)
      if (changes && Object.keys(changes).length) {
        try {
          const migrated = await native('settings.update', { changes, revision: state.revision })
          adopt({ ...state, ...migrated })
        } catch { adopt(await native('settings.get')) }
      } else adopt(state)
    } else {
      const response = await fetch('/static/preferences.json')
      if (!response.ok) throw new Error('无法读取浏览偏好')
      schema = byKey(await response.json(), (_, field) => ['appearance', 'reading'].includes(field.group))
      adopt(readBrowser())
    }
    if (modal.open) { draw(); refreshExtras() }
  }
  async function refresh() {
    const seq = ++refreshSeq
    const fresh = desktop ? await native('settings.get') : readBrowser()
    if (seq === refreshSeq && revision !== fresh.revision) adopt(fresh)
  }
  function resolveConflict(changes, state) {
    adopt(state)
    showStatus('')
    conflict = changes
    const labels = Object.keys(changes).map(key => `${schema[key].label} · 当前${format(key, values[key])} / 本次${format(key, changes[key])}`)
    banner.hidden = false
    banner.innerHTML = `<p>设置已被其他操作修改。${text(labels.join('，'))}</p>${button('reload', '使用当前值')}${button('overwrite', '重新应用本次修改')}`
  }
  function save(changes, kind = 'update', base = values) {
    const keys = Object.keys(changes)
    const run = async () => {
      dismiss()
      if (!keys.length) return
      showStatus('正在保存…')
      try {
        const fresher = !desktop && readBrowser()
        if (fresher && fresher.revision !== revision) adopt(fresher)
        const competing = keys.some(key => values[key] !== base[key] && values[key] !== changes[key])
        if (competing) return resolveConflict(changes, { values, revision })
        let state
        if (desktop) {
          const payload = kind === 'reset' ? { keys } : kind === 'import' ? { values: changes } : { changes }
          state = await native('settings.' + kind, { ...payload, revision })
        } else {
          if (keys.some(key => !validLocalValue(schema[key], changes[key]))) throw new Error('设置值无效')
          state = { values: { ...values, ...changes }, revision: revision + 1 }
          if (!writeStorage(browserKey, state)) throw new Error('浏览器未允许保存本地数据')
        }
        ++refreshSeq
        adopt(state)
        showStatus(keys.some(key => schema[key].restart) ? '已保存 · 重启后生效' : '已保存')
      } catch (error) {
        if (desktop && error.code === 'CONFLICT' && error.details?.revision) {
          resolveConflict(changes, await native('settings.get'))
        } else {
          if (modal.open) draw()
          report(error)
        }
      }
    }
    saveQueue = saveQueue.then(() => !desktop && navigator.locks ? navigator.locks.request(browserKey, run) : run()).catch(report)
    return saveQueue
  }
  function change(key, value, base = values) {
    const patch = { [key]: value }
    if (key === 'trayEnabled' && !value && values.closePreference === 'minimize-to-tray') patch.closePreference = 'ask'
    return save(patch, 'update', base)
  }
  modal.addEventListener('input', e => {
    const key = e.target.dataset.field
    if (key && ['text', 'number'].includes(e.target.type) && editing?.key !== key) editing = { key, base: values }
  })
  modal.addEventListener('change', e => {
    const { target } = e
    if (target.id === 'pref-import' && target.files?.[0]) {
      importPreferences(target.files[0]).catch(report)
      target.value = ''
      return
    }
    const key = target.dataset.field
    if (!key) return
    const base = editing?.key === key ? editing.base : values
    editing = null
    if (!target.validity.valid) {
      report(target.validationMessage)
      target.value = values[key]
      return
    }
    const type = schema[key].type
    const val = type === 'string' ? target.value.trim() : type === 'boolean' ? target.checked : Number(target.value)
    change(key, val, base)
  })
  function open(group = 'general', search = '') {
    window.closeAllMenuDropdowns?.()
    const normalized = group === 'basic' ? 'general' : group
    section = visibleSections.includes(normalized) ? normalized : visibleSections[0]
    query.value = search
    if (!modal.open) modal.showModal()
    draw()
    content.scrollTop = 0
    if (search) query.focus()
    else $('pref-title').focus({ preventScroll: true })
    refreshExtras()
    if (initialized) refresh().catch(report)
    else ready.catch(loadError)
    return state()
  }
  function close() {
    if (!modal.open) return state()
    stopRecording()
    ++renderSeq
    content.replaceChildren()
    editing = null
    dismiss()
    modal.close()
    return state()
  }
  function state() { return { open: modal.open, section, query: query.value, sections: visibleSections } }
  function search(query) { return open(section, query) }
  query.addEventListener('input', () => {
    draw()
    content.scrollTop = 0
    if (query.value.trim() && (!workspace || !clients)) refreshExtras()
  })
  modal.addEventListener('cancel', e => { e.preventDefault(); close() })
  modal.addEventListener('pointerdown', e => {
    if (e.target !== modal) return
    const bounds = modal.getBoundingClientRect()
    if (e.clientX < bounds.left || e.clientX > bounds.right || e.clientY < bounds.top || e.clientY > bounds.bottom) close()
  })
  async function importPreferences(file) {
    if (file.size > 1048576) throw new Error('配置文件超过 1 MB')
    const obj = JSON.parse(await file.text())
    if (!obj?.values || typeof obj.values !== 'object' || Array.isArray(obj.values)) throw new Error('请选择已导出的偏好设置文件')
    const allowed = byKey(obj.values, key => has(schema, key) && !schema[key].sensitive)
    const changes = byKey(allowed, (key, value) => values[key] !== value)
    const count = Object.keys(changes).length
    if (!count) return showStatus('没有可导入的更改')
    if (confirm(`将更新 ${count} 项偏好设置，继续导入？`)) await save(changes, 'import')
  }
  async function exportPreferences() {
    const { values: exported } = await native('settings.export')
    const data = { values: byKey(exported, key => has(schema, key) && !schema[key].sensitive) }
    const file = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(file)
    const link = document.createElement('a')
    link.download = 'MDPreviewTool-settings.json'
    link.href = url
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  async function workspaceAction(action, path) {
    if (!workspace) return
    const original = workspace
    try {
      const updated = await native('workspace.' + action, { revision: original.revision, ...(path ? { path } : {}) })
      if (!updated || updated.cancelled) return
      workspace = updated
      if (updated.effectivePath && updated.effectivePath !== original.effectivePath && currentWorkspaceConfig?.effectivePath !== updated.effectivePath) {
        await window.finalizeWorkspaceChange?.({ ...currentWorkspaceConfig, ...updated })
      }
      draw()
    } catch (error) {
      workspace = await native('workspace.get')
      draw()
      throw error
    }
  }
  async function authorize() {
    const label = $('pref-agent-name').value.trim()
    const access = $('pref-access').value
    if (!label) throw new Error('请输入客户端名称')
    if (access === 'write' && !confirm('允许此客户端修改当前工作区中的内容？')) return
    const tokenBox = $('pref-token')
    const result = await native('agent.create', { label, access })
    // Never write credentials to the DOM unless a user has just created this key.
    if (!tokenBox.isConnected) {
      await native('agent.revoke', { id: result.id })
      return
    }
    tokenBox.hidden = false
    tokenBox.innerHTML = `<p>本次令牌只显示一次。保存后请关闭此提示。</p><code></code>${button('copyToken', '复制令牌')}${button('dismissToken', '已保存')}`
    tokenBox.querySelector('code').textContent = result.token
    $('pref-agent-name').value = ''
    modal.querySelector('[data-action="authorize"]').disabled = true
  }
  async function refreshAgents() {
    clients = await native('agent.list')
    if (modal.open) draw()
  }
  async function copy(text) {
    await navigator.clipboard.writeText(text)
    showStatus('已复制')
  }
  async function about(action) {
    const result = $('pref-result')
    const response = await native(action === 'update' ? 'app.checkUpdate' : 'app.diagnostics')
    result.hidden = false
    if (action === 'update') {
      result.textContent = info.version.replace(/^v/, '') === response.version.replace(/^v/, '')
        ? '当前已是最新版本' : `最新发行版 · ${response.version}。请在发行说明中查看。`
    } else {
      result.innerHTML = '<pre></pre>'
      result.querySelector('pre').textContent = JSON.stringify(response, null, 2)
    }
  }
  async function perform(action, el) {
    switch (action) {
      case 'close': return close()
      case 'retry':
        if (desktop && !window.nativeCall) return location.reload()
        ready = load()
        return ready.catch(loadError)
      case 'reload': dismiss(); return draw()
      case 'overwrite': if (conflict) return save(conflict); return
      case 'reset':
        if (confirm(`将「${sections[section]}」恢复为默认设置？`)) {
          const keys = groupKeys(section).filter(key => !(key === 'startOnLogin' && !info?.packaged))
          return save(Object.fromEntries(keys.map(k => [k, schema[k].default])), 'reset')
        }
        return
      case 'pick': return workspaceAction('pick')
      case 'switch': return workspaceAction('set', el.dataset.path)
      case 'forget': return workspaceAction('forget')
      case 'cache': await native('cache.clear'); showStatus('缓存已清空'); return
      case 'clearHistory': await clearHistory(); showStatus('记录已清除'); return
      case 'import': $('pref-import').click(); return
      case 'export': return exportPreferences()
      case 'copyLink': return copy(info.lanUrl)
      case 'copyConfig': return copy(JSON.stringify(clients.config, null, 2))
      case 'pending': return window.openPendingApprovals()
      case 'authorize': return authorize()
      case 'refreshAgents': return refreshAgents()
      case 'copyToken': return copy($('pref-token').querySelector('code').textContent)
      case 'dismissToken': $('pref-token').replaceChildren(); return refreshAgents()
      case 'revoke':
        if (confirm('撤销后该客户端将无法继续访问。确认撤销？')) {
          await native('agent.revoke', { id: el.dataset.id })
          return refreshAgents()
        }
        return
      case 'releases': return native('app.openReleases')
      case 'update':
      case 'diagnostics': return about(action)
    }
  }
  modal.addEventListener('click', async e => {
    const el = e.target.closest('button')
    if (!el || el.disabled) return
    const data = el.dataset
    if (data.binding) return record(el)
    stopRecording()
    if (data.section) return open(data.section)
    if (data.themeChoice) return change('theme', data.themeChoice)
    if (data.reset) return save({ [data.reset]: schema[data.reset].default }, 'reset')
    if (!data.action) return
    if (!['overwrite', 'reload'].includes(data.action)) dismiss()
    el.setAttribute('aria-busy', 'true')
    el.disabled = true
    try { await perform(data.action, el) } catch (error) { report(error) } finally {
      el.removeAttribute('aria-busy')
      el.disabled = data.action === 'authorize' && !!$('pref-token')?.textContent
    }
  })

  let recording
  function stopRecording() {
    if (recording) {
      recording.textContent = values[recording.dataset.binding]
      recording.removeAttribute('data-recording')
      recording = null
    }
  }
  function record(el) {
    stopRecording()
    recording = el
    el.dataset.recording = 'true'
    el.textContent = '请按组合键…'
    el.focus()
    el.addEventListener('blur', stopRecording, { once: true })
  }
  function keyName(e) {
    if (!(e.ctrlKey || e.metaKey) || !/^Key[A-Z]$/.test(e.code)) return ''
    return 'Ctrl+' + (e.altKey ? 'Alt+' : '') + (e.shiftKey ? 'Shift+' : '') + e.code.slice(3)
  }
  const bindings = {
    shortcutSettings: () => open(),
    shortcutSidebar: () => window.toggleSidebarView(),
    shortcutOutline: () => window.toggleTocView(),
    shortcutSearch: () => window.openLocalSearch(),
    shortcutCloseTab: () => currentFilePath && window.closeTab(currentFilePath),
    shortcutWorkspace: () => workspace ? workspaceAction('pick') : native('workspace.get').then(data => { workspace = data; return workspaceAction('pick') }),
    shortcutNewWindow: () => window.handleNewWindow(),
    shortcutRestart: () => window.handleRestartApp(),
    shortcutMinimize: e => window.handleWindowMinimize(e)
  }
  const legacyKeys = new Set(['Ctrl+Alt+S', 'Ctrl+B', 'Ctrl+F', 'Ctrl+W', 'Ctrl+O', 'Ctrl+Shift+N', 'Ctrl+Shift+R'])
  window.addEventListener('keydown', e => {
    if (e.isComposing) return
    const combo = keyName(e)
    if ($('agent-permission')?.open || $('close-modal-overlay')?.open) return
    if (modal.open) {
      if (e.key === 'Escape') {
        e.preventDefault(); e.stopImmediatePropagation()
        if (recording) stopRecording()
        else close()
        return
      }
      if (recording && !['Shift', 'Alt', 'Meta', 'Control', 'Tab'].includes(e.key)) {
        e.stopImmediatePropagation(); e.preventDefault()
        if (!combo || /^Ctrl\+[ACVXYZ]$/.test(combo)) return report('请使用 Ctrl 与字母组合，避开常用编辑键。可加按 Alt 或 Shift。')
        const key = recording.dataset.binding
        const duplicate = Object.keys(bindings).find(id => id !== key && values[id] === combo)
        if (duplicate) return report('此组合键已用于「' + schema[duplicate].label + '」')
        stopRecording()
        change(key, combo)
        return
      }
      if (e.key === 'Enter' && e.target.matches('input[data-field]')) {
        e.preventDefault()
        e.target.blur()
      }
      if (combo === 'Ctrl+F') { e.preventDefault(); query.focus(); query.select() }
      if (combo === values.shortcutSettings || combo === 'Ctrl+W') { e.preventDefault(); close() }
      // Suppress document-level shortcuts without blocking normal form editing.
      if (combo || e.key === 'Shift' || e.key === 'Enter') e.stopImmediatePropagation()
      return
    }
    if (!desktop && combo === 'Ctrl+Alt+S') {
      e.stopImmediatePropagation()
      e.preventDefault()
      if (!e.repeat) open('appearance')
      return
    }
    if (!desktop || !combo || !initialized) return
    const binding = Object.keys(bindings).find(id => values[id] === combo)
    if (!binding && !legacyKeys.has(combo)) return
    e.stopImmediatePropagation()
    e.preventDefault()
    if (!e.repeat && binding) Promise.resolve(bindings[binding](e)).catch(report)
  }, true)

  // Desktop profiles live outside Chromium's origin store. Changing the HTTP
  // port must not reset a window's reading position or resurrect prior projects.
  const paneIds = ['sidebar-container', 'toc-container']
  let reading, appliedLayout, readingSeq = 0
  let loadingScope = ''
  const activeScope = () => currentWorkspaceConfig?.effectivePath || ''
  async function loadReading() {
    const seq = ++readingSeq
    loadingScope = activeScope()
    try {
      const snapshot = await native('reading.get', { windowId })
      if (seq !== readingSeq) return
      reading = snapshot
      if (initialized && activeScope() === reading.workspace) {
        applyLayout()
        restorePosition()
      }
    } catch (err) {
      if (seq === readingSeq) report(err)
    } finally {
      if (seq === readingSeq) loadingScope = ''
    }
  }
  function applyLayout() {
    if (!values.rememberPanels || (desktop && reading?.workspace !== activeScope())) return
    const layout = desktop ? reading.layout : readStorage(layoutKey, {})
    appliedLayout = reading
    for (const id of paneIds) {
      if (typeof layout[id] === 'boolean' && $(id) && (layout[id] !== ($(id).style.display !== 'none'))) {
        $(id).style.display = layout[id] ? 'flex' : 'none'
      }
    }
  }
  function remember(data) {
    if (!desktop || !reading || reading.workspace !== activeScope()) return
    native('reading.remember', { windowId, workspace: reading.workspace, ...data }).catch(error => {
      if (error.code !== 'WORKSPACE_CHANGED') report(error)
    })
  }
  const layoutObserver = new MutationObserver(() => {
    if (!values.rememberPanels) return
    const layout = Object.fromEntries(paneIds.map(id => [id, $(id)?.style.display !== 'none']))
    if (!desktop) return writeStorage(layoutKey, layout)
    if (reading && reading.workspace === activeScope() && paneIds.some(id => layout[id] !== reading.layout[id])) {
      reading.layout = layout
      remember({ layout })
    }
  })
  for (const id of paneIds) if ($(id)) layoutObserver.observe($(id), { attributes: true, attributeFilter: ['style'] })

  const reader = $('markdown-body')
  let position, scrollTimer, scrollSample
  function flushPosition() {
    clearTimeout(scrollTimer)
    const sample = scrollSample
    scrollSample = null
    if (!values.rememberPosition || !sample) return
    if (!desktop) return writeStorage(sample.id, sample.top)
    if (reading && sample.scope === reading.workspace && sample.scope === activeScope() &&
        reading.positions[sample.path] !== sample.top) {
      reading.positions[sample.path] = sample.top
      remember({ path: sample.path, top: sample.top })
    }
  }
  function restorePosition() {
    const scope = activeScope()
    if (desktop && scope && reading?.workspace !== scope) {
      if (loadingScope !== scope) loadReading()
      return
    }
    if (desktop && reading && appliedLayout !== reading) applyLayout()
    if (!reader || !values.rememberPosition) return
    if ((desktop && !scope) || !currentFilePath || !reader.querySelector('*')) {
      flushPosition()
      position = null
      return
    }
    const id = readingKey + JSON.stringify([scope || location.host, currentFilePath])
    if (position?.id === id) return
    flushPosition()
    position = { id, scope, path: currentFilePath }
    if (location.hash) return
    const top = desktop ? reading.positions[currentFilePath] : readStorage(id, 0)
    if (Number.isFinite(top) && top > 0) reader.scrollTo({ top, behavior: 'instant' })
  }
  if (reader) {
    reader.addEventListener('scroll', () => {
      if (!position || !values.rememberPosition || position.path !== currentFilePath || position.scope !== activeScope()) return
      clearTimeout(scrollTimer)
      scrollSample = { ...position, top: Math.max(0, Math.round(reader.scrollTop)) }
      scrollTimer = setTimeout(flushPosition, 250)
    }, { passive: true })
    window.addEventListener('pagehide', flushPosition)
  }
  function clearPositions() {
    clearTimeout(scrollTimer)
    scrollSample = null
    if (reading) reading.positions = {}
    try {
      for (const key of Object.keys(localStorage)) if (key.startsWith(readingKey)) removeStored(key)
    } catch { /* Site data storage may be disabled by the browser. */ }
  }
  function removeStored(key) {
    try { localStorage.removeItem(key) } catch { /* No local storage. */ }
  }
  async function clearHistory() {
    clearPositions()
    if (desktop) await native('reading.clear', { windowId })
    window.clearViewHistory?.()
    removeStored('md_preview_socket_history')
    removeStored('md-preview-tab-history')
    window.refreshSocketHistoryDatalist?.()
    return { cleared: true }
  }

  dark.addEventListener('change', () => initialized && paint(values))
  reduced.addEventListener('change', () => initialized && paint(values))
  window.addEventListener('storage', e => {
    if (!desktop && e.key === browserKey) refresh().catch(report)
  })
  window.addEventListener('native-event', e => {
    const { type } = e.detail || {}
    if (!desktop || !initialized) return
    if (type === 'settings.changed') {
      saveQueue.then(() => {
        const data = e.detail.data
        if (revision === data?.revision) return
        if (!data?.values) return refresh()
        ++refreshSeq
        adopt(data)
      }).catch(report)
    }
    if (type === 'reading.changed' && e.detail.data.windowId === windowId) {
      if (e.detail.data.cleared) clearPositions()
      loadReading()
    }
    if (type === 'reading.error') report('无法保存阅读记录，请检查本地数据目录权限。')
    if (type === 'workspace.changed' || type === 'workspace.recent') {
      workspace = null
      if (type === 'workspace.changed') {
        clearTimeout(scrollTimer)
        position = scrollSample = reading = null
        ++readingSeq
        loadingScope = ''
      }
      if (modal.open && section === 'workspace') refreshExtras()
    }
    if (type === 'agent.connected' || type === 'agent.revoked') {
      if (values.notifyAgent) window.pushRequestMessage?.(type === 'agent.connected' ? 'Agent 已连接' : '已撤销 Agent 授权', 'info')
      if (modal.open && section === 'agent') refreshExtras()
    }
    if (type === 'approval.changed' && modal.open && section === 'agent') refreshExtras()
    if (type === 'task.finished' && values.notifyTasks) window.pushRequestMessage?.('后台任务已结束', 'info')
  })
  window.openSettingsModal = open
  window.hideSettingsModal = close
  window.loadAppSettings = () => { if (initialized) paint() }
  window.switchSettingsTab = open
  window.preferenceCenter = { open, close, search, state, clearHistory, restorePosition }
  window.runSettingsAction = async (name, args = {}, { expectedPath } = {}) => {
    await ready
    if (!['settings.view', 'view.preferences'].includes(name)) throw new Error('未知设置操作')
    if (args.section && !visibleSections.includes(args.section)) throw new Error('此设置分类不可用')
    if (expectedPath != null && expectedPath !== currentWorkspaceConfig?.effectivePath) {
      throw Object.assign(new Error('工作区状态已变化，请重新获取上下文'), { code: 'WORKSPACE_CHANGED' })
    }
    if (args.open !== undefined || args.section || args.query !== undefined) {
      const pending = conflict || editing || recording || $('pref-token')?.textContent || $('pref-agent-name')?.value ||
        $('agent-permission')?.open || $('close-modal-overlay')?.open
      if (pending) throw Object.assign(new Error('当前窗口有待处理的用户操作'), { code: 'BUSY' })
    }
    if (args.open === false) return close()
    if (args.open || args.section || args.query !== undefined) return open(args.section || section, args.query ?? '')
    return state()
  }
  function loadError() {
    report('无法读取偏好设置。')
    banner.insertAdjacentHTML('beforeend', button('retry', '重试'))
  }
  let ready = load()
  ready.catch(loadError)
})()
