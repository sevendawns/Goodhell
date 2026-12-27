import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { writeFileSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { setup, samplePDF } from './lab-fixture.mjs'
import { addDocument, passage } from '../server/lab/library.mjs'
import { publish, plan, notebook } from '../server/lab/board.mjs'
import { runTrial } from '../server/lab/trials.mjs'
import { exportData } from '../server/lab/report.mjs'

const { s, t, a, b, cleanup } = setup({ after() {} })
const browser = await chromium.launch({ channel: 'msedge', headless: true })
const problems = []
try {
  mkdirSync('test-artifacts', { recursive: true })
  const page = await browser.newPage({ viewport: { width: 1360, height: 950 } })
  page.setDefaultTimeout(3800)
  page.on('pageerror', e => problems.push(e.message))
  page.on('console', e => {
    if (e.type() === 'error') problems.push(e.text())
  })
  await page.route('**/*', route => {
    if (new URL(route.request().url()).protocol === 'file:' && route.request().isNavigationRequest())
      return route.continue()
    problems.push('Unexpected browser request')
    return route.abort()
  })
  const button = (name, root = page) => root.getByRole('button', { name, exact: true }).first()
  const go = async name => {
    await button(name, page.locator('nav')).click()
    await page.locator('nav [aria-current=page]').filter({ hasText: name }).waitFor()
  }
  const snap = async name => {
    await page.waitForTimeout(100)
    const extra = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    assert(extra < 3, 'overflow ' + name + ' ' + extra)
    if (name) await page.screenshot({ path: 'test-artifacts/report-' + name + '.png' })
  }
  const open = async file => {
    await page.goto(pathToFileURL(resolve(file)).href)
    await page.locator('main h2').first().waitFor()
  }
  // Exercise the same offline export that users receive without a private report.
  const { doc } = await addDocument(s, t.id, a, { title: '合成测试文稿', url: 'https://example.org/study' }, { bytes: samplePDF() })
  await passage(s, t.id, a, { doc, page: 1 })
  const evidence = publish(s, t.id, a, {
    kind: '证据', title: '模拟样本的结论', body: '测试图表与来源回查。',
    links: [{kind:'doc',target:doc,page:1,relation:'支持'}],
  })
  const trial = await runTrial(s, t.id, b, { title:'验证样本', code:'print(12 * 3)' })
  assert(trial.trial && evidence.entry)
  writeFileSync('test-artifacts/generated-report.html', exportData(s,t.id,'html').text)
  await open('test-artifacts/generated-report.html')
  await snap('intro')
  await go('观点与证据')
  await snap('finding')
  await button('支持 · 文献 #' + doc + ' p.1 ↗').click()
  await page.getByText('相关页 p.1').waitFor()
  assert.equal(await page.locator('main a').getAttribute('href'), 'https://example.org/study')
  await go('实验')
  assert((await page.locator('main').innerText()).includes('验证样本'))
  await snap('lab')
  await go('用量')
  await snap('spend')
  for (const [w, h] of [
    [1150, 730],
    [390, 760],
  ]) {
    await page.setViewportSize({ width: w, height: h })
    for (const name of [
      '研究概览',
      '观点与证据',
      '文献',
      '实验',
      '任务与组会',
      '成果',
      '全过程',
      '用量',
    ]) {
      await go(name)
      await snap(name === '研究概览' ? 'mobile-' + w : null)
    }
  }
  const marker =
    '</script><img src="https://example.invalid/a" alt="demo"><script>window.unexpected=1</script>'
  await addDocument(s, t.id, a, { title: '参考 ' + marker })
  notebook(s, t.id, b, { kind: '笔记', text: 'memo_is_private_665' })
  await runTrial(s, t.id, b, { private: true, code: 'print("private_eval_41")' })
  await runTrial(s, t.id, a, { code: 'print([1,2])' })
  publish(s, t.id, a, { kind: '想法', title: marker, body: marker })
  const meeting = plan(s, t.id, a, { action: 'meet', title: '讨论新证据' }).meeting
  plan(s, t.id, b, { action: 'minutes', meeting, title: '决定', body: '再试一遍。', tasks: ['复核数据'] })
  const { text } = exportData(s, t.id, 'html')
  assert(!text.includes('memo_is_private_665') && !text.includes('private_eval_41') && !text.includes(marker))
  writeFileSync('test-artifacts/portable-fixture.html', text)
  await open('test-artifacts/portable-fixture.html')
  await go('观点与证据')
  assert((await page.locator('main').innerText()).includes(marker))
  await go('任务与组会')
  assert((await page.locator('main').innerText()).includes('交付与复核历史'))
  assert.equal(await page.evaluate(() => !!window.unexpected), false)
  assert.deepEqual(problems, [])
  console.log('offline reports passed')
} catch (e) {
  console.log(problems)
  throw e
} finally {
  await browser.close()
  cleanup()
}
