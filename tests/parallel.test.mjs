import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setImmediate as flush } from 'node:timers/promises'
import { Chat, compose } from '../server/chat.mjs'
import { Store, Notice } from '../server/store.mjs'
import { Models } from '../server/providers.mjs'
import { retire } from '../tools/remove-examples.mjs'
import { start } from '../server/main.mjs'
import { filesFor } from '../server/vision.mjs'
const folder = () => {
  const root = resolve('test-artifacts/parallel')
  mkdirSync(root, { recursive: true })
  return mkdtempSync(join(root, 'run-'))
}
const people = [
  ['gpt', 'GPT', 'codex', 'gpt-6.3-astra', 72],
  ['gemini', 'Gemini', 'agy', 'gemini-4-neon-high', 85],
  ['deepseek', 'DeepSeek', 'deepseek', 'deepseek-flash', 58],
]
function group(s) {
  for (const [id, name, provider, model, talk] of people)
    s.savePerson({ id, name, provider, model, talk, avatar: '0', topics: '', prompt: '', bio: '' })
  return s.createRoom({ followups: 0, name: '测试群聊', members: people.map(([id]) => id) })
}
function setup(t) {
  const s = new Store(folder())
  t.after(() => s.close())
  return { s, r: group(s) }
}
const picture = () => '/files/' + randomUUID() + '.jpg'
const post = (s, r, pic = picture(), share = true, body = '', quote = null) =>
  s.addMessage(r, 'me', body, pic, quote, Date.now(), false, share)
