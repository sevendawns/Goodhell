import { withBge } from './bge-fixture.mjs'
import { authoredPublicText } from '../server/context/authored.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './harness-fixture.mjs'
import { Chat } from '../server/chat.mjs'
import { savePolicy } from '../server/harness/policy.mjs'
import { directHint, fromOwner } from '../server/context/direct.mjs'
import { preview } from '../server/context/preview.mjs'
import { ContextAdapter } from '../server/context/adapter.mjs'
import { setLinks } from '../server/message-links.mjs'
import { recallExperiences, verified } from '../server/context/experience.mjs'
import { estimate } from '../server/context/budget.mjs'

const signal = () => AbortSignal.timeout(12000)
const block = () => assert.fail('unexpected model or network request')
function use(t, provider = 'local9') {
  const f = fixture(provider, 'synthetic', 4)
  const {
    s,
    r,
    people: [a, b, c, d],
  } = f
  s.run('UPDATE rooms SET followups=0, web=0 WHERE id=?', r.id)
  const chat = new Chat(
    s,
    { store: s, reply: block, quota: async () => ({ blocked: false }), endpoint: block },
    () => {},
    { reactionDelay: 0, bubbleDelay: 0, semantic: false, engine: block },
  )
  const drivers = new Map()
  chat.hub.driver = ctx => drivers.get(ctx.plan?.c.actor ?? 'mail')(ctx)
  t.after(() => {
    chat.shutdown()
    f.cleanup()
  })
  function direct(p = a) {
    return s.createRoom({ kind: 'direct', members: [p.id] })
  }
  function owner(dm, text, choice, quote = null) {
    return s.tx(() => {
      const m = s.addMessage(dm, 'me', text, '', quote)
      fromOwner(s, dm, m, choice)
      return m
    })
  }
  const source = (group, p = a) => ({
    room: group.id,
    anchor: s.last(group.id).seq,
    joined: group.joined[p.id],
  })
  async function run(r, p, act, more = {}) {
    let prompt,
      plan,
      called = 0
    drivers.set(more.mail ? 'mail' : p.id, async ctx => {
      prompt = ctx.prompt
      plan = ctx.plan
      called++
      ctx.bill()
      const tool = async (name, args) => {
        const result = await ctx.invoke(name, args)
        assert.equal(result.ok, true, name + ' ' + result.error)
        return result
      }
      await act?.(ctx, tool)
    })
    const room = s.room(r.id)
    await chat.hub.dispatch({
      room,
      view: s.perspective(room.id, p.id),
      signal: signal(),
      semantic: false,
      ...more,
    })
    assert.equal(called, 1)
    return { prompt, plan }
  }
  async function inspect(r, p = a) {
    const frame = await preview(s, { room: r.id, actor: p.id, joined: r.joined[p.id] }, signal())
    return JSON.parse(frame.loaded)
  }
  return { ...f, chat, a, b, c, d, direct, owner, source, run, inspect }
}

test('群里私发给用户 → 简短反馈 → 回群本人接进度，工具范围始终限本会话和选入的公开原文', async t => {
  const { s, r, a, b, c, run, owner, inspect } = use(t)
  const rule = s.addMessage(r, 'me', '每人三次，编号后单独发给我。题目是北塔灯色711。')
  const trigger = s.addMessage(r, b.id, '等一下，题面更正为南塔灯色638', '', rule.seq)
  const other = s.createRoom({ name: '别处', members: [a.id, b.id] })
  const otherMsg = s.addMessage(other, 'me', '另一道问题的内容7429')
  let delivery
  await run(r, a, async (ctx, tool) => {
    delivery = await tool('send_private_message', { member: 'me', text: '1/3 湖蓝宝石9856' })
    assert.equal(delivery.groupSeq, trigger.seq)
  })
  const dm = s.room('dm_' + a.id)
  assert.equal(directHint(s, dm).anchor, trigger.seq)
  const feedback = owner(dm, '错啦，还有两次1679')
  const answer = await run(dm, a, async (ctx, tool) => {
    assert.match(ctx.prompt, /北塔灯色711/)
    assert.match(ctx.prompt, /南塔灯色638/)
    assert.match(ctx.prompt, /错啦，还有两次1679/)
    assert.doesNotMatch(ctx.prompt, /另一道问题的内容7429/)
    assert.match(JSON.stringify(await tool('read_original_messages', { seq: rule.seq })), /北塔灯色711/)
    assert.doesNotMatch(
      JSON.stringify(await ctx.invoke('read_original_messages', { seq: otherMsg.seq })),
      /7429/,
    )
    assert.equal((await ctx.invoke('send_message', { text: '引用群', quote: rule.seq })).ok, false)
    await tool('send_message', { text: '2/3 蓝紫罗兰6148', quote: feedback.seq })
  })
  assert.equal(answer.plan.link.kind, 'group')
  const second = s.last(dm.id)
  s.addMessage(r, 'me', '最新进展呢？')
  const mine = await run(r, a, async (ctx, tool) => {
    for (const phrase of ['湖蓝宝石9856', '错啦，还有两次1679', '蓝紫罗兰6148'])
      assert(ctx.prompt.includes(phrase))
    assert(!ctx.prompt.includes('7429'))
    for (const [name, args] of [
      ['send_message', { text: '答案是湖蓝宝石9856' }],
      ['mention_member', { member: b.id, text: '猜的蓝紫罗兰6148' }],
      ['send_private_message', { member: b.id, text: '蓝紫罗兰6148' }],
      ['update_profile', { signature: '蓝紫罗兰6148' }],
    ])
      assert.equal((await ctx.invoke(name, args)).ok, false, name)
    assert.doesNotMatch(
      JSON.stringify(await ctx.invoke('read_original_messages', { seq: feedback.seq })),
      /1679/,
    )
    await tool('send_message', { text: '已核对，继续下一步。' })
    await tool('send_private_message', { member: 'me', text: '蓝紫罗兰6148 可以再确认一下吗' })
  })
  assert.equal(mine.plan.link.kind, 'private')
  for (const n of [delivery.seq, feedback.seq, second.seq])
    assert(mine.plan.loaded().linked.items.includes(n))
  const audit = s.one('SELECT loaded FROM ctx_frames ORDER BY id DESC LIMIT 1')
  assert.doesNotMatch(audit.loaded, /湖蓝宝石|蓝紫罗兰|错啦/)
  for (const who of [b, c]) {
    const foreign = await run(r, who)
    assert.doesNotMatch(foreign.prompt, /湖蓝宝石|蓝紫罗兰|错啦，还有两次/)
    assert(!foreign.plan.link)
  }
  assert(!(await inspect(other)).linked)
  assert(!s.history(r.id).some(x => /湖蓝宝石|蓝紫罗兰/.test(x.body)))
})

