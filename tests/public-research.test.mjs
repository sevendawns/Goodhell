import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './harness-fixture.mjs'
import { offline, queryFor, research, sourceURL } from '../server/research.mjs'
import { overlapReason } from '../server/outbound.mjs'
import { runTool } from '../server/work.mjs'
const article = 'https://www.anthropic.com/research/components-of-agent-memory'
test('显式 arXiv 编号可作为关键词，其他数字、凭据与普通隐私检查保留', () => {
  for (const q of ['arXiv:2307.03172', '论文 arxiv 2503.12345v2 评测', 'arXiv: 2401.01234 revision'])
    assert.equal(queryFor(q), q)
  for (const q of [
    '2307.03172',
    'arxiv:2313.03172',
    'arXiv:2402.031720',
    'arXiv:2401.01010 138-1234-5678',
    'arxiv:2412.12345 token=secret',
    'arXiv:2312.12345 邮箱 user@example.org',
  ])
    assert.throws(() => queryFor(q))
})
test('a normal public https URL, product names and token budgets are not a Windows drive or private credential', () => {
  for (const input of [
    article,
    '一条论文链接 ' + article,
    '用同一账号看资料',
    'Token 预算和隐私设置',
    'AI 产品的记忆机制',
    '共享主题频道的账号设置',
    'ChatGPT memory controls and data retention',
  ]) {
    assert.equal(offline(input, { group: true }), false, input)
  }
  for (const input of [
    'Claude、Gemini 和 ChatGPT memory',
    'ChatGPT 账号管理帮助',
    'token budget in language models',
    'site:support.example.org memory retention',
    'companion AI memory updates',
  ])
    assert.equal(queryFor(input), input.normalize('NFKC'))
  for (const input of [
    '不要联网',
    '只用本地资料',
    '请勿联网',
    '仅限本地，别搜索',
    'do not search',
    'no browsing',
    '这一轮不能联网',
  ])
    assert.equal(offline(input), false, input)
  for (const input of [
    '我们不会在群里聊太过私密的东西',
    '比较产品的保密机制和私信功能',
    'token representation in attention',
    '这个 AI 官网的账号 记忆设置',
  ])
    assert.equal(offline(input, { group: true }), false, input)
  for (const input of [
    '聊天助手的私信功能',
    '记忆保密机制',
    'token representation in context models',
    'Claude 账号 记忆设置',
  ])
    assert.equal(queryFor(input), input)
  assert.equal(
    overlapReason('compression ratio', { kind: 'group' }, [], [], false, ['私聊里讨论过 compression 的效果']),
    '',
  )
  for (const input of [
    '这是我的密码：测试占位符',
    '有秘密要保密',
    String.raw`看 C:\Users\tester\Downloads`,
    'D:/work/only-local',
    '参见D:/本地',
    '联系人 demo@example.org',
    'api key syntheticabcdefghijk',
  ]) {
    assert.ok(offline(input, { group: true }), input)
  }
  for (const input of [
    '密码:xxx',
    'token=nonpublic',
    'sk-0001234',
    'authorization: x',
    '137 1234 5678',
    '密钥',
    'api key: test',
    String.raw`C:\Work\test`,
    'https://foo.example.org',
    'a@b.example',
    'api_key=abcd',
  ]) {
    assert.throws(() => queryFor(input), undefined, input)
  }
  for (const url of [
    'https://example.org/path?access_token=fake',
    'https://example.org/path?q=authorization%3Asensitive',
    'https://example.org/path?token=bad',
    'https://example.org/path?q=D%3A%2FWork',
  ]) {
    assert.equal(sourceURL(url), '')
  }
})
test('topic comparisons distinguish common group terms from marked material and private phrases', () => {
  const view = {
    kind: 'group',
    memory: [
      { text: '我在研究 Google Gemini、Claude 和 ChatGPT 的聊天记忆机制。' },
      { text: '看过 OpenAI memory 文档。自定义标本编号是蓝色橡树417。' },
      { text: '周末读书计划是整理笔记' },
    ],
  }
  for (const query of [
    'claude memory feature',
    'OpenAI ChatGPT memory updates and settings',
    'Google Gemini long term memory',
    '论文检索 聊天记忆机制',
    'AI companion apps memory',
  ]) {
    assert.equal(overlapReason(query, view), '', query)
  }
  for (const query of ['蓝 色 橡 树417', '周末读书计划是整理笔记', '蓝色橡树417 论文'])
    assert.ok(overlapReason(query, view), query)
  assert.ok(overlapReason('周末读书计划', view, [], ['周末读书计划是整理笔记']))
  assert.equal(overlapReason('聊天记忆机制', view), '')
  const marker = '白色木柜'
  assert.ok(overlapReason(marker, view, [], [], false, [marker]))
  assert.ok(
    overlapReason('木门松果', {
      kind: 'direct',
      turns: [{ text: '单号写在木门松果' }, { text: '核实别的事情' }],
    }),
  )
})
test('members receive web preferences unchanged, only a setting revokes tool access. A peer can share a public link despite reporting an outage', async ctx => {
  const f = fixture('local9', '', 2)
  ctx.after(f.cleanup)
  const {
    s,
    r,
    people: [a, b],
  } = f
  const sent = []
  const engine = async (kind, q) => {
    sent.push([kind, q])
    return { ok: true, body: 'public', sources: [] }
  }
  s.addMessage(r, 'me', '查各款聊天产品的记忆。')
  const c = f.session(a.id, r, { engine })
  const first = s.addMessage(r, b.id, '这里有个参考 ' + article)
  const read = await c.invoke('read_source', { url: article })
  assert.ok(read.ok, read.error)
  assert.ok(read.inbox.some(x => x.seq === first.seq))
  const m = s.addMessage(r, b.id, '我的搜索被拦了，我这轮不能联网，先整理 Token 预算。')
  assert.equal((await c.invoke('web_search', { query: 'Gemini memory features' })).ok, true)
  const second = f.session(a.id, r, { engine, initial: m })
  assert.equal((await second.invoke('read_source', { url: article })).ok, true)
  s.addMessage(r, 'me', '请停止，先别联网。')
  const delegated = await c.invoke('web_search', { query: 'public research' })
  assert.equal(delegated.ok, true)
  assert.ok(delegated.inbox.some(x => x.text === '请停止，先别联网。'))
  s.run('UPDATE rooms SET web=0 WHERE id=?', r.id)
  const blocked = await c.invoke('web_search', { query: 'public research' })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.network.scope, 'action')
  assert.match(blocked.error, /未开启联网/)
  assert.equal(sent.length, 4)
})
test('a request blocked locally and a provider cooldown do not disable subsequent public lookups', async ctx => {
  const f = fixture('local9', '', 1)
  ctx.after(f.cleanup)
  const {
    s,
    r,
    people: [p],
  } = f
  s.note(r.id, p.id, '个人编号是橙色花瓶567。')
  const sent = []
  const fetcher = async () => new Response('', { status: 429, headers: { 'retry-after': '120' } })
  const c = f.session(p.id, r, {
    engine: async (kind, q, signal, options) => {
      sent.push(q)
      if (q === 'examine quotas') return research('search', q, signal, { ...options, engine: 'exa', fetcher })
      return { ok: true, body: 'public' }
    },
  })
  const deny = await c.invoke('web_search', { query: '橙色花瓶567' })
  assert.equal(deny.ok, false)
  assert.equal(deny.network.scope, 'request')
  assert.match(deny.error, /仅拦截本次请求/)
  assert.deepEqual(sent, [])
  for (let i = 0; i < 2; i++) {
    const wait = await c.invoke('web_search', { query: 'examine quotas', engine: 'exa' })
    assert.equal(wait.ok, false)
    assert.equal(wait.network.scope, 'provider')
    assert.ok(wait.network.retryAfterSeconds > 60 && wait.network.retryAfterSeconds <= 120)
  }
  const retry = await c.invoke('web_search', { query: 'token budget planning', engine: 'bing' })
  assert.equal(retry.ok, true, retry.error)
  assert.ok(c.web)
  assert.equal(sent.length, 3)
  const log = s.all("SELECT args,result FROM agent_calls WHERE status='error'")
  assert(!JSON.stringify(log).includes('橙色花瓶567'))
})
test('mixed search and URL checks use the same privacy gate even when a public response has been cached', async () => {
  let count = 0
  const opts = {
    kind: 'search',
    input: '演示资料关键词',
    enabled: { web: true },
    cache: new Map(),
    view: { kind: 'group' },
    signal: AbortSignal.timeout(2000),
    engine: async () => {
      count++
      return { ok: true, body: 'Public' }
    },
  }
  await runTool(opts)
  await assert.rejects(runTool({ ...opts, privateFields: ['仅个人可见 演示资料关键词'] }), /个人记录/)
  await runTool({ ...opts, input: '文章标题' })
  assert.equal(count, 2)
})
