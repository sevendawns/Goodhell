import { check, Notice } from '../store.mjs'
import { recentPapers, offline } from '../research.mjs'
import { atomic, event, id, requireTopic } from './core.mjs'
import { addDocument } from './library.mjs'

// Crossref may rank unrelated papers sharing only common words very highly.
// A person-specified local focus OR the complete query phrase (if no local
// focus was specified) decides notification, never admission as evidence.
function focusMatch(text, spec) {
  const clean = s =>
    s
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim()
  const corpus = ' ' + clean(text) + ' '
  return (spec.focus || spec.query)
    .split(/[,，、]/u)
    .map(clean)
    .some(x => {
      if (x.length < 2) return false
      if (/\p{Script=Han}/u.test(x)) return corpus.includes(x)
      return corpus.includes(' ' + x + ' ') || corpus.includes(' ' + x + 's ')
    })
}

export function leads(s, t, { before = Number.MAX_SAFE_INTEGER, limit = 8 } = {}) {
  const rows = s.all(
    `SELECT l.id,l.doi,l.url,l.title,l.authors,l.source,l.published,l.created,l.batch,l.relevant
    FROM lab_leads l WHERE l.topic=? AND l.id<? AND NOT EXISTS(
      SELECT 1 FROM lab_documents d JOIN lab_sources a ON a.doc=d.id
      WHERE a.topic=l.topic AND d.doi=l.doi)
    ORDER BY l.id DESC LIMIT ?`,
    t.id,
    id.parse(before),
    limit + 1,
  )
  return {
    items: rows.slice(0, limit),
    before: rows.length > limit ? rows[limit - 1].id : undefined,
    notice: '这是新近发表的候选题录，相关性与可信度尚未确认。需要时给出 lead 编号收录。',
  }
}
export function adopt(s, topic, actor, lead, options) {
  const t = requireTopic(s, topic, actor)
  check(t.stage !== 'blind' || actor === 'me', '请等独立开题结束。')
  const row = s.one(
    'SELECT doi,title,url,published,source,authors,abstract FROM lab_leads WHERE topic=? AND id=?',
    topic,
    id.parse(lead),
  )
  check(row, '没有此课题的候选文献。')
  return addDocument(s, topic, actor, row, { ...options, origin: 'Crossref 查新' })
}

