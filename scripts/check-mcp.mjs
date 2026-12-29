#!/usr/bin/env node
// 真实 stdio 客户端。默认只检查小型只读操作，不输出工作区内容或访问凭据。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const defaultAdapter = fileURLToPath(new URL('./workbench-mcp.mjs', import.meta.url))
const clientInfo = { name: 'mdpreviewtool-check', version: '1.0.0' }
const modernMeta = {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientCapabilities': {},
  'io.modelcontextprotocol/clientInfo': clientInfo,
}

export async function connectWorkbench({ endpoint, token = process.env.MDP_AGENT_TOKEN, adapter = defaultAdapter, modern = false, runtime = process.execPath } = {}) {
  const child = spawn(runtime, endpoint ? [adapter, '--endpoint', endpoint] : [adapter], {
    env: { ...process.env, MDP_AGENT_TOKEN: token }, windowsHide: true,
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const closed = once(child, 'close')
  const pending = new Map()
  const notifications = []
  const send = data => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n')
  let id = 0
  const input = createInterface({ input: child.stdout, crlfDelay: Infinity })
  input.on('line', line => {
    const message = JSON.parse(line)
    assert.equal(message.jsonrpc, '2.0')
    if (message.method) { notifications.push(message); return }
    const entry = pending.get(message.id)
    assert.ok(entry, '未知响应 ID')
    pending.delete(message.id)
    clearTimeout(entry.timer)
    if (message.error) entry.reject(Object.assign(new Error(message.error.message), message.error))
    else {
      if (modern) assert.equal(message.result.resultType, 'complete')
      entry.resolve(message.result)
    }
  })
  child.on('close', () => {
    for (const { timer, reject } of pending.values()) {
      clearTimeout(timer)
      reject(new Error('MCP 适配器已退出。'))
    }
  })
  const request = (method, params = {}) => new Promise((resolve, reject) => {
    const current = ++id
    const timer = setTimeout(() => {
      pending.delete(current)
      send({ method: 'notifications/cancelled', params: { requestId: current } })
      reject(new Error('MCP 检查超时 ' + method))
    }, 35_000)
    pending.set(current, { resolve, reject, timer })
    if (modern) params = { ...params, _meta: { ...modernMeta, ...params._meta } }
    send({ id: current, method, params })
  })
  async function close() {
    child.stdin.end()
    const timer = setTimeout(() => child.kill(), 2000)
    try { await closed } finally { clearTimeout(timer) }
  }
  try {
    if (modern) {
      const result = await request('server/discover')
      assert.ok(result.supportedVersions.includes('2026-07-28') && result.capabilities.tools)
    } else {
      const protocolVersion = '2025-11-25'
      const result = await request('initialize', { protocolVersion, capabilities: {}, clientInfo })
      assert.equal(result.protocolVersion, protocolVersion)
      assert.ok(result.capabilities.tools)
      send({ method: 'notifications/initialized' })
    }
  } catch (err) { await close(); throw err }
  return {
    close, request, notifications,
    list: async () => (await request('tools/list')).tools,
    async call(name, args = {}, meta = {}) {
      const reply = await request('tools/call', { name: name.replaceAll('.', '_'), arguments: args, _meta: meta })
      const result = reply.structuredContent
      assert.ok(result && typeof result.ok === 'boolean')
      assert.equal(reply.isError, !result.ok)
      assert.deepEqual(JSON.parse(reply.content[0].text), result)
      return result
    },
  }
}

async function check(options) {
  if (!process.env.MDP_AGENT_TOKEN) throw new Error('请先通过环境变量提供 MDP_AGENT_TOKEN。')
  const client = await connectWorkbench(options)
  try {
    const tools = await client.list()
    const names = new Set(tools.map(t => t.name))
    assert.equal(names.size, tools.length)
    assert.ok(tools.every(t => /^[A-Za-z0-9_-]{1,128}$/.test(t.name) && t.inputSchema?.type === 'object'))
    await assert.rejects(client.request('missing/method'), { code: -32601 })
    await assert.rejects(client.call('does_not_exist'), { code: -32602 })
    const bad = await client.call('app.info', { _requestId: 'x' })
    assert.equal(bad.error?.code, 'INVALID_ARGUMENTS')
    const calls = [
      ['app.info'], ['workspace.get'], ['settings.get'], ['events.read', { after: 0 }], ['document.list'],
    ]
    const results = await Promise.all(calls.map(([name, args], index) =>
      client.call(name, args, index === 0 ? { progressToken: 'app-info' } : {})))
    results.forEach((value, i) => assert.ok(value.ok, calls[i][0] + ' ' + value.error?.code))
    assert.equal(new Set(results.map(v => v.requestId)).size, calls.length)
    assert.ok(client.notifications.some(n => n.method === 'notifications/progress' && n.params.progressToken === 'app-info'))
    console.log(JSON.stringify({ protocol: options.modern ? '2026-07-28' : '2025-11-25', tools: tools.length, parallelReads: calls.length }))
  } finally { await client.close() }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { endpoint: { type: 'string' }, adapter: { type: 'string' } } })
  await check(values)
  await check({ ...values, modern: true })
  const denied = await connectWorkbench({ ...values, token: randomUUID() })
  try {
    await assert.rejects(denied.list(), { code: -32603, data: { code: 'UNAUTHORIZED' } })
    console.log('无效令牌已拒绝')
  } finally { await denied.close() }
}
