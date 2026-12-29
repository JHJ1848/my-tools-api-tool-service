// node scripts/benchmark-workbench.mjs [git-ref]
// Fresh, isolated Electron profile per run. No user workspace or remote service is used.
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import http from 'node:http'
import { createHash } from 'node:crypto'
import { execFile, execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(import.meta.url)
const writeJson = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function fixture(dir) {
  fs.mkdirSync(dir)
  const overview = [
    '# Atlas 工作空间', '研发协作指南 · 2026 冬季版',
    '## 项目概览',
    'Atlas 把分散在项目中的设计提案、接口约定和发布记录串联起来。每次提交都保留原文与对应版本，方便团队追溯一项决策的来龙去脉。',
    '### 交付流程',
    '1. 在需求目录中补充使用场景与验收标准。\n2. 对照接口契约核实测试环境的返回值。\n3. 邀请项目成员评审，确认后归档结果。',
    '## 目录说明',
    '| 目录 | 内容 | 维护者 |\n| --- | --- | --- |\n| 接口约定 | 请求参数与响应示例 | 开发团队 |\n| 设计规范 | 组件与交互规则 | 设计团队 |\n| 发布记录 | 历史版本与兼容性 | 测试团队 |',
    '## 查询示例',
    '```json\n{ "project": "atlas", "mode": "review" }\n```',
    '## 评审说明',
    '提交时标注相关版本，注明接口验证环境和例外情况。更新后的文档会保留上一版的批注。'
  ].join('\n\n')
  fs.writeFileSync(path.join(dir, '00-项目概览.md'), overview)
  fs.writeFileSync(path.join(dir, '01-开发指南.md'), overview.replace('Atlas 工作空间', 'Atlas 开发指南'))
  fs.writeFileSync(path.join(dir, '02-长文档.md'), Array(64).fill(overview).join('\n\n'))
  for (const folder of ['交互设计', '接口约定', '架构决策', '发布记录', '测试计划', '设计规范', '产品需求', '工作日志']) {
    fs.mkdirSync(path.join(dir, folder))
    for (let i = 0; i < 20; ++i) {
      const extra = folder === '架构决策' && !i
        ? '\n\n' + '### 文档解析\n\n保持独立任务可响应，按版本核对渲染结果。\n\n'.repeat(2048) : ''
      fs.writeFileSync(path.join(dir, folder, folder + '-' + i + '.md'), overview + extra)
    }
  }
}

function launch() {
  const root = path.resolve(path.dirname(script), '..')
  const base = path.join(root, 'tmp', 'bench')
  fs.mkdirSync(base, { recursive: true })
  const dir = fs.mkdtempSync(path.join(base, 'run-'))
  const appDir = path.join(dir, 'app')
  const home = path.join(dir, 'profile')
  const project = path.join(dir, 'Atlas')
  const ref = process.argv[2]
  const files = ['electron', 'resources', 'src', 'scripts', 'index.html', 'package.json',
    'tsconfig.json', 'tsconfig.node.json', 'vite.config.ts', 'tailwind.config.js']
  function copy(relative) {
    const src = path.join(root, relative)
    const dst = path.join(appDir, relative)
    const stat = fs.lstatSync(src)
    if (stat.isDirectory()) {
      fs.mkdirSync(dst, { recursive: true })
      for (const file of fs.readdirSync(src)) copy(path.join(relative, file))
    } else if (stat.isFile()) fs.copyFileSync(src, dst)
  }
  const run = (cmd, args, cwd = root) => execFileSync(cmd, args, { cwd, windowsHide: true, encoding: 'utf8' })
  const commit = run('git', ['rev-parse', '--verify', '--end-of-options', (ref || 'HEAD') + '^{commit}']).trim()
  fs.mkdirSync(appDir)
  if (ref) {
    run('git', ['archive', '-o', path.join(dir, 'source.tar'), commit, '--', ...files])
    run('tar', ['-xf', 'source.tar', '-C', 'app'], dir)
  } else {
    for (const file of files) copy(file)
  }
  const hash = createHash('sha256')
  for (const item of ['electron', 'resources/static', 'resources/templates', 'vite.config.ts', 'package.json']) {
    const target = path.join(appDir, item)
    const names = fs.statSync(target).isDirectory() ? fs.readdirSync(target).sort().map(name => item + '/' + name) : [item]
    for (const name of names) {
      const file = path.join(appDir, name)
      if (fs.statSync(file).isFile()) hash.update(name).update('\0').update(fs.readFileSync(file))
    }
  }
  // Keep the test off the user's desktop. Offscreen compositing also avoids
  // Chromium suspending requestAnimationFrame on a hidden native surface.
  const main = path.join(appDir, 'electron/main.ts')
  const source = fs.readFileSync(main, 'utf8')
  const instrumented = source.replace(/webPreferences:\s*\{/, 'webPreferences: { offscreen: true,')
  if (instrumented === source) throw new Error('Missing BrowserWindow entry point')
  fs.writeFileSync(main, instrumented)
  // The Vite plugin reads these CSS files via cwd rather than package resolution.
  const themes = 'node_modules/highlight.js/styles'
  fs.mkdirSync(path.join(appDir, themes), { recursive: true })
  for (const file of ['github.min.css', 'github-dark.min.css']) copy(path.join(themes, file))
  run(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'build'], appDir)
  const manifest = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json')))
  fs.copyFileSync(script, path.join(appDir, 'runner.mjs'))
  writeJson(path.join(appDir, 'package.json'), { ...manifest, main: 'runner.mjs' })
  fixture(project)
  for (const name of ['.tool-service', 'AppData', 'Local', 'userData', 'temp']) fs.mkdirSync(path.join(home, name), { recursive: true })
  fs.writeFileSync(path.join(home, '.tool-service/markdown-preview.properties'),
    'markdown.workspace.path=' + project.replaceAll('\\', '/') + '\n')
  writeJson(path.join(home, '.tool-service/config.json'), { lanServerEnabled: false })
  const result = { revision: ref ? commit : 'working tree based on ' + commit, sourceSha256: hash.digest('hex'),
    productVersion: manifest.version, startedAt: new Date().toISOString(), startupMs: [], ports: [] }
  console.log('Benchmark output:', dir)
  const exe = path.join(root, 'node_modules/electron/dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
  for (let i = 0; i < 4; ++i) {
    const env = { ...process.env, USERPROFILE: home, HOME: home, APPDATA: path.join(home, 'AppData'),
      LOCALAPPDATA: path.join(home, 'Local'), TEMP: path.join(home, 'temp'), TMP: path.join(home, 'temp'),
      BENCH_RUN: String(i), BENCH_STARTED: String(Date.now()) }
    delete env.ELECTRON_RUN_AS_NODE
    const child = spawnSync(exe, [appDir], { cwd: appDir, windowsHide: true, env, timeout: i < 3 ? 30000 : 240000, stdio: 'inherit' })
    if (child.status !== 0) throw child.error || new Error('Electron exited ' + child.status)
    const { startup, port, ...rest } = JSON.parse(fs.readFileSync(path.join(dir, 'metrics.json')))
    result.startupMs.push(startup)
    result.ports.push(port)
    Object.assign(result, rest)
    writeJson(path.join(dir, 'results.json'), result)
    console.log('Run', i, 'ready in', startup, 'ms')
  }
}

function quantiles(times) {
  times.sort((a, b) => a - b)
  const pick = p => times.length ? +times[Math.ceil(times.length * p) - 1].toFixed(2) : null
  return { p50: pick(.5), p95: pick(.95), p99: pick(.99) }
}

// Runs in a hidden renderer to include Chromium's network stack, JSON parsing and layout.
async function measure(percentiles) {
  const report = {}
  const native = typeof window.nativeCall === 'function'
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  const body = document.getElementById('markdown-body')
  const check = (value, reason) => { if (!value) throw new Error(reason) }
  const sample = async (key, fn, lanes = 1, count = 100) => {
    const times = []
    let errors = 0
    const start = performance.now()
    await Promise.all(Array.from({ length: lanes }, async (_, lane) => {
      for (let i = lane; i < count; i += lanes) {
        const t = performance.now()
        try {
          await fn(i)
          times.push(performance.now() - t)
        } catch (e) {
          if (!errors++) console.warn(key, e.message)
        }
      }
    }))
    report[key] = { lanes, count, errors, ...percentiles(times),
      perSecond: +(times.length * 1000 / (performance.now() - start)).toFixed(1) }
    console.log('[bench]', key, JSON.stringify(report[key]))
  }
  const request = async url => {
    const r = await fetch(url, { cache: 'no-store' })
    check(r.ok, url + ' ' + r.status)
    return r.json()
  }
  const docs = ['00-项目概览.md', '01-开发指南.md']
  for (const lanes of [1, 4]) {
    await sample('status' + lanes, async () => check((await request('/api/server/status')).port, 'No port'), lanes)
    await sample('document' + lanes, async i => {
      const data = await request('/api/md/document-data?path=' + encodeURIComponent(docs[i % 2]))
      check(data.content?.includes('Atlas'), 'Missing document')
    }, lanes)
    await sample('ipcStatus' + lanes, async () => {
      check((await window.electronAPI.getServerStatus()).port, 'Missing IPC status')
    }, lanes)
    if (native) {
      await sample('settingsRead' + lanes, async () => {
        check((await window.nativeCall('settings.get')).values, 'Missing settings')
      }, lanes)
      await sample('ipcDocument' + lanes, async i => {
        const result = await window.nativeCall('document.preview', { path: docs[i % 2] })
        check(result.engine === 'inline' && result.content.includes('Atlas'), 'Missing inline preview')
      }, lanes)
      await sample('ipcTree' + lanes, async () => {
        check((await window.nativeCall('workspace.tree')).files.length === 163, 'Wrong workspace tree')
      }, lanes)
    }
  }
  const large = '架构决策/架构决策-0.md'
  const preview = () => native ? window.nativeCall('document.preview', { path: large })
    : request('/api/md/document-data?path=' + encodeURIComponent(large))
  const t0 = performance.now()
  const pending = preview().then(value => ({ value, duration: performance.now() - t0 }))
  check((await window.electronAPI.getServerStatus()).port, 'No status while parsing')
  const pingMs = performance.now() - t0
  const { value: parsed, duration } = await pending
  check(!parsed.cacheHit && parsed.content.includes('文档解析') && parsed.fileSize > 65536, 'Large preview failed')
  if (native) check(parsed.engine === 'worker', 'Expected worker parsing')
  const t1 = performance.now()
  check((await preview()).cacheHit, 'Missing second-read cache hit')
  report.large = { size: parsed.fileSize, engine: parsed.engine || 'legacy', firstMs: +duration.toFixed(1),
    statusMs: +pingMs.toFixed(1), cacheMs: +(performance.now() - t1).toFixed(1) }
  const input = document.getElementById('search-input')
  function search(term) {
    input.value = term
    input.dispatchEvent(new Event('input', { bubbles: true }))
    check(document.querySelector('.file-list').scrollHeight, 'Missing search result')
  }
  search('接口')
  check([...document.querySelectorAll('.tree-file-row')].filter(el => el.style.display !== 'none').length === 20,
    'Expected 20 matching documents')
  await sample('treeSearch', i => search(i % 2 ? '设计' : '接口'))
  search('')
  const open = async i => {
    await window.openFile(docs[1 - i % 2], { forceReload: true })
    check(body.querySelector('h1')?.textContent.includes(i % 2 ? '工作空间' : '开发指南'), 'Unexpected heading')
    check(body.scrollHeight, 'Missing layout')
    await frame()
  }
  await sample('openToFrame', open)
  let running = true, reads = 0
  const background = (async () => {
    while (running) {
      await request('/api/md/sidebar-data')
      ++reads
      await wait(8)
    }
  })()
  try { await sample('openWithSidebarLoad', open) } finally { running = false; await background }
  report.openWithSidebarLoad.sidebarRequests = reads
  const received = []
  let settings = native ? await window.nativeCall('settings.get') : undefined
  await sample('themeCommitToFrame', async i => {
    const target = i % 2 ? 'light' : 'dark'
    if (native) {
      const t = performance.now()
      let arrival
      const onChange = e => { if (e.detail?.type === 'settings.changed') arrival ??= performance.now() - t }
      window.addEventListener('native-event', onChange)
      try {
        settings = await window.nativeCall('settings.update', { changes: { theme: target }, revision: settings.revision })
        if (document.documentElement.dataset.theme !== target) await new Promise(resolve => {
          const observer = new MutationObserver(() => {
            if (document.documentElement.dataset.theme === target) finish()
          })
          const timer = setTimeout(finish, 1500)
          function finish() { clearTimeout(timer); observer.disconnect(); resolve() }
          observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
        })
        check(settings.values.theme === target && document.documentElement.dataset.theme === target, 'Theme not applied')
        await frame()
        if (arrival !== undefined) received.push(arrival)
      } finally { window.removeEventListener('native-event', onChange) }
    } else {
      window.selectSettingsTheme(target)
      await window.saveAppSettings()
      check(JSON.parse(localStorage.getItem('md_preview_app_settings')).theme === target, 'Theme not saved')
      check(document.body.classList.contains('theme-light') === (target === 'light'), 'Theme not applied')
      await frame()
    }
    check(body.scrollHeight, 'Missing layout')
  })
  if (native) report.settingsChanged = { receivedByNextFrame: received.length, ...percentiles(received) }
  await window.openFile('02-长文档.md')
  await wait(600)
  const max = body.scrollHeight - body.clientHeight
  check(max > 10000, 'Not a scrollable long document')
  let last = await frame()
  let delayed = 0
  await sample('scrollFrame', async i => {
    body.scrollTop = Math.floor(max * (i % 100) / 100)
    const now = await frame()
    if (now - last > 33.4) ++delayed
    last = now
  }, 1, 200)
  report.scrollFrame.above33ms = delayed
  if (native) {
    await open(1)
    // Keep one full-text search in flight. Distinguish acknowledgement from
    // notification and from fetching the verified, complete search result.
    const accepted = [], notified = [], completed = []
    const events = new Map()
    const onEvent = e => {
      if (e.detail?.type === 'task.finished') events.set(e.detail.data.id, performance.now())
    }
    window.addEventListener('native-event', onEvent)
    let foreground = true
    const searches = (async () => {
      while (foreground || completed.length < 12) {
        const start = performance.now()
        const { id } = await window.nativeCall('task.search', { query: '交付流程', limit: 500 })
        accepted.push(performance.now() - start)
        while (!events.has(id) && performance.now() - start < 15000) await wait(4)
        check(events.has(id), 'Missing task.finished')
        notified.push(events.get(id) - start)
        const result = await window.nativeCall('task.status', { id })
        check(result.status === 'completed' && result.result.matches.length === 226, 'Wrong search result')
        completed.push(performance.now() - start)
      }
    })()
    try { await sample('openWithSearch', open) } finally {
      foreground = false
      await searches
      window.removeEventListener('native-event', onEvent)
    }
    report.search = { count: completed.length, matches: 226, accepted: percentiles(accepted),
      notified: percentiles(notified), result: percentiles(completed) }
  }
  return report
}

// Optional Windows counters. Run after latency sampling to avoid competing with it.
async function gpuCounters(run, pid) {
  if (process.platform !== 'win32' || !Number.isSafeInteger(pid)) return null
  const cmd = String.raw`
    $ErrorActionPreference='Stop'
    $samples = Get-Counter -Counter '\GPU Engine(*)\Utilization Percentage','\GPU Process Memory(*)\Dedicated Usage','\GPU Process Memory(*)\Shared Usage' -MaxSamples 5 -SampleInterval 1 -ErrorAction SilentlyContinue
    $values = foreach ($sample in $samples) {
      $entries = $sample.CounterSamples | Where-Object { $_.InstanceName.StartsWith('pid_${pid}_') -and $_.Status -eq 0 }
      $busy = $entries | Where-Object { $_.Path.EndsWith('utilization percentage') } | Measure-Object CookedValue -Maximum
      $vram = $entries | Where-Object { $_.Path.EndsWith('dedicated usage') } | Measure-Object CookedValue -Sum
      $ram  = $entries | Where-Object { $_.Path.EndsWith('shared usage') } | Measure-Object CookedValue -Sum
      if ($busy.Count -and $vram.Count -and $ram.Count) {
        [pscustomobject]@{ busiestEnginePct=[math]::Round($busy.Maximum,2); dedicatedMiB=[math]::Round($vram.Sum/1mb,1); sharedMiB=[math]::Round($ram.Sum/1mb,1) }
      }
    }
    ConvertTo-Json -Compress -InputObject @($values)
  `
  await run(`(() => {
    const el = document.getElementById('markdown-body')
    const tick = () => { el.scrollTop = (el.scrollTop + 180) % (el.scrollHeight - el.clientHeight); window.__benchFrame = requestAnimationFrame(tick) }
    tick()
  })()`)
  try {
    return await new Promise(resolve => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd],
        { windowsHide: true, timeout: 45000 }, (err, stdout) => {
          if (err) return resolve(null)
          try { resolve(JSON.parse(stdout.trim())) } catch { resolve(null) }
        })
    })
  } finally { await run('cancelAnimationFrame(window.__benchFrame)') }
}