test('Plain chat immediately starts all three members and commits by completion, silence counts once, failure can retry the original photo', async t => {
  const { s, r } = setup(t)
  const photo = post(s, r)
  const pending = new Map()
  const chat = new Chat(
    s,
    {
      reply: (p, system, user, signal, room, images) =>
        new Promise((resolve, reject) => {
          pending.set(p.id, { resolve, reject, user, images })
        }),
    },
    () => {},
  )
  const send = chat.run(r.id)
  assert.deepEqual([...pending.keys()], r.members)
  assert.equal(chat.states.get(r.id).active, true)
  assert.ok(!('typing' in chat.states.get(r.id)))
  for (const { user, images } of pending.values()) {
    assert(!user.includes(photo.pic))
    assert.deepEqual(images, [photo.pic])
  }
  assert.equal(s.history(r.id)[0].readCount, 0)
  pending.get('deepseek').resolve('我先看到红色。')
  await flush()
  assert.equal(s.last(r.id).sender, 'deepseek')
  assert.equal(s.history(r.id)[0].readCount, 1)
  assert(chat.running.has(r.id))
  pending.get('gemini').resolve('{"message":"","self":"不应写入"}')
  pending.get('gpt').reject(new Notice('服务不可用'))
  await send
  assert.equal(s.history(r.id)[0].readCount, 2)
  assert.equal(s.history(r.id).length, 2)
  assert.equal(s.notes(r.id, 'gemini').length, 0)
  assert.deepEqual(chat.states.get(r.id).errors, [{ who: 'gpt', error: '服务不可用', anchor: photo.seq }])
  pending.clear()
  const retry = chat.run(r.id, 'gpt', true, 0, true)
  assert.deepEqual([...pending.keys()], ['gpt'])
  assert(!pending.get('gpt').user.includes('我先看到红色'))
  assert.deepEqual(pending.get('gpt').images, [photo.pic])
  pending
    .get('gpt')
    .resolve(JSON.stringify({ message: '我注意到蓝色。', with: 'DeepSeek', impression: '不应看到同轮消息' }))
  await flush()
  assert.match(pending.get('gpt').user, /发送前提醒/)
  assert.match(pending.get('gpt').user, /我先看到红色/)
  pending.get('gpt').resolve('我注意到蓝色。')
  await retry
  assert.equal(s.notes(r.id, 'gpt').length, 0)
  assert.equal(s.history(r.id)[0].readCount, 3)
  assert.equal(s.history(r.id)[1].readCount, 1)
  s.read(r.id)
  assert.equal(s.history(r.id)[1].readCount, 2)
  assert(!chat.states.has(r.id))
  s.addMessage(r, 'me', '@deePSEEK 下一题')
  const another = chat.run(r.id)
  assert(pending.get('gemini').user.includes('群内公开消息'))
  assert(pending.get('gpt').user.includes('群内公开消息'))
  assert(!pending.get('deepseek').user.includes('群内公开消息'))
  pending.get('gemini').resolve('[沉默]')
  pending.get('gpt').resolve('[沉默]')
  pending.get('deepseek').resolve('[沉默]')
  await another
  assert.deepEqual(
    s.history(r.id).map(m => m.readCount),
    [3, 3, 3, 3],
  )
  s.removeMessage(r.id, photo.seq)
  assert.equal(s.all('SELECT * FROM receipts WHERE seq=?', photo.seq).length, 0)
})
test('Unmentioned DeepSeek gets every natural group message. Explicit mentions override a lower cap and 0 activity', async t => {
  const { s, r } = setup(t)
  const starts = []
  const c = new Chat(
    s,
    {
      reply: async p => {
        starts.push(p.id)
        return '{"message":""}'
      },
    },
    () => {},
  )
  for (let i = 0; i < 5; i++) {
    s.addMessage(r, 'me', '今天聊什么' + i)
    await c.run(r.id)
    assert.deepEqual(starts.splice(0), r.members)
  }
  for (const m of s.history(r.id)) assert.equal(m.readCount, 3)
  s.savePerson({ ...s.person('deepseek'), talk: 0 })
  s.addMessage(r, 'me', '一般消息')
  await c.run(r.id)
  assert.deepEqual(starts.splice(0), ['gpt', 'gemini'])
  s.changeRoom(r, { turns: 1 })
  s.addMessage(r, 'me', '@deepseek ＠Gpt')
  await c.run(r.id)
  assert.deepEqual(new Set(starts.splice(0)), new Set(['deepseek', 'gpt']))
  s.addMessage(r, 'me', '下一条')
  await c.run(r.id)
  assert.equal(starts.length, 1)
})
test('Stop and supersession cancel the complete parallel batch. Late callbacks create neither receipts nor messages', async t => {
  const { s, r } = setup(t)
  const pending = []
  const c = new Chat(
    s,
    { reply: (p, sys, user, signal) => new Promise(done => pending.push({ signal, done })) },
    () => {},
  )
  s.addMessage(r, 'me', '测试一')
  const first = c.run(r.id)
  s.addMessage(r, 'me', '测试二')
  const second = c.run(r.id)
  assert.equal(pending.length, 6)
  assert(pending.slice(0, 3).every(v => v.signal.aborted))
  c.stop(r.id)
  assert(pending.every(v => v.signal.aborted))
  for (const p of pending) p.done('丢弃')
  await Promise.all([first, second])
  assert.deepEqual(
    s.history(r.id).map(m => m.readCount),
    [0, 0],
  )
  assert(!c.states.size)
})
test('New, follow-up and quoted photos stay inside the same room and membership, and old photos never auto-upload', t => {
  const { s, r } = setup(t)
  const dm = s.createRoom({ kind: 'direct', members: ['deepseek'] })
  const secret = post(s, dm)
  const legacy = post(s, r, picture(), false)
  const visible = (id = 'deepseek') => s.perspective(r.id, id)
  assert.deepEqual(visible().images, [])
  assert(!compose(visible()).user.includes(secret.pic))
  s.addMessage(r, 'me', '看看这张图', '', legacy.seq)
  assert.deepEqual(visible().images, [])
  const shot = post(s, r)
  assert.deepEqual(visible().images, [shot.pic])
  s.addMessage(r, 'gemini', '这张真有意思')
  s.addMessage(r, 'me', '图上写了什么？')
  assert.deepEqual(visible().images, [shot.pic])
  s.addMessage(r, 'me', '明天见')
  assert.deepEqual(visible().images, [])
  const a = s.changeRoom(r, { members: r.members.slice(0, 2) })
  const b = s.changeRoom(a, { members: r.members })
  const shot2 = post(s, b, picture(), true, '比较两张图片', shot.seq)
  assert.deepEqual(visible().images, [shot2.pic])
  assert.deepEqual(visible('gpt').images, [shot2.pic, shot.pic])
  assert(!compose(visible('gpt')).user.includes('/files/'))
  assert.deepEqual(s.perspective(dm.id, 'deepseek').images, [secret.pic])
  assert.throws(() => filesFor(s.dir, ['/files/../weizuo.sqlite']))
})
test('Real request builders send typed JPEG bytes to DeepSeek Flash, OpenAI, Gemini and Claude. Text models get local captions only, no external traffic', async t => {
  const { s, r } = setup(t)
  const models = new Models(s),
    sent = new Map()
  const orig = globalThis.fetch
  t.after(() => {
    globalThis.fetch = orig
    models.close()
  })
  const file = picture(),
    bytes = Buffer.from('ffd8ff123456ffd9', 'hex')
  writeFileSync(join(s.dir, file), bytes)
  models.endpoint = async provider => ({ url: 'https://mock.invalid/' + provider, headers: {} })
  globalThis.fetch = async (url, options) => {
    const payload = JSON.parse(options.body)
    assert.ok(url.startsWith('https://mock.invalid/'))
    sent.set(payload.model, payload)
    return Response.json(
      url.endsWith('/messages')
        ? { content: [{ type: 'text', text: 'ok' }] }
        : { choices: [{ message: { content: 'ok' } }] },
    )
  }
  models.local9.vision = 'fixture'
  models.local9.available = true
  models.local9.generate = async (items, signal, describe) => {
    assert.equal(describe, true)
    assert(!JSON.stringify(items).includes('群内消息'))
    return '右下角的小船'
  }
  for (const [provider, model] of [
    ['deepseek', 'deepseek-flash'],
    ['deepseek', 'deepseek-chat'],
    ['anthropic', 'claude'],
    ['openai', 'gpt'],
    ['gemini', 'gemini'],
    ['custom', 'text'],
  ]) {
    const answer = await models.reply(
      { ...s.person('deepseek'), provider, model },
      '群内消息',
      '什么颜色',
      AbortSignal.timeout(2000),
      r.id,
      [file],
    )
    assert.equal(answer, 'ok')
    const contents = sent.get(model).messages.at(-1).content
    if (['text', 'deepseek-chat'].includes(model)) {
      assert.match(contents, /右下角的小船/)
      assert(!contents.includes(bytes.toString('base64')))
    } else if (provider === 'anthropic') {
      assert.deepEqual(contents[0].source, {
        type: 'base64',
        media_type: 'image/jpeg',
        data: bytes.toString('base64'),
      })
    } else {
      assert.equal(contents[0].text, '什么颜色')
      assert.equal(contents[1].image_url.url, 'data:image/jpeg;base64,' + bytes.toString('base64'))
    }
    assert(!JSON.stringify(contents).includes(file))
  }
})

