// Search the full authorized history *before* slicing, with a stable ID cursor.
// A turn ID never doubles as a handle for an experiment, task, or document.
import { z } from 'zod'
import { check } from '../store.mjs'
import { evidence, feed, getEntry } from './board.mjs'
import { id, requireTopic } from './core.mjs'

const catalogs = {
  entry: {
    from: 'lab_entries',
    fields: 'id,title,kind,status,previous,certainty,substr(body,1,240) summary,actor,created',
    terms: ['title', 'body', 'reason', 'certainty', 'status', 'kind'],
  },
  task: {
    from: 'agent_tasks',
    where: 'project=?',
    fields: 'id,title,status,assignee,reviewer,creator,updated',
    terms: ['title', 'result', 'review'],
  },
  trial: {
    from: 'lab_trials',
    where: 'topic=? AND private=0',
    fields: 'id,title,actor,ok,replay,matches,substr(summary,1,180) summary,created',
    terms: ['title', 'summary', 'code', 'output'],
  },
  private: {
    from: 'lab_trials',
    where: 'topic=? AND private=1 AND actor=?',
    fields: 'id,title,actor,ok,replay,matches,substr(summary,1,180) summary,created',
    terms: ['title', 'summary', 'code', 'output'],
  },
  meeting: {
    from: 'lab_meetings',
    fields: 'id,actor,start,closed,recorder,substr(agenda,1,300) agenda,substr(minutes,1,290) minutes',
    terms: ['agenda', 'minutes'],
  },
  annotation: {
    from: 'lab_annotations',
    fields: 'id,doc,actor,page,kind,substr(body,1,360) body,cites,created',
    terms: ['body', 'kind'],
  },
  file: {
    from: 'agent_files',
    where: 'project=?',
    fields: 'id,name,version,actor,updated',
    terms: ['name', 'body'],
  },
  report: {
    from: 'lab_reports',
    fields: 'id,title,batch,created',
    terms: ['title', 'body'],
  },
}
const params = z.strictObject({
  before: id.optional(),
  query: z.string().trim().max(100).default(''),
  author: z.string().max(60).optional(),
  kind: z.enum([...Object.keys(catalogs), 'event']),
  category: z.string().max(30).optional(),
  target: id.optional(),
})
export function recordList(s, topic, actor, input) {
  const t = requireTopic(s, topic, actor)
  const { kind, query, author, before = Number.MAX_SAFE_INTEGER, category, target } = params.parse(input)
  const owner = actor === 'me',
    limit = owner ? 25 : 10
  check(owner ? kind !== 'private' : t.stage === 'free' && kind !== 'report', '无此范围权限。')
  if (kind === 'event') {
    const rows = feed(s, t, actor, { before, limit: limit + 1, query, author, publicOnly: owner })
    return page(rows, limit)
  }
  const { from, where = 'topic=?', terms, fields } = catalogs[kind]
  const values = [where === 'project=?' ? t.project : t.id]
  if (kind === 'private') values.push(actor)
  const filters = [where, 'id<?']
  values.push(before)
  if (author && kind !== 'report') {
    filters.push(kind === 'task' ? 'creator=?' : 'actor=?')
    values.push(author)
  }
  if (category && ['entry', 'annotation'].includes(kind)) {
    filters.push('kind=?')
    values.push(category)
  }
  if (target && kind === 'annotation') {
    filters.push('doc=?')
    values.push(target)
  }
  if (query) {
    filters.push('(' + terms.map(k => 'instr(lower(' + k + '),lower(?))>0').join(' OR ') + ')')
    values.push(...terms.map(() => query))
  }
  const rows = s.all(
    'SELECT ' + fields + ' FROM ' + from + ' WHERE ' + filters.join(' AND ') + ' ORDER BY id DESC LIMIT ?',
    ...values,
    limit + 1,
  )
  return page(rows, limit)
}
function page(rows, limit) {
  const items = rows.slice(0, limit)
  return { items, ...(rows.length > limit ? { before: items.at(-1).id } : {}) }
}
export function taskHistory(s, t, task, options = {}) {
  check(
    s.one('SELECT 1 FROM agent_tasks WHERE project=? AND id=?', t.project, id.parse(task)),
    '任务不在当前项目。',
  )
  const { before = Number.MAX_SAFE_INTEGER, limit = 12 } = options
  return page(
    s.all(
      'SELECT * FROM lab_task_history WHERE topic=? AND task=? AND id<? ORDER BY id DESC LIMIT ?',
      t.id,
      task,
      before,
      limit + 1,
    ),
    limit,
  )
}
export function annotationRecord(s, t, n) {
  const row = s.one('SELECT * FROM lab_annotations WHERE id=? AND topic=?', id.parse(n), t.id)
  check(row, '本课题没有该批注。请用 lab_board 的「批注」编号，或直接使用批注动态的 open。')
  return row
}
export function meetingRecord(s, t, n) {
  const row = s.one('SELECT * FROM lab_meetings WHERE id=? AND topic=?', id.parse(n), t.id)
  check(row, '本课题没有该组会。')
  return row
}
export function related(s, t, kind, target, before = Number.MAX_SAFE_INTEGER, limit = 16) {
  check(
    ['entry', 'trial', 'doc', 'annotation', 'file', 'meeting', 'task', 'message', 'web'].includes(kind),
    '不支持的关系。',
  )
  const rows = s.all(
    `SELECT e.id,e.title,e.kind,e.status,e.actor,e.previous,e.created,
      group_concat(DISTINCT l.relation) relation FROM lab_links l JOIN lab_entries e ON e.id=l.entry
      WHERE l.kind=? AND l.target=? AND e.topic=? AND e.id<? GROUP BY e.id ORDER BY e.id DESC LIMIT ?`,
    kind,
    id.parse(target),
    t.id,
    id.parse(before),
    limit + 1,
  )
  return page(rows, limit)
}
export function entryInfo(s, t, n) {
  const entry = getEntry(s, t, n)
  const rows = evidence(s, t, [n])
  return { ...entry, ...rows.get(n) }
}
