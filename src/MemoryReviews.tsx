import { useEffect, useState } from 'react'
import { Moon, ChevronRight } from 'lucide-react'
import { api, useUI, err, pretty, Empty } from './lib'
import './reviews.css'

export const retentionTitle: Record<string, string> = {
  keep: '特意记住',
  fade: '逐渐淡忘',
  question: '有待核实',
  revise: '已修正',
  resolve: '事项已处理',
}
const names: Record<string, string> = {
  ...retentionTitle,
  normal: '恢复普通记忆',
  remember: '新的记忆',
  reflect: '反思',
  self: '自我认知',
  values: '价值观',
  goal: '长期目标',
  relation: '印象变化',
}
type Source = {
  event?: number
  id?: number
  body: string
  target?: string
  source?: number
  created: number
  room?: string
  archived?: number
}
type Choice = {
  op: string
  invalidated: boolean
  current: boolean
  note?: Source
  result?: Source
  sources: Source[]
  weight: number
}
type Cycle = {
  id: number
  started: number
  inspected: number
  status: string
  choices: Choice[]
  study?: string
  batch?: number
}
export function MemoryReviews({ owner }: { owner: string }) {
  const { people, revision, navigate, toast } = useUI()
  const [list, setList] = useState<Cycle[]>()
  const [issue, setIssue] = useState(false)
  useEffect(() => {
    let live = true
    api<Cycle[]>('memory/reviews?owner=' + encodeURIComponent(owner))
      .then(x => {
        if (live) {
          setList(x)
          setIssue(false)
        }
      })
      .catch(e => {
        if (live) {
          setIssue(true)
          toast(err(e))
        }
      })
    return () => {
      live = false
    }
  }, [revision, owner])
  const disabled = people[owner].control?.disabled || []
  const paused =
    people[owner].control?.paused ||
    ['search_memory', 'write_memory', 'consolidate_memory'].some(op => disabled.includes(op))
  const source = (n: Source, i: number) => (
    <div className="memoryOrigin" key={i}>
      <small>
        {n.event ? '研究记录 #' + n.event : n.id ? '记忆 #' + n.id : '群消息 #' + n.source} ·{' '}
        {pretty(n.created, true)}
        {n.archived ? ' · 已搁置' : ''}
      </small>
      <p>{n.body}</p>
      {n.room && !!n.source && (
        <button className="link" onClick={() => navigate(n.room!, n.source!)}>
          查看原话 <ChevronRight size={13} />
        </button>
      )}
    </div>
  )
  return (
    <div className="memoryReviews">
      <div className="reviewIntro">
        <Moon size={18} />
        <div>
          <b>{people[owner].name} 的安静回顾</b>
          <p>
            {paused
              ? '这位成员的整理权限或行动已暂停。'
              : '日常整理每人每 24 小时最多一次。每轮课题结束后，参与者还可以单独回顾研究经历。两者都占用已授权的群聊空闲机会和额度。'}
          </p>
          <p>成员自己选择保留、淡忘或修正。淡忘只降低自动想起的机会，主动检索仍能找到原文。</p>
        </div>
      </div>
      {issue ? (
        <Empty>暂时无法读取整理记录。</Empty>
      ) : !list ? (
        <p className="subtle">正在读取…</p>
      ) : !list.length ? (
        <Empty>还没有整理记录。回顾时不会发消息，也不需要手动启动。</Empty>
      ) : (
        list.map(c => (
          <section className="memoryCycle" key={c.id}>
            {c.study && (
              <b>
                课题回顾 · {c.study} · 批次 #{c.batch}
              </b>
            )}
            <header>
              <time>{pretty(c.started, true)}</time>
              <span>
                回顾 {c.inspected} 条 · {c.status === '完成' ? c.choices.length + ' 项变化' : c.status}
              </span>
            </header>
            {c.choices.map((x, i) => {
              const note = x.note,
                result = x.result
              const target = result?.target ? people[result.target]?.name : null
              return (
                <article key={i}>
                  <header>
                    <b>
                      {names[x.op] || x.op}
                      {target ? ' · ' + target : ''}
                    </b>
                    {x.invalidated ? (
                      <small>依据有变，已失效</small>
                    ) : !x.current ? (
                      <small>后来有调整</small>
                    ) : result?.archived || note?.archived ? (
                      <small>已搁置</small>
                    ) : x.op === 'fade' ? (
                      <small title="自动回忆权重每 14 天减半，不代表遗忘概率">回忆权重 {x.weight}%</small>
                    ) : null}
                  </header>
                  {!x.invalidated && x.op === 'revise' && note && (
                    <p className="reviewPast">曾经认为　{note.body}</p>
                  )}
                  <p>
                    {x.invalidated
                      ? '原记录已修改、搁置或移除，这项决定不再生效。'
                      : result?.body || (x.op !== 'revise' ? note?.body : null) || '相关记录已移除'}
                  </p>
                  {x.sources.length > 0 ? (
                    <details>
                      <summary>查看依据 · {x.sources.length}</summary>
                      {x.sources.map(source)}
                    </details>
                  ) : (
                    !!note?.source &&
                    note.room && (
                      <button className="link" onClick={() => navigate(note.room!, note.source!)}>
                        查看原话 <ChevronRight size={13} />
                      </button>
                    )
                  )}
                </article>
              )
            })}
          </section>
        ))
      )}
    </div>
  )
}
