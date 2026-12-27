// The agent selects a service, never a network address or request headers.
import { SaxesParser } from 'saxes'
import { check, Notice } from './store.mjs'
const names = {
  mixed: '混合搜索',
  duckduckgo: 'DuckDuckGo',
  bing: 'Bing',
  wikipedia: '维基百科',
  exa: 'Exa',
}
export const searchEngines = Object.keys(names)
export function searchChoice(value) {
  const selected = typeof value === 'string' ? value.trim().toLowerCase() : value
  if (selected === undefined || selected === '') return 'mixed'
  check(
    typeof selected === 'string' && Object.hasOwn(names, selected),
    '请选择 mixed、duckduckgo、bing、wikipedia 或 exa。',
  )
  return selected
}
const text = (v, n = 465) =>
  typeof v === 'string'
    ? v
        .replace(/[\u0000-\u001f\u007f\s]+/gu, ' ')
        .trim()
        .slice(0, n)
    : ''
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
const decode = s =>
  s.replace(/&(amp|lt|gt|quot|apos|nbsp|#\d{1,7}|#x[\da-f]{1,6});/gi, (_, key) => {
    if (key[0] !== '#') return entities[key.toLowerCase()]
    const cp = Number(key.slice(1).replace(/^x/i, '0x'))
    return cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff) ? String.fromCodePoint(cp) : ''
  })
