// Only fixed research services are contacted. Search results are data,
// never arbitrary network destinations for Goodhell or its experiment VM.
import { isIP } from 'node:net'
import { Notice, check } from './store.mjs'
import { privateMaterial } from './social.mjs'
import { paperSearch, crossrefRows } from './papers.mjs'
import { searchChoice, searchWeb, wikiPage, readWiki } from './search.mjs'
const web = 'https://mcp.exa.ai/mcp'
// Exa can signal a shared rate limit in a successful HTTP 200 SSE response.
// Never pass the remote sign-in instructions into an agent's tool context.
const exaCooling = new WeakMap()
function limited(fetcher, retry) {
  const seconds = /^\d+$/.test(retry ?? '')
    ? Number(retry)
    : Math.ceil((Date.parse(retry) - Date.now()) / 1000)
  const pause = Math.min(3600, Math.max(60, seconds || 60))
  exaCooling.set(fetcher, Date.now() + 1000 * pause)
  throw webNotice(
    'Exa 网页服务已限流，' + pause + ' 秒内暂停 Exa 请求。其他搜索方式仍可用。',
    'rate_limit',
    'provider',
    { provider: 'exa', retryAfterSeconds: pause },
  )
}
const clean = (v, n = 400) =>
  String(v || '')
    .replace(/[\u0000-\u001f\u007f\s]+/g, ' ')
    .trim()
    .slice(0, n)
// Match actual credential/path shapes, not ordinary words in a paper or the
// trailing "s:/" of https://. Only an owner can change another member's
// network policy. The separate query and URL guards run for every request.
const credential =
  /(?:\b(?:sk-[a-z\d_-]{4,}|gh[pousr]_|bearer\s|eyJ[A-Za-z0-9_-]{10}|AKIA[A-Z0-9]{6,})|(?:^|[^a-z\d_])[a-z]:[\\/]|\\\\|@|＠|\d{9,}|[a-z\d_]{44,})/iu
const labelled =
  /(?:\b(?:access[ _-]?token|api[ _-]?key|token|password|passcode|secret|cookie|sessionid|authorization)\b\s*(?:[=:：]|\bis\s+\S|(?=[a-z\d_-]*\d)[a-z\d_-]{12,}\b)|(?:授权码|验证码|手机号|住址|姓名|真名|密钥|口令|暗号|密码|账号|身份证(?:号)?|令牌|文件路径)\s*(?:[=:：]|为|是|叫)[^，。！？；\n]{1,})/i
// An unpunctuated API key can be all letters. Preserve ordinary ML phrases
// such as "token representation", which are common in literature searches.
const keyValue =
  /\b(?:api[ _-]?key|access[ _-]?token|authorization|sessionid|passcode|password)\s+[a-z_-]{16,}\b/i
const sensitive = { test: s => credential.test(s) || labelled.test(s) || keyValue.test(s) }
// Free-form requests about web usage belong to the agent. No natural
// language "stay offline" detector: only privacy and explicit tool settings.
const confidential =
  /(?:保密(?!机制|功能|协议|原则|政策|设置|要求|性|条款|措施|制度|技术|标准)|(?:这是|属于|我的|我们[的俩]|个人|绝对|一个|涉及)(?:私密|秘密)|(?:^|[，。！？\s])(?:私密|秘密)(?:[，。！？\s:：]|$)|仅你|只在这里|只跟你|私聊专用|别告诉|不要告诉|不能告诉|不许告诉|不要外传|别外传|请勿外传|不要公开|别公开|不得外传|不许外传|别发出去)/u
// Product capabilities and public terminology can themselves be a search
// topic. Only skip the noun in a topic phrase; keep the value checks above
// and the separate comparison with private material for the complete query.
const privateQuery = s =>
  privateMaterial(
    s.replace(
      /(?:私信|私密|保密|密码|密钥|验证码)(?=机制|政策|功能|策略|条款|标准|协议|设置|管理|工具|选项|安全|模块|认证|技术|模式|服务|使用|规则|记录|历史|隐私|删除|加密|同步|记忆|消息|聊天)/gu,
      '',
    ),
  )
