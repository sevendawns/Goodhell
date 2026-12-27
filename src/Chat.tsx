import React, { useState, useRef, useEffect, useLayoutEffect } from 'react'
import { MessageRecords } from './MessageRecords'
import { mentionParts } from './mentions.mjs'
import {
  Plus,
  ArrowLeft,
  Search,
  Ellipsis,
  PanelRight,
  UsersRound,
  MessageCircle,
  ChevronRight,
  ChevronDown,
  Megaphone,
  BookOpen,
  Link2,
  Smile,
  Image as ImageIcon,
  AtSign,
  SendHorizontal,
  CornerUpLeft,
  Star,
  Copy,
  Trash2,
  Play,
  Pause,
  Square,
  ShieldCheck,
  VolumeX,
  AudioLines,
  Crown,
  Settings,
  MessagesSquare,
  X,
  ArrowDown,
  AlertCircle,
  Pencil,
  UserRoundPlus,
  Activity,
  FlaskConical,
  LoaderCircle,
} from 'lucide-react'
import {
  api,
  err,
  pretty,
  clock,
  titleOf,
  useUI,
  preview,
  IconBtn,
  SearchBox,
  Avatar,
  Photo,
  Empty,
  Privacy,
  modeLabels,
  modelLabel,
  providers,
  upload,
  day,
  type Room,
  type Visit,
  type Post,
  type Job,
  type MenuItem,
  useRoomMenu,
} from './lib'

