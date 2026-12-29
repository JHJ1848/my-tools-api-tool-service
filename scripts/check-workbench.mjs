// Run with node after npm run build. The hidden Electron process uses a disposable
// profile, loopback-only HTTP and a real stdio adapter. No user app is attached.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import assert from 'node:assert/strict'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { createRequire } from 'node:module'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const taskDir = process.env.WORKBENCH_CHECK
if (!process.versions.electron) {
  const base = path.join(root, 'test-results')
  fs.mkdirSync(base, { recursive: true })
  const dir = fs.mkdtempSync(path.join(base, 'native-'))
  const profile = path.join(dir, 'home')
  for (const sub of ['.tool-service', 'Desktop', 'AppData', 'Local', 'data', 'Temp', 'data/project/docs', 'data/second']) {
    fs.mkdirSync(path.join(profile, sub), { recursive: true })
  }
  const project = path.join(profile, 'data/project')
  fs.writeFileSync(path.join(profile, '.tool-service/markdown-preview.properties'), 'markdown.workspace.path=' + project.replaceAll('\\', '/'))
  fs.writeFileSync(path.join(profile, '.tool-service/config.json'), JSON.stringify({
    closePreference: 'minimize-to-tray', lanServerEnabled: false,
    preferences: { preferredPort: 19784 }, retained: 'untouched',
  }))
  fs.writeFileSync(path.join(project, 'README.md'), '# 项目手册\n\n## 快速开始\n\n打开本地文档，切换到源码。\n\n|项目|状态|\n|---|---|\n|资料|已就绪|\n')
  fs.writeFileSync(path.join(project, 'docs/guide.md'), '# 交互指南\n\n## 编辑与保存\n\n工作区内容。\n')
  fs.appendFileSync(path.join(project, 'docs/guide.md'), '\n### 查询资料\n\n- 接口名称: 用户数据\n- 接口路径: /api/echo/{id}\n- 请求方法: POST\n\n#### 请求体\n\n```json\n{"id":1}\n```\n')
  fs.writeFileSync(path.join(project, 'docs/unsafe.md'), '# 输入安全\n\n<script>document.title="UNSAFE"</script>\n\n<a href="javascript:alert(1)">链接</a>')
  const appDir = path.join(dir, 'launcher')
  fs.mkdirSync(appDir)
  fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({ name: 'workbench-check', version: JSON.parse(fs.readFileSync(path.join(root, 'package.json'))).version, main: 'runner.mjs' }))
  fs.copyFileSync(fileURLToPath(import.meta.url), path.join(appDir, 'runner.mjs'))
  const env = { ...process.env, USERPROFILE: profile, HOME: profile, APPDATA: path.join(profile, 'AppData'), LOCALAPPDATA: path.join(profile, 'Local'),
    TEMP: path.join(profile, 'Temp'), TMP: path.join(profile, 'Temp'), WORKBENCH_CHECK: dir, CHECK_ROOT: root,
    CHECK_PACKAGED: process.argv.includes('--packaged') ? '1' : '', CHECK_NODE: process.execPath,
    CHECK_ONLINE: process.argv.includes('--online') ? '1' : '' }
  delete env.ELECTRON_RUN_AS_NODE
  if (process.argv.includes('--exe')) {
    // Keep the Electron entrypoint free of top-level awaits that block app.ready.
    checkDistribution(profile, env).catch(error => { console.error(error); process.exitCode = 1 })
  } else runHarness().catch(error => { console.error(error); process.exitCode = 1 })
  async function runHarness() {
    const result = spawnSync(path.join(root, 'node_modules/electron/dist/electron.exe'), [appDir], {
      env, cwd: root, stdio: 'inherit', windowsHide: true, timeout: 120000,
    })
    if (result.error) throw result.error
    if (result.status !== 0) process.exitCode = 1
    else {
      const report = JSON.parse(fs.readFileSync(path.join(dir, 'report.json')))
      console.log(report.steps.length, 'validation steps. Evidence:', path.join(dir, 'report.json'))
      if (process.argv.includes('--evidence')) {
        assert.ok(report.packaged && process.argv.includes('--online'), 'Use --packaged --online to record full evidence')
        const { publishEvidence } = await import('./operation-evidence.mjs')
        publishEvidence(root, report)
      }
    }
  }
} else void checkDesktop().catch(error => { console.error(error); process.exit(1) })

