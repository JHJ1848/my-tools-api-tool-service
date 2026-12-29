// node scripts/check-documents.mjs — no Electron UI or real workspace required.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mdpreview-documents-'))
const root = path.join(directory, '工作区')
try {
  const outfile = path.join(directory, 'documents.mjs')
  await build({ entryPoints: ['electron/documents.ts'], outfile, bundle: true, platform: 'node', format: 'esm' })
  const { safePath, readDocument, saveDocument, listDocuments, searchDocuments } = await import(pathToFileURL(outfile).href)
  await fs.mkdir(root)
  const name = '资料/中文.MD'
  const file = path.join(root, name)
  const text = '# 标题\r\nTest\r\nTEST\r\nOther'
  const saved = await saveDocument(root, name, text, 'new')
  assert.equal(saved.revision, createHash('sha256').update(text).digest('hex'))
  assert.equal((await readDocument(root, name)).content, text)
  assert.equal((await readDocument(root, name.replace('/', '\\'))).path, name)
  for (const bad of ['../外部.md', '..\\外部.md', '/绝对.md', 'C:notes.md', 'C:\\foo.md', 'a.md:secret.md',
    'foo.txt', 'AUX.md', 'LPT1.md', 'x./y.md', 'x /y.md', 'dir//file.md', 'a\0b.md']) {
    assert.throws(() => safePath(root, bad, 'create'), { code: 'INVALID_PATH' })
  }
  await fs.mkdir(path.join(root, 'node_modules'))
  await fs.writeFile(path.join(root, 'node_modules', 'hidden.md'), 'Test')
  await fs.mkdir(path.join(root, 'ignored'))
  await fs.writeFile(path.join(root, 'ignored', 'ignored.md'), 'Test')
  const outside = path.join(directory, 'outside')
  await fs.mkdir(outside)
  await fs.writeFile(path.join(outside, 'secret.md'), 'Test')
  await fs.symlink(outside, path.join(root, 'junction'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(readDocument(root, 'junction/secret.md'), { code: 'INVALID_PATH' })
  await assert.rejects(saveDocument(root, 'junction/new.md', 'unexpected', 'new'), { code: 'INVALID_PATH' })
  assert.deepEqual(await fs.readdir(outside), ['secret.md'])
  assert.deepEqual(await listDocuments(root, '', ['', 'ignored']), [name])
  assert.deepEqual(await listDocuments(root, '资料'), [name])
  const scope = '资料'
  const hits = await searchDocuments(root, 'test', { scope })
  assert.deepEqual(hits.matches.map(m => m.line), [2, 3])
  assert.deepEqual((await searchDocuments(root, 'Test', { scope, caseSensitive: true })).matches.map(m => m.line), [2])
  assert.equal((await searchDocuments(root, 'test', { scope, limit: 1 })).truncated, true)
  assert.deepEqual((await searchDocuments(root, '^te.t$', { scope, regex: true })).matches, hits.matches)
  await assert.rejects(searchDocuments(root, '[', { regex: true }), { code: 'INVALID_ARGUMENT' })
  await assert.rejects(searchDocuments(root, 'x', { signal: AbortSignal.abort() }), { name: 'AbortError' })
  const longLine = '文'.repeat(25700) + 'search-target'
  await fs.writeFile(path.join(root, 'ignored', 'long.md'), longLine + '\r\n' + 'b'.repeat(1024) + 'x')
  const splitHit = await searchDocuments(root, 'search-target', { scope: 'ignored' })
  assert.equal(splitHit.matches[0].text, longLine)
  const cancel = new AbortController()
  const delayed = searchDocuments(root, '^(b+)+$', { scope: 'ignored', regex: true, signal: cancel.signal })
  const timer = setTimeout(() => cancel.abort(), 80)
  await assert.rejects(delayed, { name: 'AbortError' })
  clearTimeout(timer)

  const writes = await Promise.allSettled(['A', 'B'].map(content => saveDocument(root, name, content, saved.revision)))
  assert.equal(writes.filter(w => w.status === 'fulfilled').length, 1)
  const current = await readDocument(root, name)
  const loser = writes.find(w => w.status === 'rejected').reason
  assert.equal(loser.code, 'CONFLICT')
  assert.deepEqual(loser.details, { revision: current.revision, path: name })
  // 在暂存落盘与提交之间模拟外部编辑器改写同一文件，不依赖调度时机。
  const open = fs.open
  try {
    fs.open = async (...args) => {
      const handle = await open(...args)
      if (args[1] === 'wx') {
        const sync = handle.sync.bind(handle)
        handle.sync = async () => {
          await sync()
          await fs.writeFile(file, 'C')
        }
      }
      return handle
    }
    await assert.rejects(saveDocument(root, name, '覆盖', current.revision), { code: 'CONFLICT' })
    assert.equal(await fs.readFile(file, 'utf8'), 'C')
  } finally {
    fs.open = open
  }
  await fs.writeFile(file, '外部编辑器')
  await assert.rejects(saveDocument(root, name, 'overwrite', current.revision), { code: 'CONFLICT' })
  await assert.rejects(saveDocument(root, name, 'overwrite', 'new'), { code: 'CONFLICT' })
  assert.equal(await fs.readFile(file, 'utf8'), '外部编辑器')
  await fs.unlink(file)
  await assert.rejects(saveDocument(root, name, 'overwrite', current.revision), { code: 'CONFLICT' })
  assert.deepEqual(await fs.readdir(path.dirname(file)), [])
  console.log('PASS · 文档读写、工作区边界、搜索/取消、版本冲突、外部编辑与删除')
} finally {
  await fs.rm(directory, { recursive: true, force: true })
}
