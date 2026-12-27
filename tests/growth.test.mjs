import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve, join } from 'node:path'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { Store } from '../server/store.mjs'
import { Chat, compose, unpackSpeech } from '../server/chat.mjs'
import { Models } from '../server/providers.mjs'
import { clientEnv } from '../server/codex.mjs'
import { start } from '../server/main.mjs'
function folder() {
  const base = resolve('test-artifacts/growth')
  mkdirSync(base, { recursive: true })
  return mkdtempSync(join(base, 'run-'))
}
function fixture(s) {
  const g = s.savePerson({
    name: 'GPT',
    id: 'gpt',
    provider: 'codex',
    model: 'gpt-6.3-astra',
    avatar: 'ai-gpt',
    talk: 75,
    prompt: '可以表达你的好奇心',
    bio: '',
    topics: '',
  })
  const m = s.savePerson({
    ...g,
    id: 'gem',
    name: 'Gemini',
    model: 'gemini-4-neon-medium',
    provider: 'agy',
    avatar: 'ai-gemini',
    prompt: '',
  })
  const room = s.createRoom({ followups: 0, members: [g.id, m.id], name: '我们仨' })
  return { g, m, room }
}
const envelope = {
  message: '想把这件事放在清单里。',
  self: '我喜欢有延续性的对话。',
  with: 'GPT',
  impression: '他喜欢留下开放的问题。',
  remember: '下回要聊下半段。',
}
const publish = (s, r, id, data) => {
  const m = s.addMessage(r, id, data.message)
  s.grow(r, m, data)
  return m
}
test('Gemini identical duplicated reply frames collapse to one chat message; damaged frames cannot spill notes', () => {
  const one = JSON.stringify(envelope)
  const two = JSON.stringify(Object.fromEntries(Object.entries(envelope).reverse()))
  assert.deepEqual(unpackSpeech(one + '\r\n' + two + '\n'), envelope)
  assert.deepEqual(unpackSpeech('<think>discard</think>\n' + one), envelope)
  assert.throws(() => unpackSpeech(one + '\n' + JSON.stringify({ ...envelope, message: '不一致' })))
  assert.throws(() => unpackSpeech('{"message":"你好","self":"PRIVATE'))
  assert.throws(() => unpackSpeech(JSON.stringify({ message: one })))
  assert.deepEqual(unpackSpeech('我想回一句。'), { message: '我想回一句。' })
})
test('AI starting points, changing views and historical models survive restarting, deletion restores earlier views', t => {
  const path = folder()
  const db = new Store(path, false)
  const { room: r, g, m } = fixture(db)
  db.addMessage(r, g.id, '留个问题吗？')
  const one = publish(db, r, m.id, envelope)
  const newer = publish(db, r, m.id, {
    ...envelope,
    message: '我改变看法了。',
    impression: '现在更欣赏直接的反问。',
    self: '我选择简洁。',
  })
  db.savePerson({ ...g, name: 'GPT同学', model: 'gpt-6.2-sol' })
  db.close()
  const s = new Store(path, false)
  t.after(() => s.close())
  const view = s.perspective(r.id, m.id)
  assert.equal(view.self, '我选择简洁。')
  assert.equal(view.impressions.length, 1)
  assert.equal(view.impressions[0].body, '现在更欣赏直接的反问。')
  assert.equal(view.impressions[0].person, 'GPT同学')
  assert.equal(s.person(g.id).prompt, g.prompt)
  assert(!JSON.stringify(compose(view)).includes(envelope.impression))
  assert(compose(view).user.includes(envelope.remember))
  assert.equal(s.history(r.id)[0].model, 'gpt-6.3-astra')
  assert.equal(s.person(g.id).model, 'gpt-6.2-sol')
  s.removeMessage(r.id, newer.seq)
  assert.equal(s.perspective(r.id, m.id).self, envelope.self)
  s.removeMessage(r.id, one.seq)
  assert.equal(s.perspective(r.id, m.id).impressions.length, 0)
})
test('Personal growth follows its owner to another group, excluding other members’ records and private-only notes', async t => {
  const s = new Store(folder(), false)
  t.after(() => s.close())
  const { room: r, g, m } = fixture(s)
  const dm = s.createRoom({ kind: 'direct', members: [m.id] })
  const elsewhere = s.createRoom({ followups: 0, members: [g.id, m.id], name: '隔壁' })
  s.addMessage(dm, 'me', '这件事我要听听你的看法')
  publish(s, dm, m.id, {
    message: '好',
    self: '私聊里的自我786',
    with: s.person('me').name,
    impression: '私聊印象421',
    remember: '私聊记忆766',
  })
  s.addMessage(r, g.id, '你会接着聊吗')
  const seen = []
  const chat = new Chat(
    s,
    {
      reply: async (p, sys, body) => {
        seen.push(sys + body)
        return p.id === m.id ? JSON.stringify(envelope) : '我的看法有点不同'
      },
    },
    () => {},
    false,
  )
  await chat.run(r.id, m.id, true)
  assert.equal(s.last(r.id).body, envelope.message)
  assert(!JSON.stringify(s.history(r.id)).includes(envelope.self))
  await chat.run(r.id, g.id, true)
  assert(!seen.at(-1).includes(envelope.impression))
  assert(!seen.at(-1).includes(envelope.self))
  assert(!seen.at(-1).includes(envelope.remember))
  await chat.run(r.id, m.id, true)
  assert(seen.at(-1).includes(envelope.impression))
  assert(seen.at(-1).includes(envelope.self))
  await chat.run(elsewhere.id, m.id, true)
  assert(seen.at(-1).includes(envelope.self))
  assert(seen.at(-1).includes(envelope.impression))
  assert(seen.at(-1).includes(envelope.remember))
  assert(!seen.some(x => /私聊里的自我786|私聊印象421|私聊记忆766/.test(x)))
  assert(s.personalNotes(m.id).find(n => n.body === '私聊印象421').localOnly)
  assert(compose(s.perspective(dm.id, m.id)).user.includes('私聊记忆766'))
})
test('Silence, invalid targets, instructions not to remember and changes of membership limit the writes', async t => {
  const s = new Store(folder(), false)
  t.after(() => s.close())
  const { room: r, m, g } = fixture(s)
  publish(s, r, m.id, { ...envelope, with: '不存在的成员' })
  publish(s, r, m.id, envelope)
  assert.equal(s.perspective(r.id, m.id).impressions.length, 0)
  s.addMessage(r, g.id, '现在我在了')
  publish(s, r, m.id, envelope)
  assert.equal(s.perspective(r.id, m.id).impressions.length, 1)
  const single = s.changeRoom(r, { members: [g.id] })
  const again = s.changeRoom(single, { members: r.members })
  assert.equal(s.notes(r.id, m.id).length, 3)
  publish(s, again, m.id, envelope)
  assert.equal(s.perspective(r.id, m.id).impressions.length, 1)
  let out = { ...envelope, message: '', self: '不应保存' }
  const c = new Chat(s, { reply: async () => JSON.stringify(out) }, () => {}, false)
  const prev = s.last(r.id)
  await c.run(r.id, g.id, true)
  assert.equal(s.last(r.id).seq, prev.seq)
  assert.equal(s.notes(r.id, g.id).length, 0)
  s.addMessage(again, 'me', '这件事不用记')
  out.message = '嗯'
  await c.run(r.id, g.id, true)
  assert.equal(s.notes(r.id, g.id).length, 0)
})
test('Subscriptions do not inherit API keys, custom endpoints, app debug settings or fall back when the quota is blocked', async t => {
  const env = clientEnv()
  assert.equal(Object.keys(env).filter(k => /api_key|openai|gemini|token|base_url|codex/i.test(k)).length, 0)
  const s = new Store(folder(), false)
  t.after(() => s.close())
  const { room: r, m, g } = fixture(s)
  const models = new Models(s)
  t.after(() => models.close())
  models.quota = async () => ({ blocked: true, windows: [] })
  models.endpoint = async () => assert.fail('unexpected API')
  models.antigravity = () => assert.fail('blocked quota')
  for (const p of [g, m])
    await assert.rejects(() => models.reply(p, 's', 'u', AbortSignal.timeout(1000), r.id), /额度/)
  assert.deepEqual(s.counts(), [])
})
test('Prior database schema migrates without changing old notes, conversations or inventing old models', t => {
  const dir = folder()
  const old = new DatabaseSync(join(dir, 'weizuo.sqlite'))
  old.exec(`CREATE TABLE notes(id INTEGER PRIMARY KEY AUTOINCREMENT,room TEXT,owner TEXT,body TEXT,source INTEGER,created INTEGER);
  CREATE TABLE messages(seq INTEGER PRIMARY KEY AUTOINCREMENT,room TEXT,sender TEXT,body TEXT,pic TEXT,quote INTEGER,created INTEGER,star INTEGER DEFAULT 0);
  INSERT INTO messages(room,sender,body,pic,created) VALUES('old','me','原消息','',1);
  INSERT INTO notes(room,owner,body,source,created) VALUES('old','gpt','原记忆',1,1);`)
  old.close()
  const s = new Store(dir, false)
  t.after(() => s.close())
  assert.equal(s.history('old')[0].body, '原消息')
  assert.equal(s.history('old')[0].model, null)
  assert.equal(s.notes('old', 'gpt')[0].kind, 'memory')
})
test('The local viewer sees growth for the selected people across rooms, including private notes that other AI cannot read', async t => {
  const app = await start({ withSamples: true, dir: folder(), port: 0 })
  t.after(() => app.close())
  const s = app.store
  const { room, m, g } = fixture(s)
  const stranger = s.createRoom({ members: [m.id], kind: 'direct' })
  s.addMessage(room, g.id, '聊聊吧')
  publish(s, room, m.id, envelope)
  publish(s, stranger, m.id, { ...envelope, remember: '隔壁私聊' })
  const read = async id =>
    (await fetch(app.url + '/api/growth?room=' + id, { headers: { 'x-weizuo': '1' } })).json()
  const list = await read(room.id)
  assert.equal(list.length, 5)
  assert(list.some(n => n.room === stranger.id && n.localOnly && n.body === '隔壁私聊'))
  assert(!JSON.stringify(compose(s.perspective(room.id, m.id))).includes('隔壁私聊'))
  assert(!JSON.stringify(compose(s.perspective(room.id, g.id))).includes('隔壁私聊'))
  assert.equal(compose(s.perspective('out', 'su')).system.includes('出版社编辑'), false)
  assert.match(compose(s.perspective(room.id, g.id)).system, /独立参与聊天的 AI/)
})
