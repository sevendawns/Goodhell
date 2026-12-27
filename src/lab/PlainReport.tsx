import { useEffect, useState } from 'react'
import { ArrowUpRight, Download, FileText, PenLine } from 'lucide-react'
import { api, Avatar, err, useUI } from '../lib'
import { download, stamp, type Brief, type BriefBody, type WorkProps } from './types'

const sections = [
  ['question', '研究了什么'],
  ['findings', '有什么发现'],
  ['unverified', '哪些还没验证'],
  ['next', '下一步怎么做'],
] as const

// Preserve the submitted text in storage and downloads. Long enumerations
// get paragraph breaks on screen, including in pre-upgrade reports.
function paragraphs(text: string) {
  return text
    .split(/\n\s*\n|(?<=[。！？])(?=第[一二三四五六七八九十]+[，、])/u)
    .map((line, i) => <p key={i}>{line}</p>)
}

function TextReport({
  row,
  title,
  topic,
  go,
}: {
  row: Brief
  title: string
  topic: number
  go: WorkProps['go']
}) {
  const [data, set] = useState<BriefBody>()
  const [error, fail] = useState('')
  const [version, reload] = useState(0)
  useEffect(() => {
    let live = true
    fail('')
    void api<{ body: BriefBody }>('lab/brief?topic=' + topic + '&batch=' + row.batch)
      .then(x => {
        if (live) set(x.body)
      })
      .catch(e => {
        if (live) fail(err(e))
      })
    return () => {
      live = false
    }
  }, [topic, row.batch, version])
  if (error)
    return (
      <div className="gh-alert">
        {error}
        <button className="link" onClick={() => reload(x => x + 1)}>
          重新读取
        </button>
      </div>
    )
  if (!data) return <p className="gh-muted">正在读取已保存的报告…</p>
  const save = () => {
    const lines = [
      title + ' · 通俗研究报告',
      row.author + ' 撰写 · ' + stamp(row.ended || row.created) + ' · 原始报告 #' + row.report,
      data.summary,
      ...sections.map(([key, label]) => label + '\n' + data[key]),
    ]
    if (data.sources.length) lines.push('相关观点 ' + data.sources.map(id => '#' + id).join('、'))
    download(
      new Blob(['\uFEFF', lines.join('\n\n')], { type: 'text/plain;charset=utf-8' }),
      title + '-通俗报告-' + row.batch + '.txt',
    )
  }
  return (
    <>
      <p className="gh-takeaway">{data.summary}</p>
      <div className="gh-explanation">
        {sections.map(([key, label]) => (
          <section key={key}>
            <h4>{label}</h4>
            {paragraphs(data[key])}
          </section>
        ))}
      </div>
      <footer className="gh-bar">
        <div className="gh-actions">
          {data.sources.length > 0 ? (
            <>
              <span>相关观点</span>
              {data.sources.map(id => (
                <button key={id} className="gh-chip" onClick={() => go('观点与证据', id, 'entry')}>
                  #{id}
                  <ArrowUpRight size={13} />
                </button>
              ))}
            </>
          ) : (
            <span>撰稿人未引用具体观点</span>
          )}
        </div>
        <button className="link" onClick={save}>
          <Download size={14} />
          保存通俗报告
        </button>
      </footer>
    </>
  )
}

