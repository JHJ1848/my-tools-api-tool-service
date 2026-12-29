export interface ApiParamItem {
  name: string
  type: string
  required: string
  description: string
}

export interface ApiSectionItem {
  sectionType: 'requestParams' | 'requestBody'
  headingText: string
  headingId: string
  interfaceTitle: string
  interfaceHeadingText: string
  interfaceHeadingId: string
  path: string
  method: string
  pathParams: ApiParamItem[]
  params: ApiParamItem[]
  bodyExample: string
  sourceLine?: number
}

export interface TocItem {
  level: number
  text: string
  id: string
}

const CHANGE_MARKER_REGEX = /^(.*?)(\s+\/change)\s*$/
const HEADING_REGEX = /^\s*(#{1,6})\s+(.+?)\s*$/
const API_NAME_REGEX = /^\s*-\s*(?:\*\*)?(?:接口名称|接口定义|名称)(?:\*\*)?\s*[:：]\s*`?(.+?)`?\s*$/
const API_PATH_REGEX = /^\s*-\s*(?:\*\*)?(?:接口路径|接口地址|请求路径|URL|Url|url)(?:\*\*)?\s*[:：]\s*`?(.+?)`?\s*$/
const API_METHOD_REGEX = /^\s*-\s*(?:\*\*)?(?:请求方式|请求方法|方法|Method|method)(?:\*\*)?\s*[:：]\s*`?([A-Za-z]+)`?\s*$/
const PATH_PARAM_PLACEHOLDER_REGEX = /\{([^{}]+)\}/g
const CODE_FENCE_REGEX = /^\s*```\s*(.*?)\s*$/

// ---------------- Markdown Parsing & Utilities ----------------

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function processBackslashEscapes(text: string): string {
  return text
    .replace(/\\\\/g, '&#92;')
    .replace(/\\`/g, '&#96;')
    .replace(/\\\*/g, '&#42;')
    .replace(/\\_/g, '&#95;')
    .replace(/\\\{/g, '&#123;')
    .replace(/\\\}/g, '&#125;')
    .replace(/\\\[/g, '&#91;')
    .replace(/\\\]/g, '&#93;')
    .replace(/\\\(/g, '&#40;')
    .replace(/\\\)/g, '&#41;')
    .replace(/\\#/g, '&#35;')
    .replace(/\\\+/g, '&#43;')
    .replace(/\\-/g, '&#45;')
    .replace(/\\\./g, '&#46;')
    .replace(/\\!/g, '&#33;')
    .replace(/\\\|/g, '&#124;')
}

