import './workbench.css'
import { CheckExperiment, PreviousReceipts, SourceShelf } from './SourceShelf'
import { useEffect, useRef, useState } from 'react'
import {
  FlaskConical,
  Play,
  ArrowUpRight,
  BookOpen,
  ChevronRight,
  Pause,
  Check,
  Download,
  Globe2,
  Clock3,
  Activity,
  UsersRound,
  Terminal,
  Sparkles,
  Lightbulb,
} from 'lucide-react'
import {
  api,
  Avatar,
  Empty,
  err,
  Layer,
  pretty,
  providers,
  Toggle,
  useTask,
  useUI,
  type Room,
  type Post,
} from './lib'
type Tab = 'jobs' | 'records' | 'lab' | 'idle'
type Phase = 'study' | 'review' | 'summary'
type Plan = { person: string; focus: string }
type Project = {
  sharedProject?: number | null
  id: number
  room: string
  goal: string
  lead: string
  plan: Plan[]
  phase: Phase
  status: 'running' | 'done' | 'paused'
  created: number
  updated: number
  seq: number
}
type Entry = {
  original?: number
  matches?: number
  id: number
  actor: string
  kind: string
  phase: string
  seq: number | null
  input: string
  body: string
  refs: { url: string; title: string; date?: string; excerpt: string; via?: string }[]
  ok: number
  shared: number
  created: number
  project: number | null
}
type Idle = {
  maximum: number
  limit: number
  total: number
  now: number
  ready: number
  quiet: boolean
  eligible: string[]
  schedules: { actor: string; last: number; next: number }[]
  activity: { id: number; actor: string; provider: string; at: number; outcome: string }[]
}
type Work = { projects: Project[]; entries: Entry[]; idle: Idle }
const titles: Record<string, string> = {
  answer: '协作发言',
  search: '网页搜索',
  read: '网页摘录',
  paper: '论文检索',
  experiment: '本地实验',
  note: '共享笔记',
}
const phases: Record<string, string> = {
  study: '各自研究',
  review: '交叉复核',
  summary: '汇总结论',
  idle: '空闲行动',
  chat: '日常聊天',
}
const statuses = { running: '进行中', done: '已完成', paused: '已暂停' }
const providersIdle = {
  off: '关闭空闲行动',
  local: '仅本机模型',
  subscription: '本机和订阅模型',
  all: '全部成员，含付费 API',
}
const initialCode =
  'const data = [2, 4, 6, 8, 10]\nconsole.log("均值", mean(data))\nconsole.log("样本标准差", sd(data))'