const plain = s => (typeof s === 'string' ? decode(s.replace(/<[^<>]{0,2000}>/g, '')) : '')
function duckResults(raw) {
  check(!/anomaly-modal|challenge-form|captcha-form/i.test(raw), 'DuckDuckGo 要求验证，未继续请求。')
  const rows = []
  // Use only organic title/snippet anchors. Unwrap the redirect as data,
  // without fetching the redirect or forwarding its tracking parameters.
  let row
  for (const match of raw.matchAll(/<a\b([^<>]{0,4096})>([\s\S]{0,5000}?)<\/a>/gi)) {
    const [, attrs, content] = match
    const css = /\bclass=["']([^"']*)["']/i.exec(attrs)?.[1].split(/\s+/) || []
    if (css.includes('result__a')) {
      const href = /\bhref=["']([^"']+)["']/i.exec(attrs)?.[1]
      row = null
      if (!href) continue
      try {
        const addr = new URL(decode(href), 'https://html.duckduckgo.com')
        const isRedirect = ['duckduckgo.com', 'html.duckduckgo.com'].includes(addr.hostname)
        const url = isRedirect ? addr.searchParams.get('uddg') : addr.href
        if (!url) continue
        row = { title: plain(content), url }
        rows.push(row)
      } catch {}
    } else if (row && css.includes('result__snippet')) {
      row.excerpt = plain(content)
      row = null
    }
    if (rows.length >= 16) break
  }
  return rows
}
// Bing RSS sometimes echoes the correct query in the channel title but
// supplies a page of unrelated items. Match the items themselves, without
// using the echo, URL tracking data or posting the query anywhere else.
const noBingMatch = 'Bing 无匹配主题的结果'
function bingMatch(query) {
  const fold = s => s.normalize('NFKC').toLowerCase()
  const blocks = fold(query).match(/[\p{Script=Han}]+|(?:(?!\p{Script=Han})[\p{L}\p{N}])+/gu) || []
  const terms = new Set()
  for (const part of blocks) {
    if (/\p{Script=Han}/u.test(part)) {
      const chars = Array.from(part)
      for (let j = 1; j < chars.length; j++) {
        const term = chars[j - 1] + chars[j]
        if (!/^(怎么|如何|什么|为什|么是|是否|可以|需要|以及|资料|最新|查询|搜索|相关|介绍|情况)$/.test(term))
          terms.add(term)
      }
    } else if (
      part.length >= 2 &&
      !/^(?:\d+|the|of|and|or|is|to|in|an|on|with|for|what|which|why|are|how|does|that|from|search|latest)$/.test(
        part,
      )
    ) {
      terms.add(part)
    }
  }
  if (!terms.size) terms.add(fold(query))
  return row => {
    const body = fold(text(row.title, 180) + ' ' + text(row.excerpt))
    const words = new Set(body.match(/[\p{L}\p{N}]+/gu) || [])
    for (const term of terms) {
      if (/\p{Script=Han}/u.test(term) || term.length >= 4) {
        if (body.includes(term)) return true
      } else if (words.has(term)) return true
    }
    return false
  }
}
function bingResults(raw, query) {
  const rows = []
  const parser = new SaxesParser()
  let row, field
  parser.on('doctype', () => {
    throw new Error()
  })
  parser.on('opentag', ({ name }) => {
    if (name === 'item') row = {}
    field = ['link', 'title', 'description'].includes(name) ? name : undefined
  })
  const add = t => {
    if (row && field) row[field] = (row[field] || '') + t
  }
  parser.on('text', add)
  parser.on('cdata', add)
  parser.on('closetag', ({ name }) => {
    if (name === 'item' && row) {
      rows.push({ url: row.link?.trim(), title: row.title, excerpt: plain(row.description) })
      row = null
    }
    field = undefined
  })
  try {
    parser.write(raw).close()
  } catch {
    throw new Notice('Bing 返回的搜索结果无法识别。')
  }
  const relevant = rows.filter(bingMatch(query))
  check(!rows.length || relevant.length, noBingMatch)
  return relevant
}
function wikiResults(raw, host) {
  let pages
  try {
    pages = JSON.parse(raw).pages
  } catch {}
  check(Array.isArray(pages), '维基百科返回的搜索结果无法识别。')
  return pages
    .filter(x => typeof x?.key === 'string' && x.key)
    .slice(0, 5)
    .map(x => ({
      url: host + '/wiki/' + encodeURIComponent(x.key),
      title: x.title,
      excerpt: plain(x.excerpt) || x.description,
    }))
}
export function wikiPage(url) {
  const u = new URL(url)
  if (
    !['zh.wikipedia.org', 'en.wikipedia.org'].includes(u.hostname) ||
    u.search ||
    !/^\/wiki\/[^/]+$/.test(u.pathname)
  )
    return
  const title = decodeURIComponent(u.pathname.slice(6))
  if (!title || /[|#\n\r]/.test(title)) return
  return { host: u.origin, title }
}
export async function readWiki(page, url, get) {
  const raw = await get(
    page.host +
      '/w/api.php?action=query&prop=extracts&exintro=1&explaintext=1&format=json&formatversion=2&titles=' +
      encodeURIComponent(page.title),
  )
  let entry
  try {
    entry = JSON.parse(raw)?.query?.pages?.[0]
  } catch {}
  const excerpt = text(entry?.extract, 4300)
  check(excerpt, '未取得维基百科条目摘要。')
  return [{ url, title: text(entry.title, 180) || page.title, date: '', excerpt, via: '维基百科' }]
}
export async function searchWeb(engine, query, signal, { get, exa, sourceURL }) {
  const q = encodeURIComponent(query)
  async function lookup(key) {
    signal.throwIfAborted()
    let rows
    if (key === 'exa') rows = await exa()
    else if (key === 'duckduckgo')
      rows = duckResults(await get('https://html.duckduckgo.com/html/?q=' + q, 'text/html'))
    else if (key === 'bing')
      rows = bingResults(
        await get('https://www.bing.com/search?format=rss&q=' + q, 'application/rss+xml, text/xml'),
        query,
      )
    else if (key === 'wikipedia') {
      const host = /\p{Script=Han}/u.test(query) ? 'https://zh.wikipedia.org' : 'https://en.wikipedia.org'
      rows = wikiResults(await get(host + '/w/rest.php/v1/search/page?q=' + q + '&limit=5'), host)
    }
    const unique = new Map()
    for (const row of rows) {
      const url = sourceURL(row.url)
      const title = text(row.title, 180)
      if (url && title && !unique.has(url))
        unique.set(url, { url, title, date: text(row.date, 10), excerpt: text(row.excerpt), via: names[key] })
      if (unique.size === 5) break
    }
    check(unique.size, names[key] + ' 没有可核实的公开结果。')
    return [...unique.values()]
  }
  engine = searchChoice(engine)
  if (engine !== 'mixed') return { sources: await lookup(engine), note: '网页搜索 · ' + names[engine] }
  // Only the mixed method fans out. Explicit choices never switch providers.
  const keys = ['duckduckgo', 'bing']
  const replies = await Promise.allSettled(keys.map(lookup))
  signal.throwIfAborted()
  const unique = new Map(),
    notes = []
  for (let i = 0; i < 5; i++) {
    for (const [j, reply] of replies.entries()) {
      if (reply.status === 'rejected') {
        if (i === 0)
          notes.push(
            reply.reason instanceof Notice && reply.reason.message === noBingMatch
              ? noBingMatch
              : names[keys[j]] + ' 未返回结果',
          )
        continue
      }
      if (i === 0) notes.push(names[keys[j]] + ' ' + reply.value.length + ' 条')
      const item = reply.value[i]
      if (!item) continue
      const found = unique.get(item.url)
      if (found) {
        found.via += ' / ' + item.via
        if (item.excerpt.length > found.excerpt.length) found.excerpt = item.excerpt
      } else unique.set(item.url, item)
    }
  }
  check(unique.size, 'DuckDuckGo 和 Bing 均无可用结果。可自行换用维基百科或 Exa。')
  return {
    sources: [...unique.values()].slice(0, 6),
    note: '混合搜索 · ' + notes.join('，') + '，重复链接已合并。',
  }
}
