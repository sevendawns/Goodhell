import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ArrowUpRight, Clock3, Globe2, History, Files, Search } from 'lucide-react'
import { api, useUI, useTask } from './lib'
import { Backlinks, Pages, useRecord } from './lab/Trace'
import { stamp, type WorkProps } from './lab/types'
import './sourceShelf.css'

type Visit = { actor: string; through: number; chars: number }
type Version = {
  id: number
  card: number
  prior?: number
  actor: string
  created: number
  title: string
  digest: string
  engine: string
  remoteStart: number
  remoteNext?: number
  remoteTotal?: number
  total: number
  readers: Visit[]
  completeness: string
}
type Card = {
  id: number
  title: string
  url: string
  origin: string
  actor: string
  state: string
  fetches: number
  failures: number
  people: number
  created: number
  segments: number
  entire: string[]
  failure?: { reason: string; retry: number; created: number; actor: string }
  version?: Version
  open: { snapshot?: number }
}
type Selection = { id: number; at?: number }
type Lab = Pick<WorkProps, 'view' | 'go'>
type SourceProps = { room: string; project?: number; lab?: Lab; focus?: Selection }
type Legacy = {
  kind: string
  id: number
  actor: string
  ok: number
  shared: number
  refs: { url: string; title: string; excerpt: string }[]
}
type Item = { id: number; name: string; actor: string; version: number; updated: number }
type HistoryItem = { file: number; version: number; name: string; body: string; created: number }

