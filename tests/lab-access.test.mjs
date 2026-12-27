import test from 'node:test'
import assert from 'node:assert/strict'
import { Chat } from '../server/chat.mjs'
import { savePolicy } from '../server/harness/policy.mjs'
import { Research } from '../server/lab/runner.mjs'
import { getTrial, runTrial } from '../server/lab/trials.mjs'
import { addDocument, documentInfo, findDocuments, prepareIndex, reading } from '../server/lab/library.mjs'
import { changePeople, event, trackMessage, createTopic, requireTopic } from '../server/lab/core.mjs'
import { studyInbox, studyTool } from '../server/lab/tools.mjs'
import { ContextAdapter } from '../server/context/adapter.mjs'
import { feed, notebook, plan } from '../server/lab/board.mjs'
import { exportData } from '../server/lab/report.mjs'
import { setup, samplePDF } from './lab-fixture.mjs'
function makeLab(ctx, options = {}) {
  const f = setup(ctx, { count: 2 })
  const { s, t, people } = f
  const chat = new Chat(s, {}, () => {}, { coordination: false, semantic: false, ...options })
  let now = Date.now()
  const runner = new Research(s, chat, { now: () => now })
  runner.ready()
  const step = async () => {
    now += 30_000
    runner.tick()
    await Promise.all([...runner.active.values()].map(x => x.done))
  }
  const start = (options = {}) =>
    runner.start({
      topic: t.id,
      minutes: 10,
      web: true,
      experiments: true,
      parallel: 2,
      explore: 0,
      patience: 10,
      calls: 10,
      fen: 0,
      members: people.map(({ id, provider, model }) => ({ actor: id, model, provider, calls: 5, fen: 0 })),
      ...options,
    })
  return { ...f, chat, runner, start, step }
}
test('research tools operate only inside an authorized turn. An ordinary group, conversations before joining, private research and other projects remain outside', async ctx => {
  const { s, t, lab, a, b, r, session, chat, start, step } = makeLab(ctx)
  const baseline = session(a, r)
  assert(!baseline.tools.some(x => x.name.startsWith('lab_')))
  assert.equal((await baseline.invoke('lab_board', {})).ok, false)
  const secret = 'personal_note_hidden_X17'
  notebook(s, t.id, a, { kind: '想法', text: secret })
  const trial = await runTrial(s, t.id, a, { private: true, code: 'print("private_71")' })
  const other = createTopic(s, { lab: lab.id, title: '其他方向', goal: 'plan_T03', members: [a] })
  const outsider = plan(s, other.id, a, { action: 'task', title: 'not_for_b' })
  const file = s.run(
    'INSERT INTO agent_files(actor,project,name,body,updated) VALUES(?,?,?,?,?)',
    a,
    other.project,
    'hidden.md',
    'secret_data_file',
    Date.now(),
  ).lastInsertRowid
  changePeople(s, t.id, [a])
  const before = s.addMessage(s.room(t.room), 'me', 'discussion_earlier_78')
  trackMessage(s, before)
  changePeople(s, t.id, [a, b])
  assert(!feed(s, t, b).some(x => x.kind === 'chat' && x.ref === before.seq))
  const results = []
  let prompt = '',
    messages
  chat.hub.driver = async x => {
    x.bill()
    if (x.plan.c.actor !== b) return
    prompt = x.prompt
    messages = await x.invoke('lab_board', {})
    for (const [name, params] of [
      ['lab_board', { kind: '实验', id: trial.trial }],
      ['lab_board', { kind: '私人实验', id: trial.trial }],
      ['lab_board', { kind: '成果', id: file }],
      ['lab_trial', { replay: trial.trial }],
      ['lab_trial', { publish: trial.trial }],
      [
        'lab_finding',
        { kind: '证据', title: '没有权限', body: '拒绝', links: [{ kind: 'trial', target: trial.trial }] },
      ],
      [
        'lab_finding',
        { kind: '证据', title: '不可见', body: '拒绝', links: [{ kind: 'message', target: before.seq }] },
      ],
      ['claim_task', { task: outsider.task }],
      ['lab_notebook', { kind: '查看', actor: a }],
      ['lab_plan', { action: 'invite', title: 'test', member: 'me' }],
      ['read_file', { file }],
      ['lab_board', { topic: other.id, kind: '动态' }],
      ['write_file', { name: '../../db', body: 'bad' }],
      ['send_group_message', { text: '不能外发', group: r.id }],
    ])
      results.push(await x.invoke(name, params))
    results.push(await x.invoke('lab_notebook', { kind: '查看' }))
  }
  start()
  await step()
  assert.equal(messages?.ok, true)
  assert.equal(results.length, 15)
  assert(results.slice(0, -1).every(x => !x.ok))
  assert.deepEqual(results.at(-1).items, [])
  const report = exportData(s, t.id, 'bundle').text
  for (const body of [secret, 'private_71', 'secret_data_file', 'plan_T03', 'not_for_b']) {
    assert(!JSON.stringify([messages, prompt, results, report]).includes(body), body)
  }
  assert(!JSON.stringify([messages, prompt, results]).includes(before.body))
  assert.equal(getTrial(s, t, a, trial.trial).private, 1)
  assert.equal(s.one('SELECT status FROM agent_tasks WHERE id=?', outsider.task).status, 'open')
})
test('offline replay of actual empty lab_board call and event-id confusion. A returned handle resolves even after many events', async ctx => {
  const { s, t, chat, start, step, a, b } = makeLab(ctx)
  for (let i = 0; i < 13; i++) trackMessage(s, s.addMessage(s.room(t.room), 'me', 'update ' + i))
  await runTrial(s, t.id, a, { code: 'print([3,5,8])' })
  let view, detail, invalid, valid
  chat.hub.driver = async x => {
    x.bill()
    if (x.plan.c.actor !== a) return
    view = await x.invoke('lab_board', {})
    detail = await x.invoke('lab_board', view.items.find(y => y.kind === 'trial').open)
    invalid = await x.invoke('lab_finding', {
      kind: '反例',
      title: 'issue',
      body: 'pre-test',
      invite: '请其他人看看',
    })
    valid = await x.invoke('lab_plan', {
      action: 'invite',
      members: [s.person(b).name],
      title: '请核对实验 1',
    })
  }
  start()
  await step()
  assert(view.ok)
  assert.equal(view.items[0].id, undefined)
  assert.equal(detail.id, 1)
  assert.match(detail.fragment, /\[3,5,8\]/)
  assert.match(invalid.error, /姓名数组/)
  assert.equal(valid.recipient, s.person(b).name)
})
test('paper discovered via authorized search, original acquired from a verified preprint ID, second reader sees the same PDF and disagrees, no implicit full read', async ctx => {
  const url = 'https://arxiv.org/abs/2307.03172'
  let calls = 0,
    downloaded
  const engine = async (kind, q) => {
    calls++
    return {
      ok: true,
      sources: [
        {
          url,
          title: 'Original condition',
          record: { authors: 'Synthetic', abstract: 'A related abstract.' },
        },
      ],
      body: 'result',
    }
  }
  const { s, t, chat, start, step, runner, a, b } = makeLab(ctx, { engine })
  const errors = []
  const issue = p => {
    if (!p?.ok) errors.push(p?.error || 'not called')
    return p
  }
  let doc,
    first,
    second,
    payload,
    cacheHits = 0,
    prior = 0
  chat.hub.driver = async x => {
    const me = x.plan.c.actor
    x.bill()
    if (me === a && !doc) {
      const search = issue(await x.invoke('search_papers', { query: 'retrieval overlap' }))
      if (!search.ok) return
      const registered = issue(await x.invoke('lab_library', { action: 'submit', url }))
      doc = registered.doc
      issue(await x.invoke('lab_next', { intent: '继续', plan: '查阅原件的具体依据' }))
      const denied = await x.invoke('lab_library', {
        action: 'submit',
        url: 'https://example.org/unobserved',
      })
      if (denied.ok) errors.push('link not verified')
    }
    if (!prior) return
    const cached = issue(await x.invoke('search_papers', { query: 'retrieval overlap' }))
    if (cached.reused) cacheHits++
    issue(await x.invoke('lab_read', { doc, page: 1 }))
    if (me === a) {
      first = issue(
        await x.invoke('lab_annotation', {
          doc,
          page: 1,
          action: 'comment',
          kind: '观点',
          text: '原文支持保留最近一句。',
        }),
      )
    } else {
      payload = issue(await x.invoke('lab_library', { action: 'info', doc }))
      second = issue(
        await x.invoke('lab_annotation', {
          doc,
          page: 1,
          action: 'comment',
          kind: '质疑',
          text: '原文说修订，未比较最近一句。',
        }),
      )
      issue(await x.invoke('lab_notebook', { kind: '阅读', text: '私人后续 check_secret' }))
      if ((await x.invoke('lab_notebook', { kind: '查看' })).ok) errors.push('private readback')
    }
  }
  start()
  await step()
  assert.deepEqual(errors, [])
  assert(doc)
  assert.equal(documentInfo(s, t, doc, b).hasAbstract, true)
  assert.equal(reading(s, doc, a).status, '仅题录')
  const fetcher = async (url, options) => {
    downloaded = { url, redirect: options.redirect, credentials: options.credentials }
    return new Response(samplePDF(), { headers: { 'content-type': 'application/pdf' } })
  }
  await addDocument(s, t.id, a, {}, { existing: doc, download: true, fetcher })
  assert.deepEqual(downloaded, {
    url: 'https://arxiv.org/pdf/2307.03172',
    redirect: 'error',
    credentials: 'omit',
  })
  prior++
  runner.wake(t.id)
  await step()
  assert.deepEqual(errors, [])
  assert(
    first?.annotation && second?.annotation && payload?.pages === 2,
    JSON.stringify([first?.annotation, second?.annotation, payload?.pages]),
  )
  assert.equal(reading(s, doc, b).status, '部分正文')
  assert.equal(calls, 1)
  assert.equal(cacheHits, 2)
  assert.equal(documentInfo(s, t, doc, a).annotations.length, 2)
  assert(!exportData(s, t.id, 'bundle').text.includes('check_secret'))
})
test('long paragraph tail has its own local vector. Search with several English terms also tolerates different word order', async ctx => {
  const { s, t, b } = setup(ctx)
  const body = 'a '.repeat(880) + 'needle + permutation drop'
  const { doc } = await addDocument(s, t.id, 'me', { title: 'Reference', doi: '10.1234/z_y', abstract: body })
  let seen = 0
  const encoder = async batch =>
    batch.map(x => {
      const v = new Float32Array(512)
      if (x.includes('needle') || x === 'recall signal') {
        v[0] = 1
        seen++
      } else v[1] = 1
      return v
    })
  const done = await prepareIndex(s, t.id, 'topic', { encoder })
  assert.equal(done.indexed, done.total)
  const hits = await findDocuments(s, t.id, b, { query: 'recall signal', semantic: true }, { encoder })
  assert.equal(seen, 2)
  assert.equal(hits.items[0].doc, doc)
  assert.match(hits.items[0].excerpt, /needle/)
  assert.equal(hits.items[0].page, 0)
  assert.equal((await findDocuments(s, t.id, b, { query: 'permutation needle' })).items[0].page, 0)
  assert.equal(reading(s, doc, b).status, '仅题录')
  assert.match(exportData(s, t.id, 'bib').text, /10\.1234\/z_y/)
})

