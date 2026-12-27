import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { Chat } from '../server/chat.mjs'
import { Store, Notice } from '../server/store.mjs'
import { Research } from '../server/lab/runner.mjs'
import { budget } from '../server/lab/limits.mjs'
import { publish, plan } from '../server/lab/board.mjs'
import { requireTopic, trackMessage } from '../server/lab/core.mjs'
import { savePolicy, audit, ActionLimit, policy } from '../server/harness/policy.mjs'
import { bundle, render } from '../server/lab/report.mjs'
import { setup } from './lab-fixture.mjs'

function fixture(test, opts = {}) {
  const f = setup(test, opts)
  const { s, t, people } = f
  const chat = new Chat(s, {}, () => {}, { coordination: true, semantic: false })
  let time = Date.now()
  const clock = { now: () => time, advance: ms => (time += ms) }
  const r = new Research(s, chat, { ...clock, random: () => 0.25 })
  r.ready()
  const status = () => requireTopic(s, t.id)
  const auth = (args = {}) => ({
    topic: t.id,
    minutes: 60,
    web: false,
    experiments: true,
    parallel: 3,
    explore: 0,
    patience: 8,
    calls: people.length * 3,
    fen: opts.provider === 'deepseek' ? 200 : 0,
    members: people.map(({ id, provider, model }) => ({
      actor: id,
      model,
      provider,
      calls: 3,
      fen: provider === 'deepseek' ? 200 : 0,
    })),
    ...args,
  })
  const wait = async () => {
    await Promise.all([...r.active.values()].map(x => x.done))
  }
  const step = async (ms = 16000) => {
    clock.advance(ms)
    r.tick()
    await wait()
  }
  return { ...f, chat, clock, runner: r, status, auth, wait, step, summary: () => budget(s, status()) }
}

