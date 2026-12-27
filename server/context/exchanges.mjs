// Called *after* the relay verifies the complete tool/request history and
// restores the matching provider-only fields. Never splice a tool pair or
// copy a reasoning block into a summary. The ACP transcript stays intact.
import { estimate } from './budget.mjs'

const keys = [
  'workReceipt',
  'id',
  'seq',
  'version',
  'entry',
  'trial',
  'task',
  'project',
  'page',
  'meeting',
  'doc',
  'nextOffset',
  'sent',
  'delivered',
  'saved',
  'replayed',
]
function marker(name, value) {
  const row = { tool: name?.replace(/^goodhell_/, '') }
  try {
    const data = JSON.parse(
      typeof value === 'string'
        ? value
        : value
            .filter(x => x.type === 'text')
            .map(x => x.text)
            .join(''),
    )
    if (typeof data?.ok === 'boolean') row.ok = data.ok
    for (const k of keys)
      if (Number.isSafeInteger(data?.[k]) || typeof data?.[k] === 'boolean') row[k] = data[k]
    if (data?.decision || data?.sent === false || data?.inbox?.length) row.review = true
  } catch {}
  return row
}

function handoff(messages) {
  const names = new Map(),
    records = []
  for (const m of messages) {
    if (m.role === 'assistant') {
      for (const t of m.tool_calls || []) names.set(t.id, t.function.name)
      if (Array.isArray(m.content))
        for (const t of m.content) if (t.type === 'tool_use') names.set(t.id, t.name)
    } else if (m.role === 'tool') records.push(marker(names.get(m.tool_call_id), m.content))
    else if (Array.isArray(m.content))
      for (const t of m.content)
        if (t.type === 'tool_result') records.push(marker(names.get(t.tool_use_id), t.content))
  }
  // No raw result strings, hidden provider fields, user text, unknown IDs
  // or tool arguments survive in this low-priority digest.
  const recent = records.slice(-16)
  while (recent.length && estimate(recent) > 870) recent.shift()
  return (
    '\n\n【自动精简】前面 ' +
    records.length +
    ' 个工具结果已折叠。以下是最近的回执索引，仅供查证。不要重复发送或执行，未确认的结果请回查原记录。\n' +
    JSON.stringify(recent)
  )
}

export function foldExchanges(body, claude, tokenRoom, byteRoom = Infinity) {
  const start = claude ? 1 : 2
  const rows = body.messages.slice(start)
  if (!rows.length) return false
  const cuts = [],
    pending = new Set()
  let tokens = 0,
    bytes = 0
  for (let i = 0; i < rows.length; i++) {
    const m = rows[i]
    if (m.role === 'assistant') {
      if (i && !pending.size) cuts.push({ i, tokens, bytes })
      for (const x of m.tool_calls || []) pending.add(x.id)
      if (Array.isArray(m.content)) for (const x of m.content) if (x.type === 'tool_use') pending.add(x.id)
    } else if (m.role === 'tool') pending.delete(m.tool_call_id)
    else if (Array.isArray(m.content))
      for (const x of m.content) if (x.type === 'tool_result') pending.delete(x.tool_use_id)
    const raw = JSON.stringify(m)
    tokens += estimate(raw)
    bytes += Buffer.byteLength(raw)
  }
  if (!cuts.length || pending.size || (tokens <= tokenRoom && bytes <= byteRoom)) return false
  // Keep the newest complete exchange (all parallel calls in it), and
  // leave headroom so one short follow-up doesn't immediately recompact.
  const cut =
    cuts.find(c => tokens - c.tokens + 1024 <= tokenRoom * 0.8 && bytes - c.bytes + 3200 <= byteRoom * 0.8) ||
    cuts.at(-1)
  const note = handoff(rows.slice(0, cut.i))
  if (estimate(note) >= cut.tokens || Buffer.byteLength(note) >= cut.bytes) return false
  const head = body.messages[start - 1]
  if (typeof head.content === 'string') head.content += note
  else {
    const text = head.content.find(t => t.type === 'text')
    if (!text) return false
    text.text += note
  }
  body.messages.splice(start, cut.i)
  return true
}

// A definite provider rejection can be handed off to a fresh research
// segment. Never classify auth, billing, network or generic HTTP failures.
export async function windowRejected(response) {
  if (![400, 413, 422].includes(response.status) || !response.body) return false
  let raw = ''
  try {
    for await (const chunk of response.body) {
      if (raw.length + chunk.byteLength > 16384) return false
      raw += Buffer.from(chunk).toString('utf8')
    }
    const data = JSON.parse(raw)
    const error = data?.error || data
    return (
      error?.code === 'context_length_exceeded' ||
      /maximum context length|context window (?:is )?(?:full|exceeded)|prompt is too long|input length .*exceeds.*(?:context|tokens)|exceed(?:s|ed)? (?:the )?(?:model.s )?context (?:window|length)/i.test(
        error?.message || '',
      )
    )
  } catch {
    return false
  }
}
