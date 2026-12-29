// node scripts/check-view.cjs [--evidence]
// Requires project dependencies and Playwright with Chromium (local, NODE_PATH,
// or a Windows user npm installation). Use: npm i --no-save --package-lock=false playwright
// and npx playwright install chromium. No Electron profile or user documents are accessed.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { once } = require('node:events')
const { pathToFileURL } = require('node:url')
const { buildSync } = require('esbuild')
const Ajv = require('ajv')
const lookup = [__dirname]
if (process.env.APPDATA) lookup.push(path.join(process.env.APPDATA, 'npm'))
const { chromium } = require(require.resolve('playwright', { paths: lookup }))

const root = path.resolve(__dirname, '..')
const contract = require('../resources/static/view-actions.json')
const ajv = new Ajv()
const checks = new Map(contract.map(op => [op.name, ajv.compile(op.inputSchema)]))
const verified = new Set()
const errors = []

async function test(page, work, port) {
  async function call(suffix, other = {}, expectedPath = work) {
    const name = 'view.' + suffix
    const args = { windowId: 1, ...other }
    const validate = checks.get(name)
    assert(validate && validate(args), name + ': ' + JSON.stringify(validate?.errors))
    const reply = await page.evaluate(async ([name, args, expectedPath]) => {
      try { return { value: await window.runViewAction(name, args, { expectedPath }) } }
      catch (e) { return { error: { code: e.code, message: e.message, details: e.details } } }
    }, [name, args, expectedPath])
    if (reply.error) throw Object.assign(new Error(reply.error.message), reply.error)
    verified.add(name)
    return reply.value
  }
  assert.equal((await call('state')).path, 'README.md')
  // Drive the public controls independently of the Agent dispatch table.
  await page.locator('#btn-settings').click()
  await page.locator('#pref-query').fill('字号')
  await page.locator('#pref-fontSize').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('#preferences').waitFor({ state: 'hidden' })
  await page.locator('#btn-raw').click()
  await page.locator('#raw-body').waitFor()
  await page.locator('#btn-preview').click()
  await page.locator('#markdown-body').waitFor()
  await page.locator('#btn-immersive').click()
  await page.waitForFunction(() => window.isImmersiveReading())
  await page.locator('#btn-immersive').click()
  await page.waitForFunction(() => !window.isImmersiveReading())
  for (const menu of ['file','view','window','tab','close']) assert.equal((await call('menu', { menu })).menu, menu)
  await assert.rejects(call('state', {}, 'stale'), { code: 'WORKSPACE_CHANGED' })
  for (const bad of ['https://example.invalid/file.md', '../secret.md']) {
    await assert.rejects(call('open', { path: bad }), { code: 'INVALID_INPUT' })
  }
  const { headings } = await call('outline')
  const title = headings.find(h => h.hasChildren)
  const endpoint = headings.find(h => h.api)
  assert(title && endpoint)
  assert.equal((await call('heading', { headingId: title.id })).headingId, title.id)
  for (const target of ['document', 'outline']) {
    for (const collapsed of [true, false]) {
      await call('fold', { target, headingId: title.id, collapsed })
      const item = (await call('outline')).headings.find(h => h.id === title.id)
      assert.equal(item[target + 'Collapsed'], collapsed)
    }
  }
  for (const mode of ['raw', 'preview']) assert.equal((await call('mode', { mode })).mode, mode)
  assert((await call('position', { progress: 0.5 })).progress > 0.4)
  for (const immersive of [true, false]) assert.equal((await call('layout', { immersive })).immersive, immersive)
  assert.equal((await call('layout', { api: true, sidebar: false, outline: false })).api, true)
  await call('layout', { sidebar: true, outline: true, api: false })
  assert.deepEqual((await call('tree.search', { query: 'docs' })).files, ['Docs/test.md'])
  await call('tree.search', { query: '' })
  for (const expanded of [true, false]) {
    assert.equal((await call('tree.folder', { path: 'Docs', expanded })).expanded, expanded)
  }
  assert.equal((await call('tree.reveal')).path, 'README.md')
  assert.equal((await call('find', { action: 'search', query: 'SEARCH', caseSensitive: true })).count, 0)
  assert((await call('find', { action: 'search', query: 'search', wholeWord: true })).count > 0)
  for (const action of ['next', 'previous', 'close']) await call('find', { action })
  assert.equal((await call('search', { action: 'search', query: 'Atlas' })).files.length, 2)
  for (const action of ['expand', 'collapse']) await call('search', { action, path: 'README.md' })
  await call('search', { action: 'close' })
  await call('copy', { kind: 'name', path: 'Docs/test.md' })
  assert.equal(await page.evaluate(() => window.testClipboard), 'test.md')
  for (const kind of ['localUrl', 'documentUrl']) {
    await call('copy', { kind })
    assert.match(await page.evaluate(() => window.testClipboard), /md-view\?path=README\.md/)
  }
  await assert.rejects(call('copy', { kind: 'lan' }), { code: 'INVALID_STATE' })
  await call('copy', { kind: 'code', codeIndex: 0 })
  assert.match(await page.evaluate(() => window.testClipboard), /Atlas/)
  const download = page.waitForEvent('download', { timeout: 5000 })
  await call('download')
  assert.equal((await download).suggestedFilename(), 'README.md')
  await call('history.clear')
  await call('refresh')

  let api = await call('api.state')
  assert.equal(api.origin, new URL(page.url()).origin)
  const health = await call('api.send', { revision: api.revision, requestId: 'local-health' })
  assert.equal(health.status, 200)
  api = await call('api.state')
  const change = async (name, data = {}) => { api = await call('api.' + name, { revision: api.revision, ...data }) }
  await change('configure', { host: '127.0.0.1', port })
  const stale = api.revision
  const first = api.activeTabId
  await change('tab', { action: 'create' })
  const second = api.activeTabId
  assert.notEqual(second, first)
  await assert.rejects(call('api.clear', { revision: stale }), { code: 'CONFLICT' })
  await change('tab', { action: 'select', tabId: first })
  assert.equal(api.activeTabId, first)
  await change('tab', { action: 'close', tabId: second })
  assert.equal(api.tabs.length, 1)
  await change('import', { headingId: endpoint.id })
  await change('edit', { method: 'POST', pathTemplate: '/echo/{id}', pathParams: [{key: 'id', value: '1'}],
    queryParams: [{ key: 'q', value: 'a' }], body: '{"foo":1}' })
  for (const section of ['request-body', 'request-params', 'response-body']) {
    for (const collapsed of [true, false]) await call('api.section', { section, collapsed })
  }
  const send = { revision: api.revision, requestId: 'same-id' }
  const replies = await Promise.all([call('api.send', send), call('api.send', send)])
  assert.deepEqual(replies[0], replies[1])
  assert.equal(replies[0].status, 200)
  assert(replies[0].recorded)
  assert(!JSON.stringify(replies).includes('faux-key'))
  api = await call('api.state')
  const response = await call('api.result', { revision: api.revision, requestId: 'same-id' })
  assert.equal(response.body.data.user, 1)
  assert.equal(response.body.secret, '[redacted]')
  await assert.rejects(call('api.result', { revision: api.revision, requestId: 'different' }), { code: 'CONFLICT' })
  await call('api.response', { revision: api.revision, mode: 'preview', pointer: '/data', collapsed: true })
  await call('api.response', { revision: api.revision, mode: 'raw' })
  await change('clear')
  await change('edit', { method: 'GET', pathTemplate: '/delay' })

  // Release the server reply only after the competing operation completes.
  for (const requestId of ['cancel', 'edit', 'navigate']) {
    api = await call('api.state')
    const received = once(service, 'held', { signal: AbortSignal.timeout(5000) })
    const run = call('api.send', { revision: api.revision, requestId })
    const result = requestId === 'cancel' ? assert.rejects(run, { code: 'UNKNOWN_OUTCOME' }) : run
    const [release] = await received
    if (requestId === 'cancel') await call('api.cancel', { requestId })
    if (requestId === 'edit') await change('edit', { method: 'POST', body: '{"late":true}' })
    if (requestId === 'navigate') assert.equal((await call('open', { path: 'Docs/test.md' })).path, 'Docs/test.md')
    if (requestId === 'cancel') await result
    release()
    if (requestId !== 'cancel') assert.equal((await result).recorded, false)
  }
  await assert.rejects(call('mode', { expectedPath: 'README.md', mode: 'raw' }), { code: 'CONFLICT' })
  await call('tabs.close', { strategy: 'one', path: 'Docs/test.md' })
  assert.equal((await call('state')).path, 'README.md')
  await call('open', { path: 'Docs/test.md' })
  await call('tabs.close', { strategy: 'others', path: 'README.md' })
  assert.deepEqual((await call('state')).tabs, ['README.md'])
  await call('tabs.close', { strategy: 'all' })
  assert.equal((await call('state')).path, null)
  await call('open', { path: '/md-view?path=README.md#h=' + encodeURIComponent(title.id) })
  assert.equal((await call('state')).path, 'README.md')
  const linked = await call('open', { path: 'README.md#h=' + encodeURIComponent(endpoint.id) })
  assert.equal(linked.headingId, endpoint.id)
}

