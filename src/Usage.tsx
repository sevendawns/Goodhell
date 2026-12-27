import { useEffect, useState } from 'react'
import { ChevronDown, ChevronRight, RefreshCw, CircleHelp, Wallet } from 'lucide-react'
import { Avatar, Layer, api, day, clock, err, modelLabel, providers, useUI, type Person } from './lib'
import { DailyBudget, type Settlement } from './DailyBudget'
import { accountKey, poolKey, poolName, pct, splitQuota, type Quota } from './quotas'
import './usage.css'
type NumberOrNull = number | null
const effortScenes: Record<string, string> = {
  chat: '日常聊天',
  idle: '空闲行动',
  quick: '快速协作',
  research: '研究室',
  review: '独立复核',
}
type Entry = {
  actor: string
  provider: string
  model: string
  requests: number
  tokens: NumberOrNull
  input: NumberOrNull
  output: NumberOrNull
  cached: NumberOrNull
  written: NumberOrNull
  reference: NumberOrNull
  missing: number
  detailed: number
  legacy: number
  native: number
  reserved: number
  nano: NumberOrNull
  yuan: NumberOrNull
  priced: number
  bands: string
  recent: number
  efforts?: {
    scene: string
    source: string
    requested: string
    confirmed: string
    requests: number
    tokens: NumberOrNull
    missing: number
  }[]
}
type Purpose = {
  actor: string
  purpose: string
  requests: number
  tokens: NumberOrNull
  nano: NumberOrNull
  missing: number
}
const purposeNames: Record<string, string> = {
  chat: '日常聊天',
  private: '成员私信',
  idle: '自主行动',
  research: '研究与工具',
  lab_report: '撰写研究报告',
  memory: '记忆整理',
  recovery: '任务恢复',
  compression: '上下文压缩',
  vision: '图片识别',
  unknown: '过往或未标注',
}
type UsageReport = {
  purposes?: Purpose[]
  rows: Entry[]
  historical: { provider: string; n: number }[]
  since: number
  asOf: number
  dailyReserved: Record<string, number>
  dailySettlement?: Record<string, Settlement>
}
const num = (n: NumberOrNull) => (n == null ? '—' : n.toLocaleString('zh-CN'))
function amount(n: NumberOrNull, unit = '$') {
  if (n == null) return '待核算'
  if (n > 0 && n < 1000) return '< ' + unit + '0.000001'
  return unit + (n / 1e9).toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 6 })
}
const isLocal = (k: string) => ['local', 'local9'].includes(k)
const subscribed = (k: string) => ['codex', 'agy', 'chatgpt'].includes(k)
const paid = (k: string) => !isLocal(k) && !subscribed(k)
const label = (k: string) => poolName(k) || providers[k]
const period = (m: number | null) =>
  m === 10080 ? '周额度' : m === 300 ? '5 小时' : m ? m + ' 分钟' : '当前周期'
const updated = (n: number) => day(n).slice(5).replace('-', '/') + ' ' + clock(n)

