import React, { useState, useMemo, useRef, useEffect, useLayoutEffect } from 'react'
import {
  CalendarDays,
  ChevronDown,
  ChevronUp,
  Crosshair,
  ArrowUpDown,
  RefreshCw,
  FlaskConical,
  Search,
  ExternalLink,
  X,
  Star,
  UsersRound,
  SearchX,
  LoaderCircle,
} from 'lucide-react'
import { useUI, api, err, day, Photo, IconBtn, type Room, type Post } from './lib'
import './records.css'

type Entry = Post & { material: number }
type Page = { rows: Entry[]; total: number; more: boolean; senders: string[] }
const tabs = [
  ['all', '全部'],
  ['images', '图片'],
  ['work', '协作资料'],
  ['links', '链接'],
  ['stars', '收藏'],
]
const stamp = (ms: number) => new Date(ms).toLocaleTimeString('zh-CN', { hour12: false })
function mark(text: string, q: string) {
  const words = q
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
  if (!words.length) return text
  const pattern = new RegExp(
    '(' + words.map(w => w.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&')).join('|') + ')',
    'gi',
  )
  return text.split(pattern).map((v, i) => (i % 2 ? <mark key={i}>{v}</mark> : v))
}
function links(v: string) {
  const urls = v.match(/(?:https?:\/\/|www\.)[^\s<>"'，。！？、；：）\]【】]+/gi) || []
  return [...new Set(urls)].flatMap(raw => {
    try {
      const u = new URL((/^www\./i.test(raw) ? 'https://' : '') + raw.replace(/[.,;!?）)]*$/, ''))
      return !u.username && !u.password && ['http:', 'https:'].includes(u.protocol) ? [u.href] : []
    } catch {
      return []
    }
  })
}

export function MessageRecords({
  room,
  focus,
  close,
  jump,
}: {
  room: Room
  focus: number
  close: () => void
  jump: (seq: number) => void
}) {
  const { people, dialog, revision } = useUI()
  const [kind, tab] = useState('all')
  const [q, setQ] = useState('')
  const [sender, by] = useState('')
  const [from, setFrom] = useState(''),
    [to, setTo] = useState('')
  const [dates, calendar] = useState(false)
  const [page, show] = useState<Page>()
  const [problem, warn] = useState('')
  const [pending, busy] = useState(true)
  const [reverse, flip] = useState(false)
  const [selected, pick] = useState<number>()
  const [width, setWidth] = useState(Number(localStorage.getItem('recordsWidth')) || 0)
  const pane = useRef<HTMLElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const seq = useRef(0),
    list = useRef<HTMLDivElement>(null)
  const filter = useMemo(() => {
    const p = new URLSearchParams({ room: room.id, q: q.trim(), kind, order: reverse ? 'asc' : 'desc' })
    for (const [k, v] of Object.entries({ sender, from, to })) if (v) p.set(k, v)
    return p.toString()
  }, [q, kind, room.id, sender, from, to, reverse])
  const current = useRef('')
  const changes = room.historyVersion ?? revision
  const newer = useRef(changes)
  const scroll = useRef(false)
  const nextPick = useRef<number | undefined>(undefined)
  const active = !!(q || from || to || sender || kind !== 'all')
  useLayoutEffect(() => {
    field.current?.focus()
    field.current?.select()
  }, [focus])
  function reset() {
    setQ('')
    setFrom('')
    setTo('')
    by('')
    tab('all')
    calendar(false)
  }
  function range(n: number) {
    const d = new Date()
    setTo(day(d.getTime()))
    d.setDate(d.getDate() - n + 1)
    setFrom(day(d.getTime()))
    calendar(false)
  }
  function go(n: number) {
    pick(n)
    jump(n)
    if (innerWidth < 1110) close()
  }
  function highlight(n: number) {
    pick(n)
    list.current?.querySelector('[data-record="' + n + '"]')?.scrollIntoView({ block: 'nearest' })
  }
  async function fetchPage(append = false, follow = false) {
    const ticket = ++seq.current
    const before = append ? page?.rows.at(-1)?.seq : 0
    const reset = current.current !== filter
    if (reset) {
      current.current = filter
      pick(undefined)
      show(undefined)
    }
    busy(true)
    warn('')
    try {
      const data = await api<Page>('records?' + filter + (before ? '&before=' + before : ''))
      if (seq.current !== ticket) return
      const more = before && page
      if (reset) scroll.current = true
      if (more) {
        const existing = new Set(page.rows.map(x => x.seq))
        const incoming = data.rows.filter(a => !existing.has(a.seq))
        if (follow && incoming.length) {
          nextPick.current = incoming[0].seq
          pick(incoming[0].seq)
        }
        show({ ...data, rows: [...page.rows, ...incoming] })
      } else show(data)
    } catch (e) {
      if (seq.current === ticket) warn(err(e))
    } finally {
      if (seq.current === ticket) busy(false)
    }
  }
  useEffect(() => {
    const changed = current.current !== filter
    seq.current++
    if (changed) {
      busy(true)
      warn('')
      show(undefined)
    }
    const timer = setTimeout(() => void fetchPage(), changed && q ? 155 : 0)
    return () => {
      clearTimeout(timer)
      seq.current++
    }
  }, [filter])
  useEffect(() => {
    // Keep the cursor stable during tool activity, including long paginated searches.
    if (newer.current === changes) return
    newer.current = changes
    if (pending || !page || current.current !== filter) return
    if (page.rows.length > 48 || (list.current && list.current.scrollTop > 80)) return
    const timer = setTimeout(() => void fetchPage(), 220)
    return () => clearTimeout(timer)
  }, [changes, filter])
  useLayoutEffect(() => {
    const box = list.current
    if (!box || !page) return
    if (nextPick.current != null) {
      box.querySelector('[data-record="' + nextPick.current + '"]')?.scrollIntoView({ block: 'nearest' })
      nextPick.current = undefined
    }
    if (scroll.current) {
      box.scrollTop = 0
      scroll.current = false
    }
  }, [page, reverse])
  const rows = page?.rows || []
  const users = [...new Set(['me', ...room.members, ...(page?.senders || []), ...(sender ? [sender] : [])])]
  const move = (dir: number) => {
    if (!rows.length) return
    const i = rows.findIndex(x => x.seq === selected)
    if (dir > 0 && i === rows.length - 1 && page?.more) return void fetchPage(true, true)
    const next = i < 0 ? (dir > 0 ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, i + dir))
    highlight(rows[next].seq)
  }
  const next = (
    <button className="recordsMore" disabled={pending} onClick={() => void fetchPage(true)}>
      {pending ? '加载中…' : reverse ? '加载后续记录' : '加载更早的记录'}
    </button>
  )
  const dated = !!(from || to)
  const onDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId) || !pane.current) return
    const rect = pane.current.getBoundingClientRect()
    setWidth(Math.min(600, Math.max(315, Math.round(rect.right - e.clientX))))
  }
  return (
    <aside ref={pane} className="recordsPane" aria-label="消息记录" style={width ? { width } : undefined}>
      <div
        className="recordsResize"
        onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={onDrag}
        onPointerUp={() => localStorage.setItem('recordsWidth', String(width))}
        onDoubleClick={() => {
          setWidth(0)
          localStorage.removeItem('recordsWidth')
        }}
        title="拖动调整宽度，双击还原"
      />
      <div className="recordsTitle">
        <h3>消息记录</h3>
        <span>{page && !problem && !pending ? page.total.toLocaleString() + ' 条' : ''}</span>
        <IconBtn
          title="刷新消息记录"
          icon={RefreshCw}
          size={15}
          disabled={pending}
          onClick={() => {
            pick(undefined)
            scroll.current = true
            void fetchPage()
          }}
        />
        <IconBtn title="关闭消息记录" icon={X} size={18} onClick={close} />
      </div>
      <nav className="recordTabs" aria-label="消息类型">
        {tabs.map(([k, name]) => (
          <button key={k} aria-pressed={kind === k} onClick={() => tab(k)}>
            {name}
          </button>
        ))}
      </nav>
      <div className="recordsQuery">
        <Search size={16} />
        <input
          type="text"
          value={q}
          ref={field}
          onChange={e => setQ(e.target.value)}
          maxLength={150}
          placeholder="搜索消息记录"
          aria-label="搜索消息记录"
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || pending) return
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              move(e.key === 'ArrowDown' ? 1 : -1)
            }
            if (e.key === 'Enter' && rows.length) {
              e.preventDefault()
              go(rows.find(v => v.seq === selected)?.seq ?? rows[0].seq)
            }
          }}
        />
        {q && (
          <IconBtn
            title="清空关键词"
            icon={X}
            size={15}
            onClick={() => {
              setQ('')
              field.current?.focus()
            }}
          />
        )}
      </div>
      <div className="recordsFilters">
        <label className={sender ? 'on' : ''}>
          <UsersRound size={15} />
          <select aria-label="按发送人筛选" value={sender} onChange={e => by(e.target.value)}>
            <option value="">全部成员</option>
            {users.map(id => (
              <option value={id} key={id}>
                {people[id]?.name || '已离群成员'}
                {id === 'me' ? '（我）' : ''}
              </option>
            ))}
          </select>
          <ChevronDown size={12} />
        </label>
        <button
          className={dated ? 'on' : ''}
          onClick={() => calendar(v => !v)}
          aria-expanded={dates}
          title="按日期筛选"
        >
          <CalendarDays size={15} />
          {dated ? '已选日期' : '日期'}
          {dates ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
        </button>
        <button
          title="切换时间顺序"
          onClick={() => {
            scroll.current = true
            flip(!reverse)
          }}
        >
          <ArrowUpDown size={14} />
          {reverse ? '最早在前' : '最新在前'}
        </button>
      </div>
      {dates && (
        <div className="recordDates">
          <div>
            {[1, 7, 30].map(n => (
              <button key={n} onClick={() => range(n)}>
                {n === 1 ? '今天' : '近 ' + n + ' 天'}
              </button>
            ))}
            <button
              onClick={() => {
                setFrom('')
                setTo('')
                calendar(false)
              }}
            >
              不限日期
            </button>
          </div>
          <div>
            <input type="date" value={from} aria-label="起始日期" onChange={e => setFrom(e.target.value)} />
            <span>至</span>
            <input type="date" value={to} aria-label="结束日期" onChange={e => setTo(e.target.value)} />
          </div>
        </div>
      )}
      {dated && !dates && (
        <button
          className="recordRange"
          title="清除日期"
          onClick={() => {
            setFrom('')
            setTo('')
          }}
        >
          {from === to ? from : (from || '最早') + ' 至 ' + (to || '今天')}
          <X size={13} />
        </button>
      )}
      <div className="scroll recordsList" ref={list}>
        {problem ? (
          <div className="recordsEmpty">
            <SearchX size={26} />
            {problem}
            <button onClick={() => void fetchPage()}>重新加载</button>
          </div>
        ) : !rows.length ? (
          <div className="recordsEmpty">
            {pending ? (
              <>
                <LoaderCircle size={22} className="spin" />
                正在查找…
              </>
            ) : (
              <>
                <SearchX size={28} />
                {active ? '没有匹配的消息' : '还没有聊天记录'}
                {active && <button onClick={reset}>清除筛选</button>}
              </>
            )}
          </div>
        ) : (
          <>
            {rows.map((m, i) => {
              const date = day(m.created)
              const owner = people[m.sender]
              const hrefs = kind === 'links' ? links(m.body) : []
              return (
                <React.Fragment key={m.seq}>
                  {(i === 0 || date !== day(rows[i - 1].created)) && <div className="recordsDay">{date}</div>}
                  <article
                    data-record={m.seq}
                    className={'recordRow' + (m.seq === selected ? ' active' : '')}
                  >
                    <button className="recordHit" title="定位到聊天中的原消息" onClick={() => go(m.seq)}>
                      <span className="recordName">
                        {m.event ? '群动态' : owner?.name || '已离群成员'}
                        <time>{stamp(m.created)}</time>
                        {!!m.star && <Star size={12} fill="currentColor" />}
                        <Crosshair size={14} />
                      </span>
                      {m.body && <span className="recordText">{mark(m.body, q)}</span>}
                      {!!m.pic &&
                        (m.picAlt ? (
                          <span className="recordPhotoTip">{mark(m.picAlt, q)}</span>
                        ) : (
                          !m.body && <span className="recordPhotoTip">[图片]</span>
                        ))}
                    </button>
                    {!!m.pic && (
                      <button
                        className="recordPicture"
                        title="查看原图"
                        onClick={() => dialog({ kind: 'image', picture: m.pic, pictureAlt: m.picAlt })}
                      >
                        <Photo src={m.pic} alt={m.picAlt} />
                      </button>
                    )}
                    {hrefs.map(url => (
                      <a key={url} href={url} target="_blank" rel="noopener noreferrer" title={url}>
                        <ExternalLink size={13} />
                        {new URL(url).host}
                      </a>
                    ))}
                    {!!m.material && (
                      <button
                        className="recordMaterial"
                        onClick={() =>
                          dialog({
                            kind: 'work',
                            room: room.id,
                            tab: 'records',
                            post: { ...m, room: room.id },
                          })
                        }
                      >
                        <FlaskConical size={13} />
                        查看协作资料
                      </button>
                    )}
                  </article>
                </React.Fragment>
              )
            })}
            {page?.more && next}
          </>
        )}
      </div>
      <footer>
        <span>
          {pending
            ? '查找中…'
            : page && page.total
              ? '已显示 ' + rows.length + ' / ' + page.total + ' 条'
              : '按 Enter 定位原消息'}
        </span>
        {active ? <button onClick={reset}>清除筛选</button> : <span>↑ ↓ 选择　Enter 定位</span>}
      </footer>
    </aside>
  )
}