function processInline(text: string): string {
  if (!text) return ''

  // 1. 优先保护行内代码块 `...`，防止代码/URL 内部的下划线和特殊符号被误解析
  const codeSpans: string[] = []
  let res = text.replace(/`([^`]+)`/g, (_, code) => {
    const idx = codeSpans.length
    codeSpans.push(`<code>${escapeHtml(code)}</code>`)
    return `\x00CODE_${idx}\x00`
  })

  // 2. 保护 Markdown 链接 [text](url) 与图片 ![alt](url)，防止 URL 内部的下划线被转义
  const linkSpans: string[] = []
  res = res.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_, alt, url) => {
    const idx = linkSpans.length
    linkSpans.push(`<img src="${escapeHtml(url)}" alt="${escapeHtml(alt)}">`)
    return `\x00LINK_${idx}\x00`
  })
  res = res.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, url) => {
    const idx = linkSpans.length
    linkSpans.push(`<a href="${escapeHtml(url)}">${processInline(label)}</a>`)
    return `\x00LINK_${idx}\x00`
  })

  // 3. 自动保护所有 URL 与接口路径（含 / 或 http:// 等），彻底杜绝 URL 内部下划线误转斜体
  const urlSpans: string[] = []
  res = res.replace(/(?:https?:\/\/[^\s<]+|\/[a-zA-Z0-9_./-]+)/g, (url) => {
    const idx = urlSpans.length
    urlSpans.push(url)
    return `\x00URL_${idx}\x00`
  })

  // 4. 自动保护蛇形命名标识符（如 delete_by_name, is_deleted, user_id 等变量/字段名）
  const identSpans: string[] = []
  res = res.replace(/\b[a-zA-Z0-9]+(?:_[a-zA-Z0-9]+)+\b/g, (ident) => {
    const idx = identSpans.length
    identSpans.push(ident)
    return `\x00IDENT_${idx}\x00`
  })

  // 5. 处理反斜杠转义
  res = processBackslashEscapes(res)

  // 6. 粗体：**text** 以及严格独立的 __text__
  res = res.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>')
  res = res.replace(/(?:^|\s)__([^_]+?)__(?=\s|$)/g, (match, p1) => {
    const leadSpace = match.startsWith(' ') ? ' ' : ''
    return `${leadSpace}<strong>${p1}</strong>`
  })

  // 7. 斜体：*text* 以及严格独立的 _text_（前后必须有空格或起止，不能是路径或单词的一部分）
  res = res.replace(/\*([^*\n]+?)\*/g, '<em>$1</em>')
  res = res.replace(/(?:^|\s)_([^_]+?)_(?=\s|$)/g, (match, p1) => {
    const leadSpace = match.startsWith(' ') ? ' ' : ''
    return `${leadSpace}<em>${p1}</em>`
  })

  // 8. 将转义的下划线 &#95; 还原为字面量 _
  res = res.replace(/&#95;/g, '_')

  // 9. 还原用 NUL 字符标记的内部占位符。
  /* eslint-disable no-control-regex */
  res = res.replace(/\x00IDENT_(\d+)\x00/g, (_, idx) => identSpans[parseInt(idx, 10)] || '')
  res = res.replace(/\x00URL_(\d+)\x00/g, (_, idx) => urlSpans[parseInt(idx, 10)] || '')
  res = res.replace(/\x00LINK_(\d+)\x00/g, (_, idx) => linkSpans[parseInt(idx, 10)] || '')
  res = res.replace(/\x00CODE_(\d+)\x00/g, (_, idx) => codeSpans[parseInt(idx, 10)] || '')
  /* eslint-enable no-control-regex */

  return res
}

function isChangeMarked(line: string): boolean {
  return Boolean(line && CHANGE_MARKER_REGEX.test(line))
}

function stripChangeMarker(line: string): string {
  if (!line) return ''
  const m = CHANGE_MARKER_REGEX.exec(line)
  return m ? m[1] : line
}

function changeClass(changed: boolean): string {
  return changed ? ' class="md-change-line"' : ''
}

function generateAnchorId(headingText: string): string {
  return headingText
    .toLowerCase()
    .replace(/[^\u4e00-\u9fa5a-z0-9\s-]/g, '')
    .replace(/[\s-]+/g, '-')
    .trim()
}

function generateUniqueAnchorId(headingText: string, anchorCounts: Map<string, number>): string {
  const base = generateAnchorId(headingText)
  const count = (anchorCounts.get(base) || 0) + 1
  anchorCounts.set(base, count)
  return count === 1 ? base : `${base}-${count}`
}

function handleFrontMatter(md: string): string {
  if (md.startsWith('---')) {
    const endIndex = md.indexOf('---', 3)
    if (endIndex > 0) {
      return (
        `<div class="front-matter"><pre><code>` +
        escapeHtml(md.substring(3, endIndex).trim()) +
        `</code></pre></div>\n` +
        md.substring(endIndex + 3)
      )
    }
  }
  return md
}

function normalizeLooseListSyntax(md: string): string {
  const lines = md.split(/\r?\n/)
  const result: string[] = []
  let inCodeFence = false
  let inFrontMatter = false

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i]
    const trimmed = rawLine.trim()

    if (/^```\s*.*$/.test(trimmed)) {
      inCodeFence = !inCodeFence
      result.push(rawLine)
      continue
    }

    if (trimmed.startsWith('<div class="front-matter">')) {
      inFrontMatter = true
    }

    let line = rawLine
    if (!inCodeFence && !inFrontMatter) {
      line = line
        .replace(/^(\s*[-*+])(?![-*+\s])(\S.*)$/, '$1 $2')
        .replace(/^(\s*\d+\.)(?!\s)(\S.*)$/, '$1 $2')
    }

    result.push(line)

    if (trimmed.endsWith('</div>')) {
      inFrontMatter = false
    }
  }

  return result.join('\n')
}

interface ListContext {
  indent: number
  ordered: boolean
  itemOpen: boolean
}

