import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

// User entry points are checked independently of what the protocol advertises.
// A new data-ui action or new registered method must not silently go untested.
const entryPoints = {
  menuFile: 'view.menu', menuView: 'view.menu', menuWindow: 'view.menu',
  handleNewWindow: 'window.new', handleRestartApp: 'app.restart', showNetwork: 'settings.view',
  openWorkspaceDirPicker: 'workspace.pick', showPreferences: 'settings.view',
  handleWindowClose: 'window.close', toggleSidebarView: 'view.layout', toggleTocView: 'view.layout',
  toggleRequestPanel: 'view.layout', showPreview: 'view.mode', showRaw: 'view.mode',
  handleZoomIn: 'window.zoom', handleZoomOut: 'window.zoom', handleZoomReset: 'window.zoom',
  refreshCurrentDocument: 'view.refresh', handleWindowMinimize: 'window.minimize',
  handleWindowMaximize: 'window.maximize', closeTab: 'view.tabs.close',
  closeOtherTabs: 'view.tabs.close', closeAllTabs: 'view.tabs.close',
  copyDesktopUrl: 'view.copy', handleDesktopUrlGo: 'view.open', openGlobalSearch: 'view.search',
  openLocalSearch: 'view.find', downloadFile: 'view.download', setImmersiveReading: 'view.layout',
  scrollToTop: 'view.position', sendRequest: 'view.api.send', clearRequest: 'view.api.clear',
  handleLanServerToggle: 'server.share', copyLanShareUrl: 'view.copy',
  hideCloseModal: 'window.performClose', confirmCloseAction: 'window.performClose',
}
const returned = {
  'events.read': 'events, cursor, truncated', 'approval.status': 'status, result 或 error',
  'approval.list': '待决请求数组', 'approval.decide': 'status, error?, issued?（仅桌面）',
  'reading.get': 'workspace, positions, layout', 'reading.remember': 'saved', 'reading.clear': 'cleared',
  'task.search': 'id, status', 'task.status': 'status, progress, result 或 error', 'task.cancel': 'id, status',
  'settings.get': 'values, revision, schema, legacy', 'settings.update': 'values, revision, restart',
  'settings.request': 'revision, restart', 'settings.reset': 'values, revision, restart',
  'settings.export': 'values（排除敏感字段）', 'settings.import': 'values, revision, restart',
  'settings.view': 'open, section, query, sections', 'cache.clear': 'cleared',
  'workspace.get': '目录、revision、最近记录（仅桌面）', 'workspace.tree': 'sidebar, files, directories, workspaceConfig',
  'workspace.set': '切换回执或当前配置', 'workspace.pick': '切换回执或 cancelled',
  'workspace.forget': '当前配置和新版本', 'workspace.reveal': 'revealed',
  'document.list': 'files', 'document.read': 'content, revision, size, lastModified',
  'document.preview': 'content, headings, apiSections, revision, engine', 'document.inspect': 'headings, api, revision',
  'document.save': 'path, revision, size, lastModified', 'document.search': 'matches, truncated',
  'server.status': '实际端口、地址、共享状态', 'server.share': 'running, status',
  'agent.template': 'mcpServers', 'agent.list': 'clients, script, endpoint, config',
  'agent.create': 'id，明文令牌仅桌面一次', 'agent.revoke': 'revoked',
  'view.menu': 'menu', 'view.state': 'path, navigation, mode, layout, tabs',
  'view.open': '文档与窗口状态', 'view.refresh': '文档与窗口状态', 'view.mode': 'mode, path',
  'view.position': 'progress', 'view.outline': 'path, headings', 'view.heading': 'headingId, path',
  'view.fold': 'headingId, target, collapsed', 'view.layout': '面板可见性',
  'view.tabs.close': '剩余标签与当前文档', 'view.tree.search': 'files', 'view.tree.folder': 'path, expanded',
  'view.tree.reveal': 'path', 'view.find': '匹配数量及当前位置', 'view.search': '匹配行、文件、截断状态或窗口状态',
  'view.copy': 'copied, kind', 'view.download': 'started, path', 'view.history.clear': 'cleared',
  'view.api.state': 'revision, origin, tabs, pending', 'view.api.configure': '新请求状态',
  'view.api.tab': 'activeTabId, tabs, revision', 'view.api.edit': '新请求版本', 'view.api.import': '新请求状态',
  'view.api.clear': '重置后的请求状态', 'view.api.send': 'status, recorded, outcome, requestId',
  'view.api.cancel': 'cancelled, outcome', 'view.api.section': 'section, collapsed',
  'view.api.result': 'status, format, body, truncated', 'view.api.response': 'mode, pointer, collapsed',
  'window.list': '窗口状态数组', 'window.new': 'windowId, visible', 'window.state': '窗口状态',
  'window.show': '窗口状态', 'window.minimize': 'requested', 'window.maximize': 'requested',
  'window.zoom': 'uiScale', 'window.close': 'requested', 'window.performClose': 'requested 或 open',
  'app.restart': 'requested', 'app.info': '版本、平台、实际端口', 'app.diagnostics': '脱敏诊断',
  'app.checkUpdate': 'version, url', 'app.openReleases': 'opened',
}

