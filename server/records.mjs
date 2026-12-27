import { z } from 'zod'
import { check } from './store.mjs'

// Owner-only timeline search. No cross-room quoted text, memory, private
// workspace or model context is joined into this index.
const cursor = z.coerce.number().int().positive().safe()
const filters = z.object({
  q: z.string().trim().max(150).default(''),
  kind: z.enum(['all', 'images', 'work', 'links', 'stars']).default('all'),
  sender: z
    .string()
    .regex(/^[a-z0-9_-]{1,60}$/)
    .optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  order: z.enum(['asc', 'desc']).default('desc'),
  before: cursor.optional(),
  limit: cursor.max(100).default(48),
})
function midnight(value, extra = 0) {
  const d = new Date(value + 'T00:00:00')
  d.setDate(d.getDate() + extra)
  return d.getTime()
}
export function records(store, room, query) {
  const { q, kind, sender, from, to, before, limit, order } = filters.parse(query)
  check(!from || !to || to >= from, '结束日期不能早于开始日期。')
  const where = ['m.room=?']
  const args = [room.id]
  function condition(sql, ...values) {
    where.push(sql)
    args.push(...values)
  }
  if (sender) condition('m.sender=?', sender)
  if (from) condition('m.created>=?', midnight(from))
  if (to) condition('m.created<?', midnight(to, 1))
  if (kind === 'images') condition("coalesce(m.pic,'')<>''")
  if (kind === 'links')
    condition(
      "(instr(lower(m.body),'https://')>0 OR instr(lower(m.body),'http://')>0 OR instr(lower(m.body),'www.')>0)",
    )
  if (kind === 'stars') condition('m.star=1')
  const work =
    "EXISTS(SELECT 1 FROM work_items w WHERE w.room=m.room AND w.shared=1 AND w.seq=m.seq AND w.ok=1 AND w.kind<>'answer')"
  if (kind === 'work') condition("(m.event='work' OR " + work + ')')
  const terms = [...new Set(q.split(/\s+/u).filter(Boolean))]
  check(terms.length <= 12, '一次最多搜索 12 个关键词。')
  for (const term of terms) condition("instr(lower(m.body || ' ' || m.picAlt),lower(?))>0", term)
  const clause = ' FROM messages m WHERE ' + where.join(' AND ')
  const total = store.one('SELECT count(*) AS n' + clause, ...args).n
  const rows = store.all(
    'SELECT m.seq,m.sender,m.created,m.body,m.pic,m.picAlt,m.event,m.star,' +
      work +
      ' AS material' +
      clause +
      (before ? (order === 'asc' ? ' AND m.seq>?' : ' AND m.seq<?') : '') +
      ' ORDER BY m.seq ' +
      (order === 'asc' ? 'ASC' : 'DESC') +
      ' LIMIT ?',
    ...args,
    ...(before ? [before] : []),
    limit + 1,
  )
  const senders = store
    .all('SELECT DISTINCT sender FROM messages WHERE room=?', room.id)
    .map(row => row.sender)
  return { rows: rows.slice(0, limit), total, more: rows.length > limit, senders }
}