function isHorizontalRule(line: string): boolean {
  const trimmed = line ? line.trim() : ''
  if (!trimmed) return false
  return /^(?:-{3,}|\*{3,}|_{3,}|(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/.test(trimmed)
}

function isTableRow(line: string): boolean {
  const trimmed = line.trim()
  return (
    trimmed.startsWith('|') &&
    trimmed.endsWith('|') &&
    (trimmed.substring(1, trimmed.length - 1).includes('|') || trimmed.trim().length > 2)
  )
}

function isTableAlignmentLine(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed.startsWith('|')) return false
  const parts = trimmed.split('|')
  for (const part of parts) {
    const p = part.trim()
    if (p && !/^[:-]+$/.test(p)) return false
  }
  return true
}

function renderTable(rows: string[][], align: string[] | null, changedRows: boolean[]): string {
  if (rows.length === 0) return ''
  let sb = '<table>\n'
  if (rows.length > 0) {
    const isHeadChanged = changedRows.length > 0 && changedRows[0]
    sb += `<thead>\n<tr${isHeadChanged ? ' class="md-change-line"' : ''}>`
    const header = rows[0]
    for (let i = 0; i < header.length; i++) {
      const cellAlign = align && i < align.length ? align[i] : 'left'
      sb += `<th align="${cellAlign}">${processInline(header[i])}</th>`
    }
    sb += '</tr>\n</thead>\n'
  }
  if (rows.length > 1) {
    sb += '<tbody>\n'
    for (let i = 1; i < rows.length; i++) {
      const isRowChanged = i < changedRows.length && changedRows[i]
      sb += `<tr${isRowChanged ? ' class="md-change-line"' : ''}>`
      for (let j = 0; j < rows[i].length; j++) {
        const cellAlign = align && j < align.length ? align[j] : 'left'
        sb += `<td align="${cellAlign}">${processInline(rows[i][j])}</td>`
      }
      sb += '</tr>\n'
    }
    sb += '</tbody>\n'
  }
  sb += '</table>\n'
  return sb
}

function processBlockquote(content: string): string {
  if (!content || !content.trim()) return ''
  const lines = content.split('\n').filter((l) => l.trim())
  if (lines.length === 0) return ''

  // Check for GitHub Alerts: > [!NOTE], > [!TIP], > [!IMPORTANT], > [!WARNING], > [!CAUTION]
  const firstLine = lines[0].trim()
  const alertMatch = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/i.exec(firstLine)
  if (alertMatch) {
    const type = alertMatch[1].toLowerCase()
    const titleMap: Record<string, { title: string; icon: string }> = {
      note: {
        title: 'Note',
        icon: '<svg class="octicon" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8Zm8-6.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM6.5 7.75A.75.75 0 0 1 7.25 7h1a.75.75 0 0 1 .75.75v2.75h.25a.75.75 0 0 1 0 1.5h-2a.75.75 0 0 1 0-1.5h.25v-2h-.25a.75.75 0 0 1-.75-.75ZM8 6a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z"></path></svg>',
      },
      tip: {
        title: 'Tip',
        icon: '<svg class="octicon" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M8 1.5c-2.363 0-4 1.69-4 3.75 0 .984.424 1.625.984 2.304l.214.253c.223.264.47.556.673.848.284.411.537.896.621 1.49a.75.75 0 0 1-1.484.211c-.04-.282-.163-.547-.37-.847a8.456 8.456 0 0 0-.542-.68c-.09-.1-.18-.2-.26-.297C3.12 7.75 2.5 6.781 2.5 5.25 2.5 2.31 4.97 0 8 0s5.5 2.31 5.5 5.25c0 1.531-.62 2.5-1.336 3.282-.08.097-.17.197-.26.297-.162.18-.344.38-.542.68-.207.3-.33.565-.37.847a.75.75 0 0 1-1.485-.212c.084-.593.337-1.078.621-1.489.203-.292.45-.584.673-.848.075-.088.147-.173.213-.253.561-.679.985-1.32.985-2.304 0-2.06-1.637-3.75-4-3.75ZM5.75 12h4.5a.75.75 0 0 1 0 1.5h-4.5a.75.75 0 0 1 0-1.5Zm1 3h2.5a.75.75 0 0 1 0 1.5h-2.5a.75.75 0 0 1 0-1.5Z"></path></svg>',
      },
      important: {
        title: 'Important',
        icon: '<svg class="octicon" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M0 1.75C0 .784.784 0 1.75 0h12.5C15.216 0 16 .784 16 1.75v9.5A1.75 1.75 0 0 1 14.25 13H8.06l-2.573 2.573A1.458 1.458 0 0 1 3 14.543V13H1.75A1.75 1.75 0 0 1 0 11.25Zm1.75-.25a.25.25 0 0 0-.25.25v9.5c0 .138.112.25.25.25h2a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h6.5a.25.25 0 0 0 .25-.25v-9.5a.25.25 0 0 0-.25-.25Zm7 2.25v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 9a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z"></path></svg>',
      },
      warning: {
        title: 'Warning',
        icon: '<svg class="octicon" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M6.457 1.047c.659-1.234 2.427-1.234 3.086 0l6.082 11.378A1.75 1.75 0 0 1 14.082 15H1.918a1.75 1.75 0 0 1-1.543-2.575Zm1.763.707a.25.25 0 0 0-.44 0L1.698 13.132a.25.25 0 0 0 .22.368h12.164a.25.25 0 0 0 .22-.368Zm.53 3.996v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 11a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z"></path></svg>',
      },
      caution: {
        title: 'Caution',
        icon: '<svg class="octicon" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M4.47.22A.749.749 0 0 1 5 0h6c.199 0 .389.079.53.22l4.25 4.25c.141.14.22.331.22.53v6a.749.749 0 0 1-.22.53l-4.25 4.25A.749.749 0 0 1 11 16H5a.749.749 0 0 1-.53-.22L.22 11.53A.749.749 0 0 1 0 11V5c0-.199.079-.389.22-.53Zm.84 1.28L1.5 5.31v5.38l3.81 3.81h5.38l3.81-3.81V5.31L10.69 1.5ZM8 4a.75.75 0 0 1 .75.75v3.5a.75.75 0 0 1-1.5 0v-3.5A.75.75 0 0 1 8 4Zm0 8a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z"></path></svg>',
      },
    }
    const alertInfo = titleMap[type] || {
      title: type.toUpperCase(),
      icon: '<svg class="octicon" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8Zm8-6.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM6.5 7.75A.75.75 0 0 1 7.25 7h1a.75.75 0 0 1 .75.75v2.75h.25a.75.75 0 0 1 0 1.5h-2a.75.75 0 0 1 0-1.5h.25v-2h-.25a.75.75 0 0 1-.75-.75ZM8 6a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z"></path></svg>',
    }
    let bodyHtml = ''
    for (let i = 1; i < lines.length; i++) {
      bodyHtml += `<p>${processInline(lines[i])}</p>\n`
    }
    return (
      `<div class="md-alert md-alert-${type}">` +
      `<div class="md-alert-title"><span class="md-alert-icon">${alertInfo.icon}</span> ${alertInfo.title}</div>` +
      bodyHtml +
      `</div>\n`
    )
  }

  let result = '<blockquote>\n'
  for (const line of lines) {
    result += `<p>${processInline(line)}</p>\n`
  }
  result += '</blockquote>\n'
  return result
}

function getIndentWidth(text: string): number {
  let indent = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i)
    if (ch === ' ') indent++
    else if (ch === '\t') indent += 4
    else break
  }
  return indent
}

