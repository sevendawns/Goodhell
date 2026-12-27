import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { check, Notice } from '../store.mjs'
import { archiveRequest } from '../papers.mjs'

export const maxPDF = 18 * 1024 * 1024
const worker = fileURLToPath(new URL('./pdf-worker.mjs', import.meta.url))
const modules = fileURLToPath(new URL('../../node_modules/', import.meta.url))
const pkg = fileURLToPath(new URL('../../package.json', import.meta.url))
let count = 0

export function inspectPdf(bytes, { page = 0, high = false, signal } = {}) {
  signal?.throwIfAborted()
  check(
    bytes instanceof Uint8Array &&
      bytes.length <= maxPDF &&
      bytes.length >= 32 &&
      Buffer.from(bytes.subarray(0, 1024)).includes('%PDF-'),
    '请提供有效的 PDF，大小不超过 18 MB。',
  )
  check(Number.isInteger(page) && page >= 0 && page <= 300, '页码无效。')
  check(count < 3, '正在处理其他文献，请稍后重试。')
  return new Promise((resolve, reject) => {
    const child = fork(worker, [], {
      execArgv: [
        '--permission',
        '--allow-addons',
        '--allow-fs-read=' + worker,
        '--allow-fs-read=' + pkg,
        '--allow-fs-read=' + modules + 'pdfjs-dist',
        '--allow-fs-read=' + modules + '@napi-rs',
        '--max-old-space-size=224',
        '--no-warnings',
      ],
      env: {
        DISABLE_SYSTEM_FONTS_LOAD: '1',
        ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
      },
      cwd: modules,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      serialization: 'advanced',
      windowsHide: true,
    })
    count++
    let done = false
    const finish = ({ result, error } = {}) => {
      if (done) return
      done = true
      count--
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      child.kill()
      if (result) resolve(result)
      else reject(new Notice(error || 'PDF 处理程序中断，未写入文献。'))
    }
    const abort = () => finish({ error: '文献处理已停止。' })
    const timer = setTimeout(() => finish({ error: 'PDF 处理超时，请尝试拆分文件。' }), page ? 13000 : 22000)
    signal?.addEventListener('abort', abort, { once: true })
    child.once('message', finish)
    child.once('exit', () => finish())
    child.once('error', () => finish())
    child.send({ bytes: Buffer.from(bytes), page, high }, e => {
      if (e) finish()
    })
  })
}

// A confirmed public paper identifier is the only variable in this request.
// No URL redirects, cookies, arbitrary host, private search terms, or credentials.
export async function fetchPreprint(id, signal, fetcher = fetch, guard = () => {}) {
  check(/^\d{4}\.\d{4,5}(?:v[1-9]\d{0,2})?$/.test(id), '只支持已核对的公开 arXiv 编号。')
  const load = async () => {
    try {
      guard()
      const abort = AbortSignal.timeout(14000)
      const r = await fetcher('https://arxiv.org/pdf/' + id, {
        redirect: 'error',
        credentials: 'omit',
        signal: signal ? AbortSignal.any([signal, abort]) : abort,
      })
      check(
        r.ok && /^application\/pdf\b/i.test(r.headers.get('content-type') || ''),
        '未取得可用的公开 PDF。可以由负责人导入授权文件。',
      )
      check(Number(r.headers.get('content-length') || 0) <= maxPDF, '超过 18 MB，请拆分后导入。')
      const chunks = []
      let n = 0
      for await (const chunk of r.body) {
        n += chunk.length
        check(n <= maxPDF, '超过 18 MB，请拆分后导入。')
        chunks.push(chunk)
      }
      return Buffer.concat(chunks)
    } catch (e) {
      if (e instanceof Notice) throw e
      throw new Notice('公开原文获取失败，可稍后再试或导入授权 PDF。')
    }
  }
  return fetcher === fetch ? archiveRequest(load, signal || AbortSignal.timeout(19000)) : load()
}
