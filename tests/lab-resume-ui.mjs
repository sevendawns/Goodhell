// Independent four-member replay of the 0.10.0 interruption shapes. No
// production database, credentials, paid APIs, web lookups or client drivers.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { start } from '../server/main.mjs'
import { savePolicy } from '../server/harness/policy.mjs'
import { budget } from '../server/lab/limits.mjs'
import { createLab, createTopic, requireTopic } from '../server/lab/core.mjs'
import { publish } from '../server/lab/board.mjs'
import { configure } from '../server/autonomy.mjs'

const app = await start({
  port: 0,
  dir: 'test-artifacts/lab-resume-' + Date.now(),
  researchTimer: false,
  idleTimer: false,
  semantic: false,
})
const { store: s, runner, chat, models } = app
const edit = process.argv.includes('--edit')
let now = Date.now() - 1446420
runner.now = () => now
const cast = [
  ['ds', '实验员甲', 'deepseek', 'deepseek-flash', 8, '已达本次行动的模型请求次数上限。'],
  [
    'he',
    '实验员乙',
    'agy',
    'gemini-helium-high',
    1,
    '无法确认 Antigravity 订阅用量，请检查官方 CLI 登录和网络。',
  ],
  ['ne', '实验员丙', 'agy', 'gemini-4-neon-high', 5, '达到时间上限。'],
  ['gpt', '实验员丁', 'codex', 'gpt-6.3-astra', 17, ''],
]
const people = cast.map(([id, name, provider, model], i) => {
  const p = s.savePerson({
    id,
    name,
    provider,
    model,
    bio: '',
    prompt: '仅合成样本',
    topics: '',
    talk: 65,
    avatar: 'bot' + (i + 1),
  })
  savePolicy(s, id, { mode: 'native', cents: 20, dailyCents: 300, settleFlash: true })
  return p
})
const members = people.map(x => x.id)
const normal = s.createRoom({ name: '普通会话', members })
const lab = createLab(s, { name: '记忆与推理', members })
const t = createTopic(s, {
  title: '对话压缩与记忆保真',
  goal: '检查不同上下文策略能否保留更正。',
  members,
  lab: lab.id,
  blind: false,
})
const { batch } = runner.start({
  topic: t.id,
  minutes: 90,
  parallel: 4,
  explore: 15,
  patience: 16,
  calls: 100,
  fen: 400,
  web: false,
  experiments: true,
  seconds: 300,
  stepLimit: 24,
  members: people.map(({ id, provider, model }) => ({
    actor: id,
    model,
    provider,
    calls: id === 'ds' ? 50 : 25,
    fen: id === 'ds' ? 400 : 0,
  })),
})
for (const [actor, , provider, model, total, reason] of cast) {
  s.run('UPDATE lab_limits SET reason=?,seen=1 WHERE actor=? AND batch=?', reason, actor, batch)
  const turn = s.run(
    "INSERT INTO lab_turns(batch,actor,seen,focus,explore,started,ended,outcome) VALUES(?,?,1,'历史记录',0,?,?,?)",
    batch,
    actor,
    now,
    now + 15000,
    reason || '已完成',
  ).lastInsertRowid
  for (let i = 0; i < total; i++) {
    const usage = s.run(
      "INSERT INTO usage_log(actor,provider,model,mode,started,reserved) VALUES(?,?,?,'native',?,0)",
      actor,
      provider,
      model,
      now + i,
    ).lastInsertRowid
    const nano = actor === 'ds' ? 2370890 : 0
    s.run(
      'INSERT INTO lab_charges VALUES(?,?,?,?,?,?,?,?)',
      usage,
      batch,
      turn,
      actor,
      +(actor === 'gpt' && i === 0),
      nano,
      nano,
      now + i,
    )
  }
}
publish(s, t.id, 'ds', { kind: '想法', title: '复算更正链', body: '先前想法，接续后不应重复发布。' })
now += 1446420
runner.control(t.id, 'pause')
const get = () => budget(s, requireTopic(s, t.id))
const begin = get()
assert.equal(begin.totals.used, 31)
assert.equal(begin.totals.counted, 23)
assert.equal(begin.totals.apiRequests, 8)
assert.equal(begin.totals.charges, 18967120)
assert.equal(begin.remaining, 3953580)
const calls = [],
  quotas = []