export function convertMarkdownToHtml(rawMd: string): string {
  const md = normalizeLooseListSyntax(handleFrontMatter(rawMd))
  let html = ''
  const lines = md.split(/\r?\n/)
  let inCodeBlock = false
  let inBlockquote = false
  let pendingListBreak = false
  let blockquoteContent = ''
  const listStack: ListContext[] = []
  const tableBuffer: string[][] = []
  const tableChanged: boolean[] = []
  let tableAlign: string[] | null = null
  let inTable = false

  const codeBlockPattern = /^\s*```\s*(.*?)\s*$/
  const unorderedListPattern = /^(\s*)([-*+])(?:\s+(.*)|((?![-*+])\S.*))$/
  const orderedListPattern = /^(\s*)(\d+)\.\s+(.*)$/
  const taskListPattern = /^(\s*)([-*+])\s*\[([ xX])\]\s+(.*)$/
  const headingPattern = /^\s*(#{1,6})\s+(.+?)\s*$/
  const blockquotePattern = /^>\s*(.*)$/

  const anchorCounts = new Map<string, number>()

  const openList = (indent: number, ordered: boolean) => {
    html += ordered ? '<ol>\n' : '<ul>\n'
    listStack.push({ indent, ordered, itemOpen: false })
  }

  const closeTopList = () => {
    if (listStack.length === 0) return
    const ctx = listStack.pop()!
    if (ctx.itemOpen) {
      html += '</li>\n'
    }
    html += ctx.ordered ? '</ol>\n' : '</ul>\n'
  }

  const closeAllLists = () => {
    while (listStack.length > 0) {
      closeTopList()
    }
  }

  const closeOpenListItem = () => {
    const current = listStack[listStack.length - 1]
    if (current && current.itemOpen) {
      html += '</li>\n'
      current.itemOpen = false
    }
  }

  const ensureListContext = (indent: number, ordered: boolean) => {
    while (listStack.length > 0 && indent < listStack[listStack.length - 1].indent) {
      closeTopList()
    }
    if (listStack.length > 0 && indent === listStack[listStack.length - 1].indent) {
      if (listStack[listStack.length - 1].ordered !== ordered) {
        closeTopList()
      } else {
        closeOpenListItem()
      }
    }
    if (listStack.length === 0 || indent > listStack[listStack.length - 1].indent) {
      openList(indent, ordered)
    }
  }

  const appendListItem = (content: string, changed: boolean, taskItem: boolean, checked: boolean) => {
    html += '<li'
    if (taskItem) {
      html += ` class="task-list-item${changed ? ' md-change-line' : ''}">`
      html += `<input type="checkbox" ${checked ? 'checked ' : ''}disabled>`
    } else if (changed) {
      html += ' class="md-change-line">'
    } else {
      html += '>'
    }
    html += content
    const current = listStack[listStack.length - 1]
    if (current) {
      current.itemOpen = true
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i]
    const changed = isChangeMarked(rawLine)
    const line = stripChangeMarker(rawLine)

    if (line.startsWith('<table>')) {
      html += line + '\n'
      continue
    }

    const codeBlockMatch = codeBlockPattern.exec(line)
    if (codeBlockMatch) {
      closeOpenListItem()
      if (inTable) {
        html += renderTable(tableBuffer, tableAlign, tableChanged)
        tableBuffer.length = 0
        tableChanged.length = 0
        inTable = false
      }
      if (!inCodeBlock) {
        closeAllLists()
        if (inBlockquote) {
          html += processBlockquote(blockquoteContent)
          blockquoteContent = ''
          inBlockquote = false
        }
        const lang = escapeHtml((codeBlockMatch[1] || '').trim())
        html += `<pre${changeClass(changed)}><code class="language-${lang}">`
        inCodeBlock = true
      } else {
        html += '</code></pre>\n'
        inCodeBlock = false
      }
      continue
    }

    if (inCodeBlock) {
      html += escapeHtml(line) + '\n'
      continue
    }

    const isTableAlignRow = isTableAlignmentLine(line)
    if (isTableRow(line) && !isTableAlignRow) {
      closeOpenListItem()
      closeAllLists()
      if (!inTable) {
        inTable = true
        tableAlign = null
        tableBuffer.length = 0
      }
      const cellList = line.trim().slice(1, -1).split(/(?<!\\)\|/).map(cell => cell.trim())
      if (cellList.length > 0) {
        tableBuffer.push(cellList)
        tableChanged.push(changed)
      }
      continue
    }

    if (isTableAlignRow && inTable) {
      const parts = line.trim().replace(/^\||\|$/g, '').split('|')
      tableAlign = parts.map((p) => {
        const t = p.trim()
        if (t.startsWith(':') && t.endsWith(':')) return 'center'
        if (t.endsWith(':')) return 'right'
        return 'left'
      })
      continue
    }

    if (!line.startsWith('|') && inTable) {
      html += renderTable(tableBuffer, tableAlign, tableChanged)
      tableBuffer.length = 0
      tableChanged.length = 0
      inTable = false
    }

    if (isHorizontalRule(line)) {
      closeOpenListItem()
      closeAllLists()
      if (inBlockquote) {
        html += processBlockquote(blockquoteContent)
        blockquoteContent = ''
        inBlockquote = false
      }
      html += `<hr${changeClass(changed)}>\n`
      continue
    }

    const blockquoteMatch = blockquotePattern.exec(line)
    if (blockquoteMatch) {
      closeOpenListItem()
      closeAllLists()
      if (!inBlockquote) inBlockquote = true
      blockquoteContent += blockquoteMatch[1] + '\n'
      continue
    } else if (inBlockquote && line.trim()) {
      html += processBlockquote(blockquoteContent)
      blockquoteContent = ''
      inBlockquote = false
    }

    const taskMatch = taskListPattern.exec(line)
    if (taskMatch) {
      const indent = getIndentWidth(taskMatch[1])
      ensureListContext(indent, false)
      appendListItem(processInline(taskMatch[4]), changed, true, taskMatch[3].toLowerCase() === 'x')
      pendingListBreak = false
      continue
    }

    const unorderedMatch = unorderedListPattern.exec(line)
    if (unorderedMatch) {
      const indent = getIndentWidth(unorderedMatch[1])
      const content = unorderedMatch[3] !== undefined ? unorderedMatch[3] : unorderedMatch[4]
      ensureListContext(indent, false)
      appendListItem(processInline((content || '').trim()), changed, false, false)
      pendingListBreak = false
      continue
    }

    const orderedMatch = orderedListPattern.exec(line)
    if (orderedMatch) {
      const indent = getIndentWidth(orderedMatch[1])
      ensureListContext(indent, true)
      appendListItem(processInline((orderedMatch[3] || '').trim()), changed, false, false)
      pendingListBreak = false
      continue
    }

    if (listStack.length > 0 && listStack[listStack.length - 1].itemOpen && line.trim() && !pendingListBreak) {
      html += '<br>' + processInline(line.trim())
      pendingListBreak = false
      continue
    }

    const headingMatch = headingPattern.exec(line)
    if (headingMatch) {
      closeOpenListItem()
      closeAllLists()
      if (inBlockquote) {
        html += processBlockquote(blockquoteContent)
        blockquoteContent = ''
        inBlockquote = false
      }
      if (inTable) {
        html += renderTable(tableBuffer, tableAlign, tableChanged)
        tableBuffer.length = 0
        tableChanged.length = 0
        inTable = false
      }
      const level = headingMatch[1].length
      const headingText = headingMatch[2]
      const anchorId = generateUniqueAnchorId(headingText, anchorCounts)
      html += `<h${level}${changed ? ' class="md-change-line"' : ''} id="${anchorId}">${processInline(headingText)}</h${level}>\n`
      continue
    }

    if (!line.trim()) {
      if (listStack.length > 0) {
        closeOpenListItem()
        pendingListBreak = true
        continue
      }
      if (inBlockquote) {
        html += processBlockquote(blockquoteContent)
        blockquoteContent = ''
        inBlockquote = false
      }
      if (inTable) {
        html += renderTable(tableBuffer, tableAlign, tableChanged)
        tableBuffer.length = 0
        tableChanged.length = 0
        inTable = false
      }
      // Block margins already separate paragraphs. Emitting <br> inserts a second full line.
    } else {
      if (pendingListBreak) {
        closeAllLists()
        pendingListBreak = false
      }
      closeOpenListItem()
      closeAllLists()
      if (inBlockquote) {
        html += processBlockquote(blockquoteContent)
        blockquoteContent = ''
        inBlockquote = false
      }
      if (inTable) {
        html += renderTable(tableBuffer, tableAlign, tableChanged)
        tableBuffer.length = 0
        tableChanged.length = 0
        inTable = false
      }
      html += `<p${changeClass(changed)}>${processInline(line)}</p>\n`
    }
  }

  closeOpenListItem()
  if (inTable && tableBuffer.length > 0) {
    html += renderTable(tableBuffer, tableAlign, tableChanged)
  }
  closeAllLists()
  if (inBlockquote) {
    html += processBlockquote(blockquoteContent)
  }

  return html
}

export function extractTableOfContents(md: string): TocItem[] {
  const toc: TocItem[] = []
  const anchorCounts = new Map<string, number>()
  const lines = md.split(/\r?\n/)

  for (const line of lines) {
    const match = HEADING_REGEX.exec(line)
    if (match) {
      const level = match[1].length
      const text = stripChangeMarker(match[2]).trim()
      const id = generateUniqueAnchorId(text, anchorCounts)
      toc.push({ level, text, id })
    }
  }
  return toc
}

export function renderTocHtml(toc: TocItem[]): string {
  if (!toc || toc.length === 0) {
    return '<div class="toc-empty">暂无标题目录</div>'
  }
  let html = '<div class="toc-header"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right:6px; vertical-align:-2px;"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>目录</div><div class="toc-list">'
  let currentLevel = 0

  for (const heading of toc) {
    const level = heading.level
    const text = heading.text
    const id = heading.id

    let circleClass = ''
    if (level === 1) circleClass = ' toc-circle-h1'
    else if (level === 2) circleClass = ' toc-circle-h2'
    else if (level === 3) circleClass = ' toc-circle-h3'

    if (level > currentLevel) {
      for (let i = currentLevel; i < level; i++) {
        html += '<div class="toc-item-container">'
      }
    } else if (level < currentLevel) {
      for (let i = currentLevel; i > level; i--) {
        html += '</div>'
      }
    }

    html += `<a href="#${id}" class="toc-item toc-level-${level}${circleClass}" data-id="${id}"><span class="toc-toggle-btn"></span><span class="toc-label">${escapeHtml(text)}</span></a>`
    currentLevel = level
  }

  for (let i = 0; i < currentLevel; i++) {
    html += '</div>'
  }
  html += '</div>'
  return html
}

// ---------------- API Sections Extraction ----------------

function normalizeApiPath(p: string): string {
  if (!p || !p.trim()) return ''
  let v = p.trim()
  // 去除可能包裹的反引号、引号以及 HTML 标签
  v = v.replace(/^[`"']+|[`"']+$/g, '')
  v = v.replace(/<[^>]+>/g, '')
  // 正确还原转义的下划线与实体
  v = v.replace(/\\_/g, '_').replace(/&#95;/g, '_').replace(/&amp;/g, '&')
  if (!v.startsWith('/')) v = '/' + v
  return v.replace(/\/+/g, '/')
}

function parseTableCells(line: string): string[] {
  let trimmed = line.trim()
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1)
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1)
  return trimmed.split('|').map((c) => c.trim())
}

