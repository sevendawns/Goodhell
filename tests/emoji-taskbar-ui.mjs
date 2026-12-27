// Real app, Edge and bundled fonts. All conversations and desktop alerts are local test doubles.
import { chromium } from 'playwright-core'
import { start } from '../server/main.mjs'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'

const notices = []
let now = Date.now()
const svc = await start({
  dir: 'test-artifacts/color-desktop-' + Date.now(),
  port: 0,
  idleTimer: false,
  semantic: false,
  now: () => now,
  taskbarFlash: (...args) => {
    notices.push(args)
  },
})
const { store: s, chat, models } = svc
const fail = () => assert.fail('No model calls allowed')
models.endpoint = models.reply = models.quota = models.deepBalance = fail
const errs = [],
  webfonts = new Set()
let browser, page
const prefix = 'test-artifacts/desktop85-'
const missing = '🥹🫡🫠🫣🤌🫶'
const extended = '🫨 🐦‍🔥 🏳️‍🌈 🇨🇳 🫶🏽 👩‍💻 ❤️ ☕'
const mine = missing + ' ' + extended
try {
  for (const id of ['a', 'b'])
    s.savePerson({
      id,
      name: id === 'a' ? '云朵' : '小河',
      avatar: id === 'a' ? 'bot4' : 'meme6',
      provider: 'local9',
      model: 'mock',
      talk: 0,
      prompt: '',
      topics: '',
      bio: '',
    })
  const g = s.createRoom({ name: '周末茶话会', members: ['a', 'b'], mode: 'pause' })
  const dm = s.createRoom({ kind: 'direct', members: ['a'], mode: 'pause' })
  s.addMessage(g, 'a', '今天见到彩虹啦！ ' + extended)
  s.addMessage(g, 'b', '送你六个表情 ' + missing)
  s.addMessage(dm, 'a', '只有这里能看见 🫶')
  s.read(g.id)
  s.read(dm.id)
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  page = await browser.newPage({ viewport: { width: 1420, height: 952 }, deviceScaleFactor: 1.5 })
  page.setDefaultTimeout(6600)
  await page.route('**/*', route => {
    const url = route.request().url()
    if (url.startsWith(svc.url + '/')) return route.continue()
    errs.push('nonlocal request')
    return route.abort()
  })
  page.on('pageerror', e => errs.push(e.message))
  page.on('response', r => {
    if (r.status() >= 400) errs.push([r.url().split('/').at(-1), r.status()])
    if (r.url().includes('noto-color-emoji')) webfonts.add(r.url())
  })
  const $ = sel => page.locator(sel)
  const title = name => page.getByTitle(name, { exact: true })
  const editor = $('.writingArea textarea')
  const panel = $('.emojis')
  const font = async () =>
    page.evaluate(async () => {
      await document.fonts.ready
      return [...document.fonts].some(f => f.family.includes('Noto Color Emoji') && f.status === 'loaded')
    })
  const detect = async (locator, chars) =>
    locator.evaluate((element, chars) => {
      const canvas = document.createElement('canvas')
      canvas.width = 230
      canvas.height = 80
      const c = canvas.getContext('2d', { willReadFrequently: true })
      c.font = '36px ' + getComputedStyle(element).fontFamily
      const glyph = s => {
        c.clearRect(0, 0, 230, 80)
        c.fillText(s, 10, 50)
        return canvas.toDataURL()
      }
      const nope = glyph(String.fromCodePoint(0x10ffff))
      const distinct = new Set()
      const fails = []
      for (const ch of chars) {
        const pixels = glyph(ch)
        if (pixels === nope || distinct.has(pixels)) fails.push(ch)
        distinct.add(pixels)
        const data = c.getImageData(0, 0, 230, 80).data
        let color = 0
        for (let i = 0; i < data.length; i += 4)
          if (
            data[i + 3] > 100 &&
            Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]) > 45
          )
            color++
        if (color < 8 && !['👀', '🐼', '🎵'].includes(ch)) fails.push(ch + ' monochrome')
      }
      return { distinct: distinct.size, fails }
    }, chars)
  await page.goto(svc.url + '/?room=' + g.id)
  await $('.bubble').last().waitFor()
  await title('表情').click()
  await panel.waitFor()
  assert.equal(await font(), true)
  const buttons = await panel.locator('button').allTextContents()
  assert.equal(buttons.length, 70)
  assert.deepEqual(await detect(panel.locator('button').first(), buttons), { distinct: 70, fails: [] })
  assert.deepEqual(await detect($('.bubble').last(), Array.from(missing)), { distinct: 6, fails: [] })
  assert.deepEqual(await detect(editor, Array.from(missing)), { distinct: 6, fails: [] })
  await panel.screenshot({ path: prefix + 'emoji.png' })
  await panel.getByText('🥹', { exact: true }).click()
  assert.equal(await editor.inputValue(), '🥹')
  for (const ch of Array.from(missing).slice(1)) {
    await title('表情').click()
    await panel.getByText(ch, { exact: true }).click()
  }
  assert.equal(await editor.inputValue(), missing)
  await editor.fill(mine)
  await editor.press('Enter')
  await $('.line.mine .bubble').filter({ hasText: missing }).waitFor()
  assert.equal(s.last(g.id).body, mine)
  assert.equal(await $('.line.mine .bubble').last().textContent(), mine)
  await $('.line.mine .bubble')
    .last()
    .screenshot({ path: prefix + 'message.png' })
  await title('查找聊天记录').click()
  await page.getByPlaceholder('搜索消息记录').fill('🫠')
  await $('.recordsList mark').first().waitFor()
  assert.deepEqual(await detect($('.recordsList mark').first(), Array.from(missing)), {
    distinct: 6,
    fails: [],
  })
  await title('关闭消息记录').click()
  assert.equal(notices.length, 0)
  assert.equal(await page.title(), 'Goodhell')
  await page.evaluate(() => {
    Object.defineProperty(document, 'hasFocus', { value: () => false, configurable: true })
    window.dispatchEvent(new Event('blur'))
  })
  // This background window remains visible, as with two non-overlapping Windows apps.
  const incoming = s.addMessage(g, 'a', '新的合成消息 🫣')
  chat.emit(g.id)
  await page.waitForFunction(() => document.title === 'Goodhell (1)')
  await $('.bubble').filter({ hasText: '新的合成消息' }).waitFor()
  await wait(260)
  assert(s.room(g.id).seen < incoming.seq)
  assert.deepEqual(notices, [[]])
  await page.evaluate(() => {
    delete document.hasFocus
    window.dispatchEvent(new Event('focus'))
  })
  await page.waitForFunction(() => document.title === 'Goodhell')
  assert.equal(s.room(g.id).seen, incoming.seq)
  now += 5000
  s.addMessage(dm, 'a', '私聊提醒 🫠')
  chat.emit(dm.id)
  await page.waitForFunction(() => document.title === 'Goodhell (1)')
  assert.deepEqual(notices, [[], []])
  await title('设置').click()
  const toggle = page.getByRole('switch', { name: '任务栏闪烁提醒' })
  await toggle.waitFor()
  assert.equal(await toggle.getAttribute('aria-checked'), 'true')
  assert.equal(await toggle.locator('span').evaluate(el => el.offsetWidth), 15)
  await $('.layer')
    .last()
    .screenshot({ path: prefix + 'settings.png' })
  await toggle.click()
  await page.locator('[aria-label="任务栏闪烁提醒"][aria-checked="false"]').waitFor()
  now += 5000
  s.addMessage(dm, 'a', '无声提醒 🫶')
  chat.emit(dm.id)
  await page.waitForFunction(() => document.title === 'Goodhell (2)')
  assert.equal(notices.length, 2)
  await page.reload()
  await title('设置').click()
  await page.locator('[aria-label="任务栏闪烁提醒"][aria-checked="false"]').waitFor()
  await toggle.click()
  await page.locator('[aria-label="任务栏闪烁提醒"][aria-checked="true"]').waitFor()
  assert.equal(notices.length, 2)
  await page.keyboard.press('Escape')
  await $('.roomRow').filter({ hasText: '无声提醒' }).click()
  await $('.bubble').filter({ hasText: '无声提醒' }).waitFor()
  await page.waitForFunction(() => document.title === 'Goodhell')
  assert.deepEqual(await detect($('.bubble').last(), Array.from(missing)), { distinct: 6, fails: [] })
  await page.setViewportSize({ width: 390, height: 830 })
  await title('表情').click()
  await panel.waitFor()
  assert.deepEqual(await detect(panel.locator('button').first(), buttons), { distinct: 70, fails: [] })
  assert(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  await panel.screenshot({ path: prefix + 'narrow.png' })
  await panel.getByText('🫶', { exact: true }).click()
  assert.equal(await editor.inputValue(), '🫶')
  await title('返回消息列表').click()
  await title('设置').click()
  await toggle.waitFor()
  assert(
    await toggle.evaluate(el => {
      const b = el.getBoundingClientRect()
      return b.left >= 0 && b.right <= innerWidth
    }),
  )
  await $('.layer')
    .last()
    .screenshot({ path: prefix + 'settings-narrow.png' })
  assert.equal(webfonts.size, 1)
  assert.deepEqual(errs, [])
  console.log(
    'PASS · Edge 1420/390 · 70 distinct color emoji, insertion, group, direct, search, reload, blur/read, title, settings persistence, local-only',
  )
} catch (err) {
  if (page) await page.screenshot({ path: prefix + 'error.png' }).catch(() => {})
  console.error(errs, err.message, err.stack?.split('\n').slice(-2))
  throw err
} finally {
  svc.close()
  await browser?.close()
}
