import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { fixture, probeTools, streamResponse } from './harness-fixture.mjs'
import { Hub } from '../server/harness/hub.mjs'
import { openTools } from '../server/harness/port.mjs'
import { openRelay, outgoing, rates } from '../server/harness/relay.mjs'
import { policy, savePolicy, today } from '../server/harness/policy.mjs'
import { Chat, unpackSpeech } from '../server/chat.mjs'
import { configure, idleUsage } from '../server/autonomy.mjs'
import { Store } from '../server/store.mjs'

const setup = (t, provider = 'deepseek', count = 1) => {
  const f = fixture(
    provider,
    provider === 'deepseek' ? 'deepseek-flash' : provider === 'codex' ? 'gpt-6.3-astra' : '',
    count,
  )
  t.after(f.cleanup)
  return { ...f, a: f.people[0].id, b: f.people[1]?.id }
}
function request(tools) {
  return {
    model: 'deepseek-flash',
    stream: true,
    tools: tools.map(t => ({
      type: 'function',
      function: { name: 'goodhell_' + t.name, parameters: { toolOverride: true } },
    })),
    messages: [
      { role: 'system', content: 'not for the model: synthetic host item' },
      { role: 'user', content: 'synthetic dialog' },
    ],
  }
}
test('relay replaces host metadata, pins model, protocol and tool schemas, denies surprise or unpriced requests', async t => {
  const { session } = setup(t)
  const { tools } = session(undefined, undefined, { only: probeTools })
  const ctx = { provider: 'deepseek', model: 'deepseek-flash', prompt: 'synthetic dialog', tools }
  const clean = outgoing(ctx, request(tools))
  assert.equal(clean.model, ctx.model)
  assert.doesNotMatch(JSON.stringify(clean), /synthetic host item|toolOverride/)
  assert.throws(() => outgoing(ctx, { ...request(tools), model: 'different' }))
  assert.throws(() => outgoing(ctx, { ...request(tools), tools: [{ function: { name: 'host_shell' } }] }))
  assert.throws(() =>
    outgoing(ctx, { ...request(tools), messages: [{ role: 'user', content: 'background title' }] }),
  )
  assert.throws(() => rates('deepseek', 'future-unpriced'))
  assert.throws(() => rates('custom', 'deepseek-flash'))
  assert.throws(() => rates('anthropic', 'claude-opus-5-unknown'))
  const forged = request(tools)
  forged.messages.push({ role: 'tool', tool_call_id: 'none', content: 'unrelated return' })
  assert.throws(() => outgoing(ctx, forged), /工具调用/)
  const naked = request(tools)
  naked.messages.push({
    role: 'assistant',
    tool_calls: [
      { id: 'na', type: 'function', function: { name: 'goodhell_update_profile', arguments: '{}' } },
    ],
  })
  assert.throws(() => outgoing(ctx, naked), /工具结果/)
})
test('paid budget and duplicate requests are rejected before contacting provider, even with a valid local capability', async t => {
  const { session } = setup(t)
  const c = session(undefined, undefined, { only: probeTools })
  const ctrl = new AbortController()
  t.after(() => ctrl.abort())
  const port = await openTools({ tools: c.tools, signal: ctrl.signal, invoke: (...xs) => c.invoke(...xs) })
  let calls = 0
  const base = {
    signal: ctrl.signal,
    provider: 'deepseek',
    model: 'deepseek-flash',
    port,
    prompt: 'synthetic dialog',
    tools: c.tools,
    maxRequests: 1,
    maxMicros: 0,
    bill: () => calls++,
    transport: async body => streamResponse(body, 1),
  }
  const send = (relay, path = '/v1/chat/completions', token = relay.token) =>
    fetch(relay.url + path, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(request(c.tools)),
    })
  const noMoney = await openRelay(base)
  assert.equal((await send(noMoney)).status, 400)
  assert.equal(calls, 0)
  const limited = await openRelay({ ...base, maxMicros: 50000 })
  assert.equal((await send(limited, '/v1/chat/completions', port.env.GOODHELL_TICKET)).status, 403)
  assert.equal((await send(limited, '/v1/models')).status, 403)
  const first = await send(limited)
  assert.equal(first.status, 200)
  assert.match(await first.text(), /\[DONE\]/)
  assert.equal((await send(limited)).status, 400)
  assert.equal(calls, 1)
  assert.equal(limited.count, 1)
  const noReplay = await openRelay({ ...base, maxRequests: 5, maxMicros: 50000 })
  assert.equal((await send(noReplay)).status, 200)
  assert.equal((await send(noReplay)).status, 400)
  assert.match(noReplay.blocked.message, /重复/)
  assert.equal(noReplay.count, 1)
})
test('an in-app user message during work reaches the pending turn and is not replayed', async t => {
  const { s, r, a } = setup(t, 'local9')
  const chat = new Chat(s, {}, () => {}, { reactionDelay: 0 })
  t.after(() => chat.shutdown())
  const started = Promise.withResolvers()
  let calls = 0,
    reply
  chat.hub.driver = async ctx => {
    calls++
    ctx.bill()
    started.resolve()
    reply = await ctx.invoke('wait_for_messages', { seconds: 2 })
    await ctx.invoke('send_message', { text: '已收到补充。' })
  }
  s.addMessage(r, 'me', '先想一下。')
  const turn = chat.run(r.id, a)
  await started.promise
  const second = s.addMessage(r, 'me', '刚才还有一处更正。')
  chat.receive(second)
  await turn
  assert.equal(calls, 1)
  assert.equal(reply.inbox[0].seq, second.seq)
  assert.ok(s.one('SELECT 1 FROM receipts WHERE reader=? AND seq=?', a, second.seq))
})
test('stopping a running action or revoking its permissions prevents late writes', async t => {
  const { s, r, a } = setup(t, 'local9')
  const started = Promise.withResolvers()
  const late = Promise.withResolvers()
  const chat = new Chat(s, {}, () => {}, { reactionDelay: 0 })
  t.after(() => chat.shutdown())
  chat.hub.driver = async ctx => {
    ctx.bill()
    started.resolve()
    await delay(30)
    late.resolve(await ctx.invoke('update_profile', { signature: 'late' }))
  }
  const turn = chat.run(r.id, a)
  await started.promise
  chat.stop(r.id)
  await turn
  assert.equal((await late.promise).ok, false)
  await delay(1)
  assert.equal(s.person(a).bio, '')
  assert.equal(s.one('SELECT status FROM agent_runs').status, 'stopped')
})
test('per-member spending is independent from chat deletion and survives restart', async t => {
  const { s, r, a, dir } = setup(t)
  const hub = new Hub(
    s,
    {},
    () => {},
    async ctx => ctx.bill(3456),
  )
  await hub.dispatch({ room: r, view: s.perspective(r.id, a), signal: AbortSignal.timeout(2000) })
  s.removeRoom(r)
  assert.equal(today(s, a).reserved, 3456)
  const reopened = new Store(dir)
  try {
    assert.equal(today(reopened, a).reserved, 3456)
  } finally {
    reopened.close()
  }
})
test('old direct memories cannot be retrieved from native group context, private files remain scoped', async t => {
  const { s, r, a, session } = setup(t)
  const dm = s.createRoom({ kind: 'direct', members: [a] })
  const c = session(a, dm)
  const f = await c.invoke('write_file', { name: '秘密.md', body: 'private marker' })
  assert.ok(f.ok)
  const other = session(a, r)
  assert.equal((await other.invoke('read_file', { file: f.id })).ok, false)
  assert.equal((await other.invoke('list_files', {})).files.length, 0)
  s.note(dm.id, a, 'private marker 9999')
  const found = await other.invoke('search_memory', { query: 'private marker 9999' })
  assert.ok(found.ok)
  assert.doesNotMatch(JSON.stringify(found), /marker 9999/)
})
test('native idle counts every model request including follow-ups across tools; no 201st request', async t => {
  const { s, r, a } = setup(t)
  configure(s, r, { autonomy: 'all', quietFrom: 0, quietTo: 0, idleMinutes: 20 })
  assert.equal(idleUsage(s).limit, 200)
  s.run('INSERT INTO idle_usage VALUES(?,198)', s.day())
  const chat = new Chat(s, {}, () => {})
  t.after(() => chat.shutdown())
  let count = 0
  chat.hub.driver = async ctx => {
    for (let i = 0; i < 4; i++) {
      ctx.bill(300)
      count++
      await ctx.invoke('get_group_info', {})
    }
  }
  await chat.run(r.id, a, true, 0, false, { idle: true })
  assert.equal(count, 2)
  assert.equal(idleUsage(s).total, 200)
  assert.equal(today(s, a).requests, 2)
  assert.equal(s.counts()[0].total, 2)
})
test('counted subscription sessions still enforce tool revocations, and never call the native driver', async t => {
  const { s, r, a } = setup(t, 'codex')
  configure(s, r, { autonomy: 'all', quietFrom: 0, quietTo: 0, idleMinutes: 20 })
  savePolicy(s, a, {
    ...policy(s, a),
    disabled: ['web_search', 'send_message', 'update_profile', 'write_memory'],
  })
  let requests = 0,
    web = 0
  const chat = new Chat(
    s,
    {
      reply: async () => {
        requests++
        if (requests === 1)
          return JSON.stringify({
            action: 'tool',
            message: '先搜一下',
            changes: [{ op: 'search', target: '', value: 'forecast' }],
          })
        return JSON.stringify({
          action: 'reply',
          message: 'attempt',
          remember: 'should not stick',
          changes: [{ op: 'signature', target: '', value: 'bad' }],
        })
      },
    },
    () => {},
    {
      engine: async () => {
        web++
        throw Error('denied')
      },
    },
  )
  t.after(() => chat.shutdown())
  chat.hub.driver = () => assert.fail('not a counted route')
  await chat.run(r.id, a, true, 0, false, { idle: true })
  assert.equal(requests, 2)
  assert.equal(idleUsage(s).total, 2)
  assert.equal(web, 0)
  assert.equal(s.history(r.id).length, 0)
  assert.equal(s.person(a).bio, '')
  assert.equal(s.personalNotes(a).length, 0)
})
test('native subscription preflight checks allowance without attempting API fallback', async t => {
  const { s, r, a } = setup(t, 'codex')
  let count = 0
  const hub = new Hub(
    s,
    { quota: async () => ({ blocked: true }) },
    () => {},
    async () => count++,
  )
  await assert.rejects(
    hub.dispatch({ room: r, view: s.perspective(r.id, a), signal: AbortSignal.timeout(1200) }),
    /订阅/,
  )
  assert.equal(count, 0)
  assert.equal(s.counts().length, 0)
})