function consistency(name) {
  if (name.startsWith('view.api.')) return '窗口、标签、请求版本或编号'
  if (name.startsWith('settings.') && name !== 'settings.view') return '全局设置版本'
  if (name.startsWith('workspace.')) return '当前项目版本'
  if (name === 'document.save') return '文件版本、单路径队列'
  if (name.startsWith('document.')) return '项目与文件快照'
  if (name.startsWith('task.')) return '任务 ID 与调用方'
  if (name.startsWith('approval.')) return '申请 ID、单次决定'
  if (name.startsWith('agent.')) return '项目与授权 ID'
  if (name.startsWith('reading.')) return '项目与窗口'
  if (name.startsWith('view.') || name === 'settings.view') return '窗口与导航上下文'
  if (name.startsWith('window.')) return name === 'window.zoom' ? '窗口入口、全局比例' : '窗口 ID'
  if (name === 'events.read') return '客户端游标'
  return '当前实例'
}

export function publishEvidence(root, report) {
  const text = file => fs.readFileSync(path.join(root, file), 'utf8')
  const catalog = new Set(report.operations.map(op => op.name))
  assert.deepEqual([...catalog].sort(), Object.keys(returned).sort(), 'Update the operation inventory')
  const markup = ['resources/templates/md-preview.html','resources/static/reader.js','electron/server.ts'].map(text).join('\n')
  const controls = [...new Set([...markup.matchAll(/data-ui="([^"]+)"/g)].map(match => match[1]))]
  assert.deepEqual(controls.sort(), Object.keys(entryPoints).sort(), 'Review data-ui coverage')
  assert.ok(Object.values(entryPoints).every(action => catalog.has(action)))
  const passed = via => new Set(report.steps.filter(s => s.via === via).map(s => s.name))
  const desktop = passed('desktop'), mcp = passed('mcp'), completed = passed('completed')
  const access = { read: '只读', write: '读写', sensitive: '逐次确认', owner: '仅桌面' }
  const ops = report.operations.map(op => {
    const { risk, name, entry, inputSchema } = op
    const via = risk === 'owner' ? 'IPC' : 'MCP'
    assert.ok((risk === 'owner' ? desktop : mcp).has(name), name + ' was not invoked')
    if (risk === 'sensitive') assert.ok(completed.has(name), name + ' did not finish after approval')
    const inputs = Object.keys(inputSchema.properties).map(key => key + (inputSchema.required.includes(key) ? '' : '?')).join(', ') || '—'
    return { ...op, inputs, output: returned[name], via, scope: consistency(name), entry }
  })
  const keys = Object.keys(JSON.parse(text('resources/static/preferences.json')))
  assert.deepEqual(keys.sort(), Object.keys(ops.find(o => o.name === 'settings.update').inputSchema.properties.changes.properties).sort())
  const stats = Object.fromEntries(Object.keys(access).map(risk => [risk, ops.filter(o => o.risk === risk).length]))
  const summary = { packaged: report.packaged, count: ops.length, mcp: mcp.size, confirmed: completed.size, stats, uiBindings: controls.length, settings: keys.length }
  const directory = path.join(root, 'docs/evidence')
  fs.mkdirSync(directory, { recursive: true })
  fs.writeFileSync(path.join(directory, 'native.json'), JSON.stringify({ summary, entryPoints, notes: report.notes,
    operations: ops.map(({inputs, ...op}) => op) }, null, 2) + '\n')
  const lines = [
    '# 工作台原生操作验证矩阵', '',
    '由 scripts/check-workbench.mjs 从实际包内注册表和调用记录生成。每行是一项结构化操作，同一操作的菜单、按钮和快捷键合并登记。参数后的问号表示可选。完整参数约束及控件映射见 [native.json](./native.json)。',
    '',
    '已验证 ' + ops.length + '/' + ops.length + ' 个登记操作，MCP 调用 ' + mcp.size + ' 项，桌面专属 ' + stats.owner +
    ' 项。MCP 中只读 ' + stats.read + ' 项，读写 ' + stats.write + ' 项，单次人工授权 ' + stats.sensitive +
    ' 项。已检查 ' + controls.length + ' 种声明式界面动作和 ' + keys.length + ' 个设置字段的契约映射。具体分支和系统替身见 [验收边界](../NATIVE_OPERATIONS.md)。',
    '', '| 原生操作 | 用户入口 | 输入 | 输出 | 范围与并发依据 | 权限 | 验证 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...ops.map(op => '| ' + ['\x60' + op.name + '\x60', op.entry, op.inputs, op.output, op.scope, access[op.risk], op.via].join(' | ') + ' |'),
  ]
  fs.writeFileSync(path.join(directory, 'operations.md'), lines.join('\n') + '\n')
  console.log(summary)
}