function hour(h: number) {
  return String(h).padStart(2, '0') + ':00'
}
function stamp(t: number) {
  return new Date(t).toLocaleString('zh-CN', { hour12: false })
}
function safeURL(link: string) {
  try {
    const u = new URL(link)
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : ''
  } catch {
    return ''
  }
}
function need(r: Room, work: Idle) {
  if (r.autonomy === 'off') return '已关闭'
  if (r.mode !== 'natural') return '等待切换到自然聊天'
  if (work.total >= work.limit) return '今日额度已用完'
  if (work.quiet) return '安静时段'
  if (!work.eligible.length) return '暂无可行动的成员'
  return work.ready > work.now ? '最早 ' + pretty(work.ready, true) : '等待空闲检查'
}
export function Workbench({ r, tab: firstTab, post }: { r: Room; tab?: string; post?: Post }) {
  const { people, revision, mutate, data, navigate, dialog } = useUI()
  const group = r.kind === 'group'
  const tabs: { id: Tab; name: string }[] = [
    ...(group ? [{ id: 'jobs' as const, name: '协作' }] : []),
    { id: 'records', name: '研究记录' },
    { id: 'lab', name: '实验室' },
    { id: 'idle', name: group ? '自主行动' : '工具设置' },
  ]
  const [tab, change] = useState<Tab>(tabs.find(t => t.id === firstTab)?.id || tabs[0].id)
  const [work, setWork] = useState<Work>()
  const [filter, select] = useState<number | null>(null)
  const [seq, setSeq] = useState(post?.seq)
  const [scope, setScope] = useState('all')
  const [sources, showSources] = useState(false)
  const [code, setCode] = useState(initialCode)
  const [result, setResult] = useState<{ ok: boolean; body: string }>()
  const [goal, setGoal] = useState('')
  const ready = r.members.filter(id => !(r.mutes[id] > Date.now()))
  const [picked, pick] = useState(() => ready.slice(0, Math.min(4, ready.length)))
  const selected = picked.filter(id => ready.includes(id))
  const [focus, setFocus] = useState<Record<string, string>>({})
  const [leader, designate] = useState(selected[0])
  const lead = selected.includes(leader) ? leader : selected[0]
  const job = data.jobs[r.id]
  const [draft, setDraft] = useState<boolean>()
  const { busy, run } = useTask()
  const [page, setPage] = useState(24)
  const frame = useRef<HTMLDivElement>(null)
  const [refresh, update] = useState(0)
  const [error, setError] = useState('')
  function go(next: Tab) {
    showSources(false)
    change(next)
    setSeq(undefined)
    select(null)
    setScope('all')
    setPage(24)
    if (frame.current) frame.current.scrollTop = 0
  }
  useEffect(() => {
    let live = true
    const load = () =>
      api<Work>('work?room=' + r.id + (seq ? '&seq=' + seq : filter ? '&project=' + filter : ''))
        .then(d => {
          if (live) {
            setError('')
            setWork(d)
          }
        })
        .catch(e => {
          if (live) setError(err(e))
        })
    void load()
    const timer = setInterval(load, 30000)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [r.id, revision, refresh, seq, filter])
  function entries(project?: number) {
    go('records')
    select(project || null)
  }
  async function launch() {
    const plan = selected.map(person => ({ person, focus: (focus[person] || '').trim() }))
    await mutate('work/start', { room: r.id, goal: goal.trim(), plan, lead })
    setGoal('')
    setDraft(false)
    frame.current?.scrollTo(0, 0)
  }
  async function resume(project: number) {
    await mutate('work/start', { room: r.id, project })
  }
  async function stop() {
    await mutate('talk', { room: r.id, stop: true })
  }
  async function test() {
    setResult(undefined)
    setResult(await api('work/try', { room: r.id, code }))
  }
  async function saveReport(p: Project) {
    const report = await api<Work>('work?room=' + r.id + '&project=' + p.id)
    const lines = [
      '# ' + p.goal,
      '',
      'Goodhell · ' + r.name + ' · ' + stamp(p.created) + ' · ' + statuses[p.status],
      '',
      ...p.plan.map(
        a =>
          '- ' +
          people[a.person].name +
          '　' +
          (a.focus || '自主研究') +
          (p.lead === a.person ? '（汇总）' : ''),
      ),
    ]
    for (const phase of ['study', 'review', 'summary']) {
      const list = report.entries.filter(e => e.phase === phase && e.shared)
      if (!list.length) continue
      lines.push('', '## ' + phases[phase])
      for (const e of list) {
        lines.push(
          '',
          '### ' + (people[e.actor]?.name || '旧成员') + ' · ' + titles[e.kind] + ' · ' + stamp(e.created),
          '',
        )
        if (e.kind === 'experiment')
          lines.push('程序', '', '    ' + e.input.split('\n').join('\n    '), '', '输出', '')
        if (e.refs.length) {
          lines.push('检索内容　' + e.input, '')
          for (const ref of e.refs)
            lines.push('- ' + ref.title + ' ' + (ref.date || ''), '  ' + ref.url, '  ' + ref.excerpt)
        } else lines.push(e.body)
      }
    }
    const file = new Blob(['\uFEFF', lines.join('\n')], { type: 'text/markdown;charset=utf-8' })
    const link = document.createElement('a')
    link.href = URL.createObjectURL(file)
    link.download = 'Goodhell-' + p.id + '-' + p.goal.replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 32) + '.md'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 2000)
  }
  const idle = work?.idle
  const projects = work?.projects || []
  const showForm = draft ?? !projects.length
  const rows = (work?.entries || []).filter(
    e =>
      (!filter || filter === e.project) && (!seq || seq === e.seq) && (scope === 'all' || scope === e.kind),
  )
  const limits = data.agents.collaborationLimits
  // Each participant gets a study and a review. Only the lead gets a summary.
  // The native subscription clients expose submitted turns, not their internal requests.
  let turns = 0,
    requests = 0
  for (const key of selected) {
    const person = people[key]
    const n = key === lead ? 3 : 2
    const native = person.control?.mode === 'native'
    if (native && ['codex', 'agy'].includes(person.provider)) turns += n
    else requests += n * (native || r.web || r.lab ? limits.requests : 1)
  }
  const projected = [turns ? turns + ' 个原生订阅回合' : '', requests ? requests + ' 次模型请求' : '']
    .filter(Boolean)
    .join('、')
  const budget = (
    <div className="workLimits">
      <strong>每人每阶段上限</strong>
      <span>工具 {limits.steps} 步</span>
      <span>{limits.seconds} 秒</span>
      <span>模型请求 {limits.requests} 次</span>
      <p>
        Codex 和 Antigravity 订阅每阶段各提交 1 个原生回合，内部请求次数不可见。工具权限和费用上限仍生效。
      </p>
    </div>
  )
  return (
    <Layer title={group ? '协作工作台' : '私聊工作台'} cls="bench">
      <nav className="tabs workNav">
        {tabs.map(t => (
          <button className={tab === t.id ? 'selected' : ''} key={t.id} onClick={() => go(t.id)}>
            {t.name}
          </button>
        ))}
        <button
          title="成员行动、项目文件与权限"
          className="goAgentCenter"
          onClick={() => dialog({ kind: 'agents', room: r.id })}
        >
          行动中心
          <ArrowUpRight size={13} />
        </button>
        {group && idle && (
          <button className="workQuota" onClick={() => go('idle')} title="所有群今天共用的空闲请求次数">
            <span
              className={
                'idleDot ' +
                (r.autonomy !== 'off' && idle.limit > idle.total && !idle.quiet && r.mode === 'natural'
                  ? 'ok'
                  : '')
              }
            />
            空闲 {idle.total} / {idle.limit}
          </button>
        )}
      </nav>
      <div className="benchScroll scroll" ref={frame}>
        {error ? (
          <p className="subtle">
            {error}
            <button
              className="link"
              onClick={() => {
                select(null)
                setSeq(undefined)
                update(n => n + 1)
              }}
            >
              {' '}
              重新加载
            </button>
          </p>
        ) : !work || !idle ? (
          <p className="subtle">正在读取工作台…</p>
        ) : tab === 'jobs' ? (
          <>
            <div className="workHeading">
              <h3>{showForm ? '发起协作' : '协作项目'}</h3>
              <div className="spacer" />
              {!!projects.length && (
                <button className={showForm ? 'link' : 'btn primary'} onClick={() => setDraft(!showForm)}>
                  {showForm ? '返回项目' : '+ 发起协作'}
                </button>
              )}
            </div>
            <p className="benchNote workPurpose">
              这里适合分阶段的快速协作。要持续研究、共享文献和复现实验，可进入
              <button className="link" onClick={() => dialog({ kind: 'lab', room: r.id })}>
                研究室
              </button>
              。 成员自建的任务和文件在「行动中心 → 项目与文件」。
            </p>
            {!showForm && budget}
            {showForm ? (
              <div className="newProject">
                <label className="field">
                  <textarea
                    rows={3}
                    aria-label="协作目标"
                    placeholder="一起研究什么？写下问题、希望的产出和约束…"
                    maxLength={1600}
                    value={goal}
                    onChange={e => setGoal(e.target.value)}
                  />
                </label>
                <div className="workFlow">
                  <span>
                    <Lightbulb size={16} />
                    各自研究
                  </span>
                  <ChevronRight size={14} />
                  <span>
                    <UsersRound size={16} />
                    交叉复核
                  </span>
                  <ChevronRight size={14} />
                  <span>
                    <BookOpen size={16} />
                    汇总结论
                  </span>
                </div>
                <div className="workHeading">
                  <b>参与成员</b>
                  <span>{selected.length} / 8</span>
                  <div className="spacer" />
                  <small>选一人汇总</small>
                </div>
                {r.members.map(id => {
                  const p = people[id],
                    yes = selected.includes(id)
                  const unavailable = !ready.includes(id)
                  return (
                    <div key={id} className={'workPerson ' + (yes ? 'chosen' : '')}>
                      <button
                        className="chooseMember"
                        disabled={unavailable || (!yes && selected.length >= 8)}
                        aria-pressed={yes}
                        title={p.name}
                        onClick={() => pick(yes ? selected.filter(x => x !== id) : [...selected, id])}
                      >
                        <span className="mark">{yes && <Check size={12} strokeWidth={3} />}</span>
                        <Avatar size={30} v={p.avatar} />
                        <span>{p.name}</span>
                      </button>
                      {yes ? (
                        <>
                          <input
                            className="focusInput"
                            maxLength={240}
                            aria-label={p.name + '的分工'}
                            value={focus[id] || ''}
                            onChange={e => setFocus(x => ({ ...x, [id]: e.target.value }))}
                            placeholder="自主研究，也可指定分工"
                          />
                          <button
                            className={'chooseLead ' + (id === lead ? 'selected' : '')}
                            aria-pressed={id === lead}
                            aria-label={'由' + p.name + '汇总'}
                            onClick={() => designate(id)}
                          >
                            {id === lead ? '汇总人' : '设为汇总'}
                          </button>
                        </>
                      ) : (
                        <small>{unavailable ? '禁言中' : '未选择'}</small>
                      )}
                    </div>
                  )
                })}
                {budget}
                <p className="benchNote workEstimate">
                  {selected.length >= 2 && '当前组合完整执行一轮的上限为 ' + projected + '。'}
                  手动协作不占空闲额度，API 按用量计费。成果会发到群里，新消息可暂停协作。
                </p>
                <div className="benchActions">
                  <button className="link" onClick={() => go('idle')}>
                    本群工具设置
                  </button>
                  <span className="spacer" />
                  {job?.active && (
                    <button className="btn" onClick={() => run(stop)}>
                      停止当前对话
                    </button>
                  )}
                  <button
                    className="btn primary"
                    disabled={busy || job?.active || !goal.trim() || selected.length < 2}
                    onClick={() => run(launch)}
                  >
                    <Play size={14} /> 开始协作
                  </button>
                </div>
                {selected.length < 2 && <p className="benchNote">选择至少两位未被禁言的成员。</p>}
              </div>
            ) : (
              projects.map(p => (
                <article className="projectRow" key={p.id}>
                  <header>
                    <small>
                      {pretty(p.created, true)} · {p.plan.length} 位成员
                      {p.sharedProject ? ' · 共享项目 #' + p.sharedProject : ''}
                    </small>
                    <span className={'jobState ' + p.status}>{statuses[p.status]}</span>
                  </header>
                  <h4>{p.goal}</h4>
                  <div className="planNotes">
                    {p.plan.map(x => (
                      <div key={x.person}>
                        <Avatar size={22} v={people[x.person]?.avatar || '0'} />
                        <b>
                          {people[x.person]?.name || '旧成员'}
                          {x.person === p.lead ? '（汇总）' : ''}
                        </b>
                        <span>{x.focus || '自主研究'}</span>
                      </div>
                    ))}
                  </div>
                  <div className="benchActions">
                    <button className="link" onClick={() => entries(p.id)}>
                      {job?.project === p.id && job.active ? job.progress : phases[p.phase]} · 查看记录{' '}
                      <ChevronRight size={13} />
                    </button>
                    <button
                      className="link"
                      onClick={() => {
                        entries(p.id)
                        showSources(true)
                      }}
                    >
                      <Globe2 size={14} />
                      {p.sharedProject ? '来源与文件' : '来源摘录'}
                    </button>
                    <span className="spacer" />
                    <button className="btn" disabled={busy} onClick={() => run(() => saveReport(p))}>
                      <Download size={14} /> 导出
                    </button>
                    {p.status === 'running' && (
                      <button className="btn" onClick={() => run(stop)}>
                        <Pause size={14} /> 暂停
                      </button>
                    )}
                    {p.status === 'paused' && (
                      <button
                        className="btn primary"
                        disabled={busy || job?.active}
                        onClick={() => run(() => resume(p.id))}
                      >
                        继续协作
                      </button>
                    )}
                  </div>
                </article>
              ))
            )}
          </>
        ) : tab === 'records' ? (
          <>
            <div className="workHeading">
              <h3>{seq ? '这条消息的依据' : filter ? '项目记录' : '研究记录'}</h3>
              {group && !seq && !r.labTopic && (
                <button className="link" aria-expanded={sources} onClick={() => showSources(!sources)}>
                  <Globe2 size={14} />
                  {sources ? '收起资料' : filter ? '项目资料' : '本群公开来源'}
                </button>
              )}
              <span className="spacer" />
              {!!(filter || seq) && (
                <button className="link" onClick={() => entries()}>
                  全部记录
                </button>
              )}
              <select
                value={scope}
                aria-label="筛选工具"
                onChange={e => {
                  setScope(e.target.value)
                  setPage(24)
                }}
              >
                <option value="all">全部类型</option>
                {Object.entries(titles).map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
            <p className="benchNote">
              {seq
                ? '点击来源可在浏览器查看原文。'
                : filter
                  ? projects.find(p => p.id === filter)?.goal
                  : '最近 300 条工具和协作记录。未共享的结果仅供本人和你查看。逐步调用和异常见「行动中心 → 行动记录」。'}
            </p>
            {sources &&
              group &&
              !seq &&
              !r.labTopic &&
              (!filter || projects.some(x => x.id === filter)) &&
              (filter && !projects.find(x => x.id === filter)?.sharedProject ? (
                <PreviousReceipts entries={work.entries.filter(x => x.project === filter)} />
              ) : (
                <SourceShelf
                  key={filter || 0}
                  room={r.id}
                  project={projects.find(x => x.id === filter)?.sharedProject || undefined}
                />
              ))}
            {!rows.length && <Empty>还没有相关记录。聊天时可以让成员查网页、找论文或做一次计算。</Empty>}
            {rows.slice(0, page).map(e => (
              <article key={e.id} className="workRecord">
                <header>
                  <Avatar v={people[e.actor]?.avatar || '0'} size={25} />
                  <b>{people[e.actor]?.name || '旧成员'}</b>
                  <span>
                    {titles[e.kind]} #{e.id}
                  </span>
                  {e.phase !== 'chat' && <small>{phases[e.phase]}</small>}
                  {!e.shared && <small>未共享</small>}
                  {!e.ok && <small>未完成</small>}
                  <time>{pretty(e.created, true)}</time>
                </header>
                {e.kind === 'experiment' ? (
                  <pre>{e.input}</pre>
                ) : e.input ? (
                  <p className="queryLabel">{e.input}</p>
                ) : null}
                {e.refs.length ? (
                  e.refs.map((ref, i) => (
                    <div className="researchLink" key={i}>
                      <a href={safeURL(ref.url) || undefined} rel="noopener noreferrer" target="_blank">
                        {ref.title}
                        <ArrowUpRight size={13} />
                      </a>
                      <div>
                        {ref.via && <strong>{ref.via} · </strong>}
                        {ref.date} {ref.url}
                      </div>
                      {ref.excerpt && (
                        <details>
                          <summary>展开摘录</summary>
                          <p>{ref.excerpt}</p>
                        </details>
                      )}
                    </div>
                  ))
                ) : (
                  <p>{e.body}</p>
                )}
                {!!e.original && (
                  <p>
                    复算 #{e.original} · {e.matches ? '输出一致' : '输出不同'}
                  </p>
                )}
                {e.kind === 'experiment' && !!e.shared && !!e.ok && group && r.lab && !r.labTopic && (
                  <CheckExperiment room={r.id} entry={e.id} />
                )}
                <footer className="benchActions">
                  {!!e.seq && e.shared === 1 && (
                    <button className="link" onClick={() => navigate(r.id, e.seq!)}>
                      定位发言
                    </button>
                  )}
                  {e.kind === 'experiment' && (
                    <button
                      className="link"
                      onClick={() => {
                        setCode(e.input)
                        setResult(undefined)
                        go('lab')
                      }}
                    >
                      在实验室复算
                    </button>
                  )}
                </footer>
              </article>
            ))}
            {rows.length > page && (
              <button className="link" onClick={() => setPage(x => x + 24)}>
                加载更多
              </button>
            )}
          </>
        ) : tab === 'lab' ? (
          <>
            <div className="workHeading">
              <Terminal size={18} />
              <h3>本地实验室</h3>
              <span className="spacer" />
              <small>QuickJS · JavaScript</small>
            </div>
            <p className="benchNote">
              可用 Math、sum、mean、sd 和 console.log。随机种子为
              42，每次重新开始。实验无法访问本机文件、网络或系统命令。这里的试算只给你看。
            </p>
            <textarea
              className="labInput"
              rows={9}
              placeholder="console.log(1 + 2)"
              value={code}
              aria-label="实验代码"
              spellCheck={false}
              maxLength={6000}
              onChange={e => {
                setCode(e.target.value)
                setResult(undefined)
              }}
            />
            <div className="benchActions">
              <small>12 MB · 限时 1.2 秒</small>
              <div className="spacer" />
              {r.lab ? (
                <button className="btn primary" disabled={busy || !code.trim()} onClick={() => run(test)}>
                  <Play size={14} /> 运行实验
                </button>
              ) : (
                <button className="link" onClick={() => go('idle')}>
                  启用实验
                </button>
              )}
            </div>
            {result && (
              <div className="labResult">
                <h4>{result.ok ? '运行结果' : '实验未完成'}</h4>
                <pre>{result.body}</pre>
              </div>
            )}
          </>
        ) : (
          <IdleSettings r={r} value={idle} stop={stop} />
        )}
      </div>
    </Layer>
  )
}