async function checkDistribution(profile, env) {
  const require = createRequire(import.meta.url)
  const { _electron } = require(require.resolve('playwright', { paths: [root, path.join(process.env.APPDATA, 'npm')] }))
  const executablePath = path.join(root, 'dist-app/win-unpacked/MDPreviewTool.exe')
  const data = path.join(profile, 'data')
  fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({
    preferences: { trayEnabled: false, theme: 'dark', preferredPort: 19282, agentEnabled: true }, lanServerEnabled: false,
  }))
  const app = await _electron.launch({
    executablePath, args: ['--user-data-dir=' + data, '--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
    env, cwd: root, timeout: 20000,
  })
  try {
    const user = await app.evaluate(({ app, BrowserWindow }) => {
      BrowserWindow.prototype.show = () => {}
      for (const win of BrowserWindow.getAllWindows()) win.hide()
      return app.getPath('userData')
    })
    assert.equal(path.resolve(user), data)
    const page = await app.firstWindow({ timeout: 18000 })
    await page.locator('#markdown-body h1').waitFor({ timeout: 10000 })
    const result = await page.evaluate(async () => ({
      info: await window.nativeCall('app.info'), count: (await window.nativeCall('native.operations')).length,
      project: (await window.nativeCall('workspace.get')).effectivePath,
      script: (await window.nativeCall('agent.list')).script,
    }))
    assert.ok(result.info.packaged)
    assert.equal(result.project, path.join(data, 'project'))
    assert.equal(result.script, path.join(path.dirname(executablePath), 'resources/workbench-mcp.mjs'))
    const summary = JSON.parse(fs.readFileSync(path.join(root, 'docs/evidence/native.json'))).summary
    assert.equal(result.count, summary.count)
    const grant = await page.evaluate(() => window.nativeCall('agent.create', { label: 'Green build', access: 'read' }))
    const { connectWorkbench } = await import('./check-mcp.mjs')
    const client = await connectWorkbench({ endpoint: path.join(profile, '.tool-service/agent.json'), token: grant.token, adapter: result.script })
    try {
      assert.equal((await client.list()).length, summary.stats.read)
      assert.match((await client.call('document.read', { path: 'README.md' })).result.content, /项目手册/)
      await page.evaluate(id => window.nativeCall('agent.revoke', { id }), grant.id)
      assert.equal((await client.call('document.list')).error.code, 'UNAUTHORIZED')
    } finally { await client.close() }
    const evidence = { app: path.basename(executablePath), packaged: true, version: result.info.version,
      native: result.count, readOnly: summary.stats.read, port: result.info.port,
      verified: ['isolated profile', 'desktop entry', 'preload', 'Markdown', 'packaged MCP discovery', 'document.read', 'revocation'] }
    if (process.argv.includes('--evidence')) {
      fs.writeFileSync(path.join(root, 'docs/evidence/distribution.json'), JSON.stringify(evidence, null, 2) + '\n')
    }
    console.log(evidence)
  } finally {
    await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
    await app.close().catch(() => {})
  }
}

