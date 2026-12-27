import { withBge } from './bge-fixture.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { fixture } from './harness-fixture.mjs'
import { policy, savePolicy, today } from '../server/harness/policy.mjs'
import { Chat } from '../server/chat.mjs'
import { Store } from '../server/store.mjs'
import { reactionFor } from '../server/reactions.mjs'
import { exchange } from '../server/exchange.mjs'
import { embed } from '../server/semantic.mjs'
import { compareText, thresholds } from '../server/similarity.mjs'

const aText = '这个实验的问题可能在于样本量太小。'
const bText = '我认为目前的数据规模不足以支持这个结论。'
const quiet = JSON.stringify({ action: 'listen', message: '' })
const blocked = () => assert.fail('external inference or web traffic is disabled')
function group(
  t,
  { size = 2, provider = 'local9', model = 'test', light = false, followups = 0, options = {} } = {},
) {
  const f = fixture(provider, model, size)
  const { s, people } = f
  const r = s.changeRoom(f.r, { followups })
  if (light) for (const p of people) savePolicy(s, p.id, { mode: 'light' })
  const models = { reply: blocked, endpoint: blocked }
  const chat = new Chat(s, models, () => {}, {
    reactionDelay: 0,
    bubbleDelay: 0,
    encode: embed,
    engine: blocked,
    ...options,
  })
  t.after(() => {
    chat.shutdown()
    f.cleanup()
  })
  const [a, b, c] = r.members
  const rows = () => s.all('SELECT * FROM talk_log WHERE room=? ORDER BY id', r.id)
  const check = () => assert.deepEqual(chat.states.get(r.id)?.errors || [], [])
  return { ...f, r, chat, models, rows, check, a, b, c }
}
async function until(test) {
  for (let i = 0; i < 300; i++) {
    if (test()) return
    await wait(5)
  }
  assert.fail('test did not reach the expected event')
}

withBge('same-tick light submissions use local BGE, simultaneous agreement remains possible, no repeated holds under traffic', async t => {
  const { s, r, a, b, chat, models, rows, check } = group(t, { light: true })
  s.addMessage(r, 'me', '这次实验哪里出了问题？')
  const incoming = []
  const gates = [Promise.withResolvers(), Promise.withResolvers()]
  models.reply = async (p, sys, user) => {
    incoming.push({ id: p.id, user })
    if (incoming.length < 3) return gates[p.id === a ? 0 : 1].promise
    if (incoming.length === 3) {
      for (let i = 0; i < 18; i++) s.addMessage(r, a, '新进展 ' + i)
      return bText
    }
    return quiet
  }
  const running = chat.run(r.id)
  assert.equal(incoming.length, 2)
  gates[0].resolve(aText)
  gates[1].resolve(bText)
  await running
  check()
  assert.equal(incoming.length, 3)
  assert.equal(incoming[2].id, b)
  assert.match(incoming[2].user, /尚未发送/)
  assert(incoming[2].user.includes(aText) && incoming[2].user.includes(bText))
  assert.equal(s.history(r.id).filter(m => m.sender === b).length, 1)
  const trace = rows().find(q => q.actor === b)
  assert.equal(trace.via, 'BGE')
  assert(trace.score >= thresholds.fresh)
  assert.equal(trace.similar, s.history(r.id)[1].seq)
  assert.equal(trace.fresh, 19)
  assert.equal(trace.held, 1)
  assert.equal(trace.outcome, '原样发送')
  assert.equal(trace.attempt, 0)
})

withBge('a member can drop a draft or change it after seeing a similar existing answer, without applying old metadata', async t => {
  const { s, r, a, b, chat, models, rows, check } = group(t, { light: true })
  s.addMessage(r, 'me', '先谈谈结果？')
  s.addMessage(r, a, aText)
  const alternate = '我可以再算一次置信区间。'
  let stayQuiet = true
  models.reply = async (p, sys, user) =>
    user.includes('【发送前提醒】')
      ? stayQuiet
        ? quiet
        : alternate
      : JSON.stringify({
          action: 'reply',
          message: bText,
          remember: '未确认草稿的字段',
          changes: [{ op: 'signature', target: '', value: '未提交签名' }],
        })
  await chat.run(r.id, b, true)
  check()
  assert.equal(s.history(r.id).length, 2)
  assert.equal(rows()[0].fresh, 0)
  assert.equal(rows()[0].outcome, '提醒后未再发送')
  stayQuiet = false
  await chat.run(r.id, b, true)
  check()
  assert.equal(s.last(r.id).body, alternate)
  assert.equal(rows()[1].outcome, '调整后发送')
  assert.equal(s.person(b).bio, '')
  assert.doesNotMatch(JSON.stringify(s.personalNotes(b)), /未确认草稿/)
  assert(!JSON.stringify(rows()).includes(bText))
})