function IdleSettings({ r, value, stop }: { r: Room; value: Idle; stop: () => Promise<void> }) {
  const { data, mutate, toast, people } = useUI()
  const [autonomy, mode] = useState(r.autonomy)
  const [web, toggleWeb] = useState(!!r.web)
  const [lab, toggleLab] = useState(!!r.lab)
  const [start, from] = useState(r.quietFrom)
  const [end, to] = useState(r.quietTo)
  const [minutes, interval] = useState(String(r.idleMinutes))
  const [draftLimit, setLimit] = useState<string>()
  const daily = draftLimit ?? String(value.limit)
  const { busy, run } = useTask()
  const job = data.jobs[r.id]
  const group = r.kind === 'group'
  const disabled =
    group &&
    (!daily ||
      Number(daily) > value.maximum ||
      Number(daily) < 0 ||
      !Number.isInteger(Number(daily)) ||
      !Number.isInteger(Number(minutes)) ||
      Number(minutes) < 5 ||
      Number(minutes) > 1440)
  const options = Array.from({ length: 24 }, (_, i) => (
    <option key={i} value={i}>
      {hour(i)}
    </option>
  ))
  async function apply() {
    const idle = group
      ? {
          autonomy,
          quietFrom: start,
          quietTo: end,
          idleMinutes: Number(minutes),
          ...(draftLimit != null ? { daily: Number(daily) } : {}),
        }
      : {}
    await mutate('work/settings', { room: r.id, web, lab, ...idle })
    setLimit(undefined)
    toast('工作台设置已保存')
  }
  const canStop = job?.active && job.idle
  return (
    <div className="idleSettings">
      {group && (
        <>
          <div className="idleBanner">
            <div className="idleStatus">
              <Activity size={18} />
              <b>{canStop ? '正在自主行动' : need(r, value)}</b>
              <span className="spacer" />
              <span>
                今日各群共用 <strong>{value.total}</strong> / {value.limit} 次
              </span>
            </div>
            <div className="idleScale">
              <i style={{ width: (value.limit ? Math.min(1, value.total / value.limit) * 100 : 0) + '%' }} />
            </div>
            <p>
              所有群共用这份额度，每天本机零点重置。静默思考、工具返回后的判断和接话都按模型请求计数。你发起的聊天和手动协作不占这份额度。
            </p>
            {canStop && (
              <button className="link" onClick={() => run(stop)}>
                停止本次空闲行动
              </button>
            )}
          </div>
          <div className="workHeading">
            <Clock3 size={18} />
            <h3>空闲行动</h3>
          </div>
          <div className="idleFields">
            <label>
              参与范围
              <select
                aria-label="空闲行动范围"
                value={autonomy}
                onChange={e => mode(e.target.value as Room['autonomy'])}
              >
                {Object.entries(providersIdle).map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              每日总上限（所有群）
              <span>
                <input
                  aria-label="每日空闲总上限"
                  type="number"
                  min={0}
                  max={value.maximum}
                  value={daily}
                  onChange={e => setLimit(e.target.value)}
                />{' '}
                次
              </span>
            </label>
            <label>
              安静时段
              <span>
                <select aria-label="安静开始" value={start} onChange={e => from(Number(e.target.value))}>
                  {options}
                </select>{' '}
                至{' '}
                <select aria-label="安静结束" value={end} onChange={e => to(Number(e.target.value))}>
                  {options}
                </select>
              </span>
            </label>
            <label>
              群聊空闲
              <span>
                <input
                  aria-label="最少空闲分钟"
                  type="number"
                  min={5}
                  max={1440}
                  value={minutes}
                  onChange={e => interval(e.target.value)}
                />{' '}
                分钟
              </span>
            </label>
          </div>
          <p className="benchNote">
            仅自然聊天模式生效。成员轮流获得行动机会，可主动发群消息、使用工具、推迟下次行动或安静整理记忆。禁言和活跃度为零的成员会跳过。安静时段起止相同表示全天可用。
            {autonomy === 'all' ? '使用付费 API 会产生费用。' : ''}关闭窗口后，本地服务仍可能继续运行。
          </p>
          {!!value.eligible.length && (
            <div className="idleRoster">
              <small>当前可行动</small>
              {value.eligible.map(id => {
                const next = value.schedules.find(x => x.actor === id)?.next
                return (
                  <span
                    key={id}
                    title={next && next > value.now ? '已推迟至 ' + stamp(next) : people[id]?.name}
                  >
                    <Avatar size={21} v={people[id]?.avatar || '0'} />
                    {people[id]?.name}
                    {!!next && next > value.now && <Clock3 size={13} />}
                  </span>
                )
              })}
            </div>
          )}
        </>
      )}
      <div className="workHeading">
        <h3>会话工具</h3>
      </div>
      <div className="workSwitch">
        <Globe2 size={18} />
        <div>
          <b>网页和论文检索</b>
          <p>
            成员可混合搜索 DuckDuckGo 和 Bing，也可单选其中一家、维基百科或
            Exa。中英文维基百科条目从原站读取，其他网页用 Exa，论文用 Crossref 和
            arXiv。回忆后仍能查公开资料，关键词和链接先在本机检查。私聊默认关闭。
          </p>
        </div>
        <Toggle label="网页和论文检索" on={web} toggle={() => toggleWeb(!web)} />
      </div>
      <div className="workSwitch">
        <FlaskConical size={18} />
        <div>
          <b>本地实验</b>
          <p>允许成员运行短 JavaScript 计算，保留实验条件和输出。</p>
        </div>
        <Toggle label="本地实验" on={lab} toggle={() => toggleLab(!lab)} />
      </div>
      <div className="workSwitch">
        <Sparkles size={18} />
        <div>
          <b>本机语义检索</b>
          <p>成员可以回忆自己的记录，或查询本次加入后可见的聊天。召回的片段会交给该成员使用的模型。</p>
        </div>
        <small>随时可用</small>
      </div>
      <div className="benchActions saveWorkSettings">
        <small>
          {disabled
            ? '总上限为 0 到 ' + value.maximum + ' 次，空闲时间为 5 到 1440 分钟。'
            : job?.active
              ? '修改工具权限会停止本轮行动。'
              : ''}
        </small>
        <span className="spacer" />
        <button className="btn primary" disabled={busy || disabled} onClick={() => run(apply)}>
          保存设置
        </button>
      </div>
      {group && (
        <section className="idleLog">
          <div className="workHeading">
            <h3>自主行动记录</h3>
            <small>仅你可查看 · 最近 100 次</small>
          </div>
          {value.activity.length ? (
            value.activity.map(x => (
              <div key={x.id}>
                <Avatar v={people[x.actor]?.avatar || '0'} size={23} />
                <span>{people[x.actor]?.name || '旧成员'}</span>
                <small>{providers[x.provider]}</small>
                <span className="spacer" />
                <b>{x.outcome}</b>
                <time>{pretty(x.at, true)}</time>
              </div>
            ))
          ) : (
            <p className="benchNote">还没有空闲请求。</p>
          )}
        </section>
      )}
    </div>
  )
}
