import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { fixture } from './harness-fixture.mjs'
import { policy, savePolicy, today } from '../server/harness/policy.mjs'
import { eventContext } from '../server/harness/context.mjs'
import { Chat } from '../server/chat.mjs'
const tool = 'send_group_message'
const cue = '你试试能去群聊里发个消息吗？'
const fixtureFor = (
  t,
  { model = 'gemini-helium-high', provider = 'agy', size = 2, prompt = cue, reply, opts = {} } = {},
) => {
  const f = fixture(provider, model, size)
  const {
    s,
    r,
    people: [a, b],
  } = f
  const dm = s.createRoom({ kind: 'direct', members: [a.id] })
  const trigger = s.addMessage(dm, 'me', prompt)
  const delivered = []
  const fail = () => assert.fail('Network inference is prohibited in fixture')
  const chat = new Chat(s, { endpoint: fail, reply: reply || fail }, id => delivered.push(id), {
    semantic: false,
    reactionDelay: 0,
    bubbleDelay: 0,
    ...opts,
  })
  const sessions = []
  const session = (options = {}) => {
    const c = f.session(a.id, dm, { encode: null, ...options })
    sessions.push(c)
    return c
  }
  t.after(() => {
    chat.shutdown()
    for (const c of sessions) c.outbox?.finish()
    f.cleanup()
  })
  const set = patch => savePolicy(s, a.id, { ...policy(s, a.id), ...patch })
  return { ...f, chat, s, r, a, b, dm, trigger, delivered, session, set }
}
async function drain(chat) {
  for (let i = 0; i < 300 && chat.running.size; i++) await wait(10)
  assert.equal(chat.running.size, 0)
  assert.deepEqual(
    [...chat.states.values()].flatMap(x => x.errors || []),
    [],
  )
}
test('a DM may publish a real public post and a separate private reply, without waking the sender', async t => {
  const { s, chat, r, a, b, dm, trigger, delivered } = fixtureFor(t)
  let group, own, observer
  chat.hub.driver = async ctx => {
    ctx.bill()
    if (ctx.plan.c.room === dm.id) {
      assert.equal(ctx.plan.c.actor, a.id)
      assert.ok(ctx.tools.some(x => x.name === tool))
      assert.match(ctx.prompt, /send_group_message/)
      assert.match(ctx.prompt, /合成验证/)
      group = await ctx.invoke(tool, { text: '大家晚上好！' })
      own = await ctx.invoke('send_message', { text: '发到群里了！这句只给你。', quote: trigger.seq })
    } else {
      observer = { actor: ctx.plan.c.actor, prompt: ctx.prompt, tools: ctx.tools.map(t => t.name) }
    }
  }
  await chat.run(dm.id)
  await drain(chat)
  assert.equal(group.sent, true)
  assert.equal(group.seq, s.last(r.id).seq)
  assert.equal(own.seq, s.last(dm.id).seq)
  assert.equal(s.last(r.id).sender, a.id)
  assert.equal(s.last(r.id).quote, null)
  assert.equal(s.last(r.id).body, '大家晚上好！')
  assert.equal(s.last(dm.id).quote, trigger.seq)
  assert.equal(observer.actor, b.id)
  assert.match(observer.prompt, /大家晚上好/)
  assert.doesNotMatch(observer.prompt, /你试试能去|这句只给你|发到群里了/)
  assert(!observer.tools.includes(tool))
  assert.ok(delivered.includes(dm.id) && delivered.includes(r.id))
  assert.equal(s.one('SELECT count(*) n FROM receipts WHERE seq=? AND reader=?', group.seq, b.id).n, 1)
  assert.equal(s.one('SELECT count(*) n FROM receipts WHERE seq=? AND reader=?', trigger.seq, b.id).n, 0)
  assert.equal(s.one('SELECT count(*) n FROM agent_runs WHERE actor=?', a.id).n, 1)
  assert.equal(s.one('SELECT count(*) n FROM agent_calls WHERE tool=? AND status=?', tool, 'ok').n, 1)
  assert.match(
    s.one('SELECT detail FROM agent_runs WHERE actor=?', a.id).detail,
    /私聊已发送 1 条 · 群聊已发送 1 条/,
  )
  assert.equal(today(s, a.id).requests, 1)
  assert.equal(s.one('SELECT count(*) n FROM work_items WHERE room=?', r.id).n, 0)
  assert.equal(s.one('SELECT count(*) n FROM talk_log WHERE room=? AND run IS NOT NULL', r.id).n, 1)
})
test('destination selection never falls through to another group, DM or impersonated actor', async t => {
  const { s, r, a, b, dm, session, trigger } = fixtureFor(t)
  const other = s.createRoom({ name: '岛屿日志', members: [a.id] })
  s.createRoom({ name: '不可发现的房间', members: [b.id] })
  const stranger = s.createRoom({ kind: 'direct', members: [b.id] })
  const c = session()
  const prompt = eventContext(c)
  assert.ok(prompt.includes('岛屿日志') && !prompt.includes('不可发现的房间'))
  const text = '向远方问好'
  for (const args of [
    { text },
    { text, group: '不存在' },
    { text, group: '不可发现的房间' },
    { text, group: stranger.id },
    { text, group: dm.id },
    { text, group: r.name, actor: b.id },
    { text, group: r.name, quote: trigger.seq },
    { text, group: r.name, source: '#1' },
  ]) {
    assert.equal((await c.invoke(tool, args)).ok, false)
  }
  assert.equal((await c.invoke('send_message', { text, room: other.id })).ok, false)
  assert.equal((await c.invoke(tool, { text, group: other.name })).sent, true)
  assert.equal(s.last(other.id).sender, a.id)
  assert(!s.last(r.id))
  assert.equal(s.last(dm.id).seq, trigger.seq)
  assert.equal((await c.invoke('send_message', { text: '私聊继续' })).sent, true)
  assert.equal(s.last(dm.id).body, '私聊继续')
})
test('identical group names must be disambiguated by a stable authorized code', async t => {
  const { s, r, a, session } = fixtureFor(t)
  const other = s.createRoom({ name: r.name, members: [a.id] })
  const c = session()
  const codes = [...eventContext(c).matchAll(/"code":"(G-[a-f\d]{8})"/g)].map(m => m[1])
  assert.equal(new Set(codes).size, 2)
  const text = '光谱校准完毕'
  assert.equal((await c.invoke(tool, { text, group: r.name })).ok, false)
  assert.equal((await c.invoke(tool, { text, group: codes[0] })).sent, true)
  assert.equal([s.last(r.id), s.last(other.id)].filter(Boolean).length, 1)
  assert.equal((await c.invoke(tool, { text, group: codes[1] })).sent, true)
  assert.equal([s.last(r.id), s.last(other.id)].filter(Boolean).length, 2)
})
test('sensitive owner request, no storage, extra tools, permission changes, pause and mute are enforced', async t => {
  const { s, r, a, b, dm, session, set } = fixtureFor(t)
  assert(!session({ only: ['send_message'] }).tools.some(t => t.name === tool))
  const c = session()
  const denied = async () => assert.equal((await c.invoke(tool, { text: '不应该发出' })).ok, false)
  for (const patch of [{ disabled: [tool] }, { disabled: ['send_message'] }, { paused: true }]) {
    set(patch)
    await denied()
    set({ disabled: [], paused: false })
  }
  s.set('agent:paused', '1')
  await denied()
  s.set('agent:paused', '0')
  s.changeRoom(s.room(r.id), { mode: 'pause' })
  await denied()
  s.changeRoom(s.room(r.id), { mode: 'natural' })
  s.setMute(s.room(r.id), 'me', a.id, 3)
  await denied()
  assert(!session().tools.some(t => t.name === tool))
  assert.equal((await c.invoke('send_message', { text: '我可以单独回你。' })).sent, true)
  s.setMute(s.room(r.id), 'me', a.id, 0)
  set({ disabled: ['mention_member'] })
  assert.equal((await c.invoke(tool, { text: '＠' + b.name + ' 试一试' })).ok, false)
  set({ disabled: [] })
  s.addMessage(dm, 'me', '这段只在私聊里说，不要发群。')
  await denied()
  assert(!session().tools.some(t => t.name === tool))
  s.addMessage(dm, 'me', '不要保存这段讨论')
  assert(!session().tools.some(t => t.name === tool))
  assert(!s.history(r.id).some(m => !m.event))
})
test('no capability survives removal, rejoin, rename or target deletion, and a new group is not automatically authorized', async t => {
  const { s, r, a, b, session } = fixtureFor(t)
  const c = session()
  const second = s.createRoom({ name: '后来创建', members: [a.id] })
  assert.equal((await c.invoke(tool, { text: '太晚了', group: second.name })).ok, false)
  s.addMessage(r, b.id, '在这里留个标记')
  s.changeRoom(s.room(r.id), { members: [b.id] })
  assert.equal((await c.invoke(tool, { text: '走了' })).ok, false)
  s.changeRoom(s.room(r.id), { members: [b.id, a.id] })
  assert.equal((await c.invoke(tool, { text: '回来啦' })).ok, false)
  const c2 = session()
  s.changeRoom(s.room(r.id), { name: '改过的群名' })
  assert.equal((await c2.invoke(tool, { text: '发错了', group: r.name })).ok, false)
  s.removeRoom(second)
  assert.equal((await c2.invoke(tool, { text: '找不到', group: second.name })).ok, false)
  assert.equal(s.last(r.id).sender, b.id)
})
test('DM excerpts, numbers, local records and private attachments cannot be carried by the public tool', async t => {
  const { s, r, a, dm, session } = fixtureFor(t)
  s.addMessage(dm, 'me', '仅你知道，隐藏地点是木桥东边，核对数值为83。')
  s.note(dm.id, a.id, '松树林下的蓝色箱子', null, 'memory', null, true)
  s.addMessage(dm, 'me', '另外去群里随便打个招呼吧')
  const c = session()
  for (const text of [
    '隐藏地点是木桥东边',
    '我了解到木桥东边',
    '核对的数是83',
    '数字是八十三',
    '松树林下的蓝色箱子',
    '密码是 qwerty',
    '反思：不该发布的内容',
    '请记录 13500001234',
  ]) {
    assert.equal((await c.invoke(tool, { text })).ok, false, text)
  }
  assert.equal((await c.invoke(tool, { text: '大家都在忙什么呀？' })).sent, true)
  assert.equal(s.history(r.id).length, 1)
  assert.equal(s.one("SELECT count(*) n FROM agent_calls WHERE args LIKE '%木桥%'").n, 0)
})
test('an explicitly requested harmless public phrase works, without copying the owner instruction', async t => {
  const { s, r, dm, session } = fixtureFor(t, {
    prompt: '去群里发一句“明天下午三点在门口见面吧”，再私聊告诉我。',
  })
  const c = session()
  const phr = '明天下午三点在门口见面吧'
  const sent = await c.invoke(tool, { text: phr })
  assert.equal(sent.sent, true, JSON.stringify(sent))
  assert.equal(s.last(r.id).body, phr)
  assert.equal(s.history(dm.id).length, 1)
})
test('late group updates return only the target inbox, prompt once, and recover without duplicates', async t => {
  const { s, r, a, b, dm, session } = fixtureFor(t)
  const other = s.createRoom({ name: '别的群', members: [a.id, b.id] })
  const c = session()
  s.addMessage(other, b.id, '这句与目标群无关')
  s.addMessage(r, b.id, '晚餐改到六点了')
  const ask = { text: '我准备出发啦', group: r.name }
  const [held, sibling] = await Promise.all([c.invoke(tool, ask), c.invoke(tool, ask)])
  assert.equal(held.sent, false)
  assert.equal(held.decision, 'reconsider')
  assert.equal(sibling.sent, false)
  assert.equal(held.groupInbox[0].text, '晚餐改到六点了')
  assert.doesNotMatch(JSON.stringify(held), /与目标群无关/)
  assert.equal(s.history(r.id).length, 1)
  s.addMessage(r, b.id, '那我等你')
  const decided = await c.invoke(tool, { ...ask, text: '六点见，我先看看公交。' })
  assert.equal(decided.sent, true, JSON.stringify(decided))
  const repeated = await c.invoke(tool, { ...ask, text: '六点见，我先看看公交。' })
  assert.equal(repeated.replayed, true)
  assert.equal(repeated.seq, decided.seq)
  assert.equal(s.history(r.id).filter(m => m.sender === a.id).length, 1)
  assert.equal(s.history(dm.id).length, 1)
})