// Single process-wide lookup at a time. The owner can opt in for one
// authorized research batch. Search has a separate, durable request limit.
export class LiteratureWatch {
  next = 0
  constructor(store, { now = Date.now, notify = () => {}, lookup = recentPapers } = {}) {
    this.s = store
    this.now = now
    this.notify = notify
    this.lookup = lookup
  }
  ready() {
    this.s.run(
      "UPDATE lab_checks SET ended=?,reason='程序退出，未确认本次返回。' WHERE ended IS NULL",
      this.now(),
    )
  }
  allowed(topic, batch) {
    const s = this.s
    if (s.closed || s.pref('agent:paused') === '1') return false
    const row = s.one(
      `SELECT t.room,t.goal FROM lab_topics t JOIN lab_runs b ON b.id=t.current
       JOIN rooms r ON r.id=t.room JOIN lab_watch w ON w.batch=b.id
       WHERE t.id=? AND t.current=? AND t.state IN ('running','waiting') AND t.stage='free'
        AND w.cancelled=0 AND b.web=1 AND r.web=1 AND b.ended IS NULL AND b.deadline>? AND b.stale<b.patience
        AND ((SELECT count(*) FROM lab_charges c JOIN lab_limits l ON l.batch=c.batch AND l.actor=c.actor
        WHERE c.batch=b.id AND l.provider NOT IN ('deepseek','anthropic'))<b.calls OR
        (SELECT coalesce(sum(coalesce(c.actual,c.held)),0) FROM lab_charges c JOIN usage_log u ON u.id=c.usage
          WHERE c.batch=b.id AND u.provider='deepseek')<b.nano OR
        (SELECT coalesce(sum(coalesce(c.actual,c.held)),0) FROM lab_charges c JOIN usage_log u ON u.id=c.usage
          WHERE c.batch=b.id AND u.provider='anthropic')<(SELECT nano FROM lab_usd_limits WHERE batch=b.id))`,
      topic,
      batch,
      this.now(),
    )
    return (
      row &&
      !offline(row.goal, { group: true }) &&
      !offline(
        s.one(
          "SELECT body FROM messages WHERE room=? AND sender='me' AND event='' ORDER BY seq DESC LIMIT 1",
          row.room,
        )?.body,
        { group: true },
      )
    )
  }
  poll(t, b) {
    if (this.job || !b.web || t.stage !== 'free' || this.now() < this.next) return
    const s = this.s,
      now = this.now()
    const spec = s.one(
      'SELECT * FROM lab_watch WHERE batch=? AND used<checks AND next<=? AND cancelled=0',
      b.id,
      now,
    )
    if (!spec || !this.allowed(t.id, b.id)) return
    const ticket = atomic(s, () => {
      s.run('UPDATE lab_watch SET used=used+1,next=? WHERE batch=?', now + spec.minutes * 60000, b.id)
      return s.run('INSERT INTO lab_checks(batch,started) VALUES(?,?)', b.id, now).lastInsertRowid
    })
    this.next = now + 3500
    const job = { ticket, batch: b.id, topic: t.id, controller: new AbortController() }
    this.job = job
    job.done = this.run(job, spec, now)
      .catch(e => {
        if (!s.closed) console.warn('Paper monitor stopped', e.name, e.code || '')
      })
      .finally(() => {
        if (this.job === job) this.job = null
        if (!s.closed) this.notify(t.room)
      })
  }
  async run(job, spec, now) {
    const { s } = this
    const { ticket, batch, topic, controller } = job
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(25000)])
    let reason = '查新已中断，未记录候选。'
    try {
      const rows = await this.lookup(spec.query, now, spec.days, signal)
      signal.throwIfAborted()
      if (!this.allowed(topic, batch)) return
      atomic(s, () => {
        const t = requireTopic(s, topic)
        let found = 0,
          matched = 0
        for (const row of rows.slice(0, 12).reverse()) {
          const { url, title, date, record } = row
          const doi = url.match(/^https:\/\/doi\.org\/(10\.\d{4,9}\/[^\s<>"{}?#]+)$/i)?.[1]?.toLowerCase()
          if (
            !doi ||
            doi.length > 300 ||
            !title ||
            s.one('SELECT 1 FROM lab_documents WHERE lab=? AND doi=?', t.lab, doi)
          )
            continue
          const hit = focusMatch(title, spec) || focusMatch(record.abstract || '', spec)
          const inserted = s.run(
            `INSERT OR IGNORE INTO lab_leads(topic,batch,doi,title,url,published,authors,source,abstract,created,relevant)
            VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
            topic,
            batch,
            doi,
            title,
            url,
            date,
            record.authors,
            record.source,
            record.abstract,
            this.now(),
            +hit,
          ).changes
          found += inserted
          if (hit) matched += inserted
        }
        if (found)
          event(
            s,
            t,
            'system',
            'leads',
            '查新新增 ' +
              found +
              ' 条，其中 ' +
              matched +
              ' 条匹配关注词。用 lab_library 的 leads 查看，按需收录核查。',
            { attention: matched ? 2 : 0, now: this.now() },
          )
        s.run(
          "UPDATE lab_checks SET ended=?,found=?,matched=?,reason='' WHERE id=? AND ended IS NULL",
          this.now(),
          found,
          matched,
          ticket,
        )
      })
    } catch (e) {
      if (!signal.aborted) reason = e instanceof Notice ? e.message : '未取得可用的新题录，不自动重试。'
    } finally {
      if (!s.closed)
        s.run(
          'UPDATE lab_checks SET ended=?,reason=? WHERE id=? AND ended IS NULL',
          this.now(),
          reason,
          ticket,
        )
    }
  }
  stop(batch) {
    if (this.job?.batch !== batch) return
    this.job.controller.abort()
    if (!this.s.closed)
      this.s.run(
        "UPDATE lab_checks SET ended=?,reason='查新已取消。' WHERE id=? AND ended IS NULL",
        this.now(),
        this.job.ticket,
      )
  }
  cancel(topic) {
    const t = requireTopic(this.s, topic)
    check(
      t.current &&
        this.s.run('UPDATE lab_watch SET cancelled=1 WHERE batch=? AND cancelled=0', t.current).changes,
      '本轮没有启用查新。',
    )
    this.stop(t.current)
    this.notify(t.room)
    return { cancelled: true }
  }
}
