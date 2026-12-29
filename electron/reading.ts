import path from 'node:path'
import { NativeBus, bool, integer, object, string, type Args, type Actor } from './native'
import { atomicText, dataDir, digest, fail, readJson, type Profile } from './profile'
import { safePath } from './documents'

type RecordState = { positions: Record<string, number>; layout: Record<string, boolean> }
const empty = (): RecordState => ({ positions: {}, layout: {} })

// Web storage follows the port. Keep a small desktop record keyed by workspace
// and window, independent of the selected HTTP listener and browser origin.
export function installReading(bus: NativeBus, profile: Profile, ensureWindow: (id: number) => void) {
  const file = path.join(dataDir, 'reading.json')
  const records = readJson<Record<string, RecordState>>(file, {}, state => Object.values(state).every(item =>
    !!item?.layout && !!item.positions && typeof item.positions === 'object' && typeof item.layout === 'object'))
  let timer: NodeJS.Timeout | undefined
  function flush() {
    if (!timer) return
    clearTimeout(timer)
    timer = undefined
    try { atomicText(file, JSON.stringify(records)) }
    catch { bus.emit('reading.error', {}, 'desktop') }
  }
  function persist() {
    timer ??= setTimeout(flush, 250)
  }
  const keyOf = ({ windowId }: Args, actor: Actor) => {
    ensureWindow(windowId)
    if (actor.windowId && actor.windowId !== windowId) fail('FORBIDDEN', '窗口不匹配')
    return digest(actor.workspace + ':' + windowId)
  }
  const windowTarget = object({ windowId: integer }, ['windowId'])
  bus.add('reading.get', '读取当前项目和窗口的阅读记录与布局', '恢复阅读记录', 'read', windowTarget, (args, actor) =>
    ({ workspace: actor.workspace, ...(records[keyOf(args, actor)] || empty()) }))
  bus.add('reading.remember', '记录当前窗口的文档滚动位置或侧栏布局', '记住阅读进度与面板', 'write', object({
    windowId: integer, workspace: string, path: string, top: { type: 'number', minimum: 0, maximum: 100000000 },
    layout: object({ 'sidebar-container': bool, 'toc-container': bool }),
  }, ['windowId', 'workspace']), (args, actor) => {
    if (args.workspace !== actor.workspace) fail('WORKSPACE_CHANGED', '工作区已切换')
    const key = keyOf(args, actor)
    const { layout, path: doc, top } = args
    if ((!doc && !layout) || !!doc !== (top !== undefined)) fail('INVALID_INPUT', '请指定布局或同时指定文档路径与位置')
    const item = records[key] || empty()
    if (doc && profile.current.rememberPosition) {
      safePath(actor.workspace, doc, 'file')
      delete item.positions[doc]
      item.positions[doc] = top
      if (Object.keys(item.positions).length > 300) delete item.positions[Object.keys(item.positions)[0]]
    }
    if (layout && profile.current.rememberPanels) Object.assign(item.layout, layout)
    delete records[key]
    records[key] = item
    if (Object.keys(records).length > 60) delete records[Object.keys(records)[0]]
    persist()
    if (actor.access !== 'owner') bus.emit('reading.changed', { windowId: args.windowId, cleared: false })
    return { saved: true }
  })
  bus.add('reading.clear', '清除本项目指定窗口的阅读位置，保留布局', '清除阅读记录', 'sensitive', windowTarget,
    (args, actor) => {
      const item = records[keyOf(args, actor)]
      if (item) item.positions = {}
      persist()
      flush()
      if (actor.access !== 'owner') bus.emit('reading.changed', { windowId: args.windowId, cleared: true })
      return { cleared: true }
    })
  function preferences(changed: string[]) {
    if (changed.includes('rememberPosition') || changed.includes('rememberPanels')) {
      for (const item of Object.values(records)) {
        if (!profile.current.rememberPosition) item.positions = {}
        if (!profile.current.rememberPanels) item.layout = {}
      }
      persist()
    }
  }
  return { flush, preferences }
}
