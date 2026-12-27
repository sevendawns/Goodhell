import { z } from 'zod'
import { check } from '../store.mjs'
import {
  atomic,
  createTopic,
  event,
  hash,
  id,
  norm,
  personId,
  requireTopic,
  requireWriter,
  roleName,
  text,
} from './core.mjs'
import { documentFor, requirePage } from './library.mjs'
import { sourceScope, sourceVersion } from '../public-sources.mjs'

export const findingKinds = ['想法', '问题', '假说', '证据', '反例', '结论', '方向', '决策', '分歧', '成果']
export const certainties = ['事实', '推断', '假设', '价值判断', '未知']
export const statuses = ['待验证', '部分支持', '支持', '有争议', '修正', '搁置', '否定', '已解决']
export const refSchema = z.strictObject({
  kind: z.enum(['entry', 'doc', 'annotation', 'trial', 'task', 'file', 'meeting', 'message', 'web']),
  target: id,
  page: z.number().int().min(0).safe().optional(),
  relation: z.enum(['支持', '反驳', '检验', '启发', '引用', '修正', '质疑', '补充']).default('引用'),
})
export const findingInput = z.strictObject({
  kind: z.enum(findingKinds),
  title: text(160),
  body: text(8000),
  certainty: z.enum(certainties).default('假设'),
  status: z.enum(statuses).default('待验证'),
  previous: id.optional(),
  reason: text(600).optional(),
  links: z.array(refSchema).max(18).default([]),
  invite: text(60).describe('仅填一个现有研究员的准确名字，可省略。邀请正文另用 lab_plan。').optional(),
})
export const planInput = z.strictObject({
  action: z.enum(['task', 'branch', 'meet', 'minutes', 'invite']),
  title: text(240),
  body: text(3000).optional(),
  parent: id.optional(),
  entry: id.optional(),
  member: text(60).describe('研究员姓名').optional(),
  members: z.array(text(60)).max(23).describe('邀请多人请分别填写每位的姓名').optional(),
  explore: z.boolean().optional(),
  meeting: id.optional(),
  tasks: z.array(text(240)).max(6).optional(),
})
export const noteInput = z.strictObject({
  kind: z.enum(['笔记', '阅读', '计划', '待办', '尝试', '想法', '完成', '查看']).default('查看'),
  text: text(2400).optional(),
  note: id.optional(),
  offset: z.number().int().min(0).max(10000).optional(),
})
export const getEntry = (s, t, n) => {
  const row = s.one('SELECT * FROM lab_entries WHERE topic=? AND id=?', t.id, id.parse(n))
  check(row, '本课题找不到该条目。请用 lab_board 的「观点」编号或动态中的 open.id，不要使用动态序号。')
  return { ...row, links: s.all('SELECT kind,target,page,relation FROM lab_links WHERE entry=?', n) }
}
function task(s, t, n) {
  const row = s.one('SELECT * FROM agent_tasks WHERE id=? AND project=?', id.parse(n), t.project)
  check(row, '该任务不属于本课题。')
  return row
}
export function tasksFor(s, t) {
  return s.all(
    `SELECT a.*,b.parent,b.entry,b.meeting,b.invite,b.explore FROM agent_tasks a LEFT JOIN lab_assignments b ON b.task=a.id
    WHERE a.project=? ORDER BY CASE a.status WHEN 'review' THEN 1 WHEN 'working' THEN 2 WHEN 'open' THEN 3 ELSE 4 END,a.updated DESC,a.id DESC`,
    t.project,
  )
}
function newTask(
  s,
  t,
  actor,
  title,
  { parent = null, entry = null, meeting = null, invite = '', explore = false } = {},
) {
  if (parent) task(s, t, parent)
  if (entry) getEntry(s, t, entry)
  const old = s.one(
    "SELECT id FROM agent_tasks WHERE project=? AND title=? AND status IN ('open','working','review')",
    t.project,
    title,
  )
  if (old) return { task: old.id, duplicate: true }
  const now = Date.now()
  const n = s.run(
    'INSERT INTO agent_tasks(project,creator,title,updated) VALUES(?,?,?,?)',
    t.project,
    actor,
    title,
    now,
  ).lastInsertRowid
  s.run(
    'INSERT INTO lab_assignments(task,topic,parent,entry,invite,explore,meeting,created) VALUES(?,?,?,?,?,?,?,?)',
    n,
    t.id,
    parent,
    entry,
    invite,
    +explore,
    meeting,
    now,
  )
  event(s, t, actor, 'task', title + (invite ? ' · 邀请 ' + roleName(s, invite) : ''), {
    ref: n,
    invite,
    attention: 2,
  })
  return { task: n }
}
function checkRef(s, t, actor, { kind, target: n, page }) {
  check(
    !page || ['doc', 'file', 'web'].includes(kind),
    '文献可填页码，成果文件可指定版本，网页可标注片段起点。',
  )
  switch (kind) {
    case 'web': {
      const snap = sourceVersion(sourceScope(s, s.room(t.room), actor, t.project), n)
      const lo = (page || 1) - 1
      check(lo < snap.total, '超出该网页快照长度。')
      check(
        actor === 'me' ||
          s.one('SELECT 1 FROM web_visits WHERE snapshot=? AND actor=? AND lo<=? AND hi>?', n, actor, lo, lo),
        '请先用 read_source 取回要引用的快照片段。仅看过他人转述时引用对应观点或消息。',
      )
      return snap
    }
    case 'entry':
      return getEntry(s, t, n)
    case 'task':
      return task(s, t, n)
    case 'doc': {
      const doc = documentFor(s, t, n)
      check(s.one('SELECT 1 FROM lab_sources WHERE topic=? AND doc=?', t.id, n), '请先将文献关联到该课题。')
      check((page || 0) <= doc.pages, '引用页超出原件。')
      requirePage(s, n, actor, page)
      return doc
    }
    case 'trial':
      check(
        s.one('SELECT 1 FROM lab_trials WHERE id=? AND topic=? AND private=0', n, t.id),
        '实验未共享或不属于该课题。',
      )
      break
    case 'annotation':
      check(
        s.one('SELECT 1 FROM lab_annotations WHERE id=? AND topic=?', n, t.id),
        '本课题没有该批注。请从 lab_board 的「批注」查找编号。',
      )
      break
    case 'meeting':
      check(s.one('SELECT 1 FROM lab_meetings WHERE id=? AND topic=?', n, t.id), '本课题没有该组会。')
      break
    case 'file': {
      const f = s.one('SELECT version FROM agent_files WHERE id=? AND project=?', n, t.project)
      check(
        f &&
          s.one(
            'SELECT 1 FROM lab_versions WHERE topic=? AND file=? AND version=?',
            t.id,
            n,
            page || f.version,
          ),
        '只能引用当前项目中已共享的文件版本。',
      )
      return f
    }
    case 'message':
      check(
        s.message(t.room, n) && (actor === 'me' || n > s.room(t.room).joined[actor]),
        '当前看不到这条消息。',
      )
      break
  }
}
export function publish(
  s,
  topic,
  actor,
  input,
  { internal = false, canCreate = true, canInvite = true } = {},
) {
  const a = findingInput.parse(input)
  return atomic(s, () => {
    const t = requireWriter(s, topic, actor)
    check(internal || actor === 'me' || t.stage === 'free', '请先提交独立开题。')
    const invite = a.invite ? personId(s, s.room(t.room), a.invite) : ''
    const links = [...a.links]
    // Reports encode an unpaged link as page=0. Reusing a returned
    // reference must not add a fictitious PDF page or change its identity.
    for (const x of links) if (x.page === 0) delete x.page
    if (a.previous) {
      getEntry(s, t, a.previous)
      check(a.reason, '请记录修订原因。')
      if (!links.some(x => x.kind === 'entry' && x.target === a.previous))
        links.push({ kind: 'entry', target: a.previous, relation: '修正' })
    }
    const digest = hash(
      JSON.stringify([
        a.kind,
        a.status,
        a.certainty,
        norm(a.title),
        norm(a.body),
        a.previous,
        links,
        a.reason,
      ]),
    )
    const dupe = s.one(
      'SELECT id FROM lab_entries WHERE topic=? AND actor=? AND digest=?',
      topic,
      actor,
      digest,
    )
    if (dupe) return { entry: dupe.id, duplicate: true }
    const refs = new Set()
    for (const x of links) {
      const r = checkRef(s, t, actor, x)
      if (x.kind === 'file' && !x.page) x.page = r.version
      if (x.kind === 'web' && !x.page) x.page = 1
      const k = JSON.stringify([x.kind, x.target, x.page, x.relation])
      check(!refs.has(k), '存在相同引用。')
      refs.add(k)
    }
    const n = s.run(
      `INSERT INTO lab_entries(topic,actor,kind,certainty,status,title,body,previous,reason,digest,created)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      topic,
      actor,
      a.kind,
      a.certainty,
      a.status,
      a.title,
      a.body,
      a.previous ?? null,
      a.reason || '',
      digest,
      Date.now(),
    ).lastInsertRowid
    for (const x of links)
      s.run('INSERT INTO lab_links VALUES(?,?,?,?,?)', n, x.kind, x.target, x.page || 0, x.relation)
    const challenge =
      a.kind === '反例' || a.status === '否定' || links.some(x => ['反驳', '质疑'].includes(x.relation))
    const sources = roots(s, t, n)
    const actual = sources.filter(x => x.verified)
    const progress = !!actual.length && ['证据', '结论', '反例', '成果'].includes(a.kind)
    event(s, t, actor, 'entry', a.kind + ' · ' + a.title + ' · ' + a.status, {
      ref: n,
      invite,
      attention: challenge || invite ? 2 : 1,
    })
    if (progress)
      for (const root of actual) {
        event(s, t, actor, 'basis', '已关联原始资料', {
          ref: n,
          gain: true,
          attention: 0,
          key: 'root:' + root.identity,
        })
      }
    let follow
    const newDirection = a.kind === '方向' && a.status !== '搁置'
    if (canCreate && (challenge || newDirection) && a.status !== '已解决') {
      const ref = links.find(x => x.kind === 'entry' && ['反驳', '质疑', '修正'].includes(x.relation))
      const dest = ref ? getEntry(s, t, ref.target).actor : ''
      const invited = invite || (dest !== actor && s.room(t.room).members.includes(dest) ? dest : '')
      follow = newTask(s, t, actor, (challenge ? '重新核验' : '调查新方向') + ' #' + n + ' ' + a.title, {
        entry: n,
        invite: canInvite ? invited : '',
      })
    }
    return {
      entry: n,
      followUp: follow?.task,
      bases: actual.length,
      notice: challenge ? '异议已保留。需由成员结合依据确认、修正或撤回原判断。' : '观点与材料分别计数。',
    }
  })
}

// Citing peers does not multiply evidence. Always keep the direction of
// each edge in the public graph, including challenges and historical versions.
export function roots(s, t, n) {
  return evidence(s, t, [n]).get(n)?.roots || []
}

// A link may only point to an earlier entry. Resolve these DAG edges once per
// page of results. Do not drop early evidence after an arbitrary depth limit.
// "verified" describes an existing page / successful computation only.
export function evidence(s, t, ids) {
  const done = new Map()
  if (!ids.length) return done
  const rows = s.all(
    `WITH RECURSIVE chain(id) AS (
    SELECT x.id FROM json_each(?) j CROSS JOIN lab_entries x ON x.id=j.value WHERE x.topic=?
    UNION
    SELECT l.target FROM chain c CROSS JOIN lab_links l ON l.entry=c.id
      JOIN lab_entries p ON p.id=c.id JOIN lab_entries x ON x.id=l.target
      WHERE x.topic=? AND l.kind='entry' AND l.target<c.id AND l.target IS NOT p.previous
        AND l.relation IN ('支持','引用','检验','补充')
  )
  SELECT e.id,e.previous,l.kind,l.target,l.page,l.relation,
    a.page notePage,d.id doc,d.doi,d.arxiv,d.digest,d.key,d.pages,d.title docTitle,
    v.id trial,v.ok,v.fingerprint,v.title trialTitle,
    w.url,z.id snapshot,z.title webTitle,z.completeness,z.digest webDigest
    FROM chain c JOIN lab_entries e ON c.id=e.id LEFT JOIN lab_links l ON c.id=l.entry
    LEFT JOIN lab_annotations a ON l.kind='annotation' AND a.id=l.target AND a.topic=?
    LEFT JOIN lab_documents d ON d.id=CASE l.kind WHEN 'doc' THEN l.target WHEN 'annotation' THEN a.doc END AND d.lab=?
    LEFT JOIN lab_trials v ON l.kind='trial' AND v.id=l.target AND v.topic=? AND v.private=0
    LEFT JOIN web_versions z ON l.kind='web' AND l.target=z.id
    LEFT JOIN web_cards w ON z.card=w.id AND w.room=? AND w.project=? AND w.scope='board'
    ORDER BY e.id,l.kind,l.target,l.page,l.relation`,
    JSON.stringify(ids),
    t.id,
    t.id,
    t.id,
    t.lab,
    t.id,
    t.room,
    t.project,
  )
  function add(row, item, relation, direct) {
    const old = row.index.get(item.identity)
    if (!old) {
      const first = { ...item, direct, relations: [relation] }
      row.index.set(item.identity, first)
      row.roots.push(first)
      return
    }
    if (item.verified) old.verified = true
    if (direct) old.direct = true
    if (!old.relations.includes(relation)) old.relations.push(relation)
    for (const k of ['runs', 'pages']) if (item[k]) old[k] = [...new Set([...old[k], ...item[k]])]
    if (item.locations) {
      const union = new Map([...old.locations, ...item.locations].map(x => [x.id + ':' + x.page, x]))
      old.locations = [...union.values()]
    }
  }
  for (const x of rows) {
    if (!done.has(x.id)) done.set(x.id, { links: [], roots: [], index: new Map() })
    const row = done.get(x.id)
    if (!x.kind) continue
    const { kind, target, page, relation } = x
    row.links.push({ kind, target, page, relation })
    if (kind === 'entry') {
      if (target !== x.previous && ['支持', '引用', '检验', '补充'].includes(relation))
        for (const root of done.get(target)?.roots || []) add(row, root, relation, false)
    } else if (x.doc) {
      const p = x.notePage ?? page,
        verified = !!(p && x.pages >= p)
      const identity = 'doc:' + (x.doi || x.arxiv?.replace(/v\d+$/, '') || x.digest || x.key)
      add(
        row,
        {
          identity,
          kind: 'doc',
          id: x.doc,
          title: x.docTitle,
          verified,
          pages: verified ? [p] : [],
          locations: verified ? [{ id: x.doc, page: p }] : [],
        },
        relation,
        true,
      )
    } else if (x.trial) {
      add(
        row,
        {
          identity: 'trial:' + x.fingerprint,
          kind: 'trial',
          id: x.trial,
          title: x.trialTitle,
          verified: !!x.ok,
          runs: [x.trial],
        },
        relation,
        true,
      )
    } else if (x.url) {
      // Multiple agents, offsets, fetches and editions of the same URL
      // describe one source. Summaries are discoverable but not evidence.
      const verified = x.completeness !== '维基百科摘要'
      add(
        row,
        {
          identity: 'web:' + hash(x.url),
          kind: 'web',
          id: x.snapshot,
          title: x.webTitle,
          url: x.url,
          verified,
          locations: [{ id: x.snapshot, page, digest: x.webDigest, completeness: x.completeness }],
        },
        relation,
        true,
      )
    }
  }
  for (const row of done.values()) delete row.index
  return done
}

export function meeting(s, t, actor, agenda, now = Date.now()) {
  const open = s.one('SELECT * FROM lab_meetings WHERE topic=? AND closed IS NULL', t.id)
  if (open) return { meeting: open.id, exists: true, agenda: open.agenda }
  check(t.stage === 'free', '请等独立开题结束再发起组会。')
  const n = s.run(
    'INSERT INTO lab_meetings(topic,actor,agenda,start) VALUES(?,?,?,?)',
    t.id,
    actor,
    agenda,
    now,
  ).lastInsertRowid
  event(s, t, actor, 'meeting', agenda, { ref: n, attention: 2, now })
  return { meeting: n }
}
export function plan(s, topic, actor, input) {
  const a = planInput.parse(input)
  return atomic(s, () => {
    const t = requireWriter(s, topic, actor)
    check(actor === 'me' || t.stage === 'free', '请先完成独立开题。')
    const room = s.room(t.room)
    const invite = a.member ? personId(s, room, a.member) : ''
    switch (a.action) {
      case 'task':
        return newTask(s, t, actor, a.title, {
          parent: a.parent,
          entry: a.entry,
          invite,
          explore: !!a.explore,
        })
      case 'invite': {
        const recipients = [
          ...new Set([
            ...(invite ? [invite] : []),
            ...(a.members || []).map(name => personId(s, room, name)),
          ]),
        ]
        check(recipients.length && !recipients.includes(actor), '请指定其他成员。')
        if (a.parent) task(s, t, a.parent)
        if (a.entry) getEntry(s, t, a.entry)
        const invitations = recipients.map(dest => {
          const ref = event(
            s,
            t,
            actor,
            'invitation',
            a.title + (a.parent ? ' · 任务 #' + a.parent : '') + (a.entry ? ' · 观点 #' + a.entry : ''),
            { attention: 2, invite: dest },
          )
          return { invitation: ref, recipient: roleName(s, dest) }
        })
        return {
          ...(invitations.length === 1 ? invitations[0] : {}),
          invitations,
          notice: '邀请已投递。是否认领由受邀者决定。',
        }
      }
      case 'branch': {
        const people = [
          ...new Set([
            ...(actor === 'me' ? [] : [actor]),
            ...(invite ? [invite] : []),
            ...(a.members || []).map(name => personId(s, room, name)),
          ]),
        ]
        const branch = createTopic(
          s,
          { title: a.title, goal: a.body || a.title, parent: topic, lab: t.lab, members: people },
          actor,
        )
        for (const dest of people)
          if (dest !== actor)
            event(s, t, actor, 'invitation', '邀请共同研究子课题「' + a.title + '」', {
              ref: branch.id,
              attention: 2,
              invite: dest,
            })
        return {
          topic: branch.id,
          state: 'draft',
          notice: '已建立子课题并邀请成员。新课题没有继承经费。可在原课题创建探索任务先验证方向。',
        }
      }
      case 'meet':
        return meeting(s, t, actor, a.title + (a.body ? '\n' + a.body : ''))
      case 'minutes': {
        check(a.meeting && a.body, '请填写组会编号与讨论纪要，注明保留意见。')
        const count = s.run(
          'UPDATE lab_meetings SET minutes=?,closed=?,recorder=? WHERE id=? AND topic=? AND closed IS NULL',
          a.body,
          Date.now(),
          actor,
          a.meeting,
          topic,
        ).changes
        check(count === 1, '组会已结束或不在本课题。')
        const item = publish(s, topic, actor, {
          title: a.title,
          body: a.body,
          kind: '决策',
          certainty: '价值判断',
          links: [{ kind: 'meeting', target: a.meeting, relation: '引用' }],
        })
        const tasks = (a.tasks || []).map(title =>
          newTask(s, t, actor, title, { entry: item.entry, meeting: a.meeting }),
        )
        event(s, t, actor, 'minutes', a.title + ' · ' + tasks.length + ' 项任务', {
          ref: a.meeting,
          attention: 1,
        })
        return { meeting: a.meeting, entry: item.entry, tasks }
      }
    }
  })
}

export function notebook(s, topic, actor, input) {
  const a = noteInput.parse(input)
  requireWriter(s, topic, actor)
  if (a.kind === '查看') {
    const rows = s.all(
      'SELECT * FROM lab_notes WHERE topic=? AND actor=? ORDER BY done,id DESC LIMIT 13 OFFSET ?',
      topic,
      actor,
      a.offset || 0,
    )
    return {
      items: rows.slice(0, 12),
      more: rows.length > 12,
      nextOffset: rows.length > 12 ? (a.offset || 0) + 12 : undefined,
    }
  }
  if (a.kind === '完成') {
    check(
      a.note &&
        s.run('UPDATE lab_notes SET done=1 WHERE id=? AND topic=? AND actor=?', a.note, topic, actor).changes,
      '没有此项个人记录。',
    )
    return { note: a.note, done: true }
  }
  check(a.text, '请填写个人笔记。')
  const note = s.run(
    'INSERT INTO lab_notes(topic,actor,kind,body,created) VALUES(?,?,?,?,?)',
    topic,
    actor,
    a.kind,
    a.text,
    Date.now(),
  ).lastInsertRowid
  return { note, private: true }
}
export function opening(s, topic, actor, body) {
  const t = requireWriter(s, topic, actor)
  check(actor !== 'me' && t.stage === 'blind', '独立开题已结束。')
  s.run(
    `INSERT INTO lab_openings(topic,actor,body,created) VALUES(?,?,?,?)
    ON CONFLICT(topic,actor) DO UPDATE SET body=excluded.body,created=excluded.created`,
    topic,
    actor,
    text(2600).parse(body),
    Date.now(),
  )
  return { sealed: true, notice: '已密封。结束本轮即可，其他成员暂时看不到。' }
}
export function reveal(s, topic, all = false) {
  return atomic(s, () => {
    const t = requireWriter(s, topic)
    if (t.stage !== 'blind') return false
    const r = s.room(t.room)
    const rows = s
      .all('SELECT actor,body FROM lab_openings WHERE topic=? ORDER BY created', topic)
      .filter(x => r.members.includes(x.actor))
    if (all && rows.length !== r.members.length) return false
    s.run("UPDATE lab_topics SET stage='free' WHERE id=?", topic)
    if (t.current) s.run("UPDATE lab_limits SET intent='',wake=0,nextAt=0 WHERE batch=?", t.current)
    for (const row of rows)
      publish(s, topic, row.actor, {
        kind: '想法',
        title: '独立开题 · ' + roleName(s, row.actor),
        body: row.body,
      })
    event(s, t, 'me', 'reveal', '独立开题结束，公开 ' + rows.length + ' 份判断。', { attention: 2 })
    return true
  })
}

export function workspaceEvent(s, t, actor, name, a, data) {
  if (name === 'share_artifact') {
    const f = s.one(
      'SELECT * FROM agent_files WHERE id=? AND project=? AND actor=?',
      data.id,
      t.project,
      actor,
    )
    check(f, '只能在当前课题提交成果。')
    s.run('INSERT OR IGNORE INTO lab_versions VALUES(?,?,?,?,?)', t.id, f.id, f.version, f.body, Date.now())
    event(s, t, actor, 'file', '成果 ' + f.name + ' · v' + f.version, { ref: f.id, attention: 1 })
  }
  if (
    !['create_task', 'claim_task', 'update_task', 'request_review', 'submit_review'].includes(name) ||
    data?.sent === false
  )
    return
  const row = task(s, t, a.task || data.task)
  const review = name === 'submit_review'
  const invite = (name === 'request_review' ? row.reviewer : review ? row.assignee : '') || ''
  event(
    s,
    t,
    actor,
    review ? 'review' : 'task',
    row.title + ' · ' + row.status + (review ? ' · ' + row.review : ''),
    {
      ref: row.id,
      invite,
      attention: invite || name === 'create_task' ? 2 : 1,
      gain: review && !!a.accept,
      key: review && a.accept ? 'verified:' + row.id : null,
    },
  )
}
export function feed(
  s,
  t,
  actor,
  {
    before = Number.MAX_SAFE_INTEGER,
    since = 0,
    limit = 12,
    publicOnly = false,
    query = '',
    author = '',
    incoming = false,
    priority = false,
  } = {},
) {
  if (t.stage === 'blind' && actor !== 'me') return []
  const joined = actor === 'me' ? 0 : s.room(t.room).joined[actor]
  check(Number.isInteger(joined), '无法查看讨论。')
  const rows = s.all(
    `SELECT id,kind,actor,body,invite,ref,created FROM lab_events WHERE topic=? AND id>? AND id<?
    AND kind<>'basis' AND (kind<>'chat' OR ref>?) AND instr(lower(body),lower(?))>0
    AND (?='' OR actor=?)
    ${incoming ? " AND kind<>'chat' AND actor<>?" : ''}
    ORDER BY ${priority ? '(invite=?) DESC,attention DESC,' : ''}id DESC LIMIT ?`,
    t.id,
    since,
    before,
    joined,
    query,
    author,
    author,
    ...(incoming ? [actor] : []),
    ...(priority ? [actor] : []),
    limit,
  )
  const names = new Map()
  function who(id) {
    if (!names.has(id)) names.set(id, roleName(s, id))
    return names.get(id)
  }
  return rows.map(x => ({
    ...x,
    body: publicOnly ? x.body : x.body.slice(0, 280),
    who: who(x.actor),
    ...(x.invite ? { invited: who(x.invite) } : {}),
  }))
}
