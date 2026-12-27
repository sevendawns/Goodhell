import { setTimeout as wait } from 'node:timers/promises'
import { Notice, check } from '../store.mjs'
import { agyFamily } from '../antigravity.mjs'

// Antigravity can send a combined modelId (legacy) or two ACP selectors,
// e.g. model=gemini-4-neon and thought_level=high. Never pick a default
// because a catalog is missing, or silently reduce the selected effort.
export class GeminiCatalogError extends Notice {
  constructor(kind, requested) {
    super(
      kind === 'missing'
        ? 'Antigravity 会话未列出 ' + requested + '。未发起推理。请刷新模型目录核对型号。'
        : 'Antigravity 暂时没有返回完整的型号信息。已保留 ' + requested + '，未发起推理，请稍后重试。',
    )
    this.kind = kind
  }
}
const choices = option =>
  (option?.options ?? [])
    .flatMap(group => group.options ?? [group])
    .map(o => o.value)
    .filter(v => typeof v === 'string')
const selected = opts => opts.find(o => o.id === 'model' || o.category === 'model')
const effort = opts => opts.find(o => o.id === 'thought_level' || o.category === 'thought_level')

function targetFor(opts, requested) {
  const model = selected(opts)
  if (!model) return
  const ids = [model.currentValue, ...choices(model)].filter(x => typeof x === 'string' && x.length)
  if (ids.includes(requested)) return { model: requested }
  // Use an advertised base rather than parsing arbitrary suffixes out of IDs.
  const base = ids.filter(id => requested.startsWith(id + '-')).sort((a, b) => b.length - a.length)[0]
  if (base) return { model: base, level: requested.slice(base.length + 1) }
}

export async function chooseGemini(session, requested, rpc, { signal, latest, trace } = {}) {
  const { sessionId, models } = session
  check(sessionId && requested, 'Antigravity 没有返回可用的会话。')
  signal?.throwIfAborted()
  const legacy = models?.availableModels ?? []
  if (models?.currentModelId === requested || legacy.some(m => m.modelId === requested)) {
    if (models.currentModelId !== requested) {
      const confirmed = await rpc('session/set_model', { sessionId, modelId: requested })
      const active = confirmed?.models?.currentModelId ?? confirmed?.currentModelId
      check(!active || active === requested, 'Antigravity 返回的型号不一致，未发起推理。')
      // Antigravity 1.6 acknowledges a successful set_model with {} and
      // publishes the real base + effort as a config_option_update.
      if (!active && (agyFamily(requested) === 'claude' || latest)) {
        const matches = opts => {
          const wanted = targetFor(opts || [], requested)
          return (
            wanted &&
            selected(opts)?.currentValue === wanted.model &&
            (!wanted.level || effort(opts)?.currentValue === wanted.level)
          )
        }
        let verified = matches(confirmed?.configOptions) || matches(latest?.())
        for (let i = 0; !verified && latest && i < 12; i++) {
          await wait(100, undefined, { signal })
          verified = matches(latest())
        }
        check(
          verified,
          'Antigravity 未确认选择的 ' +
            (agyFamily(requested) === 'claude' ? 'Claude' : 'Gemini') +
            ' 型号及思考等级，已在发起推理前停止。',
        )
      }
    }
    trace?.('catalog.selected', ['modelId', requested])
    return
  }
  let options = latest?.() ?? session.configOptions ?? []
  let target = targetFor(options, requested)
  // Configuration updates can arrive just before or after session/new.
  if (latest && (!target || (target.level && !effort(options)))) {
    for (let i = 0; i < 8; i++) {
      await wait(100, undefined, { signal })
      const next = latest()
      if (!next || next === options) continue
      options = next
      target = targetFor(options, requested)
      if (target && (!target.level || effort(options))) break
    }
  }
  if (!target)
    throw new GeminiCatalogError(
      legacy.length || choices(selected(options)).length ? 'missing' : 'empty',
      requested,
    )
  const choose = async (option, value) => {
    if (!option) throw new GeminiCatalogError('empty', requested)
    if (option.currentValue === value) return
    const values = choices(option)
    if (!values.includes(value)) throw new GeminiCatalogError(values.length ? 'missing' : 'empty', requested)
    signal?.throwIfAborted()
    const result = await rpc('session/set_config_option', { sessionId, configId: option.id, value })
    options = result?.configOptions ?? []
    if (!options.length) throw new GeminiCatalogError('empty', requested)
    check(
      options.find(o => o.id === option.id)?.currentValue === value,
      'Antigravity 未确认设置的型号或思考等级，未发起推理。',
    )
  }
  await choose(selected(options), target.model)
  if (target.level) await choose(effort(options), target.level)
  check(
    selected(options)?.currentValue === target.model &&
      (!target.level || effort(options)?.currentValue === target.level),
    'Antigravity 返回的型号或思考等级与成员设置不符，未发起推理。',
  )
  trace?.('catalog.selected', ['configOptions', requested])
}

// Only a model-catalog failure in a pristine session is eligible. The caller
// creates a new isolated workspace, client and MCP capability for each attempt.
export async function withGeminiCatalogRetry(ctx, start) {
  let committed = false
  const guarded = {
    ...ctx,
    bill: (...args) => {
      committed = true
      return ctx.bill(...args)
    },
    invoke: (...args) => {
      committed = true
      return ctx.invoke(...args)
    },
  }
  ctx.signal.throwIfAborted()
  try {
    return await start(guarded)
  } catch (error) {
    ctx.signal.throwIfAborted()
    if (
      !(error instanceof GeminiCatalogError) ||
      committed ||
      (ctx.deadline != null && ctx.deadline - Date.now() < 4000)
    )
      throw error
    ctx.trace?.('catalog.retry', error.kind)
    ctx.onCatalogRetry?.()
    await wait(450, undefined, { signal: ctx.signal })
    ctx.signal.throwIfAborted()
    return start(guarded)
  }
}