test('The daily limit holds when several external members are billed at once. No other service is used', async t => {
  const { s, r } = setup(t)
  for (const id of r.members) s.savePerson({ ...s.person(id), provider: 'deepseek', model: 'deepseek-flash' })
  const models = new Models(s)
  s.set('limit', '2')
  const old = globalThis.fetch
  t.after(() => {
    globalThis.fetch = old
    models.close()
  })
  let calls = 0
  models.endpoint = async () => ({ url: 'https://mock.invalid', headers: {} })
  globalThis.fetch = async () => {
    calls++
    return Response.json({ choices: [{ message: { content: '已读' } }] })
  }
  const c = new Chat(s, models, () => {})
  s.addMessage(r, 'me', '限额检查')
  await c.run(r.id)
  assert.equal(calls, 2)
  assert.equal(s.history(r.id)[0].readCount, 2)
  assert.equal(c.states.get(r.id).errors.length, 1)
  assert.match(c.states.get(r.id).errors[0].error, /上限/)
})
test('Upgrading the old default once preserves custom caps on restart, legacy messages, image opt-out and request budget', t => {
  const dir = folder(),
    v2 = new Store(dir)
  const r = group(v2)
  v2.changeRoom(r, { turns: 2 })
  const chosen = v2.createRoom({ name: '限一名', members: r.members })
  v2.changeRoom(chosen, { turns: 1 })
  post(v2, r, picture(), false)
  v2.set('limit', '50')
  v2.run("DELETE FROM prefs WHERE key IN ('untrackedThrough','parallel-v1')")
  v2.close()
  const s = new Store(dir)
  assert.equal(s.room(r.id).turns, 0)
  assert.equal(s.room(chosen.id).turns, 1)
  assert.equal(s.pref('limit'), '50')
  assert.deepEqual(s.perspective(r.id, 'gpt').images, [])
  assert.equal(s.history(r.id)[0].readCount, null)
  s.changeRoom(r, { turns: 2 })
  s.addMessage(r, 'me', '新消息')
  s.processed(r, 'deepseek', s.perspective(r.id, 'deepseek').turns)
  s.close()
  const re = new Store(dir)
  t.after(() => re.close())
  assert.equal(re.room(r.id).turns, 2)
  assert.deepEqual(
    re.history(r.id).map(m => m.readCount),
    [null, 1],
  )
})
test('New installs have no fixtures. Retiring old examples preserves new rooms, modified examples, references and personal notes', t => {
  const fresh = new Store(folder())
  assert.equal(fresh.people().length, 1)
  assert.equal(fresh.list().length, 0)
  fresh.close()
  const s = new Store(folder(), true)
  t.after(() => s.close())
  const initial = retire(s.db)
  assert.equal(initial.rooms.length, 7)
  assert.equal(initial.people.length, 7)
  const own = group(s)
  s.addMessage(own, 'me', '原创消息')
  s.note(own.id, 'gemini', '私人记录')
  s.addMessage(s.room('dm_xia'), 'me', '后来自己写的内容')
  s.run('UPDATE messages SET star=1 WHERE room=?', 'sound')
  s.savePerson({ ...s.person('an'), bio: '自定义的签名' })
  const results = s.tx(() => retire(s.db, true))
  assert.deepEqual(results.modified.sort(), ['dm_xia', 'sound'])
  assert.equal(s.list().length, 3)
  assert.equal(s.last(own.id).body, '原创消息')
  assert.equal(s.notes(own.id, 'gemini')[0].body, '私人记录')
  assert.equal(s.last('dm_xia').body, '后来自己写的内容')
  assert.equal(s.person('an').bio, '自定义的签名')
  assert.equal(retire(s.db).rooms.length, 0)
  assert.deepEqual(s.all('PRAGMA foreign_key_check'), [])
})
test('HTTP upload requires explicit sharing, rejects cross-room reuse and delivers correctly to all eligible members', async t => {
  const server = await start({ dir: folder(), port: 0 })
  t.after(() => server.close())
  const s = server.store,
    r = group(s)
  const dm = s.createRoom({ kind: 'direct', members: ['deepseek'] })
  const submit = async (path, data) =>
    fetch(server.url + '/api/' + path, {
      method: 'POST',
      headers: { 'x-weizuo': '1', 'content-type': 'application/json' },
      body: JSON.stringify(data),
    })
  const seen = []
  server.models.reply = async (p, sys, user, signal, room, images) => {
    seen.push(images)
    return '{"message":""}'
  }
  const { file } = await (
    await submit('upload', { data: Buffer.from('ffd8ff0312ffd9', 'hex').toString('base64') })
  ).json()
  const info = { room: r.id, pic: file, body: '' }
  assert.equal((await submit('send', info)).status, 200)
  assert.deepEqual(seen.splice(0), [[], [], []])
  assert.equal((await submit('send', { ...info, sharePic: true, room: dm.id })).status, 400)
  assert.equal(seen.length, 0)
  assert.equal((await submit('send', { ...info, sharePic: true })).status, 200)
  assert.deepEqual(seen.splice(0), [[file], [file], [file]])
  assert.equal(s.history(r.id).at(-1).readCount, 3)
})

