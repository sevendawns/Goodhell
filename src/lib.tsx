import {
  createContext,
  useContext,
  useState,
  useEffect,
  useRef,
  useLayoutEffect,
  type ReactNode,
  type MouseEvent,
} from 'react'
import { createPortal } from 'react-dom'
import {
  X,
  Search,
  Check,
  ChevronDown,
  Pin,
  PinOff,
  MessageSquare,
  BookOpen,
  Settings,
  Trash2,
  Orbit,
  Sparkle,
  type LucideIcon,
} from 'lucide-react'
export type AgentPolicy = {
  reasoning?: {
    provider: string
    model: string
    chat?: string
    idle?: string
    quick?: string
    research?: string
    review?: string
  }
  mode: 'native' | 'light'
  paused: boolean
  steps: number
  seconds: number
  requests: number
  cents: number
  dailyCents: number
  settleFlash?: boolean
  disabled: string[]
}
export type Person = {
  control?: AgentPolicy
  original?: string
  id: string
  ties?: Record<string, string>
  name: string
  avatar: string
  bio: string
  setting?: string
  prompt: string
  topics: string
  talk: number
  provider: string
  model: string
}
export type RelatedMessage = { seq: number; kind: string; by?: string; via?: number }
export type Post = {
  related?: RelatedMessage[]
  work?: { id: number; seq: number; kind: string; phase: string; ok: number; project: number | null }[]
  event?: string
  provider?: string
  model?: string
  seq: number
  room: string
  sender: string
  created: number
  body: string
  pic: string
  picAlt?: string
  sharePic?: number
  readCount?: number | null
  star: number
  quote: number | null
  quoted?: Post
  origin?: string
}
export type Note = {
  quiet?: number
  inactive?: number
  retention?: string
  kind:
    | 'self'
    | 'relation'
    | 'event'
    | 'memory'
    | 'profile'
    | 'setting'
    | 'values'
    | 'reflect'
    | 'goal'
    | 'diary'
    | 'todo'
    | 'commitment'
  localOnly: number
  archived: number
  target?: string
  id: number
  room: string | null
  owner: string
  body: string
  source: number | null
  created: number
}
export type Visit = { room: string; anchor: number; joined: number }
export function groupSource(r: Room | undefined, actor: string): Visit | undefined {
  if (
    r?.kind !== 'group' ||
    r.labStage === 'blind' ||
    !r.members.includes(actor) ||
    !r.last ||
    r.last.seq <= r.joined[actor]
  )
    return
  return { room: r.id, joined: r.joined[actor], anchor: r.last.seq }
}
export type Room = {
  historyVersion?: string
  labTopic?: number
  labState?: string
  labStage?: string
  web: number
  lab: number
  autonomy: 'off' | 'local' | 'subscription' | 'all'
  idleMinutes: number
  quietFrom: number
  quietTo: number
  nextIdle: number
  id: string
  name: string
  kind: 'group' | 'direct'
  members: string[]
  admins: string[]
  mutes: Record<string, number>
  joined: Record<string, number>
  notice: string
  mode: 'natural' | 'pause' | 'mention'
  turns: number
  followups: number
  followupOverrides?: Record<string, number>
  pinned: number
  last: Post | null
  seen: number
  unread: number
  created: number
}
export type Session = { status: string; sharing: boolean; name: string }
export type Job = {
  project?: number
  idle?: boolean
  active?: boolean
  limited?: boolean
  limitedActors?: string[]
  progress?: string
  errors?: { who?: string; error: string }[]
}
export type State = {
  taskbar: { available: boolean; enabled: boolean }
  agents: {
    adapters: Record<string, string>
    collaborationLimits: Pick<AgentPolicy, 'steps' | 'seconds' | 'requests'>
    available: Record<string, boolean>
    concurrency: number
    paused: boolean
  }
  people: Person[]
  rooms: Room[]
  jobs: Record<string, Job>
  models: {
    base: string
    keys: Record<string, boolean>
    local: boolean
    local9: boolean
    agy: boolean
    codex: boolean
    siwc?: boolean
    counts: { provider: string; total: number }[]
    limit: number
  }
}
export type Dialog = {
  kind:
    | 'group'
    | 'invite'
    | 'work'
    | 'lab'
    | 'agents'
    | 'usage'
    | 'edit'
    | 'roles'
    | 'profile'
    | 'room'
    | 'notes'
    | 'search'
    | 'models'
    | 'person'
    | 'image'
    | 'me'
    | 'notice'
    | 'settings'
    | 'memory'
    | 'links'
    | 'detail'
  person?: string
  room?: string
  post?: Post
  picture?: string
  pictureAlt?: string
  tab?: string
  onPerson?: (id: string) => void
}
export type Area = 'rooms' | 'contacts' | 'stars'
export type MenuItem = {
  label: string
  icon?: LucideIcon
  click: () => void
  danger?: boolean
  active?: boolean
}
export type MenuArgs = { x: number; y: number; items: MenuItem[] }
type UI = {
  data: State
  people: Record<string, Person>
  current: string
  dialog: (opts: Dialog) => void
  dismiss: () => void
  navigate: (id: string, seq?: number) => void
  direct: (id: string, origin?: Post) => void
  refresh: () => Promise<void>
  toast: (value: string) => void
  menu: (e: MouseEvent, items: MenuItem[], atPointer?: boolean) => void
  confirm: (title: string, text: string, action?: string, tone?: 'primary') => Promise<boolean>
  mutate: <T = any>(path: string, body: unknown) => Promise<T>
  revision: number
  area: Area
  setArea: (a: Area) => void
}
export const Context = createContext<UI>(null!)
export const useUI = () => useContext(Context)
export const providers: { [key: string]: string } = {
  codex: 'OpenAI · ChatGPT 订阅',
  agy: 'Gemini / Claude 订阅',
  local9: '本机 · Qwen3.5 9B',
  local: '本机 · Qwen3 4B',
  chatgpt: 'ChatGPT 独立授权',
  openai: 'OpenAI API',
  gemini: 'Gemini API',
  anthropic: 'Claude API',
  deepseek: 'DeepSeek API',
  custom: '自定义兼容接口',
}
export function modelLabel(p: { provider?: string; model?: string }) {
  const id = p.model || ''
  if (p.provider === 'local9') return 'Qwen3.5 9B'
  if (p.provider === 'local') return 'Qwen3 4B'
  const title = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
  const gpt = id.match(/^gpt-([\d.]+)-([\w]+)$/i)
  if (gpt) return 'GPT-' + gpt[1] + ' ' + title(gpt[2])
  const gem = id.match(/^gemini-(?:4-)?([a-z]+)-(low|medium|high|xhigh)$/i)
  if (gem) return 'Gemini ' + title(gem[1]) + ' · ' + (gem[2] === 'xhigh' ? 'XHigh' : title(gem[2]))
  const claude = id.match(/^claude-(opus|sonnet|haiku)-(\d+)(?:[.-](\d+))?-(low|medium|high|xhigh|max)$/i)
  if (claude && p.provider === 'agy')
    return (
      'Claude ' +
      title(claude[1]) +
      ' ' +
      claude[2] +
      (claude[3] ? '.' + claude[3] : '') +
      ' · ' +
      (claude[4] === 'xhigh' ? 'XHigh' : title(claude[4]))
    )
  return id || providers[p.provider || ''] || ''
}
export const modeLabels = { natural: '自然聊天', pause: '暂停回复', mention: '仅点名回复' }
export const titleOf = (r: Room, p: Record<string, Person>) =>
  r.kind === 'direct' ? p[r.members[0]]?.name : r.name