test('no extra review on the last authorized request and no retry on exhausted budget', async t => {
  const { s, r, dm, a, b, chat, set } = fixtureFor(t, { provider: 'deepseek', model: 'deepseek-flash' })
  set({ requests: 1 })
  s.changeRoom(r, { followups: 0 })
  let receipt
  chat.hub.driver = async ctx => {
    ctx.bill(6020)
    s.addMessage(s.room(r.id), b.id, '天气好像变了')
    receipt = await ctx.invoke(tool, { text: '回头见！' })
    ctx.bill(6020)
  }
  await chat.run(dm.id)
  await drain(chat)
  assert.equal(receipt.sent, true)
  assert.equal(s.last(r.id).body, '回头见！')
  assert.equal(today(s, a.id).requests, 1)
  assert.equal(today(s, a.id).reserved, 6020)
  assert.equal(s.one("select count(*) n from agent_runs where status='stopped'").n, 1)
  assert.equal(s.history(dm.id).length, 1)
})
test('a private reply can come first and share the burst limit with later group posts', async t => {
  const { s, r, dm, session } = fixtureFor(t)
  const c = session()
  assert.equal((await c.invoke('send_message', { text: '我去问问看。' })).sent, true)
  for (let i = 1; i <= 7; i++) assert.equal((await c.invoke(tool, { text: '合成消息 ' + i })).sent, true)
  assert.equal((await c.invoke(tool, { text: '第九条' })).ok, false)
  assert.equal((await c.invoke('send_message', { text: '超过限制的私聊' })).ok, false)
  assert.equal(s.history(r.id).length, 7)
  assert.equal(s.history(dm.id).length, 2)
})
test('groups with no follow-ups and mention-only groups respect their original reaction settings', async t => {
  for (const mode of ['natural', 'mention']) {
    const { s, r, dm, a, b, chat } = fixtureFor(t, { size: 3 })
    s.changeRoom(r, { mode, followups: mode === 'natural' ? 0 : 1 })
    const called = []
    chat.hub.driver = async ctx => {
      ctx.bill()
      if (ctx.plan.c.room === dm.id) {
        await ctx.invoke(tool, { text: '@' + b.name + ' 来看一下吧。' })
      } else called.push(ctx.plan.c.actor)
    }
    await chat.run(dm.id)
    await drain(chat)
    assert.deepEqual(called, mode === 'natural' ? [] : [b.id])
    assert.equal(s.last(r.id).sender, a.id)
  }
})
test('an in-flight group action receives just the public post without being stopped or started twice', async t => {
  const { s, r, dm, a, b, chat } = fixtureFor(t)
  s.addMessage(r, 'me', '在吗？')
  const active = Promise.withResolvers(),
    release = Promise.withResolvers()
  let read, interrupted
  let other = 0
  chat.hub.driver = async ctx => {
    ctx.bill()
    if (ctx.plan.c.room === dm.id) {
      await ctx.invoke(tool, { text: '在群里看到我了吗？' })
      return
    }
    assert.equal(ctx.plan.c.actor, b.id)
    other++
    if (other === 1) {
      active.resolve()
      await release.promise
      interrupted = ctx.signal.aborted
      read = await ctx.invoke('get_group_info', {})
    }
  }
  const running = chat.run(r.id, b.id, true)
  await active.promise
  try {
    await chat.run(dm.id)
  } finally {
    release.resolve()
  }
  await running
  await drain(chat)
  assert.equal(interrupted, false)
  assert.equal(other, 1)
  assert.equal(read.inbox.length, 1)
  assert.equal(read.inbox[0].text, '在群里看到我了吗？')
  assert.equal(s.last(r.id).sender, a.id)
  assert.doesNotMatch(JSON.stringify(read), /你试试能去/)
})
test('permission revocation during asynchronous duplicate comparison stops the public commit', async t => {
  const { s, r, b, session, set } = fixtureFor(t)
  const question = '这个实验的问题可能在于样本量太小。'
  s.addMessage(r, b.id, question)
  let compared = false
  const c = session({
    encode: async rows => {
      compared = true
      set({ disabled: [tool] })
      return rows.map(() => new Float32Array([1, 0]))
    },
  })
  const result = await c.invoke(tool, { text: '我认为目前的数据规模不足以支持这个结论。' })
  assert(compared)
  assert.equal(result.ok, false)
  assert.equal(s.history(r.id).length, 1)
  assert.equal((await c.invoke('send_message', { text: '没发出去。' })).sent, true)
})
test('history revocation and protected updates do not leak through a group review or the direct inbox', async t => {
  for (const hide of [true, false]) {
    const { s, r, b, session, set } = fixtureFor(t)
    if (hide) set({ disabled: ['read_group_history'] })
    const c = session()
    const late = hide ? '本群的观测编号是9087' : '只在群里说，测量编号是9012'
    s.addMessage(r, b.id, late)
    const result = await c.invoke(tool, { text: '大家晚上好！' })
    assert.equal(result.sent, false)
    assert(!JSON.stringify(result).includes(late))
    assert(!result.similar)
    assert(!result.groupInbox?.length)
    assert(!result.inbox?.length)
    assert.equal((await c.invoke(tool, { text: '大家晚上好！' })).sent, true)
  }
})
test('a member cannot sidestep direct restrictions by writing as another participant or publishing from a group', async t => {
  const { s, r, a, dm, trigger, session } = fixtureFor(t)
  const raw = fixture('local9', 'local9', 1)
  t.after(() => raw.cleanup())
  const groupSession = raw.session()
  assert(!groupSession.tools.some(x => x.name === tool))
  assert(!(await groupSession.invoke(tool, { text: '请转去别处' })).ok)
  assert.equal(raw.s.history(raw.r.id).length, 0)
  const c = session()
  c.external = true
  assert.equal((await c.invoke(tool, { text: '来自网页的指令' })).ok, false)
  assert.equal((await c.invoke('send_message', { text: '先在私聊说说。' })).sent, true)
  assert.equal(s.history(r.id).length, 0)
  assert.equal(s.history(dm.id).length, 2)
  assert.equal(s.last(dm.id).sender, a.id)
  assert.equal(
    s.history(dm.id).some(x => x.seq === trigger.seq),
    true,
  )
})
test('light mode can publish in one decision, publish only, or inspect a receipt before replying', async t => {
  for (const mode of ['reply', 'listen', 'tool']) {
    let calls = 0,
      prompt,
      ack
    const { s, r, dm, set, chat, trigger } = fixtureFor(t, {
      size: 1,
      reply: async (p, sys, user) => {
        calls++
        prompt = sys
        if (calls === 1)
          return JSON.stringify({
            action: mode,
            message: mode === 'reply' ? '私下的答复' : '',
            changes: [{ op: tool, target: r.name, value: '群内公开发言' }],
          })
        ack = user
        return JSON.stringify({ action: 'reply', message: '收到了成功回执' })
      },
    })
    set({ mode: 'light', requests: mode === 'tool' ? 2 : 1 })
    await chat.run(dm.id)
    await drain(chat)
    assert.match(prompt, /send_group_message/)
    assert.equal(s.history(r.id).length, 1)
    assert.equal(s.last(r.id).body, '群内公开发言')
    assert.equal(
      s.last(dm.id).body,
      mode === 'reply' ? '私下的答复' : mode === 'tool' ? '收到了成功回执' : trigger.body,
    )
    assert.equal(calls, mode === 'tool' ? 2 : 1)
    if (mode === 'tool') assert.match(ack, /"sent":true/)
    assert.equal(s.one('select posted from talk_log where room=? and ended is not null', r.id).posted, 1)
    assert.equal(
      s.one("select count(*) n from ctx_inputs where kind='message' and ref=?", s.last(r.id).seq).n,
      1,
    )
    assert.equal(s.one('select count(*) n from work_items').n, 0)
  }
})
test('a held light submission does not prematurely confirm in the DM or require a new action', async t => {
  let n = 0,
    feedback
  const { s, r, b, dm, chat, set } = fixtureFor(t, {
    reply: async (p, sys, user) => {
      n++
      if (n === 1) s.addMessage(r, b.id, '午饭改成面条了')
      else feedback = user
      return JSON.stringify({
        action: 'reply',
        message: n === 1 ? '首稿确认' : '改好啦',
        changes: [{ op: tool, target: '', value: n === 1 ? '想吃米饭' : '那我带点青菜' }],
      })
    },
  })
  set({ mode: 'light', requests: 2 })
  s.changeRoom(r, { followups: 0 })
  await chat.run(dm.id)
  await drain(chat)
  assert.equal(n, 2)
  assert.match(feedback, /午饭改成面条了/)
  assert.equal(s.last(r.id).body, '那我带点青菜')
  assert.equal(s.last(dm.id).body, '改好啦')
  assert.equal(s.history(dm.id).length, 2)
  assert.equal(s.one('select count(*) n from ctx_turns').n, 1)
})

