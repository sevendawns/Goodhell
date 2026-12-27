import test from 'node:test'
import assert from 'node:assert/strict'
import { recordEffort } from '../server/harness/reasoning.mjs'
import { fixture, streamResponse } from './harness-fixture.mjs'
import {
  agyReport,
  agyWindow,
  streamUsage,
  normalizeUsage,
  deepPeak,
  costFor,
  meter,
  reportUsage,
} from '../server/usage.mjs'
import { codexResult } from '../server/codex.mjs'
import { Models } from '../server/providers.mjs'
import { Chat } from '../server/chat.mjs'
import { Notice } from '../server/store.mjs'
import { savePolicy } from '../server/harness/policy.mjs'
const peak = Date.parse('2026-12-25T03:59:59Z'),
  quiet = Date.parse('2026-12-26T08:10:10Z')
const api = { prompt_tokens: 1200, completion_tokens: 80, prompt_cache_hit_tokens: 1000, total_tokens: 1280 }
const open = (t, ...opts) => {
  const f = fixture(...opts)
  t.after(f.cleanup)
  return f
}
test('DeepSeek official time bands use UTC and Chinese calendar independent of desktop locale', () => {
  assert.ok(deepPeak(peak))
  for (const v of [
    '2026-12-26T09:00Z',
    '2026-12-25T04:00Z',
    '2026-12-25T10:00Z',
    '2027-02-05T01:00Z',
    '2026-10-01T07:00Z',
    '2027-09-15T06:00Z',
  ])
    assert.equal(deepPeak(Date.parse(v)), false, v)
  for (const v of ['2026-12-25T01:00Z', '2026-12-25T06:00Z', '2026-12-28T09:59Z'])
    assert.ok(deepPeak(Date.parse(v)), v)
  const priced = when => costFor('deepseek', 'deepseek-flash', normalizeUsage(api), when)
  assert.deepEqual(priced(peak), { nano: 162000, yuan: 1080000, band: '高峰' })
  assert.deepEqual(priced(quiet), { nano: 81000, yuan: 540000, band: '低峰' })
  assert.equal(costFor('deepseek', 'deepseek-flash', { total: 40 }, peak), null)
  assert.equal(costFor('custom', 'deepseek-flash', normalizeUsage(api), peak), null)
  assert.equal(costFor('agy', 'gemini-4-neon', normalizeUsage(api), peak), null)
  assert.equal(costFor('codex', 'gpt-6.3-astra', normalizeUsage(api), peak), null)
})
test('API streaming totals merge snapshots exactly once, including Anthropic input and cache', async () => {
  const stream = (...data) => data.map(obj => 'data: ' + JSON.stringify(obj))
  const a = streamUsage(stream({ usage: api }, { usage: api }), 'deepseek')
  assert.deepEqual(a, normalizeUsage(api))
  const b = streamUsage(
    stream(
      {
        message: {
          usage: {
            input_tokens: 115,
            output_tokens: 1,
            cache_read_input_tokens: 20,
            cache_creation_input_tokens: 5,
          },
        },
      },
      { usage: { output_tokens: 3 } },
      { usage: { output_tokens: 9 } },
    ),
    'anthropic',
  )
  assert.deepEqual(b, { input: 140, output: 9, total: 149, cached: 20, written: 5, longWrite: 0 })
  assert.equal(costFor('anthropic', 'claude-sonnet-4-6', b, peak).nano, 504750)
  assert.equal(
    streamUsage((await streamResponse({ system: 'yes' }, 1).text()).split('\n'), 'anthropic').total,
    16,
  )
  assert.equal(streamUsage((await streamResponse({}, 1).text()).split('\n'), 'deepseek').total, 18)
  assert.equal(streamUsage(['data: [DONE]'], 'deepseek'), undefined)
  assert.deepEqual(normalizeUsage({ total_tokens: 9, prompt_tokens: 12, completion_tokens: 8 }), { total: 9 })
  assert.equal(normalizeUsage({ total_tokens: -1 }), undefined)
})
test('Codex JSON mode selects only final public response and reports input, cache, output once', () => {
  const out = []
  const value = codexResult(
    [
      JSON.stringify({ type: 'thread.started' }),
      JSON.stringify({ type: 'item.completed', item: { type: 'reasoning', text: 'hidden content' } }),
      JSON.stringify({
        type: 'item.completed',
        item: { type: 'agent_message', text: '{"action":"listen","message":""}' },
      }),
      JSON.stringify({
        type: 'turn.completed',
        usage: {
          input_tokens: 6150,
          cached_input_tokens: 5700,
          output_tokens: 61,
          reasoning_output_tokens: 25,
        },
      }),
    ].join('\n'),
    u => out.push(normalizeUsage(u)),
  )
  assert.equal(JSON.parse(value).action, 'listen')
  assert.equal(out.length, 1)
  assert.equal(out[0].total, 6211)
  assert.equal(out[0].cached, 5700)
  assert.equal(codexResult('broken\n{"type":"turn.failed"}'), '')
})
test('Antigravity ignores blank session limits and distinguishes active model usage from the account counter', () => {
  assert.equal(agyWindow({ used: 0, size: 1048576 }), undefined)
  assert.equal(agyWindow({ used: 35000, size: 8192 }), undefined)
  assert.equal(agyWindow({ used: 80, size: '65536' }), undefined)
  assert.equal(agyWindow('Context: 0 / 1,048,576 tokens'), undefined)
  assert.equal(agyWindow('Weekly: 10 / 512,000'), undefined)
  assert.deepEqual(agyWindow('- **Context:** 16,192 / 32,768 tokens (49%)\n- Total tokens: 901,245'), {
    used: 16192,
    size: 32768,
    source: 'Antigravity ACP',
  })
  assert.equal(agyWindow({ used: 3800, size: 65536 }).used, 3800)
})
test('Antigravity headless and /usage separate total tokens from thinking, occupancy, and account quota', () => {
  assert.equal(
    agyReport('- Context: 16 / 1048576 tokens (0%)\n- Total tokens: 31,904\nWeekly: 40%').total,
    31904,
  )
  assert.equal(agyReport('Context: 16 / 1048576 tokens (0%)'), undefined)
  assert.equal(agyReport('- Total tokens: 0'), undefined)
  assert.equal(
    normalizeUsage(
      {
        input_tokens: 10418,
        output_tokens: 589,
        thinking_tokens: 551,
        cache_read_tokens: 8113,
        total_tokens: 11007,
      },
      'agy',
    ).total,
    11007,
  )
})
test('meter isolates simultaneous people, changed providers, missing counters and historic totals', t => {
  const {
    s,
    people: [a, b],
    r,
    session,
  } = open(t)
  const c = session(a.id)
  s.run('UPDATE agent_runs SET requests=1,reserved=18000 WHERE id=?', c.run)
  const m = meter(s, a, 'native', c.run, 18000)
  m(api)
  m(api)
  m({ total: 200 })
  m({ context: 71000 })
  const g = meter(s, { ...b, provider: 'agy', model: 'gemini-test' })
  recordEffort(s, g.id, { scene: 'review', requested: 'high', model: 'gemini-test' }, 'ACP', 'high')
  g({ context: 22060 })
  g({ context: 12000 })
  meter(
    s,
    { ...a, provider: 'codex', model: 'test' },
    'light',
    null,
    0,
    Date.now() - 20 * 86400000,
  )({ inputTokens: 9890, cachedInputTokens: 9500, outputTokens: 30, totalTokens: 9920 })
  const old = (actor, provider, tokens, requests) =>
    s.run(
      "INSERT INTO agent_runs(room,actor,provider,model,adapter,event,status,requests,tokens,started) VALUES(?,?,?,'old','test','message','ok',?,?,?)",
      r.id,
      actor,
      provider,
      requests,
      tokens,
      Date.now(),
    )
  old(a.id, 'deepseek', 75000, 4)
  old(b.id, 'agy', 18000, 1)
  old(b.id, 'codex', 19000, 1)
  s.run('INSERT INTO calls VALUES(?,?,?)', s.day(), 'deepseek', 9)
  const { rows, historical } = reportUsage(s, 7)
  assert.equal(rows.length, 5)
  const deep = rows.find(x => x.provider === 'deepseek' && x.model !== 'old')
  assert.equal(deep.tokens, 1280)
  assert.equal(deep.reserved, 18000)
  assert.equal(deep.reference, null)
  assert.equal(s.one('SELECT tokens FROM agent_runs WHERE id=?', c.run).tokens, 1280)
  const legacy = rows.find(x => x.provider === 'deepseek' && x.model === 'old')
  assert.equal(legacy.reference, 75000)
  assert.equal(legacy.tokens, null)
  assert.equal(legacy.nano, null)
  assert.equal(rows.find(x => x.model === 'gemini-test').reference, 22060)
  assert.deepEqual(rows.find(x => x.model === 'gemini-test').efforts, [
    {
      scene: 'review',
      requested: 'high',
      source: 'ACP',
      confirmed: 'high',
      requests: 1,
      tokens: null,
      missing: 1,
    },
  ])
  assert(!deep.efforts)
  assert.equal(rows.find(x => x.provider === 'codex').tokens, 19000)
  assert.equal(historical[0].n, 4)
  assert.equal(reportUsage(s, 0).rows.length, 6)
  g({ totalTokens: 34000 })
  assert.equal(reportUsage(s, 7).rows.find(x => x.model === 'gemini-test').efforts[0].tokens, 34000)
  assert.equal(reportUsage(s, 7).rows.find(x => x.model === 'gemini-test').reference, null)
  assert.ok(!JSON.stringify(reportUsage(s, 7)).includes(a.prompt))
})
test('light and native route record requests even when no text is sent; transient light errors persist per room only', async t => {
  const {
    s,
    people: [a],
    r,
  } = open(t, 'agy', 'gemini-helium-high', 1)
  const chat = new Chat(
    s,
    {
      reply: () => {
        throw new Notice('模型连接未完成。')
      },
    },
    () => {},
  )
  t.after(() => chat.shutdown())
  s.addMessage(r, 'me', 'synthetic private content')
  chat.hub.driver = async c => {
    c.bill()
    c.usage({ context: 1450 })
    c.usage({ total: 3256 })
    c.usage({ total: 3256 })
  }
  await chat.run(r.id, a.id)
  assert.equal(reportUsage(s, 1).rows[0].tokens, 3256)
  savePolicy(s, a.id, { mode: 'light' })
  await chat.run(r.id, a.id)
  chat.states.clear()
  const fault = s.one('SELECT * FROM action_faults WHERE actor=? AND room=?', a.id, r.id)
  assert.equal(fault.reason, '模型连接未完成。')
  assert.ok(!JSON.stringify(fault).includes('synthetic private'))
  const other = s.createRoom({ members: [a.id], kind: 'direct' })
  assert.equal(s.all('SELECT * FROM action_faults WHERE room=?', other.id).length, 0)
})
test('light API meters returned counters and balance is a separate read-only operation using the fixed host', async t => {
  const {
    s,
    people: [p],
    r,
  } = open(t)
  const models = new Models(s)
  t.after(() => models.close())
  const paths = []
  models.endpoint = async () => ({ url: 'https://api.deepseek.com', headers: {} })
  const original = globalThis.fetch
  t.after(() => (globalThis.fetch = original))
  globalThis.fetch = async (url, init) => {
    paths.push([url, init.method])
    if (url.endsWith('balance'))
      return Response.json({
        balance_infos: [
          { currency: 'CNY', total_balance: '17.69', test: 'not forwarded' },
          { currency: 'X', total_balance: 'bad' },
        ],
      })
    return Response.json({ usage: api, choices: [{ message: { content: 'ok' } }] })
  }
  assert.equal(await models.reply(p, 's', 'x', AbortSignal.timeout(2000), r.id), 'ok')
  assert.equal(s.counts()[0].total, 1)
  assert.equal(reportUsage(s, 7).rows[0].tokens, 1280)
  assert.deepEqual((await models.deepBalance()).balances, [{ currency: 'CNY', value: '17.69' }])
  assert.equal(s.counts()[0].total, 1)
  assert.deepEqual(paths, [
    ['https://api.deepseek.com/chat/completions', 'POST'],
    ['https://api.deepseek.com/user/balance', 'GET'],
  ])
  models.endpoint = async () => ({ url: 'https://example.org', headers: {} })
  await assert.rejects(() => models.deepBalance(), /官方/)
  assert.equal(paths.length, 2)
})
test('concurrent Gemini account checks share the in-flight request and failures do not poison future reads', async t => {
  const { s } = open(t)
  const m = new Models(s)
  t.after(() => m.close())
  let n = 0
  m.loadQuota = async () => {
    if (++n === 1) throw new Notice('测试断线')
    return { blocked: false }
  }
  const results = await Promise.allSettled([m.quota('agy'), m.quota('agy')])
  assert.ok(results.every(x => x.status === 'rejected'))
  assert.equal(n, 1)
  assert.equal((await m.quota('agy')).blocked, false)
  assert.equal(n, 2)
})
