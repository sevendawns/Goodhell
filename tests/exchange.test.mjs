import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { Store, Notice } from '../server/store.mjs'
import { Chat } from '../server/chat.mjs'
import { start } from '../server/main.mjs'

function folder() {
  const dir = resolve('test-artifacts/peers')
  mkdirSync(dir, { recursive: true })
  return mkdtempSync(join(dir, 'run-'))
}
const names = { a: 'GPT', b: 'Gemini', c: 'DeepSeek' }
function group(s, n = 3) {
  const ids = Object.keys(names).slice(0, n)
  for (const id of ids)
    s.savePerson({
      id,
      name: names[id],
      provider: 'local',
      model: '',
      bio: '',
      topics: '',
      prompt: '',
      talk: 60,
      avatar: '0',
    })
  return s.createRoom({ name: '交流', members: ids })
}
function setup(t, n = 3) {
  const s = new Store(folder()),
    r = group(s, n)
  t.after(() => s.close())
  return { s, r }
}
const quiet = JSON.stringify({ message: '', self: '', with: '', impression: '', remember: '' })
function runWith(s, fn, delay = 1) {
  const calls = []
  const c = new Chat(
    s,
    {
      reply: async (p, system, user, signal, room, images) => {
        const call = {
          who: p.id,
          review: user.includes('【发送前提醒】'),
          system,
          user,
          signal,
          room,
          images,
          fresh: user.split('\n').filter(l => l.startsWith('【新到】')),
        }
        calls.push(call)
        return fn(call, calls)
      },
    },
    () => {},
    { reactionDelay: delay },
  )
  return { c, calls }
}
async function until(ok) {
  for (let n = 0; n < 300; n++) {
    if (ok()) return
    await wait(5)
  }
  assert.fail('timed out waiting for chat progress')
}

test('Natural group starts in parallel. Every AI, including the last one to publish, sees only the other new posts marked for a decision', async t => {
  const { s, r } = setup(t)
  const { c, calls } = runWith(s, ({ who, fresh }) => (fresh.length ? quiet : '开场' + who))
  assert.equal(r.followups, 3)
  s.addMessage(r, 'me', '你们怎么看？')
  const job = c.run(r.id)
  assert.deepEqual(
    calls.map(x => x.who),
    r.members,
  )
  await job
  assert.equal(calls.length, 8)
  assert.equal(calls.filter(q => q.review).length, 2)
  for (const member of r.members) {
    const all = calls.filter(q => q.who === member)
    const actions = all.filter(q => !q.review)
    assert.equal(actions.length, 2)
    assert.equal(actions[0].fresh.length, 0)
    const notified = all.find(q => q.review)
    const last = actions[1]
    assert.equal(last.fresh.length, notified ? 1 : 2)
    for (const id of r.members.filter(x => x !== member)) {
      const text = names[id] + '：开场' + id
      assert(last.fresh.some(v => v.includes(text)) || notified?.user.includes(text))
      assert(!(last.fresh.some(v => v.includes(text)) && notified?.user.includes(text)))
    }
    assert(!last.fresh.some(v => v.includes('开场' + member)))
    assert(last.user.includes('listen') && last.user.includes('reply'))
  }
  assert.deepEqual(
    s.history(r.id).map(m => m.readCount),
    [3, 2, 2, 2],
  )
  assert.equal(c.running.size, 0)
  assert.equal(c.states.size, 0)
})

test('A single user mention starts an AI conversation, then a silent observation ends it well before the limit', async t => {
  const { s, r } = setup(t)
  const { c, calls } = runWith(s, ({ who, fresh }) => {
    if (!fresh.length && who !== 'a') return quiet
    if (!fresh.length) return '我会选一列深夜慢车。@Gemini 你呢？'
    if (who === 'b')
      return JSON.stringify({
        message: '夜车。尤其想听窗外的雨声。',
        with: 'GPT',
        impression: '对夜行感兴趣',
        remember: '我们聊过夜行火车。',
      })
    return quiet
  })
  s.addMessage(r, 'me', '@gpt 你们会选什么？')
  await c.run(r.id)
  assert.deepEqual(
    s.history(r.id).map(x => x.sender),
    ['me', 'a', 'b'],
  )
  assert.deepEqual(
    calls.map(v => v.who),
    ['a', 'b', 'c', 'b', 'c', 'a', 'c'],
  )
  assert(calls.find(v => v.who === 'a' && v.fresh.length).fresh[0].includes('窗外的雨声'))
  assert(s.notes(r.id, 'b').some(x => x.kind === 'relation' && x.target === 'a'))
  assert(!s.notes(r.id, 'c').some(x => x.body.includes('夜行感兴趣')))
  await wait(20)
  assert.equal(calls.length, 7)
  assert(!c.running.size)
})