test('a negative review survives reopening, correction and acceptance in both MCP and public report', async ctx => {
  const { s, t, a, b, chat, start, step } = makeLab(ctx)
  let phase = 0,
    task,
    history
  const errors = []
  const actor = id => s.person(id).name
  chat.hub.driver = async x => {
    const me = x.plan.c.actor
    x.bill()
    const use = async (name, args) => {
      const result = await x.invoke(name, args)
      if (!result.ok) errors.push(name + ':' + result.error)
      return result
    }
    if (me === a && (phase === 0 || phase === 2)) {
      if (phase === 0) {
        task = (await use('lab_plan', { title: '核验任务', action: 'task' })).task
        await use('claim_task', { task })
      }
      await use('update_task', {
        task,
        status: 'done',
        result: phase === 0 ? '原始判断 8/8' : '复算改为 3/8',
      })
      await use('request_review', { task, member: actor(b) })
    }
    if (me === b && (phase === 1 || phase === 3)) {
      await use('submit_review', {
        task,
        review: phase === 1 ? '遗漏否定导致结果偏高' : '已更正，仍需更多数据',
        accept: phase === 3,
      })
      history = await use('lab_board', { kind: '历次交付', id: task })
    }
    await use('lab_next', { intent: '继续', plan: '等待回复后核查这份实验' })
  }
  start()
  for (phase = 0; phase < 4; phase++) await step()
  assert.deepEqual(errors, [])
  assert.equal(history.items[0].op, '通过')
  assert.equal(history.items[0].reviewer, b)
  assert(history.before)
  const bundle = JSON.parse(exportData(s, t.id, 'bundle').text)
  assert.equal(bundle.tasks[0].status, 'verified')
  assert.deepEqual(
    bundle.taskHistory.map(x => x.op),
    ['创建', '认领', '提交', '请求复核', '退回', '提交', '请求复核', '通过'],
  )
  const md = exportData(s, t.id, 'report').text
  for (const v of ['原始判断 8/8', '复算改为 3/8', '遗漏否定', '已更正']) assert(md.includes(v))
})
test('MCP searches beyond the newest 160 viewpoints, supports stable pagination and retrieves an older review', async ctx => {
  const { s, t, a, b, chat, start, step } = makeLab(ctx)
  const { publish } = await import('../server/lab/board.mjs')
  for (let i = 0; i < 190; i++)
    publish(s, t.id, b, {
      kind: '想法',
      title: '指标' + i,
      body: 'b'.repeat(320) + (i < 14 ? '含来源对照组' : '别的参数'),
    })
  let first, second
  chat.hub.driver = async x => {
    x.bill()
    if (x.plan.c.actor !== a) return
    first = await x.invoke('lab_board', { kind: '观点', query: '对照组' })
    second = await x.invoke('lab_board', { kind: '观点', query: '对照组', before: first.before })
  }
  start()
  await step()
  assert(first?.ok)
  assert(second?.ok)
  assert.equal(first.before, 5)
  assert.equal(second.before, undefined)
  assert.deepEqual(
    first.items.concat(second.items).map(x => x.id),
    Array.from({ length: 14 }, (_, i) => 14 - i),
  )
})

