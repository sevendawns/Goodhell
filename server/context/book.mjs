import { createHash } from 'node:crypto'
import { check, Notice } from '../store.mjs'
import { muted, noMemory, privateMaterial } from '../social.mjs'
import { scope } from './episodes.mjs'
import { policy } from '../harness/policy.mjs'
import { clipTokens } from './budget.mjs'

export const workFields = [
  'why',
  'progress',
  'done',
  'results',
  'hypotheses',
  'questions',
  'blockers',
  'pending',
  'promises',
  'feedback',
  'next',
  'conditions',
]
export const outbound = new Set(['web_search', 'search_papers', 'read_source'])
export function previewReceipt(r) {
  return {
    id: r.id,
    tool: r.tool,
    state: r.state,
    ended: r.ended,
    preview: outbound.has(r.tool)
      ? '外部资料，可用回执号单独核对。'
      : clipTokens(JSON.stringify(r.receipt), 230),
  }
}
export const terminal = ['completed', 'abandoned', 'terminated', 'archived']
const optional = ['paused', 'deferred', 'waiting']
const owned = (s, c) => scope(s, c.room, c.actor, c.joined)
const stamp = () => Date.now()
const args = c => [c.room, c.actor, c.joined]
const clause = ' WHERE room=? AND actor=? AND joined=?'
const open = " AND state NOT IN ('completed','abandoned','terminated','archived')"
const atomic = (s, fn) => (s.db.isTransaction ? fn() : s.tx(fn))
const stable = x =>
  Array.isArray(x)
    ? x.map(stable)
    : x && typeof x === 'object'
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map(k => [k, stable(x[k])]),
        )
      : x