export function preview(m: Post) {
  return (m.pic ? '[图片] ' : '') + m.body
}
// Constructing Intl formatters inside every bubble wastes most of the work
// when a long conversation is redrawn. Keep the same locale and precision.
const dayFormat = new Intl.DateTimeFormat('sv-SE')
const timeFormat = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
export const day = (t: number) => dayFormat.format(t)
export function clock(t: number) {
  return timeFormat.format(t)
}
export function pretty(t: number, withTime = false) {
  const d = new Date(t),
    n = new Date(),
    dateKey = day(t),
    today = dateKey === day(+n)
  n.setDate(n.getDate() - 1)
  const date = today
    ? '今天'
    : dateKey === day(+n)
      ? '昨天'
      : (d.getFullYear() === n.getFullYear() ? '' : d.getFullYear() + '年') +
        (d.getMonth() + 1) +
        '月' +
        d.getDate() +
        '日'
  return withTime ? date + ' ' + clock(t) : today ? clock(t) : date
}
export function err(e: unknown) {
  return e instanceof Error ? e.message : '操作失败，请重试。'
}
export async function api<T = any>(path: string, body?: unknown): Promise<T> {
  let res
  try {
    res = await fetch('/api/' + path, {
      headers: { 'X-Weizuo': '1', 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    })
  } catch {
    throw Error('连接已断开，请检查 Goodhell 是否在运行。')
  }
  const json = await res.json()
  if (!res.ok) throw Error(json.error || '操作失败')
  return json
}
export function Avatar({ v, size = 40, cls = '' }: { v: string; size?: number; cls?: string }) {
  const n = Number(v) || 0
  const sprite = v?.match(/^(meme|bot)([1-9]|1[0-6])$/)
  if (sprite) {
    const i = Number(sprite[2]) - 1
    const pos = (x: number) => ((25 * x + 0.3) * 100) / 75.6 + '%'
    return (
      <span
        className={'avatar ' + cls}
        data-avatar={v}
        style={{
          width: size,
          height: size,
          backgroundImage: 'url(/goodhell-' + (sprite[1] === 'meme' ? 'memes' : 'ai') + '.png)',
          backgroundSize: '409.84% auto',
          backgroundPosition: pos(i % 4) + ' ' + pos(Math.floor(i / 4)),
        }}
      />
    )
  }
  if (v === 'ai-gpt' || v === 'ai-gemini') {
    return (
      <span className={'avatar aiAvatar ' + v + ' ' + cls} style={{ width: size, height: size }}>
        {v === 'ai-gpt' ? (
          <Orbit size={Math.round(size * 0.65)} strokeWidth={1.9} />
        ) : (
          <Sparkle size={Math.round(size * 0.62)} fill="currentColor" strokeWidth={1.2} />
        )}
      </span>
    )
  }
  if (v?.startsWith('n')) {
    const [background, color] = [
      ['#dcecff', '#2b64ad'],
      ['#fbe8c1', '#8f5c25'],
      ['#d8f2ef', '#21736c'],
      ['#efe7ff', '#7553a7'],
      ['#fce3df', '#a7544e'],
      ['#dce5fb', '#4b619f'],
      ['#dcf2dd', '#417442'],
      ['#e5ebf1', '#526879'],
    ][Number(v[1]) || 0]
    return (
      <span
        className={'avatar initials ' + cls}
        style={{ width: size, height: size, fontSize: Math.floor(size * 0.46), background, color }}
      >
        {v.slice(2)}
      </span>
    )
  }
  return (
    <span
      className={'avatar ' + cls}
      style={{
        width: size,
        height: size,
        backgroundImage: v?.includes('/files/') ? 'url(' + v + ')' : undefined,
        ...(v?.startsWith('/')
          ? { backgroundSize: 'cover', backgroundPosition: 'center' }
          : {
              backgroundPosition:
                (((n % 4) * 25 + 0.25) * 100) / 75.5 +
                '% ' +
                ((Math.floor(n / 4) * 25 + 0.25) * 100) / 75.5 +
                '%',
            }),
      }}
    />
  )
}
export function RoomPic({ room, size = 44 }: { room: Room; size?: number }) {
  const { people } = useUI()
  if (room.kind === 'direct') return <Avatar v={people[room.members[0]].avatar} size={size} />
  const ids = room.members.length >= 4 ? room.members.slice(0, 4) : [...room.members, 'me']
  const unit = (size - 4) / 2
  return (
    <span className="groupPic" style={{ width: size, height: size }}>
      {ids.map(id => (
        <Avatar key={id} v={people[id].avatar} size={unit} />
      ))}
    </span>
  )
}
export function Photo({ src, alt }: { src: string; alt?: string }) {
  return src === 'lake' ? (
    <span className="lake" role="img" aria-label="湖畔营地，帐篷与远山" />
  ) : (
    <img src={src} alt={alt || '聊天图片'} />
  )
}
export function IconBtn({
  title,
  icon: Icon,
  onClick,
  size = 20,
  cls = '',
  disabled = false,
  children,
}: {
  title: string
  icon: LucideIcon
  onClick?: (e: MouseEvent<HTMLButtonElement>) => void
  size?: number
  cls?: string
  disabled?: boolean
  children?: ReactNode
}) {
  return (
    <button
      type="button"
      className={'ico ' + cls}
      title={title}
      aria-label={title}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon size={size} />
      {children}
    </button>
  )
}
export function SearchBox({
  q,
  set,
  placeholder = '搜索',
  focus = false,
}: {
  q: string
  set: (q: string) => void
  placeholder?: string
  focus?: boolean
}) {
  return (
    <label className="search">
      <Search size={17} />
      <input
        autoFocus={focus}
        value={q}
        placeholder={placeholder}
        maxLength={120}
        onChange={e => set(e.target.value)}
      />
      {q && <IconBtn icon={X} title="清空搜索" size={15} onClick={() => set('')} />}
    </label>
  )
}
export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>
}
export function Layer({
  title,
  children,
  footer,
  cls = '',
  onClose,
}: {
  title: ReactNode
  children: ReactNode
  footer?: ReactNode
  cls?: string
  onClose?: () => void
}) {
  const { dismiss } = useUI()
  const close = onClose || dismiss
  const start = useRef(false)
  const panel = useRef<HTMLElement>(null)
  const offset = useRef({ x: 0, y: 0 })
  const drag = useRef<{ id: number; x: number; y: number } | null>(null)
  const move = (x: number, y: number) => {
    const el = panel.current
    if (!el) return
    const clamp = (pos: number, margin: number) =>
      Math.sign(pos) * Math.min(Math.abs(pos), Math.max(0, margin / 2 - 5))
    const dx = clamp(x, window.innerWidth - el.offsetWidth)
    const dy = clamp(y, window.innerHeight - el.offsetHeight)
    offset.current = { x: dx, y: dy }
    el.style.translate = dx + 'px ' + dy + 'px'
  }
  useLayoutEffect(() => {
    const fit = () => move(offset.current.x, offset.current.y)
    const resize = new ResizeObserver(fit)
    resize.observe(panel.current!)
    window.addEventListener('resize', fit)
    return () => {
      resize.disconnect()
      window.removeEventListener('resize', fit)
    }
  }, [])
  return (
    <div
      className="shade"
      onMouseDown={e => {
        start.current = e.target === e.currentTarget
      }}
      onClick={e => {
        if (start.current && e.target === e.currentTarget) close()
      }}
    >
      <section
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === 'string' ? title : undefined}
        className={'layer ' + cls}
      >
        <header
          className="layerHead"
          title="拖动窗口，双击回到中央"
          onPointerDown={e => {
            if (
              !e.isPrimary ||
              e.button !== 0 ||
              (e.target as Element).closest('button,a,input,select,textarea')
            )
              return
            e.preventDefault()
            start.current = false
            drag.current = {
              id: e.pointerId,
              x: e.clientX - offset.current.x,
              y: e.clientY - offset.current.y,
            }
            e.currentTarget.setPointerCapture(e.pointerId)
          }}
          onPointerMove={e => {
            const d = drag.current
            if (d?.id === e.pointerId) move(e.clientX - d.x, e.clientY - d.y)
          }}
          onLostPointerCapture={e => {
            if (drag.current?.id === e.pointerId) drag.current = null
          }}
          onDoubleClick={e => {
            if (!(e.target as Element).closest('button,a')) move(0, 0)
          }}
        >
          <h2>{title}</h2>
          <IconBtn title="关闭" icon={X} onClick={close} />
        </header>
        <div className="layerContent">{children}</div>
        {footer && <footer className="layerFoot">{footer}</footer>}
      </section>
    </div>
  )
}
export function Actions({
  submit,
  text = '保存',
  disabled = false,
  busy = false,
  children,
}: {
  submit: () => void
  text?: string
  disabled?: boolean
  busy?: boolean
  children?: ReactNode
}) {
  const { dismiss } = useUI()
  return (
    <>
      {children}
      <span className="spacer" />
      <button className="btn" onClick={dismiss}>
        取消
      </button>
      <button className="btn primary" onClick={submit} disabled={disabled || busy}>
        {busy ? '处理中…' : text}
      </button>
    </>
  )
}
export function Popup({ options, close }: { options: MenuArgs; close: () => void }) {
  const node = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = node.current!
    el.style.left = Math.max(8, Math.min(options.x, innerWidth - el.offsetWidth - 10)) + 'px'
    el.style.top = Math.max(8, Math.min(options.y, innerHeight - el.offsetHeight - 10)) + 'px'
  }, [options])
  return createPortal(
    <div
      className="menuScreen"
      onMouseDown={e => {
        if (e.target === e.currentTarget) close()
      }}
      onContextMenu={e => {
        e.preventDefault()
        close()
      }}
    >
      <div className="menu" ref={node} role="menu">
        {options.items.map(({ label, icon: Icon, click, danger, active }) => (
          <button
            key={label}
            role="menuitem"
            className={danger ? 'danger' : active ? 'chosen' : ''}
            onClick={() => {
              close()
              click()
            }}
          >
            {Icon && <Icon size={17} />}
            {label}
            {active && <Check size={16} className="right" />}
          </button>
        ))}
      </div>
    </div>,
    document.body,
  )
}
export function PersonRow({
  p,
  action,
  sub,
  children,
}: {
  p: Person
  action: () => void
  sub?: string
  children?: ReactNode
}) {
  return (
    <button className="personRow" onClick={action}>
      <Avatar v={p.avatar} size={38} />
      <span className="textPair">
        <b>{p.name}</b>
        {sub && <small>{sub}</small>}
      </span>
      {children}
    </button>
  )
}
export function Privacy() {
  return <span className="privacy">仅彼此可见</span>
}
export function Picker({
  value,
  options,
  onChange,
  label,
  disabled,
}: {
  value: string
  options: Record<string, string>
  onChange: (next: string) => void
  label?: string
  disabled?: boolean
}) {
  return (
    <div className="pick">
      <select aria-label={label} disabled={disabled} value={value} onChange={e => onChange(e.target.value)}>
        {Object.entries(options).map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </select>
      <ChevronDown size={16} />
    </div>
  )
}
export function Toggle({ on, toggle, label }: { on: boolean; toggle: () => void; label: string }) {
  return (
    <button
      role="switch"
      aria-label={label}
      aria-checked={on}
      className={'toggle ' + (on ? 'on' : '')}
      onClick={toggle}
    >
      <span />
    </button>
  )
}
export function useTask() {
  const { toast } = useUI()
  const [busy, setBusy] = useState(false)
  function run(fn: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    void fn()
      .catch(e => toast(err(e)))
      .finally(() => setBusy(false))
  }
  return { busy, run }
}
export function useSearch(path: string, wait = 130) {
  const [results, setResults] = useState<Post[]>([])
  const { toast, revision } = useUI()
  useEffect(() => {
    let gone = false
    if (!path) {
      setResults([])
      return
    }
    const timer = setTimeout(
      () =>
        api<Post[]>(path)
          .then(x => {
            if (!gone) setResults(x)
          })
          .catch(e => toast(err(e))),
      wait,
    )
    return () => {
      gone = true
      clearTimeout(timer)
    }
  }, [path, revision])
  return results
}
export async function upload(file: File, avatar = false) {
  if (file.size > 20 * 1024 * 1024 || !/^image\/(png|jpeg|webp|gif|avif|bmp)$/i.test(file.type))
    throw Error('请选 20 MB 以内的常见图片格式。')
  const img = await createImageBitmap(file)
  const canvas = document.createElement('canvas')
  const small = Math.min(img.width, img.height)
  const scale = Math.min(1, 1700 / Math.max(img.width, img.height))
  canvas.width = avatar ? 320 : Math.round(img.width * scale)
  canvas.height = avatar ? 320 : Math.round(img.height * scale)
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  if (avatar)
    ctx.drawImage(img, (img.width - small) / 2, (img.height - small) / 2, small, small, 0, 0, 320, 320)
  else ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
  img.close()
  const r = await api('upload', { data: canvas.toDataURL('image/jpeg', 0.86).split(',')[1] })
  return r.file as string
}

export function useRoomMenu(r: Room) {
  const { mutate, toast, confirm, dialog } = useUI()
  const group = r.kind === 'group'
  const opts: MenuItem[] = [
    {
      label: r.pinned ? '取消置顶' : '置顶会话',
      icon: r.pinned ? PinOff : Pin,
      click: () => void mutate('rooms/update', { id: r.id, pinned: !r.pinned }).catch(e => toast(err(e))),
    },
    {
      label: '用量统计',
      click: () => dialog({ kind: 'usage', person: r.kind === 'direct' ? r.members[0] : undefined }),
    },
    { label: '查找聊天记录', icon: MessageSquare, click: () => dialog({ kind: 'search', room: r.id }) },
    { label: '查看记忆', icon: BookOpen, click: () => dialog({ kind: 'notes', room: r.id }) },
    {
      label: group ? '群聊设置' : '私聊设置',
      icon: Settings,
      click: () => dialog({ kind: 'room', room: r.id }),
    },
    {
      label: group ? '解散群聊' : '删除私聊',
      icon: Trash2,
      danger: true,
      click: async () => {
        if (
          await confirm(
            group ? '解散群聊？' : '删除私聊？',
            group
              ? '此群的聊天和收藏会删除。成员仍会保留自己的成长和记忆。'
              : '此私聊的消息、收藏和仅私聊记录会删除。跨会话的个人记录会保留。',
            group ? '解散' : '删除',
          )
        ) {
          try {
            await mutate('rooms/remove', { id: r.id })
            localStorage.removeItem('draft:' + r.id)
            toast('会话已删除')
          } catch (e) {
            toast(err(e))
          }
        }
      },
    },
  ]
  if (r.labTopic)
    return [...opts.slice(0, 4), { label: '管理研究课题', click: () => dialog({ kind: 'lab', room: r.id }) }]
  return opts
}

export function Results({ posts, go }: { posts: Post[]; go: (p: Post) => void }) {
  const { people, data } = useUI()
  return (
    <div className="results">
      {posts.map(m => {
        const r = data.rooms.find(r => r.id === m.room)
        if (!r) return null
        return (
          <button key={m.seq} onClick={() => go(m)}>
            <Avatar size={34} v={people[m.sender].avatar} />
            <span className="textPair">
              <span className="between">
                <b>{m.event ? '群动态' : people[m.sender].name}</b>
                <time>{pretty(m.created)}</time>
              </span>
              <span className="excerpt">{preview(m)}</span>
              <small>{titleOf(r, people)}</small>
            </span>
          </button>
        )
      })}
    </div>
  )
}
