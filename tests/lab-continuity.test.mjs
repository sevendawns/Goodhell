import test from 'node:test'
import assert from 'node:assert/strict'
import { setup } from './lab-fixture.mjs'
import { Chat } from '../server/chat.mjs'
import { Store } from '../server/store.mjs'
import { Research } from '../server/lab/runner.mjs'
import { publish } from '../server/lab/board.mjs'
import { runTrial } from '../server/lab/trials.mjs'
import { budget } from '../server/lab/limits.mjs'
import { requireTopic } from '../server/lab/core.mjs'
import { pendingReflection, reflectionState, reflectionPacket } from '../server/lab/reflections.mjs'
import { published } from '../server/lab/public.mjs'
import { configure, idleUsage, scheduler } from '../server/autonomy.mjs'
import { savePolicy, policy } from '../server/harness/policy.mjs'
import { historyFor, dayMs } from '../server/context/retention.mjs'
import { reviewDue } from '../server/context/consolidation.mjs'
import { recallExperiences, verified } from '../server/context/experience.mjs'
import { fromOwner, directHint } from '../server/context/direct.mjs'
function lab(ctx, count = 2, blind = false) {
  const f = setup(ctx, { count, blind })
  const { s, people, r, t } = f
  let at = Date.now()
  const now = () => at
  const advance = (ms = 60000) => (at += ms)
  const never = () => assert.fail('live inference or network')
  const chat = new Chat(s, { reply: never, endpoint: never }, () => {}, {
    now,
    coordination: true,
    semantic: false,
    engine: never,
    reactionDelay: 0,
    bubbleDelay: 0,
  })
  chat.hub.driver = never
  const runner = new Research(s, chat, { now, random: () => 0.25 })
  runner.ready()
  const cfg = { autonomy: 'all', daily: 200, quietFrom: 0, quietTo: 0, idleMinutes: 5 }
  const idle = () => configure(s, r, cfg)
  const start = () =>
    runner.start({
      topic: t.id,
      minutes: 90,
      web: false,
      experiments: true,
      parallel: 3,
      explore: 0,
      patience: 8,
      calls: 10,
      fen: 0,
      members: people.map(({ id, provider, model }) => ({ actor: id, model, provider, calls: 5, fen: 0 })),
    }).batch
  const step = async () => {
    advance(100)
    runner.tick()
    await Promise.all([...runner.active.values()].map(x => x.done))
  }
  const review = async actor => chat.run(r.id, actor, true, 0, false, { idle: true, reviewAt: now() })
  const run = async (room, actor, act) => {
    let prompt
    chat.hub.driver = async x => {
      x.bill()
      prompt = x.prompt
      await act?.(x)
    }
    await chat.hub.dispatch({
      room: s.room(room.id),
      view: s.perspective(room.id, actor),
      signal: AbortSignal.timeout(9000),
      semantic: false,
    })
    assert.ok(prompt)
    return prompt
  }
  return {
    ...f,
    now,
    advance,
    chat,
    runner,
    idle,
    start,
    step,
    review,
    run,
    summary: () => budget(s, requireTopic(s, t.id)),
  }
}
const idea = {
  kind: '假说',
  title: '蓝鹊压缩与更正顺序',
  body: '核对蓝鹊压缩时，改判应覆盖旧结论，不能只保留旧话。',
}
async function work(f) {
  const batch = f.start()
  const results = []
  f.chat.hub.driver = async x => {
    x.bill()
    const me = x.plan.c.actor === f.a
    results.push(
      await x.invoke(
        'lab_finding',
        me ? idea : { kind: '分歧', title: '蓝鹊短句有反例', body: '发现错位，顺序还要考虑来源可靠性。' },
      ),
    )
    results.push(await x.invoke('lab_notebook', { kind: '想法', text: 'sealed-in-notebook' }))
  }
  await f.step()
  for (const r of results) assert.equal(r.ok, true, JSON.stringify(r))
  assert.ok(results.length >= 2)
  return batch
}

