import { app, BrowserWindow, ipcMain, dialog, shell, Tray, Menu, nativeImage, clipboard, Notification, NativeImage } from 'electron'
import path, { dirname } from 'path'
import { fileURLToPath } from 'url'
import fs from 'fs'
import { randomUUID } from 'node:crypto'
import { Profile, fail, recovery } from './profile'
import { NativeBus, bool, choice, describeError, integer, object, string, type Args, type Actor } from './native'
import { installOperations } from './operations'
import { installReading } from './reading'
import { safePath } from './documents'
import chokidar, { FSWatcher } from 'chokidar'
import { startHttpServer, stopHttpServer, getServerStatus, serverPort, getEffectiveWorkspaceBase, isLanSharingEnabled, setLanSharing, useStartupWorkspace, clearAllCache, evictDocument } from './server'

const _currentFilename = fileURLToPath(import.meta.url)
const _currentDirname = dirname(_currentFilename)

// Set process env
process.env.DIST = path.join(_currentDirname, '../dist')
process.env.VITE_PUBLIC = app.isPackaged
  ? process.env.DIST
  : path.join(process.env.DIST, '../public')

// 显式设置 Windows AppUserModelID 以确保任务栏图标与系统通知精准生效
if (process.platform === 'win32') {
  app.setAppUserModelId('com.toolservice.mdpreview')
}

const allWindows: Set<BrowserWindow> = new Set()
let mainWindow: BrowserWindow | null = null
let currentWatcher: FSWatcher | null = null
let tray: Tray | null = null
let isQuitting = false

const profile = new Profile(app.getPath('userData'))
const releaseURL = 'https://github.com/JHJ1848/my-tools-api-tool-service/releases'
const bus = new NativeBus(getEffectiveWorkspaceBase, () => !!profile.current.agentEnabled, event => {
  // Only desktop renderers receive the effective settings. The shared event
  // cursor contains changed field names and revisions, never private settings.
  const payload = event.type === 'settings.changed'
    ? { ...event, data: { ...event.data, values: profile.current } } : event
  for (const win of allWindows) {
    if (!win.isDestroyed()) win.webContents.send('native:event', payload)
  }
  if (event.type === 'workspace.changed') watchWorkspace()
})

/**
 * 解析并获取可用的应用图标路径
 */
function getAppIconPath(ext = 'png'): string {
  const candidatePaths = [
    path.join(_currentDirname, `../resources/icon.${ext}`),
    path.join(_currentDirname, `../../resources/icon.${ext}`),
    path.join(process.resourcesPath || '', `resources/icon.${ext}`),
    path.join(process.resourcesPath || '', `icon.${ext}`),
    path.join(process.cwd(), `resources/icon.${ext}`),
  ]

  for (const candidate of candidatePaths) {
    if (fs.existsSync(candidate)) {
      return candidate
    }
  }
  if (ext !== 'png') {
    return getAppIconPath('png')
  }
  return ''
}

/**
 * 唤醒并激活主窗口
 */
function showMainWindow() {
  if (!mainWindow) {
    createWindow()
    return
  }

  if (mainWindow.isMinimized()) {
    mainWindow.restore()
  }
  if (!mainWindow.isVisible()) {
    mainWindow.show()
  }
  mainWindow.focus()
}

/**
 * 复制内网分享链接并提示
 */
function copyLanShareUrl() {
  const { running, lanUrl } = getServerStatus()
  if (!running) {
    if (Notification.isSupported()) {
      new Notification({
        title: '内网共享已暂停',
        body: '内网 HTTP 共享服务当前已由管理员暂停，请在工作台开启服务后再分享',
        icon: getAppIconPath('png') || undefined,
      }).show()
    }
    return
  }
  clipboard.writeText(lanUrl)

  if (Notification.isSupported()) {
    new Notification({
      title: '内网分享链接已复制',
      body: lanUrl,
      icon: getAppIconPath('png') || undefined,
    }).show()
  }
}

/**
 * 彻底退出应用
 */
