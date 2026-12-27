import { useEffect, useRef, useState } from 'react'
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FileText,
  Plus,
  Search,
  Star,
  Upload,
  X,
} from 'lucide-react'
import { api, err, useUI } from '../lib'
import { download, stamp, type Annotation, type Book, type Paper, type WorkProps } from './types'
import { Archive, Backlinks, Pages } from './Trace'
import { SourceShelf } from '../SourceShelf'

type Hit = { doc: number; page: number; part: number; title: string; excerpt: string; similarity?: number }
type Results<T> = { items: T[]; more: boolean; via: string; indexed?: number; total?: number }
type Page = {
  passage?: string
  label?: string
  imageOnly?: boolean
  parts: number
  part: number
  jpeg?: string
  notice: string
}
type Selection = { doc: number; page?: number; part?: number; annotation?: Annotation }

function Bibliography({ book, view, act, busy }: { book: Book } & Pick<WorkProps, 'view' | 'act' | 'busy'>) {
  const [edit, toggle] = useState(false)
  const [draft, write] = useState({ authors: '', source: '', published: '', abstract: '', tags: book.tags })
  const field = (key: keyof typeof draft, label: string, maxLength: number) => (
    <label>
      {label}
      <input
        maxLength={maxLength}
        value={draft[key]}
        onChange={e => write({ ...draft, [key]: e.target.value })}
      />
    </label>
  )
  return edit ? (
    <div className="gh-form">
      <span className="gh-muted">元数据在本室共享。可以补齐空缺和更新标签，已提供的摘要和原页始终保留。</span>
      {!book.authors && field('authors', '作者', 500)}
      {!book.source && field('source', '来源', 180)}
      {!book.published && field('published', '发表日期', 40)}
      {!book.hasAbstract && (
        <label>
          文献摘要
          <textarea
            rows={4}
            maxLength={5000}
            value={draft.abstract}
            onChange={e => write({ ...draft, abstract: e.target.value })}
          />
        </label>
      )}
      {field('tags', '方向与标签', 200)}
      <div className="gh-actions">
        <button className="btn" onClick={() => toggle(false)}>
          取消
        </button>
        <button
          className="btn primary"
          disabled={busy}
          onClick={() =>
            act('metadata', { topic: view.topic.id, input: { doc: book.id, ...draft } }, () => toggle(false))
          }
        >
          保存题录
        </button>
      </div>
    </div>
  ) : (
    <button
      className="link"
      onClick={() => {
        write({ ...draft, tags: book.tags })
        toggle(true)
      }}
    >
      补充题录与标签
    </button>
  )
}

const loadFile = (f: File) =>
  new Promise<string>((resolve, reject) => {
    if (f.size > 18 * 1024 * 1024) return reject(Error('PDF 上限为 18 MB。'))
    const reader = new FileReader()
    reader.onerror = () => reject(Error('无法读取该文件。'))
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.readAsDataURL(f)
  })