test('shared web sources require a matching receipt at the cited offset and count one URL once across editions', async ctx => {
  const url = 'https://example.org/conditions'
  const privateText = 'fixture-page-body-do-not-republish'
  const body = privateText + '🌐'.repeat(2500)
  let requests = 0
  const engine = async (kind, input) => {
    if (kind === 'read') requests++
    return {
      ok: true,
      engine: 'fixture',
      sources: [{ url, title: 'Retention and missing citations' }],
      body: 'result',
      ...(kind === 'read'
        ? {
            page: {
              body,
              remoteStart: 0,
              remoteNext: null,
              remoteTotal: body.length,
              completeness: '已到服务端末尾',
            },
          }
        : {}),
    }
  }
  const { s, t, chat, start, step, a, b } = makeLab(ctx, { engine })
  const results = [],
    who = []
  let part, other
  chat.hub.driver = async x => {
    x.bill()
    const id = x.plan.c.actor
    who.push(id)
    if (id === a && !part) {
      results.push(await x.invoke('web_search', { query: 'citation retention' }))
      part = await x.invoke('read_source', { url })
      results.push(part)
      other = await x.invoke('read_source', { url, refresh: true })
      results.push(other)
    }
  }
  start()
  await step()
  assert.deepEqual(results.map(x => x.error).filter(Boolean), [])
  assert.equal(requests, 2)
  const { publish, evidence } = await import('../server/lab/board.mjs')
  const links = [part, other].map(({ page }) => ({
    kind: 'web',
    target: page.snapshot,
    page: 1,
    relation: '检验',
  }))
  const finding = { kind: '证据', title: '检索结果的范围', body: '返回同一版本', links }
  assert.throws(() => publish(s, t.id, b, finding), /取回要引用/)
  assert.throws(
    () => publish(s, t.id, a, { ...finding, links: [{ ...links[0], page: part.page.end + 1 }] }),
    /取回要引用/,
  )
  const entry = publish(s, t.id, a, finding)
  const roots = evidence(s, t, [entry.entry]).get(entry.entry).roots
  assert.equal(roots.length, 1)
  assert.equal(roots[0].locations.length, 2)
  assert.equal(roots[0].url, url)
  assert.equal(roots[0].verified, true)
  const bundle = JSON.parse(exportData(s, t.id, 'bundle').text)
  assert.equal(bundle.websites.length, 2)
  assert.equal(bundle.websites[1].readers[0].actor, a)
  assert(!JSON.stringify(bundle).includes(privateText))
  assert.match(exportData(s, t.id, 'report').text, /网页取回记录/)
  assert.equal(who.length, 2)
})

