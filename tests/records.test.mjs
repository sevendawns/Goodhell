import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from '../server/main.mjs'
import { record } from '../server/work.mjs'
import { records } from '../server/records.mjs'
import { fixture } from './harness-fixture.mjs'

async function setup(t) {
  const f = fixture('local9', '', 2)
  const {
    s,
    r,
    people: [a, b],
  } = f
  let app
  t.after(() => {
    app?.close()
    f.cleanup()
  })
  const other = s.createRoom({ name: '无关', members: [b.id] })
  const dm = s.createRoom({ kind: 'direct', members: [a.id] })
  const day = +new Date('2026-10-03T00:00:00')
  const seconds = []
  s.tx(() => {
    for (let i = 0; i < 224; i++) {
      const m = s.addMessage(
        r,
        i % 2 ? b.id : a.id,
        'ALPHA 星云记录 ' + i,
        '',
        null,
        day + i * 60000,
        false,
        false,
        false,
      )
      seconds.push(m.seq)
      if (i % 3 === 0)
        s.addMessage(other, 'me', 'ALPHA 星云记录 ' + i, '', null, day + i * 60000, false, false, false)
    }
    s.addMessage(dm, 'me', 'ALPHA 星云记录 我的私聊')
  })
  app = await start({ port: 0, dir: f.dir, semantic: false })
  const get = async (route, options = {}) => {
    const res = await fetch(
      app.url + '/api/' + route + '?' + new URLSearchParams({ room: r.id, ...options }),
      { headers: { 'x-weizuo': '1' } },
    )
    return { status: res.status, data: await res.json() }
  }
  return { get, seconds, r, s, other, dm, a, b }
}
test('timeline jumps within a bounded window and cannot fetch history around a foreign sequence', async t => {
  const { get, seconds, s, dm } = await setup(t)
  const { data } = await get('history', { around: seconds[75], limit: 60 })
  assert.equal(data.more, true)
  assert.equal(data.newer, true)
  assert.deepEqual(
    data.messages.map(x => x.seq),
    seconds.slice(46, 106),
  )
  const later = (await get('history', { after: seconds[105], limit: 45 })).data
  assert.deepEqual(
    later.messages.map(x => x.seq),
    seconds.slice(106, 151),
  )
  assert.equal((await get('history', { around: s.last(dm.id).seq })).status, 400)
})
test('record pagination covers all 224 room messages exactly once, in either order', async t => {
  const { get, seconds } = await setup(t)
  for (const order of ['asc', 'desc']) {
    const results = []
    let before
    for (let i = 0; i < 10; i++) {
      const { data } = await get('records', { q: '星云 alpha', order, ...(before ? { before } : {}) })
      assert.equal(data.total, 224)
      results.push(...data.rows.map(x => x.seq))
      if (!data.more) break
      before = results.at(-1)
    }
    assert.deepEqual(results, order === 'asc' ? seconds : [...seconds].reverse())
  }
  assert.equal((await get('records', { q: '我的私聊' })).data.total, 0)
  for (const options of [
    { kind: 'notes' },
    { sender: '../' },
    { limit: 101 },
    { from: '2026-02-29' },
    { order: 'ASC;DROP TABLE' },
    { from: '2026-02-02', to: '2026-01-02' },
  ])
    assert.equal((await get('records', options)).status, 400)
})
test('records filter on local date boundaries and literal symbols, shared evidence only', t => {
  const {
    s,
    r,
    people: [a],
    cleanup,
  } = fixture('local9', '', 1)
  t.after(cleanup)
  const before = s.addMessage(
    r,
    a.id,
    '星云 https://example.org',
    'lake',
    null,
    +new Date('2026-11-01T23:59:59.999'),
  )
  const after = s.addMessage(r, 'me', '100% 测试 + _', '', null, +new Date('2026-11-02T00:00:00'))
  s.run('UPDATE messages SET star=1 WHERE seq=?', after.seq)
  for (const [m, shared] of [
    [before, false],
    [after, true],
  ]) {
    record(
      s,
      { room: r.id, actor: a.id, seq: m.seq, shared },
      { kind: 'experiment', body: '私密标识不进入搜索结果' },
    )
  }
  assert.equal(records(s, r, { kind: 'images' }).rows[0].seq, before.seq)
  assert.equal(records(s, r, { kind: 'links' }).rows[0].seq, before.seq)
  assert.equal(records(s, r, { kind: 'stars' }).rows[0].seq, after.seq)
  const entries = records(s, r, { kind: 'work' })
  assert.equal(entries.total, 1)
  assert.equal(entries.rows[0].seq, after.seq)
  assert.ok(!JSON.stringify(entries).includes('私密标识'))
  assert.equal(records(s, r, { sender: a.id, from: '2026-11-01', to: '2026-11-01' }).total, 1)
  assert.equal(records(s, r, { from: '2026-11-02', to: '2026-11-02' }).total, 1)
  assert.equal(records(s, r, { q: '% _' }).total, 1)
})