test('three independent native turns really overlap, read updates, then the counterexample reaches another member and triggers work, bounded by the last ticket', async ctx => {
  const { s, t, a, b, c, chat, runner: r, auth, step, status, summary } = fixture(ctx)
  let parallel = 0,
    max = 0,
    opens = 0,
    challenge,
    claim,
    coord,
    notified
  const entered = Promise.withResolvers(),
    published = Promise.withResolvers(),
    done = Promise.withResolvers()
  const counts = new Map()
  chat.hub.driver = async x => {
    x.bill()
    parallel++
    max = Math.max(max, parallel)
    const who = x.plan.c.actor,
      n = (counts.get(who) || 0) + 1
    counts.set(who, n)
    if (n === 1) {
      if (++opens === 3) entered.resolve()
      await entered.promise
      if (who === a) {
        const item = await x.invoke('lab_finding', {
          kind: '结论',
          title: '压缩越短越好',
          body: '只测了末尾',
          status: '支持',
        })
        const m = await x.invoke('send_message', { text: '只要最后一句就够吗？' })
        published.resolve({ item, m })
      }
      if (who === b) {
        const { item } = await published.promise
        const res = await x.invoke('lab_trial', { code: 'print([2,1,0].slice(-1))' })
        notified = { chat: res.inbox, changes: res.changes }
        challenge = await x.invoke('lab_finding', {
          kind: '反例',
          title: '开头约束丢失',
          body: '截尾后仅剩0',
          previous: item.entry,
          reason: '前置条件丢失',
          invite: c,
          links: [
            { kind: 'trial', target: res.trial },
            { kind: 'entry', target: item.entry, relation: '反驳' },
          ],
        })
        done.resolve()
      }
      if (who === c) {
        await done.promise
        coord = await x.invoke('send_message', { text: '我来复现。' })
      }
    } else if (who === c && challenge?.followUp) {
      claim = await x.invoke('claim_task', { task: challenge.followUp })
      await x.invoke('update_task', { task: challenge.followUp, status: 'done', result: '已核对遗漏' })
    }
    parallel--
  }
  r.start(auth({ calls: 6 }))
  await step()
  assert.equal(max, 3)
  assert.ok(notified.chat.some(m => m.text.includes('最后一句')))
  assert.ok(notified.changes.some(m => m.kind === 'entry'))
  assert.ok(challenge.followUp)
  assert.equal(coord.sent, false)
  await step()
  assert.equal(claim.assignee, c)
  await step()
  assert.equal(status().state, 'exhausted')
  assert.equal(summary().totals.used, 6)
  assert.equal(s.one('SELECT count(*) n FROM idle_log').n, 0)
  assert.equal(s.one('SELECT count(*) n FROM lab_reports').n, 1)
  const data = bundle(s, t.id),
    report = render(s, data, '阶段')
  assert.match(report, /已有后续修订/)
  assert.match(report, /原始|实验 #/)
  assert.match(report, /前置条件丢失/)
  assert.ok(!report.includes('private end'))
})

test('a race on the last 15 fen: before-dispatch rollback covers model, member, day, run and research ledgers', async ctx => {
  const {
    s,
    t,
    runner: r,
    step,
    auth,
    summary,
    chat,
  } = fixture(ctx, { count: 2, provider: 'deepseek', model: 'deepseek-flash' })
  let sends = 0
  chat.hub.driver = async x => {
    x.bill(16000)
    sends++
    await x.invoke('send_message', { text: '计费回执暂时不明' })
    x.bill(16000)
    sends++
  }
  r.start(auth({ fen: 15 }))
  await step()
  assert.equal(sends, 1)
  const tot = summary().totals
  assert.equal(tot.held, 106666667)
  assert.equal(tot.pending, 1)
  assert.equal(tot.confirmed, 0)
  assert.equal(tot.charges, tot.held)
  assert.equal(s.one('SELECT count(*) n FROM usage_log').n, 1)
  assert.equal(s.one('SELECT sum(requests) n FROM agent_spend').n, 1)
  assert.equal(s.one('SELECT sum(total) n FROM calls').n, 1)
  assert.equal(s.one('SELECT sum(requests) n FROM agent_runs').n, 1)
  await step()
  assert.equal(requireTopic(s, t.id).state, 'exhausted')
})
test('only confirmed usage can release cost, API requests stay in the audit without using subscription seats', async ctx => {
  const {
    s,
    a,
    runner: r,
    step,
    auth,
    summary,
    chat,
    status,
  } = fixture(ctx, { count: 1, provider: 'deepseek', model: 'deepseek-flash' })
  savePolicy(s, a, { mode: 'native', settleFlash: true, cents: 20, dailyCents: 100 })
  let calls = 0
  chat.hub.driver = async x => {
    for (let n = 0; n < 5; n++) {
      x.bill(16000)
      calls++
      x.usage({ input_tokens: 1000, output_tokens: 10, total_tokens: 1010, prompt_cache_hit_tokens: 250 })
    }
  }
  r.start(auth({ fen: 15, calls: 3 }))
  await step()
  assert.equal(calls, 5)
  assert.equal(summary().totals.tokens, 5050)
  assert.equal(summary().totals.apiRequests, 5)
  assert.equal(summary().totals.counted, 0)
  assert.ok(summary().main.nano > 120000000)
  assert.ok(summary().totals.confirmed > 0)
  assert.equal(summary().totals.pending, 0)
  await step()
  assert.equal(status().state, 'waiting')
})
test('pause cuts off calls in flight, restart never spends, explicit resume keeps timer, notes, confirmed work and member limits', async ctx => {
  const { s, dir, t, chat, runner: r, a, auth, clock, wait, status, summary } = fixture(ctx, { count: 1 })
  const saved = Promise.withResolvers(),
    stopped = Promise.withResolvers()
  chat.hub.driver = async x => {
    x.bill()
    await x.invoke('lab_notebook', { kind: '计划', text: 'private-anchor' })
    await x.invoke('lab_finding', { title: 'public-anchor', body: '先核对原始样本', kind: '问题' })
    saved.resolve()
    await once(x.signal, 'abort')
    stopped.resolve(await x.invoke('send_message', { text: '撤销后不应发布' }))
  }
  r.start(auth())
  r.tick()
  await saved.promise
  clock.advance(38000)
  r.control(t.id, 'pause')
  await wait()
  assert.equal((await stopped.promise).ok, false)
  assert.equal(summary().remaining, 3600000 - 38000)
  assert.equal(summary().totals.used, 1)
  assert.ok(!JSON.stringify(bundle(s, t.id)).includes('private-anchor'))
  assert.ok(!s.one("SELECT 1 FROM messages WHERE body='撤销后不应发布'"))
  assert.equal(status().state, 'paused')
  r.control(t.id, 'resume')
  const s2 = new Store(dir)
  try {
    const second = new Chat(s2, {}, () => {}, { semantic: false, coordination: false })
    const revived = new Research(s2, second, { now: clock.now })
    let prompt
    second.hub.driver = async x => {
      x.bill()
      prompt = x.prompt
    }
    revived.ready()
    assert.equal(status().state, 'interrupted')
    revived.tick()
    assert.equal(revived.active.size, 0)
    clock.advance(7 * 86400000)
    revived.control(t.id, 'resume')
    revived.tick()
    await Promise.all([...revived.active.values()].map(x => x.done))
    assert.match(prompt, /private-anchor/)
    assert.match(prompt, /public-anchor/)
    assert.equal(summary().totals.used, 2)
    assert.equal(summary().deadline - clock.now(), 3600000 - 38000)
    revived.control(t.id, 'finish')
    revived.control(t.id, 'archive')
    assert.throws(() => publish(s2, t.id, a, { title: 'x', body: 'x', kind: '问题' }))
    revived.control(t.id, 'reopen')
    assert.equal(status().state, 'draft')
    revived.close()
  } finally {
    s2.close()
  }
})

test('subscription floor locks one member before billing, still permits a second provider window and keeps changes explicit', async ctx => {
  const { s, t, a, b, runner: r, chat, step, summary, auth, status } = fixture(ctx, { count: 2 })
  const { policy } = await import('../server/harness/policy.mjs')
  const model = 'gpt-6.2-sol'
  s.savePerson({ ...s.person(b), model })
  chat.hub.models.quota = async (_p, _f, m) => ({
    windows: [
      { minutes: 10080, remaining: m === model ? 24.9 : 10 },
      { minutes: 300, remaining: 91 },
    ],
  })
  let started = []
  chat.hub.driver = async x => {
    started.push(x.plan.c.actor)
    x.bill()
    await x.invoke('lab_next', { intent: '休息' })
  }
  const input = auth({ quotaFloor: 10 })
  input.members[1].model = model
  r.start(input)
  await step()
  assert.deepEqual(started, [b])
  const capped = summary().members.find(x => x.actor === a)
  assert.equal(capped.totals.used, 0)
  assert.match(capped.reason, /保留线/)
  assert.equal(capped.quota.windows[0].remaining, 10)
  assert.equal(summary().totals.used, 1)
  assert.equal(status().state, 'running')
  const usage = s.one('SELECT count(*) n FROM usage_log')
  assert.equal(usage.n, 1)
  r.control(t.id, 'pause')
  const p = policy(s, b)
  savePolicy(s, b, { ...p, paused: true })
  r.control(t.id, 'resume')
  assert.equal(summary().members.find(x => x.actor === b).pausedEverywhere, true)
  await step()
  assert.deepEqual(started, [b])
  assert.equal(summary().totals.used, 1)
  if (status().state !== 'paused') r.control(t.id, 'pause')
  savePolicy(s, b, p)
  s.savePerson({ ...s.person(b), model: 'gpt-6-sol' })
  assert.throws(() => r.control(t.id, 'resume'), /重新授权/)
  assert.equal(status().state, 'paused')
})

test('sealed openings are unsealed on the last ticket and cannot invoke publication, membership or another project', async ctx => {
  const {
    s,
    t,
    a,
    b,
    r: regular,
    runner: r,
    chat,
    step,
    auth,
    status,
  } = fixture(ctx, { count: 2, blind: true })
  const names = [],
    events = []
  chat.hub.driver = async x => {
    x.bill()
    names.push(...x.tools.map(y => y.name))
    events.push(await x.invoke('lab_finding', { kind: '问题', title: '提前', body: '提前' }))
    events.push(await x.invoke('send_message', { text: '密封期间不能发言' }))
    events.push(await x.invoke('lab_plan', { action: 'branch', title: '不应出现', member: b }))
    events.push(await x.invoke('lab_trial', { code: 'print(1)' }))
    const y = await x.invoke('lab_opening', {
      text: x.plan.c.actor === a ? '第一份独立判断' : '另一个人独立提出的问题',
    })
    events.push(y)
  }
  r.start(auth({ calls: 2 }))
  await step()
  assert(names.includes('lab_opening') && !names.includes('lab_finding') && !names.includes('send_message'))
  assert.equal(events.filter(x => x.ok).length, 2)
  assert.equal(s.one('SELECT count(*) n FROM lab_entries').n, 0)
  await step()
  assert.equal(status().state, 'exhausted')
  assert.equal(status().stage, 'free')
  assert.equal(s.one('SELECT count(*) n FROM lab_entries').n, 2)
  assert.equal(s.one('SELECT count(*) n FROM lab_trials').n, 0)
  assert.equal(s.one('SELECT count(*) n FROM lab_topics').n, 1)
  assert.equal(s.room(regular.id).labTopic || 0, 0)
})

test('8-hour synthetic clock: voluntary free research, periodic meeting, minutes, task follow-up and orderly time stop', async ctx => {
  const { s, t, chat, runner: r, step, auth, summary, status, clock } = fixture(ctx, { count: 1 })
  const results = []
  let i = 0
  chat.hub.driver = async x => {
    x.bill()
    i++
    if (i === 1) {
      results.push(await x.invoke('lab_trial', { title: '一次进展', code: 'print([0,1])' }))
      results.push(await x.invoke('lab_next', { intent: '自由探索', plan: '独立检查来源', minutes: 60 }))
    } else if (i === 2) {
      results.push(await x.invoke('lab_trial', { title: '自选实验', code: 'print([1,0])' }))
      results.push(await x.invoke('lab_next', { intent: '等反馈' }))
    } else if (i === 3) {
      const open = await x.invoke('lab_board', { kind: '组会' })
      results.push(
        await x.invoke('lab_plan', {
          action: 'minutes',
          meeting: open.items[0].id,
          title: '保留异议',
          body: '比较方向是否可逆。',
          tasks: ['核对可逆性'],
        }),
      )
      results.push(await x.invoke('lab_next', { intent: '继续', plan: '核对可逆性', minutes: 15 }))
    } else {
      const task = s.one('SELECT id FROM agent_tasks WHERE project=?', t.project).id
      results.push(await x.invoke('claim_task', { task }))
      results.push(await x.invoke('update_task', { task, status: 'done', result: '已核实需要进一步条件' }))
      results.push(await x.invoke('lab_next', { intent: '等反馈' }))
    }
  }
  const conf = auth({ calls: 10, explore: 20, cadence: 120, minutes: 480 })
  conf.members[0].calls = 10
  r.start(conf)
  await step(1)
  await step(55 * 60000)
  assert.equal(summary().totals.used, 1)
  await step(6 * 60000)
  assert.equal(summary().totals.free, 1)
  await step(60 * 60000)
  assert.equal(summary().totals.used, 3)
  assert.equal(s.one('SELECT count(*) n FROM lab_meetings WHERE closed IS NOT NULL').n, 1)
  await step(16 * 60000)
  assert.equal(summary().totals.used, 4)
  assert.equal(s.one('SELECT status FROM agent_tasks').status, 'done')
  assert(!results.some(x => !x.ok), JSON.stringify(results))
  for (let j = 0; j < 5; j++) await step(60 * 60000)
  assert.equal(summary().totals.used, 4)
  assert.equal(status().state, 'waiting')
  assert.equal(s.one('SELECT count(*) n FROM lab_meetings').n, 1)
  clock.advance(45 * 60000)
  r.tick()
  assert.equal(status().state, 'exhausted')
  assert.equal(summary().remaining, 0)
  assert.match(status().reason, /时长/)
  assert.match(s.one("SELECT body FROM lab_reports WHERE title='本轮报告'").body, /保留异议|比较方向/)
  assert.equal(s.one('SELECT count(*) n FROM idle_log').n, 0)
})

test('repeated commentary does not keep the room awake, owner can unlock and the sealed budget remains unchanged', async ctx => {
  const { s, t, chat, runner: r, step, auth, summary, status } = fixture(ctx, { count: 1 })
  let calls = 0
  chat.hub.driver = async x => {
    x.bill()
    calls++
    await x.invoke('lab_finding', { kind: '想法', title: '测试' + calls, body: '仍然没有依据' })
    await x.invoke('lab_next', { intent: '继续', plan: '一再推进没有依据的想法' })
  }
  const conf = auth({ calls: 10, patience: 2 })
  conf.members[0].calls = 10
  r.start(conf)
  await step()
  await step()
  await step()
  assert.equal(status().state, 'waiting')
  assert.equal(summary().totals.used, 2)
  await step(300000)
  assert.equal(calls, 2)
  const m = s.addMessage(s.room(t.room), 'me', '请继续调查')
  trackMessage(s, m)
  r.wake(t.id)
  await step()
  assert.equal(calls, 3)
  assert.equal(summary().calls, 10)
  assert.equal(s.one("SELECT count(*) n FROM lab_reports WHERE title='无进展检查'").n, 1)
})

test('two paid members still compete for the last affordable reservation under a same-model cash limit', async ctx => {
  const {
    s,
    chat,
    runner: r,
    step,
    summary,
    status,
    auth,
  } = fixture(ctx, { provider: 'deepseek', model: 'deepseek-flash', count: 2 })
  let paid = 0
  chat.hub.driver = async x => {
    x.bill(16000)
    paid++
  }
  const shared = { provider: 'deepseek', model: 'deepseek-flash', calls: 1, fen: 15 }
  assert.throws(() => r.start(auth({ modelCaps: [shared, shared] })), /重复/)
  assert.throws(() => r.start(auth({ modelCaps: [{ ...shared, model: 'deepseek-v4-pro' }] })), /型号/)
  r.start(auth({ modelCaps: [shared] }))
  await step()
  await step()
  assert.equal(paid, 1)
  assert.equal(status().state, 'waiting')
  assert(summary().members.some(x => /研究经费/.test(x.reason)))
  assert.equal(summary().modelCaps[0].charged, 106666667)
  assert.equal(summary().modelCaps[0].used, 1)
  assert.equal(s.one('SELECT count(*) n FROM usage_log').n, 1)
})
test('revoked experiment and task tools cannot run through research aliases or implicit follow-ups', async ctx => {
  const { s, t, a, runner: r, auth, step, chat } = fixture(ctx, { count: 1 })
  savePolicy(s, a, {
    mode: 'native',
    disabled: ['run_experiment', 'create_task', 'lab_notebook', 'lab_board', 'mention_member'],
  })
  let names = [],
    returned,
    prompt
  chat.hub.driver = async x => {
    x.bill()
    prompt = x.prompt
    names = x.tools.map(x => x.name)
    returned = await x.invoke('lab_finding', { kind: '反例', title: '质疑', body: '需交叉复核' })
  }
  s.run(
    "INSERT INTO lab_notes(topic,actor,kind,body,created) VALUES(?,?,'笔记','note-denied-93',?)",
    t.id,
    a,
    Date.now(),
  )
  r.start(auth())
  await step()
  assert(!names.some(x => ['lab_trial', 'lab_plan', 'lab_notebook', 'lab_board'].includes(x)))
  assert(!prompt.includes('note-denied-93'))
  assert.equal(returned.ok, true)
  assert(!returned.followUp)
  assert.equal(s.one('SELECT count(*) n FROM agent_tasks').n, 0)
})

test('8 次请求后因工具步数接续。沿用检查点、读最新看板、避免重复发布，个人和总账不重置', async ctx => {
  const { s, t, a, runner, chat, summary, auth, step, status } = fixture(ctx, {
    count: 1,
    provider: 'deepseek',
    model: 'deepseek-flash',
  })
  const grants = auth({ calls: 100, minutes: 90, fen: 400, stepLimit: 3, explore: 15 })
  grants.members[0].calls = 50
  grants.members[0].fen = 400
  const result = []
  const finding = { kind: '想法', title: '多条记录可能对应同一状态', body: '应区分修订顺序和到达顺序。' }
  chat.hub.driver = async x => {
    const rec = { resumed: x.plan.c.resume, prompt: x.prompt }
    result.push(rec)
    for (let i = 0; i < (result.length === 1 ? 8 : 1); i++) {
      x.bill(5000)
      x.onResponse()
      x.usage({ input_tokens: 400, output_tokens: 100, total_tokens: 500, prompt_cache_hit_tokens: 200 })
    }
    rec.board = await x.invoke('lab_board', {})
    rec.entry = await x.invoke('lab_finding', finding)
    if (result.length === 1) {
      await x.invoke('lab_board', {})
      await x.invoke('lab_board', {})
    } else await x.invoke('lab_next', { intent: '休息' })
  }
  const { batch } = runner.start(grants)
  await step(100)
  const one = summary()
  assert.equal(one.totals.used, 8)
  assert.equal(one.members[0].reason, '')
  assert.equal(one.members[0].retry.kind, 'steps')
  assert.equal(one.stale, 0)
  assert.equal(result[0].entry.ok, true, JSON.stringify(result[0].entry))
  await step(1000)
  assert.equal(result.length, 1)
  plan(s, t.id, 'me', { action: 'task', title: '请额外核验乱序样本' })
  await step(10000)
  assert.equal(status().current, batch)
  assert.equal(result.length, 2)
  assert(result[1].resumed)
  assert.match(result[1].prompt, /接续行动/)
  assert.match(JSON.stringify(result[1].board), /额外核验乱序/)
  assert.equal(result[1].entry.replayed, true)
  assert.equal(s.one('SELECT count(*) n FROM lab_entries WHERE actor=?', a).n, 1)
  assert.equal(summary().totals.used, 9)
  assert.equal(summary().members[0].calls, 0)
  assert.equal(summary().totals.apiRequests, 9)
  assert.equal(summary().totals.counted, 0)
  assert.equal(summary().members[0].retry, undefined)
  assert.equal(summary().members[0].reason, '')
  assert.equal(summary().members[0].resting, true)
  assert.equal(summary().deadline, one.deadline)
  assert(summary().totals.charges > one.totals.charges)
})
test('一次订阅查询故障不丢未读，不消费次数，15 秒后只重查本人，重新验真后才开始', async ctx => {
  const { s, t, a, runner, chat, summary, auth, step } = fixture(ctx, {
    count: 1,
    provider: 'agy',
    model: 'gemini-helium-high',
  })
  const calls = [],
    responses = []
  chat.hub.models.quota = async (provider, force, model) => {
    calls.push({ provider, force, model })
    if (calls.length === 1) throw new Notice('无法确认 Antigravity 订阅用量，请检查官方 CLI 登录和网络。')
    return { windows: [{ minutes: 300, remaining: 68 }] }
  }
  chat.hub.driver = async x => {
    responses.push(x.prompt)
    x.bill()
    await x.invoke('lab_next', { intent: '休息' })
  }
  runner.start(auth())
  await step(0)
  assert.equal(summary().members[0].retry.kind, 'quota')
  assert.equal(summary().members[0].seen, 0)
  assert.equal(summary().totals.used, 0)
  assert.equal(summary().stale, 0)
  assert.equal(s.one('SELECT count(*) n FROM usage_log').n, 0)
  await step(14900)
  assert.equal(calls.length, 1)
  await step(101)
  assert.equal(calls.length, 2)
  assert.equal(calls[1].force, true)
  assert.equal(calls[1].model, 'gemini-helium-high')
  assert.equal(responses.length, 1)
  assert.equal(summary().members[0].quota.windows[0].remaining, 68)
  assert.equal(summary().members[0].reason, '')
  assert.equal(summary().totals.used, 1)
})
test('反复无法核验订阅时按 15、45、120 秒退避，允许单独重试，真实保留线始终生效', async ctx => {
  const { t, a, runner, chat, summary, auth, step, status } = fixture(ctx, { count: 1 })
  let queries = 0,
    models = 0
  chat.hub.models.quota = async () => {
    if (++queries <= 4) throw new Error('synthetic outage')
    return { windows: [{ remaining: 5, minutes: 300 }] }
  }
  chat.hub.driver = async x => {
    models++
    x.bill()
  }
  const { batch } = runner.start(auth())
  for (const ms of [0, 15000, 45000, 120000]) await step(ms)
  const row = summary().members[0]
  assert.equal(queries, 4)
  assert.match(row.reason, /多次无法确认/)
  assert.equal(models, 0)
  assert.equal(row.retry.due, 0)
  runner.member({ action: 'retry', topic: t.id, batch, actor: a })
  await step(1)
  assert.equal(queries, 5)
  assert.equal(models, 0)
  assert.match(summary().members[0].reason, /保留线/)
  await step(15000)
  assert.equal(status().state, 'paused')
  assert.equal(summary().totals.used, 0)
})
test('超时、步数限制按成员独立接续，连续三段无成果后才停，额度不足时不自动重启', async ctx => {
  const { t, a, runner, chat, summary, auth, step, status } = fixture(ctx, { count: 1 })
  const options = auth({ calls: 12, stepLimit: 1 })
  options.members[0].calls = 6
  let n = 0
  chat.hub.driver = async x => {
    x.bill()
    n++
    if (n === 1) throw new DOMException('synthetic', 'TimeoutError')
    if (n === 4) {
      await x.invoke('lab_next', { intent: '休息' })
      return
    }
    await x.invoke('lab_board', {})
    await x.invoke('lab_board', {})
  }
  const { batch } = runner.start(options)
  await step(0)
  assert.equal(summary().members[0].retry.kind, 'time')
  await step()
  assert.equal(summary().members[0].retry.kind, 'steps')
  await step()
  assert.match(summary().members[0].reason, /连续接续/)
  await step()
  assert.equal(n, 3)
  assert.equal(status().state, 'paused')
  const remaining = summary().remaining
  runner.member({ action: 'retry', batch, topic: t.id, actor: a })
  await step(60000)
  assert.equal(summary().remaining, remaining)
  assert.equal(n, 3)
  runner.control(t.id, 'resume')
  await step()
  assert.equal(n, 4)
  assert.equal(summary().members[0].reason, '')
  assert.equal(summary().totals.used, 4)
  assert.throws(() => runner.member({ action: 'retry', batch: batch + 99, topic: t.id, actor: a }), /批次/)
})
test('暂停和重启前一版已停用的三人，沿用 90 分钟批次，手动暂停的第四人保持暂停', async ctx => {
  const { s, t, people, runner, chat, summary, auth, step, clock, status } = fixture(ctx, { count: 4 })
  const reasons = [
    '已达本次行动的模型请求次数上限。',
    '无法确认 Antigravity 订阅用量，请检查官方 CLI 登录和网络。',
    '达到时间上限。',
  ]
  const { batch } = runner.start(auth({ minutes: 90, parallel: 4, calls: 100 }))
  for (const [i, reason] of reasons.entries()) {
    s.run('UPDATE lab_limits SET seen=4,reason=? WHERE actor=? AND batch=?', reason, people[i].id, batch)
  }
  const target = { topic: t.id, batch, actor: people[3].id }
  runner.member({ ...target, action: 'pause' })
  clock.advance(1446420)
  runner.control(t.id, 'pause')
  const snapshot = summary()
  assert.equal(snapshot.remaining, 3953580)
  clock.advance(12000000)
  const responses = []
  chat.hub.driver = async x => {
    x.bill()
    responses.push(x.plan.c.actor)
    await x.invoke('lab_next', { intent: '休息' })
  }
  runner.control(t.id, 'resume')
  assert.equal(summary().deadline, clock.now() + snapshot.remaining)
  await step(0)
  assert.equal(status().state, 'running')
  assert.deepEqual(
    responses.slice().sort(),
    people
      .slice(0, 3)
      .map(x => x.id)
      .sort(),
  )
  runner.member({ ...target, action: 'retry' })
  await step(5000)
  assert.equal(responses.filter(p => p === target.actor).length, 1)
  assert.equal(responses.length, 4)
  assert.equal(summary().totals.used, 4)
})
test('研究用长实验脚本正常执行，超过新上限会得到准确字段和长度，参数不以半段 JSON 进入回执', async ctx => {
  const { s, runner, chat, auth, step } = fixture(ctx, { count: 1 })
  const replies = []
  chat.hub.driver = async x => {
    x.bill()
    for (const args of [
      { code: '//' + 'x'.repeat(8100) + '\nprint(data[0]+4)', input: '[3]' },
      { code: 'x'.repeat(24001) },
      { code: 'print(1)', input: [1] },
    ])
      replies.push(await x.invoke('lab_trial', args))
  }
  runner.start(auth())
  await step()
  assert.equal(replies[0].output, '7')
  assert.equal(replies[0].success, true)
  assert.match(replies[1].error, /code.+24001.+24000/)
  assert.match(replies[2].error, /input.+JSON/)
  assert.equal(s.one('SELECT count(*) n FROM lab_trials').n, 1)
  assert.equal(
    JSON.parse(s.one("SELECT args FROM agent_calls WHERE tool='lab_trial' ORDER BY id LIMIT 1").args)
      .codeLength,
    8119,
  )
})

test('在途单人暂停撤销旧工具调用，伙伴继续，已用额度不回退，再次唤醒只派一个新段', async ctx => {
  const { s, t, a, b, runner, chat, summary, auth, clock, wait, step } = fixture(ctx, { count: 2 })
  const both = Promise.withResolvers(),
    unfreeze = Promise.withResolvers()
  let entered = 0,
    originalTask,
    resumedTask
  const results = []
  const count = new Map()
  chat.hub.driver = async x => {
    x.bill()
    const actor = x.plan.c.actor
    count.set(actor, (count.get(actor) || 0) + 1)
    if (actor === a && count.get(a) === 1)
      originalTask = (await x.invoke('update_working_memory', { progress: '暂停前的工作' })).currentWork
    else if (actor === a) resumedTask = x.plan.c.resume && x.plan.c.taskId
    if (++entered === 2) both.resolve()
    if (entered <= 2) {
      await unfreeze.promise
      try {
        results.push({
          actor,
          ok: (await x.invoke('send_message', { text: actor === a ? '撤销之后不应显示' : '伙伴继续' })).ok,
        })
      } catch {
        results.push({ actor, ok: false })
      }
    }
    if (!x.signal.aborted) await x.invoke('lab_next', { intent: '休息' })
  }
  const { batch } = runner.start(auth({ parallel: 2 }))
  const target = { topic: t.id, actor: a, batch }
  runner.tick()
  await both.promise
  runner.member({ ...target, action: 'pause' })
  assert.throws(() => runner.member({ ...target, action: 'retry' }), /退出中/)
  unfreeze.resolve()
  await wait()
  assert.equal(results.find(x => x.actor === a).ok, false)
  assert.equal(results.find(x => x.actor === b).ok, true)
  assert.equal(s.last(t.room).body, '伙伴继续')
  assert.equal(summary().totals.used, 2)
  assert.equal(summary().members.find(x => x.actor === a).held, true)
  runner.member({ ...target, action: 'retry' })
  await step(100)
  assert.equal(summary().totals.used, 3)
  assert.equal(count.get(a), 2)
  assert.equal(count.get(b), 1)
  assert(originalTask)
  assert.equal(resumedTask, originalTask)
})

test('付费请求发出后没有确定回执，不自动重复，成员重试和整轮继续均须先核查', async ctx => {
  const { s, t, a, runner, chat, summary, auth, step } = fixture(ctx, {
    count: 1,
    provider: 'deepseek',
    model: 'deepseek-flash',
  })
  let count = 0
  chat.hub.driver = async x => {
    count++
    x.bill(5000)
    throw new DOMException('test timeout', 'TimeoutError')
  }
  const { batch } = runner.start(auth())
  await step(50)
  assert.match(summary().members[0].reason, /未确认/)
  assert.equal(summary().totals.used, 1)
  assert.ok(s.one("SELECT id FROM ctx_ops WHERE state='unknown' AND tool='model'"))
  assert.throws(() => runner.member({ topic: t.id, actor: a, batch, action: 'retry' }), /尚未确认/)
  await step()
  assert.throws(() => runner.control(t.id, 'resume'), /结果不明/)
  assert.equal(count, 1)
})

function mixed(ctx, calls = 1, fen = 80) {
  const f = fixture(ctx, { count: 2 })
  const { s, a, auth } = f
  s.run("UPDATE people SET provider='deepseek',model='deepseek-flash' WHERE id=?", a)
  savePolicy(s, a, { mode: 'native', cents: 20, dailyCents: 100, settleFlash: true })
  const grants = auth({ calls, fen, parallel: 2, flexible: true, explore: 15 })
  grants.members[0] = { actor: a, provider: 'deepseek', model: 'deepseek-flash', fen, pooled: true }
  grants.members[1].calls = calls
  return { ...f, grants }
}
function paidReceipt(x) {
  x.bill(5000)
  x.onResponse()
  x.usage({ input_tokens: 400, output_tokens: 100, total_tokens: 500, prompt_cache_hit_tokens: 200 })
}
test('混合课题最后一个订阅回合不排斥 API。跨过 8 次、跨段、跨日常次数池仍只扣经费，审计保留每笔预留和结算', async ctx => {
  const { s, t, a, b, chat, runner, grants, step, summary } = mixed(ctx)
  s.set('limit', '1')
  const started = Promise.withResolvers()
  let paid = 0,
    subscribed = 0
  chat.hub.driver = async x => {
    if (x.plan.c.actor === b) {
      x.bill()
      subscribed++
      started.resolve()
    } else {
      await started.promise
      paid++
      for (let i = 0; i < 11; i++) paidReceipt(x)
      if (paid === 1) {
        await x.invoke('lab_next', { intent: '继续', plan: '下一段复核摘要', minutes: 0 })
        return
      }
    }
    await x.invoke('lab_next', { intent: '休息' })
  }
  const { batch } = runner.start(grants)
  // A pre-upgrade row with its own obsolete 1-request cap.
  s.run('UPDATE lab_limits SET calls=1 WHERE actor=? AND batch=?', a, batch)
  await step()
  assert.equal(subscribed, 1)
  assert.equal(paid, 1)
  assert.equal(summary().totals.apiRequests, 11)
  await step(70000)
  const data = summary()
  assert.equal(paid, 2, JSON.stringify(data.members))
  assert.equal(subscribed, 1)
  assert.equal(data.totals.counted, 1)
  assert.equal(data.totals.apiRequests, 22)
  assert.equal(data.totals.used, 23)
  assert.equal(data.members.find(x => x.actor === a).calls, 0)
  assert.equal(
    s.counts().reduce((n, r) => n + r.total, 0),
    1,
  )
  assert.equal(s.one("SELECT total FROM calls WHERE provider='deepseek'").total, 22)
  assert.throws(() => s.bill('codex'), /已达上限/)
  assert.throws(() => s.bill('deepseek'), /已达上限/)
  s.set('limit', '0')
  assert.throws(() => s.bill('deepseek', true), /关闭/)
  const history = audit(s, t.room, 10, { actor: a })
  assert.equal(history.length, 2)
  for (const run of history) {
    assert.equal(run.cost.settled, 11)
    assert.equal(run.cost.yuanReceipts, 11)
    assert(run.cost.net > 0 && run.cost.net < run.reserved)
  }
  assert.equal(
    data.totals.charges,
    history.reduce((n, r) => n + r.cost.yuanNano, 0),
  )
})
test('API 经费不足时未发出请求且订阅可继续。日常调用仍受原限制', async ctx => {
  const { s, chat, runner, grants, step, summary, a } = mixed(ctx, 2, 1)
  s.set('limit', '3')
  s.bill('deepseek')
  let paid = 0,
    subscribed = 0
  chat.hub.driver = async x => {
    if (x.plan.c.actor === a) {
      paidReceipt(x)
      paid++
    } else {
      x.bill()
      subscribed++
      await x.invoke('lab_next', { intent: '继续', plan: '再核对一份原文', minutes: 0 })
    }
  }
  runner.start(grants)
  await step()
  assert.equal(subscribed, 1)
  assert.match(summary().members.find(x => x.actor === a).reason, /研究经费/)
  await step(70000)
  assert.equal(paid, 0)
  assert.equal(subscribed, 2)
  assert.equal(summary().totals.counted, 2)
  assert.equal(summary().totals.apiRequests, 0)
  assert.equal(s.counts().find(x => x.provider === 'deepseek').total, 1)
  assert.throws(() => s.bill('deepseek'), /已达上限/)
})
test('确认窗口已满时，API 成员用原任务和回执接续，不重复发言或借用其他成员额度', async ctx => {
  const { s, t, a, runner, chat, auth, step, summary } = fixture(ctx, {
    provider: 'deepseek',
    model: 'deepseek-flash',
    count: 1,
  })
  const attempts = []
  let original
  chat.hub.driver = async x => {
    paidReceipt(x)
    attempts.push({ resume: x.plan.c.resume, task: x.plan.c.taskId, window: x.contextSize })
    if (attempts.length === 1) {
      original = (await x.invoke('update_working_memory', { progress: '已复算实验并核对时间' })).currentWork
      await x.invoke('send_message', { text: '已经得到测量读数。' })
      throw new ActionLimit('模型确认本段上下文已满，已保留操作回执。', 'context')
    }
    await x.invoke('lab_next', { intent: '休息' })
  }
  runner.start(auth())
  await step()
  assert.equal(summary().members.find(m => m.actor === a).retry.kind, 'context')
  await step()
  assert.ok(original)
  assert.equal(attempts[1].task, original)
  assert.ok(attempts[1].resume)
  assert.equal(attempts[1].window, 1_000_000)
  assert.equal(s.history(t.room).filter(x => x.sender === a).length, 1)
  assert.equal(summary().totals.apiRequests, 2)
  assert.equal(summary().totals.counted, 0)
})
test('纯 API 省略所有次数字段，成员型号只按金额限制。通信故障回执明确时退避 10、45 秒，两次接续失败后停止', async ctx => {
  const { s, t, a, chat, runner, step, auth, summary, clock } = fixture(ctx, {
    provider: 'deepseek',
    model: 'deepseek-flash',
    count: 1,
  })
  let n = 0
  const tasks = []
  chat.hub.driver = async x => {
    paidReceipt(x)
    const state = await x.invoke('update_working_memory', { progress: '完成基线验证' })
    tasks.push(state.currentWork)
    n++
    throw new ActionLimit('OpenCode ACP 通信中断，已保留进度。', 'transport')
  }
  const grants = auth({ modelCaps: [{ provider: 'deepseek', model: 'deepseek-flash', fen: 100 }] })
  delete grants.calls
  delete grants.members[0].calls
  runner.start(grants)
  await step(100)
  for (const [i, delay] of [10000, 45000].entries()) {
    const retry = summary().members[0].retry
    assert.equal(retry.kind, 'transport')
    assert.equal(retry.due - clock.now(), delay)
    assert.equal(retry.attempts, i + 1)
    assert.equal(audit(s, t.room, 1, { actor: a })[0].recovery.due, retry.due)
    await step(3500)
    if (i === 1) assert.equal(requireTopic(s, t.id).state, 'waiting')
    await step(delay - 5300)
    assert.equal(n, i + 1)
    await step(2000)
  }
  assert.match(summary().members[0].reason, /接续两次/)
  assert(tasks[0])
  assert.deepEqual(tasks, [tasks[0], tasks[0], tasks[0]])
  const records = audit(s, t.room, 3, { actor: a })
  assert(!records[0].continued)
  assert.equal(records[1].continued.run, records[0].id)
  assert.equal(records[2].continued.run, records[1].id)
  await step(70000)
  assert.equal(n, 3)
  assert.equal(summary().totals.counted, 0)
  assert.equal(summary().totals.apiRequests, 3)
})

test('行动中心按身份暂停，只撤销在途本人。新任务不唤醒，解除跨会话暂停保留负责人单独暂停，自主休息仍接邀请', async ctx => {
  const { s, t, a, b, runner, chat, summary, auth, wait, step } = fixture(ctx, { count: 2 })
  const both = Promise.withResolvers(),
    release = Promise.withResolvers()
  const orders = [],
    receipts = []
  chat.hub.driver = async x => {
    const actor = x.plan.c.actor
    x.bill()
    orders.push(actor)
    if (orders.length === 2) both.resolve()
    if (orders.length <= 2) {
      await release.promise
      receipts.push([actor, x.signal.aborted])
    }
    if (!x.signal.aborted) await x.invoke('lab_next', { intent: '休息' })
  }
  const grants = auth({ calls: 12 })
  for (const row of grants.members) row.calls = 6
  const { batch } = runner.start(grants)
  const key = { topic: t.id, actor: a, batch }
  const hold = paused => {
    savePolicy(s, a, { ...policy(s, a), paused })
    runner.memberPolicy(a, paused)
  }
  runner.tick()
  await both.promise
  hold(true)
  release.resolve()
  await wait()
  assert.deepEqual(
    new Map(receipts),
    new Map([
      [a, true],
      [b, false],
    ]),
  )
  assert.equal(summary().members.find(x => x.actor === a).pausedEverywhere, true)
  plan(s, t.id, 'me', { action: 'task', title: '核验新出现的反例' })
  await step()
  assert.deepEqual(orders.slice(2), [b])
  hold(false)
  await step()
  assert.equal(orders.filter(id => id === a).length, 2)
  runner.member({ ...key, action: 'pause' })
  hold(true)
  hold(false)
  assert.equal(summary().members.find(x => x.actor === a).held, true)
  plan(s, t.id, 'me', { action: 'task', title: '检查附录是否提供测试集' })
  await step()
  assert.equal(orders.filter(id => id === a).length, 2)
  assert.equal(orders.filter(id => id === b).length, 3)
  assert.equal(summary().totals.used, 5)
})

test('负责人暂停正在研究的整轮或单人，只有对应的显式继续才接上原工作，另行锁定的工作不释放', async ctx => {
  const { s, t, a, b, runner, chat, auth, wait, step } = fixture(ctx, { count: 2 })
  const ready = Promise.withResolvers(),
    finish = Promise.withResolvers()
  const original = new Map(),
    resumed = new Map()
  chat.hub.driver = async x => {
    x.bill()
    const actor = x.plan.c.actor
    if (!original.has(actor)) {
      const work = await x.invoke('update_working_memory', { progress: '中断前核对过的独立结果' })
      original.set(actor, work.currentWork)
      if (original.size === 2) ready.resolve()
      await finish.promise
      x.signal.throwIfAborted()
    } else {
      resumed.set(actor, x.plan.c.resume && x.plan.c.taskId)
      await x.invoke('lab_next', { intent: '休息' })
    }
  }
  const { batch } = runner.start(auth())
  runner.tick()
  await ready.promise
  runner.control(t.id, 'pause')
  finish.resolve()
  await wait()
  const inspect = who => s.one('SELECT * FROM ctx_tasks WHERE id=?', original.get(who))
  assert.equal(inspect(a).hold, 'owner')
  assert.equal(inspect(b).hold, 'owner')
  assert.equal(inspect(a).state, 'paused')
  // A later independent intervention invalidates that exact snapshot.
  s.run("UPDATE ctx_tasks SET version=version+1,reason='用户单独暂停任务' WHERE id=?", original.get(b))
  await step(240000)
  assert.equal(resumed.size, 0)
  runner.control(t.id, 'resume')
  await step()
  assert.equal(resumed.get(a), original.get(a))
  assert(!resumed.get(b))
  assert.equal(inspect(b).hold, 'owner')
  assert.equal(inspect(a).hold, '')
  assert.equal(s.one('SELECT count(*) n FROM lab_charges WHERE batch=?', batch).n, 4)
})
