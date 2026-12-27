// A read-only projection of published work. It cannot reach room messages,
// project files, private experiments, sealed proposals, or personal records.
import { check } from '../store.mjs'
import { clipTokens } from '../context/budget.mjs'
import { matchWords } from '../context/episodes.mjs'
import { norm, topic } from '../context/topic.mjs'
import { withheld } from '../context/direct.mjs'

const gates = ['search_research', 'lab_board', 'read_group_history']
export const researchDenied = disabled => gates.some(x => disabled.includes(x))
const select = `SELECT e.id record,e.actor,e.created,e.topic,e.kind,e.ref,t.title subject,p.name author,
 a.kind category,a.certainty,a.status,a.previous,a.title,a.body,
 x.title experiment,x.ok,x.summary,x.replay,x.matches,
 (SELECT max(id) FROM lab_entries v WHERE v.topic=e.topic AND v.previous=a.id) newer,
 (SELECT count(*) FROM lab_links z WHERE z.entry=a.id) citations
 FROM lab_events e JOIN lab_topics t ON t.id=e.topic AND t.stage='free'
 JOIN people p ON p.id=e.actor
 LEFT JOIN lab_entries a ON e.kind='entry' AND a.topic=e.topic AND e.ref=a.id AND a.actor=e.actor
 LEFT JOIN lab_trials x ON e.kind='trial' AND x.topic=e.topic AND e.ref=x.id AND x.actor=e.actor AND x.private=0
 WHERE e.kind IN ('entry','trial') AND (a.id IS NOT NULL OR x.id IS NOT NULL)`
function preview(row, actor, auto, offset = 0, detail = false) {
  const {
    record,
    subject,
    author,
    created,
    topic,
    ref,
    category,
    certainty,
    status,
    previous,
    newer,
    citations,
    replay,
    matches,
  } = row
  const item = {
    record,
    topic,
    subject,
    author,
    mine: row.actor === actor,
    created,
    title: row.title || row.experiment,
    ...(row.kind === 'entry'
      ? {
          entry: ref,
          category,
          certainty,
          status,
          previous: previous || undefined,
          revisedBy: newer || undefined,
          citations,
        }
      : {
          trial: ref,
          ran: !!row.ok,
          replay: replay || undefined,
          matches: matches == null ? undefined : !!matches,
        }),
  }
  const body = row.body || row.summary || ''
  const text = detail ? body.slice(offset, offset + 1800) : clipTokens(body, auto ? 94 : 178)
  return {
    ...item,
    text,
    ...(detail ? { offset } : {}),
    ...(offset + text.length < body.length ? { next: detail ? offset + text.length : 0 } : {}),
  }
}
const open = r => !withheld([r.subject, r.title, r.body, r.experiment, r.summary].filter(Boolean).join('\n'))
const notice =
  'Goodhell 已公开研究。观点和实验摘要可讨论，勿把他人工作当作个人经历、独立证据或原文阅读。record 可查详情。'
export function published(
  s,
  actor,
  { query = '', record, offset = 0, before, topic: subjectId, mine = false } = {},
  auto = false,
) {
  const out = { notice, items: [] }
  if (researchDenied(s.disabledTools(actor)) || !s.person(actor)) return out
  const filters = [],
    params = []
  if (record) {
    filters.push('e.id=?')
    params.push(record)
  }
  if (before) {
    filters.push('e.id<?')
    params.push(before)
  }
  if (subjectId) {
    filters.push('e.topic=?')
    params.push(subjectId)
  }
  if (mine) {
    filters.push('e.actor=?')
    params.push(actor)
  }
  const cue = topic(query)
  const focus = cue.focus || cue.key
  if (auto && (cue.casual || focus.length < 2 || withheld(query))) return out
  const generic =
    /(?:研究室|课题|研究|实验|论文).{0,9}(?:结果|结论|进展|怎样|怎么样|什么|做到哪|做了啥|收获|忙啥|感想)|(?:你|你们).{0,8}(?:在研究什么|研究过什么|做过.{0,4}实验|最近的研究)|研究成果/.test(
      cue.key,
    )
  const score = matchWords(focus)
  const phrases = new Set(
    Array.from({ length: Math.max(0, focus.length - 3) }, (_, i) => focus.slice(i, i + 4)).filter(
      x =>
        /^[\p{Script=Han}]{4}$/u.test(x) &&
        !['研究进展', '最近研究', '这个实验', '你们觉得', '这个问题'].includes(x),
    ),
  )
  const sql = select + filters.map(k => ' AND ' + k).join('') + ' ORDER BY e.id DESC'
  const rows = []
  if (record) {
    const r = s.one(sql, ...params)
    if (r && open(r)) out.items.push(preview(r, actor, false, offset, true))
    return out
  }
  // Explicit lookup covers older work as well. Automatic recall is deliberately
  // bounded and yields its space to current conversation under token pressure.
  let scanned = 0
  const result = s.db.prepare(sql + (auto ? ' LIMIT 256' : '')).iterate(...params)
  for (const r of result) {
    if (!open(r)) continue
    const header = [r.subject, r.author, r.title || r.experiment].join(' ')
    const all = header + ' ' + (r.body || r.summary || '')
    const titleScore = score(header),
      overlap = score(all)
    const own = r.actor === actor
    let weight = focus ? Math.max(titleScore * 1.25, overlap) : 1
    if (phrases.size && weight < 0.41) {
      const title = norm(header)
      for (let i = 0; i + 4 <= title.length; i++)
        if (phrases.has(title.slice(i, i + 4))) {
          weight += 0.42
          break
        }
    }
    if (focus && norm(all).includes(focus)) weight += 1
    if (generic && own) weight += 0.76
    if (focus && weight < (auto ? 0.41 : 0.23)) continue
    if (auto && focus.length <= 3 && !norm(header).includes(focus)) continue
    if (own) weight += 0.07
    if (r.newer) weight -= 0.24
    rows.push({ r, weight })
    if (!auto && ++scanned >= 48) break
  }
  if (auto) rows.sort((a, b) => b.weight - a.weight || b.r.record - a.r.record)
  const take = auto ? 2 : 5
  out.items = rows.slice(0, take).map(({ r }) => preview(r, actor, auto))
  if (!auto && rows.length > take) out.before = out.items.at(-1).record
  return out
}
export function autoResearch(plan, input) {
  const { s, c, book, options } = plan
  if (
    !input ||
    options.blind ||
    c.pair ||
    c.job ||
    book.protect ||
    options.idle ||
    options.selection === null ||
    options.reviewAt != null
  )
    return []
  if (
    s.room(c.room)?.kind === 'direct' &&
    s.one('SELECT kind FROM ctx_direct WHERE seq=? AND actor=?', c.anchor, c.actor)?.kind === 'off'
  )
    return []
  return published(s, c.actor, { query: input }, true).items
}
export function researchText(rows) {
  return rows?.length ? notice + ' ' + JSON.stringify(rows) : ''
}
export function checkPublic(s, actor, rows) {
  if (!rows?.length) return
  check(!researchDenied(s.disabledTools(actor)), '公开研究查阅权限已变化。')
  for (const item of rows) {
    const live = s.one(select + ' AND e.id=?', item.record)
    // Later additions do not invalidate a factual, dated excerpt.
    check(
      live && open(live) && live.topic === item.topic && live.ref === (item.entry || item.trial),
      '研究成果可见范围已变化。',
    )
  }
}
