import { compareText, thresholds } from './similarity.mjs'
import { check } from './store.mjs'
import { idleUsage } from './autonomy.mjs'

// Only counters and references to public rows go in the owner's log.
// No private context, scratch work or unpublished drafts are stored here.
export function waitEntry(s, room, actor) {
  const started = Date.now()
  const id = s.run(
    "INSERT INTO talk_log(room,actor,started,outcome) VALUES(?,?,?,'等待中')",
    room,
    actor,
    started,
  ).lastInsertRowid
  return {
    id,
    update(cause, ms, merged) {
      if (!s.closed) s.run('UPDATE talk_log SET cause=?,waitMs=?,merged=? WHERE id=?', cause, ms, merged, id)
    },
    cancel(outcome = '已取消') {
      if (!s.closed)
        s.run(
          "UPDATE talk_log SET outcome=?,waitMs=?,ended=? WHERE id=? AND ended IS NULL AND outcome='等待中'",
          outcome,
          Math.max(0, Date.now() - started),
          Date.now(),
          id,
        )
    },
  }
}

export function hasRoomForReview(s, person, idle, researchCash = false) {
  if (idle) {
    const { total, limit } = idleUsage(s)
    if (total >= limit) return false
  }
  return (
    ['local', 'local9'].includes(person.provider) ||
    (researchCash &&
      ['deepseek', 'anthropic'].includes(person.provider) &&
      Number(s.pref('limit', '30')) > 0) ||
    s.counts().reduce((sum, row) => sum + (row.provider === 'local' ? 0 : row.total), 0) <
      Number(s.pref('limit', '30'))
  )
}

function keyOf(text, picture, quote) {
  return JSON.stringify([text, picture?.key || '', quote || 0])
}
const advice =
  '尚未发送。请结合最新讨论自行决定。可以原样重发、修改、转向其他人、继续用工具或保持沉默。赞同、反驳或独立确认也可能有价值。再次明确提交就会发送。'
