// Bind effort to a model and to an action. Never translate one vendor's
// marketing levels to another's or silently choose a neighbouring model.
import { z } from 'zod'
import { check } from '../store.mjs'

const value = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,30}$/)
  .optional()
export const reasoningSchema = z.strictObject({
  provider: z.string().max(40),
  model: z.string().max(150),
  chat: value,
  idle: value,
  quick: value,
  research: value,
  review: value,
})
const agyVariant = /-(none|minimal|low|medium|high|xhigh|max|ultra|persistent)$/
const original = s => s.replace(agyVariant, '')
export function scene({ study, job, idle, reviewAt, event, brief } = {}) {
  if (study?.review || job?.phase === 'review') return 'review'
  if (study || brief) return 'research'
  if (job) return 'quick'
  if (idle || reviewAt != null || ['idle', 'consolidate'].includes(event)) return 'idle'
  return 'chat'
}
export function codexLevels(row) {
  const levels = (row?.supportedReasoningEfforts || [])
    .map(e => e.reasoningEffort)
    .filter(x => typeof x === 'string' && value.safeParse(x).success)
  return { levels: [...new Set(levels)], baseline: row?.defaultReasoningEffort || '' }
}
export function levels(provider, model, rows = []) {
  if (provider === 'codex') {
    const row = rows.find(x => x.id === model)
    return {
      levels: row?.levels || [],
      baseline: row?.configured || row?.baseline || '',
      source: row?.configured ? '客户端设置' : '型号默认',
    }
  }
  if (provider === 'agy' && agyVariant.test(model)) {
    const variants = rows.map(r => r.id).filter(id => agyVariant.test(id) && original(id) === original(model))
    return {
      levels: variants.map(id => id.match(agyVariant)[1]),
      baseline: model.match(agyVariant)[1],
      source: '订阅型号',
    }
  }
  if (provider === 'deepseek' && /^deepseek-(?:(?:v4-)?flash(?:-vision-exp)?|v4-pro)$/.test(model))
    return { levels: ['off', 'low', 'high', 'max'], baseline: 'high', source: '接口默认' }
  if (provider === 'anthropic') {
    const id = model.replace(/-20\d{6}$/, '')
    const newer = /^claude-(?:opus-(?:4-[78]|5-[56])|sonnet-5-[56]|haiku-5-5)$/.test(id)
    if (newer || /^claude-(?:opus|sonnet)-4-6$/.test(id))
      return {
        levels: ['low', 'medium', 'high', ...(newer ? ['xhigh'] : []), 'max'],
        baseline: /^claude-(?:opus-5-[56]|sonnet-5-6|haiku-5-5)$/.test(id) ? 'medium' : 'high',
        source: '接口默认',
      }
    if (id === 'claude-opus-4-5')
      return { levels: ['low', 'medium', 'high'], baseline: 'high', source: '接口默认' }
  }
  if (provider === 'local9') return { levels: ['off', 'on'], baseline: '', source: '本地模板' }
  return { levels: [], baseline: '', source: '原生默认' }
}
export async function resolveEffort(models, p, policy, options) {
  const spec = policy?.reasoning,
    key = scene(options)
  let requested = ''
  if (spec?.provider === p.provider && spec.model === p.model) {
    // A review inherits the effort of its enclosing workflow unless explicitly
    // configured (including an explicit return to native settings).
    requested = spec[key] ?? (key === 'review' ? spec[options.study ? 'research' : 'quick'] : '') ?? ''
    if (requested === 'native') requested = ''
  }
  let model = p.model
  if (requested && p.provider !== 'codex') {
    const catalog = p.provider === 'agy' ? await models.list(p.provider) : []
    check(
      levels(p.provider, model, catalog).levels.includes(requested),
      '所选型号暂不支持本场景的推理档位 ' + requested + '。请刷新档位，未改用其他型号。',
    )
    if (p.provider === 'agy') model = original(model) + '-' + requested
  }
  return { scene: key, requested, model }
}
export function verifyCodex(row, requested) {
  if (!requested) return
  check(row?.levels?.includes(requested), 'Codex 目录未列出所选推理档位 ' + requested + '，已在提交前停止。')
}
export function parameters(provider, model, effort) {
  const requested = effort?.requested
  if (!requested) return {}
  check(levels(provider, model).levels.includes(requested), '这个型号未声明所选推理档位。')
  if (provider === 'deepseek')
    return requested === 'off'
      ? { thinking: { type: 'disabled' } }
      : { thinking: { type: 'enabled' }, reasoning_effort: requested }
  if (provider === 'anthropic')
    return {
      output_config: { effort: requested },
      ...(!model.startsWith('claude-opus-4-5') && { thinking: { type: 'adaptive' } }),
    }
  if (provider === 'local9') return { chat_template_kwargs: { enable_thinking: requested === 'on' } }
  return {}
}
export function recordEffort(s, usage, e, source, confirmed = '') {
  if (!usage || !e || s.closed) return
  s.run(
    'INSERT OR REPLACE INTO reasoning_receipts VALUES(?,?,?,?,?,?)',
    usage,
    e.scene,
    e.model || '',
    e.requested || '',
    source,
    confirmed || '',
  )
}
