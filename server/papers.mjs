// The query itself only goes to Crossref. Additional lookups are limited to
// titles found verbatim in public metadata, never arbitrary chat/search text.
import { SaxesParser } from 'saxes'
import { setTimeout as wait } from 'node:timers/promises'
import { check } from './store.mjs'

const fold = s =>
  String(s || '')
    .normalize('NFKD')
    .toLowerCase()
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
const clean = (v, n = 420) =>
  String(v || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[\u0000-\u001f\u007f\s]+/g, ' ')
    .trim()
    .slice(0, n)
// The short discovery excerpt must never masquerade as a complete abstract.
// Only transfer a whole, bounded field to the reader. Long or malformed
// records can still be located using the title and original identifier.
function wholeAbstract(raw) {
  if (typeof raw !== 'string' || raw.length > 65000) return ''
  const text = clean(raw, 5001)
  return text.length <= 5000 ? text : ''
}
const yearOf = x => x.date?.slice(0, 4)
const yearHint = q => q.match(/(?:^|[^\d])((?:19|20)\d{2})(?!\d)/)?.[1]
const titleMatch = (title, query) =>
  fold(title).length >= 8 && (' ' + fold(query) + ' ').includes(' ' + fold(title) + ' ')
const authorKey = (family, given) => fold(family) + ' ' + fold(given).slice(0, 1)
const identity = r => fold(r.title) + '|' + (r.first?.trim() || r.url.toLowerCase())
const yearScore = x => Number(yearOf(x)) || 9999

export function crossrefRows(raw, sourceURL) {
  let items
  try {
    items = JSON.parse(raw)?.message?.items
  } catch {}
  check(Array.isArray(items), '论文服务返回的格式无法识别。')
  const rows = []
  for (const item of items) {
    if (!/^10\.\d{4,9}\/\S+$/i.test(item?.DOI)) continue
    const url = sourceURL('https://doi.org/' + item.DOI)
    const original = item.title?.[0]
    const title = clean(original, 210)
    if (!url || !title || typeof original !== 'string') continue
    const authors = Array.isArray(item.author) ? item.author.filter(Boolean) : []
    const names = authors
      .slice(0, 4)
      .map(a => [a.given, a.family || a.name].filter(Boolean).join(' '))
      .join(', ')
    const first = authorKey(authors[0]?.family || authors[0]?.name, authors[0]?.given)
    const parts = item.published?.['date-parts']?.[0]
    const date = Array.isArray(parts) ? clean(parts.join('-'), 10) : ''
    const excerpt = clean(
      [names, item['container-title']?.[0], item.abstract].filter(Boolean).join(' · '),
      450,
    )
    rows.push({
      title,
      date,
      url,
      excerpt,
      first,
      fullTitle: original.trim() === title,
      record: {
        authors: names.slice(0, 500),
        source: clean(item['container-title']?.[0] || 'Crossref', 180),
        abstract: wholeAbstract(item.abstract),
      },
    })
  }
  return rows
}

function supplementTitle(rows, query) {
  const year = yearHint(query)
  const candidates = rows.filter(
    r =>
      r.fullTitle &&
      r.title.length >= 12 &&
      r.title.length <= 155 &&
      fold(r.title).split(' ').length >= 3 &&
      titleMatch(r.title, query),
  )
  for (const row of candidates.sort((a, b) => b.title.length - a.title.length)) {
    const same = candidates.filter(x => fold(x.title) === fold(row.title))
    if (year && same.some(x => yearOf(x) === year)) continue
    if (year || same.some((x, i) => same.findIndex(y => identity(y) === identity(x)) !== i)) return row.title
  }
  return ''
}

function atomRows(raw, title) {
  const reader = new SaxesParser({ xmlns: true })
  const stack = []
  const results = []
  let entry,
    content = ''
  reader.on('doctype', () => {
    throw new Error('Unexpected DTD')
  })
  reader.on('opentag', tag => {
    if (stack.length > 32) throw new Error('Unexpected XML depth')
    stack.push(tag.local)
    if (tag.local === 'entry') entry = { authors: [] }
    content = ''
  })
  const text = t => {
    if (entry) content = (content + t).slice(0, 5001)
  }
  reader.on('text', text)
  reader.on('cdata', text)
  reader.on('closetag', tag => {
    const key = stack.pop()
    if (!entry) return
    if (key === 'name' && stack.at(-1) === 'author') entry.authors.push(clean(content, 100))
    else if (stack.at(-1) === 'entry' && ['published', 'id', 'title', 'summary'].includes(key))
      entry[key] =
        key === 'summary' ? (content.length > 5000 ? '' : wholeAbstract(content)) : clean(content, 220)
    if (key !== 'entry') return
    const item = entry
    entry = null
    const id = item.id?.match(/^https?:\/\/arxiv\.org\/abs\/(\d{4}\.\d{4,5}|[a-z.-]+\/\d{7})(?:v\d+)?$/i)?.[1]
    if (
      !id ||
      !item.authors.length ||
      fold(item.title) !== fold(title) ||
      !/^\d{4}-\d{2}-\d{2}/.test(item.published)
    )
      return
    const parts = item.authors[0].split(' ')
    results.push({
      title: item.title,
      date: item.published.slice(0, 10),
      url: 'https://arxiv.org/abs/' + id,
      record: {
        authors: item.authors.join(', ').slice(0, 500),
        source: 'arXiv',
        abstract: item.summary || '',
      },
      first: authorKey(parts.at(-1), parts.length > 1 ? parts[0] : ''),
      excerpt: clean(
        ['arXiv 预印本 · 首次提交', item.authors.slice(0, 4).join(', '), item.summary]
          .filter(Boolean)
          .join(' · '),
        450,
      ),
    })
  })
  reader.write(raw).close()
  return results
}

