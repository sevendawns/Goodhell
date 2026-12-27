// Official local binary and exec-server. The transport substitutes only
// an empty account, a loopback model provider and a fresh temporary home.
// The environment, permission requests, tool execution and actual Codex
// token reports are exercised unchanged.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createInterface } from 'node:readline'
import { PassThrough, Writable } from 'node:stream'
import { join } from 'node:path'
import { mkdirSync, existsSync } from 'node:fs'
import { setup } from './lab-fixture.mjs'
import { Store } from '../server/store.mjs'
import { Chat } from '../server/chat.mjs'
import { Research } from '../server/lab/runner.mjs'
import { configureSpace } from '../server/lab/files.mjs'
import { trackMessage } from '../server/lab/core.mjs'
import { runCodex } from '../server/harness/app-server.mjs'
import { openNative } from '../server/harness/durable.mjs'
import { openTools } from '../server/harness/port.mjs'
import { listenLocal } from '../server/loopback.mjs'
import { runChild, isolated } from '../server/harness/process.mjs'
import { policy, savePolicy } from '../server/harness/policy.mjs'
const f = setup({ after() {} }, { count: 1 })
const {
  a,
  t,
  people: [p],
} = f
let s = f.s
const home = join(s.dir, 'mock-official')
mkdirSync(home)
const provider = 'gh_research_stub'
const reading = process.argv.includes('--reading')
const rollover = process.argv.includes('--rollover')
const threads = []
let n = 0,
  epoch,
  period = 0,
  through = false,
  initial = false,
  during = false,
  received = false,
  steered = 0
const marker = 'UPDATE-during-experiment-813'
const calls = reading
  ? [
      ['get_member_status', {}],
      ['send_message', { text: '这条结论尚需查证。' }],
      ['lab_next', { intent: '继续', plan: '回到刚刚读完的内容' }],
      null,
      ['get_member_status', {}],
      ['get_pending_events', {}],
      ['lab_next', { intent: '等反馈' }],
      null,
    ]
  : [
      [
        'exec_command',
        {
          cmd: "python.exe -c \"import time; from pathlib import Path; Path('verify.py').write_text('print(402 * 17)'); time.sleep(1.2)\"; python.exe verify.py",
        },
      ],
      ['send_message', { text: '样本已经跑完' }],
      ['lab_next', { intent: '继续', plan: '验证旧文件与上下文' }],
      null,
      ['exec_command', { cmd: 'python.exe verify.py' }],
      ['share_file', { path: 'verify.py', note: '复算文件' }],
      ['lab_next', { intent: '等反馈' }],
      null,
    ]