const tools = []
models.endpoint = models.reply = async () => assert.fail('unexpected network or chat')
models.quota = async (p, force, model) => {
  quotas.push({ p, force, model })
  return { windows: [{ remaining: 77, minutes: 300 }], updated: Date.now() }
}
chat.hub.driver = async x => {
  const who = x.plan.c.actor
  calls.push(who)
  tools.push({ actor: who, names: x.tools.map(t => t.name), limit: x.maxRequests })
  x.bill(who === 'ds' ? 5000 : 0)
  if (who === 'ds') {
    x.onResponse()
    x.usage({ input_tokens: 1, output_tokens: 2, total_tokens: 3, prompt_cache_hit_tokens: 0 })
  }
  await x.invoke('lab_finding', { kind: '问题', title: '追加问题 ' + who, body: '如何避免错误转述？' })
  await x.invoke('lab_next', { intent: '休息' })
}
const issues = []
const browser = await chromium.launch({ channel: 'msedge', headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 948 }, locale: 'zh-CN' })
page.setDefaultTimeout(5500)
page.on('pageerror', e => issues.push(e.message))
page.on('response', r => {
  if (r.status() >= 400) issues.push([r.url(), r.status()])
})
await page.route('**/*', r => (new URL(r.request().url()).origin === app.url ? r.continue() : r.abort()))
const box = page.locator('.gh-lab')
const button = (name, root = page) => root.getByRole('button', { name, exact: true })
const click = (name, root) => button(name, root).click()
const tab = name => click(name, box.locator('.gh-tabs'))
async function snap(name, width = 1440) {
  await page.setViewportSize({ width, height: width < 500 ? 820 : 936 })
  await page.waitForTimeout(220)
  await box.screenshot({ path: 'test-artifacts/resume-' + name + '.png' })
  const bad = await box.evaluate(e =>
    [
      e,
      ...e.querySelectorAll(
        '.gh-body,.gh-card,.gh-member-row,.gh-person-controls,.gh-stack,.gh-actions,.gh-banner,.gh-rate,.gh-bar,.gh-settings,.gh-fields,.gh-edit-summary,.gh-save',
      ),
    ]
      .filter(x => x.clientWidth && x.scrollWidth > x.clientWidth + 4)
      .map(x => [x.className, x.clientWidth, x.scrollWidth]),
  )
  assert.deepEqual(bad, [], name + JSON.stringify(bad))
}
try {
  await page.goto(app.url, { waitUntil: 'networkidle' })
  await page.getByTitle('研究室', { exact: true }).click()
  await button('安排接续 · 实验员甲').waitFor()
  assert.match(await box.innerText(), /余 65 分 54 秒/)
  assert.match(await box.innerText(), /API 可用 .*已请求 8 次/)
  await snap('paused')
  await snap('paused-390', 390)
  await page.setViewportSize({ width: 1440, height: 948 })
  await click('安排接续 · 实验员甲')
  await box.getByText('已安排，随课题继续', { exact: true }).waitFor()
  await click('暂停 · 实验员丁')
  await button('安排接续 · 实验员丁').waitFor()
  assert.equal(calls.length, 0)
  assert.equal(quotas.length, 0)
  assert.deepEqual(get().totals, begin.totals)
  await tab('预算')
  await box.getByText(/课题上限 4 人 · 全局最多 3 人/).waitFor()
  await snap('budget')
  await snap('budget-390', 390)
  if (edit) {
    const field = name => box.getByLabel(name, { exact: true })
    const fill = async (label, value) => field(label).fill(String(value))
    await click('修改本轮预算', box)
    await button('保存本轮设置').waitFor()
    assert.equal(await field('时长（分钟）').inputValue(), '90')
    assert.equal(await field('总预算（元）').inputValue(), '4')
    assert.equal(await field('实验员甲次数').count(), 0)
    assert.equal(await field('实验员甲预算（元）').inputValue(), '4')
    assert.equal(await field('订阅回合').inputValue(), '100')
    assert(!(await field('主线和自由探索共用余额').isChecked()))
    assert(!(await box.innerText()).includes('OpenCode 请求'))
    await snap('edit-390', 390)
    await fill('时长（分钟）', 120)
    await fill('订阅回合', 150)
    await fill('总预算（元）', 6.5)
    await box.getByText('余 95 分 54 秒', { exact: true }).waitFor()
    await box.getByText('余 127 次', { exact: true }).waitFor()
    await field('主线和自由探索共用余额').check()
    await field('实验员甲共用本轮总额').check()
    await fill('实验员乙次数', 35)
    await fill('订阅保留线（%）', 8)
    await fill('组会间隔（分钟）', 30)
    await box.getByLabel(/允许成员在隔离/).uncheck()
    await box.locator('summary').filter({ hasText: '分段与无进展' }).click()
    assert.equal(await field('工具步数').inputValue(), '24')
    assert.equal(await field('最长秒数').inputValue(), '300')
    await click('使用长任务默认值（64 步、900 秒）', box)
    assert.equal(await field('工具步数').inputValue(), '64')
    assert.equal(await field('最长秒数').inputValue(), '900')
    await snap('edit-more-390', 390)
    await box.locator('.gh-body').evaluate(e => (e.scrollTop = 0))
    await snap('edit-preview')
    await click('保存本轮设置')
    await button('确认保存').waitFor()
    await snap('edit-confirm')
    await click('确认保存')
    await box.getByText('本轮设置变更', { exact: true }).waitFor()
    await box.getByText(/共用余额 127 次/).waitFor()
    const revised = get()
    assert.equal(revised.remaining, 5753580)
    assert.deepEqual(revised.totals, begin.totals)
    assert.equal(revised.nano, 6500000000)
    assert.equal(revised.id, batch)
    assert.equal(revised.experiments, 0)
    assert.equal(revised.stepLimit, 64)
    assert.equal(revised.seconds, 900)
    assert(revised.flexible)
    assert.equal(revised.members.find(x => x.actor === 'ds').calls, 0)
    assert.equal(revised.members.find(x => x.actor === 'ds').nano, 6500000000)
    assert.equal(revised.members.find(x => x.actor === 'he').calls, 35)
    assert.equal(revised.members.find(x => x.actor === 'he').quota.floor, 8)
    assert(revised.members.find(x => x.actor === 'gpt').held)
    assert.equal(calls.length + quotas.length, 0)
    assert.equal(requireTopic(s, t.id).state, 'paused')
    await snap('revised')
    await click('调整设置')
    assert(await field('实验员甲共用本轮总额').isChecked())
    assert.equal(await field('总预算（元）').inputValue(), '6.5')
    await fill('订阅回合', 300)
    await click('取消', box)
    assert.equal(get().calls, 150)
  }
  await page.setViewportSize({ width: 1440, height: 948 })
  await click('继续研究')
  await click('确认继续')
  await button('恢复 · 实验员丁').waitFor()
  assert.equal(get().deadline - now, edit ? 5753580 : 3953580)
  runner.tick()
  await Promise.all([...runner.active.values()].map(x => x.done))
  assert.deepEqual(calls.slice().sort(), ['ds', 'he', 'ne'])
  assert.equal(quotas.length, 2)
  assert.deepEqual(
    quotas.filter(x => x.force).map(x => x.model),
    ['gemini-helium-high'],
  )
  assert.equal(get().totals.counted, 25)
  assert.equal(get().totals.apiRequests, 9)
  assert.equal(get().totals.used, 34)
  if (edit) {
    assert(tools.every(x => !x.names.includes('lab_trial')))
    assert.equal(tools.find(x => x.actor === 'ds').limit, Infinity)
    assert.equal(get().nextMeeting - now, 30 * 60000)
  }
  await click('恢复 · 实验员丁')
  await click('确认接续')
  await button('暂停 · 实验员丁').waitFor()
  now += 1200
  runner.tick()
  await Promise.all([...runner.active.values()].map(x => x.done))
  assert.equal(calls.filter(x => x === 'gpt').length, 1)
  assert.equal(calls.length, 4)
  assert.equal(get().totals.used, 35)
  await click('结束并保存', box)
  await button('结束并保存').last().click()
  await tab('进展')
  const pending = box.locator('.gh-reflections')
  await pending.waitFor()
  assert.equal(await pending.locator('button').count(), 4)
  configure(s, normal, { autonomy: 'all', daily: 200, quietFrom: 0, quietTo: 0, idleMinutes: 5 })
  models.reply = async (p, sys, user) =>
    JSON.stringify({
      action: 'listen',
      changes: [
        {
          op: 'reflect',
          target: JSON.parse(user).research.records[0].ref,
          value: '我想重新核对这轮的样本来源。',
        },
      ],
    })
  await chat.run(normal.id, 'he', true, 0, false, { idle: true, reviewAt: Date.now() + 720000 })
  await pending.getByText('1 项变化', { exact: true }).waitFor()
  await snap('finished')
  await pending.getByRole('button', { name: /实验员乙/ }).click()
  await page.getByText('我想重新核对这轮的样本来源。', { exact: true }).waitFor()
  await page.screenshot({ path: 'test-artifacts/resume-review.png' })
  assert.equal(get().totals.used, 35)
  assert.deepEqual(issues, [])
  console.log(
    'PASS 31 → 34 → 35',
    calls,
    'quota reads',
    quotas.length,
    'one batch, unchanged remaining time on resume, visible review',
  )
} catch (e) {
  console.error(issues, 'calls', calls, 'usage', get().totals.used)
  await page.screenshot({ path: 'test-artifacts/resume-issue.png' })
  throw e
} finally {
  await browser.close()
  app.close()
}