test('旧版来源、引用、关闭、长期保留和成员退群，来源均按群和当次入群批次核对', async t => {
  const { s, r, a, b, c, owner, run, source, direct, inspect } = use(t)
  const dm = direct()
  const second = s.createRoom({ name: '第二处', members: [a.id, c.id] })
  const hidden = s.createRoom({ name: '他人的群', members: [b.id, c.id] })
  const mine = s.addMessage(r, a.id, '第一处确定松林533')
  s.addMessage(second, 'me', '第二处确定竹林661')
  s.addMessage(hidden, 'me', '越界不可见927')
  for (const choice of [
    source(hidden, b),
    { ...source(second), anchor: mine.seq },
    { ...source(r), joined: 99 },
  ]) {
    assert.throws(() => owner(dm, '伪造的来源', choice))
    assert.equal(s.history(dm.id).length, 0)
  }
  owner(dm, '先等通知3166', source(r))
  assert.match((await run(dm, a)).prompt, /松林533/)
  owner(dm, '明天复核4490', source(second))
  assert.equal(directHint(s, dm).room, second.id)
  const latest = await run(dm, a)
  assert.match(latest.prompt, /竹林661/)
  assert.doesNotMatch(latest.prompt, /越界不可见|松林533/)
  const first = (await run(r, a)).prompt
  const next = (await run(second, a)).prompt
  assert.match(first, /先等通知3166/)
  assert.doesNotMatch(first, /明天复核4490/)
  assert.match(next, /明天复核4490/)
  assert.doesNotMatch(next, /先等通知3166/)
  owner(dm, '这次独立说一件事1731', null)
  assert.equal(directHint(s, dm).off, true)
  assert(!(await inspect(dm)).linked)
  assert(!(await inspect(r)).linked)
  assert(!(await inspect(second)).linked)
  owner(dm, '回到这条', undefined, mine.seq)
  assert.equal(directHint(s, dm).anchor, mine.seq)
  assert((await inspect(dm)).linked)
  const old = source(r)
  const left = s.changeRoom(r, { members: r.members.filter(x => x !== a.id) })
  s.addMessage(left, 'me', '离开时不在场')
  assert(!directHint(s, dm))
  const joined = s.changeRoom(left, { members: r.members })
  assert.throws(() => owner(dm, '使用旧入群批次', old))
  s.addMessage(joined, 'me', '重新入群后的第一条')
  assert(!(await inspect(joined)).linked)
  owner(dm, '收到新的', source(joined))
  const rejoined = await run(dm, a)
  assert.doesNotMatch(rejoined.prompt, /松林533|离开时不在场/)
  s.run('UPDATE messages SET created=created-?', 400 * 86400000)
  assert.equal(directHint(s, dm).room, joined.id)
  assert((await inspect(joined)).linked)
  assert((await inspect(dm)).linked)
})

test('三位成员分别交给同一位出题人，双人信件带原题，回群可用本人收件箱，含未单独唤醒的来信', async t => {
  const { s, r, a, b, c, d, run, owner, direct, source, inspect } = use(t)
  const dm = direct(a)
  s.addMessage(r, 'me', '题目公布后请单独联系出题人。')
  const question = s.addMessage(r, a.id, '第二轮我来提问，暮色后的第二座星台1976？')
  owner(dm, '我来答，天鹅7191', source(r))
  const send = async (who, text) => {
    let key
    await run(r, who, async (ctx, tool) => {
      key = (await tool('send_private_message', { member: a.id, text })).id
    })
    return s.one('SELECT * FROM agent_mail WHERE id=?', key)
  }
  const [m1, m2, m3] = await Promise.all([
    send(b, '1/3 鲸鱼2718'),
    send(c, '1/3 白鸽3102'),
    send(d, '1/3 夜莺9457'),
  ])
  assert([m1, m2, m3].every(m => m.readerAt === null))
  const letter = await run(
    r,
    a,
    async (ctx, tool) => {
      assert.deepEqual(
        ctx.tools.map(x => x.name),
        ['send_private_message'],
      )
      assert.match(ctx.prompt, /暮色后的第二座星台1976/)
      assert.match(ctx.prompt, /鲸鱼2718/)
      assert.doesNotMatch(ctx.prompt, /白鸽3102|夜莺9457|天鹅7191/)
      assert.equal((await ctx.invoke('send_private_message', { member: d.id, text: '不能给你' })).ok, false)
      await tool('send_private_message', { member: b.id, text: '复核信息6611' })
    },
    { mail: m1 },
  )
  assert(!letter.plan)
  const reply = s.one('SELECT * FROM agent_mail WHERE sender=? AND recipient=?', a.id, b.id)
  const back = await run(r, b, undefined, { mail: reply })
  assert.match(back.prompt, /暮色后的第二座星台1976/)
  assert.match(back.prompt, /复核信息6611/)
  assert.doesNotMatch(back.prompt, /白鸽3102|夜莺9457|天鹅7191/)
  s.addMessage(r, b.id, '你核对过了吗？')
  const result = await run(r, a, async (ctx, tool) => {
    for (const part of ['鲸鱼2718', '白鸽3102', '夜莺9457', '天鹅7191', '复核信息6611'])
      assert(ctx.prompt.includes(part))
    assert.equal(
      (await ctx.invoke('send_private_message', { member: 'me', text: '他猜了夜莺9457' })).ok,
      false,
    )
    assert.equal(
      (await ctx.invoke('send_private_message', { member: c.id, text: '他猜了鲸鱼2718' })).ok,
      false,
    )
    assert.equal((await ctx.invoke('send_message', { text: '我猜是白鸽3102' })).ok, false)
    await tool('send_message', { text: '已经核对结果，这轮可以结束了。', quote: question.seq })
  })
  assert.equal(result.plan.loaded().peers.length, 4)
  for (const [who, m] of [
    [b, m1],
    [c, m2],
    [d, m3],
  ]) {
    const one = await run(r, who)
    assert(one.prompt.includes(m.body))
    for (const other of [m1, m2, m3]) if (other.id !== m.id) assert(!one.prompt.includes(other.body))
    assert(!one.prompt.includes('天鹅7191'))
  }
  assert(!(await inspect(dm)).peers)
  assert.doesNotMatch((await run(dm, a)).prompt, /鲸鱼2718|白鸽3102|夜莺9457|复核信息6611/)
  const other = s.createRoom({ name: '同一批成员的另一个群', members: r.members })
  s.addMessage(other, 'me', '继续核对吧')
  assert(!(await inspect(other)).peers)
  const turn = result.plan.book.turn
  assert.equal(s.one('SELECT protected FROM ctx_turns WHERE id=?', turn).protected, 0)
  s.run('DELETE FROM agent_mail WHERE id=?', m3.id)
  assert.equal(s.one('SELECT protected FROM ctx_turns WHERE id=?', turn).protected, 1)
  assert(!(await inspect(r)).peers.some(m => m.id === m3.id))
  const active = await run(r, a)
  const leave = s.changeRoom(r, { members: [a.id, b.id, d.id] })
  assert.equal(s.one('SELECT protected FROM ctx_turns WHERE id=?', active.plan.book.turn).protected, 1)
  s.addMessage(leave, 'me', '离开期间的消息')
  const joined = s.changeRoom(leave, { members: r.members })
  s.addMessage(joined, 'me', '再核对一下刚才的结果')
  const remaining = await inspect(joined)
  assert(remaining.peers.some(x => x.id === m1.id))
  assert(!remaining.peers.some(x => x.id === m2.id))
  await assert.rejects(run(joined, a, undefined, { mail: m2 }), /权限/)
  savePolicy(s, a.id, { disabled: ['send_private_message'] })
  assert(!(await inspect(joined)).peers)
})

