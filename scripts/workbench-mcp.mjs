#!/usr/bin/env node
// 单文件 stdio 入口。工作台负责业务逻辑和权限判定，适配器不直接读写项目文件。
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { Agent, request } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { parseArgs } from 'node:util'

const { values } = parseArgs({ options: { endpoint: { type: 'string' } } })
const file = values.endpoint ?? join(homedir(), '.tool-service', 'agent.json')
const token = process.env.MDP_AGENT_TOKEN
const serverInfo = { name: 'mdpreviewtool', version: '1.0.0' }
const modernVersion = '2026-07-28'
const legacyVersions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const prefix = 'io.modelcontextprotocol/'
const instructions = '仅操作已授权项目。pending 表示等待用户批准，请用 approval_status 获取结果。结果未知时请先核对状态，不要盲目重试。'
const active = new Map()
const idle = new Set()
let legacyReady = false
let initializing = false
let catalog

const object = value => !!value && typeof value === 'object' && !Array.isArray(value)
const validId = id => typeof id === 'string' || Number.isSafeInteger(id)
class WorkbenchError extends Error {}
const failure = (code, message, details) => Object.assign(new WorkbenchError(message), { code, details })
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
const rpcError = (id, code, message, data) => send({ id, error: { code, message, data } })

async function discover() {
  if (!token || !/^[A-Za-z0-9_-]+$/.test(token)) throw failure('TOKEN_REQUIRED', '请通过客户端环境提供有效的 MDP_AGENT_TOKEN。')
  const contents = await readFile(file, 'utf8').catch(() => '')
  let address
  try { address = JSON.parse(contents) } catch { /* 启动或退出期间发现文件可能不存在 */ }
  const { port, instanceId } = address ?? {}
  if (!Number.isInteger(port) || port < 1 || port > 65535 ||
      typeof instanceId !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(instanceId)) {
    throw failure('OFFLINE', '未发现工作台，请确认应用已启动、Agent 已启用且发现文件有效。')
  }
  return { port, instanceId, key: port + ':' + instanceId }
}

// 每条连接先匿名核对实例，之后锁定到该 socket。若端口被重用，不允许带凭据重连。
function exchange(agent, target, path, signal, body) {
  const headers = { Accept: 'application/json' }
  const identity = path === 'identity'
  if (!identity) {
    headers.Authorization = 'Bearer ' + token
    headers['X-MDP-Instance'] = target.instanceId
  }
  if (body) headers['Content-Type'] = 'application/json'
  return new Promise((resolve, reject) => {
    const req = request({
      agent, host: '127.0.0.1', port: target.port, path: '/api/native/' + path,
      method: body ? 'POST' : 'GET', headers, signal,
    }, res => {
      const chunks = []
      let size = 0
      res.on('error', reject)
      res.on('data', chunk => {
        size += chunk.length
        if (size > 32 * 1024 * 1024) res.destroy(failure('TOO_LARGE', '响应过大，请缩小查询范围。'))
        else chunks.push(chunk)
      })
      res.on('end', () => {
        let data
        try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { /* 拒绝未知响应 */ }
        if (!identity && data?.ok === false && object(data.error)) {
          const { code, message, details } = data.error
          reject(failure(code, message, details))
        } else if (res.statusCode !== 200 || !object(data)) {
          reject(failure('INVALID_RESPONSE', '工作台响应无效，HTTP ' + res.statusCode))
        } else resolve(data)
      })
    })
    req.on('error', reject)
    req.end(body && JSON.stringify(body))
  })
}

async function native(target, path, signal, body) {
  signal.throwIfAborted()
  let agent = Array.from(idle).find(item => item.key === target.key)
  if (agent) idle.delete(agent)
  else {
    agent = new Agent({ keepAlive: true, maxSockets: 1 })
    agent.key = target.key
    agent.once('free', socket => socket.once('close', () => idle.delete(agent)))
  }
  try {
    if (!agent.verified) {
      const hello = await exchange(agent, target, 'identity', signal)
      if (hello.instanceId !== target.instanceId) throw failure('INSTANCE_CHANGED', '工作台实例已变更，请重新获取工具清单。')
      agent.verified = true
      agent.createConnection = (_, done) => queueMicrotask(() => done(failure('CONNECTION_LOST', '工作台连接已断开。')))
    }
    const data = await exchange(agent, target, path, signal, body)
    if (idle.size < 8) idle.add(agent)
    else agent.destroy()
    return data
  } catch (error) {
    agent.destroy()
    throw error
  }
}

