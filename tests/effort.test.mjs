import test from 'node:test'
import assert from 'node:assert/strict'
import {
  levels,
  resolveEffort,
  parameters,
  scene,
  verifyCodex,
  codexLevels,
} from '../server/harness/reasoning.mjs'
import { usageDelta } from '../server/harness/durable.mjs'
import { ToolContinuity } from '../server/harness/tool-continuity.mjs'
import { outgoing } from '../server/harness/relay.mjs'
const settings = {
  provider: 'codex',
  model: 'astra',
  chat: 'medium',
  idle: 'low',
  quick: 'high',
  research: 'max',
  review: 'ultra',
}
const args = (p, config = p, opts = {}) =>
  resolveEffort({ list: async () => assert.fail('must not call catalog') }, p, { reasoning: config }, opts)

test('chat, idle, work, study, independent review and explicit native use the right scoped effort', async () => {
  const p = { provider: 'codex', model: 'astra' }
  for (const [opt, name] of [
    [{}, 'chat'],
    [{ idle: true }, 'idle'],
    [{ reviewAt: 0 }, 'idle'],
    [{ event: 'consolidate' }, 'idle'],
    [{ job: { phase: 'work' } }, 'quick'],
    [{ job: { phase: 'review' } }, 'review'],
    [{ study: {} }, 'research'],
    [{ study: { review: true } }, 'review'],
  ]) {
    assert.equal(scene(opt), name)
    const actual = await args(p, settings, opt)
    assert.deepEqual(actual, { model: p.model, scene: name, requested: settings[name] })
  }
  assert.equal(
    (await args(p, { ...settings, review: undefined }, { study: { review: true } })).requested,
    'max',
  )
  assert.equal((await args(p, { ...settings, review: 'native' }, { study: { review: true } })).requested, '')
  assert.equal((await args({ ...p, model: 'sol' }, settings, { study: {} })).requested, '')
  assert.equal((await args(p, undefined, { study: {} })).requested, '')
  const opts = codexLevels({
    defaultReasoningEffort: 'high',
    supportedReasoningEfforts: [
      { reasoningEffort: 'max' },
      { reasoningEffort: 'high' },
      { reasoningEffort: 'max' },
      { reasoningEffort: 'fake / option' },
    ],
  })
  assert.deepEqual(opts, { levels: ['max', 'high'], baseline: 'high' })
  assert.throws(() => verifyCodex(opts, 'persistent'), /未列出/)
  assert.doesNotThrow(() => verifyCodex(opts, ''))
})
test('Antigravity never crosses vendor, model generation or subscription family for a setting', async () => {
  const model = 'claude-sonnet-5-5-high',
    p = { provider: 'agy', model }
  const rows = [model, 'claude-sonnet-5-5-low', 'claude-sonnet-5-6-max', 'gemini-4-neon-ultra'].map(id => ({
    id,
  }))
  const available = levels('agy', model, rows)
  assert.deepEqual(available.levels, ['high', 'low'])
  const resolve = research =>
    resolveEffort(
      {
        list: async id => {
          assert.equal(id, 'agy')
          return rows
        },
      },
      p,
      { reasoning: { ...p, research } },
      { study: {} },
    )
  assert.equal((await resolve('low')).model, 'claude-sonnet-5-5-low')
  await assert.rejects(resolve('max'), /未改用其他型号/)
  await assert.rejects(resolve('ultra'), /未改用其他型号/)
  assert.equal((await resolve('native')).model, model)
  assert.equal(usageDelta({ total: 1000 }, undefined), undefined)
  assert.equal(usageDelta({ total: 100 }, { total: 200 }), undefined)
  assert.deepEqual(
    usageDelta({ total: 240, input: 194, output: 46 }, { total: 210, input: 167, output: 43 }),
    { total: 30, input: 27, output: 3 },
  )
})
test('provider parameters are real request fields and default never forces a lower effort', () => {
  const opt = (id, model, requested) => parameters(id, model, { requested })
  assert.deepEqual(opt('deepseek', 'deepseek-flash', ''), {})
  assert.deepEqual(opt('deepseek', 'deepseek-flash', 'max'), {
    thinking: { type: 'enabled' },
    reasoning_effort: 'max',
  })
  assert.deepEqual(opt('deepseek', 'deepseek-v4-pro', 'off'), { thinking: { type: 'disabled' } })
  assert.throws(() => opt('deepseek', 'deepseek-flash', 'medium'))
  assert.deepEqual(opt('local9', 'local9', 'off'), { chat_template_kwargs: { enable_thinking: false } })
  assert.throws(() => opt('local', 'local', 'on'))
  assert.deepEqual(opt('anthropic', 'claude-sonnet-5-6', 'xhigh'), {
    output_config: { effort: 'xhigh' },
    thinking: { type: 'adaptive' },
  })
  assert.throws(() => opt('anthropic', 'claude-sonnet-4-6', 'xhigh'))
  assert.equal(levels('anthropic', 'claude-sonnet-5-5').baseline, 'high')
  assert.equal(levels('anthropic', 'claude-sonnet-5-6').baseline, 'medium')
})

