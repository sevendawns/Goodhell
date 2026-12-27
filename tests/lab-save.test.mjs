import test from 'node:test'
import assert from 'node:assert/strict'
import { savingFixture } from './lab-save-fixture.mjs'
import { policySchema, samePolicy } from '../server/harness/policy.mjs'

const item = (view, actor) => view.budget.members.find(x => x.actor === actor)
const setup = async (ctx, options) => {
  const f = await savingFixture(options)
  ctx.after(f.close)
  await f.queue()
  return f
}
test('waiting for an unbilled subscription turn never takes the independent API budget', async ctx => {
  const f = await savingFixture()
  ctx.after(f.close)
  const { a, b, c, d, s, batch, runner, member, tick, view, models, waitFor } = f
  const check = Promise.withResolvers()
  models.quota = () => check.promise
  try {
    await member(c, 'pause')
    await member(b, 'pause')
    await member(d, 'pause')
    s.run('UPDATE lab_runs SET calls=1 WHERE id=?', batch)
    tick()
    assert.ok(runner.active.has(a))
    await member(b, 'retry')
    await member(d, 'retry')
    const current = await view()
    assert.equal(item(current, b).queueReason, '本轮剩余回合已预留')
    assert.equal(item(current, d).queueReason, '等待下一轮调度')
    tick()
    await waitFor(1)
    assert.ok(runner.active.has(d))
    assert.ok(!runner.active.has(b))
  } finally {
    check.resolve({ windows: [{ remaining: 90, minutes: 300 }], updated: Date.now() })
  }
})
test('effective policy treats tool grants as a set, preserving explicit inheritance overrides', () => {
  const p = policySchema.parse({ disabled: ['read_a', 'read_b'] })
  const spec = { provider: 'codex', model: 'gpt-6.3-astra' }
  assert.ok(
    samePolicy(p, {
      ...p,
      disabled: ['read_b', 'read_a', 'read_b'],
      settleFlash: false,
      reasoning: { ...spec, research: 'native' },
    }),
  )
  assert.ok(
    !samePolicy(
      { ...p, reasoning: { ...spec, research: 'high' } },
      { ...p, reasoning: { ...spec, research: 'high', review: 'native' } },
    ),
  )
  assert.ok(!samePolicy(p, { ...p, settleFlash: true }))
})

test('raising global concurrency and saving unchanged controls or contact preserves all four live turns', async ctx => {
  const { api, topic, batch, control, view, a, d, member, saved, waitFor, tick, history, s, runner } =
    await setup(ctx)
  const queued = await view()
  assert.equal(item(queued, d).queueReason, '全局并发已满（3/3）')
  assert.equal(item((await api('lab?topic=' + topic)).current, d).queueReason, item(queued, d).queueReason)
  assert.equal(history.length, 3)
  assert.equal((await control(d, { ...saved(d), paused: true })).changed, false)
  assert.equal(item(await view(), d).queueReason, '全局并发已满（3/3）')
  await api('agents/global', { concurrency: 4 })
  tick()
  await waitFor(4)
  const before = await view()
  assert.equal(item(before, d).queueReason, undefined)
  assert.equal(before.budget.totals.apiRequests, 1)
  const leases = new Map(runner.active)
  const snapshot = () =>
    [
      'lab_topics',
      'lab_runs',
      'lab_limits',
      'lab_events',
      'lab_turns',
      'lab_recovery',
      'agent_controls',
      'lab_charges',
      'ctx_tasks',
    ].map(table => s.all('SELECT * FROM ' + table))
  const original = snapshot()
  const policy = saved(a)
  const noop = await control(a, { ...policy, settleFlash: false, disabled: [...policy.disabled].reverse() })
  assert.deepEqual(noop, { policy, held: false, changed: false })
  assert.deepEqual(await api('agents/control', { actor: d, policy: saved(d) }), saved(d))
  await api('persons', { ...s.person(a), ties: { [d]: '  ' }, control: policy })
  await api('persons', { id: d, control: saved(d) })
  assert.deepEqual(snapshot(), original)
  for (const [id, lease] of leases) {
    assert.equal(runner.active.get(id), lease)
    assert.ok(!lease.controller.signal.aborted)
  }
  assert.equal(history.length, 4)
  assert.equal(before.budget.id, batch)
  assert.equal(before.budget.deadline, queued.budget.deadline)
  await member(d, 'pause')
  await leases.get(d).done
  assert.ok(item(await view(), d).held)
  assert.ok(!(await control(d, {})).changed)
  assert.ok(item(await view(), d).held)
})

