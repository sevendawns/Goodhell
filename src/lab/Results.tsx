import { useEffect, useState } from 'react'
import { ChevronLeft, Download, FileText, FlaskConical, Play, Plus, ScrollText } from 'lucide-react'
import { api, err, useUI } from '../lib'
import { download, stamp, type TrialDetail, type WorkProps } from './types'
import { Archive, Backlinks } from './Trace'
import { PlainReport } from './PlainReport'

function NumericChart({ output }: { output: string }) {
  let values: number[] = []
  try {
    const data = JSON.parse(output)
    values = Array.isArray(data) ? data : data?.counts
  } catch {
    return null
  }
  if (
    !Array.isArray(values) ||
    !values.length ||
    values.length > 60 ||
    !values.every(x => typeof x === 'number' && Number.isFinite(x))
  )
    return null
  const max = Math.max(0, ...values),
    min = Math.min(0, ...values)
  const y = (x: number) => 16 + ((max - x) / (max - min || 1)) * 124
  return (
    <div className="gh-plot">
      <svg viewBox="0 0 520 172" role="img" aria-label={'实验输出 ' + values.join(', ')}>
        <line x1="16" x2="504" y1={y(0)} y2={y(0)} stroke="#91a0b7" />
        {values.map((x, i) => {
          const w = 488 / values.length
          return (
            <g key={i}>
              <rect
                x={16 + (i + 0.11) * w}
                y={Math.min(y(x), y(0))}
                width={w * 0.78}
                height={Math.max(1, Math.abs(y(x) - y(0)))}
                rx={2}
                fill={x < 0 ? '#e48a52' : '#487dec'}
              >
                <title>
                  {i + 1} · {x}
                </title>
              </rect>
              {values.length <= 14 && (
                <text x={16 + (i + 0.5) * w} y={160} textAnchor="middle" fontSize="11">
                  {+x.toPrecision(4)}
                </text>
              )}
            </g>
          )
        })}
      </svg>
    </div>
  )
}
export function Experiments({ view, act, busy, jump, go }: WorkProps) {
  const { people, toast, confirm } = useUI()
  const [form, edit] = useState('')
  const [title, set] = useState(''),
    [code, write] = useState(''),
    [data, input] = useState(''),
    [params, change] = useState('')
  const [trial, show] = useState<TrialDetail>(),
    [artifact, display] = useState<{ file: number; body: string; version: number }>()
  const [detail, save] = useState('')
  const topic = view.topic.id,
    enabled = view.topic.state !== 'archived'
  useEffect(() => {
    show(undefined)
    display(undefined)
    edit('')
    save('')
    let stale = false
    if (jump.id) {
      let url =
        jump.kind === 'file'
          ? 'lab/file?topic=' +
            topic +
            '&file=' +
            jump.id +
            '&version=' +
            (jump.page || view.files.find(x => x.id === jump.id)?.version || 1)
          : 'lab/trial?topic=' + topic + '&id=' + jump.id
      api(url)
        .then(x => {
          if (!stale) (jump.kind === 'file' ? display : show)(x)
        })
        .catch(e => toast(err(e)))
    }
    return () => {
      stale = true
    }
  }, [jump.version])
  const list = () => go('实验与成果')
  const run = (input: unknown) =>
    act<{ trial: number }>('trial', { topic, input }, x => go('实验与成果', x.trial, 'trial'))
  function begin(mode: string) {
    edit(mode)
    set('')
    input('')
    change('')
    write('')
  }
  return (
    <div className="gh-stack">
      <div className="gh-bar">
        {trial || artifact || form ? (
          <button className="link" onClick={list}>
            <ChevronLeft size={16} />
            实验与成果
          </button>
        ) : (
          <>
            <h3>实验与成果</h3>
            <div className="gh-actions">
              <button className="btn" disabled={!enabled} onClick={() => begin('file')}>
                <Plus size={15} />
                提交文件
              </button>
              <button className="btn primary" disabled={!enabled} onClick={() => begin('trial')}>
                <FlaskConical size={15} />
                新建实验
              </button>
            </div>
          </>
        )}
      </div>
      {form ? (
        <div className="gh-form">
          <label>
            {form === 'trial' ? '实验名称' : '文件名'}
            <input
              value={title}
              maxLength={form === 'trial' ? 160 : 96}
              placeholder={form === 'trial' ? '例如，比较两个匹配指标' : '数据.csv 或 说明.md'}
              onChange={e => set(e.target.value)}
            />
          </label>
          {form === 'trial' && (
            <>
              <div className="gh-fields two">
                <label>
                  输入数据 · JSON
                  <textarea
                    rows={4}
                    value={data}
                    onChange={e => input(e.target.value)}
                    placeholder="[2, 4, 6, 8, 80]"
                    maxLength={24000}
                  />
                </label>
                <label>
                  参数 · JSON
                  <textarea
                    rows={4}
                    value={params}
                    onChange={e => change(e.target.value)}
                    placeholder='{"bins": 4}'
                    maxLength={12000}
                  />
                </label>
              </div>
              <p className="gh-muted">
                QuickJS · 代码最多 24,000 字符 · 12 MiB · 1.2 秒计算上限 · 种子 42 · 无网络和文件。代码中用
                data、params、print、stats.mean / sd / median / fit / histogram。单个数字数组可直接画图。
              </p>
            </>
          )}
          <label>
            {form === 'trial' ? 'JavaScript 代码' : '共享文本或 CSV 数据'}
            <textarea
              className="gh-code"
              rows={9}
              value={code}
              maxLength={24000}
              placeholder={
                form === 'trial' ? 'print([stats.mean(data), stats.median(data)])' : '粘贴文字、代码或数据…'
              }
              onChange={e => write(e.target.value)}
            />
          </label>
          <p className="gh-muted">
            {form === 'trial'
              ? '实验标题和摘要可供所有 Goodhell 成员查阅，原始数据与代码仅在课题内共享。'
              : '文件仅在课题内共享。'}
            请勿包含凭据或未经授权的内容。
          </p>
          <div className="gh-actions">
            <button className="btn" onClick={list}>
              取消
            </button>
            <button
              className="btn primary"
              disabled={busy || !code.trim() || !title.trim()}
              onClick={() =>
                form === 'trial'
                  ? run({ title, code, input: data || undefined, parameters: params || undefined })
                  : act('file', { topic, name: title, body: code }, list)
              }
            >
              {form === 'trial' ? '运行并共享' : '共享文件'}
            </button>
          </div>
        </div>
      ) : trial ? (
        <div className="gh-stack">
          <div className="gh-bar">
            <h3>
              #{trial.id} {trial.title}
            </h3>
            <button
              className="btn"
              disabled={!enabled || busy}
              onClick={async () => {
                if (
                  await confirm(
                    '原样复算？',
                    '用相同代码、数据和参数在隔离环境中再运行一次，并新增复算记录。',
                    '复算',
                  )
                )
                  await run({ replay: trial.id })
              }}
            >
              <Play size={14} />
              原样复算
            </button>
          </div>
          <small>
            {people[trial.actor]?.name} · {stamp(trial.created)} · {trial.ok ? '运行成功' : '实验失败'}
          </small>
          {trial.replay && (
            <button className="link" onClick={() => go('实验与成果', trial.replay, 'trial')}>
              复算来源 #{trial.replay} ·{' '}
              {trial.matches == null ? '无法判定' : trial.matches ? '输出一致' : '输出不一致'}
            </button>
          )}
          <div className="gh-card gh-stack">
            <h3>输出</h3>
            <pre>{trial.output}</pre>
            {!!trial.ok && <NumericChart output={trial.output} />}
            <p className="gh-muted">相同输出只说明这份程序复算结果一致。仍需检查代码、数据和适用范围。</p>
            {trial.summary ? (
              <p>{trial.summary}</p>
            ) : (
              trial.actor === 'me' &&
              enabled && (
                <>
                  <textarea
                    rows={2}
                    maxLength={1200}
                    placeholder="看过结果后，补充解释和局限"
                    value={detail}
                    onChange={e => save(e.target.value)}
                  />
                  <button
                    disabled={busy || !detail.trim()}
                    className="btn"
                    onClick={() => run({ trial: trial.id, summary: detail })}
                  >
                    保存实验说明
                  </button>
                </>
              )
            )}
          </div>
          <div className="gh-card gh-stack">
            <h3>关联观点</h3>
            <Backlinks view={view} go={go} kind="trial" id={trial.id} />
          </div>
          <div className="gh-card gh-stack">
            <h3>代码</h3>
            <pre>{trial.code}</pre>
            <h3>输入 / 参数</h3>
            <pre>{trial.input + '\n' + trial.parameters}</pre>
            <details>
              <summary>环境与实验标识</summary>
              <pre>{trial.env + '\n' + trial.fingerprint}</pre>
            </details>
          </div>
        </div>
      ) : artifact ? (
        <div className="gh-card gh-stack">
          <h3>
            {view.files.find(x => x.id === artifact.file)?.name} · v{artifact.version}
          </h3>
          <pre>{artifact.body}</pre>
          <div className="gh-actions">
            <button
              className="link"
              onClick={() =>
                download(
                  new Blob([artifact.body], { type: 'text/plain;charset=utf-8' }),
                  '研究成果-' + artifact.file + '-v' + artifact.version + '.txt',
                )
              }
            >
              导出文本
            </button>
            {artifact.version > 1 && (
              <button
                className="link"
                onClick={() => go('实验与成果', artifact.file, 'file', artifact.version - 1)}
              >
                上一版
              </button>
            )}
            {artifact.version < (view.files.find(x => x.id === artifact.file)?.version || 0) && (
              <button
                className="link"
                onClick={() => go('实验与成果', artifact.file, 'file', artifact.version + 1)}
              >
                下一版
              </button>
            )}
          </div>
          <Backlinks view={view} go={go} kind="file" id={artifact.file} />
        </div>
      ) : (
        <>
          {!!view.trials.length && <Archive view={view} go={go} kind="trial" />}
          {!!view.files.length && <Archive view={view} go={go} kind="file" />}
          {!!view.files.length && (
            <div className="gh-actions">
              {view.files.map(f => (
                <button key={f.id} className="gh-chip" onClick={() => go('实验与成果', f.id, 'file')}>
                  <FileText size={15} />
                  {f.name} · v{f.version}
                </button>
              ))}
            </div>
          )}
          {view.trials.map(x => (
            <button key={x.id} className="gh-card gh-doc" onClick={() => go('实验与成果', x.id, 'trial')}>
              <FlaskConical size={20} />
              <span>
                <strong>
                  #{x.id} {x.title}
                </strong>
                <small>
                  {people[x.actor]?.name} · {stamp(x.created)} · {x.ok ? '运行成功' : '实验失败'}
                  {x.replay
                    ? ' · 复算 #' +
                      x.replay +
                      (x.matches == null ? ' 未确认' : x.matches ? ' 输出一致' : ' 输出不同')
                    : ''}
                </small>
                <p>{x.summary || x.preview}</p>
              </span>
            </button>
          ))}
          {!view.trials.length && (
            <div className="gh-empty">
              <FlaskConical />
              共享实验会保留代码、数据、环境和输出。其他研究员可以复算或另开实验对照。
            </div>
          )}
        </>
      )}
    </div>
  )
}