test('研究室、普通群、本人私聊双向回忆，离开、撤权和独立开题重新核验，未入组者仅能查公开材料', async ctx => {
  const f = lab(ctx)
  const { s, a, b, t, r, chat, run } = f
  const room = s.room(t.room)
  const dm = s.createRoom({ kind: 'direct', members: [a] })
  const outsider = s.savePerson({
    name: '旁听者',
    avatar: '1',
    provider: 'codex',
    model: 'gpt-6.3-astra',
    topics: '',
    talk: 60,
    bio: '',
    prompt: '合成',
  })
  savePolicy(s, outsider.id, { mode: 'native' })
  const extra = s.createRoom({ name: '其他讨论组', members: [outsider.id] })
  const original = s.addMessage(room, b, '蓝鹊压缩核对的代号是讨论现场Q732。')
  s.run('UPDATE messages SET created=created-? WHERE seq=?', 128 * dayMs, original.seq)
  const input = s.addMessage(dm, 'me', '还记得蓝鹊压缩核对的代号吗？')
  const choice = { room: t.room, anchor: original.seq, joined: room.joined[a] }
  fromOwner(s, dm, input, choice)
  assert.equal(directHint(s, dm).room, t.room)
  const msg = s.addMessage(r, 'me', '你在研究室提过的蓝鹊压缩核对，普通讨论组复核值是松树945。')
  const personal = s.addMessage(dm, 'me', '蓝鹊压缩核对的备注是我俩的银杏840。')
  fromOwner(s, dm, personal)
  publish(s, t.id, a, idea)
  const q = await run(dm, a)
  assert.match(q, /讨论现场Q732/)
  assert.match(q, /改判应覆盖旧结论/)
  const person = { actor: a, room: r.id, joined: r.joined[a], anchor: msg.seq }
  const recall = async () =>
    (
      await recallExperiences(s, person, '蓝鹊压缩核对', {
        semantic: false,
        explicit: true,
        until: msg.seq - 1,
      })
    ).list
  const events = await recall()
  assert.ok(events.some(e => e.id === original.seq))
  assert.equal(verified(s, person, events), true)
  assert.match(await run(r, a), /讨论现场Q732/)
  s.addMessage(extra, 'me', '蓝鹊压缩与更正顺序怎么处理？')
  let answer
  const outside = await run(extra, outsider.id, async x => {
    answer = await x.invoke('search_research', { query: '蓝鹊压缩' })
  })
  assert.match(outside, /改判应覆盖旧结论/)
  assert.doesNotMatch(outside, /讨论现场Q732|银杏840|松树945/)
  assert.equal(answer.ok, true)
  assert.equal(answer.items[0].mine, false)
  const got = []
  f.start()
  chat.hub.driver = async x => {
    x.bill()
    got.push({
      who: x.plan.c.actor,
      prompt: x.prompt,
      from: await x.invoke('search_context', { scope: 'experience', query: '蓝鹊压缩核对' }),
      posted: await x.invoke('write_memory', { text: '要区分来源和顺序。' }),
    })
  }
  await f.step()
  assert.equal(got.length, 2)
  const mine = got.find(x => x.who === a)
  assert.equal(mine.from.ok, true, JSON.stringify(mine.from))
  assert.match(JSON.stringify(mine.from), /松树945/)
  assert.match(JSON.stringify(mine.from), /银杏840/)
  assert.ok(got.every(x => x.posted.ok))
  assert.doesNotMatch(JSON.stringify(got.find(x => x.who === b)), /银杏840/)
  f.runner.control(t.id, 'pause')
  savePolicy(s, a, { ...policy(s, a), disabled: ['lab_board'] })
  assert.equal(verified(s, person, events), false)
  assert.ok(!(await recall()).some(e => e.id === original.seq))
  assert.equal(published(s, a).items.length, 0)
  savePolicy(s, a, { ...policy(s, a), disabled: [] })
  s.run("UPDATE lab_topics SET stage='blind' WHERE id=?", t.id)
  assert.equal(verified(s, person, events), false)
  assert.equal(published(s, b).items.length, 0)
  s.run("UPDATE lab_topics SET stage='free' WHERE id=?", t.id)
  s.run('DELETE FROM lab_people WHERE actor=?', a)
  assert.equal(verified(s, person, events), false)
})