function quitApp() {
  isQuitting = true
  if (currentWatcher) {
    currentWatcher.close()
    currentWatcher = null
  }
  stopHttpServer()
  app.quit()
}

/**
 * 创建系统托盘 (System Tray)
 */
function createTray() {
  if (tray || !profile.current.trayEnabled) return

  // 优先加载带有 16x16/24x24/32x32 优化图层的 ICO 或进行高质量平滑抗锯齿缩放
  const icoPath = getAppIconPath('ico')
  const pngPath = getAppIconPath('png')
  let trayIcon: NativeImage | null = null

  if (icoPath && fs.existsSync(icoPath)) {
    trayIcon = nativeImage.createFromPath(icoPath)
  } else if (pngPath && fs.existsSync(pngPath)) {
    const rawImage = nativeImage.createFromPath(pngPath)
    trayIcon = rawImage.resize({ width: 16, height: 16, quality: 'best' })
  }

  if (!trayIcon || trayIcon.isEmpty()) {
    trayIcon = nativeImage.createEmpty()
  }

  tray = new Tray(trayIcon)
  tray.setToolTip('MDPreviewTool')

  const contextMenu = Menu.buildFromTemplate([
    {
      label: '打开工作台',
      click: () => {
        showMainWindow()
      },
    },
    {
      label: '复制内网分享链接',
      click: () => {
        copyLanShareUrl()
      },
    },
    { type: 'separator' },
    {
      label: '退出',
      click: () => {
        quitApp()
      },
    },
  ])

  tray.setContextMenu(contextMenu)

  // 托盘交互事件
  tray.on('double-click', () => {
    showMainWindow()
  })

  tray.on('click', () => {
    showMainWindow()
  })
}

