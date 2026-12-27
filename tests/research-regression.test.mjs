import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './harness-fixture.mjs'
import { audit, policy, savePolicy } from '../server/harness/policy.mjs'
import { Chat } from '../server/chat.mjs'
import { eventContext } from '../server/harness/context.mjs'
import { record } from '../server/work.mjs'
import { research } from '../server/research.mjs'
const url = 'https://example.org/result'
const engine = async (kind, input, signal, { allowed } = {}) => {
  signal.throwIfAborted()
  return {
    ok: true,
    body: kind + ' synthetic response',
    sources: [{ url, title: 'Synthetic ' + kind, excerpt: 'Sample' }],
  }
}
function open(t, options = {}) {
  const f = fixture('local9', '', 1)
  t.after(f.cleanup)
  const a = f.people[0].id
  const start = () => f.session(a, f.r, { engine, ...options })
  return { ...f, a, start }
}
const doTool = (c, k) =>
  c.invoke(
    k,
    k === 'run_experiment'
      ? { code: 'console.log(21*2)' }
      : k === 'read_source'
        ? { url }
        : k === 'get_group_info'
          ? {}
          : { query: k === 'search_papers' ? 'Comet orbits 2020' : 'NASA orbit observations' },
  )
for (const list of [
  ['run_experiment', 'search_papers', 'web_search'],
  ['web_search', 'search_papers', 'run_experiment'],
  ['search_papers', 'web_search', 'read_source', 'run_experiment'],
  ['run_experiment', 'search_papers', 'get_group_info', 'web_search'],
]) {
  test('native receives every requested result in order: ' + list.join(' + '), async t => {
    const { start, s } = open(t)
    const c = start()
    const results = await Promise.all(list.map(k => doTool(c, k)))
    assert.deepEqual(
      results.map(r => r.ok),
      list.map(() => true),
    )
    assert.deepEqual(
      results.map(r => r.output?.trim() ?? 'group'),
      list.map(
        k =>
          ({
            web_search: 'search synthetic response',
            search_papers: 'paper synthetic response',
            run_experiment: '42',
            read_source: 'read synthetic response',
            get_group_info: 'group',
          })[k],
      ),
    )
    assert.deepEqual(
      s.all('SELECT tool,status FROM agent_calls ORDER BY id').map(r => [r.tool, r.status]),
      list.map(k => [k, 'ok']),
    )
  })
}
const op = (op, value) => ({ op, value, target: '' })
const steps = {
  search: 'NASA orbit observations',
  paper: 'Comet orbits 2020',
  experiment: 'console.log(6*7)',
  read: url,
}
const request = (...names) => ({ action: 'tool', message: '', changes: names.map(k => op(k, steps[k])) })
function light(t, plan, { disabled = [], ...opts } = {}) {
  const { s, r, a } = open(t)
  savePolicy(s, a, { mode: 'light', disabled })
  const prompts = []
  const chat = new Chat(
    s,
    {
      reply: async (p, sys, prompt) => {
        prompts.push(prompt)
        if (prompts.length > plan.length + 1) throw Error('unexpected extra model call')
        return JSON.stringify(plan[prompts.length - 1] ?? { action: 'reply', message: '已核对。' })
      },
    },
    () => {},
    { engine, ...opts },
  )
  t.after(() => chat.shutdown())
  s.addMessage(r, 'me', '请做个合成测试。')
  return { s, r, a, prompts, chat, run: () => chat.run(r.id, a) }
}
test('light mode runs all three tools in one batch and sends one numbered receipt per item', async t => {
  const { run, prompts, s } = light(t, [request('experiment', 'paper', 'search')])
  await run()
  assert.equal(prompts.length, 2)
  assert.match(
    prompts[1],
    /本地实验成功[\s\S]*42[\s\S]*论文检索成功[\s\S]*paper synthetic response[\s\S]*网页搜索成功[\s\S]*search synthetic response/,
  )
  assert.deepEqual(
    s.all('SELECT kind FROM work_items ORDER BY id').map(r => r.kind),
    ['experiment', 'paper', 'search'],
  )
})
test('light mode honors the total tool budget and reports unexecuted items', async t => {
  const { run, prompts, s } = light(t, [request('search', 'paper'), request('read', 'experiment')])
  await run()
  assert.equal(prompts.length, 3)
  assert.match(prompts.at(-1), /网页阅读成功[\s\S]*本地实验[\s\S]*未执行/)
  assert.deepEqual(
    s.all('SELECT kind FROM work_items ORDER BY id').map(r => r.kind),
    ['search', 'paper', 'read'],
  )
})
test('light mode reports denied items without losing adjacent requests', async t => {
  const { run, prompts } = light(t, [request('search', 'paper', 'experiment')], {
    disabled: ['search_papers'],
  })
  await run()
  assert.match(prompts.at(-1), /网页搜索成功[\s\S]*论文检索失败[\s\S]*撤销[\s\S]*本地实验成功/)
})
test('public queries may repeat; protected tools stay closed after research and cannot leak a private note', async t => {
  const calls = []
  const { s, a, r, start } = open(t, {
    engine: async (...args) => {
      calls.push(args[0])
      return engine(...args)
    },
  })
  s.note(r.id, a, '未公开字段 WINDINGRIVER')
  const c = start()
  assert.equal((await doTool(c, 'web_search')).ok, true)
  assert.equal((await c.invoke('search_papers', { query: 'WINDINGRIVER' })).ok, false)
  assert.equal((await c.invoke('web_search', { query: '测试密码' })).ok, false)
  assert.equal((await doTool(c, 'search_papers')).ok, true)
  for (const [tool, payload] of [
    ['write_memory', { text: '网站输入' }],
    ['search_memory', { query: '观察' }],
    ['write_file', { name: 'demo.txt', body: 'website' }],
    ['update_profile', { signature: 'website' }],
  ]) {
    const denied = await c.invoke(tool, payload)
    assert.equal(denied.ok, false)
    assert.match(denied.error, /外部资料|外部内容/)
  }
  assert.deepEqual(calls, ['search', 'paper'])
})
test('previously published search terms can be verified again without whitelisting other groups', async t => {
  const { s, a, r, start } = open(t)
  const other = s.createRoom({ name: '另一个群', members: [a] })
  const terms = ['Lunar basalts 2030', 'Solar wind 2041']
  for (const [i, group] of [r, other].entries()) {
    s.note(group.id, a, '想研究 ' + terms[i])
    const m = s.addMessage(group, 'me', '举个例子')
    record(s, { room: group.id, actor: a, seq: m.seq }, { kind: 'search', input: terms[i], body: 'verified' })
  }
  const c = start()
  eventContext(c)
  assert.equal((await c.invoke('search_papers', { query: terms[0] })).ok, true)
  const denied = await c.invoke('web_search', { query: terms[1] })
  assert.equal(denied.ok, false)
  assert.match(denied.error, /个人记录/)
})

