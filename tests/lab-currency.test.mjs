// No model transport, account or key. Feed the same metering methods as ACP.
import test from 'node:test'
import assert from 'node:assert/strict'
import { hasRoomForReview } from '../server/coordination.mjs'
import { setup } from './lab-fixture.mjs'
import { Chat } from '../server/chat.mjs'
import { Research } from '../server/lab/runner.mjs'
import { savePolicy } from '../server/harness/policy.mjs'
import { budget, currentRun, remaining } from '../server/lab/limits.mjs'
import { requireTopic } from '../server/lab/core.mjs'
import { bundle, render } from '../server/lab/report.mjs'

test('Claude API 美元与 DeepSeek 人民币分别授权、并发结算，暂停修改不能透支或借用别的币种', async ctx => {
  const { s, t, a, b, people } = setup(ctx, { count: 2, provider: 'deepseek', model: 'deepseek-flash' })
  const model = 'claude-sonnet-5-6'
  s.savePerson({ ...people[1], id: b, provider: 'anthropic', model })
  savePolicy(s, b, { mode: 'native', cents: 200, dailyCents: 400 })
  const deny = () => assert.fail('no external inference')
  const chat = new Chat(s, { reply: deny, endpoint: deny }, () => {}, { semantic: false })
  const r = new Research(s, chat, { enabled: false })
  const get = () => budget(s, requireTopic(s, t.id))
  try {
    r.ready()
    const members = [
      { actor: a, provider: 'deepseek', model: 'deepseek-flash', calls: 22, fen: 85 },
      { actor: b, provider: 'anthropic', model, calls: 31, fen: 0, usdCents: 90, pooled: true },
    ]
    const item = {
      topic: t.id,
      minutes: 20,
      parallel: 2,
      web: false,
      experiments: true,
      calls: 0,
      explore: 20,
      fen: 100,
      usdCents: 90,
      members,
      modelCaps: [{ provider: 'anthropic', model, fen: 0, usdCents: 40 }],
    }
    assert.throws(() => r.preview({ ...item, usdCents: 0 }), /美元|共用/)
    assert.throws(() => r.preview({ ...item, fen: 0 }), /人民币/)
    assert.throws(() => r.preview({ ...item, members: [members[0], { ...members[1], fen: 1 }] }), /美元|付费/)
    assert.throws(
      () => r.preview({ ...item, modelCaps: [{ provider: 'anthropic', model, fen: 50 }] }),
      /币种/,
    )
    assert(r.preview(item).members.every(m => m.calls === 0))
    const beforeCount = s.counts()
    const countedOut = { pref: () => 1, counts: () => [{ provider: 'codex', total: 1 }] }
    assert(hasRoomForReview(countedOut, s.person(b), false, true))
    assert(!hasRoomForReview(countedOut, s.person(b), false, false))
    chat.hub.driver = async x => {
      if (x.provider === 'anthropic') {
        x.bill(210000)
        x.onResponse()
        x.usage({ input_tokens: 1000, output_tokens: 300 })
        x.bill(200000)
        x.onResponse()
        // Missing the second usage receipt keeps exactly 20 cents reserved.
      } else {
        x.bill(30000)
        x.onResponse()
      }
      await x.invoke('lab_next', { intent: '休息' })
    }
    r.start(item)
    r.tick()
    await Promise.all([...r.active.values()].map(x => x.done))
    const b1 = get(),
      agg = b1.totals
    assert.equal(agg.counted, 0)
    assert.equal(agg.apiRequests, 3)
    assert.equal(agg.charges, 200000000)
    assert.equal(agg.usdCharges, 205000000)
    assert.equal(agg.usdHeld, 410000000)
    assert.equal(agg.pending, 2)
    assert.equal(b1.main.usdNano, 515000000)
    assert.equal(b1.exploration.usdNano, 180000000)
    assert.equal(b1.members.find(x => x.actor === b).totals.charges, 205000000)
    const run = currentRun(s, requireTopic(s, t.id))
    assert.equal(remaining(s, run, b, false).nano, 195000000)
    assert.equal(remaining(s, run, a, false).nano, 600000000)
    assert.equal(
      s.counts().reduce((n, x) => n + x.total, 0),
      beforeCount.reduce((n, x) => n + x.total, 0),
    )
    r.control(t.id, 'pause')
    const state = get()
    const edit = settings => ({ topic: t.id, batch: state.id, revision: state.revision, settings })
    assert.throws(() => r.revise(edit({ usdCents: 20, fen: 200 })), /至少 \$0.21/)
    assert.throws(() => r.revise(edit({ usdCents: 120, fen: 19 })), /至少 ¥0.20/)
    r.revise(edit({ usdCents: 55, fen: 66 }))
    const next = get()
    assert.equal(next.usdNano, 550000000)
    assert.equal(next.nano, 660000000)
    assert.equal(next.members.find(x => x.actor === b).nano, 550000000)
    assert.deepEqual(next.totals, agg)
    const report = render(s, bundle(s, t.id), '测试')
    assert.match(report, /¥0.2000/)
    assert.match(report, /\$0.2050/)
  } finally {
    r.close()
    chat.shutdown()
  }
})
