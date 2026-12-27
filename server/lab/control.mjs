// Local owner API for research-lab clients. Deliberately absent from agent MCP.
// The confirmation digest prevents stale previews. It is NOT an authentication
// token. Like the desktop app, this endpoint trusts the local OS account.
import { z } from 'zod'
import { check } from '../store.mjs'
import { policy } from '../harness/policy.mjs'
import {
  addPeople,
  atomic,
  changePeople,
  createLab,
  createTopic,
  hash,
  id,
  members,
  redirectTopic,
  requireTopic,
  text,
} from './core.mjs'
import { budget, unit } from './limits.mjs'

const token = z.string().regex(/^[\w.-]{8,96}$/)
const subject = z.strictObject({ topic: id })
const checked = z.strictObject({
  op: z.enum(['start', 'revise', 'resume']),
  input: z.record(z.string(), z.unknown()),
})
const request = z.strictObject({
  op: z.enum([
    'create',
    'topic',
    'invite',
    'members',
    'goal',
    'start',
    'revise',
    'pause',
    'resume',
    'finish',
    'archive',
    'reopen',
  ]),
  key: token,
  input: z.record(z.string(), z.unknown()),
  confirm: z.string().length(64).optional(),
})
// Stable for JSON objects even if the caller reordered fields after a timeout.
function fingerprint(value) {
  const ordered = (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map(k => [k, v[k]]),
        )
      : v
  return hash(JSON.stringify(value, ordered))
}
export function roster(s) {
  return {
    paused: s.pref('agent:paused') === '1',
    actors: s.all("SELECT id,name,provider,model FROM people WHERE id<>'me' ORDER BY rowid").map(a => {
      const { mode, paused } = policy(s, a.id)
      return { ...a, mode, paused, unit: mode === 'native' ? unit(a.provider) : null }
    }),
  }
}
function preview(s, runner, raw) {
  const { op, input } = checked.parse(raw)
  const t = requireTopic(s, input.topic)
  const details = {
    op,
    topic: t.id,
    title: t.title,
    goal: t.goal,
    room: t.room,
    state: t.state,
    stage: t.stage,
    current: t.current,
    members: s.room(t.room).members,
  }
  if (op === 'start') {
    details.limits = runner.preview(input)
    details.units = details.limits.members.map(m => ({ actor: m.actor, unit: unit(m.provider) }))
  } else if (op === 'revise') {
    details.adjustment = runner.previewEdit(input)
  } else {
    subject.parse(input)
    check(['paused', 'interrupted', 'waiting'].includes(t.state), '当前课题不能继续。')
    details.budget = budget(s, t)
    // The heartbeat advances while waiting, even without a single call.
    for (const field of ['heartbeat', 'nextAt']) delete details.budget[field]
  }
  return { details, confirm: fingerprint(details) }
}

export function command({ s, runner, notify, chat }, raw) {
  if (raw?.op === 'preview')
    return preview(s, runner, z.strictObject({ op: z.literal('preview'), input: checked }).parse(raw).input)
  const { op, input, key, confirm } = request.parse(raw)
  check(JSON.stringify(raw).length <= 30000, '研究控制命令过大。')
  const digest = fingerprint({ op, input, confirm })
  let goal
  const receipt = atomic(s, () => {
    const seen = s.one('SELECT digest,result FROM lab_commands WHERE token=?', key)
    if (seen) {
      check(seen.digest === digest, '此命令编号已用于其他操作或不同参数。')
      return { key, op, replayed: true, result: JSON.parse(seen.result) }
    }
    if (op === 'start' || op === 'resume' || op === 'revise') {
      check(
        confirm && confirm === preview(s, runner, { op, input }).confirm,
        '授权预览缺失或已变化，请先预览再核对。',
      )
    } else check(!confirm, '该操作无需预览。')
    let result
    if (op === 'create') result = createLab(s, input)
    else if (op === 'topic') result = createTopic(s, input)
    else if (op === 'invite') {
      const a = z.strictObject({ lab: id, members }).parse(input)
      result = addPeople(s, a.lab, a.members)
    } else if (op === 'members') {
      const a = z.strictObject({ topic: id, members }).parse(input)
      result = changePeople(s, a.topic, a.members)
    } else if (op === 'goal') {
      const a = z.strictObject({ topic: id, goal: text(3200) }).parse(input)
      goal = redirectTopic(s, a.topic, a.goal)
      runner.wake(a.topic)
      result = { topic: a.topic, message: goal.seq }
    } else if (op === 'start') result = runner.start(input)
    else if (op === 'revise') result = runner.revise(input)
    else {
      const a = subject.parse(input)
      const state = runner.control(a.topic, op)
      result = { topic: a.topic, state: state.state }
    }
    s.run('INSERT INTO lab_commands VALUES(?,?,?,?,?)', key, op, digest, JSON.stringify(result), Date.now())
    return { key, op, replayed: false, result }
  })
  if (goal) chat.hub.push(goal)
  if (!receipt.replayed) notify()
  return receipt
}