// The gateway explicitly rejects browser-origin requests. Use Node HTTP on
// loopback, a fixture-only read credential and the current instance identifier.
async function measureAgent(port, token) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 4 })
  const request = (path, instance) => new Promise((resolve, reject) => {
    const req = http.request({ agent, host: '127.0.0.1', port, path, method: instance ? 'POST' : 'GET',
      headers: instance ? { authorization: 'Bearer ' + token, 'x-mdp-instance': instance,
        'content-type': 'application/json' } : {} }, res => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', chunk => { body += chunk })
      res.on('end', () => {
        try { resolve(JSON.parse(body)) } catch (e) { reject(e) }
      })
      res.on('error', reject)
    })
    req.on('error', reject)
    req.end(instance ? JSON.stringify({ name: 'server.status', args: {} }) : undefined)
  })
  const result = {}
  try {
    const { instanceId } = await request('/api/native/identity')
    if (!instanceId) throw new Error('Missing instance')
    for (const lanes of [1, 4]) {
      const times = []
      const start = performance.now()
      await Promise.all(Array.from({ length: lanes }, async () => {
        for (let i = 0; i < 100 / lanes; ++i) {
          const t = performance.now()
          const response = await request('/api/native/call', instanceId)
          if (!response.ok || response.result.port !== port) throw new Error('Agent status failed')
          times.push(performance.now() - t)
        }
      }))
      result['agentStatus' + lanes] = { lanes, count: times.length, errors: 100 - times.length,
        ...quantiles(times), perSecond: +(100000 / (performance.now() - start)).toFixed(1) }
    }
    return result
  } finally { agent.destroy() }
}

