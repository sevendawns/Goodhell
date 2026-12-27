// SVG is a familiar wire format for sketches. Interpret a closed subset as
// canvas operations. Never load an SVG document, external resource or font.
import { SaxesParser } from 'saxes'
import { check, Notice } from './store.mjs'

const shape = {
  svg: 'xmlns viewBox width height',
  title: '',
  g: '',
  rect: 'x y width height rx ry',
  circle: 'cx cy r',
  ellipse: 'cx cy rx ry',
  line: 'x1 y1 x2 y2',
  polyline: 'points',
  polygon: 'points',
  path: 'd',
  text: 'x y',
}
const common =
  'fill stroke stroke-width opacity stroke-linecap stroke-linejoin font-size font-weight text-anchor transform'
const number = (value, fallback, min = -10000, max = 10000) => {
  if (value == null && fallback !== undefined) return fallback
  check(
    typeof value === 'string' && /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value),
    '绘图尺寸请用数字。',
  )
  const n = Number(value)
  check(Number.isFinite(n) && n >= min && n <= max, '绘图尺寸超出范围。')
  return n
}
function numbers(value = '') {
  return value
    .trim()
    .split(/[\s,]+/)
    .map(v => number(v))
}
function parse(source) {
  check(
    source.length > 0 && source.length <= 12000 && !/<!|<\?/u.test(source),
    '请直接提供静态 svg，最多 12000 字符。',
  )
  const parser = new SaxesParser()
  const stack = []
  let root,
    count = 0
  parser.on('opentag', ({ name, attributes: attrs }) => {
    check(++count <= 180 && stack.length < 9, '绘图元素太多或嵌套太深。')
    const parent = stack.at(-1)
    check(
      Object.hasOwn(shape, name) &&
        (parent ? ['g', 'svg'].includes(parent.name) && name !== 'svg' : name === 'svg'),
      '请用 svg、g、基本图形、path 和 text，不支持脚本、外部资源或嵌入内容。',
    )
    const allowed = (common + ' ' + shape[name]).split(' ')
    for (const [k, v] of Object.entries(attrs)) {
      check(
        allowed.includes(k) && (k !== 'xmlns' || v === 'http://www.w3.org/2000/svg'),
        '只支持常用图形属性和纯色填充，不支持链接、样式表或事件。',
      )
    }
    const el = { name, attrs, children: [], text: '' }
    if (parent) parent.children.push(el)
    else root = el
    stack.push(el)
  })
  parser.on('text', value => {
    if (!value.trim()) return
    const el = stack.at(-1)
    check(el && ['text', 'title'].includes(el.name), '图中文字请放在 text 内。')
    el.text += value
    check(el.text.length <= 180, '请缩短图中单段文字。')
  })
  parser.on('closetag', () => stack.pop())
  parser.write(source).close()
  return root
}
function transform(ctx, value) {
  check(value.length <= 140, '图形变换过长。')
  let total = 0
  const rest = value.replace(/(translate|rotate|scale)\s*\(([^()]+)\)/g, (_, name, arg) => {
    const [x, y, z, ...more] = numbers(arg)
    check(
      ++total <= 3 && !more.length && (name === 'rotate' ? (y == null) === (z == null) : z == null),
      '绘图变换参数无效。',
    )
    if (name === 'translate') ctx.translate(x, y || 0)
    if (name === 'scale') {
      check(
        [x, y ?? x].every(n => Math.abs(n) >= 0.01 && Math.abs(n) <= 5),
        '请使用 0.01 至 5 倍缩放。',
      )
      ctx.scale(x, y ?? x)
    }
    if (name === 'rotate') {
      ctx.translate(y || 0, z || 0)
      ctx.rotate((x * Math.PI) / 180)
      ctx.translate(-(y || 0), -(z || 0))
    }
    return ''
  })
  check(!rest.replace(/[\s,]/g, ''), '仅支持 translate、rotate、scale。')
  const { a, b, c, d, e, f } = ctx.getTransform()
  check(
    [a, b, c, d].every(n => Math.abs(n) <= 64) && Math.abs(e) < 1e6 && Math.abs(f) < 1e6,
    '绘图超出画布范围。',
  )
}
function draw(el, ctx, Path2D, inherited, labels) {
  const { name, attrs: a, children, text } = el
  const fill = a.fill ?? inherited.fill,
    stroke = a.stroke ?? inherited.stroke
  const size = number(a['font-size'], inherited.size, 1, 200)
  const fontWeight = a['font-weight'] ?? inherited.fontWeight
  const align = a['text-anchor'] ?? inherited.align
  for (const color of [fill, stroke])
    check(
      /^(?:#[0-9a-f]{3,4}|#[0-9a-f]{6}|#[0-9a-f]{8}|[a-z]{1,24}|rgba?\([\d,.%\s]{3,40}\))$/i.test(color),
      '请用纯色，如 #2575ff。',
    )
  ctx.save()
  if (a.transform) transform(ctx, a.transform)
  if (fill !== 'none') ctx.fillStyle = fill
  if (stroke !== 'none') ctx.strokeStyle = stroke
  if (a['stroke-width']) ctx.lineWidth = number(a['stroke-width'], undefined, 0.01, 120)
  if (a.opacity) ctx.globalAlpha *= number(a.opacity, 1, 0, 1)
  if (['round', 'butt', 'square'].includes(a['stroke-linecap'])) ctx.lineCap = a['stroke-linecap']
  if (['round', 'bevel', 'miter'].includes(a['stroke-linejoin'])) ctx.lineJoin = a['stroke-linejoin']
  const x = number(a.x, 0),
    y = number(a.y, 0)
  if (name === 'svg' || name === 'g') {
    for (const child of children) draw(child, ctx, Path2D, { fill, stroke, size, fontWeight, align }, labels)
  } else if (name === 'text' || name === 'title') {
    if (text) labels.push(text)
    if (name === 'text') {
      ctx.font =
        (['bold', '600', '700', '800', '900'].includes(fontWeight) ? 'bold ' : '') +
        size +
        'px "Microsoft YaHei", sans-serif'
      ctx.textAlign = align === 'middle' ? 'center' : align === 'end' ? 'right' : 'left'
      if (fill !== 'none') ctx.fillText(text, x, y)
      if (stroke !== 'none') ctx.strokeText(text, x, y)
    }
  } else {
    let p = new Path2D()
    const positive = key => number(a[key], undefined, 0, 10000)
    if (name === 'rect') {
      const width = positive('width'),
        height = positive('height')
      p.roundRect(x, y, width, height, Math.min(number(a.rx ?? a.ry, 0, 0), width / 2, height / 2))
    }
    if (name === 'line') {
      p.moveTo(number(a.x1, 0), number(a.y1, 0))
      p.lineTo(number(a.x2, 0), number(a.y2, 0))
    }
    if (name === 'circle' || name === 'ellipse') {
      p.ellipse(
        number(a.cx, 0),
        number(a.cy, 0),
        positive(name === 'circle' ? 'r' : 'rx'),
        positive(name === 'circle' ? 'r' : 'ry'),
        0,
        0,
        Math.PI * 2,
      )
    }
    if (name === 'polygon' || name === 'polyline') {
      const points = numbers(a.points)
      check(points.length >= 4 && points.length <= 1200 && points.length % 2 === 0, '请提供成对的坐标。')
      p.moveTo(points[0], points[1])
      for (let i = 2; i < points.length; i += 2) p.lineTo(points[i], points[i + 1])
      if (name === 'polygon') p.closePath()
    }
    if (name === 'path') {
      const d = a.d || ''
      check(/^\s*m[\s\d.,+\-MmLlHhVvZzCcSsQqTtAa]+$/i.test(d) && d.length <= 6000, '路径数据无效。')
      for (const v of d.match(/[-+]?(?:\d+\.?\d*|\.\d+)/g) || []) number(v)
      p = new Path2D(d)
    }
    if (fill !== 'none' && name !== 'line') ctx.fill(p)
    if (stroke !== 'none') ctx.stroke(p)
  }
  ctx.restore()
}
export function sketch(source, { createCanvas, Path2D }) {
  try {
    const tree = parse(source)
    const a = tree.attrs
    const dims = a.viewBox ? numbers(a.viewBox) : [0, 0, number(a.width, 800), number(a.height, 500)]
    const [x, y, w, h] = dims
    check(
      dims.length === 4 && w >= 24 && h >= 24 && w / h >= 0.25 && w / h <= 4,
      '请指定有效 viewBox，宽高比限 1:4 至 4:1。',
    )
    const scale = Math.min(1200 / Math.max(w, h), 4)
    const canvas = createCanvas(Math.ceil(w * scale), Math.ceil(h * scale))
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.scale(scale, scale)
    ctx.translate(-x, -y)
    const labels = []
    draw(tree, ctx, Path2D, { fill: '#000', stroke: 'none', size: 16 }, labels)
    // Reject off-canvas, transparent and title-only drawings as well as empty documents.
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    check(
      new Uint32Array(pixels.buffer, pixels.byteOffset, pixels.length / 4).some(
        pixel => pixel !== 0xffffffff,
      ),
      '画布上没有可见内容，请检查坐标和颜色。',
    )
    return { canvas, alt: ['手绘图', ...labels].join(' ').slice(0, 240) }
  } catch (error) {
    if (error instanceof Notice) throw error
    throw new Notice('无法绘制，请检查静态 svg 的标签、尺寸和路径。')
  }
}
