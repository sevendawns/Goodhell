import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { performanceFixture, runBench } from './performance.mjs'
import { audit } from '../server/harness/policy.mjs'
import { readers, readerLists } from '../server/lab/library.mjs'

async function setup(ctx) {
  const fixture = await performanceFixture()
  ctx.after(fixture.close)
  return fixture
}

test('消息版本只跟随内容与可见性变化，批量已读不跨群，不计本人、旧图和重复项', async ctx => {
  const { s, api, normal: r, a, b, t } = await setup(ctx)
  const stamp = async () => (await api('state')).rooms.find(x => x.id === r.id).historyVersion
  const first = await stamp()
  assert.ok(first)
  s.addMessage(s.room(t.room), a, '无关的进展')
  const other = s.last(t.room)
  assert.equal(await stamp(), first)
  const own = s.addMessage(r, a, '我发的')
  const before = s.addMessage(r, b, '未加入时')
  const omitted = s.addMessage(r, b, '图未加载')
  const sent = s.addMessage(r, b, '已处理', '', own.seq)
  const quoted = s.history(r.id).at(-1)
  assert.deepEqual(quoted.quoted, { ...own })
  const version = await stamp()
  assert.notEqual(version, first)
  const receipts = [own, before, { ...omitted, missingPic: true }, sent, sent, other]
  const restricted = { ...r, joined: { ...r.joined, [a]: before.seq } }
  s.processed(restricted, a, receipts)
  const seen = await stamp()
  assert.notEqual(seen, version)
  assert.deepEqual(
    s.all('SELECT seq FROM receipts WHERE reader=? AND seq>=?', a, other.seq).map(x => x.seq),
    [sent.seq],
  )
  s.processed(restricted, a, receipts)
  assert.equal(await stamp(), seen)
  s.read(r.id)
  assert.notEqual(await stamp(), seen)
  assert.equal(s.history(r.id).at(-1).readCount, 2)
  const marked = await stamp()
  s.run('UPDATE messages SET star=1 WHERE seq=?', own.seq)
  assert.notEqual(await stamp(), marked)
  assert.equal(s.history(r.id).at(-1).quoted.star, 1)
  const link = await stamp()
  s.run("INSERT INTO message_links VALUES(?,?,?,'后续',?)", own.seq, sent.seq, b, Date.now())
  assert.notEqual(await stamp(), link)
  assert.equal(s.history(r.id).at(-1).related[0].seq, own.seq)
  const linked = await stamp()
  s.run(
    "INSERT INTO work_items(room,seq,actor,kind,phase,input,body,refs,ok,shared,created) VALUES(?,?,?,'answer','one','','','[]',1,1,?)",
    r.id,
    sent.seq,
    a,
    Date.now(),
  )
  assert.notEqual(await stamp(), linked)
  assert.equal((await api('history?room=' + r.id)).messages.at(-1).work.length, 1)
  const dm = s.createRoom({ kind: 'direct', members: [a] })
  s.addMessage(dm, 'me', '引用本人群发言', '', own.seq)
  const privateVersion = async () => (await api('state')).rooms.find(x => x.id === dm.id).historyVersion
  const accessible = await privateVersion()
  assert.equal(s.history(dm.id)[0].quoted.origin, r.name)
  s.run('UPDATE rooms SET joined=? WHERE id=?', JSON.stringify({ ...r.joined, [a]: own.seq }), r.id)
  assert.notEqual(await privateVersion(), accessible)
  assert.equal(s.history(dm.id)[0].quoted, null)
  const original = await stamp()
  const external = new DatabaseSync(join(s.dir, 'weizuo.sqlite'))
  try {
    external.prepare('UPDATE messages SET star=0 WHERE seq=?').run(own.seq)
  } finally {
    external.close()
  }
  assert.notEqual(await stamp(), original)
  assert.equal(s.history(r.id).at(-1).quoted.star, 0)
})

