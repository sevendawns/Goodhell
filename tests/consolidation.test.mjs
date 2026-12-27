import test from 'node:test'
import fs from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { syncBuiltinESMExports } from 'node:module'
import assert from 'node:assert/strict'
import { fixture } from './harness-fixture.mjs'
import { Chat } from '../server/chat.mjs'
import { Store } from '../server/store.mjs'
import { scheduler, configure, idleUsage } from '../server/autonomy.mjs'
import { savePolicy, policy } from '../server/harness/policy.mjs'
import { historyFor, strength, rankMemory, dayMs, openIntentions } from '../server/context/retention.mjs'
import { reviewDue } from '../server/context/consolidation.mjs'
import { budgetFor, limitFor, capKey } from '../server/context/budget.mjs'
import { searchPersonal } from '../server/semantic.mjs'
import { meter } from '../server/usage.mjs'
import { Models } from '../server/providers.mjs'
import { mountContext } from '../server/context/owner.mjs'
import { recallExperiences } from '../server/context/experience.mjs'
import { setLinks } from '../server/message-links.mjs'
import { roll, searchEpisodes } from '../server/context/episodes.mjs'
const change = (op, target, value = '') => ({ op, target, value })
const listen = (...changes) => JSON.stringify({ action: 'listen', message: '', changes })
const init = (t, provider = 'agy', n = 1) => {
  const f = fixture(provider, provider === 'agy' ? 'gemini-helium-high' : 'deepseek-flash', n)
  const {
    s,
    r,
    people: [a, b],
  } = f
  const at = Date.now() + 720000
  const clock = { now: at }
  configure(s, r, { autonomy: 'all', daily: 200, quietFrom: 0, quietTo: 0, idleMinutes: 5 })
  const now = () => clock.now
  const reject = () => assert.fail('no inference or network')
  const chat = new Chat(s, { reply: reject, quota: reject, endpoint: reject }, () => {}, {
    now,
    reactionDelay: 0,
    engine: reject,
  })
  chat.hub.driver = reject
  const timer = scheduler(s, chat, { enabled: false, now })
  const note = (body, kind = 'memory', target = null) => s.note(r.id, a.id, body, null, kind, target)
  const old = note('临时讨论定在花园南门')
  const newer = note('已核对通知，讨论移到花园北门')
  const minor = note('试写草稿的字体是蓝色')
  const msg = s.addMessage(r, 'me', '欢迎来看花园里的绣球')
  const run = () => chat.run(r.id, a.id, true, 0, false, { idle: true, reviewAt: now() })
  t.after(() => {
    timer.close()
    chat.shutdown()
    f.cleanup()
  })
  return { ...f, a, b, at, clock, chat, now, timer, note, old, newer, minor, msg, run }
}

test('independent light review handles decisions, identity, values and evidence in one slot, survives model change and restart', async t => {
  const { s, r, a, b, dir, timer, chat, note, old, newer, minor, msg, now } = init(t, 'agy', 2)
  const historic = note('我以前偏爱先读结论', 'self')
  const relation = note('刚认识他', 'relation', b.id)
  const ori = s.perspective(r.id, a.id).original
  const dm = s.createRoom({ kind: 'direct', members: [a.id] })
  s.note(dm.id, a.id, 'dm-omitted')
  s.note(r.id, b.id, 'other-omitted')
  s.note(r.id, a.id, 'diary-omitted', null, 'diary')
  s.note(r.id, a.id, '不要记 protected-omitted')
  const stranger = s.createRoom({ name: '其他群', members: [a.id] })
  s.addMessage(stranger, 'me', 'foreign-room-omitted')
  let calls = 0,
    prompt
  chat.models.reply = async (p, sys, user, signal, id, images, plan) => {
    calls++
    prompt = sys + user
    assert.deepEqual(images, [])
    assert.equal(plan.purpose(), 'memory')
    return listen(
      change('revise', '#' + old + ',#' + newer, '已改在花园北门讨论'),
      change('fade', String(minor)),
      change('keep', '#' + newer),
      change('self', '#' + historic, '我现在更看重证据'),
      change('relation', '#' + relation + ',m' + msg.seq, '开始了解对方'),
      change('reflect', 'm' + msg.seq, '花园的话题值得再聊'),
      change('values', '#' + historic, '尊重事实'),
      change('goal', 'm' + msg.seq, '认识更多植物'),
    )
  }
  assert.equal(await timer.tick(), true)
  assert.equal(calls, 1)
  assert.ok(
    prompt.includes('刚认识他') && prompt.includes('我以前偏爱先读结论') && !prompt.includes('omitted'),
  )
  assert.equal(idleUsage(s).total, 1)
  assert.equal(s.history(r.id).length, 1)
  assert.equal(s.all('select * from ctx_tasks').length, 0)
  assert.equal(s.all('select * from receipts where reader=?', a.id).length, 0)
  assert.equal(s.one('select count(*) n from memory_choices').n, 8)
  assert.equal(historyFor(s, b.id).length, 0)
  assert.deepEqual(
    historyFor(s, a.id)[0].choices[0].sources.map(n => n.id),
    [old, newer],
  )
  assert.equal(s.one('select count(*) n from notes where archived=1').n, 0)
  assert.equal(s.personalNotes(a.id).find(n => n.id === old).body, '临时讨论定在花园南门')
  assert(!reviewDue(s, s.room(r.id), a.id, now() + dayMs - 10))
  s.savePerson({ ...a, model: 'replaced', provider: 'codex' })
  const reboot = new Store(dir)
  try {
    for (const id of [r.id, dm.id, stranger.id]) {
      const view = reboot.perspective(id, a.id)
      assert.equal(view.original, ori)
      assert.equal(view.self, '我现在更看重证据')
      assert.equal(view.impressions.find(x => x.id === b.id).body, '开始了解对方')
      assert(!view.memory.some(n => n.id === old))
      assert(view.memory.some(n => n.text.includes('花园北门')))
      assert(view.direction.some(x => x.body === '尊重事实'))
    }
    assert(!reboot.perspective(r.id, b.id).memory.some(x => x.text.includes('北门')))
    assert.equal(reboot.one('pragma quick_check').quick_check, 'ok')
  } finally {
    reboot.close()
  }
})

