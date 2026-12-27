// This short-lived child gets bytes over IPC, never credentials, URLs or database paths.
// No browser viewer, script actions, external resources, system fonts or form execution.
import { fileURLToPath } from 'node:url'
import { getDocument, version, VerbosityLevel } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { createCanvas } from '@napi-rs/canvas'

const resource = name =>
  fileURLToPath(new URL('../../node_modules/pdfjs-dist/' + name + '/', import.meta.url)).replaceAll('\\', '/')
const clean = (s, n) =>
  typeof s === 'string'
    ? s
        .replace(/[\0-\x08\x0b-\x1f]/g, ' ')
        .trim()
        .slice(0, n)
    : ''
function lines(items) {
  const out = []
  let last,
    length = 0
  for (const item of items) {
    if (typeof item.str !== 'string') continue
    const word = clean(item.str, 80000)
    if ((length += word.length) > 80000) throw Error('limit')
    // Follow the PDF's text stream. Never infer columns or reconstruct formulas.
    if (last && out.length && !out.at(-1).endsWith('\n')) {
      const ydiff = Math.abs(last.transform[5] - item.transform[5])
      const gap = item.transform[4] - last.transform[4] - last.width
      if (ydiff > Math.max(2, last.height * 0.8)) out.push('\n')
      else if (/\s$/.test(last.str) || /^\s/.test(item.str) || gap > last.height * 0.13) out.push(' ')
    }
    if (word) out.push(word)
    if (item.hasEOL) out.push('\n')
    last = item
  }
  return out
    .join('')
    .replace(/[\t ]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

async function processDocument({ bytes, page, high }) {
  const loading = getDocument({
    data: new Uint8Array(bytes),
    disableAutoFetch: true,
    disableStream: true,
    disableRange: true,
    isEvalSupported: false,
    enableXfa: false,
    useSystemFonts: false,
    disableFontFace: true,
    verbosity: VerbosityLevel.ERRORS,
    maxImageSize: 12000000,
    canvasMaxAreaInBytes: 24000000,
    cMapUrl: resource('cmaps'),
    cMapPacked: true,
    standardFontDataUrl: resource('standard_fonts'),
    wasmUrl: resource('wasm'),
    iccUrl: resource('iccs'),
    stopAtErrors: true,
  })
  const doc = await loading.promise
  if (doc.numPages < 1 || doc.numPages > 300) throw Error('limit')
  if (page) {
    if (page > doc.numPages) throw Error('page')
    const p = await doc.getPage(page)
    const dims = p.getViewport({ scale: 1 })
    const viewport = p.getViewport({ scale: (high ? 2150 : 1480) / Math.max(dims.width, dims.height) })
    if (![viewport.width, viewport.height].every(v => Number.isFinite(v) && v >= 5 && v <= 2151))
      throw Error('page')
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height))
    await p.render({
      canvas,
      canvasContext: canvas.getContext('2d'),
      viewport,
      background: 'white',
      annotationMode: 0,
    }).promise
    const image = canvas.toBuffer('image/jpeg', high ? 92 : 85)
    if (image.byteLength > 2600000) throw Error('limit')
    return { page, image }
  }
  const { info } = await doc.getMetadata().catch(() => ({ info: {} }))
  const labels = await doc.getPageLabels().catch(() => null)
  const outline = []
  const scan = async (items, depth = 0) => {
    for (const o of items || []) {
      if (outline.length >= 120 || depth > 5) break
      try {
        const dest = typeof o.dest === 'string' ? await doc.getDestination(o.dest) : o.dest
        const idx = Number.isInteger(dest?.[0]) ? dest[0] : dest?.[0] ? await doc.getPageIndex(dest[0]) : -1
        if (idx >= 0 && idx < doc.numPages) outline.push({ title: clean(o.title, 160), page: idx + 1, depth })
      } catch {}
      if (o.items) await scan(o.items, depth + 1)
    }
  }
  await scan(await doc.getOutline().catch(() => []))
  let size = 0
  const pages = []
  for (let i = 1; i <= doc.numPages; i++) {
    const pg = await doc.getPage(i)
    let text = ''
    try {
      const parts = await pg.getTextContent()
      text = lines(parts.items)
    } catch (e) {
      if (e.message === 'limit') throw e
    }
    if ((size += text.length) > 2500000) throw Error('limit')
    pages.push({ page: i, label: clean(labels?.[i - 1], 32), text })
    pg.cleanup()
  }
  return {
    pages,
    outline,
    title: clean(info.Title, 480),
    authors: clean(info.Author, 500),
    parser: 'PDF.js ' + version,
  }
}
process.once('message', async input => {
  try {
    const result = await processDocument(input)
    process.send({ result }, () => process.exit(0))
  } catch (e) {
    const error =
      e?.name === 'PasswordException'
        ? '需要密码，请先提供有权阅读的未加密文件。'
        : e?.message === 'limit'
          ? '超出 PDF 限制。最多 300 页、250 万字符，请拆分后导入。'
          : input.page
            ? '该页无法渲染，可查看授权原件。'
            : 'PDF 无法解析。请检查文件是否完整。'
    process.send({ error }, () => process.exit(1))
  }
})