const buffer = entries => Buffer.from(entries.map(obj => 'data: ' + JSON.stringify(obj) + '\n\n').join(''))
test('synthetic provider-only tool continuity never appears in client, cross-turn messages or another member', () => {
  const tool = 'id_1',
    calls = [{ id: tool, type: 'function', function: { name: 'goodhell_workspace_run', arguments: '{}' } }]
  const events = buffer([
    { choices: [{ delta: { reasoning_content: 'SYNTHETIC_ONLY', tool_calls: calls } }] },
  ])
  const link = new ToolContinuity('deepseek')
  const text = link.relay(events).toString()
  assert.match(text, /workspace_run/)
  assert.doesNotMatch(text, /SYNTHETIC_ONLY|reasoning/)
  const body = () => ({ messages: [{ role: 'assistant', tool_calls: calls }] })
  const mine = body(),
    other = body()
  link.restore(mine)
  assert.equal(mine.messages[0].reasoning_content, 'SYNTHETIC_ONLY')
  new ToolContinuity('deepseek').restore(other)
  assert(!other.messages[0].reasoning_content)
  assert.throws(() => link.relay(events), /重复/)
  link.close()
  link.restore(other)
  assert(!other.messages[0].reasoning_content)
  const claude = new ToolContinuity('anthropic')
  const event = buffer([
    {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'thinking', thinking: '', signature: '' },
    },
    { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'SIMULATED_BLOCK' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'SYNTHETIC_SIG' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: tool } },
  ])
  assert.doesNotMatch(claude.relay(event).toString(), /synthetic|simulated|thinking/i)
  const content = [{ type: 'tool_use', id: tool }]
  claude.restore({ messages: [{ role: 'assistant', content }] })
  assert.equal(content[0].signature, 'SYNTHETIC_SIG')
  assert.equal(content[0].thinking, 'SIMULATED_BLOCK')
})
test('no arbitrary second user input or forged output continuation through OpenCode', () => {
  const ctx = { provider: 'deepseek', model: 'deepseek-flash', prompt: 'start', tools: [{ name: 'action' }] }
  const note = 'Your previous response had no visible output. Continue and produce a visible response.'
  const run = (cfg, text) =>
    outgoing(cfg, {
      model: ctx.model,
      stream: true,
      tools: [{ function: { name: 'goodhell_action' } }],
      messages: [
        { role: 'user', content: ctx.prompt },
        { role: 'user', content: text },
      ],
    })
  assert.throws(() => run(ctx, note))
  assert.throws(() => run({ ...ctx, continuations: new Map([[1, note]]) }, note))
  assert.throws(() => run({ ...ctx, continuations: new Map([[0, note]]) }, note + ' more'))
  assert.equal(run({ ...ctx, continuations: new Map([[0, note]]) }, note).messages.at(-1).content, note)
})
