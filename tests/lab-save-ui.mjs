import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { savingFixture } from './lab-save-fixture.mjs'

const f = await savingFixture()
const { a, b, c, d, runner, view } = f
const browser = await chromium.launch({ channel: 'msedge', headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })
const errors = []
page.setDefaultTimeout(6000)
page.on('pageerror', err => errors.push(err.message))
page.on('response', res => {
  if (res.status() >= 400) errors.push(res.url() + ' ' + res.status())
})
await page.route('**/*', route =>
  new URL(route.request().url()).origin === f.url ? route.continue() : route.abort(),
)
const lab = page.locator('.gh-lab')
const box = page.locator('.layer.agentCenter')
const row = id => lab.locator('.gh-member-row').filter({ hasText: f.s.person(id).name })
const btn = (name, root = page) => root.getByRole('button', { name, exact: true })
const save = async () => {
  const wait = page.waitForResponse(
    res => res.url().endsWith('/api/agents/control') && res.request().method() === 'POST',
  )
  await btn('保存成员设置', box).click()
  const response = await wait
  assert.equal(response.ok(), true)
  return response.json()
}
const snap = async (name, actor, width = 1440) => {
  await page.setViewportSize({ width, height: width < 500 ? 820 : 900 })
  await row(actor).scrollIntoViewIfNeeded()
  await page.waitForTimeout(160)
  await row(actor).screenshot({ path: 'test-artifacts/lab-save-' + name + '.png' })
  const clipped = await lab.evaluate(el =>
    [el, ...el.querySelectorAll('.gh-member-row,.gh-member-detail,.gh-wait-reason,.gh-person-controls')]
      .filter(x => x.clientWidth && x.scrollWidth > x.clientWidth + 2)
      .map(x => x.className),
  )
  assert.deepEqual(clipped, [])
}
try {
  await f.queue()
  const before = await view()
  await page.goto(f.url, { waitUntil: 'networkidle' })
  // A cooldown can expire without a new message or SSE notification.
  const clock = runner.now
  runner.now = Date.now
  f.s.run('UPDATE lab_recovery SET due=? WHERE batch=? AND actor=?', Date.now() + 2200, f.batch, d)
  await page.getByTitle('研究室', { exact: true }).click()
  const reason = '全局并发已满（3/3）'
  await btn('立即重试 · 研究员丁').waitFor()
  await row(d).getByText(reason, { exact: false }).waitFor()
  runner.now = clock
  assert.equal(await btn('立即重试 · 研究员丁').count(), 0)
  await btn('暂停 · 研究员丁').waitFor()
  await snap('queue', d)
  await snap('queue-390', d, 390)
  await page.setViewportSize({ width: 1440, height: 900 })
  await btn('预算', lab.locator('.gh-tabs')).click()
  await lab.locator('.gh-grant-status').getByText(reason, { exact: false }).waitFor()
  await btn('进展', lab.locator('.gh-tabs')).click()
  await row(d).locator('.gh-member-detail').click()
  await btn('权限与额度', box).click()
  const limit = box.getByLabel('原生并发上限')
  const up = page.waitForResponse(res => res.url().endsWith('/api/agents/global'))
  await limit.selectOption('4')
  assert.equal((await up).ok(), true)
  f.tick()
  await f.waitFor(4)
  const leases = new Map(runner.active)
  const result = await save()
  assert.equal(result.changed, false)
  await page.getByText('成员设置未变，行动不受影响', { exact: true }).waitFor()
  for (const [actor, x] of leases) assert.equal(runner.active.get(actor), x)
  await box.getByLabel('发送一条消息', { exact: true }).uncheck()
  assert.equal((await save()).held, true)
  await leases.get(d).done
  await page.keyboard.press('Escape')
  await btn('恢复 · 研究员丁').waitFor()
  await snap('held', d)
  assert.equal((await view()).topic.state, 'running')
  await btn('恢复 · 研究员丁').click()
  await btn('确认接续').click()
  await row(d)
    .getByText(/等待下一轮调度/)
    .waitFor()
  f.tick()
  await f.waitFor(5)
  await row(d).locator('.gh-signal.running').waitFor()
  assert.ok(!f.contexts.get(d).x.tools.some(x => x.name === 'send_message'))
  for (const peer of [a, b, c]) assert.equal(runner.active.get(peer), leases.get(peer))
  assert.equal((await view()).budget.deadline, before.budget.deadline)
  assert.deepEqual(errors, [])
  console.log(
    'Queue 3/3, desktop + 390px, budget, live 3 → 4, no-op, single revocation, resume under new policy: OK',
  )
} catch (e) {
  await page.screenshot({ path: 'test-artifacts/lab-save-error.png' })
  console.error('Browser errors', errors)
  throw e
} finally {
  await browser.close()
  await f.close()
}
