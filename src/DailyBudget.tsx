import type { AgentPolicy } from './lib'
import './budget.css'

export type Settlement = {
  gross: number
  used: number
  held: number
  fen: number | null
  confirmed: number
  measured: number
}
const dollars = (n: number) => '$' + (n / 1e6).toFixed(6).replace(/(\.\d{2,}?)0+$/, '$1')

export function DailyBudget({
  policy,
  reserved,
  settlement,
  draft = false,
}: {
  policy?: AgentPolicy
  reserved: number
  settlement?: Settlement
  draft?: boolean
}) {
  if (policy?.mode !== 'native') return null
  const limit = policy.dailyCents * 10000
  const left = Math.max(0, limit - reserved)
  const pct = limit ? Math.min(100, (reserved / limit) * 100) : 0
  return (
    <section className="dailyBudget" aria-label="今日原生预算">
      <div>
        <b>
          {draft ? '保存后可预留' : '今日可预留'} {dollars(left)}
        </b>
        <span>
          {settlement ? '预算占用' : '已预留'} {dollars(reserved)} / {dollars(limit)}
        </span>
      </div>
      <div className="budgetMeter" aria-hidden="true">
        <i style={{ width: pct + '%' }} />
      </div>
      {settlement && (
        <section className="settlement">
          {settlement.fen != null && (
            <div>
              账单校准 {settlement.confirmed} 次 · ¥{(settlement.fen / 100).toFixed(2)}，计入{' '}
              {dollars(settlement.fen * 1500)}
            </div>
          )}
          {settlement.measured > 0 && (
            <div>
              按用量结算 {settlement.measured} 次 · {dollars(settlement.used - (settlement.fen || 0) * 1500)}
            </div>
          )}
          {settlement.held > 0 && <div>其他请求仍预留 {dollars(settlement.held)}</div>}
          {settlement.gross > reserved && <div>已释放多余预留 {dollars(settlement.gross - reserved)}</div>}
        </section>
      )}
      <small>
        单次行动上限 {dollars(policy.cents * 10000)} · 本机零点重置。
        {policy.settleFlash
          ? 'Flash 先预留，收到完整用量后按价格表结算，回执不全时保留预留。'
          : '预留按请求大小和最大输出估算。'}
        实际扣款见服务商账单。
      </small>
    </section>
  )
}
