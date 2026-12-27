// One durable, owner-visible plain-language report per closed grant. This
// job has no study lease, user chat view, steering, desk, file or web tools.
import { z } from 'zod'
import { check, Notice } from '../store.mjs'
import { activeLimit } from '../harness/policy.mjs'
import { atomic, id, requireTopic, text } from './core.mjs'
import {
  checkQuota,
  currentRun,
  defaultWriter,
  inspectMember,
  remaining,
  reserve,
  settle,
  subscription,
} from './limits.mjs'
import { reportPacket, reportTool } from './brief-material.mjs'

const request = z.strictObject({
  topic: id,
  batch: id,
  report: id,
  actor: text(60),
  attempt: z.number().int().nonnegative(),
})
const details = `FROM lab_briefs j JOIN lab_reports r ON r.id=j.report AND r.batch=j.batch
 JOIN lab_topics t ON t.id=r.topic`
const query = 'SELECT j.*,r.topic,t.room ' + details

function identity(s, b, actor) {
  const item = s.one('SELECT * FROM lab_limits WHERE batch=? AND actor=?', b.id, actor)
  check(item, '撰稿成员未获本轮授权。')
  const t = requireTopic(s, b.topic, actor)
  const p = inspectMember(s, s.room(t.room), item)
  check(!item.reason, '撰稿成员已暂停或不可用。请核对授权或选择其他成员。')
  check(s.pref('agent:paused') !== '1', '成员已被全局暂停。')
  return p
}
function checkRoom(s, b, actor) {
  check(remaining(s, b, actor, false).calls > 0, '本轮、成员或型号的可用额度不足，已保留原始报告。')
}
function enqueue(s, b, actor, source, now, attempt) {
  const item = actor && s.one('SELECT * FROM lab_limits WHERE batch=? AND actor=?', b.id, actor)
  const author = actor && s.person(actor)?.name
  const status = actor ? 'queued' : 'off'
  s.run(
    `INSERT INTO lab_briefs(batch,report,actor,author,provider,model,state,attempt,created)
    VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(batch) DO UPDATE SET
    actor=excluded.actor,author=excluded.author,provider=excluded.provider,model=excluded.model,state='queued',
    attempt=excluded.attempt,created=excluded.created,ended=NULL,reason='',run=NULL
    WHERE lab_briefs.state IN ('failed','off') AND lab_briefs.report=excluded.report`,
    b.id,
    source,
    actor,
    author || '',
    item?.provider || '',
    item?.model || '',
    status,
    attempt,
    now,
  )
}
export function queueBrief(s, b, source, now) {
  if (s.one('SELECT 1 FROM lab_briefs WHERE batch=?', b.id)) return
  enqueue(s, b, b.writer || '', source, now, b.writer ? 1 : 0)
}

