import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { loadImage } from '@napi-rs/canvas'
import { fixture } from './harness-fixture.mjs'
import { Chat } from '../server/chat.mjs'
import { Store, Notice } from '../server/store.mjs'
import { makePicture, storePicture } from '../server/pictures.mjs'
import { Hub } from '../server/harness/hub.mjs'
import { eventContext } from '../server/harness/context.mjs'
import { savePolicy, policy, today, requireReservation } from '../server/harness/policy.mjs'
import { filesFor } from '../server/vision.mjs'
import { records } from '../server/records.mjs'
import { reportUsage } from '../server/usage.mjs'
import { idleUsage } from '../server/autonomy.mjs'
const setup = (t, provider = 'deepseek', model = 'deepseek-flash', count = 2) => {
  const f = fixture(provider, model, count)
  t.after(f.cleanup)
  const [a, b] = f.r.members
  const set = (id, patch) => savePolicy(f.s, id, { ...policy(f.s, id), ...patch })
  return { ...f, a, b, set, files: () => readdirSync(join(f.dir, 'files')).sort() }
}
const drawing =
  '<svg viewBox="0 0 500 300"><title>草图</title><rect width="500" height="300" fill="#dbebfe"/><g transform="translate(10 0)"><circle cx="160" cy="80" r="44" fill="#ef92b4"/><path d="M 90 160 L 210 120" stroke="#356173"/><text x="80" y="200">星期二</text></g></svg>'
const plot = '检测值\n早晨 1.25\n中午 -2.75\n傍晚 0'
const ask = (c, source = 'meme1', content = '', extra = {}) =>
  c.invoke('send_image', { source, content, ...extra })
const say = (source = 'meme11', value = '加班中', message = '', action = 'reply') =>
  JSON.stringify({
    action,
    message,
    changes: [{ op: 'image', target: source, value }],
    more: [],
  })
