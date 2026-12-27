// Runs a real local OpenCode ACP process. Its only model endpoint is an
// in-process fixture. It cannot use an API key or official subscription.
import assert from 'node:assert/strict'
import { streamResponse } from './harness-fixture.mjs'
import { setup } from './lab-fixture.mjs'
import { Research } from '../server/lab/runner.mjs'
import { Chat } from '../server/chat.mjs'
import { budget } from '../server/lab/limits.mjs'
import { requireTopic } from '../server/lab/core.mjs'
import { drive } from '../server/harness/adapter.mjs'
import { savePolicy } from '../server/harness/policy.mjs'
const {
  s,
  t,
  people: [p],
  a,
  cleanup,
} = setup({ after() {} }, { count: 1, provider: 'deepseek', model: 'deepseek-flash' })
savePolicy(s, a, { mode: 'native', cents: 20, dailyCents: 300, settleFlash: true })
const deny = () => assert.fail('no external transport')
const chat = new Chat(s, { endpoint: deny, reply: deny }, () => {}, { semantic: false })
let now = Date.now()
const runner = new Research(s, chat, { now: () => now })
const results = []
const idea = ['lab_finding', { kind: '想法', title: '两条同义更正', body: '检查第二条更正是否改变了目标。' }]
const tools = [
  idea,
  ['lab_board', {}],
  ['lab_notebook', { kind: '计划', text: '计入无效更正。' }],
  ['search_research', { query: '两条同义更正' }],
  ['lab_trial', { title: '对照', code: 'print(data[0]+1)', input: '[2]' }],
  ['lab_board', { kind: '实验' }],
  ['get_context_status', {}],
  ['lab_board', {}],
  ['lab_board', { kind: '实验' }],
  ['lab_board', {}],
  ['lab_board', {}],
  ['lab_board', {}],
  ['lab_next', { intent: '等反馈' }],
]
const segments = []
const handoff = process.argv.includes('--handoff')
const clipped = process.argv.includes('--truncated')
if (clipped) tools[7] = idea
if (handoff) tools[8] = idea
const wait = async () => {
  runner.tick()
  await Promise.all([...runner.active.values()].map(x => x.done))
  return budget(s, requireTopic(s, t.id))
}
const show = () =>
  console.log(
    s.all('select requests,steps,status,detail from agent_runs'),
    s.all('select tool,status from agent_calls'),
    s.all('select kind,due,attempts from lab_recovery'),
    s.all('select state,hold,attempts from ctx_tasks'),
    s.all('select reason,intent from lab_limits'),
  )
try {
  runner.ready()
  chat.hub.driver = ctx => {
    segments.push({
      resume: ctx.plan.c.resume,
      brief: ctx.prompt.includes('接续行动'),
      request: results.length + 1,
    })
    return drive({
      ...ctx,
      invoke: async (name, args) => {
        const result = await ctx.invoke(name, args)
        // Synthetic segment timeout after the eighth real tool receipt.
        if (handoff && results.length === 8)
          [...chat.hub.active.values()][0].abort.abort(new DOMException('fixture', 'TimeoutError'))
        return result
      },
      transport: async body => {
        assert.equal(body.model, p.model)
        const last = body.messages.filter(x => x.role === 'tool').at(-1)
        results.push(last?.content || '')
        assert.equal(body.max_tokens, clipped && results.length === 7 ? 8192 : 4096)
        const limited = clipped && (results.length === 6 || results.length === 7)
        // Include a complete synthetic cache receipt. lab-acp --tight
        // separately tests retention of reserves when cache data is missing.
        const reply = await streamResponse(
          body,
          results.length,
          limited ? ['lab_trial', { code: 'print(731)' }] : tools[results.length - 1],
        ).text()
        const lines = reply.split('\n').map(line => {
          if (!line.startsWith('data: {')) return line
          const packet = JSON.parse(line.slice(6)),
            choice = packet.choices[0]
          if (limited && choice?.delta?.tool_calls)
            choice.delta.tool_calls[0].function.arguments = '{"code":"print(731)'
          if (limited && choice?.finish_reason) choice.finish_reason = 'length'
          if (packet.usage) packet.usage.prompt_cache_hit_tokens = 0
          return 'data: ' + JSON.stringify(packet)
        })
        return new Response(lines.join('\n'), { headers: { 'content-type': 'text/event-stream' } })
      },
    })
  }
  const { batch } = runner.start({
    topic: t.id,
    calls: 100,
    fen: 400,
    minutes: 90,
    parallel: 1,
    explore: 15,
    web: false,
    experiments: true,
    members: [{ actor: a, model: p.model, provider: p.provider, calls: 50, fen: 400 }],
  })
  // Simulate the old installed batch. Neither its 8 nor the old UI maximum
  // of 12 may stop the new relay, hub or context prompt.
  s.run('UPDATE lab_runs SET requests=8 WHERE id=?', batch)
  const first = await wait()
  assert.equal(first.totals.used, clipped ? 7 : handoff ? 8 : 14)
  assert.equal(first.members[0].retry?.kind, clipped ? 'output' : handoff ? 'time' : undefined)
  assert.equal(first.members[0].reason, '')
  now += 12000
  const second = await wait()
  assert.equal(first.id, batch)
  assert.equal(second.id, batch)
  assert.equal(second.totals.used, 14)
  assert.equal(segments.length, handoff || clipped ? 2 : 1)
  if (clipped) {
    assert(segments[1].resume && segments[1].brief && segments[1].request === 8)
    assert.match(results[8], /replayed/)
    assert.match(s.one('select detail from agent_runs order by id limit 1').detail, /截断/)
  }
  if (handoff) {
    assert(segments[1].resume && segments[1].brief && segments[1].request === 9)
    assert.match(results[9], /replayed/)
  }
  assert.equal(second.totals.tokens, 14 * 18)
  assert.equal(second.totals.pending, 0)
  assert.equal(second.totals.apiRequests, 14)
  assert.equal(second.totals.counted, 0)
  assert(second.totals.confirmed > 0 && second.totals.confirmed < second.totals.held)
  assert.equal(second.members[0].reason, '')
  assert.equal(second.members[0].resting, true)
  assert.equal(s.one('SELECT count(*) n FROM lab_entries').n, 1)
  assert.equal(s.one('SELECT count(*) n FROM lab_trials').n, 1)
  assert.equal(s.one("SELECT count(*) n FROM agent_calls WHERE status='error'").n, 0)
  console.log(
    clipped
      ? 'OpenCode offline: clipped twice, recovered 7+7, no incomplete or duplicate effects.'
      : handoff
        ? 'OpenCode offline: 8+6 after synthetic timeout, reused checkpoint, no duplicate finding.'
        : 'OpenCode offline: 14 requests in a single native turn, one finding and experiment, voluntary wait.',
    segments,
  )
} catch (e) {
  show()
  throw e
} finally {
  runner.close()
  chat.shutdown()
  cleanup()
}
