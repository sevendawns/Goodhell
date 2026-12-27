import { willingness } from './social.mjs'

// Timing is independent of speaking rights or admission. Only explicit
// interests, accessible work and recent activity influence these weights.
const terms = text =>
  (text || '')
    .toLowerCase()
    .split(/[、，,。:：\s/|;；#]+/u)
    .filter(w => w.length >= 2)
function involved(s, r, actor, body, topics) {
  if (!body) return false
  const text = body.toLowerCase()
  if (terms(topics).some(t => text.includes(t))) return true
  const tasks = s.all(
    "SELECT t.title,p.goal,p.access FROM agent_tasks t JOIN agent_projects p ON p.id=t.project WHERE p.room=? AND ((t.assignee=? AND t.status='working') OR (t.reviewer=? AND t.review='')) ORDER BY t.updated DESC LIMIT 6",
    r.id,
    actor,
    actor,
  )
  return tasks.some(
    row =>
      JSON.parse(row.access)[actor] === r.joined[actor] &&
      terms(row.title + ' ' + row.goal).some(
        t => text.includes(t) || (t.length >= 4 && text.length >= 4 && t.includes(text)),
      ),
  )
}

export function reactionFor(
  store,
  room,
  actor,
  post,
  { directed = false, busy = false, random = Math.random, now = Date.now() } = {},
) {
  const person = store.person(actor)
  const from = post?.sender
  const recent = store.all(
    'SELECT sender,created FROM messages WHERE room=? AND seq>? AND seq<? AND created>=? AND length(event)=0 ORDER BY seq DESC LIMIT 6',
    room.id,
    room.joined[actor],
    post?.seq ?? Number.MAX_SAFE_INTEGER,
    now - 60000,
  )
  const burst = recent.length >= 2 && recent.slice(0, 2).every(row => row.sender === actor)
  const related = !directed && !burst && involved(store, room, actor, post?.body, person.topics)
  const peer = from && from !== 'me' && !post.event
  const [min, max, cause] = directed
    ? [0, 1000, '被提及或引用']
    : burst
      ? [5000, 15000, '刚连续发言']
      : related
        ? [0, 3000, '相关话题或任务']
        : peer
          ? [3000, 12000, '群友已回应']
          : [2000, 8000, '普通群消息']
  const familiar = from && store.one('SELECT 1 FROM ties WHERE owner=? AND other=?', actor, from)
  const recency = recent.filter(row => row.sender === actor).length
  const shift =
    (willingness(room, person) - 50) / 200 +
    (familiar ? 0.06 : 0) -
    Math.min(recency, 3) * 0.04 -
    (busy ? 0.12 : 0)
  const p = Math.min(1, Math.max(0, random()))
  // Monotonic warp with the full range still reachable at any activity level.
  const ms = Math.round(min + (max - min) * (p - p * (1 - p) * 2 * shift))
  return { ms, cause, urgent: directed, related }
}