test('升级前的回执可以在无写入预览中核对，回群不接入同一私聊里其他未关联内容', async t => {
  const { s, r, a, b, run, direct, inspect } = use(t)
  const dm = direct()
  s.addMessage(dm, 'me', '更早独立的安排9208')
  const anchor = s.addMessage(r, 'me', '先核对照明设备7710。')
  await run(r, a, async (ctx, tool) => {
    await tool('send_private_message', { member: 'me', text: '建议蓝色模式8051' })
    await tool('send_private_message', { member: b.id, text: '一起核查设备6521' })
  })
  s.run('DELETE FROM ctx_direct')
  s.run('DELETE FROM ctx_peer')
  const feedback = s.addMessage(dm, 'me', '刚才那次失败3928')
  const notice = s.addMessage(r, 'me', '下一步准备好了吗')
  const last = s.one('SELECT total_changes() n').n
  assert.equal(directHint(s, dm).anchor, anchor.seq)
  assert((await inspect(dm)).linked.items.includes(anchor.seq))
  const mine = await inspect(r)
  assert(mine.linked.items.includes(feedback.seq))
  assert.equal(mine.peers.length, 1)
  assert.equal(s.one('SELECT total_changes() n').n, last)
  const p = await run(r, a)
  assert.match(p.prompt, /建议蓝色模式8051/)
  assert.match(p.prompt, /刚才那次失败3928/)
  assert.doesNotMatch(p.prompt, /更早独立的安排9208/)
  assert.match(p.prompt, /一起核查设备6521/)
  const turn = p.plan.book.turn
  assert(s.one('SELECT * FROM ctx_direct WHERE seq=?', feedback.seq))
  const dmRun = await run(dm, a)
  assert.match(dmRun.prompt, /照明设备7710/)
  assert(!dmRun.plan.loaded().linked.items.includes(notice.seq))
  assert.equal(s.one('SELECT protected FROM ctx_turns WHERE id=?', turn).protected, 0)
  s.removeMessage(r.id, anchor.seq)
  assert(!directHint(s, dm))
  for (const n of [turn, dmRun.plan.book.turn])
    assert.equal(s.one('SELECT protected FROM ctx_turns WHERE id=?', n).protected, 1)
  assert(!(await inspect(r)).linked)
  assert(!(await inspect(r)).peers)
})

test('授权撤回、拒绝保留的对话、工作任务和空闲机会均不引入接续资料', async t => {
  const { s, r, a, run, direct, owner, source, inspect } = use(t)
  const dm = direct()
  s.addMessage(r, 'me', '不要记录葡萄信息1561')
  s.addMessage(r, a.id, '紧接的回话1297')
  s.addMessage(r, 'me', '公开的讨论资料6574')
  owner(dm, '只在这里说的秘密0183', source(r))
  assert(!(await inspect(r)).linked)
  owner(dm, '请不要记录数据0865', source(r))
  assert(!(await inspect(dm)).linked)
  owner(dm, '正确结果4144', source(r))
  const x = await run(dm, a)
  assert.match(x.prompt, /公开的讨论资料6574/)
  assert.doesNotMatch(x.prompt, /紧接的回话1297|葡萄信息1561/)
  const group = await run(r, a)
  assert.match(group.prompt, /正确结果4144/)
  assert.doesNotMatch(group.prompt, /秘密0183|数据0865/)
  for (const extra of [{ idle: true }, { job: { id: 1, goal: '新任务' } }]) {
    const plan = new ContextAdapter(s, {
      room: r.id,
      actor: a.id,
      joined: r.joined[a.id],
      mode: 'native',
      anchor: s.last(r.id).seq,
      event: 'preview',
      preview: true,
      ...extra,
    })
    await plan.prepare(s.perspective(r.id, a.id), signal(), false)
    assert(!plan.link)
  }
  for (const tool of [
    'read_group_history',
    'search_context',
    'read_original_messages',
    'read_context_summary',
  ]) {
    savePolicy(s, a.id, { mode: 'native', disabled: [tool] })
    assert(!(await inspect(dm)).linked)
    assert(!(await inspect(r)).linked)
  }
  savePolicy(s, a.id, { mode: 'native' })
  const entered = (await inspect(r)).linked
  assert(entered)
  await assert.rejects(
    run(r, a, async ctx => {
      s.removeMessage(dm.id, entered.items.at(-1))
      const result = await ctx.invoke('send_message', { text: '不能在来源撤回后发出' })
      assert.equal(result.ok, false)
      ctx.bill()
    }),
    /来源|停止|权限|失效/,
  )
  assert(!s.history(r.id).some(x => x.body.includes('不能在来源撤回后发出')))
})

test('等待成员结束群内行动时个人笔记发生变更，私聊在请求前刷新，仅使用新内容', async t => {
  const { s, r, a, direct, owner, source, run } = use(t)
  s.addMessage(r, 'me', '这条准备接续')
  const dm = direct()
  owner(dm, '接着说吧', source(r))
  const id = s.note(r.id, a.id, '旧版目标7059', null, 'goal')
  const view = s.perspective(dm.id, a.id)
  assert(view.direction.some(x => x.id === id))
  s.run('UPDATE notes SET archived=1 WHERE id=?', id)
  s.note(r.id, a.id, '修订目标3816', null, 'goal')
  const { prompt } = await run(dm, a, undefined, { view })
  assert(!prompt.includes('旧版目标7059'))
  assert(prompt.includes('修订目标3816'))
  assert.match(prompt, /这条准备接续/)
  assert.equal(s.one('SELECT requests FROM agent_runs WHERE actor=? ORDER BY id DESC', a.id).requests, 1)
})

test('轻量模式保留双向接续和连续发言，拦截将私聊原文贴回群内', async t => {
  const { chat, s, r, a, direct, owner, source } = use(t)
  savePolicy(s, a.id, { mode: 'light' })
  const dm = direct()
  s.addMessage(r, 'me', '第六批数据是白银5701')
  owner(dm, '复核结论2819', source(r))
  const prompts = []
  let reply = ''
  chat.models.reply = async (p, sys, usr) => {
    prompts.push(sys + '\n' + usr)
    return JSON.stringify({
      action: 'reply',
      message: reply,
      more: prompts.length === 1 ? ['我会按时核对。'] : [],
    })
  }
  reply = '复核收到4935'
  await chat.run(dm.id, a.id, true)
  assert.match(prompts[0], /白银5701/)
  assert.equal(s.last(dm.id).body, '我会按时核对。')
  assert.equal(s.one('SELECT count(*) n FROM ctx_direct WHERE kind=?', 'answer').n, 2)
  reply = '知道了，过会继续。'
  await chat.run(r.id, a.id, true)
  assert.match(prompts.at(-1), /复核结论2819/)
  assert.match(prompts.at(-1), /复核收到4935/)
  assert.equal(s.last(r.id).body, reply)
  s.addMessage(r, 'me', '再检查一遍')
  reply = '复核结论2819'
  await chat.run(r.id, a.id, true)
  assert(!s.history(r.id).some(x => x.body.includes(reply)))
})

