import assert from 'node:assert/strict'
import test from 'node:test'
import { setup, samplePDF } from './lab-fixture.mjs'
import { createLab, createTopic, requireTopic, changePeople } from '../server/lab/core.mjs'
import {
  addDocument,
  annotate,
  documentInfo,
  findDocuments,
  passage,
  reading,
} from '../server/lab/library.mjs'
import { publish, roots, getEntry, notebook, plan, reveal, opening } from '../server/lab/board.mjs'
import { runTrial, getTrial } from '../server/lab/trials.mjs'

test('library: topic links, immutable PDF, work-specific commentary, strict page coverage, exact DOI and byte deduplication', async ctx => {
  const { s, t, lab, a, b, c } = setup(ctx)
  const meta = { title: '压缩纠错记录', authors: 'A, B', doi: '10.1000/ABC', abstract: '仅为合成摘要。' }
  const { doc } = await addDocument(s, t.id, a, meta)
  assert.equal(reading(s, doc, a).status, '仅题录')
  assert.equal(
    (await addDocument(s, t.id, b, { title: '大写 DOI', doi: 'https://doi.org/10.1000/abc' })).doc,
    doc,
  )
  await assert.rejects(passage(s, t.id, a, { doc, page: 1 }), /正文/)
  const bytes = samplePDF(['Retention depends on correction.', null, 'Last line.'])
  await addDocument(s, t.id, a, {}, { existing: doc, bytes })
  assert.equal((await addDocument(s, t.id, c, { title: '同一文件' }, { bytes })).doc, doc)
  await assert.rejects(addDocument(s, t.id, a, {}, { existing: doc, bytes: samplePDF() }), /不同版本/)
  await assert.rejects(addDocument(s, t.id, a, { title: '未写入' }, { bytes: Buffer.alloc(100) }), /PDF/)
  assert.equal((await findDocuments(s, t.id, b, { query: '纠错' })).items[0].doc, doc)
  const hit = await findDocuments(
    s,
    t.id,
    b,
    { query: 'correction', semantic: true },
    { encoder: () => Promise.reject(Error('offline')) },
  )
  assert.equal(hit.items[0].page, 1)
  assert.match(hit.via, /全文.*不可用/)
  assert.equal(reading(s, doc, b).status, '仅题录')
  assert.equal((await passage(s, t.id, b, { doc, page: 0 })).passage, meta.abstract)
  assert.equal(reading(s, doc, b).status, '已读摘要')
  const selected = await findDocuments(s, t.id, a, { reader: s.person(b).name })
  assert.equal(selected.items[0].reader.status, '已读摘要')
  assert.equal(selected.items[0].reader.star, undefined)
  assert.equal((await findDocuments(s, t.id, 'me', { reader: c })).items.length, 0)
  assert.throws(() => annotate(s, t.id, b, { doc, action: 'comment', page: 1, text: '未读' }), /取回/)
  await passage(s, t.id, a, { doc, page: 1 })
  annotate(s, t.id, a, { doc, page: 1, action: 'comment', kind: '观点', text: '应优先保留纠错信息。' })
  await passage(s, t.id, b, { doc, page: 1 })
  assert.equal(reading(s, doc, b).status, '部分正文')
  assert.equal((await passage(s, t.id, b, { doc, page: 2 })).imageOnly, true)
  await passage(s, t.id, b, { doc, page: 3 })
  assert.throws(() => annotate(s, t.id, b, { doc, action: 'finish' }), /未取回/)
  const image = await passage(s, t.id, b, { doc, page: 2, image: true })
  assert.ok(Buffer.from(image.jpeg, 'base64').length > 500)
  assert.throws(() => annotate(s, t.id, b, { doc, action: 'finish' }), /未取回/)
  annotate(s, t.id, b, { doc, action: 'confirm_image', page: 2, text: '只有黑色矩形示意图' })
  assert.throws(() => annotate(s, t.id, b, { doc, action: 'review', text: '证据不足。' }), /确认/)
  assert.equal(annotate(s, t.id, b, { doc, action: 'finish' }).mine.status, '阅读全文')
  const review = annotate(s, t.id, b, {
    doc,
    action: 'review',
    text: '图示没有展示控制条件，不能排除位置偏差，也未覆盖否定词。',
  })
  assert.equal(review.mine.status, '独立复核')
  const other = createTopic(s, {
    lab: lab.id,
    title: '同研究室独立课题',
    goal: '不可见彼此的讨论。',
    members: [b],
  })
  assert.equal((await findDocuments(s, other.id, b, {})).items.length, 0)
  assert.equal((await findDocuments(s, other.id, b, { scope: 'lab' })).items[0].id, doc)
  assert.equal(documentInfo(s, other, doc, b).annotations.length, 0)
  assert.throws(() => requireTopic(s, other.id, a))
  const otherLab = createLab(s, { name: '外部', members: [a] })
  const remote = createTopic(s, { title: '异域', goal: '独立', members: [a], lab: otherLab.id })
  await assert.rejects(findDocuments(s, remote.id, a, { reader: b }), /姓名/)
  const blind = createTopic(s, {
    lab: lab.id,
    title: '密封新方向',
    members: [a, b],
    goal: '独立',
    blind: true,
  })
  await assert.rejects(findDocuments(s, blind.id, a, { scope: 'lab', reader: b }), /独立开题/)
  await assert.rejects(passage(s, remote.id, a, { doc, page: 1 }), /研究室/)
  assert.equal((await findDocuments(s, remote.id, a, { query: 'correction', scope: 'lab' })).items.length, 0)
})
test('sealed opening, opt-in branch, meeting decisions, personal notes and membership checks', ctx => {
  const { s, t, a, b, c } = setup(ctx, { blind: true })
  const secret = notebook(s, t.id, a, { kind: '计划', text: '私人的猜想' })
  assert.deepEqual(notebook(s, t.id, b, {}).items, [])
  assert.throws(() => notebook(s, t.id, b, { kind: '完成', note: secret.note }))
  opening(s, t.id, a, '有损压缩容易漏更正')
  opening(s, t.id, b, '可能与最近位置偏差有关')
  assert.equal(reveal(s, t.id, true), false)
  assert.throws(() => publish(s, t.id, b, { title: '偷看', kind: '问题', body: '公开' }))
  opening(s, t.id, c, '暂不判断')
  assert.equal(reveal(s, t.id, true), true)
  assert.equal(s.one('SELECT count(*) n FROM lab_entries').n, 3)
  const child = plan(s, t.id, a, { action: 'branch', title: '指代消歧', member: b })
  assert.equal(requireTopic(s, child.topic, b).current, null)
  assert.throws(() => requireTopic(s, child.topic, c))
  const { meeting } = plan(s, t.id, b, { action: 'meet', title: '怎么检验歧义？' })
  const closed = plan(s, t.id, c, {
    action: 'minutes',
    title: '交叉消融',
    body: '按位置与否定词分层',
    meeting,
    tasks: ['新建反事实上下文'],
  })
  assert.equal(closed.tasks.length, 1)
  assert.throws(() => plan(s, t.id, c, { action: 'minutes', title: '重复', body: '重复', meeting }))
  changePeople(s, t.id, [a, b])
  assert.throws(() => requireTopic(s, t.id, c))
})
test('an exact reproduction can reproduce an evaluation bug. A refutation preserves the original, opens a real new task, and deduplicates evidence', async ctx => {
  const { s, t, a, b, c } = setup(ctx)
  const x = await runTrial(s, t.id, a, {
    title: '有缺陷的包含判断',
    input: '["关闭","未关闭"]',
    code: 'print(mean(data.map(x=>+x.includes("关闭"))))',
  })
  assert.equal(x.output, '1')
  const old = publish(s, t.id, a, {
    title: '截尾保留全部信息',
    kind: '结论',
    certainty: '推断',
    status: '支持',
    body: '两条都匹配',
    links: [{ kind: 'trial', target: x.trial }],
  })
  const y = await runTrial(s, t.id, b, { replay: x.trial })
  assert.equal(y.independent, true)
  assert.equal(y.matches, true)
  const cited = publish(s, t.id, c, {
    kind: '想法',
    title: '一致只算一份',
    body: '复算一致',
    links: [
      { kind: 'entry', target: old.entry },
      { kind: 'trial', target: y.trial },
    ],
  })
  assert.equal(roots(s, t, cited.entry).length, 1)
  const z = await runTrial(s, t.id, b, {
    input: '["关闭","未关闭"]',
    code: 'print(mean(data.map(x=>+(x==="关闭"))))',
  })
  assert.equal(z.output, '0.5')
  const challenge = {
    title: '否定词被漏判',
    body: '严格匹配只命中一半',
    kind: '反例',
    certainty: '事实',
    status: '否定',
    previous: old.entry,
    reason: '原指标将相反状态也计入',
    links: [
      { kind: 'trial', target: z.trial },
      { kind: 'entry', target: old.entry, relation: '反驳' },
    ],
  }
  const row = publish(s, t.id, b, challenge)
  assert.equal(getEntry(s, t, old.entry).status, '支持')
  assert.equal(s.one('SELECT status FROM agent_tasks WHERE id=?', row.followUp).status, 'open')
  assert.equal(publish(s, t.id, b, challenge).duplicate, true)
  const secret = await runTrial(s, t.id, a, { private: true, code: 'print(1)' })
  assert.throws(() => getTrial(s, t, b, secret.trial))
  assert.throws(() => publish(s, t.id, b, { ...challenge, links: [{ kind: 'trial', target: secret.trial }] }))
  assert.throws(() => publish(s, t.id, a, { ...challenge, previous: 999 }))
  const result = await runTrial(s, t.id, b, {
    code: 'print([stats.fit([1,2,3],[2,4,6]).slope,stats.median([2,4]),stats.histogram([1,2],2).counts,typeof process,typeof Date])',
  })
  assert.equal(result.output, '[2,3,[1,1],"undefined","undefined"]')
})

