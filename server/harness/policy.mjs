import { z } from 'zod'
import { isDeepStrictEqual } from 'node:util'
import { reasoningSchema } from './reasoning.mjs'
import { freeze } from '../context/book.mjs'
import { check, Notice } from '../store.mjs'
import { existsSync } from 'node:fs'
import { binaries } from './process.mjs'
// A limit can stop a native loop after one or more real, irreversible effects.
export class ActionLimit extends Notice {
  constructor(message, segment = '') {
    super(message)
    this.segment = segment
  }
}

// Integer microdollars throughout. Never round the remaining amount up when
// telling the owner why the next request could not be admitted.
export function requireReservation(scope, limit, held, requested) {
  const remaining = Math.max(0, limit - held)
  if (requested <= remaining) return
  const dollars = n => '$' + (n / 1e6).toFixed(6)
  throw new ActionLimit(
    scope +
      '费用预留不足。剩余 ' +
      dollars(remaining) +
      '，这次需预留 ' +
      dollars(requested) +
      '，未发送该请求。可在「行动中心 → 权限与额度」调整上限。',
  )
}
// Server-owned limits for one participant in one phase of an owner-started job.
// No monetary limits or permissions are stored here. They always come from the member.
export const collaborationLimits = Object.freeze({ steps: 32, seconds: 600, requests: 12 })
export const activeLimit = s => Math.max(1, Math.min(6, Number(s.pref('agent:concurrency', '3')) || 3))
export const adapters = {
  codex: 'codex',
  agy: 'agy',
  deepseek: 'opencode',
  anthropic: 'opencode',
  local: 'opencode',
  local9: 'opencode',
}
export const paid = p => ['deepseek', 'anthropic'].includes(p)
export function availability() {
  return Object.fromEntries(Object.entries(binaries).map(([key, path]) => [key, !!path && existsSync(path)]))
}
const num = (min, max) => z.number().int().min(min).max(max)
export const policySchema = z.strictObject({
  mode: z.enum(['light', 'native']).default('light'),
  paused: z.boolean().default(false),
  steps: num(1, 32).default(12),
  seconds: num(15, 300).default(120),
  requests: num(1, 16).default(6),
  cents: num(0, 500).default(0),
  dailyCents: num(0, 5000).default(0),
  settleFlash: z.boolean().optional(),
  reasoning: reasoningSchema.optional(),
  disabled: z
    .array(z.string().regex(/^[a-z_]{1,40}$/))
    .max(80)
    .default([]),
})
export function policy(s, actor) {
  const row = s.one('SELECT policy FROM agent_controls WHERE actor=?', actor)
  return policySchema.parse(row ? JSON.parse(row.policy) : {})
}
// A checkbox list is a set. The native default is implicit except for review,
// where an omitted choice inherits the enclosing workflow's effort.
function effectivePolicy(p) {
  const { reasoning, disabled, settleFlash, ...rest } = p
  const value = { ...rest, disabled: [...new Set(disabled)].sort(), settleFlash: !!settleFlash }
  if (reasoning) {
    const { provider, model, ...scenes } = reasoning
    for (const [key, level] of Object.entries(scenes))
      if (!level || (level === 'native' && key !== 'review')) delete scenes[key]
    if (Object.keys(scenes).length) value.reasoning = { provider, model, ...scenes }
  }
  return value
}
export const samePolicy = (a, b) => isDeepStrictEqual(effectivePolicy(a), effectivePolicy(b))
export function savePolicy(s, actor, input) {
  const p = s.person(actor)
  check(p && actor !== 'me', '找不到这位成员。')
  const saved = policy(s, actor)
  const next = policySchema.parse(input)
  if (next.reasoning && (next.reasoning.provider !== p.provider || next.reasoning.model !== p.model))
    delete next.reasoning
  check(next.mode === 'light' || adapters[p.provider], '当前渠道仅支持轻量模式。')
  // Preserve the exact stored order too. Live clients bind to the grant,
  // and a redundant save of an already paused member must not freeze it again.
  if (samePolicy(saved, next)) return saved
  s.run('INSERT OR REPLACE INTO agent_controls(actor,policy) VALUES(?,?)', actor, JSON.stringify(next))
  const revoked = next.disabled.filter(x => !saved.disabled.includes(x))
  if (next.paused || revoked.length) {
    freeze(s, {
      actor,
      tools: next.paused ? undefined : revoked,
      reason: next.paused ? '用户暂停成员' : '用户撤销工具授权',
    })
  }
  if (next.paused || revoked.length || next.mode !== saved.mode)
    s.run('DELETE FROM ctx_sessions WHERE task IN (SELECT id FROM ctx_tasks WHERE actor=?)', actor)
  return next
}
export { budgetForDay as today } from './billing.mjs'
// 0.10.2 lost the underlying stop code. Flag the receipt pattern as a
// hypothesis, only for display and an owner-requested, verified handoff.
export function legacyClip(s, run) {
  return (
    run?.event === 'research' &&
    run.provider === 'deepseek' &&
    run.status === 'error' &&
    run.detail.startsWith('OpenCode ACP 连接失败') &&
    s.one(
      'SELECT count(*) n FROM (SELECT output FROM usage_log WHERE run=? ORDER BY id DESC LIMIT 3) WHERE output=1024',
      run.id,
    ).n === 3
  )
}
export function audit(s, room, limit = 35, { actor = '', issues = false } = {}) {
  // Filter before limiting. An older failure should remain findable after many successful turns.
  const where = ['r.room=?']
  const args = [room]
  if (actor) {
    where.push('r.actor=?')
    args.push(actor)
  }
  if (issues)
    where.push(`(r.status IN ('error','stopped','partial') OR EXISTS (
    SELECT 1 FROM agent_calls c WHERE c.run=r.id AND c.status IN ('error','stopped')
  ))`)
  const runs = s.all(
    'SELECT r.* FROM agent_runs r WHERE ' + where.join(' AND ') + ' ORDER BY r.id DESC LIMIT ?',
    ...args,
    limit,
  )
  if (!runs.length) return []
  // The bounded list of run IDs already passed the owner, room and optional
  // actor filters. Never fetch details for unselected runs.
  const ids = JSON.stringify(runs.map(row => row.id))
  const efforts = new Map(),
    calls = new Map(),
    native = new Map(),
    measured = new Set()
  for (const { run, entry, ...fields } of s.all(
    `WITH latest AS (
        SELECT u.run,max(e.entry) entry FROM usage_log u
        LEFT JOIN reasoning_receipts e ON u.id=e.entry
        WHERE u.run IN (SELECT value FROM json_each(?)) GROUP BY u.run
      ) SELECT x.run,e.* FROM latest x LEFT JOIN reasoning_receipts e ON x.entry=e.entry`,
    ids,
  )) {
    measured.add(run)
    if (entry != null && !efforts.has(run)) efforts.set(run, { entry, ...fields })
  }
  for (const row of s.all(
    'SELECT * FROM agent_calls WHERE run IN (SELECT value FROM json_each(?)) ORDER BY run,id',
    ids,
  )) {
    if (!calls.has(row.run)) calls.set(row.run, [])
    calls.get(row.run).push(row)
  }
  const research = runs.filter(row => row.event === 'research').map(row => row.id)
  if (research.length) {
    const selected = JSON.stringify(research)
    for (const { run, ...fields } of s.all(
      'SELECT run,version,state,environment,web,files FROM lab_native_runs WHERE run IN (SELECT value FROM json_each(?))',
      selected,
    ))
      native.set(run, { ...fields, actions: [] })
    if (native.size) {
      for (const { run, pos, ...action } of s.all(
        `SELECT * FROM (
          SELECT run,tool,status,summary,created,row_number() over(partition by run order by id desc) pos
          FROM lab_execution WHERE run IN (SELECT value FROM json_each(?))
        ) WHERE pos<=60 ORDER BY run,pos DESC`,
        selected,
      ))
        native.get(run)?.actions.push(action)
    }
  }
  const costs = new Map()
  const paid = runs.filter(r => r.reserved > 0).map(r => r.id)
  if (paid.length) {
    for (const { run, ...fields } of s.all(
      `SELECT x.value run,coalesce(sum(coalesce(a.used,u.reserved)),0) net,
          count(a.entry) settled, count(u.id) receipts,
          sum(l.actual) FILTER(WHERE u.provider='deepseek') yuanNano,
          count(l.actual) FILTER(WHERE u.provider='deepseek') yuanReceipts
        FROM json_each(?) x LEFT JOIN usage_log u ON u.run=x.value AND u.reserved>0
        LEFT JOIN agent_costs a ON a.entry=u.id AND u.actor=a.actor AND a.gross=u.reserved
        LEFT JOIN lab_charges l ON l.usage=u.id GROUP BY x.value`,
      JSON.stringify(paid),
    ))
      costs.set(run, fields)
  }
  // Pair each interrupted run with its first actual successor in this batch.
  // A queued timer alone is never proof of resumption.
  const continued = new Map(),
    recovery = new Map()
  const failed = runs.filter(r => r.event === 'research' && r.status !== 'ok' && r.ended).map(r => r.id)
  if (failed.length) {
    const selected = JSON.stringify(failed)
    for (const { previous, ...fields } of s.all(
      `SELECT t.run previous,n.started,n.run FROM lab_turns t JOIN lab_runs b ON b.id=t.batch
        JOIN lab_turns n ON n.id=(SELECT min(id) FROM lab_turns
          WHERE batch=t.batch AND actor=t.actor AND id>t.id AND run IS NOT NULL)
        WHERE t.run IN (SELECT value FROM json_each(?)) AND EXISTS(
          SELECT 1 FROM lab_events e WHERE e.topic=b.topic AND e.actor=t.actor
          AND e.kind='continuation' AND e.created=t.ended)`,
      selected,
    ))
      continued.set(previous, fields)
    for (const { run, ...fields } of s.all(
      `SELECT t.run,k.kind,k.attempts,k.due FROM lab_turns t
      JOIN lab_recovery k ON k.batch=t.batch AND k.actor=t.actor JOIN lab_limits m ON m.actor=t.actor AND m.batch=t.batch
      JOIN lab_runs b ON b.id=t.batch WHERE t.run IN (SELECT value FROM json_each(?)) AND b.ended IS NULL AND m.reason=''
      AND t.id=(SELECT max(id) FROM lab_turns WHERE batch=t.batch AND actor=t.actor)`,
      selected,
    ))
      recovery.set(run, fields)
  }
  return runs.map(run => ({
    ...run,
    effort: efforts.get(run.id),
    native: native.get(run.id),
    ...(run.reserved > 0 && {
      cost: costs.get(run.id),
      repeatedLimit: legacyClip(s, run),
    }),
    ...(run.event === 'research' &&
      run.status !== 'ok' &&
      run.ended && {
        continued: continued.get(run.id),
        recovery: recovery.get(run.id),
      }),
    legacyTokens: run.tokens > 0 && run.provider !== 'codex' && !measured.has(run.id),
    calls: calls.get(run.id) || [],
  }))
}
export function recover(s) {
  const now = Date.now()
  s.run("UPDATE talk_log SET ended=?,outcome='已中断' WHERE ended IS NULL", now)
  s.run("UPDATE agent_calls SET ended=?,status='stopped',result='上次服务已退出' WHERE status='running'", now)
  s.run(
    "UPDATE agent_runs SET ended=?,status='stopped',detail='上次服务已退出，未自动重试' WHERE status='running'",
    now,
  )
}

export function nativeStatus(s, run) {
  const row = s.one('SELECT version,state,environment,web,files FROM lab_native_runs WHERE run=?', run)
  if (!row) return
  return {
    ...row,
    actions: s
      .all('SELECT tool,status,summary,created FROM lab_execution WHERE run=? ORDER BY id DESC LIMIT 60', run)
      .reverse(),
  }
}
