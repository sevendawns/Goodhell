import { useState, useEffect, useRef } from 'react'
import {
  BookOpen,
  Archive,
  ChevronRight,
  Clock3,
  History,
  Layers3,
  RotateCcw,
  Activity,
  ArrowLeft,
  Pause,
  Play,
  Square,
  ShieldCheck,
  Settings2,
  Check,
} from 'lucide-react'
import { Avatar, useUI, useTask, api, err, modelLabel, pretty, type Person, type Room } from './lib'
import './context.css'

type Model = { provider: string; model: string; mode: string }
type Mark = { id: number; created: number }
type Engine = { name: string; usage: string; compact: string; append: string; resume: string }
type Range = { id: number; lo: number; hi: number; topic: string; version: number }
type Reading = Mark &
  Model & {
    turn: number
    run?: number
    actual?: number | null
    capacity: number
    estimate: number
    event: string
  }
type Experience = { kind: 'group' | 'direct' | 'letter'; room: string; name: string; items: number[] }
type Frame = Reading & {
  preview?: boolean
  source: string
  reported?: number
  tokenized?: number
  protected: number
  client: string
  method: string
  measured?: number
  actualSource?: string
  reserve: number
  reason: string
  layers: Record<string, number>
  loaded: {
    notes: { id: number; kind: string; body: string }[]
    history: (Range & { sources: number[] })[]
    work: { id: number; version: number; goal: string }[]
    messages: number[]
    mode?: string
    point?: number
    linked?: { kind: 'private' | 'group'; room: string; name: string; items: number[]; anchor: number }
    peers?: number[]
    experiences?: Experience[]
    recalled?: Experience[]
    modeOfRecall?: string
    recalledVia?: string
  }
  billing?: { total?: number; input?: number; output?: number; cached?: number; nano?: number }
}
type Delta = { beforeCount?: number | null; afterCount?: number | null; engine: string; reason: string }
type Episode = Mark & Range & Delta & { elapsed: number; total?: number | null }
type TextLine = { seq: number; created: number; author: string; body: string; image: string; quote?: number }
type Chapter = Episode & {
  live: number
  members: string[]
  projects: number[]
  items: { seq: number; from: string; at: number; text: string; tag: string }[]
  original: TextLine[]
  versions: (Mark & { version: number; engine: string })[]
  usage?: { total?: number | null }
}
type CheckPoint = Mark & { state: string; reason: string; version: number }
type Job = {
  id: number
  goal: string
  version: number
  state: string
  reason: string
  live: boolean
  blocked: boolean
  session: boolean
  hold: string
  updated: number
  project?: number
  phase?: string
  messages?: number[]
  files?: number[]
  waiting?: { member?: string; topic?: string }
  due?: number
  attempts: number
  point?: Mark
  why?: string
  done?: string
  progress?: string
  results?: string
  hypotheses?: string
  promises?: string
  questions?: string
  blockers?: string
  pending?: string
  feedback?: string
  next?: string
  conditions?: string
}
type Points = {
  points: CheckPoint[]
  point?: CheckPoint & {
    body: Job
    receipts: (Mark & { tool: string; callId?: number; state: string; receipt: unknown })[]
  }
  files: { id: number; name: string; version: number }[]
}
type Data = {
  current: Model & {
    capacity: number
    window?: number
    engine: string
    features: Engine
    custom: number
    paused: boolean
    source: string
  }
  frame: Frame | null
  frames: Reading[]
  work: Job[]
  compression: (Delta & {
    id: number
    turn: number
    run?: number
    started: number
    ended?: number
    status: string
    usage?: number
    total?: number
    nano?: number
    reserved?: number
  })[]
  episodes: Episode[]
  available: number
  offset: number
  messages: number
  actions: { task?: number; action: string; created: number }[]
  running: boolean
  compacting: boolean
  local: { local: boolean; local9: boolean }
}
const layers = [
  ['identity', '核心身份与规则', '#3479ed'],
  ['personal', '个人记忆', '#16a699'],
  ['social', '人际关系', '#846bd5'],
  ['working', '工作记忆', '#e99c40'],
  ['history', '历史摘要', '#6195c8'],
  ['recent', '近期聊天', '#5ab978'],
  ['materials', '工具与资料', '#db7597'],
  ['images', '图片', '#8a9fb2'],
  ['client', '客户端额外预留', '#946945'],
]
const names: Record<string, string> = {
  active: '进行中',
  waiting: '等反馈',
  deferred: '稍后继续',
  paused: '已暂停',
  interrupted: '已中断',
  completed: '已完成',
  terminated: '已终止',
  archived: '已归档',
  abandoned: '已放下',
  ok: '成功',
  failed: '未完成',
  unknown: '结果未知',
  blocked: '已封存',
  pending: '待回执',
  invalid: '来源失效',
}
const events: Record<string, string> = {
  message: '群消息',
  reply: '群友接话',
  direct: '私聊',
  idle: '空闲行动',
  consolidate: '记忆整理',
  project: '协作',
  invited: '邀请',
  private: '成员私信',
  resume: '任务恢复',
}
const closed = (j: Job) => ['terminated', 'archived', 'completed', 'abandoned'].includes(j.state)
const fmt = (v?: number | null) => (v == null ? '未上报' : v.toLocaleString('zh-CN'))
const when = (t?: number) =>
  t ? pretty(t, true) + ':' + String(new Date(t).getSeconds()).padStart(2, '0') : '时间未知'
