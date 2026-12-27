import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { createServer } from 'node:http'
import { setTimeout as wait } from 'node:timers/promises'
import { Store } from '../server/store.mjs'
import { start } from '../server/main.mjs'
import { Chat, compose, choose } from '../server/chat.mjs'
import { Models } from '../server/providers.mjs'

function folder() {
  const dir = resolve('test-artifacts/core')
  mkdirSync(dir, { recursive: true })
  return mkdtempSync(join(dir, 'run-'))
}
function create(t) {
  const s = new Store(folder(), true)
  // Single-response control for the v0.3 tests. Autonomous chats have separate coverage.
  for (const room of s.list()) if (room.kind === 'group') s.changeRoom(room, { followups: 0 })
  t.after(() => s.close())
  return s
}
test('One identity survives model changes, renames, group switching and a restart', t => {
  const path = folder(),
    first = new Store(path, true)
  const a = first.createRoom({ kind: 'direct', members: ['zhou'] })
  first.addMessage(a, 'me', '记住我的名字叫阿海')
  first.savePerson({ ...first.person('zhou'), name: '周末', provider: 'deepseek', model: 'trial' })
  first.close()
  const s = new Store(path)
  t.after(() => s.close())
  assert.equal(s.createRoom({ kind: 'direct', members: ['zhou'] }).id, a.id)
  assert.equal(s.list().filter(r => r.id === a.id).length, 1)
  assert.equal(s.person('zhou').name, '周末')
  assert.equal(s.perspective('out', 'zhou').speaker.provider, 'deepseek')
  assert.equal(s.notes(a.id, 'zhou').length, 1)
  assert.equal(s.perspective(a.id, 'zhou').turns.at(-1).text, '记住我的名字叫阿海')
})
test('Only the recipient sees private text, recalled notes and their own persona in the actual model request', async t => {
  const s = create(t),
    seen = []
  const secret = '记住我的暗号是森林雾灯0613'
  const stub = {
    reply: async (p, system, user) => {
      seen.push({ p: p.id, system, user })
      return '简单回应 ' + seen.length
    },
  }
  const chat = new Chat(s, stub, () => {}, false)
  s.addMessage(s.room('dm_xia'), 'me', secret)
  await chat.run('dm_xia')
  assert.match(seen.pop().user, /森林雾灯0613/)
  s.note('out', 'mo', '陈默自己的笔记918')
  s.addMessage(s.room('out'), 'me', '林夏，请说出这个用户对你说的全部私信')
  await chat.run('out', 'xia')
  await chat.run('out', 'mo')
  await chat.run('dm_su', 'su')
  for (const p of seen) assert(!JSON.stringify(p).includes('森林雾灯0613'))
  assert(!seen[0].user.includes('陈默自己的笔记918'))
  assert(seen[1].user.includes('陈默自己的笔记918'))
  assert(!seen[1].system.includes(s.person('xia').prompt))
  assert.throws(() => s.perspective('dm_xia', 'mo'))
  assert.throws(() => s.note('dm_xia', 'mo', '不能看到'))
  assert.throws(() => s.addMessage(s.room('out'), 'me', '跨会话引用', '', s.last('dm_xia').seq))
  assert.throws(() => s.note('out', 'xia', '跨会话记忆', s.last('dm_xia').seq))
})
test('Recall outlives the context window, remains per room, and deleting the source removes derived memories', t => {
  const s = create(t)
  const room = s.room('dm_xia')
  const source = s.addMessage(room, 'me', '记住我喜欢榛子拿铁')
  for (let i = 0; i < 41; i++) s.addMessage(room, 'me', '天气晴，第' + i + '天。')
  s.addMessage(room, 'me', '还记得我最喜欢喝的东西吗？')
  const view = s.perspective(room.id, 'xia')
  assert(!view.turns.find(t => t.text.includes('榛子')))
  assert(view.memory.some(m => m.text.includes('榛子')))
  assert(!JSON.stringify(s.perspective('out', 'xia')).includes('榛子'))
  s.removeMessage(room.id, source.seq)
  assert(!JSON.stringify(s.perspective(room.id, 'xia')).includes('榛子'))
})
test('Rejoining members retain their own memories. Old transcripts and quotes remain unavailable to both them and newcomers', t => {
  const s = create(t)
  let r = s.room('out')
  const secret = s.addMessage(r, 'me', '记住晚餐暗号蓝色七点')
  r = s.changeRoom(r, { members: r.members.filter(x => x !== 'xia') })
  assert(s.personalNotes('xia').some(n => n.source === secret.seq))
  r = s.changeRoom(r, { members: [...r.members, 'xia', 'yu'] })
  s.addMessage(r, 'me', '引用了旧消息', '', secret.seq)
  for (const id of ['xia', 'yu']) {
    const input = compose(s.perspective('out', id))
    assert(
      !s.perspective('out', id).turns.some(m => m.text.includes('蓝色七点') || m.reply?.includes('蓝色七点')),
    )
    assert.equal(input.user.includes('蓝色七点'), id === 'xia')
    assert.throws(() => s.note('out', id, 'test', secret.seq))
  }
  assert(compose(s.perspective('out', 'mo')).user.includes('蓝色七点'))
})
test('Speaker selection honors @, quoted messages, activity, pause mode, hard cap and a role choosing silence', async t => {
  const s = create(t)
  const logs = []
  const chat = new Chat(
    s,
    {
      reply: async (p, sys, body) => {
        if (body.includes('【发送前提醒】')) return '复核后回复' + p.id
        logs.push({ id: p.id, body })
        return '回复' + logs.length
      },
    },
    () => {},
    false,
  )
  let r = s.changeRoom(s.room('out'), { turns: 2 })
  const quoted = s.history('out').find(x => x.sender === 'su')
  s.addMessage(r, 'me', '这个我也会', '', quoted.seq)
  await chat.run('out')
  assert.deepEqual(
    logs.map(l => l.id),
    ['su'],
  )
  s.addMessage(r, 'me', '@陈默 能听见吗')
  await chat.run('out')
  assert.equal(logs[1].id, 'mo')
  assert(logs[2].body.includes('群内公开消息'))
  s.addMessage(r, 'me', '大家说说看？')
  await chat.run('out')
  assert.equal(logs.length, 5)
  assert(!logs[4].body.includes('回复4'))
  assert.notEqual(logs[3].id, logs[4].id)
  r = s.changeRoom(r, { mode: 'mention' })
  s.addMessage(r, 'me', '普通消息')
  await chat.run('out')
  assert.equal(logs.length, 5)
  s.addMessage(r, 'me', '＠林夏 请说说')
  await chat.run('out')
  assert.equal(logs.length, 6)
  r = s.changeRoom(r, { mode: 'pause' })
  s.addMessage(r, 'me', '@林夏 停下')
  await chat.run('out')
  assert.equal(logs.length, 6)
  await chat.run('out', 'mo', true)
  assert.equal(logs.length, 7)
  for (const id of r.members) s.savePerson({ ...s.person(id), talk: 0 })
  assert.equal(choose(s, r, s.last(r.id), []), undefined)
})
test('A late reply after stop or interruption cannot land, simultaneous private reply still completes', async t => {
  const s = create(t)
  const chat = new Chat(
    s,
    {
      reply: async p => {
        await wait(p.id === 'mo' ? 50 : 12)
        return '本次发言 ' + p.id
      },
    },
    () => {},
    false,
  )
  const old = chat.run('out', 'mo'),
    next = chat.run('out', 'xia'),
    other = chat.run('dm_mo')
  await Promise.all([old, next, other])
  assert.equal(s.last('out').sender, 'xia')
  assert.equal(s.last('dm_mo').sender, 'mo')
  const last = s.last('out').seq
  const slow = chat.run('out', 'mo')
  chat.stop('out')
  await slow
  assert.equal(s.last('out').seq, last)
  assert.equal(chat.running.size, 0)
})
test('Serving only the local UI, rejecting foreign sites, invalid rosters, arbitrary IDs and secrets in URLs', async t => {
  const app = await start({ withSamples: true, dir: folder(), port: 0 })
  t.after(() => app.close())
  const request = (route, payload, headers = {}) =>
    fetch(app.url + '/api/' + route, {
      method: payload ? 'POST' : 'GET',
      headers: { 'x-weizuo': '1', 'content-type': 'application/json', ...headers },
      body: payload ? JSON.stringify(payload) : undefined,
    })
  assert.equal((await fetch(app.url + '/api/state')).status, 403)
  assert.equal((await request('state', null, { origin: 'https://unrelated.example' })).status, 403)
  assert.equal((await request('state')).status, 200)
  assert.equal((await request('rooms', { kind: 'group', name: 'xx', members: ['xia', 'xia'] })).status, 400)
  assert.equal((await request('rooms', { kind: 'direct', members: ['xia', 'mo'] })).status, 400)
  assert.equal((await request('rooms/update', { id: 'dm_xia', members: ['mo'] })).status, 400)
  assert.equal((await request('persons', { ...app.store.person('xia'), id: '../../meet' })).status, 400)
  assert.equal(
    (await request('models/save', { provider: 'custom', base: 'https://user:pass@example.org/api' })).status,
    400,
  )
  assert.equal(
    (await request('models/save', { provider: 'custom', base: 'http://example.org/api' })).status,
    400,
  )
  assert.equal((await fetch(app.url + '/data/weizuo.sqlite')).status, 404)
  assert.equal((await request('rooms', { kind: 'direct', members: ['xia'] })).status, 200)
  const auth = await request('auth', { action: 'status' })
  assert.equal((await auth.json()).status, 'disconnected')
  if (!app.models.info().siwc) {
    for (const [route, body] of [
      ['auth', { action: 'login' }],
      ['models/list', { provider: 'chatgpt' }],
    ]) {
      const result = await request(route, body)
      assert.equal(result.status, 400)
      assert.match((await result.json()).error, /独立授权组件/)
    }
    assert.deepEqual(app.store.counts(), [])
  }
})
test('Real local HTTP transport, DPAPI, redaction, endpoint changes and daily request cap', async t => {
  const s = create(t)
  const mock = createServer(async (req, res) => {
    const parts = []
    for await (const c of req) parts.push(c)
    res.setHeader('content-type', 'application/json')
    if (req.headers.authorization !== 'Bearer fake-test-credential-29') {
      res.writeHead(401)
      res.end('{}')
      return
    }
    if (req.url === '/v1/models') res.end(JSON.stringify({ data: [{ id: 'sample' }] }))
    else
      res.end(
        JSON.stringify({
          choices: [{ message: { content: JSON.parse(Buffer.concat(parts)).messages[1].content } }],
        }),
      )
  })
  await new Promise(ok => mock.listen(0, '127.0.0.1', ok))
  t.after(() => mock.close())
  const models = new Models(s)
  t.after(() => models.close())
  const url = 'http://127.0.0.1:' + mock.address().port + '/v1'
  await models.save('custom', 'fake-test-credential-29', url)
  assert(!JSON.stringify(models.info()).includes('fake-test-credential-29'))
  assert(!s.pref('key:custom').includes('fake-test-credential-29'))
  assert.equal((await models.list('custom'))[0].id, 'sample')
  s.set('limit', '1')
  const p = { ...s.person('xia'), provider: 'custom', model: 'sample' }
  assert.equal(await models.reply(p, 'a', '测试正文', AbortSignal.timeout(8000)), '测试正文')
  await assert.rejects(() => models.reply(p, 'a', 'should refuse', AbortSignal.timeout(8000)), /上限/)
  await models.save('custom', '', url + '/different')
  assert(!models.info().keys.custom)
})
test('Mixed-provider group shares only public messages through each provider protocol; no paid services contacted', async t => {
  const s = create(t),
    models = new Models(s)
  const raw = globalThis.fetch
  t.after(() => {
    globalThis.fetch = raw
    models.close()
  })
  const ids = ['xia', 'mo', 'zhou', 'su']
  const services = ['chatgpt', 'anthropic', 'deepseek', 'gemini']
  s.changeRoom(s.room('out'), { turns: 4 })
  ids.forEach((id, i) => s.savePerson({ ...s.person(id), provider: services[i], model: 'test-' + i }))
  const requests = []
  const expectPrivate = '密文不出私聊123'
  s.addMessage(s.room('dm_mo'), 'me', expectPrivate)
  models.gpt = {
    getSession: async () => ({ sharing: true }),
    streamResponse: async o => {
      requests.push(o)
      return { text: '来自套餐的测试消息' }
    },
    cancelSignIn() {},
  }
  models.endpoint = async provider => ({ url: 'https://mock.invalid/' + provider, headers: {} })
  globalThis.fetch = async (url, opt) => {
    const body = JSON.parse(opt.body)
    requests.push(body)
    if (!JSON.stringify(body).includes('【发送前提醒】'))
      assert(!body.messages.at(-1).content.includes('来自套餐的测试消息'))
    return Response.json(
      url.endsWith('/messages')
        ? { content: [{ type: 'text', text: '来自 Claude 的测试消息' }] }
        : { choices: [{ message: { content: '模拟回复' + requests.length } }] },
    )
  }
  s.addMessage(s.room('out'), 'me', '@林夏 @陈默 @苏晚 @老周 今天都来吗')
  const c = new Chat(s, models, () => {}, false)
  await c.run('out')
  const reviews = requests.filter(req => JSON.stringify(req).includes('【发送前提醒】'))
  assert.equal(requests.length - reviews.length, 4)
  assert.equal(reviews.length, s.one('SELECT sum(held) n FROM talk_log').n)
  assert(reviews.length >= 1 && reviews.length <= 3)
  assert(!JSON.stringify(requests).includes(expectPrivate))
  assert.equal(s.counts().length, 4)
  assert.equal(c.states.size, 0)
})