export class TalkTurn {
  revision = 0
  observed = new Set()
  count = 0
  via = ''
  constructor({ store, room, actor, anchor, signal, meta = {}, encode, allowText, emit = () => {} }) {
    this.s = store
    this.roomId = room.id
    this.actor = actor
    this.joined = room.joined[actor]
    this.anchor = anchor
    this.signal = signal
    this.allowText = allowText
    this.encode = encode
    this.emit = emit
    this.id = (meta.wait || waitEntry(store, room.id, actor)).id
    store.run(
      "UPDATE talk_log SET waitMs=?,cause=?,merged=?,attempt=?,cap=?,outcome='行动中' WHERE id=?",
      meta.waitMs ?? 0,
      meta.cause ?? '直接行动',
      meta.merged ?? 0,
      meta.attempt ?? 0,
      meta.cap ?? 0,
      this.id,
    )
  }
  bind(run) {
    this.s.run('UPDATE talk_log SET run=? WHERE id=?', run, this.id)
  }
  current() {
    this.signal.throwIfAborted()
    const r = this.s.room(this.roomId)
    check(
      r?.kind === 'group' && r.members.includes(this.actor) && r.joined[this.actor] === this.joined,
      '群成员权限已变更。',
    )
  }
  async compare(text, quote, seen, signal = this.signal, started = performance.now()) {
    this.current()
    if (this.revision || !text || quote) return {}
    signal.throwIfAborted()
    const head = this.s.last(this.roomId)?.seq || 0
    const recent = this.s.all(
      "SELECT seq,sender,body,quote FROM messages WHERE room=? AND seq>? AND event='' ORDER BY seq DESC LIMIT ?",
      this.roomId,
      this.joined,
      thresholds.window,
    )
    const question = recent.find(row => row.sender === 'me')?.seq
    const rows = recent
      .filter(
        m =>
          m.sender !== this.actor &&
          m.body &&
          (!this.allowText || this.allowText(m.body)) &&
          (m.seq > this.anchor || seen.has(m.seq)) &&
          (m.sender !== 'me' ||
            !/(?:帮我|请你|说说|请问|原样|复述|重复|只回|照发|请发|你们|[？?])/.test(m.body)),
      )
      .map(m => ({ ...m, fresh: m.seq > this.anchor || (question && m.seq > question) }))
    const result = await compareText(text, rows, {
      signal,
      scope: this.s,
      encode: this.encode,
      timeout: Math.max(1, thresholds.timeout - (performance.now() - started)),
    })
    signal.throwIfAborted()
    this.current()
    return { ...result, head, started }
  }
  // Check in the caller's own continuation, so even two submissions queued
  // in the same microtask round can see each other's actual commits.
  changed(result) {
    return (
      result?.head != null &&
      !result.match &&
      !this.s.closed &&
      performance.now() - result.started < thresholds.timeout &&
      (this.s.last(this.roomId)?.seq || 0) !== result.head
    )
  }
  // This method and the caller's transaction form one synchronous section.
  // No await or model calls are allowed between this last read and INSERT.
  inspect({
    text,
    picture,
    quote,
    seen,
    result = {},
    canReview = true,
    revision = this.revision,
    generation,
  }) {
    this.current()
    if (
      this.revision &&
      (revision < this.revision || (generation != null && this.heldGeneration === generation))
    )
      return {
        sent: false,
        decision: 'reconsider',
        notice: '同一批提交尚未发出，请先查看前一条提醒，再决定是否重新提交。',
      }
    const arriving = this.s
      .all(
        'SELECT seq FROM messages WHERE room=? AND seq>? AND (sender<>? OR length(event)>0) ORDER BY seq DESC LIMIT 32',
        this.roomId,
        Math.max(this.anchor, this.joined),
        this.actor,
      )
      .filter(m => !seen.has(m.seq) && !this.observed.has(m.seq))
    for (const m of arriving) this.observed.add(m.seq)
    let { match, via } = result
    if (match) {
      const original = this.s.message(this.roomId, match.seq)
      if (
        !original ||
        original.seq <= this.joined ||
        original.sender !== match.author ||
        (this.allowText && !this.allowText(original.body)) ||
        original.body.slice(0, 180) !== match.body
      )
        match = undefined
    }
    if (via) this.via = via
    if (!arriving.length && !match) return
    if (match) this.similar = match
    if (this.revision || !canReview) {
      if (!canReview && !this.revision) this.skipped = true
      this.save('行动中')
      return
    }
    this.revision++
    this.heldGeneration = generation
    this.draft = keyOf(text, picture, quote)
    this.save('已提醒，等待决定')
    this.emit(this.roomId)
    const feedback = {
      sent: false,
      decision: 'reconsider',
      notice:
        (arriving.length ? '新到 ' + arriving.length + ' 条群消息。' : '') +
        (match ? '有成员表达过相近观点，语义相似不代表立场相同。' : '') +
        advice,
    }
    if (match)
      feedback.similar = {
        seq: match.seq,
        from: this.s.person(match.author)?.name || '群成员',
        text: match.body,
      }
    return feedback
  }
  posted(text, picture, quote) {
    this.count++
    if (this.draft) {
      this.after = this.draft === keyOf(text, picture, quote) ? '原样发送' : '调整后发送'
      this.draft = undefined
    }
    this.save('行动中')
  }
  save(outcome, ended = null) {
    if (this.s.closed) return
    this.s.run(
      'UPDATE talk_log SET fresh=?,similar=?,score=?,via=?,held=?,posted=?,outcome=?,ended=? WHERE id=?',
      this.observed.size,
      this.similar?.seq ?? null,
      this.similar?.score ?? null,
      this.via,
      this.revision,
      this.count,
      outcome,
      ended,
      this.id,
    )
  }
  finish(status) {
    const label =
      this.after ||
      (this.revision
        ? '提醒后未再发送'
        : this.skipped
          ? '余量有限，按原决定发送'
          : this.count
            ? '已发送'
            : '未发言')
    this.save(status ? label + ' · ' + status : label, Date.now())
    this.draft = undefined
    if (!this.s.closed) this.emit(this.roomId)
  }
}
