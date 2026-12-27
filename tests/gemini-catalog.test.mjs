import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { syncBuiltinESMExports } from 'node:module'
import childProcess from 'node:child_process'
import os from 'node:os'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chooseGemini, withGeminiCatalogRetry, GeminiCatalogError } from '../server/harness/gemini-model.mjs'
import { fixture } from './harness-fixture.mjs'
import { Chat } from '../server/chat.mjs'
import { binaries } from '../server/harness/process.mjs'
import { geminiImages } from '../server/vision.mjs'

const requested = 'gemini-4-neon-high'
const other = 'gemini-helium-high'
const sessionId = 'synthetic-session'
const noCall = () => assert.fail('Unexpected model change')
const options = (model = 'gemini-4-neon', level = 'high') => [
  {
    id: 'model',
    category: 'model',
    type: 'select',
    name: 'Model',
    currentValue: model,
    options: [
      {
        group: 'gemini',
        name: 'Gemini',
        options: ['gemini-4-neon', 'gemini-helium'].map(value => ({ name: value, value })),
      },
    ],
  },
  {
    id: 'thought_level',
    category: 'thought_level',
    type: 'select',
    name: 'Thinking level',
    currentValue: level,
    options: ['high', 'medium', 'low'].map(value => ({ name: value, value })),
  },
]
test('Antigravity accepts the exact active model, combined legacy IDs, or a split base and effort', async () => {
  await chooseGemini({ sessionId, models: { currentModelId: requested } }, requested, noCall)
  await chooseGemini({ sessionId, configOptions: options() }, requested, noCall)
  let calls = []
  await chooseGemini(
    { sessionId, models: { currentModelId: other, availableModels: [{ modelId: requested }] } },
    requested,
    async (m, p) => {
      calls.push([m, p.modelId])
      return {}
    },
  )
  assert.deepEqual(calls, [['session/set_model', requested]])
  calls = []
  await chooseGemini(
    { sessionId, configOptions: options('gemini-helium', 'medium') },
    requested,
    async (m, p) => {
      assert.equal(p.sessionId, sessionId)
      assert.equal(m, 'session/set_config_option')
      calls.push([p.configId, p.value])
      return { configOptions: options('gemini-4-neon', p.configId === 'model' ? 'low' : 'high') }
    },
  )
  assert.deepEqual(calls, [
    ['model', 'gemini-4-neon'],
    ['thought_level', 'high'],
  ])
})
test('delayed configuration is used, unconfirmed or absent levels never fall back to defaults', async () => {
  let polls = 0
  await chooseGemini({ sessionId }, requested, noCall, {
    latest: () => (++polls >= 2 ? options() : undefined),
  })
  assert.equal(polls, 2)
  await assert.rejects(() => chooseGemini({ sessionId }, requested, noCall), /完整的型号信息/)
  await assert.rejects(
    () => chooseGemini({ sessionId, configOptions: options() }, 'gemini-4-neon-xhigh', noCall),
    /未列出/,
  )
  await assert.rejects(
    () =>
      chooseGemini({ sessionId, configOptions: options('gemini-4-neon', 'low') }, requested, async () => ({
        configOptions: options('gemini-helium', 'high'),
      })),
    /不符/,
  )
  await assert.rejects(
    () =>
      chooseGemini(
        { sessionId, models: { availableModels: [{ modelId: requested }] } },
        requested,
        async () => ({ currentModelId: other }),
      ),
    /不一致/,
  )
})
test('no retry after a tool, reservation, other failure, deadline or cancellation', async () => {
  for (const code of ['tool', 'reservation', 'unrelated', 'deadline', 'abort']) {
    let count = 0
    const controller = new AbortController()
    const ctx = {
      signal: controller.signal,
      bill() {},
      invoke() {},
      deadline: Date.now() + (code === 'deadline' ? 500 : 60000),
    }
    await assert.rejects(() =>
      withGeminiCatalogRetry(ctx, async v => {
        count++
        if (code === 'tool') v.invoke()
        if (code === 'reservation') v.bill()
        if (code === 'unrelated') throw Error('something else')
        if (code === 'abort') controller.abort()
        throw new GeminiCatalogError('empty', requested)
      }),
    )
    assert.equal(count, 1, code)
  }
})
// Replace the child transport in this test process, retaining the actual ACP
// SDK, workspace isolation, local MCP handshake, billing and application store.
function fakeAgy(t, dir, { emptyFirst = false, emptyAlways = false, delayed = false, image = false } = {}) {
  const log = { attempts: 0, prompts: 0, modes: 0, usage: 0, tools: 0, empty: 0, dirs: new Set() }
  // Model the CLI's home inside this test fixture. Never read or create
  // a live user's .gemini directory in a transport test.
  mkdirSync(join(dir, '.gemini'))
  const home = t.mock.method(os, 'homedir', () => dir)
  const old = binaries.agy
  binaries.agy = process.execPath
  const mock = t.mock.method(childProcess, 'spawn', (binary, args) => {
    log.attempts++
    assert.equal(binary, process.execPath)
    assert.ok(args.includes('acp'))
    assert.ok(args.includes('--sandbox'))
    log.dirs.add(args[args.indexOf('--app-data-dir') + 1])
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      exitCode: null,
      signalCode: null,
    })
    let bridge
    const send = obj => child.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n')
    const notify = update => send({ method: 'session/update', params: { sessionId, update } })
    const message = text => notify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
    const answer = async ({ id, method, params }) => {
      if (id == null) return
      let result
      if (method === 'initialize')
        result = { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } } }
      else if (method === 'session/new') {
        if (!image) {
          const env = Object.fromEntries(params.mcpServers[0].env.map(x => [x.name, x.value]))
          bridge = async (kind, payload) =>
            (
              await fetch(env.GOODHELL_PORT + '/' + kind, {
                headers: {
                  'content-type': 'application/json',
                  Authorization: 'Bearer ' + env.GOODHELL_TICKET,
                },
                method: 'POST',
                body: JSON.stringify(payload),
              })
            ).json()
          assert.ok((await bridge('list', {})).tools.length)
        } else assert.deepEqual(params.mcpServers, [])
        const empty = emptyAlways || (emptyFirst && log.attempts === 1)
        if (empty) log.empty++
        result = { sessionId, ...(empty || delayed ? {} : { configOptions: options() }) }
        if (!empty && delayed) {
          send({
            method: 'session/update',
            params: {
              sessionId: 'different-session',
              update: {
                sessionUpdate: 'config_option_update',
                configOptions: options('gemini-helium', 'low'),
              },
            },
          })
          setTimeout(() => notify({ sessionUpdate: 'config_option_update', configOptions: options() }), 55)
        }
        if (image)
          notify({
            sessionUpdate: 'available_commands_update',
            availableCommands: [{ name: 'usage', description: 'Show usage' }],
          })
      } else if (method === 'session/set_mode') {
        assert.equal(params.modeId, 'plan')
        log.modes++
        result = {}
      } else if (method === 'session/prompt') {
        if (params.prompt[0].text === '/usage') {
          log.usage++
          message('- Total tokens: 321')
        } else {
          log.prompts++
          if (image) {
            assert.equal(params.prompt[1].type, 'image')
            message('测试回应')
          } else {
            const received = await bridge('call', {
              name: 'send_message',
              arguments: { text: '重连后收到一次回复' },
            })
            assert.equal(received.isError, false)
            log.tools++
          }
        }
        result = { stopReason: 'end_turn' }
      } else assert.fail('Unexpected ACP method ' + method)
      send({ id, result })
    }
    child.stdin.setEncoding('utf8')
    let input = ''
    child.stdin.on('data', part => {
      input += part
      while (input.includes('\n')) {
        const end = input.indexOf('\n')
        const line = input.slice(0, end)
        input = input.slice(end + 1)
        if (line) void answer(JSON.parse(line)).catch(e => child.emit('error', e))
      }
    })
    child.kill = () => {
      if (child.exitCode !== null) return
      child.exitCode = 0
      child.stdout.end()
      child.stderr.end()
      child.emit('exit', 0)
    }
    child.stdin.on('end', () => child.kill())
    return child
  })
  syncBuiltinESMExports()
  t.after(() => {
    mock.mock.restore()
    home.mock.restore()
    syncBuiltinESMExports()
    binaries.agy = old
  })
  return log
}
for (const fail of [false, true]) {
  test(
    'native ACP missing catalog ' +
      (fail ? 'twice stops before inference' : 'recovers in a fresh process before one inference'),
    async t => {
      const { s, r, people, cleanup } = fixture('agy', requested, 1)
      const log = fakeAgy(t, s.dir, { emptyFirst: true, emptyAlways: fail })
      const chat = new Chat(s, { quota: async () => ({ blocked: false }) }, () => {})
      t.after(() => {
        chat.shutdown()
        cleanup()
      })
      s.addMessage(r, 'me', '合成握手测试')
      await chat.run(r.id, people[0].id)
      const row = s.one('select * from agent_runs')
      assert.equal(log.attempts, 2, row.detail)
      assert.equal(log.dirs.size, 2)
      assert.equal(log.prompts, fail ? 0 : 1)
      assert.equal(log.tools, fail ? 0 : 1)
      assert.equal(row.requests, fail ? 0 : 1)
      assert.equal(row.status, fail ? 'error' : 'ok')
      assert.match(row.detail, fail ? /完整的型号信息/ : /重连并确认原型号/)
      assert.equal(s.all('select * from usage_log').length, fail ? 0 : 1)
      assert.equal(s.history(r.id).length, fail ? 1 : 2)
      assert.equal(s.person(people[0].id).model, requested)
    },
  )
}
test('light image session has no MCP, accepts delayed matching options and separates its usage receipt', async t => {
  const f = fixture('agy', requested, 1)
  const log = fakeAgy(t, f.s.dir, { image: true, delayed: true })
  t.after(f.cleanup)
  let billed = 0,
    total = 0
  const answer = await geminiImages({
    dir: f.dir,
    model: requested,
    text: '只用合成内容',
    images: [{ data: 'YWJj' }],
    signal: AbortSignal.timeout(5000),
    bill: () => billed++,
    usage: value => {
      total = value.total
    },
  })
  assert.equal(answer, '测试回应')
  assert.equal(log.attempts, 1)
  assert.equal(log.prompts, 1)
  assert.equal(log.modes, 1)
  assert.equal(log.usage, 1)
  assert.equal(billed, 1)
  assert.equal(total, 321)
})