function buildCatalog(target, operations) {
  if (!Array.isArray(operations)) throw failure('INVALID_RESPONSE', '缺少工作台操作列表。')
  const tools = new Map()
  for (const op of operations) {
    const name = op.name.replaceAll('.', '_')
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(name) || tools.has(name) ||
        op.inputSchema?.type !== 'object' || Object.hasOwn(op.inputSchema.properties ?? {}, '_requestId')) {
      throw failure('INVALID_SCHEMA', '操作名称冲突或输入定义无效。')
    }
    const inputSchema = {
      ...op.inputSchema,
      properties: {
        ...op.inputSchema.properties,
        _requestId: { type: 'string', pattern: '^[A-Za-z0-9_.:-]{8,96}$', description: '可选，同一请求去重。不同操作请使用新 ID。' },
      },
    }
    const tool = {
      name, description: op.description + ' [' + op.name + ']' +
        (op.risk === 'sensitive' ? ' 需本机用户批准。' : ''), inputSchema,
      annotations: { readOnlyHint: op.risk === 'read' },
    }
    tools.set(name, { tool, op })
  }
  return { key: target.key, tools }
}

// 最早在本地识别缺字段、类型错误和额外参数，服务端仍须执行完整校验。
function checkArguments(schema, args) {
  for (const key of schema.required ?? []) {
    if (!Object.hasOwn(args, key)) return '缺少参数 ' + key
  }
  for (const [key, value] of Object.entries(args)) {
    const rule = Object.hasOwn(schema.properties ?? {}, key) ? schema.properties[key] : undefined
    if (!rule && schema.additionalProperties === false) return '未知参数 ' + key
    if (!rule) continue
    const actual = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value
    const types = [rule.type].flat()
    if (rule.type && !types.includes(actual) && !(types.includes('integer') && Number.isInteger(value))) return '类型错误 ' + key
    if (rule.enum && !rule.enum.includes(value)) return '选项无效 ' + key
  }
  if (Object.hasOwn(args, '_requestId') && !/^[A-Za-z0-9_.:-]{8,96}$/.test(args._requestId)) return '请求编号格式错误'
}

function toolResult(envelope) {
  return {
    isError: !envelope.ok,
    content: [{ type: 'text', text: JSON.stringify(envelope) }],
    structuredContent: envelope,
  }
}

async function handleTools(method, params, signal, modern) {
  if (method !== 'tools/list' && method !== 'tools/call') throw failure(-32601, 'Method not found')
  if (method === 'tools/call' && (typeof params.name !== 'string' ||
      (params.arguments !== undefined && !object(params.arguments)))) {
    throw failure(-32602, 'Invalid tool request')
  }
  const requestId = params.arguments?._requestId ?? randomUUID()
  let posted = false
  try {
    const target = await discover()
    if (method === 'tools/call' && catalog && catalog.key !== target.key) {
      if (!modern) send({ method: 'notifications/tools/list_changed' })
      throw failure('INSTANCE_CHANGED', '工作台已重启，请重新获取工具清单并核对工作区。')
    }
    if (method === 'tools/list' || !catalog) {
      if (params.cursor !== undefined) throw failure(-32602, 'Invalid cursor')
      const data = await native(target, 'operations', signal)
      catalog = buildCatalog(target, data.operations)
    }
    if (method === 'tools/list') {
      return { tools: Array.from(catalog.tools.values(), entry => entry.tool) }
    }
    const match = catalog.tools.get(params.name)
    if (!match) throw failure(-32602, 'Unknown tool')
    const issue = checkArguments(match.tool.inputSchema, params.arguments ?? {})
    if (issue) throw failure('INVALID_ARGUMENTS', issue)
    const args = { ...params.arguments }
    delete args._requestId
    const progressToken = params._meta?.progressToken
    signal.throwIfAborted()
    if (validId(progressToken)) send({ method: 'notifications/progress', params: { progressToken, progress: 0, message: '正在调用工作台' } })
    posted = true
    const data = await native(target, 'call', signal, { name: match.op.name, args, requestId })
    if (data.ok !== true) throw failure('INVALID_RESPONSE', '缺少工作台执行结果。')
    return toolResult({ ok: true, requestId, result: data.result })
  } catch (cause) {
    if (Number.isInteger(cause.code) && cause.code < 0) throw cause
    const unknown = signal.aborted || !(cause instanceof WorkbenchError) ||
      (posted && ['INVALID_RESPONSE', 'TOO_LARGE'].includes(cause.code))
    const error = unknown ? {
      code: posted ? 'UNKNOWN_OUTCOME' : signal.aborted ? 'TIMEOUT' : 'OFFLINE',
      message: posted ? '连接中断或超时，执行结果未知。请先核对状态。' : '未连接到工作台，请检查应用和发现文件。',
    } : { code: cause.code, message: cause.message, details: cause.details }
    if (method === 'tools/list') throw failure(-32603, error.message, { code: error.code })
    return toolResult({ ok: false, requestId, error })
  }
}

