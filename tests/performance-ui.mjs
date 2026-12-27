// Build first. Local fixture, Edge, no real account, provider or outside URLs.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { performanceFixture } from './performance.mjs'

const f = await performanceFixture()
const { s, normal, a, b, t, runner } = f
const browser = await chromium.launch({ channel: 'msedge', headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' })
const errors = [],
  requests = []
page.on('pageerror', e => errors.push(e.message))
page.on('response', res => {
  if (res.status() >= 400) errors.push(res.url() + ' ' + res.status())
})
page.on('request', req => {
  const url = new URL(req.url())
  if (url.pathname.startsWith('/api/')) requests.push(url)
})
page.setDefaultTimeout(9000)
const lab = page.locator('.gh-lab')
const tab = name => lab.locator('.gh-tabs').getByRole('button', { name, exact: true }).click()
const n = name => requests.filter(x => x.pathname === '/api/' + name).length
const pause = ms => page.waitForTimeout(ms)
const session = await page.context().newCDPSession(page)
await session.send('Performance.enable')
const metrics = async () =>
  Object.fromEntries((await session.send('Performance.getMetrics')).metrics.map(x => [x.name, x.value]))
let hold
await page.route('**/*', async r => {
  const url = new URL(r.request().url())
  if (url.origin !== f.url) return r.abort()
  if (hold && url.pathname === '/api/lab' && url.searchParams.get('panel') === 'library') {
    const deferred = hold
    deferred.got.resolve()
    await deferred.send.promise
  }
  return r.continue()
})
try {
  s.read(normal.id)
  await page.addInitScript(n => localStorage.setItem('lab:topic', String(n)), t.id)
  await page.goto(f.url + '/?room=' + normal.id, { waitUntil: 'domcontentloaded' })
  await page
    .locator('[data-seq="' + s.last(normal.id).seq + '"]')
    .first()
    .waitFor()
  await page.evaluate(() => document.fonts.ready)
  await pause(400)
  const before = await metrics(),
    start = n('history'),
    events = n('state')
  for (let i = 0; i < 8; i++) {
    const next = page.waitForResponse(r => r.url().endsWith('/api/state'))
    runner.notify(t.room)
    await next
    await pause(160)
  }
  const after = await metrics()
  console.log(
    'unrelated',
    JSON.stringify({
      state: n('state') - events,
      history: n('history') - start,
      ...Object.fromEntries(
        ['ScriptDuration', 'TaskDuration', 'LayoutDuration', 'RecalcStyleDuration'].map(k => [
          k + 'Ms',
          Math.round((after[k] - before[k]) * 1000),
        ]),
      ),
    }),
  )
  if (!process.argv.includes('--sample')) {
    assert.equal(n('history'), start)
    const eventsBefore = n('state')
    for (let i = 0; i < 32; i++) runner.notify(t.room)
    await pause(500)
    const states = n('state') - eventsBefore
    console.log('pushes', JSON.stringify({ events: 32, states }))
    assert.ok(states >= 1 && states <= 3)
    assert.equal(n('history'), start)
    const msg = s.addMessage(normal, a, '界面更新测试')
    runner.notify(normal.id)
    const row = page.locator('[data-seq="' + msg.seq + '"]')
    await row.waitFor()
    await pause(450)
    s.processed(normal, b, [msg])
    s.run('UPDATE messages SET star=1 WHERE seq=?', msg.seq)
    s.run("UPDATE people SET bio='新签名' WHERE id=?", a)
    runner.notify(normal.id)
    await row.locator('.starred').waitFor()
    await row.getByText('新签名', { exact: true }).waitFor()
    await row.locator('.readCount').filter({ hasText: '2 人已读' }).waitFor()
    const historyCount = n('history')
    s.run("UPDATE people SET bio='再次改签' WHERE id=?", a)
    runner.notify()
    await row.getByText('再次改签', { exact: true }).waitFor()
    assert.equal(n('history'), historyCount)
    await row.locator('.bubble').click({ button: 'right' })
    await page.getByText('取消收藏', { exact: true }).last().click()
    await row.locator('.starred').waitFor({ state: 'detached' })
    const posts = page.locator('.history [data-seq]')
    assert.equal(await posts.count(), 90)
    const early = requests.filter(x => x.pathname === '/api/history' && x.searchParams.has('before'))
    assert.equal(early.length, 0)
    await page.locator('.history').evaluate(el => {
      el.scrollTop = 0
    })
    await page.getByRole('button', { name: '查看更早的消息' }).click()
    await posts.nth(180).waitFor()
    const oldSeq = await posts.first().getAttribute('data-seq')
    const incoming = s.addMessage(normal, b, '仍在翻阅上文')
    runner.notify(normal.id)
    await page.locator('[data-seq="' + incoming.seq + '"]').waitFor()
    assert.ok((await posts.count()) >= 191)
    await page.locator('[data-seq="' + oldSeq + '"]').waitFor()
    await page.getByText('回到底部', { exact: false }).last().click()
    const tail = s.addMessage(normal, a, '切回实时消息')
    runner.notify(normal.id)
    await page.locator('[data-seq="' + tail.seq + '"]').waitFor()
    assert.equal(await posts.count(), 90)
    console.log('scrollback: live tail stays on one page, older posts retained during review')
    await page.getByTitle('研究室', { exact: true }).click()
    await lab.locator('.gh-goal').waitFor()
    hold = { got: Promise.withResolvers(), send: Promise.withResolvers() }
    const slow = page.waitForRequest(req => req.url().includes('panel=library'))
    await tab('文献库')
    await slow
    await hold.got.promise
    await tab('观点与证据')
    await lab.locator('.gh-finding').first().waitFor()
    hold.send.resolve()
    hold = null
    await pause(400)
    await lab.locator('.gh-finding').first().waitFor()
    for (const [name, panel] of Object.entries({
      文献库: 'library',
      任务与组会: 'tasks',
      实验与成果: 'experiments',
      研究环境: 'environment',
      预算: 'budget',
      报告: 'reports',
      进展: 'overview',
    })) {
      const next = page.waitForResponse(res => res.url().includes('panel=' + panel))
      await tab(name)
      await next
      await pause(120)
      await lab.getByText('读取中…', { exact: true }).waitFor({ state: 'hidden' })
    }
    await lab.locator('.gh-goal').waitFor()
    const requestsBefore = n('lab')
    for (let i = 0; i < 12; i++) {
      runner.notify(t.room)
      await pause(45)
    }
    await pause(550)
    assert.ok(n('lab') - requestsBefore <= 5)
    const panels = requests
      .filter(x => x.pathname === '/api/lab' && x.searchParams.has('topic'))
      .map(x => x.searchParams.get('panel'))
    assert.ok(panels.length > 0 && panels.every(Boolean))
    console.log(
      'lab',
      JSON.stringify({ panels: [...new Set(panels)], burstReads: n('lab') - requestsBefore }),
    )
  }
  assert.deepEqual(errors, [])
} finally {
  hold?.send.resolve()
  if (errors.length) console.error(errors.slice(-4))
  await browser.close()
  await f.close()
}
