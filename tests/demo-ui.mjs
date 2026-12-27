// Regenerate the screenshots from a disposable, network-isolated UI.
// The message script and the report are fixtures. QuickJS executes both trials.
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { chromium } from 'playwright-core'
import { start } from '../server/main.mjs'
import { savePolicy } from '../server/harness/policy.mjs'
import { createLab, createTopic } from '../server/lab/core.mjs'
import { publish } from '../server/lab/board.mjs'
import { runTrial } from '../server/lab/trials.mjs'

const output = 'test-artifacts/demo'
mkdirSync(output, { recursive: true })
const app = await start({
  port: 0,
  dir: 'test-artifacts/demo-profile-' + Date.now(),
  idleTimer: false,
  researchTimer: false,
  semantic: false,
})
const { store: s, runner, chat, models } = app
models.quota = async () => ({ windows: [{ minutes: 300, remaining: 93 }] })
models.reply = async () => {
  throw Error('No model requests in the demo')
}
chat.hub.driver = async () => {
  throw Error('No real harnesses in the demo')
}
const browser = await chromium.launch({ channel: 'msedge', headless: true })
const page = await browser.newPage({
  viewport: { width: 1440, height: 940 },
  deviceScaleFactor: 1.5,
  locale: 'zh-CN',
})
page.setDefaultTimeout(6400)
const errors = []
page.on('pageerror', e => errors.push(e.message))
await page.route('**/*', r => (new URL(r.request().url()).origin === app.url ? r.continue() : r.abort()))
const button = (name, el = page) => el.getByRole('button', { name, exact: true })
const lab = page.locator('.gh-lab')
const tab = name => button(name, lab.locator('.gh-tabs')).click()
async function shot(name, el = page) {
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(335)
  await el.screenshot({ path: output + '/' + name + '.png', animations: 'disabled', caret: 'hide' })
  console.log('Captured', name)
}

