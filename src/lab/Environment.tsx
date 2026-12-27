import { useState } from 'react'
import { Copy, Download, FolderOpen, Plug, ShieldCheck, TerminalSquare } from 'lucide-react'
import { api, Avatar, err, useUI } from '../lib'
import { type WorkProps, download, stamp } from './types'

type Link = { run: number; actor: string; expires: number; spec: { command: string; args: string[] } }
type FileInfo = { name: string; sha256: string; size: number }
const size = (n: number) =>
  n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB'

function CopyButton({ value, label = '复制' }: { value: string; label?: string }) {
  const { toast } = useUI()
  return (
    <button
      className="link"
      type="button"
      onClick={() =>
        navigator.clipboard
          .writeText(value)
          .then(() => toast('已复制'))
          .catch(() => toast('未能复制，请手动选择文本。'))
      }
    >
      <Copy size={13} />
      {label}
    </button>
  )
}
function Connection({ view, act, busy }: WorkProps) {
  const { people } = useUI()
  const [actor, choose] = useState(view.members[0])
  const [minutes, set] = useState(30)
  const [grant, save] = useState<Link>()
  const [consent, accept] = useState(false)
  const [files, access] = useState(false)
  const { topic: t, clients } = view
  const next = grant && clients.find(x => x.run === grant.run && !x.connected)
  const config = grant
    ? '[mcp_servers.goodhell_room]\ncommand = ' +
      JSON.stringify(grant.spec.command) +
      '\nargs = ' +
      JSON.stringify(grant.spec.args)
    : ''
  const json = grant ? JSON.stringify({ mcpServers: { goodhell_room: grant.spec } }, null, 2) : ''
  return (
    <section className="gh-card gh-stack">
      <div className="gh-bar">
        <h3>
          <Plug size={17} /> 外部客户端
        </h3>
        <span className="gh-chip">MCP · 试用</span>
      </div>
      <p className="gh-muted">
        让一个本机客户端使用指定成员的身份和课题工具。连接期间该成员的托管行动让出位置。撤销后，外部程序仍由你管理。
      </p>
      {clients.map(x => (
        <div key={x.run} className="gh-bar gh-grant">
          <span>
            {people[x.actor]?.name} · {x.connected ? '已连接' : '等候接入'} ·{' '}
            {x.workspace ? '含目录权限' : '协作工具'} · 至 {new Date(x.expires).toLocaleTimeString()}
          </span>
          <button
            className="btn"
            disabled={busy}
            onClick={() => act('disconnect', { topic: t.id, run: x.run })}
          >
            撤销连接
          </button>
        </div>
      ))}
      {grant && next && (
        <div className="gh-stack">
          <p>
            三分钟内在可信的本机客户端配置一次。仅用于这个课题，用完移除配置。在该客户端调用 join_research
            读取本人背景。
          </p>
          <div className="gh-bar">
            <strong>Codex 配置片段</strong>
            <CopyButton value={config} />
          </div>
          <pre>{config}</pre>
          <div className="gh-bar">
            <CopyButton label="复制 MCP JSON" value={json} />
            <span className="gh-muted">连接后引导文件自动失效</span>
          </div>
        </div>
      )}
      {t.stage === 'blind' || !['running', 'waiting', 'draft', 'interrupted', 'paused'].includes(t.state) ? (
        <p className="gh-muted">独立开题或已结束时，不能创建新连接。</p>
      ) : (
        <details className="gh-fold">
          <summary>授权单个成员接入</summary>
          <div className="gh-stack">
            <div className="gh-actions">
              {view.members.map(id => (
                <button
                  key={id}
                  type="button"
                  className={'btn gh-desk-person' + (actor === id ? ' picked' : '')}
                  onClick={() => {
                    choose(id)
                    accept(false)
                  }}
                  aria-pressed={actor === id}
                >
                  <Avatar v={people[id]?.avatar || '0'} size={23} />
                  {people[id]?.name}
                </button>
              ))}
            </div>
            <div className="gh-actions">
              有效期
              <select aria-label="连接时长" value={minutes} onChange={e => set(+e.target.value)}>
                {[10, 30, 60, 120].map(m => (
                  <option key={m} value={m}>
                    {m} 分钟
                  </option>
                ))}
              </select>
            </div>
            {view.space.enabled && (
              <label className="gh-check">
                <input
                  type="checkbox"
                  checked={files}
                  onChange={e => {
                    access(e.target.checked)
                    accept(false)
                  }}
                />
                同时允许使用本人的研究目录和共享文件工具
              </label>
            )}
            <label className="gh-check">
              <input type="checkbox" checked={consent} onChange={e => accept(e.target.checked)} />
              我允许客户端读取并更新此成员的个人资料和记忆、参与讨论。外部模型调用、费用和客户端自有工具由我控制。
            </label>
            <div>
              <button
                className="btn primary"
                disabled={!actor || busy || !consent || clients.some(x => x.actor === actor)}
                onClick={() =>
                  act<Link>(
                    'client',
                    {
                      actor,
                      topic: t.id,
                      minutes,
                      allowPersonal: true,
                      workspace: files && view.space.enabled,
                    },
                    x => {
                      save(x)
                      accept(false)
                    },
                  )
                }
              >
                生成一次性配置
              </button>
            </div>
          </div>
        </details>
      )}
    </section>
  )
}