const server = createServer(async (req, res) => {
  const chunks = []
  for await (const x of req) chunks.push(x)
  if (req.url !== '/v1/responses' || req.method !== 'POST') {
    res.writeHead(404)
    return res.end()
  }
  assert(!req.headers.authorization)
  const data = JSON.parse(Buffer.concat(chunks))
  assert.equal(data.model, p.model)
  assert.equal(data.reasoning.effort, 'high')
  const past = JSON.stringify(data.input)
  const menu = JSON.stringify([
    ...(data.tools || []),
    ...data.input.filter(x => x.type === 'additional_tools'),
  ])
  assert(
    !/"name":"(?:spawn_agent|followup_task|collaboration)"|declare const tools: \{ spawn_agent/.test(menu),
  )
  if (reading) {
    assert(
      !/"name":"(?:exec_command|shell_command|workspace_run|workspace_import|share_directory|share_file|local_shell|shell)"|declare const tools: \{ (?:exec_command|shell_command|workspace_run|workspace_import)/.test(
        menu,
      ),
    )
    assert(!/"type":"web_search/.test(menu))
    assert(!(data.tools || []).some(x => x.type?.startsWith('web_search')))
  }
  if (!n) initial = !!data.tools?.length || past.includes(reading ? 'additional_tools' : 'exec_command')
  if (n === 4) through = past.includes('HIST-288-only') && past.includes('NOW-443-only')
  console.log(
    'stub',
    n + 1,
    data.reasoning.effort,
    'replay',
    through,
    'result',
    String(data.input.at(-1)?.output || '').slice(0, 540),
  )
  if (!reading && (n === 1 || n === 5)) assert(data.input.some(x => x.output?.includes('6834')))
  if (n === 1) received = past.includes(marker)
  const call = calls[n]
  assert(call !== undefined)
  const id = 'resp_gh' + ++n
  if (rollover && n === 4) {
    // The owner's last real round expired in a live turn. Shut the grant
    // while the fourth response is pending and reopen from disk afterwards.
    now += 26 * 60000
    runner.tick()
    return res.end()
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  const send = v => res.write('event: ' + v.type + '\ndata: ' + JSON.stringify(v) + '\n\n')
  send({ type: 'response.created', response: { id } })
  if (call) {
    const item = {
      id: 'fn_' + n,
      type: 'function_call',
      call_id: 'call_' + n,
      name: call[0],
      arguments: JSON.stringify(call[1]),
    }
    if (call[0] !== 'exec_command') item.namespace = 'mcp__goodhell'
    send({ type: 'response.output_item.added', item })
    send({ type: 'response.output_item.done', item })
  } else {
    send({
      type: 'response.output_item.added',
      item: { type: 'message', role: 'assistant', id: 'msg_' + n, content: [] },
    })
    send({ type: 'response.output_text.delta', delta: 'done' })
    send({
      type: 'response.output_item.done',
      item: {
        type: 'message',
        role: 'assistant',
        id: 'msg_' + n,
        content: [{ type: 'output_text', text: 'done' }],
      },
    })
  }
  send({
    type: 'response.completed',
    response: {
      id,
      status: 'completed',
      usage: {
        input_tokens: 400,
        output_tokens: 50,
        total_tokens: 450,
        input_tokens_details: { cached_tokens: 11 },
        output_tokens_details: { reasoning_tokens: 8 },
      },
    },
  })
  res.end()
})
await listenLocal(server)
const connect = (spec, work) => {
  const flag = [
    'model_provider="' + provider + '"',
    'model_providers.' + provider + '.name="Synthetic"',
    'model_providers.' + provider + '.base_url="http://127.0.0.1:' + server.address().port + '/v1"',
    'model_providers.' + provider + '.wire_api="responses"',
    'model_providers.' + provider + '.requires_openai_auth=false',
    'model_providers.' + provider + '.request_max_retries=0',
    'model_providers.' + provider + '.stream_max_retries=0',
    'windows.sandbox="elevated"',
    'check_for_update_on_startup=false',
  ]
  return runChild(
    {
      ...spec,
      env: { ...spec.env, CODEX_HOME: home, CODEX_SQLITE_HOME: home, NO_PROXY: '127.0.0.1' },
      args: [...spec.args, ...flag.flatMap(x => ['-c', x])],
    },
    async (child, cancel) => {
      child.stderr.on('data', b => console.log('probe startup', b.toString().slice(0, 280)))
      const stdout = new PassThrough()
      const send = value => stdout.write(JSON.stringify(value) + '\n')
      const stdin = new Writable({
        write(data, _, next) {
          const r = JSON.parse(data)
          if (r.method === 'turn/steer' && JSON.stringify(r.params.input).includes(marker)) steered++
          if (r.method === 'account/read') send({ id: r.id, result: { account: { type: 'chatgpt' } } })
          else if (r.method === 'model/list')
            send({
              id: r.id,
              result: {
                data: [{ model: p.model, supportedReasoningEfforts: [{ reasoningEffort: 'high' }] }],
              },
            })
          else {
            if (['thread/start', 'thread/resume'].includes(r.method)) {
              threads.push(r.method)
              if (!reading) assert.equal(r.params.permissions, 'gh_research')
              if (r.method === 'thread/resume') assert.equal(r.params.threadId, epoch)
              assert.equal(r.params.modelProvider, 'openai')
              r.params.modelProvider = provider
            }
            child.stdin.write(JSON.stringify(r) + '\n')
          }
          next()
        },
      })
      createInterface({ input: child.stdout }).on('line', l => {
        const x = JSON.parse(l)
        if (x.result?.modelProvider === provider) {
          console.log(
            'scope',
            x.result.activePermissionProfile,
            x.result.runtimeWorkspaceRoots,
            x.result.sandbox,
            x.result.cwd,
          )
          x.result.modelProvider = 'openai'
        }
        if (x.method === 'thread/tokenUsage/updated')
          console.log('usage', x.params.tokenUsage?.total?.totalTokens)
        if (x.error) console.log('protocol', x.error.message?.slice(0, 160))
        send(x)
      })
      return work({ stdin, stdout }, cancel)
    },
  )
}
let now = Date.now()
let chat = new Chat(s, {}, () => {}, { semantic: false })
let runner = new Research(s, chat, { now: () => now })
try {
  savePolicy(s, a, { ...policy(s, a), reasoning: { provider: p.provider, model: p.model, research: 'high' } })
  configureSpace(s, { topic: t.id, enabled: !reading, sessionOnly: reading, revision: 0, web: !reading })
  runner.ready()
  chat.hub.driver = async ctx => {
    const dir = isolated()
    const port = await openTools(ctx)
    let watcher
    try {
      const native = await openNative(ctx, dir)
      console.log('native mode', native.nativeShell, 'saved', !!native.prior)
      if (!period) assert.equal(native.prior, undefined)
      assert.equal(native.nativeShell, !reading)
      assert.equal(
        ctx.tools.some(x => x.name === 'workspace_run'),
        !reading,
      )
      if (reading)
        assert(
          !ctx.tools.some(x =>
            ['workspace_import', 'list_shared_files', 'share_file', 'share_directory'].includes(x.name),
          ),
        )
      if (period++) assert.equal(native.prior, epoch)
      else if (!reading)
        watcher = setInterval(() => {
          if (!existsSync(join(ctx.lab.desk.cwd, 'verify.py'))) return
          clearInterval(watcher)
          during = n === 1
          const note = s.addMessage(s.room(t.room), 'me', marker)
          trackMessage(s, note)
          chat.hub.push(note)
        }, 30)
      await runCodex(
        {
          ...ctx,
          cwd: native.cwd,
          port,
          native,
          prompt: ctx.prompt + (period === 1 ? ' HIST-288-only' : ' NOW-443-only'),
          trace: (k, v) => {
            if (!['item', 'inventory', 'mcp'].includes(k)) console.log(k, v)
          },
        },
        connect,
      )
    } finally {
      const current = s.one('SELECT handle FROM lab_native_sessions')?.handle
      if (epoch) assert.equal(current, epoch)
      epoch = current
      clearInterval(watcher)
      port.close()
      await dir.clean()
    }
  }
  const grant = {
    topic: t.id,
    calls: 3,
    fen: 0,
    minutes: 25,
    parallel: 1,
    explore: 0,
    web: true,
    experiments: true,
    writer: '',
    members: [{ actor: a, model: p.model, provider: p.provider, calls: 3, fen: 0 }],
  }
  const first = runner.start(grant)
  for (let i = 0; i < 2; i++) {
    runner.tick()
    await Promise.all([...runner.active.values()].map(x => x.done))
    now += 45000
    if (!i && rollover) {
      assert(epoch)
      assert.equal(s.one('SELECT state FROM lab_topics').state, 'exhausted')
      const driver = chat.hub.driver
      runner.close()
      chat.shutdown()
      s.close()
      s = new Store(f.dir)
      chat = new Chat(s, {}, () => {}, { semantic: false })
      chat.hub.driver = driver
      runner = new Research(s, chat, { now: () => now })
      runner.ready()
      assert.equal(s.one('SELECT handle FROM lab_native_sessions')?.handle, epoch)
      assert.notEqual(runner.start(grant).batch, first.batch)
      console.log('New grant after expiry and cold restart')
    }
  }
  const state = s.all('SELECT state,version,files FROM lab_native_runs')
  console.log(
    s.all('SELECT status,requests,detail FROM agent_runs'),
    state,
    s.all('SELECT total FROM usage_log'),
  )
  assert.equal(n, 8)
  assert.deepEqual(threads, ['thread/start', 'thread/resume'])
  assert(through && initial)
  if (!reading) {
    assert(during && received && steered === 1, JSON.stringify({ during, received, steered }))
    console.log('Research update while Python ran', { during, received, steered })
  } else assert.equal(s.one('SELECT count(*) n FROM lab_desks').n, 0)
  assert(state[1].state.includes('恢复'))
  assert.equal(state[0].files, reading ? 0 : 1)
  const logged = s.all('SELECT total FROM usage_log').map(r => r.total)
  if (rollover) assert.equal(logged.at(-1), 1800)
  else assert.deepEqual(logged, [1800, 1800])
  assert.equal(s.one('SELECT count(*) n FROM lab_artifacts').n, reading ? 0 : 1)
} finally {
  server.close()
  runner.close()
  chat.shutdown()
  if (s !== f.s && !s.closed) s.close()
  f.cleanup()
}
