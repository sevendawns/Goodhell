// Real OpenCode ACP and MCP, entirely synthetic model transport and document.
// No provider credentials or service calls are available to this test.
import assert from 'node:assert/strict'
import { streamResponse } from './harness-fixture.mjs'
import { setup, samplePDF } from './lab-fixture.mjs'
import { addDocument } from '../server/lab/library.mjs'
import { Research } from '../server/lab/runner.mjs'
import { Chat } from '../server/chat.mjs'
import { budget } from '../server/lab/limits.mjs'
import { requireTopic } from '../server/lab/core.mjs'
import { drive } from '../server/harness/adapter.mjs'
import { savePolicy } from '../server/harness/policy.mjs'
const { s, t, people, a, cleanup } = setup(
  { after() {} },
  { count: 1, provider: 'deepseek', model: 'deepseek-flash' },
)
// Synthetic preflight reservations include the MCP tool schema. Test both
// an intentionally insufficient per-action cap and an affordable full run.
const tight = process.argv.includes('--tight')
savePolicy(s, a, { mode: 'native', cents: tight ? 6 : 20, dailyCents: 50 })
const deny = () => assert.fail('no external transport')
const chat = new Chat(s, { endpoint: deny, reply: deny }, () => {}, { semantic: false })
let offset = 0
const runner = new Research(s, chat, { now: () => Date.now() + offset })
let calls = 0
const p = people[0]
try {
  runner.ready()
  const { doc } = await addDocument(s, t.id, 'me', { title: 'Reading corrections' }, { bytes: samplePDF() })
  const steps = [
    ['lab_board', {}],
    ['lab_read', { doc, page: 1 }],
    ['lab_read', { doc, page: 1, image: true }],
    ['lab_annotation', { doc, page: 1, action: 'comment', text: '该页的论据涉及纠错。' }],
    [
      'lab_trial',
      { title: '两个标签', code: 'print([stats.mean(data),stats.median(data)])', input: '[1,2,9]' },
    ],
    [
      'lab_finding',
      {
        kind: '证据',
        title: '值不同',
        body: '本例有差异。',
        links: [
          { kind: 'trial', target: 1 },
          { kind: 'doc', target: doc, page: 1 },
        ],
      },
    ],
    ['send_message', { text: '复现记录在实验 1。' }],
    ['lab_next', { intent: '等反馈' }],
  ]
  const returned = []
  const seen = []
  chat.hub.driver = c =>
    drive({
      ...c,
      transport: async body => {
        assert.equal(body.model, p.model)
        assert.ok(body.tools.some(t => t.function?.name === 'goodhell_lab_read'))
        assert(
          !body.tools
            .find(t => t.function?.name === 'goodhell_lab_board')
            ?.function?.parameters?.required?.includes('kind'),
        )
        assert(!body.tools.some(t => t.function?.name.includes('send_private')))
        const images = body.messages
          .filter(x => x.role === 'user' && Array.isArray(x.content))
          .flatMap(x => x.content.filter(p => p.type === 'image_url'))
        if (images.length) {
          assert.equal(images.length, 1)
          assert.match(images[0].image_url.url, /^data:image\/jpeg;base64,/)
          seen.push(calls + 1)
        }
        const last = body.messages.filter(x => x.role === 'tool').at(-1)
        if (last) returned.push(last.content)
        calls++
        return streamResponse(body, calls, steps[calls - 1])
      },
    })
  runner.start({
    topic: t.id,
    calls: 9,
    fen: 200,
    minutes: 5,
    parallel: 1,
    explore: 0,
    web: false,
    experiments: true,
    members: [{ actor: a, model: p.model, provider: p.provider, calls: 9, fen: 200 }],
  })
  runner.tick()
  await Promise.all([...runner.active.values()].map(x => x.done))
  offset += 15000
  runner.tick()
  const result = budget(s, requireTopic(s, t.id))
  const logs = s.all('SELECT status,tool,result FROM agent_calls')
  console.log(
    s.all('SELECT requests,detail,status FROM agent_runs'),
    logs.map(x => [x.tool, x.status, ...(x.status === 'error' ? [x.result.slice(0, 200)] : [])]),
    result.totals,
  )
  if (tight) {
    assert(calls > 0 && calls < 9)
    assert.equal(result.totals.used, calls)
    assert.equal(result.totals.tokens, 18 * calls)
    assert.match(
      s.one('SELECT detail FROM agent_runs ORDER BY id DESC LIMIT 1').detail,
      /费用预留不足|剩余预算/,
    )
    assert.equal(logs.length, calls)
    assert(logs.every(x => x.status === 'ok'))
    console.log('Stopped before the unaffordable synthetic request.')
  } else {
    assert.equal(calls, 9)
    assert.deepEqual(seen, [4])
    assert.equal(result.totals.used, 9)
    assert.equal(result.totals.tokens, 162)
    assert.equal(returned.length, steps.length)
    if (logs.length !== steps.length) console.log(returned.map(x => x.slice(0, 420)))
    assert.ok(logs.every(x => x.status === 'ok'))
    assert.match(returned[0], /items/)
    assert.match(returned[1], /Retention depends/)
    assert.match(returned[4], /4,\s*2/)
    assert.equal(s.last(t.room).body, steps[6][1].text)
    assert.equal(s.one('SELECT count(*) n FROM lab_links').n, 2)
    assert.equal(result.totals.apiRequests, 9)
    assert.equal(result.totals.counted, 0)
    assert.equal(result.members[0].resting, true)
    assert.equal(requireTopic(s, t.id).state, 'waiting')
    console.log('Research offline OpenCode ACP passed.')
  }
} finally {
  runner.close()
  chat.shutdown()
  cleanup()
}
