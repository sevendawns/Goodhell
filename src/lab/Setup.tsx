import { useEffect, useState } from 'react'
import { ArrowUpRight, Check, Clock3, Users, Wallet } from 'lucide-react'
import { Avatar, modelLabel, useUI, type Room } from '../lib'
import {
  active,
  countLabel,
  money,
  stamp,
  states,
  type Action,
  type Costs,
  type Form,
  type LabInfo,
  type Snapshot,
  type Topic,
} from './types'

function CheckList({ ids, value, set }: { ids: string[]; value: string[]; set: (ids: string[]) => void }) {
  const { people } = useUI()
  return (
    <div className="gh-pick">
      {ids.map(id => {
        const p = people[id]
        if (!p) return null
        const selected = value.includes(id)
        return (
          <button
            type="button"
            key={id}
            aria-pressed={selected}
            className={selected ? 'on' : ''}
            onClick={() => set(selected ? value.filter(x => x !== id) : [...value, id])}
          >
            <Avatar v={p.avatar} size={34} />
            <span>
              <strong>{p.name}</strong>
              <small>
                {modelLabel(p)} · {p.control?.mode === 'native' ? '原生' : '轻量'}
              </small>
            </span>
            <i>{selected && <Check size={14} />}</i>
          </button>
        )
      })}
    </div>
  )
}
export function LabForm({
  form,
  lab,
  view,
  room,
  act,
  busy,
  onLab,
  onTopic,
  back,
}: {
  form: Form
  lab?: LabInfo
  view?: Snapshot
  room?: Room
  act: Action
  busy: boolean
  onLab: (x: LabInfo) => void
  onTopic: (x: Topic) => void
  back: () => void
}) {
  const { data, dialog, toast, confirm } = useUI()
  const [removing, remove] = useState(false)
  const [leaving, withdraw] = useState<string[]>([])
  const create = form === 'lab',
    invite = form === 'invite',
    members = form === 'members',
    goalOnly = form === 'goal'
  const roster = data.people.filter(x => x.id !== 'me').map(x => x.id)
  const ids = create ? roster : invite ? roster.filter(id => !lab?.members.includes(id)) : lab?.members || []
  const [chosen, set] = useState(
    create ? room?.members || [] : invite ? [] : members || form === 'subtopic' ? view?.members || [] : ids,
  )
  const [name, change] = useState('')
  const [goal, write] = useState(goalOnly ? view?.topic.goal || '' : '')
  const [blind, toggle] = useState(false)
  const locked = !!(members && view && (active(view.topic) || view.topic.state === 'archived'))
  const submit = () => {
    if (create) return act<LabInfo>('create', { name, members: chosen }, onLab)
    if (invite)
      return act('invite', { lab: lab?.id, members: chosen }, () => {
        toast('已加入研究室。可在课题成员里单独邀请。')
        back()
      })
    if (members) return act('members', { topic: view?.topic.id, members: chosen }, back)
    if (goalOnly) return act('goal', { topic: view?.topic.id, goal }, back)
    return act<Topic>(
      'topic',
      {
        lab: lab?.id,
        title: name,
        goal,
        members: chosen,
        blind,
        parent: form === 'subtopic' ? view?.topic.id : undefined,
      },
      onTopic,
    )
  }
  return (
    <div className="gh-form">
      {invite && (
        <>
          <h3>已加入 {lab?.name}</h3>
          <div className="gh-line gh-wrap">
            {lab?.members.map(id => {
              const p = data.people.find(x => x.id === id)
              return (
                <button
                  className="gh-person"
                  key={id}
                  onClick={() => dialog({ kind: 'person', person: id, tab: 'model' })}
                >
                  <Avatar size={22} v={p?.avatar || '0'} />
                  {p?.name}
                </button>
              )
            })}
          </div>
          {lab && lab.members.length > 1 && (
            <button className="link" onClick={() => remove(!removing)}>
              {removing ? '取消移出' : '移出研究员'}
            </button>
          )}
          {removing && lab && (
            <>
              <div className="gh-alert">
                移出后将同时退出本室所有课题，保留原有署名和研究记录。请先暂停所涉课题，并确保每个课题至少剩下一名成员。
              </div>
              <CheckList ids={lab.members} value={leaving} set={withdraw} />
              <button
                className="btn"
                disabled={busy || !leaving.length || leaving.length === lab.members.length}
                onClick={async () => {
                  if (
                    await confirm(
                      '移出研究室？',
                      '将移出 ' +
                        leaving.map(id => data.people.find(x => x.id === id)?.name).join('、') +
                        '。暂停中的任务可能重新开放。不会删除联系人。',
                      '确认移出',
                    )
                  )
                    await act('remove-members', { lab: lab.id, members: leaving }, () => {
                      toast('已撤销本室成员权限')
                      back()
                    })
                }}
              >
                移出所选研究员
              </button>
            </>
          )}
        </>
      )}
      {!members && !invite && !goalOnly && (
        <label>
          {create ? '研究室名称' : '课题名称'}
          <input
            autoFocus
            value={name}
            maxLength={create ? 52 : 80}
            placeholder={create ? '例如，智能体记忆研究室' : '例如，对话压缩与记忆保真'}
            onChange={e => change(e.target.value)}
          />
        </label>
      )}
      {!create && !members && !invite && (
        <label>
          研究目标
          <textarea
            rows={5}
            maxLength={3200}
            placeholder="希望解释什么现象？目前有哪些互相矛盾的依据？怎样判断结果成立？"
            value={goal}
            onChange={e => write(e.target.value)}
          />
        </label>
      )}
      {!goalOnly && (
        <>
          <div className="gh-bar">
            <h3>
              {create || invite ? '邀请研究员' : '课题成员'} · {chosen.length}
            </h3>
            {create || invite ? (
              <button className="link" onClick={() => dialog({ kind: 'person' })}>
                创建联系人
              </button>
            ) : (
              <small>从本研究室选择</small>
            )}
          </div>
          {!!ids.length ? (
            <CheckList ids={ids} value={chosen} set={set} />
          ) : (
            <p>{invite ? '现有联系人均已加入。' : '请先创建联系人。'}</p>
          )}
          <p className="gh-muted">
            {create || invite
              ? '加入后可访问这间研究室的公共文献库。每个课题单独邀请、授权。'
              : '新成员可以访问已有课题材料，仅可查看加入后的讨论原文。付费和订阅额度不会随邀请自动增加。'}
          </p>
        </>
      )}
      {form === 'subtopic' && (
        <div className="gh-banner">上级课题 · {view?.topic.title}。新课题需单独授权。</div>
      )}
      {['topic', 'subtopic'].includes(form) && (
        <label className="gh-check">
          <input type="checkbox" checked={blind} onChange={e => toggle(e.target.checked)} />
          独立开题，收齐后再公开各自的初步判断
        </label>
      )}
      {goalOnly && (
        <p className="gh-muted">保留原目标和过往成果。运行中的课题会把调整后的方向作为新事件送给成员。</p>
      )}
      {locked && <div className="gh-alert">请先暂停或重新打开课题，再调整成员。</div>}
      <div className="gh-actions">
        <button className="btn" onClick={back}>
          取消
        </button>
        <button
          className="btn primary"
          disabled={
            busy ||
            locked ||
            (!goalOnly && !chosen.length) ||
            (!members && !invite && !goalOnly && !name.trim()) ||
            (!create && !members && !invite && !goal.trim())
          }
          onClick={submit}
        >
          {create ? '创建并设置课题' : invite ? '加入研究室' : members || goalOnly ? '保存' : '创建课题'}
        </button>
      </div>
    </div>
  )
}

