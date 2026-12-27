// Estimates are deliberately labelled. A planning target is not the model's
// ceiling, and cumulative API usage is never the current prompt length.
import { budgetForDay } from '../harness/billing.mjs'
export const watermarks = [0.6, 0.75, 0.85, 0.95]
export const stage = (n, limit) => watermarks.filter(x => n >= x * limit).length
export const local = provider => provider === 'local' || provider === 'local9'
// llama-server allocates this context per parallel slot. A full MCP research
// catalogue plus identity and work history does not fit a 16K slot.
export const localSlot = 32768
export const engineOf = (p, mode) =>
  mode === 'native' ? (p.provider === 'codex' ? 'codex' : p.provider === 'agy' ? 'agy' : 'opencode') : 'light'
export function capabilities(engine) {
  const item =
    {
      codex: [
        'Codex App Server',
        'thread/tokenUsage/updated',
        '原生自动压缩 · contextCompaction',
        'turn/steer',
        '隔离线程 · 从检查点重建',
      ],
      agy: [
        'Antigravity ACP',
        'usage_update 或 /usage',
        '原生自动压缩 · 事件按版本',
        '工具回执',
        '隔离会话 · 从检查点重建',
      ],
      opencode: [
        'OpenCode ACP',
        '转发请求回执或估算',
        '原生事件 · 转发前整理工具结果',
        '工具回执',
        '符合隔离条件时恢复 ACP · 否则从检查点重建',
      ],
      light: ['轻量模式', '请求回执或估算', '逐次组装 · 整理旧回执', '下次请求', '从检查点重建'],
    }[engine] || []
  return Object.fromEntries(
    ['name', 'usage', 'compact', 'append', 'resume'].map((key, i) => [key, item[i] || '不可用']),
  )
}
export function estimate(value) {
  if (!value) return 0
  const t = typeof value === 'string' ? value : JSON.stringify(value)
  // CJK prose, Latin runs, structural punctuation, symbols/emoji.
  let words = 0,
    nonascii = 0,
    marks = 0,
    space = 0,
    symbols = 0
  for (const c of t) {
    const n = c.codePointAt(0)
    if (n > 0xffff) symbols++
    else if (n > 127) nonascii++
    else if ((n >= 97 && n <= 122) || (n >= 65 && n <= 90) || (n >= 48 && n <= 57)) words++
    else if (n <= 32) space++
    else marks++
  }
  return Math.ceil(nonascii * 1.1 + words / 3.05 + marks * 0.64 + space * 0.24 + symbols * 2.7)
}
export function clipTokens(v, n) {
  if (n < 1 || !v) return ''
  if (estimate(v) <= n) return v
  let a = 0,
    b = v.length
  while (b - a > 1) {
    const m = (a + b) >> 1
    if (estimate(v.slice(0, m)) + 3 <= n) a = m
    else b = m
  }
  return v.slice(0, a).replace(/[\uD800-\uDBFF]$/, '') + '…'
}
export const capKey = (p, mode) => 'window:' + JSON.stringify([p.id, p.provider, p.model, mode])
const idleTarget = 7800
const lightOverhead = 360
// Only the exact, fixed endpoints used by the relay. Never inherit API limits
// for an Antigravity model or a custom server with a similar name.
// https://api-docs.deepseek.com/quick_start/pricing/
// https://platform.claude.com/docs/en/about-claude/models/overview
export function modelWindow(provider, model = '') {
  if (local(provider)) return localSlot
  if (provider === 'deepseek' && /^deepseek-(?:(?:v4-)?flash(?:-vision-exp)?|v4-pro)$/.test(model))
    return 1_000_000
  if (provider === 'anthropic') {
    const id = model.replace(/-20\d{6}$/, '')
    if (/^claude-(?:opus-(?:4-[678]|5-[56])|sonnet-(?:4-6|5-[56])|haiku-5-5)$/.test(id)) return 1_000_000
    if (/^claude-(?:opus-4(?:-[15])?|sonnet-4(?:-5)?|haiku-4-5)$/.test(id)) return 200_000
  }
}
const catalogKey = (provider, model) => 'model-window:' + JSON.stringify([provider, model])
const validSize = n => Number.isSafeInteger(n) && n >= 4096 && n <= 100_000_000
// Piggyback on explicit model listing. Missing metadata must never cause an
// extra lookup, a model change, or an inference just to test the window.
export function catalogWindows(s, provider, rows) {
  if (!['anthropic', 'deepseek'].includes(provider)) return
  for (const m of rows) {
    const size = m.context_length ?? m.context_window ?? m.max_input_tokens
    if (typeof m.id === 'string' && m.id.length <= 150 && validSize(size))
      s.set(catalogKey(provider, m.id), JSON.stringify({ size, at: Date.now() }))
  }
}
function catalogWindow(s, p) {
  if (!['anthropic', 'deepseek'].includes(p.provider)) return
  try {
    const entry = JSON.parse(s.pref(catalogKey(p.provider, p.model), 'null'))
    if (validSize(entry?.size) && entry.at > Date.now() - 7 * 86400000) return entry.size
  } catch {}
}
export function limitFor(s, p, mode, margins) {
  const engine = engineOf(p, mode)
  const cli = engine === 'light' && p.provider === 'agy'
  const nominal = 32768
  const subscription = ['agy', 'codex'].includes(p.provider)
  const recent =
    subscription &&
    s.one(
      `SELECT f.reported FROM ctx_frames f JOIN ctx_turns t ON t.id=f.turn
  LEFT JOIN agent_runs r ON r.id=t.run
  WHERE t.actor=? AND t.provider=? AND coalesce(nullif(r.model,''),t.model)=? AND t.mode='native'
  AND f.reported BETWEEN 4096 AND 100000000 AND f.measured>? ORDER BY f.id DESC LIMIT 1`,
      p.id,
      p.provider,
      p.model || '',
      Date.now() - 7 * 86400000,
    )?.reported
  const listed = catalogWindow(s, p)
  const known = recent || listed || modelWindow(p.provider, p.model)
  const cap = Number(s.pref(capKey(p, mode), 0))
  // The CLI reports usage, not a window. A recent same-identity ACP measurement
  // is a planning reference only. Never assume a 1M CLI limit or import a session.
  // A CLI-only member may go weeks without an ACP turn. If its observed
  // overhead grew, allow for that overhead without increasing the actual
  // content target. Neither the bill nor this plan is a measured window.
  const cliCosts = cli && !known && (margins || cliMargins(s, p))
  const inferred =
    cliCosts && Math.max(nominal, idleTarget + lightOverhead + cliCosts.extra + cliCosts.output)
  const reference = known || inferred || nominal
  const ownerLimit = cli ? Number(s.pref(capKey(p, 'native'), 0)) : 0
  const manual = validSize(cap) && (!known || cap <= known)
  const ceiling = manual ? cap : reference
  const inherited = validSize(ownerLimit) && ownerLimit < ceiling
  return {
    engine,
    window: known,
    capacity: inherited ? ownerLimit : ceiling,
    source:
      manual || inherited
        ? '用户预算'
        : recent
          ? engine === 'light'
            ? '轻量预算 · 参考同型号 ACP'
            : '上次原生回执'
          : listed
            ? '官方型号目录'
            : cli && inferred > nominal
              ? '轻量预算 · 按近期客户端开销预留'
              : local(p.provider)
                ? '本机每槽'
                : known
                  ? '官方型号规格'
                  : '规划估值 · 等待窗口回执',
  }
}
// A fresh agy CLI process adds its own system prompt and schema. Keep a
// per-member, per-model high-water estimate, excluding our *prior* allowance.
// Cached inputs are already included in input and must not be counted twice.
function cliMargins(s, p) {
  const history = s.all(
    `SELECT u.input,u.output,f.estimate,coalesce(json_extract(f.layers,'$.client'),0) extra
    FROM ctx_turns t JOIN ctx_frames f ON t.id=f.turn JOIN usage_log u ON f.usage=u.id
    WHERE t.actor=? AND t.model=? AND t.provider='agy' AND t.mode='light'
      AND u.actor=t.actor AND u.model=t.model AND u.provider=t.provider
      AND u.input>0 AND f.created>? ORDER BY f.id DESC LIMIT 12`,
    p.id,
    p.model || '',
    Date.now() - 7 * 86400000,
  )
  return {
    extra: Math.max(17408, ...history.map(x => x.input - x.estimate + x.extra + 1024)),
    output: Math.max(6400, ...history.map(x => (x.output || 0) + 512)),
  }
}
export function budgetFor(
  s,
  p,
  mode,
  {
    job,
    study,
    idle,
    direct,
    definitions = 0,
    images = 0,
    policy,
    capacityOverride,
    quota,
    effectiveModel,
  } = {},
) {
  const cli = p.provider === 'agy' && mode === 'light' ? cliMargins(s, p) : null
  const window = limitFor(
    s,
    effectiveModel && !local(p.provider) ? { ...p, model: effectiveModel } : p,
    mode,
    cli,
  )
  const capacity = capacityOverride || window.capacity
  const research = !!job || !!study
  const reserve = Math.max(
    1350,
    cli?.output || 0,
    Math.min(Math.round(capacity * (research ? 0.22 : 0.16)), research ? 10500 : 5500),
  )
  const picture = images * 1536
  const client = cli?.extra || 0
  const overhead = mode === 'native' ? 1100 : lightOverhead + client
  // This target is for selected content, not for filling the entire model window.
  let target = Math.min(
    capacity - reserve - definitions - overhead - picture,
    research ? 26000 : idle ? idleTarget : direct ? 11700 : 14200,
  )
  const paid = mode === 'native' && ['deepseek', 'anthropic'].includes(p.provider)
  if (paid && policy) {
    const spent = budgetForDay(s, p.id).reserved
    const left = Math.min(policy.cents * 10000, policy.dailyCents * 10000 - spent)
    if (left < 45000) target = Math.min(target, 6500)
    else if (left < 90000) target = Math.min(target, 9500)
  }
  if (quota?.blocked || quota?.low || quota?.windows?.some(x => x.remaining <= 5))
    target = Math.min(target, 5400)
  const available = Math.max(0, capacity - reserve - definitions - overhead - picture)
  const t = Math.min(available, Math.max(1700, target))
  const share = f => Math.floor(t * f)
  return {
    ...window,
    window: capacityOverride || window.window,
    capacity,
    reserve,
    picture,
    definitions,
    overhead,
    client,
    target: t,
    available,
    recent: share(research ? 0.24 : idle ? 0.22 : direct ? 0.42 : 0.39),
    history: share(research ? 0.12 : idle ? 0.2 : 0.16),
    personal: share(idle ? 0.24 : 0.15),
    working: share(research ? 0.21 : idle ? 0.22 : 0.12),
    materials: share(research ? 0.31 : 0.15),
  }
}
export function take(items, tokens, render = x => x, max = Infinity) {
  const out = []
  for (const row of items) {
    const v = render(row),
      n = estimate(v) + 2
    if (n > tokens) continue
    out.push(row)
    tokens -= n
    if (out.length >= max) break
  }
  return out
}
export function fold(text, limit, tag = '原始回执已保存') {
  if (estimate(text) <= limit) return text
  const hint = '\n…【' + tag + '】…\n'
  return (
    clipTokens(text, limit * 0.7) +
    hint +
    Array.from(text)
      .slice(-Math.max(8, Math.floor(limit * 0.14)))
      .join('')
      .replace(/^.{0,5}\n/, '')
  )
}