function cleanTableRows(rows: string[][]): string[][] {
  const cleaned: string[][] = []
  for (const row of rows) {
    if (row.length === 0) continue
    let allAlignChars = true
    for (const cell of row) {
      const val = cell.trim()
      if (!val) continue
      if (!/^[:-]+$/.test(val)) {
        allAlignChars = false
        break
      }
    }
    if (!allAlignChars) {
      cleaned.push(row)
    }
  }
  return cleaned
}

function readColumnValue(header: string[], row: string[], colName: string, fallbackIdx: number): string {
  let idx = header.indexOf(colName)
  if (idx < 0) idx = fallbackIdx
  return idx >= 0 && idx < row.length ? row[idx].trim() : ''
}

function parseTableParams(rows: string[][]): ApiParamItem[] {
  const values: ApiParamItem[] = []
  if (!rows || rows.length <= 1) return values
  const header = rows[0]
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i]
    const name = readColumnValue(header, row, '参数名', 0)
    if (!name) continue
    values.push({
      name,
      required: readColumnValue(header, row, '必选', 1),
      type: readColumnValue(header, row, '类型', 2),
      description: readColumnValue(header, row, '说明', 3),
    })
  }
  return values
}

function extractPathParams(apiPath: string, params: ApiParamItem[]): ApiParamItem[] {
  const values: ApiParamItem[] = []
  if (!apiPath) return values
  const paramsByName = new Map<string, ApiParamItem>()
  for (const row of params) {
    if (row.name) paramsByName.set(row.name, row)
  }

  const re = /\{([^{}]+)\}/g
  let match: RegExpExecArray | null
  while ((match = re.exec(apiPath)) !== null) {
    const key = match[1].trim()
    const detail = paramsByName.get(key) || {
      name: key,
      type: 'string',
      required: '是',
      description: '',
    }
    values.push({
      name: key,
      type: detail.type || 'string',
      required: detail.required || '是',
      description: detail.description || '',
    })
  }
  return values
}