// arXiv requires one connection and three seconds between requests. The queue
// is shared by all members, but results are never cached across conversations.
let tail = Promise.resolve(),
  nextStart = 0
export function archiveRequest(fn, signal) {
  const turn = tail.then(async () => {
    signal.throwIfAborted()
    const delay = nextStart - Date.now()
    if (delay > 0) await wait(delay, undefined, { signal })
    signal.throwIfAborted()
    nextStart = Date.now() + 3100
    return fn()
  })
  tail = turn.then(
    () => {},
    () => {},
  )
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason)
    signal.addEventListener('abort', stop, { once: true })
    if (signal.aborted) stop()
    turn.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
  })
}

function rank(rows, query) {
  const q = fold(query),
    year = yearHint(query)
  const queryTerms = q.split(' ').filter(t => t !== year)
  const scored = rows.map((r, i) => {
    const words = fold(r.title).split(' ')
    const exact = titleMatch(r.title, query) && words.length >= Math.max(1, queryTerms.length * 0.6)
    const author = r.first.trim().split(' ')[0]
    const authorMatch = !!author && (' ' + q + ' ').includes(' ' + author + ' ')
    const matchYear = !!year && yearOf(r) === year
    const common = words.filter(w => queryTerms.includes(w)).length
    const score =
      (exact ? 60 : 0) +
      (matchYear ? (exact ? 24 : 3) : 0) +
      (authorMatch ? 12 : 0) +
      (12 * common) / (words.length + queryTerms.length)
    return { r, score, i, exact, matchYear, authorMatch }
  })
  scored.sort((a, b) => b.score - a.score || a.i - b.i)
  // A bibliographic lookup should not be padded with unrelated results that
  // happen to share a year or common words. Keep genuinely different authors.
  let ranked = scored
  if (scored.some(x => x.exact)) {
    ranked = scored.filter(x => x.exact)
    if (ranked.some(x => x.authorMatch)) ranked = ranked.filter(x => x.authorMatch)
    if (ranked.some(x => x.matchYear)) ranked = ranked.filter(x => x.matchYear)
  }
  const kept = new Map(),
    urls = new Set()
  for (const { r } of ranked) {
    const key = identity(r)
    const url = r.url.toLowerCase()
    if (urls.has(url)) continue
    urls.add(url)
    const old = kept.get(key)
    if (!old || ((!year || yearOf(old) !== year) && yearScore(r) < yearScore(old))) kept.set(key, r)
  }
  return [...kept.values()]
    .slice(0, 5)
    .map(({ title, date, url, excerpt, record }) =>
      Object.defineProperty({ title, date, url, excerpt }, 'record', { value: record }),
    )
}

export async function paperSearch(query, signal, { fetcher, request, sourceURL, queryFor }) {
  const u = new URL('https://api.crossref.org/works')
  u.searchParams.set('query.bibliographic', query)
  u.searchParams.set('rows', '32')
  u.searchParams.set('select', 'title,author,DOI,published,container-title,abstract')
  const rows = crossrefRows(await request(u.href, null, signal, fetcher), sourceURL)
  const title = supplementTitle(rows, query)
  const notices = []
  if (title) {
    try {
      const safe = queryFor(title)
      check(!/["\\]/.test(safe), '不支持此标题格式。')
      const url = new URL('https://export.arxiv.org/api/query')
      url.searchParams.set('search_query', 'ti:"' + safe + '"')
      url.searchParams.set('max_results', '6')
      url.searchParams.set('sortBy', 'relevance')
      const limited = AbortSignal.any([signal, AbortSignal.timeout(8500)])
      const load = () =>
        request(url.href, null, limited, fetcher, 'application/atom+xml, application/xml;q=0.9')
      const xml = await (fetcher === fetch ? archiveRequest(load, limited) : load())
      rows.push(...atomRows(xml, title))
    } catch (e) {
      signal.throwIfAborted()
      notices.push('arXiv 题录补查未完成，以下仅含 Crossref 结果。')
    }
  }
  const sources = rank(rows, query)
  const year = yearHint(query)
  if (
    year &&
    sources.length &&
    !sources.some(x => yearOf(x) === year && (!title || fold(x.title) === fold(title)))
  )
    notices.push('尚未核实匹配 ' + year + ' 年的题录，请勿将同名版本视为原版。')
  return { sources, note: notices.join(' ') }
}
