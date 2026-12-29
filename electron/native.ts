import Ajv from 'ajv'
import { randomBytes, randomUUID } from 'node:crypto'
import path from 'node:path'
import { atomicText, dataDir, digest, fail, readJson } from './profile'

export type Risk = 'read' | 'write' | 'sensitive' | 'owner'
export type Args = Record<string, any>
export interface Operation {
  name: string
  description: string
  entry: string
  risk: Risk
  inputSchema: Record<string, unknown>
}
export interface Actor {
  id: string
  label: string
  workspace: string
  access: 'owner' | 'read' | 'write'
  windowId?: number
}
interface Client extends Actor { hash: string; lastSeen: number }
type Run = (args: Args, actor: Actor) => unknown
interface EventRecord { seq: number; type: string; data: Args; workspace: string; audience?: string }
type Approval = { actor: Actor; operation: Operation; args: Args; created: number; status: string; result?: unknown; error?: unknown }
export const string = { type: 'string', minLength: 1, maxLength: 4096 }
export const integer = { type: 'integer', minimum: 1 }
export const bool = { type: 'boolean' }
export const choice = (...items: string[]) => ({ type: 'string', enum: items })
export const object = (properties: Args = {}, required: string[] = []) =>
  ({ type: 'object', properties, additionalProperties: false, required })

export function describeError(e: any) {
  return { code: e?.code ?? 'INTERNAL', message: e?.message ?? '操作失败', details: e?.details }
}

const clientFile = path.join(dataDir, 'clients.json')
const ledgerFile = path.join(dataDir, 'receipts.json')
export const endpoint = path.join(dataDir, 'agent.json')