export function briefList(s, t, b) {
  const list = s.all(
    `SELECT j.batch,j.report,j.actor,j.author,j.provider,j.model,j.state,j.attempt,
    j.created,j.ended,j.run,j.reason ${details} WHERE r.topic=? ORDER BY j.batch DESC LIMIT 100`,
    t.id,
  )
  // No startup migration or retroactive inference. A pre-upgrade round
  // requires the owner to confirm the exact report, actor and attempt.
  if (b?.ended && !list.some(x => x.batch === b.id)) {
    const raw = s.one(
      `SELECT id,created FROM lab_reports WHERE topic=? AND batch=? AND title IN ('本轮报告','结题报告','阶段快照')
      ORDER BY CASE WHEN title='本轮报告' THEN 0 WHEN title='结题报告' THEN 1 ELSE 2 END, id DESC LIMIT 1`,
      t.id,
      b.id,
    )
    if (raw)
      list.unshift({
        batch: b.id,
        report: raw.id,
        state: 'off',
        attempt: 0,
        created: raw.created,
        actor: defaultWriter(s, b.members),
      })
  }
  return list
}
export function readBrief(s, topic, batch) {
  requireTopic(s, topic)
  const job = s.one(query + " WHERE r.topic=? AND j.batch=? AND j.state='ready'", topic, batch)
  check(job, '通俗报告尚未生成。')
  return { ...job, body: JSON.parse(job.body) }
}
class Submission {
  constructor(s, job, b, now) {
    Object.assign(this, { s, job, b, now })
    const packet = reportPacket(s, job, b)
    this.prompt = packet.prompt
    this.parse = packet.parse
    this.steps = 0
    this.seen = new Set()
    this.posts = []
    this.sentMail = []
    this.tools = [reportTool]
  }
  start(run, signal) {
    const { s, job: j } = this
    this.signal = signal
    this.run = run
    this.room()
    this.turn = atomic(s, () => {
      s.run(
        "UPDATE lab_briefs SET run=? WHERE batch=? AND state='writing' AND attempt=?",
        run,
        j.batch,
        j.attempt,
      )
      return s.run(
        `INSERT INTO lab_turns(batch,actor,run,seen,focus,explore,started)
        VALUES(?,?,?,0,'撰写通俗研究报告',0,?)`,
        j.batch,
        j.actor,
        run,
        this.now(),
      ).lastInsertRowid
    })
    return this
  }
  room() {
    this.signal.throwIfAborted()
    const { job: j, s, b } = this
    check(
      !s.closed &&
        s.one(
          "SELECT 1 FROM lab_briefs WHERE batch=? AND actor=? AND report=? AND attempt=? AND state='writing'",
          j.batch,
          j.actor,
          j.report,
          j.attempt,
        ),
      '本次撰稿已结束。',
    )
    const p = identity(s, b, j.actor)
    check(p.provider === j.provider && p.model === j.model, '撰稿型号已变化，未切换。')
    return s.room(j.room)
  }
  quota(snapshot) {
    this.room()
    checkQuota(this.s, this.job.batch, this.job.actor, snapshot)
    this.checked = true
  }
  reserve(usage, micros) {
    this.room()
    check(!subscription(this.job.provider) || this.checked, '缺少订阅额度回执，未开始撰稿。')
    reserve(this.s, this.b, this.turn, this.job.actor, false, usage, micros)
  }
  settle(usage) {
    settle(this.s, usage)
  }
  invoke(name, args) {
    if (name !== reportTool.name) return { ok: false, error: '只允许提交本次报告。' }
    if (this.committed) return { ok: true, alreadySaved: true, report: this.job.report }
    this.room()
    const { s, job: j, run } = this
    check(
      s.one('SELECT 1 FROM lab_charges WHERE turn=? AND batch=? AND actor=?', this.turn, j.batch, j.actor),
      '尚未获准撰写本轮报告。',
    )
    if (this.steps >= 3) return { ok: false, error: '本次提交未完成，请结束。' }
    const { value, error } = this.parse(args)
    const now = this.now()
    const result = value
      ? { ok: true, report: j.report, sources: value.sources, done: true }
      : { ok: false, error }
    atomic(s, () => {
      if (value)
        check(
          s.run(
            `UPDATE lab_briefs SET body=?,state='ready',ended=? WHERE batch=? AND state='writing'
          AND run=? AND attempt=? AND actor=? AND report=?`,
            JSON.stringify(value),
            now,
            j.batch,
            run,
            j.attempt,
            j.actor,
            j.report,
          ).changes === 1,
          '本轮报告已变化。',
        )
      s.run(
        'INSERT INTO agent_calls(run,tool,args,result,status,started,ended) VALUES(?,?,?,?,?,?,?)',
        run,
        name,
        JSON.stringify({ batch: j.batch, report: j.report }),
        JSON.stringify(result),
        value ? 'ok' : 'error',
        now,
        now,
      )
      s.run('UPDATE agent_runs SET steps=steps+1 WHERE id=?', run)
    })
    this.steps++
    this.committed = !!value
    return result
  }
  acceptFinal(value) {
    // Deliberately tagged public output only. Never retain ordinary assistant
    // prose, interim drafts, native thoughts, errors or invalid JSON.
    if (this.committed || typeof value !== 'string' || value.length > 18000) return
    const match = /^\s*GOODHELL_REPORT_JSON\s*(\{[\s\S]*\})\s*$/u.exec(value)
    if (!match) return
    let args
    try {
      args = JSON.parse(match[1])
    } catch {
      return
    }
    this.invoke(reportTool.name, args)
  }
}