function trimmed(name, args, result) {
  return ContextAdapter.prototype.truncateTool.call(
    { level: 3, compactContext() {} },
    name,
    { ok: true, ...result },
    args,
  )
}
test('a directed invitation survives a burst of results; every other event remains reachable even with a compact context', async ctx => {
  const { s, t, a, b } = makeLab(ctx)
  const through = s.one('SELECT max(id) n FROM lab_events WHERE topic=?', t.id).n || 0
  const c = {
    store: s,
    actor: b,
    study: { topic: t.id, through },
    enabled: () => true,
    restriction: () => '',
  }
  const expected = []
  for (let i = 0; i < 23; i++) {
    const msg = '进展' + i + ' ' + ' 新增资料待核对'.repeat(32)
    expected.push(msg)
    event(s, t, a, 'task', msg, { invite: i === 0 ? b : '', ref: 1000 + i })
  }
  event(s, t, b, 'task', '个人操作', { ref: 888 })
  const inbox = studyInbox(c)
  assert.equal(inbox.length, 8)
  assert.equal(inbox[0].body, expected[0])
  assert.deepEqual(inbox[0].open, { kind: '任务', id: 1000 })
  assert.deepEqual(studyInbox(c), [])
  const seen = []
  let handle = inbox.at(-1).open,
    pages = 0
  event(s, t, a, 'task', '稍后到达', { ref: 4000 })
  while (handle) {
    assert.equal(handle.kind, '收件')
    assert(++pages < 30)
    const page = trimmed('lab_board', handle, await studyTool(c, 'lab_board', handle))
    const wire = JSON.parse(JSON.stringify(page))
    assert(wire.items.every(x => !('cursor' in x) && !('id' in x)))
    seen.push(...wire.items.map(x => x.body))
    handle = wire.next
  }
  assert(pages > 3)
  assert.deepEqual(seen, expected.reverse())
  assert.deepEqual(
    studyInbox(c).map(x => x.body),
    ['稍后到达'],
  )
})
test('mixed lexical and vector results page without repeats or gaps, including after context trimming', async ctx => {
  const { s, t, a, b } = makeLab(ctx)
  const query = 'deduplicate'
  const expected = []
  for (let i = 0; i < 23; i++) {
    const title =
      (i === 21 ? 'Semantic only' : query) + ' ' + String(i).padStart(2, '0') + ' ' + '文献资料'.repeat(18)
    const { doc } = await addDocument(s, t.id, a, { title, doi: '10.7777/doc' + i })
    expected.push(doc)
  }
  const encoder = async batch =>
    batch.map(x => {
      const v = new Float32Array(512)
      v[Number(!(x === query || x.startsWith('Semantic') || / 19 /.test(x)))] = 1
      return v
    })
  for (let i = 0; i < 10; i++) {
    const status = await prepareIndex(s, t.id, 'topic', { encoder })
    if (status.indexed === status.total) break
  }
  for (const compact of [false, true]) {
    const docs = []
    let offset = 0
    do {
      const args = { action: 'search', query, semantic: true, offset }
      const result = await findDocuments(s, t.id, b, { query, semantic: true, offset }, { encoder })
      const page = compact ? trimmed('lab_library', args, result) : result
      docs.push(...page.items.map(x => x.doc))
      assert(docs.length < 30)
      if (page.more) assert(page.nextOffset > offset)
      offset = page.nextOffset
    } while (offset)
    assert.deepEqual(
      docs.sort((x, y) => x - y),
      expected,
    )
  }
})

