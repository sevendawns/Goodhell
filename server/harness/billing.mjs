// Integer micro-USD. The gross preflight reserve remains immutable in
// agent_spend, agent_runs and usage_log. Each accepted receipt replaces one
// hold for admission only, without granting new requests or changing prices.
import { z } from 'zod'
import { check } from '../store.mjs'

export const flashModel = (provider, model) =>
  provider === 'deepseek' && /^(?:deepseek-flash|deepseek-v4-flash|deepseek-v4-flash-vision-exp)$/.test(model)

export function budgetForDay(s, actor, day = s.day()) {
  const raw = s.one('SELECT requests,reserved FROM agent_spend WHERE actor=? AND day=?', actor, day)
  if (!raw) return { requests: 0, reserved: 0 }
  const adjustments = s.one(
    `SELECT sum(requests) n, sum(gross) gross, sum(used) used,
      max(fen) fen, sum(CASE WHEN entry=0 THEN requests ELSE 0 END) confirmed
    FROM agent_costs WHERE actor=? AND day=?`,
    actor,
    day,
  )
  if (!adjustments.n) return raw
  check(
    adjustments.gross <= raw.reserved && adjustments.n <= raw.requests,
    '费用明细与预留记录不一致，请核对后再发起请求。',
  )
  const held = raw.reserved - adjustments.gross
  return {
    requests: raw.requests,
    reserved: held + adjustments.used,
    settlement: {
      gross: raw.reserved,
      held,
      used: adjustments.used,
      fen: adjustments.fen,
      confirmed: adjustments.confirmed,
      measured: adjustments.n - adjustments.confirmed,
    },
  }
}

// An owner-supplied statement is a single checkpoint for the specified
// calendar day. Bind it to the exact count and gross reserve the owner saw.
// No later, in-flight, other-member or differently priced calls are covered.
const statement = z.strictObject({
  day: z.string().regex(/^\d{4}-\d\d-\d\d$/),
  requests: z.number().int().positive(),
  gross: z.number().int().positive(),
  fen: z.number().int().positive().max(100000000),
})
export function confirmFlashBill(s, actor, amount) {
  const { day, requests, gross, fen } = statement.parse(amount)
  const p = s.person(actor)
  check(flashModel(p?.provider, p?.model) && s.day() === day, '账单日期或模型已变化。')
  check(
    !s.one("SELECT 1 FROM agent_runs WHERE actor=? AND status='running' LIMIT 1", actor),
    '成员正在行动，账单暂不可核对。',
  )
  check(
    !s.one('SELECT 1 FROM agent_costs WHERE actor=? AND day=? LIMIT 1', actor, day),
    '当日已有结算记录，请勿重复导入。',
  )
  const current = budgetForDay(s, actor, day)
  check(current.requests === requests && current.reserved === gross, '累计请求或预留已变化，请重新核对账单。')
  const start = new Date(day + 'T00:00:00')
  const end = new Date(start)
  end.setDate(start.getDate() + 1)
  const totals = s.one(
    `SELECT sum(requests) n,sum(reserved) gross FROM agent_runs
    WHERE actor=? AND provider=? AND model=? AND started>=? AND started<?`,
    actor,
    p.provider,
    p.model,
    +start,
    +end,
  )
  check(
    totals.n === requests && totals.gross === gross,
    '当日记录包含其他渠道、模型或缺失的行动，不能整日校准。',
  )
  // Flash's two published tariffs use the same ratio in both periods for
  // hits, misses and output. 1 CNY fen corresponds to 1,500 micro-USD.
  const used = fen * 1500
  s.run(
    'INSERT INTO agent_costs(actor,day,entry,requests,gross,used,fen,created) VALUES(?,?,0,?,?,?,?,?)',
    actor,
    day,
    requests,
    gross,
    used,
    fen,
    Date.now(),
  )
}

// Only the verified relay's per-request telemetry can complete a hold. Total-
// only reports, invalid splits, no prices and incomplete streams retain it.
// A cumulative correction replaces the previous adjustment, never adds twice.
export function settleFlash(s, { day, actor, entry, run, gross }) {
  const row = s.one(
    `SELECT provider,model,total,input,output,cached,written,nano
      FROM usage_log WHERE id=? AND actor=? AND run=? AND reserved=? AND mode='native'`,
    entry,
    actor,
    run,
    gross,
  )
  if (!row || !flashModel(row.provider, row.model)) return gross
  const complete =
    Number.isSafeInteger(row.nano) &&
    row.nano > 0 &&
    row.input > 0 &&
    Number.isSafeInteger(row.output) &&
    row.output >= 0 &&
    row.total === row.input + row.output &&
    Number.isSafeInteger(row.cached) &&
    row.cached >= 0 &&
    row.cached <= row.input &&
    !row.written
  if (!complete) {
    s.run('DELETE FROM agent_costs WHERE actor=? AND day=? AND entry=? AND entry>0', actor, day, entry)
    return gross
  }
  const used = Math.ceil(row.nano / 1000)
  s.run(
    `INSERT INTO agent_costs(actor,day,entry,requests,gross,used,created)
    VALUES(?,?,?,1,?,?,?) ON CONFLICT(actor,day,entry)
    DO UPDATE SET used=excluded.used WHERE gross=excluded.gross`,
    actor,
    day,
    entry,
    gross,
    used,
    Date.now(),
  )
  return used
}
