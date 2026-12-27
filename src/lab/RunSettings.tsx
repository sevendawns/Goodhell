import { useState } from 'react'
import { ArrowUpRight, Clock3, Users, Wallet } from 'lucide-react'
import { api, Avatar, err, modelLabel, providers, useUI, type Person } from '../lib'
import { money, countLabel, type WorkProps } from './types'

const paid = (p: { provider: string }) => ['deepseek', 'anthropic'].includes(p.provider)
const supported = (p: Person) =>
  ['agy', 'codex', 'deepseek', 'anthropic', 'local', 'local9'].includes(p.provider) &&
  p.control?.mode === 'native' &&
  !p.control.paused &&
  (!paid(p) || !!(p.control.cents && p.control.dailyCents))

type Rate = { calls: number; limit: number }
type Endpoint = { provider: string; model: string }
const same = (a: Endpoint, b: Endpoint) => a.provider === b.provider && a.model === b.model
const keyOf = (m: Endpoint) => JSON.stringify([m.provider, m.model])
const duration = (ms: number) => {
  const n = Math.max(0, Math.ceil(ms / 1000))
  return Math.floor(n / 60) + ' 分 ' + String(n % 60).padStart(2, '0') + ' 秒'
}
const minYuan = (nano = 0) => Math.max(1, Math.ceil(nano / 1e7)) / 100
const amount = (n: number) => Math.round(n * 100)
function RateFields({
  value,
  onChange,
  paid,
  usd,
  caption,
  used = 0,
  charged = 0,
  unit = '次',
}: {
  value: Rate
  onChange: (x: Rate) => void
  paid: boolean
  usd: boolean
  caption: string
  used?: number
  charged?: number
  unit?: string
}) {
  return (
    <>
      {!paid && (
        <label>
          {unit}
          <input
            type="number"
            aria-label={caption + '次数'}
            min={Math.max(1, used)}
            max={20000}
            required
            value={value.calls || ''}
            onChange={e => onChange({ ...value, calls: +e.target.value })}
          />
        </label>
      )}
      {paid && (
        <label>
          {usd ? '美元' : '元'}
          <input
            type="number"
            aria-label={caption + (usd ? '预算（美元）' : '预算（元）')}
            min={minYuan(charged)}
            max={1000}
            step=".01"
            required
            value={value.limit || ''}
            onChange={e => onChange({ ...value, limit: +e.target.value })}
          />
        </label>
      )}
    </>
  )
}
export function LimitsForm({
  view,
  act,
  busy,
  back,
  done,
  editing,
}: Pick<WorkProps, 'view' | 'act' | 'busy'> & { back: () => void; done: () => void; editing: boolean }) {
  const { people, dialog, confirm, data, toast } = useUI()
  // This is the version the owner saw on opening, not a newer polled snapshot.
  const [base] = useState(() => (editing ? view.budget : undefined))
  const stale =
    editing &&
    (!base ||
      view.budget?.revision !== base.revision ||
      !['paused', 'interrupted'].includes(view.topic.state))
  const roster = base?.members.filter(x => !x.removed) || []
  const [chosen, set] = useState(() =>
    base ? roster.map(x => x.actor) : view.members.filter(id => supported(people[id]) && !paid(people[id])),
  )
  const [requestedWriter, setWriter] = useState(() => {
    if (base) return base.writer
    const prior = view.budget
    if (prior?.writerSet) {
      const prev = prior.members.find(x => x.actor === prior.writer)
      return prev && chosen.includes(prev.actor) && same(prev, people[prev.actor]) ? prev.actor : ''
    }
    return view.preferredWriter && chosen.includes(view.preferredWriter) ? view.preferredWriter : ''
  })
  const writer = chosen.includes(requestedWriter) ? requestedWriter : ''
  const [previewing, preview] = useState(false)
  const [issue, explain] = useState('')
  const [rates, changeRate] = useState<Record<string, Rate | undefined>>(() =>
    Object.fromEntries(
      roster.filter(x => !x.pooled).map(x => [x.actor, { calls: x.calls, limit: x.nano / 1e9 }]),
    ),
  )
  const [ceilings, combine] = useState<Record<string, Rate | undefined>>(() =>
    Object.fromEntries((base?.modelCaps || []).map(x => [keyOf(x), { calls: x.calls, limit: x.nano / 1e9 }])),
  )
  const [opts, update] = useState({
    minutes: base?.minutes ?? 60,
    calls: base?.calls || 24,
    parallel: base?.parallel ?? Math.min(3, data.agents.concurrency),
    cadence: base?.cadence ?? 0,
    patience: base?.patience ?? 8,
    explore: base?.explore ?? 15,
    flexible: base?.flexible ?? true,
    quotaFloor: base?.members.find(x => x.quota)?.quota?.floor ?? 5,
    web: !!base?.web,
    experiments: base ? !!base.experiments : true,
    stepLimit: base?.stepLimit ?? 64,
    seconds: base?.seconds ?? 900,
    yuan: base ? base.nano / 1e9 : 0,
    usd: (base?.usdNano || 0) / 1e9,
  })
  const watch = base?.watch
  const [tracking, enable] = useState(!!watch && !watch.cancelled)
  const [watchTerms, focus] = useState(watch?.focus || '')
  const [query, write] = useState(watch?.query || '')
  const [interval, adjustInterval] = useState(watch?.minutes ?? 360)
  const [days, adjustDays] = useState(watch?.days ?? 14)
  const [checks, adjustChecks] = useState(watch?.checks ?? 4)
  const put = (k: keyof typeof opts, v: boolean | number) => update(old => ({ ...old, [k]: v }))
  const orig = (id: string) => base?.members.find(x => x.actor === id)
  const endpoint = (id: string): Endpoint => orig(id) || people[id]
  const name = (id: string) => people[id]?.name || '原成员'
  const writing = writer
    ? paid(endpoint(writer))
      ? '仅使用本轮剩余的主线经费，最多请求一次。'
      : '从本轮主线额度中预留一次。若主线、个人或型号上限只有一次，优先研究。'
    : ''
  const cash = chosen.some(x => endpoint(x).provider === 'deepseek') || !!base?.nano
  const dollars = chosen.some(x => endpoint(x).provider === 'anthropic') || !!base?.usdNano
  const hasSub = chosen.some(x => ['agy', 'codex'].includes(endpoint(x).provider))
  const changed =
    view.space?.savedAccess?.filter(
      x => chosen.includes(x.actor) && (!!x.web !== opts.web || !!x.experiments !== opts.experiments),
    ) || []
  const continuity = changed.length
    ? [
        changed.some(x => !!x.web !== opts.web) && '联网检索',
        changed.some(x => !!x.experiments !== opts.experiments) && '本地实验',
      ]
        .filter(Boolean)
        .join('和') +
      '权限与上次保存的会话不同。' +
      (changed.length > 3 ? changed.length + ' 位成员' : changed.map(x => name(x.actor)).join('、')) +
      '将从课题资料新开会话。想接续原会话，请保持权限一致。'
    : ''
  const bucket = countLabel(chosen.map(endpoint))
  const pinned = (id: string) => !!orig(id)
  const used = base?.totals
  const elapsed = base ? base.minutes * 60000 - base.remaining : 0
  const left = opts.minutes * 60000 - elapsed
  const leftCalls = opts.calls - (used?.counted || 0)
  const leftCash = amount(opts.yuan) * 1e7 - (used?.charges || 0)
  const leftUsd = amount(opts.usd) * 1e7 - (used?.usdCharges || 0)
  const cashLeft = [cash && money(Math.max(0, leftCash)), dollars && money(Math.max(0, leftUsd), 'anthropic')]
    .filter(Boolean)
    .join(' · ')
  const externalLeft = Math.max(
    0,
    data.models.limit -
      data.models.counts.reduce((sum, x) => sum + (x.provider === 'local' ? 0 : x.total), 0),
  )
  const shared = new Map<string, Endpoint>()
  for (const id of chosen) shared.set(keyOf(endpoint(id)), endpoint(id))
  for (const item of base?.modelCaps || []) shared.set(keyOf(item), item)
  const groups = [...shared].filter(
    ([key]) =>
      chosen.filter(id => keyOf(endpoint(id)) === key).length > 1 ||
      base?.modelCaps.some(x => keyOf(x) === key),
  )
  const field = (label: string, k: keyof typeof opts, min: number, max: number, step = 1) => (
    <label>
      {label}
      <input
        type="number"
        required
        step={step}
        min={min}
        max={max}
        value={Number(opts[k]) || (min === 0 ? 0 : '')}
        onChange={e => put(k, +e.target.value)}
      />
    </label>
  )
  const submit = async () => {
    if (stale || busy || previewing) return
    const { yuan, usd, ...settings } = opts
    const monitoring =
      opts.web && tracking
        ? { query: query.trim(), minutes: interval, days, checks, focus: watchTerms.trim() }
        : undefined
    const members = chosen.map(actor => {
      const { provider, model } = endpoint(actor)
      const rate = rates[actor]
      return {
        actor,
        provider,
        model,
        pooled: !rate,
        calls: paid({ provider }) ? 0 : (rate?.calls ?? opts.calls),
        fen: provider === 'deepseek' ? amount(rate?.limit ?? yuan) : 0,
        usdCents: provider === 'anthropic' ? amount(rate?.limit ?? usd) : 0,
      }
    })
    const modelCaps = groups.flatMap(([key, { provider, model }]) => {
      const r = ceilings[key]
      return r
        ? [
            {
              provider,
              model,
              calls: paid({ provider }) ? 0 : r.calls,
              fen: provider === 'deepseek' ? amount(r.limit) : 0,
              usdCents: provider === 'anthropic' ? amount(r.limit) : 0,
            },
          ]
        : []
    })
    const payload = {
      ...settings,
      writer,
      calls: bucket ? settings.calls : (base?.calls ?? 0),
      members,
      modelCaps,
      fen: cash ? amount(yuan) : 0,
      usdCents: dollars ? amount(usd) : 0,
      watch: monitoring ?? (base ? null : undefined),
    }
    const topic = view.topic.id
    explain('')
    preview(true)
    try {
      if (base) {
        const input = { topic, batch: base.id, revision: base.revision, settings: payload }
        const checked = await api<{ summary: string; remaining: number }>('lab/preview-revise', input)
        const message =
          checked.summary.replaceAll(' · ', '\n') +
          '\n\n本轮还剩 ' +
          duration(checked.remaining) +
          '。' +
          (bucket ? bucket + '还剩 ' + leftCalls + ' 次。' : '') +
          (cashLeft ? '余 ' + cashLeft + '。' : '') +
          '\n' +
          (monitoring ? '恢复后允许向 Crossref 发送「' + monitoring.query + '」。' : '') +
          '已用额度和工作记录保留，保存后仍暂停。'
        if (await confirm('保存本轮调整？', message, '确认保存', 'primary'))
          await act('revise', input, () => {
            toast('设置已保存，课题仍暂停')
            done()
          })
        return
      }
      const prompt =
        chosen.map(name).join('、') +
        ' 将在 ' +
        opts.minutes +
        ' 分钟内自主行动。' +
        (bucket ? bucket + '合计最多 ' + opts.calls + ' 次。' : '') +
        (cash ? 'DeepSeek 只按费用控制，本轮总上限 ¥' + yuan.toFixed(2) + '。' : '') +
        (dollars ? '已选择付费 Claude API，使用独立美元预算，上限 $' + usd.toFixed(2) + '。' : '') +
        (!cash && !dollars ? '不授权付费 API。' : '') +
        (writer ? '本轮结束后由' + name(writer) + '撰写通俗报告。' + writing : '只保留原始报告。') +
        '所选模型可读取课题内资料和本室公共文献。' +
        (opts.web ? '允许检索公开内容。' : '联网搜索关闭。') +
        continuity +
        (monitoring
          ? '允许向 Crossref 发送「' + monitoring.query + '」，本轮最多查新 ' + monitoring.checks + ' 次。'
          : '')
      if (await confirm('启动本轮研究？', prompt, '确认启动', 'primary'))
        await act('start', { topic, ...payload }, done)
    } catch (e) {
      explain(err(e))
    } finally {
      preview(false)
    }
  }
  const invalid = chosen.some(id => !pinned(id) && (!people[id] || !supported(people[id])))
  return (
    <form
      className="gh-form gh-settings"
      onSubmit={e => {
        e.preventDefault()
        void submit()
      }}
      onChange={() => explain('')}
    >
      {stale && (
        <div className="gh-alert" role="alert">
          本轮状态或设置已变化。请返回后重新打开，避免覆盖新的调整。
        </div>
      )}
      {base && (
        <div className="gh-edit-summary">
          <div className="gh-bar">
            <strong>本轮 #{base.id} · 暂停中</strong>
            <small>填写整轮总量，已用部分会自动扣除</small>
          </div>
          <div className="gh-metrics">
            <div>
              <Clock3 size={17} />
              <strong>{left <= 0 ? '时长不足' : '余 ' + duration(left)}</strong>
              <small>已运行 {duration(Math.floor(elapsed / 1000) * 1000)}</small>
            </div>
            <div>
              <Users size={17} />
              <strong>{bucket ? '余 ' + Math.max(0, leftCalls) + ' 次' : 'API 按金额'}</strong>
              <small>
                {bucket
                  ? bucket + '已用 ' + base.totals.counted + ' 次'
                  : '已请求 ' + base.totals.apiRequests + ' 次'}
              </small>
            </div>
            <div>
              <Wallet size={17} />
              <strong>{cashLeft ? '余 ' + cashLeft : '无付费预算'}</strong>
              <small>已用含预留 {money(base.totals.charges)}</small>
            </div>
          </div>
        </div>
      )}
      <h3>本轮总量</h3>
      <div className="gh-fields">
        {field('时长（分钟）', 'minutes', Math.floor(elapsed / 60000) + 1, 10080)}
        {bucket && field(bucket, 'calls', Math.max(1, used?.counted || 0), 20000)}
        {cash && field('总预算（元）', 'yuan', minYuan(used?.charges), 1000, 0.01)}
        {dollars && field('Claude API 预算（美元）', 'usd', minYuan(used?.usdCharges), 1000, 0.01)}
        {field('最多并行人数', 'parallel', 1, 6)}
        {hasSub && field('订阅保留线（%）', 'quotaFloor', 0, 95)}
        {field('组会间隔（分钟）', 'cadence', 0, 1440)}
        {field('探索占比（%）', 'explore', 0, 60)}
      </div>
      <label className="gh-check">
        <input type="checkbox" checked={opts.flexible} onChange={e => put('flexible', e.target.checked)} />
        主线和自由探索共用余额
      </label>
      <p>
        {opts.flexible
          ? '探索占比用于安排探索机会，两类工作都可用剩余预算。'
          : '按占比分开预留次数和经费，一方用完后不能挪用另一方的额度。'}
        探索填 0 可关闭专门的探索行动。组会填 0 关闭，启用时至少间隔 5 分钟。
      </p>
      <p>
        全局最多 {data.agents.concurrency} 人并行。
        {data.models.limit === 0
          ? '已在模型连接中关闭外部请求。'
          : hasSub
            ? '订阅与普通聊天今天共剩 ' + externalLeft + ' 次外部请求。'
            : ''}
        {hasSub ? '同一账号的订阅读数复用 10 分钟，任一适用窗口到达保留线即停。' : ''}
      </p>
      <div className="gh-bar">
        <h3>研究员 · {chosen.length} 人</h3>
        {chosen.some(id => rates[id]) && (
          <button type="button" className="link" onClick={() => changeRate({})}>
            全部改用本轮总额
          </button>
        )}
      </div>
      <p>
        DeepSeek 与 Claude API
        分币种按费用控制，记录请求次数，不占订阅回合。订阅按原生回合计，本地模型按请求计。共用总额时，一人也可能用完对应余额。
        {base ? '已有成员可在预算页单独暂停。' : '付费成员需要单独勾选。'}
      </p>
      {view.members.map(id => {
        const p = people[id],
          before = orig(id),
          on = chosen.includes(id),
          rate = rates[id]
        if (!p) return null
        const m = endpoint(id),
          valid = supported(p),
          locked = !!before,
          isPaid = paid(m)
        return (
          <div className={'gh-rate ' + (on ? 'on' : '')} key={id}>
            <label className="gh-check">
              <input
                type="checkbox"
                aria-label={'参与 · ' + p.name}
                checked={on}
                disabled={locked || !valid}
                onChange={() => set(on ? chosen.filter(k => k !== id) : [...chosen, id])}
              />
              <Avatar v={p.avatar} size={32} />
              <span>
                <strong>
                  {p.name}
                  {before?.pausedEverywhere ? ' · 跨会话暂停' : before?.held ? ' · 单独暂停' : ''}
                </strong>
                <small>
                  {providers[m.provider]} · {modelLabel(m)}
                </small>
                {before && (
                  <small>
                    {before.removed
                      ? '已移出，需新一轮授权'
                      : '已用 ' +
                        before.totals.used +
                        ' 次' +
                        (isPaid ? ' · ' + money(before.totals.charges, m.provider) : '') +
                        (!same(m, p) ? ' · 型号已变更' : '')}
                  </small>
                )}
              </span>
            </label>
            {on && (
              <div className="gh-actions">
                {rate && (
                  <RateFields
                    value={rate}
                    onChange={v => changeRate({ ...rates, [id]: v })}
                    caption={p.name}
                    paid={isPaid}
                    usd={m.provider === 'anthropic'}
                    used={before?.totals.used}
                    charged={before?.totals.charges}
                    unit={['codex', 'agy'].includes(m.provider) ? '回合' : '请求'}
                  />
                )}
                <label className="gh-check">
                  <input
                    aria-label={p.name + '共用本轮总额'}
                    type="checkbox"
                    checked={!rate}
                    onChange={() =>
                      changeRate({
                        ...rates,
                        [id]: rate
                          ? undefined
                          : { calls: opts.calls, limit: m.provider === 'anthropic' ? opts.usd : opts.yuan },
                      })
                    }
                  />
                  共用总额
                </label>
              </div>
            )}
            {!valid && (
              <button
                type="button"
                className="link"
                onClick={() => dialog({ kind: 'agents', room: view.topic.room, person: id })}
              >
                {p.control?.mode !== 'native'
                  ? '启用原生模式'
                  : p.control.paused
                    ? '成员已暂停'
                    : paid(p)
                      ? '需设置费用上限'
                      : '检查渠道'}
                <ArrowUpRight size={14} />
              </button>
            )}
          </div>
        )
      })}
      {groups.length > 0 && (
        <>
          <h3>同型号合计</h3>
          {groups.map(([key, m]) => {
            const v = ceilings[key],
              prev = base?.modelCaps.find(x => same(x, m))
            const setRate = (rate?: Rate) => combine({ ...ceilings, [key]: rate })
            return (
              <div className="gh-rate" key={key}>
                <label className="gh-check">
                  <input
                    type="checkbox"
                    checked={!!v}
                    aria-label={'限制型号 · ' + m.model}
                    onChange={() =>
                      setRate(
                        v
                          ? undefined
                          : { calls: opts.calls, limit: m.provider === 'anthropic' ? opts.usd : opts.yuan },
                      )
                    }
                  />
                  <span>
                    <strong>{modelLabel(m)}</strong>
                    <small>
                      {v ? '单独设置型号上限' : '共用本轮总额'}
                      {prev ? ' · 已用 ' + prev.used + ' 次' : ''}
                    </small>
                  </span>
                </label>
                {v && (
                  <div className="gh-actions">
                    <RateFields
                      value={v}
                      onChange={setRate}
                      caption={m.model + '合计'}
                      paid={paid(m)}
                      usd={m.provider === 'anthropic'}
                      used={prev?.used}
                      charged={prev?.charged}
                    />
                  </div>
                )}
              </div>
            )
          })}
        </>
      )}
      <h3>本轮报告</h3>
      <label>
        通俗报告撰稿人
        <select aria-label="通俗报告撰稿人" value={writer} onChange={e => setWriter(e.target.value)}>
          <option value="">仅保留原始报告</option>
          {chosen.map(id => (
            <option key={id} value={id}>
              {name(id)} ·{' '}
              {paid(endpoint(id))
                ? '付费 API'
                : endpoint(id).provider.startsWith('local')
                  ? '本地模型'
                  : '订阅'}
            </option>
          ))}
        </select>
      </label>
      <p>
        {writer
          ? '本轮结束后根据公开资料自动撰写，原始报告同时保留。' + writing + '额度不足时可在报告页查看原因。'
          : '随时可在报告页查看原始记录。勾选参与成员后可指定一位撰稿人。'}
      </p>
      <h3>实验与资料</h3>
      <label className="gh-check">
        <input
          type="checkbox"
          checked={opts.experiments}
          onChange={e => put('experiments', e.target.checked)}
        />
        {view.space?.enabled
          ? '允许 QuickJS 和研究目录内的本地计算、读写与文件分享'
          : '允许成员在隔离的 QuickJS 中运行实验'}
      </label>
      <p>
        {view.space?.enabled
          ? '研究目录已授权。型号与权限一致时，成员可接续原会话。' +
            (view.space.web ? '允许联网时兼容的客户端也能使用原生公开检索。' : '联网使用公共科研服务。')
          : '需要 Python、Node 和共享文件时，先到「研究环境」授权本课题的工作目录。'}
      </p>
      <label className="gh-check">
        <input type="checkbox" checked={opts.web} onChange={e => put('web', e.target.checked)} />
        允许检索公开网页、论文及读取已核对的 arXiv 原文
      </label>
      {continuity && (
        <p className="gh-alert" role="status">
          {continuity}
        </p>
      )}
      {opts.web && (
        <label className="gh-check">
          <input type="checkbox" checked={tracking} onChange={e => enable(e.target.checked)} />
          本轮定期查找新发表的论文
        </label>
      )}
      {opts.web && tracking && (
        <div className="gh-card gh-stack">
          <label>
            公开检索词
            <input
              value={query}
              minLength={2}
              maxLength={120}
              required
              onChange={e => write(e.target.value)}
              placeholder="例如，context compression"
            />
          </label>
          <label>
            本地关注词 · 可选
            <input
              value={watchTerms}
              maxLength={180}
              onChange={e => focus(e.target.value)}
              placeholder="例如，LLM, language model, prompt"
            />
          </label>
          <small>
            只有标题或摘要命中任一关注词才通知研究员。逗号分隔，留空则匹配完整检索词。关注词留在本机，其他候选仍可查看。
          </small>
          <div className="gh-fields">
            <label>
              间隔分钟
              <input
                type="number"
                min={60}
                max={10080}
                value={interval}
                onChange={e => adjustInterval(+e.target.value)}
              />
            </label>
            <label>
              近多少天
              <input
                type="number"
                min={1}
                max={60}
                value={days}
                onChange={e => adjustDays(+e.target.value)}
              />
            </label>
            <label>
              最多查新次数
              <input
                type="number"
                min={Math.max(1, watch?.used || 0)}
                max={12}
                value={checks}
                onChange={e => adjustChecks(+e.target.value)}
              />
            </label>
          </div>
          <p className="gh-muted">
            关键词将发送至 Crossref。独立开题结束后开始，按发表日期筛选题录，每次最多 12
            条候选。查新本身不调用模型。新线索可以唤醒已授权成员，仍计入研究预算。可在文献库停止。
          </p>
        </div>
      )}

      {!!watch?.used && <p>本轮查新已用 {watch.used} 次。改关键词或重新开启查新会沿用已用次数。</p>}
      <details className="gh-checkpoints">
        <summary>分段与无进展检查</summary>
        <p>
          一个行动段可持续请求，不另设请求次数。到达分段时间或步数后，系统会核对回执，允许接着做。连续没有进展时暂停自动唤醒。
        </p>
        {(opts.stepLimit !== 64 || opts.seconds !== 900) && (
          <button
            className="link"
            type="button"
            onClick={() => update(old => ({ ...old, stepLimit: 64, seconds: 900 }))}
          >
            使用长任务默认值（64 步、900 秒）
          </button>
        )}
        <div className="gh-fields">
          {field('工具步数', 'stepLimit', 1, 128)}
          {field('最长秒数', 'seconds', 15, 1800)}
          {field('连续无进展上限', 'patience', 2, 60)}
        </div>
      </details>
      <p>公开观点和共享实验摘要可供 Goodhell 成员查阅。原件与讨论保留原权限，私有笔记仅本人可见。</p>
      {(cash || dollars) && (
        <p className="gh-alert">
          付费成员仍受行动中心的单次行动金额与每日费用限制。订阅 Claude 使用 Antigravity
          额度，两个渠道不会自动切换。
        </p>
      )}
      <div className="gh-save">
        {issue && (
          <div role="alert" className="gh-alert">
            {issue}
          </div>
        )}
        <div className="gh-bar">
          <span>{base ? '保存后仍暂停，点「继续研究」才开始' : '运行期间需保持 Goodhell 后台服务在线'}</span>
          <div className="gh-actions">
            <button className="btn" type="button" onClick={back}>
              取消
            </button>
            <button
              type="submit"
              className="btn primary"
              disabled={busy || stale || previewing || !chosen.length || invalid}
            >
              {base ? '保存本轮设置' : '核对并启动'}
            </button>
          </div>
        </div>
      </div>
    </form>
  )
}