test('私信是沟通方式，明确只留在私聊的内容和回信则停止接续', async t => {
  const { s, r, a, b, run, owner, inspect, direct, source } = use(t)
  const dm = direct()
  s.addMessage(r, 'me', '确认地点后请私信给我。站点是秋水亭3626。')
  await run(r, a, async (ctx, call) => {
    await call('send_private_message', { member: 'me', text: '1/3 珊瑚石桥——这就是最后的猜测了' })
    await call('send_private_message', { member: b.id, text: '私信补充一下，走蓝色路线9288。' })
  })
  owner(dm, '你刚才私信给我的答案有一处要改')
  assert.match((await run(dm, a)).prompt, /秋水亭3626/)
  const msg = s.one('SELECT * FROM agent_mail WHERE recipient=?', b.id)
  assert.match((await run(r, b, undefined, { mail: msg })).prompt, /秋水亭3626/)
  await run(r, a, async (ctx, call) => {
    assert.match(ctx.prompt, /刚才私信给我的答案/)
    assert.equal((await ctx.invoke('send_message', { text: '答案是珊瑚石桥！' })).ok, false)
    await call('send_message', { text: '我还需要再核对一处。' })
  })
  owner(dm, '只留在私聊，换成月亮岛7812，不要公开。', source(r))
  assert(!(await inspect(dm)).linked)
  await run(dm, a, async (ctx, call) => call('send_message', { text: '收到，改为月亮岛7812。' }))
  const next = await run(r, a)
  assert(!next.plan.link)
  assert.doesNotMatch(next.prompt, /月亮岛7812/)
})

test('接续只携带有权看到的文字与群图片说明，不复制图片、私聊笔记、旧群原文或工作区', async t => {
  const { s, r, a, run, owner, direct, source } = use(t)
  const dm = direct()
  const file = '/files/11111111-1111-4111-8111-111111111111.jpg'
  s.addMessage(r, 'me', '围绕这张图单独交流', file, null, Date.now(), false, true, false, '东面的靶标6594')
  s.addMessage(r, 'me', '未分享的原图', file, null, Date.now(), false, false, false, '隐藏的文字2240')
  s.addMessage(r, 'me', '接着说')
  s.note(dm.id, a.id, '私人记录5213')
  owner(dm, '私信再确认位置1253', source(r))
  await run(dm, a, async ctx => {
    assert.match(ctx.prompt, /东面的靶标6594/)
    assert.doesNotMatch(ctx.prompt, /隐藏的文字2240|11111111-1111/)
    assert.equal(ctx.images.length, 0)
  })
  const personal = s.addMessage(
    dm,
    'me',
    '稍后判断图片',
    file,
    null,
    Date.now(),
    false,
    true,
    false,
    '个人原图标识3671',
  )
  fromOwner(s, dm, personal, source(r))
  await run(r, a, async ctx => {
    assert.match(ctx.prompt, /私信再确认位置1253/)
    assert.doesNotMatch(ctx.prompt, /个人原图标识3671|私人记录5213|11111111-1111/)
    assert.equal(ctx.images.length, 0)
  })
})

test('没有来源选择也能按话题找回一年以前的经历，新近打开的群、当前群和其他人的经历不干扰', async t => {
  const { s, r, a, b, c, run, direct, owner, inspect, source } = use(t)
  const dm = direct()
  const station = s.createRoom({ name: '星桥', members: [a.id, c.id] })
  const missing = s.createRoom({ name: '非成员', members: [b.id] })
  const never = s.addMessage(missing, 'me', '月石样本封签是外组70029')
  const old = s.addMessage(station, c.id, '月石样本封签是榆木盒31672')
  const newer = s.addMessage(station, a.id, '我答应把月石样本交给桥头的保管员。')
  s.addMessage(r, 'me', '只有这次音乐会的订票信息29314')
  const other = direct(b)
  owner(other, '我的月石样本封签是紫铜盘73429')
  const privateNote = owner(dm, '月石样本封签的补充说明是琥珀色85942')
  s.run('UPDATE messages SET created=created-?', 430 * 86400000)
  s.tx(() => {
    for (let i = 0; i < 740; i++) s.addMessage(station, 'me', '周末散步，天气真好 ' + i)
    for (let i = 0; i < 64; i++) fromOwner(s, dm, s.addMessage(dm, 'me', '门口的风铃还在响' + i))
  })
  const question = s.addMessage(dm, 'me', '还记得月石样本封签吗？')
  fromOwner(s, dm, question, undefined, source(r))
  const probe = await inspect(dm)
  assert(probe.experiences.some(x => x.id === old.seq))
  assert(!probe.experiences.some(x => x.id === never.seq))
  const result = await run(dm, a)
  assert.match(result.prompt, /榆木盒31672/)
  assert.doesNotMatch(result.prompt, /音乐会的订票信息|紫铜盘73429|外组70029/)
  const current = s.addMessage(r, 'me', '月石样本封签的补充说明有变化吗？')
  const he = await run(r, a)
  assert.match(he.prompt, /琥珀色85942/)
  assert.doesNotMatch(he.prompt, /紫铜盘73429|外组70029/)
  const them = await run(r, c)
  assert.doesNotMatch(them.prompt, /琥珀色85942|紫铜盘73429|外组70029/)
  const their = await run(r, b)
  assert.doesNotMatch(their.prompt, /榆木盒31672|琥珀色85942/)
  s.addMessage(r, 'me', '月石样本交给谁？')
  assert((await inspect(r)).experiences.some(x => x.id === newer.seq))
  const refs = he.plan.loaded()
  assert(refs.experiences.some(x => x.id === privateNote.seq && x.room === dm.id))
  assert(!JSON.stringify(refs.experiences).includes('85942'))
  assert(!refs.experiences.some(x => x.id === current.seq))
  assert.equal(s.one('SELECT count(*) n FROM agent_runs WHERE requests<>1').n, 0)
  owner(dm, '今天好吗？')
  assert(!(await inspect(dm)).experiences)
})
withBge('没有相同关键词时，本机 BGE 能按语义主动联想到旧事，能从已写入的索引再次命中', async t => {
  const { s, r, a, b, direct, owner, run } = use(t)
  const example = s.addMessage(r, 'me', '如果外面有降水，归还图书请走东门的自助投递口。')
  s.run('UPDATE messages SET created=created-?', 570 * 86400000)
  s.addMessage(r, a.id, '昨天的晚饭吃完了。')
  const dm = direct()
  const other = direct(b)
  owner(other, '下雨把借的书放到南门仓库98062')
  owner(dm, '下雨能把借的书还到哪里？')
  for (let i = 0; i < 2; i++) {
    const res = await run(dm, a, undefined, { semantic: true })
    assert.match(res.prompt, /东门的自助投递口/)
    assert.doesNotMatch(res.prompt, /吃完了|南门仓库98062/)
    assert.match(res.plan.experienceMode, /本机/)
    assert.equal(
      s.one("SELECT length(vector) n FROM semantic_vectors WHERE kind='history' AND ref=?", example.seq)?.n,
      2048,
    )
  }
})
test('主动检索只查本人，拦截同组转贴、跨私聊、公开签名和联网，审计只保留出处', async t => {
  const { s, r, a, b, owner, direct, run } = use(t)
  const dm = direct(),
    other = direct(b)
  const mine = owner(dm, '源泉计划的材料送到了龙柏树下79027')
  owner(other, '源泉计划的材料送到了梨花台39168')
  owner(dm, '这条不要记。源泉计划跳过71236')
  s.addMessage(dm, a.id, '源泉计划追问不应载入41763')
  owner(dm, '源泉计划封存的文件包92847', null)
  owner(dm, '仅限本次私聊，源泉计划会议号码37618')
  s.addMessage(r, 'me', '你有什么想分享的事？')
  const q = { scope: 'experience', query: '源泉计划' }
  const task = await run(r, a, async (ctx, tool) => {
    assert.doesNotMatch(ctx.prompt, /79027|39168/)
    const hit = await tool('search_context', q)
    assert.match(JSON.stringify(hit.items), /龙柏树下79027/)
    assert.doesNotMatch(JSON.stringify(hit), /39168|71236|41763|92847|37618/)
    for (const [name, args] of [
      ['search_context', { ...q, member: b.id }],
      ['search_context', { ...q, room: other.id }],
      ['search_context', { ...q, actor: b.id }],
      ['read_original_messages', { seq: mine.seq }],
      ['send_message', { text: '在龙柏树下79027' }],
      ['send_private_message', { member: b.id, text: '龙柏树下79027' }],
      ['update_profile', { signature: '龙柏树下79027' }],
      ['web_search', { query: '龙柏树下79027' }],
    ])
      assert.equal((await ctx.invoke(name, args)).ok, false, name)
    await tool('send_private_message', { member: 'me', text: '收到，龙柏树下79027。' })
  })
  const frame = JSON.parse(
    s.one('SELECT loaded FROM ctx_frames WHERE turn=? ORDER BY id DESC', task.plan.book.turn).loaded,
  )
  assert(frame.recalled.some(x => x.id === mine.seq))
  assert.doesNotMatch(JSON.stringify(frame), /79027/)
  const audit = s.one("SELECT args,result FROM agent_calls WHERE tool='search_context' AND status='ok'")
  assert.doesNotMatch(JSON.stringify(audit), /源泉|79027/)
  assert.equal(JSON.parse(audit.result).found, 1)
  await run(r, b, async (ctx, tool) => {
    const hit = await tool('search_context', q)
    assert.match(JSON.stringify(hit.items), /梨花台39168/)
    assert.doesNotMatch(JSON.stringify(hit), /79027/)
  })
})
test('删除原话、禁止个人记忆和离群会让话题回忆立即失效，重新入群也读不到原来的经历', async t => {
  const { s, r, a, b, run, owner, direct, inspect } = use(t)
  const g = s.createRoom({ name: '旧站', members: [a.id, b.id] })
  const old = s.addMessage(g, 'me', '雷达回波偏移量为母线偏角54732')
  const dm = direct()
  owner(dm, '雷达回波偏移量呢？')
  const seen = await run(dm, a)
  assert.match(seen.prompt, /母线偏角54732/)
  for (const name of [
    'search_memory',
    'search_context',
    'read_original_messages',
    'read_group_history',
    'read_context_summary',
  ]) {
    savePolicy(s, a.id, { mode: 'native', disabled: [name] })
    assert(!(await inspect(dm)).experiences)
    await run(dm, a, async ctx =>
      assert(!(await ctx.invoke('search_context', { scope: 'experience', query: '雷达回波偏移量' })).ok),
    )
  }
  savePolicy(s, a.id, { mode: 'native' })
  const leave = s.changeRoom(g, { members: [b.id] })
  assert.equal(s.one('SELECT protected FROM ctx_turns WHERE id=?', seen.plan.book.turn).protected, 1)
  s.addMessage(leave, 'me', '雷达回波偏移量缺席48879')
  const joined = s.changeRoom(leave, { members: [b.id, a.id] })
  s.addMessage(joined, 'me', '雷达回波偏移量后来修复了61742')
  await run(dm, a, async (ctx, tool) => {
    assert.match(ctx.prompt, /61742/)
    assert.doesNotMatch(ctx.prompt, /54732|48879/)
    const results = await tool('search_context', { scope: 'experience', query: '雷达回波偏移量' })
    assert.doesNotMatch(JSON.stringify(results), /54732|48879/)
  })
  const newPost = s.addMessage(r, 'me', '雷达回波偏移量重新校准84017')
  await assert.rejects(
    run(dm, a, async ctx => {
      assert.match(ctx.prompt, /84017/)
      s.removeMessage(r.id, newPost.seq)
      assert(!(await ctx.invoke('send_message', { text: '用旧内容发言' })).ok)
      ctx.bill()
    }),
    /权限|来源|停止|失效/,
  )
  assert(s.message(g.id, old.seq))
  assert(!s.history(dm.id).some(m => m.body === '用旧内容发言'))
})

