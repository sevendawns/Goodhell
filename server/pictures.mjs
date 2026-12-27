import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync, unlinkSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import portraits from '../src/avatars.json' with { type: 'json' }
import { Notice, check } from './store.mjs'
import { sketch } from './sketch.mjs'

// Only built-in atlases are decoded. An argument is never a filename or URL.
const sprites = {
  meme: new URL('../public/goodhell-memes.png', import.meta.url),
  bot: new URL('../public/goodhell-ai.png', import.meta.url),
}
const sheets = new Map()
export const stickerIndex = Object.keys(sprites)
  .map(key => key + '1 至 ' + key + '16 依次是' + portraits[key].join('、'))
  .join('。')
const font = (size, bold = false) => (bold ? 'bold ' : '') + size + 'px "Microsoft YaHei", sans-serif'
const short = (s, length) => Array.from(s).length <= length

async function sticker(match, content, { createCanvas, loadImage }) {
  const [, key, id] = match
  check(short(content, 28) && content.split('\n').length <= 2, '表情配字最多 28 字、两行。')
  if (!sheets.has(key)) sheets.set(key, loadImage(readFileSync(sprites[key])))
  const img = await sheets.get(key)
  const i = Number(id) - 1
  const row = Math.floor(i / 4),
    col = i % 4
  const c = createCanvas(512, 512),
    ctx = c.getContext('2d')
  const step = img.width / 4
  ctx.drawImage(img, col * step + 3, row * step + 3, step - 6, step - 6, 0, 0, c.width, c.height)
  if (content) {
    const lines = content.split('\n').filter(Boolean)
    if (lines.length === 1 && Array.from(content).length > 11) {
      const chars = Array.from(content)
      const half = Math.ceil(chars.length / 2)
      lines.splice(0, 1, chars.slice(0, half).join(''), chars.slice(half).join(''))
    }
    const measure = () => {
      return Math.max(...lines.map(text => ctx.measureText(text).width))
    }
    let size = 70
    ctx.font = font(size, true)
    while (size > 24 && measure() > 464) ctx.font = font(--size, true)
    const shade = ctx.createLinearGradient(0, 465 - lines.length * (size + 12), 0, 512)
    shade.addColorStop(0, 'rgba(7,10,20,0)')
    shade.addColorStop(1, 'rgba(7,10,20,0.56)')
    ctx.fillStyle = shade
    ctx.fillRect(0, 0, 512, 512)
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.strokeStyle = 'rgba(10,16,26,0.94)'
    ctx.lineWidth = Math.max(5, size * 0.13)
    ctx.lineJoin = 'round'
    ctx.fillStyle = '#ffffff'
    lines.forEach((line, n) => {
      const y = 479 - size / 2 - (lines.length - 1 - n) * (size + 10)
      ctx.strokeText(line, 256, y, 464)
      ctx.fillText(line, 256, y, 464)
    })
  }
  return { canvas: c, alt: ['表情', portraits[key][i], content].filter(Boolean).join(' ') }
}