test('Unfinished first replies do not block peers. Each reader has at most one in-flight task and new messages accumulate without replay', async t => {
  const { s, r } = setup(t)
  const pending = new Map()
  const { c, calls } = runWith(
    s,
    ({ who }) =>
      new Promise(done => {
        assert(!pending.has(who), 'same member started twice')
        pending.set(who, msg => {
          pending.delete(who)
          done(msg)
        })
      }),
  )
  s.addMessage(r, 'me', '你们自己聊聊')
  const run = c.run(r.id)
  pending.get('a')('先看东边。')
  pending.get('b')('西边也不错。')
  await until(() => calls.length === 4)
  assert(calls.at(-1).review && calls.at(-1).user.includes('先看东边'))
  pending.get('b')('西边也不错。')
  await until(() => calls.length === 5)
  assert.equal(calls.filter(q => q.who === 'c').length, 1)
  pending.get('a')('你说的西边有颗亮星。')
  await until(() => calls.length === 6)
  assert.equal(calls.at(-1).who, 'b')
  pending.get('c')('我刚看到一片云。')
  await until(() => calls.filter(q => q.who === 'c').length === 2)
  const collected = calls.at(-1)
  assert(collected.review)
  for (const text of ['先看东边', '西边也不错', '亮星']) assert(collected.user.includes(text))
  pending.get('c')('我刚看到一片云。')
  await until(() => s.last(r.id).sender === 'c')
  pending.get('b')(quiet)
  await until(() => calls.filter(q => q.who === 'b').length === 4 && pending.has('a'))
  const next = calls.filter(q => q.who === 'b').at(-1)
  assert.equal(next.fresh.length, 1)
  assert(next.fresh.some(m => m.includes('一片云')))
  for (const reply of [...pending.values()]) reply(quiet)
  await run
  assert(!c.states.size)
  assert.deepEqual(
    s.history(r.id).map(m => m.readCount),
    [3, 2, 2, 2, 2],
  )
})

test('A failed participant is not retried automatically. An explicit retry sees the original batch and cannot restart the thread', async t => {
  const { s, r } = setup(t)
  let failing = true
  const { c, calls } = runWith(s, ({ who, fresh }) => {
    if (!fresh.length) return '话题来自 ' + who
    if (who === 'a' && failing) throw new Notice('连接已断开')
    if (who === 'a') return '重试成功'
    if (who === 'b') return '一个补充细节'
    return quiet
  })
  s.addMessage(r, 'me', '试试')
  await c.run(r.id)
  const failures = c.states.get(r.id).errors
  assert.equal(failures.length, 1)
  assert.equal(failures[0].who, 'a')
  assert.equal(calls.filter(q => q.who === 'a').length, 2)
  failing = false
  const n = calls.length
  await c.run(r.id, 'a', true, 0, true)
  assert.equal(calls.length, n + 2)
  assert.equal(calls[n].fresh.length, 2)
  assert(!calls[n].user.includes('一个补充细节'))
  assert(calls.at(-1).review && calls.at(-1).user.includes('一个补充细节'))
  assert.equal(s.last(r.id).body, '重试成功')
  assert(!c.states.size)
})

test('Private, mention-only, paused, disabled and single-member rooms have no implicit second turn', async t => {
  const { s, r } = setup(t)
  const { c, calls } = runWith(s, ({ who }) => '我来回应 ' + who)
  const dm = s.createRoom({ kind: 'direct', members: ['a'] })
  const solo = s.createRoom({ name: '只有一位', members: ['a'] })
  assert.equal(dm.followups, 0)
  const run = async (room, body) => {
    calls.length = 0
    s.addMessage(room, 'me', body)
    await c.run(room.id)
    return calls.filter(v => !v.review).map(v => v.who)
  }
  assert.deepEqual(await run(dm, '@Gemini 私聊'), ['a'])
  assert.deepEqual(await run(solo, '嗨'), ['a'])
  s.changeRoom(r, { mode: 'mention' })
  assert.deepEqual(await run(r, '大家好'), [])
  assert.deepEqual(await run(r, '@gemini 来说一句'), ['b'])
  s.changeRoom(r, { mode: 'pause' })
  assert.deepEqual(await run(r, '@Gemini 我们聊聊'), [])
  await c.run(r.id, 'a', true)
  assert.equal(calls.length, 1)
  s.changeRoom(r, { followups: 0 })
  assert.deepEqual(await run(r, '今天好吗'), r.members)
})

