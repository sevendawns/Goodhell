// Byte-preserving bridge to the offline work directory. The agent cannot
// supply a host path, headers, redirect, command line or a request body.
import { check, Notice } from '../store.mjs'
import { overlapReason } from '../outbound.mjs'
import { publicLinks, sourceURL } from '../research.mjs'
import { knownURL, sourceScope } from '../public-sources.mjs'
import { original } from './library.mjs'
import { saveInput } from './files.mjs'

const repositories = new Set([
  'raw.githubusercontent.com',
  'archive.ics.uci.edu',
  'zenodo.org',
  'arxiv.org',
  'export.arxiv.org',
  'huggingface.co',
  'datasets-server.huggingface.co',
  'download.openml.org',
  'datahub.io',
  'www.openml.org',
  'storage.googleapis.com',
  'data.nasa.gov',
  'ourworldindata.org',
  'data.worldbank.org',
  'vincentarelbundock.github.io',
  'raw.githack.com',
  'cdn.jsdelivr.net',
  'stat.ethz.ch',
])
const maxData = 64 * 1024 * 1024
const textKinds = new Set(['csv', 'tsv', 'txt', 'json', 'jsonl', 'ndjson', 'data'])
const binaryHeaders = { pdf: '%PDF-', parquet: 'PAR1', npy: '\x93NUMPY' }
function dataset(c, t, url) {
  const normalized = sourceURL(url)
  check(normalized, '需要不含登录信息的公开 HTTPS 直链。')
  const u = new URL(normalized)
  check(
    repositories.has(u.hostname) && !u.search,
    '请用公开数据仓库的无参数文件直链，其他资料可由负责人导入。',
  )
  const ext = u.pathname.split('.').at(-1).toLowerCase()
  check(
    textKinds.has(ext) || Object.hasOwn(binaryHeaders, ext),
    '需要 CSV、TSV、TXT、DATA、JSON(L)、NDJSON、NPY、Parquet 或 PDF 文件直链。',
  )
  const links = publicLinks(t.goal)
  const scope =
    c.study.blind || !c.enabled('list_sources') ? null : sourceScope(c.store, c.room(), c.actor, t.project)
  check(
    links.includes(normalized) || c.allowed.includes(normalized) || knownURL(scope, normalized),
    '只可下载当前课题给出的公开链接或检索到的原件。',
  )
  const restricted = c.context?.linkedFields || []
  check(
    !overlapReason(
      normalized,
      c.view,
      [...c.publicQueries, ...links],
      [...c.privateFields, ...restricted],
      true,
      restricted,
    ),
    '链接涉及未公开记录，没有发出。',
  )
  return { normalized, ext }
}
async function fetchBytes(url, ext, signal, fetcher) {
  let r, reader
  try {
    r = await fetcher(url, {
      method: 'GET',
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(45000)]),
    })
    check(
      r.status === 200 && r.body && !r.redirected && (!r.url || r.url === url),
      '无法直接下载原件。请核对公开链接和下载权限。',
    )
    check(
      !/html|javascript|x-executable/i.test(r.headers.get('content-type') || ''),
      '仓库返回的内容不是数据文件。',
    )
    check(Number(r.headers.get('content-length') || 0) <= maxData, '文件超过 64 MiB，请缩小范围。')
    const chunks = []
    let size = 0
    reader = r.body.getReader()
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      check(size <= maxData, '文件超过 64 MiB，请缩小范围。')
      chunks.push(value)
    }
    const data = Buffer.concat(chunks)
    const first = data.subarray(0, 4096)
    check(
      size > 0 &&
        (textKinds.has(ext)
          ? !first.includes(0) && !/^\s*<(?:!doctype|html|script|head|body)\b/i.test(first.toString())
          : first.toString('latin1').startsWith(binaryHeaders[ext])),
      '内容与文件类型不匹配。',
    )
    return data
  } catch (e) {
    signal.throwIfAborted()
    if (e instanceof Notice) throw e
    throw new Notice('下载中断。只支持可直接访问的公开原件，未写入文件。')
  } finally {
    if (reader) await reader.cancel().catch(() => {})
    else if (r?.body) await r.body.cancel().catch(() => {})
  }
}
export async function importMaterial(c, t, { doc, url }, guard, fetcher = fetch) {
  check(!!doc !== !!url, '请选择一种来源，doc 或 url。')
  const verify = () => {
    c.signal.throwIfAborted()
    guard()
    c.desk.guard()
    if (doc) check(c.enabled('lab_library') && c.enabled('lab_read'), '没有文献原页权限。')
    else
      check(
        c.web && c.enabled('read_source') && !c.privateFiles && !c.protect,
        '下载需要本次允许联网和阅读公开来源。',
      )
  }
  verify()
  const source = doc ? null : dataset(c, t, url)
  const bytes = doc
    ? original(c.store, t, doc)
    : await fetchBytes(source.normalized, source.ext, c.signal, fetcher)
  verify()
  c.external = true
  return {
    ...saveInput(c.desk, bytes, source?.ext || 'pdf'),
    doc,
    url: source?.normalized,
    notice: '只导入原始字节，不记为已阅读或完成实验。按外部资料处理。',
  }
}
