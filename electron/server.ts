import { escapeHtml, renderTocHtml, type ApiSectionItem, parseMarkdown } from './markdown'
export * from './markdown'
import { Worker } from 'node:worker_threads'
import http from 'http'
import { safePath, listDocuments, readDocument } from './documents'
import { atomicText, fail } from './profile'
import type { NativeBus } from './native'
import { agentRequest } from './gateway'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { once } from 'events'
import type { AddressInfo } from 'net'
import { createConnection } from 'node:net'
import { fileURLToPath } from 'url'

const _currentFilename = typeof import.meta !== 'undefined' && import.meta.url ? fileURLToPath(import.meta.url) : (typeof __filename !== 'undefined' ? __filename : '')
const _currentDirname = _currentFilename ? path.dirname(_currentFilename) : process.cwd()

export interface WorkspaceConfig {
  configuredPath: string
  effectivePath: string
  exists: boolean
  fallbackToDesktop: boolean
  supportsDirectoryPicker: boolean
  revision?: string
}

export interface SidebarData {
  sidebar: string
  scope: string
  files: string[]
  directories: string[]
  workspaceConfig: WorkspaceConfig
  cacheHit: boolean
}

export interface DocumentData {
  title: string
  content: string
  toc: string
  apiSections: ApiSectionItem[]
  apiSectionsVersion?: number
  path?: string
  cacheHit: boolean
  fileLastModified: number
  fileSize: number
  revision?: string
  headings?: ReturnType<typeof parseMarkdown>['headings']
  engine?: 'worker' | 'inline'
}

export interface ServerStatus {
  running: boolean
  lanSharing?: boolean
  port: number
  lanIp: string
  lanUrl: string
  workspace: WorkspaceConfig
  timestamp: string
  uptime: number
}

// ---------------- Constants & SVGs ----------------

const WORKSPACE_CONFIG_KEY = 'markdown.workspace.path'
const DEFAULT_BASE_PATH = path.normalize(path.join(os.homedir(), 'Desktop'))
const DEFAULT_SERVER_PORT = 9527
const SERVER_PORT_ATTEMPTS = 10

const FOLDER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" fill="none"></path></svg>`
const FILE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"></path><polyline points="13 2 13 9 20 9"></polyline></svg>`

// ---------------- Network Helpers ----------------

let lanAddress: { value: string; expires: number } | undefined
export function getLanIpAddress(): string {
  if (!lanAddress || Date.now() >= lanAddress.expires) {
    lanAddress = { value: resolveLanIp(), expires: Date.now() + 5000 }
  }
  return lanAddress.value
}
function resolveLanIp(): string {
  const interfaces = os.networkInterfaces()
  const candidates: string[] = []

  for (const name of Object.keys(interfaces)) {
    const list = interfaces[name]
    if (!list) continue
    for (const net of list) {
      const isV4 = net.family === 'IPv4' || (net as any).family === 4
      if (isV4 && !net.internal) {
        // Prioritize common private subnets
        if (net.address.startsWith('192.168.') || net.address.startsWith('10.') || net.address.startsWith('172.')) {
          return net.address
        }
        candidates.push(net.address)
      }
    }
  }

  if (candidates.length > 0) {
    return candidates[0]
  }

  return '127.0.0.1'
}

// ---------------- Workspace Config ----------------

function getWorkspaceConfigFile(): string {
  return path.join(os.homedir(), '.tool-service', 'markdown-preview.properties')
}

function getDesktopPath(): string {
  return path.normalize(path.join(os.homedir(), 'Desktop'))
}

function unescapeJavaPropertiesValue(val: string): string {
  // Parse each escape exactly once. In particular, \\test is a path, not a tab.
  const escaped: Record<string, string> = { t: '\t', n: '\n', r: '\r', f: '\f' }
  return val.replace(/\\(?:u([0-9a-fA-F]{4})|([\\:= tnrf]))/g, (_, hex, char) =>
    hex ? String.fromCharCode(parseInt(hex, 16)) : escaped[char] || char)
}

function escapeJavaPropertiesValue(val: string): string {
  if (!val) return ''
  return val.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/=/g, '\\=')
}

function loadWorkspaceProperties(): Record<string, string> {
  const properties: Record<string, string> = {}
  const configFile = getWorkspaceConfigFile()
  if (!fs.existsSync(configFile)) {
    return properties
  }
  try {
    const content = fs.readFileSync(configFile, 'utf-8')
    const lines = content.split(/\r?\n/)
    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) continue
      const eqIdx = trimmed.indexOf('=')
      if (eqIdx !== -1) {
        const key = trimmed.slice(0, eqIdx).trim()
        const rawValue = trimmed.slice(eqIdx + 1).trim()
        properties[key] = unescapeJavaPropertiesValue(rawValue)
      }
    }
  } catch (err) {
    console.warn('读取工作目录配置失败:', configFile, err)
  }
  return properties
}