function chart(kind, content, { createCanvas }) {
  const [title, ...rows] = content
    .split(/\r?\n/)
    .map(s => s.trim())
    .filter(Boolean)
  check(
    title && short(title, 42) && rows.length >= 2 && rows.length <= 12,
    '首行写标题，之后每行写标签和数值，共 2 至 12 行数据。',
  )
  const data = rows.map(row => {
    const pair = row.match(/^(.+?)(?:[\s,:，：]+)([-+]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)$/i)
    check(
      pair &&
        short(pair[1], 14) &&
        pair[2].length <= 15 &&
        Number.isFinite(Number(pair[2])) &&
        Math.abs(Number(pair[2])) <= 1e12 &&
        (Number(pair[2]) === 0 ? !/[1-9]/.test(pair[2].split(/e/i)[0]) : Math.abs(Number(pair[2])) >= 1e-9),
      '每行格式为「标签 数值」，标签不超过 14 字。单位请写在标题里。',
    )
    return { label: pair[1], raw: pair[2], y: Number(pair[2]) }
  })
  const canvas = createCanvas(1200, 720),
    ctx = canvas.getContext('2d')
  const values = data.map(v => v.y)
  const bar = kind === 'bar'
  const low = Math.min(0, ...values),
    high = Math.max(0, ...values)
  const span = high - low || 1
  const unit = 10 ** Math.floor(Math.log10(span / 4))
  const step = [1, 2, 2.5, 5, 10].map(n => n * unit).find(n => n >= span / 4) || 10 * unit
  const base = Math.floor(low / step),
    top = Math.ceil((high || (!low ? 1 : 0)) / step)
  const left = 144,
    right = 1144,
    bottom = 573
  const grid = n => bottom - ((bottom - 169) * (n - base)) / (top - base)
  const dy = y => grid(y / step)
  const pitch = (right - left) / data.length,
    dx = i => left + pitch * (i + 0.5)
  const y0 = dy(0)
  ctx.fillStyle = '#fafbfd'
  ctx.fillRect(0, 0, 1200, 720)
  ctx.textBaseline = 'middle'
  ctx.fillStyle = '#4669ba'
  ctx.font = font(21, true)
  ctx.fillText(bar ? '柱状图' : '折线图', 62, 40)
  ctx.textAlign = 'right'
  ctx.fillStyle = '#6b7f99'
  ctx.font = font(20)
  ctx.fillText('Goodhell', 1134, 40)
  ctx.textAlign = 'left'
  ctx.font = font(37, true)
  ctx.fillStyle = '#112e50'
  ctx.fillText(title, 60, 94, 1084)
  for (let n = base; n <= top; n++) {
    const y = grid(n)
    ctx.strokeStyle = n === 0 ? '#97aeca' : '#dce4f1'
    ctx.lineWidth = n === 0 ? 2 : 1.6
    ctx.beginPath()
    ctx.moveTo(left, y)
    ctx.lineTo(right, y)
    ctx.stroke()
    ctx.fillStyle = '#647894'
    ctx.font = font(20)
    ctx.textAlign = 'right'
    ctx.fillText(String(Number((n * step).toPrecision(6))), left - 19, y, 109)
  }
  if (!bar) {
    ctx.beginPath()
    data.forEach(({ y }, i) => (i ? ctx.lineTo(dx(i), dy(y)) : ctx.moveTo(dx(i), dy(y))))
    ctx.strokeStyle = '#346de0'
    ctx.lineWidth = 5
    ctx.lineJoin = 'round'
    ctx.stroke()
  }
  for (const [i, item] of data.entries()) {
    const { label, raw, y: value } = item
    const x = dx(i),
      y = dy(value)
    if (bar) {
      const width = Math.min(pitch * 0.55, 113)
      const gr = ctx.createLinearGradient(0, y, 0, y0 === y ? y0 + 1 : y0)
      gr.addColorStop(0, value < 0 ? '#df6e4c' : '#326bd8')
      gr.addColorStop(1, value < 0 ? '#f9af82' : '#76afff')
      ctx.fillStyle = gr
      ctx.beginPath()
      const radius = Math.min(10, Math.abs(y - y0) / 2)
      ctx.roundRect(
        x - width / 2,
        Math.min(y, y0),
        width,
        Math.abs(y - y0),
        value >= 0 ? [radius, radius, 0, 0] : [0, 0, radius, radius],
      )
      ctx.fill()
    } else {
      ctx.beginPath()
      ctx.arc(x, y, 9, 0, Math.PI * 2)
      ctx.fillStyle = '#326bd8'
      ctx.fill()
      ctx.lineWidth = 3
      ctx.strokeStyle = 'white'
      ctx.stroke()
    }
    ctx.fillStyle = '#173a68'
    ctx.font = font(24, true)
    ctx.textAlign = 'center'
    ctx.fillText(raw, x, y + (value < 0 ? 26 : -26), pitch - 9)
    ctx.fillStyle = '#4b6384'
    ctx.font = font(22)
    const chars = Array.from(label)
    if (ctx.measureText(label).width > pitch - 8) {
      const half = Math.ceil(chars.length / 2)
      ctx.fillText(chars.slice(0, half).join(''), x, 639, pitch - 7)
      ctx.fillText(chars.slice(half).join(''), x, 669, pitch - 7)
    } else ctx.fillText(label, x, 643, pitch - 7)
  }
  return { canvas, alt: [bar ? '柱状图' : '折线图', title, ...rows].join(' ').slice(0, 420) }
}

