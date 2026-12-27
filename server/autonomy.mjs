import { z } from 'zod'
import { findDue } from './context/book.mjs'
import { reviewDue } from './context/consolidation.mjs'
import { check, Notice } from './store.mjs'
import { willingness } from './social.mjs'

import { policy } from './harness/policy.mjs'
function memberEnabled(store, actor) {
  return store.pref('agent:paused') !== '1' && !policy(store, actor).paused
}
export const dailyLimit = 200
const minute = 60000
const preferences = z
  .object({
    web: z.boolean(),
    lab: z.boolean(),
    autonomy: z.enum(['off', 'local', 'subscription', 'all']),
    quietFrom: z.number().int().min(0).max(23),
    quietTo: z.number().int().min(0).max(23),
    idleMinutes: z.number().int().min(5).max(1440),
    daily: z.number().int().min(0).max(dailyLimit),
  })
  .partial()
export class IdlePaused extends Notice {}
export function quiet(r, now) {
  const hour = new Date(now).getHours()
  const { quietFrom: a, quietTo: b } = r
  return a === b ? false : a < b ? hour >= a && hour < b : hour >= a || hour < b
}
export function allowedIdle(r, p) {
  if (
    !p ||
    r?.kind !== 'group' ||
    r.mode !== 'natural' ||
    r.autonomy === 'off' ||
    !r.members.includes(p.id) ||
    !willingness(r, p)
  )
    return false
  if (r.autonomy === 'all') return true
  if (['local', 'local9'].includes(p.provider)) return true
  return r.autonomy === 'subscription' && ['codex', 'agy', 'chatgpt'].includes(p.provider)
}
export function idleUsage(store) {
  const day = store.day()
  const limit = Math.min(dailyLimit, Number(store.pref('idleLimit', String(dailyLimit))))
  return { day, limit, total: store.one('SELECT total FROM idle_usage WHERE day=?', day)?.total ?? 0 }
}
export function idleReady(store, r) {
  return Math.max(r.nextIdle, (store.last(r.id)?.created || r.created) + r.idleMinutes * minute)
}
export function idleInfo(store, r, now = Date.now()) {
  return {
    ...idleUsage(store),
    maximum: dailyLimit,
    ready: idleReady(store, r),
    quiet: quiet(r, now),
    now,
    eligible: r.members.filter(id => memberEnabled(store, id) && allowedIdle(r, store.person(id))),
    schedules: store
      .all('SELECT actor,last,next FROM idle_schedule WHERE room=?', r.id)
      .filter(x => r.members.includes(x.actor)),
    activity: store.all(
      'SELECT id,actor,provider,at,outcome FROM idle_log WHERE room=? ORDER BY id DESC LIMIT 100',
      r.id,
    ),
  }
}
export function configure(store, r, body, now = Date.now()) {
  const opts = preferences.parse(body)
  check(
    r.kind === 'group' || Object.keys(opts).every(k => k === 'web' || k === 'lab'),
    '私聊只支持工具设置。',
  )
  const next = { ...r, ...opts }
  return store.tx(() => {
    if (opts.daily !== undefined) store.set('idleLimit', String(opts.daily))
    const reset = next.autonomy !== r.autonomy || next.idleMinutes !== r.idleMinutes
    const due = next.autonomy === 'off' ? 0 : reset ? now + next.idleMinutes * minute : r.nextIdle
    store.run(
      'UPDATE rooms SET web=?,lab=?,autonomy=?,quietFrom=?,quietTo=?,idleMinutes=?,nextIdle=? WHERE id=?',
      +next.web,
      +next.lab,
      next.autonomy,
      next.quietFrom,
      next.quietTo,
      next.idleMinutes,
      due,
      r.id,
    )
    return store.room(r.id)
  })
}
// An idle turn can lead to several tool returns and reactions. Reserve one
// global slot synchronously *before each* model invocation, including failures.
export function reserveIdle(store, room, p, now = Date.now()) {
  return store.tx(() => {
    const r = store.room(room)
    const { limit, total, day } = idleUsage(store)
    if (total >= limit || !memberEnabled(store, p.id) || !allowedIdle(r, p) || quiet(r, now))
      throw new IdlePaused('空闲行动已暂停。')
    store.run('INSERT INTO idle_usage VALUES(?,1) ON CONFLICT(day) DO UPDATE SET total=total+1', day)
    return store.run(
      "INSERT INTO idle_log(room,actor,provider,at,outcome) VALUES (?,?,?,?,'进行中')",
      room,
      p.id,
      p.provider,
      now,
    ).lastInsertRowid
  })
}
export function finishIdle(store, ticket, status) {
  if (ticket && !store.closed) store.run('UPDATE idle_log SET outcome=? WHERE id=?', status, ticket)
}
export function deferIdle(store, r, who, changes, now = Date.now()) {
  const request = changes?.find?.(x => x?.op === 'later')
  const minutes = Number(request?.value)
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 10080) return
  store.run(
    'INSERT INTO idle_schedule(room,actor,next) VALUES (?,?,?) ON CONFLICT(room,actor) DO UPDATE SET next=excluded.next',
    r.id,
    who,
    now + Math.max(minutes, r.idleMinutes) * minute,
  )
}
export function scheduler(store, chat, { enabled = true, now = Date.now } = {}) {
  let active = false
  let timer
  const tick = async () => {
    if (active || store.closed || store.pref('agent:paused') === '1') return false
    const at = now()
    const { total, limit } = idleUsage(store)
    if (total >= limit) return false
    const rooms = store.all(
      "SELECT id FROM rooms WHERE kind='group' AND mode='natural' AND autonomy!='off' AND nextIdle<=? ORDER BY nextIdle,created",
      at,
    )
    for (const room of rooms) {
      const r = store.room(room.id)
      if (quiet(r, at) || chat.running.has(r.id) || idleReady(store, r) > at) continue
      const plans = store.all('SELECT * FROM idle_schedule WHERE room=?', r.id)
      const plan = id => plans.find(p => p.actor === id)
      const due = new Map(r.members.map(who => [who, findDue(store, r, who, at)]))
      const who = r.members
        .filter(
          id => memberEnabled(store, id) && allowedIdle(r, store.person(id)) && (plan(id)?.next || 0) <= at,
        )
        .sort((a, b) => {
          const lastA = plan(a)?.last || 0,
            lastB = plan(b)?.last || 0
          // Due work can break near ties, never starve a less recently seen member.
          const priority = actor => (due.get(actor) ? r.idleMinutes * 60000 : 0)
          return lastA - priority(a) - (lastB - priority(b)) || lastA - lastB
        })[0]
      if (!who) continue
      active = true
      try {
        store.tx(() => {
          store.run('UPDATE rooms SET nextIdle=? WHERE id=?', at + r.idleMinutes * minute, r.id)
          store.run(
            'INSERT INTO idle_schedule(room,actor,last,next) VALUES(?,?,?,0) ON CONFLICT(room,actor) DO UPDATE SET last=excluded.last,next=0',
            r.id,
            who,
            at,
          )
        })
        await chat.run(r.id, who, true, 0, false, {
          idle: true,
          ...(due.get(who) ? { resume: due.get(who) } : reviewDue(store, r, who, at) ? { reviewAt: at } : {}),
        })
        return true
      } finally {
        active = false
      }
    }
    return false
  }
  if (enabled)
    timer = setInterval(() => void tick().catch(e => console.warn('idle task failed', e.name)), 30000).unref()
  return {
    tick,
    close() {
      clearInterval(timer)
    },
  }
}
