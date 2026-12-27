import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './harness-fixture.mjs'
import { today, savePolicy, policy } from '../server/harness/policy.mjs'
import { confirmFlashBill } from '../server/harness/billing.mjs'
import { Hub } from '../server/harness/hub.mjs'
import { reportUsage } from '../server/usage.mjs'
import { Store } from '../server/store.mjs'

function setup(t, prior = false) {
  const f = fixture()
  t.after(() => f.cleanup())
  const {
    s,
    r,
    people: [p, b],
  } = f
  const day = s.day(),
    a = p.id
  savePolicy(s, a, { mode: 'native', requests: 6, cents: 20, dailyCents: 300, settleFlash: true })
  const bill = { day, requests: 180, gross: 2992000, fen: 100 }
  if (prior) {
    s.run('INSERT INTO agent_spend VALUES(?,?,?,?)', day, a, bill.requests, bill.gross)
    s.run(
      "INSERT INTO agent_runs(room,actor,provider,model,adapter,event,started,ended,status,requests,reserved) VALUES(?,?,?,?,'opencode','message',?,?,'ok',?,?)",
      r.id,
      a,
      p.provider,
      p.model,
      Date.now(),
      Date.now(),
      bill.requests,
      bill.gross,
    )
  }
  const go = async (callback, actor = a) =>
    new Hub(s, {}, () => {}, callback).dispatch({
      room: r,
      view: s.perspective(r.id, actor),
      signal: AbortSignal.timeout(5000),
    })
  return { ...f, a, b: b.id, bill, go }
}
const sample = { input: 13580, output: 180, cached: 11900 }

test('Flash: one statement restores room without changing spend history, limits or other actors', async t => {
  const { s, a, b, go, bill, dir } = setup(t, true)
  await assert.rejects(
    go(async ctx => ctx.bill(13028)),
    /今日原生费用预留不足/,
  )
  const old = policy(s, a)
  s.tx(() => confirmFlashBill(s, a, bill))
  assert.equal(today(s, a).reserved, 150000)
  assert.deepEqual(policy(s, a), old)
  assert.throws(() => confirmFlashBill(s, a, bill), /重复/)
  await go(async ctx => {
    ctx.bill(13028)
    assert.equal(today(s, a).reserved, 163028)
    ctx.usage(sample)
    const spent = ctx.spentMicros()
    assert(spent === 396 || spent === 792)
    assert.equal(today(s, a).reserved, 150000 + spent)
    ctx.usage(sample)
    assert.equal(ctx.spentMicros(), spent)
    assert.equal(today(s, a).settlement.measured, 1)
  })
  const stats = reportUsage(s, 1)
  assert.deepEqual(stats.dailySettlement[a], today(s, a).settlement)
  assert.equal(stats.dailyReserved[a], today(s, a).reserved)
  assert.equal(stats.dailySettlement[a].gross, bill.gross + 13028)
  assert.equal(stats.dailySettlement[a].confirmed, 180)
  assert.equal(stats.dailySettlement[a].held, 0)
  assert.equal(today(s, a).requests, 181)
  assert.equal(today(s, b).reserved, 0)
  assert.equal(today(s, a, '2099-03-01').reserved, 0)
  const current = today(s, a)
  const reopened = new Store(dir)
  try {
    assert.deepEqual(today(reopened, a), current)
    assert.deepEqual(policy(reopened, a), old)
  } finally {
    reopened.close()
  }
})
test('Flash: the complete per-request receipt releases the hold in the same turn, preserving every guard', async t => {
  const { s, a, go } = setup(t)
  savePolicy(s, a, { ...policy(s, a), requests: 3, cents: 2, dailyCents: 3 })
  await go(async ctx => {
    assert.throws(() => ctx.bill(20001), /单次行动费用预留不足/)
    ctx.bill(18000)
    assert.throws(() => ctx.bill(18000), /单次行动费用预留不足/)
    ctx.usage(sample)
    ctx.bill(18000)
    ctx.usage(sample)
    ctx.bill(18000)
    assert.throws(() => ctx.bill(20), /请求次数用完/)
    assert.equal(ctx.spentMicros(), today(s, a).reserved)
  })
  assert.equal(today(s, a).settlement.held, 18000)
  assert.equal(today(s, a).settlement.gross, 54000)
  await assert.rejects(
    go(async ctx => ctx.bill(14000)),
    /今日原生费用预留不足/,
  )
  assert.equal(today(s, a).requests, 3)
})
test('Flash: partial and missing reports retain the hold, non-opted members retain all holds', async t => {
  const { s, a, b, go } = setup(t)
  await go(async ctx => {
    for (const data of [
      { total: 100 },
      { input: 20, output: 2 },
      { input: 2, output: 1, cached: 5 },
      { input: 1, output: 5, total: 20, cached: 1 },
      undefined,
    ]) {
      ctx.bill(11000)
      if (data) ctx.usage(data)
    }
    assert.equal(ctx.spentMicros(), 55000)
  })
  assert.equal(today(s, a).reserved, 55000)
  assert.equal(today(s, a).settlement, undefined)
  await go(async ctx => {
    ctx.bill(12000)
    ctx.usage(sample)
  }, b)
  assert.equal(today(s, b).reserved, 12000)
  assert.equal(today(s, b).settlement, undefined)
})
test('Flash: reject stale, concurrent, cross-model, cross-member and malformed statements', t => {
  const { s, a, b, bill } = setup(t, true)
  for (const patch of [
    { gross: 1 },
    { requests: 2 },
    { day: '2001-01-01' },
    { fen: 0 },
    { fen: 0.1 },
    { extra: true },
  ]) {
    assert.throws(() => confirmFlashBill(s, a, { ...bill, ...patch }))
  }
  assert.throws(() => confirmFlashBill(s, b, bill))
  s.run("UPDATE agent_runs SET status='running' WHERE actor=?", a)
  assert.throws(() => confirmFlashBill(s, a, bill), /正在行动/)
  s.run("UPDATE agent_runs SET status='ok',model='deepseek-v4-pro' WHERE actor=?", a)
  assert.throws(() => confirmFlashBill(s, a, bill), /其他渠道/)
  assert.equal(today(s, a).reserved, bill.gross)
  assert.equal(s.all('SELECT * FROM agent_costs').length, 0)
})