export function saveWorkspacePath(workspacePath: string): void {
  const configFile = getWorkspaceConfigFile()
  const dir = path.dirname(configFile)
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true })
  }
  const properties = loadWorkspaceProperties()
  properties[WORKSPACE_CONFIG_KEY] = workspacePath
  const lines = [
    '# Markdown preview workspace config',
    `# Updated at ${new Date().toISOString()}`,
  ]
  for (const [k, v] of Object.entries(properties)) {
    lines.push(`${k}=${escapeJavaPropertiesValue(v)}`)
  }
  atomicText(configFile, lines.join('\n'))
  startupWorkspace = undefined
}

let startupWorkspace: string | undefined
export function useStartupWorkspace(value: string) { startupWorkspace = value || DEFAULT_BASE_PATH }
function readConfiguredWorkspacePath(): string {
  if (startupWorkspace) return startupWorkspace
  const file = fs.statSync(getWorkspaceConfigFile(), { throwIfNoEntry: false })
  const stamp = file ? [file.ino, file.size, file.mtimeMs, file.ctimeMs].join('/') : ''
  if (!cachedWorkspace || cachedWorkspace.stamp !== stamp) {
    const configured = loadWorkspaceProperties()[WORKSPACE_CONFIG_KEY]?.trim()
    cachedWorkspace = { stamp, dir: configured || DEFAULT_BASE_PATH }
  }
  return cachedWorkspace.dir
}
let cachedWorkspace: { stamp: string; dir: string } | undefined

function normalizeAbsoluteDirectory(rawPath: string | null | undefined): string | null {
  if (!rawPath || !rawPath.trim()) {
    return null
  }
  try {
    const candidate = path.normalize(path.resolve(rawPath.trim()))
    if (fs.statSync(candidate, { throwIfNoEntry: false })?.isDirectory()) {
      return candidate
    }
  } catch (err) {
    console.warn('解析工作目录失败:', rawPath)
  }
  return null
}

export function getWorkspaceConfig(): WorkspaceConfig {
  const configuredPath = readConfiguredWorkspacePath()
  let effectivePath = normalizeAbsoluteDirectory(configuredPath)
  let fallbackToDesktop = false
  if (!effectivePath) {
    effectivePath = getDesktopPath()
    fallbackToDesktop = true
  }
  return {
    configuredPath,
    effectivePath,
    exists: !fallbackToDesktop,
    fallbackToDesktop,
    supportsDirectoryPicker: true,
    revision: savedOptions.revision?.(effectivePath),
  }
}

export function getEffectiveWorkspaceBase(): string {
  const config = getWorkspaceConfig()
  return path.normalize(path.resolve(config.effectivePath))
}

export function normalizeRelativePath(value: string | null | undefined): string {
  if (!value || typeof value !== 'string') {
    return ''
  }
  let normalized = value.replace(/\\/g, '/').replace(/\/+/g, '/').trim()
  while (normalized.startsWith('/')) {
    normalized = normalized.slice(1)
  }
  while (normalized.endsWith('/')) {
    normalized = normalized.slice(0, -1)
  }
  if (normalized.includes('..')) {
    return ''
  }
  return normalized
}

export function resolveScopePath(scope: string): string | null {
  try { return safePath(getEffectiveWorkspaceBase(), scope, 'directory') } catch { return null }
}

export function resolveMarkdownPath(relativePath: string): string | null {
  try { return safePath(getEffectiveWorkspaceBase(), relativePath, 'file') } catch { return null }
}

// ---------------- In-Memory Caching ----------------

interface CachedDocument {
  stamp: string
  data: DocumentData
}

interface CachedSidebar {
  files: string[]
  directories: string[]
  timestamp: number
}

const documentCache = new Map<string, CachedDocument>()
const sidebarCache = new Map<string, CachedSidebar>()
const SIDEBAR_CACHE_TTL = 30000 // 30 seconds

export function clearAllCache(): void {
  documentCache.clear()
  sidebarCache.clear()
}

export function evictDocument(filePath: string): void {
  documentCache.delete(filePath)
}

// ---------------- File Scanning ----------------

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.svn',
  '.hg',
  '.idea',
  '.vscode',
  'target',
  'dist',
  'dist-electron',
  'build',
  '.next',
  '.cache',
  'out',
  'bin',
  'obj',
])

function listMdFilesRecursive(base: string, current: string, files: string[], maxDepth: number): void {
  if (maxDepth <= 0) return
  if (!fs.existsSync(current)) return
  const stat = fs.statSync(current)
  if (!stat.isDirectory()) return

  try {
    const entries = fs.readdirSync(current, { withFileTypes: true })
    for (const entry of entries) {
      const entryName = entry.name
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entryName) && !entryName.startsWith('.') && !savedOptions.ignore?.().includes(entryName)) {
          const subPath = path.join(current, entryName)
          listMdFilesRecursive(base, subPath, files, maxDepth - 1)
        }
      } else if (entry.isFile() && entryName.toLowerCase().endsWith('.md')) {
        const fullPath = path.join(current, entryName)
        const rel = path.relative(base, fullPath).replace(/\\/g, '/')
        files.push(rel)
      }
    }
  } catch (err) {
    console.warn('扫描目录失败:', current, err)
  }
}

