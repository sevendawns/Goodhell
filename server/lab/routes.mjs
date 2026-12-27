import { z } from 'zod'
import { withActivity } from './activity.mjs'
import { check } from '../store.mjs'
import {
  atomic,
  event,
  addPeople,
  changePeople,
  createLab,
  createTopic,
  id,
  redirectTopic,
  removePeople,
  requireLab,
  requireTopic,
  requireWriter,
  text,
} from './core.mjs'
import { budget, defaultWriter } from './limits.mjs'
import { reflectionState } from './reflections.mjs'
import { feed, plan, publish, tasksFor } from './board.mjs'
import {
  addDocument,
  annotate,
  documentInfo,
  findDocuments,
  labelDocument,
  original,
  passage,
  prepareIndex,
  publicDoc,
  readerLists,
  recentReads,
} from './library.mjs'
import { getTrial, runTrial } from './trials.mjs'
import { entries, exportData, saveReport } from './report.mjs'
import { briefList, readBrief } from './briefs.mjs'
import { annotationRecord, entryInfo, meetingRecord, recordList, related, taskHistory } from './records.mjs'
import { adopt, leads } from './watch.mjs'
import { command, roster } from './control.mjs'

const num = z.coerce.number().int().min(1).safe()
const number = x => num.parse(x)
import { configureSpace, spaceInfo, published } from './files.mjs'
const panels = z
  .enum(['overview', 'library', 'findings', 'tasks', 'experiments', 'reports', 'budget', 'environment'])
  .optional()