const service = http.createServer()
async function main() {
  process.chdir(root)
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdpreview-view-'))
  const work = path.join(temp, 'Atlas')
  let app, browser
  try {
    fs.mkdirSync(path.join(work, 'Docs'), { recursive: true })
    const content = ['# Atlas', '## 测试', '### API 1', '- 接口名称: 用户数据', '- 接口路径: /api/upload/{id}',
      '- 请求方法: POST', '#### 请求体', '\x60\x60\x60json\n{"name":"Atlas"}\n\x60\x60\x60', '## 结论', '正文 search。\n\n'.repeat(60)]
    fs.writeFileSync(path.join(work, 'README.md'), content.join('\n\n'))
    fs.writeFileSync(path.join(work, 'Docs/test.md'), '# Atlas second')
    const out = path.join(temp, 'http.mjs')
    buildSync({ entryPoints: ['electron/server.ts'], bundle: true, outfile: out, format: 'esm', platform: 'node',
      banner: { js: 'import {createRequire} from "node:module"; const require = createRequire(import.meta.url)' } })
    buildSync({ entryPoints: ['electron/reader-assets.ts'], bundle: true, outfile: path.join(temp, 'highlight.js') })
    fs.copyFileSync('node_modules/highlight.js/styles/github.css', path.join(temp, 'highlight.css'))
    process.env.USERPROFILE = process.env.HOME = temp
    assert.equal(os.homedir(), temp)
    app = await import(pathToFileURL(out).href)
    app.useStartupWorkspace(work)
    // Bind the fixture only to loopback. A second loopback source address
    // exercises the same guest branch as a LAN browser without sharing on a NIC.
    const listen = http.Server.prototype.listen
    http.Server.prototype.listen = function (port) { return listen.call(this, port, '127.0.0.1') }
    let server
    try { server = await app.startHttpServer({ port: 0 }) }
    finally { http.Server.prototype.listen = listen }
    const origin = 'http://127.0.0.1:' + server.address().port
    const guest = (route, method = 'GET') => new Promise((resolve, reject) => {
      const request = http.request(origin + route, { localAddress: '127.0.0.2', method, agent: false }, res => {
        let content = ''
        res.setEncoding('utf8')
        res.on('data', chunk => { content += chunk })
        res.on('end', () => resolve({ status: res.statusCode, content }))
      })
      request.on('error', reject)
      request.end()
    })
    assert.equal((await guest('/md-view')).status, 403)
    app.setLanSharing(true)
    assert.equal((await guest('/md-view')).status, 200)
    assert.equal((await guest('/md-content?path=README.md')).status, 200)
    assert.equal(JSON.parse((await guest('/api/md/workspace-config')).content).effectivePath, '')
    assert.equal((await guest('/api/native/identity')).status, 403)
    assert.equal((await guest('/api/md/save-content?path=README.md', 'POST')).status, 403)
    assert.equal((await guest('/api/server/toggle', 'POST')).status, 403)
    app.setLanSharing(false)
    assert.equal((await guest('/md-view')).status, 403)
    const requests = []
    service.on('request', (req, res) => {
      res.setHeader('Access-Control-Allow-Origin', origin)
      res.setHeader('Access-Control-Allow-Headers', 'content-type')
      if (req.method === 'OPTIONS') return res.writeHead(204).end()
      requests.push(req.url)
      const release = () => res.writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ data: { user: 1 }, secret: 'faux-key' }))
      if (req.url.startsWith('/api/delay')) service.emit('held', release)
      else release()
    })
    service.listen(0, '127.0.0.1')
    await once(service, 'listening')
    browser = await chromium.launch({ headless: true })
    const page = await browser.newPage({ acceptDownloads: true })
    // Use a private clipboard to leave the user's clipboard untouched.
    await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async text => { window.testClipboard = text } }
    }))
    page.on('pageerror', e => errors.push(e.message))
    page.on('response', res => { if (res.status() >= 400) errors.push(res.status() + ' ' + new URL(res.url()).pathname) })
    await page.goto(origin + '/md-view?path=README.md')
    await page.waitForFunction(() => window.runViewAction && shellInitialized && currentDocument && !previewFetchAbortController, null, { timeout: 8000 })
    await test(page, work, service.address().port)
    const layouts = []
    for (const [width, height, deviceScaleFactor, colorScheme] of [
      [390, 844, 1, 'light'], [1024, 720, 1.25, 'dark'], [1440, 900, 1.5, 'light'],
    ]) {
      const viewer = await browser.newPage({ viewport: { width, height }, deviceScaleFactor, colorScheme })
      viewer.on('pageerror', e => errors.push(e.message))
      await viewer.goto(origin + '/md-view?path=README.md')
      await viewer.locator('#markdown-body h1').waitFor()
      await viewer.waitForFunction(t => document.documentElement.dataset.theme === t, colorScheme)
      assert.equal(await viewer.evaluate(() => !!window.electronAPI || !!window.nativeCall), false)
      assert.ok(await viewer.evaluate(() => document.body.scrollWidth <= window.innerWidth + 1))
      await viewer.locator('#btn-settings').click()
      await viewer.locator('#pref-query').waitFor()
      assert.equal(await viewer.locator('#preferences [data-section]').count(), 3)
      const bounds = await viewer.locator('#preferences').boundingBox()
      assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= width + 1 && bounds.y + bounds.height <= height + 1)
      layouts.push({ width, height, deviceScaleFactor, colorScheme })
      if (width === 390 && process.argv.includes('--evidence')) {
        fs.mkdirSync('docs/evidence', { recursive: true })
        await viewer.screenshot({ path: 'docs/evidence/browser-narrow.png' })
      }
      await viewer.close()
    }
    assert.deepEqual(errors, [])
    assert.deepEqual(requests, ['/api/echo/1?q=a', '/api/delay', '/api/delay', '/api/delay'])
    assert.deepEqual([...verified].sort(), [...checks.keys()].sort())
    const report = {
      generatedAt: new Date().toISOString(), command: 'node scripts/check-view.cjs --evidence',
      runtime: { node: process.version, chromium: browser.version() },
      scope: 'Chromium headless，真实本机 HTTP 服务、工作台页面和渲染器原生接口，剪贴板为内存替身。不包含系统窗口、MCP 或安装包。',
      passed: verified.size, total: contract.length, operations: [...verified].sort(), layouts, errors,
      checks: { guest: 'verified read-only access using 127.0.0.2, denied before and after sharing',
        duplicateCalls: 2, observedSends: requests.filter(url => url.includes('echo')).length,
        cancelled: 'UNKNOWN_OUTCOME', staleRevision: 'CONFLICT', staleWorkspace: 'WORKSPACE_CHANGED',
        lateEditResponseStored: false, lateNavigationResponseStored: false }
    }
    if (process.argv.includes('--evidence')) {
      fs.mkdirSync('docs/evidence', { recursive: true })
      fs.writeFileSync('docs/evidence/view.json', JSON.stringify(report, null, 2) + '\n')
    }
    console.log('Verified ' + verified.size + '/' + contract.length + ' renderer operations, no page errors.')
  } finally {
    await browser?.close()
    service.closeAllConnections()
    if (service.listening) service.close()
    await app?.stopHttpServer()
    if (path.dirname(temp) === path.resolve(os.tmpdir()) && path.basename(temp).startsWith('mdpreview-view-')) {
      fs.rmSync(temp, { recursive: true, force: true })
    }
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