function Shared({ view, go }: WorkProps) {
  const { toast, people } = useUI()
  const [loading, wait] = useState(false)
  const [manifest, set] = useState<{ file: number; items: FileInfo[] }>()
  async function load(file: number, path = '') {
    wait(true)
    try {
      const x = await api(
        'lab/shared?topic=' +
          view.topic.id +
          '&file=' +
          file +
          (path ? '&path=' + encodeURIComponent(path) : ''),
      )
      if (x.manifest) {
        set({ file, items: x.manifest })
        return
      }
      const name = x.item.name as string
      const bytes = Uint8Array.from(atob(x.data), c => c.charCodeAt(0))
      download(
        new Blob([bytes], { type: 'application/octet-stream' }),
        /\.(bat|ps1|js|html|svg|sh)$/i.test(name) ? name + '.txt' : name,
      )
    } catch (e) {
      toast(err(e))
    } finally {
      wait(false)
    }
  }
  return (
    <section className="gh-card gh-stack">
      <div className="gh-bar">
        <h3>
          <FolderOpen size={17} /> 共享原件
        </h3>
        {view.space.root && <CopyButton value={view.space.root + '\\Shared'} label="复制共享目录" />}
      </div>
      {!view.space.shared.length && (
        <p className="gh-muted">成员发布文件后，版本、来源和清单会显示在这里。下载时核对文件摘要。</p>
      )}
      {view.space.shared.map(x => (
        <div key={x.file} className="gh-stack gh-desk-row">
          <div className="gh-bar">
            <div>
              <button className="link" onClick={() => go('实验与成果', x.file, 'file')}>
                #{x.file} · {people[x.actor]?.name || x.actor}
              </button>
              　{x.path}
            </div>
            <button className="btn" disabled={loading} onClick={() => load(x.file)}>
              {x.count > 1 ? '查看清单' : '下载原件'}
            </button>
          </div>
          <div className="gh-muted" title={x.digest}>
            {stamp(x.created)} · {x.count} 个文件 · {size(x.size)} · SHA256 {x.digest.slice(0, 14)}…
          </div>
          {manifest?.file === x.file &&
            manifest.items.map(f => (
              <div key={f.name} className="gh-bar">
                <span title={f.sha256}>
                  {f.name} · {size(f.size)}
                </span>
                <button className="link" disabled={loading} onClick={() => load(x.file, f.name)}>
                  <Download size={14} />
                  校验并下载
                </button>
              </div>
            ))}
        </div>
      ))}
    </section>
  )
}

