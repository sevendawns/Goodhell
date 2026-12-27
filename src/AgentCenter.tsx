import { useState, useEffect, useRef } from 'react'
import {
  Activity,
  ChartNoAxesColumn,
  Clock3,
  Pause,
  Play,
  Square,
  CheckCircle2,
  FileText,
  ArrowRight,
  ChevronRight,
  Inbox,
  FolderOpen,
  Download,
  X,
  ShieldCheck,
} from 'lucide-react'
import {
  Layer,
  Photo,
  Avatar,
  api,
  err,
  pretty,
  modelLabel,
  useUI,
  useTask,
  type AgentPolicy,
  type Room,
  type Person,
} from './lib'
import { DailyBudget, type Settlement } from './DailyBudget'
import { ContextPane } from './ContextPane'
import './agents.css'
import './coordination.css'

export const standardControl: AgentPolicy = {
  mode: 'light',
  paused: false,
  steps: 12,
  seconds: 120,
  requests: 6,
  cents: 0,
  dailyCents: 0,
  disabled: [],
}
const harness: Record<string, string> = {
  mcp: '外部客户端 · MCP',
  codex: 'Codex App Server',
  agy: 'Antigravity ACP',
  opencode: 'OpenCode ACP',
}
type Tool = { name: string; label: string; group: string }
type Trace = {
  id: number
  tool: string
  status: string
  args: string
  result: string
  started: number
  ended: number | null
}
type Run = {
  native?: {
    state: string
    environment: string
    version: string
    web: string
    files: number
    actions: { created: number; tool: string; status: string; summary: string }[]
  }
  effort?: { model: string; requested: string; confirmed: string; source: string }
  id: number
  actor: string
  adapter: string
  started: number
  ended: number | null
  status: string
  model: string
  provider: string
  event: string
  detail: string
  steps: number
  requests: number
  reserved: number
  cost?: { net: number; settled: number; receipts: number; yuanNano: number | null; yuanReceipts: number }
  repeatedLimit?: boolean
  recovery?: { kind: string; attempts: number; due: number }
  continued?: { started: number; run: number }
  legacyTokens?: boolean
  tokens: number
  calls: Trace[]
}
type FileEntry = {
  id: number
  actor: string
  name: string
  version: number
  updated: number
  size: number
  privateRoom?: string
}
type Task = {
  id: number
  title: string
  status: string
  creator: string
  assignee?: string
  result: string
  reviewer?: string
  review: string
}
type Board = { id: number; actor: string; goal: string; tasks: Task[]; files: FileEntry[] }
type Mail = {
  room: string
  recalled?: number
  id: number
  sender: string
  recipient: string
  body: string
  pic: string
  picAlt: string
  readerAt: number | null
  created: number
}
type TalkRow = {
  id: number
  actor: string
  started: number
  ended: number | null
  run: number | null
  waitMs: number
  cause: string
  merged: number
  attempt: number
  cap: number
  fresh: number
  similar: number | null
  similarName: string | null
  similarText: string | null
  score: number | null
  via: string
  held: number
  posted: number
  outcome: string
}
type Report = {
  coordination?: TalkRow[]
  faults: {
    id: number
    actor: string
    started: number
    provider: string
    model: string
    reason: string
    legacyReview?: number
  }[]
  runs: Run[]
  tools: Tool[]
  members: { actor: string; usage: { requests: number; reserved: number; settlement?: Settlement } }[]
  projects: Board[]
  files: FileEntry[]
  mail: Mail[]
}
const statuses: Record<string, string> = {
  running: '行动中',
  ok: '完成',
  stopped: '已终止',
  continued: '已接续',
  queued: '待接续',
  error: '未完成',
  partial: '部分完成',
  open: '待认领',
  working: '进行中',
  review: '待复核',
  done: '已提交',
  verified: '复核通过',
}
const triggers: Record<string, string> = {
  message: '群内消息',
  idle: '空闲行动',
  consolidate: '记忆整理',
  reply: '回应群友',
  direct: '私聊',
  private: '成员私信',
  invited: '邀请',
  project: '协作',
  research: '研究室',
  lab_report: '撰写研究报告',
}
const modes = [
  ['activity', '行动记录'],
  ['coordination', '发言协调'],
  ['context', '上下文'],
  ['space', '项目与文件'],
  ['mail', '成员私信'],
  ['controls', '权限与额度'],
]
const isPaid = (provider: string) => ['deepseek', 'anthropic'].includes(provider)
const money = (n: number) => '$' + (n / 1000000).toFixed(4)
function format(text: string) {
  if (!text || text === '{}') return '无'
  try {
    return JSON.stringify(JSON.parse(text), null, 2)
  } catch {
    return text
  }
}
function numberField(
  label: string,
  k: keyof AgentPolicy,
  min: number,
  max: number,
  value: AgentPolicy,
  set: (v: AgentPolicy) => void,
) {
  return (
    <label>
      <span>{label}</span>
      <input
        type="number"
        min={min}
        max={max}
        value={Number(value[k])}
        onChange={e => set({ ...value, [k]: Math.max(0, Math.min(max, Math.round(+e.target.value))) })}
        onBlur={() => {
          if (Number(value[k]) < min) set({ ...value, [k]: min })
        }}
      />
    </label>
  )
}
const situations = {
  chat: '普通聊天',
  idle: '空闲与整理',
  quick: '快速协作',
  research: '研究室',
  review: '独立复核',
}
function EffortChoices({
  provider,
  model,
  value,
  onChange,
}: {
  provider: string
  model: string
  value: AgentPolicy
  onChange: (v: AgentPolicy) => void
}) {
  const [opened, open] = useState(false)
  const [choice, setChoice] = useState<{ levels: string[]; baseline: string; source: string }>()
  const [message, show] = useState('')
  const [retry, refresh] = useState(0)
  useEffect(() => {
    if (!opened) return
    let live = true
    setChoice(undefined)
    show('')
    api('models/effort', { provider, model })
      .then(r => {
        if (live) setChoice(r)
      })
      .catch(e => {
        if (live) show(err(e))
      })
    return () => {
      live = false
    }
  }, [opened, provider, model, retry])
  const saved =
    value.reasoning?.provider === provider && value.reasoning.model === model ? value.reasoning : undefined
  const settings = saved || { provider, model }
  const keys = Object.keys(situations) as (keyof typeof situations)[]
  const changed = keys.filter(k => settings[k] && settings[k] !== 'native').length
  if (
    !['codex', 'agy', 'deepseek', 'anthropic', 'local9'].includes(provider) ||
    (!model && provider !== 'local9')
  )
    return null
  return (
    <details className="ghEffort" onToggle={e => open(e.currentTarget.open)}>
      <summary>
        推理强度 <span>{changed ? changed + ' 个场景已指定' : '跟随原生配置'}</span>
      </summary>
      {opened && (
        <>
          {message ? (
            <p className="agentWarning">{message}</p>
          ) : !choice ? (
            <p>正在读取型号支持的档位…</p>
          ) : (
            <>
              <p>
                {model || 'Qwen3.5 9B'} · {choice.source}
                {choice.baseline ? ' ' + choice.baseline : ''}
              </p>
              {choice.levels.length > 0 || changed ? (
                <div className="ghEffortOptions">
                  {keys.map(key => (
                    <label key={key}>
                      {situations[key]}
                      <select
                        aria-label={situations[key] + '推理强度'}
                        value={settings[key] || (key === 'review' ? 'inherit' : 'native')}
                        onChange={e =>
                          onChange({
                            ...value,
                            reasoning: {
                              ...settings,
                              [key]: e.target.value === 'inherit' ? undefined : e.target.value,
                            },
                          })
                        }
                      >
                        {key === 'review' && <option value="inherit">沿用所在场景</option>}
                        <option value="native">跟随原生配置</option>
                        {settings[key] &&
                          settings[key] !== 'native' &&
                          !choice.levels.includes(settings[key]!) && (
                            <option disabled value={settings[key]}>
                              {settings[key]} · 待核对
                            </option>
                          )}
                        {choice.levels.map(l => (
                          <option key={l} value={l}>
                            {l === 'off' ? '关闭思考' : l === 'on' ? '开启思考' : l}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>
              ) : (
                <p>当前型号没有可核实的其他档位。</p>
              )}
              <p className="agentWarning">
                高档位可能增加耗时、订阅用量或 API 费用。跟随原生配置也可能使用高档位。
              </p>
              <p>研究室只使用原生模式。收到定向复核邀请时，复核档位优先。切换型号后需重新选择。</p>
            </>
          )}
          <button type="button" className="ghRefreshLevels" onClick={() => refresh(i => i + 1)}>
            刷新档位
          </button>
        </>
      )}
    </details>
  )
}
export function ModeSelector({
  provider,
  model,
  value,
  onChange,
}: {
  provider: string
  model: string
  value: AgentPolicy
  onChange: (v: AgentPolicy) => void
}) {
  const { data } = useUI()
  const id = data.agents.adapters[provider],
    installed = !!data.agents.available[id],
    native = value.mode === 'native'
  const paid = isPaid(provider)
  return (
    <section className="agentMode">
      <div className="agentSwitch">
        <b>行动方式</b>
        <div className="agentSegment">
          <button type="button" aria-pressed={!native} onClick={() => onChange({ ...value, mode: 'light' })}>
            轻量
          </button>
          <button
            type="button"
            disabled={!installed}
            aria-pressed={native}
            onClick={() => onChange({ ...value, mode: 'native' })}
          >
            原生 Agent
          </button>
        </div>
      </div>
      {native && installed ? (
        <p>
          <b>{harness[id]}</b> 自主决定发言、连续使用工具或保持沉默。
          {id !== 'opencode'
            ? '订阅沿用官方登录，空闲和限次自由聊仍用轻量计数。'
            : paid
              ? '沿用本机保存的 API 密钥。'
              : '推理使用本机模型。'}
        </p>
      ) : (
        <p>
          {id
            ? installed
              ? '沿用现有调用方式。切换到 ' + harness[id] + ' 可让成员在工作中随时发言。'
              : '本机缺少 ' + harness[id] + '，请使用轻量方式。'
            : '当前渠道支持轻量方式，保留原本的登录与计费渠道。'}
        </p>
      )}
      {native && paid && (
        <>
          <div className="agentNumbers moneyInputs">
            {numberField('单次行动 · 美分', 'cents', 0, 500, value, onChange)}
            {numberField('每日累计 · 美分', 'dailyCents', 0, 5000, value, onChange)}
          </div>
          <p className={!value.cents || !value.dailyCents ? 'agentWarning' : ''}>
            100 美分 = 1 美元。任一设为 0 即禁止原生付费请求。
          </p>
          {provider === 'deepseek' && (
            <label className="flashBilling">
              <input
                type="checkbox"
                checked={!!value.settleFlash}
                onChange={e => onChange({ ...value, settleFlash: e.target.checked })}
              />
              <span>Flash 按用量结算，收到完整回执后释放多余预留</span>
            </label>
          )}
        </>
      )}
      {provider === 'local9' && installed && (
        <p className={native ? 'agentWarning' : ''}>
          本地 9B 日常聊天建议用轻量。原生方式适合多步实验，闲聊时可能反复接话。
        </p>
      )}
      {native && provider === 'local' && (
        <p className="agentWarning">4B 在多步操作中可能提前结束，建议选用本地 9B。</p>
      )}
      <EffortChoices key={provider + ':' + model} {...{ provider, model, value, onChange }} />
    </section>
  )
}
function ControlPanel({ p, report }: { p: Person; report: Report }) {
  const { mutate, toast, data } = useUI()
  const { busy, run } = useTask()
  const [value, set] = useState<AgentPolicy>(p.control || standardControl)
  const baseline = useRef(value)
  const paid = isPaid(p.provider),
    active = value.mode === 'native',
    metered = data.agents.adapters[p.provider] === 'opencode'
  const usage = report.members.find(m => m.actor === p.id)?.usage
  const limits = data.agents.collaborationLimits
  const save = async () => {
    // Don't overwrite grants changed elsewhere while this panel was open.
    const policy = Object.fromEntries(
      (Object.keys(value) as (keyof AgentPolicy)[])
        .filter(
          key => key !== 'paused' && JSON.stringify(value[key]) !== JSON.stringify(baseline.current[key]),
        )
        .map(key => [key, value[key]]),
    )
    const result = await mutate<{ policy: AgentPolicy; changed: boolean; held: boolean }>('agents/control', {
      actor: p.id,
      policy,
      withStatus: true,
    })
    baseline.current = result.policy
    set(result.policy)
    toast(
      !result.changed
        ? '成员设置未变，行动不受影响'
        : result.held
          ? '已更新 ' + p.name + ' 的设置，研究室可单独恢复该成员'
          : '已更新 ' + p.name + ' 的权限与额度',
    )
  }
  return (
    <section className="agentControl">
      <div className="agentHead">
        <Avatar v={p.avatar} size={35} />
        <div>
          <strong>{p.name}</strong>
          <small>
            {modelLabel(p)} · 今日原生{metered ? '请求' : '回合'} {usage?.requests || 0}
          </small>
        </div>
      </div>
      <ModeSelector provider={p.provider} model={p.model} value={value} onChange={set} />
      {paid && usage && (
        <DailyBudget
          policy={value}
          reserved={usage.reserved}
          settlement={usage.settlement}
          draft={
            p.control?.mode !== value.mode ||
            p.control?.cents !== value.cents ||
            p.control?.dailyCents !== value.dailyCents
          }
        />
      )}
      {active && (
        <>
          <strong className="agentEveryday">日常原生行动</strong>
          <div className={'agentNumbers' + (metered ? '' : ' moneyInputs')}>
            {numberField('最多工具步数', 'steps', 1, 32, value, set)}
            {numberField('最长时间 · 秒', 'seconds', 15, 300, value, set)}
            {metered && numberField('请求上限', 'requests', 1, 16, value, set)}
          </div>
          <p className="agentHint">
            这些分段限制只适用于日常行动。研究室按课题设置运行，不设单段请求次数。
            {metered
              ? '每次向模型发送请求都会计数。'
              : '一次行动提交一个订阅回合，客户端内部推理次数不可见。空闲与限次自由聊保留相同的工具禁用设置。'}
          </p>
        </>
      )}
      <div className="agentResearchLimit">
        <b>工作台手动协作</b>
        <span>
          每人每阶段最多 {limits.steps} 步工具、{limits.seconds} 秒
          {active && !metered ? '，提交 1 个订阅回合' : '、' + limits.requests + ' 次模型请求'}。
        </span>
        <small>仅你发起或继续的分阶段协作使用此额度。个人工具权限和费用上限仍生效。</small>
      </div>
      <div className="agentRuleTitle">
        <ShieldCheck size={16} />
        <b>可用工具</b>
        <button
          className="link"
          onClick={() =>
            set({ ...value, disabled: value.disabled.length ? [] : report.tools.map(t => t.name) })
          }
        >
          {value.disabled.length ? '全部允许' : '全部撤销'}
        </button>
      </div>
      <p className="agentHint">
        研究室工具只会在已授权的课题运行时启用。撤销权限对所有课题生效。
        「发送图片」包括表情配字、自绘和图表。转发仅限同一会话内的共享图片。「从私聊向群发言」允许成员另写一条公开消息发到自己加入的群，也可单独回复你。关闭「发送一条消息」也会停用发图和从私聊向群发言。撤销记忆和历史检索将关闭相应的自动召回。当前对话和身份设定仍会保留。
        仅在设置有变化时中断本人的行动。正在研究的成员可在课题中单独恢复。
      </p>
      {Array.from(new Set(report.tools.map(t => t.group))).map(group => (
        <fieldset className="agentPerms" key={group}>
          <legend>{group}</legend>
          {report.tools
            .filter(t => t.group === group)
            .map(t => (
              <label key={t.name} title={t.name}>
                <input
                  type="checkbox"
                  checked={!value.disabled.includes(t.name)}
                  onChange={e =>
                    set({
                      ...value,
                      disabled: e.target.checked
                        ? value.disabled.filter(x => x !== t.name)
                        : [...value.disabled, t.name],
                    })
                  }
                />
                {t.label}
              </label>
            ))}
        </fieldset>
      ))}
      <footer className="agentSave">
        <span>全局并发上限 · 即时生效</span>
        <select
          aria-label="原生并发上限"
          value={data.agents.concurrency}
          onChange={e => {
            const concurrency = Number(e.target.value)
            run(async () => {
              await mutate('agents/global', { concurrency })
              toast('全局并发上限已设为 ' + concurrency + '，无需再保存成员设置')
            })
          }}
        >
          {[1, 2, 3, 4, 5, 6].map(n => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
        <button className="btn primary" disabled={busy} onClick={() => run(save)}>
          保存成员设置
        </button>
      </footer>
    </section>
  )
}
// Older releases recorded a generic denial after the first network result.
// Explain that specific sequence on read without rewriting the audit record.
function toolIssues(row: Run, tools: Tool[]) {
  const problems = new Map<string, Set<string>>()
  let count = 0
  const external = ['search_papers', 'web_search', 'read_source']
  let received = false
  for (const c of row.calls) {
    if (c.status === 'ok' && external.includes(c.tool)) received = true
    if (c.status !== 'error') continue
    count++
    let reason = '未完成，请展开该步骤查看回执。'
    try {
      const data = JSON.parse(c.result)
      if (data.protected) reason = '本次记录受保护，详细原因已隐藏。'
      else if (typeof data.error === 'string') reason = data.error
    } catch {}
    if (reason === '本次行动已读取私人资料，不能再联网。')
      reason = '旧版在回忆后会关闭联网。新版会先在本机核对查询内容，仍可检索公开资料。'
    if (reason === '此工具在当前会话中不可用。' && received) {
      if (['search_papers', 'web_search'].includes(c.tool))
        reason = '旧版收到外部资料后会拦截后续检索。新版已支持连续查询。'
      else if (['write_file', 'write_memory', 'write_diary', 'search_memory', 'read_file'].includes(c.tool))
        reason = '已收到外部资料，本次行动限制访问私人记录和文件。'
    }
    const labels = problems.get(reason) ?? new Set<string>()
    labels.add(tools.find(t => t.name === c.tool)?.label || c.tool)
    problems.set(reason, labels)
  }
  return { count, problems }
}
const localTime = (v: number) =>
  new Date(v).toLocaleTimeString('zh-CN', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
const startedAt = (v: number) => pretty(v, true) + ':' + String(new Date(v).getSeconds()).padStart(2, '0')
function ConversationAudit({ rows, actor }: { rows: TalkRow[]; actor: string }) {
  const { people } = useUI()
  const [reminded, filter] = useState(false)
  const list = rows.filter(row => (!actor || row.actor === actor) && (!reminded || row.held))
  return (
    <section className="conversationAudit">
      <div className="agentAuditFilter">
        <span>最近 {list.length} 次 · 仅本群公开发言</span>
        <button className="agentAction" aria-pressed={reminded} onClick={() => filter(!reminded)}>
          只看提醒
        </button>
      </div>
      {!list.length && (
        <div className="agentEmpty">
          {reminded ? '暂无发送前提醒' : '群成员开始行动后，这里会显示等待时间和发言结果。'}
        </div>
      )}
      {list.map(row => {
        const p = people[row.actor]
        const status = row.ended ? (row.posted ? 'posted' : 'quiet') : 'live'
        return (
          <article className="talkEntry" key={row.id}>
            <Avatar v={p?.avatar || '0'} size={32} />
            <div>
              <header>
                <strong>{p?.name || '已移除成员'}</strong>
                <time>{startedAt(row.started)}</time>
                {row.run && <small>行动 #{row.run}</small>}
              </header>
              <p>
                {row.cause || '收到消息'} · {row.outcome === '等待中' ? '预计等待 ' : '等待 '}
                {(row.waitMs / 1000).toFixed(1)} 秒{row.merged > 1 ? ' · 合并 ' + row.merged + ' 条' : ''}
                {row.attempt ? ' · 接话 ' + row.attempt + ' / ' + row.cap : ''}
              </p>
              {!!(row.fresh || row.similar) && (
                <div className="talkCue">
                  {row.fresh > 0 && <span>发送前新到 {row.fresh} 条</span>}
                  {row.similar && (
                    <span title="语义相近的消息可能有不同立场">
                      与{row.similarName || '群友'}的发言相近 ·{' '}
                      {row.via === '字面' ? '字面匹配' : row.via + ' ' + row.score?.toFixed(2)}
                    </span>
                  )}
                  <span>{row.held ? '已提醒' : '未追加复核'}</span>
                  {row.similarText && (
                    <details>
                      <summary>查看原消息</summary>
                      <p>{row.similarText}</p>
                    </details>
                  )}
                </div>
              )}
            </div>
            <div className={'talkResult ' + status}>
              {row.outcome}
              {!!row.posted && <small>共发出 {row.posted} 条</small>}
            </div>
          </article>
        )
      })}
      <p className="agentHint">
        接话按成员分别计数。每次行动最多提醒一次，由成员自行决定是否发送。相似分数只表示语义接近。记录不保存未发草稿。
      </p>
    </section>
  )
}
function ActivityList({
  r,
  report,
  actor,
  issues,
  configure,
}: {
  r: Room
  report: Report
  actor: string
  issues: boolean
  configure: () => void
}) {
  const { people, mutate } = useUI()
  const { busy, run } = useTask()
  const faults = report.faults?.filter(x => !actor || x.actor === actor) ?? []
  const list = report.runs.filter(
    row =>
      (!actor || actor === row.actor) &&
      (!issues ||
        ['stopped', 'error', 'partial'].includes(row.status) ||
        row.calls.some(c => c.status === 'error' || c.status === 'stopped')),
  )
  if (issues && !list.length && !faults.length)
    return (
      <div className="agentEmpty">
        <Activity size={32} />
        <strong>没有找到异常记录</strong>
        <p>关闭「只看异常」可以查看成功的行动。</p>
      </div>
    )
  if (!list.length && !faults.length)
    return (
      <div className="agentEmpty">
        <Activity size={34} />
        <strong>还没有原生行动记录</strong>
        <p>为成员开启原生 Agent 后，这里会显示工具调用、操作结果和用量。</p>
        <button className="btn primary" onClick={configure}>
          选择成员并设置
        </button>
      </div>
    )
  return (
    <div className="agentEvents">
      {faults.length > 0 && (
        <details className="agentFaults">
          <summary>轻量模式 · 最近 {faults.length} 次异常</summary>
          {faults.map(x => (
            <div key={x.id}>
              <strong>{people[x.actor]?.name || '已移除成员'}</strong>
              <small>
                {startedAt(x.started)} · {modelLabel(x)}
              </small>
              <p>
                {x.legacyReview
                  ? '旧版记忆整理中断，未写入结果。已修复 Antigravity 拒绝空枚举的兼容问题。'
                  : x.reason}
              </p>
              {!!x.legacyReview && (
                <details>
                  <summary>当时的提示</summary>
                  <p>{x.reason}</p>
                </details>
              )}
            </div>
          ))}
        </details>
      )}
      {list.map(row => {
        const p = people[row.actor]
        const active = row.status === 'running'
        const { count, problems } = toolIssues(row, report.tools)
        const status = row.continued
          ? 'continued'
          : row.recovery?.due && !p?.control?.paused
            ? 'queued'
            : row.status === 'ok' && count
              ? count === row.calls.length
                ? 'error'
                : 'partial'
              : row.status
        return (
          <article key={row.id} className="agentEvent">
            <div className="agentHead">
              <Avatar v={p?.avatar || '0'} size={34} />
              <div>
                <strong>{p?.name || '已移除成员'}</strong>
                <span className={'agentStatus ' + status}>
                  {status === 'queued' && row.recovery?.kind === 'quota' ? '待重查' : statuses[status]}
                </span>
                <small>
                  {startedAt(row.started)} · {triggers[row.event] || row.event} · {harness[row.adapter]}
                </small>
              </div>
              {active ? (
                <button
                  disabled={busy}
                  className="agentAction stop"
                  onClick={() => run(() => mutate('agents/stop', { room: r.id, run: row.id }))}
                >
                  <Square size={12} />
                  终止
                </button>
              ) : (
                <span className="agentTime">
                  <Clock3 size={13} />
                  {Math.max(0.1, ((row.ended || row.started) - row.started) / 1000).toFixed(1)} 秒
                </span>
              )}
            </div>
            {row.effort && (
              <div className="ghEffortResult">
                {row.effort.model || modelLabel(row)} ·{' '}
                {row.effort.requested ? '指定 ' + row.effort.requested : '跟随原生'}
                {' · '}
                {row.effort.confirmed
                  ? row.effort.source + ' 确认 ' + row.effort.confirmed
                  : row.effort.source + '，无独立档位回执'}
              </div>
            )}
            {row.native && (
              <details className="ghEffortResult ghRuntime">
                <summary>
                  {row.native.state} · {row.native.version}
                  {row.native.files ? ' · ' + row.native.files + ' 处文件更新' : ''}
                  {row.native.actions.length ? ' · ' + row.native.actions.length + ' 条执行记录' : ''}
                </summary>
                <div>
                  {row.native.environment} · {row.native.web}
                </div>
                {row.native.actions.map((a, i) => (
                  <div key={i}>
                    {new Date(a.created).toLocaleTimeString()} · {a.tool} · {a.status} · {a.summary}
                  </div>
                ))}
              </details>
            )}
            {row.detail && (
              <p className={'agentDetail ' + status}>
                {row.detail.startsWith('请求已接近窗口上限，已停止并保留进度。')
                  ? '当时的上下文估算触发了旧版限制，已有进度已保留。新版会按型号自动精简。' +
                    row.detail.slice('请求已接近窗口上限，已停止并保留进度。'.length)
                  : row.repeatedLimit
                    ? '旧版记录显示最后三次输出均为 1,024 个 token，可能连续触及输出上限。底层报错未保存。'
                    : row.adapter === 'agy' &&
                        !row.requests &&
                        row.detail === '请从此账号的模型目录中选择可用型号。'
                      ? '旧版未能从这次会话的目录确认型号，尚未发起推理。新版会先重新连接一次。'
                      : row.detail === '这位成员今天的原生费用已到上限。'
                        ? '当时的每日预留预算不足，下一次请求未发出。当前额度可在「权限与额度」查看。'
                        : status === 'error' && row.detail === '已操作，未公开发言'
                          ? '工具均未完成，未公开发言'
                          : row.detail}
              </p>
            )}
            <div className="agentMeter">
              {row.steps} 步工具 ·{' '}
              {row.adapter === 'mcp'
                ? '外部用量与费用未知'
                : row.requests + ' ' + (row.adapter === 'opencode' ? '次请求' : '个订阅回合')}
              {row.tokens
                ? ' · ' +
                  row.tokens.toLocaleString() +
                  (row.legacyTokens ? ' tokens（旧版参考值）' : ' tokens')
                : ''}
              {!!row.cost?.settled && row.cost.receipts === row.requests
                ? ' · ' +
                  (row.cost.settled === row.requests ? '估算 ' : '含待结算预留 ') +
                  money(row.cost.net) +
                  (row.cost.yuanNano != null && row.cost.yuanReceipts === row.requests
                    ? '（约 ¥' + (row.cost.yuanNano / 1e9).toFixed(4) + '）'
                    : '')
                : row.reserved
                  ? ' · 预留 ' + money(row.reserved)
                  : ''}
              {!!row.cost?.settled && row.cost.receipts === row.requests && (
                <span title="逐次请求保守预留的累计值，多余部分已按回执释放。">
                  {' '}
                  · 累计预留 {money(row.reserved)}
                </span>
              )}
            </div>
            {row.continued && (
              <div className="agentRecovery">
                同一批次的下一段已于 {startedAt(row.continued.started)} 启动，详见该段记录。
              </div>
            )}
            {!!row.recovery?.due && !p?.control?.paused && (
              <div className="agentRecovery">
                {row.recovery.kind === 'quota' ? '等待重查订阅额度' : '已安排断点接续'} ·{' '}
                {new Date(row.recovery.due).toLocaleTimeString('zh-CN', { hour12: false })} 起，课题运行时执行
              </div>
            )}
            {count > 0 && (
              <section className="agentIssues" aria-label="工具未完成原因">
                <strong>{count} 次调用未完成</strong>
                {[...problems].map(([reason, labels]) => (
                  <p key={reason}>
                    <b>{[...labels].join('、')}</b>
                    {reason}
                  </p>
                ))}
              </section>
            )}
            {row.calls.map((c, i) => (
              <details key={c.id} className={'agentStep ' + c.status}>
                <summary>
                  <i>{i + 1}</i>
                  <span>
                    {c.tool === 'submit_report'
                      ? '提交通俗研究报告'
                      : report.tools.find(t => t.name === c.tool)?.label || c.tool}
                  </span>
                  <small>{c.tool}</small>
                  <time
                    dateTime={new Date(c.started).toISOString()}
                    title={'开始 ' + startedAt(c.started) + (c.ended ? ' · 结束 ' + startedAt(c.ended) : '')}
                  >
                    {localTime(c.started)}
                  </time>
                  <em>
                    {c.status === 'ok' && c.result.includes('"sent":false') ? '未发出' : statuses[c.status]}
                  </em>
                  <ChevronRight size={15} />
                </summary>
                <section>
                  <b>输入</b>
                  <pre>{format(c.args)}</pre>
                  <b>返回</b>
                  <pre>{c.status === 'running' ? '等待工具返回…' : format(c.result)}</pre>
                </section>
              </details>
            ))}
          </article>
        )
      })}
    </div>
  )
}
function Spaces({ report, actor, room }: { report: Report; actor: string; room: Room }) {
  const { people, dialog } = useUI()
  const info = room.kind === 'group' && (
    <div className="agentSpaceGuide">
      <span>这里展示成员自主创建的项目、任务和文件。</span>
      <button className="link" onClick={() => dialog({ kind: 'work', room: room.id, tab: 'jobs' })}>
        查看我发起的协作 <ChevronRight size={14} />
      </button>
    </div>
  )
  const [view, open] = useState<FileEntry & { body: string }>()
  const { run } = useTask()
  const personal = report.files.filter(f => !actor || f.actor === actor)
  const file = (f: FileEntry) => (
    <button
      key={f.id}
      className="agentFile"
      onClick={() => run(async () => open(await api<FileEntry & { body: string }>('agents/file?id=' + f.id)))}
    >
      <FileText size={17} />
      <b>{f.name}</b>
      <span>
        {people[f.actor]?.name} · v{f.version} · {f.size} 字
      </span>
      <ChevronRight size={15} />
    </button>
  )
  function download() {
    if (!view) return
    const url = URL.createObjectURL(new Blob([view.body], { type: 'text/plain;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = /\.(?:md|txt|csv|json|log)$/i.test(view.name) ? view.name : view.name + '.txt'
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  if (view)
    return (
      <article className="agentPreview">
        <div className="agentHead">
          <FileText size={18} />
          <b>{view.name}</b>
          <button className="agentAction" onClick={download}>
            <Download size={15} />
            另存为
          </button>
          <button title="返回文件列表" onClick={() => open(undefined)}>
            <X size={18} />
          </button>
        </div>
        <pre>{view.body}</pre>
      </article>
    )
  if (!personal.length && !report.projects.length)
    return (
      <div className="agentEmpty">
        <FolderOpen size={34} />
        <strong>尚未创建项目或文件</strong>
        {info || <p>这里显示该成员在这次私聊中保存的文件。</p>}
      </div>
    )
  return (
    <div className="agentBoards">
      {info}
      {report.projects.map(board => (
        <article key={board.id} className="agentBoard">
          <h3>
            #{board.id}　{board.goal}
          </h3>
          <p className="agentHint">
            {people[board.actor]?.name || '原成员'} 创建 · {board.tasks.length} 项任务 · {board.files.length}{' '}
            个成果
          </p>
          {board.tasks.map(t => (
            <div key={t.id} className="agentTask">
              <span className={'agentStatus ' + t.status}>{statuses[t.status]}</span>
              <b>{t.title}</b>
              <small>
                {t.assignee ? people[t.assignee]?.name : '尚未认领'}
                {t.reviewer ? ' · ' + people[t.reviewer]?.name + ' 复核' : ''}
              </small>
              {t.result && <p>{t.result}</p>}
              {t.review && (
                <p className="agentReview">
                  <CheckCircle2 size={15} />
                  {t.review}
                </p>
              )}
            </div>
          ))}
          {board.files.map(file)}
        </article>
      ))}
      {personal.length > 0 && (
        <article className="agentBoard">
          <h3>私人工作空间</h3>
          <p className="agentHint">每位成员只能打开自己的文件。私聊文件单独隔离。</p>
          {personal.map(file)}
        </article>
      )}
    </div>
  )
}
function LetterSources({ m }: { m: Mail }) {
  const [data, set] = useState<{
    recent: number
    estimate: number
    capacity: number
    sources: { id: number; from: string; at: number; tag: string; text: string; original: string }[]
  }>()
  const [problem, show] = useState('')
  return (
    <details
      className="letterQuotes"
      onToggle={e => {
        if (!e.currentTarget.open) {
          set(undefined)
          return
        }
        const el = e.currentTarget
        show('')
        api<NonNullable<typeof data>>('context/letters?room=' + encodeURIComponent(m.room) + '&id=' + m.id)
          .then(v => {
            if (el.open) set(v)
          })
          .catch(e => show(err(e)))
      }}
    >
      <summary>收件人参考了 {m.recalled} 条早期私信</summary>
      {data ? (
        <>
          <small>
            两人私信 · 近期原文 {data.recent} 条 · 正文约 {data.estimate.toLocaleString()} tokens
          </small>
          {data.sources.map(x => (
            <div key={x.id}>
              <small>
                #{x.id}　{pretty(x.at, true)}　{x.from} · {x.tag}
              </small>
              <p>{x.text}</p>
              {x.text !== x.original && (
                <details>
                  <summary>展开原信</summary>
                  <p>{x.original}</p>
                </details>
              )}
            </div>
          ))}
        </>
      ) : (
        <small>{problem || '正在读取原信…'}</small>
      )}
    </details>
  )
}
function Letters({ report, actor }: { report: Report; actor: string }) {
  const { people, dialog } = useUI()
  const list = report.mail.filter(m => !actor || m.sender === actor || m.recipient === actor)
  if (!list.length)
    return (
      <div className="agentEmpty">
        <Inbox size={34} />
        <strong>没有成员间私信</strong>
        <p>成员间的私信在单独会话中处理。你与成员的私聊仍在消息列表里。</p>
      </div>
    )
  return (
    <>
      <p className="agentHint">
        仅供你查看。收发双方回到原群时能接续相关文字，其他成员看不到。私信图片只在这两人的私信中处理。
      </p>
      {list.map(m => (
        <article key={m.id} className="agentLetter">
          <header>
            <Avatar v={people[m.sender]?.avatar || '0'} size={26} />
            {people[m.sender]?.name}
            <ArrowRight size={14} />
            {people[m.recipient]?.name}
            <span>
              #{m.id} · {pretty(m.created, true)} · {m.readerAt ? '已读' : '已投递'}
            </span>
          </header>
          {m.pic && (
            <button
              className={'inlinePhoto' + (m.picAlt?.startsWith('表情 ') ? ' stickerPhoto' : '')}
              title="查看私信图片"
              onClick={() => dialog({ kind: 'image', picture: m.pic, pictureAlt: m.picAlt })}
            >
              <Photo src={m.pic} alt={m.picAlt} />
            </button>
          )}
          {m.body && <p>{m.body}</p>}
          {!!m.recalled && <LetterSources m={m} />}
        </article>
      ))}
    </>
  )
}
export function AgentCenter({ r, person, first }: { r: Room; person?: string; first?: string }) {
  const { data, revision, people, mutate, dialog, toast } = useUI()
  const { busy, run } = useTask()
  const [tab, select] = useState(first || 'activity')
  const [actor, pick] = useState(person || '')
  const [issues, setIssues] = useState(false)
  const [report, show] = useState<Report>()
  const [error, warn] = useState('')
  const frame = useRef<HTMLDivElement>(null)
  const chosen = r.members.includes(actor) ? actor : ''
  const member = people[chosen || r.members[0]]
  const paused = data.agents.paused
  const single = tab === 'controls' || tab === 'context' || r.members.length === 1
  const selected = single ? member?.id : chosen
  const personPaused = !!(selected && people[selected]?.control?.paused)
  const choose = (id: string) => {
    pick(id)
    frame.current?.scrollTo(0, 0)
  }
  const toggle = async () => {
    if (!selected) return
    const target = people[selected]
    await mutate('agents/control', { actor: selected, policy: { paused: !personPaused } })
    toast(target.name + (personPaused ? ' 已解除个人暂停' : ' 已在所有会话暂停'))
  }
  const activityQuery =
    tab === 'coordination'
      ? chosen
        ? '&actor=' + encodeURIComponent(chosen)
        : ''
      : tab === 'activity'
        ? (chosen ? '&actor=' + encodeURIComponent(chosen) : '') + (issues ? '&issues=1' : '')
        : ''
  useEffect(() => {
    const ctrl = new AbortController()
    api<Report>('agents?room=' + r.id + activityQuery)
      .then(next => {
        if (!ctrl.signal.aborted) {
          show(next)
          warn('')
        }
      })
      .catch(e => {
        if (!ctrl.signal.aborted) warn(err(e))
      })
    return () => ctrl.abort()
  }, [r.id, revision, activityQuery])
  const change = (id: string) => {
    select(id)
    frame.current?.scrollTo(0, 0)
  }
  return (
    <Layer title="行动中心" cls="agentCenter">
      <div className="peopleTabs agentPeople scroll" role="group" aria-label="查看成员行动">
        {!single && (
          <button aria-pressed={!selected} className={!selected ? 'selected' : ''} onClick={() => choose('')}>
            全部
          </button>
        )}
        {r.members.map(id => {
          const p = people[id]
          if (!p) return null
          const held = !!p.control?.paused
          return (
            <button
              key={id}
              data-actor={id}
              aria-pressed={id === selected}
              className={(id === selected ? 'selected ' : '') + (held ? 'isHeld' : '')}
              title={
                p.name + ' · ' + (p.control?.mode === 'native' ? '原生' : '轻量') + (held ? ' · 已暂停' : '')
              }
              onClick={() => choose(id)}
            >
              <Avatar v={p.avatar} size={24} />
              <span>{p.name}</span>
              {held && <Pause size={12} aria-label="已暂停" fill="currentColor" />}
            </button>
          )
        })}
      </div>
      <div className="agentToolbar">
        <button
          className="agentAction useButton"
          title="查看用量"
          onClick={() =>
            dialog({
              kind: 'usage',
              person: selected || undefined,
            })
          }
        >
          <ChartNoAxesColumn size={15} />
          用量
        </button>
        <small className="agentScope">
          {selected ? people[selected]?.name + (personPaused ? ' · 已暂停' : '') : '选择成员可单独暂停'}
        </small>
        <button
          className={'agentAction ' + (personPaused ? 'resume' : '')}
          disabled={busy || !selected}
          title={
            !selected
              ? '先点选上方头像'
              : (personPaused ? '在所有会话恢复 ' : '在所有会话暂停 ') + people[selected]?.name
          }
          onClick={() => run(toggle)}
        >
          {personPaused ? <Play size={15} /> : <Pause size={15} />}
          {personPaused ? '恢复成员' : '暂停成员'}
        </button>
        <button
          className={'agentAction ' + (paused ? 'resume' : '')}
          disabled={busy}
          onClick={() => run(() => mutate('agents/global', { paused: !paused }))}
        >
          {paused ? <Play size={15} /> : <Pause size={15} />}
          {paused ? '恢复全部' : '暂停全部'}
        </button>
      </div>
      <nav className="tabs agentTabs">
        {modes
          .filter(([id]) => r.kind === 'group' || (id !== 'mail' && id !== 'coordination'))
          .map(([id, label]) => (
            <button className={tab === id ? 'selected' : ''} key={id} onClick={() => change(id)}>
              {label}
            </button>
          ))}
      </nav>
      <div className="agentScroll scroll" ref={frame}>
        {paused && <p className="agentPaused">全部成员已暂停。恢复后从新事件开始，不重放已终止的行动。</p>}
        {personPaused && (
          <p className="agentPaused">{member.name} 已在所有会话暂停。恢复成员会保留课题里的单独暂停。</p>
        )}
        {tab === 'activity' && (
          <div className="agentAuditFilter">
            <span>{issues ? '含部分完成和已终止的行动' : '最近行动 · 按开始时间排序'}</span>
            <button
              className="agentAction"
              aria-pressed={issues}
              onClick={() => {
                setIssues(value => !value)
                frame.current?.scrollTo(0, 0)
              }}
            >
              只看异常
            </button>
          </div>
        )}
        {tab === 'context' && member ? (
          <ContextPane key={r.id + ':' + member.id} room={r} member={member} />
        ) : error ? (
          <p className="agentWarning">{error}</p>
        ) : !report ? (
          <p className="agentHint">正在读取行动记录…</p>
        ) : tab === 'controls' && member ? (
          <ControlPanel key={member.id} p={member} report={report} />
        ) : tab === 'coordination' ? (
          <ConversationAudit rows={report.coordination || []} actor={chosen} />
        ) : tab === 'space' ? (
          <Spaces key={chosen} report={report} actor={chosen} room={r} />
        ) : tab === 'mail' ? (
          <Letters report={report} actor={chosen} />
        ) : (
          <ActivityList
            r={r}
            issues={issues}
            actor={chosen}
            report={report}
            configure={() => change('controls')}
          />
        )}
      </div>
    </Layer>
  )
}