function Subscription({
  provider,
  quota,
  issue,
  loading,
}: {
  provider: string
  quota?: Quota
  issue?: string
  loading: boolean
}) {
  return (
    <article className={'usageQuota ' + provider}>
      <header>
        <i />
        <b>{label(provider)}</b>
        <small>{provider === 'agyClaude' ? '第三方共享' : '账户共享'}</small>
        <span>{loading ? '更新中…' : quota?.updated ? clock(quota.updated) + ' 更新' : ''}</span>
      </header>
      {issue ? (
        <p>{issue}</p>
      ) : !quota ? (
        <p>正在读取官方额度…</p>
      ) : (
        <>
          {quota.windows.map((w, i) => (
            <div className="usageLimit" key={i}>
              <span>{period(w.minutes)}</span>
              <strong>余 {pct(w.remaining)}</strong>
              <small>{w.reset ? updated(w.reset) + ' 重置' : '重置时间未知'}</small>
              <progress
                max={100}
                value={Math.max(0, Math.min(100, w.remaining))}
                className={w.remaining <= 10 ? 'low' : ''}
                aria-label={label(provider) + period(w.minutes)}
              />
            </div>
          ))}
          {quota.blocked && <p>此组额度已用完，已暂停该组请求。</p>}
        </>
      )}
    </article>
  )
}
const sum = (rows: Entry[], get: (x: Entry) => NumberOrNull) => rows.reduce((n, x) => n + (get(x) ?? 0), 0)
function billing(provider: string, rows: Entry[], quota?: Quota, failed?: string) {
  const week = quota?.windows.find(w => w.minutes === 10080)
  const money = rows.filter(x => x.nano != null)
  if (subscribed(provider)) {
    if (provider === 'chatgpt') return '独立授权'
    if (failed) return '额度暂不可用'
    return week ? '周余 ' + pct(week.remaining) : quota ? '周期见上方' : '读取中…'
  }
  if (isLocal(provider)) return '本机运行'
  if (money.length) return '≈ ' + amount(sum(money, x => x.nano))
  return rows.length ? '缺少计费明细' : '暂无调用'
}
function MemberLine({
  person: p,
  purposes,
  today,
  settlement,
  rows,
  quota,
  errors,
  expanded,
  toggle,
}: {
  person: Person
  purposes: Purpose[]
  today: number
  settlement?: Settlement
  rows: Entry[]
  quota: Record<string, Quota>
  errors: Record<string, string>
  expanded: boolean
  toggle: () => void
}) {
  const count = sum(rows, x => x.requests)
  const billable = rows.filter(x => paid(x.provider))
  const total = sum(rows, x => x.tokens)
  const missing = sum(rows, x => x.missing)
  const ref = sum(rows, x => x.reference)
  const multiple = new Set(rows.map(poolKey)).size > 1
  const provider = rows[0]?.provider || p.provider
  const pool = poolKey(rows[0] || p)
  const native = sum(rows, x => x.native)
  const paidCount = sum(billable, x => x.priced)
  const reserve = sum(rows, x => x.reserved)
  const unsplit = rows.some(x => x.detailed < x.requests - x.missing)
  const title = total ? num(total) : ref ? num(ref) : count ? '—' : '0'
  return (
    <article className={'usagePerson' + (expanded ? ' expanded' : '')}>
      <button
        className="usagePersonTop"
        onClick={toggle}
        aria-expanded={expanded}
        aria-label={'查看 ' + p.name + ' 的用量'}
      >
        <span className="usageName">
          <Avatar v={p.avatar} size={34} />
          <span>
            <b>{p.name}</b>
            <small>{rows.length > 1 ? rows.length + ' 个型号' : modelLabel(rows[0] || p)}</small>
          </span>
        </span>
        <span className="usageTimes">
          {num(count)}
          <small>{native && native === count ? '原生' : '调用'}</small>
        </span>
        <span className="usageTokens">
          <b>{title}</b>
          <small>
            {!total && ref ? '仅参考值' : missing && total ? '部分已上报' : missing ? '未上报' : 'tokens'}
          </small>
        </span>
        <span className="usageCost">
          <b>
            {multiple
              ? paidCount
                ? '≈ ' + amount(sum(billable, x => x.nano))
                : rows.every(x => x.provider === 'agy')
                  ? '多个额度组'
                  : '多种渠道'
              : billing(provider, rows, quota[pool], errors[pool])}
          </b>
          <small>
            {multiple
              ? '展开查看'
              : subscribed(provider)
                ? label(pool) + ' · 共享'
                : isLocal(provider)
                  ? '无 API 费用'
                  : paidCount
                    ? paidCount < sum(billable, x => x.requests)
                      ? '部分估算'
                      : '费用估算'
                    : reserve
                      ? '预留 ' + amount(reserve * 1000)
                      : label(provider)}
          </small>
        </span>
        {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
      </button>
      {expanded && (
        <section className="usageBreak">
          {['deepseek', 'anthropic'].includes(p.provider) && (
            <DailyBudget policy={p.control} reserved={today} settlement={settlement} />
          )}
          {!rows.length && <p>所选时间内没有可归属到这位成员的调用。</p>}
          {purposes.length > 0 && (
            <section className="usagePurposes">
              <strong>按调用用途</strong>
              {purposes.map(x => (
                <div key={x.purpose}>
                  <span>{purposeNames[x.purpose] || x.purpose}</span>
                  <span>{num(x.requests)} 次</span>
                  <span>
                    {num(x.tokens)} tokens{x.missing > 0 ? ' *' : ''}
                  </span>
                  <span>{x.nano != null ? '≈ ' + amount(x.nano) : '—'}</span>
                </div>
              ))}
              <p>
                每次调用只归一类。原生客户端内部的整理可能计入所属行动，未单列。
                {purposes.some(x => x.missing > 0) ? ' * 含缺少回执的调用。' : ''}
              </p>
            </section>
          )}
          {rows.map(x => (
            <div className="usageModel" key={JSON.stringify([x.provider, x.model])}>
              <header>
                <b>{modelLabel(x)}</b>
                <span>
                  {x.provider === 'agy' ? label(poolKey(x)) + ' · Antigravity 订阅' : providers[x.provider]}
                </span>
              </header>
              <div className="usageStats">
                {(
                  [
                    ['已上报总量', x.tokens],
                    ['输入', x.input],
                    ['缓存命中', x.cached],
                    ['输出', x.output],
                  ] as const
                ).map(([t, v]) => (
                  <div key={t}>
                    <small>{t}</small>
                    <b>{num(v)}</b>
                  </div>
                ))}
              </div>
              <p>
                原生 {num(x.native)} 次 · 其他 {num(x.requests - x.native)} 次 · 最近 {updated(x.recent)}
              </p>
              {x.reference != null && (
                <p className="usageCaveat">
                  参考 {num(x.reference)} tokens，
                  {x.provider === 'agy' ? '为各轮上下文占用之和' : '旧版计数可能混有上下文占用'}
                  ，未计入上报总量和费用。
                </p>
              )}
              {x.missing > 0 && <p>{x.missing} 次缺少累计 token 回执。</p>}
              {!!x.efforts?.length && (
                <details className="usageLevels">
                  <summary>推理强度与用量</summary>
                  {x.efforts.map((e, i) => (
                    <div key={i}>
                      <span>
                        <b>
                          {effortScenes[e.scene] || e.scene} · {e.requested || '跟随原生'}
                        </b>
                        <br />
                        {e.source}
                        {e.confirmed ? ' 确认 ' + e.confirmed : '，无独立档位回执'}
                      </span>
                      <span>
                        {num(e.requests)} 次<br />
                        {e.tokens === null
                          ? '用量未上报'
                          : (e.missing ? '部分 ' : '') + num(e.tokens) + ' tokens'}
                      </span>
                    </div>
                  ))}
                  <p>只列有推理设置记录的调用，已计入上方总量。</p>
                </details>
              )}
              {subscribed(x.provider) && (
                <p>
                  {billing(x.provider, [x], quota[poolKey(x)], errors[poolKey(x)])} ·
                  订阅由账户共享，无法按成员分摊额度。
                </p>
              )}
              {paid(x.provider) && (
                <>
                  {x.priced > 0 ? (
                    <p>
                      按 {x.priced} 次回执估算
                      {x.yuan != null ? '，人民币定价约 ' + amount(x.yuan, '¥') + '，美元定价约 ' : '，约 '}
                      {amount(x.nano)}
                      {x.bands ? '（' + x.bands + '）' : ''}
                    </p>
                  ) : null}
                  {x.requests > x.priced && <p>有 {x.requests - x.priced} 次缺少计价依据，未估算费用。</p>}
                  {x.reserved > 0 && (
                    <p>累计预留 {amount(x.reserved * 1000)}（含已释放部分），实际扣款以服务商账单为准。</p>
                  )}
                </>
              )}
            </div>
          ))}
          {unsplit && <p>部分回执仅含总数，输入、输出及缓存只统计有明细的调用。</p>}
        </section>
      )}
    </article>
  )
}
function Balance() {
  const [status, set] = useState(''),
    [busy, spin] = useState(false)
  async function open() {
    if (busy) return
    spin(true)
    try {
      const result = await api<{ time: number; balances: { currency: string; value: string }[] }>(
        'usage/balance',
        {},
      )
      set(
        result.balances.map(x => (x.currency === 'CNY' ? '¥' : '$') + x.value).join(' / ') +
          ' · ' +
          clock(result.time),
      )
    } catch (e) {
      set(err(e))
    } finally {
      spin(false)
    }
  }
  return (
    <div className="usageWallet">
      <Wallet size={16} />
      <span>DeepSeek 账户余额</span>
      <small>{busy ? '正在查询…' : status || '按需读取，所有成员共用'}</small>
      <button disabled={busy} onClick={open}>
        {!status ? '查询余额' : '重新查询'}
      </button>
    </div>
  )
}

export function Usage({ actor }: { actor?: string }) {
  const { data, revision } = useUI()
  const [days, setDays] = useState('7')
  const [report, show] = useState<UsageReport>()
  const [error, warn] = useState('')
  const [expanded, open] = useState(actor || '')
  const [tick, refresh] = useState(0)
  const [snapshots, quotas] = useState<Record<string, Quota>>({})
  const [failures, issues] = useState<Record<string, string>>({})
  const [loading, load] = useState<string[]>([])
  const [showAll, all] = useState(false)
  const members = data.people.filter(p => p.id !== 'me')
  const rows = report?.rows || []
  const accounts = ['codex', 'agy'].filter(
    id => members.some(p => p.provider === id) || rows.some(r => r.provider === id),
  )
  const joined = accounts.join(',')
  const quota: Record<string, Quota> = {}
  for (const k of accounts) if (snapshots[k]) Object.assign(quota, splitQuota(k, snapshots[k]))
  const required = new Set([...members, ...rows].map(poolKey))
  const pools = ['codex', 'agy', 'agyClaude'].filter(k => required.has(k) || quota[k])
  const problems: Record<string, string> = {}
  for (const key of pools) {
    const account = accountKey(key)
    if (failures[account]) problems[key] = failures[account]
    else if (snapshots[account] && !quota[key]) problems[key] = '官方客户端未上报此组额度。'
  }
  useEffect(() => {
    let live = true
    const update = () =>
      api<UsageReport>('usage?days=' + days)
        .then(result => {
          if (!live) return
          show(result)
          warn('')
        })
        .catch(e => {
          if (live) warn(err(e))
        })
    const timer = setTimeout(update, report ? 150 : 0)
    return () => {
      clearTimeout(timer)
      live = false
    }
  }, [revision, tick, days])
  useEffect(() => {
    let live = true
    issues({})
    load(accounts)
    for (const provider of accounts)
      api<Quota>('models/quota', { provider, cached: !tick })
        .then(q => {
          if (live) quotas(prev => ({ ...prev, [provider]: q }))
        })
        .catch(e => {
          if (live) issues(prev => ({ ...prev, [provider]: err(e) }))
        })
        .finally(() => {
          if (live) load(ids => ids.filter(id => id !== provider))
        })
    return () => {
      live = false
    }
  }, [joined, tick])
  const grouped = members
    .map(p => ({ person: p, rows: rows.filter(x => x.actor === p.id) }))
    .sort((a, b) => sum(b.rows, x => x.tokens ?? x.reference) - sum(a.rows, x => x.tokens ?? x.reference))
  const priced = rows.filter(x => x.priced)
  const unseen = sum(rows, x => (paid(x.provider) ? x.requests - x.priced : 0))
  const missing = sum(rows, x => x.missing)
  const excluded = report?.historical.reduce((n, x) => n + x.n, 0) || 0
  const tokens = sum(rows, x => x.tokens)
  return (
    <Layer title="用量统计" cls="usageDialog">
      <div className="usageMenu">
        <nav aria-label="用量时间范围">
          {[
            ['1', '今天'],
            ['7', '近 7 天'],
            ['30', '近 30 天'],
            ['0', '全部'],
          ].map(([value, t]) => (
            <button
              key={value}
              aria-pressed={days === value}
              onClick={() => {
                setDays(value)
                if (value !== days) show(undefined)
              }}
            >
              {t}
            </button>
          ))}
        </nav>
        <button className="usageRefresh" disabled={!!loading.length} onClick={() => refresh(n => n + 1)}>
          <RefreshCw size={14} className={loading.length ? 'spin' : ''} />
          刷新
        </button>
      </div>
      {error ? (
        <p className="usageCaveat">{error}</p>
      ) : !report ? (
        <p className="usageWait">正在读取用量…</p>
      ) : (
        <>
          <section className="usageTotals">
            <div>
              <small>已上报 tokens</small>
              <strong>{!tokens && missing ? '—' : num(tokens)}</strong>
            </div>
            <div>
              <small>已归属调用</small>
              <strong>{num(sum(rows, x => x.requests))}</strong>
            </div>
            <div>
              <small>{unseen ? 'API 估算 · 部分' : 'API 估算 · 美元'}</small>
              <strong>
                {priced.length ? amount(sum(priced, x => x.nano)) : unseen ? '待核算' : '$0.00'}
              </strong>
            </div>
          </section>
          {!!pools.length && (
            <section className="usagePools">
              {pools.map(k => (
                <Subscription
                  key={k}
                  provider={k}
                  quota={quota[k]}
                  issue={problems[k]}
                  loading={loading.includes(accountKey(k))}
                />
              ))}
            </section>
          )}
          {data.models.keys.deepseek && <Balance />}
          <div className="usageHeading">
            <h3>成员用量</h3>
            <small>所有会话 · 按成员归集</small>
          </div>
          <div className="usageTable">
            <div className="usageLabels">
              <span>成员 / 型号</span>
              <span>次数</span>
              <span>Token</span>
              <span>额度 / 费用</span>
            </div>
            {grouped.map(({ person: p, rows: x }) => (
              <MemberLine
                key={p.id}
                person={p}
                purposes={(report.purposes || []).filter(x => x.actor === p.id)}
                today={report.dailyReserved[p.id] || 0}
                settlement={report.dailySettlement?.[p.id]}
                rows={x}
                quota={quota}
                errors={problems}
                expanded={p.id === expanded}
                toggle={() => open(p.id === expanded ? '' : p.id)}
              />
            ))}
            {!grouped.length && <p className="usageWait">还没有联系人。</p>}
          </div>
          {(!!missing || !!excluded) && (
            <p className="usageNote">
              {missing ? missing + ' 次缺少累计 token 回执，参考值不计入总量。' : ''}
              {excluded ? '另有 ' + excluded + ' 次旧请求仅按渠道留存。' : ''}
            </p>
          )}
          <button className="usageHelp" onClick={() => all(!showAll)} aria-expanded={showAll}>
            <CircleHelp size={14} />
            统计口径与费率{showAll ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button>
          {showAll && (
            <section className="usageInfo">
              <p>
                日期按本地自然日统计，覆盖群聊、私聊和空闲行动。原生订阅按回合计，API
                和轻量按请求计，包含未返回用量的尝试。缓存命中属于输入。未提供的数据以「—」标识。
              </p>
              <p>
                订阅额度为当前账户快照，也可能包含 Goodhell
                以外的使用量。时间筛选只影响本机统计。更换渠道后，过往用量仍按当时的成员和型号保留。
              </p>
              <p>
                费用按 2026-12-26 核对的标准费率估算，不含个别折扣、税费或免费层。DeepSeek
                按北京时间高低峰和缓存计价，人民币与美元为两套定价，不能相加。预留只用于本地预算控制。
              </p>
              {!!excluded && (
                <p>
                  未归属的旧请求　
                  {report.historical.map(x => label(x.provider) + ' ' + x.n + ' 次').join(' · ')}
                </p>
              )}
              <p>
                {[
                  ['DeepSeek', 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing/'],
                  ['Claude', 'https://platform.claude.com/docs/en/about-claude/pricing'],
                  ['OpenAI', 'https://developers.openai.com/api/docs/pricing'],
                  ['Gemini', 'https://ai.google.dev/gemini-api/docs/pricing'],
                ].map(([t, url]) => (
                  <a key={t} href={url} target="_blank" rel="noreferrer">
                    {t} 费率
                  </a>
                ))}
              </p>
            </section>
          )}
        </>
      )}
    </Layer>
  )
}
