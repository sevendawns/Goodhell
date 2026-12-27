import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { execFile, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { Notice, check } from './store.mjs'
import { codexLevels, verifyCodex } from './harness/reasoning.mjs'

const exec = promisify(execFile)
const npmRoot = join(
  process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'),
  'npm',
  'node_modules',
  '@openai',
)
const vendor = join('codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc')
const roots = [join(npmRoot, 'codex', 'node_modules', '@openai', vendor), join(npmRoot, vendor)]
const exe = roots
  .flatMap(root => [join(root, 'bin', 'codex.exe'), join(root, 'codex', 'codex.exe')])
  .find(path => existsSync(path))
export { exe as codexExe, flags as codexFlags }
export const hasCodex = !!exe
const schema = fileURLToPath(new URL('./speech.schema.json', import.meta.url))
const reviewSchema = fileURLToPath(new URL('./context/review.schema.json', import.meta.url))
const requireLogin = '请在本机 Codex 中使用 ChatGPT 订阅登录。未切换到 API。'
const noModels = '无法读取 Codex 模型目录，请检查官方客户端和网络。'

// Keep subscription clients on their own login. No app secrets, API keys or custom gateways.
export function clientEnv() {
  return Object.fromEntries(
    Object.entries(process.env).filter(([k]) =>
      /^(?:APPDATA|LOCALAPPDATA|USERPROFILE|HOMEPATH|HOMEDRIVE|HOME|USERNAME|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|PATH|PATHEXT|TEMP|TMP|PROGRAMFILES(?:\(X86\))?|PROGRAMDATA|ALLUSERSPROFILE|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|LANG|TZ|HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|NO_PROXY|SSL_CERT_FILE|NODE_EXTRA_CA_CERTS)$/i.test(
        k,
      ),
    ),
  )
}
const flags = [
  'model_provider="openai"',
  'web_search="disabled"',
  'project_doc_max_bytes=0',
  'history.persistence="none"',
  'mcp_servers={}',
  'approval_policy="never"',
  // A subscription turn belongs to one actor. The deprecated multi_agent
  // flag alone still advertises delegation on Codex 0.177.3. No extra
  // unmanaged child sessions without their own authorization and budget.
  'agents.enabled=false',
  'features.multi_agent_v2=false',
  ...[
    'apps',
    'shell_tool',
    'unified_exec',
    'hooks',
    'plugins',
    'memories',
    'multi_agent',
    'image_generation',
    'view_image',
    'shell_snapshot',
    'sleep_tool',
    'remote_plugin',
  ].map(f => 'features.' + f + '=false'),
  'features.skip_host_skill_discovery=true',
].flatMap(v => ['-c', v])

export function codexModels(cwd, signal, quota = false) {
  check(exe, '未找到官方 Codex CLI，请检查本机的 npm 安装。')
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = spawn(exe, ['app-server', '--stdio', ...flags], {
      cwd,
      windowsHide: true,
      env: clientEnv(),
      stdio: ['pipe', 'pipe', 'ignore'],
      signal,
    })
    let done = false,
      page = 0
    const rows = new Map()
    let configured = ''
    function finish(error, value) {
      if (done) return
      done = true
      child.stdin.end()
      const stop = setTimeout(() => child.kill(), 1500).unref()
      child.once('exit', () => clearTimeout(stop))
      if (error) reject(new Notice(error))
      else resolve(value ?? [...rows.values()])
    }
    const send = (id, method, params) => child.stdin.write(JSON.stringify({ id, method, params }) + '\n')
    child.on('error', () => finish(noModels))
    child.stdin.on('error', () => finish(noModels))
    child.on('close', () => finish(noModels))
    function list(cursor) {
      send(3 + page++, 'model/list', { modelProvider: 'openai', limit: 100, includeHidden: false, cursor })
    }
    const input = createInterface({ input: child.stdout })
    input.on('line', line => {
      if (done) return
      try {
        const { id, result, error, method } = JSON.parse(line)
        if (id == null) return
        if (method || error) return finish(noModels)
        if (id === 1) {
          send(undefined, 'initialized', {})
          send(2, 'account/read', { refreshToken: false })
        } else if (id === 2) {
          if (result?.account?.type !== 'chatgpt') return finish(requireLogin)
          if (quota) send(3, 'account/rateLimits/read', {})
          else send(-1, 'config/read', { includeLayers: false, cwd })
        } else if (id === -1) {
          const effort = result?.config?.model_reasoning_effort
          if (typeof effort === 'string' && /^[a-z0-9_-]{1,30}$/.test(effort)) configured = effort
          list(null)
        } else if (quota) {
          const caps = result.rateLimitsByLimitId?.codex || result.rateLimits
          const windows = [caps?.primary, caps?.secondary].filter(x => typeof x?.usedPercent === 'number')
          finish(null, {
            blocked:
              result.ordinaryUsageAllowed === false ||
              !!caps?.spendControlReached ||
              windows.some(x => x.usedPercent >= 100),
            windows: windows.map(x => ({
              minutes: x.windowDurationMins,
              remaining: Math.max(0, 100 - x.usedPercent),
              reset: x.resetsAt ? x.resetsAt * 1000 : null,
            })),
          })
        } else {
          for (const m of result.data) {
            const key = m.model || m.id
            if (!m.hidden && /^gpt-[\w.-]+$/.test(key))
              rows.set(key, {
                id: key,
                name: (m.displayName || key).replace(/^(GPT-[\d.]+)-/i, '$1 '),
                ...codexLevels(m),
                configured,
              })
          }
          if (result.nextCursor && page < 10) return list(result.nextCursor)
          finish(rows.size ? null : noModels)
        }
      } catch {
        finish(noModels)
      }
    })
    send(1, 'initialize', {
      clientInfo: { name: 'weizuo', title: 'Goodhell', version: '1.0.0' },
      capabilities: { experimentalApi: true },
    })
  })
}