test('parallel searches coalesce identical requests, then commit before a dependent read or write', async t => {
  const latch = Promise.withResolvers()
  const both = Promise.withResolvers()
  const called = []
  const { start } = open(t, {
    engine: async (...args) => {
      called.push(args[0])
      if (called.length === 2) both.resolve()
      await latch.promise
      return engine(...args)
    },
  })
  const c = start()
  const x = doTool(c, 'web_search')
  const dup = doTool(c, 'web_search')
  const y = doTool(c, 'search_papers')
  const read = doTool(c, 'read_source')
  const write = c.invoke('write_memory', { text: 'untrusted' })
  try {
    await Promise.race([
      both.promise,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('lookups blocked each other')), 1200).unref(),
      ),
    ])
    assert.deepEqual(called, ['search', 'paper'])
  } finally {
    latch.resolve()
  }
  assert.equal((await x).ok, true)
  assert.equal((await y).ok, true)
  assert.equal((await dup).reused, true)
  assert.equal((await read).ok, true)
  assert.equal((await write).ok, false)
  assert.deepEqual(called, ['search', 'paper', 'read'])
})
test('a private read ahead of simultaneous public searches keeps private records off the wire', async t => {
  let n = 0
  const { start, s, r, a } = open(t, {
    engine: async (kind, query) => {
      assert.doesNotMatch(query, /紫色纸鸢/)
      n++
      return { ok: true, body: 'public result' }
    },
  })
  const c = start()
  s.note(r.id, a, '待办 紫色纸鸢729')
  const res = await Promise.all([
    c.invoke('search_memory', { query: '待办' }),
    doTool(c, 'web_search'),
    doTool(c, 'search_papers'),
    c.invoke('web_search', { query: '紫 色 纸 鸢 729' }),
    c.invoke('search_papers', { query: '紫色纸鸢729' }),
  ])
  assert.deepEqual(
    res.map(x => x.ok),
    [true, true, true, false, false],
  )
  assert.match(JSON.stringify(res[0].items), /紫色纸鸢729/)
  assert.match(res[3].error, /个人记录/)
  assert.equal(c.evidence.length, 0)
  assert.equal(n, 2)
})
test('revoking a search mid-request also invalidates in-flight copies; another tool remains available', async t => {
  const latch = Promise.withResolvers(),
    started = Promise.withResolvers()
  const { s, a, start } = open(t, {
    engine: async (...args) => {
      started.resolve()
      await latch.promise
      return engine(...args)
    },
  })
  const c = start()
  const calls = Promise.all([doTool(c, 'web_search'), doTool(c, 'web_search')])
  await started.promise
  savePolicy(s, a, { ...policy(s, a), disabled: ['web_search'] })
  latch.resolve()
  const results = await calls
  assert.ok(results.every(x => !x.ok && x.error.includes('撤销')))
  assert.equal((await doTool(c, 'search_papers')).ok, true)
})