async function dispatch(message) {
  const { method, id, params = {} } = message ?? {}
  if (message?.jsonrpc !== '2.0' || typeof method !== 'string' || (id !== undefined && !validId(id))) {
    return rpcError(validId(id) ? id : null, -32600, 'Invalid Request')
  }
  if (id === undefined) {
    if (method === 'notifications/initialized' && initializing) legacyReady = true
    if (method === 'notifications/cancelled') active.get(params?.requestId)?.abort()
    return
  }
  if (!object(params)) return rpcError(id, -32602, 'Invalid params')
  if (active.has(id)) return rpcError(id, -32600, 'Duplicate request ID')
  if (method === 'initialize') {
    if (initializing || typeof params.protocolVersion !== 'string' || !object(params.capabilities) || !object(params.clientInfo)) {
      return rpcError(id, -32602, 'Invalid initialize request')
    }
    initializing = true
    return send({ id, result: {
      protocolVersion: legacyVersions.includes(params.protocolVersion) ? params.protocolVersion : legacyVersions[0],
      serverInfo, capabilities: { tools: { listChanged: true } }, instructions,
    } })
  }
  const version = params._meta?.[prefix + 'protocolVersion']
  const modern = version !== undefined || method === 'server/discover'
  if (modern) {
    if (typeof version !== 'string' || !object(params._meta?.[prefix + 'clientCapabilities'])) {
      return rpcError(id, -32602, 'Invalid MCP request metadata')
    }
    if (version !== modernVersion) {
      return rpcError(id, -32022, 'Unsupported protocol version', { supported: [modernVersion], requested: version })
    }
  } else if (!legacyReady && method !== 'ping') {
    return rpcError(id, -32600, 'Initialize the server or provide MCP request metadata')
  }
  if (active.size >= 48) return rpcError(id, -32603, 'Too many in-flight requests')
  const cancel = new AbortController()
  active.set(id, cancel)
  const timeout = AbortSignal.timeout(30_000)
  const signal = AbortSignal.any([timeout, cancel.signal])
  try {
    let result
    if (method === 'ping') result = {}
    else if (method === 'server/discover') {
      result = { supportedVersions: [modernVersion, ...legacyVersions], capabilities: { tools: {} }, instructions }
    } else result = await handleTools(method, params, signal, modern)
    if (modern) {
      result.resultType = 'complete'
      result._meta = { [prefix + 'serverInfo']: serverInfo }
    }
    if (!cancel.signal.aborted) send({ id, result })
  } catch (error) {
    if (!cancel.signal.aborted) rpcError(id, error.code ?? -32603, error.message, error.details)
  } finally {
    active.delete(id)
  }
}

const input = createInterface({ input: process.stdin, crlfDelay: Infinity })
input.on('line', line => {
  let message
  try { message = JSON.parse(line) } catch { rpcError(null, -32700, 'Parse error'); return }
  void dispatch(message)
})
input.on('close', () => {
  for (const controller of active.values()) controller.abort()
  for (const agent of idle) agent.destroy()
})