test('a long citation chain resolves original pages or computations, keeps objections separate and does not count agreement as replication', async ctx => {
  const { s, t, a, b, c } = setup(ctx)
  const { entries } = await import('../server/lab/report.mjs')
  const { related } = await import('../server/lab/records.mjs')
  const { dashboard } = await import('../server/lab/routes.mjs')
  const trial = await runTrial(s, t.id, a, { code: 'print([8,5,3])' })
  const start = publish(s, t.id, b, {
    kind: '证据',
    title: '对照',
    body: '三种评分',
    links: [{ kind: 'trial', target: trial.trial }],
  })
  let last = start.entry
  s.tx(() => {
    for (let i = 0; i < 370; i++)
      last = publish(s, t.id, i % 2 ? a : b, {
        kind: '想法',
        title: '第' + i + '个延伸',
        body: '只转引',
        links: [{ kind: 'entry', target: last, relation: '引用' }],
      }).entry
  })
  const against = publish(s, t.id, c, {
    kind: '反例',
    title: '样本太小',
    body: '等补充',
    links: [{ kind: 'entry', target: last, relation: '质疑' }],
  })
  assert.equal(dashboard(s, t.id).counts.entries, 372)
  const all = entries(s, t)
  assert.equal(all.length, 372)
  assert.equal(all[0].roots.length, 0)
  assert.equal(all[1].roots[0].direct, false)
  assert.deepEqual(all[1].roots[0].runs, [trial.trial])
  assert.equal(all.at(-1).roots[0].direct, true)
  assert.equal(related(s, t, 'entry', last).items[0].id, against.entry)
  assert.equal(roots(s, t, last)[0].verified, true)
})
test('a returned image alone does not unlock a page citation. Metadata can be enriched while the delivered abstract and PDF never change', async ctx => {
  const { s, t, a, b } = setup(ctx)
  const { labelDocument } = await import('../server/lab/library.mjs')
  const { doc } = await addDocument(
    s,
    t.id,
    a,
    { title: '图示', doi: '10.1234/chart', tags: 'retiredcategory' },
    { bytes: samplePDF([null]) },
  )
  await passage(s, t.id, b, { doc, page: 1, image: true })
  const note = {
    title: '图示分析',
    kind: '证据',
    body: '检查图例',
    links: [{ kind: 'doc', target: doc, page: 1 }],
  }
  assert.throws(() => publish(s, t.id, b, note), /confirm_image/)
  assert.throws(
    () => annotate(s, t.id, b, { action: 'comment', doc, page: 1, text: '声称看过' }),
    /confirm_image/,
  )
  annotate(s, t.id, b, { action: 'confirm_image', doc, page: 1, text: '黑色矩形，无图例' })
  const fact = publish(s, t.id, b, note)
  assert.equal(fact.bases, 1)
  labelDocument(s, t.id, { doc, authors: 'C. Smith', abstract: '摘要 v1' })
  assert.equal((await passage(s, t.id, b, { doc, page: 0 })).passage, '摘要 v1')
  assert.equal((await findDocuments(s, t.id, a, { query: 'retiredcategory' })).items.length, 1)
  labelDocument(s, t.id, { doc, tags: 'activecategory', abstract: '覆盖摘要' })
  assert.equal((await findDocuments(s, t.id, a, { query: 'retiredcategory' })).items.length, 0)
  assert.equal((await findDocuments(s, t.id, a, { query: 'activecategory' })).items.length, 1)
  assert.equal((await passage(s, t.id, a, { doc, page: 0 })).passage, '摘要 v1')
  assert.equal(documentInfo(s, t, doc, b).authors, 'C. Smith')
  await assert.rejects(
    addDocument(s, t.id, a, { title: '重复', doi: '10.1234/other' }, { bytes: samplePDF([null]) }),
    /标识/,
  )
})
test('lab-wide membership removal is atomic across all rooms and leaves credited work attached to its original identity', async ctx => {
  const { s, t, lab, a, b, c } = setup(ctx)
  const { removePeople, requireLab } = await import('../server/lab/core.mjs')
  const { taskHistory } = await import('../server/lab/records.mjs')
  const other = createTopic(s, { lab: lab.id, title: '测试外圈', goal: '资料隔离', members: [a] })
  const { task } = plan(s, t.id, b, { action: 'task', title: '可交接' })
  s.run("UPDATE agent_tasks SET status='working',assignee=? WHERE id=?", a, task)
  const idea = publish(s, t.id, a, { kind: '想法', title: '原创', body: '署名' })
  assert.throws(() => removePeople(s, lab.id, [a]), /添加其他研究员/)
  assert(requireLab(s, lab.id).members.includes(a))
  assert.equal(s.one('SELECT status FROM agent_tasks WHERE id=?', task).status, 'working')
  changePeople(s, other.id, [a, b])
  s.run("UPDATE lab_topics SET state='waiting' WHERE id=?", other.id)
  assert.throws(() => removePeople(s, lab.id, [a]), /暂停/)
  s.run("UPDATE lab_topics SET state='archived' WHERE id=?", other.id)
  const result = removePeople(s, lab.id, [a])
  assert.deepEqual(new Set(result.members), new Set([b, c]))
  for (const room of [t, other]) assert.throws(() => requireTopic(s, room.id, a), /权限/)
  assert.equal(getEntry(s, t, idea.entry).actor, a)
  assert.equal(s.one('SELECT status FROM agent_tasks WHERE id=?', task).status, 'open')
  assert.equal(taskHistory(s, t, task).items[0].op, '调整成员')
  assert.equal(taskHistory(s, t, task).items[0].actor, 'me')
  assert.equal(requireTopic(s, other.id, b).state, 'archived')
})