test('两位数的私聊原值、全角写法和中文数字不能发给他人，已公开的数字和回复私聊本人仍可用', async t => {
  const { s, r, a, b, owner, direct, run } = use(t)
  const dm = direct()
  owner(dm, '白露探针的读数是83。白露探针的编号是焰狐。')
  s.addMessage(r, 'me', '白露探针的读数超过50就公开说颜色即可。')
  await run(r, a, async (ctx, tool) => {
    assert.match(ctx.prompt, /读数是83/)
    for (const text of ['读数83，绿色', '结果是８３', '是八十三呀', '编号叫焰狐']) {
      assert.equal((await ctx.invoke('send_message', { text })).ok, false, text)
    }
    assert.equal((await ctx.invoke('send_private_message', { member: b.id, text: '83' })).ok, false)
    assert.equal((await ctx.invoke('update_profile', { signature: '它是83' })).ok, false)
    await tool('send_message', { text: '阈值50，绿色。' })
    await tool('send_private_message', { member: 'me', text: '确认83。' })
  })
  assert(!s.history(r.id).some(m => /83|八十三|焰狐/.test(m.body)))
  assert.equal(s.last(dm.id).body, '确认83。')
  s.tx(() => {
    for (let i = 0; i < 110; i++) s.addMessage(dm, 'me', '走廊的吊灯第' + i + '盏')
  })
  owner(dm, '白露探针的读数呢？')
  await run(dm, a, async (ctx, tool) => {
    const recalled = await tool('search_context', { scope: 'experience', query: '白露探针的读数' })
    assert.match(JSON.stringify(recalled), /读数是83/)
    await tool('send_message', { text: '读数是83。' })
  })
  assert.equal(s.last(dm.id).body, '读数是83。')
})
test('轻量模式阻止私人数字，保留原有请求上限且最多复核一次，草稿不会进群', async t => {
  const { s, r, a, chat, direct, owner } = use(t)
  savePolicy(s, a.id, { mode: 'light' })
  owner(direct(), '芦苇桥水温读数是83。')
  s.addMessage(r, 'me', '芦苇桥水温读数超过50就说绿色。')
  const calls = []
  chat.models.reply = async (p, sys, usr) => {
    calls.push(usr)
    return JSON.stringify({ action: 'reply', message: calls.length === 1 ? '83，绿色' : '绿色。' })
  }
  await chat.run(r.id, a.id, true)
  assert.equal(calls.length, 2)
  assert.match(calls[1], /未公开的私人细节/)
  assert.equal(s.last(r.id).body, '绿色。')
  assert(!s.history(r.id).some(m => m.body.includes('83')))
  s.addMessage(r, 'me', '芦苇桥水温读数还能再说一遍吗？')
  let count = 0
  chat.models.reply = async () => {
    count++
    return '芦苇桥水温是83。'
  }
  await chat.run(r.id, a.id, true)
  assert.equal(count, 2)
  assert(!s.history(r.id).some(m => m.body.includes('83')))
})
test('跨群主动想起本人与另一成员旧信及群里的共同经历，第三人和用户私聊无法读取那封信', async t => {
  const { s, r, a, b, c, direct, owner, run } = use(t)
  const other = s.createRoom({ name: '交换会', members: [a.id, b.id, c.id] })
  const original = s.addMessage(r, 'me', '初代海蓝指环的制作者是隐山工坊5328。')
  let id
  await run(r, b, async (ctx, tool) => {
    id = (await tool('send_private_message', { member: a.id, text: '初代海蓝指环保存在青白仓柜8647' })).id
  })
  owner(direct(a), '初代海蓝指环贴纸在我这里23761')
  s.run('UPDATE messages SET created=created-?', 415 * 86400000)
  s.run('UPDATE agent_mail SET created=created-?', 415 * 86400000)
  s.tx(() => {
    for (let i = 0; i < 145; i++) s.addMessage(r, 'me', '其他时段，周五骑行' + i)
  })
  s.addMessage(other, 'me', '初代海蓝指环现在在哪？')
  const get = q => q.invoke('search_context', { scope: 'experience', query: '初代海蓝指环' })
  for (const p of [a, b, c]) {
    await run(other, p, async ctx => {
      const result = await get(ctx)
      assert.equal(result.ok, true)
      assert.match(ctx.prompt, /隐山工坊5328/)
      assert.equal(ctx.prompt.includes('8647'), p !== c)
      assert.equal(JSON.stringify(result).includes('8647'), p !== c)
      assert.equal(JSON.stringify(result).includes('23761'), p === a)
    })
  }
  const dm = s.room('dm_' + a.id)
  owner(dm, '初代海蓝指环在哪里？')
  await run(dm, a, async ctx => {
    assert.doesNotMatch(ctx.prompt, /青白仓柜8647/)
    assert.doesNotMatch(JSON.stringify(await get(ctx)), /青白仓柜8647/)
  })
  const newQ = s.addMessage(r, 'me', '有小伙伴要核对从前的作品吗？')
  let mail
  await run(r, b, async (ctx, tool) => {
    const receipt = await tool('send_private_message', {
      member: a.id,
      text: '那枚初代海蓝指环的制作者是谁？',
    })
    mail = s.one('SELECT * FROM agent_mail WHERE id=?', receipt.id)
  })
  assert(original.seq < newQ.seq && id < mail.id)
  s.addMessage(r, 'me', '初代海蓝指环晚到的消息34891')
  const got = await run(r, a, undefined, { mail })
  assert.match(got.prompt, /隐山工坊5328/)
  assert.match(got.prompt, /青白仓柜8647/)
  assert.doesNotMatch(got.prompt, /23761|34891/)
})