test('between two bubbles an interruption can change only the unsent part, one shared call budget and no repeated message', async t => {
  const { s, r, a, b, chat, models, rows, check } = group(t, { light: true, options: { bubbleDelay: 55 } })
  s.addMessage(r, 'me', '解释一下')
  const prompts = []
  models.reply = async (p, sys, user) => {
    prompts.push(user)
    return prompts.length === 1
      ? JSON.stringify({ action: 'reply', message: '第一条已发', more: ['第二条暂缓', '第三条暂缓'] })
      : JSON.stringify({ action: 'reply', message: '改为回应你的插话', more: ['这是细节'] })
  }
  const active = chat.run(r.id, b, true)
  await until(() => s.last(r.id)?.sender === b)
  s.addMessage(r, a, '新发现，先看这里')
  await active
  check()
  assert.equal(prompts.length, 2)
  assert.match(prompts[1], /新发现/)
  assert.match(prompts[1], /你已发出：第一条已发/)
  assert.deepEqual(
    s
      .history(r.id)
      .filter(m => m.sender === b)
      .map(m => m.body),
    ['第一条已发', '改为回应你的插话', '这是细节'],
  )
  assert.equal(rows()[0].posted, 3)
  assert.equal(rows()[0].held, 1)
})

withBge('both mock subscription adapters and OpenCode share the same MCP decision contract', async t => {
  for (const [provider, model, adapter] of [
    ['codex', 'gpt-6.3-astra', 'codex'],
    ['agy', 'gemini-4-neon-high', 'agy'],
    ['deepseek', 'deepseek-flash', 'opencode'],
    ['anthropic', 'claude-sonnet-4', 'opencode'],
  ]) {
    const { s, r, a, b, chat, rows, check } = group(t, { provider, model })
    s.addMessage(r, 'me', '看完数据再回复')
    const calls = []
    let used
    chat.hub.driver = async ctx => {
      used = ctx.adapter
      const next = () => ctx.bill(adapter === 'opencode' ? 1234 : 0)
      next()
      s.addMessage(r, a, aText)
      const draft = { member: a, text: bText }
      calls.push(await ctx.invoke('mention_member', draft))
      if (adapter === 'opencode') next()
      calls.push(await ctx.invoke('get_group_info', {}))
      if (adapter === 'opencode') next()
      s.addMessage(r, a, '还有另一份材料')
      calls.push(await ctx.invoke('mention_member', draft))
      calls.push(await ctx.invoke('send_message', { text: '这是我独立得到的结果。' }))
    }
    await chat.run(r.id, b, true)
    check()
    assert.equal(used, adapter)
    assert.equal(calls[0].ok, true)
    assert.equal(calls[0].sent, false)
    assert.equal(calls[0].similar.text, aText)
    assert.equal(calls[0].inbox[0].text, aText)
    assert.equal(calls[1].ok, true)
    assert.equal(calls[2].sent, true)
    assert.equal(calls[2].inbox[0].text, '还有另一份材料')
    assert.equal(calls[3].sent, true)
    assert.equal(s.history(r.id).filter(m => m.sender === b).length, 2)
    const trace = rows()[0]
    assert.equal(trace.held, 1)
    assert.equal(trace.posted, 2)
    assert.equal(trace.outcome, '原样发送')
    assert.equal(
      s.one('SELECT args FROM agent_calls WHERE run=? ORDER BY id LIMIT 1', trace.run).args,
      '[未提交内容]',
    )
    assert.equal(today(s, b).requests, adapter === 'opencode' ? 3 : 1)
    assert.equal(today(s, a).reserved, 0)
  }
})