function createWindow(pathParam?: string): BrowserWindow {
  const iconPath = getAppIconPath('ico') || getAppIconPath('png')
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    title: 'MDPreviewTool',
    icon: iconPath && fs.existsSync(iconPath) ? iconPath : undefined,
    frame: false,
    titleBarStyle: 'hidden',
    titleBarOverlay: false,
    backgroundColor: '#0d0e11',
    show: false,
    webPreferences: {
      preload: path.join(_currentDirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      zoomFactor: Number(profile.current.uiScale) / 100,
      spellcheck: false,
    },
  })

  allWindows.add(win)
  // External documents never inherit the privileged preload or the app session.
  win.webContents.on('will-navigate', (event, target) => {
    if (target.startsWith('http://127.0.0.1:' + serverPort() + '/md-download?')) return
    if (!trusted(target)) {
      event.preventDefault()
      if (/^https?:\/\//i.test(target)) void shell.openExternal(target)
    }
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (trusted(url)) createWindow(new URL(url).searchParams.get('path') || undefined)
    else if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  if (!mainWindow) {
    mainWindow = win
  }

  if (iconPath && fs.existsSync(iconPath)) {
    try {
      const img = nativeImage.createFromPath(iconPath)
      if (!img.isEmpty()) {
        win.setIcon(img)
      }
    } catch (e) {
      console.warn('Set icon error:', e)
    }
  }

  // Prevent white flash when loading
  win.once('ready-to-show', () => {
    win.show()
  })

  win.on('focus', () => {
    mainWindow = win
  })

  win.on('maximize', () => {
    win.webContents.send('window:maximize-change', true)
  })

  win.on('unmaximize', () => {
    win.webContents.send('window:maximize-change', false)
  })

  // 拦截窗口关闭事件，支持记住选择与最小化到托盘
  win.on('close', (e) => {
    if (isQuitting) {
      return
    }

    if (allWindows.size > 1) {
      // 存在多个窗口时，直接关闭当前子窗口
      return
    }

    e.preventDefault()

    const closePref = profile.current.closePreference // 'minimize-to-tray' | 'exit'
    if (closePref === 'minimize-to-tray' && profile.current.trayEnabled) {
      win.hide()
      return
    } else if (closePref === 'exit') {
      quitApp()
      return
    }

    // 未记住偏好设置，唤起前端确认弹窗
    win.webContents.send('app:confirm-close')
  })

  win.on('closed', () => {
    allWindows.delete(win)
    if (mainWindow === win) {
      mainWindow = allWindows.size > 0 ? Array.from(allWindows)[0] : null
    }
    if (allWindows.size === 0 && currentWatcher) {
      currentWatcher.close()
      currentWatcher = null
    }
  })

  startHttpServer()
    .then(async () => {
      if (win.isDestroyed()) return
      const { port } = getServerStatus()
      const identity = await fetch('http://127.0.0.1:' + port + '/api/native/identity', {
        signal: AbortSignal.timeout(3000), redirect: 'error',
      })
      if (!identity.ok || (await identity.json()).instanceId !== bus.instanceId) {
        throw new Error('该端口的本机服务身份不匹配，请重试')
      }
      if (win.isDestroyed()) return
      bus.announce(port)
      const url = new URL(`http://127.0.0.1:${port}/md-view`)
      if (pathParam) url.searchParams.set('path', pathParam)
      return win.loadURL(url.href)
    })
    .catch((err: unknown) => {
      console.error('Failed to load the workbench:', err)
      if (win.isDestroyed()) return
      dialog.showErrorBox('无法打开工作台', err instanceof Error ? err.message : String(err))
      win.destroy()
    })

  return win
}

function trusted(target: string) {
  try {
    const url = new URL(target)
    return url.origin === 'http://127.0.0.1:' + serverPort() &&
      ['/md-view', '/'].includes(url.pathname) && !url.username && !url.password
  } catch { return false }
}

function watchWorkspace() {
  const base = getEffectiveWorkspaceBase()
  if (currentWatcher) void currentWatcher.close()
  if (!fs.statSync(base, { throwIfNoEntry: false })?.isDirectory()) return
  const ignored = new Set(['node_modules', '.git', 'dist', 'dist-electron', 'target', ...profile.ignored])
  const watcher = chokidar.watch(base, {
    ignored: (file: string) => path.relative(base, file).split(path.sep).some(name => name.startsWith('.') || ignored.has(name)),
    ignoreInitial: true, depth: 10, followSymlinks: false,
  })
  currentWatcher = watcher
  watcher.on('error', () => bus.emit('watch.error', {}, 'desktop'))
  watcher.on('all', (event, file) => {
    if (watcher !== currentWatcher || !file.toLowerCase().endsWith('.md')) return
    if (event === 'change') evictDocument(file)
    else clearAllCache()
    bus.emit('document.external', { event, path: path.relative(base, file).split(path.sep).join('/') })
  })
}

function byId(id?: number) {
  const win = id ? BrowserWindow.fromId(id) : mainWindow
  if (!win || win.isDestroyed() || !allWindows.has(win)) fail('NOT_FOUND', '目标窗口已经关闭')
  return win
}

const awaiting = new Map<string, { windowId: number; finish: (reply: Args) => void }>()
function render(name: string, args: Args, actor: Actor) {
  const win = byId(args.windowId)
  if (!trusted(win.webContents.getURL()) || win.webContents.isLoadingMainFrame()) {
    fail('NOT_READY', '目标窗口正在加载，请稍后重试')
  }
  const id = randomUUID()
  return new Promise((resolve, reject) => {
    const unknown = () => finish({ error: { code: 'UNKNOWN_OUTCOME', message: '窗口未返回结果，请核对状态后再操作' } })
    const timer = setTimeout(unknown, name === 'view.api.send' ? 125000 : 30000)
    const finish = (response: Args) => {
      clearTimeout(timer)
      win.removeListener('closed', unknown)
      awaiting.delete(id)
      if (response.error) reject(Object.assign(new Error(response.error.message), response.error))
      else resolve(response.result)
    }
    win.once('closed', unknown)
    awaiting.set(id, { windowId: win.id, finish })
    win.webContents.send('native:view', { id, name, args, expectedPath: actor.workspace })
  })
}

function getInfo() {
  const { lanIp, lanUrl, port } = getServerStatus()
  return { version: app.getVersion(), platform: process.platform, packaged: app.isPackaged, lanIp, lanUrl, port }
}

const reading = installReading(bus, profile, byId)
const savePreferences = installOperations(bus, profile, {
  info: getInfo,
  script: app.isPackaged ? path.join(process.resourcesPath, 'workbench-mcp.mjs') :
    path.join(_currentDirname, '../scripts/workbench-mcp.mjs'),
  apply: (next, changed) => {
    if (changed.includes('startOnLogin')) app.setLoginItemSettings({ openAtLogin: !!next.startOnLogin })
    if (changed.includes('trayEnabled')) {
      if (next.trayEnabled) createTray()
      else {
        if (![...allWindows].some(win => win.isVisible())) showMainWindow()
        tray?.destroy()
        tray = null
      }
    }
    if (changed.includes('uiScale')) {
      for (const win of allWindows) win.webContents.setZoomFactor(Number(next.uiScale) / 100)
    }
    if (changed.includes('ignorePatterns')) watchWorkspace()
    reading.preferences(changed)
  },
  async pick(windowId) {
    const result = await dialog.showOpenDialog(byId(windowId), { properties: ['openDirectory'], title: '选择工作区文件夹' })
    return result.canceled ? null : result.filePaths[0]
  },
  reveal: location => shell.showItemInFolder(location),
  render,
})

function state(win: BrowserWindow) {
  return { windowId: win.id, maximized: win.isMaximized(), minimized: win.isMinimized(),
    visible: win.isVisible(), zoom: win.webContents.getZoomFactor(), focused: win.isFocused() }
}
const targetWindow = object({ windowId: integer }, ['windowId'])
bus.add('window.list', '列出桌面窗口和实际状态', '窗口列表', 'read', object(), () => [...allWindows].map(state))
bus.add('window.new', '打开当前工作区的新窗口，可指定文档路径', '新建窗口', 'sensitive', object({ path: string }), args => {
  if (args.path) safePath(getEffectiveWorkspaceBase(), args.path, 'file')
  return state(createWindow(args.path))
})
bus.add('window.state', '读取指定窗口的可见性、缩放及最大化状态', '窗口状态', 'read', targetWindow, args => state(byId(args.windowId)))
bus.add('window.show', '请求显示并聚焦指定窗口', '托盘打开工作台', 'sensitive', targetWindow, args => {
  const win = byId(args.windowId)
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  return state(win)
})
bus.add('window.minimize', '最小化指定窗口', '最小化', 'sensitive', targetWindow, args => {
  const win = byId(args.windowId)
  win.minimize()
  return { windowId: win.id, requested: 'minimize' }
})
bus.add('window.maximize', '切换或指定最大化状态', '最大化 / 还原', 'sensitive',
  object({ windowId: integer, enabled: bool }, ['windowId']), args => {
    const win = byId(args.windowId)
    const maximize = args.enabled ?? !win.isMaximized()
    if (maximize) win.maximize()
    else win.unmaximize()
    return { windowId: win.id, requested: maximize ? 'maximize' : 'restore' }
  })
bus.add('window.zoom', '调整界面缩放，所有窗口使用一致比例', '放大、缩小、还原', 'write',
  object({ windowId: integer, action: choice('in', 'out', 'reset') }, ['windowId', 'action']), args => {
    byId(args.windowId)
    const steps = [80, 90, 100, 110, 125, 150]
    const next = args.action === 'reset' ? 100 : steps[Math.max(0, Math.min(steps.length - 1,
      steps.indexOf(Number(profile.current.uiScale)) + (args.action === 'in' ? 1 : -1)))]
    savePreferences({ uiScale: next }, profile.revision, bus.desktop())
    return { uiScale: next }
  })
bus.add('window.close', '依照用户偏好关闭窗口或请求确认', '关闭窗口', 'sensitive', targetWindow, args => {
  const win = byId(args.windowId)
  setImmediate(() => { if (!win.isDestroyed()) win.close() })
  return { requested: true }
})
bus.add('window.performClose', '选择托盘、退出或取消关闭，需用户授权', '关闭确认 / 取消', 'sensitive',
  object({ windowId: integer, action: choice('minimize-to-tray', 'exit', 'cancel'), remember: bool }, ['windowId', 'action']), (args, actor) => {
    const win = byId(args.windowId)
    if (args.action === 'cancel') return render('window.dismissClose', args, actor)
    if (args.action === 'minimize-to-tray' && !profile.current.trayEnabled) fail('INVALID_INPUT', '系统托盘未开启')
    if (args.remember) savePreferences({ closePreference: args.action }, profile.revision, bus.desktop())
    if (args.action === 'exit') setTimeout(quitApp, 150)
    else win.hide()
    return { requested: args.action }
  })
bus.add('app.restart', '请求重新启动应用', '重启应用', 'sensitive', object(), () => {
  setTimeout(() => { app.relaunch(); quitApp() }, 150)
  return { requested: true }
})
bus.add('app.info', '应用版本、平台和实际共享地址', '关于', 'read', object(), (_, actor) => ({
  ...getInfo(), ...(actor.access === 'owner' ? { dataPath: path.dirname(profile.file) } : {}),
}))
bus.add('app.diagnostics', '脱敏运行状态，不含目录、文档、令牌或局域网地址', '复制诊断信息', 'read', object(), () => ({
  version: app.getVersion(), platform: process.platform, architecture: process.arch, electron: process.versions.electron,
  windows: allWindows.size, lanSharing: isLanSharingEnabled(), uptimeSeconds: Math.floor(process.uptime()),
  port: serverPort(), agentEnabled: profile.current.agentEnabled, recoveredFiles: [...recovery],
}))
bus.add('app.checkUpdate', '向项目 GitHub 查询最新正式版', '检查更新', 'sensitive', object(), async () => {
  try {
    const res = await fetch('https://api.github.com/repos/JHJ1848/my-tools-api-tool-service/releases/latest',
      { signal: AbortSignal.timeout(10000), headers: { 'User-Agent': 'MDPreviewTool' } })
    if (res.ok) {
      const data = await res.json()
      if (typeof data.tag_name === 'string' && /^v?\d+\.\d+\.\d+$/.test(data.tag_name)) {
        return { version: data.tag_name.replace(/^v/, ''), url: releaseURL + '/tag/' + data.tag_name }
      }
    }
  } catch { /* Show a stable, localized error without private network details. */ }
  fail('OFFLINE', '暂时无法检查更新，请稍后重试或查看发行说明')
})
bus.add('app.openReleases', '在浏览器打开项目发行说明', '发行说明', 'sensitive', object(), async () => {
  await shell.openExternal(releaseURL)
  return { opened: true }
})

function sender(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) {
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame || !trusted(event.senderFrame.url)) {
    fail('FORBIDDEN', '仅限本机工作台窗口')
  }
  return byId(BrowserWindow.fromWebContents(event.sender)?.id)
}
ipcMain.on('native:window', event => {
  try { event.returnValue = sender(event).id } catch { event.returnValue = null }
})
ipcMain.handle('native:call', async (event, name, args = {}) => {
  try {
    const actor = bus.desktop(sender(event).id)
    if (name === 'native.operations') return { ok: true, result: bus.list(actor) }
    return { ok: true, result: await bus.call(actor, name, args) }
  } catch (e) {
    return { ok: false, error: describeError(e) }
  }
})
ipcMain.on('native:reply', (event, id, response) => {
  const item = awaiting.get(id)
  if (item && item.windowId === BrowserWindow.fromWebContents(event.sender)?.id && event.senderFrame === event.sender.mainFrame) {
    item.finish(response)
  }
})

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => { if (app.isReady()) showMainWindow() })
  app.whenReady().then(() => {
    if (!profile.current.restoreWorkspace) useStartupWorkspace(String(profile.current.defaultWorkspace))
    profile.restoreAccess(getEffectiveWorkspaceBase())
    setLanSharing(Boolean(profile.current.lanServerEnabled))
    createTray()
    createWindow()
    watchWorkspace()
    app.on('activate', showMainWindow)
  })
}

app.on('before-quit', () => { isQuitting = true; reading.flush() })
app.on('window-all-closed', () => { if (isQuitting) stopHttpServer() })

