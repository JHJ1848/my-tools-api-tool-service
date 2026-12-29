import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { listDocuments, readDocument, safePath, saveDocument, searchDocuments } from './documents'
import { defaults, digest, fail, Profile, schema, validDirectory, type Values } from './profile'
import { bool, choice, describeError, endpoint, integer, NativeBus, object, string, type Actor, type Args, type Operation } from './native'
import { clearAllCache, getEffectiveWorkspaceBase, getServerStatus, buildDocumentData, sidebarFor,
  getWorkspaceConfig, saveWorkspacePath, setLanSharing, setServerOptions } from './server'
import actions from '../resources/static/view-actions.json'

interface Desktop {
  script: string
  info: () => Args
  apply: (next: Values, changed: string[]) => void
  pick: (windowId?: number) => Promise<string | null>
  reveal: (location: string) => void
  render: (name: string, args: Args, actor: Actor) => Promise<unknown>
}

const portableValues = (values: Values) => Object.fromEntries(Object.entries(values)
  .filter(([key]) => schema[key] && !schema[key].sensitive))
const settingKeys = Object.keys(schema)
const optionalText = { type: 'string', maxLength: 4096 }
const changesSchema = {
  type: 'object', minProperties: 1, additionalProperties: false,
  properties: Object.fromEntries(Object.entries(schema).map(([key, field]) => [key, {
    type: field.type, description: field.label, ...(field.options && { enum: field.options }),
    ...(field.min !== undefined && { minimum: field.min }), ...(field.max !== undefined && { maximum: field.max }),
  }])),
}
const searchInput = object({
  query: string, scope: optionalText, limit: { ...integer, maximum: 2000 }, caseSensitive: bool, regex: bool,
}, ['query'])

