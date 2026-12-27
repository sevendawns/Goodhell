import { check, Notice } from '../store.mjs'
import { ActionLimit } from './policy.mjs'
import { isolated } from './process.mjs'
import { openTools } from './port.mjs'
import { openRelay } from './relay.mjs'
import { runCodex } from './app-server.mjs'
import { runACP } from './acp.mjs'
import { openNative } from './durable.mjs'
import { withGeminiCatalogRetry } from './gemini-model.mjs'

// The adapter owns a single native turn. Public messages only come from the
// MCP handler. Provider output, including internal reasoning, is never relayed
// to the room, persisted in the audit journal or used as an implicit reply.
export const registry = {
  codex: { name: 'Codex App Server', run: runCodex },
  agy: { name: 'Antigravity ACP', run: runACP },
  opencode: { name: 'OpenCode ACP', run: runACP },
}
export async function drive(ctx) {
  return ctx.adapter === 'agy' ? withGeminiCatalogRetry(ctx, attempt) : attempt(ctx)
}
async function attempt(ctx) {
  const adapter = registry[ctx.adapter]
  check(adapter && ctx.tools.length, '没有可用的原生适配器或工具。')
  const workspace = isolated(ctx.adapter === 'agy')
  let port, relay
  try {
    const native = await openNative(ctx, workspace)
    port = await openTools(ctx)
    const runtime = {
      ...ctx,
      ...workspace,
      port,
      native,
      ...(native && { cwd: native.cwd, agyRoot: native.agyRoot || workspace.agyRoot }),
    }
    if (ctx.adapter === 'opencode') runtime.relay = relay = await openRelay(runtime)
    const done = await adapter.run(runtime)
    if (relay?.blocked) throw relay.blocked
    check(!relay || ctx.probe || relay.count > 0, '原生程序没有经过获准的模型接口。')
    return done
  } catch (err) {
    if (ctx.signal.aborted) throw ctx.signal.reason
    if (relay?.blocked) throw relay.blocked
    if (
      ctx.studyAvailable &&
      /context_length_exceeded|context window (?:is )?(?:full|exceeded)|maximum context length|prompt is too long/i.test(
        err?.message || '',
      )
    )
      throw new ActionLimit('模型确认本段上下文已满，已保留操作回执。', 'context')
    if (
      ctx.studyAvailable &&
      /response still truncated|output token limit continuations/i.test(err?.message || '')
    )
      throw new ActionLimit('研究输出被截断，原生客户端未能完成续写。', 'output')
    if (ctx.studyAvailable && err instanceof Notice && err.message.startsWith('原生会话已断开'))
      throw new ActionLimit(adapter.name + ' 通信中断，原生进程意外退出。', 'transport')
    if (err instanceof Notice) throw err
    if (
      ctx.studyAvailable &&
      /(ECONNRESET|EPIPE|ETIMEDOUT|connection (?:closed|lost|reset)|socket hang up|transport closed|network error|broken pipe)/i.test(
        String(err?.code || '') + ' ' + String(err?.message || ''),
      )
    )
      throw new ActionLimit(adapter.name + ' 通信中断，已保留已有回执。', 'transport')
    ctx.trace?.('failure', err?.message?.slice(0, 220))
    throw new Notice(
      adapter.name +
        (relay?.count
          ? ' 执行中断，未取得正常结束标记。请查看最后的工具和费用回执。'
          : ' 连接失败。请检查账号、型号、额度及本机版本。'),
    )
  } finally {
    port?.close()
    relay?.close()
    await workspace.clean()
  }
}
