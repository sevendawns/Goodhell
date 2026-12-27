import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { start } from '../server/main.mjs'
import { savePolicy } from '../server/harness/policy.mjs'
import { localRequest, execute } from '../tools/research-lab.mjs'
import { notebook } from '../server/lab/board.mjs'
test('local owner control validates a specific preview, survives retry and restart, and never grants running authority to the model', async ctx => {
  const dir = mkdtempSync(join(tmpdir(), 'goodhell-control-'))
  const open = () => start({ port: 0, dir, semantic: false, researchTimer: false, idleTimer: false })
  let app = await open()
  ctx.after(() => {
    app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const request = (p, allowRun = false) =>
    execute(p, { allowRun, transport: localRequest.bind(null, Number(new URL(app.url).port)) })
  const s = app.store
  const p = s.savePerson({
    name: 'Pilot',
    avatar: '0',
    provider: 'codex',
    model: 'gpt-6.3-astra',
    topics: '',
    talk: 65,
    bio: '',
    prompt: 'private-prompt',
  })
  savePolicy(s, p.id, { mode: 'native' })
  const members = [p.id]
  const actors = await request({ op: 'actors' })
  assert.equal(actors.actors[0].mode, 'native')
  assert(!JSON.stringify(actors).includes('private-prompt'))
  const create = { op: 'create', key: 'unique-create', input: { name: 'Local study', members } }
  const noTicket = await fetch(app.url + '/api/lab/command', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(create),
  })
  assert.equal(noTicket.status, 403)
  const badOrigin = await fetch(app.url + '/api/lab/command', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-weizuo': '1', origin: 'https://not-local.invalid' },
    body: JSON.stringify(create),
  })
  assert.equal(badOrigin.status, 403)
  const { result: lab } = await request(create)
  const second = await request({ ...create, input: { members, name: 'Local study' } })
  assert.equal(second.replayed, true)
  assert.equal(second.result.id, lab.id)
  await assert.rejects(request({ ...create, input: { members, name: 'Changed' } }), /命令编号/)
  const { result: t } = await request({
    op: 'topic',
    key: 'unique-topic',
    input: { lab: lab.id, title: 'Budget 0', goal: 'Initial', members },
  })
  const topic = t.id
  const input = {
    topic,
    minutes: 8,
    web: false,
    experiments: false,
    parallel: 1,
    calls: 1,
    fen: 0,
    members: [{ actor: p.id, provider: p.provider, model: p.model, calls: 1, fen: 0 }],
  }
  const launch = { op: 'start', key: 'unique-launch', input }
  const preview = (op, input) => request({ op: 'preview', input: { op, input } })
  const first = await preview('start', input)
  assert.equal(first.details.limits.stepLimit, 64)
  assert.equal(first.details.limits.seconds, 900)
  assert(!('requests' in first.details.limits))
  assert.equal(s.one('SELECT count(*) n FROM lab_runs').n, 0)
  await assert.rejects(request(launch), /allow-run/)
  await assert.rejects(request(launch, true), /授权预览/)
  await assert.rejects(preview('start', { ...input, fen: 8 }), /人民币/)
  await request({ op: 'goal', key: 'revise-goal', input: { topic, goal: 'Check corrected claims' } })
  await assert.rejects(request({ ...launch, confirm: first.confirm }, true), /已变化/)
  launch.confirm = (await preview('start', input)).confirm
  await assert.rejects(request({ ...launch, input: { ...input, calls: 2 } }, true), /已变化/)
  const pair = await Promise.all([request(launch, true), request(launch, true)])
  assert.deepEqual(pair.map(r => r.replayed).sort(), [false, true])
  assert.equal(pair[0].result.batch, pair[1].result.batch)
  notebook(s, topic, p.id, { kind: '想法', text: 'private draft 999' })
  await request({ op: 'pause', key: 'pause-first', input: { topic } })
  const resume = {
    op: 'resume',
    key: 'resume-1',
    input: { topic },
    confirm: (await preview('resume', { topic })).confirm,
  }
  const paused = await request({ op: 'status', topic })
  const revision = {
    op: 'revise',
    key: 'adjust-once',
    input: {
      topic,
      batch: paused.budget.id,
      revision: paused.budget.revision,
      settings: { minutes: 30, calls: 11, flexible: true },
    },
  }
  await assert.rejects(request(revision), /allow-run/)
  await assert.rejects(request(revision, true), /授权预览/)
  revision.confirm = (await preview('revise', revision.input)).confirm
  const edited = await request(revision, true)
  assert.equal(edited.result.state, 'paused')
  assert.equal((await request(revision, true)).replayed, true)
  assert.equal((await request({ op: 'status', topic })).budget.calls, 11)
  await assert.rejects(request(resume, true), /已变化/)
  resume.confirm = (await preview('resume', { topic })).confirm
  await assert.rejects(request(resume), /allow-run/)
  await request(resume, true)
  app.close()
  app = await open()
  const status = await request({ op: 'status', topic })
  assert.equal(status.topic.state, 'interrupted')
  const afterRestart = {
    topic,
    batch: status.budget.id,
    revision: status.budget.revision,
    settings: { minutes: 40, experiments: true },
  }
  const updated = await request(
    {
      op: 'revise',
      key: 'interrupted-edit',
      input: afterRestart,
      confirm: (await preview('revise', afterRestart)).confirm,
    },
    true,
  )
  assert.equal(updated.result.state, 'interrupted')
  assert.equal((await request({ op: 'status', topic })).budget.minutes, 40)
  assert.equal((await request(revision, true)).replayed, true)
  assert.equal((await request(resume, true)).replayed, true)
  assert.equal((await request(launch, true)).replayed, true)
  assert.equal((await request({ op: 'list' })).topics[0].state, 'interrupted')
  assert.equal(app.store.one('SELECT count(*) n FROM lab_runs').n, 1)
  assert.equal(app.store.one('SELECT count(*) n FROM lab_charges').n, 0)
  const bundle = await request({ op: 'export', topic, format: 'bundle' })
  assert.equal(JSON.parse(bundle.text).topic.goal, 'Check corrected claims')
  assert(!bundle.text.includes('private draft 999'))
  assert(!JSON.stringify(status).includes('private draft 999'))
})
test('CLI restricts targets and write gate even if passed untrusted JSON', async () => {
  let calls = []
  const transport = async path => {
    calls.push(path)
    return { app: 'weizuo', name: 'Goodhell' }
  }
  await assert.rejects(execute({ op: 'status', topic: '1&other=2' }, { transport }))
  await assert.rejects(execute({ op: 'actors', url: 'https://invalid.invalid' }, { transport }))
  await assert.rejects(execute({ op: 'resume', allowRun: true }, { transport }), /allow-run/)
  assert.deepEqual(calls, ['/health', '/health'])
})
