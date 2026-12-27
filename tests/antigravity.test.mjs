import assert from 'node:assert/strict'
import test from 'node:test'
import { agyFailure, agyModels, agyQuotas, quotaForModel } from '../server/antigravity.mjs'
import { Models } from '../server/providers.mjs'
import { fixture } from './harness-fixture.mjs'
import { Chat } from '../server/chat.mjs'
import { chooseGemini } from '../server/harness/gemini-model.mjs'
import review from '../server/context/review.schema.json' with { type: 'json' }
import speech from '../server/speech.schema.json' with { type: 'json' }
import { agySpec } from '../server/harness/acp.mjs'

const gem = 'gemini-4-neon-high',
  claude = 'claude-sonnet-5-5-medium'
const group = (name, tag, left = 1) => ({
  name,
  buckets: ['weekly', '5h'].map((window, i) => ({
    window,
    id: tag + '-' + window,
    remaining_fraction: i ? 1 : left,
    reset_time: '2026-12-31T12:00:00Z',
  })),
})
const snapshot = (...groups) => agyQuotas({ command: { data: { groups } } })
const google = group('Gemini Models', 'gemini', 0)
const third = group('Claude and GPT models', '3p', 0.364)
const claudeOptions = level => [
  { id: 'model', currentValue: 'claude-sonnet-5-5', options: [{ value: 'claude-sonnet-5-5' }] },
  { id: 'thought_level', currentValue: level, options: [{ value: 'medium' }, { value: 'high' }] },
]

test('Antigravity dynamic catalog accepts Claude and Gemini, ignores unrelated entries and requires an exact match', async t => {
  const found = agyModels(
    [
      'Models',
      'gemini-4-neon-high    Gemini Neon',
      'claude-sonnet-5-5-medium   Claude Sonnet 5.5 (Medium)',
      'claude-sonnet-5-5-medium Duplicate',
      'gpt-private Other',
      'anthropic/op Wrong',
    ].join('\n'),
  )
  assert.deepEqual(
    found.map(m => m.id),
    [gem, claude],
  )
  const f = fixture('agy', claude, 1)
  const m = new Models(f.s)
  t.after(() => {
    m.close()
    f.cleanup()
  })
  let checks = 0
  m.loadAntigravity = async () => {
    checks++
    return found
  }
  m.endpoint = () => assert.fail('no API fallback')
  await Promise.all([m.requireAgyModel(claude), m.requireAgyModel(claude)])
  await assert.rejects(() => m.requireAgyModel('claude-absent'), /没有这个 Claude 型号/)
  await assert.rejects(() => m.requireAgyModel('anthropic/claude'), /目录/)
  assert.equal(checks, 1)
  const args = agySpec({ model: claude, agyRoot: f.dir }).args
  assert.equal(JSON.parse(args[args.indexOf('--settings') + 1]).useG1Credits, false)
})
test('one account read yields different decisions for each model family; missing or ambiguous windows fail closed', async t => {
  const f = fixture('agy', claude, 1)
  const m = new Models(f.s)
  t.after(() => {
    m.close()
    f.cleanup()
  })
  let loads = 0
  m.loadQuota = async () => {
    loads++
    return { ...snapshot(google, third), updated: 99 }
  }
  const [g, c, account] = await Promise.all([
    m.quota('agy', false, gem),
    m.quota('agy', false, claude),
    m.quota('agy', true),
  ])
  assert.equal(loads, 1)
  assert(g.blocked && !c.blocked)
  assert.equal(c.windows[0].remaining, 36.4)
  assert.equal(c.updated, 99)
  assert.equal(account.groups.gemini.windows[1].minutes, 300)
  for (const groups of [
    [google],
    [google, third, third],
    [google, group('other models', '3p')],
    [google, group('Claude Gemini', '3p')],
    [google, group('Claude', '3p', null)],
  ]) {
    assert.throws(() => quotaForModel(snapshot(...groups), claude), /未返回 Claude/)
  }
  const reverse = snapshot(group('Gemini', 'gemini'), group('Claude and GPT models', '3p', 0))
  assert.equal(quotaForModel(reverse, claude).blocked, true)
  assert.equal(quotaForModel(reverse, gem).blocked, false)
})
test('Claude model change is not inferred from an empty ACP acknowledgment', async () => {
  const session = {
    sessionId: 'test',
    models: { currentModelId: gem, availableModels: [{ modelId: claude }] },
  }
  const choose = async (m, args) => {
    assert.equal(m, 'session/set_model')
    assert.equal(args.modelId, claude)
    return {}
  }
  await assert.rejects(() => chooseGemini(session, claude, choose), /未确认/)
  await assert.rejects(
    () => chooseGemini(session, claude, async () => ({ configOptions: claudeOptions('high') })),
    /未确认/,
  )
  const seen = []
  await chooseGemini(session, claude, choose, {
    latest: () => claudeOptions('medium'),
    trace: (k, v) => seen.push(v),
  })
  assert.deepEqual(seen, [['modelId', claude]])
})
test('a blocked Claude group prevents a native turn without charging or switching channel', async t => {
  const f = fixture('agy', claude, 1)
  const {
    s,
    r,
    people: [p],
  } = f
  const m = new Models(s)
  const c = new Chat(s, m, () => {})
  t.after(() => {
    c.shutdown()
    m.close()
    f.cleanup()
  })
  let ran = 0
  c.hub.driver =
    m.reply =
    m.endpoint =
      () => {
        ran++
        throw new Error('must not reach model')
      }
  m.loadQuota = async () => snapshot(group('Gemini', 'gemini'), group('Claude', '3p', 0))
  s.addMessage(r, 'me', '合成连通测试')
  await c.run(r.id, p.id, true)
  assert.equal(ran, 0)
  assert.deepEqual(s.counts(), [])
  assert.equal(s.one('select count(*) n from usage_log').n, 0)
  assert.match(s.one('select detail from agent_runs').detail, /额度/)
})
test('Antigravity review outputs omit empty enums, stay silent and report sanitized failure categories', () => {
  const check = value => {
    if (!value || typeof value !== 'object') return
    if (value.enum) assert.ok(value.enum.every(x => typeof x !== 'string' || x.length > 0))
    for (const part of Object.values(value)) check(part)
  }
  check(review)
  check(speech)
  assert.deepEqual(review.required, ['action', 'changes'])
  assert.deepEqual(review.properties.action.enum, ['listen'])
  assert.equal(review.properties.message, undefined)
  const schema = agyFailure(gem, true, {
    error: 'HTTP 400 InvalidArgument properties[message].enum[0]: cannot be empty. INTERNAL_TEST',
  })
  assert.match(schema, /记忆整理.*输出格式/)
  assert.doesNotMatch(schema, /登录|额度|INTERNAL_TEST/)
  assert.match(agyFailure(claude, false, 'RESOURCE_EXHAUSTED'), /Claude.*额度/)
  assert.match(agyFailure(gem, false, 'code 401'), /登录/)
  assert.doesNotMatch(agyFailure(gem, false, 'unknown INTERNAL_TEST'), /INTERNAL_TEST/)
})