export function installOperations(bus: NativeBus, profile: Profile, desktop: Desktop) {
  const add = bus.add.bind(bus)
  const search = (actor: Actor, args: Args, signal?: AbortSignal, progress?: (scanned: number, total: number) => void) =>
    searchDocuments(actor.workspace, args.query, { ...args, ignore: profile.ignored, signal, progress })
  const cancel = registerTasks(bus, search)
  const settings = (actor: Actor) => ({
    values: actor.access === 'owner' ? profile.current : portableValues(profile.current),
    revision: profile.revision, schema, desktop: actor.access === 'owner', legacy: profile.legacy,
  })
  function update(changes: Values, revision: string, actor: Actor, portable = false) {
    const keys = Object.keys(changes)
    if (actor.access !== 'owner' && keys.some(k => schema[k]?.sensitive)) {
      fail('FORBIDDEN', '敏感设置须由桌面用户操作，局域网共享请通过 server.share 申请')
    }
    const before = profile.current
    if (changes.startOnLogin !== undefined && changes.startOnLogin !== before.startOnLogin &&
        (!desktop.info().packaged || process.platform !== 'win32')) fail('UNSUPPORTED', '登录启动仅支持 Windows 安装版')
    if (changes.lanServerEnabled && !getWorkspaceConfig().exists) fail('INVALID_PATH', '请先选择有效的工作区')
    profile.save(changes, revision, portable, changes.lanServerEnabled ? actor.workspace : undefined)
    const changed = keys.filter(k => before[k] !== profile.current[k])
    try {
      desktop.apply(profile.current, changed)
    } catch (e) {
      profile.save(before, profile.revision)
      desktop.apply(before, changed)
      throw e
    }
    if (changed.includes('lanServerEnabled')) setLanSharing(Boolean(profile.current.lanServerEnabled))
    if (changed.includes('agentEnabled') && !profile.current.agentEnabled) {
      cancel()
      bus.invalidate()
    }
    if (changed.some(k => k === 'ignorePatterns' || k === 'lanServerEnabled')) clearAllCache()
    const restart = changed.filter(key => schema[key].restart)
    bus.emit('settings.changed', { revision: profile.revision, changed, restart })
    return { ...settings(actor), restart }
  }
  add('settings.get', '读取当前配置、字段、版本和作用域', '设置中心', 'read', object(), (_, actor) => settings(actor))
  add('settings.update', '按当前 revision 修改全局配置，冲突时返回最新版本', '修改设置 / 快捷键 / 外观', 'write',
    object({ changes: changesSchema, revision: string }, ['changes', 'revision']),
    ({ changes, revision }, actor) => update(changes, revision, actor))
  add('settings.request', '申请修改受保护的全局设置，须由本机用户批准。停用连接后当前令牌不能再查询状态。', '敏感设置确认', 'sensitive',
    object({ changes: changesSchema, revision: string }, ['changes', 'revision']),
    ({ changes, revision }) => {
      const applied = update(changes, revision, bus.desktop())
      return { revision: applied.revision, restart: applied.restart }
    })
  add('settings.reset', '按字段恢复默认值', '单项、分组及全部重置', 'write',
    object({ keys: { type: 'array', minItems: 1, uniqueItems: true, items: { enum: settingKeys } }, revision: string }, ['keys', 'revision']),
    ({ keys, revision }, actor) => update(Object.fromEntries(keys.map((k: string) => [k, defaults[k]])), revision, actor))
  add('settings.export', '导出不含授权、路径和敏感设置的配置', '导出设置', 'read',
    object(), () => ({ values: portableValues(profile.current) }))
  add('settings.import', '校验并原子应用可导入的配置', '导入设置', 'write',
    object({ values: changesSchema, revision: string }, ['values', 'revision']),
    ({ values, revision }, actor) => update(values, revision, actor, true))
  add('cache.clear', '清除本地文档与目录缓存', '清除缓存', 'write', object(), () => {
    clearAllCache()
    bus.emit('cache.cleared', {})
    return { cleared: true }
  })

  let generation = randomUUID()
  setServerOptions({
    bus, port: Number(profile.current.preferredPort), ignore: () => profile.ignored,
    revision: effective => digest(generation + ':' + effective),
  })
  const workspace = (actor: Actor) => ({ ...getWorkspaceConfig(), recent: actor.access === 'owner' ? profile.recent : [] })
  function checkRevision(revision: string) {
    const current = getWorkspaceConfig()
    if (revision !== current.revision) fail('CONFLICT', '工作区已切换，请重新确认目录', { revision: current.revision })
  }
  function changeWorkspace(dir: string, revision: string, actor: Actor) {
    checkRevision(revision)
    if (!validDirectory(dir)) fail('INVALID_PATH', '请选择存在的绝对目录')
    const next = safePath(path.resolve(dir), '', 'directory')
    if (getEffectiveWorkspaceBase() === next) return workspace(actor)
    const recent = [...new Set([next, actor.workspace, ...profile.recent])].slice(0, 10)
    // Switching directories must never publish a new workspace under the old share.
    if (profile.current.lanServerEnabled) update({ lanServerEnabled: false }, profile.revision, bus.desktop())
    saveWorkspacePath(next)
    generation = randomUUID()
    cancel()
    clearAllCache()
    bus.invalidate(undefined, true)
    bus.emit('workspace.changed', { revision: getWorkspaceConfig().revision, sourceWindow: actor.windowId }, 'desktop')
    try { profile.setRecent(recent) }
    catch { return { ...workspace(actor), warning: '已切换工作区，但未能保存最近记录' } }
    return workspace(actor)
  }
  add('workspace.get', '当前客户端已授权工作区及版本', '工作区信息', 'read', object(), (_, actor) => workspace(actor))
  add('workspace.set', '申请切换到指定的绝对目录；切换后须重新授权新项目', '输入目录 / 最近项目', 'sensitive',
    object({ path: string, revision: string }, ['path', 'revision']), (args, actor) => changeWorkspace(args.path, args.revision, actor))
  add('workspace.pick', '请求本机用户使用目录选择器', '选择文件夹', 'sensitive', object({ revision: string }, ['revision']),
    async ({ revision }, actor) => {
      checkRevision(revision)
      const selected = await desktop.pick(actor.windowId)
      bus.guard(actor)
      return selected ? changeWorkspace(selected, revision, actor) : { ...workspace(actor), cancelled: true }
    })
  add('workspace.forget', '清空最近工作区记录，保留工作区文件', '清除最近记录', 'sensitive',
    object({ revision: string }, ['revision']), ({ revision }, actor) => {
      checkRevision(revision)
      profile.setRecent([])
      generation = randomUUID()
      bus.emit('workspace.recent', {}, 'desktop')
      return workspace(actor)
    })
  add('workspace.reveal', '在系统资源管理器中定位当前工作区或工作区文档', '在资源管理器显示', 'sensitive',
    object({ path: string }), ({ path: relative }, actor) => {
      desktop.reveal(relative ? safePath(actor.workspace, relative, 'file') : actor.workspace)
      return { revealed: true }
    })
  add('document.list', '列出工作区 Markdown 文件，路径相对于工作区根', '文件树 / 目录', 'read',
    object({ scope: optionalText }), async ({ scope }, actor) => ({ files: await listDocuments(actor.workspace, scope, profile.ignored) }))
  add('workspace.tree', '获取带当前文档标记的工作区树和目录', '打开文件侧栏', 'read',
    object({ scope: optionalText, currentPath: optionalText }), ({ scope = '', currentPath = '' }) => sidebarFor(scope, currentPath))
  add('document.preview', '读取文档、目录和接口预览，渲染 HTML 前必须消毒', '渲染文档', 'read',
    object({ path: string }, ['path']), args => buildDocumentData(args.path))
  add('document.read', '获取文档原文和 revision，写入前先读取', '查看源码 / 获取内容', 'read',
    object({ path: string }, ['path']), (args, actor) => readDocument(actor.workspace, args.path))
  add('document.inspect', '根据原文提取标题锚点和 API 契约', '文档大纲 / 接口识别', 'read',
    object({ path: string }, ['path']), async args => {
      const doc = await buildDocumentData(args.path)
      return { path: doc.path, revision: doc.revision, headings: doc.headings, api: doc.apiSections }
    })
  add('document.save', '以版本为前提保存 Markdown，新增文件指定 revision 为 new', '文档保存', 'write',
    object({ path: string, content: { type: 'string' }, revision: string }, ['path', 'content', 'revision']),
    async (args, actor) => {
      const doc = await saveDocument(actor.workspace, args.path, args.content, args.revision)
      if (actor.workspace === getEffectiveWorkspaceBase()) bus.emit('document.changed', { path: doc.path, revision: doc.revision })
      return { path: doc.path, revision: doc.revision, size: doc.size, lastModified: doc.lastModified }
    })
  add('document.search', '全文搜索，返回相对路径、行号和内容。长搜索可改用 task.search', '工作区搜索', 'read',
    searchInput, (args, actor) => search(actor, args))
  add('server.status', '读取实际端口和局域网状态', '共享状态', 'read', object(), () => getServerStatus())
  add('server.share', '请求切换共享，保持本机服务运行', '开启 / 暂停局域网', 'sensitive',
    object({ enabled: bool, revision: string }, ['enabled', 'revision']), ({ enabled, revision }) => {
      update({ lanServerEnabled: enabled }, revision, bus.desktop())
      return { success: true, running: enabled, reloaded: enabled, status: getServerStatus() }
    })

  const config = { mcpServers: { MDPreviewTool: { command: 'node', args: [desktop.script] } } }
  add('agent.template', '读取未包含凭据的 MCP 配置模板', '复制 MCP 配置', 'read', object(), () => config)
  add('agent.list', '列出本项目客户端及 MCP 适配器位置', 'Agent 连接与诊断', 'sensitive',
    object(), (_, actor) => ({ clients: bus.connections().filter(c => actor.access === 'owner' || c.workspace === actor.workspace),
      endpoint, script: desktop.script, config }))
  add('agent.create', '创建仅限本项目的凭据，密钥只向本机用户显示一次', '添加授权', 'sensitive',
    object({ label: string, access: choice('read', 'write') }, ['label', 'access']), args => {
      safePath(getEffectiveWorkspaceBase(), '', 'directory')
      return bus.issue(args.label, args.access)
    })
  add('agent.revoke', '撤销同一工作区的客户端权限与待决申请', '撤销授权', 'sensitive',
    object({ id: string }, ['id']), (args, actor) => {
      if (actor.access !== 'owner' && !bus.connections().some(c => c.id === args.id && c.workspace === actor.workspace)) {
        fail('FORBIDDEN', '只能申请撤销本项目的授权')
      }
      cancel(args.id)
      return bus.revoke(args.id)
    })

  add('settings.view', '显示、搜索或关闭指定窗口的设置', '设置导航与搜索', 'write',
    object({ windowId: integer, section: string, query: optionalText, open: bool }, ['windowId']),
    (args, actor) => desktop.render('settings.view', args, actor))
  for (const { name, description, entry, risk, inputSchema } of actions as Operation[]) {
    add(name, description, entry, risk, inputSchema, (args, actor) => desktop.render(name, args, actor))
  }
  return update
}

