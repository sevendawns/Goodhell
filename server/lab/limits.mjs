import { z } from 'zod'
import { ActionLimit, activeLimit, policy } from '../harness/policy.mjs'
import { flashModel } from '../harness/billing.mjs'
import { check } from '../store.mjs'
import { isAgyModel } from '../antigravity.mjs'
import { muted } from '../social.mjs'
import { hash, id, text } from './core.mjs'
import { offline, queryFor } from '../research.mjs'
import { isMemberHold, boundary } from './recovery.mjs'
import { rates } from '../harness/relay.mjs'

const count = (min, max) => z.number().int().min(min).max(max)
const fen = count(0, 100000) // The owner specifies whole fen. Internally all arithmetic is integer nano-CNY.
// API requests are receipts, never admission tickets. A zero in the legacy
// NOT NULL columns means "no count budget for this channel".
const calls = count(0, 20000).default(0)
export const cashOnly = p => p === 'deepseek' || p === 'anthropic'
// Never infer a conversion rate. At the grant boundary the owner supplies
// separate fields. Each member/model ledger stores only its native currency.
export const minor = x => (x.provider === 'anthropic' ? x.usdCents : x.fen)
export const shareOf = (pool, provider) => (provider === 'anthropic' ? pool.usdNano || 0 : pool.nano)
const validCurrency = x =>
  x.provider === 'anthropic'
    ? x.fen === 0 && x.usdCents > 0
    : x.usdCents === 0 && (x.provider === 'deepseek' ? x.fen > 0 : x.fen === 0)