test('fade has a 14-day half-life, does not erase sources, can be recalled actively and promoted again', async t => {
  const { s, r, a, clock, at, chat, minor, run } = init(t)
  assert.equal(strength('fade', at, at), 1)
  assert.equal(strength('fade', at, at + 14 * dayMs), 0.5)
  assert.equal(strength('fade', at, at + 28 * dayMs), 0.25)
  assert.ok(rankMemory({ retention: 'keep' }, 3) > rankMemory({}, 3))
  chat.models.reply = async () => listen(change('fade', '#' + minor))
  await run()
  s.run('update memory_choices set decided=? where note=?', Date.now() - 200 * dayMs, minor)
  assert(!s.perspective(r.id, a.id).memory.some(x => x.id === minor))
  const args = { room: r.id, owner: a.id, kind: 'recall', query: '试写草稿的字体是蓝色' }
  assert(!(await searchPersonal(s, { ...args, auto: true })).results.some(n => n.id === minor))
  assert((await searchPersonal(s, args)).results.some(n => n.id === minor && n.retention === 'fade'))
  clock.now += dayMs
  await run()
  assert.equal(s.one('select count(*) n from memory_choices').n, 1)
  clock.now += dayMs
  chat.models.reply = async () => listen(change('keep', '#' + minor))
  await run()
  assert(s.perspective(r.id, a.id).memory.some(n => n.id === minor && n.status === '特意记住'))
  assert.equal(historyFor(s, a.id)[0].choices[0].op, 'keep')
  assert.equal(historyFor(s, a.id).at(-1).choices[0].current, false)
})

test('identity and relationship revisions are compared to prior versions and may be left unchanged', async t => {
  const { s, a, b, r, chat, run, note } = init(t, 'codex', 2)
  note('旧的看法', 'self')
  note('现在的看法', 'self')
  note('初次印象', 'relation', b.id)
  note('后来的印象', 'relation', b.id)
  const initial = s.personalNotes(a.id)
  let refs
  chat.models.reply = async (p, sys, user) => {
    refs = JSON.parse(user).notes
    return listen()
  }
  await run()
  for (const text of ['旧的看法', '现在的看法', '初次印象', '后来的印象'])
    assert(refs.some(n => n.text === text))
  assert.equal(historyFor(s, a.id)[0].status, '保留原状')
  assert.deepEqual(s.personalNotes(a.id), initial)
  assert.equal(s.history(r.id).length, 1)
})