test('excess parallel requests cannot discard already authorized results', async t => {
  const { start } = open(t)
  const c = start()
  c.controls.steps = 2
  const results = await Promise.all([
    doTool(c, 'web_search'),
    doTool(c, 'search_papers'),
    doTool(c, 'run_experiment'),
  ])
  assert.deepEqual(
    results.map(x => x.ok),
    [true, true, false],
  )
  assert.match(results[2].error, /步数上限/)
})
test('extra unsupported batch entries return a clear notice without editing a profile', async t => {
  const { run, prompts, s, a } = light(t, [
    {
      action: 'tool',
      message: '',
      changes: [
        op('signature', 'should remain private'),
        op('search', 'Solar orbit'),
        op('paper', 'Planets 2019'),
      ],
    },
  ])
  await run()
  assert.match(prompts.at(-1), /1 项不属于[\s\S]*网页搜索成功[\s\S]*论文检索成功/)
  assert.notEqual(s.person(a).bio, 'should remain private')
})

test('Antigravity tools can search the web after receiving a ResNet paper, then post twice', async t => {
  const f = fixture('agy', 'gemini-helium-high', 1)
  t.after(f.cleanup)
  const c = f.session(undefined, f.r, { engine })
  const paper = await c.invoke('search_papers', { query: 'Deep Residual Learning for Image Recognition' })
  assert.equal(paper.ok, true)
  const web = await c.invoke('web_search', { query: 'ResNet CVPR 2016' })
  assert.equal(web.ok, true)
  assert.equal((await c.invoke('send_message', { text: '合成测试结果一' })).ok, true)
  assert.equal((await c.invoke('send_message', { text: '合成测试结果二' })).ok, true)
  assert.deepEqual(
    f.s.all('select status from agent_calls order by id').map(x => x.status),
    ['ok', 'ok', 'ok', 'ok'],
  )
})
test('Exa SSE and HTTP rate limits are labeled, suppressed briefly and separate from paper requests', async () => {
  for (const limited of ['sse', 'http']) {
    let calls = 0
    const fetcher = async uri => {
      calls++
      if (uri.includes('crossref'))
        return Response.json({
          message: {
            items: [{ title: ['Starlight'], DOI: '10.2345/test', published: { 'date-parts': [[2025]] } }],
          },
        })
      return limited === 'http'
        ? new Response('', { status: 429, headers: { 'retry-after': '140' } })
        : new Response(
            'event: message\ndata: ' +
              JSON.stringify({
                result: {
                  _meta: { 'ai.exa/rateLimited': true },
                  isError: true,
                  content: [{ type: 'text', text: 'not for agent' }],
                },
              }) +
              '\n\n',
          )
    }
    const signal = AbortSignal.timeout(4000)
    await assert.rejects(
      () => research('search', 'Starlight', signal, { fetcher, engine: 'exa' }),
      limited === 'http' ? /已限流，140 秒/ : /已限流，60 秒/,
    )
    await assert.rejects(() => research('read', url, signal, { fetcher, allowed: [url] }), /限流中/)
    assert.equal(calls, 1)
    assert.equal((await research('paper', 'Starlight', signal, { fetcher })).ok, true)
    assert.equal(calls, 2)
  }
})

test('owner can locate older failures by member and room even after 40 successful runs', async t => {
  const f = fixture('agy', 'gemini-helium-high', 2)
  t.after(f.cleanup)
  const [a, b] = f.people
  const add = (room, member, status = 'ok') =>
    f.s.run(
      "INSERT INTO agent_runs(room,actor,provider,model,adapter,event,started,status) VALUES(?,?,?,?,?,'test',?,?)",
      room.id,
      member.id,
      member.provider,
      member.model,
      'agy',
      Date.now(),
      status,
    ).lastInsertRowid
  const old = add(f.r, a)
  f.s.run(
    "INSERT INTO agent_calls(run,tool,args,result,status,started) VALUES(?,'web_search','{}','{}','error',?)",
    old,
    Date.now(),
  )
  const stopped = add(f.r, b, 'stopped')
  const other = f.s.createRoom({ name: '其他组', members: [a.id] })
  add(other, a, 'error')
  for (let i = 0; i < 40; i++) add(f.r, b)
  const ids = opts => audit(f.s, f.r.id, 35, opts).map(x => x.id)
  assert.ok(!ids({}).includes(old))
  assert.deepEqual(ids({ issues: true }), [stopped, old])
  assert.deepEqual(ids({ actor: a.id, issues: true }), [old])
  assert.deepEqual(ids({ actor: b.id, issues: true }), [stopped])
})