export const subscription = p => p === 'codex' || p === 'agy'
export const unit = p => (subscription(p) ? '原生回合' : '模型请求')
export const authorization = z.strictObject({
  topic: id,
  writer: z.string().trim().max(60).optional(),
  minutes: count(1, 10080),
  calls,
  fen,
  usdCents: fen.default(0),
  parallel: count(1, 6),
  explore: count(0, 60).default(15),
  flexible: z.boolean().default(false),
  cadence: count(0, 1440).default(0),
  patience: count(2, 60).default(8),
  quotaFloor: count(0, 95).default(5),
  stepLimit: count(1, 128).default(64),
  seconds: count(15, 1800).default(900),
  web: z.boolean(),
  experiments: z.boolean(),
  watch: z
    .strictObject({
      query: text(120),
      minutes: count(60, 10080),
      days: count(1, 60),
      checks: count(1, 12),
      focus: z.string().trim().max(180).default(''),
    })
    .optional(),
  modelCaps: z
    .array(
      z.strictObject({
        provider: text(40),
        model: z.string().max(150),
        calls,
        fen,
        usdCents: fen.default(0),
      }),
    )
    .max(24)
    .default([]),
  members: z
    .array(
      z.strictObject({
        actor: text(60),
        provider: text(40),
        model: z.string().max(150),
        calls,
        fen,
        usdCents: fen.default(0),
        pooled: z.boolean().default(false),
      }),
    )
    .min(1)
    .max(24),
})
export function inspectMember(s, r, item) {
  const p = s.person(item.actor)
  check(p && r.members.includes(p.id) && p.id !== 'me' && !muted(r, p.id), '成员不在课题内或已被禁言。')
  check(
    p.provider === item.provider && p.model === item.model,
    p.name + ' 的模型或渠道已变化，需要重新授权。',
  )
  const pref = policy(s, p.id)
  check(!pref.paused && pref.mode === 'native', p.name + ' 需要先在行动中心启用原生模式并解除暂停。')
  check(
    ['agy', 'codex', 'deepseek', 'anthropic', 'local', 'local9'].includes(p.provider),
    '研究模式只接受现有官方订阅、已定价的 DeepSeek、Claude API 与本地原生模型。',
  )
  if (p.provider === 'agy') check(isAgyModel(p.model), '请从当前 Antigravity 目录指定型号。')
  if (p.provider === 'codex') check(p.model, '请指定 Codex 型号。')
  if (p.provider === 'deepseek') {
    check(flashModel(p.provider, p.model) || p.model === 'deepseek-v4-pro', '此 DeepSeek 型号没有核定价格。')
    check(pref.cents && pref.dailyCents, p.name + ' 没有可用的单次和每日费用授权。')
    check((item.fen ?? item.nano) > 0, p.name + ' 需要明确设置人民币上限。')
  } else if (p.provider === 'anthropic') {
    rates(p.provider, p.model)
    check(pref.cents && pref.dailyCents, p.name + ' 没有可用的单次和每日费用授权。')
    check(!item.fen && (item.usdCents ?? item.nano) > 0, p.name + ' 使用 Claude API，需要明确的美元上限。')
  } else check((item.fen ?? item.nano) === 0 && !item.usdCents, '订阅和本地渠道不接受付费额度。')
  return p
}
export function validateLimits(s, r, input, previous = null) {
  check(!Object.hasOwn(input, 'requests'), '研究室已取消单段请求上限。请刷新窗口或从运行设置移除 requests。')
  const a = authorization.parse(input)
  if (a.writer === undefined) a.writer = defaultWriter(s, a.members)
  check(!a.writer || a.members.some(x => x.actor === a.writer), '请选择本轮已授权的撰稿成员。')
  if (!previous) check(s.pref('agent:paused') !== '1', '成员已被全局暂停。')
  check(new Set(a.members.map(x => x.actor)).size === a.members.length, '参与额度重复。')
  check(a.cadence === 0 || a.cadence >= 5, '定期组会至少间隔 5 分钟。')
  if (a.watch) {
    check(a.web && !offline(a.watch.query, { group: true }), '查新仅接受公开关键词，需同时允许联网。')
    a.watch.query = queryFor(a.watch.query)
    check(
      !a.watch.focus || a.watch.focus.split(/[,，、]/u).some(x => x.trim().length > 1),
      '本地关注词至少两个字。',
    )
  }
  for (const item of a.members) {
    const old = previous?.members.find(x => x.actor === item.actor)
    if (old) {
      check(!old.removed && r.members.includes(old.actor), '成员已移出，需新一轮授权。')
      check(
        old.model === item.model && old.provider === item.provider,
        '不能在同一批次替换已授权的模型或计费渠道。',
      )
    } else inspectMember(s, r, item)
    check(validCurrency(item), '请检查成员的付费上限，DeepSeek 用人民币，Claude API 用美元。')
    if (cashOnly(item.provider)) item.calls = 0
    else check(item.calls > 0, '请设置成员的可用次数。')
    if (item.pooled)
      check(
        (cashOnly(item.provider) || item.calls === a.calls) &&
          item.fen === (item.provider === 'deepseek' ? a.fen : 0) &&
          item.usdCents === (item.provider === 'anthropic' ? a.usdCents : 0),
        '共用额度的成员须与本轮总额一致。',
      )
  }
  if (a.members.some(m => !cashOnly(m.provider))) check(a.calls > 0, '请设置订阅回合或本地请求次数。')
  else if (!previous?.members.some(m => !cashOnly(m.provider))) a.calls = 0
  const caps = new Set()
  for (const cap of a.modelCaps) {
    if (cashOnly(cap.provider)) cap.calls = 0
    else check(cap.calls > 0, '请设置型号的可用次数。')
    const key = JSON.stringify([cap.provider, cap.model])
    check(
      !caps.has(key) &&
        [...a.members, ...(previous?.members || [])].some(
          m => m.provider === cap.provider && m.model === cap.model,
        ),
      '型号合计限制重复，或型号未参加本轮。',
    )
    check(validCurrency(cap), '请按付费型号和对应币种设置合计上限。')
    caps.add(key)
  }
  check(
    a.members.some(x => x.provider === 'anthropic')
      ? a.usdCents > 0
      : previous?.members.some(x => x.provider === 'anthropic') || a.usdCents === 0,
    '请核对本轮美元上限与 Claude API 成员。',
  )
  check(
    a.members.some(x => x.provider === 'deepseek')
      ? a.fen > 0
      : previous?.members.some(x => x.provider === 'deepseek') || a.fen === 0,
    '请核对课题人民币上限与付费成员。',
  )
  return a
}
// A nickname is never an authorization. Reuse only the previous non-paid
// choice with the same provider and model. Explicitly opting out clears the hint.
export function defaultWriter(s, members) {
  const last = s.one('SELECT actor,provider,model FROM lab_briefs ORDER BY batch DESC LIMIT 1')
  if (!last?.actor || cashOnly(last.provider)) return ''
  const match = members.find(m => m.actor === last.actor && !m.removed)
  const person = match && s.person(match.actor)
  return person?.provider === last.provider &&
    person?.model === last.model &&
    (!match.provider || match.provider === last.provider) &&
    (!match.model || match.model === last.model)
    ? last.actor
    : ''
}
export const currentRun = (s, t) =>
  t.current
    ? s.one(
        `SELECT r.*,coalesce((SELECT nano FROM lab_usd_limits WHERE batch=r.id),0) usdNano,
        coalesce((SELECT json_extract(current,'$.writer') FROM lab_settings WHERE batch=r.id ORDER BY id DESC LIMIT 1),'') writer,
        coalesce((SELECT flexible FROM lab_settings WHERE batch=r.id ORDER BY id DESC LIMIT 1),0) flexible
    FROM lab_runs r WHERE topic=? AND r.id=?`,
        t.id,
        t.current,
      )
    : null
