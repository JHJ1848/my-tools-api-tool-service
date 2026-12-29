import fs, { promises as files } from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { Worker } from 'node:worker_threads'
import { clearAllCache, evictDocument } from './server'

const excluded = [
  'node_modules', '.git', '.svn', '.hg', '.idea', '.vscode', 'target', 'dist',
  'dist-electron', 'build', '.next', '.cache', 'out', 'bin', 'obj',
]
const reserved = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:lpt|com)[0-9¹²³]) *(?:\.|$)/i
const writes = new Map<string, Promise<unknown>>()

function failure(code: string, message: string, details?: Record<string, unknown>) {
  return Object.assign(new Error(message), { code, details })
}

function invalidPath(): never {
  throw failure('INVALID_PATH', '仅可访问工作区内的 Markdown 文件和普通目录')
}

function relativeName(root: string, filename: string) {
  return path.relative(root, filename).split(path.sep).join('/')
}

function validName(name: string) {
  return !!name && !/[<>:"|?*\\/]|\p{Cc}|[. ]$/u.test(name) && !reserved.test(name)
}

// 同时识别 Windows 与 POSIX 分隔符，禁止设备名、NTFS 数据流和路径别名。
// create 可用于尚未建立的目录，但所有已存在的父级都必须通过检查。
export function safePath(root: string, relative: string, kind: 'file' | 'directory' | 'create'): string {
  if (typeof root !== 'string' || !path.isAbsolute(root) || typeof relative !== 'string') invalidPath()
  const parts = relative === '' ? [] : relative.split(/[\\/]/)
  if (parts.some(part => !validName(part)) || (kind !== 'directory' && !/\.md$/i.test(relative))) invalidPath()
  let current = path.resolve(root)
  const base = fs.lstatSync(current, { throwIfNoEntry: false })
  if (!base?.isDirectory() || base.isSymbolicLink()) invalidPath()
  for (const [i, part] of parts.entries()) {
    current = path.join(current, part)
    const st = fs.lstatSync(current, { throwIfNoEntry: false })
    if (!st) {
      if (kind !== 'create') throw failure('NOT_FOUND', '工作区内未找到指定路径', { path: relative })
      return path.join(current, ...parts.slice(i + 1))
    }
    if (st.isSymbolicLink()) invalidPath()
    if (i < parts.length - 1 || kind === 'directory') {
      if (!st.isDirectory()) invalidPath()
    } else if (!st.isFile() || st.nlink > 1) {
      invalidPath()
    }
  }
  return current
}

function digest(data: Buffer) {
  return createHash('sha256').update(data).digest('hex')
}

function conflict(relative: string, revision: string | null) {
  return failure('CONFLICT', '文档已发生变化，请重新读取并合并修改后再保存', { path: relative, revision })
}

function unchanged(a: fs.BigIntStats, b: fs.BigIntStats) {
  return a.dev === b.dev && a.ino === b.ino && a.ctimeNs === b.ctimeNs &&
    a.mtimeNs === b.mtimeNs && a.size === b.size
}

// 打开后再次核对路径与句柄，防止在异步打开期间被换成链接或另一文件。
async function openChecked(root: string, relative: string) {
  const filename = safePath(root, relative, 'file')
  const handle = await files.open(filename, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0))
  try {
    const st = await handle.stat({ bigint: true })
    const current = fs.lstatSync(safePath(root, relative, 'file'), { bigint: true })
    if (!st.isFile() || !unchanged(st, current)) throw conflict(relative, null)
    return { handle, st }
  } catch (error) {
    await handle.close()
    throw error
  }
}

async function snapshot(root: string, relative: string) {
  const { handle, st } = await openChecked(root, relative)
  try {
    const bytes = await handle.readFile()
    if (!unchanged(st, await handle.stat({ bigint: true }))) throw conflict(relative, null)
    return { bytes, st, revision: digest(bytes) }
  } finally {
    await handle.close()
  }
}

export async function readDocument(root: string, relative: string) {
  const { bytes, st, revision } = await snapshot(root, relative)
  return {
    path: relative.replace(/\\/g, '/'), content: bytes.toString('utf8'), revision,
    size: bytes.byteLength, lastModified: Number(st.mtimeNs) / 1e6,
  }
}

async function existing(root: string, relative: string) {
  try {
    return await snapshot(root, relative)
  } catch (error) {
    if (['NOT_FOUND', 'ENOENT'].includes((error as NodeJS.ErrnoException).code ?? '')) return null
    throw error
  }
}