test('old-generation public tools in a batch are not confirmations, private mail bypasses public coordination', async t => {
  const { s, r, a, b, chat, rows, check } = group(t)
  s.addMessage(r, 'me', '需要核对')
  const results = []
  chat.hub.driver = async ctx => {
    ctx.bill()
    s.addMessage(r, a, '检查到一个新数字')
    results.push(
      ...(await Promise.all([
        ctx.invoke('send_message', { text: '原数字' }),
        ctx.invoke('send_message', { text: '老的第二句' }),
      ])),
    )
    results.push(await ctx.invoke('send_image', { source: 'meme2', content: '旧图' }))
    ctx.bill()
    results.push(await ctx.invoke('send_private_message', { member: a, text: '仅私信' }))
    results.push(await ctx.invoke('send_message', { text: '修正后的数据' }))
  }
  await chat.run(r.id, b, true)
  check()
  assert.deepEqual(
    results.map(x => x.sent ?? x.delivered),
    [false, false, false, true, true],
  )
  assert.equal(s.one('SELECT body FROM agent_mail').body, '仅私信')
  assert.deepEqual(
    s
      .history(r.id)
      .filter(m => m.sender === b)
      .map(m => m.body),
    ['修正后的数据'],
  )
  assert.equal(rows()[0].outcome, '调整后发送')
})

test('an experiment can finish, receive a late group post and be reviewed without another outer native turn', async t => {
  const { s, r, a, b, chat, rows, check } = group(t)
  s.run('UPDATE rooms SET lab=1 WHERE id=?', r.id)
  s.addMessage(r, 'me', '独立检查计算')
  let drivers = 0,
    actual,
    first,
    final
  chat.hub.driver = async ctx => {
    drivers++
    ctx.bill()
    actual = await ctx.invoke('run_experiment', { code: 'console.log(123 * 4)' })
    ctx.bill()
    // Time compression: the work started half an hour before this message.
    s.addMessage(r, a, '请同时说明单位。', '', null, Date.now() + 1800000)
    first = await ctx.invoke('send_message', { text: '结果 492' })
    ctx.bill()
    final = await ctx.invoke('send_message', { text: '结果是 492 毫秒。' })
  }
  await chat.run(r.id, b, true)
  check()
  assert.equal(drivers, 1)
  assert.match(actual.output, /492/)
  assert.match(first.inbox[0].text, /单位/)
  assert.equal(first.sent, false)
  assert.equal(final.sent, true)
  assert.equal(rows()[0].outcome, '调整后发送')
  assert.equal(s.one("SELECT count(*) n FROM work_items WHERE kind='experiment'").n, 1)
})

test('the last permitted model request or last step cannot cause an unaffordable recheck', async t => {
  for (const controls of [{ requests: 1 }, { steps: 1 }, { cents: 1 }, { dailyCents: 1 }]) {
    const { s, r, a, b, chat, rows, check } = group(t, { provider: 'deepseek', model: 'deepseek-flash' })
    savePolicy(s, b, { ...policy(s, b), ...controls })
    s.addMessage(r, 'me', '检查费用')
    let result
    chat.hub.driver = async ctx => {
      ctx.bill(6000)
      s.addMessage(r, a, aText)
      result = await ctx.invoke('send_message', { text: bText })
    }
    await chat.run(r.id, b, true)
    check()
    assert.equal(result.sent, true)
    assert.equal(result.inbox[0].text, aText)
    assert.equal(today(s, b).reserved, 6000)
    const row = rows()[0]
    assert.equal(row.held, 0)
    assert.match(row.outcome, /余量有限/)
    assert.equal(row.posted, 1)
  }
})

