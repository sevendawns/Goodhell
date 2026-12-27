// Only mounted on the authenticated local owner HTTP interface. Never included
// in an MCP catalogue. Context lookups require an explicit current member.
import { presentExperiences } from './experience.mjs'
import { peersValid } from './peer.mjs'
import { presentLink } from './direct.mjs'
import { z } from 'zod'
import { letterSources } from './letters.mjs'
import { preview } from './preview.mjs'
import { check } from '../store.mjs'
import { linksFor, setLinks } from '../message-links.mjs'
import { terminal, task, ownerAction, listTasks, getPoint, viewTask, blocked, receipts } from './book.mjs'
import { readOriginals, episode, regenerate, roll, rebuilding } from './episodes.mjs'
import { policy } from '../harness/policy.mjs'
import { limitFor, capKey, capabilities, engineOf } from './budget.mjs'
import { canResume, currentProject } from '../work.mjs'
const int = z.coerce.number().int().min(1).safe()
const num = v => int.parse(v)
const collate = (s, ctx) => {
  const who = ctx.actor
  const p = s.person(who),
    controls = policy(s, who)
  const b = limitFor(s, p, controls.mode)
  return {
    provider: p.provider,
    model: p.model,
    mode: controls.mode,
    ...b,
    features: capabilities(b.engine),
    paused: controls.paused || s.pref('agent:paused') === '1',
    custom: Number(s.pref(capKey(p, controls.mode), 0)),
  }
}
function describeFrame(s, c, id) {
  const f = s.one(
    `SELECT f.*,t.provider,t.model,t.mode,t.run,t.event,t.ended,t.reason,t.protected FROM ctx_frames f JOIN ctx_turns t ON t.id=f.turn
  WHERE t.room=? AND t.actor=? AND t.joined=? AND (?=0 OR f.id=?) ORDER BY f.id DESC LIMIT 1`,
    c.room,
    c.actor,
    c.joined,
    id,
    id,
  )
  if (!f) return null
  return describeSources(s, c, f)
}
function describeSources(s, c, f) {
  // Preserve historical accounting, but don't render old CLI billing as a
  // measured context. Reopening the viewer never changes the source frame.
  if (f.mode === 'light' && f.provider === 'agy' && f.actualSource === '模型请求回执')
    f = { ...f, actual: null, actualSource: null }
  const refs = JSON.parse(f.loaded)
  const notes = f.protected
    ? []
    : refs.notes
        .map(i =>
          s.one(
            'SELECT id,kind,body,room,source FROM notes WHERE owner=? AND id=? AND archived=0 AND (localOnly=0 OR room=?)',
            c.actor,
            i,
            c.room,
          ),
        )
        .filter(Boolean)
  const histories = f.protected
    ? []
    : refs.summaries
        .map(x =>
          s.one(
            'SELECT id,lo,hi,topic,version,live FROM ctx_episodes WHERE id=? AND room=? AND lo>?',
            x.id,
            c.room,
            c.joined,
          ),
        )
        .filter(Boolean)
  const valid = ids => ids.filter(n => n > c.joined && s.message(c.room, n))
  const messages = f.protected ? [] : valid([...new Set([...refs.messages, ...refs.history])])
  const work = f.protected
    ? []
    : refs.work
        .map(x =>
          s.one(
            "SELECT id,goal,version FROM ctx_tasks WHERE id=? AND actor=? AND room=? AND joined=? AND hold<>'removed'",
            x.id,
            c.actor,
            c.room,
            c.joined,
          ),
        )
        .filter(Boolean)
  for (const w of work) {
    const version = refs.work.find(x => x.id === w.id).version
    if (version !== w.version) {
      const source = s.one(
        "SELECT json_extract(body,'$.goal') goal FROM ctx_points WHERE task=? AND version=? ORDER BY id DESC LIMIT 1",
        w.id,
        version,
      )
      w.goal = source?.goal || '该版本未保留标题'
      w.version = version
    }
  }
  const at = engineOf(f, f.mode)
  const real = f.usage
    ? s.one('SELECT input,output,total,cached,nano FROM usage_log WHERE id=? AND actor=?', f.usage, c.actor)
    : undefined
  const selected = histories.map(row => ({
    ...row,
    sources: valid(refs.summaries.find(x => x.id === row.id).sources),
  }))
  return {
    ...f,
    layers: JSON.parse(f.layers),
    loaded: {
      notes,
      history: selected,
      work,
      messages,
      mode: refs.recall,
      point: refs.checkpoint,
      experiences: !f.protected ? presentExperiences(s, c, refs.experiences) : undefined,
      recalled: !f.protected ? presentExperiences(s, c, refs.recalled) : undefined,
      modeOfRecall: refs.modeOfRecall,
      recalledVia: refs.recalledVia,
      peers:
        !f.protected && peersValid(s, c, refs.peers, !!f.preview) ? refs.peers.map(x => x.id) : undefined,
      linked: !f.protected ? presentLink(s, c, refs.linked, !!f.preview) : undefined,
    },
    billing: real,
    client: capabilities(at).name,
  }
}
const episodesFor = (s, c, offset = 0) =>
  s.all(
    `SELECT e.id,e.lo,e.hi,e.topic,e.reason,e.engine,e.version,e.beforeCount,e.afterCount,e.created,e.elapsed,e.firstAt,e.lastAt,
 l.input,l.output,l.total FROM ctx_episodes e LEFT JOIN usage_log l ON l.id=e.usage WHERE e.room=? AND e.lo>? AND e.live=1
 ORDER BY e.hi DESC LIMIT 16 OFFSET ?`,
    c.room,
    c.joined,
    offset,
  )