test('a long day is sampled across time with the last two turns, skips protected exchanges and does not replay', async t => {
  const { s, r, a, chat, run, now } = init(t)
  const other = s.createRoom({ name: '另一个群', members: [a.id] })
  const add = (room, who, text) => s.addMessage(room, who, text, '', null, Date.now(), true)
  s.tx(() => {
    add(r, 'me', '不要记，标记 hidden-0')
    add(r, a.id, '更正 hidden-1')
    add(r, 'me', '继续研究')
    add(r, a.id, '更正，上午改在东门集合')
    for (let i = 0; i < 460; i++) {
      add(r, a.id, '这是第' + i + '次记录')
      if (i > 400) add(other, 'me', '更正 hidden-2')
    }
    add(r, 'me', '最后两条中的前一条')
    add(r, a.id, '最后一条')
  })
  let got
  chat.models.reply = async (p, sys, user) => {
    got = JSON.parse(user)
    return listen()
  }
  await run()
  assert.equal(got.group.length, 8)
  assert(!JSON.stringify(got.group).includes('hidden'))
  assert(got.group[0].text.includes('东门集合'))
  assert.deepEqual(
    got.group.slice(-2).map(n => n.text),
    ['最后两条中的前一条', '最后一条'],
  )
  const ids = got.group.map(t => Number(t.ref.slice(1)))
  assert(ids.every((id, i) => !i || id > ids[i - 1]))
  assert.equal(reviewDue(s, s.room(r.id), a.id, now() + dayMs), false)
  add(r, 'me', '别记这一轮')
  for (let i = 0; i < 8; i++) add(r, a.id, '这条及回复不能回顾' + i)
  add(r, 'me', '好了')
  assert.equal(reviewDue(s, s.room(r.id), a.id, now() + dayMs), false)
})

test('a note and the message it came from are a single source, never corroboration', async t => {
  const { s, r, a, chat, run, msg } = init(t)
  const ref = s.note(r.id, a.id, msg.body, msg.seq)
  chat.models.reply = async () => listen(change('revise', '#' + ref + ',m' + msg.seq, '新的位置应为西门'))
  await run()
  assert.equal(s.one('SELECT count(*) n FROM memory_choices').n, 0)
  assert.equal(s.one('SELECT count(*) n FROM memory_evidence').n, 0)
  assert.equal(s.message(r.id, msg.seq).body, msg.body)
  assert.equal(s.one('SELECT body FROM notes WHERE id=?', ref).body, msg.body)
})

test('private sources, made-up IDs, ambiguous revisions and conflicting writes roll back the whole batch', async t => {
  const { s, clock, chat, run, old, newer, a, b, r } = init(t, 'agy', 2)
  const dm = s.createRoom({ kind: 'direct', members: [a.id] })
  const dmNote = s.note(dm.id, a.id, 'restricted')
  const foreign = s.note(r.id, b.id, 'foreign')
  for (const attempt of [
    change('keep', '#' + dmNote),
    change('keep', '#' + foreign),
    change('revise', '#' + old, '改为东门'),
    change('remember', 'm9000', '猜的'),
    change('relation', '#' + old, '猜的'),
    change('fade', '#' + newer),
    change('remember', '#' + old, '秘密 token'),
    change('send_message', 'm1', '不能发这个消息'),
  ]) {
    clock.now += dayMs
    chat.models.reply = async () => listen(change('keep', '#' + newer), attempt)
    await run()
    assert.equal(s.one('select count(*) n from memory_choices').n, 0)
    assert.equal(s.one('select count(*) n from memory_visits').n, 0)
    assert.equal(s.one('select count(*) n from ctx_tasks').n, 0)
    assert.equal(s.history(r.id).length, 1)
  }
})

test('no public output even for invalid response, paused, revoked, stale source or updated membership', async t => {
  for (const scenario of [
    'fake',
    'revoke',
    'pause',
    'stale',
    'edit',
    'leave',
    'identity',
    'new message',
    'disable',
  ]) {
    const { s, r, a, b, chat, old, run } = init(t, 'agy', 2)
    chat.models.reply = async () => {
      if (scenario === 'fake')
        return JSON.stringify({
          action: 'reply',
          message: 'unauthorized',
          changes: [change('keep', '#' + old)],
        })
      if (scenario === 'revoke') savePolicy(s, a.id, { ...policy(s, a.id), disabled: ['forget_memory'] })
      if (scenario === 'pause') savePolicy(s, a.id, { ...policy(s, a.id), paused: true })
      if (scenario === 'stale') s.run('delete from notes where id=?', old)
      if (scenario === 'edit') s.run("update notes set body='changed' where id=?", old)
      if (scenario === 'leave') s.changeRoom(s.room(r.id), { members: [b.id] })
      if (scenario === 'identity') s.savePerson({ ...a, model: 'other' })
      if (scenario === 'new message') s.addMessage(s.room(r.id), 'me', '刚才提到了什么？')
      if (scenario === 'disable') s.run("update rooms set autonomy='off'")
      return listen(change('fade', '#' + old))
    }
    await run()
    assert.equal(s.one('select count(*) n from memory_choices').n, 0, scenario)
    assert.equal(s.one("select count(*) n from messages where body='unauthorized'").n, 0)
  }
})

