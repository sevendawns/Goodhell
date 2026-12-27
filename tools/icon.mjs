// Render our vector app mark at standard Windows icon resolutions.
import { chromium } from 'playwright-core'
import { readFileSync, writeFileSync } from 'node:fs'
const src = readFileSync(new URL('../public/logo.svg', import.meta.url), 'base64')
const browser = await chromium.launch({ channel: 'msedge', headless: true })
try {
  const page = await browser.newPage()
  const sizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]
  const directory = Buffer.alloc(6 + 16 * sizes.length)
  directory.writeUInt16LE(1, 2)
  directory.writeUInt16LE(sizes.length, 4)
  const frames = [directory]
  let offset = directory.length
  for (const [n, size] of sizes.entries()) {
    const base64 = await page.evaluate(
      async ({ src, size }) => {
        const image = new Image()
        image.src = 'data:image/svg+xml;base64,' + src
        await image.decode()
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = size
        canvas.getContext('2d').drawImage(image, 0, 0, size, size)
        return canvas.toDataURL('image/png').split(',').at(-1)
      },
      { src, size },
    )
    const png = Buffer.from(base64, 'base64')
    const at = 6 + n * 16
    directory[at] = directory[at + 1] = size % 256
    directory.writeUInt16LE(1, at + 4)
    directory.writeUInt16LE(32, at + 6)
    directory.writeUInt32LE(png.length, at + 8)
    directory.writeUInt32LE(offset, at + 12)
    offset += png.length
    frames.push(png)
  }
  writeFileSync(new URL('../public/goodhell.ico', import.meta.url), Buffer.concat(frames))
  console.log('Goodhell.ico', sizes.length, 'sizes', offset, 'bytes')
} finally {
  await browser.close()
}