/** The sole authority for IPC and loopback Agent calls. No renderer supplies actor identity. */
export class NativeBus {
  readonly instanceId = randomUUID()
  private ajv = new Ajv({ ownProperties: true, jsonPointers: true })
  private methods = new Map<string, { op: Operation; check: Ajv.ValidateFunction; run: Run }>()
  private clients = readJson<Client[]>(clientFile, [], clients => clients.every(c =>
    !!c && ['read', 'write'].includes(c.access) && typeof c.id === 'string' && typeof c.label === 'string'
      && typeof c.workspace === 'string' && /^[0-9a-f]{64}$/.test(c.hash)))
  private sequence = 0
  private events: EventRecord[] = []
  private pending = new Map<string, Approval>()
  private inFlight = new Map<string, { client: string; fingerprint: string; promise: Promise<unknown>; at: number }>()
  private receipts = readJson<Record<string, string>>(ledgerFile, {}, value =>
    Object.entries(value).every(([k, v]) => /^[0-9a-f]{64}$/.test(k) && typeof v === 'string'))
  constructor(
    private workspace: () => string,
    private enabled: () => boolean,
    private broadcast: (event: Pick<EventRecord, 'type' | 'data' | 'seq'>) => void,
  ) {
    this.add('events.read', '读取游标后的工作区事件，若 truncated 则重新读取状态', '状态同步', 'read',
      object({ after: { type: 'integer', minimum: 0 } }), (args, actor) => this.readEvents(actor, args.after))
    this.add('approval.status', '查询本人操作的授权及执行结果', '授权结果', 'read',
      object({ id: string }, ['id']), ({ id }, actor) => {
        const request = this.pending.get(id)
        if (!request || request.actor.id !== actor.id) fail('NOT_FOUND', '授权申请不存在')
        if (actor.workspace !== this.workspace() && !['workspace.set', 'workspace.pick'].includes(request.operation.name)) {
          fail('WORKSPACE_CHANGED', '工作区已切换，无法读取旧项目数据')
        }
        this.expire(request)
        return { status: request.status, result: request.result, error: request.error }
      })
    this.add('approval.list', '查看本人的待决申请，桌面用户可查看所有申请', '本机授权面板', 'read', object(), (_, actor) =>
      this.approvals().filter(request => actor.access === 'owner' || request.clientId === actor.id))
    this.add('approval.decide', '由本机用户确认或拒绝申请', '允许一次 / 拒绝', 'owner',
      object({ id: string, approve: bool }, ['id', 'approve']), args => this.decide(args.id, args.approve))
  }
  add(name: string, description: string, entry: string, risk: Risk, inputSchema: Args, run: Run) {
    if (this.methods.has(name)) throw new Error('重复操作 ' + name)
    const op = { name, description, entry, risk, inputSchema }
    this.methods.set(name, { op, run, check: this.ajv.compile(inputSchema) })
  }
  list(actor: Actor) {
    return Array.from(this.methods.values(), item => item.op)
      .filter(op => actor.access === 'owner' || (op.risk !== 'owner' && (actor.access === 'write' || op.risk === 'read')))
  }
  desktop(windowId?: number): Actor {
    return { id: 'desktop', label: '桌面', access: 'owner', workspace: this.workspace(), windowId }
  }
  announce(port: number) {
    atomicText(endpoint, JSON.stringify({ instanceId: this.instanceId, port }))
  }
  issue(label: string, access: 'read' | 'write') {
    if (!label.trim() || label.length > 80) fail('INVALID_INPUT', '请输入有效的客户端名称')
    const token = randomBytes(32).toString('base64url')
    const client = { id: randomUUID(), label: label.trim(), workspace: this.workspace(), access, hash: digest(token), lastSeen: 0 }
    this.store([...this.clients, client])
    this.emit('agent.created', { id: client.id }, 'desktop')
    return { id: client.id, token }
  }
  private store(next: Client[]) {
    atomicText(clientFile, JSON.stringify(next))
    this.clients = next
  }
  connections() {
    return this.clients.map(({ id, workspace, access, label, lastSeen }) => ({ id, workspace, access, label, lastSeen }))
  }
  revoke(id: string) {
    const found = this.clients.find(c => c.id === id)
    if (!found) fail('NOT_FOUND', '授权已失效')
    this.store(this.clients.filter(c => c.id !== id))
    this.invalidate(id)
    this.emit('agent.revoked', { id, label: found.label }, 'desktop')
    return { revoked: true }
  }
  invalidate(id?: string, switching = false) {
    for (const [key, request] of this.pending) {
      if (switching && request.status === 'running' && ['workspace.set', 'workspace.pick'].includes(request.operation.name)) continue
      if (!id || request.actor.id === id) this.pending.delete(key)
    }
    for (const [key, call] of this.inFlight) {
      if (!id || call.client === id) this.inFlight.delete(key)
    }
    this.emit('approval.changed', {}, 'desktop')
  }
  authenticate(header = '', statusOnly = false): Actor {
    const hash = digest(header.slice(7))
    const client = header.startsWith('Bearer ') && this.clients.find(c => c.hash === hash)
    if (!client || client.access === 'owner') fail('UNAUTHORIZED', '请在桌面设置中授权客户端')
    this.guard(client, statusOnly)
    if (!client.lastSeen || Date.now() - client.lastSeen > 300000) {
      this.emit('agent.connected', { id: client.id, label: client.label }, 'desktop')
    }
    client.lastSeen = Date.now()
    return { id: client.id, label: client.label, workspace: client.workspace, access: client.access }
  }
  guard(actor: Actor, statusOnly = false) {
    if (actor.access !== 'owner' && (!this.enabled() || !this.clients.some(c => c.id === actor.id))) {
      fail('FORBIDDEN', '客户端已停用或授权已撤销')
    }
    if (!statusOnly && actor.workspace !== this.workspace()) fail('WORKSPACE_CHANGED', '工作区已切换，请重新确认访问范围')
  }
  emit(type: string, data: Args, audience?: string) {
    const seq = ++this.sequence
    this.events.push({ seq, type, data, workspace: this.workspace(), audience })
    if (this.events.length > 512) this.events.shift()
    this.broadcast({ seq, type, data })
  }
  readEvents(actor: Actor, after = 0) {
    const events = this.events.filter(e => e.seq > after && e.workspace === actor.workspace &&
      (!e.audience || e.audience === actor.id || actor.access === 'owner'))
      .map(({ seq, type, data }) => ({ seq, type, data }))
    return { events, cursor: this.sequence, truncated: after > this.sequence || after < (this.events[0]?.seq ?? 1) - 1 }
  }
  private expire(request: Approval) {
    if (request.status === 'pending' && Date.now() - request.created > 300000) request.status = 'expired'
  }
  private approvals() {
    const list = []
    for (const [id, request] of this.pending) {
      this.expire(request)
      if (request.status === 'pending') {
        const { actor, operation, args, created } = request
        list.push({ id, clientId: actor.id, label: actor.label, workspace: actor.workspace, name: operation.name,
          description: operation.description, args, created })
      }
    }
    return list
  }
  private ask(actor: Actor, operation: Operation, args: Args) {
    for (const [id, item] of this.pending) {
      if (Date.now() - item.created > 3600000 && item.status !== 'running') this.pending.delete(id)
    }
    if (this.approvals().length >= 16 || this.pending.size >= 256) fail('BUSY', '请先处理已有的授权请求')
    const approvalId = randomUUID()
    this.pending.set(approvalId, { actor, operation, args, status: 'pending', created: Date.now() })
    this.emit('approval.changed', {}, 'desktop')
    return { pending: true, approvalId }
  }
  private async decide(id: string, approve: boolean) {
    const request = this.pending.get(id)
    if (!request) fail('NOT_FOUND', '申请已撤销')
    this.expire(request)
    if (request.status !== 'pending') fail('CONFLICT', '申请已处理或过期')
    this.guard(request.actor)
    request.status = approve ? 'running' : 'denied'
    this.emit('approval.changed', {}, 'desktop')
    let issued: unknown
    if (approve) {
      try {
        const item = this.methods.get(request.operation.name)!
        const result = await item.run(request.args, request.actor)
        if (request.operation.name === 'agent.create') {
          // The grant was requested by a client, but only the desktop owner
          // may receive the new bearer token. It must never enter the polling cache.
          issued = result
          request.result = { id: (result as { id: string }).id, issuedTo: 'desktop' }
        } else if (['workspace.set', 'workspace.pick'].includes(request.operation.name) && request.actor.workspace !== this.workspace()) {
          request.result = { switched: true, requiresAuthorization: true }
        } else request.result = result
        request.status = 'completed'
      } catch (e) {
        request.status = 'failed'
        request.error = describeError(e)
      }
    }
    this.emit('approval.finished', { id, status: request.status }, request.actor.id)
    return { status: request.status, error: request.error, issued }
  }