function Commission({ row, view, act, busy }: { row: Brief } & Pick<WorkProps, 'view' | 'act' | 'busy'>) {
  const { people, confirm } = useUI()
  const options = view.budget?.members.filter(x => !x.removed && people[x.actor]) || []
  const [actor, select] = useState(row.actor || '')
  const member = options.find(x => x.actor === actor)
  const channel = member?.provider || ''
  const name = people[actor]?.name
  const unit =
    channel === 'anthropic'
      ? 'Claude API 的本轮剩余美元预算，最多请求一次'
      : channel === 'deepseek'
        ? 'DeepSeek 的本轮剩余经费，最多请求一次'
        : channel.startsWith('local')
          ? '一次本地模型请求'
          : '一个订阅原生回合'
  const request = async () => {
    if (
      !member ||
      !(await confirm(
        '请' + name + '补写本轮报告？',
        '仅发送原始报告 #' +
          row.report +
          ' 中的公开研究资料。将使用' +
          unit +
          '，计入本轮用量。不会重启研究。',
        '确认补写',
        'primary',
      ))
    )
      return
    await act('brief', {
      topic: view.topic.id,
      batch: row.batch,
      actor,
      report: row.report,
      attempt: row.attempt,
    })
  }
  return (
    <div className="gh-commission">
      <div className="gh-actions">
        <select
          aria-label="补写报告的成员"
          value={member ? actor : ''}
          onChange={e => select(e.target.value)}
        >
          <option value="">选择撰稿人</option>
          {options.map(x => (
            <option key={x.actor} value={x.actor} disabled={!!(x.held || x.pausedEverywhere || x.reason)}>
              {people[x.actor].name}
              {x.nano ? ' · 付费 API' : ''}
              {x.held || x.pausedEverywhere || x.reason ? ' · 暂不可用' : ''}
            </option>
          ))}
        </select>
        <button
          className="btn primary"
          disabled={busy || !member || !!member.reason || member.pausedEverywhere || member.held}
          onClick={request}
        >
          <PenLine size={14} />
          补写本轮报告
        </button>
      </div>
      <small>{member ? '使用' + unit + '。' : '从本轮授权的成员中选择。'}保留原始报告。</small>
    </div>
  )
}

type Props = Pick<WorkProps, 'view' | 'go' | 'act' | 'busy' | 'open' | 'jump'> & { raw: (id: number) => void }
export function PlainReport({ view, go, act, busy, open, jump, raw }: Props) {
  const { people } = useUI()
  const list = view.briefs || []
  const b = view.budget
  const [choice, choose] = useState(jump.kind === 'brief' ? jump.id : undefined)
  const row = list.find(x => x.batch === choice) || list[0]
  const editing = ['interrupted', 'paused'].includes(view.topic.state)
  const pending = row?.state === 'queued' || row?.state === 'writing'
  return (
    <>
      {b && !b.ended && (
        <div className="gh-banner gh-bar">
          <span>
            {b.writer
              ? '本轮结束后由' + (people[b.writer]?.name || '所选成员') + '撰写通俗报告。'
              : '本轮仅保留原始报告。'}
            {!editing && '可暂停后更换撰稿人。'}
          </span>
          {editing && (
            <button className="link" disabled={busy} onClick={() => open('revise')}>
              调整撰稿人
            </button>
          )}
        </div>
      )}
      {row && (
        <article className="gh-card gh-stack gh-brief" aria-label="通俗研究报告">
          <header className="gh-bar">
            <div className="gh-person">
              {row.author ? (
                <Avatar v={people[row.actor]?.avatar || '0'} size={38} />
              ) : (
                <FileText size={23} />
              )}
              <div>
                <h3>通俗报告</h3>
                <small>
                  {row.author ? row.author + (row.state === 'ready' ? ' 撰写' : '') + ' · ' : ''}
                  {stamp(row.ended || row.created)}
                </small>
              </div>
            </div>
            <div className="gh-actions">
              {list.length > 1 && (
                <select value={row.batch} onChange={e => choose(+e.target.value)} aria-label="报告轮次">
                  {list.map(x => (
                    <option key={x.batch} value={x.batch}>
                      批次 #{x.batch} · {stamp(x.created)}
                    </option>
                  ))}
                </select>
              )}
              <button className="link" onClick={() => raw(row.report)}>
                查看原始报告 #{row.report}
                <ArrowUpRight size={14} />
              </button>
            </div>
          </header>
          {row.state === 'ready' ? (
            <TextReport key={row.batch} title={view.topic.title} row={row} topic={view.topic.id} go={go} />
          ) : pending ? (
            <div className="gh-bar gh-banner" role="status">
              <span>
                {row.state === 'queued' ? '等待撰稿成员空闲。' : '正在根据公开资料撰写。'}原始报告已保存。
              </span>
              <button
                className="link"
                disabled={busy}
                onClick={() => act('stop-brief', { topic: view.topic.id, batch: row.batch })}
              >
                停止撰稿
              </button>
            </div>
          ) : (
            <>
              <p className={row.state === 'failed' ? 'gh-alert' : 'gh-muted'}>
                {row.reason || '本轮已保存原始报告，暂无通俗版。'}
              </p>
              {b?.id === row.batch && b.ended && (
                <Commission key={row.batch + '-' + row.attempt} row={row} view={view} act={act} busy={busy} />
              )}
            </>
          )}
        </article>
      )}
    </>
  )
}
