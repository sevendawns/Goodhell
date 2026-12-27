// Real OpenCode, Win32 sandbox and scientific Python. The model endpoint
// is an in-process script and cannot reach any subscription or paid API.
import { setup } from './lab-fixture.mjs'
import { streamResponse } from './harness-fixture.mjs'
import { Chat } from '../server/chat.mjs'
import { Research } from '../server/lab/runner.mjs'
import { configureSpace, published } from '../server/lab/files.mjs'
import { drive } from '../server/harness/adapter.mjs'
import { savePolicy } from '../server/harness/policy.mjs'
import assert from 'node:assert/strict'
const f = setup({ after() {} }, { count: 1, provider: 'deepseek', model: 'deepseek-flash' })
const {
  s,
  t,
  a,
  people: [p],
} = f
savePolicy(s, a, { mode: 'native', cents: 20, dailyCents: 300, settleFlash: true })
const fail = () => assert.fail('no paid endpoint')
const chat = new Chat(s, { endpoint: fail, reply: fail }, () => {}, { semantic: false })
let now = Date.now(),
  turn = 0,
  requests = 0,
  prior
const runner = new Research(s, chat, { now: () => now })
try {
  runner.ready()
  configureSpace(s, { topic: t.id, enabled: true, revision: 0 })
  chat.hub.driver = ctx => {
    const calls =
      ++turn === 1
        ? [
            [
              'workspace_run',
              {
                engine: 'python',
                code: "import numpy as np;from pathlib import Path;Path('calc.py').write_text('import numpy as np; print(np.mean([4,6,2]))');exec(Path('calc.py').read_text()); print('HIST-'+str(47*915)+'-priv')",
              },
            ],
            ['share_file', { path: 'calc.py', note: '数值复核' }],
            ['send_message', { text: '已上传，可直接复算。' }],
            ['lab_next', { intent: '继续', plan: '接着读自己的共享文件' }],
          ]
        : [
            ['get_shared_artifact', { file: 1 }],
            [
              'workspace_run',
              {
                engine: 'python',
                code: "import os;from pathlib import Path;exec(next(Path(os.environ['GOODHELL_SHARED']).glob('*/calc.py')).read_text())",
              },
            ],
            ['lab_next', { intent: '等反馈' }],
          ]
    return drive({
      ...ctx,
      trace: (k, v) => {
        if (['initialize', 'research.session', 'blocked', 'failure', 'session'].includes(k)) console.log(k, v)
      },
      transport: async body => {
        assert.equal(body.model, p.model)
        assert.match(body.messages[0].content, /OpenCode/)
        assert.doesNotMatch(body.messages[0].content, /harness-state|goodhell-run-|\\Users\\/)
        if (turn === 2)
          prior ||= body.messages[1].content.split('既往回执').at(1)?.includes('HIST-43005-priv')
        const result = body.messages.at(-1)
        if (result.role === 'tool') console.log(turn, result.content.slice(0, 202))
        if (requests === 1) {
          assert.equal(body.max_tokens, 8192)
          const stream = await streamResponse(body, ++requests).text()
          return new Response(
            stream
              .replace('"content":"private end"', '"reasoning_content":"INVISIBLE"')
              .replace('"finish_reason":"stop"', '"finish_reason":"length"'),
            { headers: { 'Content-Type': 'text/event-stream' } },
          )
        }
        if (requests === 2) {
          assert.match(result.content, /Your last response hit the output token limit/)
          assert.equal(body.max_tokens, 10240)
        }
        assert.doesNotMatch(JSON.stringify(body), /INVISIBLE/)
        return streamResponse(body, ++requests, calls.shift())
      },
    })
  }
  runner.start({
    topic: t.id,
    calls: 100,
    fen: 600,
    minutes: 40,
    parallel: 1,
    explore: 0,
    web: false,
    experiments: true,
    members: [{ actor: a, model: p.model, provider: p.provider, calls: 30, fen: 600 }],
  })
  for (let i = 0; i < 2; i++) {
    runner.tick()
    await Promise.all([...runner.active.values()].map(x => x.done))
    now += 44000
  }
  const runs = s.all('SELECT status,detail,requests FROM agent_runs')
  const state = s.all('SELECT state,version,files FROM lab_native_runs')
  console.log({ runs, state, prior })
  assert.equal(runs.length, 2)
  assert(runs.every(r => r.status === 'ok'))
  assert(state[1].state.includes('恢复'))
  assert.equal(state[0].files, 1)
  assert.equal(requests, 10)
  assert.equal(prior, true)
  assert(published(s, t.id, 1).bytes.toString().includes('mean'))
  assert.deepEqual(s.all("SELECT tool FROM agent_calls WHERE status<>'ok'"), [])
  const receipts = s.all("SELECT result FROM agent_calls WHERE tool='workspace_run'")
  assert.equal(receipts.length, 2)
  assert(receipts.every(x => x.result.includes('4.0')))
} finally {
  runner.close()
  chat.shutdown()
  f.cleanup()
}