  async call(actor: Actor, name: string, args: Args = {}, requestId?: string) {
    this.guard(actor, name === 'approval.status')
    const item = this.methods.get(name)
    if (!item) fail('NOT_FOUND', '未知操作')
    const { op, check, run } = item
    const remote = actor.access !== 'owner'
    if (remote && (op.risk === 'owner' || (actor.access === 'read' && op.risk !== 'read'))) fail('FORBIDDEN', '没有此操作权限')
    if (!check(args)) fail('INVALID_INPUT', '参数不符合接口契约', check.errors)
    if (!remote || op.risk === 'read') return run(args, actor)
    if (!requestId || !/^[a-zA-Z0-9_.:-]{8,96}$/.test(requestId)) fail('INVALID_INPUT', '写操作必须提供 8 至 96 位 requestId')
    const key = digest(actor.id + ':' + requestId)
    const fingerprint = digest(JSON.stringify([name, args]))
    const cached = this.inFlight.get(key)
    if (cached) {
      if (cached.fingerprint !== fingerprint) fail('CONFLICT', '同一 requestId 不能用于不同操作')
      return cached.promise
    }
    // Persist tombstones before any operation with irreversible external effects.
    // Never put tokens, parameters or response bodies in the replay ledger.
    const external = name === 'view.api.send'
    const receipt = external ? digest(actor.id + ':api:' + args.requestId) : key
    if (Object.prototype.hasOwnProperty.call(this.receipts, receipt) || Object.prototype.hasOwnProperty.call(this.receipts, key)) {
      fail('UNKNOWN_OUTCOME', '检测到历史请求。请核对外部结果，勿自动重发')
    }
    if (external || ['app.restart', 'window.performClose', 'agent.create', 'workspace.set'].includes(name)) {
      const next = { ...this.receipts, [receipt]: fingerprint, [key]: fingerprint }
      atomicText(ledgerFile, JSON.stringify(next))
      this.receipts = next
    }
    const promise = Promise.resolve().then(() => {
      this.guard(actor)
      return op.risk === 'sensitive' ? this.ask(actor, op, args) : run(args, actor)
    })
    this.inFlight.set(key, { client: actor.id, fingerprint, promise, at: Date.now() })
    for (const [id, record] of this.inFlight) {
      if (Date.now() - record.at > 3600000 || this.inFlight.size > 2048) this.inFlight.delete(id)
      else break
    }
    return promise
  }
}