export class Briefs {
  active = new Map()
  constructor(runner) {
    this.runner = runner
    this.s = runner.s
  }
  ready() {
    this.s.run(
      "UPDATE lab_briefs SET state='failed',reason='上次撰稿中断，未自动重发。请核对用量后再决定是否补写。',ended=? WHERE state='writing'",
      this.runner.now(),
    )
  }
  manual(input) {
    const { s, runner: r } = this
    const { topic, batch, report, actor, attempt } = request.parse(input)
    return atomic(s, () => {
      const t = requireTopic(s, topic)
      const b = currentRun(s, t)
      check(!r.closed && b?.ended && b.id === batch && !this.active.has(batch), '请等本轮结束并刷新报告页。')
      const previous = briefList(s, t, {
        ...b,
        members: s.all('SELECT actor,provider FROM lab_limits WHERE batch=?', batch),
      }).find(x => x.batch === batch)
      check(
        previous &&
          previous.report === report &&
          previous.attempt === attempt &&
          ['off', 'failed'].includes(previous.state),
        '本轮撰稿状态已变化，未重复提交。',
      )
      identity(s, b, actor)
      checkRoom(s, b, actor)
      enqueue(s, b, actor, report, r.now(), attempt + 1)
      return { batch, report, attempt: attempt + 1 }
    })
  }
  stop({ actor, room, batch, reason = '已停止撰稿，原始报告仍可查阅。' } = {}) {
    const { s } = this
    if (s.closed) return
    for (const j of s.all(query + " WHERE j.state IN ('queued','writing')")) {
      if ((actor && j.actor !== actor) || (room && j.room !== room) || (batch && j.batch !== batch)) continue
      this.fail(j, reason)
      this.active.get(j.batch)?.controller.abort()
      this.runner.notify(j.room)
    }
  }
  fail(j, reason) {
    this.s.run(
      "UPDATE lab_briefs SET state='failed',reason=?,ended=? WHERE batch=? AND attempt=? AND state IN ('queued','writing')",
      reason.slice(0, 350),
      this.runner.now(),
      j.batch,
      j.attempt,
    )
  }
  tick() {
    const { s, runner: r } = this
    const hub = r.chat.hub
    if (!hub || hub.active.size + hub.queue.size >= activeLimit(s)) return
    for (const job of s.all(query + " WHERE j.state='queued' ORDER BY j.created")) {
      if (
        this.active.has(job.batch) ||
        r.active.has(job.actor) ||
        r.clients.byActor.has(job.actor) ||
        [...hub.active.values(), ...hub.queue].some(x => x.actor === job.actor) ||
        [...r.active.values()].some(x => x.batch === job.batch)
      )
        continue
      if (
        !s.run(
          "UPDATE lab_briefs SET state='writing' WHERE batch=? AND state='queued' AND attempt=?",
          job.batch,
          job.attempt,
        ).changes
      )
        continue
      const controller = new AbortController()
      const lease = { job, controller }
      this.active.set(job.batch, lease)
      lease.done = this.write(job, controller.signal).finally(() => {
        this.active.delete(job.batch)
        if (!r.closed && !s.closed) {
          r.notify(job.room)
          r.poke()
        }
      })
      break
    }
  }
  async write(job, signal) {
    const { s, runner: r } = this
    let submission,
      reason = '本次未取得完整的通俗报告，没有自动重试。'
    try {
      const b = currentRun(s, { id: job.topic, current: job.batch })
      check(b?.ended, '本轮尚未结束。')
      const speaker = identity(s, b, job.actor)
      checkRoom(s, b, job.actor)
      const room = s.room(job.room)
      submission = new Submission(s, job, b, r.now)
      // A single fresh native turn. Hub handles all subscriptions, charges,
      // timeouts, audit and global controls in the ordinary admission path.
      await r.chat.hub.dispatch({ room, signal, view: { speaker, turns: [], images: [] }, brief: submission })
    } catch (error) {
      if (error instanceof Notice) reason = error.message
      else if (error?.name === 'TimeoutError') reason = '撰稿超时，未自动重发。'
      else if (!signal.aborted) console.warn('Research report', error.name, error.code || '')
    } finally {
      if (!s.closed) {
        if (!submission?.committed) this.fail(job, reason)
        const saved = s.one(
          'SELECT reason,state FROM lab_briefs WHERE batch=? AND attempt=?',
          job.batch,
          job.attempt,
        )
        if (submission?.turn)
          s.run(
            'UPDATE lab_turns SET ended=?,outcome=? WHERE id=? AND ended IS NULL',
            r.now(),
            saved?.state === 'ready' ? '已生成通俗报告' : saved?.reason || reason,
            submission.turn,
          )
      }
    }
  }
}