export function scanMdFiles(scope: string): string[] {
  const base = resolveScopePath(scope)
  if (!base || !fs.existsSync(base) || !fs.statSync(base).isDirectory()) {
    return []
  }
  const files: string[] = []
  listMdFilesRecursive(base, base, files, 10)
  files.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
  return files
}

export function computeDirectoriesFromFiles(files: string[]): string[] {
  const dirs = new Set<string>()
  dirs.add('')
  for (const file of files) {
    const lastSlash = file.lastIndexOf('/')
    if (lastSlash <= 0) continue
    let current = file.substring(0, lastSlash)
    while (current) {
      dirs.add(current)
      const slashIndex = current.lastIndexOf('/')
      current = slashIndex > -1 ? current.substring(0, slashIndex) : ''
    }
  }
  const sorted = Array.from(dirs)
  sorted.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
  sorted.splice(sorted.indexOf(''), 1)
  sorted.unshift('')
  return sorted
}

// ---------------- Sidebar & Document Builders ----------------

/**
 * 递归构建左侧树 HTML 结构（目录优先展示，同类型按名称排序）
 */
function buildTreeHtmlRecursive(node: Record<string, any>, pathStr: string, currentPath: string): string {
  const keys = Object.keys(node)
  // 优先展示目录（值为对象），后展示文件（值为字符串）；各自内部按字母升序排序
  keys.sort((a, b) => {
    const isDirA = typeof node[a] === 'object' && node[a] !== null
    const isDirB = typeof node[b] === 'object' && node[b] !== null
    if (isDirA !== isDirB) {
      return isDirA ? -1 : 1
    }
    return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
  })
  let sb = ''

  for (const key of keys) {
    const value = node[key]
    const currentFilePath = pathStr ? `${pathStr}/${key}` : key

    if (typeof value === 'object' && value !== null) {
      sb += `<div class="tree-folder" data-path="${escapeHtml(currentFilePath)}">`
      sb += `<span class="tree-toggle">▶</span><span class="tree-icon folder-icon">${FOLDER_SVG}</span>`
      sb += `${escapeHtml(key)}</div><div class="tree-children" data-path="${escapeHtml(currentFilePath)}">`
      sb += buildTreeHtmlRecursive(value, currentFilePath, currentPath)
      sb += `</div>`
    } else {
      const filePath = String(value)
      const normalizedFilePath = filePath.replace(/\\/g, '/')
      const normalizedCurrentPath = (currentPath || '').replace(/\\/g, '/')
      const activeClass = normalizedFilePath.toLowerCase() === normalizedCurrentPath.toLowerCase() ? ' active' : ''
      const encodedPath = encodeURIComponent(filePath).replace(/%2F/g, '/')

      sb += `<div class="tree-file-row${activeClass}" data-path="${escapeHtml(filePath)}" data-name="${escapeHtml(key)}">`
      sb += `<a href="/md-view?path=${encodedPath}" class="tree-file${activeClass}" data-path="${escapeHtml(filePath)}" data-name="${escapeHtml(key)}">`
      sb += `<span class="tree-icon file-icon">${FILE_SVG}</span><span class="tree-file-name">${escapeHtml(key)}</span></a>`
      sb += `<div class="tree-file-actions">`
      sb += `<button type="button" class="tree-file-action tree-copy-name" data-path="${escapeHtml(filePath)}" data-name="${escapeHtml(key)}" title="复制文件名到剪贴板" aria-label="复制文件名到剪贴板"><svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5" y="2.5" width="8.5" height="10.5" rx="1.8"></rect><path d="M3.5 11.5H3A1.5 1.5 0 0 1 1.5 10V4A1.5 1.5 0 0 1 3 2.5h5"></path></svg></button>`
      sb += `<button type="button" class="tree-file-action tree-copy-url" data-path="${escapeHtml(filePath)}" data-name="${escapeHtml(key)}" title="复制文件链接到剪贴板" aria-label="复制文件链接到剪贴板"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6.2 9.8 9.8 6.2"></path><path d="M6 12.5H4.3A2.8 2.8 0 0 1 1.5 9.7 2.8 2.8 0 0 1 4.3 6.9H6"></path><path d="M10 9.1h1.7a2.8 2.8 0 0 0 2.8-2.8 2.8 2.8 0 0 0-2.8-2.8H10"></path></svg></button>`
      sb += `</div></div>`
    }
  }

  return sb
}