export function identifier(name, input) {
  return createHash('sha256')
    .update(JSON.stringify([name, stable(input)]))
    .digest('hex')
}
// Canonicalize equivalent social actions across native MCP and the light
// channel. This key is only compared with earlier turns of the SAME task.
function effectKey(s, c, name, input) {
  const who = member => {
    const ids = ['me', ...s.room(c.room).members]
    const key = member?.replace(/^[@＠]/, '')
    return ids.map(id => s.person(id)).find(p => p.id === key || p.name === key)
  }
  if (name === 'mention_member') {
    const p = who(input.member)
    if (p) return identifier('send_message', { text: '@' + p.name + ' ' + input.text })
  }
  if (name === 'send_message')
    return identifier(name, { text: input.text?.trim(), quote: input.quote || undefined })
  if (name === 'send_private_message') {
    const p = who(input.member)
    return identifier(name, { ...input, member: p?.id || input.member, text: input.text?.trim() || '' })
  }
  if (name === 'write_memory')
    return identifier(name, {
      kind: input.kind === 'event' ? 'memory' : input.kind || 'memory',
      text: input.text?.trim(),
    })
  if (name === 'update_relationship')
    return identifier(name, { member: who(input.member)?.id || input.member, text: input.text?.trim() })
  if (['write_file', 'share_artifact'].includes(name))
    return identifier(name, { name: input.name, project: input.project, body: input.body })
  if (name === 'send_image') {
    const image = input.image || input.source?.trim() + '\n' + (input.content?.trim() || '')
    return identifier(name, { image, text: input.text?.trim() || '', quote: input.quote || undefined })
  }
  return identifier(name, input)
}
export function contextRights(s, c) {
  const r = owned(s, c),
    control = policy(s, c.actor)
  return { r, control, disabled: control.disabled }
}
export function usable(s, c, row, { owner = false } = {}) {
  const { r, disabled } = contextRights(s, c)
  if (!row || row.actor !== c.actor || row.room !== c.room || row.joined !== c.joined) return false
  if (
    row.project &&
    !s.one('SELECT 1 FROM projects WHERE room=? AND id=? AND seq>?', c.room, row.project, c.joined)
  )
    return false
  if (owner) return true
  if (row.hold || disabled.includes('get_working_memory') || disabled.includes('load_checkpoint'))
    return false
  const required = JSON.parse(row.tools)
  return !required.some(
    t =>
      disabled.includes(t) ||
      (!r.lab && t === 'run_experiment') ||
      (!r.web && ['web_search', 'search_papers', 'read_source'].includes(t)),
  )
}
export function task(s, c, id, owner = false) {
  const row = s.one('SELECT * FROM ctx_tasks' + clause + ' AND id=?', ...args(c), id ?? 0)
  check(usable(s, c, row, { owner }), '工作记录不存在、已锁定或授权已变更。')
  return row
}
export function listTasks(s, c, { owner = false, all = false, limit = 20, before = 0 } = {}) {
  owned(s, c)
  if (!before) return recentTasks(s, c, { owner, all, limit })
  const page = []
  let end = before
  do {
    const batch = s.all(
      'SELECT * FROM ctx_tasks' + clause + (all ? '' : open) + ' AND id<? ORDER BY id DESC LIMIT ?',
      ...args(c),
      end,
      Math.max(32, limit),
    )
    for (const row of batch) {
      if (usable(s, c, row, { owner })) page.push(row)
      if (page.length === limit) return page
    }
    if (batch.length < Math.max(32, limit)) break
    end = batch.at(-1).id
  } while (end)
  return page
}
function recentTasks(s, c, { owner = false, all = false, limit = 20 } = {}) {
  owned(s, c)
  return s
    .all(
      'SELECT * FROM ctx_tasks' + clause + (all ? '' : open) + ' ORDER BY updated DESC,id DESC LIMIT ?',
      ...args(c),
      limit,
    )
    .filter(row => usable(s, c, row, { owner }))
}
export function viewTask(row) {
  const {
    id,
    goal,
    state,
    version,
    updated,
    reason,
    project,
    phase,
    due,
    body,
    afterSeq,
    waiting,
    hold,
    attempts,
  } = row
  return {
    id,
    goal,
    state,
    version,
    updated,
    reason,
    project,
    phase,
    due,
    ...(waiting ? { waiting: JSON.parse(waiting), afterSeq } : {}),
    ...JSON.parse(body),
    hold,
    attempts,
  }
}
export function receipts(s, c, id, { point, limit = 10, owner = false, only } = {}) {
  const row = task(s, c, id, owner)
  check(row.hold !== 'removed', '原始资料已失效。')
  const at = point ? s.one('SELECT * FROM ctx_points WHERE task=? AND id=?', id, point) : null
  if (point) check(at, '没有这个检查点。')
  return s
    .all(
      `SELECT id,callId,tool,state,result,created,ended FROM ctx_ops WHERE task=? AND id<=?
   AND state IN ('ok','pending','unknown','failed','blocked') AND (?=0 OR id=?) ORDER BY id DESC LIMIT ?`,
      id,
      at?.through ?? Number.MAX_SAFE_INTEGER,
      only || 0,
      only || 0,
      limit,
    )
    .map(({ result, ...x }) => ({ ...x, receipt: result ? JSON.parse(result) : null }))
}
export function checkpoint(s, c, id, reason, turn = null) {
  const row = task(s, c, id, true)
  if (row.hold === 'removed') return
  const prev = s.one('SELECT * FROM ctx_points WHERE task=? ORDER BY id DESC LIMIT 1', id)
  const through = s.one('SELECT MAX(id) n FROM ctx_ops WHERE task=?', id).n || 0
  const body = JSON.stringify(viewTask(row))
  if (prev?.body === body && prev.reason === reason && prev.through === through) return prev.id
  return s.run(
    'INSERT INTO ctx_points(task,turn,version,state,reason,body,through,created) VALUES(?,?,?,?,?,?,?,?)',
    id,
    turn,
    row.version,
    row.state,
    reason,
    body,
    through,
    stamp(),
  ).lastInsertRowid
}
export function getPoint(s, c, id, point, owner = false) {
  const row = task(s, c, id, owner)
  const p = s.one(
    'SELECT * FROM ctx_points WHERE task=? AND (?=0 OR id=?) ORDER BY id DESC LIMIT 1',
    row.id,
    point || 0,
    point || 0,
  )
  check(p, '没有可用检查点。')
  return { ...p, body: JSON.parse(p.body), receipts: receipts(s, c, id, { point: p.id, owner, limit: 8 }) }
}
function mutate(
  s,
  c,
  row,
  {
    state = row.state,
    body = row.body,
    reason = row.reason,
    hold = row.hold,
    due = row.due,
    waiting = row.waiting,
    afterSeq = row.afterSeq,
    goal = row.goal,
    attempts = row.attempts,
  },
) {
  check(hold !== 'removed', '资料已失效。')
  const n = s.run(
    'UPDATE ctx_tasks SET state=?,body=?,reason=?,hold=?,due=?,waiting=?,afterSeq=?,goal=?,attempts=?,version=version+1,updated=? WHERE id=? AND version=?',
    state,
    body,
    reason,
    hold,
    due,
    waiting,
    afterSeq,
    goal,
    attempts,
    stamp(),
    row.id,
    row.version,
  )
  check(n.changes, '任务已变化，请重新读取后再操作。')
  return task(s, c, row.id, true)
}
export function blocked(s, c, id) {
  return s.one(
    "SELECT id FROM ctx_ops WHERE task=? AND state IN ('pending','unknown') LIMIT 1",
    task(s, c, id, true).id,
  )
}
export function ownerAction(s, c, id, action, version) {
  return atomic(s, () => {
    const row = task(s, c, id, true)
    check(version === row.version, '任务已变化，请刷新后确认。')
    check(!terminal.includes(row.state) || action === 'archive', '此任务已经结束。')
    const live = s.one('SELECT id FROM ctx_turns WHERE task=? AND ended IS NULL', id)
    const next = {
      pause: { state: 'paused', hold: 'owner', reason: '用户暂停' },
      terminate: { state: 'terminated', hold: 'owner', reason: '用户终止' },
      archive: { state: 'archived', hold: 'owner', reason: '用户归档' },
      continue: { state: 'active', hold: '', reason: '用户请求继续' },
      release: { state: 'interrupted', hold: '', reason: '用户解锁工作台阶段' },
      confirm: { state: 'paused', hold: 'owner', reason: '用户已核查未决操作，不重发' },
    }[action]
    check(next, '无效任务操作。')
    if (action === 'continue' || action === 'release') {
      if (action === 'release') check(row.project && row.hold, '仅可解锁工作台的暂停任务。')
      const { control, r } = contextRights(s, c)
      check(
        !live && !control.paused && s.pref('agent:paused') !== '1' && !muted(r, c.actor),
        '请先结束当前行动、解除暂停或解除禁言。',
      )
      check(!blocked(s, c, id), '有结果不明的操作，需要先核查。')
      check(usable(s, c, { ...row, hold: '' }), '请先恢复任务所需工具的授权。')
    } else if (action === 'confirm') {
      check(!live && blocked(s, c, id), '无需核查或任务还在运行。')
      s.run(
        "UPDATE ctx_ops SET state='blocked',ended=? WHERE task=? AND state IN ('pending','unknown')",
        stamp(),
        id,
      )
    }
    const updated = mutate(
      s,
      c,
      row,
      action === 'continue'
        ? { hold: '', state: 'active' }
        : { ...next, due: null, waiting: null, afterSeq: null },
    )
    if (next.hold) s.run('DELETE FROM ctx_sessions WHERE task=?', id)
    checkpoint(s, c, id, next.reason, live?.id ?? null)
    s.run(
      'INSERT INTO ctx_actions(room,actor,task,action,created) VALUES(?,?,?,?,?)',
      c.room,
      c.actor,
      id,
      next.reason,
      stamp(),
    )
    return updated
  })
}
export function freeze(s, { room, actor, reason = '用户暂停', tools, active = false, project } = {}) {
  const params = [],
    where = ["hold=''" + open]
  if (room) {
    where.push('room=?')
    params.push(room)
  }
  if (actor) {
    where.push('actor=?')
    params.push(actor)
  }
  if (project) {
    where.push('project=?')
    params.push(project)
  }
  if (active) where.push('EXISTS (SELECT 1 FROM ctx_turns WHERE task=ctx_tasks.id AND ended IS NULL)')
  const rows = s.all('SELECT * FROM ctx_tasks WHERE ' + where.join(' AND '), ...params)
  atomic(s, () => {
    for (const row of rows) {
      if (
        tools &&
        !tools.some(
          t =>
            JSON.parse(row.tools).includes(t) ||
            [
              'get_working_memory',
              'load_checkpoint',
              'update_working_memory',
              'manage_task',
              'read_group_history',
            ].includes(t),
        )
      )
        continue
      mutate(s, row, row, { state: 'paused', hold: 'owner', reason })
      checkpoint(s, row, row.id, reason)
      s.run('DELETE FROM ctx_sessions WHERE task=?', row.id)
    }
  })
}
// Waits are eligibility tests for the existing scheduler, never timers or
// model launches. They cannot advance a quiet window, budget, or user pause.
export function ready(s, row, now = stamp()) {
  if (row.hold || row.project || terminal.includes(row.state) || row.state === 'paused' || row.attempts >= 3)
    return false
  if (row.due && row.due > now) return false
  if (row.waiting) {
    const w = JSON.parse(row.waiting)
    if (w.member && !s.room(row.room)?.members.includes(w.member) && w.member !== 'me') return false
    return !!s.one(
      `SELECT 1 FROM messages WHERE room=? AND seq>? AND sender<>? AND (?='' OR sender=?) AND (?='' OR instr(body,?)>0) LIMIT 1`,
      row.room,
      Math.max(row.joined, row.afterSeq || 0),
      row.actor,
      w.member || '',
      w.member || '',
      w.topic || '',
      w.topic || '',
    )
  }
  return row.state !== 'deferred' || !!row.due
}
export function findDue(s, r, actor, now = stamp()) {
  const c = { room: r.id, actor, joined: r.joined[actor] }
  const rows = listTasks(s, c, { limit: 100 })
  return rows
    .filter(t => ready(s, t, now) && !blocked(s, c, t.id))
    .sort((a, b) => (a.due || a.updated) - (b.due || b.updated))[0]?.id
}