test('scheduled reviews respect quiet time, existing daily and actor cooldowns and skip prohibited material', async t => {
  const { s, r, a, chat, timer, clock, at, run } = init(t)
  const h = new Date(at).getHours()
  s.run('UPDATE rooms SET quietFrom=?,quietTo=?', h, (h + 1) % 24)
  assert.equal(await timer.tick(), false)
  s.run('UPDATE rooms SET quietFrom=0,quietTo=0')
  s.set('idleLimit', '0')
  assert.equal(await timer.tick(), false)
  s.set('idleLimit', '1')
  s.set('agent:paused', '1')
  assert.equal(await timer.tick(), false)
  s.set('agent:paused', '0')
  chat.models.reply = async () => listen()
  assert.equal(await timer.tick(), true)
  assert.equal(idleUsage(s).total, 1)
  clock.now += 86400000
  assert.equal(await timer.tick(), false)
  assert.equal(reviewDue(s, s.room(r.id), a.id, clock.now), false)
  s.set('idleLimit', '5')
  const other = s.createRoom({ name: 'another', members: [a.id] })
  for (let i = 0; i < 6; i++) s.addMessage(other, 'me', '校对日期 ' + i)
  assert(!reviewDue(s, other, a.id, at + dayMs - 1))
  assert(reviewDue(s, other, a.id, at + dayMs))
  s.addMessage(other, 'me', '这段话不要记')
  assert(!reviewDue(s, other, a.id, at + dayMs))
  for (const tool of ['search_memory', 'write_memory', 'consolidate_memory']) {
    savePolicy(s, a.id, { ...policy(s, a.id), disabled: [tool] })
    assert(!reviewDue(s, r, a.id, clock.now))
    await run()
    assert.equal(idleUsage(s).total, 1)
  }
})

test('review lineage is transitive, revoking evidence shelves only its descendants', async t => {
  for (const what of ['edit', 'delete', 'remove original', 'archive']) {
    const { s, r, a, chat, old, minor, msg, clock, run } = init(t)
    chat.models.reply = async () => listen(change('remember', '#' + old + ',m' + msg.seq, '第一层整理结果'))
    await run()
    const first = s.one('select result from memory_choices').result
    clock.now += dayMs
    chat.models.reply = async () => listen(change('reflect', '#' + first, '第二层整理结果'))
    await run()
    assert.equal(s.one('select count(*) n from memory_evidence').n, 3)
    if (what === 'delete') s.run('DELETE FROM notes WHERE id=?', old)
    if (what === 'edit') s.run('UPDATE notes SET body=? WHERE id=?', '已改变', old)
    if (what === 'archive') s.run('UPDATE notes SET archived=1 WHERE id=?', old)
    if (what === 'remove original') s.run('DELETE FROM messages WHERE seq=?', msg.seq)
    assert.equal(s.one("select count(*) n from notes where archived=1 and body like '%整理结果'").n, 2, what)
    assert(!s.personalNotes(a.id).some(n => n.body.includes('整理结果')))
    assert(s.personalNotes(a.id).some(n => n.id === minor))
    assert.equal(s.all('PRAGMA foreign_key_check').length, 0)
  }
})

test('when the original proof disappears a settled task reopens, and old preferences do not apply to manually edited text', async t => {
  for (const scenario of ['edit', 'delete', 'archive', 'original']) {
    const { s, r, a, note, chat, run, minor, msg } = init(t)
    const task = note('我答应把资料发过去', 'todo')
    const done = () => !openIntentions(s, a.id, r.id).some(n => n.id === task)
    chat.models.reply = async () =>
      listen(change('resolve', '#' + task + ',m' + msg.seq, '已交给同伴'), change('fade', '#' + minor))
    await run()
    const result = historyFor(s, a.id)[0].choices[0].result
    assert(done())
    s.run('update messages set star=1 where seq=?', msg.seq)
    assert(done())
    s.run('update notes set body=? where id=?', '已经是另一段记录了', minor)
    assert.equal(s.personalNotes(a.id).find(x => x.id === minor).retention, null)
    assert(done())
    if (scenario === 'edit') s.run('update messages set body=? where seq=?', '改过的原话', msg.seq)
    if (scenario === 'delete') s.run('delete from notes where id=?', result.id)
    if (scenario === 'archive') s.run('update notes set archived=1 where id=?', result.id)
    if (scenario === 'original') s.removeMessage(r.id, msg.seq)
    assert(!done())
    assert(historyFor(s, a.id)[0].choices.every(x => x.invalidated && !x.current))
    assert(!s.personalNotes(a.id).some(x => x.id === result.id))
    assert.equal(s.one('pragma quick_check').quick_check, 'ok')
  }
})