function useNames() {
  const { people } = useUI()
  return (id: string) => (id === 'me' ? '我' : people[id]?.name || '旧成员')
}
function Receipt({ v }: { v: Version }) {
  const name = useNames()
  return (
    <div className="gh-receipt">
      <span>
        #{v.id} · {v.prior ? '续自 #' + v.prior + ' · ' : ''}
        {name(v.actor)} · {stamp(v.created)} · {v.engine}
      </span>
      <span>
        本机 {v.total.toLocaleString()} 字符 · {v.completeness}
        {v.remoteStart ? ' · 远程起点 ' + v.remoteStart : ''}
        {v.remoteNext ? ' · 待续读 ' + v.remoteNext : ''}
        {v.remoteTotal ? ' / ' + v.remoteTotal : ''}
      </span>
      {v.readers.map(x => (
        <div key={x.actor}>
          <b>{name(x.actor)}</b>
          <progress max={v.total} value={x.chars} aria-label={name(x.actor) + '取回进度'} />
          <span>
            取回 {x.chars} · 连续到 {x.through}
          </span>
        </div>
      ))}
    </div>
  )
}
function Detail({
  url,
  selection,
  set,
  lab,
}: {
  url: string
  selection: Selection
  set: (n?: Selection) => void
  lab?: Lab
}) {
  const { value: x, error } = useRecord<Version & { url: string; body: string }>(
    url + '&snapshot=' + selection.id,
  )
  const pos = Math.max(0, (selection.at || 1) - 1)
  const mark = useRef<HTMLElement>(null)
  useEffect(() => {
    if (x && pos) mark.current?.scrollIntoView({ block: 'center' })
  }, [pos, x])
  return (
    <>
      <button className="link" onClick={() => set()}>
        <ChevronLeft size={14} />
        返回来源清单
      </button>
      {error ? (
        <p role="alert">{error}</p>
      ) : !x ? (
        <p>正在读取快照…</p>
      ) : (
        <>
          <h4>{x.title}</h4>
          <Receipt v={x} />
          <div className="gh-addr">{x.url}</div>
          <small>SHA-256 · {x.digest}</small>
          <pre className="scroll">
            {x.body.slice(0, pos)}
            {selection.at ? <mark ref={mark}>{x.body.slice(pos, pos + 80)}</mark> : null}
            {x.body.slice(pos + (selection.at ? 80 : 0))}
          </pre>
          <p>这里显示本机留存的片段。远程正文可能更长，引用位置从本段第 1 个字符起计。</p>
          {lab && (
            <>
              <h4>引用了此快照的观点</h4>
              <Backlinks {...lab} kind="web" id={x.id} />
            </>
          )}
          <h4>历次抓取与续读</h4>
          <Pages<Version>
            key={x.card}
            url={url.replace('work/source?', 'work/versions?') + '&card=' + x.card}
          >
            {v => (
              <div className="gh-source" key={v.id}>
                <Receipt v={v} />
                <button className="link" disabled={x.id === v.id} onClick={() => set({ id: v.id })}>
                  {x.id === v.id ? '正在查看' : '查看 #' + v.id}
                </button>
              </div>
            )}
          </Pages>
        </>
      )}
    </>
  )
}
function FileHistory({ params }: { params: string }) {
  const name = useNames()
  const [file, pick] = useState<number>()
  const { revision } = useUI()
  const url = 'work/editions?' + params
  return file ? (
    <>
      <button className="link" onClick={() => pick(undefined)}>
        <ChevronLeft size={14} />
        返回共享文件
      </button>
      <Pages<HistoryItem> key={file} url={url + '&file=' + file} changed={revision}>
        {v => (
          <div className="gh-source" key={v.version}>
            <b>
              {v.name} · v{v.version}
            </b>
            <small>{stamp(v.created)}</small>
            <pre className="scroll">{v.body}</pre>
          </div>
        )}
      </Pages>
    </>
  ) : (
    <Pages<Item> url={url} changed={revision} empty="还没有共享脚本或文件。">
      {x => (
        <div className="gh-source" key={x.id}>
          <b>{x.name}</b>
          <small>
            {name(x.actor)} · {stamp(x.updated)} · v{x.version}
          </small>
          <button className="link" onClick={() => pick(x.id)}>
            <History size={14} />
            查看历次版本
          </button>
        </div>
      )}
    </Pages>
  )
}
export function SourceShelf({ room, project, lab, focus }: SourceProps) {
  const [selection, show] = useState<Selection | undefined>(focus)
  const [pending, filter] = useState(false)
  const [q, input] = useState('')
  const [query, search] = useState('')
  const [files, switchTab] = useState(false)
  const { revision } = useUI()
  const name = useNames()
  const params = new URLSearchParams({ room, ...(project ? { project: String(project) } : {}) }).toString()
  const url = 'work/sources?' + params + '&pending=' + Number(pending) + '&query=' + encodeURIComponent(query)
  const top = useRef<HTMLElement>(null)
  function pick(item?: Selection) {
    show(item)
    top.current?.scrollIntoView({ block: 'start' })
  }
  return (
    <section ref={top} className="gh-shelf" aria-label="共享来源">
      {selection ? (
        <Detail url={'work/source?' + params} lab={lab} selection={selection} set={pick} />
      ) : (
        <>
          <div className="gh-source-row">
            <button className={files ? 'link' : 'active'} onClick={() => switchTab(false)}>
              <Globe2 size={15} />
              网页资料
            </button>
            {!lab && !!project && (
              <button className={!files ? 'link' : 'active'} onClick={() => switchTab(true)}>
                <Files size={15} />
                共享文件
              </button>
            )}
            {!files && (
              <button
                className={'link' + (pending ? ' active' : '')}
                aria-pressed={pending}
                onClick={() => filter(!pending)}
              >
                <Clock3 size={14} />
                待续查
              </button>
            )}
          </div>
          {files ? (
            <FileHistory params={params} />
          ) : (
            <>
              <div className="gh-source-row">
                <input
                  aria-label="搜索公开资料"
                  type="search"
                  placeholder="标题或网址"
                  maxLength={120}
                  value={q}
                  onChange={e => {
                    input(e.target.value)
                    if (!e.target.value) search('')
                  }}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) search(q.trim())
                  }}
                />
                <button className="btn" onClick={() => search(q.trim())}>
                  <Search size={14} />
                  查找
                </button>
              </div>
              <p>
                抓取按成功请求计数，取回人数按成员去重。取完本地片段不能证明读完原文或独立复核。查看快照不联网。
              </p>
              <Pages<Card>
                url={url}
                key={url}
                changed={revision}
                empty={pending ? '当前筛选下没有待续查资料。' : '还没有匹配的共享网页。'}
              >
                {x => (
                  <article key={x.id} className="gh-source">
                    <div className="gh-source-row">
                      <span>{x.state}</span>
                      <small>
                        {x.origin !== x.state ? x.origin + ' · ' : ''}
                        {name(x.actor)} · {stamp(x.created)}
                      </small>
                    </div>
                    <h4>{x.title}</h4>
                    <a className="gh-addr" href={x.url} rel="noreferrer noopener" target="_blank">
                      {x.url} <ArrowUpRight size={13} />
                    </a>
                    <b>
                      抓取 {x.fetches} 次 · {x.people} 人取回
                      {x.failures ? ' · ' + x.failures + ' 次未成功' : ''}
                    </b>
                    {x.version && (
                      <>
                        <small>
                          本版 {x.segments} 段 ·{' '}
                          {x.entire.length
                            ? '取完本机各段的成员有 ' + x.entire.map(name).join('、')
                            : '尚无人取完所有本地片段'}
                        </small>
                        <Receipt v={x.version} />
                      </>
                    )}
                    {x.failure && (
                      <div className="gh-attempt">
                        {stamp(x.failure.created)} {name(x.failure.actor)} · {x.failure.reason}
                        {x.failure.retry > Date.now() && <> · {stamp(x.failure.retry)} 后可重试</>}
                      </div>
                    )}
                    {x.version && (
                      <div className="gh-source-row">
                        <button
                          className="link"
                          onClick={() => pick({ id: x.open.snapshot || x.version!.id })}
                        >
                          打开快照与历史版本
                        </button>
                        {x.segments > 1 && (
                          <button className="link" onClick={() => pick({ id: x.version!.id })}>
                            看最后一段
                          </button>
                        )}
                      </div>
                    )}
                  </article>
                )}
              </Pages>
            </>
          )}
        </>
      )}
    </section>
  )
}