async function save(root: string, relative: string, content: string, revision: string) {
  const destination = safePath(root, relative, 'create')
  const previous = await existing(root, relative)
  if ((previous?.revision ?? 'new') !== revision) throw conflict(relative, previous?.revision ?? null)
  if (!previous) {
    let folder = root
    for (const name of relative.split('/').slice(0, -1)) {
      folder = path.join(folder, name)
      try {
        await files.mkdir(folder)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
      safePath(root, relativeName(root, folder), 'directory')
    }
  }

  // 暂存到同一目录，持久化后才发布完整文件。路径不存在时使用独占创建，
  // 避免将其他程序在准备阶段刚刚创建的文件替换掉。
  safePath(root, relative, 'create')
  const temp = path.join(path.dirname(destination), '.mdpreview-' + randomUUID() + '.tmp')
  const bytes = Buffer.from(content, 'utf8')
  const handle = await files.open(temp, 'wx', previous ? Number(previous.st.mode & 0o777n) : 0o600)
  let staged = true
  try {
    let stat: fs.Stats
    try {
      await handle.writeFile(bytes)
      await handle.sync()
      stat = await handle.stat()
    } finally {
      await handle.close()
    }
    safePath(root, relative, 'create')
    if (previous) {
      // 同步元数据核对紧接同卷原子替换，期间不让出事件循环。内容读写均为异步。
      const now = fs.lstatSync(destination, { bigint: true, throwIfNoEntry: false })
      if (!now || !unchanged(previous.st, now)) {
        throw conflict(relative, (await existing(root, relative))?.revision ?? null)
      }
      fs.renameSync(temp, destination)
      staged = false
      evictDocument(destination)
    } else {
      try {
        fs.linkSync(temp, destination)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        throw conflict(relative, (await existing(root, relative))?.revision ?? null)
      }
      // 新文件仅在此处短暂有两个硬链接。同一事件循环内移除暂存名，
      // 后续读者不会误判为来自工作区外的硬链接。
      fs.unlinkSync(temp)
      staged = false
      clearAllCache()
    }
    return { path: relative, content, revision: digest(bytes), size: stat.size, lastModified: stat.mtimeMs }
  } finally {
    if (staged) await files.unlink(temp).catch(() => undefined)
  }
}

export async function saveDocument(root: string, relative: string, content: string, revision: string) {
  if (typeof content !== 'string' || typeof revision !== 'string' ||
      (revision !== 'new' && !/^[0-9a-f]{64}$/.test(revision))) {
    throw failure('INVALID_ARGUMENT', '保存需要正文及读取时的 revision，新文档请指定 new')
  }
  const filename = safePath(root, relative, 'create')
  const key = process.platform === 'win32' ? filename.toLowerCase() : filename
  const pending = writes.get(key) ?? Promise.resolve()
  const job = pending.catch(() => undefined).then(() => save(root, relativeName(root, filename), content, revision))
  writes.set(key, job)
  try {
    return await job
  } finally {
    if (writes.get(key) === job) writes.delete(key)
  }
}

export async function listDocuments(root: string, scope = '', ignore: string[] = [], signal?: AbortSignal) {
  signal?.throwIfAborted()
  const start = safePath(root, scope, 'directory')
  const ignored = new Set([...excluded, ...ignore].map(name => name.trim().toLowerCase()).filter(Boolean))
  const skip = (name: string) => name.startsWith('.') || ignored.has(name.toLowerCase())
  if (scope.split(/[\\/]/).some(skip)) return []
  const result: string[] = []
  async function walk(directory: string, depth: number) {
    signal?.throwIfAborted()
    safePath(root, relativeName(root, directory), 'directory')
    const entries = await files.readdir(directory, { withFileTypes: true })
    for (const item of entries) {
      signal?.throwIfAborted()
      if (item.isSymbolicLink() || !validName(item.name)) continue
      const absolute = path.join(directory, item.name)
      if (item.isDirectory() && !skip(item.name) && depth > 1) {
        await walk(absolute, depth - 1)
      } else if (item.isFile() && /\.md$/i.test(item.name)) {
        result.push(relativeName(root, absolute))
      }
    }
  }
  await walk(start, 10)
  const order = new Intl.Collator(undefined, { sensitivity: 'base' })
  return result.sort(order.compare)
}

interface SearchOptions {
  caseSensitive?: boolean
  regex?: boolean
  scope?: string
  limit?: number
  ignore?: string[]
  signal?: AbortSignal
  progress?: (scanned: number, total: number) => void
}

// 正则仅作为数据传给专用线程。按批次限制执行时间，避免复杂模式阻塞 Electron。
const regexWorker = new URL('data:text/javascript;charset=utf-8,' + encodeURIComponent(String.raw`
  import { parentPort, workerData } from 'node:worker_threads'
  const regex = new RegExp(workerData.pattern, workerData.flags)
  parentPort.on('message', lines => {
    parentPort.postMessage(lines.map(line => regex.test(line)))
  })
`))

function checkPattern(worker: Worker, lines: string[], signal?: AbortSignal) {
  return new Promise<boolean[]>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      worker.off('message', onMessage)
      worker.off('error', onError)
    }
    const onMessage = (result: boolean[]) => { cleanup(); resolve(result) }
    const onError = (error: Error) => { cleanup(); reject(error) }
    const abort = () => onError(signal!.reason)
    const timer = setTimeout(() => onError(failure('REGEX_TIMEOUT', '正则匹配耗时过长，请简化表达式')), 1000)
    worker.once('message', onMessage)
    worker.once('error', onError)
    signal?.addEventListener('abort', abort, { once: true })
    worker.postMessage(lines)
  })
}