function Import({
  view,
  act,
  busy,
  done,
  existing,
}: { done: (doc?: number) => void; existing?: Paper } & Pick<WorkProps, 'view' | 'act' | 'busy'>) {
  const { toast } = useUI()
  const [input, set] = useState({
    title: '',
    authors: '',
    published: '',
    source: '',
    url: '',
    doi: '',
    abstract: '',
    tags: '',
  })
  const [file, pick] = useState<File>()
  const [loading, load] = useState(false)
  const field = (key: keyof typeof input, label: string, hint = '') => (
    <label>
      {label}
      <input value={input[key]} placeholder={hint} onChange={e => set({ ...input, [key]: e.target.value })} />
    </label>
  )
  async function submit() {
    load(true)
    try {
      const data = file ? await loadFile(file) : undefined
      await act<{ doc: number; duplicate: boolean }>(
        'document',
        { topic: view.topic.id, input: existing ? {} : input, data, existing: existing?.id },
        x => {
          toast(x.duplicate ? '已关联已有文献' : '已加入文献库')
          done(x.doc)
        },
      )
    } catch (e) {
      toast(err(e))
    } finally {
      load(false)
    }
  }
  return (
    <div className="gh-form">
      <div className="gh-bar">
        <h3>{existing ? '添加原件 · ' + existing.title : '添加文献'}</h3>
        <button className="link" onClick={() => done()}>
          返回
        </button>
      </div>
      <div className="gh-banner">
        同一研究室的成员可查阅原件。只导入你有权向所选模型提供的材料。PDF 限 18 MB、300 页。
      </div>
      <label className="gh-attach">
        <Upload size={18} />
        {file?.name || '选择 PDF 原件'}
        <input
          type="file"
          accept=".pdf,application/pdf"
          aria-label="PDF 原件"
          onChange={e => {
            const f = e.target.files?.[0]
            pick(f)
            if (f && !input.title) set({ ...input, title: f.name.replace(/\.pdf$/i, '') })
          }}
        />
      </label>
      {!existing && (
        <>
          {field('title', '标题', '可只提交题录，之后再附原件')}
          <div className="gh-fields">
            {field('authors', '作者')}
            {field('published', '发表时间')}
            {field('source', '来源')}
          </div>
          <div className="gh-fields two">
            {field('url', '公开链接', 'https://arxiv.org/abs/…')}
            {field('doi', 'DOI', '10.…')}
          </div>
          {field('tags', '研究方向与标签', '如，保真度、检索、反例')}
          <label>
            原文摘要
            <textarea
              rows={4}
              maxLength={5000}
              value={input.abstract}
              onChange={e => set({ ...input, abstract: e.target.value })}
              placeholder="没拿到摘要可留空。搜索片段请勿填作摘要。"
            />
          </label>
        </>
      )}
      <div className="gh-actions">
        <button
          className="btn primary"
          disabled={busy || loading || (!existing && !input.title.trim()) || (!!existing && !file)}
          onClick={submit}
        >
          {loading ? '处理中…' : existing ? '附加原件' : '保存文献'}
        </button>
      </div>
    </div>
  )
}
function Reader({
  view,
  act,
  busy,
  selection,
  close,
  add,
  go,
}: WorkProps & {
  selection: Selection
  close: () => void
  add: (p: Paper) => void
}) {
  const { people, toast, revision, confirm } = useUI()
  const [book, update] = useState<Book>()
  const [page, pick] = useState(selection.page ?? -1),
    [part, section] = useState(selection.part || 1)
  const [source, image] = useState(false),
    [zoom, enlarge] = useState(false)
  const [content, show] = useState<Page>(),
    [warning, warn] = useState('')
  const [note, write] = useState(''),
    [kind, change] = useState('批注'),
    [cites, cite] = useState(0)
  const id = selection.doc,
    topic = view.topic.id,
    enabled = view.topic.state !== 'archived'
  const info = 'lab/book?topic=' + topic + '&doc=' + id
  useEffect(() => {
    let stale = false
    api<Book>(info)
      .then(x => {
        if (stale) return
        update(x)
        if (page === -1) pick(x.pages ? 1 : 0)
      })
      .catch(e => {
        if (!stale) warn(err(e))
      })
    return () => {
      stale = true
    }
  }, [info, revision])
  const useImage = source && page > 0
  const available = !!book && (page > 0 ? book.pages >= page : page === 0 && book.hasAbstract)
  useEffect(() => {
    let stale = false
    show(undefined)
    warn('')
    enlarge(false)
    if (available)
      api<Page>('lab/read', { topic, input: { doc: id, page, part, image: useImage } })
        .then(x => {
          if (!stale) show(x)
        })
        .catch(e => {
          if (!stale) warn(err(e))
        })
    return () => {
      stale = true
    }
  }, [topic, id, page, part, useImage, available])
  async function save() {
    try {
      const { data } = await api<{ data: string }>('lab/original?topic=' + topic + '&doc=' + id)
      const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0))
      download(new Blob([bytes], { type: 'application/pdf' }), (book?.title.slice(0, 100) || '文献') + '.pdf')
    } catch (e) {
      toast(err(e))
    }
  }
  function navigate(n: number) {
    pick(n)
    section(1)
  }
  if (!book)
    return (
      <div className="gh-stack">
        <button className="link" onClick={close}>
          返回文献库
        </button>
        {warning || '正在打开…'}
      </div>
    )
  const rights = book.inTopic && enabled
  const notes = selection.annotation
    ? [selection.annotation, ...book.annotations.filter(n => n.id !== selection.annotation!.id)]
    : book.annotations
  return (
    <div className="gh-stack">
      <div className="gh-bar">
        <button className="link" onClick={close}>
          <ChevronLeft size={15} />
          文献库
        </button>
        <div className="gh-actions">
          {!book.inTopic && (
            <button
              disabled={busy || !enabled}
              className="btn"
              onClick={() => act('document', { topic, existing: id })}
            >
              关联本课题
            </button>
          )}
          <button
            disabled={busy || !enabled}
            className="link"
            onClick={() =>
              act('annotation', {
                topic,
                input: { doc: id, action: book.mine.star ? 'unfavorite' : 'favorite' },
              })
            }
          >
            <Star size={15} fill={book.mine.star ? 'currentColor' : 'none'} />
            {book.mine.star ? '已收藏' : '收藏'}
          </button>
          {book.pages > 0 ? (
            <button className="link" onClick={save}>
              <Download size={15} />
              保存原件
            </button>
          ) : (
            <>
              {book.arxiv && (
                <button
                  disabled={busy || !enabled}
                  className="link"
                  onClick={async () => {
                    if (
                      await confirm('下载公开原件？', '仅访问 arxiv.org，下载后加入本研究室文献库。', '下载')
                    )
                      await act('document', { topic, existing: id, download: true }, () => navigate(1))
                  }}
                >
                  获取 arXiv PDF
                </button>
              )}
              <button disabled={!enabled} className="link" onClick={() => add(book)}>
                添加原件
              </button>
            </>
          )}
        </div>
      </div>
      <div className="gh-card gh-biblio">
        <h3>
          #{book.id} {book.title}
        </h3>
        <p className="gh-muted">
          {[book.authors, book.published, book.source, book.doi, book.tags].filter(Boolean).join(' · ') ||
            '尚无其他题录信息'}
        </p>
        {book.url && (
          <a href={book.url} target="_blank" rel="noreferrer">
            {book.url}
            <ExternalLink size={13} />
          </a>
        )}
        {rights && <Bibliography book={book} act={act} busy={busy} view={view} />}
      </div>
      <div className="gh-reader">
        <div>
          <div className="gh-actions gh-reader-nav">
            {book.hasAbstract && (
              <button className={'gh-chip ' + (!page ? 'on' : '')} onClick={() => navigate(0)}>
                摘要
              </button>
            )}
            {!!book.pages && (
              <>
                <button disabled={page <= 1} title="上一页" onClick={() => navigate(page - 1)}>
                  <ChevronLeft size={17} />
                </button>
                <select aria-label="PDF 页码" value={page} onChange={e => navigate(+e.target.value)}>
                  {!page && <option value={0}>转正文</option>}
                  {book.coverage
                    .filter(x => x.page > 0)
                    .map(x => (
                      <option key={x.page} value={x.page}>
                        第 {x.page} 页 / {book.pages}
                      </option>
                    ))}
                </select>
                <button title="下一页" disabled={page >= book.pages} onClick={() => navigate(page + 1)}>
                  <ChevronRight size={17} />
                </button>
                {page > 0 && (
                  <button className="link" onClick={() => image(!source)}>
                    {source ? '查看文本' : '查看原图'}
                  </button>
                )}
              </>
            )}
            {book.outline.length > 0 && (
              <select aria-label="章节" value="" onChange={e => navigate(+e.target.value)}>
                <option value="" disabled>
                  章节
                </option>
                {book.outline.map((x, i) => (
                  <option key={i} value={x.page}>
                    {x.title}
                  </option>
                ))}
              </select>
            )}
          </div>
          {warning ? (
            <p className="gh-alert">{warning}</p>
          ) : !available ? (
            <p className="gh-empty">只有题录，尚未取得正文或摘要。</p>
          ) : !content ? (
            <p className="gh-muted">读取中…</p>
          ) : content.jpeg ? (
            <div className={'gh-paper-image scroll ' + (zoom ? 'zoom' : '')}>
              <img
                alt={'论文原图 · 第 ' + page + ' 页'}
                src={'data:image/jpeg;base64,' + content.jpeg}
                onClick={() => enlarge(!zoom)}
              />
            </div>
          ) : (
            <div className="gh-card gh-folio">
              {content.parts > 1 && (
                <div className="gh-bar">
                  <button className="link" disabled={part <= 1} onClick={() => section(part - 1)}>
                    上一段
                  </button>
                  <small>
                    {part}/{content.parts} 段
                  </small>
                  <button className="link" disabled={part >= content.parts} onClick={() => section(part + 1)}>
                    下一段
                  </button>
                </div>
              )}
              <p className="gh-muted">{content.notice}</p>
              {content.imageOnly ? (
                <button className="link" onClick={() => image(true)}>
                  查看原图
                </button>
              ) : (
                <pre>{content.passage}</pre>
              )}
            </div>
          )}
        </div>
        <div className="gh-stack">
          <h3>读过这份资料的研究员</h3>
          {book.readers.map(r => (
            <div className="gh-bar" key={r.actor}>
              <strong>{r.name}</strong>
              <small>
                {r.status} · {r.seen}/{r.total} 段
              </small>
            </div>
          ))}
          {!book.readers.length && <p className="gh-muted">尚无成员阅读回执。检索片段不会计入。</p>}
          <h3>课题批注</h3>
          {rights && (
            <>
              <div className="gh-actions">
                <select value={kind} onChange={e => change(e.target.value)} aria-label="批注类型">
                  {['批注', '观点', '方法', '数据', '局限', '质疑', '引用'].map(x => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
                <select value={cites} onChange={e => cite(+e.target.value)} aria-label="引用文献">
                  <option value="0">引用另一文献</option>
                  {view.documents
                    .filter(x => x.id !== id)
                    .map(x => (
                      <option value={x.id} key={x.id}>
                        #{x.id} {x.title}
                      </option>
                    ))}
                </select>
              </div>
              <textarea
                rows={3}
                maxLength={1800}
                value={note}
                onChange={e => write(e.target.value)}
                placeholder={page ? '批注第 ' + page + ' 页' : '批注整份资料'}
              />
              <button
                className="btn"
                disabled={!note.trim() || busy}
                onClick={() =>
                  act(
                    'annotation',
                    {
                      topic,
                      input: {
                        doc: id,
                        page: Math.max(0, page),
                        action: 'comment',
                        text: note,
                        kind,
                        cites: cites || undefined,
                      },
                    },
                    () => write(''),
                  )
                }
              >
                添加批注
              </button>
            </>
          )}
          {!!notes.length && <Archive view={view} go={go} kind="annotation" target={book.id} />}
          {notes.map(n => (
            <div className={'gh-card' + (n.id === selection.annotation?.id ? ' focused' : '')} key={n.id}>
              <button className="link" onClick={() => navigate(n.page || 0)}>
                #{n.id} {people[n.actor]?.name} · {n.kind}
                {n.page ? ' · p.' + n.page : ''}
              </button>
              <p>{n.body}</p>
              {n.cites && (
                <button className="link" onClick={() => go('文献库', n.cites, 'doc')}>
                  引用文献 #{n.cites}
                </button>
              )}
              <small>{stamp(n.created)}</small>
            </div>
          ))}
          {book.inTopic && (
            <>
              <h3>引用此文的观点</h3>
              <Backlinks view={view} go={go} kind="doc" id={book.id} />
            </>
          )}
        </div>
      </div>
    </div>
  )
}

type Lead = {
  id: number
  title: string
  authors: string
  doi: string
  published: string
  created: number
  source: string
  relevant: number
}
function Candidates({ view, act, busy, go }: WorkProps) {
  const [open, toggle] = useState(false)
  const { topic, budget, counts } = view
  const watch = budget?.watch
  if (!watch && !counts.leads) return null
  const running = !!watch && !budget?.ended && !watch.cancelled && watch.used < watch.checks
  return (
    <div className="gh-card gh-stack">
      <div className="gh-bar">
        <button className="link" aria-expanded={open} onClick={() => toggle(!open)}>
          {open ? '收起' : '查看'}候选文献 · {counts.leads}
        </button>
        {watch && (
          <small>
            本轮查新 {watch.used} / {watch.checks} 次 ·{' '}
            {watch.cancelled
              ? '已取消'
              : !running
                ? '已结束'
                : topic.stage === 'blind'
                  ? '等待公开开题'
                  : topic.state === 'running' || topic.state === 'waiting'
                    ? '下次最早 ' + stamp(watch.next)
                    : '已暂停'}
          </small>
        )}
        {!!watch &&
          !budget?.ended &&
          !watch.cancelled &&
          (watch.used < watch.checks || watch.history.some(x => !x.ended)) && (
            <button className="link" disabled={busy} onClick={() => act('unwatch', { topic: topic.id })}>
              停止查新
            </button>
          )}
      </div>
      {open && (
        <>
          {watch && (
            <details>
              <summary>Crossref · {watch.query}</summary>
              <p>
                近 {watch.days} 天 · 每隔 {watch.minutes} 分钟 · 每次最多 12 条
              </p>
              <p>本地匹配 · {watch.focus || watch.query}</p>
              {watch.history.map(x => (
                <p key={x.id}>
                  {stamp(x.started)} ·{' '}
                  {x.reason || (!x.ended ? '查询中' : x.found + ' 条新候选，' + x.matched + ' 条匹配')}
                </p>
              ))}
            </details>
          )}
          <small>候选只代表近期题录匹配。收录后才会加入文献库，仍需核对原件和方法。</small>
          <Pages<Lead>
            url={'lab/leads?topic=' + topic.id}
            changed={topic.updated + counts.leads}
            empty="没有未收录的候选。"
          >
            {x => (
              <div className="gh-card gh-stack" key={x.id}>
                <strong>
                  {x.relevant ? '匹配 · ' : ''}
                  {x.title}
                </strong>
                <small>{[x.published, x.authors, x.source, x.doi].filter(Boolean).join(' · ')}</small>
                <button
                  disabled={busy || topic.state === 'archived'}
                  className="link"
                  onClick={() =>
                    act<{ doc: number }>('adopt', { topic: topic.id, lead: x.id }, r =>
                      go('文献库', r.doc, 'doc'),
                    )
                  }
                >
                  收录候选 #{x.id}
                </button>
              </div>
            )}
          </Pages>
        </>
      )}
    </div>
  )
}
export function Library(props: WorkProps) {
  const { view, jump } = props
  const { people, revision, toast } = useUI()
  const [q, set] = useState('')
  const [scope, area] = useState('topic')
  const [reader, by] = useState('')
  const [stars, favorite] = useState(false)
  const [semantic, meaning] = useState(false)
  const [search, run] = useState({ query: '', semantic: false })
  const [offset, skip] = useState(0)
  const [adding, form] = useState(false)
  const [existing, attach] = useState<Paper>()
  const [selection, read] = useState<Selection>()
  const [rows, results] = useState<Results<Paper | Hit>>()
  const [message, info] = useState('')
  const generation = useRef(0)
  const topic = view.topic.id
  const [epoch, refresh] = useState(revision)
  const [building, start] = useState(false)
  const [progress, update] = useState<{ total: number; indexed: number }>()
  const indexRequest = useRef(0)
  useEffect(() => {
    update(undefined)
    start(false)
    return () => {
      indexRequest.current++
    }
  }, [scope, topic, selection, adding, semantic])
  async function buildIndex() {
    const n = ++indexRequest.current
    start(true)
    info('')
    try {
      for (;;) {
        const next = await api<{ indexed: number; total: number }>('lab/index', { topic, scope })
        if (n !== indexRequest.current) return
        update(next)
        if (next.indexed >= next.total) break
        await new Promise(resolve => window.setTimeout(resolve, 150))
        if (n !== indexRequest.current) return
      }
      if (search.semantic && search.query) run({ ...search })
    } catch (e) {
      if (n === indexRequest.current) info(err(e))
    } finally {
      if (n === indexRequest.current) start(false)
    }
  }
  useEffect(() => {
    if (!search.query) refresh(revision)
  }, [revision, search.query])
  useEffect(() => {
    let stale = false
    if (jump.kind === 'web') {
      read(undefined)
      form(false)
    } else if (jump.id) {
      if (jump.kind === 'annotation') {
        api<Annotation>('lab/annotation?topic=' + topic + '&id=' + jump.id)
          .then(item => {
            if (!stale) read({ doc: item.doc, page: item.page || undefined, annotation: item })
          })
          .catch(e => {
            if (!stale) toast(err(e))
          })
      } else read({ doc: jump.id, page: jump.page })
      form(false)
    }
    return () => {
      stale = true
    }
  }, [jump.version])
  useEffect(() => {
    const n = ++generation.current
    if (selection || adding || jump.kind === 'web') return
    info('')
    results(undefined)
    api<Results<Paper | Hit>>('lab/search', {
      topic,
      input: { ...search, scope, stars, offset, reader: reader || undefined },
    })
      .then(x => {
        if (n === generation.current) results(x)
      })
      .catch(e => {
        if (n === generation.current) info(err(e))
      })
  }, [search, scope, stars, offset, selection, adding, epoch, topic, reader, jump.kind])
  if (jump.kind === 'web')
    return (
      <div className="gh-stack">
        <div className="gh-bar">
          <h3>课题网页资料</h3>
          <button className="link" onClick={() => props.go('文献库')}>
            返回文献库
          </button>
        </div>
        <SourceShelf
          key={jump.version}
          room={view.topic.room}
          project={view.topic.project}
          lab={{ view, go: props.go }}
          focus={jump.id ? { id: jump.id, at: jump.page } : undefined}
        />
      </div>
    )
  if (adding)
    return (
      <Import
        {...props}
        existing={existing}
        done={doc => {
          form(false)
          attach(undefined)
          if (doc) read({ doc })
        }}
      />
    )
  if (selection)
    return (
      <Reader
        key={selection.doc + '-' + jump.version}
        {...props}
        selection={selection}
        close={() => read(undefined)}
        add={p => {
          attach(p)
          form(true)
        }}
      />
    )
  function submit() {
    run({ query: q.trim(), semantic })
    skip(0)
  }
  return (
    <div className="gh-stack">
      <div className="gh-bar">
        <h3>共享文献库</h3>
        <div className="gh-actions">
          <button className="btn" onClick={() => props.go('文献库', undefined, 'web')}>
            网页与待续查
          </button>
          <button
            className="btn primary"
            disabled={view.topic.state === 'archived'}
            onClick={() => form(true)}
          >
            <Plus size={16} />
            添加文献
          </button>
        </div>
      </div>
      <Candidates {...props} />
      <div className="gh-actions">
        <select
          aria-label="文献范围"
          value={scope}
          onChange={e => {
            area(e.target.value)
            skip(0)
          }}
        >
          <option value="topic">本课题</option>
          <option value="lab">整个研究室</option>
        </select>
        <select
          aria-label="按研究员查阅读记录"
          value={reader}
          onChange={e => {
            by(e.target.value)
            skip(0)
          }}
        >
          <option value="">所有读者</option>
          {view.members.map(a => (
            <option value={a} key={a}>
              {people[a]?.name} 读过
            </option>
          ))}
        </select>
        <input
          className="gh-grow"
          type="search"
          aria-label="检索文献"
          placeholder="标题、作者、DOI、标签或正文关键词"
          maxLength={180}
          value={q}
          onChange={e => {
            set(e.target.value)
            if (!e.target.value) {
              run({ query: '', semantic: false })
              skip(0)
            }
          }}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) submit()
          }}
        />
        <button className="btn" onClick={submit}>
          <Search size={15} />
          检索
        </button>
      </div>
      <div className="gh-actions gh-muted">
        <label className="gh-check">
          <input
            type="checkbox"
            checked={semantic}
            onChange={e => {
              meaning(e.target.checked)
              run({ query: q.trim(), semantic: e.target.checked })
              skip(0)
            }}
          />
          本地语义检索
        </label>
        <label className="gh-check">
          <input
            type="checkbox"
            checked={stars}
            onChange={e => {
              favorite(e.target.checked)
              skip(0)
            }}
          />
          我的收藏
        </label>
        {semantic && (
          <button
            className="link"
            onClick={() => {
              if (building) {
                indexRequest.current++
                start(false)
              } else void buildIndex()
            }}
          >
            {building ? '停止索引' : '补全本地索引'}
          </button>
        )}
        <span className="spacer" />
        <small>
          {rows?.via}
          {progress && semantic
            ? ' · 索引 ' + progress.indexed + '/' + progress.total + ' 段'
            : rows?.total
              ? ' · 已索引 ' + rows.indexed + '/' + rows.total + ' 段'
              : ''}
        </small>
        {search.query && (
          <button
            title="清空检索"
            onClick={() => {
              set('')
              run({ query: '', semantic: false })
              skip(0)
            }}
          >
            <X size={14} />
          </button>
        )}
      </div>
      {message && <p className="gh-alert">{message}</p>}
      {semantic && search.query && /\p{Script=Han}/u.test(search.query) && (
        <small className="gh-muted">
          查英文论文时也可以试试原文术语。跨语言搜索可能漏掉图表，请打开原页核对。
        </small>
      )}
      {!message && !rows && <p className="gh-muted">正在检索…</p>}
      {rows?.items.map(x => {
        if ('doc' in x)
          return (
            <button
              className="gh-card gh-doc"
              key={x.doc + '-' + x.page + '-' + x.part}
              onClick={() =>
                read({
                  doc: x.doc,
                  page: x.page < 0 ? undefined : x.page,
                  part: x.page < 0 ? undefined : x.part,
                })
              }
            >
              <FileText size={22} />
              <span>
                <strong>
                  #{x.doc} {x.title}
                </strong>
                <small>
                  {x.page > 0
                    ? '第 ' + x.page + ' 页 · 第 ' + x.part + ' 段'
                    : x.page === 0
                      ? '摘要'
                      : '题录'}{' '}
                  {x.similarity ? ' · 语义匹配' : ''}
                </small>
                <p>{x.excerpt}</p>
              </span>
              <ChevronRight size={17} />
            </button>
          )
        const row = x.readers ? x : view.documents.find(d => d.id === x.id)
        return (
          <button className="gh-card gh-doc" key={x.id} onClick={() => read({ doc: x.id })}>
            <BookOpen size={22} />
            <span>
              <strong>
                #{x.id} {x.title} {x.mine?.star && <Star size={14} />}
              </strong>
              <small>{[x.authors, x.published, x.source, x.doi, x.tags].filter(Boolean).join(' · ')}</small>
              <small>
                {people[x.actor]?.name} 提交 ·{' '}
                {x.pages ? x.pages + ' 页原件' : x.hasAbstract ? '题录与摘要' : '只有题录'}
                {row?.readers?.length ? ' · ' + row.readers.map(r => r.name + ' ' + r.status).join('、') : ''}
              </small>
            </span>
            <ChevronRight size={17} />
          </button>
        )
      })}
      {rows && !rows.items.length && (
        <div className="gh-empty">
          <BookOpen />
          {search.query || stars
            ? '没有符合条件的文献。'
            : '暂未收录文献。可以添加题录、授权 PDF 或关联本室其他课题的文献。'}
        </div>
      )}
      {(!!offset || rows?.more) && (
        <div className="gh-actions">
          <button disabled={!offset} className="btn" onClick={() => skip(offset - 40)}>
            上一页
          </button>
          <button disabled={!rows?.more} className="btn" onClick={() => skip(offset + 40)}>
            下一页
          </button>
        </div>
      )}
    </div>
  )
}
