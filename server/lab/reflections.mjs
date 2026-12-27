// A close only queues a reference. The actor can consider it in a later,
// already authorized idle slot. No model, timer or paid retry is started here.
import { clipTokens, estimate } from '../context/budget.mjs'
import { noMemory, privateMaterial } from '../social.mjs'
import { dayMs } from '../context/retention.mjs'
import { roleName } from './core.mjs'

export function queueReflections(s, t, b, at) {
  if (t.stage !== 'free') return
  const room = s.room(t.room)
  const first = s.one(
    "SELECT id FROM lab_events WHERE topic=? AND kind='start' AND created=? ORDER BY id DESC LIMIT 1",
    t.id,
    b.created,
  )?.id
  if (!first) return
  const last = s.one('SELECT max(id) n FROM lab_events WHERE topic=?', t.id).n
  for (const x of s.all(
    `SELECT DISTINCT l.actor,c.joined FROM lab_turns l JOIN ctx_turns c ON c.run=l.run
    JOIN lab_limits p ON p.batch=l.batch AND p.actor=l.actor
    WHERE l.batch=? AND c.protected=0 AND c.requests>0 AND c.room=? AND c.actor=l.actor AND p.reason NOT LIKE '成员已移出%'`,
    b.id,
    t.room,
  )) {
    if (!room.members.includes(x.actor) || room.joined[x.actor] !== x.joined) continue
    s.run(
      'INSERT OR IGNORE INTO lab_reflections(batch,actor,joined,created,first,through) VALUES(?,?,?,?,?,?)',
      b.id,
      x.actor,
      x.joined,
      at,
      first,
      last,
    )
  }
}
export function pendingReflection(s, actor, at, cycle) {
  if (
    s
      .disabledTools(actor)
      .some(k =>
        ['read_group_history', 'lab_board', 'consolidate_memory', 'search_memory', 'write_memory'].includes(
          k,
        ),
      )
  )
    return
  return s.one(
    `SELECT f.*,t.id topic,t.title,t.room,b.created started FROM lab_reflections f
    JOIN lab_runs b ON b.id=f.batch JOIN lab_topics t ON b.topic=t.id JOIN rooms r ON r.id=t.room
    JOIN lab_people p ON p.lab=t.lab AND p.actor=f.actor
    JOIN json_each(r.joined) j ON j.key=f.actor AND j.value=f.joined
    LEFT JOIN memory_cycles c ON c.id=f.cycle
    WHERE f.actor=? AND f.finished IS NULL AND b.ended IS NOT NULL AND t.stage='free'
      AND EXISTS(SELECT 1 FROM json_each(r.members) WHERE value=f.actor)
      AND CASE WHEN ? IS NOT NULL THEN f.cycle=? AND c.status='整理中'
        ELSE f.cycle IS NULL OR (c.status<>'整理中' AND c.started<=? AND
          (SELECT count(*) FROM lab_reflection_attempts h WHERE h.batch=f.batch AND h.actor=f.actor)<2) END
      ORDER BY f.created,f.batch LIMIT 1`,
    actor,
    cycle ?? null,
    cycle ?? null,
    at - dayMs,
  )
}

