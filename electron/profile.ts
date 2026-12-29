import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { isIP } from 'node:net'
import { createHash, randomUUID } from 'node:crypto'
import rawSchema from '../resources/static/preferences.json'

export type Values = Record<string, string | boolean | number>
export interface Field {
  type: string; label: string; group: string; default: Values[string]; options?: Values[string][]
  min?: number; max?: number; step?: number; restart?: boolean; sensitive?: boolean
}
export const schema: Record<string, Field> = rawSchema
export const defaults = Object.fromEntries(Object.entries(schema).map(([key, field]) => [key, field.default])) as Values
export const dataDir = path.join(os.homedir(), '.tool-service')
export const digest = (text: string) => createHash('sha256').update(text).digest('hex')
export function fail(code: string, message: string, details?: unknown): never {
  throw Object.assign(new Error(message), { code, details })
}

export function atomicText(file: string, text: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = file + '.' + randomUUID() + '.tmp'
  try {
    fs.writeFileSync(tmp, text, { flag: 'wx', mode: 0o600 })
    fs.renameSync(tmp, file)
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}

export const recovery = new Set<string>()
export function readJson<T>(file: string, fallback: T, valid?: (value: T) => boolean): T {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
    if (!value || typeof value !== 'object' || Array.isArray(value) !== Array.isArray(fallback) ||
        (valid && !valid(value))) throw new Error('Invalid settings data')
    return value
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return fallback
    recovery.add(path.basename(file))
    // Retain the original bytes for manual recovery. Never overwrite corrupt credentials.
    try { fs.copyFileSync(file, file + '.backup-' + Date.now(), fs.constants.COPYFILE_EXCL) }
    catch { return fail('CONFIG_ERROR', '配置读取失败且无法备份，请检查目录权限') }
    return fallback
  }
}

export function validateSettings(changes: Values, previous: Values, portable = false) {
  const values = { ...previous }
  for (const [key, value] of Object.entries(changes)) {
    if (!Object.prototype.hasOwnProperty.call(schema, key)) fail('INVALID_INPUT', '未知设置项', { key })
    const field = schema[key]
    if (portable && field.sensitive) fail('FORBIDDEN', '导入文件不能更改敏感配置', { key })
    const valid = field.type === 'integer' ? Number.isInteger(value) : typeof value === field.type
    if (!valid || (field.options && !field.options.includes(value))
      || (typeof value === 'number' && (!Number.isFinite(value) || value < (field.min ?? -Infinity) || value > (field.max ?? Infinity)))
      || (typeof value === 'string' && (value.length > 2048 || /[\r\n]/.test(value)))) {
      fail('INVALID_INPUT', field.label + '的值无效', { key })
    }
    if (typeof value === 'number' && field.step) {
      const steps = (value - (field.min || 0)) / field.step
      if (Math.abs(steps - Math.round(steps)) > 1e-6) fail('INVALID_INPUT', '设置值不符合步长', { key })
    }
    values[key] = value
  }
  if (changes.defaultWorkspace && !validDirectory(String(changes.defaultWorkspace))) {
    fail('INVALID_INPUT', '默认工作目录不存在')
  }
  const host = String(values.shareHost)
  if (host && !isIP(host.replace(/^\[|\]$/g, '')) && (host.length > 253 ||
    !host.split('.').every(part => /^[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?$/i.test(part)))) {
    fail('INVALID_INPUT', '请输入有效的主机名或 IP 地址')
  }
  if (!values.trayEnabled && values.closePreference === 'minimize-to-tray') {
    fail('INVALID_INPUT', '关闭到托盘前请开启托盘图标')
  }
  const shortcuts = new Set()
  for (const key of Object.keys(values).filter(key => key.startsWith('shortcut'))) {
    const keyCombo = String(values[key])
    if (!/^Ctrl\+(Alt\+)?(Shift\+)?[A-Z]$/.test(keyCombo) || /^Ctrl\+[CVXAZY]$/.test(keyCombo)) {
      fail('INVALID_INPUT', '快捷键无效或已被系统保留', { key })
    }
    if (shortcuts.has(keyCombo)) fail('CONFLICT', '快捷键与其他操作重复', { key, keyCombo })
    shortcuts.add(keyCombo)
  }
  return values
}

export function validDirectory(dir: string) {
  return path.isAbsolute(dir) && !/[\r\n]/.test(dir) && fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()
}

interface Config {
  preferences?: Values
  preferencesRevision?: string
  recent?: string[]
  closePreference?: string
  lanServerEnabled?: boolean
  sharedWorkspace?: string
}

export class Profile {
  private config: Config
  private persisted: string
  readonly file: string
  private values: Values

  constructor(userData: string) {
    this.file = path.join(userData, 'config.json')
    this.persisted = this.snapshot()
    this.config = readJson<Config>(fs.existsSync(this.file) ? this.file : path.join(dataDir, 'config.json'), {}, config => {
      if (config.recent && (!Array.isArray(config.recent) || config.recent.some(p => typeof p !== 'string'))) return false
      if (config.preferences) {
        if (typeof config.preferences !== 'object' || Array.isArray(config.preferences)) return false
        // A removable disk may be disconnected. Its configured path remains valid data.
        const { defaultWorkspace, ...other } = config.preferences
        if (defaultWorkspace !== undefined && typeof defaultWorkspace !== 'string') return false
        validateSettings(other, defaults)
      }
      return true
    })
    const legacy: Values = {}
    if (this.config.closePreference && schema.closePreference.options?.includes(this.config.closePreference)) {
      legacy.closePreference = this.config.closePreference
    }
    if (typeof this.config.lanServerEnabled === 'boolean') legacy.lanServerEnabled = this.config.lanServerEnabled
    this.values = { ...defaults, ...legacy, ...this.config.preferences }
  }
  private snapshot() {
    return fs.existsSync(this.file) ? fs.readFileSync(this.file, 'utf8') : ''
  }
  get current() { return this.values }
  get revision() { return this.config.preferencesRevision || digest(JSON.stringify(this.values)) }
  get recent() { return this.config.recent ?? [] }
  get legacy() { return !this.config.preferences }
  restoreAccess(workspace: string) {
    if (recovery.size) this.values.agentEnabled = false
    if (recovery.size || this.config.sharedWorkspace !== workspace) this.values.lanServerEnabled = false
  }
  get ignored() { return String(this.values.ignorePatterns).split(/[,，]/).map(n => n.trim()).filter(Boolean) }

  private persist(next: Config) {
    if (this.snapshot() !== this.persisted) fail('CONFLICT', '磁盘上的配置已被其他程序修改，请重启后重试')
    const content = JSON.stringify(next, null, 2)
    atomicText(this.file, content)
    this.config = next
    this.persisted = content
  }
  setRecent(recent: string[]) { this.persist({ ...this.config, recent }) }
  save(changes: Values, revision: string, portable = false, workspace?: string) {
    if (revision !== this.revision) {
      fail('CONFLICT', '设置已更新，请对照最新值再保存', {
        revision: this.revision,
        current: Object.fromEntries(Object.keys(changes).filter(k => Object.prototype.hasOwnProperty.call(schema, k) && !schema[k].sensitive)
          .map(k => [k, this.values[k]])),
      })
    }
    const next = validateSettings(changes, this.values, portable)
    this.persist({
      ...this.config, preferences: next, preferencesRevision: randomUUID(),
      closePreference: String(next.closePreference), lanServerEnabled: Boolean(next.lanServerEnabled),
      sharedWorkspace: next.lanServerEnabled ? (workspace ?? this.config.sharedWorkspace) : undefined,
    })
    this.values = next
  }
}
