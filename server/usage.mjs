// Only normalized counts and the price applied at request time are stored.
// This ledger is local to the owner and is never an agent-readable resource.
import { budgetForDay } from './harness/billing.mjs'
const holidays = {
  2026: [
    [101, 103],
    [215, 223],
    [404, 406],
    [501, 505],
    [619, 621],
    [925, 927],
    [1001, 1007],
  ],
  2027: [
    [101, 103],
    [205, 213],
    [403, 405],
    [501, 505],
    [609, 609],
    [915, 915],
    [1001, 1007],
  ],
}
export function deepPeak(at) {
  const d = new Date(at)
  const h = d.getUTCHours()
  const md = (d.getUTCMonth() + 1) * 100 + d.getUTCDate()
  return (
    d.getUTCDay() >= 1 &&
    d.getUTCDay() <= 5 &&
    ((h >= 1 && h < 4) || (h >= 6 && h < 10)) &&
    !holidays[d.getUTCFullYear()]?.some(([a, b]) => md >= a && md <= b)
  )
}
// Rates checked 2026-12-26. USD per million, standard text service.
// https://api-docs.deepseek.com/quick_start/pricing/
// https://platform.claude.com/docs/en/about-claude/pricing
// https://developers.openai.com/api/docs/pricing
// https://ai.google.dev/gemini-api/docs/pricing
// Deliberately independent of the higher, preflight budget reservation.
function price(provider, model, input, when) {
  if (provider === 'deepseek') {
    const high = deepPeak(when)
    const rates = /^deepseek-(?:v4-)?flash(?:-vision-exp)?$/.test(model)
      ? [0.3, 1.2, 0.006]
      : model === 'deepseek-v4-pro'
        ? [1.32, 3.96, 0.044]
        : null
    if (rates) return [...rates.map(v => (high ? v : v / 2)), high ? '高峰' : '低峰']
  }
  if (provider === 'anthropic') {
    const id = model.replace(/-20\d{6}$/, '')
    if (/^claude-(?:opus-5-[56])$/.test(id)) return [4, 20, 0.2, '标准']
    if (/^claude-opus-4-[5-8]$/.test(id)) return [5, 25, 0.5, '标准']
    if (/^claude-opus-4(?:-1)?$/.test(id)) return [15, 75, 1.5, '标准']
    if (/^claude-sonnet-5-[56]$/.test(id)) return [2, 10, 0.1, '标准']
    if (/^claude-sonnet-4(?:-[56])?$/.test(id)) return [3, 15, 0.3, '标准']
    if (id === 'claude-haiku-5-5')
      return input > 100000 ? [0.5, 2.5, 0.05, '长输入'] : [0.1, 0.5, 0.01, '标准']
    if (id === 'claude-haiku-4-5') return [1, 5, 0.1, '标准']
  }
  if (provider === 'openai') {
    const rates = new Map([
      ['gpt-6.3-astra', [8, 40, 0.4]],
      ['gpt-6.2-sol', [2, 10, 0.1]],
      ['gpt-6.1-terra', [1, 5, 0.05]],
      ['gpt-6-luna', [0.1, 0.5, 0.01]],
    ]).get(model)
    if (rates)
      return input > 272000 ? [rates[0] * 2, rates[1] * 1.5, rates[2] * 2, '长输入'] : [...rates, '标准']
  }
  if (provider === 'gemini') {
    if (model === 'gemini-4-carbon') return [4, 20, 0.2, '标准']
    if (model === 'gemini-4-neon') return [3, 15, 0.15, '标准']
  }
  return null
}
const amount = n => (Number.isSafeInteger(n) && n >= 0 && n <= 1e10 ? n : null)
export function normalizeUsage(v = {}, provider = '') {
  if (!v || typeof v !== 'object') return
  if (amount(v.context) != null) return { context: v.context }
  const claude = provider === 'anthropic'
  const cached = amount(
    v.prompt_cache_hit_tokens ??
      v.prompt_tokens_details?.cached_tokens ??
      v.input_tokens_details?.cached_tokens ??
      v.cache_read_input_tokens ??
      v.cache_read_tokens ??
      v.cached_input_tokens ??
      v.cachedInputTokens ??
      v.cached,
  )
  const written = amount(v.cache_creation_input_tokens ?? v.written) ?? 0
  const longWrite = amount(v.cache_creation?.ephemeral_1h_input_tokens ?? v.longWrite) ?? 0
  let input = amount(v.prompt_tokens ?? v.input_tokens ?? v.inputTokens ?? v.input)
  const output = amount(v.completion_tokens ?? v.output_tokens ?? v.outputTokens ?? v.output)
  if (input != null && claude && v.input_tokens != null) input += (cached ?? 0) + written
  const total =
    amount(v.total_tokens ?? v.totalTokens ?? v.total ?? v.increment) ??
    (input != null && output != null ? input + output : null)
  if (!total) return
  if (
    input == null ||
    output == null ||
    input + output !== total ||
    (cached ?? 0) + written > input ||
    longWrite > written
  )
    return { total }
  return { input, output, total, cached, written, longWrite }
}
export function costFor(provider, model, v, when) {
  if (v?.input == null || v.output == null) return null
  const rates = price(provider, model, v.input, when)
  if (!rates) return null
  const [a, b, c, band] = rates
  const unknown = provider === 'deepseek' && v.cached == null
  const uncached = v.input - (v.cached || 0) - (v.written || 0)
  const charge =
    uncached * a +
    v.output * b +
    (v.cached || 0) * c +
    ((v.written || 0) - (v.longWrite || 0)) * a * 1.25 +
    (v.longWrite || 0) * a * 2
  let yuan = null
  if (provider === 'deepseek') {
    const [ia, oa, ca] = model === 'deepseek-v4-pro' ? [9, 27, 0.3] : [2, 8, 0.04]
    yuan = Math.round((uncached * ia + v.output * oa + (v.cached || 0) * ca) * (deepPeak(when) ? 1000 : 500))
  }
  return { nano: Math.round(charge * 1000), yuan, band: band + (unknown ? ' · 按未命中' : '') }
}
// A single SSE stream can repeat cumulative counters. Keep its final values,
// merging Anthropic's input at message_start and output at message_delta.
export function streamUsage(frames, provider) {
  const values = {}
  for (const line of frames) {
    if (!/^data: *\{/.test(line)) continue
    try {
      const frame = JSON.parse(line.slice(5))
      const usage = frame.usage || frame.message?.usage
      if (usage && typeof usage === 'object') Object.assign(values, usage)
    } catch {}
  }
  return normalizeUsage(values, provider)
}
// Only use this after model selection and submission. The default blank
// session advertises a capacity before it knows which model we will use.
export function agyWindow(value) {
  let { used, size } = value || {}
  if (typeof value === 'string') {
    const match = /(?:^|\n)\s*[-*•]?\s*(?:context|上下文)\s*[:：]\s*([\d,]+)\s*\/\s*([\d,]+)(?:\s|$)/i.exec(
      value.replaceAll('**', ''),
    )
    if (!match) return
    ;[used, size] = match.slice(1).map(n => Number(n.replaceAll(',', '')))
  }
  if (amount(used) && amount(size) && used <= size && size >= 4096 && size <= 100000000)
    return { used, size, source: 'Antigravity ACP' }
}
export function agyReport(text) {
  // The official '/usage' response includes a context occupancy and a
  // cumulative counter. Never charge the capacity or remaining quota.
  const read = key => {
    const hit = new RegExp('(?:^|\\n)\\s*[-*•]?\\s*' + key + '\\s*[:：]\\s*([\\d,]+)', 'i').exec(
      text.replaceAll('**', ''),
    )
    return hit ? amount(Number(hit[1].replaceAll(',', ''))) : null
  }
  return normalizeUsage({
    total: read('(?:total tokens|总计词元|总词元数|总 token 数)'),
    input: read('input tokens'),
    output: read('output tokens'),
    cached: read('(?:cache read tokens|cached tokens)'),
  })
}
export function meter(s, p, mode = 'light', run = null, reserved = 0, at = Date.now(), context = null) {
  const { provider, model, id: actor } = p
  const id = s.run(
    'INSERT INTO usage_log(actor,provider,model,mode,run,started,reserved) VALUES(?,?,?,?,?,?,?)',
    actor,
    provider,
    model || '',
    mode,
    run,
    at,
    reserved,
  ).lastInsertRowid
  if (context?.purpose)
    s.run(
      'INSERT INTO ctx_usage(entry,purpose,turn) VALUES(?,?,?)',
      id,
      context.purpose,
      context.turn ?? null,
    )
  let last = 0
  const report = raw => {
    if (!s || s.closed) return
    const v = normalizeUsage(raw, provider)
    if (!v) return
    if (v.context != null) {
      s.run('UPDATE usage_log SET context=max(coalesce(context,0),?) WHERE id=?', v.context, id)
      return
    }
    if (v.total < last) return
    const cost = costFor(provider, model, v, at)
    s.run(
      'UPDATE usage_log SET total=?,input=?,output=?,cached=?,written=?,nano=?,yuan_nano=?,band=? WHERE id=?',
      v.total,
      v.input ?? null,
      v.output ?? null,
      v.cached ?? null,
      v.written ?? null,
      cost?.nano ?? null,
      cost?.yuan ?? null,
      cost?.band ?? '',
      id,
    )
    if (run && v.total !== last)
      s.run('UPDATE agent_runs SET tokens=tokens+? WHERE id=?', v.total - last, run)
    last = v.total
    context?.onUsage?.(v)
  }
  report.id = id
  return report
}
export function reportUsage(s, days, now = Date.now()) {
  const after = new Date(now)
  after.setHours(0, 0, 0, 0)
  after.setDate(after.getDate() - Math.max(0, days - 1))
  const since = days ? +after : 0
  // Each new request has its own entry. A v0.7.0 action only has a single
  // mixed counter. Do not sum it a second time or price missing input splits.
  const rows = s.all(
    'WITH samples AS (' +
      'SELECT actor,provider,model,mode,started,1 n,total,input,output,cached,written,nano,yuan_nano,band,reserved,' +
      'CASE WHEN total IS NULL THEN context END AS reference FROM usage_log WHERE started>=? ' +
      "UNION ALL SELECT actor,provider,model,'legacy',started,requests,CASE WHEN provider='codex' THEN nullif(tokens,0) END,NULL,NULL,NULL,NULL,NULL,NULL,'',reserved," +
      "CASE WHEN provider<>'codex' THEN nullif(tokens,0) END FROM agent_runs r WHERE started>=? AND requests>0 AND NOT EXISTS(SELECT 1 FROM usage_log WHERE run=r.id)) " +
      'SELECT actor,provider,model,sum(n) requests,sum(total) tokens,sum(input) input,sum(output) output,sum(cached) cached,sum(written) written,' +
      'sum(reference) reference,sum(CASE WHEN total IS NULL THEN n ELSE 0 END) missing,sum(CASE WHEN input IS NOT NULL THEN n ELSE 0 END) detailed,' +
      "sum(CASE WHEN mode='legacy' THEN n ELSE 0 END) legacy,sum(CASE WHEN mode='native' OR mode='legacy' THEN n ELSE 0 END) native," +
      "sum(reserved) reserved,sum(nano) nano,sum(yuan_nano) yuan,count(nano) priced,group_concat(DISTINCT nullif(band,'')) bands,max(started) recent " +
      'FROM samples GROUP BY actor,provider,model ORDER BY recent DESC',
    since,
    since,
  )
  const counted = new Map()
  // Requests with no trustworthy receipt (including legacy runs) are not
  // assigned an inferred level based on the current preference.
  const byModel = new Map(rows.map(row => [JSON.stringify([row.actor, row.provider, row.model]), row]))
  for (const { actor, provider, model, ...effort } of s.all(
    `SELECT l.actor,l.provider,l.model,e.scene,e.source,e.requested,e.confirmed,
        count(*) requests,sum(l.total) tokens,sum(l.total IS NULL) missing
      FROM reasoning_receipts e JOIN usage_log l ON l.id=e.entry
      WHERE l.started>=?
      GROUP BY l.actor,l.provider,l.model,e.scene,e.source,e.requested,e.confirmed
      ORDER BY max(l.started) DESC`,
    since,
  )) {
    const row = byModel.get(JSON.stringify([actor, provider, model]))
    if (row) (row.efforts ??= []).push(effort)
  }
  for (const row of rows) counted.set(row.provider, (counted.get(row.provider) ?? 0) + row.requests)
  const historical = s
    .all(
      'SELECT provider,sum(total) n FROM calls WHERE day>=? GROUP BY provider',
      days ? after.toLocaleDateString('sv-SE') : '',
    )
    .map(x => ({ provider: x.provider, n: Math.max(0, x.n - (counted.get(x.provider) ?? 0)) }))
    .filter(x => x.n > 0)
  const dailyReserved = {},
    dailySettlement = {}
  const day = s.day()
  for (const { actor } of s.all('SELECT actor FROM agent_spend WHERE day=?', day)) {
    const { reserved, settlement } = budgetForDay(s, actor, day)
    dailyReserved[actor] = reserved
    if (settlement) dailySettlement[actor] = settlement
  }
  const purposes = s.all(
    "SELECT l.actor,coalesce(u.purpose,case l.mode when 'vision' then 'vision' else 'unknown' end) purpose,count(*) requests,sum(l.total) tokens,sum(l.nano) nano,sum(l.total IS NULL) missing FROM usage_log l LEFT JOIN ctx_usage u ON u.entry=l.id WHERE l.started>=? GROUP BY l.actor,purpose ORDER BY l.actor,requests DESC",
    since,
  )
  return { since, rows, historical, asOf: now, dailyReserved, dailySettlement, purposes }
}
