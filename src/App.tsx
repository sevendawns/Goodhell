import React, { useEffect, useState, useRef, useMemo, useCallback } from 'react'
import { createRoot } from 'react-dom/client'
import {
  MessageCircleMore,
  ContactRound,
  Star,
  Settings,
  Plus,
  Pin,
  UserPlus,
  UsersRound,
  ChevronRight,
  AudioLines,
  CloudOff,
  ChartNoAxesColumn,
  Microscope,
} from 'lucide-react'
import {
  api,
  err,
  pretty,
  preview,
  modelLabel,
  titleOf,
  useSearch,
  useUI,
  Avatar,
  RoomPic,
  Context,
  IconBtn,
  Popup,
  SearchBox,
  PersonRow,
  Layer,
  Empty,
  useRoomMenu,
  Results,
  type State,
  type Room,
  type Visit,
  groupSource,
  type Dialog,
  type Area,
  type MenuArgs,
  type Post,
  type MenuItem,
} from './lib'
import { ChatView } from './Chat'
import { Dialogs } from './Dialogs'
import '@fontsource-variable/noto-sans-sc'
import './style.css'

function App() {
  const [data, setData] = useState<State>()
  const [rev, setRev] = useState(0)
  const [offline, setOffline] = useState(false)
  const [current, setCurrent] = useState(
    () => new URLSearchParams(location.search).get('room') || localStorage.getItem('room') || '',
  )
  const [area, setArea] = useState<Area>('rooms')
  const [menuArgs, setMenu] = useState<MenuArgs>()
  const [dialogs, push] = useState<Dialog[]>([])
  const [ask, setAsk] = useState<{
    title: string
    text: string
    action: string
    tone?: 'primary'
    done: (answer: boolean) => void
  }>()
  const [records, findRecords] = useState<{ room: string; focus: number }>()
  const [jump, setJump] = useState<{ seq: number; version: number }>()
  const [notice, setNotice] = useState('')
  const [privateQuote, setPrivateQuote] = useState<Post>()
  const [handoff, setHandoff] = useState<Visit>()
  const [mobile, setMobile] = useState(() => new URLSearchParams(location.search).has('room'))
  const timeout = useRef(0)
  const inFlight = useRef<Promise<void> | null>(null)
  const queued = useRef<Promise<void> | null>(null)
  const toast = useCallback((s: string) => {
    setNotice(s)
    clearTimeout(timeout.current)
    timeout.current = window.setTimeout(() => setNotice(''), 3400)
  }, [])
  const refresh = useCallback(() => {
    // At most one read in flight and one trailing read. Mutations still await
    // a snapshot started after their write, even if a push is being handled.
    if (queued.current) return queued.current
    const run = (inFlight.current ?? Promise.resolve()).then(async () => {
      queued.current = null
      try {
        const state = await api<State>('state')
        setData(state)
        setRev(x => x + 1)
        setCurrent(id => (state.rooms.some(r => r.id === id) ? id : state.rooms[0]?.id || ''))
        setOffline(false)
      } catch {
        setOffline(true)
      }
    })
    queued.current = run
    inFlight.current = run
    return run
  }, [])
  useEffect(() => {
    void refresh()
    const events = new EventSource('/api/events')
    let timer = 0
    events.onmessage = () => {
      if (timer) return
      timer = window.setTimeout(() => {
        timer = 0
        void refresh()
      }, 75)
    }
    events.onerror = () => setOffline(true)
    const fallback = window.setInterval(() => {
      if (events.readyState !== 1) void refresh()
    }, 4000)
    return () => {
      events.close()
      clearTimeout(timer)
      clearInterval(fallback)
    }
  }, [])
  useEffect(() => {
    if (current) {
      localStorage.setItem('room', current)
      if (location.search) history.replaceState(null, '', location.pathname)
    }
  }, [current])
  useEffect(() => {
    if (!data) return
    const end = Math.min(...data.rooms.flatMap(r => Object.values(r.mutes || {})))
    if (!Number.isFinite(end)) return
    const timer = window.setTimeout(() => void refresh(), Math.max(80, end - Date.now() + 80))
    return () => window.clearTimeout(timer)
  }, [data, refresh])
  const people = useMemo(() => Object.fromEntries(data?.people.map(p => [p.id, p]) || []), [data])
  function navigate(id: string, seq?: number, opened?: Room) {
    const target = data?.rooms.find(r => r.id === id) ?? opened
    const source = data?.rooms.find(r => r.id === current)
    // This is a clue for "just now", never the scope of the member's memory.
    setHandoff(
      !seq && target?.kind === 'direct' && (opened || !target.unread)
        ? groupSource(source, target.members[0])
        : undefined,
    )
    push([])
    setMenu(undefined)
    setPrivateQuote(undefined)
    setArea('rooms')
    if (id !== current) findRecords(undefined)
    setCurrent(id)
    setMobile(true)
    setJump(seq ? { seq, version: Date.now() } : undefined)
  }
  async function mutate<T = any>(path: string, body: unknown): Promise<T> {
    const result = await api<T>(path, body)
    await refresh()
    return result
  }
  async function direct(id: string, origin?: Post) {
    try {
      const r = await mutate<Room>('rooms', { kind: 'direct', members: [id] })
      navigate(r.id, undefined, r)
      if (origin) setPrivateQuote(origin)
    } catch (e) {
      toast(err(e))
    }
  }
  function dialog(value: Dialog) {
    setMenu(undefined)
    if (value.kind === 'search' && value.room) {
      if (value.room !== current) navigate(value.room)
      setMobile(true)
      findRecords({ room: value.room, focus: Date.now() })
      return
    }
    push(stack => [...stack, value])
  }
  function dismiss() {
    push(stack => stack.slice(0, -1))
  }
  function menu(e: React.MouseEvent, items: MenuItem[], pointer = false) {
    e.stopPropagation()
    e.preventDefault()
    const rect = e.currentTarget.getBoundingClientRect()
    setMenu({ x: pointer ? e.clientX : rect.left, y: pointer ? e.clientY : rect.bottom + 6, items })
  }
  function confirm(title: string, text: string, action = '删除', tone?: 'primary') {
    return new Promise<boolean>(resolve =>
      setAsk({
        title,
        text,
        action,
        tone,
        done: yes => {
          setAsk(undefined)
          resolve(yes)
        },
      }),
    )
  }
  const layered = !!ask || dialogs.length > 0
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (menuArgs) setMenu(undefined)
        else if (ask) ask.done(false)
        else if (dialogs.length) dismiss()
        else if (records) findRecords(undefined)
        else if (document.activeElement?.tagName === 'TEXTAREA')
          (document.activeElement as HTMLElement).blur()
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'f' && !layered && current) {
        e.preventDefault()
        dialog({ kind: 'search', room: current })
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [dialogs, ask, menuArgs, current, records])
  const unread = data?.rooms.reduce((n, r) => n + r.unread, 0) || 0
  useEffect(() => {
    document.title = unread ? 'Goodhell (' + (unread > 99 ? '99+' : unread) + ')' : 'Goodhell'
  }, [unread])
  if (!data)
    return (
      <div className="welcome">
        <img width="60" src="/logo.svg" />
        <h2>Goodhell</h2>
        {offline ? '本机服务未连接，请重新启动 Goodhell。' : '正在打开会话…'}
      </div>
    )
  const room = data.rooms.find(r => r.id === current)
  return (
    <Context.Provider
      value={{
        data,
        current,
        area,
        setArea,
        dialog,
        dismiss,
        menu,
        confirm,
        toast,
        refresh,
        mutate,
        direct,
        navigate,
        people,
        revision: rev,
      }}
    >
      <main className={'app ' + (mobile && room ? 'onChat' : '')} inert={layered}>
        <nav className="rail">
          <button title="我的资料" className="myPic" onClick={() => dialog({ kind: 'me' })}>
            <Avatar v={people.me.avatar} size={41} />
            <i className="presence" />
          </button>
          <div className="railMain">
            <IconBtn
              icon={MessageCircleMore}
              title="消息"
              cls={'navBtn messageIcon ' + (area === 'rooms' ? 'active' : '')}
              size={25}
              onClick={() => setArea('rooms')}
            >
              {unread > 0 && <span className="dot" />}
            </IconBtn>
            <IconBtn
              icon={ContactRound}
              title="联系人"
              cls={'navBtn ' + (area === 'contacts' ? 'active' : '')}
              size={23}
              onClick={() => setArea('contacts')}
            />
            <IconBtn
              icon={Microscope}
              title="研究室"
              cls="navBtn"
              size={24}
              onClick={() => dialog({ kind: 'lab', room: room?.id })}
            />
            <IconBtn
              icon={Star}
              title="我的收藏"
              cls={'navBtn ' + (area === 'stars' ? 'active' : '')}
              size={23}
              onClick={() => setArea('stars')}
            />
          </div>
          <div className="railBottom">
            <IconBtn
              icon={ChartNoAxesColumn}
              title="用量统计"
              cls="navBtn"
              size={24}
              onClick={() => dialog({ kind: 'usage' })}
            />
            <IconBtn
              icon={AudioLines}
              title="模型连接"
              cls="navBtn"
              size={23}
              onClick={() => dialog({ kind: 'models' })}
            />
            <IconBtn
              icon={Settings}
              title="设置"
              cls="navBtn"
              size={22}
              onClick={() => dialog({ kind: 'settings' })}
            />
          </div>
        </nav>
        <Sidebar key={area} />
        {room ? (
          <ChatView
            key={room.id}
            room={room}
            back={() => {
              findRecords(undefined)
              setMobile(false)
            }}
            recordFocus={records?.room === room.id ? records.focus : undefined}
            closeRecords={() => findRecords(undefined)}
            jump={jump}
            initialQuote={privateQuote}
            initialGroup={handoff}
          />
        ) : (
          <div className="welcome">
            <img width={66} src="/logo.svg" />
            <h2>Goodhell</h2>
            <p>先认识一位新朋友吧</p>
            <button className="btn primary" onClick={() => dialog({ kind: 'person' })}>
              创建联系人
            </button>
          </div>
        )}
      </main>
      {dialogs.map((d, i) => (
        <div key={i} hidden={i !== dialogs.length - 1} inert={!!ask || i !== dialogs.length - 1}>
          <Dialogs d={d} />
        </div>
      ))}
      {menuArgs && <Popup options={menuArgs} close={() => setMenu(undefined)} />}
      {ask && (
        <Layer
          title={ask.title}
          cls={ask.tone ? 'ask ask-primary' : 'ask'}
          onClose={() => ask.done(false)}
          footer={
            <>
              <button className="btn" onClick={() => ask.done(false)}>
                取消
              </button>
              <button className={ask.tone ? 'btn primary' : 'btn dangerBtn'} onClick={() => ask.done(true)}>
                {ask.action}
              </button>
            </>
          }
        >
          <p>{ask.text}</p>
        </Layer>
      )}
      {offline && (
        <div className="offline">
          <CloudOff size={16} />
          本机服务已断开，正在重连…
        </div>
      )}
      {notice && (
        <div className="toast" role="status">
          {notice}
        </div>
      )}
    </Context.Provider>
  )
}
function RoomRow({ r, select }: { r: Room; select: () => void }) {
  const { current, people, menu } = useUI()
  const opts = useRoomMenu(r),
    m = r.last
  return (
    <button
      className={'roomRow ' + (current === r.id ? 'active' : '')}
      onClick={select}
      onContextMenu={e => menu(e, opts, true)}
    >
      <RoomPic room={r} />
      <span className="textPair">
        <span className="between">
          <b>{titleOf(r, people)}</b>
          <time>{pretty(m?.created || r.created)}</time>
        </span>
        <span className="between">
          <small>
            {m
              ? (!m.event && (r.kind === 'group' || m.sender === 'me')
                  ? (m.sender === 'me' ? '我' : people[m.sender]?.name) + '：'
                  : '') + preview(m)
              : '还没有消息'}
          </small>
          {r.unread > 0 ? (
            <em className="badge">{r.unread > 99 ? '99+' : r.unread}</em>
          ) : (
            !!r.pinned && <Pin className="pinned" size={13} />
          )}
        </span>
      </span>
    </button>
  )
}
function Sidebar() {
  const { data, people, area, menu, dialog, navigate } = useUI()
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState('all')
  const contacts = data.people.filter(p => p.id !== 'me')
  const match = (s: string) => s.toLowerCase().includes(q.trim().toLowerCase())
  const rooms = data.rooms.filter(r => (filter === 'all' || filter === r.kind) && match(titleOf(r, people)))
  const matches = contacts.filter(p => match(p.name + ' ' + p.bio + ' ' + p.topics))
  const found = useSearch(
    area === 'stars'
      ? 'search?star=1&q=' + encodeURIComponent(q)
      : q.trim() && area === 'rooms'
        ? 'search?q=' + encodeURIComponent(q.trim())
        : '',
  )
  const add = () => dialog({ kind: 'person' })
  const group = () => dialog({ kind: 'group' })
  return (
    <aside className="sidebar">
      <header className="sideHead">
        <h1>{{ rooms: '消息', contacts: '联系人', stars: '收藏' }[area]}</h1>
        {area === 'rooms' ? (
          <IconBtn
            icon={Plus}
            size={22}
            title="新建"
            cls="add"
            onClick={e =>
              menu(e, [
                { label: '创建群聊', icon: UsersRound, click: group },
                { label: '创建联系人', icon: UserPlus, click: add },
              ])
            }
          />
        ) : area === 'contacts' ? (
          <IconBtn icon={UserPlus} title="创建联系人" cls="add" onClick={add} />
        ) : null}
      </header>
      <div className="sideSearch">
        <SearchBox
          q={q}
          set={setQ}
          placeholder={
            area === 'rooms' ? '搜索会话、联系人或消息' : area === 'stars' ? '搜索收藏' : '搜索联系人'
          }
        />
      </div>
      {area === 'rooms' && !q && (
        <div className="filters">
          {Object.entries({ all: '全部', group: '群聊', direct: '私聊' }).map(([k, v]) => (
            <button key={k} className={filter === k ? 'chosen' : ''} onClick={() => setFilter(k)}>
              {v}
            </button>
          ))}
        </div>
      )}
      <div className="scroll sideList">
        {area === 'rooms' && (
          <>
            {q && !!rooms.length && <div className="category">会话</div>}
            {rooms.map(r => (
              <RoomRow
                key={r.id}
                r={r}
                select={() => {
                  setQ('')
                  navigate(r.id)
                }}
              />
            ))}
            {!rooms.length && !q && (
              <Empty>
                暂时没有{filter === 'direct' ? '私聊' : '会话'}
                <button className="link" onClick={filter === 'direct' ? add : group}>
                  {filter === 'direct' ? '创建联系人' : '创建群聊'}
                </button>
              </Empty>
            )}
          </>
        )}
        {(area === 'contacts' || (q && area === 'rooms')) && (
          <>
            {!!matches.length && <div className="category">联系人 · {matches.length}</div>}
            {matches.map(p => (
              <PersonRow
                key={p.id}
                p={p}
                action={() => dialog({ kind: 'profile', person: p.id })}
                sub={p.bio || modelLabel(p)}
              >
                <ChevronRight size={16} />
              </PersonRow>
            ))}
            {area === 'contacts' && !matches.length && <Empty>没有找到联系人</Empty>}
          </>
        )}
        {(area === 'stars' || (q && area === 'rooms')) && (
          <>
            {area === 'rooms' && !!found.length && <div className="category">聊天记录</div>}
            <Results
              posts={found}
              go={p => {
                setQ('')
                navigate(p.room, p.seq)
              }}
            />
            {!found.length && (area === 'stars' || (!rooms.length && !matches.length)) && (
              <Empty>{q ? '没有匹配的内容' : '右键消息，收藏喜欢的片段'}</Empty>
            )}
          </>
        )}
      </div>
    </aside>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