export async function searchDocuments(root: string, query: string, options: SearchOptions = {}) {
  const { limit = 200, signal, caseSensitive, regex, scope, ignore } = options
  signal?.throwIfAborted()
  if (typeof query !== 'string' || !query || !Number.isSafeInteger(limit) || limit < 1) {
    throw failure('INVALID_ARGUMENT', '请输入搜索词，结果数量应为正整数')
  }
  const flags = caseSensitive ? '' : 'i'
  if (regex) {
    try { new RegExp(query, flags) } catch { throw failure('INVALID_ARGUMENT', '正则表达式格式不正确') }
  }
  const needle = caseSensitive ? query : query.toLowerCase()
  const names = await listDocuments(root, scope, ignore, signal)
  options.progress?.(0, names.length)
  const matches: Array<{ path: string, line: number, text: string }> = []
  let worker: Worker | undefined
  async function searchFile(name: string) {
    signal?.throwIfAborted()
    const found: typeof matches = []
    let number = 0
    const remaining = limit - matches.length
    const scan = async (lines: string[]) => {
      signal?.throwIfAborted()
      let results: boolean[] | undefined
      if (regex) {
        worker ??= new Worker(regexWorker, { workerData: { pattern: query, flags } })
        results = await checkPattern(worker, lines, signal)
      }
      for (const [i, text] of lines.entries()) {
        number++
        const hit = results ? results[i] : (caseSensitive ? text : text.toLowerCase()).includes(needle)
        if (!hit) continue
        found.push({ path: name, line: number, text })
        if (found.length > remaining) return true
      }
      return false
    }
    const { handle, st } = await openChecked(root, name)
    try {
      if (st.size <= 64 * 1024) {
        const text = await handle.readFile({ encoding: 'utf8', signal })
        const lines = text.split(/\r?\n/)
        if (!lines[lines.length - 1]) lines.pop()
        if (lines.length) await scan(lines)
        return found
      }
      let tail = ''
      const stream = handle.createReadStream({ encoding: 'utf8', autoClose: false, signal })
      for await (const chunk of stream) {
        const lines = String(chunk).split('\n')
        lines[0] = tail + lines[0]
        tail = lines.pop()!
        if (lines.length && await scan(lines.map(line => line.endsWith('\r') ? line.slice(0, -1) : line))) return found
      }
      if (tail) await scan([tail])
      return found
    } finally {
      await handle.close()
    }
  }
  try {
    // 普通搜索并行读一小批文件，结果按目录顺序合并；正则查询复用一个独立线程。
    const width = regex ? 1 : 4
    for (let i = 0; i < names.length; i += width) {
      const batch = await Promise.all(names.slice(i, i + width).map(searchFile))
      options.progress?.(i + batch.length, names.length)
      for (const file of batch) {
        for (const match of file) {
          if (matches.length === limit) return { matches, truncated: true }
          matches.push(match)
        }
      }
    }
    return { matches, truncated: false }
  } finally {
    if (worker) await worker.terminate()
  }
}