export function ChatView({
  room: r,
  back,
  jump,
  recordFocus,
  closeRecords,
  initialQuote,
  initialGroup,
}: {
  initialGroup?: Visit
  recordFocus?: number
  closeRecords: () => void
  initialQuote?: Post
  room: Room
  back: () => void
  jump?: { seq: number; version: number }
}) {
  const ui = useUI()
  const { data, dialog, people, menu, mutate, toast, revision } = ui
  const group = r.kind === 'group'
  const [panel, setPanel] = useState(
    () =>
      innerWidth >= 1110 &&
      (localStorage.getItem(group ? 'groupPanel' : 'personPanel') ?? (group ? '1' : '0')) === '1',
  )
  useEffect(() => {
    const mq = matchMedia('(min-width:1110px)')
    const resize = () =>
      setPanel(
        mq.matches &&
          (localStorage.getItem(group ? 'groupPanel' : 'personPanel') ?? (group ? '1' : '0')) === '1',
      )
    mq.addEventListener('change', resize)
    return () => mq.removeEventListener('change', resize)
  }, [group])
  const [history, setHistory] = useState<Post[]>([])
  const [historyError, setHistoryError] = useState(false)
  const [ready, setReady] = useState(false)
  const [more, setMore] = useState(false)
  const [newer, setNewer] = useState(false)
  const [tail, goTail] = useState(0)
  const anchored = useRef(0)
  const jumpTimer = useRef(0)
  useEffect(() => () => clearTimeout(jumpTimer.current), [])
  const [quote, setQuote] = useState<Post | undefined>(initialQuote)
  useEffect(() => {
    if (initialQuote) {
      setQuote(initialQuote)
      editor.current?.focus()
    }
  }, [initialQuote])
  const [down, setDown] = useState(false)
  const [focusSeq, setFocus] = useState(0)
  const scroller = useRef<HTMLDivElement>(null)
  const recent = useRef(true)
  const cursor = useRef(0),
    version = useRef(0),
    oldHeight = useRef(0),
    lastJump = useRef(0)
  const editor = useRef<HTMLTextAreaElement>(null)
  // Buttons must always act on the latest desktop state. Changes to a
  // different room, a job or a menu need not redraw 90 old bubbles.
  const currentUI = useRef(ui)
  useLayoutEffect(() => {
    currentUI.current = ui
  }, [ui])
  const actions = React.useMemo<BubbleActions>(
    () => ({
      menu: (...args) => currentUI.current.menu(...args),
      dialog: value => currentUI.current.dialog(value),
      direct: (...args) => currentUI.current.direct(...args),
      confirm: (...args) => currentUI.current.confirm(...args),
      toast: value => currentUI.current.toast(value),
      mutate: (...args) => currentUI.current.mutate(...args),
      navigate: (...args) => currentUI.current.navigate(...args),
      jump: seq => setRequest({ seq, version: Date.now() }),
      reply: m => {
        setQuote(m)
        editor.current?.focus()
      },
    }),
    [],
  )
  const displayKey = JSON.stringify([
    day(Date.now()),
    r.id,
    r.kind,
    r.labTopic,
    r.members,
    r.admins,
    Object.values(people).map(p => [p.id, p.name, p.avatar, p.bio]),
  ])
  const display = React.useMemo<BubbleDisplay>(() => ({ r, people }), [displayKey])
  const [request, setRequest] = useState(jump)
  const [loading, setLoading] = useState(false)
  const job = data.jobs[r.id] || {}
  const opts = useRoomMenu(r)
  const partner = people[r.members[0]]
  const activeJump = jump && (!request || jump.version > request.version) ? jump : request
  const openPanel = () => {
    if (recordFocus) {
      closeRecords()
      if (panel) return
    }
    localStorage.setItem(group ? 'groupPanel' : 'personPanel', panel ? '0' : '1')
    setPanel(!panel)
  }
  function profile(p: string) {
    dialog(p === 'me' ? { kind: 'me' } : { kind: 'profile', person: p, room: r.id })
  }
  function toBottom() {
    if (anchored.current) {
      anchored.current = 0
      cursor.current = 0
      recent.current = true
      goTail(n => n + 1)
    }
    const el = scroller.current
    if (el) {
      el.scrollTop = el.scrollHeight
      setDown(false)
      recent.current = true
    }
  }
  function scrollCheck() {
    const el = scroller.current!
    recent.current = el.scrollHeight - el.scrollTop - el.clientHeight < 100
    setDown(!recent.current || !!anchored.current)
  }
  useEffect(() => {
    let current = true
    const marker = ++version.current
    async function load() {
      const base = 'history?room=' + r.id + '&limit='
      const jumping = activeJump && activeJump.version > lastJump.current
      if (jumping) {
        anchored.current = activeJump.seq
        oldHeight.current = 0
        recent.current = false
      }
      const n = anchored.current
      // At the live tail keep just one page. Otherwise every single incoming
      // post would shift the boundary by one, fetch 90 more and retain them
      // until the entire room had been reloaded. Preserve explicit scrollback.
      const atTail = () => !n && recent.current && !oldHeight.current && !loading
      const count = n || atTail() ? 90 : Math.max(90, Math.min(500, history.length))
      let { messages, more, newer } = await api<{ messages: Post[]; more: boolean; newer?: boolean }>(
        base + count + (n ? '&around=' + n : ''),
      )
      const min = jumping || atTail() ? 0 : cursor.current
      const max = jumping ? 0 : n ? history.at(-1)?.seq : 0
      while (current && more && min && messages[0]?.seq > min) {
        const older = await api(base + '90&before=' + messages[0].seq)
        messages = [...older.messages, ...messages]
        more = older.more
      }
      while (current && newer && max && messages.length && messages[messages.length - 1].seq < max) {
        const next = await api(base + '90&after=' + messages[messages.length - 1].seq)
        messages = [...messages, ...next.messages]
        newer = next.newer && !!next.messages.length
      }
      if (!current || marker !== version.current) return
      if (!newer) anchored.current = 0
      setNewer(!!newer)
      cursor.current = messages[0]?.seq || 0
      setHistory(previous => {
        if (!previous.length) return messages
        const known = new Map(previous.map(post => [post.seq, post]))
        return messages.map(post => {
          const old = known.get(post.seq)
          // Posts are JSON wire records. Include quote visibility, receipts,
          // work and links, even when the text and sequence didn't change.
          return old && JSON.stringify(old) === JSON.stringify(post) ? old : post
        })
      })
      setHistoryError(false)
      setMore(more)
      setReady(true)
    }
    load().catch(e => {
      if (current) {
        setHistoryError(true)
        if (anchored.current) {
          anchored.current = 0
          if (activeJump) lastJump.current = activeJump.version
          cursor.current = 0
          recent.current = true
          goTail(n => n + 1)
        }
        toast(err(e))
      }
    })
    return () => {
      current = false
    }
  }, [historyError || !r.historyVersion ? revision : r.historyVersion, activeJump, tail])
  const latestSeq = history.at(-1)?.seq
  useEffect(() => {
    const view = scroller.current
    const latest = view?.querySelector('[data-seq="' + latestSeq + '"]')
    if (newer || !latestSeq || latestSeq <= r.seen || !view || !latest) return
    let visible = false,
      issued = false
    function read() {
      // Windows can keep an unfocused Edge app visible behind another window.
      if (document.hidden || !document.hasFocus() || !visible || issued) return
      issued = true
      void api('rooms/read', { id: r.id, seq: latestSeq }).catch(() => {
        issued = false
      })
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        visible =
          entry.isIntersecting && entry.intersectionRect.height > 0 && entry.intersectionRect.width > 0
        read()
      },
      { root: view },
    )
    observer.observe(latest)
    document.addEventListener('visibilitychange', read)
    window.addEventListener('focus', read)
    return () => {
      observer.disconnect()
      document.removeEventListener('visibilitychange', read)
      window.removeEventListener('focus', read)
    }
  }, [r.id, latestSeq, r.seen, newer])
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el || !ready) return
    if (activeJump && activeJump.version > lastJump.current) {
      const target = el.querySelector('[data-seq="' + activeJump.seq + '"]')
      if (target) {
        lastJump.current = activeJump.version
        target.scrollIntoView({ block: 'center' })
        setFocus(activeJump.seq)
        window.clearTimeout(jumpTimer.current)
        jumpTimer.current = window.setTimeout(() => setFocus(0), 2300)
        scrollCheck()
      }
    } else if (oldHeight.current) {
      el.scrollTop += el.scrollHeight - oldHeight.current
      oldHeight.current = 0
    } else if (recent.current && !anchored.current) toBottom()
  }, [history, ready, job.active, activeJump])
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      if (recent.current && !anchored.current) toBottom()
    })
    observer.observe(scroller.current!)
    return () => observer.disconnect()
  }, [])
  async function earlier() {
    if (loading || !cursor.current) return
    setLoading(true)
    try {
      const before = cursor.current
      const older = await api('history?room=' + r.id + '&limit=100&before=' + before)
      if (before === cursor.current && scroller.current) {
        cursor.current = older.messages[0]?.seq || before
        oldHeight.current = scroller.current.scrollHeight
        setHistory(old => [...older.messages, ...old])
        setMore(older.more)
      }
    } catch (e) {
      toast(err(e))
    } finally {
      setLoading(false)
    }
  }
  async function later() {
    const after = history.at(-1)?.seq
    if (loading || !after || !anchored.current) return
    const n = anchored.current
    setLoading(true)
    try {
      const next = await api('history?room=' + r.id + '&limit=90&after=' + after)
      if (n !== anchored.current) return
      recent.current = false
      if (!next.newer) anchored.current = 0
      setHistory(old => [...old, ...next.messages.filter((x: Post) => x.seq > (old.at(-1)?.seq || 0))])
      setNewer(next.newer)
    } catch (e) {
      toast(err(e))
    } finally {
      setLoading(false)
    }
  }
  const sendTalk = (who?: string, stop = false, free = 0, retry = false, visit?: Visit) =>
    mutate('talk', { room: r.id, who, stop, free, retry, visit }).catch(e => toast(err(e)))
  const modes: MenuItem[] = (
    group ? (['natural', 'mention', 'pause'] as const) : (['natural', 'pause'] as const)
  ).map(k => ({
    label: modeLabels[k],
    icon: k === 'natural' ? MessagesSquare : k === 'mention' ? AtSign : Pause,
    active: k === r.mode,
    click: () => void mutate('rooms/update', { id: r.id, mode: k }).catch(e => toast(err(e))),
  }))
  if (group && r.mode === 'natural') {
    modes.push({
      label: r.followups
        ? Object.keys(r.followupOverrides || {}).length
          ? '自动接话 · 按成员设置'
          : '自动接话 · 每位最多 ' + r.followups + ' 次'
        : '自动接话 · 关闭',
      icon: Settings,
      click: () => dialog({ kind: 'room', room: r.id }),
    })
  }
  return (
    <section className={'conversation ' + (panel ? 'withPanel' : '')}>
      <header className="chatHeader">
        <IconBtn title="返回消息列表" icon={ArrowLeft} cls="back" onClick={back} />
        <button
          className="chatTitle"
          onClick={() =>
            group ? dialog({ kind: r.labTopic ? 'lab' : 'room', room: r.id }) : profile(partner.id)
          }
        >
          <h2>{titleOf(r, people)}</h2>
          {group ? (
            <span className="count">
              <UsersRound size={16} />
              {r.members.length + 1}
            </span>
          ) : (
            <Privacy />
          )}
        </button>
        <span className="spacer" />
        <button
          className={'workEntry ' + (job.project && job.active ? 'working' : '')}
          title={r.labTopic ? '打开研究课题' : '协作工作台'}
          onClick={() => dialog({ kind: r.labTopic ? 'lab' : 'work', room: r.id })}
        >
          <FlaskConical size={18} />
          <span>{r.labTopic ? '研究室' : '工作台'}</span>
        </button>
        <IconBtn title="行动中心" icon={Activity} onClick={() => dialog({ kind: 'agents', room: r.id })} />
        <IconBtn
          title="查找聊天记录"
          icon={Search}
          cls={recordFocus ? 'panelOn' : ''}
          onClick={() => (recordFocus ? closeRecords() : dialog({ kind: 'search', room: r.id }))}
        />
        {group && (
          <IconBtn
            title="添加群成员"
            icon={UserRoundPlus}
            onClick={() =>
              dialog({
                kind: r.labTopic ? 'lab' : 'invite',
                room: r.id,
                tab: r.labTopic ? 'members' : undefined,
              })
            }
          />
        )}
        <IconBtn
          title={panel && !recordFocus ? '收起侧栏' : '查看会话资料'}
          icon={PanelRight}
          onClick={openPanel}
          cls={panel && !recordFocus ? 'panelOn' : ''}
        />
        <IconBtn title="更多操作" icon={Ellipsis} size={23} onClick={e => menu(e, opts)} />
      </header>
      <div className="chatBody">
        <div className="chatColumn">
          <div className="timeline">
            <div className="scroll history" ref={scroller} onScroll={scrollCheck}>
              {more && (
                <button className="older" onClick={earlier}>
                  {loading ? '加载中…' : '查看更早的消息'}
                </button>
              )}
              {ready && !history.length && (
                <div className="firstChat">
                  <div className="firstFaces">
                    {r.members.slice(0, 4).map(id => (
                      <Avatar v={people[id].avatar} key={id} size={54} />
                    ))}
                  </div>
                  <h3>{group ? '和大家打个招呼吧' : '和' + partner.name + '的私聊'}</h3>
                  <p>
                    {group
                      ? r.mode === 'natural' && r.followups
                        ? '开个话题，大家可以顺着彼此的话聊下去。'
                        : '发一条消息，或用 @ 邀请指定成员发言。'
                      : '这里的对话与记忆，群里的其他人看不到。'}
                  </p>
                </div>
              )}
              {history.map((m, i) => {
                const prev = history[i - 1]
                const stamp =
                  !prev || m.created - prev.created >= 15 * 60000 || day(m.created) !== day(prev.created)
                const follow =
                  !stamp &&
                  !m.event &&
                  !prev.event &&
                  m.sender === prev.sender &&
                  m.model === prev.model &&
                  m.provider === prev.provider &&
                  m.created - prev.created < 120000
                return (
                  <React.Fragment key={m.seq}>
                    {stamp && <div className="stamp">{pretty(m.created, true)}</div>}
                    {m.event ? (
                      <div
                        data-seq={m.seq}
                        className={'groupEvent ' + (focusSeq === m.seq ? 'flash' : '')}
                        title={pretty(m.created, true)}
                      >
                        {m.event === 'work' ? (
                          <FlaskConical size={14} />
                        ) : m.event === 'notice' ? (
                          <Megaphone size={14} />
                        ) : m.event === 'members' ? (
                          <UsersRound size={14} />
                        ) : m.event === 'mute' ? (
                          <VolumeX size={14} />
                        ) : (
                          <ShieldCheck size={14} />
                        )}
                        <span>{m.body}</span>
                      </div>
                    ) : (
                      <Message
                        m={m}
                        display={display}
                        actions={actions}
                        follow={follow}
                        highlight={focusSeq === m.seq}
                      />
                    )}
                  </React.Fragment>
                )
              })}
              {newer && (
                <button className="older" onClick={later} disabled={loading}>
                  {loading ? '加载中…' : '查看后续消息'}
                </button>
              )}
              {!newer && job.limited && group && (
                <button
                  className="autoLimit"
                  title={
                    (job.limitedActors || [])
                      .map(
                        id =>
                          (people[id]?.name || '群成员') +
                          ' ' +
                          (r.followupOverrides?.[id] ?? r.followups) +
                          ' 次',
                      )
                      .join('、') + '。每人独立计数，发新消息后重新计算。'
                  }
                  onClick={() => dialog({ kind: 'room', room: r.id })}
                >
                  {job.limitedActors?.length
                    ? job.limitedActors
                        .slice(0, 2)
                        .map(id => people[id]?.name || '群成员')
                        .join('、') +
                      (job.limitedActors.length > 2 ? ' 等 ' + job.limitedActors.length + ' 人' : '')
                    : '有成员'}
                  已达个人接话上限 <span>调整设置</span>
                </button>
              )}
              {!newer &&
                job.errors?.map(({ who, error }, index) => (
                  <div className="problem" key={who || index}>
                    <AlertCircle size={16} />
                    <span>
                      {who ? people[who]?.name + ' · ' : ''}
                      {error}
                    </span>
                    {job.project || job.idle ? (
                      <button
                        onClick={() => dialog({ kind: 'work', room: r.id, tab: job.idle ? 'idle' : 'jobs' })}
                      >
                        工作台
                      </button>
                    ) : (
                      <button onClick={() => sendTalk(who, false, 0, true)}>重试</button>
                    )}
                    <button onClick={() => dialog({ kind: 'models', tab: who && people[who]?.provider })}>
                      模型设置
                    </button>
                    <IconBtn icon={X} title="忽略" size={15} onClick={() => sendTalk(undefined, true)} />
                  </div>
                ))}
            </div>
            {(down || newer) && (
              <button className="toBottom" onClick={toBottom}>
                <ArrowDown size={15} />
                回到底部
              </button>
            )}
          </div>
          <Composer
            r={r}
            job={job}
            editor={editor}
            quoted={quote}
            initialGroup={initialGroup}
            clear={() => setQuote(undefined)}
            toBottom={toBottom}
            sendTalk={sendTalk}
            modes={modes}
          />
        </div>
        {recordFocus && (
          <>
            <button aria-label="收起消息记录" className="sideBackdrop" onClick={closeRecords} />
            <MessageRecords
              room={r}
              focus={recordFocus}
              close={closeRecords}
              jump={seq => setRequest({ seq, version: Date.now() })}
            />
          </>
        )}
        {panel && !recordFocus && (
          <>
            <button aria-label="关闭资料侧栏" className="sideBackdrop" onClick={openPanel} />
            <Info r={r} profile={profile} close={openPanel} />
          </>
        )}
      </div>
    </section>
  )
}