test('十分钟内复用同账号窗口，过期查询并发合并，网络异常不覆盖真值，退避期间已有新快照则不再重复查询', async t => {
  const f = fixture('agy', claude, 1)
  const m = new Models(f.s)
  t.after(() => {
    m.close()
    f.cleanup()
  })
  t.mock.timers.enable({ apis: ['Date'], now: 1893500000000 })
  let reads = 0
  m.loadQuota = async p => {
    reads++
    if (reads === 3) throw new Error('transient')
    return p === 'agy'
      ? { ...snapshot(google, third), updated: Date.now() }
      : { windows: [{ remaining: 61 }], updated: Date.now() }
  }
  const initial = await m.quota('agy', false, gem)
  t.mock.timers.tick(599999)
  assert.equal((await m.quota('agy', false, claude)).updated, initial.updated)
  assert.equal((await m.quota('agy', false, claude)).blocked, false)
  assert.equal(initial.blocked, true)
  assert.equal(reads, 1)
  await m.quota('codex')
  assert.equal(reads, 2)
  t.mock.timers.tick(1)
  await assert.rejects(m.quota('agy', false, gem), /transient/)
  const failed = Date.now()
  t.mock.timers.tick(15100)
  const [a, b] = await Promise.all([m.quota('agy', true, gem, failed), m.quota('agy', true, claude, failed)])
  assert.equal(a.updated, b.updated)
  assert.equal(reads, 4)
  t.mock.timers.tick(1000)
  assert.equal((await m.quota('agy', true, claude, failed)).updated, b.updated)
  assert.equal(reads, 4)
  await m.quota('agy', true, claude)
  assert.equal(reads, 5)
  await m.quota('codex')
  assert.equal(reads, 5)
  const ctrl = new AbortController()
  ctrl.abort()
  await assert.rejects(m.quotaForAction('agy', gem, ctrl.signal), { name: 'AbortError' })
  assert.equal(reads, 5)
})