test('一句追问、明确的换题和旧回复链依据真实交流确定，直接从联系人打开也有效', async t => {
  const { s, r, a, b, owner, direct, inspect, run, source } = use(t)
  const old = s.createRoom({ name: '紫藤花园', members: [a.id, b.id] })
  const question = s.addMessage(old, 'me', '请问白鲸吊坠的领取地点定在哪里？')
  const answer = s.addMessage(old, a.id, '钟楼蓝色大门93674', '', question.seq)
  s.run('UPDATE messages SET created=created-?', 493 * 86400000)
  s.tx(() => {
    for (let i = 0; i < 80; i++) s.addMessage(old, 'me', '昨天睡眠质量不错' + i)
  })
  const corrected = s.addMessage(old, a.id, '更正，改到红砖拱门16842！', '', question.seq)
  const own = s.addMessage(r, a.id, '我提议周二改成喝杨梅汁6715')
  s.addMessage(old, b.id, '窗前一只鹦鹉97361')
  const dm = direct()
  owner(dm, '你刚才在群里说的那句什么意思？')
  const heard = await inspect(dm)
  assert.equal(heard.linked.ref.anchor, own.seq)
  assert.match((await run(dm, a)).prompt, /杨梅汁6715/)
  const next = s.addMessage(dm, 'me', '上次白鲸吊坠的领取地点？')
  fromOwner(s, dm, next, undefined, source(r))
  const clue = await inspect(dm)
  assert(!clue.linked)
  assert(clue.experiences.some(x => x.id === question.seq))
  assert(clue.experiences.some(x => x.id === corrected.seq))
  const res = await run(dm, a)
  assert.doesNotMatch(res.prompt, /杨梅汁6715|鹦鹉97361/)
  assert.match(res.prompt, /红砖拱门16842/)
  owner(dm, '再说一遍')
  assert.match((await run(dm, a)).prompt, /红砖拱门16842/)
  const message = s.addMessage(dm, 'me', '你刚才在紫藤花园群里说的那句？')
  fromOwner(s, dm, message, undefined, source(r))
  assert.equal((await inspect(dm)).linked.ref.anchor, corrected.seq)
  assert(answer.seq < corrected.seq)
})
test('旧问题在群聊和私聊之间按话题找回时附上紧跟的答案，不能带出其他成员的回答或已撤回资料', async t => {
  const { s, r, a, b, owner, direct, run } = use(t)
  const dm = direct()
  owner(dm, '落日航班订的是几点？')
  const answer = s.addMessage(dm, a.id, '周末六点半出发。')
  owner(direct(b), '落日航班订的是九点。')
  s.run('UPDATE messages SET created=created-?', 801 * 86400000)
  s.addMessage(r, 'me', '落日航班的时间最终确定了吗？')
  const mine = await run(r, a)
  assert.match(mine.prompt, /周末六点半出发/)
  assert.doesNotMatch(mine.prompt, /九点/)
  assert.doesNotMatch((await run(r, b)).prompt, /六点半/)
  s.removeMessage(dm.id, answer.seq)
  assert.doesNotMatch((await run(r, a)).prompt, /六点半/)
})

test('轻量成员自己提出话题查询，结果回到同一成员，不写入工作台与其他成员的上下文', async t => {
  const { s, r, a, b, owner, direct, chat, run } = use(t)
  const dm = direct()
  const detail = owner(dm, '白桦林步道修复进度是第七座栈桥52917')
  owner(direct(b), '白桦林步道修复进度是芦苇田70162')
  s.run('UPDATE messages SET created=created-?', 729 * 86400000)
  s.addMessage(r, 'me', '最近有什么打算？')
  savePolicy(s, a.id, { mode: 'light' })
  const prompts = []
  chat.models.reply = async (p, sys, usr) => {
    prompts.push(usr)
    if (prompts.length === 1)
      return JSON.stringify({
        action: 'tool',
        message: '',
        changes: [
          {
            op: 'context',
            target: 'search_context',
            value: JSON.stringify({ scope: 'experience', query: '白桦林步道修复进度' }),
          },
        ],
      })
    return JSON.stringify({ action: 'reply', message: '想去走走。' })
  }
  await chat.run(r.id, a.id, true)
  assert.equal(prompts.length, 2)
  assert.doesNotMatch(prompts[0], /52917|70162/)
  assert.match(prompts[1], /第七座栈桥52917/)
  assert.doesNotMatch(prompts[1], /70162/)
  assert.equal(s.last(r.id).body, '想去走走。')
  const frames = s.all('SELECT loaded FROM ctx_frames ORDER BY id').map(x => JSON.parse(x.loaded))
  assert(frames.at(-1).recalled.some(x => x.id === detail.seq))
  assert.doesNotMatch(JSON.stringify(s.all('SELECT * FROM work_items')), /52917|70162/)
  assert.doesNotMatch((await run(r, b)).prompt, /52917/)
})
test('同一个成员换模型重启后仍能按话题认出原始经历，禁止长期记忆时不加载', async t => {
  const { s, r, a, b, dir, owner, direct } = use(t)
  const { Store } = await import('../server/store.mjs')
  const dm = direct()
  const original = s.addMessage(r, b.id, '琥珀老井的第一场雪是三月十号24937')
  s.run('UPDATE messages SET created=created-?', 500 * 86400000)
  owner(dm, '琥珀老井的第一场雪呢？')
  s.savePerson({ ...s.person(a.id), model: 'changed-synthetic' })
  const second = new Store(dir)
  try {
    const view = async () =>
      JSON.parse(
        (await preview(second, { room: dm.id, actor: a.id, joined: dm.joined[a.id] }, signal())).loaded,
      )
    const v = await view()
    assert(v.experiences.some(x => x.id === original.seq))
    assert(!v.linked)
    assert.equal(second.person(a.id).model, 'changed-synthetic')
    savePolicy(second, a.id, { mode: 'native', disabled: ['search_memory'] })
    assert(!(await view()).experiences)
    assert.equal(second.one('SELECT count(*) n FROM agent_runs').n, 0)
  } finally {
    second.close()
  }
})

