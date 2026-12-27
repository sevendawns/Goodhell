import test from 'node:test'
import assert from 'node:assert/strict'
import { Chat } from '../server/chat.mjs'
import { Research } from '../server/lab/runner.mjs'
import { requireTopic, changePeople } from '../server/lab/core.mjs'
import { budget, pool, allowance } from '../server/lab/limits.mjs'
import { settingsOf } from '../server/lab/settings.mjs'
import { dashboard } from '../server/lab/routes.mjs'
import { savePolicy } from '../server/harness/policy.mjs'
import { addDocument } from '../server/lab/library.mjs'
import { setup, samplePDF } from './lab-fixture.mjs'

function study(ctx, { count = 2, paid = false, lookup } = {}) {
  const f = setup(ctx, { count, ...(paid ? { provider: 'deepseek', model: 'deepseek-flash' } : {}) })
  const { s, t, people } = f
  let now = Date.now()
  const advance = (n = 0) => (now += n)
  const chat = new Chat(
    s,
    { reply: () => assert.fail('offline'), endpoint: () => assert.fail('offline') },
    () => {},
    { semantic: false, coordination: false },
  )
  const runner = new Research(s, chat, {
    now: () => now,
    random: () => 0.1,
    lookup: lookup || (() => assert.fail('no lookup')),
  })
  runner.ready()
  const state = () => requireTopic(s, t.id)
  const get = () => budget(s, state())
  const fen = paid ? 400 : 0
  const members = people.map(({ id: actor, model, provider }) => ({ actor, provider, model, fen, calls: 50 }))
  const start = (o = {}) =>
    runner.start({
      topic: t.id,
      minutes: 90,
      parallel: 3,
      web: false,
      experiments: true,
      calls: 100,
      fen,
      cadence: 45,
      explore: 15,
      patience: 16,
      members,
      ...o,
    })
  const action = (verb, expected) => runner.control(t.id, verb, expected)
  const pause = () => action('pause'),
    resume = () => action('resume')
  const input = (settings = {}, b = get()) => ({ topic: t.id, batch: b.id, revision: b.revision, settings })
  const edit = v => runner.revise(input(v))
  const tick = async (ms = 0) => {
    advance(ms)
    runner.tick()
    await Promise.all([...runner.active.values()].map(x => x.done))
    await runner.papers.job?.done
  }
  return { ...f, runner, chat, tick, start, members, state, get, advance, action, pause, resume, input, edit }
}
test('原地增加时长与预算、再调低，两个暂停窗口只记实际运行秒数。成员暂停、计划、额度快照、资料和任务都不变', async ctx => {
  const { s, t, a, b, chat, runner, start, tick, get, advance, state, pause, resume, edit, action, input } =
    study(ctx)
  let runs = 0,
    queries = 0
  const received = []
  chat.hub.models.quota = async () => {
    queries++
    return { windows: [{ minutes: 300, remaining: 71 }] }
  }
  chat.hub.driver = async x => {
    x.bill()
    runs++
    const actor = x.plan.c.actor
    received.push({ actor, names: x.tools.map(y => y.name), steps: x.steps })
    if (actor === a && runs <= 2) {
      await x.invoke('lab_trial', { title: '真实 QuickJS 回执', code: 'print(5+8)' })
      await x.invoke('lab_plan', { action: 'task', title: '复算之前的结果' })
      await x.invoke('lab_next', { intent: '继续', plan: '核对计算结果' })
    } else await x.invoke('lab_next', { intent: '休息' })
  }
  const { batch } = start({ web: true, seconds: 300, stepLimit: 24 })
  assert.throws(() => edit({ minutes: 100 }), /暂停/)
  await tick()
  assert.equal(runs, 2)
  advance(1446420)
  pause()
  runner.member({ topic: t.id, batch, actor: b, action: 'pause' })
  const prior = get()
  const ledger = () =>
    [
      'lab_charges',
      'lab_turns',
      'lab_trials',
      'lab_versions',
      'agent_tasks',
      'lab_reports',
      'agent_runs',
      'lab_recovery',
    ].map(k => s.all('select * from ' + k))
  const old = ledger()
  const previous = s.one('select seen,plan,intent,wake from lab_limits where actor=?', a)
  assert.equal(previous.plan, '核对计算结果')
  assert.equal(prior.remaining, 3953580)
  const draft = input({
    minutes: 120,
    calls: 130,
    quotaFloor: 18,
    web: false,
    experiments: false,
    parallel: 1,
    seconds: 1200,
    stepLimit: 80,
    patience: 30,
    flexible: true,
  })
  assert.throws(() => runner.revise({ ...draft, batch: batch + 1 }), /当前批次/)
  assert.throws(() => edit({ minutes: 24 }), /至少 25/)
  assert.throws(() => edit({ requests: 8 }), /已取消/)
  assert.throws(() => edit({ members: settingsOf(prior).members.slice(0, 1) }), /额度记录/)
  assert.deepEqual(get(), prior)
  advance(3 * 86400000)
  const checked = runner.previewEdit(draft)
  assert.equal(checked.remaining, 5753580)
  assert.match(checked.summary, /90 → 120/)
  assert.deepEqual(get(), prior)
  runner.revise(draft)
  assert.equal(get().remaining, 5753580)
  assert.equal(get().id, batch)
  assert.equal(get().members.find(x => x.actor === a).quota.windows[0].remaining, 71)
  assert(get().members.every(x => x.quota.floor === 18))
  assert(get().members.find(x => x.actor === b).held)
  assert.deepEqual(s.one('select seen,plan,intent,wake from lab_limits where actor=?', a), previous)
  assert.deepEqual(get().totals, prior.totals)
  assert.throws(() => runner.revise(draft), /已变化/)
  assert.throws(() => action('resume', draft), /已变化/)
  assert.throws(() => edit({ minutes: 120 }), /没有变化/)
  await tick(600000)
  edit({ minutes: 80 })
  assert.equal(get().remaining, 3353580)
  assert.equal(state().state, 'paused')
  assert.equal(!!s.room(t.room).lab, false)
  assert.equal(!!s.room(t.room).web, false)
  assert.equal(runs, 2)
  assert.equal(queries, 2)
  assert.deepEqual(ledger(), old)
  assert.equal(dashboard(s, t.id).adjustments.length, 2)
  resume()
  assert.equal(get().deadline - advance(), 3353580)
  assert.equal(get().nextMeeting - advance(), 45 * 60000 - 1446420)
  await tick()
  assert.equal(runs, 3)
  assert.equal(received.at(-1).actor, a)
  assert.equal(received.at(-1).steps, 81)
  assert(received[0].names.includes('lab_trial'))
  assert(!received.at(-1).names.some(tool => ['lab_trial', 'web_search', 'search_papers'].includes(tool)))
  advance(7000)
  pause()
  edit({ minutes: 95, cadence: 30, experiments: true })
  assert.equal(get().remaining, 95 * 60000 - 1446420 - 7000)
  assert.equal(!!s.room(t.room).lab, false)
  advance(120000)
  resume()
  assert.equal(!!s.room(t.room).lab, true)
  assert.equal(get().nextMeeting - advance(), 30 * 60000)
  assert.equal(get().totals.used, 3)
  action('finish')
  assert.throws(() => edit({ calls: 200 }), /暂停/)
  assert.deepEqual(s.all('PRAGMA foreign_key_check'), [])
})
test('API 仅限制金额。已计费与未结算预留不得调穿，修改失败时所有表回滚，重新分配不重写账本', async ctx => {
  const { s, t, a, b, start, get, tick, chat, pause, input, edit, members } = study(ctx, { paid: true })
  const { provider, model } = members[0]
  const group = { provider, model, fen: 300, calls: 40 }
  let n = 0
  chat.hub.driver = async x => {
    if (x.plan.c.actor === a) {
      for (let i = 0; i < 3; i++) {
        x.bill(16000)
        n++
        x.onResponse()
        if (i === 0)
          x.usage({ input_tokens: 1000, output_tokens: 10, total_tokens: 1010, prompt_cache_hit_tokens: 0 })
      }
    } else {
      x.bill(16000)
      x.onResponse()
      n++
    }
    await x.invoke('lab_next', { intent: '休息' })
  }
  start({ modelCaps: [group] })
  await tick()
  pause()
  const prior = get()
  assert.equal(n, 4)
  assert.equal(prior.totals.pending, 3)
  assert(prior.totals.charges > 320000000)
  const updateA = x => members.map(m => (m.actor === a ? { ...m, ...x } : m))
  for (const [settings, reason] of [
    [{ fen: 32 }, /至少 ¥0.33/],
    [{ members: updateA({ fen: 21 }) }, /待结算/],
    [{ members: updateA({ model: 'deepseek-v4-pro' }) }, /计费渠道/],
    [{ members: updateA({ provider: 'codex', fen: 0 }) }, /计费渠道/],
    [{ modelCaps: [{ ...group, fen: 31 }] }, /待结算/],
    [{ members: updateA({ pooled: true, fen: 398 }) }, /须与本轮/],
  ]) {
    assert.throws(() => edit(settings), reason)
    assert.deepEqual(get(), prior)
  }
  const sameLedger = s.all('select * from lab_charges')
  const draft = input({
    calls: 7,
    fen: 40,
    explore: 60,
    modelCaps: [{ ...group, calls: 6, fen: 38 }],
    members: updateA({ calls: 5, fen: 30 }),
  })
  s.db.exec(
    "CREATE TRIGGER fail_last BEFORE INSERT ON lab_settings BEGIN SELECT RAISE(ABORT,'fail simulation'); END;",
  )
  try {
    assert.throws(() => edit(draft.settings), /fail simulation/)
  } finally {
    s.db.exec('DROP TRIGGER fail_last')
  }
  assert.deepEqual(get(), prior)
  edit(draft.settings)
  const adjusted = get()
  assert.equal(adjusted.totals.counted, 0)
  assert.equal(adjusted.calls, 0)
  assert.equal(adjusted.main.calls, 0)
  assert.equal(adjusted.main.nano, 0)
  assert.equal(adjusted.exploration.calls, 0)
  assert.equal(adjusted.exploration.nano, 400000000 - prior.totals.charges)
  assert.equal(adjusted.modelCaps[0].used, 4)
  assert.equal(adjusted.members.find(x => x.actor === a).calls, 0)
  assert.equal(adjusted.members.find(x => x.actor === b).calls, 0)
  edit({
    calls: 10,
    fen: 100,
    modelCaps: [],
    flexible: true,
    members: members.map(m => ({ ...m, pooled: true, calls: 10, fen: 100 })),
  })
  edit({ calls: 13, fen: 120 })
  assert(get().members.every(x => x.pooled && x.calls === 0 && x.nano === 1200000000))
  assert.equal(get().modelCaps.length, 0)
  assert.deepEqual(s.all('select * from lab_charges'), sameLedger)
  assert.equal(s.one('select count(*) n from lab_runs where topic=?', t.id).n, 1)
  assert.equal(n, 4)
})
test('组会及查新用运行时钟，修改间隔或关键词、关闭再启用均不重赠查新次数', async ctx => {
  const queries = []
  const { s, t, start, chat, tick, get, advance, pause, edit, resume } = study(ctx, {
    count: 1,
    lookup: async q => {
      queries.push(q)
      return []
    },
  })
  chat.hub.driver = async x => {
    x.bill()
    await x.invoke('lab_next', { intent: '休息' })
  }
  const watch = { query: 'paper alpha', minutes: 90, days: 14, checks: 4 }
  start({ minutes: 360, web: true, watch })
  await tick()
  assert.deepEqual(queries, ['paper alpha'])
  advance(600000)
  pause()
  advance(86400000)
  edit({ minutes: 240 })
  edit({ minutes: 400, watch: { ...watch, minutes: 60, query: 'paper beta' } })
  assert.equal(get().watch.used, 1)
  assert.equal(get().watch.history.length, 1)
  assert(!s.room(t.room).web)
  await tick(720000)
  resume()
  assert.equal(get().watch.next - advance(), 50 * 60000)
  assert.equal(get().nextMeeting - advance(), 35 * 60000)
  await tick(50 * 60000)
  assert.deepEqual(queries, ['paper alpha', 'paper beta'])
  pause()
  edit({ web: false })
  assert(get().watch.cancelled)
  edit({ web: true })
  assert(get().watch.cancelled)
  assert.throws(() => edit({ watch: { ...watch, checks: 1 } }), /已使用次数/)
  edit({ watch: { ...watch, checks: 3 } })
  assert.equal(get().watch.used, 2)
  await tick(9000000)
  assert.equal(queries.length, 2)
  resume()
  await tick()
  assert.equal(get().watch.used, 3)
  await tick(91 * 60000)
  assert.deepEqual(queries, ['paper alpha', 'paper beta', 'paper alpha'])
  assert.equal(get().watch.history.length, 3)
})
test('共用模式允许探索突破目标、主线取回闲置预算。最后一次由两个成员并发竞争也只发一次', async ctx => {
  const { s, t, get, start, chat, tick, pause, edit, resume } = study(ctx)
  let n = 0
  const counts = new Map()
  chat.hub.driver = async x => {
    const actor = x.plan.c.actor
    const round = (counts.get(actor) || 0) + 1
    counts.set(actor, round)
    x.bill()
    n++
    x.onResponse()
    await x.invoke('lab_next', { intent: round === 1 ? '自由探索' : '继续', plan: '复算一项指标' })
  }
  start({ calls: 8, explore: 15, flexible: true })
  await tick()
  assert.equal(get().totals.used, 2)
  await tick(16000)
  assert.equal(get().totals.free, 2)
  assert.equal(get().exploration.calls, 0)
  pause()
  edit({ calls: 5, explore: 60 })
  resume()
  await tick(16000)
  assert.equal(n, 5)
  assert.equal(get().totals.used, 5)
  assert.equal(s.one('select count(*) n from agent_runs').n, 5)
  await tick(16000)
  assert.equal(requireTopic(s, t.id).state, 'exhausted')
})
test('动态占比在各种历史消耗下均不增发预算或出现负数', () => {
  for (const calls of [1, 2, 10, 31, 100, 20000])
    for (const used of [0, 1, Math.floor(calls * 0.6), calls])
      for (const free of [0, Math.floor(used * 0.7), used])
        for (const explore of [0, 15, 60]) {
          const run = { calls, nano: 100000000003 * 10, explore }
          const tot = {
            used,
            free,
            charges: Math.floor((used * run.nano) / calls),
            freeNano: Math.floor((free * run.nano) / calls),
          }
          const m = pool(run, tot, false),
            e = pool(run, tot, true)
          assert.equal(m.calls + e.calls, calls - used)
          assert.equal(m.nano + e.nano, run.nano - tot.charges)
          assert([m.calls, e.calls, m.nano, e.nano].every(x => x >= 0))
          assert.deepEqual(allowance({ ...run, flexible: 1 }, tot, false), {
            calls: calls - used,
            nano: run.nano - tot.charges,
          })
          if (explore === 0)
            assert.deepEqual(allowance({ ...run, flexible: 1 }, tot, true), { calls: 0, nano: 0 })
        }
})