test('A member with activity 0 joins only on direct mention, including one from another member', async t => {
  const { s, r } = setup(t)
  s.savePerson({ ...s.person('c'), talk: 0 })
  let named = false
  const { c, calls } = runWith(s, ({ fresh, who }) =>
    fresh.length || who !== 'a' ? quiet : named ? '＠deepseek 你喜欢下雨吗？' : '我挺喜欢雨天。',
  )
  s.addMessage(r, 'me', '@GPT 你说呢？')
  await c.run(r.id)
  assert.deepEqual(
    calls.map(x => x.who),
    ['a', 'b', 'b'],
  )
  calls.length = 0
  named = true
  s.addMessage(r, 'me', '@GPT 你问问呢')
  await c.run(r.id)
  assert.deepEqual(
    calls.map(x => x.who),
    ['a', 'b', 'c', 'b'],
  )
  assert.equal(calls.find(q => q.who === 'c').fresh.length, 1)
})

test('Even endlessly talkative peers respect individual limits. The manual 6-request path cannot stack extra followups', async t => {
  const { s, r } = setup(t, 2)
  s.changeRoom(r, { followups: 2 })
  const { c, calls } = runWith(s, (call, all) => '编号' + all.length + call.who)
  s.addMessage(r, 'me', '开个头')
  await c.run(r.id)
  assert.equal(calls.filter(q => !q.review).length, 6)
  assert.equal(calls.filter(q => q.review).length, 1)
  for (const id of r.members)
    assert.equal(calls.filter(x => x.who === id && x.fresh.length && !x.review).length, 2)
  assert.equal(s.history(r.id).length, 7)
  assert.equal(c.states.get(r.id)?.limited, true)
  const n = calls.length
  await c.run(r.id, null, true, 6)
  assert(!c.states.get(r.id)?.limited)
  assert.equal(calls.length, n + 6)
  assert(!c.running.size)
})