const zeros = {
  used: 0,
  counted: 0,
  apiRequests: 0,
  freeCounted: 0,
  held: 0,
  charges: 0,
  confirmed: 0,
  tokens: 0,
  missing: 0,
  free: 0,
  freeNano: 0,
  usdCharges: 0,
  usdHeld: 0,
  usdConfirmed: 0,
  usdFree: 0,
  pending: 0,
}
export function totals(s, batch, actor = null) {
  if (!batch) return { ...zeros }
  // Aggregate totals split the two currencies. Single-member totals keep
  // the original property names in the member's one authorized currency.
  const cash = actor === null ? "u.provider<>'anthropic'" : '1'
  const row = s.one(
    `SELECT count(*) used,sum(c.held) FILTER(WHERE ${cash}) held,
    sum(coalesce(c.actual,c.held)) FILTER(WHERE ${cash}) charges,
    sum(c.actual) FILTER(WHERE ${cash}) confirmed,sum(u.total) tokens,sum(u.total IS NULL) missing,sum(c.explore) free,
    sum(c.explore*coalesce(c.actual,c.held)) FILTER(WHERE ${cash}) freeNano,
    sum(c.held) FILTER(WHERE u.provider='anthropic') usdHeld,
    sum(coalesce(c.actual,c.held)) FILTER(WHERE u.provider='anthropic') usdCharges,
    sum(c.actual) FILTER(WHERE u.provider='anthropic') usdConfirmed,
    sum(c.explore*coalesce(c.actual,c.held)) FILTER(WHERE u.provider='anthropic') usdFree,
    sum(c.actual IS NULL AND c.held>0) pending,
    sum(u.provider NOT IN ('deepseek','anthropic')) counted,sum(u.provider IN ('deepseek','anthropic')) apiRequests,
    sum(c.explore*(u.provider NOT IN ('deepseek','anthropic'))) freeCounted
    FROM lab_charges c JOIN usage_log u ON u.id=c.usage WHERE c.batch=? AND (? IS NULL OR c.actor=?)`,
    batch,
    actor,
    actor,
  )
  return Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v ?? 0]))
}
export function pool(run, tot, free) {
  // A changed target must never make past work negative or mint new funds.
  const split = (total, used, exploration, granted = total) => {
    const left = Math.max(0, total - used)
    const target = Math.floor((granted * run.explore) / 100)
    const preferred = Math.min(left, Math.max(0, target - exploration))
    return free ? preferred : left - preferred
  }
  return {
    // Set aside a writing turn from the main pool, not from exploration.
    calls: split(
      run.calls,
      tot.counted ?? tot.used,
      tot.freeCounted ?? tot.free,
      run.calls + (run.seat ? 1 : 0),
    ),
    nano: split(run.nano, tot.charges, tot.freeNano),
    ...(run.usdNano && { usdNano: split(run.usdNano, tot.usdCharges, tot.usdFree) }),
  }
}
export function allowance(run, tot, free) {
  if (!run.flexible || (free && !run.explore)) return pool(run, tot, free)
  return {
    calls: Math.max(0, run.calls - (tot.counted ?? tot.used)),
    nano: Math.max(0, run.nano - tot.charges),
    ...(run.usdNano && { usdNano: Math.max(0, run.usdNano - tot.usdCharges) }),
  }
}
export function budget(s, t) {
  const row = currentRun(s, t)
  if (!row) return null
  const snapshots = s.all('SELECT * FROM lab_subscription WHERE batch=?', row.id)
  const retries = s.all('SELECT actor,kind,attempts,due,detail FROM lab_recovery WHERE batch=?', row.id)
  const config = s.one(
    "SELECT id,pooled,json_type(current,'$.writer') writer FROM lab_settings WHERE batch=? ORDER BY id DESC LIMIT 1",
    row.id,
  )
  const pooled = new Set(JSON.parse(config?.pooled || '[]'))
  const members = s
    .all('SELECT * FROM lab_limits WHERE batch=?', row.id)
    .map(({ plan, intent, wake, ...x }) => ({
      ...x,
      calls: cashOnly(x.provider) ? 0 : x.calls,
      pooled: pooled.has(x.actor),
      retry: retries.find(m => m.actor === x.actor),
      resting: ['等反馈', '休息'].includes(intent),
      held: isMemberHold(x.reason),
      pausedEverywhere: policy(s, x.actor).paused,
      removed: x.reason.startsWith('成员已移出'),
      boundary: boundary(x.reason),
      unit: unit(x.provider),
      totals: totals(s, row.id, x.actor),
      quota: snapshots
        .filter(z => z.actor === x.actor)
        .map(z => ({ ...z, windows: JSON.parse(z.windows) }))[0],
    }))
  const all = totals(s, row.id)
  const modelCaps = s.all('SELECT * FROM lab_model_caps WHERE batch=?', row.id).map(x => {
    const spent = modelSpend(s, row.id, x)
    return { ...x, calls: cashOnly(x.provider) ? 0 : x.calls, used: spent.n, charged: spent.paid }
  })
  const watch = s.one('SELECT * FROM lab_watch WHERE batch=?', row.id)
  if (watch) watch.history = s.all('SELECT * FROM lab_checks WHERE batch=? ORDER BY id DESC', row.id)
  // Never expose the retired per-segment request count as a live constraint.
  delete row.requests
  const revision = hash(
    JSON.stringify([
      t.id,
      t.stage,
      t.state,
      row.id,
      config?.id,
      row.deadline,
      s.one(
        `SELECT max(id) n FROM lab_events WHERE topic=? AND kind IN ('paused','interrupted','roster','goal','member_pause','member_retry','member_policy')`,
        t.id,
      ).n,
      watch?.cancelled,
      watch?.used,
      all.used,
      all.charges,
      all.usdCharges,
      all.pending,
    ]),
  )
  return {
    ...row,
    revision,
    writerSet: !!config?.writer,
    reportReserved: !!workingGrant(s, row).seat,
    flexible: !!row.flexible,
    globalParallel: activeLimit(s),
    members,
    modelCaps,
    watch,
    totals: all,
    main: pool(row, all, false),
    exploration: pool(row, all, true),
  }
}
export function modelLeft(s, batch, { provider, model }) {
  const cap = s.one(
    'SELECT calls,nano FROM lab_model_caps WHERE batch=? AND provider=? AND model=?',
    batch,
    provider,
    model,
  )
  if (!cap) return { calls: Infinity, nano: Infinity }
  const spent = modelSpend(s, batch, { provider, model })
  return { calls: cashOnly(provider) ? Infinity : cap.calls - spent.n, nano: cap.nano - spent.paid }
}
export function modelSpend(s, batch, { provider, model }) {
  return s.one(
    `SELECT count(*) n,coalesce(sum(coalesce(c.actual,c.held)),0) paid
    FROM lab_charges c JOIN lab_limits l ON l.batch=c.batch AND l.actor=c.actor
    WHERE c.batch=? AND l.provider=? AND l.model=?`,
    batch,
    provider,
    model,
  )
}
// Subscription balances are account/model windows shared with other clients.
// Only save provider-reported percentages. Never infer token-to-quota exchange rates.
export function checkQuota(s, batch, actor, snapshot) {
  const row = s.one('SELECT floor FROM lab_subscription WHERE batch=? AND actor=?', batch, actor)
  check(
    row && Array.isArray(snapshot?.windows) && snapshot.windows.length > 0,
    '缺少此订阅的额度回执，暂未启动。',
  )
  const windows = snapshot.windows.map(window => {
    const { minutes, remaining, reset } = window || {}
    check(Number.isFinite(remaining) && remaining >= 0 && remaining <= 100, '订阅额度读数异常，未启动。')
    return { minutes: minutes ?? null, remaining, reset: reset ?? null }
  })
  s.run(
    'UPDATE lab_subscription SET windows=?,updated=? WHERE batch=? AND actor=?',
    JSON.stringify(windows),
    snapshot.updated || Date.now(),
    batch,
    actor,
  )
  check(
    !snapshot.blocked && windows.every(x => x.remaining > row.floor),
    '官方额度已到当前限制或低于本轮保留线 ' + row.floor + '%。已停止该成员，未改用付费渠道。',
  )
}
// Only the scheduler sees this smaller grant. The close-out action re-reads
// the actual grant. Keep owner totals, past charges and API budgets intact.
export function workingGrant(s, b) {
  if (!b?.writer || b.ended || b.calls < 2 || b.seat) return b
  if (!b.flexible && b.calls - Math.floor((b.calls * b.explore) / 100) < 2) return b
  const writer = s.one('SELECT * FROM lab_limits WHERE batch=? AND actor=?', b.id, b.writer)
  if (
    !writer ||
    cashOnly(writer.provider) ||
    writer.calls < 2 ||
    writer.reason ||
    policy(s, writer.actor).paused
  )
    return b
  const cap = s.one(
    'SELECT calls FROM lab_model_caps WHERE batch=? AND provider=? AND model=?',
    b.id,
    writer.provider,
    writer.model,
  )
  if (cap && cap.calls < 2) return b
  const { actor, provider, model } = writer
  return { ...b, calls: b.calls - 1, seat: { actor, provider, model } }
}
export function workCap(s, b, item) {
  const cap = modelLeft(s, b.id, item)
  if (b.seat?.provider === item.provider && b.seat.model === item.model) cap.calls--
  return cap
}
export function workCalls(b, item) {
  return item.calls - Number(b.seat?.actor === item.actor)
}
export function remaining(s, run, actor, explore) {
  const item = s.one('SELECT * FROM lab_limits WHERE batch=? AND actor=?', run.id, actor)
  check(item && !item.reason, item?.reason || '成员没有此课题额度。')
  const mine = totals(s, run.id, actor)
  const all = totals(s, run.id)
  const bucket = allowance(run, all, explore)
  const group = workCap(s, run, item)
  const nano = Math.min(
    group.nano,
    shareOf(bucket, item.provider),
    item.nano - mine.charges,
    shareOf(run, item.provider) - (item.provider === 'anthropic' ? all.usdCharges : all.charges),
  )
  return {
    calls: cashOnly(item.provider)
      ? nano > 0
        ? Infinity
        : 0
      : Math.max(
          0,
          Math.min(group.calls, bucket.calls, workCalls(run, item) - mine.counted, run.calls - all.counted),
        ),
    nano,
    item,
  }
}
function amount(item, micros) {
  if (!cashOnly(item.provider)) {
    check(micros === 0, '当前渠道禁止额外付费。')
    return 0
  }
  check(Number.isSafeInteger(micros) && micros > 0 && micros < 1e8, '无法预留付费请求。')
  if (item.provider === 'anthropic') return micros * 1000
  // Maximum published CNY tariff divided by the corresponding peak USD tariff.
  // The relay rounded up from request bytes plus slack and max output tokens.
  return Math.ceil(item.model === 'deepseek-v4-pro' ? (micros * 75000) / 11 : (micros * 20000) / 3)
}
// A conservative hint for selecting an output length. Admission still
// recomputes the whole balance inside the transaction immediately before I/O.
export function cashRoom(s, run, actor, explore) {
  const { item, nano } = remaining(s, run, actor, explore)
  if (item.provider === 'anthropic') return Math.max(0, Math.floor(nano / 1000))
  return Math.max(0, Math.floor(item.model === 'deepseek-v4-pro' ? (nano * 11) / 75000 : (nano * 3) / 20000))
}
// Invoked in exactly the transaction that spends the normal member budget.
// Failed admission rolls back usage, context linkage, both counters and the turn charge.
export function reserve(s, run, turn, actor, explore, usage, micros) {
  check(s.db.isTransaction, '研究经费必须在请求的同一事务内预留。')
  const rest = remaining(s, run, actor, explore)
  const cost = amount(rest.item, micros)
  if (!cashOnly(rest.item.provider) && rest.calls < 1)
    throw new ActionLimit('本轮研究或当前分区的请求上限已到。')
  if (cost > rest.nano) throw new ActionLimit('研究经费余量不足以预留这次请求。未发出。')
  s.run(
    'INSERT INTO lab_charges(usage,batch,turn,actor,explore,held,created) VALUES(?,?,?,?,?,?,?)',
    usage,
    run.id,
    turn,
    actor,
    +explore,
    cost,
    Date.now(),
  )
}
export function settle(s, usage) {
  // A lost, malformed or partial stream never releases a reservation.
  const row = s.one(
    `SELECT u.* FROM usage_log u JOIN lab_charges c ON c.usage=u.id
    WHERE u.id=? AND c.held>0 AND u.provider IN ('deepseek','anthropic')`,
    usage,
  )
  if (!row) return
  if (row.provider === 'anthropic') {
    if (
      row.input > 0 &&
      row.output != null &&
      row.output >= 0 &&
      row.input + row.output === row.total &&
      Number.isSafeInteger(row.nano) &&
      row.nano > 0
    )
      s.run('UPDATE lab_charges SET actual=? WHERE usage=?', row.nano, usage)
    return
  }
  const actual =
    row.input > 0 &&
    row.output >= 0 &&
    row.output != null &&
    row.input + row.output === row.total &&
    Number.isSafeInteger(row.cached) &&
    row.cached >= 0 &&
    row.cached <= row.input &&
    !row.written &&
    Number.isSafeInteger(row.yuan_nano) &&
    row.yuan_nano > 0
      ? row.yuan_nano
      : null
  s.run('UPDATE lab_charges SET actual=? WHERE usage=?', actual, usage)
}