test('explicit lookup of a revised source stays possible, while subject recall ignores the retracted version for this actor only', async t => {
  const { s, r, a, b, chat, run, newer } = init(t, 'agy', 2)
  const raw = s.addMessage(r, 'me', '新年花茶研讨会在北坡白松林举行')
  const note = s.note(r.id, a.id, '新年花茶研讨会在北坡白松林举行', raw.seq)
  chat.models.reply = async () => listen(change('revise', '#' + note + ',#' + newer, '花茶研讨会改在北门'))
  await run()
  const opts = { kind: 'recall', owner: a.id, room: r.id, query: raw.body }
  assert(!(await searchPersonal(s, { ...opts, auto: true })).results.some(x => x.id === note))
  assert((await searchPersonal(s, opts)).results.some(x => x.id === note && x.retention === 'revise'))
  const other = s.createRoom({ name: '来往', members: [a.id, b.id] })
  const recall = async (who, explicit) =>
    (
      await recallExperiences(
        s,
        { room: other.id, actor: who, joined: other.joined[who], anchor: 0 },
        raw.body,
        { tokens: 1300, explicit, semantic: false },
        new AbortController().signal,
      )
    ).list
  assert(!(await recall(a.id, false)).some(x => x.id === raw.seq))
  assert((await recall(a.id, true)).some(x => x.id === raw.seq))
  assert((await recall(b.id, false)).some(x => x.id === raw.seq))
})

test('a native paid actor is restricted to one review tool, honors actor and spend caps, and keeps receipts without recording private drafts', async t => {
  const { s, r, a, run, chat, old, newer, clock } = init(t, 'deepseek')
  let tools, first, refusal, repeat, over
  chat.hub.driver = async ctx => {
    tools = ctx.tools.map(t => t.name)
    ctx.bill(5000)
    refusal = await ctx.invoke('send_message', { text: 'private_draft' })
    first = await ctx.invoke('consolidate_memory', { changes: [change('question', '#' + old)] })
    repeat = await ctx.invoke('consolidate_memory', { changes: [change('keep', '#' + newer)] })
    try {
      ctx.bill(5000)
    } catch (e) {
      over = e
    }
  }
  await run()
  assert.deepEqual(tools, ['consolidate_memory'])
  assert.equal(refusal.ok, false)
  assert.equal(refusal.nextRequests, 1)
  assert.equal(first.ok, true)
  assert.equal(first.nextRequests, 0)
  assert.equal(first.stepsLeft, 0)
  assert.match(first.limitNotice, /回顾结束/)
  assert.equal(repeat.ok, false)
  assert.equal(repeat.nextRequests, 0)
  assert.match(over.message, /已结束/)
  assert.equal(s.history(r.id).length, 1)
  assert.equal(s.one('select reserved from agent_spend').reserved, 5000)
  assert.equal(s.one('select purpose from ctx_usage').purpose, 'memory')
  assert.equal(s.one("select count(*) n from agent_calls where args like '%private_draft%'").n, 0)
  assert.equal(idleUsage(s).total, 1)
  assert.equal(
    s
      .perspective(r.id, a.id)
      .memory.filter(n => n.id === old)
      .every(n => n.status?.includes('存疑')),
    true,
  )
  clock.now += dayMs
  chat.hub.driver = async ctx => ctx.bill(110000)
  await run()
  assert.equal(idleUsage(s).total, 1)
  assert.equal(s.one('select reserved from agent_spend').reserved, 5000)
  assert.equal(s.one('select count(*) n from memory_cycles').n, 1)
})

test('after commitment resolution only the active evidence and the result are used automatically', async t => {
  const { s, r, a, note, run, chat, msg } = init(t, 'deepseek')
  const old = note('已约好补照片', 'commitment')
  let outcome
  chat.hub.driver = async ctx => {
    ctx.bill(100)
    outcome = await ctx.invoke('consolidate_memory', {
      changes: [change('resolve', '#' + old + ',m' + msg.seq, '照片已交给对方')],
    })
  }
  await run()
  assert.equal(outcome.ok, true)
  assert.equal(s.personalNotes(a.id).find(x => x.id === old).retention, 'resolve')
  let next
  chat.hub.driver = async ctx => {
    ctx.bill(100)
    next = ctx.prompt
  }
  await chat.run(r.id, a.id, true)
  assert(!next.includes('已约好补照片'))
  assert(next.includes('照片已交给对方'))
})

