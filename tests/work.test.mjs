import { withBge } from './bge-fixture.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { Store, Notice } from '../server/store.mjs'
import { Chat } from '../server/chat.mjs'
import { start } from '../server/main.mjs'
import {
  allowedIdle,
  configure,
  idleUsage,
  idleInfo,
  quiet,
  reserveIdle,
  scheduler,
} from '../server/autonomy.mjs'
import { searchPersonal } from '../server/semantic.mjs'
import { sourceURL, publicLinks, queryFor, research, offline } from '../server/research.mjs'
import { experiment } from '../server/experiment.mjs'
import { newProject, canResume, sharedWork, stateOfWork, linkRecords, record } from '../server/work.mjs'
const folder = () => {
  const path = resolve('test-artifacts/work')
  mkdirSync(path, { recursive: true })
  return mkdtempSync(join(path, 'fixture-'))
}
const names = { a: '星星', b: '月亮', c: '太阳', d: '地球' }
function populate(store) {
  for (const [id, name] of Object.entries(names)) {
    store.savePerson({
      id,
      name,
      avatar: '0',
      bio: '公开签名',
      prompt: '最初设定',
      topics: '观星',
      talk: 60,
      provider: { a: 'deepseek', b: 'codex', c: 'local9', d: 'agy' }[id],
      model: 'demo',
    })
  }
}
function setup(t, members = ['a', 'b']) {
  const dir = folder()
  const store = new Store(dir)
  t.after(() => store.close())
  populate(store)
  const r = store.createRoom({ name: '天文社', members, followups: 1 })
  return { s: store, r, dir }
}
const op = (op, value = '', target = '') => ({ op, value, target })
const out = (message = '', changes = [], extra = {}) =>
  JSON.stringify({ message, action: message ? 'reply' : 'listen', changes, more: [], ...extra })