test('公开索引只读发布的观点、修订和实验摘要，不收集原数据、个人笔记、草稿及私有实验', async ctx => {
  const { s, t, a, b } = lab(ctx)
  const original = publish(s, t.id, a, idea).entry
  const second = publish(s, t.id, b, {
    ...idea,
    previous: original,
    reason: '增加权重',
    body: '改版蓝鹊压缩加入来源权重。',
  }).entry
  await runTrial(s, t.id, a, { title: '原始未公开样本', code: 'print(1)', private: true })
  const { trial } = await runTrial(s, t.id, b, {
    title: '蓝鹊压缩对照',
    code: 'print(data[0])',
    input: '["unreleased-raw-param"]',
  })
  await runTrial(s, t.id, b, { trial, summary: '蓝鹊小样可以复算。' })
  const r = published(s, b, { query: '蓝鹊' })
  assert.equal(r.items.length, 3)
  assert.equal(r.items.find(x => x.entry === original).revisedBy, second)
  const rec = r.items.find(x => x.trial)
  assert.ok(rec.ran)
  assert.equal(published(s, a, { record: rec.record }).items[0].mine, false)
  assert.doesNotMatch(JSON.stringify(r), /未公开样本|unreleased-raw-param|print\(/)
  assert.ok(published(s, b, { mine: true }).items.every(x => x.mine))
  assert.equal(published(s, b, { query: '毫不相关的主题' }).items.length, 0)
  assert.equal(published(s, a, { record: 9999999999 }).items.length, 0)
  savePolicy(s, a, { ...policy(s, a), disabled: ['search_research'] })
  assert.equal(published(s, a).items.length, 0)
})

test('暂停不反思，结题只排队，下一次授权空闲由参与者独立选择成长，可追溯且不写回别人', async ctx => {
  const f = lab(ctx)
  const { s, t, r, a, b, runner, chat, now, advance, idle, summary } = f
  const batch = await work(f)
  runner.control(t.id, 'pause')
  assert.equal(reflectionState(s, batch).length, 0)
  const calls = summary().totals.used
  runner.control(t.id, 'finish')
  assert.equal(summary().totals.used, calls)
  assert.equal(idleUsage(s).total, 0)
  assert.equal(reflectionState(s, batch).length, 2)
  assert.equal(pendingReflection(s, a, now()).batch, batch)
  const original = s.perspective(r.id, a).original
  s.addMessage(r, 'me', '普通群的语境不混进研究反思')
  s.run(
    'INSERT INTO memory_cycles(actor,room,anchor,started,status,inspected) VALUES(?,?,?,?,?,?)',
    a,
    r.id,
    1,
    now() - 1000,
    '保留原状',
    0,
  )
  assert.equal(reviewDue(s, s.room(r.id), a, now()), true)
  idle()
  advance(721000)
  const timer = scheduler(s, chat, { enabled: false, now })
  let prompt, owner
  chat.models.reply = async (p, sys, user) => {
    owner = p.id
    prompt = sys + user
    const rows = JSON.parse(user).research.records
    const own = rows.find(n => n.self && n.text.includes('蓝鹊'))
    const peer = rows.find(n => !n.self)
    return JSON.stringify({
      action: 'listen',
      changes: [
        {
          op: 'reflect',
          target: own.ref + ',' + peer.ref,
          value: '蓝鹊压缩的分歧提醒我下次先检查样本来源。',
        },
        { op: 'relation', target: peer.ref, value: '对方愿意提供独立的解释。' },
        { op: 'goal', target: own.ref, value: '做一次交叉来源对照。' },
      ],
    })
  }
  assert.equal(await timer.tick(), true)
  timer.close()
  assert.ok(prompt, JSON.stringify(chat.states.get(r.id)))
  assert.match(prompt, /蓝鹊/)
  assert.doesNotMatch(prompt, /sealed-in-notebook|普通群的语境不混/)
  const other = owner === a ? b : a
  assert.equal(idleUsage(s).total, 1)
  assert.equal(summary().totals.used, calls)
  assert.equal(pendingReflection(s, owner, now()), undefined)
  assert.equal(pendingReflection(s, other, now()).batch, batch)
  assert.equal(
    s.one('SELECT count(*) n FROM notes WHERE room=? AND owner=? AND localOnly=0', t.room, owner).n,
    3,
  )
  assert.equal(s.one('SELECT count(*) n FROM notes WHERE owner=?', other).n, 0)
  assert.equal(s.perspective(r.id, a).original, original)
  const cycle = historyFor(s, owner)[0]
  assert.equal(cycle.study, t.title)
  assert.equal(cycle.choices.length, 3)
  assert.equal(cycle.choices[0].sources.length, 2)
  assert.ok(cycle.choices[0].sources.every(x => x.event))
  assert.equal(s.history(r.id).length, 1)
  chat.models.reply = async () => JSON.stringify({ action: 'listen', changes: [] })
  await f.review(other)
  assert.equal(reflectionState(s, batch).filter(x => x.finished).length, 2)
  assert.equal(historyFor(s, other)[0].status, '保留原状')
  runner.control(t.id, 'archive')
  assert.equal(reflectionState(s, batch).length, 2)
  assert.equal(pendingReflection(s, other, now()), undefined)
})

test('关闭后重启服务仍可接续回顾，换模型不丢身份，原生整理只能引用本人的本轮依据', async ctx => {
  const f = lab(ctx, 1)
  const { s, a, r, t, now, runner, idle, dir } = f
  const batch = await work(f)
  runner.control(t.id, 'finish')
  idle()
  const promptBefore = s.perspective(r.id, a).original
  const person = s.person(a)
  s.savePerson({ ...person, provider: 'deepseek', model: 'deepseek-flash' })
  savePolicy(s, a, { mode: 'native', cents: 10, dailyCents: 50 })
  f.advance(721000)
  s.close()
  const store = new Store(dir)
  try {
    const ref = reflectionPacket(store, a, now())
    assert.equal(ref.batch, batch)
    const before = store.one('SELECT count(*) n FROM lab_charges').n
    const chat = new Chat(store, {}, () => {}, { now, semantic: false, reactionDelay: 0 })
    let tools, rejected, result, duplicate
    chat.hub.driver = async x => {
      tools = x.tools.map(t => t.name)
      x.bill(5000)
      rejected = await x.invoke('consolidate_memory', {
        changes: [{ op: 'self', target: 'r123456789', value: '不能伪造来源' }],
      })
      result = await x.invoke('consolidate_memory', {
        changes: [{ op: 'self', target: ref.packet.records[0].ref, value: '我希望以后更早主动检查来源。' }],
      })
      duplicate = await x.invoke('consolidate_memory', { changes: [] })
    }
    await chat.run(r.id, a, true, 0, false, { idle: true, reviewAt: now() })
    assert.deepEqual(tools, ['consolidate_memory'])
    assert.equal(rejected.ok, false)
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.equal(duplicate.ok, false)
    assert.equal(store.one('SELECT count(*) n FROM lab_charges').n, before)
    assert.equal(idleUsage(store).total, 1)
    const dm = store.createRoom({ kind: 'direct', members: [a] })
    assert.equal(store.perspective(dm.id, a).original, promptBefore)
    assert.equal(store.perspective(dm.id, a).self, '我希望以后更早主动检查来源。')
    assert.equal(pendingReflection(store, a, now()), undefined)
    chat.shutdown()
  } finally {
    store.close()
  }
})

test('撤回整理权限或离开课题立即失效，失败后至多在 24 小时后的授权机会重试一次', async ctx => {
  const f = lab(ctx, 1)
  const { s, a, t, runner, chat, idle, advance, review, now } = f
  const batch = await work(f)
  runner.control(t.id, 'finish')
  const flag = disabled => savePolicy(s, a, { ...policy(s, a), disabled })
  flag(['lab_board'])
  assert.equal(pendingReflection(s, a, now()), undefined)
  flag([])
  idle()
  advance(721000)
  let attempts = 0
  chat.models.reply = async (p, sys, user) => {
    attempts++
    if (attempts === 1) flag(['lab_board'])
    else s.run('DELETE FROM lab_people WHERE actor=? AND lab=?', a, t.lab)
    return JSON.stringify({
      action: 'listen',
      changes: [{ op: 'remember', value: '不应写入测试', target: JSON.parse(user).research.records[0].ref }],
    })
  }
  await review(a)
  flag([])
  assert.equal(pendingReflection(s, a, now()), undefined)
  advance(dayMs + 100)
  assert.equal(pendingReflection(s, a, now()).batch, batch)
  await review(a)
  assert.equal(attempts, 2)
  s.run('INSERT INTO lab_people(lab,actor,joined) VALUES(?,?,?)', t.lab, a, now())
  advance(2 * dayMs)
  assert.equal(pendingReflection(s, a, now()), undefined)
  assert.equal(reflectionState(s, batch)[0].attempts, 2)
  assert.equal(s.one('SELECT count(*) n FROM notes WHERE owner=?', a).n, 0)
})

test('仅查额度、无模型活动的成员不入回顾队列，独立开题不提供跨课题信息', async ctx => {
  const f = lab(ctx, 2, true)
  const { s, a, b, t, runner, run, chat, step, start } = f
  let checked = 0
  const logs = []
  chat.hub.models.quota = async () => {
    if (!checked++) throw new Error('mock account read failed')
    return { windows: [{ remaining: 75 }] }
  }
  s.addMessage(f.r, 'me', '蓝鹊压缩的普通群原话QQ99')
  const batch = start()
  chat.hub.driver = async x => {
    x.bill()
    logs.push({ prompt: x.prompt, tools: x.tools.map(t => t.name) })
  }
  await step()
  assert.equal(logs.length, 1)
  assert.doesNotMatch(logs[0].prompt, /QQ99/)
  assert(!logs[0].tools.some(t => ['search_context', 'search_research', 'write_memory'].includes(t)))
  runner.control(t.id, 'pause')
  runner.control(t.id, 'reveal')
  runner.control(t.id, 'finish')
  const items = reflectionState(s, batch)
  assert.equal(items.length, 1)
  assert.equal(s.one('SELECT requests FROM agent_runs WHERE actor=?', items[0].actor).requests, 1)
})