export function codexResult(stdout, usage) {
  let answer = ''
  for (const line of stdout.split(/\r?\n/)) {
    let e
    try {
      e = JSON.parse(line)
    } catch {
      continue
    }
    if (e?.type === 'turn.completed' && e.usage) usage?.(e.usage)
    if (e?.type === 'item.completed' && e.item?.type === 'agent_message' && typeof e.item.text === 'string')
      answer = e.item.text
  }
  return answer.trim()
}
export async function codexSpeech({
  p,
  effort,
  dir,
  roomId,
  signal,
  system,
  user,
  bill,
  usage,
  images = [],
  review = false,
}) {
  check(exe, '未找到官方 Codex CLI。')
  check(/^gpt-[\w.-]+$/.test(p.model), '请从目录选择一个 GPT 型号。')
  const cwd = join(dir, 'agents', p.id, roomId, 'codex')
  mkdirSync(cwd, { recursive: true })
  const opts = { windowsHide: true, env: clientEnv(), cwd, signal, maxBuffer: 4000000 }
  // Each message gets a new CLI process. Never continue, fork, or read other threads.
  const status = await exec(exe, ['login', 'status'], opts).catch(() => null)
  check(status && /Logged in using ChatGPT/i.test(status.stdout + status.stderr), requireLogin)
  // --ignore-user-config keeps unrelated MCP servers, hooks and system access
  // out of a light turn. Import only the official client's actual effort.
  const row = (await codexModels(cwd, signal)).find(x => x.id === p.model)
  check(row, 'Codex 订阅目录未列出此型号。')
  const selected = effort?.requested || row.configured
  verifyCodex(row, selected)
  if (effort) effort.source = selected ? 'CLI 参数 · ' + selected : '型号默认'
  signal.throwIfAborted()
  bill()
  const args = [
    'exec',
    '--json',
    '--ignore-user-config',
    '--ephemeral',
    '--skip-git-repo-check',
    '--sandbox',
    'read-only',
    '--color',
    'never',
    ...flags,
    '-c',
    'forced_login_method="chatgpt"',
    ...(selected ? ['-c', 'model_reasoning_effort=' + JSON.stringify(selected)] : []),
    '--output-schema',
    review ? reviewSchema : schema,
    ...images.flatMap(img => ['--image', img.path]),
    '--model',
    p.model,
    '-',
  ]
  try {
    const result = exec(exe, args, opts)
    result.child.stdin.on('error', () => {})
    result.child.stdin.end(system + '\n\n' + user)
    const { stdout } = await result
    return codexResult(stdout, usage)
  } catch (e) {
    signal.throwIfAborted()
    const diagnostic = String(e.stderr || '')
    if (/usage limit|rate.limit|quota|credits exhausted/i.test(diagnostic))
      throw new Notice('ChatGPT 额度不足或请求太频繁，请稍后再试。')
    if (/unauthorized|unauthenticated|sign.in|not logged|refresh.token/i.test(diagnostic))
      throw new Notice(requireLogin)
    if (/model.*(?:not supported|unavailable|not found|does not exist)/i.test(diagnostic))
      throw new Notice('当前 ChatGPT 套餐暂时无法使用这个型号，请选择其他 GPT 型号。')
    throw new Notice('Codex 未完成发言，请检查网络、订阅用量和所选 GPT 型号。')
  }
}