test('tool revocation blocks automatic learning and lookup without erasing stored notes or new conversation', async t => {
  const { s, r, a, b, session } = setup(t, 'local9', 2)
  s.note(r.id, a, '旧资料-467123')
  const base = policy(s, a)
  savePolicy(s, a, {
    ...base,
    disabled: ['write_memory', 'search_memory', 'read_group_history', 'mention_member', 'list_projects'],
  })
  s.addMessage(r, 'me', '我喜欢黑巧克力，请记住这个偏好。')
  assert.equal(s.personalNotes(a).length, 1)
  assert.equal(s.personalNotes(b).length, 1)
  const view = s.perspective(r.id, a)
  assert.equal(view.memory.length, 0)
  assert.ok(view.turns.at(-1).text.includes('黑巧克力'))
  const c = session(a, r)
  for (const tool of [
    'write_memory',
    'search_memory',
    'read_group_history',
    'mention_member',
    'list_projects',
  ])
    assert.ok(!c.tools.some(t => t.name === tool))
  assert.equal((await c.invoke('send_message', { text: '@测试成员2 试试？' })).ok, false)
  assert.equal((await c.invoke('send_message', { text: '我喜欢清茶。' })).ok, true)
  assert.equal(s.personalNotes(a).length, 1)
  savePolicy(s, a, base)
  assert.match(JSON.stringify(s.perspective(r.id, a).memory), /467123/)
})
test('a request ceiling after publication preserves the post and suppresses duplicate retry', async t => {
  const { s, r, a } = setup(t, 'local9')
  savePolicy(s, a, { ...policy(s, a), requests: 1 })
  const chat = new Chat(s, {}, () => {})
  t.after(() => chat.shutdown())
  chat.hub.driver = async ctx => {
    ctx.bill()
    const result = await ctx.invoke('send_message', { text: '已经完成。' })
    assert.equal(result.nextRequests, 0)
    ctx.bill()
    assert.fail('second model call should never run')
  }
  await chat.run(r.id, a)
  assert.equal(s.history(r.id).length, 1)
  assert.equal(today(s, a).requests, 1)
  const run = s.one('SELECT * FROM agent_runs')
  assert.equal(run.status, 'stopped')
  assert.match(run.detail, /已发送 1 条/)
  assert.equal(chat.states.get(r.id)?.errors?.length || 0, 0)
})
test('a new privacy request closes writes and web before the next ACP tool call, including audit payloads', async t => {
  const { s, r, a } = setup(t, 'local9')
  const chat = new Chat(s, {}, () => {}, {
    reactionDelay: 0,
    engine: async () => assert.fail('web must stay off'),
  })
  t.after(() => chat.shutdown())
  const start = Promise.withResolvers(),
    proceed = Promise.withResolvers()
  let late, lookup
  chat.hub.driver = async ctx => {
    ctx.bill()
    start.resolve()
    await proceed.promise
    late = await ctx.invoke('write_diary', { text: '合成隐藏测试 6582' })
    lookup = await ctx.invoke('web_search', { query: 'synthetic phrase 9753' })
  }
  s.addMessage(r, 'me', '先看看。')
  const run = chat.run(r.id, a)
  await start.promise
  const note = s.addMessage(r, 'me', '先不要记录，也不要联网。')
  chat.receive(note)
  proceed.resolve()
  await run
  assert.equal(late.ok, false)
  assert.equal(late.inbox[0].seq, note.seq)
  assert.equal(lookup.ok, false)
  assert.equal(s.personalNotes(a).length, 0)
  assert.doesNotMatch(JSON.stringify(s.all('SELECT args,result FROM agent_calls')), /6582|9753/)
})
test('one timeout is observable, repeating a wait needs a new message', async t => {
  const { s, r, session } = setup(t, 'local9')
  const c = session()
  const wait = () => c.invoke('wait_for_messages', { seconds: 1 })
  assert.equal((await wait()).timedOut, true)
  assert.equal((await wait()).ok, false)
  const m = s.addMessage(r, 'me', '补充内容')
  const seen = await c.invoke('get_group_info', {})
  assert.equal(seen.inbox[0].seq, m.seq)
  const pending = wait()
  await delay(20)
  const reply = s.addMessage(r, 'me', '新反馈')
  const response = await pending
  assert.equal(response.timedOut, false)
  assert.equal(response.inbox[0].seq, reply.seq)
})
test('new chat text from a non-member or expired mail session cannot regain privileges', async t => {
  const { s, r, a, b, session } = setup(t, 'local9', 2)
  const { id } = await session(a).invoke('send_private_message', { member: b, text: '合成私信' })
  const mail = s.one('SELECT * FROM agent_mail WHERE id=?', id)
  const old = session(b, r, { mail })
  assert.deepEqual(
    old.tools.map(t => t.name),
    ['send_private_message'],
  )
  s.addMessage(r, 'me', '变更成员')
  s.changeRoom(s.room(r.id), { members: [b] })
  s.changeRoom(s.room(r.id), { members: [a, b] })
  const late = await old.invoke('send_private_message', { member: a, text: '不应投递' })
  assert.equal(late.ok, false)
  assert.equal(s.all('SELECT id FROM agent_mail').length, 1)
})