test('按页读取与完整研究室内容一致，公开列表不带私人实验和收藏', async ctx => {
  const { s, api, t, a, b, c, d } = await setup(ctx)
  s.run('UPDATE lab_trials SET private=1 WHERE id=160')
  s.tx(() => {
    for (const actor of [a, b, c]) {
      s.run(
        'INSERT OR IGNORE INTO lab_read(doc,actor,page,part,created) SELECT doc,?,page,part,? FROM lab_sections WHERE doc=1',
        actor,
        Date.now() + [a, b, c].indexOf(actor),
      )
    }
    s.run('INSERT INTO lab_books VALUES(1,?,1,1,1),(1,?,0,1,NULL)', a, b)
    for (const i of [1, 2])
      s.run("INSERT INTO lab_sections(doc,page,part,label,body) VALUES(1,0,?,'摘要','中')", i)
    s.run('INSERT INTO lab_read VALUES(1,?,0,1,?)', d, Date.now() + 10)
  })
  const prefix = 'lab?topic=' + t.id
  const view = async panel => (await api(prefix + (panel ? '&panel=' + panel : ''))).current
  const full = await view()
  const required = {
    overview: ['reads', 'tasks', 'events', 'reflections', 'briefs', 'chat'],
    library: ['documents'],
    findings: ['entries', 'comments', 'tasks', 'meetings', 'files', 'websites'],
    tasks: ['tasks', 'meetings'],
    experiments: ['trials', 'files'],
    budget: ['adjustments', 'turns'],
    reports: ['reports', 'briefs'],
    environment: [],
  }
  for (const [panel, fields] of Object.entries(required)) {
    const v = await view(panel)
    for (const key of ['members', 'topic', 'counts', 'openings', ...fields])
      assert.deepEqual(v[key], full[key], panel + '/' + key)
    assert.equal(v.budget.id, full.budget.id)
    if (panel === 'overview') {
      assert.equal(v.turns.length, 4)
      for (const row of v.turns)
        assert.deepEqual(
          row,
          full.turns.find(x => x.actor === row.actor),
        )
    }
    if (panel !== 'findings') assert.deepEqual(v.entries, [])
    if (panel !== 'library') assert.deepEqual(v.documents, [])
    if (panel !== 'experiments') assert.deepEqual(v.trials, [])
    for (const [key, items] of Object.entries(v.picks || {}))
      assert.deepEqual(
        items,
        full[key].map(({ id, title }) => ({ id, title })),
      )
  }
  assert.equal(
    full.trials.some(x => x.id === 160),
    false,
  )
  const rows = full.documents.find(x => x.id === 1).readers
  assert.deepEqual(rows, readers(s, t, 1))
  assert.ok(rows.every(row => !('star' in row)))
  assert.deepEqual(
    new Set(rows.map(x => x.status)),
    new Set(['独立复核', '阅读全文', '正文已取全，待确认', '部分摘要']),
  )
  assert.equal(readerLists(s, { ...t, lab: 99999 }, [{ id: 1 }]).size, 0)
  s.run('INSERT INTO lab_read VALUES(1,?,0,2,?)', d, Date.now() + 20)
  assert.equal(
    readerLists(s, t, [{ id: 1 }])
      .get(1)
      .find(row => row.actor === d).status,
    '已读摘要',
  )
  await assert.rejects(() => view('not-a-panel'))
})

test('批量行动审计先按会话和成员筛选，保留最近确认、费用和最后 60 项执行记录', async ctx => {
  const { s, t, d } = await setup(ctx)
  const run = 699
  s.tx(() => {
    s.run(
      "INSERT INTO lab_native_runs(run,topic,actor,version,state,environment,web,updated) VALUES(?,?,?,'mock','ok','local','off',1)",
      run,
      t.id,
      d,
    )
    for (let i = 1; i <= 66; i++)
      s.run(
        "INSERT INTO lab_execution(run,tool,status,summary,created) VALUES(?,'node','ok',?,?)",
        run,
        '第' + i,
        i,
      )
    s.run('UPDATE agent_runs SET reserved=10 WHERE id=?', run)
    s.run('UPDATE usage_log SET reserved=10 WHERE run=?', run)
    s.run(
      "INSERT INTO reasoning_receipts SELECT id,'lab',model,'default','native','high' FROM usage_log WHERE run=?",
      run,
    )
  })
  const rows = audit(s, t.room, 8, { actor: d })
  assert.ok(rows.every(x => x.actor === d && x.room === t.room && x.calls.every(call => call.run === x.id)))
  const item = rows[0]
  assert.equal(item.id, run)
  assert.equal(item.effort.entry, s.one('SELECT max(id) n FROM usage_log WHERE run=?', run).n)
  assert.equal(item.native.actions.length, 60)
  assert.equal(item.native.actions[0].summary, '第7')
  assert.equal(item.native.actions.at(-1).summary, '第66')
  assert.equal(item.cost.net, 10 * item.cost.receipts)
  assert.equal(item.calls.length, 3)
  assert.equal(item.legacyTokens, false)
  assert.deepEqual(audit(s, t.room, 8, { actor: d, issues: true }), [])
})

test('常用页面的查询量和传输体积有界，不依赖机器的墙钟速度', async ctx => {
  const f = await setup(ctx)
  const { normal, t } = f
  const prefix = 'lab?topic=' + t.id
  const results = await runBench(
    f,
    {
      state: 'state',
      history: 'history?room=' + normal.id + '&limit=90',
      agents: 'agents?room=' + t.room,
      lab: prefix,
      overview: prefix + '&panel=overview',
      reports: prefix + '&panel=reports',
    },
    2,
  )
  const dump = JSON.stringify(results)
  assert.ok(results.history.calls <= 8, dump)
  assert.ok(results.state.calls <= 25, dump)
  assert.ok(results.agents.calls <= 24, dump)
  assert.ok(results.overview.bytes < results.lab.bytes * 0.5, dump)
  assert.ok(results.reports.bytes < results.lab.bytes * 0.2, dump)
  assert.ok(results.lab.calls < 100, dump)
})