export function buildTreeHtml(files: string[], currentPath: string, currentScope: string): string {
  const tree: Record<string, any> = Object.create(null)

  for (const file of files) {
    const parts = file.split('/')
    let current = tree
    for (let i = 0; i < parts.length; i++) {
      if (i === parts.length - 1) {
        current[parts[i]] = file
      } else {
        if (!current[parts[i]] || typeof current[parts[i]] !== 'object') {
          current[parts[i]] = Object.create(null)
        }
        current = current[parts[i]]
      }
    }
  }

  const lanIp = getLanIpAddress()
  const lanPort = currentPort

  let sb = ''
  sb += `<div class="sidebar-header"><div class="directory-switcher" id="directory-switcher" data-scope="${escapeHtml(currentScope)}"></div>`
  sb += `<div class="sidebar-header-row">`
  sb += `<span class="sidebar-title"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right:6px; vertical-align:-2px;"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1-2.5-2.5Z"/><path d="M6 6h10"/><path d="M6 10h10"/></svg>Markdown 文件列表</span>`
  sb += `<div class="sidebar-lan-badge" id="sidebar-lan-badge" title="局域网内网地址: http://${escapeHtml(lanIp)}:${lanPort}/md-view&#10;点击直接复制完整内网访问链接" data-ui="copyLanShareUrl">`
  sb += `<svg class="lan-badge-svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="flex-shrink:0;"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>`
  sb += `<span class="lan-label">IP:</span>`
  sb += `<span class="lan-address" id="sidebar-lan-address">${escapeHtml(lanIp)}:${lanPort}</span>`
  sb += `</div>`
  sb += `</div></div>`
  sb += `<div class="search-box"><input type="text" class="search-input" id="search-input" placeholder="搜索..."><button class="locate-btn" id="locate-btn" title="定位到当前文件"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="22" y1="12" x2="18" y2="12"/><line x1="6" y1="12" x2="2" y2="12"/><line x1="12" y1="6" x2="12" y2="2"/><line x1="12" y1="22" x2="12" y2="18"/></svg></button></div>`
  sb += `<div class="file-list">`
  sb += buildTreeHtmlRecursive(tree, '', currentPath)
  sb += `</div>`
  return sb
}

export async function sidebarFor(scope: string, current: string) {
  const workspace = getWorkspaceConfig()
  const key = workspace.effectivePath + ':' + scope
  const previous = sidebarCache.get(key)
  if (previous && Date.now() - previous.timestamp < SIDEBAR_CACHE_TTL) return buildSidebarData(scope, current)
  const files = fs.existsSync(workspace.effectivePath)
    ? await listDocuments(workspace.effectivePath, scope, savedOptions.ignore?.()) : []
  if (getWorkspaceConfig().revision !== workspace.revision) throw new Error('工作区已切换，请刷新')
  sidebarCache.set(key, { files, directories: computeDirectoriesFromFiles(files), timestamp: Date.now() })
  return { ...buildSidebarData(scope, current), cacheHit: false }
}

export function buildSidebarData(normalizedScope: string, currentPath: string): SidebarData {
  const workspaceKey = getEffectiveWorkspaceBase()
  const cacheKey = `${workspaceKey}:${normalizedScope}`
  const now = Date.now()

  let files: string[]
  let directories: string[]
  let cacheHit = false

  const cached = sidebarCache.get(cacheKey)
  if (cached && now - cached.timestamp < SIDEBAR_CACHE_TTL) {
    files = cached.files
    directories = cached.directories
    cacheHit = true
  } else {
    files = scanMdFiles(normalizedScope)
    directories = computeDirectoriesFromFiles(scanMdFiles(''))
    sidebarCache.set(cacheKey, { files, directories, timestamp: now })
  }

  const sidebarHtml = buildTreeHtml(files, currentPath, normalizedScope)
  return {
    sidebar: sidebarHtml,
    scope: normalizedScope,
    files,
    directories,
    workspaceConfig: getWorkspaceConfig(),
    cacheHit,
  }
}

// Parsing a large document must not stall IPC, configuration or window events.
// The worker is created only on demand and imports no desktop or network modules.
let parser: Worker | undefined
let parseId = 0
type Parsed = ReturnType<typeof parseMarkdown>
const pendingParses = new Map<number, { resolve: (value: Parsed) => void; reject: (err: Error) => void }>()
const engineFile = path.join(_currentDirname.replace(/([/\\])app\.asar([/\\])/, '$1app.asar.unpacked$2'), 'markdown-worker.cjs')

function parseLarge(text: string) {
  if (pendingParses.size >= 12) fail('BUSY', '正在解析其他文档，请稍后重试')
  if (!parser) {
    const worker = new Worker(engineFile)
    parser = worker
    worker.on('message', ({ id, data, error }) => {
      const job = pendingParses.get(id)
      pendingParses.delete(id)
      if (error) job?.reject(new Error(error))
      else job?.resolve(data)
    })
    const lost = () => {
      if (worker !== parser) return
      parser = undefined
      for (const job of pendingParses.values()) job.reject(new Error('解析进程已退出，请重试'))
      pendingParses.clear()
    }
    worker.on('error', lost)
    worker.on('exit', lost)
    worker.unref()
  }
  const id = ++parseId
  return new Promise<Parsed>((resolve, reject) => {
    pendingParses.set(id, { resolve, reject })
    parser!.postMessage({ id, text })
  })
}

const building = new Map<string, Promise<DocumentData>>()
function fileStamp(file: string) {
  const st = fs.statSync(file, { bigint: true })
  return [st.ino, st.size, st.ctimeNs, st.mtimeNs].join(':')
}

