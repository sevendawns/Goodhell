// A disposable, entirely local UI scenario with manually released model responses.
import { start } from '../server/main.mjs'
import { chromium } from 'playwright-core'
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { Notice } from '../server/store.mjs'
const service = await start({ dir: 'test-artifacts/window-' + Date.now(), port: 0 })
const s = service.store
const spec = [
  ['gemini', 'Gemini', 'agy', 'gemini-4-neon-high', 'ai-gemini'],
  ['gpt', 'GPT', 'codex', 'gpt-6.3-astra', 'ai-gpt'],
  ['deepseek', 'DeepSeek', 'deepseek', 'deepseek-flash', 'n5D'],
]
for (const [id, name, provider, model, avatar] of spec)
  s.savePerson({ id, name, provider, model, avatar, talk: 58, topics: '', prompt: '', bio: '' })
const room = s.createRoom({
  followups: 0,
  name: '一起看图',
  members: spec.map(m => m[0]),
  notice: '在这里分享有意思的东西。',
})
const pending = new Map()
service.models.reply = async (p, sys, user, signal, id, images) =>
  new Promise((done, fail) => {
    pending.set(p.id, { done, fail, images, user })
    signal.addEventListener('abort', () => fail(signal.reason))
  })
const browser = await chromium.launch({ channel: 'msedge', headless: true })
const page = await browser.newPage({ viewport: { width: 1418, height: 945 } })
page.setDefaultTimeout(7500)
const $ = q => page.locator(q)
const head = $('.layer:visible .layerHead')
const box = $('.layer:visible')
const button = (name, el = page) => el.getByRole('button', { name, exact: true })
const title = name => page.getByTitle(name, { exact: true })
const menu = name => page.getByRole('menuitem', { name, exact: true })
const warnings = []
page.on('pageerror', e => warnings.push(e.message))
page.on('response', res => {
  if (res.status() >= 400) warnings.push(res.status())
})
const snap = async tag => {
  await page.waitForTimeout(180)
  await page.screenshot({ path: 'test-artifacts/v3-' + tag + '.png' })
}
const bounds = async () => {
  await page.waitForTimeout(200)
  const b = await box.boundingBox()
  const viewport = page.viewportSize()
  assert(
    b && b.x >= 0 && b.y >= 0 && b.x + b.width <= viewport.width + 1 && b.y + b.height <= viewport.height + 1,
    JSON.stringify({ b, viewport }),
  )
  return b
}
const drag = async (x, y) => {
  const el = await head.boundingBox()
  const startX = el.x + Math.min(130, el.width / 2),
    startY = el.y + 20
  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(startX + x, startY + y, { steps: 12 })
  await page.mouse.up()
  return bounds()
}
const waitFor = async n => {
  for (let i = 0; i < 90 && pending.size !== n; i++) await page.waitForTimeout(50)
  assert.equal(pending.size, n)
}
const verifyHidden = async () => {
  assert.equal(await $('.writing,.inProgress,.toggleSamples').count(), 0)
  assert(!/正在输入|正在加载本地模型|旧版示例/.test(await $('body').innerText()))
}
const waitRead = n =>
  page.waitForFunction(
    n => [...document.querySelectorAll('.line.mine .readCount')].at(-1)?.textContent === n + ' 人已读',
    n,
  )
