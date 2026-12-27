// Resume OpenCode's *sanitized* portable session with new MCP credentials.
// Never parse its private database, reuse a workspace, import an arbitrary
// filename/URL or forward the old transcript to the provider. The authoritative
// work record and allowed receipts are rebuilt from Goodhell for every run.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { identifier, terminal, usable } from './book.mjs'
const exec = promisify(execFile)
const valid = x => typeof x === 'string' && /^ses_[a-zA-Z0-9]{6,96}$/.test(x)
const expires = 86400000
function guard(ctx) {
  const { plan } = ctx
  const book = plan?.book
  if (
    !book ||
    !book.taskId ||
    book.closed ||
    book.protect ||
    book.s.closed ||
    ctx.signal.aborted ||
    ctx.deadline - Date.now() < 3700 ||
    ctx.images?.length
  )
    return
  const s = book.s,
    c = book.c,
    r = book.guard(),
    t = book.row
  if (!usable(s, c, t) || terminal.includes(t.state)) return
  const stamp = identifier('session', [
    c.actor,
    c.room,
    c.joined,
    ctx.model,
    ctx.provider,
    ctx.adapter,
    r.members,
    r.joined,
    r.admins,
    r.web,
    r.lab,
    ctx.tools.map(x => x.name).sort(),
    t.project,
    t.id,
  ])
  return { s, book, t, stamp }
}
const options = (ctx, spec) => ({
  env: spec.env,
  cwd: ctx.cwd,
  signal: ctx.signal,
  windowsHide: true,
  timeout: Math.max(200, Math.min(3000, ctx.deadline - Date.now() - 900)),
  maxBuffer: 524288,
})
function safe(record, id) {
  if (
    !valid(id) ||
    record?.info?.id !== id ||
    !Array.isArray(record.messages) ||
    record.messages.length > 120 ||
    !record.info.location?.directory?.includes('[redacted:') ||
    record.messages.at(-1)?.type !== 'idle'
  )
    return false
  for (const m of record.messages) {
    if (m.type === 'user' && (!m.text?.startsWith('[redacted:') || m.files?.length)) return false
    if (!['user', 'assistant', 'idle'].includes(m.type)) return false
    if (m.type === 'assistant') {
      for (const p of m.content) {
        if (p.type === 'text' && p.text?.startsWith('[redacted:')) continue
        if (
          p.type !== 'tool' ||
          !p.name?.startsWith('goodhell_') ||
          !p.state?.input?.redacted ||
          p.state?.status !== 'completed' ||
          p.state.content?.some(x => x.type !== 'text' || !x.text?.startsWith('[redacted:'))
        )
          return false
      }
    }
  }
  return true
}
export async function importSession(ctx, spec) {
  if (ctx.lab?.study?.recovery?.kind === 'context') return
  if (!ctx.plan?.book.c.resume) return
  try {
    const data = guard(ctx)
    if (!data) return
    const { s, t, stamp } = data
    const saved = s.one('SELECT * FROM ctx_sessions WHERE task=?', t.id)
    if (!saved) return
    s.run('DELETE FROM ctx_sessions WHERE task=?', t.id)
    if (
      saved.stamp !== stamp ||
      saved.updated < Date.now() - expires ||
      saved.snapshot.byteLength > 524288 ||
      !safe(JSON.parse(Buffer.from(saved.snapshot).toString()), saved.session)
    )
      return
    const path = join(ctx.root, 'redacted-session.json')
    writeFileSync(path, saved.snapshot, { flag: 'wx' })
    const { stdout } = await exec(
      spec.binary,
      ['session', 'import', '--standalone', '--log-level', 'none', '--directory', ctx.cwd, path],
      options(ctx, spec),
    )
    if (stdout.includes(saved.session) && guard(ctx)?.stamp === stamp) return saved.session
  } catch {
    ctx.trace?.('session.fallback', 'checkpoint')
  }
}
export async function exportSession(ctx, spec, id) {
  if (!valid(id)) return
  try {
    const data = guard(ctx)
    if (!data || (!data.book.explicit && !data.book.c.resume)) return
    const { stdout } = await exec(
      spec.binary,
      ['session', 'export', '--standalone', '--log-level', 'none', '--sanitize', id],
      options(ctx, spec),
    )
    const record = JSON.parse(stdout)
    if (
      !safe(record, id) ||
      [ctx.port.env.GOODHELL_TICKET, ctx.relay.token, ctx.prompt].some(x => x && stdout.includes(x))
    )
      return
    const current = guard(ctx)
    if (current?.stamp !== data.stamp) return
    const { s, t, stamp } = current
    s.run('DELETE FROM ctx_sessions WHERE updated<?', Date.now() - expires)
    s.run(
      'INSERT OR REPLACE INTO ctx_sessions VALUES(?,?,?,?,?)',
      t.id,
      stamp,
      id,
      Buffer.from(stdout, 'utf8'),
      Date.now(),
    )
    ctx.trace?.('session.snapshot', true)
  } catch {
    ctx.trace?.('session.snapshot', false)
  }
}
export function resumed(ctx) {
  ctx.restored = true
  if (ctx.plan) {
    ctx.plan.method = 'OpenCode ACP 恢复 · 本轮权限与回执重建'
    ctx.plan.s.run('UPDATE ctx_frames SET method=? WHERE id=?', ctx.plan.method, ctx.plan.frame)
  }
  ctx.trace?.('session.resumed', true)
}