async function checkDesktop() {
  const { app, BrowserWindow, session, dialog, shell } = await import('electron')
  try {
    assert.equal(path.join(taskDir, 'home'), os.homedir())
    const source = process.env.CHECK_ROOT
    const packaged = !!process.env.CHECK_PACKAGED
    const packageDir = path.join(source, 'dist-app/win-unpacked/resources')
    const entry = path.join(packaged ? path.join(packageDir, 'app.asar') : source, 'dist-electron/main.js')
    const adapter = packaged ? path.join(packageDir, 'workbench-mcp.mjs') : path.join(source, 'scripts/workbench-mcp.mjs')
    const userData = path.join(os.homedir(), 'data')
    app.setPath('userData', userData)
    app.setPath('sessionData', userData)
    app.commandLine.appendSwitch('disable-renderer-backgrounding')
    app.commandLine.appendSwitch('disable-background-timer-throttling')
    let relaunch = false
    const shellCalls = []
    app.relaunch = () => { relaunch = true }
    app.on('before-quit', event => { if (relaunch) event.preventDefault() })
    app.setLoginItemSettings = () => { throw Error('Login settings must stay untouched') }
    BrowserWindow.prototype.show = BrowserWindow.prototype.showInactive = BrowserWindow.prototype.focus = () => {}
    dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] })
    dialog.showErrorBox = (title, detail) => { console.error(title, detail); app.exit(1) }
    shell.openExternal = async url => { shellCalls.push(url) }
    shell.showItemInFolder = file => { shellCalls.push(path.basename(file)) }
    const occupied = http.createServer()
    const sent = []
    let delayed
    occupied.on('request', (req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*')
      res.setHeader('Access-Control-Allow-Headers', 'content-type')
      if (req.method === 'OPTIONS') return res.writeHead(204).end()
      sent.push(req.url)
      if (req.url === '/api/hold') { delayed = res; return }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"data":{"result":42}}')
    })
    occupied.listen(19784, '127.0.0.1')
    await once(occupied, 'listening')
    const listen = http.Server.prototype.listen
    http.Server.prototype.listen = function (port, host, ...other) { return listen.call(this, port, '127.0.0.1', ...other) }
    app.once('ready', () => session.defaultSession.webRequest.onBeforeRequest((req, done) => {
      const url = new URL(req.url)
      done({ cancel: ['http:', 'https:'].includes(url.protocol) && url.hostname !== '127.0.0.1' })
    }))
    const ready = new Promise(resolve => app.once('browser-window-created', (_, win) => {
      win.webContents.setBackgroundThrottling(false)
      win.webContents.on('console-message', (_, level, msg) => { if (level >= 2) console.warn(msg.slice(0, 200)) })
      win.webContents.once('did-finish-load', () => resolve(win))
    }))
    await import(pathToFileURL(entry).href)
    const win = await ready
    const page = text => win.webContents.executeJavaScript(text)
    async function until(check, what) {
      for (let i = 0; i < 150; i++) {
        if (await check()) return
        await sleep(40)
      }
      throw Error('Timed out waiting for ' + what)
    }
    await until(() => page('!!window.nativeCall && !!window.runViewAction && !!window.runSettingsAction && document.querySelectorAll(".tree-file").length === 3'), 'renderer')
    const invoke = (name, args = {}) => page('window.nativeCall(' + JSON.stringify(name) + ',' + JSON.stringify(args) + ')')
    const operations = await invoke('native.operations')
    const info = await invoke('app.info')
    assert.ok(info.port > 19784)
    const endpoint = path.join(os.homedir(), '.tool-service/agent.json')
    assert.equal(JSON.parse(fs.readFileSync(endpoint)).port, info.port)
    const base = 'http://127.0.0.1:' + info.port
    assert.equal((await fetch(base + '/api/md/save-content?path=README.md', { method: 'POST' })).status, 409)
    assert.equal((await fetch(base + '/api/window/close', { method: 'POST' })).status, 403)
    assert.equal((await fetch(base + '/api/native/identity', { headers: { Origin: 'https://example.org' } })).status, 403)
    assert.equal((await fetch(base + '/api/md/document-data?path=plain.txt')).status, 404)
    const steps = []
    const record = (name, via) => { steps.push({ name, via }) }
    const ui = async (name, args) => { const value = await invoke(name, args); record(name, 'desktop'); return value }
    const agent = await ui('agent.create', { label: 'Workbench Check', access: 'write' })
    const { connectWorkbench } = await import(pathToFileURL(path.join(source, 'scripts/check-mcp.mjs')).href)
    const client = await connectWorkbench({ endpoint, token: agent.token, adapter, runtime: process.env.CHECK_NODE })
    const tools = await client.list()
    assert.equal(tools.length, operations.filter(o => o.risk !== 'owner').length)
    const run = async (name, args = {}) => {
      const reply = await client.call(name, args)
      if (!reply.ok) throw Error(name + ': ' + JSON.stringify(reply.error))
      record(name, 'mcp')
      return reply.result
    }
    const approve = async (name, args) => {
      const { pending, approvalId } = await run(name, args)
      assert.equal(pending, true)
      assert.ok((await ui('approval.list')).some(i => i.id === approvalId))
      const decision = await ui('approval.decide', { id: approvalId, approve: true })
      assert.equal(decision.status, 'completed', name + ' ' + JSON.stringify(decision.error))
      const response = await run('approval.status', { id: approvalId })
      assert.equal(response.status, 'completed')
      record(name, 'completed')
      return response.result
    }
    try {
      const workspace = await run('workspace.get')
      assert.equal(workspace.effectivePath, path.join(userData, 'project'))
      assert.equal((await run('document.list')).files.length, 3)
      assert.equal((await run('workspace.tree')).files.length, 3)
      assert.match((await run('document.preview', { path: 'README.md' })).content, /项目手册/)
      assert.equal((await run('document.inspect', { path: 'README.md' })).headings.length, 2)
      assert.equal((await run('document.search', { query: '本地文档' })).matches.length, 1)
      const doc = await run('document.read', { path: 'docs/guide.md' })
      await run('document.save', { path: doc.path, content: doc.content + '\n保存完成', revision: doc.revision })
      const stale = await client.call('document.save', { path: doc.path, content: '旧版', revision: doc.revision })
      assert.equal(stale.error.code, 'CONFLICT')
      const [{ windowId }] = await run('window.list')
      assert.equal(win.id, windowId)
      const view = (name, args) => run(name, { windowId, ...args })
      const withPermission = (name, args) => approve(name, { windowId, ...args })
      await view('view.open', { path: 'README.md' })
      for (const menu of ['file', 'view', 'window', 'tab', 'close']) await view('view.menu', { menu })
      assert.equal(await page('document.querySelectorAll("#markdown-body thead th").length'), 2)
      const { headings } = await view('view.outline')
      await view('view.heading', { headingId: headings[1].id })
      await view('view.position', { progress: 0 })
      await view('view.fold', { headingId: headings[0].id, target: 'document', collapsed: true })
      await view('view.fold', { headingId: headings[0].id, target: 'document', collapsed: false })
      await view('view.tree.search', { query: 'guide' })
      await view('view.tree.search', { query: '' })
      await view('view.tree.folder', { path: 'docs', expanded: true })
      await view('view.tree.reveal')
      await view('view.find', { action: 'search', query: '就绪' })
      await view('view.find', { action: 'close' })
      await view('view.search', { action: 'search', query: '指南' })
      await view('view.search', { action: 'close' })
      await page('Object.defineProperty(navigator,"clipboard",{value:{writeText:async text=>{window.testClip=text}}})')
      await withPermission('view.copy', { kind: 'name', path: 'README.md' })
      assert.equal(await page('window.testClip'), 'README.md')
      let download
      session.defaultSession.once('will-download', (event, item) => { download = item.getFilename(); event.preventDefault() })
      await withPermission('view.download')
      await until(() => download === 'README.md', 'download')
      await view('view.refresh')
      await view('view.mode', { mode: 'raw' })
      await view('view.mode', { mode: 'preview' })
      await view('view.layout', { immersive: true })
      await view('view.layout', { immersive: false })
      await view('view.open', { path: 'docs/unsafe.md' })
      assert.equal(await page('document.querySelectorAll("#markdown-body script, #markdown-body [onclick], #markdown-body [href^=javascript]").length'), 0)
      await view('view.open', { path: 'README.md' })
      await view('view.state')
      const visible = await run('document.read', { path: 'README.md' })
      await run('document.save', { path: visible.path, content: visible.content + '\n\n自动同步完成', revision: visible.revision })
      await until(() => page('document.getElementById("markdown-body").textContent.includes("自动同步完成")'), 'active document refresh')
      await run('document.save', { path: 'new.md', content: '# 新文件', revision: 'new' })
      await until(() => page('visibleFiles.includes("new.md")'), 'tree refresh')
      await run('document.save', { path: 'large.md', content: '# 长文\n\n' + '内容和进度。\n\n'.repeat(3900), revision: 'new' })
      const rendered = await Promise.all([run('document.preview', { path: 'large.md' }), run('app.info')])
      assert.equal(rendered[0].engine, 'worker')
      assert.match(rendered[0].content, /内容和进度/)
      assert.equal((await run('document.preview', { path: 'large.md' })).cacheHit, true)
      await view('reading.remember', { workspace: workspace.effectivePath, path: doc.path, top: 23 })
      assert.equal((await view('reading.get')).positions[doc.path], 23)
      await withPermission('reading.clear')
      await withPermission('view.history.clear')
      await view('view.tabs.close', { strategy: 'others', path: 'README.md' })
      await view('view.open', { path: doc.path })
      const apiHeading = (await view('view.outline')).headings.find(h => h.api)
      assert.ok(apiHeading)
      let api = await withPermission('view.api.state')
      const change = async (op, args) => {
        api = await withPermission('view.api.' + op, { revision: api.revision, ...args })
      }
      await change('configure', { host: '127.0.0.1', port: 19784 })
      await change('tab', { action: 'create' })
      await change('import', { headingId: apiHeading.id })
      await change('edit', { method: 'GET', pathTemplate: '/echo' })
      await view('view.api.section', { section: 'response-body', collapsed: false })
      const response = await withPermission('view.api.send', { requestId: 'check-echo', revision: api.revision })
      assert.equal(response.status, 200)
      assert.equal((await client.call('view.api.send', { windowId, requestId: 'check-echo', revision: api.revision })).error.code, 'UNKNOWN_OUTCOME')
      api = await withPermission('view.api.state')
      const apiResult = await withPermission('view.api.result', { revision: api.revision, requestId: 'check-echo' })
      assert.equal(apiResult.body.data.result, 42)
      await withPermission('view.api.response', { revision: api.revision, mode: 'preview' })
      api = await withPermission('view.api.state')
      await change('clear')
      await change('edit', { method: 'GET', pathTemplate: '/hold' })
      const hold = await run('view.api.send', { windowId, requestId: 'check-hold', revision: api.revision })
      const waiting = ui('approval.decide', { id: hold.approvalId, approve: true })
      await until(() => !!delayed, 'held request')
      await withPermission('view.api.cancel', { requestId: 'check-hold' })
      assert.equal((await waiting).error.code, 'UNKNOWN_OUTCOME')
      delayed.end()
      assert.deepEqual(sent, ['/api/echo', '/api/hold'])
      await view('view.open', { path: 'README.md' })
      const settings = await run('settings.get')
      assert.equal(settings.values.closePreference, 'minimize-to-tray')
      assert.ok(!('agentEnabled' in settings.values))
      await view('settings.view', { section: 'reading', open: true })
      assert.equal(await page('!!document.querySelector("#preferences[open]")'), true)
      const updated = await run('settings.update', { revision: settings.revision, changes: { fontSize: 19, theme: 'dark' } })
      await until(() => page('document.documentElement.dataset.theme === "dark" && document.documentElement.style.getPropertyValue("--reading-size")==="19px"'), 'preference refresh')
      await ui('settings.update', { revision: updated.revision, changes: { fontSize: 20 } })
      const conflict = await client.call('settings.update', { revision: updated.revision, changes: { fontSize: 16 } })
      assert.equal(conflict.error.code, 'CONFLICT')
      assert.equal(conflict.error.details.current.fontSize, 20)
      const result = await run('settings.reset', { keys: ['fontSize'], revision: conflict.error.details.revision })
      assert.equal(result.values.fontSize, 16)
      const exported = await run('settings.export')
      assert.ok(!Object.hasOwn(exported.values, 'defaultWorkspace'))
      await run('settings.import', { revision: result.revision, values: { theme: 'light' } })
      await view('settings.view', { open: false })
      await approve('settings.request', { revision: (await run('settings.get')).revision, changes: { shareHost: 'localhost' } })
      assert.equal((await ui('settings.get')).values.shareHost, 'localhost')
      assert.equal(JSON.parse(fs.readFileSync(path.join(userData, 'config.json'))).retained, 'untouched')
      await run('app.info')
      await run('app.diagnostics')
      await run('agent.template')
      if (process.env.CHECK_ONLINE) {
        const latest = await approve('app.checkUpdate')
        assert.match(latest.version, /^\d+\.\d+\.\d+$/)
      }
      await run('cache.clear')
      await run('events.read')
      const job = await run('task.search', { query: '指南' })
      await until(async () => (await run('task.status', { id: job.id })).status === 'completed', 'search task')
      const slow = await run('task.search', { query: '指南', regex: true })
      await run('task.cancel', { id: slow.id })
      assert.equal((await run('task.status', { id: slow.id })).status, 'cancelled')
      await approve('workspace.reveal', { path: doc.path })
      assert.equal(shellCalls.pop(), 'guide.md')
      assert.ok((await approve('workspace.pick', { revision: workspace.revision })).cancelled)
      await approve('app.openReleases')
      assert.match(shellCalls.pop(), /github\.com.*\/releases$/)
      assert.ok((await approve('agent.list')).clients.length === 1)
      const grant = await run('agent.create', { label: 'Second client', access: 'read' })
      const second = await ui('approval.decide', { id: grant.approvalId, approve: true })
      assert.ok(second.issued.token)
      const grantResult = await run('approval.status', { id: grant.approvalId })
      assert.equal(grantResult.result.id, second.issued.id)
      record('agent.create', 'completed')
      assert.ok(!JSON.stringify(grantResult).includes(second.issued.token))
      await approve('agent.revoke', { id: second.issued.id })
      assert.equal((await run('server.status')).lanSharing, false)
      for (const enabled of [true, false]) {
        const revision = (await run('settings.get')).revision
        const shared = await approve('server.share', { enabled, revision })
        assert.equal(shared.status.port, info.port)
        assert.equal(shared.running, enabled)
      }
      await view('window.zoom', { action: 'in' })
      await view('window.zoom', { action: 'reset' })
      await view('window.state')
      const next = await approve('window.new', { path: 'README.md' })
      assert.notEqual(next.windowId, windowId)
      await until(async () => (await client.call('view.state', { windowId: next.windowId })).ok, 'second window')
      await run('view.open', { windowId: next.windowId, path: doc.path })
      assert.equal(await page('currentFilePath'), 'README.md')
      await approve('window.minimize', { windowId: next.windowId })
      await approve('window.show', { windowId: next.windowId })
      await approve('window.maximize', { windowId: next.windowId, enabled: false })
      await approve('window.performClose', { windowId: next.windowId, action: 'minimize-to-tray' })
      await approve('window.close', { windowId: next.windowId })
      await until(() => !BrowserWindow.fromId(next.windowId), 'window close')
      await run('settings.update', { revision: (await run('settings.get')).revision, changes: { closePreference: 'ask' } })
      await approve('window.close', { windowId })
      await until(() => page('document.getElementById("close-modal-overlay").open'), 'confirm close')
      assert.equal((await approve('window.performClose', { windowId, action: 'cancel' })).open, false)
      await approve('workspace.forget', { revision: workspace.revision })
      const fresh = await run('workspace.get')
      await approve('workspace.set', { path: fresh.effectivePath, revision: fresh.revision })
      const denied = await run('app.restart')
      assert.ok((await run('approval.list')).some(item => item.id === denied.approvalId))
      await ui('approval.decide', { id: denied.approvalId, approve: false })
      assert.equal((await run('approval.status', { id: denied.approvalId })).status, 'denied')
      assert.equal(relaunch, false)
      // Exercise the restart operation on this disposable process only.
      // Capture the relaunch request instead of spawning another application.
      await approve('app.restart')
      await ui('agent.revoke', { id: agent.id })
      assert.equal((await client.call('events.read')).error.code, 'UNAUTHORIZED')
      await until(() => relaunch, 'relaunch callback')
      fs.writeFileSync(path.join(taskDir, 'report.json'), JSON.stringify({ packaged, operations, steps, notes: [
        'Hidden test window. OS picker cancelled, download intercepted, clipboard isolated, shell and relaunch callbacks captured.',
      ] }, null, 2))
    } finally { await client.close() }
    app.exit(0)
  } catch (error) {
    console.error(error)
    app.exit(1)
  }
}
