import test from 'node:test'
import assert from 'node:assert/strict'
import { setup } from './lab-fixture.mjs'
import { Chat } from '../server/chat.mjs'
import { Research } from '../server/lab/runner.mjs'
import { adopt, leads } from '../server/lab/watch.mjs'
import { requireTopic, createTopic } from '../server/lab/core.mjs'
import { budget } from '../server/lab/limits.mjs'
import { recentPapers } from '../server/research.mjs'
import { exportData } from '../server/lab/report.mjs'
import { reading } from '../server/lab/library.mjs'

const paper = (n = 1) => ({
  title: 'Context compression ' + n,
  date: '2026-10-01',
  url: 'https://doi.org/10.5678/T' + n,
  record: { authors: 'Synthetic', abstract: 'Subject to verification.', source: 'Test' },
})
const watch = { query: 'context compression', minutes: 90, days: 14, checks: 2 }
function scenario(ctx, lookup, { blind = false } = {}) {
  const f = setup(ctx, { count: 1, blind })
  const {
    s,
    t,
    a,
    people: [p],
  } = f
  const denied = () => assert.fail('model network unavailable')
  const chat = new Chat(s, { endpoint: denied, reply: denied }, () => {}, {
    semantic: false,
    coordination: false,
    engine: denied,
  })
  let now = Date.now()
  const runner = new Research(s, chat, { now: () => now, lookup })
  runner.ready()
  const start = over =>
    runner.start({
      topic: t.id,
      minutes: 480,
      calls: 10,
      fen: 0,
      parallel: 1,
      web: true,
      experiments: false,
      explore: 0,
      watch,
      members: [{ actor: a, model: p.model, provider: p.provider, fen: 0, calls: 10 }],
      ...over,
    })
  const tick = async (dt = 0) => {
    now += dt
    runner.tick()
    await Promise.all([...runner.active.values()].map(x => x.done))
    await runner.papers.job?.done
  }
  chat.hub.driver = async x => {
    x.bill()
    await x.invoke('lab_next', { intent: '等反馈' })
  }
  const view = () => budget(s, requireTopic(s, t.id))
  return { ...f, runner, chat, start, view, tick }
}