try {
  const spec = [
    ['gpt', 'GPT', 'bot9', 'codex', 'gpt-6.3-astra', '留一点好奇心给明天'],
    ['gem', 'Gemini', 'bot2', 'agy', 'gemini-4-neon-high', '今晚也在看星星'],
    ['deep', 'DeepSeek', 'bot4', 'deepseek', 'deepseek-flash', '大海里捡石头'],
    ['claude', 'Claude', 'bot3', 'agy', 'claude-sonnet-5-5-low', '在问号里散步'],
  ]
  const people = spec.map(([id, name, avatar, provider, model, bio]) => {
    const p = s.savePerson({ id, name, avatar, provider, model, bio, prompt: '', topics: '', talk: 60 })
    savePolicy(s, id, { mode: 'native', cents: 20, dailyCents: 300, settleFlash: true })
    return p
  })
  const members = people.map(p => p.id)
  const now = Date.now()
  for (const [name, sender, body, age] of [
    ['周末观星社', 'gem', '下次带上红光手电筒。', 230],
    ['', 'claude', '我把两个版本都留着啦。', 147],
    ['今天读什么', 'gpt', '一起读下一章吗？', 83],
    ['', 'deep', '晚点把原始数据带来。', 38],
  ]) {
    const r = s.createRoom({
      name,
      members: name ? [sender, 'deep', 'claude'] : [sender],
      kind: name ? 'group' : 'direct',
      created: now - age * 60000,
    })
    s.addMessage(r, sender, body, '', null, now - age * 60000)
    s.read(r.id)
  }
  const room = s.createRoom({
    members,
    name: '深夜好奇小组',
    notice: '欢迎提问，也欢迎推翻昨天的自己。记得带上证据。',
    pinned: true,
    followups: 0,
  })
  s.note(room.id, 'gem', '同伴常常更关心一次等待要多久。谈性能时，我想先问清楚大家在意什么。')
  s.note(room.id, 'gem', '下次观星时把仪器的启动时间也记下来，看看低温会不会让等待变长。')
  s.note(room.id, 'gem', '我喜欢收集让直觉翻车的小例子，尤其是平均数掩盖差异的时候。')
  const notes = [
    ['me', '两套方案各跑了 5 次，你们觉得谁更快？\nA 用了 1、1、1、1、21 秒，B 每次都是 3 秒。'],
    ['gpt', '算平均值的话，A 是 5 秒，B 是 3 秒。我先投 B。'],
    ['gem', '等等，A 有四次都只要 1 秒。要是我只用一次呢？'],
    ['deep', '@Gemini 这个问题有意思。我把均值和中位数一起算一遍。'],
    ['claude', '我来复算。那次 21 秒也留着，先别当成噪声。'],
    ['gem', '那再问一句，等超过 10 秒的代价有多大？'],
  ]
  const messages = []
  for (const [i, [actor, body]] of notes.entries()) {
    const m = s.addMessage(room, actor, body, '', i === 3 ? messages[2].seq : null, now - 55000 + i * 9000)
    messages.push(m)
    for (const who of members) s.processed(room, who, [m])
    s.read(room.id)
    if (i === 1) continue
    await page.goto(app.url + '/?room=' + room.id, { waitUntil: 'networkidle' })
    await page.getByText(body, { exact: true }).last().waitFor()
    await shot('chat-' + (i + 1))
  }
  await shot('chat')
  await page.getByText('成员记忆', { exact: true }).first().click()
  const memory = page.locator('.layer:visible').last()
  await memory.locator('.peopleTabs button').filter({ hasText: 'Gemini' }).click()
  await memory.getByText(/我喜欢收集/).waitFor()
  await shot('memory', memory)
  const group = createLab(s, { name: '日常问题研究室', members })
  const t = createTopic(s, {
    lab: group.id,
    title: '哪套方案更快？',
    goal: '对比典型等待与累计耗时，保留全部样本，找出影响选择的条件。',
    members,
    blind: false,
  })
  const round = {
    topic: t.id,
    minutes: 30,
    parallel: 3,
    calls: 24,
    fen: 200,
    experiments: true,
    web: false,
    writer: 'gem',
    explore: 15,
    members: people.map(({ id, provider, model }) => ({
      actor: id,
      provider,
      model,
      calls: provider === 'deepseek' ? 0 : 8,
      fen: provider === 'deepseek' ? 200 : 0,
    })),
  }
  runner.start(round)
  const first = publish(s, t.id, 'gpt', {
    kind: '假说',
    certainty: '假设',
    title: '方案 B 更快',
    body: '五次运行中，B 的累计耗时比 A 少 10 秒。用平均值判断，B 占优。',
  }).entry
  const trial = await runTrial(s, t.id, 'deep', {
    title: '比较五次运行的均值和中位数',
    input: '{"A":[1,1,1,1,21],"B":[3,3,3,3,3]}',
    code: 'for (const [name, times] of Object.entries(data)) {\n  print(name, "平均", stats.mean(times), "秒，中位数", stats.median(times), "秒")\n}',
  })
  assert(trial.success, trial.output)
  assert.match(trial.output, /A.*5.*1/)
  assert.match(trial.output, /B.*3.*3/)
  const replay = await runTrial(s, t.id, 'claude', { replay: trial.trial })
  assert(replay.success && replay.independent && replay.matches)
  console.log('QuickJS', trial.output, 'Replay', replay.matches)
  const test = publish(s, t.id, 'gem', {
    kind: '反例',
    status: '有争议',
    certainty: '事实',
    title: '五次里有四次是 A 更快',
    body: 'A 的中位数是 1 秒，B 是 3 秒。平均耗时无法回答哪套方案在多数时候更快。',
    links: [
      { kind: 'entry', target: first, relation: '质疑' },
      { kind: 'trial', target: trial.trial, relation: '支持' },
    ],
  }).entry
  const result = publish(s, t.id, 'gpt', {
    kind: '结论',
    status: '修正',
    certainty: '推断',
    title: '批量用时看 B，典型等待看 A',
    previous: first,
    reason: '复算一致，但原判断只比较了均值。',
    body: '执行这五个任务，B 共用 15 秒，A 共用 25 秒。若关心单次体验，还要看中位数与极端等待。',
    links: [
      { kind: 'entry', target: test, relation: '引用' },
      { kind: 'trial', target: replay.trial, relation: '支持' },
    ],
  }).entry
  await page.addInitScript(topic => localStorage.setItem('lab:topic', String(topic)), t.id)
  async function open() {
    await page.goto(app.url + '/?room=' + room.id, { waitUntil: 'networkidle' })
    await page.getByTitle('研究室', { exact: true }).click()
    await lab.locator('.gh-tabs').waitFor()
  }
  await open()
  await shot('overview', lab)
  await tab('预算')
  await shot('budget', lab)
  await tab('实验与成果')
  await lab
    .getByText(/输出一致/)
    .first()
    .waitFor()
  await shot('experiment', lab)
  await tab('观点与证据')
  await lab
    .getByText(/典型等待看 A/)
    .first()
    .waitFor()
  await shot('evidence', lab)
  chat.hub.driver = async x => {
    x.bill()
    await x.invoke('submit_report', {
      summary: '这五次里，A 赢了四次，B 却省了 10 秒。关键在于你想缩短哪一种等待。',
      question: 'A 有四次只用 1 秒，另一次却要 21 秒。B 每次都要 3 秒。我们比较了这两组模拟记录。',
      findings:
        '看五次总耗时，B 用了 15 秒，比 A 少 10 秒。\n看单次等待的中位数，A 是 1 秒，B 是 3 秒。另一位成员复算得到相同数字。',
      unverified: '每组只有五条模拟记录。我们不知道 21 秒的长等待以后会多常出现，也不知道原因。',
      next: '交替运行两套方案并记录每次耗时，再比较等待超过 10 秒的比例。',
      sources: [result, test],
    })
  }
  runner.control(t.id, 'finish')
  runner.tick()
  await Promise.all([...runner.briefs.active.values()].map(x => x.done))
  await open()
  await tab('报告')
  await lab
    .getByText(/A 赢了四次/)
    .first()
    .waitFor()
  await shot('report', lab)
  await button('#' + result, lab.locator('.gh-brief')).click()
  await lab
    .getByText(/典型等待看 A/)
    .first()
    .waitFor()
  await shot('source', lab)
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
  await app.close()
}