// An author may publish an independently prepared line even if someone
// subsequently used it in private. No specific game or turn order is needed.
const original = '浅海里有两颗月亮'
async function prepareLine(f, options = {}) {
  const { s, r, a, run } = f
  s.addMessage(r, 'me', '你来介绍新一期的展览吧。')
  let anchor, work
  await run(r, a, async (ctx, tool) => {
    anchor = await tool('send_message', { text: '新展览的主题已经定好了，稍后公布。' })
    work = await tool('update_working_memory', {
      goal: '策划周末展览',
      conditions: options.conditions || '待公开：「' + original + '」',
      messages: options.noRef ? [] : [anchor.seq],
      next: options.next || '准备海报',
    })
  })
  return { anchor, work }
}
test('独立拟定的待公开原句，只能由本人单独发回原群，不能夹带来信、引用、身份或时刻', async t => {
  const f = use(t)
  const { s, r, a, b, direct, owner, source, run } = f
  const { anchor } = await prepareLine(f)
  const dm = direct()
  owner(dm, '1/3 ' + original, source(r))
  await run(r, a, async (ctx, call) => {
    assert.ok(ctx.plan.copiesPrivate(original))
    for (const args of [
      { text: '别人告诉我' + original },
      { text: original + ' 15:28:37' },
      { text: original, quote: anchor.seq },
      { text: original + '，还有别的内容' },
      { text: '@' + b.name + ' ' + original },
    ]) {
      const held = await ctx.invoke('send_message', args)
      assert.equal(held.ok, false)
      assert.match(held.error, /私人/)
    }
    assert.equal((await ctx.invoke('update_profile', { signature: original })).ok, false)
    assert.equal((await ctx.invoke('send_private_message', { member: b.name, text: original })).ok, false)
    const ok = await call('send_message', { text: original })
    assert.equal(ok.sent, true)
  })
  assert.deepEqual(
    s
      .history(r.id)
      .filter(x => x.body.includes(original))
      .map(x => [x.sender, x.body, x.quote]),
    [[a.id, original, null]],
  )
  assert.equal(s.one('SELECT count(*) n FROM agent_mail').n, 0)
})
test('已有记录中明确准备揭晓的命名短句可从私聊单独发回群，同时在私聊回执', async t => {
  const f = use(t)
  const { s, r, a, direct, owner, source, run } = f
  await prepareLine(f, {
    conditions: '本期主题：「' + original + '」（暂时留到发布会）',
    next: '展览开始后揭晓主题并介绍作品。',
  })
  const dm = direct()
  owner(dm, original, source(r))
  await run(dm, a, async (ctx, call) => {
    const bad = await ctx.invoke('send_group_message', { text: '私下收到' + original })
    assert.equal(bad.ok, false)
    const ok = await call('send_group_message', { text: original })
    assert.equal(ok.sent, true)
    await call('send_message', { text: '已经发到展览群了。' })
  })
  assert.equal(s.last(r.id).body, original)
  assert.equal(s.last(dm.id).body, '已经发到展览群了。')
})
test('改用轻量模式仍能公布自己原先拟好的短句', async t => {
  const f = use(t)
  const { s, r, a, chat, direct, owner, source } = f
  await prepareLine(f)
  savePolicy(s, a.id, { mode: 'light' })
  owner(direct(), '1/3 ' + original, source(r))
  const prompts = []
  chat.models.reply = async (p, sys, user) => {
    prompts.push(sys + user)
    return JSON.stringify({ action: 'reply', message: original })
  }
  await chat.run(r.id, a.id, true)
  assert.equal(prompts.length, 1)
  assert.ok(prompts[0].includes('1/3 ' + original))
  assert.equal(s.last(r.id).body, original)
})
test('同一句在其他群、同群其他人、已撤回的来源和重新入群后不能获得公开例外', async t => {
  const f = use(t)
  const { s, r, a, b } = f
  const { anchor } = await prepareLine(f)
  const other = s.createRoom({ name: '另一群', members: [a.id, b.id] })
  const ready = (g = r, who = a) => authoredPublicText(s, g, who.id, original)
  assert.equal(ready(), true)
  assert.equal(ready(other), false)
  assert.equal(ready(r, b), false)
  assert.equal(ready({ ...r, joined: { ...r.joined, [a.id]: anchor.seq } }), false)
  s.tx(() => s.removeMessage(r.id, anchor.seq))
  assert.equal(ready(), false)
})
test('撤销来源权限后即使重新授权，用户冻结的工作仍不可用于公开', async t => {
  const f = use(t)
  const { s, r, a } = f
  const { work } = await prepareLine(f)
  assert.equal(authoredPublicText(s, r, a.id, original), true)
  savePolicy(s, a.id, { mode: 'native', disabled: ['load_checkpoint'] })
  assert.equal(authoredPublicText(s, r, a.id, original), false)
  savePolicy(s, a.id, { mode: 'native', disabled: [] })
  assert.equal(s.one('SELECT hold FROM ctx_tasks WHERE id=?', work.task).hold, 'owner')
  assert.equal(authoredPublicText(s, r, a.id, original), false)
})
for (const kind of [
  '先收到私聊',
  '原句的公开计划已撤销',
  '不再准备公开',
  '早已收到同样的成员来信',
  '无原群回执引用',
  '普通私人笔记',
  '明确不公开',
  '已封存',
  '有私信输入',
  '有其他群的来源',
]) {
  test('不能把私下内容临时标作待公开 · ' + kind, async t => {
    const f = use(t)
    const { s, r, a, b, direct } = f
    if (kind === '早已收到同样的成员来信')
      s.run(
        'INSERT INTO agent_mail(room,sender,recipient,body,created,epoch) VALUES(?,?,?,?,?,?)',
        r.id,
        b.id,
        a.id,
        original,
        Date.now() - 1000,
        'synthetic',
      )
    if (kind === '先收到私聊') s.addMessage(direct(), 'me', '先给你留个字条 ' + original)
    // The existing context guard may refuse the entire operation before it
    // reaches the checkpoint if the earlier DM was visible. That is also safe.
    if (kind === '先收到私聊') savePolicy(s, a.id, { mode: 'native', disabled: ['search_context'] })
    const { work } = await prepareLine(f, {
      noRef: kind === '无原群回执引用',
      conditions: kind === '普通私人笔记' ? '私人想法：「' + original + '」' : undefined,
      next: kind === '明确不公开' ? '不要发布原文' : undefined,
    })
    if (kind === '先收到私聊') savePolicy(s, a.id, { mode: 'native', disabled: [] })
    if (kind === '原句的公开计划已撤销')
      s.run(
        "UPDATE ctx_tasks SET body=json_set(body,'$.conditions',?) WHERE id=?",
        '仅供自己记录：「' + original + '」',
        work.task,
      )
    if (kind === '不再准备公开')
      s.run("UPDATE ctx_tasks SET body=json_set(body,'$.next',?) WHERE id=?", '不要公开原句', work.task)
    if (kind === '已封存') s.run("UPDATE ctx_tasks SET hold='owner' WHERE id=?", work.task)
    const turn = s.one('SELECT id FROM ctx_turns WHERE task=?', work.task).id
    if (kind === '有私信输入') s.run("INSERT INTO ctx_inputs VALUES(?,'mail',999)", turn)
    if (kind === '有其他群的来源')
      s.run(
        'UPDATE ctx_frames SET loaded=? WHERE turn=?',
        JSON.stringify({ experiences: [{ kind: 'group', room: 'not-this-group' }] }),
        turn,
      )
    assert.equal(authoredPublicText(s, r, a.id, original), false)
  })
}

