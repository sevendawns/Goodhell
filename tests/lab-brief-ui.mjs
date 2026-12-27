// Synthetic public sources, owner API and actual Edge. No credentials or model calls.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chromium } from 'playwright-core'
import { publish } from '../server/lab/board.mjs'
import { exportData } from '../server/lab/report.mjs'
import { createTopic } from '../server/lab/core.mjs'
import { savingFixture } from './lab-save-fixture.mjs'

const f = await savingFixture()
const { s, a, b, t, runner, chat } = f
const browser = await chromium.launch({ channel: 'msedge', headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' })
const errors = []
page.on('pageerror', e => errors.push(e.message))
page.on('response', res => {
  if (res.status() >= 400) errors.push(res.url() + ' ' + res.status())
})
page.setDefaultTimeout(6000)
await page.route('**/*', r => (new URL(r.request().url()).origin === f.url ? r.continue() : r.abort()))
const lab = page.locator('.gh-lab')
const btn = (name, root = page) => root.getByRole('button', { name, exact: true })
const tab = name => btn(name, lab.locator('.gh-tabs')).click()
const shot = async (name, width = 1440) => {
  await page.setViewportSize({ width, height: width < 500 ? 860 : 960 })
  await page.waitForTimeout(180)
  await lab.screenshot({ path: 'test-artifacts/brief-' + name + '.png' })
  const overflow = await lab.evaluate(el =>
    [el, ...el.querySelectorAll('.gh-brief,.gh-brief *,.gh-raw-head,.gh-settings,.gh-work,.gh-card,.gh-doc')]
      .filter(e => e.clientWidth && e.scrollWidth > e.clientWidth + 3 && e.tagName !== 'SELECT')
      .map(e => [e.tagName, e.className, e.scrollWidth - e.clientWidth]),
  )
  assert.deepEqual(overflow, [])
}
try {
  runner.control(t.id, 'finish')
  s.run('UPDATE people SET name=? WHERE id=?', '林舟', a)
  const topic = createTopic(s, {
    lab: t.lab,
    title: '上下文压缩与纠错',
    goal: '如何让助手分清修改前后的两版安排？',
    members: f.members,
    blind: false,
  }).id
  await page.addInitScript(n => localStorage.setItem('lab:topic', String(n)), topic)
  await page.goto(f.url, { waitUntil: 'networkidle' })
  await page.getByTitle('研究室', { exact: true }).click()
  await btn('启动研究', lab).click()
  const writer = lab.getByLabel('通俗报告撰稿人')
  await writer.waitFor()
  assert.equal(await writer.inputValue(), '')
  await writer.selectOption(b)
  await writer.selectOption('')
  await writer.selectOption(a)
  await writer.scrollIntoViewIfNeeded()
  await shot('writer')
  await btn('核对并启动').click()
  await page.getByText(/本轮结束后由林舟撰写通俗报告/).waitFor()
  await btn('确认启动').click()
  await btn('暂停', lab).waitFor()
  const entry = publish(s, topic, b, {
    kind: '反例',
    title: '更正发生在开头',
    body: '会议时间从周二改成了周三，截取末尾会遗漏改期。',
  }).entry
  let calls = 0
  const wait = Promise.withResolvers()
  chat.hub.driver = async x => {
    x.bill()
    calls++
    if (calls === 1) return
    await wait.promise
    await x.invoke('submit_report', {
      summary: '给旧消息加上更新标记，能避免这组模拟对话把已经改期的会议又记回周二。',
      question:
        '一段对话太长时，助手要把它缩短。我们用会议改期的例子，检查缩短后还能不能记住最后定下的日期。',
      findings:
        '第一，如果只留最近几句，改成周三的通知就会丢掉。第二，把每次改动和原通知连起来，助手便可以沿着记录查到最新安排。',
      unverified: '这只是人为构造的例子。多人同时修改、说法含糊时是否仍然可靠，还没有在真实对话中测过。',
      next: '准备包含多次改期的对话，让不同成员独立核对最终日期，再比较两种记录方式各自用了多少篇幅。',
      sources: [entry],
    })
  }
  await tab('预算')
  await btn('结束并保存', lab).click()
  await page.getByText(/随后将请林舟/).waitFor()
  await btn('结束并保存').last().click()
  await tab('报告')
  await btn('停止撰稿').waitFor()
  runner.tick()
  await Promise.all([...runner.briefs.active.values()].map(x => x.done))
  await btn('补写本轮报告').waitFor()
  await shot('retry')
  await lab.getByLabel('补写报告的成员').selectOption(b)
  await btn('补写本轮报告').click()
  await btn('确认补写').click()
  await btn('停止撰稿').waitFor()
  runner.tick()
  await page.getByText(/正在根据公开资料撰写/).waitFor()
  await shot('writing')
  wait.resolve()
  await btn('保存通俗报告').waitFor()
  const brief = lab.locator('.gh-brief')
  assert.equal(await brief.locator('h4').count(), 4)
  assert.equal(await brief.locator('section').nth(1).locator('p').count(), 2)
  assert.match(await brief.innerText(), /研究员乙 撰写/)
  await shot('full')
  await shot('narrow', 390)
  await shot('mid', 790)
  await page.setViewportSize({ width: 1440, height: 960 })
  const [file] = await Promise.all([page.waitForEvent('download'), btn('保存通俗报告').click()])
  const content = readFileSync(await file.path(), 'utf8')
  for (const word of [
    '研究了什么',
    '有什么发现',
    '哪些还没验证',
    '下一步怎么做',
    '周三',
    '相关观点 #' + entry,
  ])
    assert.ok(content.includes(word))
  await brief.getByText(/查看原始报告/).click()
  await lab
    .locator('.gh-report')
    .getByText(/更正发生在开头/)
    .or(lab.locator('.gh-report'))
    .first()
    .waitFor()
  assert.match(await lab.locator('.gh-report').innerText(), /更正发生在开头/)
  await btn('返回快照列表').click()
  await brief.locator('.gh-chip').first().click()
  await lab.getByText('更正发生在开头', { exact: true }).first().waitFor()
  await tab('进展')
  await btn('阅读研究员乙的通俗报告').click()
  await btn('保存通俗报告').waitFor()
  const offline = await browser.newPage()
  offline.setDefaultTimeout(5000)
  offline.on('pageerror', e => errors.push(e.message))
  await offline.route('**/*', r => r.abort())
  const bundle = JSON.parse(exportData(s, topic, 'bundle').text)
  assert.equal(bundle.brief.author, '研究员乙')
  assert.deepEqual(bundle.brief.body.sources, [entry])
  assert.equal(bundle.brief.run, undefined)
  await offline.setContent(exportData(s, topic, 'html').text)
  await offline.getByText('通俗研究报告', { exact: true }).waitFor()
  await offline.getByRole('button', { name: '相关观点 #' + entry + ' ↗', exact: true }).click()
  await offline.waitForFunction(id => location.hash === '#entry/' + id, entry)
  await offline
    .getByText(/更正发生在开头/)
    .first()
    .waitFor()
  await offline.close()
  assert.equal(calls, 2)
  assert.deepEqual(errors, [])
  console.log('OK · 默认和切换、结题、失败补写、实时状态、两份报告、来源跳转、下载和三档窗口')
} catch (e) {
  await page.screenshot({ path: 'test-artifacts/brief-error.png' })
  console.warn(errors)
  throw e
} finally {
  await browser.close()
  await f.close()
}