test('only current membership contributes to similarity, no private or other-room comparison, no reminder on social and counterclaims', async t => {
  const encoded = []
  const { s, r, a, b, chat, models, rows, check } = group(t, {
    light: true,
    options: {
      encode: async texts => {
        encoded.push(...texts)
        return embed(texts)
      },
    },
  })
  const dm = s.createRoom({ kind: 'direct', members: [b] })
  const aside = s.createRoom({ name: '不同会话', members: [a, b] })
  s.addMessage(dm, 'me', '私聊暗号甲甲，不要拿这串内容做比较。')
  s.addMessage(aside, a, '隔壁话题乙乙，完全独立的讨论上文。')
  s.addMessage(r, a, '入群之前丙丙，这条不该进入任何向量。')
  const short = s.changeRoom(r, { members: [a] })
  const current = s.changeRoom(short, { members: [a, b] })
  s.addMessage(current, 'me', '对比一下')
  const source = s.addMessage(current, a, '实验结果表明这个方案有效。')
  let proposed = '实验结果表明这个方案无效。'
  models.reply = async () => proposed
  await chat.run(r.id, b, true)
  check()
  for (const draft of [
    '好呀',
    '哈哈哈哈真的要笑死了',
    '我也觉得，实验结果表明这个方案有效。',
    '另一件事，窗外正在下雨，要记得带伞。',
  ]) {
    proposed = draft
    await chat.run(r.id, b, true)
    check()
  }
  const n = encoded.length
  assert(n > 0)
  assert.doesNotMatch(encoded.join(' '), /暗号甲甲|话题乙乙|之前丙丙/)
  assert(rows().every(row => row.held === 0 && row.posted === 1))
  proposed = source.body
  await chat.run(dm.id)
  assert.equal(encoded.length, n)
  assert.equal(s.one('SELECT count(*) n FROM talk_log WHERE room=?', dm.id).n, 0)
  assert.equal(s.last(dm.id).body, source.body)
})

test('unavailable or timed-out local encoder falls back to literal checks, never prevents a post', async t => {
  for (const encode of [
    () => {
      throw Error('offline')
    },
    () => new Promise(() => {}),
  ]) {
    const item = await compareText(aText, [{ seq: 1, sender: 'a', body: aText }], { encode, timeout: 12 })
    assert.equal(item.via, '字面')
    assert.equal(item.match.seq, 1)
  }
  const { s, r, a, b, models, chat, rows, check } = group(t, {
    light: true,
    options: {
      encode: async () => {
        throw Error('no model')
      },
    },
  })
  s.addMessage(r, a, aText)
  let requests = 0
  models.reply = async () => {
    requests++
    return bText
  }
  await chat.run(r.id, b, true)
  check()
  assert.equal(requests, 1)
  assert.equal(s.last(r.id).body, bText)
  assert.equal(rows()[0].via, '字面')
  models.reply = async () => aText
  await chat.run(r.id, b, true)
  check()
  assert.equal(rows()[1].outcome, '原样发送')
  assert.equal(rows()[1].held, 1)
})

withBge('a peer finishing during ONNX is noticed, the same action can pause and permissions are checked again', async t => {
  for (const action of ['post', 'revoke', 'cancel']) {
    const started = Promise.withResolvers(),
      release = Promise.withResolvers()
    const { s, r, a, b, chat, rows } = group(t, {
      options: {
        encode: async items => {
          started.resolve()
          await release.promise
          return embed(items)
        },
      },
    })
    s.addMessage(r, a, '最近我们在讨论光学仪器的定期维护。')
    let result
    chat.hub.driver = async ctx => {
      ctx.bill()
      result = await ctx.invoke('send_message', { text: bText })
    }
    const pending = chat.run(r.id, b, true)
    await started.promise
    if (action === 'revoke') savePolicy(s, b, { ...policy(s, b), disabled: ['send_message'] })
    if (action === 'cancel') chat.stop(r.id)
    if (action === 'post') s.addMessage(r, a, aText)
    release.resolve()
    await pending
    await until(() => !!result && rows()[0]?.ended)
    assert.equal(s.history(r.id).filter(m => m.sender === b).length, 0)
    if (action === 'post') {
      assert.equal(result.sent, false)
      assert.equal(result.inbox[0].text, aText)
      assert.equal(result.similar.text, aText)
      assert.equal(rows()[0].held, 1)
    } else assert.equal(result.ok, false)
    assert(rows()[0].ended)
  }
})