// A receipt maps an actual publication to the context built for that actor.
// Never assign the closest turn by time or copy private text into a post.
export function whyRemembered(s, r, m) {
  const actor = m.sender
  if (m.event || actor === 'me' || !r.members.includes(actor) || m.seq <= r.joined[actor]) return null
  const c = { room: r.id, actor, joined: r.joined[actor] }
  const receipt =
    s.one('SELECT frame FROM ctx_publications WHERE seq=?', m.seq) ||
    s.one(
      `SELECT f.id frame FROM ctx_turns t JOIN ctx_frames f ON f.turn=t.id
      WHERE t.room=? AND t.actor=? AND t.joined=? AND t.protected=0
       AND t.anchor<? AND f.created<=?
       AND (EXISTS(SELECT 1 FROM agent_calls o WHERE o.run=t.run AND o.status='ok'
                AND o.tool IN ('send_message','send_image','mention_member')
                AND json_extract(CASE WHEN json_valid(o.result) THEN o.result END,'$.seq')=?)
           OR EXISTS(SELECT 1 FROM ctx_ops o WHERE o.turn=t.id AND o.state='ok'
                AND o.tool IN ('send_message','send_image','mention_member')
                AND json_extract(CASE WHEN json_valid(o.result) THEN o.result END,'$.seq')=?))
       ORDER BY f.id DESC LIMIT 1`,
      r.id,
      actor,
      c.joined,
      m.seq,
      m.created,
      m.seq,
      m.seq,
    )
  if (!receipt) return null
  const f = describeFrame(s, c, receipt.frame)
  if (!f || f.protected) return null
  const data = f.loaded
  const refs = JSON.parse(s.one('SELECT loaded FROM ctx_frames WHERE id=?', f.id).loaded)
  const sources = []
  const unique = new Set()
  const include = (origin, ids, kind) => {
    if (!origin?.members.includes(actor)) return
    for (const n of ids || []) {
      if (n <= origin.joined[actor] || n >= m.seq || unique.has(n)) continue
      const row = s.message(origin.id, n)
      if (!row) continue
      unique.add(n)
      sources.push({
        seq: n,
        kind,
        room: origin.id,
        name: origin.kind === 'direct' ? '与本人的私聊' : origin.name,
        sender: row.sender,
        excerpt: row.body.slice(0, 180),
        image: !!row.pic,
      })
    }
  }
  for (const x of data.notes) {
    const original = x.room && s.room(x.room)
    if (
      x.source &&
      original?.members.includes(actor) &&
      original.joined[actor] < x.source &&
      s.message(x.room, x.source)
    )
      include(original, [x.source], '笔记原话')
    else {
      delete x.source
      delete x.room
    }
  }
  if (data.linked) include(s.room(data.linked.room), data.linked.items, '会话接续')
  let letters = 0
  for (const group of [...(data.recalled || []), ...(data.experiences || [])]) {
    if (group.kind === 'letter') {
      letters += group.items.length
      continue
    }
    include(s.room(group.room), group.items, '相关经历')
  }
  include(r, refs.history, '历史召回')
  for (const x of data.history) include(r, x.sources, '摘要来源')
  include(r, refs.messages.slice().reverse(), '当时的对话')
  return {
    frame: f.id,
    created: f.created,
    notes: data.notes,
    sources,
    letters,
    mode: data.mode,
    work: data.work,
  }
}
export function mountContext({ store: s, room, contact, get, post, chat, notify, models, signal }) {
  get('messages/links', q => {
    const r = room(q.room),
      seq = num(q.seq),
      m = s.message(r.id, seq)
    check(m && !m.event, '找不到原消息。')
    return {
      seq,
      related: linksFor(s, r.id, [seq], { details: true, limit: 60 }).get(seq) || [],
      context: whyRemembered(s, r, m),
    }
  })
  post('messages/links', b => {
    const r = room(b.room)
    const result = setLinks(s, r.id, 'me', b.input, {
      removeBy: b.removeBy && z.string().max(100).parse(b.removeBy),
    })
    notify(r.id)
    return result
  })
  function context(q) {
    const r = room(q.room),
      actor = contact(q.actor)
    check(r.members.includes(actor), '当前没有这位成员。')
    return { room: r.id, actor, joined: r.joined[actor] }
  }
  get('context', q => {
    const c = context(q)
    const filters = [c.room, c.actor, c.joined]
    const frame = describeFrame(s, c, q.frame ? num(q.frame) : 0)
    const available = s.one(
      'SELECT count(*) n FROM ctx_episodes WHERE room=? AND lo>? AND live=1',
      c.room,
      c.joined,
    ).n
    const offset = q.offset ? z.coerce.number().int().min(0).safe().parse(q.offset) : 0
    const compression = s.all(
      `SELECT z.*,t.run,l.total,l.nano,l.reserved FROM ctx_compress z JOIN ctx_turns t ON t.id=z.turn LEFT JOIN usage_log l ON l.id=z.usage
    WHERE t.room=? AND t.actor=? AND t.joined=? ORDER BY z.id DESC LIMIT 25`,
      ...filters,
    )
    const active = listTasks(s, c, { owner: true, limit: 80 })
    const history = listTasks(s, c, { owner: true, all: true, limit: 120 }).filter(t =>
      terminal.includes(t.state),
    )
    const work = [...active, ...history].map(x => {
      const live = s.one('SELECT id FROM ctx_turns WHERE task=? AND ended IS NULL', x.id)
      const latest = s.one('SELECT id,created FROM ctx_points WHERE task=? ORDER BY id DESC LIMIT 1', x.id)
      return {
        ...viewTask(x),
        live: !!live,
        blocked: !!blocked(s, c, x.id),
        point: latest,
        session: !!s.one(
          'SELECT 1 FROM ctx_sessions WHERE task=? AND updated>?',
          x.id,
          Date.now() - 86400000,
        ),
      }
    })
    const frames = s.all(
      `SELECT f.id,t.event,t.run,f.created,f.estimate,
      CASE WHEN t.mode='light' AND t.provider='agy' AND f.actualSource='模型请求回执' THEN NULL ELSE f.actual END AS actual,
      f.capacity,t.provider,t.mode FROM ctx_frames f JOIN ctx_turns t ON t.id=f.turn WHERE t.room=? AND t.actor=? AND t.joined=? ORDER BY f.id DESC LIMIT 40`,
      ...filters,
    )
    const actions = s.all(
      'SELECT task,action,created FROM ctx_actions WHERE room=? AND actor=? ORDER BY id DESC LIMIT 12',
      c.room,
      c.actor,
    )
    const stats = s.one(`SELECT count(*) n FROM messages WHERE room=? AND seq>?`, c.room, c.joined)
    return {
      actor: c.actor,
      room: c.room,
      current: collate(s, c),
      frame,
      frames,
      work,
      compression,
      available,
      offset,
      actions,
      messages: stats.n,
      episodes: episodesFor(s, c, offset),
      compacting: rebuilding(s, c.room) || compression.some(x => !x.ended),
      running: chat.running.has(c.room),
      local: { local: !!models.local?.available, local9: !!models.local9?.available },
    }
  })
  get('context/letters', q => letterSources(s, room(q.room), num(q.id)))
  get('context/preview', async q => {
    const c = context(q)
    const frame = await preview(s, c, signal)
    const live = context(q)
    check(live.joined === c.joined, '权限已变化，请重新预览。')
    return describeSources(s, c, frame)
  })
  get('context/original', q => readOriginals(s, context(q), { seq: num(q.seq), limit: 1 }, true).items[0])
  get('context/summary', q => {
    const c = context(q)
    const row = episode(s, c, num(q.id), true)
    const versions = s.all(
      'SELECT id,version,created,live,engine FROM ctx_episodes WHERE room=? AND lo=? AND hi=? ORDER BY version DESC',
      c.room,
      row.lo,
      row.hi,
    )
    const original = readOriginals(s, c, { summary: row.id, limit: 50 }, true)
    const usage = row.usage ? s.one('SELECT input,output,total FROM usage_log WHERE id=?', row.usage) : null
    return { ...row, versions, original: original.items, usage }
  })
  get('context/points', q => {
    const c = context(q),
      id = num(q.task)
    const row = task(s, c, id, true)
    check(row.hold !== 'removed', '此任务来源已失效。')
    const points = s.all(
      'SELECT id,version,state,reason,created FROM ctx_points WHERE task=? ORDER BY id DESC',
      id,
    )
    const info = points.length ? getPoint(s, c, id, q.id ? num(q.id) : undefined, true) : null
    if (info) info.receipts = receipts(s, c, id, { point: info.id, owner: true, limit: 64 })
    const files = (info?.body?.files || [])
      .map(n => s.one('SELECT id,name,version,updated FROM agent_files WHERE id=?', n))
      .filter(Boolean)
    return { points, point: info, files }
  })
  post('context/rebuild', b => {
    const c = context(b)
    check(
      !rebuilding(s, c.room) && !chat.running.has(c.room) && !chat.hub.has(c.room),
      '请等当前行动或重建结束后再试。',
    )
    const produced = roll(s, c.room, { force: true, batch: 80, reason: '用户重新构建' })
    s.run(
      'DELETE FROM ctx_sessions WHERE task IN (SELECT id FROM ctx_tasks WHERE room=? AND actor=?)',
      c.room,
      c.actor,
    )
    s.run(
      'DELETE FROM semantic_vectors WHERE kind=? AND ref IN (SELECT id FROM ctx_episodes WHERE room=? AND lo>?)',
      'episode',
      c.room,
      c.joined,
    )
    s.run(
      'INSERT INTO ctx_actions(room,actor,action,created) VALUES(?,?,?,?)',
      c.room,
      c.actor,
      '重建索引与下轮上下文',
      Date.now(),
    )
    notify(c.room)
    return { count: produced.length }
  })
  post('context/regenerate', async b => {
    const c = context(b),
      engine = z.enum(['extract', 'local', 'local9']).parse(b.engine)
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(55000)])
    const verify = () => {
      const current = collate(s, c)
      check(
        !current.paused &&
          !chat.running.size &&
          !chat.hub.active.size &&
          !models.local?.active &&
          !models.local9?.active,
        '请在没有其他任务且成员未暂停时使用本地摘要。',
      )
    }
    const work = regenerate(s, c, num(b.id), engine, models, timeout, verify)
    notify(c.room)
    try {
      const id = await work
      return { id }
    } finally {
      notify(c.room)
    }
  })
  post('context/window', b => {
    const c = context(b)
    const p = s.person(c.actor),
      mode = policy(s, c.actor).mode
    const n = z.union([z.literal(0), z.number().int().min(4096).max(100_000_000)]).parse(b.capacity)
    const cap = capKey(p, mode)
    check(!chat.running.has(c.room), '请等本轮结束后更改。')
    s.tx(() => {
      s.set(cap, '0')
      const current = limitFor(s, p, mode)
      check(n === 0 || !current.window || n <= current.window, '超出已知可用窗口，请调低。')
      s.set(cap, String(n))
      s.run('DELETE FROM ctx_sessions WHERE task IN (SELECT id FROM ctx_tasks WHERE actor=?)', c.actor)
    })
    notify(c.room)
  })

  post('context/task', b => {
    const c = context(b),
      id = num(b.task),
      version = num(b.version)
    const action = z.enum(['pause', 'terminate', 'archive', 'continue', 'confirm', 'release']).parse(b.action)
    const row = task(s, c, id, true)
    let project
    if (action === 'continue') {
      check(!s.room(c.room)?.labTopic, '研究行动须通过课题继续。')
      check(!chat.running.has(c.room) && !chat.hub.has(c.room), '本会话已有任务在运行，请稍后。')
      if (row.project) {
        project = currentProject(s, c.room, row.project)
        check(project.phase === row.phase, '工作台已进入其他阶段。')
        canResume(s.room(c.room), project)
        check(
          !s.one(
            "SELECT 1 FROM ctx_tasks WHERE project=? AND phase=? AND id<>? AND hold<>'' AND state NOT IN ('completed','archived','terminated')",
            row.project,
            row.phase,
            id,
          ),
          '其他参与者尚未解除暂停，可先分别解锁。',
        )
      }
    }
    const live = s.one('SELECT 1 FROM ctx_turns WHERE task=? AND ended IS NULL', id)
    const next = ownerAction(s, c, id, action, version)
    if (action === 'continue') {
      if (project) void chat.run(c.room, null, true, 0, false, { project })
      else void chat.run(c.room, c.actor, true, 0, false, { resume: id })
    } else if (live) {
      chat.cancelMember(c.room, c.actor)
      if (row.project) chat.stop(c.room)
    }
    notify(c.room)
    return viewTask(next)
  })
}
