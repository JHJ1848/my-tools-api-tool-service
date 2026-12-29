import { contextBridge, ipcRenderer } from 'electron'

const windowId = ipcRenderer.sendSync('native:window')
type Args = Record<string, unknown>

async function call(name: string, args: Args = {}) {
  const result = await ipcRenderer.invoke('native:call', name, args)
  if (!result.ok) throw new Error(result.error.message)
  return result.result
}
function listen(channel: string, callback: (value: any) => void) {
  const handler = (_: unknown, value: any) => callback(value)
  ipcRenderer.on(channel, handler)
  return () => { ipcRenderer.removeListener(channel, handler) }
}

if (windowId) {
  contextBridge.exposeInMainWorld('electronAPI', {
    windowId,
    nativeCall: (name: string, args: Args) => ipcRenderer.invoke('native:call', name, args),
    onNativeEvent: (callback: (event: Args) => void) => listen('native:event', callback),
    onViewAction: (callback: (event: Args) => Promise<Args>) => listen('native:view', async request => {
      try {
        ipcRenderer.send('native:reply', request.id, await callback(request))
      } catch (e) {
        ipcRenderer.send('native:reply', request.id, { error: { code: 'RENDERER_ERROR', message: String(e) } })
      }
    }),
    pickDirectory: async () => {
      const { revision } = await call('workspace.get')
      const result = await call('workspace.pick', { revision })
      return result.cancelled ? null : result.effectivePath
    },
    newWindow: (path?: string) => call('window.new', path ? { path } : {}),
    restartApp: () => call('app.restart'),
    minimizeWindow: () => call('window.minimize', { windowId }),
    maximizeWindow: () => call('window.maximize', { windowId }),
    closeWindow: () => call('window.close', { windowId }),
    isMaximized: async () => (await call('window.state', { windowId })).maximized,
    zoomIn: () => call('window.zoom', { windowId, action: 'in' }),
    zoomOut: () => call('window.zoom', { windowId, action: 'out' }),
    zoomReset: () => call('window.zoom', { windowId, action: 'reset' }),
    getClosePreference: async () => (await call('settings.get')).values.closePreference,
    setClosePreference: async (pref: string) => {
      const { revision } = await call('settings.get')
      return call('settings.update', { changes: { closePreference: pref || 'ask' }, revision })
    },
    performCloseAction: (action: string, remember = false) => call('window.performClose', { windowId, action, remember }),
    onConfirmClose: (callback: () => void) => listen('app:confirm-close', callback),
    onMaximizeChange: (callback: (isMax: boolean) => void) => listen('window:maximize-change', callback),
    getServerWorkspaceConfig: () => call('workspace.get'),
    getServerStatus: () => call('server.status'),
    toggleServer: async (enabled?: boolean) => {
      const { values, revision } = await call('settings.get')
      return call('server.share', { revision, enabled: enabled ?? !values.lanServerEnabled })
    },
    platform: process.platform,
  })
}