test('a light action may continue a real tool after a notice without replaying a previous operation', async t => {
  const { s, r, a, b, chat, models, rows, check } = group(t, { light: true })
  s.run('UPDATE rooms SET lab=1 WHERE id=?', r.id)
  s.addMessage(r, 'me', '先核对结果')
  const prompts = []
  const experiment = n =>
    JSON.stringify({
      action: 'tool',
      message: '',
      changes: [{ op: 'experiment', target: '', value: 'console.log(' + n + '+1)' }],
    })
  models.reply = async (p, sys, user) => {
    prompts.push(user)
    if (prompts.length === 1) return experiment(3456)
    if (prompts.length === 2) {
      s.addMessage(r, a, '可以再检查一次吗')
      return '临时结论，第一次为 3457。'
    }
    if (prompts.length === 3) return experiment(8910)
    return '两次结果分别是 3457 和 8911。'
  }
  await chat.run(r.id, b, true)
  check()
  assert.equal(prompts.length, 4)
  assert.match(prompts[2], /可以再检查一次吗/)
  assert.match(prompts[3], /8911/)
  assert.equal(s.one("SELECT count(*) n FROM work_items WHERE kind='experiment'").n, 2)
  assert.equal(rows()[0].outcome, '调整后发送')
  assert.equal(s.last(r.id).body, '两次结果分别是 3457 和 8911。')
})

test('waiting has no native run, steps, requests or spending, @ advances independently and new human messages coalesce', async t => {
  const { s, r, a, b, chat, rows, check } = group(t, {
    followups: 2,
    options: { reactionDelay: null, random: () => 0 },
  })
  const calls = []
  chat.hub.driver = async ctx => {
    ctx.bill()
    calls.push(ctx.prompt)
  }
  chat.receive(s.addMessage(r, 'me', '第一条'))
  chat.receive(s.addMessage(r, 'me', '短时间第二条'))
  assert.equal(rows().length, 2)
  assert.equal(s.one('SELECT count(*) n FROM agent_runs').n, 0)
  assert.equal(today(s, b).requests, 0)
  assert(rows().every(row => row.waitMs === 2000 && row.outcome === '等待中'))
  chat.receive(s.addMessage(r, 'me', '@测试成员1 先看看这三条'))
  await until(() => calls.length === 1)
  assert(
    calls[0].includes('第一条') && calls[0].includes('短时间第二条') && calls[0].includes('先看看这三条'),
  )
  assert.equal(rows().find(v => v.actor === a).cause, '被提及或引用')
  assert.equal(today(s, a).requests, 1)
  assert.equal(today(s, b).requests, 0)
  chat.cancelMember(r.id, b)
  await until(() => !chat.running.size)
  check()
  assert.equal(rows().find(v => v.actor === b).outcome, '已取消')
  assert.equal(calls.length, 1)
})

test('a delay is personal, ordinary/related/mentioned/peer/burst ranges, activity, relationships and current state stay local', t => {
  const { s, r, a, b } = group(t)
  const sample = (post, opts = {}) => reactionFor(s, r, a, post, { random: () => 0.5, ...opts })
  const checkRange = (post, opts, lo, hi) => {
    assert.equal(sample(post, { ...opts, random: () => 0 }).ms, lo)
    assert.equal(sample(post, { ...opts, random: () => 1 }).ms, hi)
  }
  s.savePerson({ ...s.person(a), topics: '天文，测光' })
  const one = s.addMessage(r, 'me', '下午好')
  checkRange(one, {}, 2000, 8000)
  const base = sample(one).ms
  assert(sample(one, { busy: true }).ms > base)
  s.savePerson({ ...s.person(a), talk: 95 })
  assert(sample(one).ms < base)
  const peer = s.addMessage(r, b, '早上出发')
  checkRange(peer, {}, 3000, 12000)
  const before = sample(peer).ms
  s.run('INSERT INTO ties VALUES(?,?,?)', a, b, '仅本人的私有记录，不读取内容')
  assert(sample(peer).ms < before)
  const related = s.addMessage(r, 'me', '天文观测什么时候开始')
  checkRange(related, {}, 0, 3000)
  const project = s.run(
    'INSERT INTO agent_projects(room,actor,goal,access,created) VALUES(?,?,?,?,?)',
    r.id,
    b,
    '论文复核',
    JSON.stringify(r.joined),
    Date.now(),
  ).lastInsertRowid
  s.run(
    "INSERT INTO agent_tasks(project,creator,title,status,assignee,updated) VALUES(?,?,?,'working',?,?)",
    project,
    b,
    '核对均值',
    a,
    Date.now(),
  )
  checkRange(s.addMessage(r, 'me', '帮忙核对均值'), {}, 0, 3000)
  s.addMessage(r, a, '第一条')
  s.addMessage(r, a, '第二条')
  const burst = s.addMessage(r, b, '测试')
  checkRange(burst, {}, 5000, 15000)
  checkRange(burst, { directed: true }, 0, 1000)
})

