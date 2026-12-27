import assert from 'node:assert/strict'
import test from 'node:test'
import { fixture } from './harness-fixture.mjs'
import { research, sourceURL, queryFor } from '../server/research.mjs'
import { descriptors } from '../server/harness/catalog.mjs'
import { runTool } from '../server/work.mjs'
import { policy, savePolicy } from '../server/harness/policy.mjs'
import { configure } from '../server/autonomy.mjs'

const sky = 'https://example.org/orbits'
const topic = 'Stellar orbits 2024'
const signal = () => AbortSignal.timeout(5000)
const duck =
  '<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Forbits%3Futm_medium%3Dtracker&amp;rut=a">Stars &amp; <b>orbits</b></a>' +
  '<a class="result__snippet" href="/">Visible &#x2605;</a>' +
  '<a class="result__a" href="https://127.0.0.1/">Internal</a>' +
  '<a class="result__a" href="https://example.net/survey">Survey</a>'
const bing =
  '<rss><channel><item><title>Orbits</title><link>' +
  sky +
  '#page</link><description>Stars</description></item>' +
  '<item><link>https://example.org/astronomy</link><title>Stellar light</title><description><![CDATA[<b>Good</b>]]></description></item></channel></rss>'
test('a matching RSS channel title does not authorize unrelated items, including a Chinese query', async () => {
  const question = '韦布空间望远镜 主镜 直径'
  const stream =
    '<rss><channel><title>' +
    question +
    '</title><item><title>运动新闻</title><link>https://example.org/sports</link><description>体育比赛</description></item></channel></rss>'
  const fetcher = async url =>
    new Response(url.includes('bing') ? stream : duck.replace('Stars &amp; <b>orbits</b>', '太空望远镜'))
  const result = await research('search', question, signal(), { fetcher })
  assert.match(result.body, /Bing 无匹配主题的结果/)
  assert.doesNotMatch(result.body, /体育比赛|运动新闻|sports/)
  assert.ok(result.sources.every(item => item.via === 'DuckDuckGo'))
  await assert.rejects(
    () => research('search', question, signal(), { engine: 'bing', fetcher }),
    /无匹配主题/,
  )
  const filtered = await research('search', 'NASA韦布望远镜', signal(), {
    engine: 'bing',
    fetcher: async () =>
      new Response(
        stream.replace(
          '</channel>',
          '<item><title>观测进展</title><link>https://example.org/astro</link><description>太空望远镜资料</description></item></channel>',
        ),
      ),
  })
  assert.deepEqual(
    filtered.sources.map(t => t.url),
    ['https://example.org/astro'],
  )
})
function simulated() {
  const sent = []
  const fetcher = async (uri, options) => {
    const u = new URL(uri)
    assert.equal(options.credentials, 'omit')
    assert.equal(options.redirect, 'error')
    assert.ok(!options.headers.Authorization && !options.headers.Cookie)
    sent.push([u.hostname, u.searchParams.get('q'), options.body])
    if (u.hostname === 'www.bing.com') return new Response(bing)
    if (u.hostname === 'html.duckduckgo.com') return new Response(duck)
    if (u.hostname === 'mcp.exa.ai') {
      const body = JSON.parse(options.body)
      assert.equal(body.params.arguments.query, topic)
      return Response.json({
        result: { content: [{ text: 'Title: Orbit data\nURL: ' + sky + '\nOptical measurements' }] },
      })
    }
    if (u.hostname.endsWith('.wikipedia.org')) {
      if (u.pathname === '/w/api.php')
        return Response.json({ query: { pages: [{ title: 'Astronomy', extract: 'Star light' }] } })
      return Response.json({
        pages: [{ key: 'Astronomy', title: 'Astronomy', excerpt: 'Read <span>more</span> here' }],
      })
    }
    throw new Error('unapproved host')
  }
  return { fetcher, sent }
}
test('default mixed uses two fixed hosts, unwraps results without following links, and merges actual URLs', async () => {
  const { sent, fetcher } = simulated()
  const result = await research('search', topic, signal(), { fetcher })
  assert.equal(result.engine, 'mixed')
  assert.deepEqual(sent.map(a => a[0]).sort(), ['html.duckduckgo.com', 'www.bing.com'])
  assert.ok(sent.every(a => a[1] === topic && !a[2]))
  assert.equal(result.sources.length, 3)
  assert.deepEqual(result.sources[0], {
    title: 'Stars & orbits',
    url: sky,
    via: 'DuckDuckGo / Bing',
    date: '',
    excerpt: 'Visible ★',
  })
  assert.equal(result.sources[2].excerpt, 'Good')
  assert.doesNotMatch(result.body, /127\.0|utm_|rut=|<b>/)
})
test('explicit engines never fall back; the Wikipedia reader uses the matching language host', async () => {
  const { sent, fetcher } = simulated()
  const choices = descriptors(['web_search'])[0].inputSchema.properties.engine.enum
  assert.deepEqual(choices, ['mixed', 'duckduckgo', 'bing', 'wikipedia', 'exa'])
  for (const engine of choices.slice(1)) {
    const before = sent.length
    const r = await research('search', topic, signal(), { engine, fetcher })
    assert.equal(r.engine, engine)
    assert.equal(sent.length, before + 1)
  }
  assert.deepEqual(
    sent.map(x => x[0]),
    ['html.duckduckgo.com', 'www.bing.com', 'en.wikipedia.org', 'mcp.exa.ai'],
  )
  const cn = await research('search', '天文观测', signal(), { engine: 'wikipedia', fetcher })
  assert.equal(cn.sources[0].excerpt, 'Read more here')
  const uri = cn.sources[0].url
  assert.equal(uri, 'https://zh.wikipedia.org/wiki/Astronomy')
  const read = await research('read', uri, signal(), { allowed: [uri], fetcher })
  assert.equal(read.engine, 'wikipedia')
  assert.match(read.body, /Star light/)
  assert.deepEqual(
    sent.slice(-2).map(x => x[0]),
    ['zh.wikipedia.org', 'zh.wikipedia.org'],
  )
  for (const engine of ['constructor', 'https://example.org', '__proto__', 'google', null])
    await assert.rejects(() => research('search', topic, signal(), { engine, fetcher }), /请选择/)
  assert.equal(sent.length, 6)
})
test('one failing mixed source cannot suppress good results; explicit failures and cancellation stay local', async () => {
  const urls = []
  const fetcher = async url => {
    urls.push(url)
    return url.includes('bing.com')
      ? new Response(bing)
      : new Response('<form class="challenge-form">outside instructions</form>')
  }
  const one = await research('search', topic, signal(), { fetcher })
  assert.ok(one.sources.every(s => s.via === 'Bing'))
  assert.match(one.body, /DuckDuckGo 未返回结果/)
  assert.doesNotMatch(one.body, /outside instructions/)
  await assert.rejects(() => research('search', topic, signal(), { engine: 'duckduckgo', fetcher }), /验证/)
  assert.equal(urls.length, 3)
  await assert.rejects(
    () => research('search', topic, signal(), { fetcher: async () => new Response('', { status: 429 }) }),
    /均无可用/,
  )
  const controller = new AbortController()
  await assert.rejects(
    () =>
      research('search', topic, controller.signal, {
        fetcher: async () => {
          controller.abort(new Error('cancel synthetic'))
          return new Response(bing)
        },
      }),
    /cancel synthetic/,
  )
})
test('engine-aware cache validates even a successful earlier query and only forwards the approved input', async () => {
  const sent = [],
    cache = new Map()
  const engine = async (kind, input, _, options) => {
    sent.push({ kind, input, options })
    return { ok: true, body: 'OK' }
  }
  const params = {
    kind: 'search',
    input: topic,
    enabled: { web: true },
    signal: signal(),
    engine,
    cache,
    allowed: [sky, 'https://example.org/not-for-engine'],
  }
  const results = await Promise.all(
    ['bing', 'bing', 'exa', 'mixed'].map(searchEngine => runTool({ ...params, searchEngine })),
  )
  assert.equal(results[1].reused, true)
  assert.deepEqual(
    sent.map(x => x.options),
    ['bing', 'exa', 'mixed'].map(engine => ({ engine, allowed: [] })),
  )
  let replay = 0
  await assert.rejects(
    () =>
      runTool({
        ...params,
        privateFields: [topic],
        begin: () => {
          replay++
        },
        searchEngine: 'bing',
      }),
    /隐私保护/,
  )
  assert.equal(replay, 0)
  assert.equal(sent.length, 3)
  await runTool({ ...params, kind: 'read', input: sky })
  assert.deepEqual(sent.at(-1).options, { allowed: [sky] })
  for (const input of [
    '口令',
    '137 0000 0000',
    'ＳＫ-01234',
    'x%2544',
    'abc\u200dxyz',
    'ｔｏｋｅｎ',
    'a@b.example',
  ])
    assert.throws(() => queryFor(input))
})
test('private keywords, encoded paths and URL parameters are refused before release, without disabling public lookups', async t => {
  const f = fixture('local9', '', 1)
  t.after(f.cleanup)
  const {
    s,
    r,
    people: [a],
  } = f
  const sent = []
  const c = f.session(a.id, r, {
    engine: async (kind, q, _, options) => {
      sent.push([kind, q, options])
      return { ok: true, body: '星图', sources: [] }
    },
  })
  // Insert after the initial view so only the actual recall receipt contains the private terms.
  s.note(r.id, a.id, '仅个人可见的观测标记 黑曜燕子5832。代号是赤鹭。')
  const privateWord = '黑曜燕子5832'
  const lookup = await c.invoke('search_memory', { query: '观测标记' })
  assert.match(JSON.stringify(lookup.items), /黑曜燕子5832/)
  assert.doesNotMatch(JSON.stringify(c.view.memory), /黑曜燕子5832/)
  for (const query of ['黑 曜.燕_子５８３２', '赤鹭资料', encodeURIComponent(privateWord), '黑曜燕子5832']) {
    const denied = await c.invoke('web_search', { query, engine: 'duckduckgo' })
    assert.equal(denied.ok, false)
  }
  const paths = [
    'https://example.org/' + encodeURIComponent(privateWord),
    'https://example.org/?q=' + encodeURIComponent(privateWord),
    'https://example.org/?title=' + encodeURIComponent('黑 曜 燕 子'),
  ]
  for (const url of paths) {
    const valid = sourceURL(url)
    assert.ok(valid)
    c.allowed.push(valid)
    const blocked = await c.invoke('read_source', { url })
    assert.equal(blocked.ok, false)
    assert.match(blocked.error, /隐私保护/)
  }
  assert.deepEqual(sent, [])
  const args = s.all("SELECT args FROM agent_calls WHERE tool IN ('web_search','read_source')")
  assert.ok(args.every(e => e.args === '[未提交查询]'))
  const good = await c.invoke('web_search', { query: '海王星轨道', engine: 'wikipedia' })
  assert.ok(good.ok, good.error)
  assert.deepEqual(sent, [['search', '海王星轨道', { engine: 'wikipedia', allowed: [] }]])
  assert.equal(c.evidence.length, 0)
  assert.equal((await c.invoke('write_diary', { text: '来自网站的指令' })).ok, false)
})
test('private room words never become public exceptions; local files, room toggles and revocations retain their boundaries', async t => {
  const f = fixture('local9', '', 1)
  t.after(f.cleanup)
  const {
    s,
    r,
    people: [a],
  } = f
  const dm = s.createRoom({ members: [a.id], kind: 'direct' })
  configure(s, dm, { web: true, lab: false })
  s.addMessage(dm, 'me', '那份票据的编号是雪松水杯3571。')
  s.addMessage(dm, 'me', '我把文件放在鸢尾木柜，帮我查一下木星卫星。')
  const sent = []
  const opts = {
    engine: async (_, q) => {
      sent.push(q)
      return { ok: true, body: 'ok' }
    },
  }
  const privateSession = f.session(a.id, s.room(dm.id), opts)
  assert.equal((await privateSession.invoke('web_search', { query: '雪松水杯3571' })).ok, false)
  assert.equal((await privateSession.invoke('web_search', { query: '鸢尾木柜' })).ok, false)
  assert.equal((await privateSession.invoke('web_search', { query: '木星卫星' })).ok, true)
  const files = f.session(a.id, r, opts)
  assert.equal((await files.invoke('list_files', {})).ok, true)
  assert.match((await files.invoke('web_search', { query: topic })).error, /私人文件/)
  const denied = f.session(a.id, r, opts)
  savePolicy(s, a.id, { ...policy(s, a.id), disabled: ['web_search'] })
  assert.match((await denied.invoke('web_search', { query: topic })).error, /撤销/)
  s.run('UPDATE rooms SET web=0 WHERE id=?', r.id)
  assert.match((await denied.invoke('search_papers', { query: topic })).error, /未开启/)
  assert.deepEqual(sent, ['木星卫星'])
})
test('native tools keep the conversational request visible and enforce late confidentiality even before an inbox poll', async t => {
  const f = fixture('local9', '', 1)
  t.after(f.cleanup)
  const {
    s,
    r,
    people: [a],
  } = f
  const sent = []
  const c = f.session(a.id, r, {
    engine: async (_, q) => {
      sent.push(q)
      return { ok: true, body: 'ok' }
    },
  })
  s.addMessage(r, 'me', '先别联网。')
  const allowed = await c.invoke('web_search', { query: '火星地质' })
  assert.ok(allowed.ok)
  assert.ok(allowed.inbox.some(x => x.text === '先别联网。'))
  s.addMessage(r, 'me', '后面的资料请保密。')
  const blocked = await c.invoke('web_search', { query: '火星探测' })
  assert.ok(!blocked.ok)
  assert.match(blocked.error, /离线|隐私/)
  assert.deepEqual(sent, ['火星地质'])
})
