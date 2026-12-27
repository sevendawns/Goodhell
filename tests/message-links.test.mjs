import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './harness-fixture.mjs'
import { Store } from '../server/store.mjs'
import { Chat } from '../server/chat.mjs'
import { linksFor, setLinks } from '../server/message-links.mjs'
import { whyRemembered } from '../server/context/owner.mjs'
import { readOriginals } from '../server/context/episodes.mjs'
import { savePolicy } from '../server/harness/policy.mjs'
function setup(ctx) {
  const f = fixture('local9', 'synthetic')
  ctx.after(f.cleanup)
  const [a, b] = f.people.map(x => x.id)
  return { ...f, a, b }
}
test('number references give a reversible clue, and only explicit annotations are authoritative labels', async ctx => {
  const { s, r, a, b, session } = setup(ctx)
  const pic = s.addMessage(r, a, '原图，估算 18。', '/files/fixture.png')
  const update = s.addMessage(r, b, '复算后发现少了两次。')
  const receipt = s.addMessage(r, a, '确认，应该是 20。')
  const unknown = s.addMessage(r, b, '参见报告 #' + pic.seq + '。')
  const clue = s.addMessage(
    r,
    'me',
    '查 #' + pic.seq + ' 图里的数字，勘误在 #' + update.seq + '，作者确认又在 #' + receipt.seq + '。',
  )
  const changes = s.one('SELECT total_changes() n').n
  const find = (opts = {}) => linksFor(s, r.id, [pic.seq], opts).get(pic.seq) || []
  assert.deepEqual(new Set(find().map(x => x.seq)), new Set([update.seq, receipt.seq, clue.seq]))
  assert(find().every(x => x.kind === '勘误线索' && x.via === clue.seq && !x.by))
  assert.equal(find({ through: unknown.seq }).length, 0)
  assert.equal(find({ joined: pic.seq }).length, 0)
  assert.match(s.perspective(r.id, b).turns.find(x => x.seq === pic.seq).related, /勘误线索/)
  assert.equal(s.one('SELECT total_changes() n').n, changes)
  const actor = session(b)
  const link = { source: update.seq, related: [pic.seq], kind: '更正' }
  assert.equal((await actor.invoke('link_messages', link)).ok, true)
  assert.equal(find()[0].by, b)
  assert.equal(find()[0].kind, '更正')
  assert.equal(s.message(r.id, pic.seq).body, pic.body)
  assert.equal((await session(a).invoke('link_messages', link)).ok, false)
  assert.equal((await actor.invoke('link_messages', { ...link, kind: '撤回关联' })).ok, true)
  assert(!find()[0].by)
  setLinks(s, r.id, 'me', { source: pic.seq, related: [update.seq, receipt.seq], kind: '复核' })
  assert.equal(find()[0].kind, '复核')
  assert.equal(find()[1].kind, '复核')
  s.removeMessage(r.id, update.seq)
  assert.equal(
    find().some(x => x.seq === update.seq),
    false,
  )
  s.removeMessage(r.id, clue.seq)
  assert.equal(find().length, 1)
  s.removeMessage(r.id, pic.seq)
  assert.equal(s.one('SELECT count(*) n FROM message_links').n, 0)
})
test('number hints survive restart, never cross rooms and never bypass a new membership or a revoked tool', async ctx => {
  const { s, r, a, b, session, dir } = setup(ctx)
  const other = s.createRoom({ name: '其他群', members: [a, b] })
  const old = s.addMessage(r, 'me', '以前的原图')
  const hidden = s.addMessage(other, 'me', '不在本群')
  const reply = s.addMessage(r, a, '补充')
  const note = s.addMessage(r, a, '#' + old.seq + ' 与 #' + hidden.seq + ' 可能有关。')
  const input = { kind: '补充', source: reply.seq, related: [old.seq, hidden.seq] }
  assert.throws(() => setLinks(s, r.id, 'me', input))
  assert.equal(s.one('SELECT count(*) n FROM message_links').n, 0)
  assert.equal((await session(a).invoke('link_messages', input)).ok, false)
  const rows = s.history(r.id)
  assert.deepEqual(
    rows.at(-1).related.map(x => x.seq),
    [old.seq],
  )
  const original = readOriginals(s, { room: r.id, joined: r.joined[b], actor: b }, { seq: old.seq })
  assert.equal(original.items[0].related[0].seq, note.seq)
  savePolicy(s, b, { disabled: ['read_group_history'] })
  assert.equal(
    s.perspective(r.id, b).turns.some(x => x.related),
    false,
  )
  const prior = s.room(r.id)
  s.run('UPDATE rooms SET joined=? WHERE id=?', JSON.stringify({ ...prior.joined, [a]: old.seq }), r.id)
  assert.equal(
    s.perspective(r.id, a).turns.some(x => x.related),
    false,
  )
  const again = new Store(dir)
  try {
    assert.deepEqual(again.history(r.id).at(-1).related, rows.at(-1).related)
  } finally {
    again.close()
  }
})
test('native synthetic receipt, bundled lookup, earlier exact call fallback and invalidation of source provenance', async ctx => {
  const { s, r, a, b } = setup(ctx)
  s.run('UPDATE rooms SET followups=0 WHERE id=?', r.id)
  const first = s.addMessage(r, b, '偏差测试第一项')
  const second = s.addMessage(r, 'me', '偏差测试第二项')
  const note = s.note(r.id, a, '请注意偏差测试的两项条件', first.seq)
  const chat = new Chat(
    s,
    { local9: { available: true, vision: true }, quota: async () => ({ blocked: false }) },
    () => {},
    { reactionDelay: 0, bubbleDelay: 0, semantic: false },
  )
  let batch, sent, error
  chat.hub.driver = async x => {
    try {
      x.bill()
      batch = await x.invoke('read_original_messages', { seqs: [second.seq, first.seq, first.seq] })
      sent = await x.invoke('send_message', { text: '我会看这两项条件。' })
    } catch (e) {
      error = e
      throw e
    }
  }
  try {
    await chat.run(r.id, a, true)
  } finally {
    chat.shutdown()
  }
  assert(!error, String(error))
  assert(batch?.ok, batch?.error)
  assert.deepEqual(
    batch.items.map(x => x.seq),
    [first.seq, second.seq],
  )
  assert(sent?.sent, sent?.error)
  const message = s.message(r.id, sent.seq)
  const why = whyRemembered(s, r, message)
  assert.equal(why.frame, s.one('SELECT frame FROM ctx_publications WHERE seq=?', message.seq).frame)
  assert.ok(why.notes.some(x => x.body.includes('两项条件')))
  assert.equal(why.sources.find(x => x.seq === first.seq).kind, '笔记原话')
  s.run('DELETE FROM ctx_publications')
  assert.equal(whyRemembered(s, r, message).frame, why.frame)
  const unrelated = s.addMessage(r, a, '同一人的另一条消息')
  assert.equal(whyRemembered(s, r, unrelated), null)
  s.run('UPDATE notes SET body=? WHERE id=?', '已更正', typeof note === 'number' ? note : note.id)
  assert.equal(whyRemembered(s, r, message), null)
})
