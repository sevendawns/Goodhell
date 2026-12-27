// Local-only fixture. Three occupants, one named resumption, no provider traffic.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { start } from '../server/main.mjs'
import { policy, savePolicy } from '../server/harness/policy.mjs'
import { createLab, createTopic } from '../server/lab/core.mjs'

export async function savingFixture({ parallel = 4 } = {}) {
  // Benchmarks can create hundreds of MB of synthetic rows. Only clean up
  // this invocation's unique scratch directory, never a supplied path.
  const parent = realpathSync(tmpdir())
  const dir = mkdtempSync(join(parent, 'goodhell-lab-test-'))
  const dispose = () => {
    const path = realpathSync(dir)
    assert.ok(
      path === dir && dirname(path) === parent && /^goodhell-lab-test-[a-zA-Z0-9]{6}$/.test(basename(path)),
    )
    rmSync(path, { recursive: true, maxRetries: 5 })
  }
  let fixture
  try {
    fixture = await openFixture(parallel, dir)
  } catch (e) {
    dispose()
    throw e
  }
  let closed = false
  return {
    ...fixture,
    close: async () => {
      if (closed) return
      closed = true
      await fixture.close()
      dispose()
    },
  }
}
async function openFixture(parallel, dir) {
  const app = await start({
    dir,
    port: 0,
    researchTimer: false,
    idleTimer: false,
    semantic: false,
  })
  const { store: s, runner, chat, models } = app
  let now = Date.now()
  runner.now = () => now
  const people = ['甲', '乙', '丙', '丁'].map((name, i) => {
    const id = 'tester' + i
    const p = s.savePerson({
      id,
      name: '研究员' + name,
      avatar: 'bot' + (i + 1),
      provider: i === 3 ? 'deepseek' : 'codex',
      model: i === 3 ? 'deepseek-flash' : 'gpt-6.3-astra',
      prompt: '合成身份',
      topics: '',
      bio: '',
      talk: 60,
    })
    savePolicy(s, id, {
      mode: 'native',
      cents: 20,
      dailyCents: 300,
      disabled: ['change_avatar', 'update_profile'],
    })
    return p
  })
  const members = people.map(x => x.id),
    [a, b, c, d] = members
  const normal = s.createRoom({ name: '普通会话', members })
  const lab = createLab(s, { name: '并行验证', members })
  const t = createTopic(s, {
    lab: lab.id,
    title: '接续验证',
    goal: '核对同一批次的执行与重试是否独立。',
    members,
    blind: false,
  })
  const topic = t.id
  const { batch } = runner.start({
    topic,
    minutes: 30,
    parallel,
    explore: 0,
    patience: 16,
    calls: 60,
    fen: 400,
    web: false,
    experiments: false,
    members: people.map(({ id, provider, model }) => ({
      actor: id,
      provider,
      model,
      calls: id === d ? 0 : 20,
      fen: id === d ? 400 : 0,
    })),
  })
  const contexts = new Map(),
    history = []
  models.endpoint = models.reply = async () => assert.fail('unexpected external request')
  models.quota = async () => ({ windows: [{ remaining: 90, minutes: 300 }], updated: Date.now() })
  chat.hub.driver = async x => {
    const actor = x.plan.c.actor
    x.bill(actor === d ? 5000 : 0)
    if (actor === d) {
      x.onResponse()
      x.usage({ input_tokens: 1, output_tokens: 2, total_tokens: 3, prompt_cache_hit_tokens: 0 })
    }
    const release = Promise.withResolvers()
    contexts.set(actor, { x, release })
    history.push(actor)
    await Promise.race([once(x.signal, 'abort'), release.promise])
    if (!x.signal.aborted) await x.invoke('lab_next', { intent: '休息' })
  }
  const api = async (path, body) => {
    const res = await fetch(app.url + '/api/' + path, {
      headers: { 'x-weizuo': '1', 'content-type': 'application/json' },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    })
    assert.ok(res.ok, path + ' ' + res.status + (res.ok ? '' : await res.text()))
    return res.json()
  }
  const waitFor = async n => {
    for (let i = 0; i < 400 && history.length < n; i++) await delay(10)
    assert.equal(history.length, n, JSON.stringify(s.all('SELECT actor,reason FROM lab_limits')))
  }
  const member = (actor, action) => api('lab/member', { topic, batch, actor, action })
  const view = () => api('lab/topic?topic=' + topic)
  const tick = (ms = 2100) => {
    now += ms
    runner.tick()
  }
  const release = async actor => {
    const { done } = runner.active.get(actor)
    contexts.get(actor).release.resolve()
    await done
  }
  const close = async () => {
    const leases = [...runner.active.values()]
    runner.close()
    await Promise.all(leases.map(x => x.done))
    app.close()
  }
  const queue = async () => {
    await member(d, 'pause')
    tick()
    await waitFor(Math.min(3, parallel))
    await member(d, 'retry')
    tick()
  }
  return {
    ...app,
    s,
    a,
    b,
    c,
    d,
    normal,
    t,
    topic,
    batch,
    members,
    api,
    view,
    member,
    history,
    contexts,
    queue,
    tick,
    waitFor,
    release,
    close,
    control: (actor, patch) => api('agents/control', { actor, policy: patch, withStatus: true }),
    saved: actor => policy(s, actor),
  }
}
