// Local to one member of one authorized batch. Nothing in this module can
// allocate money, raise request ceilings or call a provider.
import { z } from 'zod'
import { id, text, event } from './core.mjs'
import { usable } from '../context/book.mjs'
import { legacyClip } from '../harness/policy.mjs'

export const memberAction = z.strictObject({
  topic: id,
  batch: id,
  actor: text(60),
  action: z.enum(['pause', 'retry']),
})
export const memberHold = '负责人已暂停本成员。'
export const settingsHold = '成员设置已更新，等待恢复。'
export const isMemberHold = reason => reason === memberHold || reason === settingsHold
export const topicHold = '负责人暂停，确认后的工作保留。'
export const quotaDelays = [15000, 45000, 120000]
export const failureDelays = [10000, 45000]
export const segmentNames = {
  time: '单段时间用完',
  steps: '单段工具步数用完',
  output: '输出被截断',
  context: '本段上下文已满，将从工作记录精简接续',
  transport: '原生连接中断',
  requests: '单段请求次数用完',
  quota: '暂时无法确认订阅用量',
  manual: '负责人安排继续',
  interrupt: '上段已中断',
}
export const recovery = (s, batch, actor) =>
  s.one('SELECT * FROM lab_recovery WHERE batch=? AND actor=?', batch, actor)
export const forgetRecovery = (s, batch, actor) =>
  s.run('DELETE FROM lab_recovery WHERE batch=? AND actor=?', batch, actor)