test('上轮退出时不能提前改设置。全局暂停期间可先改，能力需实际恢复后才开放', async ctx => {
  const { s, t, get, chat, runner, start, pause, edit, resume, state } = study(ctx, { count: 1 })
  const entered = Promise.withResolvers(),
    release = Promise.withResolvers()
  let reply
  chat.hub.driver = async x => {
    x.bill()
    entered.resolve()
    await release.promise
    reply = await x.invoke('lab_trial', { title: '不应运行', code: 'print(5)' })
  }
  start()
  runner.tick()
  await entered.promise
  pause()
  assert.throws(() => edit({ experiments: false }), /退出/)
  assert.throws(() => resume(), /结束/)
  release.resolve()
  await Promise.all([...runner.active.values()].map(x => x.done))
  assert.equal(reply.ok, false)
  s.set('agent:paused', '1')
  edit({ experiments: false, web: true })
  assert(!s.room(t.room).web)
  assert(!state().ended)
  assert.throws(() => resume(), /全局暂停/)
  assert.equal(get().totals.used, 1)
  assert(!s.one('select * from lab_trials'))
  s.set('agent:paused', '0')
  resume()
  assert(s.room(t.room).web)
  assert(!s.room(t.room).lab)
})
test('可在暂停时增加本课题里原本未获额度的成员；退群再加入不能恢复旧授权', async ctx => {
  const { s, t, a, b, runner, chat, tick, get, members, start, pause, edit, resume, input } = study(ctx)
  start({ members: members.slice(0, 1) })
  pause()
  const old = input({ members })
  assert.throws(() => edit({ members: [members[0], { ...members[1], actor: 'other' }] }), /课题内/)
  runner.revise(old)
  assert.equal(get().members.length, 2)
  const visits = []
  chat.hub.driver = async x => {
    x.bill()
    visits.push(x.plan.c.actor)
  }
  resume()
  await tick()
  assert.deepEqual(visits.sort(), [a, b].sort())
  pause()
  changePeople(s, t.id, [a])
  changePeople(s, t.id, [a, b])
  assert.throws(() => edit({ members }), /移出/)
  edit({ parallel: 2 })
  assert(get().members.find(x => x.actor === b).removed)
  resume()
  await tick(16000)
  assert.equal(visits.filter(x => x === b).length, 1)
})
test('旧记录 8 次、个人、型号与当日外部次数均不限制研究 API，真实费用仍计入每笔请求', async ctx => {
  const { s, t, a, chat, start, tick, pause, resume, get, edit, members } = study(ctx, {
    count: 1,
    paid: true,
  })
  savePolicy(s, a, { mode: 'native', requests: 1, cents: 20, dailyCents: 300, settleFlash: true })
  const { provider, model } = members[0]
  s.set('limit', '1')
  s.bill('codex')
  const { batch } = start({ calls: 1, modelCaps: [{ provider, model, calls: 1, fen: 400 }] })
  s.run('UPDATE lab_runs SET requests=8 WHERE id=?', batch)
  const attempts = []
  let prompt
  chat.hub.driver = async x => {
    prompt = x.prompt
    for (let i = 0; i < 20; i++) {
      x.bill(2000)
      x.onResponse()
      x.usage({ input_tokens: 100, output_tokens: 5, total_tokens: 105, prompt_cache_hit_tokens: 0 })
      attempts.push(await x.invoke('lab_board', {}))
    }
    await x.invoke('lab_next', { intent: '休息' })
  }
  await tick()
  assert.equal(attempts.length, 20)
  assert(attempts.every(a => a.ok && !('nextRequests' in a)))
  assert(!/本段模型请求上限/.test(prompt))
  assert.equal(s.one('select count(*) n from agent_runs').n, 1)
  assert(get().members[0].resting)
  pause()
  edit({ modelCaps: [{ provider, model, fen: 398 }] })
  resume()
  await tick()
  assert.equal(get().totals.apiRequests, 40)
  assert.equal(get().totals.counted, 0)
  assert.equal(s.one('select count(*) n from usage_log').n, 40)
  assert.equal(s.counts().find(x => x.provider === 'deepseek').total, 0)
  assert.equal(s.counts().find(x => x.provider === 'codex').total, 1)
  assert.throws(() => s.bill('deepseek'), /外部请求/)
  await tick(15000)
  assert.equal(requireTopic(s, t.id).state, 'waiting')
})
test('阅读长论文的新段可以延续研究，重复取同一页不冒充进展。失败实验回查的回执与实验成败分开', async ctx => {
  const { s, t, a, chat, start, tick, get, state } = study(ctx, { count: 1 })
  const { doc } = await addDocument(
    s,
    t.id,
    'me',
    { title: '离线对照' },
    { bytes: samplePDF(['first source', 'second evidence', 'third result', 'final page']) },
  )
  const rows = []
  let fromDisk, failed, lookup
  chat.hub.driver = async x => {
    x.bill()
    if (!rows.length) {
      failed = await x.invoke('lab_trial', { title: '合成失败', code: 'throw Error("expected")' })
      lookup = await x.invoke('lab_board', { kind: '实验', id: failed.trial })
      fromDisk = await x.invoke('lab_library', { action: 'fetch_pdf', doc })
    }
    rows.push(await x.invoke('lab_read', { doc, page: rows.length ? Math.min(4, rows.length + 1) : 0 }))
    await x.invoke('lab_next', { intent: '继续', plan: '核对下一页' })
  }
  start({ patience: 2, web: false })
  for (let i = 0; i < 4; i++) await tick(15000)
  assert.equal(failed.ok, true)
  assert.equal(failed.success, false)
  assert.equal(lookup.ok, true)
  assert.equal(lookup.success, false)
  assert.equal(s.one("SELECT status FROM agent_calls WHERE tool='lab_board'").status, 'ok')
  assert(fromDisk.reused)
  assert.equal(rows.length, 4)
  assert.deepEqual(
    rows.map(x => x.page),
    [1, 2, 3, 4],
  )
  assert.match(rows[0].notice, /没有独立摘要/)
  assert.equal(s.one('select count(*) n from lab_read where actor=? and page=0', a).n, 0)
  assert.equal(s.one('select count(*) n from lab_entries').n, 0)
  assert.equal(get().stale, 0)
  for (let i = 0; i < 3; i++) await tick(15000)
  assert.equal(state().state, 'waiting')
  assert.equal(rows.length, 6)
})