test('Crossref date bounds and transport receive only the explicit public keywords', async () => {
  const urls = []
  const fetcher = async (url, options) => {
    urls.push(new URL(url))
    assert.equal(options.redirect, 'error')
    assert.equal(options.credentials, 'omit')
    assert.equal(options.method, 'GET')
    return Response.json({
      message: {
        items: [
          {
            title: ['Test'],
            DOI: '10.6432/example',
            published: { 'date-parts': [[2026, 6, 5]] },
            abstract: 'Example summary',
          },
        ],
      },
    })
  }
  const now = Date.UTC(2026, 5, 5)
  const rows = await recentPapers('context compression', now, 14, AbortSignal.timeout(600), fetcher)
  assert.equal(urls[0].hostname, 'api.crossref.org')
  assert.equal(urls[0].searchParams.get('filter'), 'from-pub-date:2026-05-23,until-pub-date:2026-06-05')
  assert.equal(urls[0].searchParams.get('query.title'), 'context compression')
  assert.equal(rows[0].record.abstract, 'Example summary')
  await assert.rejects(recentPapers('password:private', now, 14, AbortSignal.timeout(600), fetcher))
  assert.equal(urls.length, 1)
})
test('only exact opted-in watch searches, no duplicate lead, no extra read credit or contact across topics', async ctx => {
  const lookups = []
  const { s, t, lab, a, start, tick, view, chat } = scenario(ctx, async (...args) => {
    lookups.push(args)
    return [paper(), paper(), { ...paper(2), url: 'https://example.org/not-a-doi' }]
  })
  assert.throws(() => start({ web: false }), /允许联网/)
  assert.throws(() => start({ watch: { ...watch, minutes: 59 } }))
  assert.throws(() => start({ watch: { ...watch, checks: 13 } }))
  assert.throws(() => start({ watch: { ...watch, query: 'http://localhost/' } }))
  start()
  await tick()
  const first = leads(s, t)
  assert.equal(first.items.length, 1)
  const lead = first.items[0].id
  assert.equal(first.items[0].abstract, undefined)
  assert.equal(view().watch.used, 1)
  assert.equal(view().totals.used, 1)
  assert.equal(lookups[0][0], watch.query)
  const other = createTopic(s, { lab: lab.id, title: '另一支', goal: '不同查询', members: [a] })
  assert.throws(() => adopt(s, other.id, a, lead), /没有此课题/)
  assert.equal(s.one('SELECT count(*) n FROM lab_sources').n, 0)
  let adopted, list
  chat.hub.driver = async x => {
    x.bill()
    list = await x.invoke('lab_library', { action: 'leads' })
    adopted = await x.invoke('lab_library', { action: 'adopt', lead })
  }
  await tick(12000)
  assert.equal(list.items.length, 1)
  assert(adopted.ok)
  assert.equal(reading(s, adopted.doc, a).status, '仅题录')
  assert.equal(leads(s, t).items.length, 0)
  await tick(90 * 60000)
  await tick(90 * 60000)
  assert.equal(lookups.length, 2)
  assert.equal(view().watch.used, 2)
  assert.equal(view().watch.history[0].found, 0)
  assert.equal(s.one("SELECT count(*) n FROM lab_events WHERE kind='leads'").n, 1)
  const reporting = JSON.parse(exportData(s, t.id, 'bundle').text)
  assert.equal(reporting.tracking.length, 2)
  assert.equal(reporting.documents.length, 1)
})
test('cancelling a check or pausing during the response discards stale results without a free retry', async ctx => {
  let resolve
  let sent = 0
  const { s, t, a, runner, start, tick, view } = scenario(
    ctx,
    () =>
      new Promise(r => {
        sent++
        resolve = r
      }),
  )
  start()
  runner.tick()
  const job = runner.papers.job
  assert(job)
  runner.control(t.id, 'pause')
  resolve([paper(9)])
  await job.done
  await Promise.all([...runner.active.values()].map(x => x.done))
  assert.equal(leads(s, t).items.length, 0)
  assert.equal(view().watch.used, 1)
  assert(view().watch.history[0].reason)
  runner.control(t.id, 'resume')
  await tick(1)
  runner.papers.cancel(t.id)
  await tick(2 * 3600000)
  assert.equal(sent, 1)
  assert.equal(view().watch.cancelled, 1)
  assert.equal(view().members[0].actor, a)
})
test('no checks while blind or without explicit opt-in. Free-form chat preferences do not override an enabled watch', async ctx => {
  let attempts = 0
  const lookup = async () => {
    attempts++
    return [paper()]
  }
  const plain = scenario(ctx, lookup)
  plain.start({ watch: undefined })
  await plain.tick()
  assert.equal(plain.view().watch, undefined)
  const sealed = scenario(ctx, lookup, { blind: true })
  sealed.start()
  await sealed.tick()
  assert.equal(attempts, 0)
  const explicit = scenario(ctx, lookup)
  explicit.s.addMessage(explicit.s.room(explicit.t.room), 'me', '只用本地，请不要联网')
  explicit.start()
  await explicit.tick()
  assert.equal(attempts, 1)
})

test('broad keyword hits stay available but cannot wake a paid researcher, only specified local focus matches notify', async ctx => {
  let i = 0
  const args = []
  const { s, t, start, tick, view } = scenario(ctx, async (...values) => {
    args.push(values)
    const x = paper(++i)
    x.title = i === 1 ? 'Context compression for point clouds' : 'Optimizing prompts'
    if (i === 2) x.record.abstract = 'Prior context across large language models.'
    return [x]
  })
  start({ watch: { ...watch, focus: 'LLM，language model' } })
  await tick()
  await tick(20000)
  assert.equal(view().totals.used, 1)
  assert.equal(leads(s, t).items[0].relevant, 0)
  await tick(watch.minutes * 60000)
  assert.equal(view().watch.history[0].matched, 1)
  assert.equal(leads(s, t).items[0].relevant, 1)
  await tick(21000)
  assert.equal(view().totals.used, 2)
  assert(!JSON.stringify(args).includes('language model'))
})