const research = new Set([
  'workspace_run',
  'workspace_import',
  'share_file',
  'share_directory',
  'share_reference',
  'run_experiment',
  'web_search',
  'search_papers',
  'read_source',
  'create_project',
  'create_task',
  'claim_task',
  'update_task',
  'submit_review',
  'request_review',
  'share_artifact',
  'write_file',
])
const reads = new Set([
  'get_shared_artifact',
  'list_shared_files',
  'get_member_status',
  'get_pending_events',
  'join_research',
  'lab_board',
  'lab_read',
  'search_research',
  'search_memory',
  'list_projects',
  'read_file',
  'list_files',
  'read_group_history',
  'get_member_profile',
  'get_group_info',
  'wait_for_messages',
  'get_context_status',
  'search_context',
  'read_original_messages',
  'read_context_summary',
  'get_working_memory',
  'load_checkpoint',
  'list_checkpoints',
])
const explicit = new Set(['update_working_memory', 'save_checkpoint', 'manage_task'])
function minimal(result, name) {
  if (name === 'send_group_message')
    return { sent: result.sent === true, group: result.group, seq: result.seq }
  if (name === 'send_private_message')
    return { delivered: result.delivered === true, id: result.id, seq: result.seq }
  if (name === 'light_change') return { applied: result.applied }
  if (name === 'model') return { request: result.request }
  const { inbox, stepsLeft, nextRequests, context, ...data } = result
  const text = JSON.stringify(data)
  if (text.length <= 13000) return data
  return { partial: true, preview: text.slice(0, 2400), id: data.id, seq: data.seq, version: data.version }
}
function goalFor(s, c, job) {
  const msg = s.one(
    "SELECT body FROM messages WHERE room=? AND seq>? AND seq<=? AND sender='me' AND length(body)>0 ORDER BY seq DESC LIMIT 1",
    c.room,
    c.joined,
    c.anchor,
  )
  return (
    job?.goal?.slice(0, 380) ||
    (msg && !noMemory(msg.body) && !privateMaterial(msg.body) ? msg.body.slice(0, 168) : '未完成的自主行动')
  )
}
function checkpointed(s, c, id, tag, turn) {
  return { task: id, version: task(s, c, id, true).version, checkpoint: checkpoint(s, c, id, tag, turn) }
}
function attach(s, c, row) {
  const current = s.one('SELECT id FROM ctx_turns WHERE task=? AND ended IS NULL AND id!=?', row.id, c.turn)
  check(!current, '这个工作已有一个运行中的行动。')
  s.run('UPDATE ctx_turns SET task=?,resumed=? WHERE id=?', row.id, Number(!!c.resume), c.turn)
  s.run('UPDATE ctx_ops SET task=? WHERE turn=? AND task IS NULL', row.id, c.turn)
  c.taskId = row.id
}
function activeLink(s, c, id) {
  const row = task(s, c, id)
  check(!terminal.includes(row.state) && !blocked(s, c, id), '工作未就绪，请查阅检查点。')
  return row
}
function seedTask(s, c, goal, state = 'active', reason = '开始工作', bind = true) {
  const now = stamp()
  const id = s.run(
    `INSERT INTO ctx_tasks(room,actor,joined,project,phase,goal,state,body,created,updated,reason)
  VALUES(?,?,?,?,?,?,?,'{}',?,?,?)`,
    ...args(c),
    c.job?.id ?? null,
    c.job?.phase || '',
    goal,
    state,
    now,
    now,
    reason,
  ).lastInsertRowid
  const row = task(s, c, id, true)
  if (bind) attach(s, c, row)
  else s.run('INSERT OR IGNORE INTO ctx_writes VALUES(?,?)', c.turn, row.id)
  checkpoint(s, c, id, reason, c.turn)
  return row
}
export class TaskBook {
  constructor(
    s,
    {
      room,
      actor,
      joined,
      run = null,
      job = null,
      anchor,
      mode,
      event,
      protect = false,
      resume,
      idle = false,
      periodic = true,
      preview = false,
    },
  ) {
    this.s = s
    this.c = { room, actor, joined, job, anchor, mode, event, resume: false }
    this.idle = idle
    this.protect = protect
    this.private = owned(s, this.c).kind === 'direct'
    this.preview = preview
    if (preview) return
    const p = s.person(actor)
    this.c.turn = s.run(
      `INSERT INTO ctx_turns(room,actor,joined,run,provider,model,mode,event,anchor,started,protected)
     VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      room,
      actor,
      joined,
      run,
      p.provider,
      p.model || '',
      mode,
      event,
      anchor,
      stamp(),
      +protect,
    ).lastInsertRowid
    this.run = run
    this.phase = job?.phase
    this.open = stamp()
    this.requested = resume
    if (periodic)
      this.timer = setInterval(() => {
        if (s.closed || this.closed) return clearInterval(this.timer)
        if (this.taskId && !this.protect) {
          try {
            this.save('定期检查点')
          } catch {}
        }
      }, 60000).unref()
  }
  get taskId() {
    return this.c.taskId
  }
  get turn() {
    return this.c.turn
  }
  get row() {
    return this.taskId ? task(this.s, this.c, this.taskId, true) : null
  }
  openTask() {
    if (this.preview) return
    const { s, c } = this
    if (this.protect) {
      check(!this.requested, '此行动有不留记录要求，不能加载旧任务。')
      return
    }
    const noTask = s.disabledTools(c.actor).some(k => ['get_working_memory', 'load_checkpoint'].includes(k))
    if (noTask) {
      if (c.job)
        check(
          !s.one(
            'SELECT 1 FROM ctx_tasks' + clause + ' AND project=? AND phase=?',
            ...args(c),
            c.job.id,
            this.phase,
          ),
          '工作台已有检查点，不能绕过工作记忆权限。',
        )
      check(!this.requested, '工作记忆权限已撤销。')
      return
    }
    if (c.job) {
      const prior = s.one(
        'SELECT * FROM ctx_tasks' + clause + ' AND project=? AND phase=? ORDER BY id DESC LIMIT 1',
        ...args(c),
        c.job.id,
        this.phase,
      )
      if (prior) {
        check(
          !prior.hold && !terminal.includes(prior.state),
          '该阶段的成员任务已暂停或终止，请到上下文查看。',
        )
        this.requested = prior.id
      } else {
        seedTask(s, c, goalFor(s, c, c.job), 'active', '开始工作台阶段')
        return
      }
    }
    if (!this.requested && this.idle) this.requested = findDue(s, owned(s, c), c.actor)
    if (!this.requested) return
    const row = activeLink(s, c, this.requested)
    check(!row.project || row.project === c.job?.id, '协作任务只能通过工作台继续。')
    if (this.idle) check(ready(s, row), '未达到续作条件。')
    this.prior = viewTask(row)
    this.priorPoint = s.one('SELECT id FROM ctx_points WHERE task=? ORDER BY id DESC LIMIT 1', row.id)?.id
    c.resume = true
    attach(s, c, row)
    mutate(s, c, row, {
      state: 'active',
      reason: this.idle ? '空闲行动检查进度' : '从检查点继续',
      due: null,
      waiting: null,
      afterSeq: null,
      attempts: this.idle ? row.attempts + 1 : 0,
    })
    this.save('恢复前核对回执')
  }
  guard() {
    const { s, c } = this
    check(!s.closed && !this.closed, '该工作已停止。')
    const { r, control } = contextRights(s, c)
    this.verifySource?.()
    check(!control.paused && s.pref('agent:paused') !== '1' && !muted(r, c.actor), '成员已暂停或禁言。')
    if (this.taskId) {
      const row = this.row
      check(!row.hold, '用户已暂停、终止或撤销任务。')
    }
    if (!this.protect && !this.preview)
      check(
        s.one('SELECT protected FROM ctx_turns WHERE id=?', this.turn)?.protected === 0,
        '工作来源已失效。',
      )
    return r
  }
  save(reason) {
    if (!this.taskId || this.protect || this.closed || this.s.closed) return
    return checkpoint(this.s, this.c, this.taskId, reason, this.turn)
  }
  pin(goal) {
    if (this.taskId) return this.row
    this.guard()
    check(!this.protect, '当前行动不保留工作记忆。')
    return atomic(this.s, () => {
      const row = seedTask(this.s, this.c, goal || goalFor(this.s, this.c, this.c.job))
      for (const t of this.touched || []) this.touchTool(t)
      return row
    })
  }
  handoffAtCompression() {
    if (this.protect || this.closed || this.s.closed) return
    const { s } = this
    const n = s.one('SELECT max(id) n FROM ctx_ops WHERE turn=?', this.turn).n || 0
    if (!this.taskId && n && this.c.event !== 'consolidate') this.pin()
    this.handoff = n
    this.save('原生压缩开始')
  }
  markProtected() {
    if (this.protect || this.closed || this.s.closed) return
    this.protect = true
    this.s.run('UPDATE ctx_turns SET protected=1 WHERE id=?', this.turn)
    this.s.run("UPDATE ctx_ops SET result='' WHERE turn=?", this.turn)
    if (this.taskId) this.s.run('DELETE FROM ctx_sessions WHERE task=?', this.taskId)
  }
  link(kind, refs) {
    if (this.protect || this.closed) return
    for (const n of new Set(refs))
      if (Number.isSafeInteger(n) && n > 0)
        this.s.run('INSERT OR IGNORE INTO ctx_inputs VALUES(?,?,?)', this.turn, kind, n)
  }
  inheritSources(id) {
    if (this.protect || this.closed || id === this.taskId) return
    task(this.s, this.c, id)
    this.s.run(
      `INSERT OR IGNORE INTO ctx_inputs(turn,kind,ref)
     SELECT ?,kind,ref FROM ctx_inputs WHERE turn IN (
       SELECT id FROM ctx_turns WHERE task=? UNION SELECT turn FROM ctx_writes WHERE task=?
     )`,
      this.turn,
      id,
      id,
    )
  }
  receivedExternal() {
    this.external = true
    this.s.run('UPDATE ctx_turns SET external=1 WHERE id=?', this.turn)
    if (this.taskId) this.s.run('UPDATE ctx_tasks SET external=1 WHERE id=?', this.taskId)
  }
  touchTool(name, id = this.taskId) {
    if (this.protect) return
    if (!id) {
      ;(this.touched ??= new Set()).add(name)
      return
    }
    const row = task(this.s, this.c, id, true)
    const list = JSON.parse(row.tools)
    if (!list.includes(name))
      this.s.run('UPDATE ctx_tasks SET tools=? WHERE id=?', JSON.stringify([...list, name]), id)
  }
  newRequest(paid = false) {
    this.guard()
    this.s.run('UPDATE ctx_turns SET requests=requests+1 WHERE id=?', this.turn)
    if (paid && !this.protect) {
      // Approval is reserved before dispatch. In-flight provider calls with
      // unknown delivery status must never be replayed after a restart.
      this.request = this.begin('model', { attempt: this.turn + '-' + stamp() })
    }
  }
  confirmRequest() {
    if (this.request) {
      this.end(this.request, { ok: true, request: '已收到响应' })
      this.request = null
    }
  }
  repeated(name, input) {
    if (!this.taskId || (!this.c.resume && !this.handoff)) return false
    return !!this.s.one(
      "SELECT 1 FROM ctx_ops WHERE task=? AND digest=? AND (turn<>? OR id<=?) AND state IN ('ok','unknown','blocked','pending')",
      this.taskId,
      effectKey(this.s, this.c, name, input),
      this.turn,
      this.handoff || 0,
    )
  }
  // Light mode can combine several mutations with a chat bubble. Keep the
  // individual successful note IDs for a later switch back to MCP tools.
  filterNotes(update) {
    if (!this.taskId || !this.c.resume) return
    const seen = (kind, text, member) =>
      typeof text === 'string' &&
      text.trim() &&
      (kind === 'relation'
        ? typeof member === 'string' && this.repeated('update_relationship', { text, member })
        : this.repeated('write_memory', { text, kind }))
    if (seen('event', update.remember)) delete update.remember
    if (seen('self', update.self)) delete update.self
    if (seen('relation', update.impression, update.with)) delete update.impression
    if (Array.isArray(update.changes))
      update.changes = update.changes.filter(item => {
        if (!['self', 'remember', 'relation', 'reflect', 'goal', 'values'].includes(item?.op)) return true
        return !seen(item.op === 'remember' ? 'event' : item.op, item.value, item.target)
      })
  }
  lightNotes(after) {
    if (this.protect || after == null) return
    const notes = this.s.all(
      'SELECT id,target,kind,body FROM notes WHERE owner=? AND room=? AND id>? AND archived=0',
      this.c.actor,
      this.c.room,
      after,
    )
    for (const { id, target, kind, body } of notes) {
      this.link('note', [id])
      if (!['memory', 'event', 'self', 'relation', 'reflect', 'goal', 'values'].includes(kind)) continue
      const op =
        kind === 'relation'
          ? this.begin('update_relationship', { member: target, text: body })
          : this.begin('write_memory', { text: body, kind })
      this.end(op, { ok: true, id, kind, saved: true })
    }
  }
  begin(name, input, callId = null) {
    if (this.protect || reads.has(name) || explicit.has(name)) return null
    if (name === 'lab_library' && ['search', 'info', 'leads'].includes(input.action || 'search')) return null
    if (name === 'lab_notebook' && input.kind === '查看') return null
    const { s, c } = this
    this.guard()
    if (
      (research.has(name) ||
        (c.event === 'research' &&
          ['lab_trial', 'lab_plan', 'lab_finding', 'lab_annotation', 'lab_library'].includes(name))) &&
      !this.taskId
    )
      this.pin()
    const digest = effectKey(s, c, name, input)
    if (this.taskId) {
      const prev = s.one(
        `SELECT id,state,result FROM ctx_ops WHERE task=? AND digest=? AND (turn<>? OR id<=?)
      AND state IN ('ok','blocked','pending','unknown') ORDER BY id DESC LIMIT 1`,
        this.taskId,
        digest,
        this.turn,
        this.handoff || 0,
      )
      // An explicit new invocation may use different scripts/data at the same
      // relative path. Keep unresolved effects blocked, but never pass off a
      // previous successful invocation as a fresh run or file snapshot.
      if (
        prev &&
        !(
          prev.state === 'ok' &&
          ['workspace_run', 'workspace_import', 'share_file', 'share_directory'].includes(name)
        )
      ) {
        check(prev.state === 'ok' && prev.result, '该操作的结果不明或已封存，不会重试。')
        if (outbound.has(name)) this.receivedExternal()
        const result = JSON.parse(prev.result)
        if (['write_file', 'share_artifact'].includes(name))
          check(
            s.one(
              'SELECT 1 FROM agent_files WHERE id=? AND version=? AND actor=?',
              result.id,
              result.version,
              c.actor,
            ),
            '文件已在上次写入后改变，请先查阅当前版本，未自动覆盖。',
          )
        if (['write_memory', 'write_diary', 'update_relationship'].includes(name))
          check(
            s.one('SELECT 1 FROM notes WHERE id=? AND owner=? AND archived=0', result.id, c.actor),
            '上次写入的记录已被修改或归档，未重复写入。',
          )
        return {
          replay: {
            ...result,
            ok: true,
            replayed: true,
            previousReceipt: prev.id,
            notice: '已核实此前成功，不再重复执行。',
          },
        }
      }
    }
    if (name !== 'model') this.touchTool(name)
    const op = s.run(
      "INSERT INTO ctx_ops(turn,task,tool,digest,callId,state,created) VALUES(?,?,?,?,?,'pending',?)",
      this.turn,
      this.taskId ?? null,
      name,
      digest,
      callId,
      stamp(),
    ).lastInsertRowid
    return { id: op, name }
  }
  end(op, data, unknown = false) {
    if (!op?.id || this.s.closed || this.closed) return
    const { s, c } = this
    const ok = data?.ok !== false && data?.sent !== false
    const status = unknown ? 'unknown' : ok ? 'ok' : 'failed'
    const body = this.protect || data?.sent === false ? '' : JSON.stringify(minimal(data || {}, op.name))
    if (
      !s.run(
        "UPDATE ctx_ops SET state=?,result=?,ended=? WHERE id=? AND state='pending'",
        status,
        body,
        stamp(),
        op.id,
      ).changes
    )
      return
    if (!this.protect && ok) {
      if (data?.sent && data.seq && ['send_message', 'mention_member', 'send_image'].includes(op.name)) {
        s.run(
          `INSERT OR IGNORE INTO ctx_publications(seq,frame)
          SELECT m.seq,f.id FROM messages m JOIN ctx_turns t ON m.sender=t.actor AND m.room=t.room
          JOIN ctx_frames f ON f.turn=t.id WHERE t.id=? AND m.seq=? AND t.protected=0 ORDER BY f.id DESC LIMIT 1`,
          this.turn,
          data.seq,
        )
      }
      if (op.name !== 'send_private_message' && data.seq) this.link('message', [data.seq])
      if (outbound.has(op.name)) this.receivedExternal()
      if (['write_file', 'share_artifact'].includes(op.name) && data.id) this.link('file', [data.id])
      if (['write_memory', 'write_diary', 'update_relationship', 'edit_memory'].includes(op.name) && data.id)
        this.link('note', [data.id])
      if (this.taskId && op.name !== 'model') this.save('工具完成 · ' + op.name)
    }
  }
  requestAlert(stepsLeft, remaining, deadline) {
    const seconds = Math.ceil((deadline - stamp()) / 1000)
    if (stepsLeft > 3 && (remaining == null || remaining > 1) && seconds > 60) return
    if (!this.soft) {
      this.soft = true
      this.save('接近工具、时间或请求上限')
    }
    return (
      '本轮还剩约 ' +
      Math.max(0, seconds) +
      ' 秒、' +
      Math.max(0, stepsLeft) +
      ' 个工具步骤' +
      (remaining != null ? '、' + remaining + ' 次后续模型请求' : '') +
      '。可保存已验证结果和后续计划。不会自动延长。'
    )
  }

  manage(input) {
    const { s, c } = this
    const r = this.guard()
    check(!this.protect && !this.external, '本次行动不能修改私人工作资料。')
    const memory = { ...c },
      previous = this.prior,
      wasExplicit = this.explicit
    try {
      return atomic(s, () => {
        const { action = 'update', task: id, version, goal } = input
        const fresh = action === 'new' || (!this.taskId && !id && ['update', 'save'].includes(action))
        check(action !== 'new' || (!id && !version), '新任务不能指定旧编号。')
        if (fresh) {
          check(action !== 'new' || goal, '新任务需要目标。')
          const target = goal || goalFor(s, c, c.job)
          if (target) {
            const old = s.one(
              'SELECT * FROM ctx_tasks' +
                clause +
                " AND goal=? AND (hold='owner' OR state NOT IN ('completed','abandoned','archived','terminated')) ORDER BY id DESC LIMIT 1",
              ...args(c),
              target,
            )
            if (old) {
              check(
                usable(s, c, old) && !old.project && !blocked(s, c, old.id),
                '已有同名任务被锁定，请先核查。',
              )
              return {
                task: old.id,
                state: old.state,
                version: old.version,
                replayed: true,
                notice: '已有此目标，未重复创建。',
              }
            }
          }
          check(
            s.one('SELECT count(*) n FROM ctx_tasks' + clause + open, ...args(c)).n < 40,
            '未归档工作过多，请先整理。',
          )
          if (this.taskId) {
            check(!c.job, '工作台阶段不允许切换任务。')
            this.save('另建工作')
            const alt = seedTask(s, c, goal, 'active', '另建工作', false)
            return checkpointed(s, c, alt.id, '另建工作', this.turn)
          }
          this.pin(target)
        }
        let row = task(s, c, id || this.taskId)
        if (
          c.event === 'research' &&
          this.taskId &&
          this.taskId !== row.id &&
          ['resume', 'update', 'save'].includes(action)
        )
          check(
            false,
            '当前研究工作是 #' +
              this.taskId +
              '，本轮不能改写另一项工作。记本轮进度请省略 task 和 version，旧工作可另行恢复。',
          )
        check(!terminal.includes(row.state), '任务已经结束。')
        check(!row.project || row.project === c.job?.id, '只允许在该工作台阶段修改。')
        if (id && !fresh) check(version === row.version, '修改指定任务时请提供当前版本。')
        if (version != null) check(version === row.version, '任务版本已变化。')
        check(
          !s.one('SELECT id FROM ctx_turns WHERE task=? AND ended IS NULL AND id<>?', row.id, this.turn),
          '该任务正在其他行动中处理。',
        )
        if (action === 'resume') {
          check(!blocked(s, c, row.id), '有未核查的回执。')
          check(!c.job || row.id === this.taskId, '本阶段只能处理当前项目。')
          check(!this.taskId || this.taskId === row.id, '一次行动只延续一项工作，可另行安排下次行动。')
          if (!this.taskId) {
            c.resume = true
            this.prior = viewTask(row)
            attach(s, c, row)
          }
        }
        if (action === 'update' || action === 'save') {
          check(!this.taskId || this.taskId === row.id, '请先恢复要更新的任务。')
          if (!this.taskId) {
            check(!blocked(s, c, row.id), '有未核查的回执。')
            c.resume = true
            this.prior = viewTask(row)
            attach(s, c, row)
          }
        }
        if (input.goal && input.goal !== row.goal)
          check(
            !s.one(
              'SELECT 1 FROM ctx_tasks' + clause + " AND id<>? AND goal=? AND hold<>''",
              ...args(c),
              row.id,
              input.goal,
            ),
            '该目标已被锁定。',
          )
        const body = JSON.parse(row.body)
        for (const field of workFields) if (input[field] !== undefined) body[field] = input[field]
        if (input.messages) {
          for (const seq of input.messages) {
            const m = s.message(c.room, seq)
            check(
              !s.disabledTools(c.actor).includes('read_group_history') &&
                seq > c.joined &&
                m &&
                !noMemory(m.body) &&
                !privateMaterial(m.body),
              '消息不在当前授权范围内。',
            )
          }
          body.messages = input.messages
          this.link('message', input.messages)
        }
        if (input.files) {
          for (const id of input.files) {
            const file = s.one('SELECT * FROM agent_files WHERE id=?', id)
            const project =
              file?.project &&
              s.one('SELECT * FROM agent_projects WHERE room=? AND id=?', c.room, file.project)
            check(
              !s.disabledTools(c.actor).includes('read_file') &&
                file &&
                (file.project
                  ? project && JSON.parse(project.access)[c.actor] === c.joined
                  : file.actor === c.actor && file.privateRoom === (r.kind === 'direct' ? c.room : null)),
              '无权关联该文件。',
            )
          }
          body.files = input.files
          this.link('file', input.files)
          this.touchTool('read_file')
        }
        const state = {
          new: 'active',
          update: row.state,
          save: row.state,
          wait: 'waiting',
          defer: 'deferred',
          pause: 'paused',
          resume: 'active',
          complete: 'completed',
          abandon: 'abandoned',
        }[action]
        check(state, '不支持此操作。')
        check(!row.project || ['update', 'save'].includes(action), '工作台项目的开始和结束由阶段进度管理。')
        let schedule = {}
        if (!['update', 'save'].includes(action)) schedule = { due: null, waiting: null, afterSeq: null }
        if (action === 'wait' || action === 'defer') {
          this.touchTool('wake_later', row.id)
          check(!s.disabledTools(c.actor).includes('wake_later'), '唤醒权限已撤销。')
          if (input.minutes != null) schedule.due = stamp() + input.minutes * 60000
          if (input.at != null) {
            check(input.at > stamp() && input.at <= stamp() + 366 * 86400000, '请选择一年内的未来时间。')
            schedule.due = input.at
          }
          if (action === 'wait') {
            const member =
              input.member &&
              ['me', ...r.members].find(x => x === input.member || s.person(x)?.name === input.member)
            check(!input.member || (member && member !== c.actor), '等待对象不在本会话。')
            check(member || input.topic, '请指定等待成员或关键词。')
            schedule.waiting = JSON.stringify({ member, topic: input.topic })
            schedule.afterSeq = s.last(c.room)?.seq || 0
          }
          if (action === 'defer') check(schedule.due, '请指定计划时间。')
        }
        const desc = {
          new: '新任务',
          update: '更新进展',
          save: '手动检查点',
          wait: '等待反馈',
          defer: '计划稍后继续',
          pause: '成员搁置',
          resume: '成员主动继续',
          complete: '成员标记完成',
          abandon: '成员放下任务',
        }[action]
        if (row.id !== this.taskId) {
          s.run('INSERT OR IGNORE INTO ctx_writes VALUES(?,?)', this.turn, row.id)
          this.touchTool('manage_task', row.id)
        }
        row = mutate(s, c, row, {
          state,
          body: JSON.stringify(body),
          goal: goal || row.goal,
          reason: desc,
          ...schedule,
        })
        if (row.id === this.taskId) this.explicit = true
        if (terminal.includes(state)) s.run('DELETE FROM ctx_sessions WHERE task=?', row.id)
        return {
          ...checkpointed(s, c, row.id, desc, this.turn),
          state,
          due: row.due,
          scheduled: !!row.due || !!row.waiting,
          automatic: r.kind === 'group' && r.autonomy !== 'off' && r.mode === 'natural',
        }
      })
    } catch (e) {
      // A rejected version or invalid source rolls back SQLite and the
      // in-memory binding together. The same agent can correct the arguments.
      for (const k of Object.keys(c)) if (!(k in memory)) delete c[k]
      Object.assign(c, memory)
      this.prior = previous
      this.explicit = wasExplicit
      throw e
    }
  }
  finish({ reason = '', failed = false, stopped = false, completed = false } = {}) {
    if (this.closed) return
    clearInterval(this.timer)
    const { s, c } = this
    if (s.closed) return
    const turn = s.one('SELECT * FROM ctx_turns WHERE id=? AND ended IS NULL', this.turn)
    if (!turn) {
      this.closed = true
      return
    }
    atomic(s, () => {
      if (
        !this.taskId &&
        !this.protect &&
        !turn.protected &&
        c.event !== 'consolidate' &&
        (failed || stopped) &&
        turn.requests &&
        s.room(c.room)?.joined[c.actor] === c.joined
      ) {
        seedTask(s, c, goalFor(s, c, c.job), 'active', '行动中断')
        for (const t of this.touched || []) this.touchTool(t)
      }
      s.run("UPDATE ctx_ops SET state='unknown',ended=? WHERE turn=? AND state='pending'", stamp(), this.turn)
      const row = this.row
      if (row && row.hold !== 'removed' && !terminal.includes(row.state)) {
        const unknown = blocked(s, c, row.id)
        let next
        if (row.hold) next = null
        else if (unknown)
          next = { state: 'paused', hold: 'uncertain', reason: '操作回执不完整，等待本人核查' }
        else if (stopped || this.protect)
          next = { state: 'paused', hold: 'owner', reason: reason || '用户暂停或授权变化' }
        else if (c.job && completed) next = { state: 'completed', reason: '阶段成果已提交' }
        else if (failed || c.job)
          next = {
            state: 'interrupted',
            reason: reason || '当前阶段尚未交付',
            hold: c.job
              ? ''
              : ['deepseek', 'anthropic', 'custom', 'openai', 'gemini'].includes(turn.provider)
                ? 'review'
                : '',
          }
        else if (optional.includes(row.state)) next = null
        else if (this.explicit || c.resume)
          next =
            row.attempts >= 3
              ? { state: 'paused', reason: '三次空闲检查后已搁置' }
              : { state: 'active', reason: reason || '保留待办' }
        else next = { state: 'completed', reason: '本轮工具已完成' }
        if (next) mutate(s, c, row, next)
        const saved = this.row
        checkpoint(s, c, row.id, saved.reason || '结束行动', this.turn)
        if (saved.hold || terminal.includes(saved.state))
          s.run('DELETE FROM ctx_sessions WHERE task=?', row.id)
      }
      if (!row) s.run('DELETE FROM ctx_ops WHERE turn=?', this.turn)
      s.run('UPDATE ctx_turns SET ended=?,reason=? WHERE id=?', stamp(), reason || '行动结束', this.turn)
      s.run(
        "UPDATE ctx_compress SET status='中断',ended=? WHERE turn=? AND ended IS NULL",
        stamp(),
        this.turn,
      )
    })
    this.closed = true
  }
}
// Restart only marks incomplete actions. It never calls a model or a tool.
export function recoverWork(s, reason = '上次服务意外退出') {
  if (s.closed) return
  atomic(s, () => {
    for (const t of s.all('SELECT * FROM ctx_turns WHERE ended IS NULL')) {
      const c = { ...t, turn: t.id, taskId: t.task, resume: !!t.resumed }
      if (!t.protected && s.room(t.room)?.joined[t.actor] === t.joined) {
        if (!c.taskId && t.requests && t.event !== 'consolidate')
          seedTask(s, c, goalFor(s, c), 'interrupted', reason)
        if (c.taskId) {
          s.run(
            "UPDATE ctx_ops SET state='unknown',ended=? WHERE turn=? AND state='pending'",
            stamp(),
            c.turn,
          )
          const row = task(s, c, c.taskId, true)
          const unknown = blocked(s, c, c.taskId)
          if (!row.hold && !terminal.includes(row.state)) {
            mutate(s, c, row, {
              state: 'interrupted',
              reason: unknown ? reason + ' · 存在未核查回执' : reason,
              hold: unknown ? 'uncertain' : row.project ? '' : 'review',
            })
            checkpoint(s, c, c.taskId, reason, t.id)
          }
        }
      }
      s.run('UPDATE ctx_turns SET ended=?,reason=? WHERE id=?', stamp(), reason, t.id)
    }
    s.run("UPDATE ctx_compress SET status='中断',ended=? WHERE ended IS NULL", stamp())
  })
}
