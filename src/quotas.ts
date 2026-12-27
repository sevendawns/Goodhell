type Allowance = {
  windows: { minutes: number | null; remaining: number; reset: number | null }[]
  blocked: boolean
}
export type Quota = Allowance & {
  updated: number
  groups?: Partial<Record<'gemini' | 'claude', Allowance>>
}

// agyClaude is only a display key. The connection is always agy.
export const poolKey = (x: { provider: string; model: string }) =>
  x.provider === 'agy' && x.model.startsWith('claude-') ? 'agyClaude' : x.provider
export const accountKey = (pool: string) => (pool === 'agyClaude' ? 'agy' : pool)
export const poolName = (pool: string) =>
  (({ agy: 'Gemini', agyClaude: 'Claude', codex: 'ChatGPT' }) as Record<string, string>)[pool]
export const pct = (p: number) => (p > 0 && p < 0.1 ? '< 0.1%' : Number(p.toFixed(1)) + '%')
export function splitQuota(provider: string, account: Quota): Record<string, Quota> {
  if (provider !== 'agy' || !account.groups) return { [provider]: account }
  const result: Record<string, Quota> = {}
  for (const key of ['gemini', 'claude'] as const) {
    const limits = account.groups[key]
    if (limits) result[key === 'gemini' ? 'agy' : 'agyClaude'] = { ...limits, updated: account.updated }
  }
  return result
}
