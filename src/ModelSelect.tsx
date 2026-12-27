import { useEffect, useRef, useState } from 'react'
import { ChevronRight, RefreshCw } from 'lucide-react'
import { api, err, Picker, useUI, modelLabel } from './lib'
const companies: Record<string, string> = {
  OpenAI: 'OpenAI',
  Google: 'Google · Gemini',
  Anthropic: 'Anthropic · Claude',
  DeepSeek: 'DeepSeek',
  Qwen: '本机 · Qwen',
  custom: '自定义兼容接口',
}
const methods: Record<string, Record<string, string>> = {
  OpenAI: {
    codex: 'ChatGPT 订阅 · 本机 Codex',
    chatgpt: 'ChatGPT 订阅 · 独立授权',
    openai: 'OpenAI API · 按量计费',
  },
  Google: { agy: 'Gemini 订阅 · 本机 Antigravity', gemini: 'Gemini API · 按量计费' },
  Anthropic: { agy: 'Gemini 订阅 · 本机 Antigravity', anthropic: 'Claude API · 按量计费' },
  DeepSeek: { deepseek: 'DeepSeek API' },
  Qwen: { local9: 'Qwen3.5 9B', local: 'Qwen3 4B Instruct' },
  custom: { custom: '自定义兼容接口' },
}
const subscription = new Set(['codex', 'agy', 'chatgpt'])
type Model = { id: string; name: string }
const inFlight = new Map<string, Promise<Model[]>>()
function catalog(provider: string) {
  let pending = inFlight.get(provider)
  if (!pending) {
    pending = (async () => {
      if (provider === 'chatgpt') {
        const auth = await api('auth', { action: 'status' })
        if (!auth.sharing) throw Error('需要在「ChatGPT 独立授权」中登录并授权套餐。')
      }
      return api<Model[]>('models/list', { provider })
    })().finally(() => inFlight.delete(provider))
    inFlight.set(provider, pending)
  }
  return pending
}
export function ModelSelect({
  provider,
  model,
  change,
}: {
  provider: string
  model: string
  change: (provider: string, model: string) => void
}) {
  const {
    data: { models },
    dialog,
  } = useUI()
  // Google and Anthropic share the official Antigravity connection. Keep the
  // selected vendor while awaiting its directory, without inventing a new
  // provider in the persisted contact or selecting a paid fallback.
  const [agyVendor, setAgyVendor] = useState(model.startsWith('claude-') ? 'Anthropic' : 'Google')
  const company =
    provider === 'agy'
      ? model
        ? model.startsWith('claude-')
          ? 'Anthropic'
          : 'Google'
        : agyVendor
      : Object.keys(methods).find(k => Object.hasOwn(methods[k], provider)) || 'custom'
  const local = company === 'Qwen',
    sub = subscription.has(provider)
  const [directory, setList] = useState<Model[]>([])
  const list =
    provider === 'agy' && company === 'Anthropic'
      ? directory.filter(x => x.id.startsWith('claude-'))
      : directory
  const [load, setLoad] = useState(false)
  const [issue, setIssue] = useState('')
  const [manual, setManual] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const current = useRef({ model, change })
  current.current = { model, change }
  useEffect(() => {
    const reset = () => setRefresh(x => x + 1)
    window.addEventListener('weizuo:models', reset)
    return () => window.removeEventListener('weizuo:models', reset)
  }, [])
  const ready = local
    ? provider === 'local'
      ? models.local
      : models.local9
    : provider === 'codex'
      ? models.codex
      : provider === 'agy'
        ? models.agy
        : provider === 'chatgpt'
          ? !!models.siwc
          : models.keys[provider] || (provider === 'custom' && !!models.base)
  useEffect(() => {
    let live = true
    setList([])
    setIssue('')
    setLoad(false)
    setManual(false)
    if (local || !ready) return
    setLoad(true)
    catalog(provider)
      .then(rows => {
        if (!live) return
        if (!rows?.length) throw Error('当前连接没有返回可选型号。')
        setList(rows)
        const first =
          provider === 'agy'
            ? rows.find(x => x.id.startsWith(agyVendor === 'Anthropic' ? 'claude-' : 'gemini-'))
            : rows[0]
        if (!current.current.model && first) current.current.change(provider, first.id)
        if (provider === 'agy' && agyVendor === 'Anthropic' && !first)
          setIssue('此 Antigravity 账号暂未列出 Claude 型号。')
      })
      .catch(e => {
        if (live) {
          setIssue(err(e))
          setManual(!sub)
        }
      })
      .finally(() => {
        if (live) setLoad(false)
      })
    return () => {
      live = false
    }
  }, [provider, ready, refresh, models.base, agyVendor])
  const options = Object.fromEntries(list.map(row => [row.id, row.name || row.id]))
  if (model && !Object.hasOwn(options, model))
    options[model] = modelLabel({ provider, model }) + (list.length ? '（未在目录中）' : '')
  if (!model) options[''] = load ? '正在读取可选型号…' : !ready ? '请先配置连接' : '请选择具体型号'
  const switchTo = (next: string, vendor = company) => {
    if (next !== provider || company !== vendor) {
      if (next === 'agy') setAgyVendor(vendor)
      if (next === provider) setRefresh(x => x + 1)
      setList([])
      change(next, '')
    }
  }
  return (
    <>
      <div className="modelGrid">
        <div className="field">
          <b>厂商</b>
          <Picker
            label="厂商"
            value={company}
            options={companies}
            onChange={v => switchTo(Object.keys(methods[v])[0], v)}
          />
        </div>
        {Object.keys(methods[company]).length > 1 && !local && (
          <div className="field">
            <b>连接方式</b>
            <Picker
              label="连接方式"
              options={Object.fromEntries(
                Object.entries(methods[company]).filter(
                  ([key]) => key !== 'chatgpt' || models.siwc || provider === key,
                ),
              )}
              value={provider}
              onChange={switchTo}
            />
          </div>
        )}
      </div>
      <div className="field modelPick">
        <b>
          具体型号
          {!local && ready && (
            <button className="link" disabled={load} onClick={() => setRefresh(x => x + 1)}>
              <RefreshCw className={load ? 'spinning' : ''} size={13} />
              {load ? '读取中…' : '刷新列表'}
            </button>
          )}
        </b>
        {local ? (
          <Picker label="具体型号" value={provider} options={methods.Qwen} onChange={switchTo} />
        ) : manual ? (
          <input
            aria-label="手动填写模型 ID"
            spellCheck={false}
            value={model}
            maxLength={150}
            onChange={e => change(provider, e.target.value)}
            placeholder="填写服务商提供的模型 ID"
          />
        ) : (
          <Picker
            label="具体型号"
            value={model}
            options={options}
            onChange={id => change(provider, id)}
            disabled={!list.length}
          />
        )}
        {!local && (
          <small className="between">
            <span className={issue ? 'inlineIssue' : ''}>
              {issue || (list.length ? list.length + ' 个可选型号' : '')}
              {!issue && model ? ' · ' + model : ''}
            </span>
            {!sub && (
              <button className="link" onClick={() => setManual(x => !x)}>
                {manual ? '从列表选择' : '手动填写'}
              </button>
            )}
          </small>
        )}
      </div>
      <div className="helpBox">
        {!ready
          ? '此连接还没准备好，请先检查模型连接。'
          : local
            ? '在本机运行，首次使用时加载模型。'
            : sub
              ? (provider === 'agy' && company === 'Anthropic'
                  ? '使用 Antigravity 的 Claude 共享额度，额外 AI 积分已关闭。'
                  : '使用订阅额度。') +
                '会将当前可见消息、个人设定和该成员的跨会话记忆交给所选服务，额度不足时停止。'
              : '发言会将当前可见消息、个人设定和该成员的跨会话记忆发送给所选接口，可能产生 API 费用。'}
        <button className="link" onClick={() => dialog({ kind: 'models', tab: provider })}>
          管理模型连接 <ChevronRight size={14} />
        </button>
      </div>
    </>
  )
}
