import { useEffect, useRef, useState } from 'react'
import {
  Activity,
  ArrowUpRight,
  BookOpen,
  ChevronRight,
  Compass,
  FileText,
  FlaskConical,
  FolderOpen,
  GitBranch,
  ListChecks,
  MessageCircle,
  Microscope,
  PanelLeft,
  Pause,
  Play,
  Plus,
  RefreshCcw,
  Settings2,
  UsersRound,
  Wallet,
} from 'lucide-react'
import { api, err, Layer, useUI, type Room, Avatar, IconBtn } from '../lib'
import {
  active,
  states,
  stamp,
  type Action,
  type Form,
  type Index,
  type Jump,
  type Tab,
  type Topic,
  type LabInfo,
  type WorkProps,
  money,
  countLabel,
} from './types'
import { LabForm, Usage } from './Setup'
import { LimitsForm } from './RunSettings'
import { Overview, Findings, Tasks } from './Workspace'
import { Library } from './Library'
import { Experiments, Reports } from './Results'
import { Environment } from './Environment'
import './lab.css'

const tabs = [
  ['进展', Activity],
  ['文献库', BookOpen],
  ['观点与证据', GitBranch],
  ['任务与组会', ListChecks],
  ['实验与成果', FlaskConical],
  ['报告', FileText],
  ['预算', Wallet],
  ['研究环境', FolderOpen],
] as const
const title: Record<Form, string> = {
  lab: '新建研究室',
  topic: '新建课题',
  subtopic: '新建子课题',
  members: '课题成员',
  invite: '邀请研究员',
  start: '运行设置',
  revise: '调整本轮设置',
  goal: '调整方向',
  '': '',
}
const fresh: Jump = { tab: '进展', version: 0 }
const panels: Record<Tab, string> = {
  进展: 'overview',
  文献库: 'library',
  观点与证据: 'findings',
  任务与组会: 'tasks',
  实验与成果: 'experiments',
  报告: 'reports',
  预算: 'budget',
  研究环境: 'environment',
}
export function Lab({ room, first }: { room?: Room; first?: string }) {
  const { people, revision, navigate, dialog, toast, confirm, refresh } = useUI()
  const [data, set] = useState<Index & { loaded: Tab }>()
  const [topic, choose] = useState(room?.labTopic || 0)
  const [selected, select] = useState(0)
  const [form, open] = useState<Form>(first === 'members' || first === 'goal' ? first : '')
  const [jump, move] = useState<Jump>(fresh)
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const [side, show] = useState(false)
  const [archived, toggle] = useState(false)
  const update = useRef<() => void>(() => {}),
    navigation = useRef<HTMLElement>(null),
    content = useRef<HTMLDivElement>(null)
  const refetch = () => update.current()
  const activeTab = jump.tab
  useEffect(() => {
    let cancelled = false
    let pending = false,
      dirty = false,
      timer = 0,
      last = 0
    const schedule = () => {
      if (cancelled) return
      dirty = true
      if (timer || pending) return
      timer = window.setTimeout(
        () => {
          timer = 0
          pending = true
          dirty = false
          last = Date.now()
          void api<Index>('lab' + (topic ? '?topic=' + topic + '&panel=' + panels[activeTab] : ''))
            .then(x => {
              if (cancelled) return
              set({ ...x, loaded: activeTab })
              if (!topic && !selected && x.topics.length) {
                const prev = Number(localStorage.getItem('lab:topic'))
                choose(
                  (
                    x.topics.find(t => t.id === prev) ||
                    x.topics.find(t => t.state !== 'archived') ||
                    x.topics[0]
                  ).id,
                )
              }
            })
            .catch(e => {
              if (!cancelled) fail(err(e))
            })
            .finally(() => {
              pending = false
              if (dirty) schedule()
            })
        },
        Math.max(0, last + 220 - Date.now()),
      )
    }
    update.current = schedule
    schedule()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [topic, selected, activeTab])
  useEffect(() => {
    update.current()
  }, [revision])
  useEffect(() => {
    if (topic) localStorage.setItem('lab:topic', String(topic))
  }, [topic])
  useEffect(() => {
    if (content.current && !(jump.tab === '任务与组会' && jump.id)) content.current.scrollTop = 0
  }, [topic, form, jump.version])
  const view = data?.current?.topic.id === topic ? data.current : undefined
  const t = view?.topic
  // A retry can become eligible while all seats are still occupied. No turn
  // starts in that case, so there may be no activity event at the due time.
  useEffect(() => {
    const b = view?.budget
    if (!view || !b || b.ended || !active(view.topic)) return
    const due = b.members
      .filter(
        x =>
          x.retry?.due &&
          !x.reason &&
          !x.pausedEverywhere &&
          !x.queueReason &&
          !view.turns.some(turn => turn.batch === b.id && turn.actor === x.actor && !turn.ended),
      )
      .map(x => x.retry!.due)
    if (!due.length) return
    const timer = window.setTimeout(refetch, Math.max(500, Math.min(...due) - Date.now() + 100))
    return () => window.clearTimeout(timer)
  }, [view])
  useEffect(() => {
    const bar = navigation.current
    if (!bar) return
    const reveal = () => {
      const current = bar.querySelector<HTMLElement>('.on')
      if (!current) return
      const bounds = bar.getBoundingClientRect(),
        tab = current.getBoundingClientRect()
      if (tab.left < bounds.left || tab.right > bounds.right)
        bar.scrollLeft += tab.left - bounds.left - (bar.clientWidth - current.offsetWidth) / 2
    }
    const observer = new ResizeObserver(reveal)
    observer.observe(bar)
    reveal()
    return () => observer.disconnect()
  }, [t?.id, jump.tab, form])
  const picked = t?.lab || selected || data?.labs[0]?.id
  const lab = data?.labs.find(l => l.id === picked)
  const topics = data?.topics.filter(x => x.lab === picked) || []
  const canRun = t && ['draft', 'exhausted', 'finished'].includes(t.state)
  const state = t?.state
  function go(tab: Tab, id?: number, kind?: string, page?: number) {
    move(x => ({ tab, id, kind, page, version: x.version + 1 }))
    fail('')
    open('')
    show(false)
  }
  function edit(f: Form) {
    open(f)
    fail('')
    show(false)
  }
  const act: Action = async (verb, body, after) => {
    if (busy) return
    setBusy(true)
    fail('')
    try {
      const result = await api(verb === 'send' ? verb : 'lab/' + verb, body)
      await refresh()
      refetch()
      after?.(result)
    } catch (e) {
      fail(err(e))
    } finally {
      setBusy(false)
    }
  }
  function focus(n: number, l: number) {
    choose(n)
    select(l)
    go('进展')
  }
  async function control(action: string) {
    if (!t) return
    const b = view?.budget
    const expected = action === 'resume' && b ? { batch: b.id, revision: b.revision } : {}
    const remaining = b ? Math.ceil(Math.max(0, active(t) ? b.deadline - Date.now() : b.remaining) / 1000) : 0
    if (
      action === 'resume' &&
      !(await confirm(
        '继续本轮研究？',
        (b
          ? '本轮还剩 ' +
            Math.floor(remaining / 60) +
            ' 分 ' +
            (remaining % 60) +
            ' 秒。' +
            (countLabel(b.members)
              ? countLabel(b.members) + '还剩 ' + Math.max(0, b.calls - b.totals.counted) + ' 次。'
              : '') +
            (b.nano
              ? 'API 剩余预算 ' + money(Math.max(0, b.nano - b.totals.charges)) + '，不占订阅回合。'
              : b.usdNano
                ? ''
                : '不使用付费 API。') +
            (b.usdNano
              ? 'Claude API 剩余预算 ' +
                money(Math.max(0, b.usdNano - b.totals.usdCharges), 'anthropic') +
                '。'
              : '') +
            (b.web ? '允许联网。' : '联网关闭。') +
            (b.experiments ? '允许实验。' : '实验关闭。')
          : '') + '将按本轮设置接续，先核对回执和订阅额度。单独暂停的成员仍会暂停。',
        '确认继续',
        'primary',
      ))
    )
      return
    if (
      action === 'finish' &&
      !(await confirm(
        '结束本轮研究？',
        '停止研究并保存原始报告。' +
          (b?.writer && !b.ended
            ? '随后将请' + (people[b.writer]?.name || '所选成员') + '用本轮可用额度撰写一份通俗报告。'
            : '') +
          '参与者之后可以利用已有空闲额度反思。',
        '结束并保存',
      ))
    )
      return
    if (
      action === 'reveal' &&
      !(await confirm('公开已有开题？', '未提交的成员将直接进入公开讨论。', '公开开题'))
    )
      return
    await act('control', { topic, action, ...expected }, () => toast('课题状态已更新'))
  }
  const props: WorkProps | undefined = view ? { view, act, busy, jump, go, open: edit } : undefined
  const blank = !lab && !data?.labs.length
  const pickLab = (n: number) => {
    focus(data?.topics.find(x => x.lab === n && x.state !== 'archived')?.id || 0, n)
  }
  function row(x: Topic) {
    return (
      <button
        key={x.id}
        className={'gh-subject ' + (x.id === topic ? 'on' : '')}
        onClick={() => focus(x.id, x.lab)}
      >
        <span>
          {x.parent ? <GitBranch size={15} /> : <span className={'gh-signal ' + x.state} />}
          <strong>{x.title}</strong>
        </span>
        <small>
          {states[x.state]}
          {x.active ? ' · ' + x.active + ' 人行动中' : ''} <time>{stamp(x.updated)}</time>
        </small>
      </button>
    )
  }
  return (
    <Layer
      title={
        <span className="gh-title">
          <Microscope size={21} />
          研究室
        </span>
      }
      cls="gh-lab"
    >
      <div className={'gh-layout' + (side ? ' showSide' : '')}>
        <aside className="gh-aside">
          <div className="gh-line">
            <select
              aria-label="选择研究室"
              value={picked || ''}
              onChange={e => pickLab(+e.target.value)}
              disabled={blank}
            >
              {blank && <option>研究室</option>}
              {data?.labs.map(l => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
            <IconBtn icon={Plus} size={18} title="新建研究室" onClick={() => edit('lab')} />
          </div>
          {lab && (
            <>
              <button className="gh-people" onClick={() => edit('invite')} title="邀请研究员">
                {lab.members.slice(0, 5).map(id => (
                  <Avatar key={id} v={people[id]?.avatar || '0'} size={26} />
                ))}
                <span>{lab.members.length} 人</span>
                <Plus size={15} />
              </button>
              <button className="btn gh-new" onClick={() => edit('topic')}>
                <Plus size={16} />
                新建课题
              </button>
              <div className="gh-subjects scroll">
                <h4>
                  研究课题 <span>{topics.filter(x => x.state !== 'archived').length}</span>
                </h4>
                {topics.filter(x => x.state !== 'archived').map(row)}
                {topics.some(x => x.state === 'archived') && (
                  <>
                    <button className="gh-arch" onClick={() => toggle(!archived)}>
                      <ChevronRight size={14} style={{ rotate: archived ? '90deg' : '' }} />
                      已归档
                    </button>
                    {(archived || state === 'archived') &&
                      topics.filter(x => x.state === 'archived').map(row)}
                  </>
                )}
              </div>
              <button className="gh-low" onClick={() => edit('invite')}>
                <UsersRound size={15} />
                管理研究员
              </button>
            </>
          )}
          <button className="gh-aside-back" onClick={() => show(false)}>
            返回课题
          </button>
        </aside>
        <div className="gh-work">
          <div className="gh-mobile">
            <button onClick={() => show(true)}>
              <PanelLeft size={17} />
              {lab?.name || '研究室与课题'}
            </button>
            {lab && (
              <button className="link" onClick={() => edit('topic')}>
                新建课题
              </button>
            )}
          </div>
          {error && (
            <div role="alert" className="gh-error">
              {error}
              <button onClick={() => fail('')}>关闭</button>
            </div>
          )}
          {!data ? (
            <div className="gh-empty">正在打开研究室…</div>
          ) : form ? (
            <div className="gh-body scroll" ref={content}>
              <div className="gh-bar">
                <strong>{title[form]}</strong>
                <button className="link" onClick={() => edit('')}>
                  返回
                </button>
              </div>
              {form === 'start' || form === 'revise' ? (
                view && (
                  <LimitsForm
                    key={form + topic}
                    editing={form === 'revise'}
                    view={view}
                    act={act}
                    busy={busy}
                    back={() => edit('')}
                    done={() => go(form === 'revise' ? '预算' : '进展')}
                  />
                )
              ) : form !== 'lab' && (!lab || (!view && ['subtopic', 'members', 'goal'].includes(form))) ? (
                <div className="gh-empty">正在加载成员…</div>
              ) : (
                <LabForm
                  key={form + '-' + (lab?.id || 0)}
                  form={form}
                  lab={lab}
                  view={view}
                  room={room}
                  act={act}
                  busy={busy}
                  onLab={(l: LabInfo) => {
                    set(old => (old ? { ...old, labs: [...old.labs.filter(x => x.id !== l.id), l] } : old))
                    focus(0, l.id)
                    edit('topic')
                  }}
                  onTopic={(next: Topic) => {
                    focus(next.id, next.lab)
                  }}
                  back={() => edit('')}
                />
              )}
            </div>
          ) : !view || !t || !props ? (
            <div className="gh-intro">
              <div className="gh-emblem">
                <Compass size={44} strokeWidth={1.45} />
              </div>
              <h2>{topic ? '正在打开课题…' : lab ? '从一个问题开始' : '创建你的第一间研究室'}</h2>
              {!topic && (
                <>
                  <p>
                    邀请现有联系人一起研究。每个课题有自己的讨论群、任务和预算。参与者可以带着研究经历回到日常聊天。
                  </p>
                  <button className="btn primary" onClick={() => edit(lab ? 'topic' : 'lab')}>
                    <Plus size={16} />
                    {lab ? '新建课题' : '创建研究室'}
                  </button>
                  <small>创建后保持未启动，确认运行设置才会调用模型。</small>
                </>
              )}
            </div>
          ) : (
            <>
              <div className="gh-head">
                <div className="gh-topic">
                  <div className="gh-line">
                    <h2 title={t.title}>{t.title}</h2>
                    <span className={'gh-tag ' + t.state}>{states[t.state]}</span>
                  </div>
                  <div className="gh-actions">
                    <button onClick={() => edit('members')}>
                      <UsersRound size={14} />
                      {view.members.length} 位研究员
                    </button>
                    <button disabled={t.state === 'archived'} onClick={() => edit('goal')}>
                      调整方向
                    </button>
                    <button disabled={t.state === 'archived'} onClick={() => edit('subtopic')}>
                      子课题 +
                    </button>
                    <button onClick={() => dialog({ kind: 'agents', room: t.room })}>
                      行动中心
                      <ArrowUpRight size={13} />
                    </button>
                  </div>
                </div>
                <div className="gh-actions">
                  <button className="btn" onClick={() => navigate(t.room)}>
                    <MessageCircle size={15} />
                    进入讨论
                  </button>
                  {canRun ? (
                    <button className="btn primary" onClick={() => edit('start')}>
                      <Play size={14} />
                      {t.state === 'draft' ? '启动研究' : '新一轮'}
                    </button>
                  ) : active(t) ? (
                    <button className="btn" disabled={busy} onClick={() => control('pause')}>
                      <Pause size={15} />
                      暂停
                    </button>
                  ) : t.state === 'archived' ? (
                    <button className="btn" onClick={() => control('reopen')} disabled={busy}>
                      <RefreshCcw size={14} />
                      重新开启
                    </button>
                  ) : (
                    <>
                      <button className="btn" disabled={busy} onClick={() => edit('revise')}>
                        <Settings2 size={14} />
                        调整设置
                      </button>
                      <button className="btn primary" disabled={busy} onClick={() => control('resume')}>
                        <Play size={14} />
                        继续研究
                      </button>
                    </>
                  )}
                  <IconBtn icon={Settings2} title="运行与预算" size={19} onClick={() => go('预算')} />
                </div>
              </div>
              <nav ref={navigation} className="gh-tabs" aria-label="课题页面">
                {tabs.map(([tab, Icon]) => (
                  <button
                    key={tab}
                    className={tab === jump.tab ? 'on' : ''}
                    aria-current={tab === jump.tab ? 'page' : undefined}
                    onClick={() => go(tab)}
                  >
                    <Icon size={15} />
                    {tab}
                  </button>
                ))}
              </nav>
              <div ref={content} className="gh-body scroll" key={topic + '-' + jump.tab}>
                {t.stage === 'blind' && (
                  <div className="gh-banner">
                    独立开题 · 已提交 {view.openings.length}/{view.members.length} 份
                    <button
                      className="link"
                      onClick={() => control('reveal')}
                      disabled={busy || state === 'archived'}
                    >
                      提前公开
                    </button>
                  </div>
                )}
                {data?.loaded !== jump.tab ? (
                  <p className="gh-muted" role="status">
                    读取中…
                  </p>
                ) : (
                  <>
                    {jump.tab === '进展' && <Overview {...props} />}
                    {jump.tab === '文献库' && <Library {...props} />}
                    {jump.tab === '观点与证据' && <Findings {...props} />}
                    {jump.tab === '任务与组会' && <Tasks {...props} />}
                    {jump.tab === '实验与成果' && <Experiments {...props} />}
                    {jump.tab === '研究环境' && (
                      <Environment key={t.id + '-' + view.space.revision} {...props} />
                    )}
                    {jump.tab === '报告' && <Reports {...props} />}
                    {jump.tab === '预算' && <Usage {...props} control={control} />}
                  </>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </Layer>
  )
}
