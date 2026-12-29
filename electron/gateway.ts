import type { IncomingMessage, ServerResponse } from 'node:http'
import { NativeBus, describeError } from './native'
import { fail } from './profile'

async function body(req: IncomingMessage) {
  if (!req.headers['content-type']?.startsWith('application/json')) fail('INVALID_INPUT', '请发送 JSON')
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 16 * 1024 * 1024) fail('INVALID_INPUT', '请求过大')
    chunks.push(chunk)
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch { /* invalid JSON */ }
  fail('INVALID_INPUT', '请发送 JSON 对象')
}

export async function agentRequest(bus: NativeBus, req: IncomingMessage, res: ServerResponse, url: URL) {
  const send = (status: number, value: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(value))
  }
  try {
    if (req.headers.origin || req.headers['sec-fetch-site']) fail('FORBIDDEN', '原生接口仅供已授权的本机客户端调用')
    if (url.pathname === '/api/native/identity' && req.method === 'GET') {
      return send(200, { instanceId: bus.instanceId })
    }
    if (req.headers['x-mdp-instance'] !== bus.instanceId) fail('STALE_INSTANCE', '请重新发现工作台实例')
    const isCall = req.method === 'POST' && url.pathname === '/api/native/call'
    // Only a scoped approval receipt may outlive a workspace switch.
    const actor = bus.authenticate(req.headers.authorization, isCall)
    switch (req.method + ' ' + url.pathname) {
      case 'GET /api/native/operations': return send(200, { operations: bus.list(actor) })
      case 'GET /api/native/events': {
        const after = Number(url.searchParams.get('after') || 0)
        if (!Number.isSafeInteger(after) || after < 0) fail('INVALID_INPUT', '无效事件游标')
        return send(200, bus.readEvents(actor, after))
      }
      case 'POST /api/md/save-content':
      case 'POST /api/native/call': {
        const input = await body(req)
        const legacy = url.pathname === '/api/md/save-content'
        const name = legacy ? 'document.save' : input.name
        const args = legacy ? { path: url.searchParams.get('path'), content: input.content, revision: input.revision } : input.args
        const result = await bus.call(actor, name, args, input.requestId)
        return send(200, { ok: true, result })
      }
      default: fail('NOT_FOUND', '接口不存在')
    }
  } catch (e) {
    const error = describeError(e)
    const status: Record<string, number> = { UNAUTHORIZED: 401, FORBIDDEN: 403, NOT_FOUND: 404, CONFLICT: 409,
      WORKSPACE_CHANGED: 409, STALE_INSTANCE: 409, UNKNOWN_OUTCOME: 409, BUSY: 429, INTERNAL: 500 }
    return send(status[error.code] || 400, { ok: false, error })
  }
}
