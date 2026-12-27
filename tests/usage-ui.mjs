import { chromium } from 'playwright-core'
import { start } from '../server/main.mjs'
import { meter } from '../server/usage.mjs'
import { recordEffort } from '../server/harness/reasoning.mjs'
import { Notice } from '../server/store.mjs'
import assert from 'node:assert/strict'
const svc = await start({ dir: 'test-artifacts/usage-ui-' + Date.now(), port: 0, semantic: false })
const { store: s, models, chat } = svc
const person = (id, name, avatar, provider, model) =>
  s.savePerson({ id, name, avatar, provider, model, bio: '', topics: '', talk: 60, prompt: '' })
const p = [
  person('a', '北辰', 'bot3', 'codex', 'gpt-6.3-astra'),
  person('b', '晨星', 'bot6', 'agy', 'gemini-helium-high'),
  person('c', '海风', 'meme10', 'deepseek', 'deepseek-flash'),
  person('d', '月光', 'bot9', 'agy', 'gemini-4-neon-high'),
  person('e', '小青', 'bot4', 'local9', ''),
]
const r = s.createRoom({ name: '天文观测小组', members: p.map(x => x.id), followups: 0 })
s.addMessage(r, 'me', '可以查两项公开资料来验证吗？')
const counts = {},
  now = Date.now()
models.reply = async () => {
  throw new Notice('模型连接未完成。')
}
models.endpoint = () => assert.fail('must not use a model')
models.quota = async id => {
  counts[id] = (counts[id] || 0) + 1
  const account = {
    updated: Date.now(),
    blocked: false,
    windows: [
      { minutes: 10080, remaining: id === 'codex' ? 72 : 63, reset: now + 380000000 },
      ...(id === 'agy' ? [{ minutes: 300, remaining: 84.5, reset: now + 10000000 }] : []),
    ],
  }
  if (id === 'agy')
    account.groups = {
      gemini: { windows: account.windows, blocked: false },
      claude: {
        windows: [
          { minutes: 10080, remaining: 37.2, reset: now + 280000000 },
          { minutes: 300, remaining: 58, reset: now + 4000000 },
        ],
        blocked: false,
      },
    }
  return account
}
s.set('key:deepseek', 'test-placeholder')
let balance = 0
models.deepBalance = async () => {
  balance++
  return { time: Date.now(), balances: [{ currency: 'CNY', value: '16.37' }] }
}
const run = (person, steps, detail, tokens, started = now, requests = 1, reserved = 0) =>
  s.run(
    "INSERT INTO agent_runs(room,actor,provider,model,adapter,event,status,steps,requests,reserved,tokens,started,ended,detail) VALUES(?,?,?,?,?,'message','ok',?,?,?,?,?,?,?)",
    r.id,
    person.id,
    person.provider,
    person.model,
    person.provider === 'deepseek' ? 'opencode' : person.provider,
    steps,
    requests,
    reserved,
    tokens,
    started,
    started + 1000,
    detail,
  ).lastInsertRowid
const call = (run, name, error, started = now) =>
  s.run(
    'INSERT INTO agent_calls(run,tool,args,result,status,started,ended) VALUES(?,?,?,?,?,?,?)',
    run,
    name,
    '{}',
    JSON.stringify(error ? { ok: false, error } : { ok: true, output: '合成资料' }),
    error ? 'error' : 'ok',
    started,
    started + 20,
  )
