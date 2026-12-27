import { useEffect, useRef, useState } from 'react'
import {
  ArrowUpRight,
  BookOpen,
  Camera,
  CheckCircle2,
  ChevronRight,
  FileCheck2,
  FolderOpen,
  GitBranch,
  ListChecks,
  MessageCircle,
  MessagesSquare,
  Plus,
  Send,
  TestTube2,
} from 'lucide-react'
import { Avatar, useUI } from '../lib'
import {
  active,
  kinds,
  money,
  stamp,
  taskStates,
  countLabel,
  type Activity,
  type Finding,
  type Link,
  type WorkProps,
} from './types'
import { MemberControls, Meter, TimeLeft, memberStatus, availableCalls, availableCash } from './Setup'
function nameFor(people: ReturnType<typeof useUI>['people'], id?: string) {
  return id === 'system' ? '研究室' : id ? people[id]?.name || '原成员' : '未指定'
}
function Receipt({ data: a }: { data: Activity }) {
  const parts = [
    a.python && 'Python ×' + a.python,
    a.node && 'Node ×' + a.node,
    a.terminal && '终端 ×' + a.terminal,
    a.quick && '轻量实验 ×' + a.quick,
  ].filter(Boolean)
  if (!parts.length && !a.external) parts.push('未见运行回执')
  if (a.shared) parts.push('共享 ×' + a.shared)
  if (a.external) parts.push('外部客户端仅记录 MCP')
  return (
    <small
      className="gh-receipt"
      title={`行动 #${a.run}。只计本段发言前已成功运行的程序和共享操作。未计之前回合或外部客户端自行运行的程序。执行成功不代表结论正确。`}
    >
      本段发言前 · {parts.join(' · ')}
    </small>
  )
}
const toolNames: Record<string, string> = {
  workspace_run: '运行研究程序',
  workspace_import: '导入原始资料',
  share_file: '共享文件',
  share_directory: '共享目录',
  get_shared_artifact: '校验共享原件',
  lab_board: '查阅课题',
  submit_report: '提交通俗报告',
  search_research: '查阅公开成果',
  search_context: '回忆相关经历',
  write_memory: '整理个人记忆',
  lab_read: '阅读文献',
  lab_annotation: '批注文献',
  lab_trial: '计算实验',
  lab_finding: '提交观点',
  lab_plan: '推进计划',
  lab_library: '检索文献库',
  lab_notebook: '个人研究',
  lab_opening: '独立开题',
  lab_next: '安排后续',
  web_search: '检索网页',
  search_papers: '检索论文',
  read_source: '阅读来源',
  send_message: '参与讨论',
  mention_member: '邀请讨论',
  submit_review: '提交复核',
  claim_task: '认领任务',
  share_artifact: '分享成果',
}
import { Archive, EvidenceMap, Versions, gotoLink, useRecord } from './Trace'
export function Overview({ view, act, busy, go, open }: WorkProps) {
  const { people, navigate, dialog } = useUI()
  const { topic: t, budget: b } = view
  const brief = view.briefs?.find(x => x.batch === b?.id)
  const [text, set] = useState('')
  const scroller = useRef<HTMLDivElement>(null)
  const [filter, which] = useState('全部')
  const chat = view.chat.filter(m => !m.event)
  const live = active(t)
  const closed = view.tasks.filter(x => ['done', 'verified'].includes(x.status))
  const events = view.events.filter(x => x.kind !== 'chat' && (filter === '全部' || x.actor === filter))
  useEffect(() => {
    const box = scroller.current
    if (box) box.scrollTop = box.scrollHeight
  }, [chat.at(-1)?.seq])
  function send() {
    if (text.trim() && !busy) void act('send', { room: t.room, body: text }, () => set(''))
  }
  return (
    <div className="gh-stack">
      <div className="gh-goal">
        <div className="gh-bar">
          <h3>研究目标</h3>
          {b && (
            <button className="link" onClick={() => go('预算')}>
              <TimeLeft view={view} />
              {countLabel(b.members) &&
                ' · ' + countLabel(b.members) + ' ' + b.totals.counted + '/' + b.calls}
              {b.usdNano > 0
                ? ' · Claude API ' +
                  money(b.totals.usdCharges, 'anthropic') +
                  ' / ' +
                  money(b.usdNano, 'anthropic')
                : ''}
              {b.nano > 0 ? ' · API ' + money(b.totals.charges) + ' / ' + money(b.nano) : ''}
              <ChevronRight size={14} />
            </button>
          )}
        </div>
        <p>{t.goal}</p>
        {t.reason && <div className="gh-reason">{t.reason}</div>}
        {brief && (
          <button className="link gh-desk-link" onClick={() => go('报告', brief.batch, 'brief')}>
            <FileCheck2 size={15} />
            {brief.state === 'ready'
              ? '阅读' + brief.author + '的通俗报告'
              : brief.state === 'writing'
                ? brief.author + '正在撰稿'
                : brief.state === 'queued'
                  ? '通俗报告等待撰写'
                  : brief.state === 'failed'
                    ? '撰稿未完成，查看原因和原始报告'
                    : '查看本轮原始报告'}
            <ChevronRight size={14} />
          </button>
        )}
        {t.state === 'draft' && (
          <div className="gh-reason">可先加入文献或想法。启动研究时再授权参与者和额度。</div>
        )}
        <button className="link gh-desk-link" onClick={() => go('研究环境')}>
          <FolderOpen size={14} />
          {view.space.enabled
            ? '研究目录已授权 · 查看共享原件和会话'
            : view.space.sessionOnly
              ? '原生会话已启用 · 查看接续记录'
              : live
                ? '标准科研 · 查看研究环境'
                : '配置研究目录、Python 和原生会话'}
          <ChevronRight size={14} />
        </button>
      </div>
      <div className="gh-summary">
        <button onClick={() => go('文献库')}>
          <BookOpen size={19} />
          <strong>{view.counts.documents}</strong> 份文献
        </button>
        <button onClick={() => go('观点与证据')}>
          <GitBranch size={19} />
          <strong>{view.counts.entries}</strong> 条观点
        </button>
        <button onClick={() => go('任务与组会')}>
          <ListChecks size={19} />
          <strong>
            {closed.length}/{view.tasks.length}
          </strong>{' '}
          任务交付
        </button>
        <button onClick={() => go('实验与成果')}>
          <TestTube2 size={19} />
          <strong>
            {view.counts.experiments}/{view.counts.trials}
          </strong>{' '}
          实验成功
        </button>
      </div>
      <div className="gh-columns">
        <div className="gh-stack">
          <div className="gh-bar">
            <h3>研究动态</h3>
            <select
              className="gh-short"
              aria-label="查看研究员动态"
              value={filter}
              onChange={e => which(e.target.value)}
            >
              <option>全部</option>
              {view.members.map(id => (
                <option key={id} value={id}>
                  {nameFor(people, id)}
                </option>
              ))}
            </select>
          </div>
          <Archive view={view} go={go} kind="event" author={filter} />
          <div className="gh-card gh-feed">
            {events.length === 0 && <p className="gh-muted">还没有公开研究动态。</p>}
            {events.map(x => (
              <div key={x.id} className="gh-event">
                <div className="gh-point" />
                <div>
                  <div className="gh-line">
                    <b>{nameFor(people, x.actor)}</b>
                    <span className={'gh-tag ' + (x.kind === 'blocked' ? 'paused' : '')}>
                      {kinds[x.kind] || '记录'}
                      {x.ref && !['goal', 'invitation'].includes(x.kind) ? ' #' + x.ref : ''}
                    </span>
                    <time>{stamp(x.created)}</time>
                  </div>
                  {x.kind === 'leads' ? (
                    <button className="gh-event-link" onClick={() => go('文献库')}>
                      发现新论文线索，查看候选文献
                      <ArrowUpRight size={14} />
                    </button>
                  ) : x.ref &&
                    [
                      'entry',
                      'trial',
                      'task',
                      'file',
                      'meeting',
                      'annotation',
                      'pdf',
                      'document',
                      'review',
                      'interpretation',
                      'minutes',
                    ].includes(x.kind) ? (
                    <button
                      className="gh-event-link"
                      onClick={() => gotoLink(go, { target: x.ref!, kind: x.kind })}
                    >
                      {x.kind === 'task' || x.kind === 'review'
                        ? x.body.replace(
                            / · (working|done|verified|review|open)(?= · |$)/u,
                            (_, status) => ' · ' + taskStates[status],
                          )
                        : x.body}
                      <ArrowUpRight size={14} />
                    </button>
                  ) : (
                    <p>{x.body}</p>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
        <div className="gh-stack">
          <div className="gh-bar">
            <h3>研究员</h3>
            <button className="link" onClick={() => open('members')}>
              管理成员
            </button>
          </div>
          <div className="gh-card gh-presence">
            {view.members.map(id => {
              const p = people[id],
                x = view.turns.find(v => v.actor === id && v.batch === b?.id)
              const item = b?.members.find(y => y.actor === id)
              const job = view.tasks.find(y => y.assignee === id && y.status === 'working')
              const liveStep = live && x && !x.ended
              return (
                <div key={id} className="gh-member-row">
                  <button
                    className="gh-member-detail"
                    onClick={() => dialog({ kind: 'agents', room: t.room, person: id })}
                  >
                    <Avatar size={32} v={p?.avatar || '0'} />
                    <span>
                      <strong>{p?.name}</strong>
                      <small
                        className={
                          !liveStep && (item?.queueReason || item?.held) ? 'gh-wait-reason' : undefined
                        }
                      >
                        {liveStep
                          ? (x.tool && toolNames[x.tool]) || x.focus
                          : (item && memberStatus(view, item)) ||
                            job?.title ||
                            (!item ? '未参与本轮' : b?.ended ? '本轮已结束' : x?.outcome || '等待研究事件')}
                      </small>
                      {!!item && !b?.ended && (
                        <small className="gh-member-left">
                          {item.nano > 0 && b
                            ? 'API 可用 ' +
                              money(availableCash(b, item), item.provider) +
                              ' · 已请求 ' +
                              item.totals.used +
                              ' 次'
                            : item.pooled && b
                              ? '本轮共用还可使用 ' + availableCalls(b, item)
                              : '本轮个人剩余 ' +
                                Math.max(0, item.calls - item.totals.used) +
                                ' / ' +
                                item.calls}{' '}
                          {!item.nano && item.unit}
                        </small>
                      )}
                    </span>
                    <i
                      className={
                        'gh-signal ' +
                        (liveStep
                          ? 'running'
                          : item?.reason || item?.pausedEverywhere
                            ? 'paused'
                            : item?.retry
                              ? 'waiting'
                              : '')
                      }
                    />
                  </button>
                  {item && <MemberControls compact view={view} x={item} act={act} busy={busy} />}
                </div>
              )
            })}
          </div>
          {!!view.reflections?.length && (
            <section className="gh-card gh-reflections">
              <h3>课题回顾</h3>
              <p className="gh-muted">参与者在已授权的群聊空闲时段各自回顾。个人变化仅本人和你可见。</p>
              {view.reflections.map(item => (
                <button
                  className="gh-resultline"
                  key={item.actor}
                  onClick={() => dialog({ kind: 'memory', person: item.actor, tab: 'reviews' })}
                >
                  <strong>{nameFor(people, item.actor)}</strong>
                  <small>
                    {item.finished
                      ? item.changes
                        ? item.changes + ' 项变化'
                        : '保留原状'
                      : item.status === '整理中'
                        ? '正在回顾'
                        : item.attempts >= 2
                          ? '回顾未完成'
                          : item.attempts
                            ? '待下次回顾'
                            : '等待空闲机会'}
                  </small>
                </button>
              ))}
            </section>
          )}
          {!!view.reads.length && (
            <details className="gh-card">
              <summary>
                近期阅读 · {nameFor(people, view.reads[0].actor)} 取回文献 #{view.reads[0].doc}
              </summary>
              <small>本课题资料在室内的取回记录，保留首次取回时间。</small>
              {view.reads.map(x => (
                <button
                  key={x.actor + '-' + x.doc}
                  className="gh-resultline"
                  onClick={() => go('文献库', x.doc, 'doc', x.page)}
                >
                  <span>
                    <small>
                      {nameFor(people, x.actor)} · #{x.doc} {x.page ? 'p.' + x.page : '摘要'} ·{' '}
                      {stamp(x.created)}
                    </small>
                    <span>{x.title}</span>
                  </span>
                  <ArrowUpRight size={14} />
                </button>
              ))}
            </details>
          )}
          <div className="gh-bar">
            <h3>课题讨论</h3>
            <button className="link" onClick={() => navigate(t.room)}>
              全部消息 <ArrowUpRight size={14} />
            </button>
          </div>
          <div className="gh-card gh-thread">
            <div ref={scroller} className="scroll">
              {chat.length === 0 && (
                <p className="gh-muted">这里会同步课题群的消息。可以随时提出问题或补充线索。</p>
              )}
              {chat.map(m => (
                <div className="gh-speech" key={m.seq}>
                  <Avatar size={26} v={people[m.sender]?.avatar || '0'} />
                  <div>
                    <strong>{nameFor(people, m.sender)}</strong>
                    <time>{stamp(m.created)}</time>
                    <button onClick={() => navigate(t.room, m.seq)}>
                      {m.pic && <Camera size={15} />}
                      {m.body || '图片'}
                    </button>
                    {m.activity && <Receipt data={m.activity} />}
                  </div>
                </div>
              ))}
            </div>
            <div className="gh-compose">
              <textarea
                rows={2}
                aria-label="参与课题讨论"
                placeholder={live ? '参与讨论…' : '留言，下次研究时可见…'}
                value={text}
                maxLength={4000}
                onChange={e => set(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing && !e.shiftKey) {
                    e.preventDefault()
                    send()
                  }
                }}
              />
              <button
                disabled={!text.trim() || busy || t.state === 'archived'}
                onClick={send}
                aria-label="发送讨论"
              >
                <Send size={17} />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

const categories = ['想法', '问题', '假说', '证据', '反例', '结论', '方向', '决策', '分歧', '成果']
const certs = ['事实', '推断', '假设', '价值判断', '未知']
const status = ['待验证', '部分支持', '支持', '有争议', '修正', '搁置', '否定', '已解决']
const relations = ['支持', '反驳', '检验', '启发', '引用', '修正', '质疑', '补充']
export function Findings({ view, act, busy, jump, go }: WorkProps) {
  const { people, navigate } = useUI()
  const [editing, edit] = useState(false)
  const [kind, setKind] = useState('假说'),
    [certainty, setType] = useState('假设'),
    [verdict, setStatus] = useState('待验证')
  const [title, setTitle] = useState(''),
    [body, setBody] = useState(''),
    [reason, why] = useState('')
  const [previous, prior] = useState<Finding>()
  const [links, refs] = useState<Link[]>([])
  const [target, pick] = useState(''),
    [page, setPage] = useState(''),
    [rel, relation] = useState('引用')
  const [filter, choose] = useState('全部')
  const [focus, select] = useState(jump.id || 0)
  const editor = useRef<HTMLDivElement>(null)
  const local = view.entries.find(x => x.id === focus)
  const remote = useRecord<Finding>(
    !local && focus ? 'lab/entry?topic=' + view.topic.id + '&id=' + focus : undefined,
  )
  const selected = local || remote.value
  const enabled = view.topic.state !== 'archived'
  useEffect(() => {
    select(jump.id || 0)
    choose('全部')
  }, [jump.version])
  useEffect(() => {
    if (focus) editor.current?.scrollIntoView({ block: 'start' })
  }, [focus])
  function form(x?: Finding) {
    pick('')
    setPage('')
    relation('引用')
    prior(x)
    setKind(x?.kind || '假说')
    setTitle(x?.title || '')
    setBody('')
    why('')
    setType(x?.certainty || '假设')
    setStatus(x ? '修正' : '待验证')
    refs([])
    edit(true)
    select(0)
    requestAnimationFrame(() => editor.current?.scrollIntoView({ block: 'start' }))
  }
  const add = () => {
    const [k, id] = target.split('|')
    if (!k || !id) return
    refs([
      ...links,
      { kind: k, target: +id, relation: rel, ...(page && ['doc', 'web'].includes(k) ? { page: +page } : {}) },
    ])
    pick('')
    setPage('')
  }
  const addLink = (label: string, k: string, items: { id: number; title: string }[]) => (
    <optgroup label={label}>
      {items.map(x => (
        <option key={x.id} value={k + '|' + x.id}>
          #{x.id} {x.title}
        </option>
      ))}
    </optgroup>
  )
  const rows = focus
    ? selected
      ? [selected]
      : []
    : view.entries.filter(x => filter === '全部' || x.kind === filter)
  return (
    <div className="gh-stack" ref={editor}>
      <div className="gh-bar">
        <h3>观点与证据</h3>
        <div className="gh-actions">
          {selected && (
            <button className="link" onClick={() => select(0)}>
              查看全部
            </button>
          )}
          <select
            aria-label="观点分类"
            value={filter}
            onChange={e => {
              choose(e.target.value)
              select(0)
            }}
          >
            <option>全部</option>
            {categories.map(x => (
              <option key={x}>{x}</option>
            ))}
          </select>
          <button disabled={!enabled} className="btn primary" onClick={() => form()}>
            <Plus size={16} />
            发表观点
          </button>
        </div>
      </div>
      {editing && (
        <div className="gh-card gh-form">
          <h3>{previous ? '修订观点 #' + previous.id : '发表观点'}</h3>
          <div className="gh-fields">
            <label>
              类型
              <select value={kind} onChange={e => setKind(e.target.value)}>
                {categories.map(x => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </label>
            <label>
              性质
              <select value={certainty} onChange={e => setType(e.target.value)}>
                {certs.map(x => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </label>
            <label>
              状态
              <select value={verdict} onChange={e => setStatus(e.target.value)}>
                {status.map(x => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </label>
          </div>
          <input
            aria-label="观点标题"
            placeholder="观点标题"
            value={title}
            onChange={e => setTitle(e.target.value)}
            maxLength={160}
          />
          <textarea
            rows={4}
            aria-label="观点内容"
            placeholder="论据、适用条件和不确定性"
            value={body}
            onChange={e => setBody(e.target.value)}
            maxLength={8000}
          />
          {previous && (
            <input
              placeholder="修订原因"
              value={reason}
              onChange={e => why(e.target.value)}
              maxLength={600}
            />
          )}
          <div className="gh-actions">
            <select
              className="gh-ref"
              aria-label="关联依据"
              value={target}
              onChange={e => pick(e.target.value)}
            >
              <option value="">关联依据或灵感来源</option>
              {addLink('观点', 'entry', view.entries)}
              {addLink('文献', 'doc', view.picks?.documents ?? view.documents)}
              {addLink('实验', 'trial', view.picks?.trials ?? view.trials)}
              {addLink('网页快照', 'web', view.websites)}
              {addLink('任务', 'task', view.tasks)}
              {addLink(
                '成果',
                'file',
                view.files.map(x => ({ ...x, title: x.name })),
              )}
              {addLink(
                '批注',
                'annotation',
                view.comments.map(x => ({ ...x, title: x.body.slice(0, 50) })),
              )}
              {addLink(
                '组会',
                'meeting',
                view.meetings.map(x => ({ ...x, title: x.agenda })),
              )}
            </select>
            {target.startsWith('doc|') && (
              <input
                className="gh-page"
                type="number"
                min="1"
                aria-label="引用页"
                placeholder="页码"
                value={page}
                onChange={e => setPage(e.target.value)}
              />
            )}
            {target.startsWith('web|') && (
              <input
                className="gh-page"
                type="number"
                min="1"
                aria-label="引用位置"
                placeholder="字符"
                value={page}
                onChange={e => setPage(e.target.value)}
              />
            )}
            <select aria-label="关联关系" value={rel} onChange={e => relation(e.target.value)}>
              {relations.map(x => (
                <option key={x}>{x}</option>
              ))}
            </select>
            <button className="btn" disabled={!target} onClick={add}>
              添加
            </button>
          </div>
          {!!links.length && (
            <div className="gh-actions">
              {links.map((x, i) => (
                <button key={i} className="gh-tag" onClick={() => refs(links.filter((_, j) => i !== j))}>
                  {kinds[x.kind]} #{x.target} {x.page ? (x.kind === 'web' ? '字符 ' : 'p.') + x.page : ''} ·{' '}
                  {x.relation} ×
                </button>
              ))}
            </div>
          )}
          <div className="gh-actions">
            <button className="btn" onClick={() => edit(false)}>
              取消
            </button>
            <button
              className="btn primary"
              disabled={!title.trim() || !body.trim() || !!target || busy || (!!previous && !reason.trim())}
              onClick={() =>
                act(
                  'finding',
                  {
                    topic: view.topic.id,
                    input: {
                      kind,
                      certainty,
                      title,
                      body,
                      status: verdict,
                      previous: previous?.id,
                      reason: reason || undefined,
                      links,
                    },
                  },
                  () => {
                    edit(false)
                    choose('全部')
                  },
                )
              }
            >
              保存观点
            </button>
          </div>
        </div>
      )}
      {!editing && !focus && <Archive view={view} go={go} kind="entry" category={filter} />}
      {focus > 0 && !selected && <p>{remote.error || '正在查找原记录…'}</p>}
      {selected && <EvidenceMap item={selected} go={go} view={view} />}
      {rows.map(x => {
        const next = view.entries.filter(z => z.previous === x.id)
        const replies = view.entries.filter(
          z => z.previous !== x.id && z.links.some(l => l.kind === 'entry' && l.target === x.id),
        )
        const challenged = [...next, ...replies].some(
          y =>
            y.kind === '反例' ||
            y.links.some(
              l => l.target === x.id && l.kind === 'entry' && ['质疑', '反驳'].includes(l.relation),
            ),
        )
        return (
          <article
            key={x.id}
            className={'gh-card gh-finding ' + (x.kind === '反例' || x.status === '否定' ? 'negative' : '')}
          >
            <div className="gh-actions">
              <b>#{x.id}</b>
              <span className="gh-tag">{x.kind}</span>
              <span>{x.certainty}</span>
              <span className="gh-tag">{x.status}</span>
              {challenged && <span className="gh-tag paused">受到质疑</span>}
              <span className="spacer" />
              <small>
                {nameFor(people, x.actor)} · {stamp(x.created)}
              </small>
            </div>
            <h3>{x.title}</h3>
            <p>{x.body}</p>
            {x.previous && (
              <p className="gh-muted">
                由 #{x.previous} 修订 · {x.reason}
              </p>
            )}
            <div className="gh-actions">
              {x.links.map((l, i) => (
                <button
                  className="gh-chip"
                  key={i}
                  onClick={() =>
                    l.kind === 'message' ? navigate(view.topic.room, l.target) : gotoLink(go, l)
                  }
                >
                  {l.relation} · {kinds[l.kind]} #{l.target}
                  {l.page ? (l.kind === 'file' ? ' v' : l.kind === 'web' ? ' 字符 ' : ' p.') + l.page : ''}
                </button>
              ))}
              {next.map(y => (
                <button key={y.id} className="gh-chip" onClick={() => select(y.id)}>
                  后续版本 #{y.id}
                </button>
              ))}
              {replies.map(y => (
                <button key={y.id} className="gh-chip" onClick={() => select(y.id)}>
                  回应 #{y.id}
                </button>
              ))}
            </div>
            <div className="gh-bar">
              <small>{x.roots.filter(y => y.verified).length} 个有原页或输出的来源 · 同源复算合并</small>
              <div className="gh-actions">
                {!selected && (
                  <button className="link" onClick={() => select(x.id)}>
                    <GitBranch size={14} />
                    追溯依据
                  </button>
                )}
                {enabled && (
                  <button className="link" onClick={() => form(x)}>
                    修订并保留原版
                  </button>
                )}
              </div>
            </div>
          </article>
        )
      })}
      {!rows.length && !focus && !editing && (
        <div className="gh-empty">
          <GitBranch />
          可先写下疑问、假说或与现有解释矛盾的证据。
        </div>
      )}
    </div>
  )
}

export function Tasks({ view, act, busy, jump, go }: WorkProps) {
  const { people, navigate } = useUI()
  const [mode, form] = useState('')
  const [title, set] = useState(''),
    [body, write] = useState(''),
    [actions, assign] = useState('')
  const [who, pick] = useState(''),
    [parent, link] = useState(0),
    [entry, ref] = useState(0),
    [free, toggle] = useState(false)
  const live = view.meetings.find(m => !m.closed)
  const done = view.tasks.filter(x => ['done', 'verified'].includes(x.status))
  function open(action: string, n = 0) {
    form(action)
    set('')
    write('')
    assign('')
    link(n)
    ref(0)
    pick('')
    toggle(false)
  }
  const can = view.topic.state !== 'archived'
  const targetTask = jump.kind === 'task' || jump.kind === 'review'
  const past = useRecord<import('./types').Meeting>(
    !targetTask && jump.id && !view.meetings.find(x => x.id === jump.id)
      ? 'lab/meeting?topic=' + view.topic.id + '&id=' + jump.id
      : undefined,
  )
  const meetings = past.value ? [past.value, ...view.meetings] : view.meetings
  useEffect(() => {
    if (jump.id)
      document
        .getElementById((targetTask ? 'task-' : 'meeting-') + jump.id)
        ?.scrollIntoView({ block: 'center' })
  }, [jump.version, past.value])
  return (
    <div className="gh-stack">
      <div className="gh-bar">
        <h3>
          任务 · {done.length}/{view.tasks.length} 已交付
        </h3>
        <div className="gh-actions">
          <button className="btn" disabled={!can} onClick={() => open(live ? 'minutes' : 'meet')}>
            <MessagesSquare size={15} />
            {live ? '记录组会决策' : '发起组会'}
          </button>
          <button className="btn primary" disabled={!can} onClick={() => open('task')}>
            <Plus size={16} />
            新建任务
          </button>
        </div>
      </div>
      <Meter v={done.length} max={view.tasks.length} />
      {mode && (
        <div className="gh-card gh-form">
          <input
            aria-label="任务或组会标题"
            value={title}
            onChange={e => set(e.target.value)}
            placeholder={
              mode === 'task' ? '什么工作值得推进？' : mode === 'minutes' ? '本次决策的标题' : '组会议题'
            }
            maxLength={240}
          />
          {mode === 'task' ? (
            <>
              <div className="gh-fields">
                <label>
                  邀请研究员
                  <select value={who} onChange={e => pick(e.target.value)}>
                    <option value="">开放认领</option>
                    {view.members.map(id => (
                      <option key={id} value={id}>
                        {nameFor(people, id)}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  上级任务
                  <select value={parent} onChange={e => link(+e.target.value)}>
                    <option value={0}>无</option>
                    {view.tasks.map(x => (
                      <option key={x.id} value={x.id}>
                        #{x.id} {x.title}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  源自观点
                  <select value={entry} onChange={e => ref(+e.target.value)}>
                    <option value={0}>无</option>
                    {(view.picks?.entries ?? view.entries).map(x => (
                      <option key={x.id} value={x.id}>
                        #{x.id} {x.title}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="gh-check">
                <input type="checkbox" checked={free} onChange={e => toggle(e.target.checked)} />
                标记为自由探索方向
              </label>
              <small>邀请只提醒对方。研究员可自行认领、转交或提出质疑。</small>
            </>
          ) : (
            <>
              <textarea
                aria-label="组会内容"
                rows={4}
                maxLength={3000}
                value={body}
                placeholder={
                  mode === 'meet' ? '希望讨论的问题' : '进展、不同意见、已做的决定和仍需核实的问题'
                }
                onChange={e => write(e.target.value)}
              />
              {mode === 'minutes' && (
                <textarea
                  aria-label="下一步任务"
                  rows={3}
                  value={actions}
                  onChange={e => assign(e.target.value)}
                  placeholder="下一步任务，每行一项，最多 6 项"
                />
              )}
            </>
          )}
          <div className="gh-actions">
            <button className="btn" onClick={() => open('')}>
              取消
            </button>
            <button
              className="btn primary"
              disabled={!title.trim() || (mode === 'minutes' && !body.trim()) || busy}
              onClick={() =>
                act(
                  'plan',
                  {
                    topic: view.topic.id,
                    input: {
                      action: mode,
                      title,
                      body: body || undefined,
                      member: who || undefined,
                      parent: parent || undefined,
                      entry: entry || undefined,
                      explore: free,
                      meeting: mode === 'minutes' ? live?.id : undefined,
                      tasks: actions
                        ? actions
                            .split('\n')
                            .map(x => x.trim())
                            .filter(Boolean)
                        : undefined,
                    },
                  },
                  () => open(''),
                )
              }
            >
              {mode === 'task' ? '提交任务' : mode === 'minutes' ? '保存纪要与任务' : '召集组会'}
            </button>
          </div>
        </div>
      )}
      {live && (
        <div className="gh-banner">
          <MessageCircle size={16} />
          组会 #{live.id} · {live.agenda}
          <button className="link" onClick={() => navigate(view.topic.room)}>
            参与讨论
          </button>
        </div>
      )}
      {!!view.tasks.length && <Archive view={view} go={go} kind="task" />}
      {view.tasks.map(x => (
        <div
          id={'task-' + x.id}
          key={x.id}
          className={'gh-card gh-stack' + (targetTask && jump.id === x.id ? ' focused' : '')}
        >
          <div className="gh-bar">
            <h3>
              #{x.id} {x.title}
            </h3>
            <span className="gh-tag">{taskStates[x.status]}</span>
          </div>
          <div className="gh-actions gh-muted">
            {nameFor(people, x.creator)} 提出
            {x.assignee
              ? ' · ' + nameFor(people, x.assignee) + ' 认领'
              : x.invite
                ? ' · 已邀请 ' + nameFor(people, x.invite)
                : ' · 开放认领'}
            {!!x.explore && <span className="gh-tag">自由探索</span>}
            {x.parent && (
              <button className="gh-chip" onClick={() => go('任务与组会', x.parent, 'task')}>
                上级任务 #{x.parent}
              </button>
            )}
            {x.entry && (
              <button className="gh-chip" onClick={() => go('观点与证据', x.entry, 'entry')}>
                观点 #{x.entry}
              </button>
            )}
            {x.meeting && (
              <button className="gh-chip" onClick={() => go('任务与组会', x.meeting, 'meeting')}>
                组会 #{x.meeting}
              </button>
            )}
            <span className="spacer" />
            {can && (
              <button
                className="link"
                onClick={() => {
                  open('task', x.id)
                  document.querySelector('.gh-body')?.scrollTo(0, 0)
                }}
              >
                拆分任务
              </button>
            )}
          </div>
          {x.result && <p>{x.result}</p>}
          {x.reviewer && (
            <p className="gh-muted">
              <FileCheck2 size={15} /> {nameFor(people, x.reviewer)} 复核 · {x.review || '等待意见'}
            </p>
          )}
          <Versions view={view} id={x.id} updated={x.updated} />
        </div>
      ))}
      {!view.tasks.length && (
        <div className="gh-empty">
          <ListChecks />
          研究员可以自由创建任务，反例和新方向也会生成待查任务。
        </div>
      )}
      <h3>组会记录</h3>
      {!!view.meetings.length && <Archive view={view} go={go} kind="meeting" />}
      {past.error && <p>{past.error}</p>}
      {meetings.map(x => (
        <div
          key={x.id}
          id={'meeting-' + x.id}
          className={'gh-card gh-stack' + (!targetTask && jump.id === x.id ? ' focused' : '')}
        >
          <div className="gh-line">
            <MessagesSquare size={17} />
            <strong>
              #{x.id} {nameFor(people, x.actor)} 发起
            </strong>
            <time>{stamp(x.start)}</time>
          </div>
          <p>{x.agenda}</p>
          {x.closed ? (
            <>
              <small>
                <CheckCircle2 size={14} /> {nameFor(people, x.recorder)} 记录于 {stamp(x.closed)}
              </small>
              <p>{x.minutes}</p>
            </>
          ) : (
            <span>讨论中</span>
          )}
        </div>
      ))}
      {!view.meetings.length && (
        <p className="gh-muted">还没有组会。可在运行设置里选择间隔，也可由成员临时发起。</p>
      )}
    </div>
  )
}
