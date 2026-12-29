import { parentPort } from 'node:worker_threads'
import { parseMarkdown } from './markdown'

parentPort?.on('message', ({ id, text }) => {
  try { parentPort!.postMessage({ id, data: parseMarkdown(text) }) }
  catch { parentPort!.postMessage({ id, error: '无法解析此 Markdown 文档' }) }
})
