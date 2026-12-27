import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { check } from '../store.mjs'
import { groupChanges } from '../social.mjs'
export const id = z.number().int().min(1).safe()
export const text = n =>
  z
    .string()
    .trim()
    .min(1)
    .max(n)
    .refine(t => !t.includes('\0'))
export const members = z.array(text(60)).min(1).max(24)
export const hash = value => createHash('sha256').update(value).digest('hex')
export const norm = value => value.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim()
export const atomic = (s, fn) => (s.db.isTransaction ? fn() : s.tx(fn))
export function requireLab(s, n) {
  const lab = s.one('SELECT * FROM labs WHERE id=?', id.parse(n))
  check(lab, '找不到研究室。')
  const people = s.all('SELECT actor FROM lab_people WHERE lab=? ORDER BY joined,actor', n).map(x => x.actor)
  return { ...lab, members: people }
}
export function requireTopic(s, n, actor = 'me') {
  const t = s.one('SELECT * FROM lab_topics WHERE id=?', id.parse(n))
  check(t, '课题不存在。')
  const room = s.room(t.room)
  check(
    room &&
      room.labTopic === t.id &&
      (actor === 'me' ||
        (room.members.includes(actor) &&
          s.one('SELECT 1 FROM lab_people WHERE lab=? AND actor=?', t.lab, actor))),
    '无此课题权限。',
  )
  return t
}
export function requireWriter(s, n, actor = 'me') {
  const t = requireTopic(s, n, actor)
  check(t.state !== 'archived', '请先重新打开课题。')
  return t
}
export function personId(s, r, name) {
  const k = name.replace(/^[@＠]/, '')
  const dest = r.members.find(p => p === k || s.person(p)?.name === k)
  check(
    dest,
    '姓名栏只填当前课题成员的准确姓名。邀请多人请用 lab_plan，action=invite，members 填姓名数组，title 填邀请内容。',
  )
  return dest
}
export function roleName(s, actor) {
  return actor === 'system' ? '研究室' : s.person(actor)?.name || '原成员'
}
export function event(
  s,
  t,
  actor,
  kind,
  body,
  { ref = null, attention = 1, invite = '', gain = false, key = null, now = Date.now() } = {},
) {
  const result = s.run(
    `INSERT INTO lab_events(topic,actor,kind,ref,body,invite,attention,gain,digest,created)
    VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(topic,digest) DO NOTHING`,
    t.id,
    actor,
    kind,
    ref,
    body.slice(0, kind === 'goal' ? 3200 : 1800),
    invite,
    attention,
    +gain,
    key && hash(key),
    now,
  )
  if (!result.changes) return null
  s.run('UPDATE lab_topics SET updated=? WHERE id=?', now, t.id)
  if (attention && t.current)
    s.run(
      'UPDATE lab_runs SET nextAt=min(nextAt,?) WHERE id=?',
      now + (attention >= 2 ? 700 : 2300),
      t.current,
    )
  return result.lastInsertRowid
}
export function trackMessage(s, m) {
  const r = s.room(m.room)
  if (!r?.labTopic) return
  const t = requireWriter(s, r.labTopic, m.sender)
  const invited = r.members.filter(
    id => m.body.includes('@' + s.person(id).name) || m.body.includes('＠' + s.person(id).name),
  )
  event(s, t, m.sender, 'chat', m.body || '图片', {
    ref: m.seq,
    invite: invited.length === 1 ? invited[0] : '',
    attention: m.sender === 'me' || invited.length ? 2 : 1,
    key: 'msg:' + m.seq,
    now: m.created,
  })
}
export function createLab(s, input) {
  const a = z.strictObject({ name: text(52), members }).parse(input)
  return atomic(s, () => {
    s.validateMembers(a.members)
    const at = Date.now()
    const n = s.run('INSERT INTO labs(name,created) VALUES(?,?)', a.name, at).lastInsertRowid
    for (const actor of a.members) s.run('INSERT INTO lab_people VALUES(?,?,?)', n, actor, at)
    return requireLab(s, n)
  })
}
export function addPeople(s, lab, people) {
  const l = requireLab(s, lab)
  const ids = members.parse(people)
  s.validateMembers(ids)
  return atomic(s, () => {
    for (const actor of ids) s.run('INSERT OR IGNORE INTO lab_people VALUES(?,?,?)', l.id, actor, Date.now())
    return requireLab(s, l.id)
  })
}
export const topicInput = z.strictObject({
  lab: id,
  title: text(80),
  goal: text(3200),
  members,
  parent: id.optional(),
  blind: z.boolean().optional(),
})
export function createTopic(s, input, creator = 'me') {
  const a = topicInput.parse(input)
  return atomic(s, () => {
    const l = requireLab(s, a.lab)
    check(
      a.members.every(m => l.members.includes(m)),
      '请先邀请这些成员加入研究室。',
    )
    const parent = a.parent ? requireWriter(s, a.parent, creator) : null
    check(!parent || parent.lab === a.lab, '子课题必须留在原研究室。')
    if (creator !== 'me') {
      check(
        parent &&
          parent.stage === 'free' &&
          a.members.includes(creator) &&
          a.members.every(m => s.room(parent.room).members.includes(m)),
        '只能邀请本课题的成员。',
      )
      check(
        s.one(
          "SELECT count(*) n FROM lab_topics WHERE parent=? AND creator=? AND state='draft'",
          parent.id,
          creator,
        ).n < 6,
        '请先处理现有子课题建议。',
      )
    }
    const old = s.one(
      'SELECT id FROM lab_topics WHERE lab=? AND parent IS ? AND title=?',
      a.lab,
      a.parent ?? null,
      a.title,
    )
    check(!old, '同方向的同名课题已存在。')
    const now = Date.now()
    const r = s.createRoom({
      id: 'lab_' + randomUUID(),
      members: a.members,
      name: ('研究 · ' + a.title).slice(0, 36),
      notice: a.goal.slice(0, 675),
      followups: 0,
    })
    s.run("UPDATE rooms SET mode='pause',web=0,lab=0,autonomy='off' WHERE id=?", r.id)
    const project = s.run(
      'INSERT INTO agent_projects(room,actor,goal,access,created) VALUES(?,?,?,?,?)',
      r.id,
      creator,
      a.goal,
      JSON.stringify(r.joined),
      now,
    ).lastInsertRowid
    const n = s.run(
      `INSERT INTO lab_topics(lab,parent,room,project,title,goal,creator,stage,created,updated)
      VALUES(?,?,?,?,?,?,?,?,?,?)`,
      a.lab,
      a.parent ?? null,
      r.id,
      project,
      a.title,
      a.goal,
      creator,
      a.blind ? 'blind' : 'free',
      now,
      now,
    ).lastInsertRowid
    const t = requireTopic(s, n)
    s.groupEvent(r, creator, 'notice', '课题「' + a.title + '」 · ' + a.goal.slice(0, 540))
    s.read(r.id)
    event(s, t, creator, 'goal', a.goal, { attention: 2 })
    if (parent)
      event(
        s,
        parent,
        creator,
        'branch',
        '子课题「' + a.title + '」 · ' + a.members.map(x => roleName(s, x)).join('、') + ' · 待负责人授权',
        { ref: n, attention: 2 },
      )
    return t
  })
}
export function changePeople(s, n, selected, { revoke = false } = {}) {
  return atomic(s, () => {
    const t = revoke ? requireTopic(s, n) : requireWriter(s, n)
    check(!['running', 'waiting'].includes(t.state), '请先暂停再调整成员。')
    const l = requireLab(s, t.lab)
    check(
      members.parse(selected).every(a => l.members.includes(a)),
      '请先加入研究室。',
    )
    const prev = s.room(t.room)
    const r = s.changeRoom(prev, { members: selected })
    groupChanges(s, prev, r)
    s.run('UPDATE agent_projects SET access=? WHERE id=?', JSON.stringify(r.joined), t.project)
    for (const actor of prev.members.filter(x => !r.members.includes(x))) {
      s.run(
        "UPDATE agent_tasks SET status='open',assignee=NULL,reviewer=NULL,updated=? WHERE project=? AND assignee=? AND status IN ('working','review')",
        Date.now(),
        t.project,
        actor,
      )
      s.run(
        "UPDATE agent_tasks SET status='done',reviewer=NULL,updated=? WHERE project=? AND reviewer=? AND status='review'",
        Date.now(),
        t.project,
        actor,
      )
      if (t.current)
        s.run(
          "UPDATE lab_limits SET reason='成员已移出，需要新一轮授权' WHERE batch=? AND actor=?",
          t.current,
          actor,
        )
    }
    event(s, t, 'me', 'roster', '课题成员更新为 ' + selected.map(x => roleName(s, x)).join('、'), {
      attention: 2,
    })
    return r.members
  })
}
// A task keeps its authorship when someone leaves. Revoke *all* live
// memberships atomically, without deleting notes or old evidence.
export function removePeople(s, lab, people) {
  const ids = members.parse(people)
  return atomic(s, () => {
    const l = requireLab(s, lab)
    check(
      ids.every(a => l.members.includes(a)) && l.members.some(a => !ids.includes(a)),
      '请保留至少一位研究员。',
    )
    for (const t of s.all('SELECT * FROM lab_topics WHERE lab=?', l.id)) {
      const r = s.room(t.room)
      const left = r.members.filter(a => !ids.includes(a))
      if (left.length === r.members.length) continue
      check(left.length, '请先为「' + t.title + '」添加其他研究员。')
      check(!['running', 'waiting'].includes(t.state), '请先暂停「' + t.title + '」。')
      changePeople(s, t.id, left, { revoke: true })
    }
    for (const actor of ids) s.run('DELETE FROM lab_people WHERE lab=? AND actor=?', l.id, actor)
    return requireLab(s, l.id)
  })
}
export function redirectTopic(s, n, body) {
  const goal = text(3200).parse(body)
  return atomic(s, () => {
    const t = requireWriter(s, n)
    s.run('UPDATE lab_topics SET goal=? WHERE id=?', goal, n)
    s.run('UPDATE agent_projects SET goal=? WHERE id=?', goal, t.project)
    s.run('UPDATE rooms SET notice=? WHERE id=?', goal.slice(0, 675), t.room)
    const m = s.groupEvent(s.room(t.room), 'me', 'notice', '负责人更新了研究方向 · ' + goal.slice(0, 540))
    event(s, t, 'me', 'goal', goal, { attention: 2, ref: m.seq })
    return m
  })
}
