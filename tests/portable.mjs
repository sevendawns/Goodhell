// Run with an extracted ZIP's own runtime. Refuse to touch a populated installation.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'

const dir = realpathSync(process.argv[2])
const load = file => import(pathToFileURL(join(dir, file)))
const version = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version
assert.equal(realpathSync(process.execPath), realpathSync(join(dir, 'runtime/node/node.exe')))
for (const key of [
  '.git',
  '.run',
  'data',
  'vendor/siwc',
  'test-artifacts',
  'node_modules/vite',
  'runtime/research',
])
  assert(!existsSync(join(dir, key)), key)
for (const key of [
  'Goodhell.exe',
  'runtime/node/LICENSE',
  'licenses/npm-packages.txt',
  'vendor/WebView2/WebView2Loader.dll',
])
  assert(existsSync(join(dir, key)), key)
const { start } = await load('server/main.mjs')
const { experiment } = await load('server/experiment.mjs')
const { makePicture } = await load('server/pictures.mjs')
const { embed } = await load('server/embeddings.mjs')
const service = await start({
  dir: join(dir, 'test-artifacts', 'temporary-profile'),
  port: 0,
  idleTimer: false,
  researchTimer: false,
  semantic: false,
})
const { url } = service
let browser
try {
  const requests = []
  const check = (path, headers = {}) => fetch(url + path, { headers })
  assert.equal((await (await check('/health')).json()).version, version)
  assert.equal((await check('/api/state')).status, 403)
  const state = await (await check('/api/state', { 'X-Weizuo': '1' })).json()
  assert.deepEqual(
    state.people.map(p => p.id),
    ['me'],
  )
  assert.deepEqual(state.rooms, [])
  assert(!state.models.siwc)
  const reply = await experiment('print(6*7)')
  assert(reply.ok && reply.body.trim() === '42')
  assert((await makePicture({ source: 'bot1', content: '你好' })).bytes.length > 2048)
  if (existsSync(join(dir, 'runtime/bge-small-zh/model_quantized.onnx'))) {
    const [v] = await embed(['独立检查便携版的 CPU 编码器'])
    assert.equal(v.length, 512)
    assert(v.every(Number.isFinite))
    console.log('CPU embeddings OK')
  } else {
    await assert.rejects(embed(['example']), /本地语义模型暂不可用/)
    console.log('Optional embedding model absent, clean fallback OK')
  }
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const page = await browser.newPage({ locale: 'zh-CN' })
  page.setDefaultTimeout(7000)
  page.on('pageerror', e => requests.push(e.message))
  page.on('response', r => {
    if (r.status() >= 400) requests.push(r.status() + ' ' + r.url())
  })
  await page.route('**/*', r => (new URL(r.request().url()).origin === url ? r.continue() : r.abort()))
  await page.goto(url, { waitUntil: 'networkidle' })
  await page.getByText('创建联系人', { exact: true }).first().waitFor()
  await page.getByTitle('研究室', { exact: true }).click()
  await page.getByRole('button', { name: '创建研究室', exact: true }).waitFor()
  assert.deepEqual(requests, [])
  console.log(
    'Goodhell',
    version,
    process.version,
    'empty profile, loopback, QuickJS, stickers, Edge and lab OK',
  )
} finally {
  await browser?.close()
  await service.close()
}