const escape = () => page.keyboard.press('Escape')
try {
  const pic = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 640
    canvas.height = 280
    const c = canvas.getContext('2d')
    c.fillStyle = '#ffffff'
    c.fillRect(0, 0, 640, 280)
    c.fillStyle = '#ee3434'
    c.beginPath()
    c.arc(134, 140, 90, 0, Math.PI * 2)
    c.fill()
    c.fillStyle = '#2268e6'
    c.fillRect(290, 63, 300, 154)
    c.fillStyle = 'white'
    c.font = 'bold 84px Arial'
    c.fillText('4300', 348, 170)
    return canvas.toDataURL('image/jpeg').split(',')[1]
  })
  const buffer = Buffer.from(pic, 'base64')
  const file = '/files/' + randomUUID() + '.jpg'
  writeFileSync(join(s.dir, file), buffer)
  const legacy = s.addMessage(room, 'me', '', file)
  await page.goto(service.url + '/?room=' + room.id, { waitUntil: 'networkidle' })
  await verifyHidden()
  assert.equal(await $('.roomRow').count(), 1)
  await title('新建').click()
  await menu('创建联系人').click()
  await box.waitFor()
  await box.getByPlaceholder('给这位朋友起个名字').fill('朋友')
  const center = await bounds()
  const after = await drag(190, -50)
  assert(Math.abs(after.x - center.x - 190) < 3 && Math.abs(after.y - Math.max(5, center.y - 50)) < 3)
  await snap('drag')
  await button('模型与发言', box).click()
  await bounds()
  await drag(-1400, -940)
  await page.setViewportSize({ width: 784, height: 604 })
  await bounds()
  await page.setViewportSize({ width: 1418, height: 945 })
  await head.dblclick({ position: { x: 49, y: 23 } })
  const reset = await bounds()
  assert(Math.abs(reset.x + reset.width / 2 - 709) < 2)
  await box.getByTitle('关闭', { exact: true }).click()
  await box.waitFor({ state: 'hidden' })
  await title('新建').click()
  await menu('创建群聊').click()
  const groupCenter = await bounds()
  const moved = await drag(126, 42)
  assert(moved.x - groupCenter.x > 123)
  await verifyHidden()
  assert.equal(await $('.options .personRow').count(), 3)
  await button('新建联系人', box).click()
  await bounds()
  await drag(-110, 40)
  await escape()
  assert.equal((await bounds()).x, moved.x)
  await escape()
  await $('.chatTitle').click()
  const pick = box.getByRole('combobox', { name: '每轮参与人数' })
  assert.equal(await pick.inputValue(), '0')
  await bounds()
  await drag(-185, 50)
  await snap('settings')
  await pick.selectOption('1')
  await button('保存', box).click()
  await box.waitFor({ state: 'hidden' })
  assert.equal(s.room(room.id).turns, 1)
  await $('.chatTitle').click()
  await pick.selectOption('0')
  await button('保存', box).click()
  await box.waitFor({ state: 'hidden' })
  assert.equal(s.room(room.id).turns, 0)
  console.log('Drag, recenter, viewport clamp, nesting and saved group controls passed')
  await button('重新发给 AI 看').click()
  await button('取消', box).click()
  assert.equal(pending.size, 0)
  await button('重新发给 AI 看').click()
  await button('重新发送', box).click()
  await waitFor(3)
  for (const entry of pending.values()) assert.deepEqual(entry.images, [file])
  assert.equal(s.message(room.id, legacy.seq).sharePic, 0)
  assert.equal(s.last(room.id).sharePic, 1)
  await $('.stop').click()
  await $('.stop').waitFor({ state: 'hidden' })
  pending.clear()
  assert.equal(s.history(room.id).at(-1).readCount, 0)
  s.removeMessage(room.id, legacy.seq)
  s.removeMessage(room.id, s.last(room.id).seq)
  await page.reload({ waitUntil: 'networkidle' })
  await $('.compose input[type=file]').setInputFiles({ name: 'test.jpg', mimeType: 'image/jpeg', buffer })
  await $('.upload img').waitFor()
  await $('.photoHint').waitFor()
  await $('.writingArea textarea').fill('图里画了什么？')
  await button('发送').click()
  await waitFor(3)
  await $('.stop').waitFor()
  await verifyHidden()
  await waitRead(0)
  for (const entry of pending.values()) assert.deepEqual(entry.images, [s.last(room.id).pic])
  const at = s.last(room.id).seq
  pending.get('deepseek').done('左边是红色圆形，右边蓝色矩形里写着 4300。')
  await waitRead(1)
  await $('.stop').waitFor()
  await verifyHidden()
  pending.get('gpt').done('白底、红圆、蓝色长方形，数字是白色的。')
  for (let i = 0; i < 60 && !pending.get('gpt').user.includes('【发送前提醒】'); i++)
    await page.waitForTimeout(20)
  assert.match(pending.get('gpt').user, /左边是红色圆形/)
  pending.get('gpt').done('白底、红圆、蓝色长方形，数字是白色的。')
  await waitRead(2)
  pending.get('gemini').done('{"message":""}')
  await waitRead(3)
  await $('.stop').waitFor({ state: 'hidden' })
  assert.equal(await $('.line').count(), 3)
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('.line:not(.mine) .readCount')].map(e => e.textContent).join() ===
      '2 人已读,1 人已读',
  )
  await snap('receipts')
  pending.clear()
  await page.reload({ waitUntil: 'networkidle' })
  await waitRead(3)
  await $('.line.mine .bubble').click({ button: 'right' })
  await menu('引用回复').click()
  await $('.writingArea textarea').fill('@deepseek 看一眼这个数字')
  await button('发送').click()
  await waitFor(3)
  for (const [id, x] of pending) {
    assert.deepEqual(x.images, [s.message(room.id, at).pic])
    if (id !== 'deepseek') {
      assert.match(x.user, /群内公开消息/)
      x.done('{"action":"listen","message":""}')
    }
  }
  pending.get('deepseek').fail(new Notice('测试错误'))
  await $('.problem').waitFor()
  await waitRead(2)
  pending.clear()
  await button('重试').click()
  await waitFor(1)
  pending.get('deepseek').done('4300')
  await waitRead(3)
  await $('.problem').waitFor({ state: 'hidden' })
  await page.setViewportSize({ width: 390, height: 844 })
  if (await $('.roomRow').isVisible()) await $('.roomRow').click()
  await $('.chatTitle').waitFor()
  await verifyHidden()
  await snap('phone')
  await $('.chatTitle').click()
  await bounds()
  await drag(300, -600)
  await bounds()
  await button('取消', box).click()
  await box.waitFor({ state: 'hidden' })
  // Simulate looking at earlier content while a new reply arrives.
  for (let i = 0; i < 20; i++) s.addMessage(room, i % 2 ? 'gpt' : 'deepseek', '早先的消息' + i)
  service.chat.stop(room.id)
  await page.getByText('早先的消息19', { exact: true }).waitFor()
  await page.waitForFunction(
    () => [...document.querySelectorAll('.line .readCount')].at(-1)?.textContent === '1 人已读',
  )
  await $('.history').evaluate(el => (el.scrollTop = 0))
  await $('.toBottom').waitFor()
  const unseen = s.addMessage(room, 'gemini', '滚动条下方的消息')
  service.chat.stop(room.id)
  await page.getByText('滚动条下方的消息', { exact: true }).waitFor()
  await page.waitForTimeout(350)
  assert(s.room(room.id).seen < unseen.seq)
  await $('.toBottom').click()
  await page.waitForFunction(
    () => [...document.querySelectorAll('.line .readCount')].at(-1)?.textContent === '1 人已读',
  )
  assert.equal(s.room(room.id).seen, unseen.seq)
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
  assert.deepEqual(warnings, [])
  console.log(
    'Attachment consent, cancellation, 0 → 1 → 2 → 3 live receipts, silence, @, retry, reload, narrow screen passed',
  )
} catch (e) {
  console.log('warnings', warnings)
  await snap('failure')
  throw e
} finally {
  await browser.close()
  service.close()
}