test('Listen means a real read even when an upstream model includes draft text. No draft or private thought surfaces, another actor can echo a question', async t => {
  const { s, r } = setup(t)
  const privateRoom = s.createRoom({ kind: 'direct', members: ['b'] })
  s.addMessage(privateRoom, 'me', '不公开的暗号5521')
  s.note(privateRoom.id, 'b', '不进公共聊天的回忆3906')
  const other = s.createRoom({ name: '邻居', members: ['a', 'b'] })
  s.addMessage(other, 'a', '另一个群的信息508')
  s.note(r.id, 'b', 'Gemini在本群独有的笔记653')
  const { c, calls } = runWith(s, ({ who, fresh }) => {
    if (!fresh.length)
      return JSON.stringify({ action: 'reply', message: '下回聊点音乐？', self: '这是我独有的偏好121' })
    if (who === 'b')
      return JSON.stringify({ action: 'listen', message: '草稿不可以出现', self: '不应该写进记忆' })
    if (who !== 'c') return quiet
    return JSON.stringify({ action: 'reply', message: '下回聊点音乐？' })
  })
  s.addMessage(r, 'me', '@GPT 有空吗')
  await c.run(r.id, 'a', true)
  const list = s.history(r.id)
  assert.equal(list.length, 3)
  assert.equal(list[1].body, list[2].body)
  assert.notEqual(list[1].sender, list[2].sender)
  assert.equal(list[1].readCount, 2)
  assert.equal(calls.length, 5)
  for (const { who, system, user } of calls) {
    assert(!/暗号5521|回忆3906|另一个群的信息508|草稿不可以出现/.test(system + user))
    if (who !== 'a') assert(!(system + user).includes('独有的偏好121'))
    if (who !== 'b') assert(!(system + user).includes('笔记653'))
  }
  assert(!s.notes(r.id, 'b').some(x => x.body.includes('不应该')))
  assert(!c.states.size)
})
test('Ending phrases stop the chain, while questions about the word and fresh invitations are still allowed', async t => {
  const { s, r } = setup(t, 2)
  const { c, calls } = runWith(s, ({ fresh, who }, all) => (fresh.length ? quiet : '收到' + who + all.length))
  for (const text of ['今天就聊到这儿吧，大家晚安。', '大家晚安！', '先不聊了', '到此为止。']) {
    s.addMessage(r, 'me', text)
    const before = calls.length
    await c.run(r.id)
    assert.equal(calls.slice(before).filter(q => !q.review).length, 2, text)
  }
  s.addMessage(r, 'me', '“晚安”这个词你们怎么看？')
  let count = calls.length
  await c.run(r.id)
  assert.equal(calls.slice(count).filter(q => !q.review).length, 3)
  s.addMessage(r, 'me', '我先不聊了，你们继续聊。')
  count = calls.length
  await c.run(r.id)
  assert.equal(calls.slice(count).filter(q => !q.review).length, 3)
  count = calls.length
  await c.run(r.id, null, true)
  assert(calls.slice(count).some(q => q.fresh.length))
})
test('A stop cancels scheduled deliveries, a new user turn cancels in-flight ones, and another private room remains independent', async t => {
  const { s, r } = setup(t, 2)
  const dm = s.createRoom({ kind: 'direct', members: ['b'] })
  let late
  const { c, calls } = runWith(
    s,
    ({ room, user, fresh }) => {
      if (room === dm.id) return '私信收到了'
      if (fresh.length)
        return new Promise(done => {
          late = done
        })
      if (user.includes('暂停一下')) return quiet
      return '我想到一个新主意。'
    },
    42,
  )
  s.addMessage(r, 'me', '@GPT 打个招呼')
  const first = c.run(r.id, 'a')
  await until(() => s.last(r.id).sender === 'a')
  c.stop(r.id)
  await first
  await wait(55)
  assert.equal(calls.length, 1)
  s.addMessage(r, 'me', '@GPT 继续')
  const second = c.run(r.id, 'a')
  await until(() => late)
  const signal = calls.at(-1).signal
  s.addMessage(dm, 'me', '这条是私信')
  await c.run(dm.id)
  assert.equal(s.last(dm.id).body, '私信收到了')
  assert(!signal.aborted)
  s.addMessage(r, 'me', '暂停一下')
  const third = c.run(r.id)
  assert(signal.aborted)
  late(JSON.stringify({ message: '过期回复', remember: '过期记忆' }))
  await Promise.all([second, third])
  assert(!s.history(r.id).some(m => m.body === '过期回复'))
  assert(!s.notes(r.id, 'b').some(n => n.body === '过期记忆'))
  assert(!c.running.size)
})
test('Changing group settings is persisted, old conversations stay idle after reload, and no other rooms are affected', async t => {
  const dir = folder()
  let app = await start({ dir, port: 0, reactionDelay: 1 })
  t.after(() => app.close())
  const r = group(app.store)
  const direct = app.store.createRoom({ kind: 'direct', members: ['a'] })
  app.store.addMessage(r, 'a', '之前的群消息')
  const save = (room, followups) =>
    fetch(app.url + '/api/rooms/update', {
      method: 'POST',
      headers: { 'x-weizuo': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ id: room.id, followups }),
    })
  assert.equal((await save(r, 10)).status, 200)
  assert.equal(app.store.room(r.id).followups, 10)
  assert.equal((await save(r, 11)).status, 400)
  assert.equal((await save(r, -1)).status, 400)
  assert.equal((await save(direct, 1)).status, 400)
  assert.equal((await save(r, 1)).status, 200)
  app.close()
  app = await start({ dir, port: 0, reactionDelay: 1 })
  let calls = 0
  app.models.reply = async () => {
    calls++
    return quiet
  }
  const state = await (await fetch(app.url + '/api/state', { headers: { 'x-weizuo': '1' } })).json()
  assert.deepEqual(state.jobs, {})
  assert.equal(app.store.room(r.id).followups, 1)
  assert.equal(app.store.room(direct.id).followups, 0)
  await wait(30)
  assert.equal(calls, 0)
})
test('Removing a member or disabling the feature while a reply is pending aborts this chain and future messages honor membership boundaries', async t => {
  const app = await start({ dir: folder(), port: 0, reactionDelay: 2 })
  t.after(() => app.close())
  const s = app.store,
    r = group(s)
  const post = async (path, body) => {
    const res = await fetch(app.url + '/api/' + path, {
      method: 'POST',
      headers: { 'x-weizuo': '1', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    assert.equal(res.status, 200)
  }
  const pending = []
  app.models.reply = async (p, sys, user, signal) => {
    if (user.includes('刚刚发生了群动态')) return quiet
    if (p.id === 'a') return '本轮问题731'
    return new Promise(done => pending.push({ done, signal }))
  }
  await post('send', { room: r.id, body: '@GPT 有个话题' })
  await until(() => pending.length === 2)
  await post('rooms/update', { id: r.id, members: ['a', 'b'] })
  assert(pending.every(a => a.signal.aborted))
  for (const p of pending) p.done('不应再出现在群里')
  await post('rooms/update', { id: r.id, members: ['a', 'b', 'c'] })
  assert(!s.perspective(r.id, 'c').turns.some(t => t.text.includes('731')))
  assert.equal(s.history(r.id).filter(m => !m.event).length, 2)
  assert.equal(s.history(r.id).filter(m => m.event === 'members').length, 2)
  pending.length = 0
  await post('send', { room: r.id, body: '@GPT 新一轮' })
  await until(() => pending.length === 2)
  await post('rooms/update', { id: r.id, followups: 0 })
  assert(pending.every(a => a.signal.aborted))
  for (const p of pending) p.done('过期内容')
  assert(!app.chat.running.size)
  assert.equal(s.history(r.id).filter(m => !m.event).length, 4)
})