test('课题工具实录形状。长参数、无页码引用、错用编号、批读续页和个人工作的编号都可核对', async ctx => {
  const { s, t, a, b, chat, start, step } = makeLab(ctx)
  const hidden = await runTrial(s, t.id, b, { private: true, code: 'print("not shared 80617")' })
  const r = {}
  chat.hub.driver = async x => {
    x.bill()
    if (x.plan.c.actor !== a) return
    r.list = await x.invoke('get_working_memory', {})
    r.trial = await x.invoke('lab_trial', {
      project: t.project,
      parameters: JSON.stringify({ payload: '1'.repeat(4896) }),
      code: 'print(42)',
    })
    r.work = await x.invoke('get_working_memory', {})
    r.updated = await x.invoke('update_working_memory', { progress: '已计算一组基线' })
    r.otherProject = await x.invoke('lab_trial', { project: t.project + 42, code: 'print(37)' })
    r.finding = await x.invoke('lab_finding', {
      kind: '证据',
      title: '实验基线',
      body: '样本'.repeat(1604),
      links: [{ kind: 'trial', target: r.trial.trial, page: 0 }],
    })
    const open = [
      { kind: '实验', id: hidden.trial },
      { kind: '观点', id: r.finding.entry },
      { kind: '实验', id: r.trial.trial },
      { kind: '批注', id: 9876 },
    ]
    r.reads = []
    let args = { open }
    while (args && r.reads.length < 5) {
      const page = await x.invoke('lab_board', args)
      if (!page.ok) {
        r.error = page.error
        break
      }
      r.reads.push(...page.items)
      args = page.next
    }
    r.bad = await x.invoke('lab_board', { open: Array(7).fill(open[1]) })
    r.send = await x.invoke('send_message', { text: 123 })
    r.empty = await x.invoke('lab_trial', {})
  }
  start()
  await step()
  assert.equal(r.trial?.success, true, JSON.stringify(r.trial))
  assert.equal(r.work.current, r.trial.currentWork)
  assert(r.work.current)
  assert.equal(r.updated.ok, true, JSON.stringify(r.updated))
  assert.match(r.otherProject.error, /当前课题/)
  assert.equal(r.finding.ok, true, JSON.stringify(r.finding))
  assert.equal(r.error, undefined)
  assert.equal(r.reads.length, 4)
  assert.match(r.reads[0].error, /当前看不到/)
  assert(!JSON.stringify(r.reads).includes('not shared'))
  assert.equal(r.reads[1].record.body.length, 3208)
  assert.equal(r.reads[1].record.links[0].page, 0)
  assert.equal(r.reads[2].record.success, true)
  assert.match(r.reads[3].error, /批注.*open/)
  assert.match(r.bad.error, /上限 6/)
  assert.match(r.send.error, /text/)
  assert.match(r.empty.error, /缺少实验操作/)
  assert.equal(s.one('SELECT count(*) n FROM lab_trials WHERE actor=?', a).n, 1)
})