export function offlineReason(text, { group = false, peer = false } = {}) {
  if (!text || (group && peer)) return ''
  const input = text
    .normalize('NFKC')
    .replace(/(?<![a-z\d._%+-])@[^\s，,。!?？]{1,24}(?=\s|，|,|。|[!?？]|$)/gi, '')
  if (confidential.test(input) || (!group && privateMaterial(input))) return '会话有保密要求'
  if (
    sensitive.test(
      input.replace(/https:\/\/[^\s"'<>，。；！？、（）【】「」]+/giu, link => (sourceURL(link) ? '' : link)),
    )
  )
    return '消息中发现疑似凭据、私人标识或本地路径'
  return ''
}
export const offline = (text, options) => !!offlineReason(text, options)
export function webNotice(reason, code, scope = 'request', more = {}) {
  return Object.assign(new Notice(reason), { network: { code, scope, ...more } })
}
export function webFailure(e) {
  if (e instanceof Notice && e.network) return e.network
  return undefined
}
export function sourceURL(s) {
  if (typeof s !== 'string' || s.length > 550 || !/^https:\/\//i.test(s)) return ''
  try {
    const url = new URL(s)
    const host = url.hostname
    if (
      url.username ||
      url.password ||
      url.port ||
      !host.includes('.') ||
      isIP(host) ||
      host.includes(':') ||
      !/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/i.test(host) ||
      /(^|\.)(localhost|local|internal|invalid|test|home|corp|lan|home\.arpa|onion|nip\.io|sslip\.io|xip\.io|localtest\.me|localhost\.direct|ngrok\.io)$/i.test(
        host,
      )
    )
      return ''
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|ref$|from$|fbclid|gclid)/i.test(key)) url.searchParams.delete(key)
      else if (!/^(q|query|id|v|p|article|lang|page|title|doi|version|year)$/i.test(key)) return ''
    }
    const fields = decodeURIComponent(url.pathname + url.search).normalize('NFKC')
    if (sensitive.test(fields) || privateMaterial(fields) || /%[\da-f]{2}|[\p{Cf}\p{Cc}]/iu.test(fields))
      return ''
    url.hash = ''
    return url.href
  } catch {
    return ''
  }
}
export function publicLinks(text) {
  return [
    ...new Set(
      (text?.match(/https:\/\/[^\s"'<>，。；！？、（）【】「」]+/gi) || [])
        .map(x => sourceURL(x.replace(/[,;.!?\])]+$/, '')))
        .filter(Boolean),
    ),
  ]
}
export function queryFor(input) {
  const s = clean(input, 201).normalize('NFKC')
  if (s.length < 2 || s.length > 160)
    throw webNotice('仅本次检索未提交。请使用 2～160 字的公开关键词。', 'query_length')
  if (/(?:https?:|file:|data:|ftp:|localhost|127\.0\.0\.1)/i.test(s))
    throw webNotice(
      '仅本次检索未提交。搜索框不收网址或本地地址，请用 read_source 读取已公开的链接。',
      'query_url',
    )
  if (
    sensitive.test(s) ||
    privateQuery(s) ||
    /^(?:token|secret|password|api[ _-]?key|passcode|身份证|住址|姓名|账号|授权码|手机号|文件路径)$/i.test(
      s,
    ) ||
    /%[\da-f]{2}|\\[ux][\da-f]{2}|&#(?:x?\d+)|\p{Cf}/iu.test(s) ||
    // An explicitly labelled modern arXiv identifier contains nine digits
    // across a dot. Do not join it into a phone-like number. Keep all other
    // checks (including private-text overlap) on the original query.
    /\d{9,}/.test(
      s
        .replace(
          /\barxiv\s*:?\s*(?:0[7-9]|[1-9]\d)(?:0[1-9]|1[0-2])\.\d{4,5}(?:v[1-9]\d{0,2})?\b/giu,
          'arXiv',
        )
        .replace(/[ ._()+-]/g, ''),
    )
  )
    throw webNotice(
      '仅本次检索未提交。关键词含疑似凭据、私人标识、路径或编码，请改用公开主题词。联网仍可用。',
      'query_sensitive',
    )
  return s
}
async function request(url, body, signal, fetcher, accept = 'application/json') {
  const combined = AbortSignal.any([signal, AbortSignal.timeout(18000)])
  let r
  try {
    r = await fetcher(url, {
      signal: combined,
      redirect: 'error',
      credentials: 'omit',
      method: body ? 'POST' : 'GET',
      headers: {
        Accept: body ? 'application/json, text/event-stream' : accept,
        'User-Agent': 'Goodhell/1.0.0 (personal desktop research client)',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    if (url === web && r.status === 429) limited(fetcher, r.headers?.get('retry-after'))
    check(r.ok, r.status === 429 ? '检索服务限流，请稍后再试。' : '检索服务返回 HTTP ' + r.status + '。')
    const reader = r.body.getReader(),
      parts = []
    let count = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      count += value.length
      if (count > 1200000) {
        await reader.cancel()
        throw new Notice('检索结果过大，请缩小范围。')
      }
      parts.push(value)
    }
    return Buffer.concat(parts).toString('utf8')
  } catch (e) {
    if (r?.body && !r.body.locked) await r.body.cancel().catch(() => {})
    signal.throwIfAborted()
    if (e instanceof Notice) throw e
    throw new Notice(combined.aborted ? '检索超时，请稍后再试。' : '暂时无法访问检索服务。')
  }
}
function parseExa(raw, fetcher) {
  let msg
  try {
    const frames = raw.split(/\r?\n/).filter(l => l.startsWith('data:'))
    msg = frames.length
      ? frames.map(line => JSON.parse(line.slice(5))).find(v => v?.result || v?.error)
      : JSON.parse(raw)
  } catch {
    throw new Notice('网页检索服务返回的格式无法识别。')
  }
  if (msg?.result?._meta?.['ai.exa/rateLimited'] === true || msg?.error?.code === 429) limited(fetcher)
  check(!msg?.error && !msg?.result?.isError, 'Exa 网页服务未能完成请求，请稍后再试。')
  check(Array.isArray(msg?.result?.content), '网页检索服务返回的格式无法识别。')
  return msg.result.content.flatMap(c =>
    typeof c.text === 'string' ? c.text.split(/\n(?=Title: [^\n]+\nURL: )/) : [],
  )
}
// Preserve usable page text locally instead of discarding the rest after
// the first tool-sized excerpt. Offsets printed by Exa refer to the remote
// response, not our cleaned local text. Never infer a missing remote length.
function webPage(text, offset) {
  const marker = text.match(/\[Showing characters[^\]]{0,260}\]/i)?.[0] || ''
  const raw = marker.replaceAll(',', '')
  const range = raw.match(/characters\s+(\d+)\s*(?:[-–—]|to)\s*(\d+)(?:\s*(?:of|\/)\s*(\d+))?/i)
  const reported = Number(range?.[3] || raw.match(/(?:of|total[: ]+)\s*(\d+)/i)?.[1] || 0)
  const hinted = Number(raw.match(/\boffset["\s:=]+(\d+)/i)?.[1] || 0)
  const end = Number(range?.[2] || 0)
  const start = Number(range?.[1] || 0)
  if (range && start !== offset && start !== offset + 1)
    throw webNotice('服务端返回了不同的起始位置，未接到旧快照。', 'range_mismatch')
  if (offset && !range) throw webNotice('服务端未确认续读位置，保留旧片段，未拼接不同版本。', 'range_missing')
  const next = hinted || end
  const remoteNext = next > offset && next - offset <= 40001 && (!reported || next < reported) ? next : null
  const body = text
    .replace(marker, '')
    .replace(/^[\s\S]*?^URL:[^\n]*\n?/m, '')
    .replace(/^(?:Published|Author|Published Date|PublishedDate):[^\n]*$/gm, '')
    .replace(/^(?:Highlights|Text|Content):[ \t]*/m, '')
    .replace(/\r\n?/g, '\n')
    .trim()
  check(body && body.length <= 64000, '未取得有效网页正文，保留原有资料。')
  return {
    body,
    remoteStart: offset,
    remoteTotal: reported > 0 ? reported : null,
    remoteNext,
    completeness: remoteNext
      ? '服务端截断'
      : reported && end >= reported
        ? '已到服务端末尾'
        : '服务端未声明是否完整',
  }
}
function articles(parts, read, offset = 0) {
  const unique = new Map()
  for (const text of parts) {
    const url = sourceURL(text.match(/^URL:\s*(\S+)/m)?.[1])
    if (!url || unique.has(url)) continue
    const title = clean(text.split('\n')[0].replace(/^(Title:|#)\s*/, ''), 180) || new URL(url).hostname
    const date = clean(text.match(/^Published: ([\d-]+)/m)?.[1], 10)
    const excerpt = clean(
      text
        .replace(/^[\s\S]*?^URL:.*$/m, '')
        .replace(/^(?:Published|Author|Highlights|Text):.*$/gm, '')
        .replace(/\[Showing characters[^\]]+\]/g, ''),
      read ? 4300 : 465,
    )
    const page = read ? webPage(text, offset) : null
    const row = { title, url, date, excerpt: page ? page.body.slice(0, 2300) : excerpt }
    if (page) Object.defineProperty(row, 'page', { value: page })
    unique.set(url, row)
  }
  return [...unique.values()].slice(0, read ? 1 : 5)
}
// Owner-written keywords only. Date filters bound Crossref's matching
// metadata. There is no title expansion, follow-up, or provider fallback.
export async function recentPapers(keywords, now, days, signal, fetcher = fetch) {
  const term = queryFor(keywords)
  check(Number.isSafeInteger(days) && days >= 1 && days <= 60, '请设置 1 到 60 天的查新范围。')
  const day = t => new Date(t).toISOString().slice(0, 10)
  const since = day(now - (days - 1) * 86400000),
    until = day(now)
  const url = new URL('https://api.crossref.org/works')
  url.searchParams.set('query.title', term)
  url.searchParams.set('filter', 'from-pub-date:' + since + ',until-pub-date:' + until)
  url.searchParams.set('rows', '12')
  url.searchParams.set('select', 'title,author,DOI,published,container-title,abstract')
  return crossrefRows(await request(url.href, null, signal, fetcher), sourceURL)
    .filter(x => x.url.startsWith('https://doi.org/'))
    .slice(0, 12)
}
export async function research(
  kind,
  input,
  signal,
  { allowed = [], fetcher = fetch, engine, remoteOffset = 0 } = {},
) {
  signal.throwIfAborted()
  check(['search', 'paper', 'read'].includes(kind), '不支持这个检索操作。')
  const isRead = kind === 'read'
  const query = isRead ? sourceURL(input) : queryFor(input)
  if (isRead) check(query && allowed.includes(query), '只能阅读本会话已给出的公开 HTTPS 链接或检索结果。')
  let sources,
    note = ''
  const get = (url, accept) => request(url, null, signal, fetcher, accept)
  const exa = async () => {
    const params = isRead
      ? {
          name: 'web_fetch_exa',
          arguments: {
            urls: [query],
            maxCharacters: 20000,
            ...(remoteOffset ? { offset: remoteOffset } : {}),
          },
        }
      : {
          name: 'web_search_exa',
          arguments: {
            query,
            numResults: 5,
            objective:
              'Find relevant, reliable original sources. Prefer official sites, primary publications and concrete evidence. Keep highlights concise.',
          },
        }
    const wait = Math.ceil(((exaCooling.get(fetcher) ?? 0) - Date.now()) / 1000)
    if (wait > 0)
      throw webNotice(
        'Exa 网页服务限流中，' + wait + ' 秒后可重试。其他搜索方式仍可用。',
        'rate_limit',
        'provider',
        { provider: 'exa', retryAfterSeconds: wait },
      )
    const raw = await request(web, { jsonrpc: '2.0', id: 1, method: 'tools/call', params }, signal, fetcher)
    return articles(parseExa(raw, fetcher), isRead, remoteOffset)
  }
  let method
  if (kind === 'paper') {
    ;({ sources, note } = await paperSearch(query, signal, { fetcher, request, sourceURL, queryFor }))
  } else if (isRead) {
    const page = wikiPage(query)
    method = page ? 'wikipedia' : 'exa'
    sources = page
      ? await readWiki(page, query, get)
      : (await exa()).map(s => Object.assign(s, { via: 'Exa' }))
  } else {
    method = searchChoice(engine)
    ;({ sources, note } = await searchWeb(method, query, signal, { get, exa, sourceURL }))
  }
  signal.throwIfAborted()
  check(sources.length > 0, '没有可核实的公开结果。换个关键词试试。')
  const result = {
    ok: true,
    ...(method ? { engine: method } : {}),
    body:
      (note ? note + '\n' : '') +
      sources
        .map(
          (s, i) =>
            i +
            1 +
            '. ' +
            (s.via ? '[' + s.via + '] ' : '') +
            s.title +
            (s.date ? ' (' + s.date + ')' : '') +
            '\n' +
            s.url +
            '\n' +
            s.excerpt,
        )
        .join('\n\n')
        .slice(0, 5800),
    sources,
  }
  if (isRead) {
    const source = sources[0]
    check(source.url === query, '返回网址和请求地址不一致，未把其他来源当成原页。')
    Object.defineProperty(result, 'page', {
      value: source.page || {
        body: source.excerpt,
        remoteStart: 0,
        remoteTotal: null,
        remoteNext: null,
        completeness: '维基百科摘要',
      },
    })
  }
  return result
}
