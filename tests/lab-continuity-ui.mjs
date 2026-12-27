// Research messages and grant previews, real renderer, isolated local service.
// Seed only a session reference and its access metadata. Never launch a model.
import { chromium } from 'playwright-core'
import { savingFixture } from './lab-save-fixture.mjs'
import { configureSpace } from '../server/lab/files.mjs'
import assert from 'node:assert/strict'

const app = await savingFixture()
const { runner, t, a, s } = app
const browser = await chromium.launch({ channel: 'msedge', headless: true })
const page = await browser.newPage({ viewport: { width: 1340, height: 905 }, locale: 'zh-CN' })
page.setDefaultTimeout(6000)
const errors = []
page.on('pageerror', e => errors.push(e.message))
page.on('response', r => {
  if (r.status() >= 400) errors.push(r.status())
})
await page.route('**/*', r => (new URL(r.request().url()).origin === app.url ? r.continue() : r.abort()))
const btn = (name, root = page) => root.getByRole('button', { name, exact: true })
const lab = page.locator('.gh-lab')
try {
  runner.control(t.id, 'finish')
  configureSpace(s, { topic: t.id, enabled: false, sessionOnly: true, web: true, revision: 0 })
  const person = s.person(a)
  const { batch } = runner.start({
    topic: t.id,
    minutes: 15,
    calls: 8,
    fen: 0,
    parallel: 1,
    web: true,
    experiments: true,
    explore: 0,
    writer: '',
    members: [{ actor: a, model: person.model, provider: person.provider, calls: 8, fen: 0 }],
  })
  const now = Date.now()
  const run = s.run(
    "INSERT INTO agent_runs(room,actor,provider,model,adapter,event,started,ended,status) VALUES(?,?,?,?,'codex','research',?,?,'stopped')",
    t.room,
    a,
    person.provider,
    person.model,
    now,
    now,
  ).lastInsertRowid
  s.run(
    "INSERT INTO lab_turns(batch,actor,run,seen,focus,explore,started,ended) VALUES(?,?,?,0,'合成验证',0,?,?)",
    batch,
    a,
    run,
    now,
    now,
  )
  s.run(
    'INSERT INTO lab_native_sessions VALUES(?,?,?,?,?,?,?,?,?,?)',
    t.id,
    a,
    'test-scope',
    'codex',
    '0.0',
    person.model,
    'synthetic-handle',
    'synthetic-folder',
    run,
    now,
  )
  runner.halt(t.id, 'exhausted', '本轮时长已到。')
  const info = await app.view()
  assert.deepEqual(info.space.savedAccess, [{ actor: a, web: 1, experiments: 1 }])
  assert.doesNotMatch(JSON.stringify(info), /synthetic-handle|test-scope|synthetic-folder/)
  await page.goto(app.url + '/?room=' + t.room, { waitUntil: 'networkidle' })
  const field = page.getByPlaceholder(/课题未运行/)
  await field.fill('课题停止时的留言')
  await btn('发送').click()
  await page.getByText('课题停止时的留言', { exact: true }).first().waitFor()
  app.tick()
  assert.equal(s.one('SELECT state FROM lab_topics WHERE id=?', t.id).state, 'exhausted')
  assert.equal(s.one("SELECT count(*) n FROM lab_events WHERE topic=? AND kind='chat'", t.id).n, 1)
  assert.equal(app.history.length, 0)
  await page.getByTitle('打开研究课题').click()
  await btn('新一轮', lab).click()
  const allow = lab.getByLabel(/允许检索公开网页/)
  const local = lab.getByLabel(/允许成员在隔离的 QuickJS/)
  const note = lab.getByRole('status').filter({ hasText: '原会话' })
  await note.waitFor()
  assert(!(await allow.isChecked()))
  assert.match(await note.innerText(), /联网检索权限.*研究员甲/)
  await note.scrollIntoViewIfNeeded()
  await lab.screenshot({ path: 'test-artifacts/access-previous.png' })
  await allow.check()
  await note.waitFor({ state: 'detached' })
  await local.uncheck()
  assert.match(await note.innerText(), /本地实验权限/)
  await allow.uncheck()
  assert.match(await note.innerText(), /联网检索和本地实验/)
  await lab.getByLabel('参与 · ' + person.name, { exact: true }).uncheck()
  await note.waitFor({ state: 'detached' })
  await lab.getByLabel('参与 · ' + person.name, { exact: true }).check()
  await btn('核对并启动').click()
  await btn('确认启动').waitFor()
  assert.match(await page.locator('body').innerText(), /联网检索和本地实验.*研究员甲/)
  assert.equal(s.one('SELECT count(*) n FROM usage_log').n, 0)
  assert.equal(s.one('SELECT count(*) n FROM lab_native_sessions').n, 1)
  assert.deepEqual(errors, [])
  console.log('OK · 课题结束后仅留存消息，开新轮匹配实际会话权限，改变权限按成员提示，无模型请求')
} catch (e) {
  await page.screenshot({ path: 'test-artifacts/continuity-error.png' })
  throw e
} finally {
  await browser.close()
  await app.close()
}
