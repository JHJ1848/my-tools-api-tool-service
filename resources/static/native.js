(() => {
  'use strict'
  const api = window.electronAPI
  window.isNativeDesktop = !!api
  if (!api) return

  const call = window.nativeCall = async (name, args = {}) => {
    const response = await api.nativeCall(name, args)
    if (!response.ok) throw Object.assign(new Error(response.error.message), response.error)
    return response.result
  }

  api.onViewAction(async ({ name, args, expectedPath }) => {
    try {
      if (args.windowId !== api.windowId) throw Object.assign(new Error('窗口不匹配'), { code: 'CONFLICT' })
      if (name === 'window.dismissClose') {
        window.hideCloseModal()
        return { result: { open: document.getElementById('close-modal-overlay').open } }
      }
      const action = name === 'settings.view' ? window.runSettingsAction : window.runViewAction
      if (!action) throw Object.assign(new Error('工作台尚未就绪'), { code: 'NOT_READY' })
      return { result: await action(name, args, { expectedPath }) }
    } catch (error) {
      return { error: { code: error.code || 'FAILED', message: error.message, details: error.details } }
    }
  })

  // Decisions stay in a local, trusted UI. An Agent can request or poll, never decide.
  const pane = document.createElement('dialog')
  pane.id = 'agent-permission'
  pane.setAttribute('aria-labelledby', 'permission-title')
  pane.innerHTML = '<small>Agent 操作请求</small><h2 id="permission-title"></h2><p></p><pre></pre>' +
    '<output role="status"></output><footer><button data-answer="later">稍后</button>' +
    '<button data-answer="deny">拒绝</button><button data-answer="yes">允许一次</button></footer>'
  const styles = document.createElement('style')
  styles.textContent =
    '#agent-permission{margin:auto;padding:26px;color:#1c1d20;border:1px solid #8885;background:#fffffff5;backdrop-filter:blur(18px);' +
    'width:min(440px,94vw);box-sizing:border-box;box-shadow:0 18px 80px #0002;border-radius:21px;text-align:left}' +
    '#agent-permission::backdrop{background:#10121855} [data-theme=dark] #agent-permission{background:#1d1e21f5;color:#fafafa}' +
    '#agent-permission h2{font-size:19px;margin:10px 0;overflow-wrap:anywhere}#agent-permission p{font-size:13px;white-space:pre-line;overflow-wrap:anywhere}' +
    '#agent-permission pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:35vh;padding:14px;border-radius:10px;overflow:auto;background:#8882;color:inherit;font:12px/1.65 Consolas,monospace;margin:16px 0}' +
    '#agent-permission footer{display:flex;justify-content:flex-end;gap:8px}#agent-permission button{border:0;background:#8882;padding:9px 15px;color:inherit;cursor:pointer;border-radius:10px}' +
    '#agent-permission button:last-child{background:#16171a;color:#fff} [data-theme=dark] #agent-permission button:last-child{color:#111;background:#fff}' +
    '[data-transparency=off] #agent-permission{backdrop-filter:none;background:#fff} [data-theme=dark][data-transparency=off] #agent-permission{background:#202124}'
  document.head.append(styles)
  document.body.append(pane)
  let displayed = ''
  let refresh = 0
  const approvals = window.openPendingApprovals = async () => {
    const seq = ++refresh
    const [item] = await call('approval.list')
    if (seq !== refresh) return
    if (!item) {
      displayed = ''
      pane.close()
      return
    }
    if (pane.open && displayed === item.id) return
    displayed = item.id
    pane.querySelector('h2').textContent = item.label + ' 请求授权'
    pane.querySelector('p').textContent = item.description + '\n' + item.workspace
    let action = item.name
    const yes = pane.querySelector('[data-answer=yes]')
    yes.disabled = false
    if (item.name === 'view.api.send') {
      // Resolve the destination locally, without exposing the draft body or query to the caller.
      yes.disabled = true
      const state = await call('view.api.state', { windowId: item.args.windowId }).catch(() => null)
      if (seq !== refresh) return
      if (state && state.revision === item.args.revision) {
        action += '\n' + state.method + ' ' + state.origin + '/api' + state.route
        yes.disabled = false
      } else action += '\n请求已变更或窗口不可用，请拒绝本次请求。'
    }
    pane.querySelector('pre').textContent = action + '\n' + JSON.stringify(item.args, (key, value) =>
      /token|cookie|authorization|secret|password|headers|^body$/i.test(key) ? '••••' : value, 2)
    pane.querySelector('output').textContent = ''
    if (!pane.open) pane.showModal()
  }
  pane.addEventListener('click', async event => {
    const answer = event.target.dataset.answer
    if (!event.isTrusted || !answer || !displayed) return
    if (answer === 'later') return pane.close()
    const id = displayed
    displayed = ''
    try {
      const { error, issued } = await call('approval.decide', { id, approve: answer === 'yes' })
      if (issued) {
        const dialog = document.createElement('dialog')
        dialog.style.cssText = 'margin:auto;border-radius:18px;padding:24px;max-width:92vw;border:1px solid #8884;color:var(--ink);background:var(--surface-reader)'
        dialog.innerHTML = '<h3>客户端令牌</h3><p>令牌仅在此显示一次。请在受信任的客户端中保存。</p><pre style="user-select:all;white-space:pre-wrap;overflow-wrap:anywhere;margin:18px 0"></pre><button style="padding:8px 14px;border-radius:9px">已保存</button>'
        dialog.querySelector('pre').textContent = issued.token
        dialog.querySelector('button').onclick = () => dialog.close()
        dialog.onclose = () => dialog.remove()
        document.body.append(dialog)
        dialog.showModal()
      }
      if (error) window.pushRequestMessage?.(error.message, 'error')
      await approvals()
    } catch (e) {
      pane.querySelector('output').textContent = e.message
      displayed = id
    }
  })

  let dirtyTree = false
  const changed = new Set()
  let refreshTimer
  async function syncDocuments() {
    if (previewFetchAbortController || sidebarFetchAbortController || rawFetchAbortController ||
        hasPendingRequestDraft() || document.activeElement?.closest('#request-panel, #directory-switcher, #search-input')) {
      refreshTimer = setTimeout(syncDocuments, 400)
      return
    }
    const active = currentFilePath
    const reload = changed.has(active)
    const tree = dirtyTree
    changed.clear()
    dirtyTree = false
    try {
      if (tree) await loadShellData({ reloadListing: true })
      if (!active || currentFilePath !== active || !reload) return
      if (!visibleFiles.includes(active)) return closeTab(active)
      const position = readPresentation().progress
      await loadDocumentData(active, { skipHeadingLocation: true })
      if (currentFilePath === active) setReadingPosition(position)
    } catch (error) {
      if (error.name !== 'AbortError') window.pushRequestMessage?.('工作区已变化，请刷新文档', 'error')
    }
  }

  api.onNativeEvent(event => {
    window.dispatchEvent(new CustomEvent('native-event', { detail: event }))
    if (event.type === 'approval.changed') approvals().catch(console.warn)
    if (event.type === 'workspace.changed' && event.data.sourceWindow !== api.windowId) {
      location.replace('/md-view')
    }
    if (event.type === 'document.changed' || event.type === 'document.external' ||
        (event.type === 'settings.changed' && event.data.changed.includes('ignorePatterns'))) {
      if (event.data.path) changed.add(event.data.path)
      dirtyTree ||= event.data.event === 'add' || event.data.event === 'unlink' ||
        !visibleFiles.includes(event.data.path)
      if (dirtyTree || changed.has(currentFilePath)) {
        clearTimeout(refreshTimer)
        refreshTimer = setTimeout(syncDocuments, 120)
      } else changed.clear()
    }
    if (event.type === 'settings.changed' && event.data.changed.includes('lanServerEnabled')) {
      window.initLanInfo?.()
    }
  })
  approvals().catch(console.warn)
})()