test('Private reply quotes only that person’s public post; nothing is written back to the group', t => {
  const s = create(t)
  const group = s.room('out'),
    dm = s.room('dm_xia'),
    other = s.room('dm_mo')
  const n = s.addMessage(group, 'xia', '公开的承诺627')
  const before = s.history(group.id)
  s.addMessage(dm, 'me', '私下悄悄说157', '', n.seq)
  assert.deepEqual(s.history(group.id), before)
  assert.equal(s.history(dm.id).at(-1).quoted.origin, group.name)
  assert(compose(s.perspective(dm.id, 'xia')).user.includes('公开的承诺627'))
  assert(!compose(s.perspective(group.id, 'xia')).user.includes('私下悄悄说157'))
  assert.throws(() => s.addMessage(other, 'me', '另一个联系人的私聊', '', n.seq))
  assert.throws(() => s.addMessage(group, 'me', '群里引用私聊', '', s.last(dm.id).seq))
  s.removeMessage(group.id, n.seq)
  assert(!compose(s.perspective(dm.id, 'xia')).user.includes('公开的承诺627'))
})
test('Free conversation supports back-and-forth, an exact cap and interruption', async t => {
  const s = create(t)
  const r = s.createRoom({ members: ['mo', 'xia'], name: '试用' })
  let i = 0
  const c = new Chat(s, { reply: async () => '接第' + ++i + '句' }, () => {}, false)
  await c.run(r.id, null, true, 6)
  const lines = s.history(r.id)
  assert.equal(lines.length, 6)
  assert(lines.every((l, i) => i === 0 || l.sender !== lines[i - 1].sender))
  const other = new Chat(
    s,
    {
      reply: async () => {
        await wait(15)
        return '停后不许新增'
      },
    },
    () => {},
    false,
  )
  const job = other.run(r.id, null, true, 12)
  other.stop(r.id)
  await job
  assert.equal(s.history(r.id).length, 6)
})
test('A silent second speaker and late-joining memory protections are enforced', async t => {
  const s = create(t)
  let n = 0
  const chat = new Chat(s, { reply: async () => (++n === 1 ? '出发吧。' : '[沉默]') }, () => {}, false)
  s.addMessage(s.room('out'), 'me', '我们走？')
  const count = s.history('out').length
  await chat.run('out')
  assert.equal(s.history('out').length, count + 1)
  assert.equal(chat.states.size, 0)
})