// Existing local integrations receive a full snapshot. The desktop only
// needs one panel plus the common header and permission/budget state.
export function dashboard(s, topic, panel) {
  const need = (...keys) => !panel || keys.includes(panel)
  const t = requireTopic(s, topic)
  const r = s.room(t.room)
  const b = budget(s, t)
  const trials = need('experiments')
    ? s.all(
        `SELECT id,title,actor,created,ok,replay,matches,summary,substr(output,1,380) preview
    FROM lab_trials WHERE topic=? AND private=0 ORDER BY id DESC LIMIT 100`,
        topic,
      )
    : []
  const docs = need('library')
    ? s.all(
        `SELECT d.* FROM lab_sources a JOIN lab_documents d ON a.doc=d.id
    WHERE a.topic=? AND d.lab=? ORDER BY a.created DESC LIMIT 150`,
        topic,
        t.lab,
      )
    : []
  const read = readerLists(s, t, docs)
  const documents = docs.map(d => ({ ...publicDoc(d), readers: read.get(d.id) || [] }))
  const picks =
    panel === 'tasks'
      ? {
          entries: s.all('SELECT id,title FROM lab_entries WHERE topic=? ORDER BY id DESC LIMIT 150', topic),
        }
      : panel === 'findings'
        ? {
            trials: s.all(
              'SELECT id,title FROM lab_trials WHERE topic=? AND private=0 ORDER BY id DESC LIMIT 100',
              topic,
            ),
            documents: s.all(
              'SELECT d.id,d.title FROM lab_sources a JOIN lab_documents d ON a.doc=d.id WHERE a.topic=? AND d.lab=? ORDER BY a.created DESC LIMIT 150',
              topic,
              t.lab,
            ),
          }
        : undefined
  const scope = need('budget')
    ? ''
    : panel === 'overview'
      ? ' AND x.id IN (SELECT max(id) FROM lab_turns WHERE batch=? GROUP BY actor)'
      : ' AND x.batch=? AND x.ended IS NULL'
  const turns = s.all(
    `SELECT x.*,r.status,r.steps,r.requests,r.model,r.detail,r.provider,
      (SELECT tool FROM agent_calls WHERE run=x.run ORDER BY id DESC LIMIT 1) tool
    FROM lab_turns x LEFT JOIN agent_runs r ON r.id=x.run JOIN lab_runs b ON x.batch=b.id WHERE b.topic=?
    ${scope} ORDER BY x.id DESC LIMIT 100`,
    topic,
    ...(scope ? [b?.id || 0] : []),
  )
  const tasks = need('overview', 'tasks', 'findings') ? tasksFor(s, t) : []
  return {
    ...(picks && { picks }),
    topic: t,
    members: r.members,
    preferredWriter: b?.writerSet
      ? ''
      : defaultWriter(
          s,
          r.members.map(actor => ({ actor })),
        ),
    space: spaceInfo(s, topic),
    budget: b,
    adjustments:
      need('budget') && b
        ? s.all(
            'SELECT id,created,summary FROM lab_settings WHERE batch=? AND previous IS NOT NULL ORDER BY id DESC LIMIT 30',
            b.id,
          )
        : [],
    reflections: need('overview') && b?.ended ? reflectionState(s, b.id) : [],
    tasks,
    turns,
    documents,
    trials,
    reads: need('overview') ? recentReads(s, t) : [],
    websites: need('findings')
      ? s.all(
          `SELECT v.id,v.title FROM web_versions v JOIN web_cards c ON c.id=v.card
                    WHERE c.room=? AND c.project=? AND c.scope='board' ORDER BY v.id DESC LIMIT 100`,
          t.room,
          t.project,
        )
      : [],
    counts: s.one(
      `SELECT (SELECT count(*) FROM lab_entries WHERE topic=$t) entries,
     (SELECT count(*) FROM lab_sources WHERE topic=$t) documents,
     (SELECT count(*) FROM lab_leads l WHERE l.topic=$t AND NOT EXISTS(
        SELECT 1 FROM lab_documents d JOIN lab_sources a ON a.doc=d.id WHERE a.topic=l.topic AND d.doi=l.doi)) leads,
     (SELECT count(*) FROM lab_trials WHERE topic=$t AND private=0 AND ok=1) experiments,
     (SELECT count(*) FROM lab_trials WHERE topic=$t AND private=0) trials,
     (SELECT count(*) FROM lab_meetings WHERE topic=$t) meetings,
     (SELECT count(*) FROM lab_reports WHERE topic=$t) reports,
     (SELECT count(*) FROM lab_events WHERE topic=$t AND kind NOT IN ('basis','chat')) events`,
      { $t: topic },
    ),
    events: need('overview') ? feed(s, t, 'me', { limit: 100, publicOnly: true }) : [],
    openings: s.all('SELECT actor,created FROM lab_openings WHERE topic=?', topic),
    entries: need('findings') ? entries(s, t, 150) : [],
    comments: need('findings')
      ? s.all('SELECT * FROM lab_annotations WHERE topic=? ORDER BY id DESC LIMIT 100', topic)
      : [],
    briefs: need('reports', 'overview') ? briefList(s, t, b) : [],
    reports: need('reports')
      ? s.all(
          'SELECT id,batch,title,created FROM lab_reports WHERE topic=? ORDER BY id DESC LIMIT 100',
          topic,
        )
      : [],
    meetings: need('tasks', 'findings')
      ? s.all('SELECT * FROM lab_meetings WHERE topic=? ORDER BY id DESC LIMIT 100', topic)
      : [],
    files: need('experiments', 'findings')
      ? s.all(
          'SELECT id,actor,name,version,updated FROM agent_files WHERE project=? ORDER BY updated DESC LIMIT 100',
          t.project,
        )
      : [],
    chat: need('overview') ? withActivity(s, t.room, s.history(t.room, undefined, 45)) : [],
  }
}
// Local owner routes use the same exact host, origin, JSON and X-Weizuo gate
// as the desktop app. No agent ticket can be exchanged for owner controls.
export function mountLab({ store: s, post, get, notify, runner, chat, signal }) {
  const current = (topic, panel) => {
    const view = dashboard(s, topic, panel)
    runner.explainQueue?.(view.topic, view.budget)
    return { ...view, clients: runner.clients?.list(topic) || [] }
  }
  function change(label, fn) {
    post('lab/' + label, async b => {
      const result = await fn(b)
      if (!s.closed) {
        if (
          b.topic &&
          ['goal', 'finding', 'plan', 'document', 'annotation', 'file', 'trial', 'adopt'].includes(label)
        )
          runner.wake(b.topic)
        runner.poke()
        notify()
      }
      return result
    })
  }
  get('lab', q => {
    const labs = s.all('SELECT id FROM labs ORDER BY id').map(x => requireLab(s, x.id))
    const topics = s.all(`SELECT t.id,t.lab,t.title,t.state,t.room,t.parent,t.updated,t.stage,t.current,
      (SELECT count(*) FROM lab_turns x WHERE x.batch=t.current AND x.ended IS NULL) active
      FROM lab_topics t ORDER BY t.updated DESC,t.id DESC`)
    return { labs, topics, ...(q.topic ? { current: current(number(q.topic), panels.parse(q.panel)) } : {}) }
  })
  get('lab/topic', q => current(number(q.topic)))
  change('client', b => runner.clients.issue(b))
  change('disconnect', b => runner.clients.revoke(b))
  get('lab/shared', q => {
    const t = requireTopic(s, number(q.topic))
    const { bytes, ...info } = published(s, t.id, number(q.file), q.path)
    return { ...info, ...(bytes && { data: bytes.toString('base64') }) }
  })
  change('space', b => {
    check(![...runner.active.values()].some(x => x.topic === b.topic), '正在收尾，请稍后再改目录授权。')
    return configureSpace(s, b)
  })
  get('lab/actors', () => roster(s))
  post('lab/command', b => command({ s, runner, notify, chat }, b))
  const cursor = q => (q.before ? number(q.before) : undefined)
  get('lab/records', q =>
    recordList(s, number(q.topic), 'me', {
      kind: q.kind,
      query: q.query,
      before: cursor(q),
      author: q.author,
      target: q.target ? number(q.target) : undefined,
      category: q.category,
    }),
  )
  get('lab/related', q => related(s, requireTopic(s, number(q.topic)), q.kind, number(q.id), cursor(q)))
  get('lab/history', q =>
    taskHistory(s, requireTopic(s, number(q.topic)), number(q.id), { before: cursor(q) }),
  )
  get('lab/entry', q => entryInfo(s, requireTopic(s, number(q.topic)), number(q.id)))
  get('lab/annotation', q => annotationRecord(s, requireTopic(s, number(q.topic)), number(q.id)))
  get('lab/meeting', q => meetingRecord(s, requireTopic(s, number(q.topic)), number(q.id)))
  change('create', b => createLab(s, b))
  change('invite', b => addPeople(s, b.lab, b.members))
  change('remove-members', b => removePeople(s, b.lab, b.members))
  change('topic', b => createTopic(s, b))
  change('members', b => changePeople(s, b.topic, b.members))
  change('goal', b => {
    const m = redirectTopic(s, b.topic, b.goal)
    chat.hub.push(m)
    return m
  })
  change('start', b => runner.start(b))
  post('lab/preview-revise', b => runner.previewEdit(b))
  change('revise', b => runner.revise(b))
  change('control', b => runner.control(id.parse(b.topic), b.action, b.action === 'resume' ? b : undefined))
  change('member', b => runner.member(b))
  change('unwatch', b => runner.papers.cancel(id.parse(b.topic)))
  change('adopt', b => adopt(s, b.topic, 'me', b.lead, { signal }))
  get('lab/leads', q => leads(s, requireTopic(s, number(q.topic)), { before: cursor(q) }))
  change('finding', b => publish(s, b.topic, 'me', b.input))
  change('plan', b => plan(s, b.topic, 'me', b.input))
  change('document', b => {
    const data = b.data
      ? Buffer.from(
          z
            .string()
            .max(25165824)
            .regex(/^[a-z0-9+/]+={0,2}$/i)
            .parse(b.data),
          'base64',
        )
      : undefined
    check(!b.download || (!data && b.existing), '请单独选择原件上传或指定公开预印本。')
    return addDocument(s, b.topic, 'me', b.input, {
      bytes: data,
      signal,
      existing: b.existing ? id.parse(b.existing) : undefined,
      download: b.download === true,
    })
  })
  change('annotation', b => annotate(s, b.topic, 'me', b.input))
  change('metadata', b => labelDocument(s, b.topic, b.input))
  post('lab/search', b => findDocuments(s, b.topic, 'me', b.input, { guard: () => signal.throwIfAborted() }))
  post('lab/index', b => prepareIndex(s, b.topic, b.scope, { guard: () => signal.throwIfAborted() }))
  get('lab/book', q => documentInfo(s, requireTopic(s, number(q.topic)), number(q.doc), 'me'))
  get('lab/original', q => {
    const bytes = original(s, requireTopic(s, number(q.topic)), number(q.doc))
    return { data: Buffer.from(bytes).toString('base64') }
  })
  post('lab/read', b => passage(s, b.topic, 'me', b.input, { signal }))
  change('trial', b => {
    check(!b.input?.private, '负责人提交的实验会共享到课题。')
    return runTrial(s, b.topic, 'me', b.input, { signal })
  })
  get('lab/trial', q => getTrial(s, requireTopic(s, number(q.topic)), 'me', number(q.id)))
  change('file', b => {
    const name = z
      .string()
      .trim()
      .min(1)
      .max(96)
      .regex(/^[\p{L}\p{N}_][\p{L}\p{N}_. \-]*$/u)
      .parse(b.name)
    const body = text(24000).parse(b.body)
    const t = requireWriter(s, b.topic)
    return atomic(s, () => {
      const now = Date.now()
      check(
        !s.one("SELECT 1 FROM agent_files WHERE project=? AND actor='me' AND name=?", t.project, name),
        '文件已存在，请选择新名称。',
      )
      const n = s.run(
        "INSERT INTO agent_files(actor,project,name,body,updated) VALUES('me',?,?,?,?)",
        t.project,
        name,
        body,
        now,
      ).lastInsertRowid
      s.run('INSERT INTO lab_versions VALUES(?,?,1,?,?)', t.id, n, body, now)
      event(s, t, 'me', 'file', '负责人提交了成果 ' + name, { ref: n, gain: true, attention: 2 })
      return { file: n }
    })
  })
  get('lab/file', q => {
    const t = requireTopic(s, number(q.topic))
    const row = s.one(
      'SELECT * FROM lab_versions WHERE topic=? AND file=? AND version=?',
      t.id,
      number(q.file),
      number(q.version),
    )
    check(row, '找不到该版本。')
    return row
  })
  change('report', b => saveReport(s, id.parse(b.topic), b.final ? '结题报告' : '阶段报告'))
  change('brief', b => runner.briefs.manual(b))
  change('stop-brief', b => {
    const t = requireTopic(s, id.parse(b.topic))
    const batch = id.parse(b.batch)
    check(s.one('SELECT 1 FROM lab_runs WHERE id=? AND topic=?', batch, t.id), '找不到该轮次。')
    runner.briefs.stop({ room: t.room, batch })
    return { batch }
  })
  get('lab/brief', q => readBrief(s, number(q.topic), number(q.batch)))
  get('lab/report', q => {
    const row = s.one('SELECT * FROM lab_reports WHERE id=? AND topic=?', number(q.id), number(q.topic))
    check(row, '找不到该报告。')
    return row
  })
  get('lab/export', q => exportData(s, number(q.topic), q.format))
}