test('A fast second message retains the pending image. A later unrelated topic with an image placeholder does not count as reading that image', async t => {
  const { s, r } = setup(t)
  const file = post(s, r)
  s.addMessage(r, 'me', '两边一样吗？')
  assert.deepEqual(s.perspective(r.id, 'gpt').images, [file.pic])
  s.addMessage(r, 'me', '我换个话题')
  const c = new Chat(s, { reply: async () => '[沉默]' }, () => {})
  await c.run(r.id)
  assert.deepEqual(
    s.history(r.id).map(m => m.readCount),
    [0, 3, 3],
  )
  s.addMessage(r, 'me', '刚才那个呢', '', file.seq)
  await c.run(r.id)
  assert.equal(s.history(r.id)[0].readCount, 3)
})
test('Completion order is independent from the roster and subsequent free waves see actual prior replies', async t => {
  const { s, r } = setup(t)
  s.addMessage(r, 'me', '大家接着聊')
  const pending = []
  const c = new Chat(
    s,
    { reply: (p, sys, user) => new Promise(done => pending.push({ p, user, done })) },
    () => {},
  )
  const all = c.run(r.id, null, true, 6)
  assert.equal(pending.length, 3)
  pending[1].done('把银河当作邮路，第一站在月球')
  await flush()
  assert.equal(s.last(r.id).sender, 'gemini')
  pending[2].done('送一封信给五年后的自己')
  pending[0].done('给我一张来自木星的明信片')
  await flush()
  assert.equal(pending.length, 5)
  for (const x of pending.slice(3)) {
    assert.match(x.user, /发送前提醒/)
    assert(x.user.includes('第一站在月球'))
    const original = x.p.id === 'gpt' ? '给我一张来自木星的明信片' : '送一封信给五年后的自己'
    assert(x.user.includes(original))
    x.done(original)
  }
  await flush()
  assert.equal(pending.length, 6)
  assert(pending.at(-1).user.includes('来自木星'))
  assert(pending.at(-1).user.includes('送一封信'))
  pending.at(-1).done('这就是可以收藏的时间')
  await all
  assert.equal(s.history(r.id).length, 5)
  assert(!c.states.size)
})
