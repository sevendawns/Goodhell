import { useState } from 'react'
import { ArrowUpRight, BookOpen, Link2 } from 'lucide-react'
import { Layer, pretty, useUI, useTask, type Post, type Note, type RelatedMessage } from './lib'
import { useRecord } from './lab/Trace'
import './messageLinks.css'

type Trace = {
  seq: number
  kind: string
  room: string
  name: string
  sender: string
  excerpt: string
  image: boolean
}
type Source = RelatedMessage & { sender: string; created: number; excerpt: string; image: boolean }
type Context = {
  created: number
  notes: Pick<Note, 'room' | 'source' | 'kind' | 'id' | 'body'>[]
  sources: Trace[]
  letters: number
  mode?: string
  work: { id: number; goal: string }[]
}
type Response = { seq: number; related: Source[]; context: Context | null }
function Why({ context, post }: { context: Context | null; post: Post }) {
  const { people, navigate, dialog } = useUI()
  if (!context)
    return (
      <p className="ref-muted">没有可核对的载入回执。旧消息、来源已失效或要求不留记录的行动可能没有回执。</p>
    )
  const { notes, sources, letters, work } = context
  const recent = sources.filter(x => x.kind === '当时的对话')
  const earlier = sources.filter(x => x.kind !== '当时的对话')
  const row = (x: Trace) => (
    <button className="ref-quote" key={x.seq} onClick={() => navigate(x.room, x.seq)}>
      <small>
        {x.kind} · {x.name} · #{x.seq} · {people[x.sender]?.name || '旧成员'} <ArrowUpRight size={12} />
      </small>
      <span>
        {x.image ? '[图片] ' : ''}
        {x.excerpt}
      </span>
    </button>
  )
  return (
    <>
      <p className="ref-muted">
        这是 {pretty(context.created, true)} 为 {people[post.sender]?.name}{' '}
        载入的资料，只有你能查看这份清单。它不能说明模型采用了哪一条，也不包含内部思考。笔记显示当前可查版本。
      </p>
      <div className="ref-title">
        <b>个人记忆与设定 · {notes.length}</b>
        <button className="link" onClick={() => dialog({ kind: 'notes', person: post.sender })}>
          <BookOpen size={14} />
          管理记忆
        </button>
      </div>
      {!!notes.length && (
        <div className="ref-list">
          {notes.map(n => (
            <article className="ref-card" key={n.id}>
              <small>
                #{n.id}{' '}
                {(
                  {
                    setting: '补充设定',
                    event: '经历',
                    self: '自我认识',
                    reflect: '反思',
                    values: '价值观',
                    memory: '记忆',
                    relation: '关系',
                    goal: '目标',
                    diary: '日记',
                    todo: '待办',
                    commitment: '承诺',
                  } as Record<string, string>
                )[n.kind] || '个人记录'}
              </small>
              <p>{n.body}</p>
              <div className="ref-controls">
                {!!n.room && !!n.source && (
                  <button className="link" onClick={() => navigate(n.room!, n.source!)}>
                    原话 #{n.source}
                  </button>
                )}
                {['memory', 'event'].includes(n.kind) && (
                  <button
                    className="link"
                    onClick={() => dialog({ kind: 'notes', person: post.sender, tab: 'edit-' + n.id })}
                  >
                    更正这条记忆
                  </button>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
      {!!earlier.length && (
        <>
          <b>回忆与接续 · {earlier.length}</b>
          <div className="ref-list">{earlier.map(row)}</div>
        </>
      )}
      {!!work.length && (
        <>
          <b>进行中的工作</b>
          {work.map(w => (
            <p key={w.id}>
              #{w.id} {w.goal}
            </p>
          ))}
        </>
      )}
      {!!letters && <p className="ref-muted">另有本人参与的成员私信线索，可在对应群的成员私信记录中核对。</p>}
      {!!recent.length && (
        <details>
          <summary>当时的对话 · {recent.length}</summary>
          <div className="ref-list">{recent.map(row)}</div>
        </details>
      )}
    </>
  )
}
export function MessageLinks({ post, first }: { post: Post; first?: string }) {
  const { people, revision, mutate, navigate, toast } = useUI()
  const { busy, run } = useTask()
  const [kind, pick] = useState('更正')
  const [refs, write] = useState('')
  const [why, mode] = useState(first === 'why')
  const { value, error } = useRecord<Response>(
    'messages/links?room=' + encodeURIComponent(post.room) + '&seq=' + post.seq,
    revision,
  )
  const set = async (kind: string, related: number[], removeBy?: string) => {
    await mutate('messages/links', { room: post.room, input: { source: post.seq, related, kind }, removeBy })
    write('')
    toast(kind === '撤回关联' ? '已撤回标注，原文保留' : '已关联原消息')
  }
  const ids = refs
    .trim()
    .split(/[\s、,，;；/]+/u)
    .map(x => Number(x.replace(/^[#＃]/, '')))
  const valid = ids.length <= 8 && ids.every(x => Number.isSafeInteger(x) && x > 0 && x !== post.seq)
  const current = people[post.sender]?.name || '旧成员'
  return (
    <Layer title={'消息来源 · #' + post.seq} cls="link-sheet">
      <div className="ref-hero">
        <small>
          {current} · {pretty(post.created, true)}
        </small>
        <p>
          {post.pic ? '[图片] ' : ''}
          {post.body || post.picAlt}
        </p>
      </div>
      <div className="tabs">
        <button className={why ? '' : 'selected'} onClick={() => mode(false)}>
          关联与勘误
        </button>
        {post.sender !== 'me' && (
          <button className={why ? 'selected' : ''} onClick={() => mode(true)}>
            为什么记得
          </button>
        )}
      </div>
      <div className="ref-stack scroll">
        {error ? (
          <p role="alert">{error}</p>
        ) : !value ? (
          <p>正在读取…</p>
        ) : why ? (
          <Why context={value.context} post={post} />
        ) : (
          <>
            <div className="ref-controls">
              <select aria-label="标注关系" value={kind} onChange={e => pick(e.target.value)}>
                {['更正', '复核', '补充', '关联'].map(x => (
                  <option key={x}>{x}</option>
                ))}
              </select>
              <input
                aria-label="关联编号"
                value={refs}
                maxLength={160}
                placeholder="本会话编号，如 #123、#125"
                onChange={e => write(e.target.value)}
              />
              <button
                className="btn primary"
                disabled={busy || !valid}
                onClick={() => run(() => set(kind, ids))}
              >
                <Link2 size={14} />
                关联
              </button>
            </div>
            <p className="ref-muted">
              可关联最多 8
              条，编号较大的消息作为后续说明。手动标注仅在本会话内可见。根据文中编号显示的线索需要结合原文确认。
            </p>
            {!value.related.length && <p className="ref-muted">这条消息暂时没有关联记录。</p>}
            <div className="ref-list">
              {value.related.map(x => (
                <article key={x.seq + '_' + x.by} className="ref-card">
                  <div className="ref-controls">
                    <b>{x.kind}</b>
                    {x.by ? (
                      <small>{people[x.by]?.name || '旧成员'} 标注</small>
                    ) : (
                      <button className="link" onClick={() => navigate(post.room, x.via)}>
                        见 #{x.via}
                      </button>
                    )}
                    <span className="spacer" />
                    {x.by ? (
                      <button
                        className="link"
                        disabled={busy}
                        onClick={() => run(() => set('撤回关联', [x.seq], x.by))}
                      >
                        撤回标注
                      </button>
                    ) : (
                      <button
                        className="link"
                        onClick={() =>
                          write(
                            [...new Set([...(valid ? ids : []), x.seq])]
                              .slice(0, 8)
                              .map(n => '#' + n)
                              .join('、'),
                          )
                        }
                      >
                        选中编号
                      </button>
                    )}
                  </div>
                  <button className="ref-quote" onClick={() => navigate(post.room, x.seq)}>
                    <small>
                      #{x.seq} · {people[x.sender]?.name || '旧成员'} · {pretty(x.created, true)}{' '}
                      <ArrowUpRight size={12} />
                    </small>
                    <span>
                      {x.image ? '[图片] ' : ''}
                      {x.excerpt}
                    </span>
                  </button>
                </article>
              ))}
            </div>
          </>
        )}
      </div>
    </Layer>
  )
}
