import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { fixture } from './harness-fixture.mjs'
import { eventContext } from '../server/harness/context.mjs'
import { policy, savePolicy, audit, today } from '../server/harness/policy.mjs'
import { mailEpoch } from '../server/harness/social.mjs'
import { catalog } from '../server/harness/catalog.mjs'
import { openTools } from '../server/harness/port.mjs'
import { Chat } from '../server/chat.mjs'
import { Hub } from '../server/harness/hub.mjs'
import { Store } from '../server/store.mjs'
function init(t, provider = 'deepseek', count = 3) {
  const f = fixture(provider, provider === 'deepseek' ? 'deepseek-flash' : '', count)
  t.after(f.cleanup)
  return { ...f, ids: f.people.map(p => p.id) }
}
async function ok(c, name, args = {}) {
  const result = await c.invoke(name, args)
  assert.ok(result.ok, name + ' failed ' + result.error)
  return result
}
async function no(c, name, args = {}) {
  const result = await c.invoke(name, args)
  assert.equal(result.ok, false, name + ' should be denied')
  return result
}
test('all requested capabilities share typed MCP schemas and an actor cannot supply a different identity', async t => {
  const { session, s, ids, r } = init(t)
  for (const name of 'send_message mention_member send_private_message read_group_history get_member_profile search_memory write_memory edit_memory forget_memory write_diary update_profile change_avatar update_identity update_relationship get_group_info update_announcement mute_member create_project create_task claim_task update_task share_artifact request_review'.split(
    ' ',
  ))
    assert.ok(catalog[name])
  const c = session()
  await no(c, 'update_profile', { owner: ids[1], signature: 'impersonation' })
  await no(c, 'send_message', { text: 'bad', room: 'not-current' })
  await no(c, 'get_member_profile', { member: 'not-a-member' })
  await no(c, 'update_identity', { text: 'no', prompt: 'replace original' })
  assert.equal(s.person(ids[1]).bio, '')
  const x = await ok(c, 'update_profile', { signature: '空白页' })
  assert.equal(x.profile.signature, s.person(ids[0]).bio)
  await ok(c, 'change_avatar', { avatar: 'meme15' })
  await ok(c, 'send_message', { text: '收到 ' + x.receipt })
  await ok(c, 'mention_member', { member: ids[1], text: '好呀' })
  assert.equal(s.history(r.id).length, 2)
  assert.equal(s.history(r.id).at(-1).body, '@测试成员2 好呀')
  const pub = await ok(c, 'get_member_profile', { member: ids[1] })
  for (const k of ['prompt', 'memory', 'model', 'provider', 'ties', 'goals']) assert.ok(!(k in pub))
  assert.deepEqual(
    audit(s, r.id)[0].calls.map(a => a.status),
    ['error', 'error', 'error', 'error', 'ok', 'ok', 'ok', 'ok', 'ok'],
  )
})
test('personal records follow their owner across groups while DM notes and letters never enter a public context', async t => {
  const { s, session, r, ids } = init(t)
  const [a, b] = ids
  const direct = s.createRoom({ kind: 'direct', members: [a] })
  const other = s.createRoom({ name: '别的群', members: ids })
  const one = session(a, r),
    two = session(b, r),
    dm = session(a, direct)
  const memory = await ok(one, 'write_memory', { text: '观察候鸟的方向', kind: 'goal' })
  await ok(one, 'write_diary', { text: '黄昏与鹭，私人日记' })
  await ok(one, 'update_identity', { text: '继续学习' })
  await ok(one, 'update_relationship', { member: b, text: '有耐心' })
  await ok(one, 'write_memory', { kind: 'commitment', text: '带一把望远镜' })
  const whisper = await ok(one, 'send_private_message', { member: b, text: '私信专属 1432' })
  assert.ok(whisper.delivered)
  const secret = await ok(dm, 'write_memory', { text: '私聊专属 2831' })
  await no(dm, 'edit_memory', { id: memory.id, text: '私聊秘密' })
  await no(dm, 'send_private_message', { member: b, text: 'forward' })
  await no(dm, 'change_avatar', { avatar: 'meme5' })
  await no(two, 'edit_memory', { id: memory.id, text: 'overwrite' })
  await no(two, 'forget_memory', { id: memory.id })
  await no(one, 'edit_memory', { id: secret.id, text: 'new' })
  const ctx = eventContext(session(a, other))
  assert.match(ctx, /继续学习/)
  assert.match(ctx, /望远镜/)
  assert.match(ctx, /有耐心/)
  assert.doesNotMatch(ctx, /2831|1432/)
  assert.doesNotMatch(eventContext(session(b, r)), /黄昏与鹭|继续学习|望远镜|1432|2831/)
  const edit = await ok(one, 'edit_memory', { id: memory.id, text: '观察春天的鸟群' })
  assert.notEqual(edit.id, memory.id)
  await ok(one, 'forget_memory', { id: edit.id })
  assert.ok(!s.personalNotes(a).some(n => n.id === edit.id))
  assert.equal(s.history(r.id).length, 0)
})
test('scope is fixed by server, expiry, membership epoch and current moderator permissions', async t => {
  const { s, r, session, ids } = init(t)
  const [a, b] = ids
  s.addMessage(r, 'me', '入群前的材料')
  const old = session(a)
  await no(old, 'mute_member', { member: b, minutes: 10 })
  s.changeRoom(r, { admins: [a] })
  const c = session(a, s.room(r.id))
  await ok(c, 'update_announcement', { text: '欢迎新朋友' })
  await ok(c, 'mute_member', { member: b, minutes: 10 })
  assert.ok(s.room(r.id).mutes[b] > Date.now())
  s.changeRoom(s.room(r.id), { admins: [] })
  await no(c, 'update_announcement', { text: '已撤销' })
  s.changeRoom(s.room(r.id), { members: ids.slice(1) })
  await no(c, 'send_message', { text: '假冒' })
  s.changeRoom(s.room(r.id), { members: ids })
  await no(c, 'send_message', { text: '旧身份' })
  const newSession = session(a, s.room(r.id))
  assert.equal((await ok(newSession, 'read_group_history')).items.length, 0)
  const policyA = policy(s, a)
  savePolicy(s, a, { ...policyA, disabled: ['send_message'] })
  await no(newSession, 'send_message', { text: '不能发' })
  await no(newSession, 'mention_member', { member: b, text: '也不能发' })
  savePolicy(s, a, { ...policyA, paused: true })
  await no(newSession, 'send_message', { text: '暂停中' })
})
test('workspace access, optimistic versions, duty claiming, review, read-only previous membership', async t => {
  const { s, r, ids, session } = init(t)
  const [a, b] = ids
  const one = session(a),
    two = session(b)
  const draft = await ok(one, 'write_file', { name: '笔记.txt', body: 'only A' })
  await no(two, 'read_file', { file: draft.id })
  await no(one, 'write_file', { name: '../data/foo', body: 'bad' })
  await no(one, 'write_file', { name: 'CON.txt', body: 'bad' })
  await no(one, 'write_file', { name: '笔记.txt', body: 'overwritten' })
  await ok(one, 'write_file', { name: '笔记.txt', body: 'new', version: 1 })
  const { project } = await ok(one, 'create_project', { goal: '中位数验证' })
  const { task } = await ok(one, 'create_task', { project, title: '独立计算' })
  await ok(one, 'claim_task', { task })
  await no(two, 'claim_task', { task })
  await no(two, 'update_task', { task, status: 'done', result: 'fake' })
  await ok(one, 'update_task', { task, status: 'done', result: '中位数 6' })
  const shared = await ok(one, 'share_artifact', { project, name: '结果.md', body: '6' })
  assert.equal((await ok(two, 'read_file', { file: shared.id })).text, '6')
  await ok(one, 'request_review', { task, member: b })
  await no(one, 'submit_review', { task, accept: true, review: '自我批准' })
  const result = await ok(two, 'submit_review', { task, accept: true, review: '已独立复算' })
  assert.equal(result.status, 'verified')
  const other = s.createRoom({ name: '外部', members: ids })
  await no(session(a, other), 'read_file', { file: shared.id })
  assert.equal((await ok(session(a, other), 'read_file', { file: draft.id })).text, 'new')
  s.changeRoom(s.room(r.id), { members: [a] })
  await no(two, 'read_file', { file: shared.id })
  s.changeRoom(s.room(r.id), { members: ids })
  await no(session(b, s.room(r.id)), 'read_file', { file: shared.id })
})
test('capability endpoint rejects anonymous, cross-site, mismatched host, and revokes on shutdown', async t => {
  const { session } = init(t)
  const c = session()
  const ctrl = new AbortController()
  const port = await openTools({ signal: ctrl.signal, tools: c.tools, invoke: (...xs) => c.invoke(...xs) })
  t.after(port.close)
  const url = port.env.GOODHELL_PORT
  const call = (headers = {}, path = '/list') =>
    fetch(url + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: '{}',
    })
  const auth = { Authorization: 'Bearer ' + port.env.GOODHELL_TICKET }
  assert.equal((await call()).status, 403)
  assert.equal((await call({ ...auth, origin: 'http://example.com' })).status, 403)
  assert.equal((await call(auth)).status, 200)
  assert.equal((await call(auth, '/other')).status, 403)
  ctrl.abort()
  await assert.rejects(call(auth))
})
test('during one turn fresh messages arrive with tool results; silent actions and private final answers stay silent', async t => {
  const { s, r, ids } = init(t, 'local9', 2)
  const chat = new Chat(s, {}, () => {}, { reactionDelay: 10 })
  t.after(() => chat.shutdown())
  const ready = Promise.withResolvers()
  const seen = []
  let invocations = 0
  chat.hub.driver = async ctx => {
    ctx.bill()
    invocations++
    if (ctx.prompt.includes('"name":"测试成员1","signature"')) {
      ready.resolve()
      const result = await ctx.invoke('wait_for_messages', { seconds: 1 })
      seen.push(...(result.inbox || []))
      await ctx.invoke('write_diary', { text: '只写日记' })
    } else {
      await ready.promise
      await ctx.invoke('send_message', { text: '正在进行的实验返回 4。' })
    }
    return 'a final answer is not a broadcast'
  }
  s.addMessage(r, 'me', '合成实验')
  await chat.run(r.id)
  assert.equal(invocations, 2)
  assert.equal(seen.at(-1).text, '正在进行的实验返回 4。')
  assert.equal(s.history(r.id).length, 2)
  assert.ok(s.personalNotes(ids[0]).some(n => n.body === '只写日记'))
})
test('member budget and request reservations are independent; unknown actions cannot overrun tool count', async t => {
  const { s, r, ids, session } = init(t)
  const [a, b] = ids
  const controls = { ...policy(s, a), steps: 1, requests: 1, cents: 1, dailyCents: 1 }
  savePolicy(s, a, controls)
  const c = session()
  await ok(c, 'get_group_info')
  await no(c, 'send_message', { text: '超过上限' })
  const hub = new Hub(
    s,
    {},
    () => {},
    async ctx => {
      ctx.bill(7600)
      ctx.bill(7600)
    },
  )
  const dispatch = actor =>
    hub.dispatch({ room: r, view: s.perspective(r.id, actor), signal: new AbortController().signal })
  await assert.rejects(dispatch(a), /请求次数/)
  await assert.rejects(dispatch(a), /费用/)
  assert.deepEqual({ ...today(s, a) }, { reserved: 7600, requests: 1 })
  await dispatch(b)
  assert.equal(today(s, b).reserved, 15200)
  assert.equal(s.counts()[0].total, 3)
})
test('private correspondence is handled in a separate fresh context and cannot create an infinite loop', async t => {
  const { s, r, ids } = init(t, 'local9', 2)
  const [a, b] = ids
  s.addMessage(r, 'me', '群聊专属 8462')
  const contexts = []
  const hub = new Hub(
    s,
    {},
    () => {},
    async ctx => {
      contexts.push(ctx.prompt)
      ctx.bill()
      if (contexts.length === 1)
        assert.ok((await ctx.invoke('send_private_message', { member: b, text: '悄悄话 2841' })).ok)
      else {
        assert.deepEqual(
          ctx.tools.map(t => t.name),
          ['send_private_message'],
        )
        if (contexts.length === 2)
          assert.ok((await ctx.invoke('send_private_message', { member: a, text: '收到了' })).ok)
        assert.ok(!(await ctx.invoke('send_message', { text: '泄露' })).ok)
      }
    },
  )
  await hub.dispatch({ room: r, view: s.perspective(r.id, a), signal: AbortSignal.timeout(3000) })
  assert.equal(contexts.length, 3)
  assert.match(contexts[2], /收到了/)
  assert.doesNotMatch(contexts[2], /8462/)
  assert.match(contexts[1], /2841/)
  assert.doesNotMatch(contexts[1], /8462/)
  assert.equal(s.history(r.id).length, 1)
  assert.equal(s.all('SELECT * FROM agent_mail WHERE epoch=?', mailEpoch(r, a, b)).length, 2)
})
test('concurrent work respects a shared cap, interruption revokes stale callbacks', async t => {
  const { s, r, ids } = init(t, 'local9')
  s.set('agent:concurrency', '1')
  let high = 0,
    n = 0,
    late
  const hub = new Hub(
    s,
    {},
    () => {},
    async ctx => {
      ctx.bill()
      high = Math.max(++n, high)
      await delay(30)
      --n
      late = ctx.invoke
    },
  )
  await Promise.all(
    ids.map(actor =>
      hub.dispatch({ room: r, view: s.perspective(r.id, actor), signal: AbortSignal.timeout(3000) }),
    ),
  )
  assert.equal(high, 1)
  assert.ok(!(await late('send_message', { text: '滞后' })).ok)
})
test('original setup survives model change, deliberate user revision and process restart', async t => {
  const { s, r, ids, dir, session } = init(t)
  await ok(session(), 'update_identity', { text: '自己的补充' })
  s.savePerson({ ...s.person(ids[0]), prompt: '后续指引', model: 'different', provider: 'anthropic' })
  const s2 = new Store(dir)
  try {
    const view = s2.perspective(r.id, ids[0])
    assert.equal(view.setting, '自己的补充')
    assert.equal(
      s2.one('SELECT prompt FROM agent_origins WHERE actor=?', ids[0]).prompt,
      '独立 AI，合成测试。',
    )
    assert.equal(view.speaker.provider, 'anthropic')
  } finally {
    s2.close()
  }
})