const span = (x: Range) => '#' + x.lo + ' – #' + x.hi
const explain = (v: Delta) => {
  const a = v.beforeCount,
    b = v.afterCount
  if (a == null && b == null) return '未上报前后占用'
  return (
    fmt(a) +
    ' → ' +
    fmt(b) +
    ' tokens' +
    (a && b != null && b < a ? ' · 节省 ' + ((1 - b / a) * 100).toFixed(1) + '%' : '')
  )
}
function useRead<T>(path: string, version: number, delay = 0): { data?: T; error?: string } {
  const [record, set] = useState<{ path: string; data?: T; error?: string }>()
  useEffect(() => {
    if (!path) return
    let off = false
    const timer = setTimeout(
      () =>
        api<T>(path)
          .then(data => {
            if (!off) set({ path, data })
          })
          .catch(e => {
            if (!off) set({ path, error: err(e) })
          }),
      delay,
    )
    return () => {
      off = true
      clearTimeout(timer)
    }
  }, [path, version, delay])
  return path && record?.path === path ? record : {}
}
function Empty({ error }: { error?: string }) {
  return (
    <p className={error ? 'agentWarning' : 'agentHint'} role="status">
      {error || '正在读取本机记录…'}
    </p>
  )
}
function Original({ item: m }: { item: TextLine }) {
  return (
    <li>
      <small>
        #{m.seq}　{m.author} · {when(m.created)}
        {m.quote ? ' · 引用 #' + m.quote : ''}
      </small>
      <div>
        {m.body}
        {m.image ? ' [图片] ' + m.image : ''}
      </div>
    </li>
  )
}
function Sources({ ids, query, revision }: { ids: number[]; query: string; revision: number }) {
  const [current, select] = useState(0)
  const { data, error } = useRead<TextLine>(
    current && ids.includes(current) ? 'context/original?' + query + '&seq=' + current : '',
    revision,
  )
  if (!ids.length) return null
  return (
    <div className="ctxSources">
      <div>
        {ids.map(n => (
          <button key={n} aria-pressed={current === n} onClick={() => select(n === current ? 0 : n)}>
            #{n}
          </button>
        ))}
      </div>
      {current > 0 &&
        ids.includes(current) &&
        (data ? (
          <ol className="ctxQuotes">
            <Original item={data} />
          </ol>
        ) : (
          <Empty error={error} />
        ))}
    </div>
  )
}
function Usage({
  f,
  select,
  query,
  revision,
}: {
  f: Frame
  select: (id: number) => void
  query: string
  revision: number
}) {
  const actual = f.actual != null,
    used = f.actual ?? f.estimate,
    percent = (100 * used) / f.capacity
  const refs = f.loaded
  const cli = f.mode === 'light' && f.provider === 'agy'
  const visibleLayers = layers.filter(([id]) => id !== 'client' || f.layers.client)
  return (
    <>
      {f.preview && (
        <p className="ctxNote ctxPreview">
          预览按此刻的普通聊天和已有索引估算。未调用模型或标为已读，实际行动还会结合语义召回、新消息与工具反馈。
        </p>
      )}
      <section className="ctxUsage ctxBlock">
        <div className="ctxRow">
          <b>{actual ? '窗口占用' : cli ? '轻量上下文预算估算' : '注入量估算'}</b>
          <small>
            {f.source} · {when(f.measured || f.created)}
          </small>
        </div>
        <div className="ctxRow ctxReading">
          <span>
            <strong>{fmt(used)}</strong> / {fmt(f.capacity)} tokens
          </span>
          <b className={percent >= 85 ? 'agentWarning' : ''}>{percent.toFixed(1)}%</b>
        </div>
        <div
          className="ctxMeter"
          role="meter"
          aria-label="窗口使用率"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.min(100, percent)}
        >
          <div
            style={{ width: Math.min(100, percent) + '%', background: percent >= 85 ? '#e48a33' : undefined }}
          />
        </div>
        <div className="ctxRow">
          <small>{actual ? f.actualSource : '未取得客户端内部占用'}</small>
          <small>
            剩余 {actual ? '' : '约 '}
            {fmt(Math.max(0, f.capacity - used))} · 输出预留 {fmt(f.reserve)}
          </small>
        </div>
        {(f.tokenized != null || (f.reported != null && f.reported !== f.capacity)) && (
          <p className="ctxNote">
            {f.tokenized != null ? '本机按输入模板计数 ' + fmt(f.tokenized) + ' tokens。' : ''}
            {f.reported != null && f.reported !== f.capacity
              ? '客户端上报窗口 ' + fmt(f.reported) + '，当前按配置的预算计算。'
              : ''}
          </p>
        )}
        <div className="ctxRow ctxBreak">
          <b>Goodhell 注入构成</b>
          <small>估算合计 {fmt(f.estimate)} tokens</small>
        </div>
        <div className="ctxStack">
          {visibleLayers.map(([id, , color]) => (
            <span key={id} style={{ width: (100 * f.layers[id]) / f.estimate + '%', background: color }} />
          ))}
        </div>
        <div className="ctxGrid">
          {visibleLayers.map(([id, label, color]) => (
            <div key={id}>
              <i style={{ background: color }} />
              {label}
              <span>{fmt(f.layers[id])}</span>
            </div>
          ))}
        </div>
        <p className="ctxNote">
          {f.method} · {f.client} · {modelLabel(f)}
          。分层包含规则和工具定义估算，客户端可能另有历史、推理和缓存开销。
        </p>
        {cli && !actual && (
          <p className="ctxNote">
            Antigravity 轻量请求只返回计费用量，未上报实际窗口占用。
            {f.layers.client
              ? '预算已为客户端提示和输出单独留出空间。'
              : '这条旧记录没有单独预留客户端开销。'}
          </p>
        )}
        {f.billing && (
          <p className="ctxNote">
            同次计费回执合计 {fmt(f.billing.total)} tokens
            {f.billing.cached != null ? '，其中缓存命中 ' + fmt(f.billing.cached) : ''}
            。窗口占用与累计计费用量分开统计。
          </p>
        )}
      </section>
      <section className="ctxBlock">
        <div className="ctxRow">
          <b>{f.preview ? '预览来源' : '本次召回'}</b>
          <small>
            {f.preview ? '本地预览' : '行动 ' + (f.run ? '#' + f.run : 'T' + f.turn) + ' · 记录 ' + f.id}
            {refs.mode ? ' · ' + refs.mode : ''}
          </small>
        </div>
        {f.protected ? (
          <p className="ctxNote">此行动受保护或来源已失效，不显示具体来源。</p>
        ) : (
          <>
            {!refs.notes.length &&
              !refs.work.length &&
              !refs.history.length &&
              !refs.experiences?.length &&
              !refs.recalled?.length &&
              !refs.linked &&
              !refs.peers?.length && <p className="ctxNote">本次未载入额外摘要、私人记忆或工作资料。</p>}
            {refs.history.map(h => (
              <button key={h.id} className="ctxSourceLink" onClick={() => select(h.id)}>
                <BookOpen size={15} />
                <span>
                  摘要 {span(h)} · v{h.version}　{h.topic}
                  <small>使用 {h.sources.map(n => '#' + n).join('、')}</small>
                </span>
                <ChevronRight size={14} />
              </button>
            ))}
            {refs.notes.length > 0 && (
              <details>
                <summary>个人记忆 · {refs.notes.length} 条</summary>
                {refs.notes.map(n => (
                  <p key={n.id}>
                    #{n.id}　{n.body}
                  </p>
                ))}
              </details>
            )}
            {refs.work.length > 0 && (
              <details>
                <summary>
                  工作记忆 · {refs.work.length} 项{refs.point ? ' · 检查点 #' + refs.point : ''}
                </summary>
                {refs.work.map(w => (
                  <p key={w.id}>
                    #{w.id}　{w.goal} · v{w.version}
                  </p>
                ))}
              </details>
            )}
            {(
              [
                ['话题回忆', refs.experiences, refs.modeOfRecall],
                ['主动回忆', refs.recalled, refs.recalledVia],
              ] as const
            ).map(([label, rows, method]) =>
              rows?.map(x => (
                <details key={label + x.kind + x.room}>
                  <summary>
                    {label} · {x.kind === 'letter' ? '成员私信 · ' : ''}
                    {x.name} · {x.items.length} 条
                  </summary>
                  <p className="ctxNote">仅本人可见{method ? ' · ' + method : ''}</p>
                  {x.kind === 'letter' ? (
                    <p>可在来源群「成员私信」核对 {x.items.map(id => '#' + id).join('、')}</p>
                  ) : (
                    <Sources
                      ids={x.items}
                      query={new URLSearchParams({
                        ...Object.fromEntries(new URLSearchParams(query)),
                        room: x.room,
                      }).toString()}
                      revision={revision}
                    />
                  )}
                </details>
              )),
            )}
            {refs.linked && (
              <details>
                <summary>
                  {refs.linked.kind === 'group'
                    ? '接续群聊 · ' + refs.linked.name
                    : '仅本人接续 · 与你的私聊'}{' '}
                  · {refs.linked.items.length} 条
                </summary>
                <Sources
                  ids={refs.linked.items}
                  query={new URLSearchParams({
                    ...Object.fromEntries(new URLSearchParams(query)),
                    room: refs.linked.room,
                  }).toString()}
                  revision={revision}
                />
              </details>
            )}
            {refs.peers && (
              <details>
                <summary>仅本人接续 · 成员私信 · {refs.peers.length} 封</summary>
                <p>
                  仅这个成员在本群收发的私信。可在行动中心核对私信编号{' '}
                  {refs.peers.map(x => '#' + x).join('、')}。
                </p>
              </details>
            )}
            {refs.messages.length > 0 && (
              <details>
                <summary>聊天来源 · {refs.messages.length} 条</summary>
                <Sources ids={refs.messages} query={query} revision={revision} />
              </details>
            )}
            <p className="ctxNote">
              仅显示仍可访问的来源。个人记忆以当前可查原文为准，已删除的内容不会恢复。
            </p>
          </>
        )}
      </section>
    </>
  )
}
function Progress({ job: j, query, revision }: { job: Job; query: string; revision: number }) {
  const { people } = useUI()
  const fields = [
    [
      '工作台项目',
      j.project
        ? '#' +
          j.project +
          ' · ' +
          ({ study: '研究', review: '复核', summary: '汇总' }[j.phase || ''] || j.phase)
        : '',
    ],
    ['开始原因', j.why],
    ['进展', j.progress],
    ['已完成', j.done],
    ['结果', j.results],
    ['验证中', j.hypotheses],
    ['未解决', j.questions],
    ['阻碍', j.blockers],
    ['待办', j.pending],
    ['承诺', j.promises],
    ['反馈', j.feedback],
    ['下一步', j.next],
    ['继续条件', j.conditions],
    [
      '等待',
      j.waiting
        ? [
            j.waiting.member ? people[j.waiting.member]?.name || '本人' : '',
            j.waiting.topic ? '提及「' + j.waiting.topic + '」' : '',
          ]
            .filter(Boolean)
            .join(' · ')
        : '',
    ],
    ['计划时间', j.due ? new Date(j.due).toLocaleString('zh-CN') + ' 之后' : ''],
    ['相关文件', j.files?.map(id => '#' + id).join('、')],
    ['空闲续作', j.attempts ? j.attempts + ' / 3 次' : ''],
  ].filter(x => x[1])
  return (
    <>
      {fields.length > 0 && (
        <dl className="ctxFields">
          {fields.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {j.messages && <Sources ids={j.messages} query={query} revision={revision} />}
    </>
  )
}
function PointHistory({ job, query, revision }: { job: Job; query: string; revision: number }) {
  const [id, pick] = useState(0)
  const { data, error } = useRead<Points>(
    'context/points?' + query + '&task=' + job.id + (id ? '&id=' + id : ''),
    revision,
  )
  if (!data) return <Empty error={error} />
  const p = data.point
  if (!p) return <p>暂无检查点。</p>
  return (
    <div className="ctxHistory">
      <select value={id} aria-label="历史检查点" onChange={e => pick(Number(e.currentTarget.value))}>
        <option value={0}>最近一次检查点</option>
        {data.points.map(x => (
          <option key={x.id} value={x.id}>
            #{x.id} · {when(x.created)} · {x.reason}
          </option>
        ))}
      </select>
      <p>
        <b>
          #{p.id} · {names[p.state]}
        </b>
        　{p.reason}
      </p>
      <small>
        {when(p.created)} · 工作版本 {p.version} · {p.body.goal}
      </small>
      <Progress job={p.body} query={query} revision={revision} />
      {data.files.map(x => (
        <p key={x.id}>
          文件 #{x.id}　{x.name} · 当前 v{x.version}
        </p>
      ))}
      <h4>
        操作回执 · {p.receipts.length}
        {p.receipts.length === 64 ? '（最近 64 条）' : ''}
      </h4>
      {p.receipts.map(x => (
        <details key={x.id}>
          <summary>
            #{x.id}　{names[x.state] || x.state} · {x.tool} · {when(x.created)}
          </summary>
          <pre>
            {x.receipt ? JSON.stringify(x.receipt, null, 2) : '未收到完整回执，不能据此认定执行成功。'}
          </pre>
          {x.callId && <small>行动记录 · 工具调用 #{x.callId}</small>}
        </details>
      ))}
    </div>
  )
}
type Act = 'pause' | 'continue' | 'release' | 'terminate' | 'archive' | 'confirm'
function JobCard({
  job: j,
  query,
  revision,
  act,
  busy,
  locked,
}: {
  job: Job
  query: string
  revision: number
  act: (a: Act) => void
  busy: boolean
  locked: boolean
}) {
  const [points, show] = useState(false)
  return (
    <article className="ctxBlock ctxJob">
      <div className="ctxRow">
        <b>
          #{j.id}　{j.goal}
        </b>
        <span className={'ctxTag ' + (j.live ? 'active' : j.hold ? 'warn' : '')}>
          {j.live ? '行动中' : names[j.state]}
        </span>
      </div>
      <p>
        {j.reason}
        {j.project ? ' · 工作台 #' + j.project : ''}
      </p>
      <Progress job={j} query={query} revision={revision} />
      <div className="ctxRow ctxMeta">
        <small>
          {j.point ? '保存于 ' + when(j.point.created) : '更新于 ' + when(j.updated)}
          {j.session ? ' · 可尝试原生恢复' : ''}
        </small>
        {j.point && (
          <button className="link" aria-expanded={points} onClick={() => show(!points)}>
            <History size={14} />
            {points ? '收起检查点' : '历史检查点'}
          </button>
        )}
      </div>
      {points && <PointHistory job={j} query={query} revision={revision} />}
      {j.blocked && !j.live && (
        <p className="agentWarning">
          有操作缺少完整回执。请先在检查点及原服务中核对执行状态。确认后会封存这些操作，续作时禁止原样重发。
        </p>
      )}
      {j.state !== 'archived' && (
        <div className="ctxCommands">
          {!closed(j) && (
            <>
              {j.blocked && !j.live ? (
                <button className="agentAction" disabled={busy} onClick={() => act('confirm')}>
                  <ShieldCheck size={14} />
                  已核查，封存
                </button>
              ) : (
                !j.live && (
                  <button
                    className="agentAction resume"
                    disabled={busy || locked}
                    onClick={() => act('continue')}
                  >
                    <Play size={14} />
                    {j.project ? '继续本阶段' : '请求继续'}
                  </button>
                )
              )}
              {j.project && j.hold && !j.live && !j.blocked && (
                <button className="agentAction" disabled={busy || locked} onClick={() => act('release')}>
                  仅解锁
                </button>
              )}
              {!j.hold && (
                <button className="agentAction" disabled={busy} onClick={() => act('pause')}>
                  <Pause size={14} />
                  暂停
                </button>
              )}
              <button className="agentAction stop" disabled={busy} onClick={() => act('terminate')}>
                <Square size={13} />
                终止
              </button>
            </>
          )}
          {!j.live && (
            <button className="agentAction" disabled={busy} onClick={() => act('archive')}>
              <Archive size={14} />
              归档
            </button>
          )}
        </div>
      )}
    </article>
  )
}
function ChapterView({
  id,
  query,
  revision,
  back,
  pick,
  busy,
  local,
  canRun,
  regenerate,
}: {
  id: number
  query: string
  revision: number
  back: () => void
  pick: (id: number) => void
  busy: boolean
  local: Data['local']
  canRun: boolean
  regenerate: (id: number, engine: string) => void
}) {
  const [engine, choose] = useState('extract'),
    [original, read] = useState(false)
  const { data: d, error } = useRead<Chapter>('context/summary?' + query + '&id=' + id, revision)
  return (
    <div>
      <div className="ctxRow ctxLead">
        <button className="link" onClick={back}>
          <ArrowLeft size={15} />
          返回
        </button>
        {d && (
          <select aria-label="摘要版本" value={d.id} onChange={e => pick(Number(e.target.value))}>
            {d.versions.map(v => (
              <option key={v.id} value={v.id}>
                v{v.version} · {when(v.created)} · {v.engine}
              </option>
            ))}
          </select>
        )}
      </div>
      {d ? (
        <section className="ctxBlock">
          <div className="ctxRow">
            <b>
              消息 {span(d)} · v{d.version}
            </b>
            <span className="ctxTag">{d.live ? '当前版本' : '历史版本'}</span>
          </div>
          <p>
            {d.reason} · {d.engine} · {fmt(d.elapsed)} ms
          </p>
          <small>
            估算 {explain(d)} · {d.usage ? '本地调用 ' + fmt(d.usage.total) + ' tokens' : '无模型调用'} · 无
            API 费用
          </small>
          <p className="ctxNote">从本会话原文选取片段。分类由系统标注，结论和猜测请对照发言者原话。</p>
          <div className="ctxCommands">
            <button className="agentAction" aria-pressed={!original} onClick={() => read(false)}>
              摘要 · {d.items.length}
            </button>
            <button className="agentAction" aria-pressed={original} onClick={() => read(true)}>
              原始消息 · {d.original.length}
            </button>
          </div>
          <ol className="ctxQuotes">
            {original
              ? d.original.map(m => <Original key={m.seq} item={m} />)
              : d.items.map(x => (
                  <li key={x.seq}>
                    <small>
                      #{x.seq}　{x.from} · {when(x.at)}　<span>{x.tag}</span>
                    </small>
                    <div>{x.text}</div>
                  </li>
                ))}
          </ol>
          {d.live === 1 && (
            <div className="ctxRegen">
              <b>从原始消息重新生成</b>
              <p className="ctxNote">
                保留旧版本。Qwen 只在本机挑选消息编号，会使用显存，24 小时合计最多 12 次。
              </p>
              <div className="ctxCommands">
                <select aria-label="摘要方式" value={engine} onChange={e => choose(e.target.value)}>
                  <option value="extract">本机摘录 · 无模型</option>
                  <option value="local" disabled={!local.local}>
                    Qwen 4B{!local.local ? ' · 未安装' : ''}
                  </option>
                  <option value="local9" disabled={!local.local9}>
                    Qwen 9B{!local.local9 ? ' · 未安装' : ''}
                  </option>
                </select>
                <button
                  className="agentAction"
                  disabled={busy || (!canRun && engine !== 'extract')}
                  onClick={() => regenerate(d.id, engine)}
                >
                  <RotateCcw size={14} />
                  {busy ? '生成中…' : '重新生成'}
                </button>
              </div>
            </div>
          )}
        </section>
      ) : (
        <Empty error={error} />
      )}
    </div>
  )
}
export function ContextPane({ room, member }: { room: Room; member: Person }) {
  const { revision, toast, confirm } = useUI()
  const { busy, run } = useTask()
  const [tick, bump] = useState(0),
    [tab, set] = useState('usage'),
    [offset, page] = useState(0),
    [frame, select] = useState(0),
    [chapter, open] = useState(0)
  const [past, toggle] = useState(false),
    [custom, edit] = useState<string>()
  const box = useRef<HTMLDivElement>(null)
  const query = new URLSearchParams({ room: room.id, actor: member.id }).toString()
  const version = revision + tick
  const { data: d, error } = useRead<Data>(
    'context?' + query + '&offset=' + offset + (frame > 0 ? '&frame=' + frame : ''),
    version,
    30,
  )
  const preview = useRead<Frame>(
    frame === -1 && tab === 'usage' ? 'context/preview?' + query : '',
    version,
    100,
  )
  function top() {
    box.current?.closest('.agentScroll')?.scrollTo(0, 0)
  }
  function choose(v: string) {
    set(v)
    open(0)
    top()
  }
  function inspect(id: number) {
    open(id)
    top()
  }
  async function post(path: string, value: object = {}) {
    try {
      return await api('context/' + path, { room: room.id, actor: member.id, ...value })
    } finally {
      bump(n => n + 1)
    }
  }
  async function action(job: Job, act: Act) {
    const text = {
      pause: '',
      terminate: '终止后此任务不能再继续。已提交的成果和回执会保留。确定终止？',
      archive: '归档后可以查阅历史，不再安排续作。确定归档？',
      continue:
        (job.project
          ? '这会继续工作台当前阶段，可能唤醒多位参与成员。'
          : '将请求 ' + member.name + ' 继续这项工作。') +
        '将按各自现有模型和权限执行，可能消耗订阅或 API 额度。确定继续？',
      confirm: '确认已经核查所有结果不明的操作？系统会禁止这些操作原样重发。任务将保持暂停。',
      release: '允许下次手动协作使用此阶段进度？本次不启动模型。',
    }[act]
    if (
      text &&
      !(await confirm(
        '确认管理任务 #' + job.id + '？',
        text,
        {
          pause: '确认暂停',
          terminate: '确认终止',
          archive: '确认归档',
          continue: '确认继续',
          confirm: '核查完成',
          release: '确认解锁',
        }[act],
      ))
    )
      return
    run(async () => {
      await post('task', { action: act, task: job.id, version: job.version })
      toast(
        {
          pause: '已暂停任务',
          continue: '已发出续作请求',
          terminate: '已终止任务',
          archive: '已归档',
          confirm: '已封存未决操作',
          release: '已解除阶段锁定',
        }[act],
      )
    })
  }
  if (!d) return <Empty error={error} />
  const m = d.current,
    f = frame === -1 ? preview.data : d.frame,
    active = d.work.filter(j => !closed(j)),
    jobs = past ? d.work.filter(closed) : active
  const regen = (id: number, engine: string) =>
    run(async () => {
      const x = await post('regenerate', { id, engine })
      inspect(x.id)
      toast('已从原文生成新版本')
    })
  return (
    <div className="ctx" ref={box}>
      <header className="ctxHead">
        <Avatar size={38} v={member.avatar} />
        <div>
          <strong>{member.name}</strong>
          <span>{modelLabel(m)}</span>
          <small>
            {m.features.name} · {m.mode === 'native' ? '原生' : '轻量'} · {m.source} {fmt(m.capacity)}
            {m.window && m.window !== m.capacity ? ' · 模型窗口 ' + fmt(m.window) : ''}
          </small>
        </div>
        <button
          className="agentAction"
          title="窗口预算及恢复方式"
          aria-pressed={custom !== undefined}
          onClick={() => edit(custom === undefined ? (m.custom ? String(m.custom) : '') : undefined)}
        >
          <Settings2 size={15} />
          预算
        </button>
      </header>
      {custom !== undefined && (
        <section className="ctxBlock ctxOptions">
          <b>此成员 · 当前型号与模式</b>
          <p>
            {m.features.compact}。{m.features.resume}。
          </p>
          <p className="ctxNote">
            数据来源为 {m.features.usage}，追加消息通过 {m.features.append}。留空时按型号自动调整。
            手动值只让资料提前精简，达到估值时仍可继续行动。模型实际容量由客户端或服务商决定。
          </p>
          <div className="ctxCommands">
            <input
              type="number"
              value={custom}
              aria-label="窗口预算"
              min="4096"
              max="100000000"
              placeholder="自动"
              onChange={e => edit(e.target.value)}
            />
            <button
              className="agentAction"
              disabled={busy || d.running}
              onClick={() =>
                run(async () => {
                  await post('window', { capacity: custom ? Number(custom) : 0 })
                  edit(undefined)
                  toast('下次行动使用新预算')
                })
              }
            >
              <Check size={14} />
              保存
            </button>
            <button className="link" disabled={busy} onClick={() => edit('')}>
              恢复自动
            </button>
          </div>
        </section>
      )}
      {d.frame?.source === '适配器窗口' && m.window && d.frame.capacity !== m.window && frame !== -1 && (
        <p className="ctxNote">
          下方是升级前的行动记录。当时采用固定的适配器窗口，新行动按当前型号调整，接近容量时自动精简。
        </p>
      )}
      <div className="ctxNav">
        <div>
          <button aria-pressed={tab === 'usage'} onClick={() => choose('usage')}>
            <Layers3 size={14} />
            用量与召回
          </button>
          <button aria-pressed={tab === 'log'} onClick={() => choose('log')}>
            <BookOpen size={14} />
            压缩历史
          </button>
          <button aria-pressed={tab === 'tasks'} onClick={() => choose('tasks')}>
            <Activity size={14} />
            工作记忆{active.length ? ' ' + active.length : ''}
          </button>
        </div>
        <small>{d.compacting ? '压缩中' : m.paused ? '已暂停' : d.running ? '会话行动中' : '本机记录'}</small>
      </div>
      {chapter ? (
        <ChapterView
          id={chapter}
          query={query}
          revision={version}
          back={() => inspect(0)}
          pick={inspect}
          busy={busy}
          local={d.local}
          canRun={!d.running && !m.paused}
          regenerate={regen}
        />
      ) : tab === 'usage' ? (
        <>
          <div className="ctxRow ctxLead">
            <select aria-label="上下文记录" value={frame} onChange={e => select(Number(e.target.value))}>
              <option value="0">最近一次行动</option>
              <option value="-1">预览下次聊天 · 不调用模型</option>
              {d.frames.map(x => (
                <option key={x.id} value={x.id}>
                  #{x.id}　{when(x.created)} · {events[x.event] || x.event} · {fmt(x.actual ?? x.estimate)}{' '}
                  tokens
                </option>
              ))}
            </select>
            <button
              className="link"
              disabled={busy || d.running || d.compacting}
              onClick={async () => {
                if (
                  await confirm(
                    '重建上下文？',
                    '重新整理本会话尚未归档的原文并清除该成员在此会话的原生恢复副本？下次会从现有身份、记忆与检查点重新组装，不调用模型。',
                    '确认重建',
                  )
                )
                  run(async () => {
                    const result = await post('rebuild')
                    if (!m.paused) select(-1)
                    toast('已整理 ' + result.count + ' 段新摘要，下次行动将重新组装上下文')
                  })
              }}
            >
              <RotateCcw size={14} />
              重建上下文
            </button>
          </div>
          {f ? (
            <Usage f={f} query={query} revision={version} select={inspect} />
          ) : frame === -1 ? (
            <Empty error={preview.error} />
          ) : (
            <div className="ctxBlank">
              <Layers3 size={25} />
              <b>暂无注入记录</b>
              <p>
                本会话可访问 {fmt(d.messages)} 条消息、{d.available} 段摘要。下次行动后可查看实际加载内容。
                {!d.available && d.messages > 0 ? '也可以使用「重建上下文」先整理现有原文。' : ''}
              </p>
              <button className="agentAction ctxTry" disabled={m.paused} onClick={() => select(-1)}>
                预览下次聊天
              </button>
            </div>
          )}
          {d.actions.length > 0 && (
            <details className="ctxBlock">
              <summary>最近管理操作</summary>
              {d.actions.map((x, i) => (
                <p key={i}>
                  {when(x.created)}　{x.task ? '#' + x.task + '　' : ''}
                  {x.action}
                </p>
              ))}
            </details>
          )}
        </>
      ) : tab === 'log' ? (
        <>
          <div className="ctxRow ctxLead">
            <b>会话摘要 · {fmt(d.available)}</b>
            <small>
              {room.kind === 'group' ? '本次入群后可见' : '仅此私聊'} · {fmt(d.messages)} 条原文
            </small>
          </div>
          {!d.available && (
            <p className="ctxNote">消息逐渐积累后会自动整理。可在「用量与召回」中手动重建。</p>
          )}
          {d.episodes.map(x => (
            <button key={x.id} className="ctxBlock ctxEpisode" onClick={() => inspect(x.id)}>
              <div className="ctxRow">
                <b>
                  {span(x)} · v{x.version}
                </b>
                <small>
                  {when(x.created)}　<ChevronRight size={13} />
                </small>
              </div>
              <div>{x.topic}</div>
              <small>
                {x.reason} · {x.engine} · {x.elapsed} ms · 估算 {explain(x)}
              </small>
            </button>
          ))}
          {d.available > 16 && (
            <div className="ctxRow ctxLead">
              <button
                className="link"
                disabled={!offset}
                onClick={() => {
                  page(Math.max(offset - 16, 0))
                  top()
                }}
              >
                上一页
              </button>
              <small>
                {offset / 16 + 1} / {Math.ceil(d.available / 16)}
              </small>
              <button
                className="link"
                disabled={offset + 16 >= d.available}
                onClick={() => {
                  page(offset + 16)
                  top()
                }}
              >
                下一页
              </button>
            </div>
          )}
          <h4>本成员的行动内压缩</h4>
          {d.compression.length > 0 ? (
            <section className="ctxBlock">
              {d.compression.map(x => (
                <div className="ctxEvent" key={x.id}>
                  <div className="ctxRow">
                    <b>
                      {x.engine} · {x.status}
                    </b>
                    <small>{when(x.started)}</small>
                  </div>
                  <p>{x.reason}</p>
                  <small>
                    {['Goodhell', 'OpenCode 转发'].includes(x.engine) ? '估算 ' : ''}
                    {explain(x)}
                    {x.ended != null ? ' · ' + fmt(x.ended - x.started) + ' ms' : ''} ·{' '}
                    {x.usage
                      ? '用量 ' +
                        fmt(x.total) +
                        ' tokens · ' +
                        (x.nano != null
                          ? '估算 $' + (x.nano / 1e9).toFixed(6)
                          : x.reserved
                            ? '预留 $' + (x.reserved / 1e6).toFixed(5)
                            : '本地调用')
                      : ['Goodhell', 'OpenCode 转发'].includes(x.engine)
                        ? '无模型调用'
                        : '单独费用不可用，见所属行动'}
                  </small>
                </div>
              ))}
            </section>
          ) : (
            <p className="ctxNote">暂无压缩事件。未上报的原生内部压缩无法单独统计。</p>
          )}
        </>
      ) : (
        <>
          <div className="ctxRow ctxLead">
            <b>
              {past ? '已结束和归档' : '未完成的工作'} · {jobs.length}
            </b>
            <button className="link" onClick={() => toggle(!past)}>
              {past ? '返回未完成' : '查看已结束'}
            </button>
          </div>
          <p className="ctxNote">
            只显示 {member.name} 在本会话的工作。
            {m.paused
              ? '成员已暂停。'
              : room.kind === 'group'
                ? '计划时间用于下一次符合条件的空闲行动。'
                : '私聊不会自动空闲唤醒。'}
          </p>
          {!jobs.length && (
            <div className="ctxBlank">
              <Clock3 size={25} />
              <b>{past ? '暂无历史任务' : '没有未完成的工作'}</b>
              <p>新任务、实验结果和中断进度保存在这里。</p>
            </div>
          )}
          {jobs.map(j => (
            <JobCard
              key={j.id}
              job={j}
              query={query}
              revision={version}
              act={a => action(j, a)}
              busy={busy}
              locked={m.paused || d.running}
            />
          ))}
        </>
      )}
    </div>
  )
}