interface Job {
  controller: AbortController
  owner: Actor
  status: 'running' | 'completed' | 'failed' | 'cancelled'
  result?: unknown
  error?: unknown
  progress?: { scanned: number; total: number }
}

function registerTasks(bus: NativeBus, search: (actor: Actor, args: Args, signal: AbortSignal,
  progress: (scanned: number, total: number) => void) => Promise<unknown>) {
  const jobs = new Map<string, Job>()
  const owned = (id: string, actor: Actor) => {
    const job = jobs.get(id)
    if (!job || job.owner.workspace !== actor.workspace || (job.owner.id !== actor.id && actor.access !== 'owner')) {
      fail('NOT_FOUND', '未找到此任务')
    }
    return job
  }
  bus.add('task.search', '异步启动可取消的全文搜索', '后台搜索', 'read', searchInput, (args, actor) => {
    if (Array.from(jobs.values()).filter(j => j.status === 'running').length >= 8) fail('BUSY', '搜索任务已满，请稍后重试')
    const id = randomUUID()
    const job: Job = { controller: new AbortController(), owner: actor, status: 'running' }
    jobs.set(id, job)
    const signal = job.controller.signal
    search(actor, args, signal, (scanned, total) => { job.progress = { scanned, total } }).then(result => {
      if (!signal.aborted) { job.status = 'completed'; job.result = result }
    }).catch(e => {
      if (!signal.aborted) { job.status = 'failed'; job.error = describeError(e) }
    }).finally(() => {
      if (actor.workspace === getEffectiveWorkspaceBase()) bus.emit('task.finished', { id, status: job.status }, actor.id)
      setTimeout(() => jobs.delete(id), 300000).unref()
    })
    return { id, status: job.status }
  })
  const byId = object({ id: string }, ['id'])
  bus.add('task.status', '查询任务状态和最终结果', '任务进度与结果', 'read', byId, ({ id }, actor) => {
    const { status, result, error, progress } = owned(id, actor)
    return { id, status, result, error, progress }
  })
  const abort = (job: Job) => {
    if (job.status === 'running') {
      job.status = 'cancelled'
      job.controller.abort()
    }
  }
  bus.add('task.cancel', '取消本人尚未完成的搜索任务', '取消搜索', 'read', byId, ({ id }, actor) => {
    const job = owned(id, actor)
    abort(job)
    return { id, status: job.status }
  })
  return (client?: string) => {
    for (const [id, job] of jobs) {
      if (!client || job.owner.id === client) { abort(job); jobs.delete(id) }
    }
  }
}