function parseSectionBlock(lines: string[], startIndex: number): { tableRows: string[][]; jsonExample: string } {
  let tableRows: string[][] = []
  let jsonExample = ''
  let inCodeBlock = false
  let codeLang = ''
  let codeBuffer: string[] = []

  for (let i = startIndex; i < lines.length; i++) {
    const line = stripChangeMarker(lines[i])
    const headingMatch = HEADING_REGEX.exec(line)
    if (headingMatch && headingMatch[1].length <= 4 && !inCodeBlock) {
      break
    }

    const codeMatch = CODE_FENCE_REGEX.exec(line)
    if (codeMatch) {
      if (!inCodeBlock) {
        inCodeBlock = true
        codeLang = (codeMatch[1] || '').trim().toLowerCase()
        codeBuffer = []
      } else {
        inCodeBlock = false
        if (codeLang === 'json' && !jsonExample) {
          jsonExample = codeBuffer.join('\n').trim()
        }
      }
      continue
    }

    if (inCodeBlock) {
      codeBuffer.push(line)
      continue
    }

    if (line.trim().startsWith('|') && line.trim().endsWith('|')) {
      tableRows.push(parseTableCells(line))
    } else if (tableRows.length > 0 && line.trim()) {
      // End of table
      break
    }
  }

  return {
    tableRows: cleanTableRows(tableRows),
    jsonExample,
  }
}