test('共用总额也不能突破当日费用或单次行动金额。提前拒绝不记入研究账本', async ctx => {
  for (const [cause, cents, dailyCents, external, pattern] of [
    ['daily', 10, 1, 50, /今日原生费用/],
    ['action', 1, 10, 50, /单次行动费用/],
  ]) {
    const { s, a, chat, runner, start, get, tick, people } = study(ctx, { count: 1, paid: true })
    savePolicy(s, a, { mode: 'native', requests: 1, cents, dailyCents })
    s.set('limit', String(external))
    let sent = 0
    chat.hub.driver = async x => {
      for (let i = 0; i < 3; i++) {
        x.bill(6000)
        sent++
        x.onResponse()
      }
    }
    const { provider, model } = people[0]
    start({ flexible: true, members: [{ actor: a, provider, model, calls: 100, fen: 400, pooled: true }] })
    await tick()
    assert.equal(sent, 1, cause)
    assert.equal(get().totals.used, 1)
    assert.equal(s.one('select count(*) n from usage_log').n, 1)
    assert.equal(s.one('select sum(total) n from calls').n, 1)
    assert.equal(s.one('select sum(requests) n from agent_spend').n, 1)
    assert.match(get().members[0].reason, pattern)
    await tick(60000)
    assert.equal(sent, 1)
    runner.close()
  }
})
