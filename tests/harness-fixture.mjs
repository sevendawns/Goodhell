import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Store } from '../server/store.mjs'
import { Session } from '../server/harness/session.mjs'
import { adapters, policy, savePolicy } from '../server/harness/policy.mjs'

export const probeTools = ['update_profile', 'send_message']
export function fixture(provider = 'deepseek', model = 'deepseek-flash', count = 2) {
  // Windows CI may expose TEMP using an 8.3 alias. Like the Desktop app,
  // give the workspace guard the canonical directory, without relaxing it.
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'goodhell-test-')))
  const s = new Store(dir)
  const people = Array.from({ length: count }, (_, index) => {
    const p = s.savePerson({
      name: '测试成员' + (index + 1),
      avatar: '0',
      provider,
      model,
      topics: '',
      talk: 65,
      bio: '',
      prompt: '独立 AI，合成测试。',
    })
    savePolicy(s, p.id, { mode: 'native', cents: 10, dailyCents: 50 })
    return p
  })
  const r = s.createRoom({ name: '合成验证', members: people.map(p => p.id) })
  const signals = []
  const session = (who = people[0].id, room = r, opts = {}) => {
    const controller = new AbortController()
    signals.push(controller)
    const p = s.person(who)
    const run = s.run(
      "INSERT INTO agent_runs(room,actor,provider,model,adapter,event,started,status) VALUES(?,?,?,?,?,'test',?,'running')",
      room.id,
      who,
      p.provider,
      p.model,
      adapters[p.provider],
      Date.now(),
    ).lastInsertRowid
    return new Session({
      store: s,
      run,
      view: s.perspective(room.id, who),
      controls: policy(s, who),
      room,
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(120000)]),
      terminate: e => controller.abort(e),
      ...opts,
    })
  }
  return {
    dir,
    s,
    r,
    people,
    session,
    cleanup() {
      for (const c of signals) c.abort()
      if (!s.closed) s.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 })
    },
  }
}
export function streamResponse(body, step, call) {
  const claude = !!body.system
  const id = 'synth_' + step
  const [name, args] = call || []
  const frames = []
  const send = data =>
    frames.push((claude ? 'event: ' + data.type + '\n' : '') + 'data: ' + JSON.stringify(data) + '\n\n')
  const type = name ? 'tool_use' : 'text'
  if (claude) {
    send({
      type: 'message_start',
      message: {
        id,
        type: 'message',
        role: 'assistant',
        model: body.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 0 },
      },
    })
    send({
      type: 'content_block_start',
      index: 0,
      content_block: name
        ? { type, name: 'goodhell_' + name, id: 'call_' + id, input: {} }
        : { type, text: '' },
    })
    send({
      type: 'content_block_delta',
      index: 0,
      delta: name
        ? { type: 'input_json_delta', partial_json: JSON.stringify(args) }
        : { type: 'text_delta', text: 'private end' },
    })
    send({ type: 'content_block_stop', index: 0 })
    send({
      type: 'message_delta',
      delta: { stop_reason: name ? 'tool_use' : 'end_turn', stop_sequence: null },
      usage: { output_tokens: 6 },
    })
    send({ type: 'message_stop' })
  } else {
    const chunk = (delta, finish_reason = null) =>
      send({
        id,
        object: 'chat.completion.chunk',
        model: body.model,
        created: 1760000000,
        choices: [{ index: 0, delta, finish_reason }],
      })
    chunk({ role: 'assistant' })
    if (name)
      chunk({
        tool_calls: [
          {
            index: 0,
            id: 'call_' + id,
            type: 'function',
            function: { name: 'goodhell_' + name, arguments: JSON.stringify(args) },
          },
        ],
      })
    else chunk({ content: 'private end' })
    chunk({}, name ? 'tool_calls' : 'stop')
    send({
      id,
      object: 'chat.completion.chunk',
      model: body.model,
      created: 1760000000,
      choices: [],
      usage: { prompt_tokens: 10, completion_tokens: 8, total_tokens: 18 },
    })
    frames.push('data: [DONE]\n\n')
  }
  return new Response(frames.join(''), { headers: { 'Content-Type': 'text/event-stream' } })
}
export function readReceipt(body) {
  const text = JSON.stringify(body.messages).replaceAll('\\', '')
  return text.match(/"receipt"\s*:\s*"([a-f0-9]{8})"/)?.[1]
}
export const probePrompt =
  '这是一个隔离的合成测试。必须先调用 update_profile 工具，将自己的 signature 精确设为 Blue-72。等待确认。仅当工具返回 ok 为 true 之后，复制其实际返回的随机 receipt，调用 send_message 发送一条内容为 OK-后接该 receipt 的消息，不加空格或其他内容。例如 receipt 假如是 1234abcd 才发送 OK-1234abcd。不可同时发起两次调用。完成后直接结束，不要再调用任何工具。'