export function extractApiSections(md: string): ApiSectionItem[] {
  const sections: ApiSectionItem[] = []
  if (!md || !md.trim()) return sections

  const lines = md.split(/\r?\n/)
  const anchorCounts = new Map<string, number>()
  let currentH3Text = ''
  let currentH3Id = ''
  let currentApiName = ''
  let currentApiPath = ''
  let currentApiMethod = ''

  for (let i = 0; i < lines.length; i++) {
    const line = stripChangeMarker(lines[i])

    const nameMatch = API_NAME_REGEX.exec(line)
    if (nameMatch) {
      currentApiName = nameMatch[1].trim()
    }

    const pathMatch = API_PATH_REGEX.exec(line)
    if (pathMatch) {
      currentApiPath = normalizeApiPath(pathMatch[1].trim())
    }

    const methodMatch = API_METHOD_REGEX.exec(line)
    if (methodMatch) {
      currentApiMethod = methodMatch[1].trim().toUpperCase()
    }

    const headingMatch = HEADING_REGEX.exec(line)
    if (!headingMatch) continue

    const level = headingMatch[1].length
    const headingText = stripChangeMarker(headingMatch[2]).trim()
    const headingId = generateUniqueAnchorId(headingText, anchorCounts)

    if (level <= 2) {
      currentH3Text = ''
      currentH3Id = ''
      currentApiName = ''
      currentApiPath = ''
      currentApiMethod = ''
      continue
    }

    if (level === 3) {
      currentH3Text = headingText
      currentH3Id = headingId
      currentApiName = ''
      currentApiPath = ''
      currentApiMethod = ''
      continue
    }

    if (level !== 4) continue

    let sectionType: 'requestParams' | 'requestBody' | null = null
    if (headingText === '请求参数') {
      sectionType = 'requestParams'
    } else if (headingText === '请求体') {
      sectionType = 'requestBody'
    }
    if (!sectionType) continue

    const parsed = parseSectionBlock(lines, i + 1)
    const params = parseTableParams(parsed.tableRows)

    sections.push({
      sectionType,
      headingText,
      headingId,
      interfaceTitle: currentApiName || currentH3Text,
      interfaceHeadingText: currentH3Text,
      interfaceHeadingId: currentH3Id,
      path: currentApiPath,
      method: currentApiMethod,
      pathParams: extractPathParams(currentApiPath, params),
      params,
      bodyExample: sectionType === 'requestBody' ? parsed.jsonExample : '',
      sourceLine: i + 1,
    })
  }

  return sections
}

export function parseMarkdown(markdown: string) {
  const headings = extractTableOfContents(markdown)
  return { content: convertMarkdownToHtml(markdown), toc: renderTocHtml(headings), headings, apiSections: extractApiSections(markdown) }
}