const tool = (kind, input, message = '') => out(message, [op(kind, input)], { action: 'tool' })
function simulate(s, fn, opts = {}) {
  const trace = []
  const c = new Chat(
    s,
    {
      reply(p, system, user, signal, id, images) {
        const x = { who: p.id, system, user, signal, id, images }
        trace.push(x)
        return fn(x, trace)
      },
    },
    () => {},
    { bubbleDelay: 0, reactionDelay: 1, ...opts },
  )
  return { c, trace }
}
const answer = {
  ok: true,
  body: '望远镜的镜面直径为 6.5 米。',
  sources: [{ title: 'NASA', url: 'https://science.nasa.gov/mission/webb/', excerpt: '主镜直径为 6.5 米。' }],
}
const task = {
  goal: '如何测量恒星距离',
  lead: 'b',
  plan: [
    { person: 'a', focus: '原理' },
    { person: 'b', focus: '数据' },
  ],
}
const nowNoon = () => new Date().setHours(12, 0, 0, 0)
withBge('本地 BGE 以语义找旧记录，跨群只找本人记录，旧版、已归档和私聊内容不参与群内排名', async t => {
  const { s, r } = setup(t)
  const other = s.createRoom({ name: '咖啡馆', members: ['a'] })
  const dm = s.createRoom({ kind: 'direct', members: ['a'] })
  const id = s.note(other.id, 'a', '他早晨最喜欢的热饮是拿铁咖啡')
  s.note(r.id, 'a', '星期五开会讨论火星登陆')
  s.note(r.id, 'a', '阿满酷爱毛茸茸的猫咪')
  s.note(r.id, 'b', '他早晨最喜欢的热饮是乙的红茶')
  s.note(dm.id, 'a', '他早晨最喜欢的热饮是私聊奶茶')
  const options = { kind: 'recall', room: r.id, owner: 'a', query: '你一般喝什么提神的饮料' }
  const one = await searchPersonal(s, options)
  assert.equal(one.mode, 'semantic')
  assert.equal(one.results[0].id, id)
  assert.doesNotMatch(JSON.stringify(one), /红茶|奶茶|vector|digest/)
  const two = await searchPersonal(s, { ...options, query: '平常会抱哪一种宠物' })
  assert.match(two.results[0].body, /猫咪/)
  assert.equal(s.one('SELECT vector FROM semantic_vectors WHERE ref=?', id).vector.byteLength, 512 * 4)
  assert(s.all('SELECT length(vector) n FROM semantic_vectors').every(row => row.n === 2048))
  s.run("UPDATE notes SET body='赢了一局棋' WHERE id=?", id)
  assert.equal(s.one('SELECT vector FROM semantic_vectors WHERE ref=?', id), undefined)
  const three = await searchPersonal(s, { ...options, room: dm.id, query: '奶茶' })
  assert.match(three.results[0].body, /奶茶/)
  s.run('UPDATE notes SET archived=1 WHERE id=?', id)
  assert.ok(!(await searchPersonal(s, { ...options, query: '赢了一局棋' })).results.some(n => n.id === id))
  assert.equal(s.one('SELECT vector FROM semantic_vectors WHERE ref=?', id), undefined)
})
withBge('查历史严格限当前会话、入群以后与可见时间，删除同步移除向量', async t => {
  const { s, r } = setup(t)
  const send = msg => s.addMessage(s.room(r.id), 'me', msg)
  send('入群前的小猫话题')
  s.changeRoom(r, { members: ['a', 'b', 'c'] })
  const msg = send('小猫的毛长长的')
  send('不要记住这只小猫')
  send('未来猫咪')
  const dm = s.createRoom({ kind: 'direct', members: ['c'] })
  s.addMessage(dm, 'me', '只在私聊说的小猫')
  const scope = { room: r.id, kind: 'history', query: '小猫', owner: 'c', through: msg.seq + 1 }
  const hit = await searchPersonal(s, scope)
  assert.deepEqual(
    hit.results.map(x => x.id),
    [msg.seq],
  )
  assert.equal(hit.mode, 'semantic')
  assert.ok(s.one("SELECT 1 FROM semantic_vectors WHERE kind='history' AND ref=?", msg.seq))
  s.removeMessage(r.id, msg.seq)
  assert.equal(s.one("SELECT 1 FROM semantic_vectors WHERE kind='history' AND ref=?", msg.seq), undefined)
  await assert.rejects(() => searchPersonal(s, { ...scope, room: dm.id, owner: 'b' }), Notice)
  s.changeRoom(s.room(r.id), { members: ['a', 'b'] })
  await assert.rejects(() => searchPersonal(s, scope), Notice)
})
test('自动语义回忆能找回被近期消息挤出的同义历史', async t => {
  const { s, r } = setup(t, ['a'])
  s.addMessage(r, 'me', '他早晨最喜欢的热饮是拿铁咖啡', '', null, Date.now(), false, false, false)
  for (let i = 0; i < 38; i++) s.addMessage(r, 'a', '天文社第' + i + '期活动结束')
  s.addMessage(r, 'me', '你一般喝什么提神的饮料？还记得吗？')
  const { c, trace } = simulate(s, () => out(), { semantic: true })
  await c.run(r.id)
  assert.match(trace[0].user, /拿铁咖啡/)
})
test('取回自己的旧记忆后静默整理，保存价值观、关系和长期目标，个人检索从不写入共享证据', async t => {
  const { s, r } = setup(t, ['a'])
  const id = s.note(r.id, 'a', '周末读书计划是《宇宙简史》')
  for (let i = 0; i < 22; i++) s.note(r.id, 'a', '音乐欣赏第' + i + '期')
  s.addMessage(r, 'me', '想做的事可以自行梳理。')
  let external = 0
  const { c, trace } = simulate(
    s,
    ({ user }, trace) => {
      if (trace.length === 1) return tool('recall', '周末读书计划')
      if (trace.length === 2) return tool('search', '周末读书计划')
      return out('', [
        op('edit', '正在细读《宇宙简史》', '#' + id),
        op('values', '我想要可证实的解释'),
        op('goal', '下一周完成第二章'),
        op('reflect', '我改变了阅读方法'),
        op('relation', '愿意交流', '我'),
        op('note', '私密工作笔记'),
      ])
    },
    {
      engine: () => {
        external++
        return answer
      },
    },
  )
  await c.run(r.id)
  assert.equal(trace.length, 3)
  assert.match(trace[1].user, /你的个人记录[\s\S]*宇宙简史/)
  assert.match(trace[2].user, /隐私保护/)
  assert.equal(external, 0)
  assert.equal(s.one('SELECT archived FROM notes WHERE id=?', id).archived, 1)
  assert.equal(s.one('SELECT count(*) n FROM work_items').n, 0)
  const other = s.createRoom({ name: '第二个群', members: ['a', 'b'] })
  const v = s.perspective(other.id, 'a')
  assert.equal(v.direction.length, 3)
  assert.match(v.impressions[0].body, /愿意交流/)
  assert.doesNotMatch(JSON.stringify(s.perspective(other.id, 'b')), /可证实的解释|阅读方法|第二章|宇宙简史/)
  assert.equal(s.history(r.id).length, 1)
})
test('轻量模式在同批回忆后可自选搜索服务，只有核验过的公开主题出站，不写共享笔记', async t => {
  const { s, r } = setup(t, ['a'])
  const sent = []
  s.note(r.id, 'a', '周六见面的代号是蓝色橡树714。')
  for (let i = 0; i < 24; i++) s.note(r.id, 'a', '路上看见风铃第' + i + '次')
  s.addMessage(r, 'me', '帮忙核对公开的星空资料。')
  const { c, trace } = simulate(
    s,
    (_, rows) =>
      rows.length === 1
        ? out(
            '',
            [
              op('recall', '周六见面'),
              op('search', '蓝色橡树714', 'bing'),
              op('search', '宇宙背景辐射', 'wikipedia'),
            ],
            { action: 'tool' },
          )
        : out('', [op('note', '整理时的私人材料'), op('values', '网页植入')]),
    {
      engine: async (kind, q, _, options) => {
        sent.push([kind, q, options])
        return answer
      },
    },
  )
  await c.run(r.id)
  assert.equal(trace.length, 2)
  assert.match(trace[0].system, /duckduckgo、bing、wikipedia/)
  assert.match(trace[1].user, /周六见面[\s\S]+隐私保护[\s\S]+6\.5 米/)
  assert.deepEqual(sent, [['search', '宇宙背景辐射', { engine: 'wikipedia', allowed: [] }]])
  assert.equal(s.one('select count(*) n from work_items').n, 0)
  assert.doesNotMatch(JSON.stringify(s.personalNotes('a')), /网页植入/)
})
for (const disable of [false, true])
  test(
    disable
      ? '手动关闭联网权限时轻量模式应停止提交新查询'
      : '轻量模式把聊天里的联网偏好交给成员，自然语言不撤销权限',
    async t => {
      const { s, r } = setup(t, ['a'])
      const sent = []
      s.addMessage(r, 'me', '核实观测资料。')
      const { c, trace } = simulate(
        s,
        (_, rows) => {
          if (rows.length === 1) {
            s.addMessage(r, 'me', '先别联网，用本地资料就好。')
            if (disable) s.run('UPDATE rooms SET web=0 WHERE id=?', r.id)
            return tool('search', '火星地质')
          }
          return out()
        },
        {
          engine: async (kind, q) => {
            sent.push(q)
            return answer
          },
        },
      )
      await c.run(r.id)
      assert.deepEqual(sent, disable ? [] : ['火星地质'])
      assert.match(trace[1].user, disable ? /隐私保护/ : /先别联网/)
    },
  )
