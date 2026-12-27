// Real OpenCode ACP + synthetic Anthropic stream, no provider account.
import { setup } from './lab-fixture.mjs'
import { streamResponse } from './harness-fixture.mjs'
import { Chat } from '../server/chat.mjs'
import { Research } from '../server/lab/runner.mjs'
import { configureSpace, published } from '../server/lab/files.mjs'
import { drive } from '../server/harness/adapter.mjs'
import { savePolicy } from '../server/harness/policy.mjs'
import { budget } from '../server/lab/limits.mjs'
import { requireTopic } from '../server/lab/core.mjs'
import assert from 'node:assert/strict'

const model = 'claude-sonnet-5-6',
  provider = 'anthropic'
const f = setup({ after() {} }, { count: 1, provider, model })
const { s, t, a } = f
const fail = () => assert.fail('no real inference')
const chat = new Chat(s, { endpoint: fail, reply: fail }, () => {}, { semantic: false })
let now = Date.now(),
  turn = 0,
  requests = 0,
  prior,
  error
const runner = new Research(s, chat, { now: () => now })
try {
  runner.ready()
  savePolicy(s, a, {
    mode: 'native',
    cents: 450,
    dailyCents: 950,
    reasoning: { provider, model, research: 'xhigh' },
  })
  configureSpace(s, { topic: t.id, enabled: true, revision: 0 })
  chat.hub.driver = ctx => {
    const calls =
      ++turn === 1
        ? [
            [
              'workspace_run',
              {
                engine: 'python',
                code: "from pathlib import Path;Path('number.txt').write_text('7.4');print('TEST-'+str(145*312)+'-pri')",
              },
            ],
            ['share_file', { path: 'number.txt', note: '价格隔离测试' }],
            ['lab_next', { intent: '继续', plan: '复查文件' }],
          ]
        : [
            ['get_shared_artifact', { file: 1 }],
            ['lab_next', { intent: '等反馈' }],
          ]
    return drive({
      ...ctx,
      trace: (k, v) => {
        if (k === 'blocked' || k === 'failure') console.log(k, v)
      },
      transport: async (body, { count }) => {
        try {
          assert.equal(body.model, model)
          assert.deepEqual(body.output_config, { effort: 'xhigh' })
          assert.deepEqual(body.thinking, { type: 'adaptive' })
          assert(!JSON.stringify(body.messages).includes('harness-state'))
          if (count === 1) assert(!JSON.stringify(body.messages).includes('MOCK-SIG-'))
          else assert.match(JSON.stringify(body.messages), /MOCK-SIG-/)
          if (turn === 2) prior ||= JSON.stringify(body.messages[0]).includes('TEST-45240-pri')
          const call = calls.shift()
          const stream = streamResponse(body, ++requests, call)
          if (!call) return stream
          const text = (await stream.text()).replaceAll('"index":0', '"index":1')
          const k = text.indexOf('event: content_block_start')
          const blocks = [
            {
              type: 'content_block_start',
              index: 0,
              content_block: { type: 'thinking', thinking: '', signature: '' },
            },
            {
              type: 'content_block_delta',
              index: 0,
              delta: { type: 'thinking_delta', thinking: 'MOCK-ONLY' },
            },
            {
              type: 'content_block_delta',
              index: 0,
              delta: { type: 'signature_delta', signature: 'MOCK-SIG-' + requests },
            },
            { type: 'content_block_stop', index: 0 },
          ]
            .map(v => 'event: ' + v.type + '\ndata: ' + JSON.stringify(v) + '\n\n')
            .join('')
          return new Response(text.slice(0, k) + blocks + text.slice(k), {
            headers: { 'Content-Type': 'text/event-stream' },
          })
        } catch (e) {
          error = e
          throw e
        }
      },
    })
  }
  runner.start({
    topic: t.id,
    calls: 0,
    fen: 0,
    usdCents: 800,
    minutes: 30,
    parallel: 1,
    explore: 0,
    web: false,
    experiments: true,
    members: [{ actor: a, model, provider, calls: 0, fen: 0, usdCents: 800 }],
  })
  for (let i = 0; i < 2; i++) {
    runner.tick()
    await Promise.all([...runner.active.values()].map(x => x.done))
    if (error) throw error
    now += 60000
  }
  const runs = s.all('SELECT status,detail,requests FROM agent_runs')
  const state = s.all('SELECT state,version,files FROM lab_native_runs')
  const costs = budget(s, requireTopic(s, t.id)).totals
  console.log({ runs, state, costs })
  assert.equal(runs.length, 2)
  assert(runs.every(r => r.status === 'ok'))
  assert(state[1].state.includes('恢复'))
  assert.equal(requests, 7)
  assert.equal(prior, true)
  assert.equal(costs.charges, 0)
  assert.equal(costs.counted, 0)
  assert.equal(costs.usdCharges, 80_000 * requests)
  assert(published(s, t.id, 1).bytes.toString().includes('7.4'))
  assert(!JSON.stringify(s.all('SELECT * FROM agent_calls')).includes('MOCK-'))
} finally {
  runner.close()
  chat.shutdown()
  f.cleanup()
}
