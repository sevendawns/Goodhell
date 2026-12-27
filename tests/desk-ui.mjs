import { chromium } from 'playwright-core'
import { start } from '../server/main.mjs'
import { savePolicy } from '../server/harness/policy.mjs'
import { createLab, createTopic } from '../server/lab/core.mjs'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import assert from 'node:assert/strict'
const app = await start({
  port: 0,
  dir: 'test-artifacts/desk-ui-' + Date.now(),
  idleTimer: false,
  researchTimer: false,
  semantic: false,
})
const s = app.store,
  ids = ['alpha', 'beta']
for (const [index, id] of ids.entries()) {
  s.savePerson({
    id,
    name: index ? '小青' : '小橘',
    provider: index ? 'agy' : 'codex',
    model: index ? 'claude-sonnet-5-5-high' : 'gpt-6.3-astra',
    avatar: index ? 'bot2' : 'bot1',
    prompt: '',
    bio: '',
    topics: '',
    talk: 54,
  })
  savePolicy(s, id, { mode: 'native' })
}
const noModel = () => assert.fail('synthetic GUI test should not use an account')
Object.assign(app.models, { reply: noModel, quota: noModel, endpoint: noModel, list: noModel })
for (const [id, name, provider, model] of [
  ['delta', '小蓝', 'deepseek', 'deepseek-flash'],
  ['epsilon', '小紫', 'anthropic', 'claude-sonnet-5-6'],
]) {
  ids.push(id)
  s.savePerson({ id, name, provider, model, avatar: 'bot3', prompt: '', bio: '', topics: '', talk: 51 })
  savePolicy(s, id, { mode: 'native', cents: 200, dailyCents: 400 })
}
const lab = createLab(s, { name: '时序与记忆', members: ids })
const t = createTopic(s, {
  title: '压缩与峰值信息',
  goal: '研究压缩后峰值月份能否正确找回。',
  members: ids,
  lab: lab.id,
  blind: false,
})
const browser = await chromium.launch({ channel: 'msedge', headless: true })
const client = new Client({ name: 'desk-ui', version: '1.0' })
const page = await browser.newPage({ viewport: { width: 1420, height: 900 } })
page.setDefaultTimeout(6000)
const box = page.locator('.gh-lab')
const click = x => page.getByRole('button', { name: x, exact: true }).click()
const problems = []
page.on('pageerror', e => problems.push(e.message))
page.on('response', r => {
  if (r.status() >= 400) problems.push(r.status())
})
async function shot(w, tag) {
  await page.setViewportSize({ width: w, height: w > 500 ? 900 : 794 })
  await page.waitForTimeout(190)
  const bad = await box.evaluate(e =>
    [e, ...e.querySelectorAll('.gh-card,.gh-body,.gh-stack,.gh-bar,.gh-desk-row,.gh-check,.gh-work')]
      .filter(x => x.clientWidth && x.scrollWidth > x.clientWidth + 3)
      .map(x => [x.className, x.scrollWidth, x.clientWidth]),
  )
  await box.screenshot({ path: 'test-artifacts/desk-' + tag + '.png' })
  console.log(w, tag, bad)
  assert.deepEqual(bad, [])
}
try {
  await page.goto(app.url, { waitUntil: 'networkidle' })
  await page.getByTitle('研究室', { exact: true }).click()
  await click('研究环境')
  await page.getByLabel(/只保留原生会话/).check()
  await click('保存设置')
  await box.getByText('保留会话', { exact: true }).waitFor()
  assert.equal(s.one('SELECT session_only FROM lab_spaces WHERE topic=?', t.id).session_only, 1)
  assert.equal(s.one('SELECT count(*) n FROM lab_desks').n, 0)
  await page.getByLabel(/允许课题成员/).check()
  await page.getByLabel(/课题允许联网/).check()
  await shot(1400, 'new')
  await click('创建并授权')
  await box.getByText('已授权', { exact: true }).waitFor()
  assert.equal(s.one('SELECT count(*) n FROM lab_desks').n, 4)
  await box.getByText('授权单个成员接入').click()
  await page.getByLabel(/同时允许使用/).check()
  await page.getByLabel(/我允许客户端/).check()
  await click('生成一次性配置')
  const pre = box.locator('pre').last()
  await pre.waitFor()
  const text = await pre.innerText()
  assert(!text.includes('GOODHELL_TICKET'))
  const [, cmd, args] = text.split('\n')
  const transport = new StdioClientTransport({
    command: JSON.parse(cmd.slice(10)),
    args: JSON.parse(args.slice(7)),
  })
  await client.connect(transport)
  const call = async (name, arguments_) => {
    const res = await client.callTool({ name, arguments: arguments_ })
    const out = JSON.parse(res.content[0].text)
    assert.equal(out.ok, true, out.error)
    return out
  }
  await call('join_research', {})
  const r = await call('workspace_run', { engine: 'python', code: "open('paper.txt','w').write('abc')" })
  assert(r.success, r.stderr)
  await call('share_file', { path: 'paper.txt' })
  await call('send_message', { text: '演示验证' })
  const [file] = await Promise.all([page.waitForEvent('download'), click('下载原件')])
  assert.equal(file.suggestedFilename(), 'paper.txt')
  await shot(1400, 'enabled')
  await shot(390, 'small')
  assert(
    await box.locator('.gh-tabs [aria-current]').evaluate(e => {
      const tab = e.getBoundingClientRect(),
        bar = e.parentElement.getBoundingClientRect()
      return tab.left >= bar.left - 1 && tab.right <= bar.right + 1
    }),
  )
  await click('撤销连接')
  await page.waitForFunction(() => !document.querySelector('.gh-grant'))
  await page.getByLabel(/允许课题成员/).uncheck()
  await click('保存设置')
  await box.getByText('标准科研', { exact: true }).waitFor()
  assert.equal(s.one('SELECT enabled FROM lab_spaces WHERE topic=?', t.id).enabled, 0)
  await click('进展')
  await box.locator('.gh-receipt').filter({ hasText: 'Python ×1 · 共享 ×1 · 外部客户端仅记录 MCP' }).waitFor()
  await click('启动研究')
  await box
    .locator('.gh-rate')
    .filter({ hasText: '小青' })
    .getByText(/Claude 订阅.*Claude Sonnet/)
    .waitFor()
  await box
    .locator('.gh-rate')
    .filter({ hasText: '小紫' })
    .getByText(/Claude API/)
    .first()
    .waitFor()
  assert(!(await page.getByLabel('参与 · 小紫', { exact: true }).isChecked()))
  assert(!(await page.getByLabel('参与 · 小蓝', { exact: true }).isChecked()))
  await page.getByLabel('参与 · 小蓝', { exact: true }).check()
  await page.getByLabel('参与 · 小紫', { exact: true }).check()
  await page.getByLabel('总预算（元）', { exact: true }).fill('1.42')
  await page.getByLabel('Claude API 预算（美元）', { exact: true }).fill('0.33')
  await shot(390, 'cash-small')
  await shot(1400, 'cash')
  await click('核对并启动')
  await page.getByRole('button', { name: '确认启动' }).waitFor()
  const textConfirm = await page.locator('body').innerText()
  assert(textConfirm.includes('1.42') && textConfirm.includes('$0.33'))
  assert.equal(s.one('SELECT count(*) n FROM usage_log').n, 0)
  assert.equal(s.one('SELECT count(*) n FROM lab_runs').n, 0)
  assert.deepEqual(problems, [])
} catch (e) {
  console.log(problems)
  await page.screenshot({ path: 'test-artifacts/desk-ui-fail.png' })
  throw e
} finally {
  await client.close()
  await browser.close()
  app.close()
}