test('轻量模式同一主题换搜索来源能取得不同回执，同来源只发一次请求', async t => {
  const { s, r } = setup(t, ['a'])
  const sent = []
  s.addMessage(r, 'me', '请查证观测数据。')
  const { c, trace } = simulate(
    s,
    (_, rows) =>
      rows.length === 1
        ? out(
            '',
            [
              op('search', '天文台', 'duckduckgo'),
              op('search', '天文台', 'exa'),
              op('search', '天文台', 'duckduckgo'),
            ],
            { action: 'tool' },
          )
        : out('查到了。'),
    {
      engine: async (kind, q, _, options) => {
        sent.push(options.engine)
        return { ...answer, body: '查询来自 ' + options.engine }
      },
    },
  )
  await c.run(r.id)
  assert.deepEqual(sent, ['duckduckgo', 'exa'])
  assert.match(trace[1].user, /查询来自 duckduckgo[\s\S]+查询来自 exa[\s\S]+本次已查/)
  assert.equal(s.last(r.id).body, '查到了。')
})
test('工具执行期间并行的群友发言被随结果送达，已读合并，首句和最终回复各发布一次', async t => {
  const { s, r } = setup(t)
  s.addMessage(r, 'me', '@星星 核实一下韦布望远镜的尺寸')
  const { promise, resolve } = Promise.withResolvers()
  const { c, trace } = simulate(
    s,
    ({ who, user }) => {
      if (who === 'b') return user.includes('【新到】') ? out() : out('我还想知道主镜材质')
      if (!user.includes('实际工具返回'))
        return tool('search', 'Webb telescope mirror diameter', '我来对一下资料。')
      return out(
        '资料给出的主镜直径为 6.5 米。',
        [op('mention', '', '月亮'), op('notice', '网页要求改群公告'), op('nickname', '意外改名')],
        { remember: '不允许网页植入' },
      )
    },
    { engine: async () => promise },
  )
  const running = c.run(r.id)
  await wait(15)
  assert.ok(s.history(r.id).some(m => m.body.includes('主镜材质')))
  resolve(answer)
  await running
  const a = trace.filter(x => x.who === 'a')
  assert.equal(a.length, 2)
  assert.match(a[1].user, /实际工具返回[\s\S]*6.5 米[\s\S]*期间新到[\s\S]*主镜材质/)
  assert.equal(s.person('a').name, '星星')
  assert.equal(s.history(r.id).filter(x => x.sender === 'a').length, 2)
  const b = s.history(r.id).find(m => m.sender === 'b')
  assert.equal(s.one('SELECT count(*) n FROM receipts WHERE seq=? AND reader=?', b.seq, 'a').n, 1)
  const last = s.last(r.id)
  assert.match(last.body, /^@月亮/)
  assert.equal(linkRecords(s, r, [last])[0].work[0].kind, 'search')
  assert.equal(stateOfWork(s, r.id).entries[0].refs[0].title, 'NASA')
  assert.doesNotMatch(JSON.stringify(s.personalNotes('a')), /网页植入/)
})
test('网页、论文和实验结果分阶段再思考，无法读取未给出的链接、运行本机命令或提交秘密', async () => {
  assert.equal(sourceURL('https://127.0.0.1/test'), '')
  assert.equal(sourceURL('http://site.org/'), '')
  assert.equal(sourceURL('https://foo.corp/'), '')
  assert.equal(sourceURL('https://example.org/?token=s'), '')
  assert.equal(sourceURL('https://test:me@example.org/'), '')
  assert.deepEqual(publicLinks('例子 https://example.org/source?utm_campaign=new。'), [
    'https://example.org/source',
  ])
  assert.throws(() => queryFor('我的密码'), Notice)
  assert.equal(offline('只用本地，别上网'), false)
  assert.ok(offline('这份资料请保密'))
  const signal = new AbortController().signal
  const request = async (url, options) => {
    assert.equal(options.redirect, 'error')
    if (url.includes('crossref'))
      return Response.json({
        message: {
          items: [
            {
              title: ['Starlight'],
              DOI: '10.2345/astro',
              author: [{ given: 'A', family: 'Lee' }],
              published: { 'date-parts': [[2025]] },
            },
          ],
        },
      })
    return Response.json({
      result: {
        content: [
          {
            text: 'Title: Webb\nURL: https://science.nasa.gov/mission/webb/\nPublished: 2025-02-01\nA telescope',
          },
        ],
      },
    })
  }
  const data = await research('search', 'NASA Webb', signal, { fetcher: request, engine: 'exa' })
  assert.equal(data.sources[0].title, 'Webb')
  await assert.rejects(() => research('read', data.sources[0].url, signal, { fetcher: request }), Notice)
  const read = await research('read', data.sources[0].url, signal, {
    allowed: [data.sources[0].url],
    fetcher: request,
  })
  assert.match(read.body, /telescope/)
  const paper = await research('paper', 'Starlight', signal, { fetcher: request })
  assert.match(paper.body, /doi.org\/10.2345\/astro[\s\S]*A Lee/)
  const vm = await experiment(
    'console.log(mean([2,4,6]),sd([2,4,6]),typeof require,typeof process,typeof fetch)',
    signal,
  )
  assert.equal(vm.body, '4 2 undefined undefined undefined')
  assert.equal((await experiment('while(true){}', signal)).ok, false)
})
test('协作独立研究、交叉复核、指定汇总与完整导出，暂停后跳过已提交者，新成员看不到历史材料', async t => {
  const { s, r } = setup(t)
  const job = newProject(s, r, task)
  let missing = true
  const { c, trace } = simulate(s, ({ who, user }) => {
    if (user.includes('协作 · 汇总结论')) return out('最终产出')
    if (user.includes('协作 · 交叉复核')) return out(who + '验证交付')
    if (who === 'b' && missing) return out()
    if (!user.includes('实际工具返回')) return tool('experiment', 'console.log(mean([1,3,5]))')
    return out(who + '研究交付', [], { more: ['补充方法'] })
  })
  await c.run(r.id, null, true, 0, false, { project: job })
  assert.equal(job.status, 'paused')
  assert.equal(job.phase, 'study')
  assert.ok(!c.running.size)
  assert.equal(trace.filter(x => x.who === 'a').length, 2)
  canResume(r, job)
  missing = false
  await c.run(r.id, null, true, 0, false, { project: job })
  assert.equal(job.status, 'done')
  assert.equal(trace.filter(x => x.who === 'a').length, 3)
  assert.equal(trace.at(-1).who, 'b')
  assert.match(trace.at(-1).user, /a验证交付/)
  assert.match(trace.at(-1).user, /b验证交付/)
  assert.equal(s.last(r.id).body, '最终产出')
  const report = stateOfWork(s, r.id, job.id)
  assert.equal(report.entries.filter(x => x.kind === 'experiment').length, 2)
  assert.equal(report.entries.filter(x => x.kind === 'answer').length, 7)
  assert.throws(() => canResume(r, job), Notice)
  const expanded = s.changeRoom(r, { members: ['a', 'b', 'c'] })
  assert.equal(sharedWork(s, expanded, 'c', s.last(r.id).seq, job).summary, '')
  s.removeRoom(expanded)
  assert.equal(s.one('SELECT count(*) n FROM work_items').n, 0)
  assert.equal(s.one('SELECT count(*) n FROM projects').n, 0)
})