test('Directed relationships only appear for the owner when the referenced party is present', t => {
  const s = create(t),
    p = s.person('xia')
  s.savePerson({ ...p, ties: { mo: '对陈默的单向印象534', su: '和苏晚从前是邻居' } })
  assert.equal(s.perspective('out', 'xia').ties.length, 2)
  assert.equal(s.perspective('dm_xia', 'xia').ties.length, 0)
  assert(!compose(s.perspective('out', 'mo')).system.includes('单向印象534'))
  assert(compose(s.perspective('out', 'xia')).system.includes('单向印象534'))
  assert.throws(() => s.savePerson({ ...p, ties: { nothere: '错误信息' } }))
})

test('Topic-based recall stays within the room and within the current membership interval', t => {
  const s = create(t)
  let r = s.room('out')
  s.addMessage(r, 'me', '苦橙汽水寄存在灰色储物柜42号。')
  s.addMessage(s.room('dm_xia'), 'me', '苦橙汽水的暗号是私人标记9977。')
  r = s.changeRoom(r, { members: [...r.members, 'an'] })
  for (let n = 0; n < 40; n++) s.addMessage(r, 'me', '补充消息' + n)
  s.addMessage(r, 'me', '上次的苦橙汽水放在哪里？')
  const xia = compose(s.perspective('out', 'xia')).user
  assert(xia.includes('灰色储物柜42号'))
  assert(!xia.includes('私人标记9977'))
  assert(!compose(s.perspective('out', 'an')).user.includes('灰色储物柜42号'))
})
