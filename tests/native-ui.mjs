import { mailEpoch } from '../server/harness/social.mjs'
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { start } from '../server/main.mjs'
import { policy, savePolicy } from '../server/harness/policy.mjs'
import { setTimeout as wait } from 'node:timers/promises'
const service = await start({
  port: 0,
  dir: 'test-artifacts/native-ui-' + Date.now(),
  semantic: false,
  reactionDelay: 5,
})
const { store: s, chat, models } = service
models.reply = async () => {
  throw Error('light generation disabled in UI test')
}
models.endpoint = async () => {
  throw Error('paid traffic disabled in UI test')
}
for (const [id, name, provider, model, avatar] of [
  ['alpha', '晨星', 'local9', '', 'bot6'],
  ['beta', '北辰', 'local9', '', 'meme10'],
  ['deep', 'DeepSeek', 'deepseek', 'deepseek-flash', 'bot4'],
]) {
  s.savePerson({ id, name, provider, model, avatar, bio: '喜欢分享小发现', prompt: '', topics: '', talk: 62 })
  savePolicy(s, id, { mode: id === 'deep' ? 'light' : 'native' })
}
const r = s.createRoom({ members: ['alpha', 'beta', 'deep'], name: '研究小组 · 隔离验证', followups: 0 })
s.addMessage(r, 'me', '比较平均数和中位数，请一起做个小实验。')
for (let i = 0; i < 250; i++) {
  const body = i ? '我收到第 ' + i + ' 份观测数据。' : '我答应下一轮复核观测值，代码为 AZ276。'
  s.run(
    'INSERT INTO agent_mail(room,sender,recipient,body,created,epoch,readerAt) VALUES(?,?,?,?,?,?,?)',
    r.id,
    'alpha',
    'beta',
    body,
    Date.now(),
    mailEpoch(r, 'alpha', 'beta'),
    Date.now(),
  )
}
let paused = false
chat.hub.driver = async ctx => {
  ctx.bill()
  if (ctx.tools.length === 1 && ctx.tools[0].name === 'send_private_message') {
    assert.match(ctx.prompt, /AZ276/)
    // The public trigger of this letter is now visible. Other rooms, later
    // posts and the recipient's separate conversation are still excluded.
    assert.match(ctx.prompt, /比较平均数和中位数，请一起做个小实验/)
    assert.doesNotMatch(ctx.prompt, /晚到的测量值9712|其他小组6981|独立对话8403/)
    return
  }
  if (paused) {
    await wait(20000, null, { signal: ctx.signal })
    return
  }
  const tool = async (name, args = {}) => {
    const out = await ctx.invoke(name, args)
    assert.ok(out.ok, name + out.error)
    return out
  }
  if (ctx.prompt.includes('"name":"晨星","signature"')) {
    const { project } = await tool('create_project', { goal: '离群值会怎样改变平均数和中位数？' })
    const { task } = await tool('create_task', { project, title: '用同一组数据比较两个统计量' })
    await tool('claim_task', { task })
    await tool('run_experiment', { code: 'const a=[2,4,6,8,80]; console.log(mean(a),a[2])' })
    await tool('share_artifact', { project, name: '测量结果.md', body: '平均数 20，中位数 6。' })
    await tool('write_file', { name: '方法笔记.md', body: '检查均值对极端值的敏感性。' })
    await tool('update_task', { task, status: 'done', result: '算术平均数为 20，中位数为 6。' })
    await tool('request_review', { task, member: '北辰' })
    await tool('send_private_message', { member: '北辰', text: '下一轮想试试删去最后一个观测值。' })
  } else {
    await tool('list_projects')
    await tool('read_file', { file: 1 })
    await tool('run_experiment', { code: 'console.log((2+4+6+8+80)/5, [2,4,6,8,80][2])' })
    await tool('submit_review', { task: 1, accept: true, review: '独立复算一致，第五个观测值拉高了均值。' })
    await tool('send_message', { text: '复算结果一致。均值是 20，中位数是 6。' })
  }
}
await chat.run(r.id, 'alpha')
await chat.run(r.id, 'beta')
assert.equal(s.one('SELECT status FROM agent_tasks').status, 'verified')
const letter = s.one('SELECT * FROM agent_mail ORDER BY id DESC LIMIT 1')
const different = s.createRoom({ members: ['alpha', 'beta'], name: '交叉检查' })
const privateRoom = s.createRoom({ kind: 'direct', members: ['beta'] })
s.addMessage(different, 'me', '其他小组6981')
s.addMessage(privateRoom, 'me', '独立对话8403')
s.addMessage(r, 'me', '晚到的测量值9712', '', null, letter.created + 1000)
await chat.hub.dispatch({
  room: r,
  view: s.perspective(r.id, 'beta'),
  signal: AbortSignal.timeout(10000),
  mail: letter,
})
const browser = await chromium.launch({ channel: 'msedge', headless: true })
const page = await browser.newPage({ viewport: { width: 1400, height: 940 } })
page.setDefaultTimeout(7500)
const problems = []
page.on('pageerror', e => problems.push(e.message))
page.on('response', res => {
  if (res.status() >= 400) problems.push([res.status(), res.url().split('/api/').at(-1)])
})
const $ = sel => page.locator(sel)
const btn = text => page.getByRole('button', { name: text, exact: true })
const title = name => page.getByTitle(name, { exact: true })
const panel = $('.layer.agentCenter')
const snap = async name => {
  await page.waitForTimeout(280)
  await panel.screenshot({ path: 'test-artifacts/agents-' + name + '.png' })
  assert.ok(
    await panel.evaluate(p =>
      [
        p,
        ...p.querySelectorAll(
          '.layerContent,.agentScroll,.agentHead,.agentControl,.agentToolbar,.agentEvent,.agentNumbers',
        ),
      ].every(e => e.scrollWidth <= e.clientWidth + 3),
    ),
    name + ' overflows',
  )
}
try {
  await page.goto(service.url + '/?room=' + r.id, { waitUntil: 'networkidle' })
  await title('行动中心').click()
  await $('.agentStep').first().waitFor()
  await snap('activity')
  await $('.agentStep').nth(2).locator('summary').click()
  await $('.agentStep[open]').getByText('返回', { exact: true }).waitFor()
  await snap('result')
  await btn('项目与文件').click()
  await panel.getByText('复核通过', { exact: true }).waitFor()
  await snap('space')
  await $('.agentFile').first().click()
  await $('.agentPreview pre').waitFor()
  assert.match(await $('.agentPreview pre').innerText(), /中位数 6/)
  await title('返回文件列表').click()
  await btn('成员私信').click()
  await panel.getByText(/下一轮想试试/).waitFor()
  await $('.letterQuotes summary').first().click()
  await $('.letterQuotes').getByText(/AZ276/).first().waitFor()
  await snap('mail-recall')
  await btn('权限与额度').click()
  await snap('controls')
  assert.equal(await panel.getByLabel('最多工具步数').inputValue(), '12')
  assert.equal(await panel.getByLabel('最长时间 · 秒').inputValue(), '120')
  assert.match(await $('.agentResearchLimit').innerText(), /32 步工具、600 秒、12 次模型请求/)
  await btn('暂停成员').click()
  await btn('恢复成员').waitFor()
  assert.ok(policy(s, 'alpha').paused)
  await btn('恢复成员').click()
  await btn('暂停成员').waitFor()
  await panel.getByLabel('发送一条消息', { exact: true }).uncheck()
  await btn('保存成员设置').click()
  await page.waitForTimeout(250)
  assert.ok(policy(s, 'alpha').disabled.includes('send_message'))
  await panel.getByLabel('查看成员行动').locator('[data-actor="deep"]').click()
  await btn('原生 Agent').click()
  await panel.locator('.ghEffort summary').click()
  const research = panel.getByLabel('研究室推理强度', { exact: true })
  await research.selectOption('high')
  await panel.getByLabel('独立复核推理强度', { exact: true }).selectOption('max')
  assert.equal(await panel.locator('.ghEffort select').count(), 5)
  await snap('levels')
  await panel.getByLabel('单次行动 · 美分').fill('4')
  await panel.getByLabel('每日累计 · 美分').fill('12')
  await snap('budget')
  await btn('保存成员设置').click()
  await page.waitForTimeout(200)
  assert.equal(policy(s, 'deep').cents, 4)
  assert.equal(policy(s, 'deep').reasoning.research, 'high')
  assert.equal(policy(s, 'deep').reasoning.review, 'max')
  await btn('暂停全部').click()
  await btn('恢复全部').waitFor()
  assert.equal(s.pref('agent:paused'), '1')
  await btn('恢复全部').click()
  await btn('暂停全部').waitFor()
  await panel.getByLabel('查看成员行动').locator('[data-actor="beta"]').click()
  await btn('行动记录').click()
  paused = true
  const op = chat.run(r.id, 'beta')
  await btn('终止').first().click()
  await op
  assert.equal(s.one('SELECT status FROM agent_runs ORDER BY id DESC').status, 'stopped')
  await page.setViewportSize({ width: 390, height: 744 })
  await snap('narrow')
  await btn('权限与额度').click()
  await snap('narrow-controls')
  await btn('项目与文件').click()
  await snap('narrow-space')
  await btn('查看我发起的协作').click()
  await $('.workLimits').waitFor()
  await page.locator('.bench').screenshot({ path: 'test-artifacts/collaboration-narrow.png' })
  assert.match(await $('.workEstimate').innerText(), /84 次/)
  assert.ok(await $('.benchScroll').evaluate(x => x.scrollWidth <= x.clientWidth + 3))
  assert.deepEqual(problems, [])
  console.log(
    'UI OK · records, raw receipts, project, file, mail, pause, stop, revoke and budgets · 1400 / 390',
  )
} catch (e) {
  console.log(problems.slice(0, 3))
  await page.screenshot({ path: 'test-artifacts/agents-error.png' })
  throw e
} finally {
  await browser.close()
  service.close()
}