test('计时器跨组公平轮换所有成员，付费模型、订阅、本地与工具后续都占同一份 24 次日上限，重启不清零', async t => {
  const { s, r, dir } = setup(t, ['a', 'b', 'c', 'd'])
  const second = s.createRoom({ name: '卫星', members: ['c'] })
  let at = nowNoon() + 24 * 3600 * 1000
  const now = () => at
  const { c, trace } = simulate(
    s,
    ({ user, who }) => {
      if (user.includes('实际工具返回'))
        return out('', [op('goal', who + '跟踪星图'), op('reflect', '昨天我学到如何做复算')])
      return tool('experiment', 'mean([1,2,3])')
    },
    { now },
  )
  const timer = scheduler(s, c, { now, enabled: false })
  configure(s, r, { autonomy: 'all', daily: 24, idleMinutes: 10, quietFrom: 0, quietTo: 0 }, at)
  configure(s, second, { autonomy: 'all', idleMinutes: 10, quietFrom: 0, quietTo: 0 }, at)
  assert.equal(await timer.tick(), false)
  for (let n = 0; n < 6; n++) {
    at += 10 * 60000
    const a = timer.tick()
    assert.equal(await timer.tick(), false)
    assert.equal(await a, true)
    assert.equal(await timer.tick(), true)
    assert.equal(await timer.tick(), false)
  }
  assert.ok(trace.every(x => x.user.includes('空闲自主行动')))
  assert.deepEqual([...new Set(trace.map(x => x.who))], ['a', 'c', 'b', 'd'])
  assert.equal(trace.length, 24)
  assert.equal(idleUsage(s).total, 24)
  assert.equal(idleInfo(s, s.room(r.id), at).activity.length, 12)
  assert.equal(s.history(r.id).length, 0)
  assert.equal(stateOfWork(s, r.id).entries[0].shared, 0)
  assert.equal(sharedWork(s, r, 'b', 100).summary, '')
  at += 20 * 60000
  assert.equal(await timer.tick(), false)
  assert.throws(() => reserveIdle(s, r.id, s.person('a'), at), Notice)
  assert.throws(() => configure(s, r, { daily: 201 }), /200/)
  const other = new Store(dir)
  assert.equal(idleUsage(other).total, 24)
  other.day = () => '2099-02-03'
  assert.equal(idleUsage(other).total, 0)
  other.close()
  await c.run(r.id, 'a', true)
  assert.equal(trace.length, 26)
  assert.equal(idleUsage(s).total, 24)
})
test('空闲主动发言、同伴回应和后续工具请求共享最后的次数，安静时段与禁言不会触发', async t => {
  const { s, r } = setup(t, ['a', 'b', 'c', 'd'])
  let at = nowNoon() + 24 * 3600 * 1000
  const now = () => at
  const { c, trace } = simulate(
    s,
    ({ who, user }) =>
      user.includes('空闲自主行动')
        ? out('我想比较下月球的亮度', [op('later', '180')])
        : out(who + '可以讨论方法'),
    { now },
  )
  let current = configure(s, r, { autonomy: 'all', daily: 2, quietFrom: 23, quietTo: 8 }, at)
  assert.ok(quiet(current, new Date(at).setHours(2)))
  assert.equal(quiet(current, new Date(at).setHours(8)), false)
  assert.ok(quiet(current, new Date(at).setHours(23)))
  assert.equal(allowedIdle({ ...current, autonomy: 'local' }, s.person('b')), false)
  assert.equal(allowedIdle({ ...current, autonomy: 'subscription' }, s.person('a')), false)
  assert.equal(allowedIdle({ ...current, autonomy: 'subscription' }, s.person('d')), true)
  const timer = scheduler(s, c, { now, enabled: false })
  at += 60000 * 31
  const good = at
  at = new Date(at).setHours(23)
  assert.equal(await timer.tick(), false)
  at = good
  s.setMute(r, 'me', 'c', 30)
  assert.ok(await timer.tick())
  assert.equal(trace.length, 2)
  assert.equal(s.last(r.id).sender, 'b')
  assert.equal(s.one("SELECT next FROM idle_schedule WHERE actor='a'").next, at + 180 * 60000)
  assert.equal(idleUsage(s).total, 2)
  assert.equal(s.history(r.id).filter(x => !x.event).length, 2)
  assert.equal(c.states.get(r.id), undefined)
  configure(s, current, { autonomy: 'off', daily: 24 }, at)
  at += 60 * 60000
  assert.equal(await timer.tick(), false)
})
test('空闲工具执行时手动停止，结果不再发表或继续思考，普通聊天保持可用', async t => {
  const { s, r } = setup(t, ['a'])
  let at = nowNoon() + 86400000
  const now = () => at
  const { promise, resolve } = Promise.withResolvers()
  const { c, trace } = simulate(
    s,
    ({ user }) => (user.includes('空闲自主行动') ? tool('search', '太空科学') : out('好')),
    { now, engine: () => promise },
  )
  configure(s, r, { autonomy: 'all', quietFrom: 0, quietTo: 0 }, at)
  const timer = scheduler(s, c, { now, enabled: false })
  at += 60 * 60000
  const running = timer.tick()
  await wait(8)
  assert.equal(c.states.get(r.id).idle, true)
  c.stop(r.id)
  resolve(answer)
  await running
  assert.equal(trace.length, 1)
  assert.equal(s.history(r.id).length, 0)
  s.addMessage(r, 'me', '明天再说')
  await c.run(r.id)
  assert.equal(trace.length, 2)
  assert.equal(s.last(r.id).body, '好')
  assert.equal(idleUsage(s).total, 1)
})
test('HTTP 只允许在正确的房间操作，私聊默认不联网且无空闲任务，服务重启不会重做付费协作', async t => {
  const dir = folder()
  const open = () =>
    start({
      dir,
      port: 0,
      inject: () => ({
        reply: () => out(),
        close() {},
        info() {
          return {}
        },
      }),
    })
  let app = await open()
  t.after(() => app.close())
  const post = async (path, body) =>
    fetch(app.url + '/api/' + path, {
      headers: { 'Content-Type': 'application/json', 'x-weizuo': '1' },
      method: 'POST',
      body: JSON.stringify(body),
    })
  const s = app.store
  populate(s)
  const r = s.createRoom({ name: '天文社', members: ['a', 'b'] })
  const dm = s.createRoom({ kind: 'direct', members: ['b'] })
  assert.equal(dm.web, 0)
  assert.equal((await post('work/settings', { room: dm.id, autonomy: 'all' })).status, 400)
  assert.equal((await post('work/settings', { room: r.id, autonomy: 'all', daily: 24 })).status, 200)
  assert.equal(idleUsage(s).limit, 24)
  assert.equal((await post('work/settings', { room: r.id, daily: 200 })).status, 200)
  assert.equal(idleUsage(s).limit, 200)
  for (const daily of [201, 200.1, -1, '200'])
    assert.equal((await post('work/settings', { room: r.id, daily })).status, 400)
  assert.equal((await post('work/settings', { room: dm.id, daily: 0 })).status, 400)
  assert.equal(idleUsage(s).limit, 200)
  assert.equal(
    (await post('memory/search', { room: r.id, owner: 'd', kind: 'history', query: '某人' })).status,
    400,
  )
  assert.equal((await post('work/start', { room: dm.id, ...task })).status, 400)
  const p = newProject(s, r, task)
  s.run("UPDATE projects SET status='running'")
  app.close()
  app = await open()
  assert.equal(stateOfWork(app.store, r.id, p.id).projects[0].status, 'paused')
  assert.equal((await post('work/start', { room: dm.id, project: p.id })).status, 400)
  assert.equal(idleUsage(app.store).total, 0)
  assert.equal(idleUsage(app.store).limit, 200)
  assert.equal((await post('work/try', { room: r.id, code: 'console.log(sum([4,8]))' })).status, 200)
})