export function PreviousReceipts({ entries }: { entries: Legacy[] }) {
  const name = useNames()
  const cards = new Map<
    string,
    { title: string; url: string; data: { actor: string; id: number; excerpt: string; kind: string }[] }
  >()
  for (const x of entries) {
    if (!x.shared || !x.ok || !['read', 'search', 'paper'].includes(x.kind)) continue
    for (const ref of x.refs || []) {
      if (!ref.url) continue
      const c = cards.get(ref.url) || { title: ref.title, url: ref.url, data: [] }
      c.data.push({ actor: x.actor, id: x.id, excerpt: ref.excerpt, kind: x.kind })
      cards.set(ref.url, c)
    }
  }
  return (
    <div className="gh-shelf">
      <p>这项协作未绑定共享项目。以下内容由当时留存的公开摘录按网址归集，无法推定阅读范围。</p>
      {[...cards.values()].map(c => (
        <details className="gh-source" key={c.url}>
          <summary>
            {c.title || c.url} · {c.data.length} 条
          </summary>
          <div className="gh-addr">{c.url}</div>
          {c.data.map((x, i) => (
            <div key={i}>
              <b>
                #{x.id} {name(x.actor)} ·{' '}
                {x.kind === 'read' ? '网页摘录' : x.kind === 'paper' ? '论文题录' : '检索摘要'}
              </b>
              <p>{x.excerpt || '未留存文字'}</p>
            </div>
          ))}
        </details>
      ))}
      {!cards.size && <small>没有留存公开摘录。</small>}
    </div>
  )
}

export function CheckExperiment({ room, entry }: { room: string; entry: number }) {
  const { busy, run } = useTask()
  const [result, save] = useState<{ ok: boolean; body: string; matches: boolean }>()
  return (
    <div className="gh-check-output">
      <button
        className="link"
        disabled={busy}
        onClick={() => run(async () => save(await api('work/replay', { room, entry })))}
      >
        {busy ? '计算中…' : '原样复算 #' + entry}
      </button>
      {result && (
        <div>
          <b>{result.ok ? (result.matches ? '输出一致' : '输出不同') : '本次运行失败'}</b>
          <small> · 本机 QuickJS · 仅比较文本</small>
          <pre>{result.body}</pre>
        </div>
      )}
    </div>
  )
}