export function Reports({ view, busy, act, go, open, jump }: WorkProps) {
  const { toast } = useUI()
  const [body, read] = useState('')
  const [format, select] = useState('report')
  const topic = view.topic.id
  async function get(id: number) {
    try {
      read((await api('lab/report?topic=' + topic + '&id=' + id)).body)
    } catch (e) {
      toast(err(e))
    }
  }
  async function exportNow() {
    try {
      const data = await api('lab/export?topic=' + topic + '&format=' + format)
      download(
        new Blob([data.text], {
          type: format === 'html' ? 'text/html;charset=utf-8' : 'text/plain;charset=utf-8',
        }),
        view.topic.title + '-' + format + '.' + data.ext,
      )
    } catch (e) {
      toast(err(e))
    }
  }
  return (
    <div className="gh-stack">
      <div className="gh-bar">
        <h3>研究报告</h3>
        <div className="gh-actions">
          <select aria-label="导出内容" value={format} onChange={e => select(e.target.value)}>
            <option value="report">最新原始报告 · Markdown</option>
            <option value="html">交互报告 · 离线 HTML</option>
            <option value="bundle">完整公开记录 · JSON</option>
            <option value="bib">文献列表 · BibTeX</option>
            <option value="documents">阅读记录 · JSON</option>
            <option value="trials">实验记录 · JSON</option>
            <option value="meetings">组会纪要 · JSON</option>
            <option value="events">研究过程 · JSON</option>
            <option value="entries">观点与证据 · JSON</option>
            <option value="taskHistory">交付与复核历史 · JSON</option>
          </select>
          <button className="btn" onClick={exportNow}>
            <Download size={15} />
            导出
          </button>
          <button
            className="btn primary"
            disabled={busy}
            onClick={() => act<{ body: string }>('report', { topic }, x => read(x.body))}
          >
            保存阶段报告
          </button>
        </div>
      </div>
      {!body && (
        <PlainReport
          key={topic}
          view={view}
          busy={busy}
          act={act}
          go={go}
          jump={jump}
          open={open}
          raw={get}
        />
      )}
      <div className="gh-stack gh-raw-head">
        <h3>原始报告{!body && '与阶段快照'}</h3>
        <small>由系统整理公开记录，不消耗模型额度。可在这里核对原始依据、争议和局限。</small>
      </div>
      {!body && !!view.reports.length && <Archive view={view} go={go} kind="report" report={get} />}
      {body ? (
        <div className="gh-card gh-stack">
          <div className="gh-bar">
            <button className="link" onClick={() => read('')}>
              返回快照列表
            </button>
            <button className="link" onClick={() => go('观点与证据')}>
              查看证据
            </button>
            <button
              className="link"
              onClick={() =>
                download(
                  new Blob([body], { type: 'text/markdown;charset=utf-8' }),
                  view.topic.title + '-快照.md',
                )
              }
            >
              保存这份快照
            </button>
          </div>
          <pre className="gh-report">{body}</pre>
        </div>
      ) : (
        view.reports.map(x => (
          <button key={x.id} className="gh-card gh-doc" onClick={() => get(x.id)}>
            <ScrollText size={20} />
            <span>
              <strong>
                {x.title} · #{x.id}
              </strong>
              <small>
                {stamp(x.created)}
                {x.batch ? ' · 批次 #' + x.batch : ''}
              </small>
            </span>
            查看
          </button>
        ))
      )}
      {!body && !view.reports.length && (
        <div className="gh-empty">
          <ScrollText />
          暂停、中断或本轮结束时会保存原始报告。启动研究时可指定一位成员撰写通俗报告。
        </div>
      )}
    </div>
  )
}