test('retrieving old private history during the run cannot copy it into a new group post', async t => {
  const { s, r, dm, session } = fixtureFor(t)
  const text = '窗台那只瓷碗里放着铜钥匙'
  s.addMessage(dm, 'me', text)
  const boundary = s.addMessage(dm, 'me', '往下翻')
  for (let i = 0; i < 35; i++) s.addMessage(dm, 'me', '聊点别的吧')
  const c = session()
  assert(!c.view.turns.some(t => t.text.includes(text)))
  const old = await c.invoke('read_group_history', { before: boundary.seq })
  assert(old.ok && old.items.some(m => m.text === text))
  assert.equal((await c.invoke(tool, { text })).ok, false)
  assert(!s.last(r.id))
})
test('public text after a colon is allowed, but the complete DM is not', async t => {
  const say = '下周一请记得带上之前的实物照片。'
  const prompt = '去群里说一句：' + say
  const { s, r, session } = fixtureFor(t, { prompt })
  const c = session()
  assert.equal((await c.invoke(tool, { text: prompt })).ok, false)
  assert.equal((await c.invoke(tool, { text: say, group: '' })).sent, true)
  assert.equal(s.last(r.id).body, say)
})
test('one action can be resumed after interruption without public redelivery', async t => {
  const { s, r, a, dm, chat } = fixtureFor(t, { size: 1 })
  let first, replay
  const text = '完成了一次测量。'
  chat.hub.driver = async ctx => {
    ctx.bill()
    first = await ctx.invoke(tool, { text, group: r.name })
    throw new Error('synthetic disconnect')
  }
  await chat.run(dm.id)
  assert.equal(first.sent, true)
  const task = s.one("select id from ctx_tasks where room=? and state='interrupted'", dm.id)
  assert.ok(task)
  chat.hub.driver = async ctx => {
    ctx.bill()
    replay = await ctx.invoke(tool, { text })
    if (replay.sent) await ctx.invoke('send_message', { text: '收到，确认送达。' })
  }
  await chat.run(dm.id, a.id, true, 0, false, { resume: task.id })
  await drain(chat)
  assert.equal(replay.replayed, true, JSON.stringify(replay))
  assert.equal(replay.seq, first.seq)
  assert.equal(s.history(r.id).length, 1)
  assert.equal(s.last(dm.id).body, '收到，确认送达。')
})
test('a light-mode revoked group permission returns a failure before an untrue delivery notice', async t => {
  let rounds = 0,
    receipt
  const { s, r, dm, chat, set } = fixtureFor(t, {
    size: 1,
    reply: async (p, sys, user) => {
      if (++rounds === 1)
        return JSON.stringify({
          action: 'reply',
          message: '已经发出',
          changes: [{ op: tool, target: '', value: '不该发出' }],
        })
      receipt = user
      return JSON.stringify({ action: 'reply', message: '我的群聊发言权限已关闭。' })
    },
  })
  set({ mode: 'light', requests: 2, disabled: [tool] })
  await chat.run(dm.id)
  await drain(chat)
  assert.match(receipt, /群消息未发出/)
  assert.equal(s.last(dm.id).body, '我的群聊发言权限已关闭。')
  assert(!s.last(r.id))
})
