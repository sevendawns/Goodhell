import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { fixture } from './harness-fixture.mjs'
import { taskbarAlerts } from '../server/taskbar.mjs'
import { start } from '../server/main.mjs'
import { Store } from '../server/store.mjs'

function data(t) {
  const f = fixture('local9', 'mock', 2)
  t.after(() => f.cleanup())
  const {
    s,
    r,
    people: [a, b],
  } = f
  const dm = s.createRoom({ kind: 'direct', members: [a.id] })
  let n = 100
  const calls = []
  const now = () => n
  const advance = (ms = 5000) => {
    n += ms
  }
  const flash = (...args) => {
    calls.push(args)
  }
  return { s, r, a, b, dm, calls, flash, advance, now }
}
test('Desktop notice ignores backlog, reads, owner text, administrative events and rolled-back writes', async t => {
  const { s, r, a, b, flash, calls, now } = data(t)
  s.addMessage(r, a.id, '启动之前')
  const q = taskbarAlerts(s, flash, now)
  assert.deepEqual(q.status(), { available: true, enabled: true })
  q.changed()
  await tick()
  s.addMessage(r, 'me', '自己的消息')
  s.groupEvent(r, b.id, 'notice', '测试群公告')
  q.changed()
  await tick()
  assert.throws(
    () =>
      s.tx(() => {
        s.addMessage(r, b.id, '未提交')
        q.changed()
        throw new Error('rollback')
      }),
    /rollback/,
  )
  await tick()
  s.read(r.id)
  q.changed()
  await tick()
  assert.deepEqual(calls, [])
  const m = s.addMessage(r, a.id, '已读')
  s.read(r.id, m.seq)
  q.changed()
  await tick()
  assert.deepEqual(calls, [])
  s.addMessage(r, a.id, '第一条需要提示的消息')
  q.changed()
  q.changed()
  await tick()
  assert.deepEqual(calls, [[]])
})
test('A burst across direct and group rooms flashes once, with no member or message data sent to Windows', async t => {
  const { s, r, a, b, dm, flash, calls, now, advance } = data(t)
  const q = taskbarAlerts(s, flash, now)
  s.addMessage(r, a.id, '合成群消息')
  s.addMessage(dm, a.id, '只有收件人能看到的内容')
  q.changed()
  await tick()
  s.addMessage(r, b.id, '第二条')
  advance(1800)
  q.changed()
  await tick()
  assert.deepEqual(calls, [[]])
  advance()
  q.changed()
  await tick()
  assert.equal(calls.length, 1)
  s.addMessage(dm, a.id, '', '/files/isolated-test.jpg')
  q.changed()
  await tick()
  assert.deepEqual(calls, [[], []])
  advance()
  s.addMessage(r, a.id, '新消息')
  q.changed()
  q.close()
  await tick()
  assert.equal(calls.length, 2)
})
test('Do not merge a message received in the background with one skipped while the window was focused', async t => {
  const { s, r, a, now, advance } = data(t)
  let checks = 0
  const q = taskbarAlerts(s, () => ++checks > 1, now)
  for (const text of ['在看', '刚刚最小化', '合并到这轮']) {
    s.addMessage(r, a.id, text)
    q.changed()
    await tick()
    advance(250)
  }
  assert.equal(checks, 2)
})
test('A slow desktop integration does not block posts or launch another copy', async t => {
  const { s, r, a, now, advance } = data(t)
  let finish,
    count = 0
  const q = taskbarAlerts(
    s,
    () => {
      count++
      return new Promise(resolve => {
        finish = resolve
      })
    },
    now,
  )
  for (let i = 0; i < 3; i++) {
    s.addMessage(r, a.id, '合成文本' + i)
    q.changed()
    await tick()
    advance()
  }
  assert.equal(count, 1)
  finish()
  await tick()
  assert.equal(s.history(r.id).length, 3)
  s.addMessage(r, a.id, '新一轮')
  q.changed()
  await tick()
  assert.equal(count, 2)
  finish()
})
test('Switching alerts off and on is persistent and never replays missed messages', async t => {
  const { s, r, a, dm, flash, calls, now } = data(t)
  const q = taskbarAlerts(s, flash, now)
  q.set(false)
  assert.equal(q.status().enabled, false)
  s.addMessage(dm, a.id, '关掉后到达的消息')
  q.changed()
  await tick()
  const other = new Store(s.dir)
  try {
    assert.equal(taskbarAlerts(other, flash).status().enabled, false)
  } finally {
    other.close()
  }
  q.set(true)
  q.changed()
  await tick()
  assert.deepEqual(calls, [])
  s.addMessage(r, a.id, '重新开启之后')
  q.changed()
  await tick()
  assert.deepEqual(calls, [[]])
  assert.deepEqual(taskbarAlerts(s, null).status(), { available: false, enabled: false })
})
test('Alert setting is owner-only and strict, optional native path receives committed group and DM events', async t => {
  const { s, r, a, dm, flash, calls, now, advance } = data(t)
  const app = await start({
    dir: s.dir,
    port: 0,
    taskbarFlash: flash,
    now,
    idleTimer: false,
    semantic: false,
  })
  try {
    const req = (path, body, owner = true) =>
      fetch(app.url + '/api/' + path, {
        headers: { 'content-type': 'application/json', ...(owner ? { 'x-weizuo': '1' } : {}) },
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      })
    const control = () =>
      req('state')
        .then(r => r.json())
        .then(o => o.taskbar)
    const toggle = (body, owner) => req('settings/taskbar', body, owner)
    assert.deepEqual(await control(), { available: true, enabled: true })
    assert.equal((await toggle({ enabled: false }, false)).status, 403)
    assert.equal((await toggle({ enabled: '1' })).status, 400)
    assert.equal((await toggle({ enabled: true, window: 17 })).status, 400)
    assert.equal((await toggle({ enabled: false })).status, 200)
    assert.equal((await control()).enabled, false)
    app.store.addMessage(r, a.id, '静默')
    app.chat.emit(r.id)
    await tick()
    assert.deepEqual(calls, [])
    assert.equal((await toggle({ enabled: true })).status, 200)
    app.store.addMessage(dm, a.id, '回复')
    app.chat.emit(dm.id)
    await tick()
    assert.deepEqual(calls, [[]])
    advance()
    app.store.addMessage(r, a.id, '公开消息')
    app.chat.emit(r.id)
    await tick()
    assert.deepEqual(calls, [[], []])
  } finally {
    app.close()
  }
})