type BubbleActions = Pick<
  ReturnType<typeof useUI>,
  'menu' | 'dialog' | 'direct' | 'mutate' | 'toast' | 'confirm' | 'navigate'
> & {
  jump: (seq: number) => void
  reply: (m: Post) => void
}
type BubbleDisplay = {
  people: Record<string, Pick<ReturnType<typeof useUI>['people'][string], 'id' | 'name' | 'avatar' | 'bio'>>
  r: Pick<Room, 'id' | 'kind' | 'labTopic' | 'members' | 'admins'>
}
const Message = React.memo(function Message({
  m,
  display,
  actions,
  follow,
  highlight,
}: {
  m: Post
  display: BubbleDisplay
  actions: BubbleActions
  follow: boolean
  highlight: boolean
}) {
  const { people, r } = display
  const { menu, dialog, direct, mutate, toast, confirm, navigate, jump } = actions
  const reply = () => actions.reply(m)
  const p = people[m.sender],
    me = m.sender === 'me',
    group = r.kind === 'group'
  const open = () => dialog(me ? { kind: 'me' } : { kind: 'profile', person: m.sender, room: r.id })
  const fav = async () => {
    try {
      await mutate('messages/update', { room: r.id, seq: m.seq, star: !m.star })
      toast(m.star ? '已取消收藏' : '已收藏')
    } catch (e) {
      toast(err(e))
    }
  }
  const legacy = !!m.pic && me && !m.sharePic && m.pic.startsWith('/files/')
  const details = (tab = 'related') => dialog({ kind: 'links', post: m, room: r.id, tab })
  const share = async () => {
    if (
      !(await confirm(
        '重新发送图片？',
        '这张旧图将作为一条新消息发送到当前会话。本会话中参与回复的 AI 可以看到它。',
        '重新发送',
      ))
    )
      return
    try {
      await mutate('send', { room: r.id, body: m.body, pic: m.pic, sharePic: true })
    } catch (e) {
      toast(err(e))
    }
  }
  const items: MenuItem[] = [
    ...(legacy ? [{ label: '重新发给 AI 看', icon: ImageIcon, click: share }] : []),
    { label: '引用回复', icon: CornerUpLeft, click: reply },
    ...(m.body
      ? [
          {
            label: '复制文字',
            icon: Copy,
            click: async () => {
              try {
                await navigator.clipboard.writeText(m.body)
                toast('已复制')
              } catch {
                toast('无法访问剪贴板')
              }
            },
          },
        ]
      : []),
    { label: m.star ? '取消收藏' : '收藏消息', icon: Star, click: fav },
    { label: '关联与勘误 · #' + m.seq, icon: Link2, click: () => details() },
    ...(!me && r.members.includes(m.sender)
      ? [{ label: '为什么记得', icon: BookOpen, click: () => details('why') }]
      : []),
    {
      label: '记住这条消息',
      icon: BookOpen,
      click: () =>
        dialog({ kind: 'memory', room: r.id, person: r.members.includes(p.id) ? p.id : undefined, post: m }),
    },
    ...(!me && group && !r.labTopic
      ? [{ label: '私下回复', icon: MessageCircle, click: () => direct(p.id, m) }]
      : []),
    {
      label: '删除消息',
      icon: Trash2,
      danger: true,
      click: async () => {
        if (await confirm('删除这条消息？', '这条消息及其直接生成的记忆也会移除。已发出的后续回复会保留。')) {
          try {
            await mutate('messages/update', { room: r.id, seq: m.seq, remove: true })
          } catch (e) {
            toast(err(e))
          }
        }
      },
    },
  ]
  return (
    <div
      className={'line ' + (me ? 'mine ' : '') + (follow ? 'follow ' : '') + (highlight ? 'flash' : '')}
      data-seq={m.seq}
    >
      {!follow ? (
        <button className="who" title={p.name} onClick={open}>
          <Avatar v={p.avatar} size={38} />
        </button>
      ) : (
        <span className="avatarSpace" />
      )}
      <div className="payload">
        {!me && (group || m.provider) && !follow && (
          <button className="sender" onClick={open}>
            {group && p.name}
            {group && r.admins.includes(p.id) && <span className="roleTag">管理员</span>}
            {group && p.bio && (
              <span className="senderBio" title={p.bio}>
                {p.bio}
              </span>
            )}
            {!group && m.provider && (
              <span className="messageEngine" title={providers[m.provider] + ' · ' + modelLabel(m)}>
                {modelLabel(m)}
              </span>
            )}
          </button>
        )}
        <div
          className="bubbleWrap"
          onContextMenu={e => {
            if (!window.getSelection()?.toString()) menu(e, items, true)
          }}
        >
          <div className="pieces">
            {m.pic && (
              <button
                className={'inlinePhoto' + (m.picAlt?.startsWith('表情 ') ? ' stickerPhoto' : '')}
                title={m.picAlt || '查看原图'}
                onClick={() => dialog({ kind: 'image', picture: m.pic, pictureAlt: m.picAlt })}
              >
                <Photo src={m.pic} alt={m.picAlt} />
              </button>
            )}
            {(m.body || m.quoted) && (
              <div className="bubble" title={pretty(m.created, true)}>
                {m.quoted && (
                  <button
                    className="quoted"
                    onClick={() =>
                      m.quoted!.room === r.id ? jump(m.quoted!.seq) : navigate(m.quoted!.room, m.quoted!.seq)
                    }
                  >
                    {m.quoted.origin ? '来自「' + m.quoted.origin + '」 · ' : ''}
                    {people[m.quoted.sender]?.name}：{preview(m.quoted)}
                  </button>
                )}
                <span>
                  {group
                    ? mentionParts(
                        m.body,
                        ['me', ...r.members].map(id => people[id]),
                      ).map((part, i) =>
                        part.id ? (
                          <span key={i} className={'ping ' + (part.id === 'me' ? 'mineTag' : '')}>
                            {part.text}
                          </span>
                        ) : (
                          part.text
                        ),
                      )
                    : m.body}
                </span>
              </div>
            )}
          </div>
          {!!m.star && <Star className="starred" size={14} fill="currentColor" />}
          <div className="hoverTools">
            <IconBtn icon={Ellipsis} size={17} title="消息操作" onClick={e => menu(e, items)} />
            <IconBtn icon={CornerUpLeft} size={16} title="引用回复" onClick={reply} />
            <time>{clock(m.created)}</time>
          </div>
        </div>
        {!!m.related?.length && (
          <div className="thread-cues">
            <button title={'查看关联与勘误 · #' + m.seq} onClick={() => details()}>
              <Link2 size={12} />#{m.seq}
            </button>
            {m.related.slice(0, 3).map(x => (
              <button
                key={x.seq}
                className={x.kind === '更正' || x.kind === '勘误线索' ? 'erratum' : ''}
                title={
                  x.by
                    ? (people[x.by]?.name || '旧成员') + ' 标注'
                    : '依据 #' + x.via + ' 的编号提示，点击回查原文'
                }
                onClick={() => jump(x.seq)}
              >
                {x.kind} #{x.seq}
              </button>
            ))}
            {m.related.length > 3 && <button onClick={() => details()}>更多</button>}
          </div>
        )}
        {(legacy || !!m.work?.length || ((group || me) && m.readCount != null)) && (
          <div className="receipts">
            {!!m.work?.length && (
              <button
                className="evidenceLink"
                onClick={() => dialog({ kind: 'work', room: r.id, tab: 'records', post: m })}
              >
                <FlaskConical size={12} />
                {m.work.some(x => x.phase === 'summary')
                  ? '协作汇总'
                  : m.work.some(x => x.phase === 'review')
                    ? '交叉复核'
                    : m.work.some(x => x.phase === 'study')
                      ? '研究记录'
                      : '工具记录'}
              </button>
            )}
            {legacy && (
              <>
                <span>旧图仅本机可见</span>
                <button className="reshare" onClick={share}>
                  重新发给 AI 看
                </button>
              </>
            )}
            {!legacy && m.readCount != null && (group || me) && (
              <span className="readCount" title="只统计已处理过这条消息的 AI 和已读的用户，发送者除外">
                {group ? m.readCount + ' 人已读' : m.readCount ? '已读' : '未读'}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  )
})
function Info({ r, profile, close }: { r: Room; profile: (id: string) => void; close: () => void }) {
  const { people, dialog, direct, menu } = useUI()
  const [q, setQ] = useState('')
  const group = r.kind === 'group',
    p = people[r.members[0]]
  const members = ['me', ...r.members]
    .map(id => people[id])
    .filter(p => p.name.toLowerCase().includes(q.trim().toLowerCase()))
  return (
    <aside className="info">
      <IconBtn icon={X} cls="closeInfo" title="收起资料" onClick={close} />
      {group ? (
        <>
          <section className="notice">
            <div className="infoHeading">
              <Megaphone size={17} />
              <h3>群公告</h3>
              <span className="spacer" />
              <IconBtn
                title={r.labTopic ? '调整方向' : '编辑群公告'}
                icon={Pencil}
                size={15}
                onClick={() =>
                  dialog({
                    kind: r.labTopic ? 'lab' : 'notice',
                    room: r.id,
                    tab: r.labTopic ? 'goal' : undefined,
                  })
                }
              />
            </div>
            <button
              className="noticeText"
              onClick={() =>
                dialog({
                  kind: r.labTopic ? 'lab' : 'notice',
                  room: r.id,
                  tab: r.labTopic ? 'goal' : undefined,
                })
              }
            >
              {r.notice || '还没有公告，点击添加'}
            </button>
          </section>
          <section className="memberSection">
            <div className="infoHeading">
              <h3>群成员</h3>
              <span className="amount">{r.members.length + 1}</span>
              <span className="spacer" />
              {!r.labTopic && (
                <IconBtn
                  title="管理员与禁言"
                  icon={ShieldCheck}
                  size={17}
                  onClick={() => dialog({ kind: 'roles', room: r.id })}
                />
              )}
              <IconBtn
                icon={Plus}
                title="邀请新成员"
                size={19}
                onClick={() =>
                  dialog({
                    kind: r.labTopic ? 'lab' : 'invite',
                    room: r.id,
                    tab: r.labTopic ? 'members' : undefined,
                  })
                }
              />
            </div>
            <SearchBox q={q} set={setQ} placeholder="搜索群成员" />
            <div className="roster scroll">
              {members.map(item => (
                <div
                  key={item.id}
                  className="member"
                  onContextMenu={e => {
                    if (item.id === 'me') return
                    menu(
                      e,
                      [
                        { label: '私聊', icon: MessageCircle, click: () => direct(item.id) },
                        {
                          label: '成员记忆',
                          icon: BookOpen,
                          click: () => dialog({ kind: 'notes', person: item.id, room: r.id }),
                        },
                        {
                          label: r.labTopic ? '课题成员' : '管理员与禁言',
                          icon: ShieldCheck,
                          click: () =>
                            dialog({
                              kind: r.labTopic ? 'lab' : 'roles',
                              room: r.id,
                              person: item.id,
                              tab: r.labTopic ? 'members' : undefined,
                            }),
                        },
                        {
                          label: '切换模型',
                          icon: AudioLines,
                          click: () => dialog({ kind: 'person', person: item.id, tab: 'model' }),
                        },
                      ],
                      true,
                    )
                  }}
                >
                  <button
                    className="memberFace"
                    onClick={() => profile(item.id)}
                    title={'资料 · ' + item.name}
                  >
                    <Avatar v={item.avatar} size={35} />
                  </button>
                  <div className="memberText">
                    <button onClick={() => profile(item.id)}>
                      {item.name}
                      {item.id === 'me' && item.name !== '我' && <small>（我）</small>}
                    </button>
                    {r.admins.includes(item.id) && <span className="roleTag">管理员</span>}
                    {r.mutes[item.id] > Date.now() && (
                      <span className="mutedTag" title={'禁言至 ' + pretty(r.mutes[item.id], true)}>
                        禁言中
                      </span>
                    )}
                  </div>
                  {item.id === 'me' ? (
                    <span className="owner" title="群主">
                      <Crown size={16} />
                    </span>
                  ) : (
                    <IconBtn
                      icon={MessageCircle}
                      title={'私聊' + item.name}
                      size={17}
                      onClick={() => direct(item.id)}
                    />
                  )}
                  <button
                    className={'memberBio' + (item.bio ? '' : ' blank')}
                    title={item.bio || '还没有签名'}
                    onClick={() => profile(item.id)}
                  >
                    {item.bio || '还没有签名'}
                  </button>
                </div>
              ))}
              {!members.length && <Empty>没有匹配的成员</Empty>}
            </div>
          </section>
        </>
      ) : (
        <section className="miniProfile">
          <Avatar v={p.avatar} size={68} />
          <h2>{p.name}</h2>
          {p.bio && <span>{p.bio}</span>}
          <button
            className="modelShortcut"
            title={'切换' + p.name + '的模型'}
            onClick={() => dialog({ kind: 'person', person: p.id, tab: 'model' })}
          >
            <span>{modelLabel(p)}</span>
            <ChevronDown size={12} />
          </button>
          <Privacy />
          <button className="btn" onClick={() => profile(p.id)}>
            查看资料
          </button>
        </section>
      )}
      <div className="infoLinks">
        <button onClick={() => dialog({ kind: 'notes', room: r.id, tab: 'growth' })}>
          <MessagesSquare size={17} />
          成长记录
          <ChevronRight size={15} />
        </button>
        <button onClick={() => dialog({ kind: 'notes', room: r.id })}>
          <BookOpen size={17} />
          {group ? '成员记忆' : '个人记忆'}
          <ChevronRight size={15} />
        </button>
        <button onClick={() => dialog({ kind: r.labTopic ? 'lab' : 'room', room: r.id })}>
          <Settings size={17} />
          {group ? '群聊设置' : '私聊设置'}
          <ChevronRight size={15} />
        </button>
      </div>
    </aside>
  )
}
const emojis = Array.from(
  '😀😄😁😂🤣🥹😊😇🥰😍😘😋😜🤪🤨🧐🤓😎🥳😏😒😔😢😭😤😡😱🤔🤫🫡😴🤭🙃🙂😅🫠😮🥺🫣🤯👍👏🤝🙏✌🤌🙌💪👀🫶🐱🐶🐼🌱🍃🌻🌙⭐🔥✨🍪🍉☕🍺🎉💡💙💛💯🎵',
)
function Composer({
  r,
  job,
  quoted,
  clear,
  editor,
  toBottom,
  sendTalk,
  modes,
  initialGroup,
}: {
  initialGroup?: Visit
  r: Room
  job: Job
  quoted?: Post
  clear: () => void
  editor: React.RefObject<HTMLTextAreaElement | null>
  toBottom: () => void
  sendTalk: (who?: string, stop?: boolean, free?: number, retry?: boolean, visit?: Visit) => void
  modes: MenuItem[]
}) {
  const { people, toast, menu, dialog, mutate, confirm } = useUI()
  async function freeChat(steps: number) {
    set('')
    const paid = r.members.some(id => !['local', 'local9'].includes(people[id].provider))
    if (
      paid &&
      !(await confirm(
        '开始自由聊天？',
        '成员会互相接话，最多发起 ' +
          steps +
          ' 次生成请求。群里有外部模型，可能消耗订阅或 API 额度。你随时可以发消息打断。',
        '开始',
      ))
    )
      return
    toBottom()
    sendTalk(undefined, false, steps)
  }
  const key = 'draft:' + r.id
  const group = r.kind === 'group'
  const visit = useRef(initialGroup)
  const [value, setValue] = useState(localStorage.getItem(key) || '')
  const [pic, setPic] = useState('')
  const [show, set] = useState('')
  const [mentionIndex, setMentionIndex] = useState(0)
  const [query, setQuery] = useState('')
  const mentioning = show === 'typed' || show === 'at'
  const choices = mentioning
    ? r.members.filter(id => people[id].name.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
    : r.members
  const activeIndex = choices.length ? Math.min(mentionIndex, choices.length - 1) : 0
  const menuList = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (mentioning)
      menuList.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [mentioning, activeIndex, query])
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null),
    box = useRef<HTMLDivElement>(null)
  function write(s: string) {
    setValue(s)
    if (s) localStorage.setItem(key, s)
    else localStorage.removeItem(key)
  }
  useEffect(() => {
    const outside = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) set('')
    }
    window.addEventListener('pointerdown', outside)
    return () => window.removeEventListener('pointerdown', outside)
  }, [])
  async function pick(file?: File) {
    if (!file) return
    setBusy(true)
    try {
      setPic(await upload(file))
    } catch (e) {
      toast(err(e))
    } finally {
      setBusy(false)
      if (input.current) input.current.value = ''
    }
  }
  const send = async () => {
    if (busy || (!value.trim() && !pic)) return
    setBusy(true)
    set('')
    try {
      toBottom()
      await mutate('send', {
        room: r.id,
        body: value,
        pic,
        sharePic: !!pic,
        quote: quoted?.seq ?? null,
        visit: visit.current,
      })
      visit.current = undefined
      write('')
      clear()
      setPic('')
      requestAnimationFrame(() => {
        editor.current?.focus()
        toBottom()
      })
    } catch (e) {
      toast(err(e))
    } finally {
      setBusy(false)
    }
  }
  function insert(s: string) {
    const t = editor.current!
    const point = t.selectionStart
    const off = show === 'typed' && /[@＠]/.test(value[point - query.length - 1] || '') ? query.length + 1 : 0
    const next = value.slice(0, point - off) + s + value.slice(t.selectionEnd)
    if (next.length > 4000) return
    write(next)
    set('')
    requestAnimationFrame(() => {
      t.focus()
      t.setSelectionRange(point - off + s.length, point - off + s.length)
    })
  }
  const ModeIcon = r.mode === 'natural' ? MessagesSquare : r.mode === 'pause' ? Pause : AtSign
  const enter = localStorage.getItem('sendKey') !== 'ctrl'
  return (
    <div
      ref={box}
      className="compose"
      onDragOver={e => e.preventDefault()}
      onDrop={e => {
        e.preventDefault()
        void pick(e.dataTransfer.files[0])
      }}
    >
      {show && (
        <div
          ref={menuList}
          id={mentioning ? 'mentions' : undefined}
          role={mentioning ? 'listbox' : undefined}
          aria-label={mentioning ? '提及成员列表' : undefined}
          className={'floating ' + (show === 'emoji' ? 'emojis' : 'mentionList')}
        >
          {show === 'emoji' ? (
            emojis.map(s => (
              <button key={s} onClick={() => insert(s)}>
                {s}
              </button>
            ))
          ) : (
            <>
              {show === 'talk' && (
                <>
                  <strong>自由聊天 · 可随时打断</strong>
                  {[6, 12].map(n => (
                    <button key={n} onClick={() => freeChat(n)}>
                      <MessagesSquare size={17} />
                      连续聊 {n} 次
                    </button>
                  ))}
                </>
              )}
              <strong>{show === 'talk' ? '邀请一位成员发言' : '点名回复'}</strong>
              {choices.map((id, i) => (
                <button
                  key={id}
                  id={'mention-' + id}
                  role={mentioning ? 'option' : undefined}
                  aria-selected={mentioning ? i === activeIndex : undefined}
                  onMouseMove={() => {
                    if (mentioning && i !== activeIndex) setMentionIndex(i)
                  }}
                  onMouseDown={e => e.preventDefault()}
                  disabled={show === 'talk' && r.mutes[id] > Date.now()}
                  onClick={() => {
                    if (show === 'talk') {
                      sendTalk(id)
                      set('')
                    } else insert('@' + people[id].name + ' ')
                  }}
                >
                  <Avatar v={people[id].avatar} size={26} />
                  <span>{people[id].name}</span>
                  {r.admins.includes(id) && <ShieldCheck size={14} />}
                  {r.mutes[id] > Date.now() && <small>禁言中</small>}
                </button>
              ))}
            </>
          )}
        </div>
      )}
      <div className="toolBar">
        <IconBtn icon={Smile} title="表情" onClick={() => set(show === 'emoji' ? '' : 'emoji')} />
        <IconBtn icon={ImageIcon} title="发送图片" onClick={() => input.current?.click()} />
        <input hidden type="file" accept="image/*" ref={input} onChange={e => pick(e.target.files?.[0])} />
        {group && (
          <IconBtn
            icon={AtSign}
            title="提及成员"
            onClick={() => {
              setQuery('')
              setMentionIndex(0)
              set(mentioning ? '' : 'at')
              editor.current?.focus()
            }}
          />
        )}
        <span className="split" />
        <IconBtn icon={BookOpen} title="查看记忆" onClick={() => dialog({ kind: 'notes', room: r.id })} />
        <span className="spacer" />
        {r.labTopic ? (
          <button className="mode" onClick={() => dialog({ kind: 'lab', room: r.id })}>
            <FlaskConical size={16} />
            {r.labState === 'running' ? '研究中' : r.labState === 'waiting' ? '等待进展' : '研究室 · 未运行'}
          </button>
        ) : job.active ? (
          <button className="stop" title="停止本次回复和后续接话" onClick={() => sendTalk(undefined, true)}>
            <Square size={12} fill="currentColor" />
            {job.progress} {job.idle ? '停止空闲行动' : job.project ? '暂停协作' : '停止回复'}
          </button>
        ) : (
          <button
            className="mode"
            title={
              group && r.mode === 'natural' && r.followups
                ? Object.keys(r.followupOverrides || {}).length
                  ? '自动接话已开启，按成员单独计数'
                  : '自动接话已开启，每位最多额外判断 ' + r.followups + ' 次'
                : '选择回复方式'
            }
            onClick={e => menu(e, modes)}
          >
            <ModeIcon size={16} />
            {modeLabels[r.mode]}
            <ChevronDown size={14} />
          </button>
        )}
      </div>
      {quoted && (
        <div className="replyStrip">
          <CornerUpLeft size={14} />
          <span>
            {quoted.room !== r.id ? '私下回复 · ' : ''}
            {people[quoted.sender].name}：{preview(quoted)}
          </span>
          <IconBtn title="取消引用" icon={X} size={14} onClick={clear} />
        </div>
      )}
      {pic && (
        <div className="photoHint">
          <ImageIcon size={14} />
          {group ? '发送后，本群 AI 可以看图' : '发送后，仅私聊对方可以看图'}
        </div>
      )}
      <div className="writingArea">
        {pic && (
          <div className="upload">
            <img src={pic} alt="待发送图片" />
            <IconBtn title="移除图片" icon={X} onClick={() => setPic('')} size={12} />
          </div>
        )}
        <textarea
          ref={editor}
          aria-controls={mentioning ? 'mentions' : undefined}
          aria-activedescendant={mentioning && choices.length ? 'mention-' + choices[activeIndex] : undefined}
          aria-autocomplete={group ? 'list' : undefined}
          onClick={() => {
            if (mentioning) set('')
          }}
          placeholder={
            r.labTopic && !['running', 'waiting'].includes(r.labState || '')
              ? '课题未运行，消息会保留，不会唤醒成员'
              : group
                ? '发消息，输入 @ 提及成员'
                : '发私信给' + people[r.members[0]].name
          }
          value={value}
          rows={2}
          maxLength={4000}
          readOnly={busy}
          onChange={e => {
            write(e.target.value)
            const trigger =
              group && e.target.value.slice(0, e.target.selectionStart).match(/[@＠]([^@＠\s]{0,24})$/u)
            const fragment = trigger ? trigger[1] : ''
            setMentionIndex(0)
            setQuery(fragment)
            set(
              trigger &&
                r.members.some(id =>
                  people[id].name.toLocaleLowerCase().includes(fragment.toLocaleLowerCase()),
                )
                ? 'typed'
                : '',
            )
          }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            if (mentioning && choices.length) {
              if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                e.preventDefault()
                setMentionIndex(
                  i =>
                    (Math.min(i, choices.length - 1) + (e.key === 'ArrowUp' ? -1 : 1) + choices.length) %
                    choices.length,
                )
                return
              }
              if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
                e.preventDefault()
                if (!e.repeat) insert('@' + people[choices[activeIndex]].name + ' ')
                return
              }
              if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') {
                set('')
                return
              }
            }
            if (e.key === 'Escape') {
              if (show) {
                e.preventDefault()
                e.stopPropagation()
                set('')
              } else clear()
              return
            }
            if (e.key === 'Enter' && !e.shiftKey && (enter || e.ctrlKey || e.metaKey)) {
              e.preventDefault()
              if (!e.repeat) void send()
            }
          }}
          onPaste={e => {
            if (e.clipboardData.files.length) {
              e.preventDefault()
              void pick(e.clipboardData.files[0])
            }
          }}
        />
      </div>
      <footer className="sendRow">
        {!r.labTopic && !job.active && (
          <div className="inviteGroup">
            <button
              onClick={() => {
                set('')
                toBottom()
                sendTalk(undefined, false, 0, false, visit.current)
                visit.current = undefined
              }}
              title={group ? '邀请群成员继续聊，不需要先发消息' : '请对方继续聊'}
            >
              <Play size={13} />
              {group ? '让大家聊聊' : '请对方接着说'}
            </button>
            {group && (
              <button
                onClick={() => set(show === 'talk' ? '' : 'talk')}
                aria-label="自由聊天与指定发言人"
                title="自由聊天与指定发言人"
              >
                <ChevronDown size={14} />
              </button>
            )}
          </div>
        )}
        <span className="spacer" />
        <span className="hint">{enter ? 'Shift + Enter 换行' : 'Ctrl + Enter 发送'}</span>
        <button className="send" aria-label="发送" disabled={busy || (!value.trim() && !pic)} onClick={send}>
          {busy ? <LoaderCircle className="spin" size={16} /> : <SendHorizontal size={16} />}发送
        </button>
      </footer>
    </div>
  )
}