export async function buildDocumentData(decodedPath: string): Promise<DocumentData> {
  if (!decodedPath) return {
    title: 'Markdown 预览', content: '', toc: renderTocHtml([]), apiSections: [],
    path: '', cacheHit: false, fileLastModified: 0, fileSize: 0,
  }
  const root = getEffectiveWorkspaceBase()
  const file = safePath(root, decodedPath, 'file')
  const stamp = fileStamp(file)
  const cached = documentCache.get(file)
  if (cached?.stamp === stamp) return { ...cached.data, cacheHit: true }
  const key = file + ':' + stamp
  const inFlight = building.get(key)
  if (inFlight) return inFlight
  const task = readDocument(root, decodedPath).then(async doc => {
    const big = doc.size > 64 * 1024 && fs.existsSync(engineFile)
    const parsed = big ? await parseLarge(doc.content) : parseMarkdown(doc.content)
    if (getEffectiveWorkspaceBase() !== root || stamp !== fileStamp(file)) {
      fail('CONFLICT', '工作区或文档已改变，请重新读取')
    }
    const data: DocumentData = {
      ...parsed, title: escapeHtml(decodedPath), path: doc.path, revision: doc.revision,
      fileLastModified: doc.lastModified, fileSize: doc.size, apiSectionsVersion: 1,
      engine: big ? 'worker' : 'inline', cacheHit: false,
    }
    if (doc.size < 2 * 1024 * 1024) {
      if (documentCache.size >= 64) documentCache.delete(documentCache.keys().next().value!)
      documentCache.set(file, { data, stamp })
    }
    return data
  }).finally(() => building.delete(key))
  building.set(key, task)
  return task
}

// ---------------- Resource File Resolver ----------------

function findResourceFile(relativePath: string): string | null {
  const resourcesPath = (process as any).resourcesPath || ''
  const candidates = [
    path.join(_currentDirname, '..', relativePath),
    path.join(_currentDirname, relativePath),
    path.join(process.cwd(), relativePath),
    path.join(_currentDirname, '../../', relativePath),
    path.join(resourcesPath, relativePath),
    path.join(resourcesPath, 'app', relativePath),
  ]
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate
    }
  }
  return null
}

function loadTemplateHtml(): string {
  const filePath =
    findResourceFile('resources/templates/md-preview.html') ||
    findResourceFile('templates/md-preview.html')
  if (filePath && fs.existsSync(filePath)) {
    return fs.readFileSync(filePath, 'utf-8')
  }
  return '<!DOCTYPE html><html><body><h1>Template Error: md-preview.html not found</h1></body></html>'
}

