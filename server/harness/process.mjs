import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, lstatSync, realpathSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, dirname, basename } from 'node:path'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { check, Notice } from '../store.mjs'
import { codexExe } from '../codex.mjs'

const local = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
export const binaries = {
  codex: codexExe,
  agy: join(local, 'agy', 'bin', 'agy.exe'),
  opencode: [
    join(local, 'Programs', 'ai.opencode.desktop', 'opencode-cli.exe'),
    join(homedir(), '.opencode', 'bin', 'opencode.exe'),
    join(
      process.env.APPDATA || homedir(),
      'npm',
      'node_modules',
      'opencode-windows-x64',
      'bin',
      'opencode.exe',
    ),
  ].find(p => existsSync(p)),
}

export function isolated(agency = false) {
  const dirs = []
  const create = parent => {
    const base = realpathSync(parent)
    const dir = mkdtempSync(join(base, 'goodhell-run-'))
    dirs.push({ dir, base })
    return dir
  }
  const root = create(tmpdir())
  const cwd = join(root, 'empty')
  mkdirSync(cwd)
  // agy resolves this flag under ~/.gemini. The official account stays in
  // the client. Conversation storage and MCP catalogs are unique per run.
  const agyRoot = agency ? create(join(homedir(), '.gemini')) : null
  async function clean() {
    await Promise.all(
      dirs.map(async ({ dir, base }) => {
        if (
          dirname(dir) !== base ||
          !/^goodhell-run-[\w-]{6}$/.test(basename(dir)) ||
          !lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() ||
          realpathSync(dir) !== dir
        )
          return
        for (const ms of [60, 250, 800, 1500, 3000]) {
          await delay(ms)
          try {
            await rm(dir, { force: true, recursive: true, maxRetries: 2, retryDelay: 90 })
            return
          } catch {}
        }
        console.warn('Goodhell 未能清理一个仍被占用的临时会话目录。', basename(dir))
      }),
    )
  }
  return { root, cwd, agyRoot, clean }
}

export async function runChild({ binary, args, env, cwd, signal, trace }, work) {
  signal.throwIfAborted()
  check(binary && existsSync(binary), '本机没有找到所选的原生工具。')
  const child = spawn(binary, args, { env, cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  child.stderr.resume()
  child.stdin.on('error', () => {})
  let interrupt
  const abort = () => {
    try {
      interrupt?.()
    } catch {}
  }
  let rejectAbort
  const stopped = new Promise((_, reject) => {
    rejectAbort = reject
  })
  const cancel = () => {
    abort()
    rejectAbort(signal.reason)
  }
  signal.addEventListener('abort', cancel, { once: true })
  const failed = new Promise((_, reject) => {
    child.once('error', () => reject(new Notice('无法启动所选的原生工具。')))
    child.once('exit', () => reject(new Notice('原生会话已断开，请检查本机安装和账号。')))
  })
  try {
    signal.throwIfAborted()
    return await Promise.race([
      stopped,
      failed,
      Promise.resolve().then(() =>
        work(child, fn => {
          interrupt = fn
        }),
      ),
    ])
  } finally {
    signal.removeEventListener('abort', cancel)
    child.stdin.end()
    if (child.exitCode === null && child.signalCode === null) {
      await Promise.race([once(child, 'exit').catch(() => {}), delay(1200, undefined, { ref: false })])
      if (child.exitCode === null && child.signalCode === null) child.kill()
    }
  }
}
