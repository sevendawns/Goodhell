import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { withActivity } from '../server/lab/activity.mjs'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { setup } from './lab-fixture.mjs'
import { Chat } from '../server/chat.mjs'
import { Research } from '../server/lab/runner.mjs'
import { setTimeout as delay } from 'node:timers/promises'
import { savePolicy, policy } from '../server/harness/policy.mjs'

const open = async spec => {
  const client = new Client({ name: 'synthetic', version: '1' })
  await client.connect(new StdioClientTransport({ ...spec, stderr: 'pipe' }))
  return client
}
const call = async (c, name, args = {}) =>
  JSON.parse((await c.callTool({ name, arguments: args })).content[0].text)
function start(f) {
  const inaccessible = () => assert.fail('no inference permitted')
  const chat = new Chat(f.s, { quota: inaccessible, endpoint: inaccessible, reply: inaccessible }, () => {}, {
    semantic: false,
  })
  const runner = new Research(f.s, chat)
  runner.ready()
  return {
    chat,
    runner,
    ops: runner.clients,
    request: { actor: f.a, topic: f.t.id, allowPersonal: true },
    stop: async () => {
      const ids = [...runner.clients.byActor.values()]
      runner.close()
      chat.shutdown()
      await Promise.all(ids.map(x => x.done))
    },
  }
}
test('one grant, one actor, one stdio client; no charge, no identity override, revocation closes the port', async tc => {
  const f = setup(tc, { count: 2 })
  const { s, t, a } = f
  const dir = join(s.dir, 'client-grants')
  mkdirSync(dir, { recursive: true })
  const stale = join(dir, 'a'.repeat(48) + '.grant'),
    other = join(dir, 'keep.grant')
  writeFileSync(stale, '{}')
  writeFileSync(other, 'keep')
  const { chat, ops, request, stop } = start(f)
  let c
  try {
    assert(!existsSync(stale))
    assert(existsSync(other))
    await assert.rejects(ops.issue({ ...request, allowPersonal: false }))
    const lease = await ops.issue(request)
    const file = lease.spec.args[2]
    const single = JSON.parse(readFileSync(file, 'utf8'))
    assert(!JSON.stringify(lease).includes(single.token))
    assert.equal(chat.hub.active.size, 1)
    assert(lease.tools.includes('join_research'))
    assert(!lease.tools.includes('workspace_run'))
    await assert.rejects(ops.issue(request), /一个活动会话/)
    c = await open(lease.spec)
    const sibling = await open(lease.spec)
    assert((await sibling.listTools()).tools.length > 0)
    assert(!ops.list(t.id)[0].connected)
    const joined = await call(c, 'join_research')
    assert.equal(joined.identity, s.person(a).name)
    assert.equal(joined.topic, t.id)
    const status = await call(c, 'get_member_status')
    assert.equal(status.members.length, 2)
    assert.equal(status.members.find(x => x.actor === a).state, '已连接 · 外部 MCP')
    assert.equal(status.members.find(x => x.actor === f.b).state, '待命')
    assert(status.members.every(x => !('plan' in x) && !('handle' in x)))
    assert(joined.context.includes(t.title))
    assert.equal(joined.context.split(t.goal).length, 2)
    assert.doesNotMatch(joined.context, /lab_next|manage_task/)
    const denied = await call(sibling, 'send_message', { text: '重复身份' }).catch(() => null)
    assert(!denied?.ok)
    await sibling.close()
    assert(!existsSync(file))
    const replay = await fetch(single.url + '/join', {
      method: 'POST',
      body: '{}',
      headers: { Authorization: 'Bearer ' + single.token, 'Content-Type': 'application/json' },
    }).catch(() => null)
    assert(!replay?.ok)
    const names = (await c.listTools()).tools.map(x => x.name)
    assert.deepEqual(names, lease.tools)
    assert(ops.list(t.id)[0].connected)
    assert.equal((await call(c, 'send_message', { actor: f.people[1].id, text: '不能冒用身份' })).ok, false)
    const result = await call(c, 'send_message', { text: '公开的独立复现已完成。' })
    assert.equal(result.ok, true, result.error)
    assert.equal(s.last(t.room).sender, a)
    const msg = s.last(t.room)
    const execution = (tool, status, delta) =>
      s.run(
        "INSERT INTO lab_execution(run,tool,status,summary,created) VALUES(?,?,?,'',?)",
        lease.run,
        tool,
        status,
        msg.created + delta,
      )
    execution('node', 'error', -4)
    execution('python', 'ok', -3)
    execution('python', 'ok', 5)
    const log = (tool, result) =>
      s.run(
        "INSERT INTO agent_calls(run,tool,args,result,status,started,ended) VALUES(?,?,'',?,'ok',?,?)",
        lease.run,
        tool,
        result,
        msg.created - 2,
        msg.created - 1,
      )
    log('lab_trial', '{"ok":true,"success":true,"replayed":true}')
    log('share_file', '{"ok":true}')
    log('share_directory', 'truncated')
    log('share_artifact', '{"ok":false}')
    assert.equal(withActivity(s, 'elsewhere', [msg])[0].activity, undefined)
    assert.deepEqual(withActivity(s, t.room, [msg])[0].activity, {
      python: 1,
      node: 0,
      terminal: 0,
      quick: 0,
      shared: 1,
      run: lease.run,
      external: true,
    })
    await ops.revoke({ topic: t.id, run: lease.run })
    assert.equal(chat.hub.active.size, 0)
    const after = await call(c, 'send_message', { text: '撤销后不能发送' }).catch(() => null)
    assert(!after?.ok)
    assert(!s.last(t.room).body.includes('撤销后'))
    assert.equal(s.one('SELECT count(*) n FROM usage_log').n, 0)
    assert.equal(s.one('SELECT requests FROM agent_runs').requests, 0)
    assert.equal(s.one("SELECT count(*) n FROM agent_calls WHERE status='running'").n, 0)
  } finally {
    await c?.close()
    await stop()
  }
})
test('connection expiry, pause, closed clients and sealed opening never leave a second writer', async tc => {
  const f = setup(tc)
  const { ops, request, stop } = start(f)
  try {
    const lease = await ops.issue({ ...request, minutes: 1 })
    const c = await open(lease.spec)
    await call(c, 'join_research')
    await c.close()
    for (let i = 0; i < 30 && ops.byActor.has(f.a); i++) await delay(35)
    assert(!ops.byActor.has(f.a))
    const pending = await ops.issue(request)
    const done = ops.byActor.get(f.a).done
    savePolicy(f.s, f.a, { ...policy(f.s, f.a), paused: true })
    await done
    assert(!existsSync(pending.spec.args[2]))
    await assert.rejects(ops.issue(request))
  } finally {
    await stop()
  }
  const sealed = start(setup(tc, { blind: true }))
  try {
    await assert.rejects(sealed.ops.issue(sealed.request), /独立开题/)
  } finally {
    await sealed.stop()
  }
})
