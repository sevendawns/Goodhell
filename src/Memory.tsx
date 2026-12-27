import { useEffect, useRef, useState } from 'react'
import { MemoryReviews, retentionTitle } from './MemoryReviews'
import { Search, Brain, BookOpen, ChevronRight, Pencil, Trash2, Undo2 } from 'lucide-react'
import {
  api,
  Avatar,
  Empty,
  err,
  IconBtn,
  Layer,
  pretty,
  preview,
  titleOf,
  useTask,
  useUI,
  type Room,
  type Post,
  type Note,
} from './lib'

export function Memory({
  r,
  person,
  post,
  firstTab,
}: {
  r?: Room
  person?: string
  post?: Post
  firstTab?: string
}) {
  const { data, people, toast, mutate, revision, dismiss, confirm, navigate } = useUI()
  const eligible = r ? r.members.filter(id => !post || r.joined[id] < post.seq) : person ? [person] : []
  const [chosen, choose] = useState(person || eligible[0])
  const owner = eligible.includes(chosen) ? chosen : eligible[0]
  const [lookup, setLookup] = useState(false)
  const [reviews, setReviews] = useState(firstTab === 'reviews' && !post)
  const [growth, showGrowth] = useState(firstTab === 'growth' && !post)
  const [all, setAll] = useState(!person && r?.kind === 'group')
  const [archive, setArchive] = useState(false)
  const [records, setRecords] = useState<Note[]>([])
  const [journey, setJourney] = useState<Note[]>([])
  const starter = post ? people[post.sender].name + '说「' + preview(post).slice(0, 490) + '」' : ''
  const [body, edit] = useState(starter)
  const [editing, setEditing] = useState<number>()
  const [onlyHere, setPrivate] = useState(r?.kind === 'direct')
  const { busy, run } = useTask()
  const input = useRef<HTMLTextAreaElement>(null)
  const initialEdit = useRef(firstTab?.startsWith('edit-') ? Number(firstTab.slice(5)) : 0)
  const rooms = new Map(data.rooms.map(x => [x.id, x]))
  const notes = records.filter(
    n =>
      n.owner === owner &&
      (n.kind === 'memory' || n.kind === 'event' || (n.kind === 'reflect' && !!n.archived)),
  )
  const current = notes.find(n => n.id === editing)
  const visible = notes.filter(n => !!n.archived === archive)
  const timeline = journey.filter(n => eligible.includes(n.owner) && (all || n.owner === owner))
  const section = post ? '记住这条消息' : growth ? '成长记录' : r?.kind === 'group' ? '成员记忆' : '个人记忆'
  useEffect(() => {
    if (!owner || lookup || reviews) return
    let live = true
    const path = growth ? 'growth?' + (r ? 'room=' + r.id : 'owner=' + owner) : 'notes?owner=' + owner
    api<Note[]>(path)
      .then(x => {
        if (!live) return
        ;(growth ? setJourney : setRecords)(x)
        if (initialEdit.current && !growth) {
          const n = x.find(
            n =>
              n.id === initialEdit.current &&
              n.owner === owner &&
              !n.archived &&
              ['memory', 'event'].includes(n.kind),
          )
          initialEdit.current = 0
          if (!n) {
            toast('这条记录已不可用。')
            return
          }
          setEditing(n.id)
          edit(n.body)
          setPrivate(!!n.localOnly)
          input.current?.focus()
        }
      })
      .catch(e => toast(err(e)))
    return () => {
      live = false
    }
  }, [growth, lookup, reviews, r?.id, owner, revision])
  function reset() {
    setEditing(undefined)
    edit(starter)
    setPrivate(r?.kind === 'direct')
  }
  async function submit() {
    if (editing && !current) return
    await mutate('notes', { room: r?.id, owner, body, id: editing, source: post?.seq, localOnly: onlyHere })
    toast(people[owner].name + ' 已记住')
    reset()
    setArchive(false)
    if (post) dismiss()
  }
  function source(n: Note) {
    const origin = n.room ? rooms.get(n.room) : null
    return origin
      ? origin.kind === 'group'
        ? origin.name
        : '与' + titleOf(origin, people) + '的私聊'
      : '个人记录'
  }
  function open(n: Note) {
    if (n.room && n.source) navigate(n.room, n.source)
  }
  function privacy(n: Note) {
    if (n.kind === 'profile' || n.kind === 'setting' || !n.room || rooms.get(n.room)?.kind !== 'direct')
      return null
    return (
      <button
        className="link scopeChange"
        title="切换这条记录的使用范围"
        onClick={() =>
          run(async () => {
            if (
              n.localOnly &&
              !(await confirm(
                '让这条记录跟随成员？',
                '之后这位成员在其他群里也能想起它。其他成员无法读取这份笔记，但本人可能在交谈中提起相关事情。',
                '允许跨会话',
              ))
            )
              return
            await mutate('notes', { owner: n.owner, id: n.id, localOnly: !n.localOnly })
            if (n.id === editing) setPrivate(!n.localOnly)
          })
        }
      >
        {n.localOnly ? '仅私聊' : '跨会话'}
      </button>
    )
  }
  function remove(n: Note) {
    return (
      <IconBtn
        icon={Trash2}
        size={15}
        disabled={busy}
        title={growth ? '移除这条记录' : '删除记忆'}
        onClick={() =>
          run(async () => {
            if (
              !(await confirm(
                growth ? '移除这条记录？' : '删除这条记忆？',
                n.kind === 'profile'
                  ? '只移除变更记录，不回退公开资料。'
                  : '会影响这位成员在其他会话的记忆。保留聊天原文和更早的记录。',
                '移除',
              ))
            )
              return
            await mutate('notes', { owner: n.owner, id: n.id, remove: true })
            if (editing === n.id) reset()
          })
        }
      />
    )
  }
  const group = r?.kind === 'group'
  return (
    <Layer title={section} cls="memory">
      {!owner ? (
        <Empty>当前成员入群时还看不到这条消息。</Empty>
      ) : (
        <>
          <div className="scope">
            <BookOpen size={16} />
            <span>
              记录跟着成员走。你能查看所有来源，其他 AI 看不到。标为「仅私聊」的记录只在原私聊中使用。
            </span>
          </div>
          {group && (
            <div className="peopleTabs">
              {growth && !lookup && (
                <button className={all ? 'selected' : ''} onClick={() => setAll(true)}>
                  全部
                </button>
              )}
              {eligible.map(id => (
                <button
                  className={id === owner && !(all && growth && !lookup) ? 'selected' : ''}
                  key={id}
                  onClick={() => {
                    setAll(false)
                    if (id !== owner) {
                      choose(id)
                      setRecords([])
                      setArchive(false)
                      reset()
                    }
                  }}
                >
                  <Avatar v={people[id].avatar} size={24} />
                  {people[id].name}
                </button>
              ))}
            </div>
          )}
          {!post && (
            <div className="tabs memoryTabs">
              <button
                className={!growth && !lookup && !reviews ? 'selected' : ''}
                onClick={() => {
                  setReviews(false)
                  setLookup(false)
                  showGrowth(false)
                }}
              >
                个人记忆
              </button>
              <button
                className={growth && !lookup && !reviews ? 'selected' : ''}
                onClick={() => {
                  setReviews(false)
                  setLookup(false)
                  showGrowth(true)
                }}
              >
                成长记录
              </button>
              <button
                className={reviews ? 'selected' : ''}
                onClick={() => {
                  setReviews(true)
                  setLookup(false)
                  showGrowth(false)
                  setAll(false)
                }}
              >
                记忆整理
              </button>
              <button
                className={lookup ? 'selected' : ''}
                onClick={() => {
                  setLookup(true)
                  setReviews(false)
                }}
              >
                语义检索
              </button>
            </div>
          )}
          {reviews ? (
            <MemoryReviews key={owner} owner={owner} />
          ) : lookup ? (
            <Recall key={owner} owner={owner} r={r} />
          ) : growth ? (
            <div className="growthList">
              <p className="subtle">各群和私聊里的变化都在这里。关系是单向的，同一项沿用最近的看法。</p>
              {timeline.map(n => {
                const previous =
                  !['event', 'diary', 'commitment', 'todo', 'profile', 'reflect'].includes(n.kind) &&
                  timeline.find(
                    o =>
                      o.owner === n.owner &&
                      o.kind === n.kind &&
                      o.target === n.target &&
                      o.localOnly === n.localOnly,
                  )?.id !== n.id
                const title = {
                  diary: '私人日记',
                  commitment: '承诺',
                  todo: '待办',
                  values: '价值观',
                  goal: '长期目标',
                  reflect: '反思',
                  self: '自我描述',
                  relation: '对' + (people[n.target || '']?.name || '成员') + '的印象',
                  event: '想记住的事',
                  profile: '资料更新',
                  setting: '补充设定',
                  memory: '个人记忆',
                }[n.kind]
                return (
                  <article key={n.id} className={'growthItem ' + n.kind + (previous ? ' previous' : '')}>
                    <header>
                      <Avatar v={people[n.owner].avatar} size={23} />
                      <span>
                        {people[n.owner].name} · {title}
                      </span>
                      {previous && <small>曾经</small>}
                      <span className="spacer" />
                      <time>{pretty(n.created, true)}</time>
                      {remove(n)}
                    </header>
                    <p>{n.body || (n.kind === 'relation' ? '已放下之前的印象' : '已清空' + title)}</p>
                    <div className="recordMeta">
                      <small title={source(n)}>{source(n)}</small>
                      {!!(n.room && n.source) && (
                        <button className="link" onClick={() => open(n)}>
                          查看当时的发言
                          <ChevronRight size={13} />
                        </button>
                      )}
                      {privacy(n)}
                    </div>
                  </article>
                )
              })}
              {!timeline.length && <Empty>还没有新的记录。成员可以在有新想法时自己写下。</Empty>}
            </div>
          ) : (
            <>
              {!archive && (
                <>
                  <label className="field">
                    <b>
                      {editing ? '修改记忆' : '让' + people[owner].name + '记住'}
                      <span>{body.length} / 550</span>
                    </b>
                    <textarea
                      ref={input}
                      rows={3}
                      maxLength={550}
                      value={body}
                      onChange={e => edit(e.target.value)}
                      placeholder="例如，我喝咖啡从不加糖。"
                    />
                  </label>
                  <div className="memoryBar">
                    {(current
                      ? current.room && rooms.get(current.room)?.kind === 'direct'
                      : r?.kind === 'direct') && (
                      <label className="localChoice">
                        <input
                          type="checkbox"
                          checked={onlyHere}
                          onChange={e => setPrivate(e.target.checked)}
                        />
                        仅用于这段私聊
                      </label>
                    )}
                    {editing && (
                      <button onClick={reset} className="link dim">
                        取消修改
                      </button>
                    )}
                    <button
                      className="btn primary"
                      disabled={busy || !body.trim() || !!(editing && !current)}
                      onClick={() => run(submit)}
                    >
                      {editing ? '保存修改' : '记住'}
                    </button>
                  </div>
                </>
              )}
              {!post && (
                <>
                  <div className="groupLabel">
                    {archive ? '已搁置' : '已记住'} · {visible.length}
                    {(archive || notes.some(n => n.archived)) && (
                      <button
                        className="link"
                        onClick={() => {
                          reset()
                          setArchive(!archive)
                        }}
                      >
                        {archive ? '返回记忆' : '已搁置的记忆'}
                      </button>
                    )}
                  </div>
                  {visible.map(n => (
                    <div className="note" key={n.id}>
                      {n.retention && retentionTitle[n.retention] && (
                        <small className="memoryStatus">{retentionTitle[n.retention]}</small>
                      )}
                      {!!n.inactive && (
                        <small className="memoryStatus">{n.quiet ? '已暂停自动回忆' : '来源暂停中'}</small>
                      )}
                      <p>{n.body}</p>
                      <div className="recordMeta">
                        <small>{pretty(n.created, true)}</small>
                        {n.source && n.room ? (
                          <button className="link" title={'跳转至' + source(n)} onClick={() => open(n)}>
                            {source(n)}
                            <ChevronRight size={13} />
                          </button>
                        ) : (
                          <small>{source(n)}</small>
                        )}
                        {!archive && privacy(n)}
                        {!archive && (!n.inactive || !!n.quiet) && (
                          <button
                            className="link"
                            title="仅关闭这条记录及关联来源的自动召回。保留原话，仍可主动查询。"
                            disabled={busy}
                            onClick={() =>
                              run(async () => {
                                await mutate('notes', { owner: n.owner, id: n.id, quiet: !n.quiet })
                                toast(n.quiet ? '已撤销暂停' : '已暂停自动回忆，保留记忆和原话，仍可主动查询')
                              })
                            }
                          >
                            {n.quiet ? '恢复自动回忆' : '暂停自动回忆'}
                          </button>
                        )}
                        <span className="spacer" />
                        {archive ? (
                          <IconBtn
                            title="恢复记忆"
                            icon={Undo2}
                            size={16}
                            onClick={() =>
                              run(async () => {
                                await mutate('notes', { id: n.id, owner, restore: true })
                                toast('已恢复记忆')
                              })
                            }
                          />
                        ) : (
                          <IconBtn
                            title="编辑记忆"
                            icon={Pencil}
                            size={16}
                            onClick={() => {
                              setEditing(n.id)
                              edit(n.body)
                              setPrivate(!!n.localOnly)
                              input.current?.focus()
                            }}
                          />
                        )}
                        {remove(n)}
                      </div>
                    </div>
                  ))}
                  {!visible.length && (
                    <Empty>
                      {archive ? '没有搁置的记忆。' : '还没有记忆。成员可以自己记录喜好、约定和想记住的事。'}
                    </Empty>
                  )}
                </>
              )}
            </>
          )}
        </>
      )}
    </Layer>
  )
}
type Hit = {
  retention?: string
  body: string
  id: number
  author?: string
  kind: string
  created: number
  source: number | null
  room: string | null
  localOnly?: number
  target?: string
}
type FindResult = { mode: string; results: Hit[] }
function Recall({ owner, r }: { owner: string; r?: Room }) {
  const { data, people, navigate } = useUI()
  const rooms = data.rooms.filter(x => x.members.includes(owner))
  const [room, setRoom] = useState(r?.id || rooms[0]?.id || '')
  const [mode, setMode] = useState<'recall' | 'history'>('recall')
  const [text, setText] = useState('')
  const [list, setList] = useState<FindResult>()
  const { run, busy } = useTask()
  const names: Record<string, string> = {
    self: '自我描述',
    relation: '关系',
    event: '经历',
    profile: '资料更新',
    setting: '补充设定',
    memory: '个人记忆',
    reflect: '反思',
    goal: '长期目标',
    values: '价值观',
  }
  const context = rooms.find(x => x.id === room)
  async function submit() {
    if ((!room && mode === 'history') || !text.trim()) return
    setList(undefined)
    setList(
      await api<FindResult>('memory/search', { owner, room: room || undefined, kind: mode, query: text }),
    )
  }
  return (
    <div className="recall">
      <div className="recallBar">
        <select
          aria-label="检索内容"
          disabled={busy}
          value={mode}
          onChange={e => {
            setMode(e.target.value === 'history' ? 'history' : 'recall')
            setList(undefined)
          }}
        >
          <option value="recall">个人记录</option>
          <option value="history" disabled={!rooms.length}>
            历史聊天
          </option>
        </select>
        {!!rooms.length && (
          <select
            aria-label="从这个会话回忆"
            disabled={busy}
            value={room}
            onChange={e => {
              setRoom(e.target.value)
              setList(undefined)
            }}
          >
            {rooms.map(x => (
              <option key={x.id} value={x.id}>
                {x.kind === 'group' ? '群聊 · ' + x.name : '私聊 · ' + people[owner].name}
              </option>
            ))}
          </select>
        )}
      </div>
      <form
        className="recallForm"
        onSubmit={e => {
          e.preventDefault()
          run(submit)
        }}
      >
        <label>
          <Search size={17} />
          <input
            autoFocus
            disabled={busy}
            aria-label="想回忆什么"
            placeholder="试试「上次我们决定去哪里」"
            value={text}
            maxLength={300}
            onChange={e => {
              setText(e.target.value)
              setList(undefined)
            }}
          />
        </label>
        <button type="submit" className="btn primary" disabled={busy || !text.trim()}>
          {busy ? '检索中…' : '检索'}
        </button>
      </form>
      <p className="recallHelp">
        <Brain size={16} />
        <span>
          从 {people[owner].name} 的视角，在本机{list?.mode === 'keyword' ? '按关键词' : '按语义'}查找
          {mode === 'history'
            ? '当前会话中加入后可见的发言。'
            : context?.kind === 'direct'
              ? '自己的跨会话记录和这次私聊的专属记录。'
              : '自己的跨会话记录，不含仅限私聊的内容。'}
        </span>
      </p>
      {list?.results.map(h => {
        const origin = data.rooms.find(x => x.id === h.room)
        const label = origin ? (origin.kind === 'group' ? origin.name : '私聊') : '个人记录'
        return (
          <article className="recallHit" key={h.id}>
            <header>
              <b>
                {h.author || names[h.kind]}
                {h.retention && retentionTitle[h.retention] && ' · ' + retentionTitle[h.retention]}
                {h.target ? ' · ' + (people[h.target]?.name || '旧成员') : ''}
              </b>
              <time>{pretty(h.created, true)}</time>
            </header>
            <p>{h.body}</p>
            <footer>
              {label}
              {!!h.localOnly ? ' · 仅私聊' : ''}
              {origin && !!h.source && (
                <button className="link" onClick={() => navigate(origin.id, h.source!)}>
                  查看原话 <ChevronRight size={13} />
                </button>
              )}
            </footer>
          </article>
        )
      })}
      {list && !list.results.length && <Empty>没有找到相关记录，可以换一种说法。</Empty>}
    </div>
  )
}