// Cite durable public records of this exact round, not other members' notes,
// late edits, full papers, raw tool payloads or an inferred consensus.
export function reflectionPacket(s, actor, at, tokens = 1100, cycle) {
  const f = pendingReflection(s, actor, at, cycle)
  if (!f) return
  const activity = s.one(
    `SELECT count(*) turns,sum(r.steps) steps FROM lab_turns l
    JOIN agent_runs r ON l.run=r.id JOIN ctx_turns c ON c.run=r.id
    WHERE l.batch=? AND l.actor=? AND c.protected=0 AND c.joined=? AND c.requests>0`,
    f.batch,
    actor,
    f.joined,
  )
  if (!activity.turns) return
  const attempts = s.all(
    `SELECT a.tool,count(*) n,sum(a.status='ok') returned FROM lab_turns l
    JOIN ctx_turns c ON c.run=l.run JOIN agent_calls a ON a.run=l.run
    WHERE l.batch=? AND l.actor=? AND c.protected=0 AND c.joined=? AND c.requests>0
    AND a.tool IN ('lab_trial','lab_read','lab_finding','lab_annotation','submit_review','lab_plan')
    GROUP BY a.tool ORDER BY n DESC`,
    f.batch,
    actor,
    f.joined,
  )
  const activityText = attempts.map(x => x.tool + ' ' + x.returned + '/' + x.n).join('、')
  const records = [
    {
      ref: 'r' + f.first,
      from: roleName(s, actor),
      self: true,
      text:
        '本人参加本轮 ' +
        activity.turns +
        ' 段，调用工具 ' +
        (activity.steps || 0) +
        ' 次。' +
        (activityText ? '部分工具的正常回执数 / 尝试数为 ' + activityText + '。' : '') +
        '回执数不能证明实验成功、全文阅读或结论正确。',
    },
  ]
  const get = mine =>
    s.all(
      `SELECT e.id,e.actor,e.kind,e.ref,e.body,
   a.title,a.certainty,a.status,substr(a.body,1,470) claim, a.previous,
   x.ok,x.replay,x.matches FROM lab_events e
   LEFT JOIN lab_entries a ON e.kind='entry' AND a.topic=e.topic AND e.ref=a.id AND e.actor=a.actor
   LEFT JOIN lab_trials x ON e.kind='trial' AND x.topic=e.topic AND e.ref=x.id AND x.private=0 AND x.actor=e.actor
   WHERE e.topic=? AND e.id>? AND e.id<=? AND (e.actor=?)=?
     AND (a.id IS NOT NULL OR x.id IS NOT NULL OR e.kind IN ('review','interpretation','minutes','task','annotation'))
   ORDER BY row_number() OVER(PARTITION BY e.kind ORDER BY (a.previous IS NOT NULL) DESC,e.id DESC),
     (a.previous IS NOT NULL) DESC, (a.id IS NOT NULL) DESC,e.id DESC LIMIT 8`,
      f.topic,
      f.first,
      f.through,
      actor,
      +mine,
    )
  const self = get(true),
    others = get(false)
  const sources = new Map([[records[0].ref, { event: f.first, target: actor }]])
  let available = tokens - estimate(records)
  // Interleave different perspectives. A participant can change their mind
  // or simply leave their record untouched.
  for (let i = 0; i < 8 && records.length < 7; i++) {
    for (const e of [self[i], others[i]]) {
      if (!e || records.length >= 7 || !s.person(e.actor)) continue
      const text = e.claim
        ? '观点 #' +
          e.ref +
          ' · ' +
          e.certainty +
          ' · ' +
          e.status +
          (e.previous ? ' · 修订 #' + e.previous : '') +
          ' · ' +
          e.title +
          '。' +
          e.claim
        : (e.kind === 'trial' ? '实验 #' + e.ref + (e.ok ? ' 跑通' : ' 未跑通') + ' · ' : '') + e.body
      if (noMemory(text) || privateMaterial(text)) continue
      const item = {
        ref: 'r' + e.id,
        from: roleName(s, e.actor),
        self: e.actor === actor,
        text: clipTokens(text, Math.min(165, Math.max(32, available - 60))),
      }
      const cost = estimate(item) + 2
      if (cost > available) continue
      records.push(item)
      sources.set(item.ref, { event: e.id, target: e.actor })
      available -= cost
    }
  }
  return {
    batch: f.batch,
    room: f.room,
    joined: f.joined,
    topic: f.topic,
    sources,
    packet: { title: f.title, round: f.batch, ended: new Date(f.created).toISOString(), records },
  }
}

export function reflectionState(s, batch) {
  return s.all(
    `SELECT f.actor,f.cycle,f.finished,c.status,
      (SELECT count(*) FROM lab_reflection_attempts h WHERE h.batch=f.batch AND h.actor=f.actor) attempts,
      (SELECT count(*) FROM memory_choices x WHERE x.cycle=c.id AND x.invalidated=0) changes
    FROM lab_reflections f LEFT JOIN memory_cycles c ON c.id=f.cycle
    WHERE f.batch=? ORDER BY f.actor`,
    batch,
  )
}