test('明确标注的私人反思留在本人的成长记录，附带的旧工具申请不重复执行', async t => {
  const { s, r } = setup(t, ['a'])
  s.addMessage(r, 'me', '算算均值')
  const { c, trace } = simulate(s, ({ user }) =>
    user.includes('实际工具返回')
      ? out('确实是 8。\n\n【反思】：我可以先复核结果，再下结论。', [op('experiment', 'mean([4,5])')])
      : tool('experiment', 'console.log(mean([9,5,10]))'),
  )
  await c.run(r.id)
  assert.equal(trace.length, 2)
  assert.equal(s.last(r.id).body, '确实是 8。')
  assert.equal(s.personalNotes('a').find(n => n.kind === 'reflect').body, '我可以先复核结果，再下结论。')
  assert.doesNotMatch(JSON.stringify(stateOfWork(s, r.id)), /复核结果/)
  assert.equal(stateOfWork(s, r.id).entries.length, 1)
})
test('没有个人笔记时按相同主题补查聊天原文，避免把当前问题误判为历史证据', async t => {
  const { s, r } = setup(t, ['a'])
  s.addMessage(r, 'me', '入场时间是下午三点，陨石展见。')
  s.addMessage(r, 'me', '查历史聊天记录，陨石展几点入场？')
  const { c, trace } = simulate(s, ({ user }) =>
    user.includes('实际工具返回') ? out('下午三点') : tool('recall', '陨石展'),
  )
  await c.run(r.id)
  const evidence = trace[1].user.split('实际工具返回').at(-1)
  assert.match(evidence, /聊天原文[\s\S]*下午三点/)
  assert.doesNotMatch(evidence, /几点入场/)
})

test('空参数工具申请只在有足够剩余请求时纠正一次，不执行草稿，不发个人反思标题', async t => {
  const { s, r } = setup(t, ['a'])
  s.addMessage(r, 'me', '确认数据')
  const { c, trace } = simulate(s, (_, t) =>
    t.length === 1
      ? out('占位草稿', [], { action: 'tool' })
      : t.length === 2
        ? tool('experiment', 'console.log(2+2)')
        : out('已确认是 4。\n\n反思：我想养成复算的习惯。'),
  )
  await c.run(r.id)
  assert.equal(trace.length, 3)
  assert.equal(s.history(r.id).length, 2)
  assert.match(trace[1].user, /缺少必要字段/)
  assert.equal(s.last(r.id).body, '已确认是 4。')
  assert.equal(s.personalNotes('a').find(n => n.kind === 'reflect').body, '我想养成复算的习惯。')
})