function sampleUsage(s, p, r, mode, size, report, charge) {
  const t = s.run(
    "insert into ctx_turns(room,actor,joined,provider,model,mode,event,anchor,started,ended) values(?,?,?,?,?,?,'idle',1,?,?)",
    r.id,
    p.id,
    r.joined[p.id],
    p.provider,
    p.model,
    mode,
    Date.now(),
    Date.now(),
  ).lastInsertRowid
  const u = charge ? meter(s, p, mode, null, 0, Date.now(), { turn: t, purpose: 'idle' }) : null
  if (u) u({ input: charge[0], output: charge[1], cached: 22000 })
  const samples = { messages: [], history: [], summaries: [], work: [], notes: [] }
  return s.run(
    `INSERT INTO ctx_frames(turn,created,layers,loaded,estimate,capacity,source,reserve,method,actual,actualSource,measured,reported,usage)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    t,
    Date.now(),
    JSON.stringify({ client: report?.extra || 0 }),
    JSON.stringify(samples),
    report?.estimate || 9695,
    size || 32768,
    mode === 'native' ? '原生窗口' : '保守预算',
    5500,
    'test',
    charge ? charge[0] + charge[1] : 15000,
    mode === 'native' ? 'Antigravity ACP' : '模型请求回执',
    Date.now(),
    size,
    u?.id || null,
  ).lastInsertRowid
}
test('Gemini idle uses the same identity, provider and model as ACP reference, respects manual ceilings, isolated samples and expiry', t => {
  const { s, r, a, b } = init(t, 'agy', 2)
  const budget = (who = a) => budgetFor(s, who, 'light', { idle: true })
  assert.equal(budget().capacity, 32768)
  assert.equal(budget().target, 7800)
  const ref = sampleUsage(s, a, r, 'native', 1048576)
  sampleUsage(s, a, r, 'light', null, null, [31982, 7734])
  const plan = budget()
  assert.equal(plan.capacity, 1048576)
  assert.equal(plan.client, 23311)
  assert.equal(plan.reserve, 8246)
  assert.equal(plan.target, 7800)
  assert.equal(budget(b).capacity, 32768)
  assert.equal(budget(b).client, 17408)
  const different = { ...a, model: 'other' }
  assert.equal(budget(different).capacity, 32768)
  assert.equal(budget(different).client, 17408)
  sampleUsage(s, a, r, 'light', null, { estimate: 9695 + 23311, extra: 23311 }, [31982, 7734])
  assert.equal(budget().client, 23311)
  assert.equal(limitFor(s, a, 'native').capacity, 1048576)
  // Recent CLI overhead still needs to fit after a week without a native run.
  s.run('UPDATE ctx_frames SET measured=? WHERE id=?', Date.now() - dayMs * 8, ref)
  assert.equal(budget().capacity, 39717)
  assert.equal(budget().target, 7800)
  assert.match(budget().source, /近期客户端开销/)
  s.set(capKey(a, 'native'), '32000')
  assert.equal(budget().capacity, 32000)
  assert(budget().target < 1000)
  s.run('UPDATE ctx_frames SET measured=? WHERE id=?', Date.now(), ref)
  s.set(capKey(a, 'native'), '45000')
  assert.equal(budget().capacity, 45000)
  s.set(capKey(a, 'light'), '38000')
  assert.equal(budget().capacity, 38000)
  assert(budget().target < 7800)
  s.run('UPDATE ctx_frames SET measured=?,created=?', Date.now() - dayMs * 8, Date.now() - dayMs * 8)
  assert.equal(budget().window, undefined)
  assert.equal(budget().capacity, 38000)
  s.set(capKey(a, 'native'), '0')
  s.set(capKey(a, 'light'), '0')
  assert.equal(budget().capacity, 32768)
  assert.equal(budget().client, 17408)
  assert.ok(ref)
})
test('Gemini CLI token totals are billed, never shown as measured occupancy, even for old data', async t => {
  const { s, r, a, run, chat } = init(t)
  sampleUsage(s, a, r, 'native', 1048576)
  const id = sampleUsage(s, a, r, 'light', null, null, [31982, 7734])
  const routes = {}
  mountContext({
    store: s,
    room: key => s.room(key),
    contact: x => x,
    get: (key, fn) => (routes[key] = fn),
    post() {},
    chat,
    models: {},
  })
  const read = frame => routes.context({ room: r.id, actor: a.id, frame })
  const old = read(id)
  assert.equal(old.frame.actual, null)
  assert.equal(old.frames[0].actual, null)
  assert.equal(old.frame.billing.total, 39716)
  assert.equal(s.one('select actual from ctx_frames where id=?', id).actual, 39716)
  const mock = new Models(s)
  // The synthetic transport below never spawns a client. Cover the same
  // billing path on a machine that has never installed Antigravity.
  const original = fs.existsSync
  const executable = join(homedir(), 'AppData', 'Local', 'agy', 'bin', 'agy.exe')
  const probe = t.mock.method(fs, 'existsSync', path => path === executable || original(path))
  syncBuiltinESMExports()
  try {
    mock.quota = async () => ({ blocked: false })
    mock.antigravity = async (p, sys, user, signal, room, images, bill, usage, review) => {
      assert.equal(review, true)
      bill()
      usage({ input: 31982, output: 7734, cached: 24500 })
      return listen()
    }
    chat.models = mock
    await run()
    const f = read().frame
    assert.equal(f.event, 'consolidate')
    assert.equal(f.actual, null)
    assert.equal(f.billing.total, 39716)
    assert.equal(f.billing.input, 31982)
    assert.equal(f.layers.client, 23311)
    assert.equal(
      Object.values(f.layers).reduce((n, v) => n + v, 0),
      f.estimate,
    )
    assert(f.estimate + f.reserve <= f.capacity)
    assert.equal(s.one('select count(*) n from ctx_tasks').n, 0)
  } finally {
    probe.mock.restore()
    syncBuiltinESMExports()
    mock.close()
  }
})
test('a small assembly preference alone no longer prevents Gemini from consolidating', async t => {
  const { s, a, chat, run } = init(t)
  s.set(capKey(a, 'native'), '8192')
  let calls = 0
  chat.models.reply = async () => {
    calls++
    return listen()
  }
  await run()
  assert.equal(calls, 1)
  assert.equal(idleUsage(s).total, 1)
  assert.equal(s.one('select count(*) n from memory_cycles').n, 1)
})

test('owner pause preserves originals and manual searches but skips automatic retrieval and further sleep decisions across the evidence chain', async t => {
  const { s, r, a, b, chat, old, msg, clock, run } = init(t, 'agy', 2)
  chat.models.reply = async () =>
    listen(change('remember', '#' + old + ',m' + msg.seq, '派生资料包括南门的安排'))
  await run()
  const first = s.one('SELECT result FROM memory_choices').result
  clock.now += dayMs
  chat.models.reply = async () => listen(change('reflect', '#' + first, '待核实的派生资料'))
  await run()
  const second = s.one('SELECT result FROM memory_evidence WHERE note=?', first).result
  assert(s.personalNotes(a.id).some(x => x.id === second))
  const own = s.note(r.id, b.id, '南门独立记录')
  s.run('INSERT INTO memory_holds VALUES(?,?)', old, clock.now)
  const ids = [old, first, second]
  assert.deepEqual(
    s.all('SELECT note FROM memory_quiet ORDER BY note').map(x => x.note),
    ids,
  )
  assert(!s.personalNotes(a.id).some(x => ids.includes(x.id)))
  assert(s.personalNotes(b.id).some(x => x.id === own))
  assert(s.personalNotes(a.id, true).some(x => x.id === old && x.quiet === 1))
  const opts = {
    kind: 'recall',
    room: r.id,
    owner: a.id,
    query: '临时讨论定在花园南门',
    signal: AbortSignal.timeout(15000),
  }
  const automatic = await searchPersonal(s, { ...opts, auto: true })
  assert(!automatic.results.some(x => ids.includes(x.id)))
  const manual = await searchPersonal(s, opts)
  assert(manual.results.some(x => x.id === old))
  assert.equal(s.message(r.id, msg.seq).body, msg.body)
  assert.equal(s.one('SELECT count(*) n FROM memory_evidence').n, 3)
  clock.now += dayMs
  let prompt
  chat.models.reply = async (p, sys, user) => {
    prompt = sys + user
    return listen()
  }
  await run()
  assert(prompt)
  assert(!prompt.includes('派生资料') && !prompt.includes('临时讨论定在花园南门'))
  s.run('DELETE FROM memory_holds WHERE note=?', old)
  assert(s.personalNotes(a.id).some(x => x.id === second))
  assert.equal(s.all('PRAGMA foreign_key_check').length, 0)
})
test('pausing a source while a review is running rejects its stale consolidation', async t => {
  const { s, a, chat, old, run } = init(t)
  let invoked = 0
  chat.models.reply = async () => {
    invoked++
    s.run('INSERT INTO memory_holds VALUES(?,?)', old, Date.now())
    return listen(change('remember', '#' + old, '应被取消的整理稿'))
  }
  await run()
  assert.equal(invoked, 1)
  assert(!s.personalNotes(a.id, true).some(x => x.body.includes('应被取消的整理稿')))
  assert.equal(s.one('SELECT count(*) n FROM memory_choices').n, 0)
})

test('夜间整理配对原话与跨越长记录的更正；原话不变但标注撤回时不写入旧草稿', async t => {
  const { s, r, a, chat, run } = init(t)
  const old = s.addMessage(r, 'me', '春季试验第一天读数 83 次。')
  const note = s.note(r.id, a.id, '春季试验记录 83 次。', old.seq)
  for (let i = 0; i < 118; i++) s.addMessage(r, 'me', '准备事项 ' + i)
  const next = s.addMessage(r, 'me', '前面那次是预演数据。')
  for (let i = 0; i < 103; i++) s.addMessage(r, 'me', '其他场地说明 ' + i)
  const link = { source: old.seq, related: [next.seq], kind: '更正' }
  setLinks(s, r.id, 'me', link)
  let snapshot
  chat.models.reply = async (p, sys, user) => {
    snapshot = JSON.parse(user)
    setLinks(s, r.id, 'me', { ...link, kind: '撤回关联' })
    return listen(change('revise', '#' + note + ',m' + next.seq, '不应提交的合并稿'))
  }
  await run()
  assert(snapshot)
  assert(snapshot.group.length <= 8)
  assert.deepEqual(snapshot.corrections, [{ earlier: 'm' + old.seq, correction: 'm' + next.seq }])
  assert(snapshot.group.some(x => x.ref === 'm' + old.seq))
  assert(snapshot.group.some(x => x.ref === 'm' + next.seq))
  assert.equal(s.one('SELECT count(*) n FROM memory_choices').n, 0)
  assert(!s.personalNotes(a.id, true).some(x => x.body.includes('不应提交')))
})

test('分别保留两条原始事实，撤回地点后，时间仍可用，已有合并稿和摘要不再泄露被撤回部分', async t => {
  const { s, r, a, b, chat, run } = init(t, 'agy', 2)
  const place = s.addMessage(r, b.id, '秋季工作坊定在玉桥巷 415 号的阅览室。')
  const time = s.addMessage(r, 'me', '秋季工作坊的时间是周日上午十点。')
  chat.models.reply = async () =>
    listen(
      change('remember', 'm' + place.seq, '工作坊地点是玉桥巷 415 号'),
      change('remember', 'm' + time.seq, '工作坊是周日上午十点'),
      change('remember', 'm' + place.seq + ',m' + time.seq, '周日上午十点去玉桥巷 415 号参加工作坊'),
    )
  await run()
  const merged = () =>
    s
      .personalNotes(a.id)
      .map(n => n.body)
      .filter(x => x.includes('工作坊'))
  assert.equal(merged().length, 3)
  for (let i = 0; i < 62; i++) s.addMessage(r, 'me', '来收拾桌面 ' + i)
  roll(s, r.id, { force: true })
  const c = { room: r.id, actor: a.id, joined: r.joined[a.id], anchor: s.last(r.id).seq }
  const query = '秋季工作坊地点玉桥巷 415 号'
  const search = () => searchEpisodes(s, c, { query }, AbortSignal.timeout(3000), false)
  assert(JSON.stringify(await search()).includes('玉桥巷'))
  s.removeMessage(r.id, place.seq)
  assert.deepEqual(merged(), ['工作坊是周日上午十点'])
  assert(!JSON.stringify(await search()).includes('玉桥巷'))
  roll(s, r.id, { force: true })
  assert(!JSON.stringify(await search()).includes('玉桥巷'))
  const recall = await recallExperiences(s, c, query, { explicit: true, semantic: false })
  assert(!JSON.stringify(recall).includes('玉桥巷'))
  assert(recall.list.some(x => x.id === time.seq))
  const view = s.perspective(r.id, a.id)
  assert(!JSON.stringify(view).includes('玉桥巷'))
  assert(view.memory.some(x => x.text.includes('周日上午十点')))
})