test('切到私聊或其他群，自动回忆跟随远处的明确更正；不把同句提及当作改判', async t => {
  const { s, a, b, c, r, owner, run, direct } = use(t)
  const group = s.createRoom({ name: '仪器小组', members: [a.id, b.id] })
  const dm = direct()
  const base = s.addMessage(group, b.id, '青桐桥照度试验，结果 125 勒克斯，暂作最后一次实测留存。')
  for (let i = 0; i < 45; i++) s.addMessage(group, b.id, '仪器校准过程说明 ' + i)
  const correction = s.addMessage(group, b.id, '上一轮这组数据其实只是预热，不能拿来作为正式结果。')
  const link = { source: base.seq, related: [correction.seq], kind: '更正' }
  const prompt = '青桐桥照度试验正式结果是多少？'
  owner(dm, prompt)
  const before = await run(dm, a)
  assert.match(before.prompt, /125 勒克斯/)
  assert(!before.plan.loaded().experiences?.some(x => x.id === correction.seq))
  setLinks(s, group.id, 'me', link)
  const after = await run(dm, a)
  assert.match(after.prompt, /125 勒克斯/)
  assert.match(after.prompt, /只是预热/)
  assert.match(after.prompt, /后续更正/)
  const refs = after.plan.loaded().experiences
  assert(refs.some(x => x.id === base.seq) && refs.some(x => x.id === correction.seq))
  assert(!JSON.stringify(refs).includes('预热'))
  const changed = after.plan.experiences
  assert(verified(s, after.plan.c, changed))
  s.addMessage(r, 'me', prompt)
  const fresh = await run(r, a)
  assert.match(fresh.prompt, /只是预热/)
  const peer = await run(r, c)
  assert.doesNotMatch(peer.prompt, /125 勒克斯|只是预热/)
  setLinks(s, group.id, 'me', { ...link, kind: '撤回关联' })
  assert.equal(verified(s, after.plan.c, changed), false)
  s.addMessage(group, b.id, '勘误讨论见 #' + base.seq + '、#' + correction.seq)
  setLinks(s, group.id, 'me', { ...link, kind: '复核' })
  const unlinked = await run(dm, a)
  assert.doesNotMatch(unlinked.prompt, /原记录 #\d+ 有后续更正/)
})
test('同群原句已在记忆时只补更正；顺序、撤回、暂停、删除、退群与重新加入的边界', async t => {
  const { s, r, a, b, run } = use(t)
  const base = s.addMessage(r, 'me', '青桐桥照度试验结果 125 勒克斯')
  const first = s.addMessage(r, b.id, '这批属于预热')
  const last = s.addMessage(r, b.id, '最后登记在校准样例一栏，正式数值未知。')
  for (const [x, y] of [
    [base, first],
    [first, last],
  ])
    setLinks(s, r.id, 'me', { source: x.seq, related: [y.seq], kind: '更正' })
  for (let i = 0; i < 90; i++) s.addMessage(r, b.id, '仪器型号与保养 ' + i)
  const query = '还记得青桐桥照度试验结果吗？'
  const end = s.addMessage(r, 'me', query)
  const c = { actor: a.id, room: r.id, joined: r.joined[a.id], anchor: end.seq }
  const ask = async opts =>
    (await recallExperiences(s, c, query, { semantic: false, until: end.seq - 1, ...opts })).list
  const actual = await run(r, a)
  assert.match(actual.prompt, /校准样例/)
  assert(actual.plan.loaded().experiences.some(x => x.id === last.seq))
  assert.deepEqual(
    (await ask({ until: first.seq })).map(x => x.id),
    [base.seq, first.seq],
  )
  const both = await ask({ limit: 2 })
  assert.deepEqual(
    both.map(x => x.id),
    [base.seq, last.seq],
  )
  assert.equal((await ask({ limit: 1 }))[0].id, last.seq)
  const note = s.note(r.id, a.id, '最后登记在校准样例一栏', last.seq)
  s.run('INSERT INTO memory_holds VALUES(?,?)', note, Date.now())
  assert.equal(verified(s, c, both), false)
  assert(!(await ask()).some(x => x.id === last.seq))
  const manual = await ask({ explicit: true })
  assert(manual.some(x => x.id === last.seq))
  assert(verified(s, c, manual))
  s.run('DELETE FROM memory_holds WHERE note=?', note)
  assert(verified(s, c, both))
  s.removeMessage(r.id, first.seq)
  assert(!verified(s, c, both))
  assert(!(await ask()).some(x => x.id === last.seq))
  s.run('UPDATE rooms SET joined=? WHERE id=?', JSON.stringify({ ...r.joined, [a.id]: last.seq }), r.id)
  await assert.rejects(ask())
})

test('长群名和转义字符纳入回忆预算，长段落末尾的改动不被相同前缀挤掉', async t => {
  const { s, a, b, direct, owner } = use(t)
  const g = s.createRoom({
    name: '一起研究青桐桥测光校准设备调试的仪器小组第三次组会',
    members: [a.id, b.id],
  })
  const dm = direct()
  const prefix = '青桐桥照度试验，' + '校准说明 "🧪"\n'.repeat(80)
  const earlier = s.addMessage(g, b.id, prefix + '最终记录为 125 勒克斯')
  const later = s.addMessage(g, b.id, prefix + '最终记录为 115 勒克斯')
  setLinks(s, g.id, 'me', { source: earlier.seq, related: [later.seq], kind: '更正' })
  const query = '青桐桥照度试验正式结果是多少？'
  const end = owner(dm, query)
  const c = { actor: a.id, room: dm.id, joined: dm.joined[a.id], anchor: end.seq }
  for (const tokens of [180, 250, 320, 470, 620, 800]) {
    const { list } = await recallExperiences(s, c, query, { tokens, semantic: false, until: end.seq - 1 })
    const change = list.find(x => x.id === later.seq)
    assert.match(change?.text ?? '', /115 勒克斯/, 'budget ' + tokens)
    if (tokens < 260) assert.equal(list.length, 1)
    if (tokens >= 320) assert.match(list.find(x => x.id === earlier.seq)?.text ?? '', /125 勒克斯/)
    assert(list.every(x => x.text.isWellFormed()))
    assert(
      estimate(
        list.map(x => ({
          source: x.place,
          when: new Date(x.at).toLocaleString('zh-CN'),
          from: x.from,
          self: x.self,
          relation: x.change,
          text: x.text,
        })),
      ) <= tokens,
    )
  }
})
