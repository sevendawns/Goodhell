import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { start } from '../server/main.mjs'
import { savePolicy } from '../server/harness/policy.mjs'
import { samplePDF } from './lab-fixture.mjs'
const app = await start({
  port: 0,
  dir: 'test-artifacts/lab-ui-' + Date.now(),
  idleTimer: false,
  researchTimer: false,
  semantic: false,
  reactionDelay: 2,
})
const s = app.store
const participants = [
  ['gpt', 'GPT', 'bot1', 'codex', 'gpt-6.3-astra'],
  ['gem', 'Gemini', 'bot2', 'agy', 'gemini-4-neon-high'],
  ['deep', 'DeepSeek', 'bot4', 'deepseek', 'deepseek-flash'],
  ['claude', 'Claude', 'bot3', 'agy', 'claude-sonnet-5-5-low'],
]
for (const [id, name, avatar, provider, model] of participants) {
  s.savePerson({ id, name, avatar, provider, model, bio: '', prompt: '', topics: '', talk: 60 })
  savePolicy(s, id, { mode: 'native', cents: 20, dailyCents: 300, settleFlash: true })
}
let count = 0
app.models.quota = async () => ({
  windows: [
    { minutes: 10080, remaining: 60 },
    { minutes: 300, remaining: 92 },
  ],
})
app.models.reply = async () => {
  throw Error('unexpected regular conversation')
}
let searches = 0
app.runner.papers.lookup = async q => {
  assert.equal(q, 'paper query')
  searches++
  return [
    {
      title: 'Paper on gated memory',
      url: 'https://doi.org/10.1222/testlead',
      date: '2026',
      record: { authors: 'Example', source: 'Test', abstract: 'Crossref fixture only.' },
    },
  ]
}
app.chat.hub.driver = async c => {
  assert.notEqual(c.plan.c.actor, 'deep')
  count++
  c.bill()
  await c.invoke('lab_finding', {
    kind: '问题',
    title: '验证比较方法 ' + c.plan.c.actor,
    body: '保留最后一次修订后，否定词能否被正确保留？',
  })
  await c.invoke('send_message', { text: '我会检查记分规则。' + c.plan.c.actor })
}
const browser = await chromium.launch({ channel: 'msedge', headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 950 } })
page.setDefaultTimeout(5000)
const $ = x => page.locator(x)
const button = (name, root = page) => root.getByRole('button', { name, exact: true })
const click = (name, root = page) => button(name, root).click()
const title = name => page.getByTitle(name, { exact: true })
const box = $('.gh-lab')
const label = x => box.getByLabel(x, { exact: true })
const tab = x => click(x, $('.gh-tabs'))
const shots = async (name, wide) => {
  if (wide) await page.setViewportSize({ width: wide, height: wide < 500 ? 760 : 850 })
  await page.waitForTimeout(200)
  await box.screenshot({ path: 'test-artifacts/lab-' + name + '.png' })
  const overflow = await box.evaluate(e =>
    [
      e,
      ...e.querySelectorAll(
        '.gh-work,.gh-body,.gh-card,.gh-layout,.gh-fields,.gh-form,.gh-banner,.gh-head,.gh-bar,.gh-rate,.gh-stack',
      ),
    ]
      .filter(x => x.clientWidth && x.scrollWidth > x.clientWidth + 3)
      .map(x => [x.className, x.clientWidth, x.scrollWidth]),
  )
  console.log(name, overflow)
  assert.deepEqual(overflow, [])
}
const problems = []
page.on('pageerror', e => problems.push(e.message))
page.on('response', res => {
  if (res.status() >= 400) problems.push(res.url() + ' ' + res.status())
})
try {
  await page.goto(app.url, { waitUntil: 'networkidle' })
  await title('研究室').click()
  await click('创建研究室')
  await label('研究室名称').fill('记忆与认知')
  for (const p of await $('.gh-pick button').all())
    if ((await p.getAttribute('aria-pressed')) !== 'true') await p.click()
  assert.equal(await $('.gh-pick button[aria-pressed=true]').count(), 4)
  await shots('people')
  assert(
    await $('.gh-pick .avatar').evaluateAll(
      els => els.length === 4 && els.every(x => x.clientHeight === x.clientWidth),
    ),
  )
  await click('创建并设置课题')
  await $('.gh-pick button').first().waitFor()
  await label('课题名称').fill('对话压缩与记忆保真研究')
  await label('研究目标').fill('如何在约束长度下保留否定、更新和出处？比较不同方法，寻找反例。')
  await click('创建课题')
  await button('启动研究').waitFor()
  await label('参与课题讨论').fill('请检查包含否定词的反例。')
  await click('发送讨论')
  await label('参与课题讨论').evaluate(el => el.blur())
  await page.waitForFunction(() => document.querySelector('[aria-label="参与课题讨论"]')?.value === '')
  await box.getByText('请检查包含否定词的反例。', { exact: true }).first().waitFor()
  await shots('intro')
  await tab('文献库')
  await click('添加文献')
  await label('PDF 原件').setInputFiles({
    name: 'Reading.pdf',
    mimeType: 'application/pdf',
    buffer: samplePDF(),
  })
  await label('标题').fill('Reading corrections in context')
  await label('作者').fill('Synthetic')
  await click('保存文献')
  await button('保存原件').waitFor()
  await box
    .getByText(/Retention depends/)
    .first()
    .waitFor()
  await click('收藏')
  await button('已收藏').waitFor()
  await box.getByPlaceholder('批注第 1 页').fill('附录可能存在矛盾。')
  await click('添加批注')
  await box.getByText('附录可能存在矛盾。', { exact: true }).first().waitFor()
  await shots('reader')
  await click('查看原图')
  await $('.gh-body img').first().waitFor()
  await click('文献库', $('.gh-body'))
  await label('检索文献').fill('correction')
  await click('检索')
  await $('.gh-doc').first().waitFor()
  await shots('search')
  await tab('实验与成果')
  await click('新建实验')
  await label('实验名称').fill('短样本与离群点')
  await label('输入数据 · JSON').fill('[2,4,6,8,80]')
  await label('JavaScript 代码').fill('print([stats.mean(data),stats.median(data)])')
  await click('运行并共享')
  await $('.gh-plot').waitFor()
  await shots('experiment')
  await click('原样复算')
  await click('复算')
  await box
    .getByText(/输出一致/)
    .first()
    .waitFor()
  await tab('观点与证据')
  await click('发表观点')
  await label('观点标题').fill('异常值改变均值')
  await label('观点内容').fill('本例中均值高于中位数。')
  await label('关联依据').selectOption('trial|1')
  await click('添加')
  await click('保存观点')
  await box.getByText('异常值改变均值', { exact: true }).first().waitFor()
  await shots('finding')
  await tab('任务与组会')
  await click('新建任务')
  await label('任务或组会标题').fill('检查更新与否定')
  await click('提交任务')
  await box
    .getByText(/检查更新与否定/)
    .first()
    .waitFor()
  await shots('tasks')
  await click('启动研究')
  await label('时长（分钟）').fill('480')
  await shots('run')
  await box.getByLabel(/允许检索公开网页/).check()
  await label('本轮定期查找新发表的论文').check()
  await label('公开检索词').fill('paper query')
  await label('本地关注词 · 可选').fill('memory')
  assert.equal(searches, 0)
  assert.equal(count, 0)
  await click('核对并启动')
  await click('确认启动')
  await button('暂停').waitFor()
  app.runner.tick()
  await Promise.all([...app.runner.active.values()].map(x => x.done))
  await app.runner.papers.job?.done
  assert.equal(searches, 1)
  assert.equal(count, 3)
  assert.equal(s.one("SELECT count(*) n FROM lab_entries WHERE actor<>'me'").n, 3)
  await shots('overview')
  await tab('文献库')
  await click('查看候选文献 · 1')
  await button('收录候选 #1').waitFor()
  await shots('leads')
  await click('停止查新')
  await box.getByText(/本轮查新.*已取消/).waitFor()
  await click('收录候选 #1')
  await box
    .getByText(/#2 Paper on gated memory/)
    .first()
    .waitFor()
  await box.getByText('Crossref fixture only.').waitFor()
  await tab('预算')
  await shots('budget')
  await click('暂停')
  await click('继续研究')
  await click('确认继续')
  await click('暂停')
  await button('继续研究').waitFor()
  await tab('报告')
  await click('保存阶段报告')
  await button('保存这份快照').waitFor()
  await shots('report')
  const [download] = await Promise.all([page.waitForEvent('download'), click('保存这份快照')])
  const markdown = readFileSync(await download.path(), 'utf8')
  assert.match(markdown, /异常值改变均值/)
  assert.match(markdown, /Crossref 查新 1 次/)
  assert.equal(searches, 1)
  for (const [w, tabName] of [
    [920, '进展'],
    [720, '预算'],
    [390, '进展'],
    [390, '任务与组会'],
    [390, '观点与证据'],
    [390, '文献库'],
    [390, '实验与成果'],
    [390, '报告'],
    [390, '预算'],
  ]) {
    await tab(tabName)
    await shots('narrow-' + w + '-' + tabName, w)
  }
  await page.setViewportSize({ width: 1320, height: 810 })
  await click('进入讨论')
  await box.waitFor({ state: 'hidden' })
  await page.getByText('请检查包含否定词的反例。', { exact: true }).first().waitFor()
  assert.equal(count, 3)
  assert.deepEqual(problems, [])
  console.log('research UI passed')
} catch (e) {
  console.error(problems)
  await page.screenshot({ path: 'test-artifacts/lab-failure.png' })
  console.log(await box.innerText({ timeout: 500 }).catch(() => ''))
  throw e
} finally {
  await browser.close()
  app.close()
}
