import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './harness-fixture.mjs'
import { Chat } from '../server/chat.mjs'
import { policy, savePolicy, today, collaborationLimits } from '../server/harness/policy.mjs'
import { newProject, currentProject, canResume, stateOfWork } from '../server/work.mjs'
import { configure, idleUsage, idleInfo, reserveIdle, finishIdle } from '../server/autonomy.mjs'

function sample(t, provider = 'local9', mock = {}) {
  const f = fixture(provider, provider === 'deepseek' ? 'deepseek-flash' : 'local-test', 2)
  const {
    s,
    r,
    people: [a, b],
  } = f
  const chat = new Chat(
    s,
    { reply: () => assert.fail('no real models'), endpoint: () => assert.fail('no model network'), ...mock },
    () => {},
    { reactionDelay: 0, bubbleDelay: 0 },
  )
  t.after(() => {
    chat.shutdown()
    f.cleanup()
  })
  const job = () =>
    newProject(s, r, {
      goal: '一起研究月球轨道',
      lead: a.id,
      plan: [
        { person: a.id, focus: '' },
        { person: b.id, focus: '' },
      ],
    })
  const execute = project => chat.run(r.id, null, true, 0, false, { project })
  return { s, r, a, b, chat, job, execute }
}
test('all groups share the 200 idle slots, raising 24 retains consumed slots and does not move the next wake', t => {
  const { s, r, a, b } = sample(t)
  const second = s.createRoom({ name: '合成群乙', members: [b.id] })
  const opts = { autonomy: 'all', quietFrom: 0, quietTo: 0, idleMinutes: 45 }
  const first = configure(s, r, { ...opts, daily: 24 })
  configure(s, second, opts)
  const take = (room, p) => finishIdle(s, reserveIdle(s, room.id, p), '合成')
  for (let i = 0; i < 19; i++) take(first, a)
  const updated = configure(s, first, { daily: 200 })
  assert.deepEqual(updated, first)
  assert.equal(idleInfo(s, second).maximum, 200)
  assert.equal(idleInfo(s, second).total, 19)
  assert.equal(idleInfo(s, second).limit, 200)
  for (let i = 19; i < 200; i++) i % 2 ? take(second, b) : take(first, a)
  assert.equal(idleUsage(s).total, 200)
  assert.throws(() => take(second, b), /暂停/)
  assert.throws(() => take(first, a), /暂停/)
  assert.equal(idleUsage(s).total, 200)
  assert.throws(() => configure(s, updated, { daily: 201 }))
  configure(s, updated, { daily: 0 })
  assert.equal(idleInfo(s, second).limit, 0)
  assert.equal(idleUsage(s).total, 200)
})
test('manual project grants 32 tools and 12 requests per participant per phase, preserves regular settings', async t => {
  const { s, r, a, b, chat, job, execute } = sample(t)
  assert.deepEqual(collaborationLimits, { steps: 32, seconds: 600, requests: 12 })
  const prior = savePolicy(s, a.id, {
    ...policy(s, a.id),
    disabled: ['web_search'],
    steps: 7,
    seconds: 75,
    requests: 3,
  })
  const standard = policy(s, b.id)
  const seen = []
  const project = job()
  let denial
  chat.hub.driver = async ctx => {
    const i = seen.length
    const record = { deadline: ctx.deadline - Date.now(), requests: ctx.maxRequests, prompt: ctx.prompt }
    seen.push(record)
    for (let j = 0; j < 12; j++) ctx.bill()
    if (i === 0) {
      for (let j = 0; j < 31; j++) await ctx.invoke('get_group_info', {})
    }
    record.receipt = await ctx.invoke('send_message', { text: '合成阶段结论 ' + i })
    if (i === 0) denial = await ctx.invoke('get_group_info', {})
    if (i === 1) ctx.bill()
  }
  await execute(project)
  const actions = s.all('SELECT * FROM agent_runs ORDER BY id')
  assert.equal(project.status, 'done')
  assert.equal(actions.length, 5)
  for (const row of seen) {
    assert.ok(row.deadline > 590000 && row.deadline <= 600000)
    assert.equal(row.requests, 12)
    assert.match(row.prompt, /32 步工具，最长 600 秒/)
    assert.equal(row.receipt.nextRequests, 0)
    assert.equal(row.receipt.ok, true)
  }
  assert.equal(seen[0].receipt.stepsLeft, 0)
  assert.match(denial.error, /步数上限/)
  assert.equal(actions[0].steps, 32)
  assert.equal(actions[0].status, 'stopped')
  assert.equal(actions[1].status, 'stopped')
  assert.match(actions[1].detail, /请求次数用完/)
  assert.equal(actions.filter(x => x.requests === 12 && x.event === 'project').length, 5)
  assert.equal(stateOfWork(s, r.id, project.id).entries.filter(x => x.kind === 'answer').length, 5)
  assert.equal(idleUsage(s).total, 0)
  assert.deepEqual(policy(s, a.id), prior)
  assert.deepEqual(policy(s, b.id), standard)
  const after = []
  chat.hub.driver = async ctx => {
    after.push([
      ctx.steps - 1,
      ctx.maxRequests,
      Math.ceil((ctx.deadline - Date.now()) / 1000),
      ctx.tools.some(x => x.name === 'web_search'),
    ])
    ctx.bill()
  }
  s.addMessage(r, 'me', '请看看这个自建项目')
  await chat.run(r.id, a.id)
  configure(s, s.room(r.id), { autonomy: 'all', quietFrom: 0, quietTo: 0 })
  await chat.run(r.id, b.id, true, 0, false, { idle: true })
  assert.deepEqual(after, [
    [7, 3, 75, false],
    [12, 6, 120, true],
  ])
  assert.equal(idleUsage(s).total, 1)
})
test('manual collaboration never raises cents, disables a revoked tool or overrides pause', async t => {
  const { s, r, a, b, chat, job, execute } = sample(t, 'deepseek')
  const paid = savePolicy(s, a.id, { ...policy(s, a.id), cents: 1, dailyCents: 1, disabled: ['web_search'] })
  savePolicy(s, b.id, { ...policy(s, b.id), paused: true })
  const entered = []
  chat.hub.driver = async ctx => {
    entered.push([ctx.maxMicros, ctx.tools.some(x => x.name === 'web_search')])
    ctx.bill(9500)
    await ctx.invoke('send_message', { text: '一次付费尝试的模拟结果' })
    ctx.bill(501)
  }
  const task = job()
  await execute(task)
  assert.deepEqual(entered, [[10000, false]])
  assert.equal(task.status, 'paused')
  assert.equal(today(s, a.id).requests, 1)
  assert.equal(today(s, a.id).reserved, 9500)
  assert.deepEqual(policy(s, a.id), paid)
  assert.match(s.one('SELECT detail FROM agent_runs').detail, /单次行动费用预留不足.*0\.000500.*0\.000501/)
  savePolicy(s, b.id, { ...policy(s, b.id), paused: false })
  const resumed = currentProject(s, r.id, task.id)
  canResume(s.room(r.id), resumed)
  const stages = []
  chat.hub.driver = async ctx => {
    stages.push(ctx.maxRequests)
    ctx.bill(501)
    await ctx.invoke('send_message', { text: '继续研究' })
  }
  await execute(resumed)
  assert.ok(stages.length > 0 && stages.every(n => n === 12))
  assert.equal(today(s, a.id).reserved, 9500)
  assert.equal(s.one("SELECT count(*) n FROM agent_runs WHERE detail LIKE '%今日原生费用预留不足%'").n, 1)
  assert.equal(idleUsage(s).total, 0)
})
test('manual participant clocks remain open past 360 s and cancel at 600 s in native and light modes', async t => {
  const clocks = []
  const original = AbortSignal.timeout.bind(AbortSignal)
  t.mock.method(AbortSignal, 'timeout', ms => {
    if (![120000, 360000, 600000].includes(ms)) return original(ms)
    const c = new AbortController()
    clocks.push({ ms, c })
    return c.signal
  })
  const gates = [Promise.withResolvers(), Promise.withResolvers()]
  const captured = []
  const hold = (signal, i) => {
    captured.push(signal)
    gates[i].resolve()
    return new Promise((resolve, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
    )
  }
  const { s, r, b, chat, job, execute } = sample(t, 'local9', {
    reply: (_p, _s, _u, signal) => hold(signal, 1),
  })
  savePolicy(s, b.id, { mode: 'light' })
  chat.hub.driver = ctx => hold(ctx.signal, 0)
  const task = job()
  const started = execute(task)
  await Promise.all(gates.map(x => x.promise))
  const advance = ms => {
    for (const clock of clocks) if (clock.ms <= ms) clock.c.abort(new DOMException('timeout', 'TimeoutError'))
  }
  advance(599999)
  const open = captured.every(x => !x.aborted)
  advance(600000)
  const ended = captured.every(x => x.aborted)
  if (!ended) chat.stop(r.id)
  await started
  assert.ok(open && ended)
  assert.equal(task.status, 'paused')
  assert.equal(s.one("SELECT count(*) n FROM agent_runs WHERE status='stopped'").n, 1)
  assert.equal(s.one('SELECT count(*) n FROM action_faults').n, 1)
})

const speech = (message, changes = []) =>
  JSON.stringify({ action: changes.length ? 'tool' : 'reply', message, changes, more: [] })
test('light research batches admit 32 tools, reject the 33rd and reserve request 12 for a conclusion in each phase', async t => {
  const calls = new Map(),
    receipts = []
  const { s, r, a, b, chat, job, execute } = sample(t, 'local9', {
    reply: async (p, system, user) => {
      const phase = user.match(/【用户发起的协作 · (.*?)】/)?.[1]
      // Random UUIDs can contain 9+ consecutive digits, correctly switching
      // concurrent peers to offline mode. Put only the test name in chat.
      const key = p.name + ' ' + phase
      const count = 1 + (calls.get(key) || 0)
      calls.set(key, count)
      if (p.id === b.id) return speech('普通提交 ' + key)
      if (count === 12) {
        receipts.push({ user, system })
        return speech('合成最终交付 ' + key)
      }
      return speech(
        '',
        Array.from({ length: 3 }, (_, i) => ({
          op: 'search',
          target: '',
          value: 'Moon orbit data sample ' + (3 * count + i),
        })),
      )
    },
  })
  for (const person of [a, b]) savePolicy(s, person.id, { mode: 'light' })
  let queries = 0
  chat.engine = async () => ({
    ok: true,
    sources: [],
    body: 'observation ' + ++queries + ' ' + 'x'.repeat(1100),
  })
  const task = job()
  await execute(task)
  assert.equal(task.status, 'done')
  assert.equal(queries, 32 * 3)
  assert.equal(receipts.length, 3)
  for (const x of receipts) {
    assert.match(x.user, /未执行，本轮工具次数已到上限/)
    assert.match(x.user, /本阶段不再执行工具/)
    assert.match(x.system, /本次最多 32 项工具/)
    assert.ok(x.user.length < 40000)
  }
  assert.deepEqual(
    [...calls.values()].sort((x, y) => x - y),
    [1, 1, 12, 12, 12],
  )
  assert.equal(s.one("SELECT count(*) n FROM work_items WHERE project=? AND kind='search'", task.id).n, 96)
  assert.equal(idleUsage(s).total, 0)
})
test('a light member requesting tools indefinitely cannot obtain request 13 or publish an unverified result', async t => {
  const counts = new Map()
  const { s, a, b, chat, job, execute } = sample(t, 'local9', {
    reply: async p => {
      const n = 1 + (counts.get(p.id) ?? 0)
      counts.set(p.id, n)
      return speech('', [{ op: 'paper', target: '', value: 'Public test item ' + n }])
    },
  })
  for (const person of [a, b]) savePolicy(s, person.id, { mode: 'light' })
  let searches = 0
  chat.engine = async () => ({ ok: true, sources: [], body: 'test ' + ++searches })
  const task = job()
  await execute(task)
  assert.equal(task.status, 'paused')
  assert.deepEqual([...counts.values()], [12, 12])
  assert.equal(searches, 22)
  assert.equal(s.one("SELECT count(*) n FROM work_items WHERE kind='answer'").n, 0)
  assert.equal(s.one('SELECT count(*) n FROM action_faults').n, 2)
})