async function runElectron() {
  const { app, BrowserWindow, session, dialog } = await import('electron')
  const dir = path.dirname(path.dirname(script))
  const userData = path.join(dir, 'profile/userData')
  if (path.resolve(os.homedir()) !== path.join(dir, 'profile')) throw new Error('Unisolated HOME')
  app.setPath('userData', userData)
  app.setPath('sessionData', userData)
  app.commandLine.appendSwitch('force-device-scale-factor', '1')
  app.commandLine.appendSwitch('disable-renderer-backgrounding')
  app.commandLine.appendSwitch('disable-background-timer-throttling')
  app.setLoginItemSettings = () => {}
  BrowserWindow.prototype.show = () => {}
  BrowserWindow.prototype.showInactive = () => {}
  dialog.showErrorBox = (title, detail) => { console.error(title, detail); app.exit(1) }
  const listen = http.Server.prototype.listen
  http.Server.prototype.listen = function (port, host, ...rest) {
    if (typeof port !== 'number' || typeof host !== 'string') throw new Error('Unexpected listening interface')
    return listen.call(this, port, '127.0.0.1', ...rest)
  }
  os.networkInterfaces = () => ({ loopback: [{ address: '127.0.0.1', family: 'IPv4', internal: true }] })
  app.once('ready', () => session.defaultSession.webRequest.onBeforeRequest((req, done) => {
    const url = new URL(req.url)
    done({ cancel: ['http:', 'https:'].includes(url.protocol) && url.hostname !== '127.0.0.1' })
  }))
  const ready = new Promise(resolve => app.once('browser-window-created', (_, win) => {
    win.webContents.setFrameRate(60)
    win.webContents.setBackgroundThrottling(false)
    win.webContents.on('console-message', (_, level, msg) => {
      if (msg.startsWith('[bench]')) console.log(msg)
      else if (level >= 2) console.warn(msg.slice(0, 160))
    })
    win.webContents.once('did-finish-load', () => resolve(win))
  }))
  await import('./dist-electron/main.js')
  const win = await ready
  const run = js => win.webContents.executeJavaScript(js)
  await run(`(async () => {
    for (let i = 0; i < 500; ++i) {
      if (document.querySelectorAll('.tree-file').length === 163 &&
        document.querySelector('#markdown-body h1')?.textContent.includes('Atlas')) {
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        return
      }
      await new Promise(r => setTimeout(r, 10))
    }
    throw new Error('Fixture was not loaded: ' + document.body.innerText.slice(0, 250))
  })()`)
  const data = { startup: Date.now() - Number(process.env.BENCH_STARTED), port: Number(new URL(win.webContents.getURL()).port) }
  if (!(await run('Boolean(window.electronAPI?.getServerStatus)'))) throw new Error('Desktop preload was not initialized')
  if (process.env.BENCH_RUN === '3') {
    data.environment = { electron: process.versions.electron, chrome: process.versions.chrome, platform: os.platform(),
      release: os.release(), cpu: os.cpus()[0].model.trim(), cores: os.cpus().length, ramGiB: Math.round(os.totalmem() / 2 ** 30),
      compositor: app.getGPUFeatureStatus().gpu_compositing }
    win.setSize(1366, 768)
    const capture = async name => {
      await sleep(550)
      fs.writeFileSync(path.join(dir, name + '.png'), (await win.webContents.capturePage()).toPNG())
    }
    for (const theme of ['dark', 'light']) {
      await run(`(async () => {
        if (!window.nativeCall) return window.applyAppSettings({theme:'${theme}'})
        const {revision} = await window.nativeCall('settings.get')
        await window.nativeCall('settings.update', { revision, changes: { theme: '${theme}' } })
      })()`)
      await capture(theme)
      const actual = await run("document.documentElement.dataset.theme || (document.body.classList.contains('theme-light') ? 'light' : 'dark')")
      if (actual !== theme) throw new Error('Theme mismatch: ' + actual)
      await run("window.openSettingsModal(window.nativeCall ? 'appearance' : 'basic')")
      await capture(theme === 'dark' ? 'settings-dark' : 'settings')
      if (!(await run("Boolean(document.querySelector('#preferences[open], #app-settings-modal')?.getClientRects().length)"))) {
        throw new Error('Settings dialog did not open')
      }
      await run('window.hideSettingsModal()')
    }
    const usage = () => app.getAppMetrics().map(x => ({
      type: x.type, cpu: +x.cpu.percentCPUUsage.toFixed(2), workingMiB: +(x.memory.workingSetSize / 1024).toFixed(1)
    }))
    const cpu = () => os.cpus().reduce(({idle, total}, item) => ({
      idle: idle + item.times.idle,
      total: total + Object.values(item.times).reduce((a, b) => a + b, 0)
    }), { idle: 0, total: 0 })
    const before = cpu()
    usage()
    data.renderer = await run('(' + measure.toString() + ')(' + quantiles.toString() + ')')
    data.resources = usage()
    const after = cpu()
    data.hostBusyPercent = +(100 * (1 - (after.idle - before.idle) / (after.total - before.total))).toFixed(1)
    if (await run('Boolean(window.nativeCall)')) {
      const { id, token } = await run("window.nativeCall('agent.create', {label:'Benchmark', access:'read'})")
      try { data.agent = await measureAgent(Number(new URL(win.webContents.getURL()).port), token) }
      finally { await run("window.nativeCall('agent.revoke', {id:" + JSON.stringify(id) + "})") }
      await run("window.openFile('02-长文档.md')")
      await sleep(600)
    }
    await sleep(5200) // let notifications fade before comparing window resize cost
    const times = []
    for (let i = 0; i < 20; ++i) {
      const start = performance.now()
      win.setSize(i % 2 ? 1366 : 1024, 768)
      await run('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))')
      times.push(+(performance.now() - start).toFixed(2))
    }
    data.resizeTwoFramesMs = times
    data.gpuDuringScroll = await gpuCounters(run, app.getAppMetrics().find(item => item.type === 'GPU')?.pid)
  }
  writeJson(path.join(dir, 'metrics.json'), data)
  win.webContents.stopPainting()
  win.destroy()
  await sleep(100)
  app.exit(0)
}

if (process.versions.electron) {
  runElectron().catch(error => { console.error(error.stack); process.exit(1) })
} else launch()