const id0 = run(p[1], 4, '已发送 1 条消息', 38900)
const deny = '此工具在当前会话中不可用。'
call(id0, 'search_papers')
call(id0, 'web_search', deny)
call(id0, 'web_search', deny)
call(id0, 'send_message')
const id1 = run(p[0], 2, '已操作，未公开发言', 12345)
call(id1, 'read_source')
call(id1, 'write_memory', '本次行动已收到外部资料，暂不能修改私人记录。')
const id2 = run(p[3], 1, '已操作，未公开发言', 11224)
call(id2, 'web_search', '本会话未开启联网。')
const id3 = run(p[2], 0, '保持安静', 0, now, 2, 47000)
for (const i of [0, 1]) {
  meter(
    s,
    p[2],
    'native',
    id3,
    23500,
  )({ input_tokens: 19833 + i, output_tokens: 1533, cache_read_tokens: 13000 })
}
meter(s, p[1])({ input_tokens: 20170, output_tokens: 3030, cached_input_tokens: 9100 })
meter(s, p[0])({ input_tokens: 313370, output_tokens: 3210, cached_input_tokens: 205000 })
const sample = meter(s, p[3])
sample({ context: 25403 })
recordEffort(
  s,
  sample.id,
  { model: p[3].model, scene: 'research', requested: 'high' },
  'Antigravity ACP',
  'high',
)
meter(s, { ...p[3], model: 'claude-opus-5-5-medium' })({ input_tokens: 1111, output_tokens: 123 })
meter(s, p[4])({ input_tokens: 4146, output_tokens: 612 })
meter(
  s,
  { ...p[2], provider: 'codex', model: 'gpt-6.2-sol' },
  'light',
  null,
  0,
  now - 15 * 86400000,
)({ total: 5034 })
s.run('INSERT INTO calls VALUES(?,?,?)', s.day(), 'agy', 12)
await chat.run(r.id, 'b')
chat.states.clear()
const legacy = 'Antigravity 未完成本次发言，请检查官方 CLI 登录、模型权限和剩余额度。'
const turn = s.run(
  "INSERT INTO ctx_turns(room,actor,joined,provider,model,mode,event,anchor,started,ended,reason) VALUES(?,?,?,'agy',?,'light','consolidate',?,?,?,?)",
  r.id,
  p[3].id,
  r.joined[p[3].id],
  p[3].model,
  s.last(r.id).seq,
  now - 5000,
  now - 1000,
  legacy,
).lastInsertRowid
s.run(
  "INSERT INTO memory_cycles(actor,room,anchor,started,turn,status,inspected) VALUES(?,?,?,?,?,'已中断',4)",
  p[3].id,
  r.id,
  s.last(r.id).seq,
  now - 5000,
  turn,
)
s.run(
  "INSERT INTO action_faults(actor,room,started,provider,model,reason) VALUES(?,?,?,'agy',?,?)",
  p[3].id,
  r.id,
  now - 1010,
  p[3].model,
  legacy,
)
const before = s.all('SELECT id,result,status FROM agent_calls')
const browser = await chromium.launch({ channel: 'msedge', headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 940 } })
page.setDefaultTimeout(5500)
const $ = sel => page.locator(sel)
const btn = name => page.getByRole('button', { name, exact: true })
const title = name => page.getByTitle(name, { exact: true })
const text = t => page.getByText(t, { exact: true })
const issues = []
page.on('pageerror', e => issues.push(e.message))
page.on('response', r => {
  if (r.status() >= 400) issues.push(r.status())
})
const snap = async (what, name) => {
  const pane = $(what)
  await page.waitForTimeout(250)
  await pane.screenshot({ path: 'test-artifacts/' + name + '.png' })
  const overflow = await pane.evaluate(el =>
    [
      el,
      ...el.querySelectorAll(
        '.layerContent,.usageMenu,.usagePersonTop,.usageWallet,.usageQuota,.usageModel,.agentScroll,.agentIssues,.agentToolbar,.agentEvent,.agentFaults,.agentStep summary,.agentAuditFilter',
      ),
    ]
      .filter(n => n.scrollWidth > n.clientWidth + 3)
      .map(n => n.className),
  )
  assert.deepEqual(overflow, [], name)
}
try {
  await page.goto(svc.url + '/?room=' + r.id, { waitUntil: 'networkidle' })
  await title('用量统计').click()
  await text('余 63%').waitFor()
  await text('余 72%').waitFor()
  await text('余 84.5%').waitFor()
  await text('42,733').waitFor()
  assert.equal(counts.agy, 1)
  assert.equal(balance, 0)
  assert.equal(await $('.usageQuota').count(), 3)
  await text('余 37.2%').waitFor()
  await text('余 58%').waitFor()
  await btn('查看 月光 的用量').getByText('多个额度组').waitFor()
  await snap('.usageDialog', 'usage')
  await btn('查看 月光 的用量').click()
  await $('.usageBreak')
    .getByText(/Claude Opus 5.5/)
    .first()
    .waitFor()
  assert.match(await $('.usageBreak').innerText(), /周余 37.2%/)
  assert.match(await $('.usageBreak').innerText(), /周余 63%/)
  await $('.usageLevels summary').click()
  assert.match(await $('.usageLevels').innerText(), /Antigravity ACP 确认 high/)
  assert.match(await $('.usageLevels').innerText(), /用量未上报/)
  await snap('.usageDialog', 'subscription-pools')
  await btn('查看 海风 的用量').click()
  await $('.usageBreak')
    .getByText(/人民币定价/)
    .waitFor()
  await btn('查询余额').click()
  await $('.usageWallet').getByText(/16.37/).waitFor()
  assert.equal(balance, 1)
  await snap('.usageDialog', 'usage-cost')
  await $('.usageMenu').getByText('全部').click()
  await $('.usageBreak').getByText('GPT-6.2 Sol', { exact: true }).waitFor()
  await btn('查看 晨星 的用量').click()
  await $('.usageBreak')
    .getByText(/参考 38,900/)
    .waitFor()
  await btn('统计口径与费率').click()
  await $('.usageInfo').waitFor()
  await btn('刷新').click()
  await page.waitForTimeout(350)
  assert.equal(counts.agy, 2)
  assert.equal(balance, 1)
  await page.setViewportSize({ width: 390, height: 795 })
  await snap('.usageDialog', 'usage-narrow')
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 1440, height: 940 })
  await title('行动中心').click()
  await $('.agentIssues').first().waitFor()
  await text('2 次调用未完成').waitFor()
  await text('轻量模式 · 最近 2 次异常').click()
  await $('.agentFaults')
    .getByText(/旧版记忆整理中断/)
    .waitFor()
  await text('当时的提示').click()
  await text(legacy).waitFor()
  assert.equal(s.one('SELECT reason FROM action_faults WHERE model=?', p[3].model).reason, legacy)
  await text('模型连接未完成。').first().waitFor()
  assert.equal(await $('.agentStatus.partial').count(), 2)
  assert.equal(await $('.agentStatus.error').count(), 1)
  assert.ok(
    await $('.agentIssues')
      .getByText(/旧版收到外部资料/)
      .isVisible(),
  )
  await snap('.agentCenter', 'research-receipts')
  assert.ok(await $('.agentStatus.ok').count())
  const refresh = page.waitForResponse(
    res => res.url().includes('api/agents?') && res.url().includes('issues=1'),
  )
  await btn('只看异常').click()
  await refresh
  await $('.agentStatus.ok').waitFor({ state: 'detached' })
  assert.equal(await $('.agentEvent').count(), 3)
  assert.equal(await btn('只看异常').getAttribute('aria-pressed'), 'true')
  await page.getByLabel('查看成员行动').locator('[data-actor="c"]').click()
  await text('没有找到异常记录').waitFor()
  const selected = page.waitForResponse(
    res =>
      res.url().includes('api/agents?') && res.url().includes('actor=b') && res.url().includes('issues=1'),
  )
  await page.getByLabel('查看成员行动').locator('[data-actor="b"]').click()
  await selected
  assert.match(await $('.agentStep.error time').first().innerText(), /^\d{2}:\d{2}:\d{2}$/)
  assert.match(await $('.agentHead small').first().innerText(), /\d{2}:\d{2}:\d{2}/)
  assert.equal(await $('.agentEvent').count(), 1)
  await snap('.agentCenter', 'research-filter')
  await $('.agentStep.error summary').first().click()
  assert.match(await $('.agentStep.error[open] pre').last().innerText(), /此工具在当前会话中不可用。/)
  await page.setViewportSize({ width: 390, height: 795 })
  await snap('.agentCenter', 'research-narrow')
  await title('查看用量').click()
  await $('.usageBreak')
    .getByText(/参考 38,900/)
    .waitFor()
  assert.deepEqual(issues, [])
  assert.deepEqual(before, s.all('SELECT id,result,status FROM agent_calls'))
  console.log(
    'Usage + receipts UI OK · owner view, account grouping, historical counters, pricing and budget, filtered faults, untouched legacy audit · 1440/390',
  )
} catch (e) {
  console.log(issues)
  await page.screenshot({ path: 'test-artifacts/usage-fail.png' })
  throw e
} finally {
  await browser.close()
  svc.close()
}