test('timer ordering, no starvation under chatter, timers do not occupy concurrency and merged posts consume no extra turn', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let time = 0,
    push
  const move = ms => {
    time += ms
    t.mock.timers.tick(ms)
  }
  const record = []
  const run = exchange({
    starters: ['a', 'b', 'c'],
    members: ['a', 'b', 'c'],
    initial: { sender: 'me', seq: 1 },
    signal: new AbortController().signal,
    concurrency: 2,
    limit: 1,
    now: () => time,
    listen: fn => {
      push = fn
    },
    listeners: () => ['a', 'b', 'c'],
    reaction: (who, post, info) => ({
      ms: info.first ? { a: 7000, b: 3000, c: 1000 }[who] : 15000,
      cause: 'test',
    }),
    dispatch: async (who, news, publish, meta) => {
      record.push({ who, news: [...news], meta, time })
      return { seen: news }
    },
  })
  move(1000)
  await Promise.resolve()
  assert.deepEqual(
    record.map(q => q.who),
    ['c'],
  )
  for (let i = 1; i <= 13; i++) {
    push({ sender: 'c', seq: i + 1 })
    move(1000)
    await Promise.resolve()
  }
  assert.equal(record.length, 1)
  move(1000)
  await run
  assert.equal(record.length, 3)
  assert(record.slice(1).every(x => x.time === 15000 && x.news.length === 13 && x.meta.attempt === 0))
})

test('independent member limits survive restart, an exhausted member never takes a free place under a one-reader cap', async t => {
  const { s, r, a, b, c, models, chat, rows, check } = group(t, {
    light: true,
    size: 3,
    followups: 10,
    options: { random: () => 0 },
  })
  const overrides = { [a]: 1, [b]: 3, [c]: 2 }
  const room = s.changeRoom(r, { turns: 1, followupOverrides: overrides })
  const reopened = new Store(s.dir)
  try {
    assert.deepEqual(reopened.room(r.id).followupOverrides, overrides)
  } finally {
    reopened.close()
  }
  assert.throws(() => s.changeRoom(room, { followupOverrides: { [a]: 11 } }))
  assert.throws(() => s.changeRoom(room, { followupOverrides: { other: 1 } }))
  let counter = 0
  models.reply = async p => '@测试成员1 第 ' + ++counter + ' 条来自 ' + p.name
  s.addMessage(room, 'me', '开个头')
  await chat.run(r.id, a, true)
  check()
  const log = rows()
  assert.deepEqual(
    log.filter(q => q.actor === a).map(q => q.attempt),
    [0, 1],
  )
  assert(
    log.some(
      q => q.actor !== a && q.attempt > 1 && q.id > log.find(v => v.actor === a && v.attempt === 1).id,
    ),
  )
  assert(log.every(q => q.attempt <= overrides[q.actor]))
  assert(chat.states.get(r.id).limitedActors.includes(a))
  assert.equal(log.length, 7)
  const next = s.changeRoom(room, { members: [b, c] })
  assert(!Object.hasOwn(next.followupOverrides, a))
  assert.equal(s.changeRoom(next, { members: [a, b, c] }).followupOverrides[a], undefined)
})

test('the same identity can reach ten follow-ups, a new human message opens a fresh independent count', async t => {
  const { s, r, a, chat, models, rows, check } = group(t, { light: true, followups: 10 })
  let n = 0
  models.reply = async () => '第 ' + ++n + ' 句'
  s.addMessage(r, 'me', '请聊')
  await chat.run(r.id, a, true)
  check()
  for (const id of r.members) assert.equal(rows().filter(q => q.actor === id && q.attempt > 0).length, 10)
  assert.equal(n, 21)
  models.reply = async () => quiet
  chat.receive(s.addMessage(r, 'me', '新问题'))
  await until(() => !chat.running.size)
  assert(
    rows()
      .slice(-2)
      .every(q => q.attempt === 0),
  )
  assert(!chat.states.get(r.id)?.limited)
})