export function mayReuse(room, line) {
  return !!(
    line &&
    line.room === room.id &&
    line.pic &&
    line.sharePic &&
    /^\/files\/[0-9a-f-]{36}\.jpg$/.test(line.pic) &&
    room.members.every(id => line.seq > room.joined[id])
  )
}
export async function makePicture({ store, room, seen, source, content = '', privateSend = false }) {
  check(
    typeof source === 'string' &&
      source.length <= 32 &&
      typeof content === 'string' &&
      content.length <= 12000,
    '图片参数无效。',
  )
  source = source.trim()
  content = content.trim()
  check(
    !/[\u0000-\u0008\u000b-\u001f\u007f]/u.test(content.replace(/\r\n/g, '\n')),
    '图片内容含不可显示的控制字符。',
  )
  const key = source + '\n' + content
  if (/^#[1-9]\d{0,15}$/.test(source)) {
    const seq = Number(source.slice(1))
    const original =
      !privateSend && !content && seen?.has(seq) && Number.isSafeInteger(seq) && store.message(room.id, seq)
    check(mayReuse(room, original), '只能转发当前会话中已见、已共享且所有当前成员都有权查看的图片。')
    const file = lstatSync(join(store.dir, original.pic), { throwIfNoEntry: false })
    check(file?.isFile() && file.size <= 3750000, '原图不可用。')
    return {
      pic: original.pic,
      alt: original.picAlt || '转发的图片',
      key: 'copy:' + original.pic,
      origin: { room: room.id, seq },
    }
  }
  const match = source.match(/^(meme|bot)([1-9]|1[0-6])$/)
  check(
    match || ['svg', 'bar', 'line'].includes(source),
    '请使用表情编号、svg、bar、line 或本会话的 #消息序号。不能使用文件路径或网址。',
  )
  try {
    const api = await import('@napi-rs/canvas')
    const { canvas, alt } = match
      ? await sticker(match, content, api)
      : source === 'svg'
        ? sketch(content, api)
        : chart(source, content, api)
    const bytes = canvas.toBuffer('image/jpeg', 91)
    check(bytes.length > 200 && bytes.length <= 700000, '图片过于复杂，请简化后再试。')
    return { bytes, alt, key }
  } catch (error) {
    if (error instanceof Notice) throw error
    throw new Notice('本机绘图失败，请检查绘图内容或本机图形组件。')
  }
}

// Publish an already-rendered JPEG only inside a synchronous database write.
// The callback must not await or notify clients until the transaction commits.
export function storePicture(store, picture, commit) {
  if (!picture) return commit('', '')
  if (picture.pic) {
    const room = store.room(picture.origin.room)
    const fresh = room && store.message(room.id, picture.origin.seq)
    check(fresh && fresh.pic === picture.pic && mayReuse(room, fresh), '转发权限已变更或原图已撤回。')
    return commit(picture.pic, picture.alt)
  }
  const folder = join(store.dir, 'files')
  check(lstatSync(folder).isDirectory(), '图片目录不可用。')
  const pic = '/files/' + randomUUID() + '.jpg'
  const path = join(store.dir, pic)
  writeFileSync(path, picture.bytes, { flag: 'wx' })
  try {
    return commit(pic, picture.alt)
  } catch (e) {
    try {
      unlinkSync(path)
    } catch {}
    throw e
  }
}
