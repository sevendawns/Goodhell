import { useEffect, useState } from 'react'
import { ArrowUpRight, ChevronLeft, ChevronRight, History, Search, ArrowRight, GitFork } from 'lucide-react'
import { api, err, useUI } from '../lib'
import { kinds, stamp, type Finding, type Link, type WorkProps } from './types'

type Context = Pick<WorkProps, 'view' | 'go'>
type Page<T> = { items: T[]; before?: number }
type RecordItem = {
  id: number
  kind?: string
  actor?: string
  created?: number
  ref?: number
  title?: string
  body?: string
  summary?: string
  agenda?: string
  name?: string
  status?: string
  doc?: number
  page?: number
  start?: number
  updated?: number
  version?: number
  creator?: string
}
type Relation = {
  id: number
  title: string
  kind: string
  relation: string
  status: string
  actor: string
  previous?: number
}
type Revision = {
  id: number
  actor: string
  op: string
  created: number
  result: string
  review: string
  reviewer?: string
}
const labels: Record<string, string> = {
  entry: '观点',
  event: '动态',
  trial: '实验',
  meeting: '组会',
  annotation: '批注',
  report: '快照',
  file: '成果',
  task: '任务',
}

export function gotoLink(go: WorkProps['go'], x: Pick<Link, 'target' | 'kind' | 'page'>) {
  if (['doc', 'document', 'pdf', 'annotation', 'web'].includes(x.kind)) go('文献库', x.target, x.kind, x.page)
  else if (x.kind === 'entry') go('观点与证据', x.target, x.kind)
  else if (['trial', 'interpretation', 'file'].includes(x.kind)) go('实验与成果', x.target, x.kind, x.page)
  else if (['task', 'review', 'meeting', 'minutes'].includes(x.kind)) go('任务与组会', x.target, x.kind)
  else go('进展')
}
export function useRecord<T>(url: string | undefined, changed = 0) {
  const [data, put] = useState<{ url: string; value?: T; error?: string }>()
  useEffect(() => {
    if (!url) return
    let cancelled = false
    api<T>(url)
      .then(value => {
        if (!cancelled) put({ url, value })
      })
      .catch(e => {
        if (!cancelled) put({ url, error: err(e) })
      })
    return () => {
      cancelled = true
    }
  }, [url, changed])
  return url && data?.url === url ? data : { value: undefined, error: undefined }
}
export function Pages<T>({
  url,
  changed = 0,
  empty = '暂时没有记录',
  children,
}: {
  url: string
  changed?: number
  empty?: string
  children: (x: T) => React.ReactNode
}) {
  const [trail, set] = useState<number[]>([])
  const key = trail.length ? url + '&before=' + trail.at(-1) : url
  const { value, error } = useRecord<Page<T>>(key, changed)
  return (
    <div className="gh-pages">
      {error ? (
        <p role="alert">{error}</p>
      ) : !value ? (
        <span className="gh-muted">加载中…</span>
      ) : value.items.length ? (
        value.items.map(children)
      ) : (
        <span className="gh-muted">{empty}</span>
      )}
      {(!!trail.length || !!value?.before) && (
        <div className="gh-actions">
          <button disabled={!trail.length} className="link" onClick={() => set(trail.slice(0, -1))}>
            <ChevronLeft size={14} />
            较新
          </button>
          <small>第 {trail.length + 1} 页</small>
          <button disabled={!value?.before} className="link" onClick={() => set([...trail, value!.before!])}>
            更早
            <ChevronRight size={14} />
          </button>
        </div>
      )}
    </div>
  )
}
export function Archive({
  view,
  go,
  kind,
  author = '',
  category = '',
  target,
  report,
  pick,
}: {
  kind: string
  author?: string
  category?: string
  target?: number
  report?: (id: number) => void
  pick?: (item: RecordItem) => void
} & Context) {
  const { people, navigate } = useUI()
  const [open, toggle] = useState(false),
    [input, type] = useState(''),
    [query, submit] = useState('')
  const search = new URLSearchParams({ topic: String(view.topic.id), kind, query })
  if (category && category !== '全部') search.set('category', category)
  if (author && author !== '全部') search.set('author', author)
  if (target) search.set('target', String(target))
  const url = 'lab/records?' + search
  function visit(row: RecordItem) {
    if (pick) return pick(row)
    if (report) return report(row.id)
    if (kind === 'event' && row.kind === 'chat' && row.ref) return navigate(view.topic.room, row.ref)
    if (kind === 'event' && !row.ref) return
    gotoLink(
      go,
      kind === 'event' ? { kind: row.kind!, target: row.ref! } : { kind, target: row.id, page: row.version },
    )
  }
  return (
    <div className={'gh-catalog' + (open ? ' expanded' : '')}>
      <button className="link" aria-expanded={open} onClick={() => toggle(!open)}>
        <History size={15} />
        {open ? '收起' : '查找全部'}
        {labels[kind] || '记录'}
      </button>
      {open && (
        <>
          <form
            className="gh-actions"
            onSubmit={e => {
              e.preventDefault()
              submit(input.trim())
            }}
          >
            <input
              className="gh-grow"
              type="search"
              maxLength={100}
              placeholder={'搜索历次' + labels[kind] + '关键词'}
              value={input}
              onChange={e => {
                type(e.target.value)
                if (!e.target.value) submit('')
              }}
            />
            <button className="btn" type="submit">
              <Search size={14} />
              查找
            </button>
          </form>
          <Pages<RecordItem> key={url} url={url} changed={view.topic.updated} empty="没有符合条件的记录">
            {x => {
              const actor = x.actor || x.creator
              const when = x.created || x.updated || x.start
              const clickable =
                kind !== 'event' ||
                (!!x.ref &&
                  [
                    'entry',
                    'trial',
                    'task',
                    'review',
                    'file',
                    'meeting',
                    'annotation',
                    'chat',
                    'document',
                    'pdf',
                    'interpretation',
                    'minutes',
                  ].includes(x.kind || ''))
              return (
                <button className="gh-resultline" key={x.id} disabled={!clickable} onClick={() => visit(x)}>
                  <span>
                    <small>
                      {kind === 'event' ? kinds[x.kind || ''] || '记录' : labels[kind] + ' #' + x.id}
                      {actor ? ' · ' + (people[actor]?.name || '研究室') : ''}
                      {when ? ' · ' + stamp(when) : ''}
                    </small>
                    <span>{x.title || x.name || x.agenda || x.body}</span>
                  </span>
                  {clickable && <ArrowUpRight size={15} />}
                </button>
              )
            }}
          </Pages>
        </>
      )}
    </div>
  )
}
export function Versions({ view, id, updated }: Pick<Context, 'view'> & { id: number; updated: number }) {
  const [open, toggle] = useState(false)
  const { people } = useUI()
  return (
    <div>
      <button className="link" aria-expanded={open} onClick={() => toggle(!open)}>
        <History size={14} />
        {open ? '收起' : '查看'}交付与复核历史
      </button>
      {open && (
        <Pages<Revision>
          url={'lab/history?topic=' + view.topic.id + '&id=' + id}
          changed={updated}
          empty="这项任务还没有版本记录。"
        >
          {x => (
            <div className="gh-event" key={x.id}>
              <span className="gh-point" />
              <div>
                <div className="gh-line">
                  <b>{people[x.actor]?.name || '原成员'}</b>
                  <span>
                    {x.op}
                    {x.op === '请求复核' && x.reviewer ? ' · ' + (people[x.reviewer]?.name || '原成员') : ''}
                  </span>
                  <time>{stamp(x.created)}</time>
                </div>
                {['退回', '通过'].includes(x.op) ? (
                  <p>{x.review}</p>
                ) : (
                  x.result && ['提交', '更新', '重新开放'].includes(x.op) && <p>{x.result}</p>
                )}
              </div>
            </div>
          )}
        </Pages>
      )}
    </div>
  )
}
export function Backlinks({ view, go, kind, id }: Context & { kind: string; id: number }) {
  const { people } = useUI()
  const url = 'lab/related?topic=' + view.topic.id + '&kind=' + kind + '&id=' + id
  return (
    <Pages<Relation>
      key={url}
      url={url}
      changed={view.topic.updated}
      empty={kind === 'entry' ? '暂无后续回应' : '暂未被观点直接引用'}
    >
      {x => (
        <button
          className={'gh-edge ' + tone(x.relation)}
          key={x.id}
          onClick={() => go('观点与证据', x.id, 'entry')}
        >
          <small>
            {x.previous === id && kind === 'entry' && x.relation !== '修正' ? '修订 · ' : ''}
            {x.relation} · {people[x.actor]?.name} · {x.kind} #{x.id}
          </small>
          <strong>{x.title}</strong>
        </button>
      )}
    </Pages>
  )
}
const tone = (rel: string) => (/反驳|质疑/.test(rel) ? 'contested' : /支持|补充/.test(rel) ? 'supports' : '')
function linkName({ kind, target }: Link, { view: v }: Context) {
  if (kind === 'doc') return v.documents.find(x => x.id === target)?.title
  if (kind === 'web') return v.websites.find(x => x.id === target)?.title
  if (kind === 'trial') return v.trials.find(x => x.id === target)?.title
  if (kind === 'entry') return v.entries.find(x => x.id === target)?.title
  if (kind === 'file') return v.files.find(x => x.id === target)?.name
  if (kind === 'meeting') return v.meetings.find(x => x.id === target)?.agenda
  if (kind === 'task') return v.tasks.find(x => x.id === target)?.title
  if (kind === 'annotation') return v.comments.find(x => x.id === target)?.body
  return undefined
}
export function EvidenceMap({ view, go, item }: Context & { item: Finding }) {
  const { navigate } = useUI()
  const basis = item.roots.filter(x => x.verified)
  return (
    <section className="gh-card gh-stack gh-network" aria-label="观点关系图">
      <div className="gh-line">
        <GitFork size={16} />
        <h3>观点关系图</h3>
        <small>点开节点查阅原记录</small>
      </div>
      <div className="gh-graph">
        <div className="gh-stack">
          <b>引用与前身</b>
          {item.links.map((x, i) => (
            <button
              className={'gh-edge ' + tone(x.relation)}
              key={i}
              onClick={() => (x.kind === 'message' ? navigate(view.topic.room, x.target) : gotoLink(go, x))}
            >
              <small>
                {x.relation} · {kinds[x.kind]} #{x.target}
                {x.page ? (x.kind === 'file' ? ' v' : x.kind === 'web' ? ' 字符 ' : ' p.') + x.page : ''}
              </small>
              <strong>{linkName(x, { view, go }) || '查看原始记录'}</strong>
            </button>
          ))}
          {!item.links.length && <small>没有登记引用</small>}
        </div>
        <ArrowRight size={17} />
        <div className="gh-pivot">
          <small>
            #{item.id} · {item.kind} · {item.status}
          </small>
          <strong>{item.title}</strong>
        </div>
        <ArrowRight size={17} />
        <div className="gh-stack">
          <b>修订与回应</b>
          <Backlinks view={view} go={go} kind="entry" id={item.id} />
        </div>
      </div>
      <b>可回查的原页与输出 · {basis.length} 个来源</b>
      <div className="gh-actions">
        {basis.flatMap(x =>
          x.kind === 'doc' || x.kind === 'web'
            ? (x.locations || []).map(p => (
                <button
                  key={x.kind + p.id + '/' + p.page}
                  className="gh-chip"
                  onClick={() => go('文献库', p.id, x.kind, p.page)}
                >
                  {x.direct ? '' : '间接 · '}
                  {kinds[x.kind]} #{p.id}
                  {x.kind === 'doc' ? ' p.' : ' 字符 '}
                  {p.page}
                </button>
              ))
            : (x.runs || []).map(id => (
                <button key={'r' + id} className="gh-chip" onClick={() => go('实验与成果', id, 'trial')}>
                  {x.direct ? '' : '间接 · '}实验 #{id}
                </button>
              )),
        )}
      </div>
      <p className="gh-muted">
        同一篇论文或同样的代码、输入与环境合并计数。来源可查不代表结论已获支持。反驳与修订保留各自的依据。
      </p>
    </section>
  )
}
