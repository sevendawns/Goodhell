import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Notice, check } from './store.mjs'
import { runACP } from './harness/acp.mjs'
import { isolated } from './harness/process.mjs'
import { withGeminiCatalogRetry } from './harness/gemini-model.mjs'

export function filesFor(dir, images) {
  check(images.length <= 2, '一条消息最多可附带两张图片。')
  return images.map(file => {
    check(/^\/files\/[0-9a-f-]{36}\.jpg$/.test(file), '图片路径无效。')
    const path = join(dir, file)
    const stat = lstatSync(path, { throwIfNoEntry: false })
    check(stat?.isFile() && stat.size <= 3750000, '找不到原图，请重新选择图片。')
    return { path, data: readFileSync(path).toString('base64') }
  })
}
export function acceptsImages({ provider, model }) {
  if (['codex', 'agy', 'local9', 'anthropic', 'gemini', 'openai'].includes(provider)) return true
  return provider === 'deepseek' && ['deepseek-flash', 'deepseek-v4-flash-vision-exp'].includes(model)
}
export function contentFor(provider, user, images) {
  if (!images.length) return user
  const text = { type: 'text', text: user }
  if (provider === 'anthropic')
    return [
      ...images.map(({ data }) => ({
        type: 'image',
        source: { type: 'base64', media_type: 'image/jpeg', data },
      })),
      text,
    ]
  return [
    text,
    ...images.map(({ data }) => ({
      type: 'image_url',
      image_url: { url: 'data:image/jpeg;base64,' + data },
    })),
  ]
}

// The light image client shares ACP model selection with native Antigravity but
// has no MCP endpoint, host tools, terminal or filesystem capabilities.
export function geminiImages({ dir, model, text, images, signal, bill, usage }) {
  return withGeminiCatalogRetry({ model, prompt: text, images, signal, bill, usage }, async ctx => {
    const isolatedSession = isolated(true)
    try {
      return await runACP({
        ...ctx,
        ...isolatedSession,
        provider: 'agy',
        cwd: dir,
        imageOnly: true,
        tools: [],
      })
    } catch (e) {
      signal.throwIfAborted()
      if (e instanceof Notice) throw e
      throw new Notice('所选模型未能处理这张图片。请检查订阅额度、型号和 Antigravity 连接。')
    } finally {
      await isolatedSession.clean()
    }
  })
}
