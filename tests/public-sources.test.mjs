import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './harness-fixture.mjs'
import { research } from '../server/research.mjs'
import { newProject, record, stateOfWork } from '../server/work.mjs'
import { sourceScope, sourceList, sourceVersion, versionList } from '../server/public-sources.mjs'
import { savePolicy } from '../server/harness/policy.mjs'
const url = 'https://example.org/long/article'
const body = '中文版🌍\n' + Array.from({ length: 530 }, (_, i) => 'Sample #' + i + ' 语言学').join('\n')
function setup(ctx) {
  const f = fixture('local9', '', 4)
  ctx.after(f.cleanup)
  const { s, r, people } = f
  const [a, b, c, d] = people.map(p => p.id)
  for (const actor of [a, b, c, d]) savePolicy(s, actor, { mode: 'native', steps: 32 })
  s.addMessage(r, 'me', '共同查阅公开材料 ' + url)
  const start = () =>
    newProject(s, r, {
      goal: '比较两个版本',
      lead: b,
      plan: [a, b, c].map(person => ({ person, focus: '' })),
    })
  const job = start()
  const scope = sourceScope(s, r, a, job.sharedProject)
  const calls = []
  let modified = body
  const engine = async (kind, input, signal, options) =>
    research(kind, input, signal, {
      ...options,
      fetcher: async (_, o) => {
        const payload = JSON.parse(o.body)
        const args = payload.params.arguments
        calls.push(args)
        await new Promise(res => setTimeout(res, 11))
        const raw = args.offset
          ? '[Showing characters 8501-9500 of 9500]\nAppendix final'
          : '[Showing characters 1-8,500 of 9,500. Continue with offset=8500]\n' + modified
        return new Response(
          JSON.stringify({
            result: {
              content: [{ type: 'text', text: 'Title: Reference\nURL: ' + args.urls[0] + '\nText: ' + raw }],
            },
          }),
        )
      },
    })
  const session = (who, opts = {}) => f.session(who, s.room(r.id), { engine, job, ...opts })
  return {
    ...f,
    session,
    open: f.session,
    job,
    scope,
    calls,
    engine,
    a,
    b,
    c,
    d,
    start,
    change: value => {
      modified = value
    },
  }
}
const invoke = async (c, tool, args) => {
  const result = await c.invoke(tool, args)
  assert.ok(result.ok, result.error)
  return result
}
test('one concurrent fetch, three independent read ranges, stable local paging, explicit remote continuation and refresh, all versions retained', async ctx => {
  const { s, r, session, scope, calls, a, b, c, change } = setup(ctx)
  const first = session(a),
    second = session(b),
    third = session(c)
  const read = (x, args = { url }) => invoke(x, 'read_source', args)
  const parts = await Promise.all([read(first), read(second), read(third)])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].maxCharacters, 20000)
  assert.ok(parts.every(x => x.page.snapshot === parts[0].page.snapshot))
  assert.equal(parts.filter(x => x.page.cached).length, 2)
  const root = parts[0].page.snapshot
  assert.equal(parts[0].page.total, body.length)
  assert.equal(parts[0].page.remoteTotal, 9500)
  assert.equal(parts[0].page.remoteNext, 8500)
  const list = sourceList(scope, { pending: true })
  assert.equal(list.items.length, 1)
  assert.equal(list.items[0].fetches, 1)
  assert.equal(list.items[0].people, 3)
  assert.deepEqual(list.items[0].entire, [])
  assert.equal(list.items[0].version.readers.length, 3)
  assert.equal(list.items[0].state, '服务端截断')
  let chunk = parts[0],
    text = chunk.output
  while (chunk.page.next) {
    chunk = await read(first, chunk.page.next)
    assert.ok(chunk.page.cached)
    text += chunk.output
  }
  assert.equal(text, body)
  assert.equal(calls.length, 1)
  const known = sourceVersion(scope, root)
  assert.ok(known.received)
  assert.equal(known.readers.filter(x => x.through === body.length).length, 1)
  assert.equal(known.readers.find(x => x.actor === b).through, parts[1].page.end)
  const fresh = await read(second, (await invoke(second, 'list_sources', { pending: true })).items[0].open)
  assert.equal(fresh.page.offset, parts[1].page.end)
  const appendix = await read(first, chunk.page.nextRemote)
  assert.equal(appendix.output, 'Appendix final')
  assert.equal(appendix.page.remoteStart, 8500)
  assert.equal(appendix.page.remoteNext, null)
  assert.equal(calls[1].offset, 8500)
  assert.ok((await read(third, chunk.page.nextRemote)).page.cached)
  assert.equal(calls.length, 2)
  assert.equal(sourceList(scope, { pending: true }).items.length, 0)
  assert.deepEqual(sourceList(scope).items[0].entire, [a])
  const resume = sourceList(sourceScope(s, r, b, scope.project)).items[0].open
  assert.equal(resume.snapshot, root)
  assert.equal(resume.offset, fresh.page.end)
  change('Different edition')
  const newer = await read(second, { url, refresh: true })
  assert.notEqual(newer.page.snapshot, root)
  assert.equal(newer.output, 'Different edition')
  assert.equal(versionList(scope, newer.page.card).items.length, 3)
  assert.equal((await read(second, { url, snapshot: root })).page.total, body.length)
  assert.equal(calls.length, 3)
  assert.equal(s.one('SELECT count(*) n FROM web_versions').n, 3)
  assert.equal(s.room(r.id).kind, 'group')
})
test('URL cache excludes a private session, another room, a changed roster and other projects. Permission is rechecked on every page', async ctx => {
  const { s, r, session, open, job, scope, calls, engine, a, b, start } = setup(ctx)
  const page = (await invoke(session(a), 'read_source', { url })).page
  const different = start()
  const other = session(b, { job: different })
  assert.equal((await other.invoke('read_source', page.next)).ok, false)
  assert.equal(
    (await other.invoke('read_source', { ...page.next, project: different.sharedProject })).ok,
    false,
  )
  const unrelated = s.createRoom({ name: 'Another', members: [a, b] })
  assert.throws(() => sourceScope(s, unrelated, b, job.sharedProject))
  const dm = s.createRoom({ members: [a], kind: 'direct' })
  s.run('UPDATE rooms SET web=1 WHERE id=?', dm.id)
  s.addMessage(dm, 'me', '读一下 ' + url)
  const direct = open(a, s.room(dm.id), { engine })
  assert.equal((await direct.invoke('list_sources', {})).ok, false)
  assert.equal((await direct.invoke('read_source', page.next)).ok, false)
  assert.equal(calls.length, 1)
  const close = session(b)
  savePolicy(s, b, { mode: 'native', disabled: ['read_source'] })
  assert.equal((await close.invoke('read_source', page.next)).ok, false)
  assert.equal((await close.invoke('list_sources', {})).ok, false)
  assert.equal(calls.length, 1)
  s.changeRoom(s.room(r.id), { members: r.members.filter(x => x !== a) })
  assert.throws(() => sourceList(scope))
  assert.throws(() => sourceVersion(scope, page.snapshot))
})
test('snapshot errors create a scoped lead, never a fake full text, raw private or forbidden queries cannot become leads', async ctx => {
  const { session, scope, a, b, engine } = setup(ctx)
  const limited = session(a, {
    engine: (k, q, signal, params) =>
      research(k, q, signal, { ...params, fetcher: async () => new Response('', { status: 429 }) }),
  })
  const failed = await limited.invoke('read_source', { url })
  assert.equal(failed.network.scope, 'provider')
  const lead = sourceList(scope, { pending: true }).items[0]
  assert.equal(lead.fetches, 0)
  assert.equal(lead.failures, 1)
  assert.equal(lead.version, null)
  assert.ok(lead.failure.retry > lead.failure.created)
  const unverified = 'https://example.org/unverified'
  assert.equal((await limited.invoke('read_source', { url: unverified })).ok, false)
  const another = session(b, { engine })
  const issue = await invoke(another, 'read_source', lead.open)
  assert.equal(issue.page.total, body.length)
  assert.equal(sourceList(scope).items.length, 1)
})
test('workbench creates an authorized board with distinct IDs and stable script versions. A peer may volunteer and recompute a shared trial', async ctx => {
  const { session, open, s, r, a, b, d, job } = setup(ctx)
  const project = job.sharedProject
  const owner = session(a),
    peer = session(b),
    observer = open(d, r)
  assert.equal(stateOfWork(s, r.id, job.id).projects[0].sharedProject, project)
  const v1 = await invoke(owner, 'share_artifact', { project, name: 'score.js', body: 'print(1)' })
  const v2 = await invoke(owner, 'share_artifact', {
    project,
    name: 'score.js',
    version: 1,
    body: 'print(2)',
  })
  assert.equal(v2.version, 2)
  assert.equal((await invoke(peer, 'read_file', { file: v1.id, version: 1 })).text, 'print(1)')
  assert.equal((await invoke(observer, 'read_file', { file: v1.id })).text, 'print(2)')
  assert.equal((await observer.invoke('share_artifact', { name: 'mine', body: 'no', project })).ok, false)
  const task = await invoke(owner, 'create_task', { project, title: 'Check range' })
  await invoke(observer, 'claim_task', { task: task.task })
  assert.ok((await invoke(observer, 'share_artifact', { name: 'mine', body: 'accepted', project })).shared)
  const msg = s.addMessage(r, a, '实验结果')
  const entry = record(
    s,
    { room: r.id, actor: a, project: job, seq: msg.seq },
    { kind: 'experiment', input: 'console.log(42)', body: '42' },
  )
  const fragment = await invoke(peer, 'read_shared_experiment', { entry })
  assert.equal(JSON.parse(fragment.fragment).code, 'console.log(42)')
  const result = await invoke(peer, 'run_experiment', { replay: entry })
  assert.ok(result.matches)
  const fake = record(
    s,
    { room: r.id, actor: a, project: job, shared: false },
    { kind: 'experiment', input: 'console.log(21)', body: '21' },
  )
  assert.equal((await peer.invoke('run_experiment', { replay: fake })).ok, false)
  await invoke(peer, 'read_source', { url })
  assert.equal((await invoke(peer, 'read_file', { file: v1.id })).text, 'print(2)')
  assert.equal((await peer.invoke('list_files', {})).ok, false)
})