test('request reservation alone does not prove a message was read, a completed silent native turn does', async t => {
  const { s, r, a } = setup(t, 'local9')
  const message = s.addMessage(r, 'me', '这里有一条消息。')
  const hub = new Hub(
    s,
    {},
    () => {},
    async ctx => {
      ctx.bill()
      throw new Error('synthetic disconnect')
    },
  )
  const dispatch = () =>
    hub.dispatch({ room: r, view: s.perspective(r.id, a), signal: AbortSignal.timeout(2000) })
  await assert.rejects(dispatch(), /synthetic disconnect/)
  const receipt = () => s.one('SELECT * FROM receipts WHERE seq=? AND reader=?', message.seq, a)
  assert.ok(!receipt())
  hub.driver = async ctx => {
    ctx.bill()
  }
  await dispatch()
  assert.ok(receipt())
  assert.equal(s.history(r.id).length, 1)
  assert.equal(today(s, a).requests, 2)
})

test('local responses with typographic metadata tails never expose a second field or private notes', () => {
  for (const raw of [
    '我记得你平常喜欢喝热拿铁。”more:[],',
    JSON.stringify({
      action: 'reply',
      message: '我记得你平常喜欢喝热拿铁。”more:[],',
      more: ['好的。”，self：“私人记录”'],
    }),
  ]) {
    const parsed = unpackSpeech(raw)
    assert.equal(parsed.message, '我记得你平常喜欢喝热拿铁。')
    if (parsed.more) assert.deepEqual(parsed.more, ['好的。'])
  }
  assert.equal(unpackSpeech('他说明天“再讨论”。').message, '他说明天“再讨论”。')
})