test('a real setting change closes only the old grant, leaves peers live and resumes the same personal checkpoint', async ctx => {
  const { a, b, c, d, batch, control, view, member, contexts, s, runner, tick, api, waitFor } =
    await setup(ctx)
  const initial = await view(),
    leases = new Map(runner.active)
  const old = contexts.get(a).x
  const first = await old.invoke('lab_finding', {
    kind: '问题',
    title: '独立记录',
    body: '哪些改动需要重新授权？',
  })
  assert.ok(first.ok)
  const { held, changed } = await control(a, { steps: 17 })
  assert.ok(held && changed)
  await leases.get(a).done
  const after = await view()
  assert.equal(after.topic.state, 'running')
  assert.equal(after.budget.deadline, initial.budget.deadline)
  assert.equal(after.budget.remaining, initial.budget.remaining)
  assert.equal(after.budget.id, batch)
  assert.deepEqual(after.budget.totals, initial.budget.totals)
  assert.deepEqual(
    after.budget.members.filter(x => x.held).map(x => x.actor),
    [a],
  )
  assert.match(item(after, a).reason, /设置已更新/)
  assert.equal(s.one("SELECT count(*) n FROM lab_events WHERE kind='paused'").n, 0)
  assert.equal(
    (await old.invoke('lab_finding', { kind: '问题', title: '迟到的请求', body: '旧权限不能再提交' })).ok,
    false,
  )
  assert.ok(
    (
      await contexts
        .get(b)
        .x.invoke('lab_finding', { kind: '问题', title: '并行记录', body: '可以继续推进吗？' })
    ).ok,
  )
  const task = s.one('SELECT id,state FROM ctx_tasks WHERE actor=?', a)
  assert.equal(task.state, 'paused')
  tick()
  await waitFor(4)
  assert.ok(runner.active.has(d))
  assert.ok(!runner.active.has(a))
  await api('agents/global', { concurrency: 4 })
  await member(a, 'retry')
  tick()
  await waitFor(5)
  assert.equal(s.one('SELECT state FROM ctx_tasks WHERE id=?', task.id).state, 'active')
  for (const actor of [b, c]) assert.equal(leases.get(actor), runner.active.get(actor))
  assert.equal(item(await view(), a).held, false)
})

test('a contact model edit holds one researcher, cannot reuse old model grant or stop a peer chat', async ctx => {
  const { a, b, c, d, normal, chat, runner, api, topic, batch, view, url } = await setup(ctx)
  const individual = new Map([a, b, c].map(id => [id, new AbortController()]))
  chat.members.set(normal.id, individual)
  const leases = new Map(runner.active)
  await api('persons', { id: a, model: 'gpt-6.2-sol' })
  await leases.get(a).done
  assert.ok(individual.get(a).signal.aborted)
  assert.ok(!individual.get(b).signal.aborted)
  assert.equal(runner.active.get(c), leases.get(c))
  const retry = await fetch(url + '/api/lab/member', {
    method: 'POST',
    headers: { 'x-weizuo': '1', 'content-type': 'application/json' },
    body: JSON.stringify({ topic, batch, actor: a, action: 'retry' }),
  })
  assert.equal(retry.ok, false)
  assert.match(await retry.text(), /需要重新授权/)
  const next = await view()
  assert.equal(next.topic.state, 'running')
  assert.ok(item(next, a).held)
  assert.equal(item(next, d).queueReason, '等待下一轮调度')
  await api('agents/global', { paused: true })
  assert.equal((await view()).topic.state, 'paused')
  await Promise.all([...runner.active.values()].map(x => x.done))
})

test('topic slots, actor occupancy, backoff and completed actions explain distinct queue states', async ctx => {
  const { d, view, runner, api, release, waitFor, tick, chat, batch, s, control } = await setup(ctx, {
    parallel: 2,
  })
  assert.equal(item(await view(), d).queueReason, '课题并发已满（2/2）')
  const first = [...runner.active.keys()][0]
  await release(first)
  const busy = { actor: d, id: 'redacted', abort: new AbortController() }
  chat.hub.queue.add(busy)
  assert.equal(item(await view(), d).queueReason, '等待该成员的其他行动结束')
  chat.hub.queue.delete(busy)
  await api('agents/global', { concurrency: 1 })
  assert.equal(item(await view(), d).queueReason, '全局并发已满（1/1）')
  s.run('UPDATE lab_recovery SET due=? WHERE batch=? AND actor=?', runner.now() + 8000, batch, d)
  assert.equal(item(await view(), d).queueReason, undefined)
  assert.ok(!(await control(d, { steps: 23 })).held)
  assert.equal((await view()).topic.state, 'running')
  await api('agents/global', { concurrency: 4 })
  tick(9000)
  await waitFor(3)
  if (!runner.active.has(d)) {
    await release([...runner.active.keys()][0])
    tick()
    await waitFor(4)
  }
  assert.ok(runner.active.has(d))
  assert.equal(item(await view(), d).queueReason, undefined)
})
