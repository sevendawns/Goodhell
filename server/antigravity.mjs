import { Notice, check } from './store.mjs'

// Do not retain or echo raw provider messages. They may contain prompt text,
// account identifiers or paths. Google can embed a JSON error in a result.
export function agyFailure(model, review, reason) {
  const name = agyLabel(model)
  const action = review ? '记忆整理' : '模型请求'
  const detail = (typeof reason === 'string' ? reason : JSON.stringify(reason || {})).slice(0, 12000)
  if (/schema|function_declarations|parameters\.properties|enum\[\d+\]|structured output/i.test(detail))
    return name + ' ' + action + '的输出格式被 Antigravity 拒绝，未提交结果。请检查结构化输出定义。'
  if (/quota|rate.limit|resource.exhausted|credits exhausted|\b429\b/i.test(detail))
    return name + ' 订阅额度不足或请求太频繁，请稍后再试。'
  if (/unauthorized|unauthenticated|not logged|authentication|login required|\b401\b/i.test(detail))
    return '请先在官方 Antigravity CLI 中登录。'
  if (/invalid.argument|\b400\b/i.test(detail))
    return 'Antigravity 未接受这次' + action + '的请求参数，未提交结果。'
  if (/timed? ?out|deadline.exceeded/i.test(detail)) return name + ' ' + action + '超时，请稍后再试。'
  if (/unavailable|\b50[0234]\b|network|econn/i.test(detail))
    return 'Antigravity 服务暂时不可用或网络中断，请稍后再试。'
  if (/permission.denied|\b403\b|model.*not (found|supported)/i.test(detail))
    return 'Antigravity 没有授权当前型号，请刷新订阅目录。'
  return 'Antigravity 未返回有效的' + action + '结果。请检查官方客户端和连接状态。'
}

// The billing channel is always agy. Model family only selects the matching
// allowance within the account. Never resolve a missing family to another one.
export const isAgyModel = id =>
  typeof id === 'string' && id.length <= 150 && /^(?:gemini|claude)-[a-z0-9][\w.-]*$/.test(id)
export const agyFamily = id => (isAgyModel(id) ? id.split('-')[0] : null)
export const agyLabel = id => (agyFamily(id) === 'claude' ? 'Claude' : 'Gemini')

export function agyModels(stdout) {
  const rows = new Map()
  for (const line of stdout.split(/\r?\n/)) {
    const pair = line.trim().match(/^(\S+)\s+(.+)$/)
    if (!pair || !isAgyModel(pair[1]) || rows.has(pair[1])) continue
    rows.set(pair[1], { id: pair[1], name: pair[2].trim() })
  }
  check(rows.size, 'Antigravity 目录中没有可用的 Gemini 或 Claude 型号。')
  return [...rows.values()]
}

function groupFor(group) {
  const name = String(group?.name || '')
  const gem = /\bgemini\b/i.test(name)
  const claude = /\bclaude\b/i.test(name)
  if (gem && claude) return
  const ids = (group?.buckets || []).map(b => b?.id || '')
  const knownGem = ids.some(k => /^gemini-/i.test(k))
  const knownThird = ids.some(k => /^(?:3p|claude)-/i.test(k))
  if ((gem || knownGem) && (claude || knownThird)) return
  if (gem || knownGem) return 'gemini'
  if (
    claude ||
    ids.some(k => /^claude-/i.test(k)) ||
    (knownThird && /\bclaude\b/i.test(group?.description || ''))
  )
    return 'claude'
}

export function agyQuotas(data) {
  const seen = new Set()
  const groups = {}
  for (const group of data?.command?.data?.groups || []) {
    if (!Array.isArray(group?.buckets)) continue
    const key = groupFor(group)
    if (!key) continue
    // An ambiguous or incomplete group cannot authorize a model request.
    if (seen.has(key)) {
      delete groups[key]
      continue
    }
    seen.add(key)
    const windows = []
    for (const b of group.buckets) {
      const left = b?.remaining_fraction
      if (!Number.isFinite(left) || left < 0 || left > 1) break
      const reset = Date.parse(b.reset_time)
      windows.push({
        minutes: b.window === 'weekly' ? 10080 : b.window === '5h' ? 300 : null,
        remaining: left > 0 && left < 0.001 ? left * 100 : Math.round(left * 1000) / 10,
        reset: Number.isFinite(reset) ? reset : null,
      })
    }
    if (!windows.length || windows.length !== group.buckets.length) continue
    groups[key] = { windows, blocked: windows.some(w => w.remaining <= 0) }
  }
  check(Object.keys(groups).length, '官方客户端没有返回可识别的 Antigravity 订阅额度。')
  // Keep the previous account response usable for older Gemini-only windows.
  return { ...(groups.gemini || { windows: [], blocked: true }), groups }
}
export function quotaForModel(account, id) {
  const group = account?.groups?.[agyFamily(id)]
  if (!group)
    throw new Notice('Antigravity 未返回 ' + agyLabel(id) + ' 对应的订阅额度，已停止。请刷新模型连接。')
  return { ...group, updated: account.updated }
}
