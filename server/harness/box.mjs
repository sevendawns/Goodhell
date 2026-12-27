// Only use executables already installed on this computer. All user code
// (including Git/dataset hooks) runs in the job, never in the Goodhell host.
import { spawn } from 'node:child_process'
import { join, resolve, dirname, sep } from 'node:path'
import { existsSync, readFileSync, statfsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { WebSocketServer } from 'ws'
import { kit, helper } from '../lab/files.mjs'
import { check, Notice } from '../store.mjs'

const powershell = join(
  process.env.SystemRoot || 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe',
)
// Windows 10 PowerShell cannot initialise the whole drive inside an
// AppContainer. Expose the already-authorized current directory as Lab:\.
const prelude = String.raw`[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); New-PSDrive -Name Lab -PSProvider FileSystem -Root ([IO.Directory]::GetCurrentDirectory()) | Out-Null; Set-Location Lab:\; `
export const engines = {
  powershell,
  python: join(kit, 'python', 'python.exe'),
  node: join(kit, 'node.exe'),
  codex: join(kit, 'codex.exe'),
}
export function auditNative(c, tool, status, summary = '') {
  if (!c?.study || !c.run || c.store.closed) return
  c.store.run(
    'INSERT INTO lab_execution(run,tool,status,summary,created) VALUES(?,?,?,?,?)',
    c.run,
    tool,
    status,
    String(summary).slice(0, 200),
    Date.now(),
  )
}
const clean = s =>
  s
    .replace(/^.*InitializeDefaultDrives.*\r?\n/gm, '')
    .replace(/^Failed to find real location of .*python\.exe\r?\n?/gim, '')
function launch(d, engine, args, signal) {
  signal.throwIfAborted()
  d.guard()
  const binary = engines[engine]
  check(
    process.platform === 'win32' && typeof binary === 'string' && existsSync(binary),
    '当前电脑缺少指定的隔离工具。',
  )
  const env = {
    SystemRoot: process.env.SystemRoot,
    WINDIR: process.env.SystemRoot,
    GH_READ_SHARED: d.shared || '',
    GH_CANCEL: randomBytes(16).toString('hex'),
  }
  const child = spawn(helper, [String(process.pid), d.sid, d.cwd, kit, binary, ...args], {
    env,
    cwd: dirname(helper),
    stdio: 'pipe',
    windowsHide: true,
  })
  child.stdin.on('error', () => {})
  let kill
  const abort = () => {
    if (child.exitCode != null || child.killed || kill) return
    // Kill the whole job, while letting the launcher release its profile.
    const ask = spawn(helper, ['--cancel', env.GH_CANCEL], {
      env,
      cwd: dirname(helper),
      stdio: 'ignore',
      windowsHide: true,
    })
    ask.on('error', () => {})
    kill = setTimeout(() => {
      if (child.exitCode == null && !child.killed) child.kill()
    }, 1700).unref()
  }
  child.stopJob = abort
  signal.addEventListener('abort', abort, { once: true })
  child.once('close', () => {
    clearTimeout(kill)
    signal.removeEventListener('abort', abort)
  })
  return child
}
// Short-lived disk watcher complements the hard memory, process and CPU limits
// in the OS job. Never follow a reparse point to account for another project.
export function watchDesk(c) {
  const d = c.desk
  if (!d) return () => {}
  const free = () => {
    const x = statfsSync(d.cwd)
    return x.bavail * x.bsize
  }
  const start = free()
  const tick = setInterval(() => {
    try {
      d.guard()
      if (start - free() > 2048 * 1024 ** 2) throw new Notice('工作盘在本段减少超过 2 GB，请检查大文件。')
    } catch (e) {
      c.terminate?.(e)
    }
  }, 1200).unref()
  return () => clearInterval(tick)
}
export async function runProgram(c, args) {
  const { desk: d, signal } = c
  d.guard()
  const engine = args.engine || 'powershell'
  const argv =
    engine === 'powershell'
      ? ['-NoProfile', '-NonInteractive', '-NoLogo', '-Command', prelude + args.code]
      : [engine === 'node' ? '-e' : '-c', args.code]
  const before = Date.now()
  const stop = AbortSignal.timeout(
    Math.max(100, Math.min((args.seconds || 3600) * 1000, c.deadline - before - 200)),
  )
  const scope = AbortSignal.any([signal, stop])
  const child = launch(d, engine, argv, scope)
  child.stdin.end()
  const output = [],
    errors = []
  let received = 0,
    clipped = false
  for (const [stream, buffers] of [
    [child.stdout, output],
    [child.stderr, errors],
  ])
    stream.on('data', b => {
      if (received < 64000) buffers.push(b.subarray(0, 64000 - received))
      received += b.length
      if (received > 64000) clipped = true
    })
  let code
  try {
    ;[code] = await once(child, 'close')
  } catch {
    throw new Notice('无法启动隔离进程。')
  }
  signal.throwIfAborted()
  d.guard()
  const ms = Date.now() - before
  auditNative(
    c,
    engine,
    code === 0 ? 'ok' : 'error',
    stop.aborted ? '超时' : '退出码 ' + code + ' · ' + ms + ' ms',
  )
  if (stop.aborted) throw new Notice('本次命令超时，整个进程树已终止。文件保留。')
  const stdout = clean(Buffer.concat(output).toString()),
    stderr = clean(Buffer.concat(errors).toString())
  check(code !== 125 || !stderr.includes('ResearchBox '), 'Windows 隔离进程未能启动，未在系统中直接执行。')
  return {
    engine,
    exit: code,
    success: code === 0,
    ...(code !== 0 && { ok: false, error: '程序未正常退出，请核对退出码和错误输出。' }),
    stdout: stdout.slice(0, 9000),
    stderr: stderr.slice(0, 3000),
    truncated: clipped || stdout.length > 9000 || stderr.length > 3000,
    ms,
  }
}
export function kitVersion() {
  return JSON.parse(readFileSync(join(kit, 'ready.json'), 'utf8')).codex
}

// Codex App Server speaks WebSocket, codex exec-server supports stdio. The
// socket belongs to the owner process. The executor itself has NO network
// capability, loopback included. No proxy, agent credentials or host env.
export async function codexEnvironment(c, signal) {
  const d = c.desk
  d.guard()
  const token = randomBytes(32).toString('hex')
  const environmentId = 'gh-' + randomBytes(8).toString('hex')
  let peer,
    child,
    closed = false
  const server = new WebSocketServer({
    port: 0,
    host: '127.0.0.1',
    maxPayload: 16 * 1024 ** 2,
    perMessageDeflate: false,
    verifyClient: ({ req }) => {
      const auth = Buffer.from(req.headers.authorization || '')
      const wanted = Buffer.from('Bearer ' + token)
      return (
        !closed &&
        !peer &&
        !req.headers.origin &&
        req.socket.remoteAddress === '127.0.0.1' &&
        req.headers.host === '127.0.0.1:' + server.address().port &&
        auth.length === wanted.length &&
        timingSafeEqual(auth, wanted)
      )
    },
  })
  const stop = () => {
    if (closed) return
    closed = true
    signal.removeEventListener('abort', stop)
    peer?.terminate()
    server.close()
    if (child && child.exitCode === null) {
      child.stdin.end()
      if (signal.aborted) child.stopJob()
      else
        setTimeout(() => {
          if (child.exitCode === null) child.stopJob()
        }, 800).unref()
    }
  }
  server.on('connection', ws => {
    if (peer || closed || signal.aborted) return ws.terminate()
    peer = ws
    try {
      child = launch(d, 'codex', ['exec-server', '--listen', 'stdio'], signal)
    } catch {
      stop()
      return
    }
    child.on('error', stop)
    child.on('exit', stop)
    child.stderr.resume()
    ws.on('close', stop)
    ws.on('error', stop)
    const read = createInterface({ input: child.stdout, crlfDelay: Infinity })
    read.on('line', line => {
      if (!closed && ws.readyState === 1) ws.send(line)
    })
    ws.on('message', data => {
      try {
        const packet = JSON.parse(data)
        const { method, params: p } = packet
        // The local App Server retains its narrow permission profile. Only
        // process/start for this particular AppContainer-bound target uses
        // the executor's external isolation mode. A host command never enters
        // this code. Managed network/proxy or unknown scopes cannot run here.
        if (method === 'process/start') {
          d.guard()
          check(
            !p.managedNetwork && !p.enforceManagedNetwork && !p.tty,
            '当前隔离目录不支持交互桌面或托管代理。',
          )
          const path = resolve(p.cwd.startsWith('file:') ? fileURLToPath(p.cwd) : p.cwd).toLowerCase()
          check(path === d.cwd.toLowerCase() || path.startsWith(d.cwd.toLowerCase() + sep), '工作目录越界。')
          check(
            Array.isArray(p.argv) &&
              p.argv[0].toLowerCase() === powershell.toLowerCase() &&
              p.argv.at(-2).toLowerCase() === '-command',
            '仅支持本机 PowerShell 非交互命令。',
          )
          // No forwarded environment variables (such as credentials,
          // proxies or client session identifiers) are needed for commands.
          p.env = {}
          p.pipeStdin = true
          p.argv = [powershell, '-NoProfile', '-NonInteractive', '-Command', prelude + p.argv.at(-1)]
          // Standalone exec-server otherwise tries to create a SECOND
          // Windows user sandbox and requires :root access. The external
          // job already enforces read, write, CPU, memory and network limits.
          delete p.sandbox
        }
        if (!closed) child.stdin.write(JSON.stringify(packet) + '\n')
      } catch (e) {
        try {
          const id = JSON.parse(data).id
          if (!closed && ws.readyState === 1)
            ws.send(
              JSON.stringify({
                id,
                error: { code: -32603, message: e instanceof Notice ? e.message : '未执行此操作。' },
              }),
            )
        } catch {
          stop()
        }
      }
    })
  })
  await once(server, 'listening')
  server.on('error', stop)
  if (signal.aborted) {
    stop()
    signal.throwIfAborted()
  }
  signal.addEventListener('abort', stop, { once: true })
  return {
    close: stop,
    options: { environmentId, cwd: d.cwd, runtimeWorkspaceRoots: [d.cwd] },
    params: {
      environmentId,
      execServerUrl: 'ws://127.0.0.1:' + server.address().port,
      authBearerToken: token,
      connectTimeoutMs: 18000,
    },
  }
}