const asset = /^(?:base|workbench|preferences)\.css$|^(?:reader|md-search|native|chrome|preferences|view-actions)\.js$|^preferences\.json$/
const assetCache = new Map<string, Buffer>()
function serveStatic(name: string, res: http.ServerResponse) {
  const bundled = name === 'highlight.js' || name === 'highlight.css'
  if (!asset.test(name) && !bundled && name !== 'icon.png') return false
  const type: Record<string, string> = { '.png': 'image/png', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json' }
  let content = assetCache.get(name)
  if (!content) {
    const file = bundled ? path.join(_currentDirname, name)
      : findResourceFile(name === 'icon.png' ? 'resources/icon.png' : 'resources/static/' + name)
    if (!file || !fs.existsSync(file)) return false
    content = fs.readFileSync(file)
    if (name === 'icon.png') {
      // The Windows icon already contains a lossless 64px PNG. Reuse it instead
      // of transferring the megabyte-size source image to every browser.
      const icoPath = findResourceFile('resources/icon.ico')
      if (icoPath) {
        const ico = fs.readFileSync(icoPath)
        for (let p = 6; p < 6 + ico.readUInt16LE(4) * 16; p += 16) {
          if (ico[p] !== 64) continue
          const offset = ico.readUInt32LE(p + 12)
          if (ico.readUInt32BE(offset) === 0x89504e47) content = ico.subarray(offset, offset + ico.readUInt32LE(p + 8))
          break
        }
      }
    }
    assetCache.set(name, content)
  }
  res.writeHead(200, { 'Content-Type': type[path.extname(name)], 'Cache-Control': 'no-cache' })
  res.end(content)
  return true
}

// ---------------- HTTP Server Implementation ----------------

export interface ServerOptions {
  port?: number
  bus?: NativeBus
  revision?: (effectivePath: string) => string
  ignore?: () => string[]
}

let runningServer: http.Server | null = null
let startingServer: Promise<http.Server> | null = null
let currentPort = 0
export const serverPort = () => currentPort
let serverStartTime = 0
let savedOptions: ServerOptions = {}
let sharedWorkspace: string | undefined

/**
 * 检查远程请求地址是否为本地环回 (127.0.0.1 / localhost / ::1)
 */
export function isLocalIp(remoteAddress: string | undefined): boolean {
  return remoteAddress === '127.0.0.1' || remoteAddress === '::1' || remoteAddress === '::ffff:127.0.0.1'
}

/**
 * 检查内网共享服务是否允许外部局域网访问
 */
export function isLanSharingEnabled(): boolean {
  if (!sharedWorkspace) return false
  const current = getWorkspaceConfig()
  if (current.fallbackToDesktop || current.effectivePath !== sharedWorkspace) sharedWorkspace = undefined
  return !!sharedWorkspace
}

/**
 * 设置内网局域网共享开关
 */
export function setLanSharing(enabled: boolean): void {
  const current = getWorkspaceConfig()
  sharedWorkspace = enabled && current.exists ? current.effectivePath : undefined
}

/**
 * 检查底层 HTTP 服务是否正在运行
 */
export function isHttpServerRunning(): boolean {
  return Boolean(runningServer && runningServer.listening)
}

/**
 * 获取内网 HTTP 服务运行状态详情
 */
export function getServerStatus(): ServerStatus {
  const serverRunning = isHttpServerRunning()
  const lanSharing = isLanSharingEnabled()
  const running = serverRunning && lanSharing
  const port = currentPort
  const lanIp = getLanIpAddress()
  return {
    running,
    lanSharing,
    port,
    lanIp,
    lanUrl: port ? `http://${lanIp}:${port}/md-view` : '',
    workspace: getWorkspaceConfig(),
    timestamp: new Date().toISOString(),
    uptime: serverRunning && serverStartTime > 0 ? Math.floor((Date.now() - serverStartTime) / 1000) : 0,
  }
}

/**
 * 配置服务启动参数（如选择目录的回调等）
 */
export function setServerOptions(options: ServerOptions): void {
  savedOptions = { ...savedOptions, ...options }
}

// Windows may allow a wildcard bind even if another process owns the
// more specific loopback route that BrowserWindow will actually visit.
function occupiedOnLoopback(port: number) {
  return new Promise<boolean>(resolve => {
    const probe = createConnection({ host: '127.0.0.1', port })
    const done = (occupied: boolean) => { probe.destroy(); resolve(occupied) }
    probe.once('connect', () => done(true))
    probe.once('error', () => done(false))
    probe.setTimeout(40, () => done(false))
  })
}

async function listenOnAvailablePort(server: http.Server, preferredPort: number): Promise<void> {
  const lastPort = Math.min(preferredPort + SERVER_PORT_ATTEMPTS - 1, 65535)
  for (let port = preferredPort; ; port = port < lastPort ? port + 1 : 0) {
    try {
      if (port && await occupiedOnLoopback(port)) continue
      server.listen(port, '0.0.0.0')
      await once(server, 'listening')
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      // Windows can report EACCES for a port reserved by another process.
      if (port === 0 || (code !== 'EADDRINUSE' && code !== 'EACCES')) throw error
    }
  }
}

/**
 * 优先使用配置端口，依次尝试相邻端口，最后由系统分配端口。
 */
export function startHttpServer(options: ServerOptions = {}): Promise<http.Server> {
  setServerOptions(options)
  if (runningServer && runningServer.listening) {
    return Promise.resolve(runningServer)
  }
  if (startingServer) return startingServer

  const preferredPort = savedOptions.port ?? DEFAULT_SERVER_PORT

  const start = async () => {
    const server = http.createServer(async (req, res) => {
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.setHeader('Referrer-Policy', 'no-referrer')
      res.setHeader('X-Frame-Options', 'DENY')
      res.setHeader('Cache-Control', 'no-store')
      const local = isLocalIp(req.socket.remoteAddress)
      const host = req.headers.host || ''
      if ((local && !['localhost:' + currentPort, '127.0.0.1:' + currentPort, '[::1]:' + currentPort].includes(host))
          || (req.headers.origin && req.headers.origin !== 'http://' + host)
          || !req.url?.startsWith('/') || req.url.startsWith('//')) {
        res.writeHead(403).end()
        return
      }
      const parsedUrl = new URL('http://127.0.0.1' + req.url)
      const pathname = parsedUrl.pathname || '/'
      const query: Record<string, string> = {}
      parsedUrl.searchParams.forEach((val, key) => {
        query[key] = val
      })

      const sendJson = (statusCode: number, data: any) => {
        res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify(data))
      }

      const sendHtml = (statusCode: number, htmlContent: string) => {
        res.writeHead(statusCode, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(htmlContent)
      }

      const sendText = (statusCode: number, textContent: string) => {
        res.writeHead(statusCode, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end(textContent)
      }

      try {
        const isLocal = local
        if (pathname.startsWith('/api/native/') || pathname === '/api/md/save-content') {
          if (!local || !savedOptions.bus) return sendJson(403, { success: false, message: '仅限本机授权客户端' })
          await agentRequest(savedOptions.bus, req, res, parsedUrl)
          return
        }
        // A browser (including loopback) is a reader, never a desktop administrator.
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          return sendJson(403, { success: false, message: '请使用桌面端或已授权的原生接口' })
        }
        const publicWorkspace = (workspace: WorkspaceConfig): WorkspaceConfig => local ? workspace : {
          ...workspace, effectivePath: '', configuredPath: '', supportsDirectoryPicker: false, revision: undefined,
        }
        // 局域网访问控制：若关闭了内网共享且请求来自外部非本机 IP
        if (!isLocal && !isLanSharingEnabled()) {
          if (pathname === '/api/health') {
            sendJson(200, {
              status: 'ok',
              running: false,
              lanSharing: false,
              message: '内网共享服务已由主机管理员暂停',
              port: currentPort,
              timestamp: new Date().toISOString(),
            })
            return
          }

          if (pathname.startsWith('/api/')) {
            sendJson(403, {
              success: false,
              error: 'Forbidden',
              message: '内网共享服务已由主机管理员暂停。如需访问，请联系主机管理员开启共享。',
              lanSharing: false,
            })
            return
          }

          sendHtml(403, `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>内网共享已暂停 - MDPreviewTool</title>
<style>
  * { box-sizing: border-box; }
  body { background: #121316; color: #d4d4d4; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 20px; }
  .card { background: #1e1e24; border: 1px solid #33343d; border-radius: 12px; padding: 40px 36px; text-align: center; max-width: 480px; width: 100%; box-shadow: 0 12px 36px rgba(0, 0, 0, 0.4); }
  .icon { font-size: 48px; margin-bottom: 16px; }
  h2 { color: #f59e0b; margin: 0 0 12px 0; font-size: 20px; }
  p { line-height: 1.6; color: #9ca3af; font-size: 14px; margin: 0 0 20px 0; }
  .tip { font-size: 12px; color: #6b7280; border-top: 1px solid #2d2e37; padding-top: 16px; }
</style>
</head>
<body>
  <div class="card">
    <div class="icon">
      <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="#f59e0b" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-bottom:16px;"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>
    </div>
    <h2>内网共享已暂停</h2>
    <p>当前主机管理员已关闭 Markdown 服务的局域网共享访问权限。<br>如需查看文档，请联系主机管理员在工作台顶部重新开启「内网服务」。</p>
    <div class="tip">主机本机 (127.0.0.1) 仍可正常访问与管理</div>
  </div>
</body>
</html>`)
          return
        }

        // 1. Root / Page Routes
        if (pathname === '/' || pathname === '/md-view') {
          const html = loadTemplateHtml()
          res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https: http:; connect-src 'self' https: http:; object-src 'none'; frame-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
          sendHtml(200, html)
          return
        }

        if (pathname.startsWith('/static/') || pathname === '/md-search.js') {
          if (!serveStatic(pathname === '/md-search.js' ? 'md-search.js' : pathname.slice(8), res)) sendText(404, 'Not found')
          return
        }

        if (pathname === '/api/md/workspace-config') {
          sendJson(200, publicWorkspace(getWorkspaceConfig()))
          return
        }

        // 5. Sidebar Data API
        if (pathname === '/api/md/sidebar-data') {
          const scope = normalizeRelativePath(query.scope as string)
          const currentPath = normalizeRelativePath(query.currentPath as string)
          const data = await sidebarFor(scope, currentPath)
          data.workspaceConfig = publicWorkspace(data.workspaceConfig)
          sendJson(200, data)
          return
        }

        // 6. Document Data API
        if (pathname === '/api/md/document-data') {
          const rawPath = query.path as string
          const decodedPath = normalizeRelativePath(rawPath)
          if (!decodedPath) {
            sendJson(400, { message: 'path 不能为空' })
            return
          }
          const fullPath = resolveMarkdownPath(decodedPath)
          if (!fullPath || !fs.existsSync(fullPath)) {
            sendJson(404, { message: 'Markdown 文件不存在' })
            return
          }
          const data = await buildDocumentData(decodedPath)
          sendJson(200, data)
          return
        }

        // 7. Preview Aggregation API
        if (pathname === '/api/md/preview-data') {
          const decodedPath = normalizeRelativePath(query.path as string)
          const scope = normalizeRelativePath(query.scope as string)
          if (decodedPath) {
            const fullPath = resolveMarkdownPath(decodedPath)
            if (!fullPath || !fs.existsSync(fullPath)) {
              sendJson(404, { message: 'Markdown 文件不存在' })
              return
            }
          }
          const sidebarData = await sidebarFor(scope, decodedPath)
          sidebarData.workspaceConfig = publicWorkspace(sidebarData.workspaceConfig)
          const documentData = await buildDocumentData(decodedPath)
          sendJson(200, {
            ...sidebarData,
            ...documentData,
            apiSectionsVersion: 1,
          })
          return
        }

        // 8. Raw Content API
        if (pathname === '/md-content') {
          const decodedPath = normalizeRelativePath(query.path as string)
          const fullPath = resolveMarkdownPath(decodedPath)
          if (!fullPath || !fs.existsSync(fullPath)) {
            sendText(404, 'Markdown 文件不存在')
            return
          }
          const doc = await readDocument(getEffectiveWorkspaceBase(), decodedPath)
          res.setHeader('ETag', '"' + doc.revision + '"')
          sendText(200, doc.content)
          return
        }

        // 9. File Download API
        if (pathname === '/md-download') {
          const decodedPath = normalizeRelativePath(query.path as string)
          const fullPath = resolveMarkdownPath(decodedPath)
          if (!fullPath || !fs.existsSync(fullPath)) {
            sendText(404, 'Markdown 文件不存在')
            return
          }
          const filename = path.basename(fullPath)
          const encodedFilename = encodeURIComponent(filename).replace(/%20/g, '+')
          const fileStream = fs.createReadStream(fullPath)
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Disposition': `attachment; filename*=UTF-8''${encodedFilename}`,
          })
          fileStream.pipe(res)
          return
        }

        // 10. File List API
        if (pathname === '/md-list') {
          const scope = normalizeRelativePath(query.scope as string)
          const files = await listDocuments(getEffectiveWorkspaceBase(), scope, savedOptions.ignore?.())
          sendJson(200, files)
          return
        }

        // 11. Directories List API
        if (pathname === '/api/md/directories') {
          const files = await listDocuments(getEffectiveWorkspaceBase(), '', savedOptions.ignore?.())
          const dirs = computeDirectoriesFromFiles(files)
          sendJson(200, dirs)
          return
        }

        // 13. Health Check & LAN IP Reporting API
        if (pathname === '/api/health') {
          const { lanIp, port, lanUrl, workspace, timestamp } = getServerStatus()
          sendJson(200, {
            status: 'ok',
            running: isLanSharingEnabled(),
            lanSharing: isLanSharingEnabled(),
            serverRunning: isHttpServerRunning(),
            lanIp,
            port,
            lanUrl,
            workspace: publicWorkspace(workspace),
            timestamp,
            uptime: serverStartTime > 0 ? (Date.now() - serverStartTime) / 1000 : process.uptime(),
          })
          return
        }

        // 14. Server Status API (GET /api/server/status)
        if (pathname === '/api/server/status') {
          const status = getServerStatus()
          sendJson(200, { ...status, workspace: publicWorkspace(status.workspace) })
          return
        }

        // 16. Static Workspace Image Asset Serving (e.g. ./images/foo.png)
        const baseDir = getEffectiveWorkspaceBase()
        const candidateAssetPath = path.resolve(baseDir, decodeURIComponent(pathname.slice(1)))
        const relativePath = path.relative(baseDir, candidateAssetPath)
        const isContained = !relativePath.startsWith('..') && !path.isAbsolute(relativePath)

        if (isContained && fs.existsSync(candidateAssetPath) && fs.statSync(candidateAssetPath).isFile()) {
          const parent = path.dirname(relativePath)
          safePath(baseDir, parent === '.' ? '' : parent, 'directory')
          const st = fs.lstatSync(candidateAssetPath)
          if (st.isSymbolicLink() || st.nlink > 1) return sendText(403, 'Forbidden')
          const ext = path.extname(candidateAssetPath).toLowerCase()
          const mimeTypes: Record<string, string> = {
            '.png': 'image/png',
            '.jpg': 'image/jpeg',
            '.jpeg': 'image/jpeg',
            '.gif': 'image/gif',
            '.svg': 'image/svg+xml',
            '.webp': 'image/webp',
            '.bmp': 'image/bmp',
            '.ico': 'image/x-icon',
          }
          const contentType = mimeTypes[ext]
          if (!contentType) return sendText(404, 'Not found')
          res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox")
          res.writeHead(200, { 'Content-Type': contentType })
          fs.createReadStream(candidateAssetPath).pipe(res)
          return
        }

        // 17. 404 Fallback
        sendJson(404, { error: 'Not Found', pathname })
      } catch (err: any) {
        console.error('Server error on', pathname, err)
        sendJson(500, { error: 'Internal Server Error', message: '请求失败，请刷新后重试' })
      }
    })

    await listenOnAvailablePort(server, preferredPort)
    currentPort = (server.address() as AddressInfo).port
    serverStartTime = Date.now()
    runningServer = server
    server.on('error', (err) => console.error('[HTTP Server] Error:', err))
    console.log('[HTTP Server] Markdown Preview service is running at:')
    console.log(`  > Local:   http://127.0.0.1:${currentPort}/md-view`)
    console.log(`  > Network: http://${getLanIpAddress()}:${currentPort}/md-view`)
    return server
  }

  startingServer = start().finally(() => {
    startingServer = null
  })
  return startingServer
}

/**
 * 停止内网 HTTP 共享服务并释放端口
 */
export function stopHttpServer(): Promise<boolean> {
  return new Promise((resolve) => {
    if (!runningServer) {
      resolve(true)
      return
    }
    const s = runningServer
    runningServer = null
    currentPort = 0
    serverStartTime = 0

    try {
      if (typeof (s as any).closeAllConnections === 'function') {
        (s as any).closeAllConnections()
      }
    } catch (e) {
      console.warn('[HTTP Server] closeAllConnections error:', e)
    }

    s.close((err) => {
      if (err) {
        console.warn('[HTTP Server] Error closing server:', err)
      } else {
        console.log('[HTTP Server] Stopped successfully.')
      }
      resolve(true)
    })
  })
}
