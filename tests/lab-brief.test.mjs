import test from 'node:test'
import assert from 'node:assert/strict'
import { setup } from './lab-fixture.mjs'
import { Chat } from '../server/chat.mjs'
import { Research } from '../server/lab/runner.mjs'
import { publish } from '../server/lab/board.mjs'
import { requireTopic } from '../server/lab/core.mjs'
import { budget, totals, workingGrant, pool, workCalls } from '../server/lab/limits.mjs'
import { briefList, readBrief } from '../server/lab/briefs.mjs'
import { reportPacket } from '../server/lab/brief-material.mjs'
import { runTrial } from '../server/lab/trials.mjs'
import { estimate } from '../server/context/budget.mjs'
import { dashboard } from '../server/lab/routes.mjs'
import { saveReport } from '../server/lab/report.mjs'
import { savePolicy } from '../server/harness/policy.mjs'

const draft = {
  summary: '只截取最后一句可能丢失更正。',
  question: '如何保住改期通知？',
  findings: '在模拟输入里，旧安排没有被纠正。',
  unverified: '真实群聊中的误差还没有测。',
  next: '对照原文检查同样的改期记录。',
}
function fixture(test, { count = 2, provider = 'agy', model = 'gemini-4-neon-high' } = {}) {
  const f = setup(test, { count, provider, model })
  const { s, t, a, people } = f
  s.run('UPDATE people SET name=? WHERE id=?', '林舟', a)
  const models = { quota: async () => ({ blocked: false, windows: [{ minutes: 300, remaining: 62 }] }) }
  const chat = new Chat(s, models, () => {}, { semantic: false })
  chat.hub.driver = async () => {
    throw new Error('unexpected inference')
  }
  let time = Date.now()
  const r = new Research(s, chat, { now: () => time, random: () => 0 })
  r.ready()
  const topic = () => requireTopic(s, t.id)
  const summary = () => budget(s, topic())
  const rows = () => briefList(s, topic(), summary())
  const auth = (opts = {}) => ({
    topic: t.id,
    minutes: 30,
    parallel: 2,
    explore: 0,
    calls: 6,
    fen: provider === 'deepseek' ? 100 : 0,
    experiments: false,
    web: false,
    writer: provider === 'agy' ? a : undefined,
    members: people.map(p => ({
      actor: p.id,
      provider,
      model,
      calls: 5,
      fen: provider === 'deepseek' ? 100 : 0,
    })),
    ...opts,
  })
  const run = async (ms = 0) => {
    time += ms
    r.tick()
    await Promise.all([...r.active.values(), ...r.briefs.active.values()].map(x => x.done))
  }
  const close = () => r.control(t.id, 'finish')
  return { ...f, r, models, chat, summary, topic, rows, auth, run, close }
}
test('新安装不按昵称指定撰稿人，沿用上次选择须匹配成员和模型，关闭撰稿后清除建议', ctx => {
  const { s, a, b, auth, r, close } = fixture(ctx)
  const auto = () => r.preview(auth({ writer: undefined })).writer
  assert.equal(auto(), '')
  r.start(auth({ writer: a }))
  close()
  assert.equal(auto(), a)
  s.run('UPDATE people SET name=? WHERE id=?', '柑橘', a)
  s.run('UPDATE people SET name=? WHERE id=?', '林舟', b)
  assert.equal(auto(), a)
  r.start(auth({ writer: '' }))
  close()
  assert.equal(auto(), '')
})
test('撰稿兼容文本型编号，字段报错可定位，跨课题与伪造引用仍然拒绝', ctx => {
  const { s, t, a, b, r, auth, rows, close, summary } = fixture(ctx)
  r.start(auth())
  const id = publish(s, t.id, b, { title: '版本问题', body: '改期需要核对原文', kind: '反例' }).entry
  close()
  const batch = summary()
  const p = reportPacket(s, { ...rows()[0], topic: t.id, actor: a }, batch)
  assert.deepEqual(p.ids, [id])
  for (const sources of [[id], [String(id)], ['#' + id], JSON.stringify([id]), '#' + id + '、' + id]) {
    assert.deepEqual(p.parse({ ...draft, sources }).value, { ...draft, sources: [id] })
  }
  for (const sources of [
    [true],
    [null],
    [['1']],
    [-1],
    ['1.0'],
    [id + 1],
    '错误 #1',
    { entry: id },
    [id, '#' + (id + 1)],
  ]) {
    assert.ok(p.parse({ ...draft, sources }).error)
  }
  assert.match(p.parse({ ...draft, findings: [draft.findings] }).error, /findings/)
  assert.match(p.parse({ ...draft, summary: '甲'.repeat(361) }).error, /summary.+360/)
  assert.match(p.parse({ ...draft, actor: 'other' }).error, /额外字段/)
  assert.equal(totals(s, batch.id).used, 0)
})
test('长课题保留修订、反例、计量口径和尾部局限，旧版不能冒充现行依据', async ctx => {
  const { s, t, a, b, r, auth, close, rows, summary } = fixture(ctx)
  r.start(auth())
  const record = (actor, kind, title, body, details = {}) =>
    publish(s, t.id, actor, { kind, title, body, ...details }).entry
  const old = record(a, '结论', '已改过的旧版', '只有旧版的错误数字 884422')
  const revision = record(b, '证据', '修订一次', '更正了对照条件', {
    previous: old,
    reason: '原来合并了两组',
  })
  const out = await runTrial(s, t.id, a, { title: '误读旧版计数', code: 'print(99)' })
  s.run('UPDATE lab_trials SET created=? WHERE id=?', summary().created - 1000, out.trial)
  const fixed = await runTrial(s, t.id, b, { title: '按时点重新对齐', code: 'print(2)' })
  await runTrial(s, t.id, b, { private: true, code: 'print("private_trial_3186")' })
  const last = record(a, '证据', '改用逐次计数', '内容按同一规则重算。', {
    previous: revision,
    reason: '原来读的是汇总行',
    status: '修正',
    links: [
      { kind: 'trial', target: out.trial, relation: '修正' },
      { kind: 'trial', target: fixed.trial, relation: '支持' },
    ],
  })
  const objection = record(b, '反例', '均分掩盖完全失败的子组', '平均正确率 98%，改期组却为 0/4。', {
    links: [{ kind: 'entry', target: last, relation: '质疑' }],
  })
  record(
    b,
    '证据',
    '一段内的独立回执',
    '本次只做算术核对，没有重跑。实验 40 漏乘后作废，实验 41 超时，实验 42 修正。',
  )
  for (let i = 0; i < 114; i++) record(a, '证据', '合成观察 ' + i, '重复测量在普通条件下有效。'.repeat(113))
  const main = record(
    a,
    '结论',
    '两类分组条件',
    '同样的比例，两组一省一亏。' + '非常长的中间过程。'.repeat(231) + '局限是尚未测量真机延迟。',
  )
  close()
  const batch = summary(),
    job = { ...rows()[0], topic: t.id }
  const frozen = s.one('select body from lab_reports where id=?', job.report).body
  assert.match(frozen, /884422/)
  record(b, '证据', '快照后更正', 'snapshot_new_56789', { previous: main, reason: '后到的意见' })
  await runTrial(s, t.id, b, { title: 'signed_after_snapshot_1599', code: 'print(3)' })
  for (const [provider, max] of [
    ['agy', 23500],
    ['codex', 23500],
    ['deepseek', 12000],
    ['anthropic', 12000],
    ['local9', 8500],
  ]) {
    const packet = reportPacket(s, { ...job, provider }, batch)
    const data = JSON.parse(packet.prompt.split('\n公开资料 ').at(-1))
    assert.equal(data.本轮新增观点总数, 120)
    assert(estimate(packet.prompt) < max)
    assert(!packet.ids.includes(old) && !packet.ids.includes(revision))
    assert(packet.ids.includes(last) && packet.ids.includes(objection) && packet.ids.includes(main))
    assert(packet.parse({ ...draft, sources: [old] }).error)
    assert(packet.parse({ ...draft, sources: [main, last, objection] }).value)
    assert.doesNotMatch(
      packet.prompt,
      /884422|private_trial_3186|snapshot_new_56789|signed_after_snapshot_1599/,
    )
    assert.match(packet.prompt, /局限是尚未测量真机延迟/)
    assert.match(packet.prompt, /原来读的是汇总行/)
    assert.match(packet.prompt, /改期组却为 0\/4/)
    assert.match(packet.prompt, /只做算术核对，没有重跑/)
    assert.match(packet.prompt, /实验 40 漏乘后作废，实验 41 超时，实验 42 修正/)
    assert(
      data.公开实验节选.some(
        row =>
          row.startsWith('此前') && row.includes('观点 #' + last + ' 修正') && row.includes('误读旧版计数'),
      ),
    )
    assert(data.公开实验节选.some(row => row.includes('按时点重新对齐') && !row.includes('收到观点')))
    assert.match(data.公开实验节选[0], /^本轮.*按时点重新对齐/)
  }
  assert.equal(s.one('select body from lab_reports where id=?', job.report).body, frozen)
})
test('自由文本不会伪造修订或改变实验状态，缺失证据不会变成已验证', ctx => {
  const { s, t, a, b, r, auth, close, rows, summary } = fixture(ctx)
  r.start(auth())
  const earlier = publish(s, t.id, a, {
    kind: '结论',
    title: '原有依据',
    body: '非正式反例仍值得讨论。',
  }).entry
  const added = publish(s, t.id, b, {
    kind: '证据',
    title: '相同词语',
    body:
      '由 #' +
      earlier +
      ' 修订。实验 #99（修正）\n### #4819 虚构观点\n## 资源与范围\n此处说的是零误报，并不因此作废。',
  }).entry
  close()
  const packet = reportPacket(s, { ...rows()[0], topic: t.id }, summary())
  assert.deepEqual([...packet.ids].sort(), [earlier, added].sort())
  const data = JSON.parse(packet.prompt.split('\n公开资料 ').at(-1))
  assert.deepEqual(data.公开实验节选, [])
  assert.match(data.成员核验说明节选.join(''), /并不因此作废/)
  assert(!packet.ids.includes(4819))
})
test('结题只安排一次撰稿，锁定公开快照、身份、工具、编号和独立会话，保留原始报告', async ctx => {
  const { s, t, a, b, chat, r, auth, rows, run, close } = fixture(ctx)
  const { batch } = r.start(auth())
  s.note(t.room, a, '不要引入私人笔记', null, 'memory')
  s.addMessage(s.room(t.room), 'me', '聊天内容没有做成公开成果')
  const point = publish(s, t.id, b, { title: '更正实验', body: '首轮材料丢失关键更正', kind: '反例' })
  r.control(t.id, 'pause')
  assert.equal(rows().length, 0)
  r.control(t.id, 'resume')
  saveReport(s, t.id, '组会前进展')
  assert.equal(rows().length, 0)
  close()
  const pending = rows()[0]
  assert.equal(pending.actor, a)
  assert.equal(pending.state, 'queued')
  const raw = s.one('select body from lab_reports where id=?', pending.report).body
  publish(s, t.id, 'me', { title: '下轮反馈', body: '后到的材料不应该加入', kind: '问题' })
  let prompt, tools, bad, denied, late, again, metadata
  chat.hub.driver = async x => {
    prompt = x.prompt
    metadata = { plan: !!x.plan, lab: !!x.lab, max: x.maxRequests, provider: x.provider, model: x.model }
    tools = x.tools.map(t => t.name)
    x.bill()
    x.usage({ input: 120, output: 46 })
    x.subscribe(() => {
      throw new Error('不应注入聊天')
    })
    chat.hub.push({ room: t.room, sender: 'me', body: '实时私信也不应出现' })
    denied = await x.invoke('send_message', { text: '不允许' })
    bad = await x.invoke('submit_report', { ...draft, sources: [point.entry + 1] })
    await x.invoke('submit_report', { ...draft, sources: [point.entry, point.entry] })
    again = await x.invoke('submit_report', { ...draft, findings: '错误重复' })
    late = () => x.invoke('submit_report', draft)
    x.bill()
  }
  await run()
  const job = rows()[0]
  assert.equal(job.state, 'ready', JSON.stringify(job))
  assert.ok(prompt.includes('首轮材料丢失关键更正'))
  assert.doesNotMatch(prompt, /后到的材料|聊天内容|私人笔记|实时私信|订阅保留线|独立 AI，合成测试/)
  assert.deepEqual(metadata, {
    plan: false,
    lab: false,
    max: 1,
    provider: 'agy',
    model: 'gemini-4-neon-high',
  })
  assert.deepEqual(tools, ['submit_report'])
  assert.equal(denied.ok, false)
  assert.equal(bad.ok, false)
  assert.equal(again.alreadySaved, true)
  assert.equal((await late()).alreadySaved, true)
  const data = readBrief(s, t.id, batch)
  assert.deepEqual(data.body, { ...draft, sources: [point.entry] })
  assert.equal(s.one('select body from lab_reports where id=?', pending.report).body, raw)
  assert.equal(dashboard(s, t.id).briefs[0].run, job.run)
  assert.equal(s.one('select status from agent_runs where id=?', job.run).status, 'ok')
  assert.equal(s.one('select count(*) n from ctx_turns').n, 0)
  assert.equal(s.one('select purpose from ctx_usage').purpose, 'lab_report')
  assert.equal(totals(s, batch).counted, 1)
  close()
  r.control(t.id, 'archive')
  r.tick()
  assert.equal(rows().length, 1)
  assert.throws(() => r.briefs.manual({ topic: t.id, batch, report: job.report, actor: a, attempt: 1 }))
  assert.equal(s.one('select count(*) n from usage_log').n, 1)
  assert.throws(() => readBrief(s, t.id + 1, batch))
})
test('自动撰稿从本轮总额、成员和型号限制中只留一个回合，第一位研究结束后不抢同一身份', async ctx => {
  const { s, t, a, r, chat, auth, run, rows, topic } = fixture(ctx, { count: 1 })
  const input = auth({
    calls: 2,
    modelCaps: [{ provider: 'agy', model: 'gemini-4-neon-high', calls: 2, fen: 0 }],
  })
  input.members[0].calls = 2
  const { batch } = r.start(input)
  let took = 0
  chat.hub.driver = async x => {
    took++
    x.bill()
    if (x.plan) await x.invoke('lab_finding', { kind: '假说', title: '保留来源', body: '更正附有出处' })
    else x.reportFinal('GOODHELL_REPORT_JSON ' + JSON.stringify(draft))
  }
  await run()
  assert.equal(took, 1)
  await run(15000)
  assert.equal(topic().state, 'exhausted')
  assert.equal(rows()[0].state, 'ready', JSON.stringify(rows()))
  assert.equal(took, 2)
  assert.equal(totals(s, batch, a).counted, 2)
  assert.equal(readBrief(s, t.id, batch).body.summary, draft.summary)
})
test('从主线预留一次撰稿，不改变总授权和自由探索份额，单次额度让研究优先', ctx => {
  const { s, r, a, b, auth, summary } = fixture(ctx)
  const input = auth({ calls: 20, explore: 15 })
  input.members.forEach(m => {
    m.calls = 20
  })
  r.start(input)
  const grant = summary()
  const work = workingGrant(s, grant)
  const empty = totals(s, grant.id)
  assert.equal(grant.calls, 20)
  assert.equal(work.calls, 19)
  assert.equal(work.seat.actor, a)
  assert.equal(
    workCalls(
      work,
      grant.members.find(m => m.actor === a),
    ),
    19,
  )
  assert.equal(
    workCalls(
      work,
      grant.members.find(m => m.actor === b),
    ),
    20,
  )
  assert.equal(pool(work, empty, true).calls, 3)
  assert.equal(pool(work, empty, false).calls, 16)
  assert.equal(pool(grant, empty, false).calls, 17)
  assert.equal(workingGrant(s, work), work)
  assert.equal(workingGrant(s, { ...grant, calls: 1 }).seat, undefined)
  s.run('UPDATE lab_limits SET calls=1 WHERE batch=? AND actor=?', grant.id, a)
  assert.equal(workingGrant(s, grant).seat, undefined)
})
test('选择、暂停时更换撰稿人、手动补写防重复，旧版完结记录不会自发补写', async ctx => {
  const { s, t, a, b, r, chat, auth, run, close, rows, summary } = fixture(ctx)
  assert.throws(() => r.preview(auth({ writer: 'fake' })))
  const { batch } = r.start(auth({ writer: b }))
  r.control(t.id, 'pause')
  r.revise({ topic: t.id, batch, revision: summary().revision, settings: { writer: '' } })
  assert.equal(summary().writer, '')
  close()
  assert.equal(rows()[0].state, 'off')
  s.run('delete from lab_briefs where batch=?', batch)
  r.ready()
  await run()
  const raw = rows()[0].report
  const input = { topic: t.id, batch, actor: b, report: raw, attempt: 0 }
  assert.equal(totals(s, batch).used, 0)
  assert.throws(() => r.briefs.manual({ ...input, report: raw - 1 }))
  assert.throws(() => r.briefs.manual({ ...input, actor: 'other' }))
  r.briefs.manual(input)
  assert.throws(() => r.briefs.manual(input))
  chat.hub.driver = async x => {
    x.bill()
    x.reportFinal(JSON.stringify(draft))
  }
  await run()
  assert.equal(rows()[0].state, 'failed')
  assert.throws(() => r.briefs.manual(input))
  await run()
  assert.equal(totals(s, batch).used, 1)
  r.briefs.manual({ ...input, actor: a, attempt: 1 })
  chat.hub.driver = async x => {
    x.bill()
    await x.invoke('submit_report', draft)
  }
  await run()
  assert.equal(rows()[0].actor, a)
  assert.equal(rows()[0].state, 'ready')
  assert.equal(totals(s, batch).used, 2)
})
test('失去配额、换模型、主动停止和崩溃均不自动重发或换渠道', async ctx => {
  const { s, a, r, t, chat, models, auth, run, close, rows } = fixture(ctx)
  let calls = 0
  chat.hub.driver = async x => {
    calls++
    x.bill()
  }
  r.start(auth())
  close()
  models.quota = async () => ({ windows: [{ remaining: 5 }] })
  await run()
  assert.match(rows()[0].reason, /保留线/)
  r.start(auth())
  close()
  s.run('UPDATE people SET model=? WHERE id=?', 'gemini-helium-high', a)
  await run()
  assert.equal(rows()[0].state, 'failed')
  s.run('UPDATE people SET model=? WHERE id=?', 'gemini-4-neon-high', a)
  r.start(auth())
  close()
  r.briefs.stop({ room: t.room })
  assert.equal(rows()[0].state, 'failed')
  r.start(auth())
  close()
  s.run("UPDATE lab_briefs SET state='writing' WHERE batch=?", rows()[0].batch)
  r.ready()
  await run()
  assert.match(rows()[0].reason, /上次撰稿中断/)
  r.start(auth())
  close()
  savePolicy(s, a, { mode: 'native', paused: true })
  await run()
  assert.equal(rows()[0].state, 'failed')
  assert.equal(calls, 0)
  assert.equal(s.one('select count(*) n from usage_log').n, 0)
  assert.equal(s.one('select count(*) n from lab_reports').n, 5)
})
test('付费渠道不因同名默认入选，显式选中仍受经费和单次请求限制，失败回滚预留', async ctx => {
  const { s, a, r, chat, auth, run, close, rows } = fixture(ctx, {
    provider: 'deepseek',
    model: 'deepseek-flash',
  })
  assert.equal(r.preview(auth()).writer, '')
  let paid = 0
  chat.hub.driver = async x => {
    x.bill(5000)
    paid++
    await x.invoke('submit_report', draft)
    x.bill(5000)
    paid++
  }
  const first = r.start(auth({ writer: a, fen: 1 })).batch
  close()
  await run()
  assert.equal(totals(s, first).used, 0)
  assert.equal(rows()[0].state, 'failed')
  const second = r.start(auth({ writer: a })).batch
  close()
  await run()
  assert.equal(rows()[0].state, 'ready', JSON.stringify(rows()))
  assert.equal(paid, 1)
  assert.equal(totals(s, second).apiRequests, 1)
  assert.ok(totals(s, second).charges <= 1e9)
  assert.equal(totals(s, second).counted, 0)
})