export function TimeLeft({ view }: { view: Snapshot }) {
  const [now, setNow] = useState(Date.now)
  const ticking = active(view.topic)
  useEffect(() => {
    if (!ticking) return
    setNow(Date.now())
    const n = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(n)
  }, [ticking])
  const b = view.budget
  if (!b) return <>未授权</>
  if (b.ended) return <>已结束</>
  const seconds = Math.max(0, Math.ceil((ticking ? b.deadline - now : b.remaining) / 1000))
  return (
    <>
      余 {Math.floor(seconds / 60)} 分 {String(seconds % 60).padStart(2, '0')} 秒
    </>
  )
}
export function Meter({ v, max }: { v: number; max: number }) {
  return (
    <div className="gh-meter">
      <div style={{ width: Math.max(0, Math.min(100, (v / (max || 1)) * 100)) + '%' }} />
    </div>
  )
}
type Researcher = Costs['members'][number]
export function availableCalls(b: Costs, x: Researcher) {
  const shared = b.modelCaps.find(m => m.provider === x.provider && m.model === x.model)
  return Math.max(
    0,
    Math.min(
      x.calls - x.totals.used,
      b.calls - b.totals.counted,
      shared ? shared.calls - shared.used : Infinity,
    ),
  )
}
function poolLeft(b: Costs, x: Researcher) {
  return x.provider === 'anthropic' ? b.usdNano - b.totals.usdCharges : b.nano - b.totals.charges
}
function cashStop(b: Costs, x: Researcher) {
  if (!x.nano) return ''
  if (poolLeft(b, x) <= 0) return '本轮费用已到上限'
  if (x.totals.charges >= x.nano) return '个人费用已到上限'
  const shared = b.modelCaps.find(m => m.provider === x.provider && m.model === x.model)
  return shared && shared.charged >= shared.nano ? '同型号费用已到上限' : ''
}
export function availableCash(b: Costs, x: Researcher) {
  const cap = b.modelCaps.find(m => m.provider === x.provider && m.model === x.model)
  return Math.max(
    0,
    Math.min(poolLeft(b, x), x.nano - x.totals.charges, cap ? cap.nano - cap.charged : Infinity),
  )
}
const limits: Record<string, string> = {
  time: '上一段时间用完',
  steps: '上一段步数用完',
  requests: '上一段请求用完',
  output: '输出被截断',
  transport: '连接中断',
  context: '已保存进度，精简上下文后接续',
  quota: '订阅用量读取失败',
  manual: '已安排接续',
  interrupt: '从中断处接续',
}
export function memberStatus(view: Snapshot, x: Researcher) {
  const b = view.budget
  if (!b || b.ended) return ''
  if (x.pausedEverywhere) return '行动中心已暂停此成员'
  if (x.held || x.removed) return x.reason
  if (!x.nano) {
    if (b.totals.counted >= b.calls) return '本轮次数已用完'
    if (x.totals.used >= x.calls) return '个人次数已用完'
    if (!availableCalls(b, x)) return '同型号次数已用完'
  }
  const cash = cashStop(b, x)
  if (cash) return cash
  if (x.reason) {
    if (x.boundary)
      return (limits[x.boundary] || x.reason) + ' · ' + (active(view.topic) ? '可单独重试' : '继续课题时重试')
    return x.reason
  }
  if (x.retry?.due) {
    if (!active(view.topic)) return '已安排，随课题继续'
    const action = x.retry.kind === 'quota' ? '重查额度' : '接续'
    const label = limits[x.retry.kind] || '等待接续'
    if (x.queueReason) return label + ' · ' + x.queueReason
    if (x.retry.due > Date.now())
      return label + ' · ' + new Date(x.retry.due).toLocaleTimeString('zh-CN', { hour12: false }) + action
    return label + ' · 等待下一轮调度'
  }
  if (x.resting) return '自主休息或等待反馈 · 可被邀请唤醒'
  return active(view.topic) ? '' : '随课题继续'
}
export function MemberControls({
  view,
  x,
  act,
  busy,
  compact = false,
}: {
  view: Snapshot
  x: Researcher
  act: Action
  busy: boolean
  compact?: boolean
}) {
  const { confirm, people, toast } = useUI()
  const b = view.budget,
    t = view.topic
  if (
    !b ||
    b.ended ||
    x.removed ||
    !view.members.includes(x.actor) ||
    !['running', 'paused', 'waiting', 'interrupted'].includes(t.state)
  )
    return null
  const running = active(t)
  const inFlight = view.turns.some(v => v.actor === x.actor && v.batch === b.id && !v.ended)
  const exhausted = x.nano > 0 ? !!cashStop(b, x) : !availableCalls(b, x)
  const name = people[x.actor]?.name || '该成员'
  const retry =
    !exhausted &&
    (!x.queueReason || x.needsWake) &&
    !x.pausedEverywhere &&
    !inFlight &&
    !!(x.reason || x.resting || (running && (x.retry?.due || x.seen)) || t.state === 'waiting')
  const label = running
    ? x.held
      ? '恢复'
      : x.reason
        ? '重试'
        : x.retry?.due
          ? '立即重试'
          : '唤醒'
    : '安排接续'
  const trigger = async (action: 'retry' | 'pause') => {
    if (
      action === 'retry' &&
      running &&
      !(await confirm(
        '让' + name + '接续研究？',
        '仅唤醒这位成员，先核对权限和回执。' +
          (x.nano > 0
            ? 'API 还可用 ' + money(availableCash(b, x), x.provider) + '，不占订阅回合。'
            : '当前最多还能使用 ' +
              availableCalls(b, x) +
              ' ' +
              x.unit +
              '。' +
              (x.quota ? '仍检查官方订阅额度。' : '')),
        '确认接续',
        'primary',
      ))
    )
      return
    if (
      action === 'pause' &&
      inFlight &&
      !(await confirm(
        '暂停' + name + '？',
        '已完成的操作会保留。正在传输的请求可能已计费。其他成员可继续工作。',
        '仅暂停这位',
      ))
    )
      return
    await act('member', { topic: t.id, batch: b.id, actor: x.actor, action }, () =>
      toast(
        action === 'pause'
          ? name + ' 已暂停'
          : running
            ? '已安排检查并接续'
            : '已就绪，点击「继续研究」后开始',
      ),
    )
  }
  if (exhausted && !inFlight) return null
  return (
    <div className={'gh-person-controls' + (compact ? ' compact' : '')}>
      {retry && (
        <button
          type="button"
          className="link"
          aria-label={label + ' · ' + name}
          disabled={busy}
          onClick={() => void trigger('retry')}
        >
          {label}
        </button>
      )}
      {!x.held && (!compact || !retry) && (
        <button
          type="button"
          className="link gh-hold"
          aria-label={'暂停 · ' + name}
          disabled={busy}
          onClick={() => void trigger('pause')}
        >
          暂停
        </button>
      )}
    </div>
  )
}
export function Usage({
  view,
  act,
  control,
  busy,
  open,
}: {
  view: Snapshot
  act: Action
  control: (action: string) => void
  busy: boolean
  open: (f: Form) => void
}) {
  const { people, dialog } = useUI()
  const { topic: t, budget: b } = view
  const moneyLeft = (cny: number, usd: number) =>
    [b?.nano ? money(Math.max(0, cny)) : '', b?.usdNano ? money(Math.max(0, usd), 'anthropic') : '']
      .filter(Boolean)
      .join(' · ')
  return (
    <div className="gh-stack">
      <div className="gh-bar">
        <h3>
          {b ? '运行记录 #' + b.id : '运行与预算'} · {states[t.state]}
        </h3>
        <div className="gh-actions">
          {t.state === 'waiting' && (
            <button className="btn" disabled={busy} onClick={() => control('resume')}>
              唤醒研究员
            </button>
          )}
          {t.state !== 'archived' && !active(t) && (
            <button className="btn" disabled={busy} onClick={() => control('archive')}>
              归档
            </button>
          )}
          {['draft', 'exhausted', 'finished'].includes(t.state) && (
            <button className="btn primary" onClick={() => open('start')}>
              设置新一轮
            </button>
          )}
          {['paused', 'interrupted'].includes(t.state) && (
            <button className="btn" disabled={busy} onClick={() => open('revise')}>
              修改本轮预算
            </button>
          )}
          {(active(t) || ['paused', 'interrupted'].includes(t.state)) && (
            <button className="btn" disabled={busy} onClick={() => control('finish')}>
              结束并保存
            </button>
          )}
        </div>
      </div>
      {t.reason && <div className="gh-banner">{t.reason}</div>}
      {b ? (
        <>
          <div className="gh-metrics">
            <div>
              <Clock3 size={18} />
              <strong>
                <TimeLeft view={view} />
              </strong>
              <small>本轮 {b.minutes} 分钟</small>
            </div>
            <div>
              <Users size={18} />
              <strong>
                {countLabel(b.members)
                  ? countLabel(b.members) + ' ' + b.totals.counted + ' / ' + b.calls
                  : 'API 已请求 ' + b.totals.apiRequests + ' 次'}
              </strong>
              <small>
                {b.globalParallel && b.globalParallel < b.parallel
                  ? '课题上限 ' + b.parallel + ' 人 · 全局最多 ' + b.globalParallel + ' 人'
                  : '并行上限 ' + b.parallel + ' 人'}
              </small>
            </div>
            <div>
              <Wallet size={18} />
              <strong>
                {[
                  b.nano ? money(b.totals.charges) + ' / ' + money(b.nano) : '',
                  b.usdNano
                    ? money(b.totals.usdCharges, 'anthropic') + ' / ' + money(b.usdNano, 'anthropic')
                    : '',
                ]
                  .filter(Boolean)
                  .join(' · ') || '无现金预算'}
              </strong>
              <small>
                {b.nano > 0 || b.usdNano > 0
                  ? 'API 已请求 ' + b.totals.apiRequests + ' 次 · ' + b.totals.pending + ' 笔待结算'
                  : '未授权付费 API'}
              </small>
            </div>
          </div>
          <div className="gh-card gh-stack">
            <h3>主线与自由探索</h3>
            {b.flexible ? (
              <div className="gh-line">
                共用余额 {countLabel(b.members) && Math.max(0, b.calls - b.totals.counted) + ' 次 '}{' '}
                {moneyLeft(b.nano - b.totals.charges, b.usdNano - b.totals.usdCharges)}
                <span className="spacer" />
                探索已用 {countLabel(b.members) && b.totals.freeCounted + ' 次 '}
                {moneyLeft(b.totals.freeNano, b.totals.usdFree)}
              </div>
            ) : (
              <div className="gh-line">
                主线剩余 {countLabel(b.members) && b.main.calls + ' 次 '}
                {moneyLeft(b.main.nano, b.main.usdNano || 0)}
                <span className="spacer" />
                探索剩余 {countLabel(b.members) && b.exploration.calls + ' 次 '}
                {moneyLeft(b.exploration.nano, b.exploration.usdNano || 0)}
              </div>
            )}
            {countLabel(b.members) && <Meter v={b.totals.counted} max={b.calls} />}
            {b.writer && !b.ended && (
              <p>
                通俗报告由 {people[b.writer]?.name || '所选成员'} 撰写。
                {b.reportReserved ? '本轮额度中已预留一次。' : '仅使用结束时的可用额度。'}可暂停后更换撰稿人。
              </p>
            )}
            {(b.nano > 0 || b.usdNano > 0) && (
              <p>API 只按费用控制，不占用订阅回合。各笔预留随完整回执结算。</p>
            )}
            <p>
              {b.flexible
                ? '探索参考比例 ' + b.explore + '%，两类研究可以共用余额。'
                : '预留 ' + b.explore + '% 给自由探索，成员额度在两个分区共用。'}
              已连续 {b.stale}/{b.patience} 次没有新增依据或成功复核。
            </p>
            <p className="gh-muted">
              单段 {b.stepLimit} 步 · {b.seconds} 秒 · {b.cadence ? b.cadence + ' 分钟组会' : '无定期组会'} ·{' '}
              {b.web ? '可联网' : '离线资料'} · {b.experiments ? '允许实验' : '实验关闭'}
            </p>
            {!b.ended && (
              <p className="gh-muted">
                单段到限会在本轮内接续。订阅成功读数共用 10 分钟。读不到时，间隔 15、45、120
                秒重查。未确认前不调用模型。手动暂停的成员不会随课题自动恢复。
              </p>
            )}
            {b.watch && (
              <p className="gh-muted">
                Crossref 查新 {b.watch.used} / {b.watch.checks} 次 ·{' '}
                {b.watch.cancelled ? '已取消' : '详情见文献库'}
              </p>
            )}
          </div>
          {!!view.adjustments?.length && (
            <div className="gh-card gh-stack">
              <h3>本轮设置变更</h3>
              {view.adjustments.map(x => (
                <p key={x.id}>
                  <small>{stamp(x.created)}</small>　{x.summary}
                </p>
              ))}
            </div>
          )}
          {b.modelCaps.length > 0 && (
            <>
              <h3>同型号合计</h3>
              {b.modelCaps.map(g => (
                <div className="gh-card" key={JSON.stringify([g.provider, g.model])}>
                  <strong>{g.model || g.provider}</strong> ·{' '}
                  {g.nano > 0 ? '已请求 ' + g.used : g.used + '/' + g.calls} 次
                  {g.nano > 0 && (
                    <>
                      {' '}
                      · 含预留 {money(g.charged, g.provider)} / {money(g.nano, g.provider)}
                    </>
                  )}
                  {g.nano > 0 ? <Meter v={g.charged} max={g.nano} /> : <Meter v={g.used} max={g.calls} />}
                </div>
              ))}
            </>
          )}
          <div className="gh-bar">
            <h3>个人额度</h3>
            <button className="link" onClick={() => dialog({ kind: 'usage' })}>
              查看账号用量
              <ArrowUpRight size={14} />
            </button>
          </div>
          {b.members.map(x => (
            <div className="gh-card" key={x.actor}>
              <div className="gh-line">
                <Avatar v={people[x.actor]?.avatar || '0'} size={30} />
                <strong>{people[x.actor]?.name}</strong>
                <span className="gh-muted">{x.model || x.provider}</span>
                <span className="spacer" />
                {x.nano > 0
                  ? '已请求 ' + x.totals.used + ' 次'
                  : (x.pooled ? '共用 · 已用 ' + x.totals.used : x.totals.used + '/' + x.calls) +
                    ' ' +
                    x.unit}
              </div>
              {x.nano > 0 ? (
                <Meter v={x.totals.charges} max={x.nano} />
              ) : (
                <Meter v={x.totals.used} max={x.calls} />
              )}
              {x.quota && (
                <p className="gh-muted">
                  订阅保留线 {x.quota.floor}% ·{' '}
                  {x.quota.updated
                    ? x.quota.windows
                        .map(
                          w =>
                            (w.minutes === 10080
                              ? '周'
                              : w.minutes === 300
                                ? '5 小时'
                                : w.minutes
                                  ? w.minutes + ' 分钟'
                                  : '账号') +
                            '剩余 ' +
                            w.remaining +
                            '%',
                        )
                        .join(' · ') +
                      '（' +
                      stamp(x.quota.updated) +
                      ' 读取，账号共用）'
                    : '尚无官方回执'}
                </p>
              )}
              <p className="gh-muted">
                {x.totals.tokens.toLocaleString()} tokens · {x.totals.missing} 次缺用量回执
                {x.nano > 0 && (
                  <>
                    {' '}
                    · 已核算 {money(x.totals.confirmed, x.provider)} · 含预留{' '}
                    {money(x.totals.charges, x.provider)} / {money(x.nano, x.provider)}
                  </>
                )}
              </p>
              {!b.ended && (
                <div className="gh-bar gh-grant-status">
                  <span>
                    {view.turns.some(v => v.actor === x.actor && v.batch === b.id && !v.ended)
                      ? '行动中'
                      : memberStatus(view, x) || '已就绪'}{' '}
                    · 可用{' '}
                    {x.nano > 0
                      ? money(availableCash(b, x), x.provider)
                      : availableCalls(b, x) + ' ' + x.unit}
                  </span>
                  <MemberControls view={view} x={x} act={act} busy={busy} />
                </div>
              )}
              {x.reason && !x.held && !x.removed && x.boundary && (
                <p className="gh-muted">上次回执 · {x.reason}</p>
              )}
            </div>
          ))}
          <p className="gh-muted">
            {b.ended
              ? '本轮结束于 ' + stamp(b.ended)
              : active(t)
                ? '本轮计划截止 ' + stamp(b.deadline)
                : '本轮已暂停，恢复时顺延截止时间'}
            。缺用量回执按预留计，核算金额以供应商账单为准。
          </p>
        </>
      ) : (
        <p className="gh-muted">还没有授权过研究。先确定模型、预算与权限，再启动。</p>
      )}
    </div>
  )
}
