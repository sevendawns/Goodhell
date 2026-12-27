// Client-owned research state lives outside the writable worktree. Each
// invocation gets a fresh bridge and relay and only reuses an opaque handle.
// Never read an SDK's DB or treat a client-provided handle as authorization.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdirSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { check } from '../store.mjs'
import { hash } from '../lab/core.mjs'
import { directory, sessionScope } from '../lab/files.mjs'
import { binaries } from './process.mjs'
import { clientEnv } from '../codex.mjs'
import { auditNative, kitVersion } from './box.mjs'

const exec = promisify(execFile)
const isHandle = id => typeof id === 'string' && /^[\w-]{6,128}$/.test(id)
// Antigravity /usage reports the whole conversation. A gap (e.g. a
// cancelled turn) or reset must not be billed to the next invocation.
export function usageDelta(sample, previous) {
  if (!previous || sample.total <= previous.total) return
  const result = { total: sample.total - previous.total }
  for (const k of ['input', 'output', 'cached']) {
    if (sample[k] != null && previous[k] != null && sample[k] >= previous[k])
      result[k] = sample[k] - previous[k]
  }
  return result
}
async function version(adapter, cwd, signal) {
  const r = await exec(binaries[adapter], ['--version'], {
    timeout: 12000,
    signal,
    env: clientEnv(),
    cwd,
    windowsHide: true,
    maxBuffer: 16000,
  })
  const line = (r.stdout + ' ' + r.stderr).trim().match(/\d+\.\d+\.\d+[\w.-]*/)?.[0]
  check(line, '不能确定原生程序版本，未推理。')
  return line
}
export async function openNative(ctx, dir) {
  const { lab: c, adapter, model, signal } = ctx
  const d = c?.desk || sessionScope(c)
  if (!d) return
  const { actor, store: s, run, study } = c
  const topic = d.topic
  const r = c.room()
  d.guard()
  const ver = await version(adapter, dir.cwd, signal)
  const web = d.web && ['agy', 'codex'].includes(adapter)
  const nativeShell = !!c.desk && adapter === 'codex' && kitVersion()?.split(' ').at(-1) === ver
  const environment = !c.desk
    ? '原生会话 · 无目录和终端'
    : nativeShell
      ? 'Codex exec-server · AppContainer'
      : 'Windows AppContainer · MCP'
  const search = web
    ? adapter === 'codex'
      ? 'Codex Search'
      : 'Antigravity 公开检索'
    : c.web
      ? '公共检索'
      : '离线'
  const reusable =
    !c.protect &&
    !ctx.plan?.book?.protect &&
    !c.disabled.some(x => ['get_working_memory', 'load_checkpoint'].includes(x))
  const fingerprint = () => {
    const room = c.room()
    d.guard()
    return hash(
      JSON.stringify([
        2,
        actor,
        topic,
        room.id,
        room.joined,
        room.members,
        room.admins,
        room.web,
        room.lab,
        d.sid,
        d.cwd,
        d.shared,
        d.web,
        !!study.blind,
        adapter,
        ver,
        ctx.provider,
        model,
        ctx.effort?.requested || '',
        ctx.tools.map(t => t.name).sort(),
        c.disabled.slice().sort(),
        s.person(actor)?.prompt,
      ]),
    )
  }
  const stamp = fingerprint()
  const prev = s.one('SELECT * FROM lab_native_sessions WHERE topic=? AND actor=?', topic, actor)
  const current =
    study.recovery?.kind !== 'context' &&
    prev &&
    reusable &&
    prev.stamp === stamp &&
    isHandle(prev.handle) &&
    /^[0-9a-f]{32}$/.test(prev.folder)
  if (prev && !current) s.run('DELETE FROM lab_native_sessions WHERE topic=? AND actor=?', topic, actor)
  const folder = current ? prev.folder : hash(stamp + ':' + run + ':' + Date.now()).slice(0, 32)
  const stateDir = reusable ? join(s.dir, 'harness-state', folder) : dir.root
  const home = join(stateDir, 'client')
  const cwd = join(stateDir, 'empty')
  for (const path of [home, cwd]) {
    mkdirSync(path, { recursive: true })
    directory(path)
  }
  let agyRoot
  if (adapter === 'agy' && reusable) {
    agyRoot = join(homedir(), '.gemini', 'goodhell-lab-' + folder)
    mkdirSync(agyRoot, { recursive: true })
    directory(agyRoot)
  }
  const desc =
    prev && !current ? '边界变化 · 从资料接续' : current ? '准备恢复' : reusable ? '新会话' : '临时会话'
  s.run(
    'INSERT OR REPLACE INTO lab_native_runs(run,topic,actor,version,state,environment,web,updated) VALUES(?,?,?,?,?,?,?,?)',
    run,
    topic,
    actor,
    ver,
    desc,
    environment,
    search,
    Date.now(),
  )
  function valid() {
    signal.throwIfAborted()
    check(
      !s.closed && !c.protect && !ctx.plan?.book?.protect && fingerprint() === stamp,
      '课题的成员或访问范围已变化。',
    )
  }
  const state = {
    prior: current ? prev.handle : undefined,
    home,
    cwd,
    agyRoot,
    reusable,
    web,
    nativeShell,
    version: ver,
    counter(sample) {
      if (adapter !== 'agy' || !reusable) return sample
      valid()
      const last = state.resumed
        ? s.one('SELECT * FROM lab_native_counters WHERE run=?', prev.run)
        : undefined
      s.run(
        'INSERT OR REPLACE INTO lab_native_counters VALUES(?,?,?,?,?)',
        run,
        sample.total,
        sample.input ?? null,
        sample.output ?? null,
        sample.cached ?? null,
      )
      return state.resumed ? usageDelta(sample, last) : sample
    },
    lost() {
      valid()
      s.run('DELETE FROM lab_native_sessions WHERE topic=? AND actor=? AND stamp=?', topic, actor, stamp)
      s.run('UPDATE lab_native_runs SET state=? WHERE run=?', '恢复不可用 · 已从资料接续', run)
      state.prior = undefined
      state.fallback = true
      auditNative(c, 'session', 'fallback', '读取已保存的授权资料与工作目录')
    },
    save(handle, resumed) {
      valid()
      check(isHandle(handle) && (!resumed || handle === state.prior), '原生客户端会话标识不一致。')
      if (!reusable) return
      state.resumed = !!resumed
      const label = resumed
        ? '已恢复原生会话'
        : state.fallback
          ? '从资料接续 · 新会话'
          : prev && !current
            ? desc
            : '新会话'
      s.run(
        'INSERT OR REPLACE INTO lab_native_sessions VALUES(?,?,?,?,?,?,?,?,?,?)',
        topic,
        actor,
        stamp,
        adapter,
        ver,
        model,
        handle,
        folder,
        run,
        Date.now(),
      )
      s.run('UPDATE lab_native_runs SET state=?,updated=? WHERE run=?', label, Date.now(), run)
      if (ctx.plan) {
        ctx.plan.method =
          { codex: 'Codex', agy: 'Antigravity', opencode: 'OpenCode' }[adapter] + ' · ' + label
        s.run('UPDATE ctx_frames SET method=? WHERE id=?', ctx.plan.method, ctx.plan.frame)
      }
      ctx.trace?.('research.session', label)
    },
  }
  return state
}
