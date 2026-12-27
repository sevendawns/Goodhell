// Real OpenCode + stdio MCP, local fixture with synthetic SSE and no secrets.
import assert from 'node:assert/strict'
import { fixture, streamResponse } from './harness-fixture.mjs'
import { Chat } from '../server/chat.mjs'
import { drive } from '../server/harness/adapter.mjs'
import { Research } from '../server/lab/runner.mjs'
import { createLab, createTopic } from '../server/lab/core.mjs'
import { publish } from '../server/lab/board.mjs'
import { readBrief } from '../server/lab/briefs.mjs'
import { totals } from '../server/lab/limits.mjs'
import { savePolicy } from '../server/harness/policy.mjs'

for (const [provider, model] of [
  ['deepseek', 'deepseek-flash'],
  ['anthropic', 'claude-sonnet-4-6'],
  ['local9', ''],
]) {
  const f = fixture(provider, model, 1)
  const {
    s,
    people: [p],
  } = f
  savePolicy(s, p.id, { mode: 'native', cents: 300, dailyCents: 1000 })
  const deny = () => assert.fail('unexpected external request')
  const chat = new Chat(s, { endpoint: deny, reply: deny }, () => {}, { semantic: false })
  const runner = new Research(s, chat)
  const members = [p.id]
  const lab = createLab(s, { name: '报告测试', members })
  const t = createTopic(s, { lab: lab.id, title: '模拟会议改期', goal: '检查更正', members, blind: false })
  let count = 0,
    toolnames,
    context
  const fen = provider === 'deepseek' ? 100 : 0,
    usdCents = provider === 'anthropic' ? 150 : 0
  try {
    runner.ready()
    const { batch } = runner.start({
      topic: t.id,
      writer: p.id,
      minutes: 10,
      parallel: 1,
      explore: 0,
      calls: 10,
      fen,
      usdCents,
      web: false,
      experiments: false,
      members: [{ actor: p.id, provider, model, calls: 10, fen, usdCents }],
    })
    const { entry } = publish(s, t.id, 'me', { title: '模拟纠错', body: '唯一公开材料 72039', kind: '反例' })
    s.note(t.room, p.id, '绝不可发送 22049', null, 'memory')
    const draft = {
      summary: '模拟实验通过了。',
      question: '能记住时间吗？',
      findings: '第二次纠正后能找到时间。',
      unverified: '缺少其他样本。',
      next: '用更多对话复核。',
      sources: [entry],
    }
    chat.hub.driver = x =>
      drive({
        ...x,
        transport: async body => {
          count++
          toolnames = body.tools.map(x => x.name || x.function.name)
          context = JSON.stringify(body.messages)
          return streamResponse(body, count, ['submit_report', draft])
        },
      })
    runner.control(t.id, 'finish')
    runner.tick()
    await Promise.all([...runner.briefs.active.values()].map(x => x.done))
    const record = s.one('SELECT state,reason FROM lab_briefs WHERE batch=?', batch)
    assert.equal(record.state, 'ready', JSON.stringify(record))
    assert.deepEqual(toolnames, ['goodhell_submit_report'])
    assert.match(context, /唯一公开材料 72039/)
    assert.doesNotMatch(context, /绝不可发送|独立 AI，合成测试/)
    assert.deepEqual(readBrief(s, t.id, batch).body, draft)
    assert.equal(totals(s, batch).used, 1)
    assert.equal(count, 1)
    assert.equal(s.one('SELECT status FROM agent_runs').status, 'ok')
    console.log(provider, 'one request, independent snapshot, report stored, no second charge')
  } finally {
    runner.close()
    chat.shutdown()
    f.cleanup()
  }
}
