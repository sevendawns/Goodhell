import { domainToUnicode } from 'node:url'
import { noMemory, privateMaterial } from './social.mjs'

// Per-action comparison material. Keep values (never tool/schema keys) local.
// No extra model, network service or persistent index gets these strings.
export function privateText(value) {
  if (typeof value === 'string') return value.trim() ? [value] : []
  if (!value || typeof value !== 'object') return []
  return Object.values(value).flatMap(privateText)
}
const compact = x =>
  x
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}]/gu, '')
    .toLowerCase()

export function overlapReason(
  input,
  view,
  publicQueries = [],
  privateFields = [],
  read = false,
  restricted = [],
) {
  const turns = view?.turns || []
  const group = view?.kind === 'group'
  const shareable = t => group && !privateMaterial(t.text) && !noMemory(t.text)
  const visible = [...turns.filter(shareable).map(t => t.text), ...(group ? publicQueries : [])]
    .filter(Boolean)
    .map(compact)
  const personal = privateText([
    privateFields,
    view?.memory?.map(x => x.text),
    view?.speaker?.prompt,
    view?.original,
    view?.setting,
    view?.self,
    view?.direction?.map(x => x.body),
    view?.impressions?.map(x => x.body),
    view?.ties?.map(x => x.body),
    view?.tracked?.map(x => x.body),
    // A conversation with one person is not an opt-in to publish their words.
    // A fresh, explicit request to look up a topic can supply public keywords.
    turns
      .filter(t => !shareable(t))
      .map(t => {
        if (
          t !== turns.at(-1) ||
          group ||
          t.self ||
          t.from !== view?.members?.[0] ||
          privateMaterial(t.text) ||
          noMemory(t.text)
        )
          return t.text
        // Only the lookup clause, not the rest of the private message.
        return t.text.replace(
          /(?:搜索|查一?下|查查|搜一?下|搜一?搜|检索|查阅|联网查|上网查|读一下|\bsearch\b|\blook up\b)[^，。！？；\n,;!?]*/i,
          '',
        )
      }),
    !group ? turns.map(t => t.reply) : [],
  ])
  if (!personal.length && !restricted.length) return ''
  const fields = [input]
  if (read) {
    const url = new URL(input)
    // Exclude generic protocol and public suffixes from phrase matching.
    // Check the host, decoded path and parameter values, even for an allowed link.
    fields.splice(
      0,
      1,
      domainToUnicode(url.hostname)
        .replace(/^www\./, '')
        .replace(/\.[^.]+$/, ''),
      decodeURIComponent(url.pathname),
      ...url.searchParams.values(),
    )
    fields.push(fields.join(' '))
  }
  const words = personal.map(compact).filter(Boolean).join('\n')
  const retrieved = privateText(privateFields).map(compact).filter(Boolean).join('\n')
  const marked = group
    ? privateText([
        restricted,
        view?.memory?.filter(x => x.localOnly).map(x => x.text),
        turns.filter(t => !shareable(t)).map(t => t.text),
        personal.flatMap(x =>
          x
            .split(/[。；！\n]/u)
            .filter(
              t =>
                privateMaterial(t) ||
                noMemory(t) ||
                /(?:未公开|私聊原文|个人专用|仅个人可见|代号|票据|真名|住址|验证码|密钥|手记|私人笔记)/u.test(
                  t,
                ),
            ),
        ),
      ])
    : personal
  const strict = marked.map(compact).filter(Boolean).join('\n')
  const known = p => visible.some(t => t.includes(p))
  for (const field of fields) {
    const q = compact(field)
    if (!q || known(q)) continue
    // A four-letter substring of a model name or a common research term is
    // weak evidence. Keep the original short-fragment test in DMs and for
    // marked material. Ordinary group searches need a longer literal match.
    for (const [haystack, n] of [
      [strict, Math.min(4, q.length)],
      [retrieved, 6],
      [words, 8],
      [words, 18],
    ]) {
      for (let i = 0; haystack && n >= 2 && i <= q.length - n; i++) {
        const p = q.slice(i, i + n)
        if ((n === 6 || n === 8) && !/\p{Script=Han}{4}|\d{3}/u.test(p)) continue
        if (group && n <= 4 && /^[a-z]+$/i.test(p)) continue
        if (haystack.includes(p) && !known(p)) return 'phrase'
      }
    }
    // Short identifiers can otherwise be padded with harmless search terms.
    for (const row of personal) {
      const clean = row.normalize('NFKC')
      for (const [, term] of clean.matchAll(
        /(?:代号|编号|暗号|号码|口令|验证码|密码|住址|真名|姓名|地点|读数|答案|名字|账号|预约码|密钥|token|passcode|secret|code)\s*(?:为|是|叫|[:=])\s*([\p{L}\p{N}_-]{2,64})/giu,
      )) {
        const p = compact(term)
        if (q.includes(p) && !known(p)) return 'identifier'
      }
      const short = compact(clean)
      if (/^[\p{Script=Han}\d]{2,5}$/u.test(short) && q.includes(short) && !known(short)) return 'identifier'
      if (group) {
        for (const [term] of clean.matchAll(
          /\b(?=[a-z\d_-]{6,}\b)(?=[a-z\d_-]*[a-z])(?=[a-z\d_-]*\d{3})[a-z\d_-]+/gi,
        )) {
          const id = compact(term)
          if (q.includes(id) && !known(id)) return 'identifier'
        }
      }
    }
    if (group)
      for (const row of marked) {
        for (const [token] of row.matchAll(/[a-z][a-z\d_-]{7,}/gi)) {
          if (
            !/[\d_-]|[A-Z]{5,}|[a-z][A-Z]/u.test(token) &&
            !/(?:编号|暗号|代号|未公开字段|口令|密钥|账号|密码|验证码|秘密|private key|password|secret|passcode)/iu.test(
              row,
            )
          )
            continue
          const term = compact(token)
          if (q.includes(term) && !known(term)) return 'identifier'
        }
      }
  }
  return ''
}
export function privateOverlap(...args) {
  return !!overlapReason(...args)
}