test('JPEG outputs decode, include searchable labels and never load external resources', async () => {
  for (const [source, content, label] of [
    ['meme1', '集合', '震惊橘猫'],
    ['meme16', '', '坏笑紫魔王'],
    ['bot16', '嗨', '天使小恶魔'],
    ['bar', plot, '中午 -2.75'],
    ['line', '零点\nA 0\nB 0', '折线图'],
    ['svg', drawing, '星期二'],
  ]) {
    const pic = await makePicture({ source, content })
    assert.ok(pic.alt.includes(label))
    assert.equal(pic.bytes[0], 255)
    assert.equal(pic.bytes[1], 216)
    const im = await loadImage(pic.bytes)
    assert.ok(im.width <= 1200 && im.width >= 500 && im.height >= 300)
  }
})
test('no arbitrary files, links, active documents, huge shapes or nonnumeric chart input', async () => {
  for (const [source, content] of [
    ['file:///d:/private/file.jpg', ''],
    ['https://example.org/a', ''],
    ['../meme1', ''],
    ['bot17', ''],
    ['meme2', '长'.repeat(29)],
    ['bar', '标题\n孤立数据 1'],
    ['line', '标题\n甲 NaN\n乙 1'],
    ['bar', '标题\n极大 1e400\n小 1'],
    ...[
      '<!DOCTYPE svg><svg/>',
      '<svg><script>forbidden</script></svg>',
      '<svg><image href="file:///private.jpg"/></svg>',
      '<svg><foreignObject/></svg>',
      '<svg><g onclick="bad"/></svg>',
      '<svg><text fill="url(https://example.org)">x</text></svg>',
      '<svg viewBox="0 0 NaN 20"/>',
      '<svg><path d="M 10 10 L 999999 900"/></svg>',
      '<svg><text>unclosed',
      '<svg>' + '<rect width="10" height="10"/>'.repeat(201) + '</svg>',
      '<svg viewBox="0 0 30 500"><circle r="10"/></svg>',
      '<svg><g transform="scale(900000)"/></svg>',
    ].map(x => ['svg', x]),
    ['svg', '<svg><title>空白实验</title></svg>'],
    ['line', '指数过小\n甲 1e-9999\n乙 4'],
  ])
    await assert.rejects(() => makePicture({ source, content }), Notice)
})
test('native posts are real messages, visible to the next peer, quotable, searchable, auditable, and persist after reopening', async t => {
  const { s, r, a, b, session, files, dir } = setup(t)
  const m = s.addMessage(r, 'me', '请发图')
  const published = []
  const c = session(a, r, { publish: x => published.push(x.seq) })
  const res = await ask(c, 'meme6', '只是路过', { text: '给你看', quote: m.seq })
  assert.equal(res.ok, true)
  const stored = s.message(r.id, res.seq)
  assert.deepEqual(published, [stored.seq])
  assert.equal(stored.sharePic, 1)
  assert.equal(stored.quote, m.seq)
  assert.match(stored.picAlt, /喝茶吃瓜蛙 只是路过/)
  assert.doesNotMatch(JSON.stringify(res), /\/files\/|base64/)
  assert.equal(s.one("select status from agent_calls where tool='send_image'").status, 'ok')
  assert.equal((await ask(c, 'meme6', '只是路过')).ok, false)
  assert.equal((await ask(c, 'meme7', '不会显示', { quote: 99999 })).ok, false)
  assert.equal(files().length, 1)
  const view = s.perspective(r.id, b)
  assert.deepEqual(view.images, [stored.pic])
  assert.ok(filesFor(dir, view.images)[0].data.length > 1000)
  const other = session(b)
  const sent = await ask(other, '#' + stored.seq, '', { quote: stored.seq })
  assert.equal(sent.ok, true)
  assert.equal(s.message(r.id, sent.seq).pic, stored.pic)
  assert.equal(files().length, 1)
  assert.equal(records(s, r, { kind: 'images', q: '喝茶 路过' }).total, 2)
  assert.equal(records(s, r, { kind: 'images', q: '路过', sender: b }).total, 1)
  const read = (await other.invoke('read_group_history', {})).items.find(i => i.seq === stored.seq)
  assert.equal(read.image, '#' + stored.seq)
  assert.ok(!JSON.stringify(read).includes(stored.pic))
  const reopened = new Store(dir)
  try {
    assert.equal(reopened.message(r.id, res.seq).pic, stored.pic)
  } finally {
    reopened.close()
  }
})
test('same-room forwards require visibility, consent and continuous membership of all recipients', async t => {
  const { s, r, a, b, session, files } = setup(t)
  const dm = s.createRoom({ kind: 'direct', members: [a] })
  const secret = await ask(session(a, dm), 'bot12', '仅两人可见')
  const localOnly = s.addMessage(r, 'me', '旧图', '/files/00000000-0000-0000-0000-000000000000.jpg')
  const x = session(a)
  assert.equal((await ask(x, '#' + secret.seq)).ok, false)
  assert.equal((await ask(x, '#' + localOnly.seq)).ok, false)
  const shared = await ask(session(b))
  assert.equal((await ask(x, '#' + shared.seq)).ok, false)
  assert.equal((await ask(session(a, dm), '#' + shared.seq)).ok, false)
  assert.equal((await x.invoke('send_private_message', { member: b, source: '#' + shared.seq })).ok, false)
  assert.equal((await ask(session(a), '#' + shared.seq, '替换原图')).ok, false)
  const history = await session(a).invoke('read_group_history', {})
  assert.ok(!JSON.stringify(history).includes('仅两人可见'))
  assert.ok(!history.items.find(m => m.seq === localOnly.seq).image)
  s.changeRoom(s.room(r.id), { members: [a] })
  const room = s.changeRoom(s.room(r.id), { members: [a, b] })
  for (const id of [a, b]) assert.equal((await ask(session(id, room), '#' + shared.seq)).ok, false)
  assert.equal(files().length, 2)
})
test('permission revocation, disabled speech, restricted runs, mute and failed commits leave no picture or post', async t => {
  const { s, r, a, b, session, set, files } = setup(t)
  const c = session()
  set(a, { disabled: ['send_image'] })
  assert.equal((await ask(c)).ok, false)
  const revoked = session()
  set(a, { disabled: [] })
  assert.equal((await ask(revoked)).ok, false)
  assert.equal((await revoked.invoke('send_private_message', { member: b, source: 'meme1' })).ok, false)
  set(a, { disabled: ['send_message'] })
  assert.ok(!session().tools.some(t => t.name === 'send_image'))
  assert.equal((await session().invoke('send_private_message', { member: b, source: 'bot1' })).ok, false)
  set(a, { disabled: ['mention_member'] })
  assert.equal((await ask(session(), 'meme2', '', { text: '@' + s.person(b).name })).ok, false)
  set(a, { disabled: [] })
  assert.equal(
    (
      await session(a, r, { only: ['send_private_message'] }).invoke('send_private_message', {
        member: b,
        source: 'meme1',
      })
    ).ok,
    false,
  )
  const prepared = await makePicture({ source: 'bot1' })
  assert.throws(
    () =>
      storePicture(s, prepared, () => {
        throw new Error('simulated rollback')
      }),
    /rollback/,
  )
  const beforeMute = session()
  s.run('UPDATE rooms SET mutes=? WHERE id=?', JSON.stringify({ [a]: Date.now() + 30000 }), r.id)
  assert.equal((await ask(beforeMute)).ok, false)
  assert.equal(files().length, 0)
  assert.equal(s.last(r.id), undefined)
})
test('private pictures reach only their thread and never reuse ambient chat images or disk paths', async t => {
  const { s, r, a, b, session } = setup(t)
  const c = session()
  const shared = await ask(c, 'meme10', '群里用这个')
  const reply = await c.invoke('send_private_message', { member: b, source: 'meme1', content: '只给同伴看' })
  const me = await c.invoke('send_private_message', { member: 'me', source: 'bot1', content: '只给用户看' })
  assert.ok(reply.delivered && me.delivered)
  const dm = s.list().find(x => x.kind === 'direct')
  assert.match(s.message(dm.id, me.seq).picAlt, /只给用户看/)
  const msg = s.one('SELECT * FROM agent_mail WHERE id=?', reply.id)
  const mailSession = session(b, r, { mail: msg })
  const mailText = eventContext(mailSession)
  assert.match(mailText, /只给同伴看/)
  assert.doesNotMatch(mailText, /群里用这个|只给用户看|\/files\//)
  assert.deepEqual(mailSession.mailImages, [msg.pic])
  assert.deepEqual(
    mailSession.tools.map(t => t.name),
    ['send_private_message'],
  )
  assert.equal((await ask(mailSession)).ok, false)
  assert.equal(
    (await mailSession.invoke('send_private_message', { member: 'me', source: 'meme10' })).ok,
    false,
  )
  assert.equal((await mailSession.invoke('send_private_message', { member: a, source: 'meme4' })).ok, true)
  assert.ok(!s.perspective(r.id, b).images.includes(msg.pic))
  assert.ok(!s.perspective(dm.id, a).images.includes(msg.pic))
  assert.equal(s.perspective(r.id, b).images[0], s.message(r.id, shared.seq).pic)
  assert.doesNotMatch(eventContext(session(b)), /只给同伴看|只给用户看/)
  assert.equal(records(s, r, { kind: 'images' }).total, 1)
})
test('active inbox reports the placeholder without marking pixels read; follow-up still delivers both pending pictures', async t => {
  const { s, r, a, b, session } = setup(t)
  const waiting = session(b)
  const sender = session(a)
  const one = await ask(sender, 'bot2')
  const two = await ask(sender, 'bot3')
  await sender.invoke('send_message', { text: '还有这两张' })
  const inbox = await waiting.invoke('get_group_info', {})
  assert.equal(inbox.inbox.length, 3)
  for (const id of [one.seq, two.seq]) {
    assert.ok(waiting.pendingPictures.has(id))
    assert.equal(s.history(r.id).find(x => x.seq === id).readCount, 0)
  }
  const fresh = s.perspective(r.id, b, Number.MAX_SAFE_INTEGER, [one.seq, two.seq])
  assert.equal(fresh.images.length, 2)
  assert.ok(fresh.turns.every(t => !t.missingPic))
  s.processed(r, b, fresh.turns)
  assert.equal(s.history(r.id).find(x => x.seq === two.seq).readCount, 1)
})
test('light mode supports an image-only bubble, multi-image bursts and a later text bubble across peers', async t => {
  const { s, r, a, b, set } = setup(t)
  for (const id of [a, b]) set(id, { mode: 'light' })
  s.run('UPDATE rooms SET followups=1 WHERE id=?', r.id)
  s.addMessage(r, 'me', '给我两张图')
  let attached = [],
    prompts = 0
  const chat = new Chat(
    s,
    {
      reply: async (p, system, user, signal, room, pics) => {
        prompts++
        assert.ok((system + user).includes('"op":"image"'))
        if (p.id === a)
          return JSON.stringify({
            action: 'reply',
            message: '',
            more: [],
            changes: [
              { op: 'image', target: 'meme6', value: '啊哈' },
              { op: 'image', target: 'bar', value: plot },
            ],
          })
        attached = pics
        return JSON.stringify({ action: 'listen', message: '', changes: [] })
      },
    },
    () => {},
    { bubbleDelay: 0, reactionDelay: 0 },
  )
  await chat.run(r.id, a, true)
  const lines = s.history(r.id).filter(x => x.sender === a)
  assert.equal(lines.length, 2)
  assert.ok(lines.every(x => x.pic && x.sharePic && !x.body && x.readCount === 1))
  assert.equal(attached.length, 2)
  assert.equal(prompts, 2)
  assert.equal(attached[0], lines[1].pic)
})
test('light idle and subscription-count sessions can send images, but silence, pause and denial never publish one', async t => {
  const { s, r, a, b, set, files } = setup(t, 'codex', 'gpt-6.3-astra')
  set(b, { paused: true })
  s.run("UPDATE rooms SET autonomy='all',followups=0,quietFrom=0,quietTo=0 WHERE id=?", r.id)
  let response = say()
  const chat = new Chat(s, { reply: async () => response }, () => {}, { bubbleDelay: 0 })
  await chat.run(r.id, a, false, 0, false, { idle: true })
  assert.equal(files().length, 1)
  assert.equal(idleUsage(s).total, 1)
  assert.equal(s.last(r.id).sender, a)
  response = say('bot1', '', '', 'listen')
  await chat.run(r.id, a, true, 2)
  set(a, { mode: 'light', disabled: ['send_image'] })
  response = say()
  await chat.run(r.id, a, true)
  set(a, { disabled: ['send_message'] })
  await chat.run(r.id, a, true)
  set(a, { disabled: [], paused: true })
  await chat.run(r.id, a, true)
  assert.equal(files().length, 1)
})
test('budget explanations use exact microdollars; raising caps preserves the ledger and history', async t => {
  const { s, a, b, r, set } = setup(t)
  const day = s.day()
  s.run('INSERT INTO agent_spend(day,actor,requests,reserved) VALUES(?,?,?,?)', day, a, 74, 986239)
  set(a, { cents: 10, dailyCents: 100 })
  const hub = new Hub(
    s,
    { store: s },
    () => {},
    async ctx => {
      ctx.bill(14011)
    },
  )
  const run = () => hub.dispatch({ room: r, view: s.perspective(r.id, a), signal: AbortSignal.timeout(5000) })
  await assert.rejects(run(), /今日原生费用预留不足.*0\.013761.*0\.014011.*未发送/)
  assert.equal(today(s, a).requests, 74)
  assert.throws(() => requireReservation('单次行动', 200000, 199999, 2), /0\.000001.*0\.000002/)
  assert.doesNotThrow(() => requireReservation('今日原生', 1000000, 986239, 13761))
  set(a, { cents: 20, dailyCents: 300 })
  assert.equal(reportUsage(s, 7).dailyReserved[a], 986239)
  await run()
  assert.equal(today(s, a).requests, 75)
  assert.equal(today(s, a).reserved, 1000250)
  assert.equal(today(s, b).reserved, 0)
  assert.equal(reportUsage(s, 1).dailyReserved[a], 1000250)
})
