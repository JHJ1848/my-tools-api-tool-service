import hljs from 'highlight.js/lib/common'
import DOMPurify from 'dompurify'

DOMPurify.addHook('afterSanitizeAttributes', node => {
  if (node.nodeName === 'INPUT') {
    if (node.getAttribute('type') !== 'checkbox') node.remove()
    else node.setAttribute('disabled', '')
  }
})
// Cache only small, byte-identical inputs. Rich content never bypasses sanitization.
const sanitized = new Map<string, string>()
Object.assign(window, {
  hljs,
  safeMarkdown(html: string) {
    const previous = sanitized.get(html)
    if (previous !== undefined) return previous
    const clean = DOMPurify.sanitize(html, {
      USE_PROFILES: { html: true },
      FORBID_TAGS: ['style', 'form', 'button', 'textarea', 'select', 'audio', 'video', 'source', 'object', 'iframe', 'link', 'meta'],
      FORBID_ATTR: ['style', 'srcset', 'name', 'autofocus', 'ping'],
      ALLOW_DATA_ATTR: false,
    })
    if (html.length < 128 * 1024) {
      if (sanitized.size >= 12) sanitized.delete(sanitized.keys().next().value!)
      sanitized.set(html, clean)
    }
    return clean
  },
})
