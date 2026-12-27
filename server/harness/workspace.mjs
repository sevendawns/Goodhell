import { check } from '../store.mjs'
import { target, post } from './social.mjs'
import { canContribute } from '../quick-work.mjs'

function visible(row, r, actor) {
  return (
    row &&
    row.room === r.id &&
    r.kind === 'group' &&
    Object.hasOwn(r.joined, actor) &&
    JSON.parse(row.access)[actor] === r.joined[actor]
  )
}
function project(c, id, edit = false) {
  const row = c.store.one('SELECT * FROM agent_projects WHERE id=? AND room=?', id, c.id)
  check(
    visible(row, c.room(), c.actor),
    '没有这个项目的访问权。请用 list_projects 查看当前群可用的项目编号。',
  )
  if (edit)
    check(canContribute(c.store, id, c.actor), '在此快速协作中可以旁读，认领开放任务或收到复核邀请后可提交。')
  return row
}
export function listProjects(s, r, actor = null) {
  const rows = s.all('SELECT * FROM agent_projects WHERE room=? ORDER BY id DESC LIMIT 32', r.id)
  return rows
    .filter(row => !actor || visible(row, r, actor))
    .map(({ access, ...row }) => ({
      ...row,
      canContribute: canContribute(s, row.id, actor),
      tasks: s.all('SELECT * FROM agent_tasks WHERE project=? ORDER BY id DESC LIMIT 50', row.id),
      files: s.all(
        'SELECT id,name,actor,version,updated,length(body) size FROM agent_files WHERE project=? ORDER BY updated DESC LIMIT 50',
        row.id,
      ),
    }))
}
export function save(c, { name, body, project: pid = null, version }) {
  const { store: s, actor } = c
  if (pid) project(c, pid, true)
  const scope = !pid && c.room().kind === 'direct' ? c.id : null
  const old = s.one(
    'SELECT * FROM agent_files WHERE actor=? AND privateRoom IS ? AND project IS ? AND name=?',
    actor,
    scope,
    pid,
    name,
  )
  check(
    !/\.{2}|[. ]$/.test(name) && !/^(?:CON|AUX|PRN|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(name),
    '文件名无效。',
  )
  check(old ? version === old.version : !version, '文件已更新，请按当前版本提交。')
  const usage = s.one(
    'SELECT count(*) files,sum(length(CAST(body AS BLOB))) bytes FROM agent_files WHERE actor=?',
    actor,
  )
  check(
    (old || usage.files < 250) &&
      (usage.bytes || 0) + Buffer.byteLength(body) - Buffer.byteLength(old?.body || '') <= 5 * 1024 ** 2,
    '个人工作空间已满。',
  )
  let file = old?.id
  if (old)
    s.run('UPDATE agent_files SET version=version+1,body=?,updated=? WHERE id=?', body, Date.now(), file)
  else
    file = s.run(
      'INSERT INTO agent_files(actor,privateRoom,project,name,body,updated) VALUES(?,?,?,?,?,?)',
      actor,
      scope,
      pid,
      name,
      body,
      Date.now(),
    ).lastInsertRowid
  return { id: file, name, version: (version || 0) + 1, shared: !!pid }
}
export async function workspace(c, name, a, revision) {
  const { store: s, actor, id } = c
  const r = c.room()
  const scope = r.kind === 'direct' ? id : null
  switch (name) {
    case 'create_project': {
      const pid = s.run(
        'INSERT INTO agent_projects(room,actor,goal,access,created) VALUES(?,?,?,?,?)',
        id,
        actor,
        a.goal,
        JSON.stringify(r.joined),
        Date.now(),
      ).lastInsertRowid
      return { project: pid, goal: a.goal }
    }
    case 'list_projects':
      return {
        projects: listProjects(s, r, actor)
          .slice(0, 8)
          .map(p => ({
            ...p,
            tasks: p.tasks
              .slice(0, 12)
              .map(t => ({ ...t, result: t.result.slice(0, 360), review: t.review.slice(0, 360) })),
            files: p.files.slice(0, 12),
          })),
      }
    case 'list_files': {
      if (a.project) project(c, a.project)
      return {
        files: s.all(
          'SELECT id,name,version,actor,updated,length(body) size FROM agent_files WHERE project IS ? AND (? IS NOT NULL OR (actor=? AND privateRoom IS ?)) ORDER BY updated DESC LIMIT 60',
          a.project || null,
          a.project || null,
          actor,
          scope,
        ),
      }
    }
    case 'write_file':
    case 'share_artifact':
      return save(c, a)
    case 'read_file': {
      const file = s.one('SELECT * FROM agent_files WHERE id=?', a.file)
      if (file?.project) {
        project(c, file.project)
      } else check(file && file.actor === actor && file.privateRoom === scope, '没有这个文件的访问权。')
      const at = a.offset || 0
      const latest = file.version
      if (a.version && a.version !== latest) {
        const old =
          file.project &&
          s.one('SELECT body,version FROM work_versions WHERE file=? AND version=?', a.file, a.version)
        check(old, '此文件已更新，请从头读取新版本。')
        Object.assign(file, old)
      }
      check(at <= file.body.length, '读取位置超出文件。')
      return {
        name: file.name,
        text: file.body.slice(at),
        version: file.version,
        ...(latest !== file.version ? { latest } : {}),
        ...(at ? { offset: at } : {}),
      }
    }
    case 'create_task': {
      project(c, a.project, true)
      const task = s.run(
        'INSERT INTO agent_tasks(project,creator,title,updated) VALUES(?,?,?,?)',
        a.project,
        actor,
        a.title,
        Date.now(),
      ).lastInsertRowid
      return { task, status: 'open' }
    }
  }
  const t = s.one('SELECT * FROM agent_tasks WHERE id=?', a.task)
  check(t, '未找到任务。')
  const p = project(c, t.project)
  const now = Date.now()
  if (name === 'claim_task') {
    check(t.status === 'open' && !t.assignee, '任务已被认领。')
    s.run("UPDATE agent_tasks SET status='working',assignee=?,updated=? WHERE id=?", actor, now, t.id)
  } else if (name === 'update_task') {
    check(t.assignee === actor && t.status === 'working', '请先认领任务。')
    check(a.status !== 'done' || a.result, '完成时应提交结果。')
    s.run(
      c.study
        ? "UPDATE agent_tasks SET status=?,result=?,assignee=?,updated=?,review='',reviewer=NULL WHERE id=?"
        : 'UPDATE agent_tasks SET status=?,result=?,assignee=?,updated=? WHERE id=?',
      a.status,
      a.result || '',
      a.status === 'open' ? null : actor,
      now,
      t.id,
    )
  } else if (name === 'request_review') {
    const dest = target(c, a.member)
    check(
      t.assignee === actor && t.status === 'done' && dest.id !== actor && visible(p, r, dest.id),
      '需要已完成的本人任务和另一位有权限的成员。',
    )
    check(c.enabled('mention_member') && c.enabled('send_message'), '已撤销公开发言权限。')
    const message = await post(
      c,
      '@' + dest.name + ' 请帮我复核项目 #' + p.id + ' 的任务 #' + t.id + '「' + t.title + '」。',
      null,
      null,
      revision,
      () => {
        check(
          c.enabled(name) &&
            visible(project(c, p.id), c.room(), dest.id) &&
            target(c, a.member).id === dest.id,
          '任务权限或复核人已变更。',
        )
        const saved = s.run(
          "UPDATE agent_tasks SET reviewer=?,status='review',updated=? WHERE id=? AND status='done' AND assignee=? AND updated=?",
          dest.id,
          Date.now(),
          t.id,
          actor,
          t.updated,
        )
        check(saved.changes === 1, '任务状态已变更。')
      },
    )
    if (!message.sent) return message
    return { sent: true, task: t.id, reviewer: dest.name, seq: message.seq }
  } else if (name === 'submit_review') {
    check(t.reviewer === actor && actor !== t.assignee && t.status === 'review', '当前任务没有指定你复核。')
    s.run(
      'UPDATE agent_tasks SET review=?,status=?,updated=? WHERE id=?',
      a.review,
      a.accept ? 'verified' : 'working',
      now,
      t.id,
    )
  } else check(false)
  return s.one('SELECT * FROM agent_tasks WHERE id=?', t.id)
}
