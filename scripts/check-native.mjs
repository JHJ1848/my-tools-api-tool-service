// 在临时用户目录验证真实网关、偏好和文档操作。系统窗口与资源管理器只记录被调用次数。
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rmdir, unlink, writeFile, readFile, readdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { connectWorkbench } from './check-mcp.mjs'

const directory = await mkdtemp(join(tmpdir(), 'mdpreview-native-'))
const data = join(directory, '.tool-service')
const outfile = join(directory, 'native.mjs')
const sample = { path: '示例.md' }
let server, writer, reader
try {
  process.env.USERPROFILE = process.env.HOME = directory
  assert.equal(homedir(), directory)
  await build({
    stdin: {
      contents: ['native', 'gateway', 'profile', 'operations', 'server'].map(name => 'export * from "./electron/' + name + '"').join('\n'),
      resolveDir: process.cwd(),
    },
    outfile, bundle: true, platform: 'node', format: 'esm',
    banner: { js: 'import {createRequire} from "node:module"; const require = createRequire(import.meta.url)' },
  })
  const { NativeBus, agentRequest, endpoint, Profile, installOperations, getEffectiveWorkspaceBase, useStartupWorkspace, isLanSharingEnabled } =
    await import(pathToFileURL(outfile).href)
  assert.equal(endpoint, join(data, 'agent.json'))
  useStartupWorkspace(directory)
  await writeFile(join(directory, sample.path), '# 工作台')
  let calls = 0
  const profile = new Profile(data)
  const bus = new NativeBus(getEffectiveWorkspaceBase, () => profile.current.agentEnabled, () => {})
  let applied
  installOperations(bus, profile, {
    info: () => ({ packaged: true }),
    apply: next => { applied = next; calls++ },
    reveal: () => calls++,
  })
  server = createServer((req, res) => agentRequest(bus, req, res, new URL(req.url, 'http://127.0.0.1')))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  bus.announce(server.address().port)
  const client = bus.issue('writer', 'write')
  const viewer = bus.issue('reader', 'read')
  writer = await connectWorkbench({ endpoint, token: client.token })
  reader = await connectWorkbench({ endpoint, token: viewer.token, modern: true })
  const [w, r] = await Promise.all([writer.list(), reader.list()])
  assert.ok(!w.some(t => t.name === 'approval_decide'))
  assert.ok(w.some(t => t.name === 'settings_update') && !r.some(t => t.name === 'settings_update'))
  const { revision } = (await writer.call('settings.get')).result
  const change = { changes: { fontSize: 17 }, revision }
  await assert.rejects(reader.call('settings.update', change), { code: -32602 })
  await assert.rejects(bus.call(bus.authenticate('Bearer ' + viewer.token), 'settings.update', change, randomUUID()), { code: 'FORBIDDEN' })
  const id = randomUUID()
  const replies = await Promise.all(Array.from({ length: 12 }, () => writer.call('settings.update', { ...change, _requestId: id })))
  assert.ok(replies.every(msg => msg.ok && msg.requestId === id && msg.result.values.fontSize === 17))
  assert.equal(calls, 1)
  assert.equal((await writer.call('settings.update', change)).error.code, 'CONFLICT')
  const doc = (await reader.call('document.read', sample)).result
  const writes = await Promise.all(['甲', '乙'].map(content => writer.call('document.save', { ...sample, content, revision: doc.revision })))
  assert.equal(writes.filter(w => w.ok).length, 1)
  assert.equal(writes.filter(w => w.error?.code === 'CONFLICT').length, 1)
  const pending = (await writer.call('workspace.reveal', sample)).result
  assert.equal(pending.pending, true)
  assert.equal(calls, 1)
  const ref = { id: pending.approvalId }
  assert.equal((await reader.call('approval.status', ref)).error.code, 'NOT_FOUND')
  await bus.call(bus.desktop(), 'approval.decide', { ...ref, approve: true })
  const { result } = await writer.call('approval.status', ref)
  assert.equal(result.status, 'completed')
  assert.equal(calls, 2)
  const received = async c => (await c.call('events.read', { after: 0 })).result.events.some(e => e.type === 'approval.finished')
  assert.ok(await received(writer))
  assert.ok(!await received(reader))
  const third = bus.issue('third', 'read')
  bus.revoke(third.id)
  const replay = await writer.call('settings.update', { ...change, _requestId: id })
  assert.equal(replay.result.revision, replies[0].result.revision)
  // Exercise all setting validators without changing login items, the real
  // tray or the network. Verify the effective values across a profile reload.
  const previous = await bus.call(bus.desktop(), 'settings.get')
  const changes = {}
  let shortcut = 65
  await assert.rejects(bus.call(bus.desktop(), 'settings.update', {
    revision: previous.revision, changes: { shortcutOutline: previous.values.shortcutWorkspace },
  }), { code: 'CONFLICT' })
  for (const [key, spec] of Object.entries(previous.schema)) {
    const currentValue = previous.values[key]
    if (key === 'defaultWorkspace') changes[key] = directory
    else if (key === 'shareHost') changes[key] = 'localhost'
    else if (key === 'ignorePatterns') changes[key] = 'vendor'
    else if (key.startsWith('shortcut')) changes[key] = 'Ctrl+Alt+Shift+' + String.fromCharCode(shortcut++)
    else if (key === 'closePreference') changes[key] = 'exit'
    else if (key === 'startOnLogin' && process.platform !== 'win32') continue
    else if (spec.options) changes[key] = spec.options.find(v => v !== currentValue)
    else if (spec.type === 'boolean') changes[key] = !currentValue
    else changes[key] = spec.min === currentValue ? spec.max : spec.min
  }
  const saved = await bus.call(bus.desktop(), 'settings.update', { revision: previous.revision, changes })
  assert.deepEqual(applied, { ...previous.values, ...changes })
  assert.deepEqual(new Profile(data).current, saved.values)
  const restored = await bus.call(bus.desktop(), 'settings.update', { revision: saved.revision, changes: previous.values })
  assert.deepEqual(restored.values, previous.values)
  console.log('配置校验与独立配置文件重读通过', Object.keys(changes).length, '项，系统配置回调由测试替身接收。')
  const current = (await writer.call('workspace.get')).result
  const {revision: latest} = (await writer.call('settings.get')).result
  await bus.call(bus.desktop(), 'server.share', { enabled: true, revision: latest })
  assert.equal(isLanSharingEnabled(), true)
  const switched = (await writer.call('workspace.set', { path: data, revision: current.revision })).result
  await bus.call(bus.desktop(), 'approval.decide', { id: switched.approvalId, approve: true })
  assert.equal(isLanSharingEnabled(), false)
  const receipt = await writer.call('approval.status', { id: switched.approvalId })
  assert.deepEqual(receipt.result.result, { switched: true, requiresAuthorization: true })
  assert.equal((await writer.call('events.read')).error.code, 'WORKSPACE_CHANGED')
  useStartupWorkspace(directory)
  bus.revoke(client.id)
  assert.equal((await writer.call('events.read')).error.code, 'UNAUTHORIZED')
  const config = join(data, 'config.json')
  await writeFile(config, '\uFEFF{"closePreference":"exit"}')
  assert.equal(new Profile(data).current.closePreference, 'exit')
  await writeFile(config, '{"bad":')
  const recovered = new Profile(data)
  recovered.restoreAccess(directory)
  assert.equal(recovered.current.agentEnabled, false)
  assert.equal(recovered.current.lanServerEnabled, false)
  const backup = (await readdir(data)).find(name => name.startsWith('config.json.backup-'))
  assert.equal(await readFile(join(data, backup), 'utf8'), '{"bad":')
  console.log('原生网关与 MCP 验证通过。权限分离、12 路配置写入去重、文档并发冲突、审批、事件隔离、工作区切换和撤销均符合预期。')
} finally {
  await Promise.all([writer?.close(), reader?.close()])
  server?.close()
  const remove = async (fn, target) => fn(target).catch(e => { if (e.code !== 'ENOENT') throw e })
  for (const name of await readdir(data)) await remove(unlink, join(data, name))
  await remove(unlink, join(directory, sample.path))
  await remove(unlink, outfile)
  await remove(rmdir, data)
  await rmdir(directory)
}