export function Environment(props: WorkProps) {
  const { view, act, busy } = props
  const { people, toast } = useUI()
  const { space: d, topic: t } = view
  const [enabled, enable] = useState(d.enabled)
  const [retain, remember] = useState(d.sessionOnly)
  const sessionOnly = !enabled && retain
  const [web, allow] = useState(d.web)
  const changed =
    enabled !== d.enabled || sessionOnly !== d.sessionOnly || ((enabled || sessionOnly) && web !== d.web)
  const [parent, place] = useState('')
  const [source, read] = useState('')
  const locked = busy || ['running', 'waiting', 'archived'].includes(t.state) || view.clients.length > 0
  return (
    <div className="gh-stack gh-desk">
      <section className="gh-card gh-stack">
        <div className="gh-bar">
          <h3>
            <TerminalSquare size={17} /> 原生会话和工作目录
          </h3>
          <span className="gh-chip">
            {d.sessionOnly ? '保留会话' : !d.installed ? '工具未就绪' : d.enabled ? '已授权' : '标准科研'}
          </span>
        </div>
        <p className="gh-muted">
          每位研究员可保留独立的脚本、环境和原生会话。共享区只读，成员主动发布的版本可供复算。原生客户端会在本机保留会话记录。
        </p>
        {d.kit && (
          <details className="gh-fold">
            <summary>
              Python {d.kit.python}　Node {d.kit.node}　科学计算库
            </summary>
            <p className="gh-muted">{d.kit.wheels.join(' · ')}</p>
            <p>
              Windows 隔离进程可运行 PowerShell、Python 和 Node，使用本地依赖包。每个进程组最多 3 GB 内存、32%
              CPU、24 个进程。终端不直连网络。
            </p>
            <p>
              Codex 版本匹配时可直接用原生终端。其他成员通过 MCP 运行相同环境里的程序。可导入本室
              PDF，课题允许联网时还可下载公开数据仓库的文件原件。
            </p>
          </details>
        )}
        <label className="gh-check">
          <input
            type="checkbox"
            checked={enabled}
            disabled={locked || (!d.installed && !d.enabled)}
            onChange={e => enable(e.target.checked)}
          />
          允许课题成员在本人目录运行代码和共享文件，保留原生会话
        </label>
        {!enabled && (
          <label className="gh-check">
            <input
              type="checkbox"
              checked={retain}
              disabled={locked}
              onChange={e => remember(e.target.checked)}
            />
            只保留原生会话，跨轮接续阅读和讨论。关闭目录与终端
          </label>
        )}
        {enabled && (
          <>
            {!d.root && (
              <>
                <label>
                  新目录放在哪里
                  <input
                    placeholder="留空放在 Goodhell 数据目录，或填写已有本地文件夹绝对路径"
                    disabled={locked}
                    value={parent}
                    onChange={e => place(e.target.value)}
                  />
                </label>
                <label>
                  导入已有项目 · 可选
                  <input
                    placeholder="仅复制此文件夹中允许共享的资料，每位课题成员可见"
                    disabled={locked}
                    value={source}
                    onChange={e => read(e.target.value)}
                  />
                </label>
                <p className="gh-muted">
                  只导入启动时的副本，最多 256
                  MB。请选择单独整理好的文件夹，排除隐私材料、凭据和无关项目。创建后原件与工作路径固定。
                </p>
              </>
            )}
          </>
        )}
        {(enabled || sessionOnly) && (
          <label className="gh-check">
            <input type="checkbox" checked={web} disabled={locked} onChange={e => allow(e.target.checked)} />
            课题允许联网时，也允许可用的原生客户端检索公开资料
          </label>
        )}
        {d.root && (
          <div className="gh-stack">
            <div className="gh-bar">
              <span className="gh-path">{d.root}</span>
              <CopyButton value={d.root} label="复制路径" />
            </div>
            {d.source && <p className="gh-muted">导入快照　{d.source}</p>}
            <div className="gh-paths">
              {d.desks.map(x => (
                <div key={x.dir} className="gh-bar">
                  <div className="gh-actions">
                    <Avatar v={people[x.actor]?.avatar || '0'} size={24} />
                    <span>{x.dir}</span>
                  </div>
                  <CopyButton value={d.root + '\\' + x.dir} />
                </div>
              ))}
            </div>
          </div>
        )}
        <div className="gh-bar">
          <span className="gh-muted">
            <ShieldCheck size={14} />
            {locked
              ? view.clients.length
                ? ' 连接结束后可修改授权。'
                : t.state === 'archived'
                  ? ' 请先重新开启课题。'
                  : ' 暂停研究后可修改授权。'
              : d.enabled && !enabled
                ? ' 撤销后保留已有文件。'
                : enabled
                  ? ' 托管运行代码还需在本轮允许实验。'
                  : sessionOnly
                    ? ' 此设置不授予系统文件权限。'
                    : ' 按标准权限使用研究室。'}
          </span>
          <button
            className="btn primary"
            disabled={locked || !changed}
            onClick={() =>
              act(
                'space',
                {
                  topic: t.id,
                  revision: d.revision,
                  enabled,
                  sessionOnly,
                  web: (enabled || sessionOnly) && web,
                  ...(!enabled || d.root ? {} : { parent, source }),
                },
                () => {
                  remember(sessionOnly)
                  allow((enabled || sessionOnly) && web)
                  toast(enabled ? '研究目录已授权' : sessionOnly ? '已启用原生会话接续' : '已恢复标准科研')
                },
              )
            }
          >
            {enabled ? (d.root ? '保存授权' : '创建并授权') : '保存设置'}
          </button>
        </div>
      </section>
      <Shared {...props} />
      <Connection {...props} />
      {!!d.sessions.length && (
        <section className="gh-card gh-stack">
          <h3>最近会话</h3>
          {d.sessions.map((x, i) => (
            <div key={i} className="gh-desk-row">
              <div className="gh-bar">
                <b>
                  {people[x.actor]?.name}　{x.state}
                </b>
                <span className="gh-muted">
                  {stamp(x.updated)} · {x.model}
                </span>
              </div>
              <p className="gh-muted">
                {x.environment} · {x.version} · {x.web} · {x.files} 处文件更新 · {x.actions} 条执行记录
              </p>
            </div>
          ))}
        </section>
      )}
    </div>
  )
}