export function rememberRecovery(s, batch, actor, kind, attempts, origin, due, detail) {
  s.run(
    'INSERT OR REPLACE INTO lab_recovery(batch,actor,kind,attempts,origin,due,detail) VALUES(?,?,?,?,?,?,?)',
    batch,
    actor,
    kind,
    attempts,
    origin || null,
    due,
    detail,
  )
}
// Old installations only recorded localized text. Match only actual per-turn
// stops, never a money cap, a subscription floor or a consent change.
export function boundary(reason = '') {
  if (/^(请求已接近窗口上限，已停止并保留进度。|本机分词后超出可用窗口|模型确认本段上下文已满)/.test(reason))
    return 'context'
  if (/^研究输出(连续)?被截断/.test(reason)) return 'output'
  if (reason.startsWith('原生客户端已到本段请求上限。')) return 'requests'
  if (/^(OpenCode ACP|Codex App Server|Antigravity ACP) 通信中断/.test(reason)) return 'transport'
  if (/^(已达本次行动的模型请求次数上限|本次行动请求次数用完|剩余模型请求不足以压缩并继续)/.test(reason))
    return 'requests'
  if (/^已达到工具步数上限/.test(reason)) return 'steps'
  if (/^达到时间上限。/.test(reason)) return 'time'
  if (
    /^(无法确认 (?:Antigravity|Codex) 订阅用量|官方客户端没有返回订阅剩余额度|缺少此订阅的额度回执|订阅额度读数异常|Antigravity 未返回.*对应的订阅额度)/.test(
      reason,
    )
  )
    return 'quota'
  return ''
}
export function lastAction(s, batch, actor) {
  return s.one(
    `SELECT t.* FROM lab_turns t WHERE t.batch=? AND t.actor=? AND t.ended IS NOT NULL
    AND EXISTS(SELECT 1 FROM agent_runs r WHERE r.id=t.run AND r.requests>0)
    ORDER BY t.id DESC LIMIT 1`,
    batch,
    actor,
  )
}
export function pendingEffects(s, batch, actor) {
  return !!s.one(
    `SELECT 1 FROM lab_turns l JOIN ctx_turns t ON t.run=l.run
    JOIN ctx_ops o ON o.turn=t.id WHERE l.batch=? AND l.actor=? AND o.state IN ('unknown','pending')
    LIMIT 1`,
    batch,
    actor,
  )
}
export function manualRecovery(s, t, item, now, { immediate = true } = {}) {
  const { batch, actor } = item
  const prev = recovery(s, batch, actor)
  const prior = lastAction(s, batch, actor)
  const clipped =
    prior &&
    prior.outcome === item.reason &&
    item.reason.startsWith('OpenCode ACP 连接失败') &&
    legacyClip(s, s.one('SELECT * FROM agent_runs WHERE id=?', prior.run))
  const kind = clipped
    ? 'output'
    : /^官方额度已到当前限制|^多次无法确认订阅用量/.test(item.reason)
      ? 'quota'
      : boundary(item.reason) || prev?.kind || 'manual'
  const desired =
    prior?.explore && prior.outcome && (prev?.origin === prior.id || boundary(prior.outcome))
      ? '自由探索'
      : '继续'
  const due = immediate ? now : prev?.due || now
  rememberRecovery(
    s,
    batch,
    actor,
    kind,
    0,
    prior?.id,
    due,
    item.reason || prev?.detail || '负责人安排继续。',
  )
  s.run(
    "UPDATE lab_limits SET reason='',intent=?,nextAt=?,wake=? WHERE batch=? AND actor=?",
    desired,
    due,
    due,
    batch,
    actor,
  )
}
// Aborting an in-flight harness also freezes its working copy. Only a matched
// owner pause/resume pair releases that exact checkpoint. A later edit, an
// independent task lock or a different stop reason invalidates the match.
function releasedByOwner(s, t, row) {
  if (row.hold !== 'owner' || row.reason !== row.stopReason || !row.reason.startsWith('已停止。'))
    return false
  const group = row.outcome === topicHold
  if (!group && !isMemberHold(row.outcome)) return false
  const point = s.one(
    'SELECT turn,version,state FROM ctx_points WHERE task=? ORDER BY id DESC LIMIT 1',
    row.id,
  )
  if (point?.turn !== row.stopTurn || point.version !== row.version || point.state !== 'paused') return false
  return !!s.one(
    `SELECT 1 FROM lab_events p JOIN lab_events r ON r.topic=p.topic AND r.id>p.id
    WHERE p.topic=? AND p.created=? AND p.kind=? AND p.actor=?
      AND r.kind=? AND r.actor=? LIMIT 1`,
    t.id,
    row.stopAt,
    group ? 'paused' : 'member_pause',
    group ? 'system' : row.actor,
    group ? 'resume' : 'member_retry',
    group ? 'me' : row.actor,
  )
}
// Only an acknowledged, same-batch checkpoint can be resumed. An interrupted
// paid conversation normally needs owner review. A segment of a running
// research grant already has explicit limits and still reauthorizes each call.
export function recoverTask(s, t, item, prior) {
  if (!prior?.origin || t.current !== item.batch || item.reason) return
  const { actor, batch } = item
  // A long backoff can leave the scheduler's input snapshot in 'waiting'.
  // Validate the live state written by launch, not the pre-launch object.
  const row = s.one(
    `SELECT a.*,l.outcome,l.ended stopAt,c.reason stopReason,c.id stopTurn FROM lab_turns l JOIN ctx_turns c ON c.run=l.run
    JOIN lab_topics v ON v.id=? AND v.current=l.batch AND v.state='running'
    JOIN ctx_tasks a ON a.id=c.task WHERE l.batch=? AND l.actor=? AND l.id=? AND l.ended IS NOT NULL
    AND c.protected=0 AND a.state IN ('interrupted','paused') AND a.project IS NULL`,
    t.id,
    batch,
    actor,
    prior.origin,
  )
  if (!row) return
  const c = { room: t.room, actor, joined: s.room(t.room).joined[actor] }
  const segment = boundary(row.outcome) || (row.reason === prior.detail ? prior.kind : '')
  if (row.state === 'paused') {
    if (!releasedByOwner(s, t, row)) return
  } else if (
    row.hold &&
    !(
      row.hold === 'review' &&
      ['steps', 'time', 'requests', 'output', 'transport', 'context'].includes(segment)
    )
  )
    return
  if (!usable(s, c, { ...row, hold: '' })) return
  if (s.one("SELECT 1 FROM ctx_ops WHERE task=? AND state IN ('unknown','pending')", row.id)) return
  if (row.hold)
    s.run(
      "UPDATE ctx_tasks SET hold='',state='interrupted',version=version+1 WHERE id=? AND hold=? AND version=?",
      row.id,
      row.hold,
      row.version,
    )
  return row.id
}
export function queueContinuation(s, t, item, lease, kind, attempts, at, delay, detail) {
  const { batch, actor } = item
  const quota = kind === 'quota'
  const prior = recovery(s, batch, actor)
  const due = at + delay
  // A transport failure at handshake (like a failed quota check) has no
  // model turn of its own. Never replace a resumable task with an empty run.
  const last = lastAction(s, batch, actor)
  const origin = last?.id === lease.turn ? lease.turn : prior?.origin || last?.id
  rememberRecovery(s, batch, actor, kind, attempts, origin, due, detail)
  s.run(
    `UPDATE lab_limits SET reason='',nextAt=?,intent=?,wake=? WHERE batch=? AND actor=?`,
    due,
    lease.explore ? '自由探索' : '继续',
    due,
    batch,
    actor,
  )
  event(
    s,
    t,
    actor,
    'continuation',
    segmentNames[kind] +
      '。' +
      Math.ceil(delay / 1000) +
      ' 秒后' +
      (quota ? '重新检查额度，未发起推理。' : '核对回执并接续，仍使用本轮余额。'),
    { attention: 0, now: at },
  )
}
// Preserve useful locators, not raw arguments, hidden notes, interim drafts
// or external responses. Only same-identity, same-batch, granted tools.
export function resumeBrief(c) {
  const { store: s, study, actor } = c
  const prior = study.recovery
  if (!prior) return
  const info = { reason: segmentNames[prior.kind] || '接续上次行动' }
  if (prior.kind === 'output')
    info.action = '上次输出超长。把长代码、论证和数据拆成可独立核验的几步，先复用已完成的部分。'
  if (
    !prior.origin ||
    study.blind ||
    !c.enabled('lab_board') ||
    c.disabled.some(k => ['get_working_memory', 'load_checkpoint'].includes(k))
  )
    return info
  const run = s.one(
    `SELECT a.id,a.steps,a.requests FROM lab_turns l JOIN agent_runs a ON a.id=l.run
    JOIN ctx_turns x ON x.run=a.id JOIN lab_runs b ON b.id=l.batch
    WHERE l.id=? AND b.topic=? AND l.batch=? AND a.actor=? AND l.actor=a.actor AND a.room=?
    AND l.ended IS NOT NULL AND x.protected=0 AND x.joined=?`,
    prior.origin,
    study.topic,
    study.batch.id,
    actor,
    c.id,
    c.joined,
  )
  if (!run) return info
  const receipts = []
  const fields = [
    'entry',
    'trial',
    'doc',
    'task',
    'project',
    'meeting',
    'page',
    'part',
    'seq',
    'snapshot',
    'version',
  ]
  let errors = 0
  for (const row of s.all(
    'SELECT tool,status,result FROM agent_calls WHERE run=? ORDER BY id DESC LIMIT 36',
    run.id,
  )) {
    if (!c.enabled(row.tool)) continue
    const data = { tool: row.tool }
    if (row.status !== 'ok') {
      errors++
      if (errors > 2) continue
      data.failed = true
      if (row.tool === 'lab_trial') data.note = '检查参数和脚本长度，可拆成多个实验。'
    } else {
      try {
        const result = JSON.parse(row.result)
        for (const k of fields) if (Number.isSafeInteger(result[k])) data[k] = result[k]
        if (result.success === false) data.failed = true
      } catch {}
      if (Object.keys(data).length < 2) continue
    }
    receipts.push(data)
    if (receipts.length >= 7) break
  }
  return {
    ...info,
    previousRun: run.id,
    requests: run.requests,
    steps: run.steps,
    receipts: receipts.reverse(),
  }
}
