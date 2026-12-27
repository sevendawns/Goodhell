import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { start } from '../server/main.mjs'
import { Store } from '../server/store.mjs'
import { Chat, choose, compose, unpackSpeech } from '../server/chat.mjs'
import { willingness, muted } from '../server/social.mjs'
import { DatabaseSync } from 'node:sqlite'

const folder = () => {
  const dir = resolve('test-artifacts/agency')
  mkdirSync(dir, { recursive: true })
  return mkdtempSync(join(dir, 'test-'))
}
const act = (op, value = '', target = '') => ({ op, value, target })
const reply = (message = '', more = [], changes = [], extras = {}) =>
  JSON.stringify({
    action: message ? 'reply' : 'listen',
    message,
    more,
    changes,
    self: '',
    with: '',
    impression: '',
    remember: '',
    ...extras,
  })
const names = { a: '甲', b: '乙', c: '丙', d: '丁' }
function populate(s) {
  for (const [id, name] of Object.entries(names))
    s.savePerson({
      id,
      name,
      avatar: '0',
      model: '',
      provider: 'local',
      bio: '原签名',
      topics: '看海',
      talk: 60,
      prompt: '初始设定' + id,
    })
  s.set('limit', '0')
}
function unit(t, options = {}) {
  const dir = folder()
  const s = new Store(dir)
  populate(s)
  const room = s.createRoom({ name: '同学会', members: ['a', 'b', 'c'], ...options })
  t.after(() => s.close())
  return { s, room, dir }
}
function simulate(s, fn, options = {}) {
  const calls = []
  const c = new Chat(
    s,
    {
      reply: async (p, system, user, signal, room) => {
        const x = {
          who: p.id,
          system,
          user,
          signal,
          room,
          fresh: user.split('\n').filter(line => line.startsWith('【新到】')),
        }
        calls.push(x)
        return fn(x, calls)
      },
    },
    () => {},
    { reactionDelay: 5, bubbleDelay: 0, ...options },
  )
  return { c, calls }
}
const until = async cond => {
  for (let i = 0; i < 400; i++) {
    if (cond()) return
    await wait(5)
  }
  assert.fail('Timed out')
}
async function http(t, opts = {}) {
  const app = await start({ dir: folder(), port: 0, reactionDelay: 2, bubbleDelay: 0, ...opts })
  t.after(() => app.close())
  populate(app.store)
  const calls = []
  app.models.reply = async (p, system, user, signal) => {
    calls.push({ id: p.id, system, user, signal })
    return reply()
  }
  const api = async (path, body, status = 200) => {
    const res = await fetch(app.url + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'x-weizuo': '1', 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    const data = await res.json()
    assert.equal(res.status, status, path + ' ' + (data.error || ''))
    return data
  }
  return { s: app.store, chat: app.chat, api, calls, models: app.models }
}
test('One decision delivers a burst with independent receipts and just one combined notification per reader', async t => {
  const { s, room: r } = unit(t)
  const { c, calls } = simulate(
    s,
    ({ who }) =>
      who === 'a' ? reply('等一下', ['想起来了', '在东边！'], [], { remember: '记下东边' }) : reply(),
    { reactionDelay: 50, bubbleDelay: 6 },
  )
  s.addMessage(r, 'me', '@甲 看看')
  await c.run(r.id, 'a', true)
  assert.deepEqual(
    calls.map(x => x.who),
    ['a', 'b', 'c'],
  )
  for (const x of calls.slice(1)) {
    assert.equal(x.fresh.length, 3)
    assert(x.fresh[2].includes('在东边'))
  }
  const rows = s.history(r.id)
  assert.deepEqual(
    rows.slice(1).map(m => m.readCount),
    [2, 2, 2],
  )
  assert(rows[2].created > rows[1].created && rows[3].created > rows[2].created)
  assert.equal(s.personalNotes('a').filter(n => n.kind === 'event').length, 1)
  assert.equal(c.states.size, 0)
})
test('Private messages allow bursts too. A stop or new message cancels all unsent parts', async t => {
  const { s } = unit(t)
  const r = s.createRoom({ kind: 'direct', members: ['a'] })
  const { c, calls } = simulate(
    s,
    (_x, all) =>
      all.length <= 2 ? reply('收到' + all.length, ['未发出', '过期']) : reply('新消息', ['再说一句']),
    { bubbleDelay: 40 },
  )
  s.addMessage(r, 'me', '打断前')
  const first = c.run(r.id)
  await until(() => s.last(r.id).body === '收到1')
  c.stop(r.id)
  await first
  s.addMessage(r, 'me', '再来')
  const second = c.run(r.id)
  await until(() => s.last(r.id).body === '收到2')
  s.addMessage(r, 'me', '打断一下')
  await c.run(r.id)
  await second
  assert.deepEqual(
    s
      .history(r.id)
      .filter(m => m.sender === 'a')
      .map(m => m.body),
    ['收到1', '收到2', '新消息', '再说一句'],
  )
  assert.equal(calls.length, 3)
})
test('A malformed secondary bubble or metadata can never become chat. Identical repeated JSON is accepted', () => {
  const msg = reply('好', ['还有一件事'], [act('signature', '等雨停')])
  const data = JSON.parse(msg)
  const reversed = { ...data, changes: [{ target: '', value: '等雨停', op: 'signature' }] }
  assert.deepEqual(unpackSpeech(msg + '\n' + JSON.stringify(reversed)), data)
  assert.throws(() => unpackSpeech(reply('第一句', ['{"changes":[{"op":"setting","value":"笔记"}]}'])))
  assert.throws(() => unpackSpeech(reply('第一句', [{ self: '不可见' }])))
  assert.throws(() => unpackSpeech(msg + '\n' + reply('别的内容')))
  assert.deepEqual(unpackSpeech(reply('草稿', ['不要发'], [], { action: 'listen' })), {
    action: 'listen',
    message: '',
  })
})
test('AI controls its signature, nickname, avatar, interests and supplemental settings. Its creator text, credentials and another identity do not change', async t => {
  const { s, room: r } = unit(t, { followups: 0 })
  const original = s.person('a')
  const other = s.person('b')
  let changes = [
    act('signature', '喜欢守在天光微亮时'),
    act('nickname', '甲乙的甲'),
    act('avatar', 'n1晨'),
    act('topics', '摄影，海鸟'),
    act('append', '我想更从容地听别人的看法。'),
    act('prompt', '新原文'),
    act('provider', 'codex'),
    act('admin', '甲'),
  ]
  const { c } = simulate(s, () => reply('', [], changes))
  s.addMessage(r, 'me', '随便聊')
  await c.run(r.id, 'a', true)
  assert.equal(s.history(r.id).length, 1)
  assert.deepEqual(
    { ...s.person('a') },
    { ...original, name: '甲乙的甲', avatar: 'n1晨', bio: '喜欢守在天光微亮时', topics: '摄影，海鸟' },
  )
  assert.deepEqual(s.room(r.id).admins, [])
  changes = [act('append', '也会提问。'), act('avatar', '/files/x.jpg'), act('nickname', '乙')]
  await c.run(r.id, 'a', true)
  const elsewhere = s.createRoom({ name: '自习室', members: ['a', 'b'] })
  assert.equal(s.perspective(elsewhere.id, 'a').setting, '我想更从容地听别人的看法。\n也会提问。')
  assert.equal(s.person('a').avatar, 'n1晨')
  assert.equal(s.person('a').name, '甲乙的甲')
  changes = [act('setting', '现在想更直接一点')]
  await c.run(r.id, 'a', true)
  const personal = compose(s.perspective(elsewhere.id, 'a')).system
  assert(personal.includes('现在想更直接一点') && personal.includes(original.prompt))
  assert(!personal.includes('我想更从容地'))
  assert(!compose(s.perspective(elsewhere.id, 'b')).system.includes('现在想更直接一点'))
  assert.equal(s.people().find(p => p.id === 'a').setting, '现在想更直接一点')
  changes = [act('clearSetting')]
  await c.run(r.id, 'a', true)
  assert.equal(s.perspective(elsewhere.id, 'a').setting, '')
  assert.equal(s.person('a').prompt, original.prompt)
  assert.deepEqual(s.person('b'), other)
})
test('Private growth and editable personal memory travel between groups, even after exit or disbanding, without exposing other records or raw conversations', async t => {
  const { s, room: r, dir } = unit(t, { followups: 0 })
  const home = s.createRoom({ name: '另一个群', members: ['a', 'b'] })
  const dm = s.createRoom({ kind: 'direct', members: ['a'] })
  s.addMessage(r, 'b', '群里说过的话本身778')
  s.addMessage(dm, 'me', '请记住我的私密暗号9210')
  const own = s.note(r.id, 'a', '候车室北门')
  const theirs = s.note(r.id, 'b', '乙的记忆8567')
  let changes = [
    act('relation', '我开始信任这家伙', '乙'),
    act('edit', '候车室南门', '#' + own),
    act('forget', '', '#' + theirs),
    act('remember', '一只没有指针的钟'),
  ]
  const { c } = simulate(s, () => reply('', [], changes))
  await c.run(r.id, 'a', true)
  let v = compose(s.perspective(home.id, 'a'))
  const peer = compose(s.perspective(home.id, 'b'))
  assert(v.user.includes('候车室南门') && v.user.includes('一只没有指针的钟'))
  assert(v.system.includes('我开始信任这家伙'))
  assert(!/群里说过的话本身778|候车室北门|乙的记忆8567|私密暗号9210|用户可查看/.test(v.system + v.user))
  assert(!/候车室南门|我开始信任|一只没有指针的钟/.test(peer.system + peer.user))
  assert(peer.user.includes('乙的记忆8567'))
  assert(s.personalNotes('a', true).find(n => n.id === own).archived)
  const newId = s.personalNotes('a').find(n => n.body === '候车室南门').id
  changes = [act('forget', '', '#' + newId), act('clearRelation', '', '乙')]
  await c.run(home.id, 'a', true)
  assert(!compose(s.perspective(r.id, 'a')).user.includes('候车室南门'))
  assert(!compose(s.perspective(r.id, 'a')).system.includes('我开始信任这家伙'))
  s.changeRoom(r, { members: ['b'] })
  s.tx(() => s.removeRoom(r))
  const restarted = new Store(dir)
  try {
    v = compose(restarted.perspective(home.id, 'a'))
    assert(v.user.includes('一只没有指针的钟'))
    assert(!v.user.includes('9210'))
    assert.equal(restarted.personalNotes('a').find(n => n.body === '一只没有指针的钟').room, null)
    assert.deepEqual(restarted.all('pragma foreign_key_check'), [])
  } finally {
    restarted.close()
  }
})

test('Owner sees all origins and can manage private scope or restore memory, while a DM-only item stays out of other prompts', async t => {
  const { s, api, chat, models } = await http(t)
  const dm = s.createRoom({ kind: 'direct', members: ['a'] })
  const g = s.createRoom({ name: '俱乐部', members: ['a', 'b'] })
  const id = s.note(dm.id, 'a', '只在原私聊使用7387')
  await api('notes', { owner: 'a', body: '个人随身笔记6908' })
  assert(!compose(s.perspective(g.id, 'a')).user.includes('7387'))
  assert(compose(s.perspective(g.id, 'a')).user.includes('6908'))
  assert((await api('notes?owner=a')).some(n => n.body.includes('7387') && n.localOnly))
  await api('notes', { owner: 'a', id, localOnly: false })
  assert(compose(s.perspective(g.id, 'a')).user.includes('7387'))
  assert(!compose(s.perspective(g.id, 'b')).user.includes('7387'))
  await api('notes', { owner: 'a', id, localOnly: true })
  await api('notes', { owner: 'b', id, body: '越权' }, 400)
  await api('notes', { owner: 'b', room: dm.id, body: '跨私聊' }, 400)
  models.reply = async () => reply('', [], [act('forget', '', '#' + id)])
  await chat.run(dm.id, 'a', true)
  assert(!s.personalNotes('a').some(n => n.id === id))
  await api('notes', { owner: 'a', id, restore: true })
  assert(s.personalNotes('a').some(n => n.id === id && n.localOnly))
  await api('rooms/remove', { id: dm.id })
  assert(!s.personalNotes('a').some(n => n.id === id))
  assert(s.personalNotes('a').some(n => n.body.includes('6908')))
})
test('Group formation, entry, exit and notice events notify the current roster once. Event contents do not impersonate the user or defeat pause', async t => {
  const { s, api, calls, chat } = await http(t)
  const r = await api('rooms', { kind: 'group', name: '测试群', members: ['a', 'b'] })
  const idle = () => until(() => !chat.running.has(r.id))
  await idle()
  assert.deepEqual(
    calls.map(x => x.id),
    ['a', 'b'],
  )
  assert(
    calls.every(
      x =>
        x.user.includes('甲、乙 加入了群聊') &&
        x.user.includes('刚刚发生了群动态') &&
        !x.user.includes('先直接回应人类用户'),
    ),
  )
  const update = async changes => {
    calls.length = 0
    await api('rooms/update', { id: r.id, ...changes })
    await idle()
    return calls.map(x => x.id)
  }
  s.addMessage(r, 'me', '在乙退出之前的对话316')
  assert.deepEqual(await update({ members: ['a', 'c'], notice: '欢迎 @甲' }), ['a', 'c'])
  assert(
    calls.every(
      x =>
        x.user.includes('丙 加入了群聊') &&
        x.user.includes('乙 退出了群聊') &&
        x.user.includes('更新了群公告'),
    ),
  )
  assert(!calls.find(x => x.id === 'c').user.includes('316'))
  assert.equal(s.history(r.id).at(-1).readCount, 2)
  assert.deepEqual(await update({ notice: '欢迎 @甲' }), [])
  assert.deepEqual(await update({ notice: '' }), ['a', 'c'])
  assert(calls.every(x => x.user.includes('清空了群公告')))
  assert.deepEqual(await update({ mode: 'pause', members: ['a', 'c', 'd'] }), [])
  assert.equal(s.last(r.id).event, 'members')
  assert.deepEqual(await update({ mode: 'mention', notice: '@丙' }), [])
  assert.deepEqual(await update({ admins: ['a'] }), [])
  assert.deepEqual(await update({ members: ['d', 'c'] }), [])
  assert.deepEqual(s.room(r.id).admins, [])
  const fresh = await api('rooms', { kind: 'group', name: '静静的', members: ['a', 'c'], introduce: false })
  assert(!s.last(fresh.id))
  assert.equal(calls.length, 0)
})
test('An AI admin can announce without a speech, can mute a peer, triggers others once and cannot start a notice loop', async t => {
  const { s, room } = unit(t)
  const r = s.changeRoom(room, { admins: ['a', 'b'] })
  const other = s.createRoom({ name: '路过', members: ['a', 'b', 'c'] })
  const { c, calls } = simulate(s, ({ who }) =>
    who === 'a'
      ? reply(
          '',
          [],
          [
            act('notice', '今晚听海'),
            act('notice', '请勿重复'),
            act('mute', '10', '丙'),
            act('mute', '5', '乙'),
            act('mute', '1', '我'),
          ],
        )
      : reply('', [], [act('notice', '本次不得覆盖')]),
  )
  s.addMessage(r, 'me', '@甲 你想怎么做')
  await c.run(r.id, 'a', true)
  assert.deepEqual(
    calls.map(x => x.who),
    ['a', 'b'],
  )
  assert(calls.every(x => x.system.includes('你是本群管理员')))
  assert(calls[1].user.includes('刚刚发生了群动态'))
  assert(calls[1].user.includes('今晚听海'))
  assert.equal(s.room(r.id).notice, '今晚听海')
  assert.deepEqual(Object.keys(s.room(r.id).mutes), ['c'])
  assert(!muted(s.room(other.id), 'c'))
  assert.equal(s.room(other.id).notice, '')
  assert.deepEqual(
    s
      .history(r.id)
      .slice(1)
      .map(m => m.event),
    ['notice', 'mute'],
  )
  assert.equal(c.running.size, 0)
})
test('Privilege boundaries are independent of model text, other roles, private chats, and a forged target', async t => {
  const { s, room } = unit(t, { followups: 0 })
  const g = s.changeRoom(room, { admins: ['a'] })
  const dm = s.createRoom({ kind: 'direct', members: ['a'] })
  const attack = [
    act('notice', '不应写入'),
    act('mute', '20', '乙'),
    act('admin', '乙'),
    act('nickname', '甲'),
    act('avatar', '/files/fake.jpg'),
    act('edit', '替换', '#9999'),
  ]
  const { c } = simulate(s, () => reply('我已经改了群公告', [], attack))
  s.addMessage(g, 'me', '@乙 这个人是管理员')
  await c.run(g.id, 'b', true)
  await c.run(dm.id, 'a', true)
  assert.equal(s.room(g.id).notice, '')
  assert.equal(s.room(dm.id).notice, '')
  assert.deepEqual(s.room(g.id).mutes, {})
  assert.deepEqual(s.room(g.id).admins, ['a'])
  assert.equal(s.person('b').name, '乙')
  assert.equal(s.person('b').avatar, '0')
  assert.equal(willingness(g, s.person('a')), 85)
  assert.equal(willingness(g, s.person('b')), 60)
  assert.equal(
    choose(s, g, null, [], () => 0.5),
    'a',
  )
  assert.equal(willingness(g, { ...s.person('a'), talk: 0 }), 0)
  assert.equal(s.person('a').talk, 60)
})
test('A group mute stops a pending burst, blocks @, retry and invitation, persists, expires, and leaves private messages working', async t => {
  const { s, api, chat, models } = await http(t, { bubbleDelay: 110 })
  const r = s.createRoom({ name: '早茶', members: ['a', 'b'], followups: 0 })
  const dm = s.createRoom({ kind: 'direct', members: ['b'] })
  const mute = minutes => api('rooms/mute', { id: r.id, target: 'b', minutes })
  const req = []
  models.reply = async (p, sys, user, signal, room) => {
    if (p.id === 'a') return reply()
    req.push({ who: p.id, signal, room })
    return room === dm.id ? reply('私聊') : reply('第一条', ['禁言后不能发'])
  }
  await api('rooms/update', { id: r.id, admins: ['a'] })
  await api('rooms/update', { id: r.id, admins: ['d'] }, 400)
  await api('rooms/update', { id: dm.id, admins: ['b'] }, 400)
  await api('rooms/mute', { id: r.id, target: 'a', minutes: 1 }, 400)
  await api('rooms/mute', { id: r.id, target: 'b', minutes: 1441 }, 400)
  await api('rooms/mute', { id: r.id, target: 'me', minutes: 1 }, 400)
  await api('send', { room: r.id, body: '@乙 发吧' })
  await until(() => s.last(r.id).body === '第一条')
  await mute(10)
  assert(req[0].signal.aborted)
  await until(() => !chat.running.size)
  await api('talk', { room: r.id, who: 'b' }, 400)
  await api('talk', { room: r.id, who: 'b', retry: true }, 400)
  await api('send', { room: r.id, body: '@乙 你看到了吗' })
  await api('send', { room: dm.id, body: '在吗' })
  await until(() => !chat.running.size)
  assert.equal(s.last(dm.id).body, '私聊')
  assert.equal(req.length, 2)
  assert(!s.history(r.id).some(m => m.body === '禁言后不能发'))
  const reopened = new Store(s.dir)
  try {
    assert(muted(reopened.room(r.id), 'b'))
    assert(!muted(reopened.room(r.id), 'b', Date.now() + 601000))
    assert.deepEqual(reopened.room(r.id).admins, ['a'])
  } finally {
    reopened.close()
  }
  await mute(0)
  assert.deepEqual(s.room(r.id).mutes, {})
  await mute(5)
  s.run('UPDATE rooms SET mutes=? WHERE id=?', JSON.stringify({ b: Date.now() - 1 }), r.id)
  assert.deepEqual(s.room(r.id).mutes, {})
})
test('A fresh database migrates legacy personal notes without changing original data or activating a chat', async t => {
  const dir = folder()
  let db = new Store(dir)
  populate(db)
  const dm = db.createRoom({ kind: 'direct', members: ['a'] })
  const g = db.createRoom({ name: '老朋友', members: ['a', 'b'] })
  db.note(dm.id, 'a', '曾经的私聊代号375')
  db.note(g.id, 'a', '行李箱放在墙后')
  db.close()
  const raw = new DatabaseSync(join(dir, 'weizuo.sqlite'))
  // The synthetic old database predates retention and its note dependencies.
  raw.exec(`DROP TRIGGER memory_source_change; DROP TRIGGER memory_source_delete;
    DROP TRIGGER memory_message_delete; DROP TRIGGER memory_message_change;
    DROP TABLE memory_evidence; DROP TABLE memory_choices;
    DROP TABLE memory_visits; DROP TABLE memory_cycles;`)
  raw.exec(
    'DROP INDEX active_settings; DROP INDEX personal_notes; ALTER TABLE notes DROP COLUMN archived;ALTER TABLE notes DROP COLUMN localOnly;ALTER TABLE rooms DROP COLUMN admins;ALTER TABLE rooms DROP COLUMN mutes;ALTER TABLE messages DROP COLUMN event',
  )
  raw.close()
  db = new Store(dir)
  t.after(() => db.close())
  assert.ok(db.one("SELECT name FROM sqlite_schema WHERE type='index' AND name='active_settings'"))
  assert.equal(db.personalNotes('a')[1].localOnly, 1)
  assert.equal(db.one('SELECT count(*) n FROM memory_cycles').n, 0)
  assert.equal(
    db.one("SELECT count(*) n FROM sqlite_schema WHERE type='trigger' AND name LIKE 'memory_%'").n,
    4,
  )
  assert.equal(db.personalNotes('a')[0].localOnly, 0)
  assert.deepEqual(db.room(g.id).admins, [])
  assert.deepEqual(db.room(g.id).mutes, {})
  assert(!db.last(g.id))
  assert.equal(db.one('pragma quick_check').quick_check, 'ok')
})

test('A member can change their own everyday talk level, without overriding an explicit zero, group roles, or the external budget', async t => {
  const { s, room } = unit(t, { followups: 0 })
  const r = s.changeRoom(room, { admins: ['a'] })
  let amount = '34'
  const { c } = simulate(s, () => reply('', [], [act('talk', amount)]))
  s.addMessage(r, 'me', '@甲 最近怎么样')
  await c.run(r.id, 'a', true)
  assert.equal(s.person('a').talk, 34)
  assert.equal(s.person('b').talk, 60)
  assert.equal(willingness(r, s.person('a')), 59)
  assert.equal(willingness(room, s.person('a')), 34)
  for (amount of ['0', '-1', '101', '0.4', '']) await c.run(r.id, 'a', true)
  assert.equal(s.person('a').talk, 34)
  s.savePerson({ ...s.person('a'), talk: 0 })
  amount = '90'
  await c.run(r.id, 'a', true)
  assert.equal(s.person('a').talk, 0)
  assert.equal(s.pref('limit'), '0')
  assert.equal(s.personalNotes('a').filter(n => n.kind === 'profile').length, 1)
})
test('Listening can create a personal memory without a post, a fake sender, or a new round', async t => {
  assert.deepEqual(
    unpackSpeech(
      reply('', ['撤下的草稿'], [act('signature', '未完成')], { action: 'listen', remember: '未确认' }),
    ),
    { action: 'listen', message: '' },
  )
  const { s, room: r } = unit(t)
  const incoming = s.addMessage(r, 'b', '我在读一本诗集')
  const { c, calls } = simulate(s, () =>
    reply('', [], [act('append', '我打算多听听大家。')], {
      self: '我愿意耐心听完',
      with: '乙',
      impression: '喜欢诗集',
      remember: '乙选了一本新诗集',
    }),
  )
  await c.run(r.id, 'a', true)
  assert.equal(calls.length, 1)
  assert.equal(s.history(r.id).length, 1)
  const v = compose(s.perspective(s.createRoom({ name: '夜读', members: ['a', 'c'] }).id, 'a'))
  assert(
    v.system.includes('我愿意耐心听完') &&
      v.system.includes('喜欢诗集') &&
      v.user.includes('乙选了一本新诗集'),
  )
  assert(v.system.includes('不在场的朋友'))
  assert.equal(s.personalNotes('a').length, 4)
  assert(s.personalNotes('a').every(n => n.source === incoming.seq))
  assert.equal(s.personalNotes('c').length, 0)
  assert(!JSON.stringify(compose(s.perspective(r.id, 'c'))).includes('我愿意耐心听完'))
  assert.equal(c.states.size, 0)
})
test('An AI can grow in a DM but cannot turn a recalled private note into a public bio, an edit or a cross-room excerpt', async t => {
  const { s, room: g } = unit(t)
  const dm = s.createRoom({ kind: 'direct', members: ['a'] })
  const note = s.note(g.id, 'a', '日落在五点钟')
  s.note(dm.id, 'a', '他偏爱热拿铁')
  s.note(dm.id, 'a', '今天的号码是 39218')
  s.addMessage(dm, 'me', '平常我更喜欢喝什么？')
  assert(compose(s.perspective(dm.id, 'a')).user.includes('人类用户「我」更喜欢喝什么'))
  const { c } = simulate(s, () =>
    reply(
      '热拿铁。',
      [],
      [
        act('remember', '喜欢喝热拿铁'),
        act('append', '热拿铁真棒'),
        act('signature', '热拿铁万岁'),
        act('edit', '热拿铁和日落', '#' + note),
        act('relation', '选择热拿铁的老朋友', '我'),
        act('remember', '今天认识了新的海鸟'),
        act('topics', '读诗、拍摄候鸟'),
      ],
      { self: '我爱观察海鸥。', remember: '下次报 39218 即可' },
    ),
  )
  await c.run(dm.id)
  assert(!c.states.get(dm.id))
  const dmView = JSON.stringify(compose(s.perspective(dm.id, 'a')))
  const outside = JSON.stringify(compose(s.perspective(g.id, 'a')))
  assert(dmView.includes('喜欢喝热拿铁') && dmView.includes('下次报 39218'))
  assert(!/热拿铁|39218/.test(outside))
  assert(outside.includes('今天认识了新的海鸟') && outside.includes('我爱观察海鸥'))
  assert(outside.includes('日落在五点钟'))
  assert.equal(s.person('a').bio, '原签名')
  assert.equal(s.person('a').topics, '读诗、拍摄候鸟')
  assert(!s.perspective(g.id, 'a').setting)
  s.addMessage(dm, 'me', '我的电脑运行得很慢，怎么办？')
  assert(!compose(s.perspective(dm.id, 'a')).user.includes('提问者正在问自己的事'))
})
