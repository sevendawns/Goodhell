import express from 'express'
import { createServer } from 'node:http'
import { listenLocal } from './loopback.mjs'
import { nativeTaskbar, taskbarAlerts } from './taskbar.mjs'
import { historyRevisions } from './history-revision.mjs'
import { fromOwner, checkChoice, visitSource } from './context/direct.mjs'
import { mountContext } from './context/owner.mjs'
import { recoverWork, freeze, ownerAction } from './context/book.mjs'
import { reportUsage } from './usage.mjs'
import { confirmFlashBill } from './harness/billing.mjs'
import { records } from './records.mjs'
import { z } from 'zod'
import { levels } from './harness/reasoning.mjs'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { existsSync, writeFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { resolve, join } from 'node:path'
import { Store, check, Notice } from './store.mjs'
import { providers, Models } from './providers.mjs'
import { isAgyModel, agyFamily } from './antigravity.mjs'
import {
  adapters,
  activeLimit,
  policy,
  samePolicy,
  savePolicy,
  availability,
  recover,
  audit,
  today,
  collaborationLimits,
} from './harness/policy.mjs'
import { listProjects } from './harness/workspace.mjs'
import { toolList } from './harness/catalog.mjs'
import { Chat } from './chat.mjs'
import { newProject, currentProject, canResume, stateOfWork, linkRecords } from './work.mjs'
import { scheduler, configure, idleInfo } from './autonomy.mjs'
import { historyFor } from './context/retention.mjs'
import { searchPersonal } from './semantic.mjs'
import { experiment } from './experiment.mjs'
import { mountSources } from './public-sources.mjs'
import { experimentScript } from './quick-work.mjs'
import { groupChanges, muted, willingness } from './social.mjs'
import { Research } from './lab/runner.mjs'
import { mountLab } from './lab/routes.mjs'
import { trackMessage } from './lab/core.mjs'
import { labToolList } from './lab/tools.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const id = z.string().regex(/^[a-z0-9_-]{1,60}$/)
const seq = z.number().int().positive().safe()
const continuation = z
  .strictObject({ room: id, anchor: seq, joined: z.number().int().nonnegative().safe() })
  .nullable()
  .optional()
const image = z.string().regex(/^\/files\/[0-9a-f-]{36}\.jpg$/)
const name = z
  .string()
  .trim()
  .min(1)
  .max(24)
  .regex(/^[^\r\n@＠\u0000-\u001f]+$/)
const personSchema = z.object({
  id: id.optional(),
  name,
  avatar: z.union([
    z.string().regex(/^(?:[0-7]|n[0-7][\p{L}\p{N}]|ai-gpt|ai-gemini|(?:meme|bot)(?:[1-9]|1[0-6]))$/u),
    image,
  ]),
  bio: z.string().trim().max(90),
  prompt: z.string().trim().max(2000),
  topics: z.string().trim().max(240),
  ties: z.record(id, z.string().trim().max(180)).optional(),
  talk: z.number().int().min(0).max(100),
  provider: z.enum(providers),
  model: z
    .string()
    .trim()
    .max(150)
    .regex(/^[^\r\n]*$/),
})
const settings = z
  .object({
    name: z.string().trim().max(36),
    notice: z.string().trim().max(700),
    members: z.array(id).min(1).max(24),
    admins: z.array(id).max(24),
    mode: z.enum(['natural', 'mention', 'pause']),
    turns: z.number().int().min(0).max(24),
    followups: z.number().int().min(0).max(10),
    followupOverrides: z.record(id, z.number().int().min(0).max(10)),
    pinned: z.boolean(),
  })
  .partial()
function asSeq(x) {
  return z.coerce.number().int().min(1).safe().parse(x)
}
export async function start({
  dir = join(root, 'data'),
  port = 3721,
  withSamples = false,
  reactionDelay = port === 0 ? 0 : null,
  coordination = true,
  bubbleDelay,
  inject = null,
  semantic = port !== 0,
  idleTimer = port !== 0,
  researchTimer = port !== 0,
  taskbarFlash = port === 3721 && resolve(dir) === resolve(root, 'data') ? nativeTaskbar() : null,
  engine,
  now = Date.now,
} = {}) {
  const store = new Store(resolve(dir), withSamples)
  const stampHistory = historyRevisions(store.db)
  const models = inject?.(store) || new Models(store)
  const clients = new Set()
  const taskbar = taskbarAlerts(store, taskbarFlash, now)
  const notify = (room = '') => {
    taskbar.changed()
    for (const res of clients) res.write('data: ' + JSON.stringify({ room }) + '\n\n')
  }
  const chat = new Chat(store, models, notify, {
    reactionDelay,
    coordination,
    bubbleDelay,
    semantic,
    engine,
    now,
  })
  const app = express()
  const runner = new Research(store, chat, { enabled: researchTimer, now, notify })
  app.disable('x-powered-by')
  let server, host
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy':
        "default-src 'self'; object-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' blob: data:; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'X-Frame-Options': 'DENY',
      'Cache-Control': 'no-store',
    })
    const origin = req.get('origin'),
      site = req.get('sec-fetch-site')
    if (
      req.get('host') !== host ||
      (origin && origin !== 'http://' + host) ||
      (site && !['same-origin', 'none'].includes(site)) ||
      (req.path.startsWith('/api/') && req.path !== '/api/events' && req.get('x-weizuo') !== '1') ||
      (req.method === 'POST' && !req.is('application/json'))
    )
      return res.status(403).end()
    next()
  })
  app.use('/api/lab/document', express.json({ limit: '25mb' }))
  app.use(express.json({ limit: '5mb' }))
  app.get('/health', (_, res) => res.json({ app: 'weizuo', name: 'Goodhell', version: '1.0.0' }))
  app.get('/api/events', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' })
    res.flushHeaders()
    res.write('data: {}\n\n')
    clients.add(res)
    res.on('close', () => clients.delete(res))
  })
  const pulse = setInterval(() => clients.forEach(r => r.write(': ping\n\n')), 20000).unref()
  const get = (route, handler) =>
    app.get('/api/' + route, async (req, res) => res.json((await handler(req.query, req.params)) ?? {}))
  const post = (route, handler) =>
    app.post('/api/' + route, async (req, res) => res.json((await handler(req.body, req.params)) ?? {}))
  function room(x) {
    const r = store.room(id.parse(x))
    check(r, '会话已不存在。')
    return r
  }
  function verifyFile(file) {
    if (file?.startsWith('/files/')) check(existsSync(join(store.dir, file)), '图片不存在。')
  }
  post('settings/taskbar', body => {
    const { enabled } = z.strictObject({ enabled: z.boolean() }).parse(body)
    check(taskbar.status().available, '当前环境不支持任务栏提醒。')
    taskbar.set(enabled)
    notify()
    return taskbar.status()
  })
  get('state', () => ({
    taskbar: taskbar.status(),
    rooms: stampHistory(store.list()),
    people: store.people({ origins: true }).map(p =>
      p.id === 'me'
        ? p
        : {
            ...p,
            control: policy(store, p.id),
          },
    ),
    agents: {
      adapters,
      collaborationLimits,
      available: availability(),
      concurrency: activeLimit(store),
      paused: store.pref('agent:paused') === '1',
    },
    jobs: Object.fromEntries(chat.states),
    models: models.info(),
  }))
  get('records', q => records(store, room(q.room), q))
  get('history', q => {
    const r = room(q.room)
    const limit = q.limit ? Math.min(500, asSeq(q.limit)) : 80
    if (q.around) {
      const n = asSeq(q.around)
      check(store.message(r.id, n), '消息已被删除或不在当前会话中。')
      const half = Math.max(1, Math.floor(limit / 2))
      const left = store.history(r.id, n + 1, half + 1)
      const right = store.history(r.id, undefined, half + 1, n)
      return {
        messages: linkRecords(store, r, [...left.slice(-half), ...right.slice(0, half)]),
        more: left.length > half,
        newer: right.length > half,
      }
    }
    if (q.after) {
      const rows = store.history(r.id, undefined, limit + 1, asSeq(q.after))
      return { messages: linkRecords(store, r, rows.slice(0, limit)), more: true, newer: rows.length > limit }
    }
    const rows = store.history(r.id, q.before ? asSeq(q.before) : undefined, limit + 1)
    return { messages: linkRecords(store, r, rows.slice(-limit)), more: rows.length > limit }
  })
  get('search', q =>
    store.search(
      q.room ? room(q.room).id : '',
      z
        .string()
        .max(120)
        .parse(q.q ?? ''),
      q.star === '1',
    ),
  )
  function contact(value) {
    const owner = id.parse(value)
    check(owner !== 'me' && store.person(owner), '联系人不存在。')
    return owner
  }
  // This combined activity feed is for the local owner UI, never a model input.
  const lifetime = new AbortController()
  mountContext({ store, room, contact, get, post, chat, notify, models, signal: lifetime.signal })
  mountLab({ store, post, get, notify, runner, chat, signal: lifetime.signal })
  get('notes', q => store.personalNotes(contact(q.owner), true))
  get('memory/reviews', q => historyFor(store, contact(q.owner)))
  get('growth', q => {
    const owners = q.owner ? [contact(q.owner)] : room(q.room).members
    return store.all(
      'SELECT * FROM notes WHERE owner IN (' +
        owners.map(() => '?').join(',') +
        ") AND kind!='memory' AND archived=0 ORDER BY id DESC",
      ...owners,
    )
  })
  post('memory/search', b => {
    const owner = contact(b.owner)
    const target = b.room ? room(b.room) : null
    const kind = z.enum(['recall', 'history']).parse(b.kind)
    const query = z.string().trim().min(1).max(300).parse(b.query)
    return searchPersonal(store, {
      room: target?.id,
      owner,
      kind,
      query,
      limit: 12,
      signal: AbortSignal.timeout(90000),
    })
  })
  // Owner console only. None of these administrative endpoints are MCP tools.
  get('usage', q => reportUsage(store, Number(z.enum(['1', '7', '30', '0']).parse(q.days ?? '7')), now()))
  post('usage/balance', () => models.deepBalance())
  get('agents', q => {
    const r = room(q.room)
    const actor = q.actor ? id.parse(q.actor) : ''
    const issues = q.issues === '1'
    const members = r.members.map(actor => ({ actor, usage: today(store, actor) }))
    const files = store.all(
      'SELECT id,actor,name,project,privateRoom,version,updated,length(body) size FROM agent_files WHERE privateRoom=? OR (privateRoom IS NULL AND project IS NULL AND actor IN (SELECT value FROM json_each(?))) ORDER BY updated DESC LIMIT 100',
      r.id,
      JSON.stringify(r.members),
    )
    return {
      coordination:
        r.kind === 'group'
          ? store.all(
              `SELECT t.*,p.name AS similarName,substr(m.body,1,200) AS similarText
           FROM talk_log t LEFT JOIN messages m ON m.room=t.room AND m.seq=t.similar
           LEFT JOIN people p ON p.id=m.sender
           WHERE t.room=? AND (?='' OR t.actor=?) ORDER BY t.id DESC LIMIT 80`,
              r.id,
              actor,
              actor,
            )
          : [],
      runs: audit(store, r.id, issues || actor ? 60 : 35, { actor, issues }),
      faults: store.all(
        `SELECT f.*, f.provider='agy' AND f.reason='Antigravity 未完成本次发言，请检查官方 CLI 登录、模型权限和剩余额度。'
         AND EXISTS(SELECT 1 FROM memory_cycles m JOIN ctx_turns t ON t.id=m.turn
          WHERE m.actor=f.actor AND m.room=f.room AND m.status='已中断' AND t.event='consolidate'
          AND t.mode='light' AND t.provider=f.provider AND t.model=f.model AND t.reason=f.reason
          AND f.started BETWEEN t.started AND t.ended+1000
          AND NOT EXISTS (SELECT 1 FROM memory_choices d WHERE d.cycle=m.id)) AS legacyReview
         FROM action_faults f WHERE room=? AND (?='' OR actor=?) ORDER BY id DESC LIMIT 40`,
        r.id,
        actor,
        actor,
      ),
      tools: [...toolList, ...labToolList],
      members,
      projects: listProjects(store, r),
      files,
      mail: store.all(
        'SELECT m.*, (SELECT json_array_length(past) FROM ctx_letters WHERE mail=m.id ORDER BY run DESC LIMIT 1) AS recalled FROM agent_mail m WHERE m.room=? ORDER BY m.id DESC LIMIT 50',
        r.id,
      ),
    }
  })
  get('agents/file', q => {
    const file = store.one('SELECT * FROM agent_files WHERE id=?', asSeq(q.id))
    check(file, '文件已经不存在。')
    return file
  })
  function invalidateMember(actor, paused) {
    const held = paused === undefined ? runner.settingsChanged(actor) : runner.memberPolicy(actor, paused)
    for (const r of store.list()) if (r.members.includes(actor)) chat.cancelMember(r.id, actor)
    return !!held
  }
  post('agents/control', b => {
    const actor = contact(b.actor)
    const pauseOnly =
      Object.keys(b.policy || {}).length === 1 &&
      typeof b.policy?.paused === 'boolean' &&
      b.flashStatement === undefined
    const previous = policy(store, actor)
    const next = store.tx(() => {
      const result = savePolicy(store, actor, {
        ...previous,
        ...b.policy,
        paused: pauseOnly ? b.policy.paused : previous.paused,
      })
      if (b.flashStatement !== undefined) {
        check(result.settleFlash && result.mode === 'native', '请先启用 Flash 按用量结算。')
        confirmFlashBill(store, actor, b.flashStatement)
      }
      return result
    })
    const changed = !samePolicy(previous, next)
    const held = changed && invalidateMember(actor, pauseOnly ? next.paused : undefined)
    if (changed || b.flashStatement !== undefined) notify()
    return b.withStatus === true ? { policy: next, changed, held } : next
  })
  post('agents/global', b => {
    const input = z
      .strictObject({
        paused: z.boolean().optional(),
        concurrency: z.number().int().min(1).max(6).optional(),
      })
      .parse(b)
    if (input.paused != null) store.set('agent:paused', input.paused ? '1' : '0')
    if (input.concurrency) store.set('agent:concurrency', String(input.concurrency))
    if (input.paused) freeze(store, { reason: '用户暂停全部成员' })
    if (input.paused) runner.pauseFor({ reason: '用户暂停全部成员。' })
    if (input.paused) for (const r of store.list()) chat.stop(r.id)
    notify()
  })
  post('agents/stop', b => {
    const r = room(b.room)
    const run = asSeq(b.run)
    const row = store.one(
      "SELECT actor FROM agent_runs WHERE id=? AND room=? AND status='running'",
      run,
      r.id,
    )
    if (row) {
      if (r.labTopic) runner.pauseFor({ room: r.id, reason: '用户在行动中心终止了研究行动。' })
      freeze(store, { room: r.id, actor: row.actor, active: true, reason: '用户终止本轮行动' })
      chat.hub.stop({ run })
      chat.cancelMember(r.id, row.actor)
    }
    notify(r.id)
  })
  mountSources({ s: store, room, get })
  get('work', q => {
    const r = room(q.room)
    return {
      ...stateOfWork(store, r.id, q.project ? asSeq(q.project) : null, q.seq ? asSeq(q.seq) : null),
      idle: idleInfo(store, r, now()),
    }
  })
  post('work/settings', b => {
    const r = room(b.room)
    check(!r.labTopic, '请通过研究室设置该课题的权限。')
    const next = configure(store, r, b, now())
    const revoked = [
      ...(r.lab && !next.lab ? ['run_experiment'] : []),
      ...(r.web && !next.web ? ['web_search', 'read_source', 'search_papers'] : []),
    ]
    if (revoked.length) freeze(store, { room: r.id, tools: revoked, reason: '会话工具已关闭' })
    if (next.web !== r.web || next.lab !== r.lab || chat.states.get(r.id)?.idle) chat.stop(r.id)
    if (b.daily !== undefined && b.daily === 0)
      for (const [id, state] of chat.states) if (state.idle) chat.stop(id)
    notify()
    return next
  })
  post('work/start', b => {
    const r = room(b.room)
    check(!r.labTopic, '请在研究室启动，或回到普通群使用快速协作。')
    check(!chat.running.has(r.id), '本群还有对话在进行，请稍候或先停止。')
    const project = b.project ? currentProject(store, r.id, seq.parse(b.project)) : newProject(store, r, b)
    if (b.project) canResume(r, project)
    void chat.run(r.id, null, true, 0, false, { project })
    return project
  })
  post('work/try', b => {
    check(room(b.room).lab, '本会话未启用实验。')
    return experiment(z.string().trim().min(1).max(6000).parse(b.code), AbortSignal.timeout(6000))
  })
  post('work/replay', async b => {
    const r = room(b.room)
    check(r.lab, '本会话未启用实验。')
    const x = experimentScript(store, r, 'me', seq.parse(b.entry))
    const result = await experiment(x.input, AbortSignal.timeout(6000))
    return { ...result, original: x.id, matches: !!(result.ok && x.body === result.body) }
  })
  post('persons', async body => {
    // An editor may have been open while the member changed their signature.
    // Keep untouched profile fields at their current values.
    const previous = body?.id ? store.person(id.parse(body.id)) : null
    if (body?.id) check(previous, '联系人不存在。')
    let p = personSchema.parse(previous ? { ...previous, ...body } : body)
    if (
      p.provider === 'agy' &&
      agyFamily(p.model) === 'claude' &&
      (previous?.provider !== p.provider || previous?.model !== p.model)
    ) {
      await models.requireAgyModel(p.model)
      if (previous) {
        const live = store.person(previous.id)
        check(
          live && live.provider === previous.provider && live.model === previous.model,
          '联系人或型号已变化，请重新打开后再保存。',
        )
        p = personSchema.parse({ ...live, ...body })
      }
    }
    check(
      !/^(自己|我|系统|群动态|群主|管理员|全体成员|所有人)$/.test(p.name) || p.id === 'me',
      '请换一个称呼。',
    )
    verifyFile(p.avatar)
    if (!['local', 'local9'].includes(p.provider)) check(p.model, '请指定模型 ID。')
    if (p.provider === 'codex') check(/^gpt-[\w.-]+$/.test(p.model), '请从目录中选择 GPT 型号。')
    if (p.provider === 'agy')
      check(isAgyModel(p.model), '请从 Antigravity 目录中选择 Gemini 或 Claude 型号。')
    if (p.id === 'me') check(p.provider === 'local')
    const { ties, ...profile } = p
    const before = p.id && store.person(p.id)
    const changedProfile =
      !before ||
      !isDeepStrictEqual({ ...before }, profile) ||
      (ties &&
        !isDeepStrictEqual(
          Object.fromEntries(
            store.all('SELECT other,body FROM ties WHERE owner=?', p.id).map(x => [x.other, x.body]),
          ),
          Object.fromEntries(Object.entries(ties).filter(([, body]) => body)),
        ))
    let changedControl = false
    const result = store.tx(() => {
      const person = changedProfile ? store.savePerson(p) : before
      if (p.id !== 'me' && body.control) {
        const current = policy(store, person.id)
        const saved = savePolicy(store, person.id, {
          ...current,
          ...body.control,
          ...(p.id ? { paused: current.paused } : {}),
        })
        changedControl = !samePolicy(current, saved)
      }
      return person
    })
    if (!changedProfile && !changedControl) return result
    if (p.id === 'me') {
      for (const r of store.list()) if (!r.labTopic) chat.stop(r.id)
    } else if (p.id) invalidateMember(p.id)
    notify()
    return result
  })
  post('persons/remove', b => {
    store.deletePerson(id.parse(b.id))
    notify()
  })
  post('rooms', body => {
    const opts = z
      .object({
        kind: z.enum(['group', 'direct']),
        introduce: z.boolean().default(true),
        members: z.array(id).min(1).max(24),
        name: z.string().trim().max(36).default(''),
      })
      .parse(body)
    if (opts.kind === 'direct') opts.name = ''
    const r = store.tx(() => {
      const created = store.createRoom(opts)
      if (created.kind === 'group' && opts.introduce) groupChanges(store, null, created)
      return created
    })
    notify(r.id)
    if (r.kind === 'group' && opts.introduce) void chat.run(r.id)
    return r
  })
  post('rooms/leave', body => {
    const r = room(body.id)
    check(!r.labTopic, '请在研究室调整课题成员。')
    const member = contact(body.member)
    check(r.kind === 'group' && r.members.includes(member), '联系人已不在群里。')
    const next = store.tx(() => {
      const updated = store.changeRoom(r, { members: r.members.filter(x => x !== member) })
      groupChanges(store, r, updated)
      return updated
    })
    notify(r.id)
    void chat.run(r.id)
    return next
  })
  post('rooms/invite', body => {
    const r = room(body.id)
    check(!r.labTopic, '请在研究室邀请成员。')
    check(r.kind === 'group', '私聊不能邀请新成员。')
    const selected = z.array(id).min(1).max(24).parse(body.members)
    const added = [...new Set(selected)].filter(x => !r.members.includes(x))
    if (!added.length) return r
    const result = store.tx(() => {
      const result = store.changeRoom(r, { members: [...r.members, ...added] })
      groupChanges(store, r, result)
      return result
    })
    notify(r.id)
    void chat.run(r.id)
    return result
  })
  post('rooms/update', body => {
    const r = room(body.id)
    const changes = settings.parse(body)
    check(!r.labTopic || Object.keys(changes).every(k => k === 'pinned'), '请在研究室管理课题。')
    const { result, event } = store.tx(() => {
      const result = store.changeRoom(r, changes)
      const event = groupChanges(store, r, result)
      return { result, event }
    })
    if (Object.keys(changes).some(k => k !== 'pinned')) chat.stop(r.id)
    notify(r.id)
    if (event && event.event !== 'roles') void chat.run(r.id)
    return result
  })
  post('rooms/mute', body => {
    const r = room(body.id)
    const target = contact(body.target)
    const minutes = z.number().int().min(0).max(1440).parse(body.minutes)
    const event = store.tx(() => store.setMute(r, 'me', target, minutes))
    if (event && r.labTopic) runner.pauseFor({ room: r.id, reason: '课题成员权限已变更。' })
    if (event) chat.cancelMember(r.id, target)
    notify(r.id)
    return store.room(r.id)
  })
  post('rooms/remove', body => {
    const r = room(body.id)
    check(!r.labTopic, '请在研究室归档课题。')
    chat.stop(r.id)
    store.tx(() => store.removeRoom(r))
    notify(r.id)
  })
  post('rooms/read', b => {
    const r = room(b.id)
    const n = seq.parse(b.seq)
    if (r.seen < n) {
      store.read(r.id, n)
      notify(r.id)
    }
  })
  post('send', b => {
    const r = room(b.room)
    const data = z
      .object({
        body: z.string().trim().max(4000),
        pic: z.union([image, z.literal('')]).default(''),
        sharePic: z.boolean().default(false),
        quote: seq.nullable().default(null),
        continuation,
        visit: continuation,
      })
      .parse(b)
    verifyFile(data.pic)
    if (data.pic && data.sharePic)
      check(
        !store.one('SELECT seq FROM messages WHERE pic=? AND room<>?', data.pic, r.id) &&
          !store.one('SELECT id FROM agent_mail WHERE pic=?', data.pic),
        '请在图片原会话中发送，或重新从本机选择图片。',
      )
    const message = store.tx(() => {
      const m = store.addMessage(
        r,
        'me',
        data.body,
        data.pic,
        data.quote,
        Date.now(),
        false,
        data.sharePic,
        !r.labTopic,
      )
      if (r.labTopic) trackMessage(store, m)
      fromOwner(store, r, m, data.continuation, data.visit)
      store.read(r.id, m.seq)
      return m
    })
    if (r.labTopic) {
      chat.hub.push(message)
      runner.wake(r.labTopic)
      notify(r.id)
    } else chat.receive(message)
    return message
  })
  post('talk', b => {
    const r = room(b.room)
    if (r.labTopic) {
      check(b.stop, '请在研究室启动或继续本课题。')
      runner.pauseFor({ room: r.id })
      return
    }
    if (b.stop) {
      freeze(store, { room: r.id, active: true, reason: '用户停止本轮行动' })
      chat.stop(r.id)
    } else {
      const target = b.who ? id.parse(b.who) : null
      check(!target || r.members.includes(target), '这位成员已离开。')
      check(!target || !muted(r, target), '这位成员正在禁言中。')
      const free = b.free ? z.number().int().min(2).max(16).parse(b.free) : 0
      if (free)
        check(
          !target &&
            r.kind === 'group' &&
            r.members.filter(x => willingness(r, store.person(x)) > 0).length >= 2,
          '自由聊天需要至少两名愿意主动发言的成员。',
        )
      let resume
      if (target && b.retry === true) {
        const failed = chat.states.get(r.id)?.errors?.find(x => x.who === target)
        check(failed, '此条失败记录已变化，请刷新后查看。')
        if (failed) {
          const attempt = store.one(
            'SELECT task FROM ctx_turns WHERE room=? AND actor=? AND joined=? AND anchor=? ORDER BY id DESC LIMIT 1',
            r.id,
            target,
            r.joined[target],
            failed.anchor,
          )
          if (attempt?.task) {
            const row = store.one('SELECT * FROM ctx_tasks WHERE id=?', attempt.task)
            check(
              row &&
                !row.project &&
                (!row.hold || row.hold === 'review') &&
                ['active', 'interrupted'].includes(row.state),
              '本次已有工作记录。请在「行动中心 → 上下文 → 工作记忆」核查回执并手动继续。',
            )
            // Only a deliberate retry of this failed turn releases a review
            // hold. Unknown dispatches, user stops and revoked tools stay locked.
            ownerAction(
              store,
              { actor: target, room: r.id, joined: r.joined[target] },
              row.id,
              'continue',
              row.version,
            )
            resume = row.id
          }
        }
      }
      const selection =
        b.retry === true
          ? undefined
          : b.visit
            ? visitSource(store, r, continuation.parse(b.visit))
            : continuation.parse(b.continuation)
      if (selection) checkChoice(store, r, selection)
      void chat.run(r.id, target, true, free, b.retry === true, { resume, selection })
    }
  })
  post('messages/update', b => {
    const r = room(b.room),
      n = seq.parse(b.seq)
    const m = store.message(r.id, n)
    check(m, '消息已不存在。')
    if (b.remove === true) {
      if (r.labTopic) runner.pauseFor({ room: r.id, reason: '讨论记录变更，请核对关联依据。' })
      chat.stop(r.id)
      store.tx(() => {
        if (r.labTopic)
          store.run(
            "UPDATE lab_events SET body='此讨论已被删除',attention=0 WHERE topic=? AND ref=? AND kind='chat'",
            r.labTopic,
            n,
          )
        store.removeMessage(r.id, n)
      })
    } else store.run('UPDATE messages SET star=? WHERE room=? AND seq=?', +z.boolean().parse(b.star), r.id, n)
    notify(r.id)
  })
  post('notes', b => {
    const owner = contact(b.owner)
    const bodyText = z.string().trim().min(1).max(550)
    const localOnly = z.boolean().optional().parse(b.localOnly)
    if (b.id) {
      const n = store.one('SELECT * FROM notes WHERE owner=? AND id=?', owner, seq.parse(b.id))
      check(n, '记录不存在。')
      if (b.quiet !== undefined) {
        check(['memory', 'event', 'reflect'].includes(n.kind) && !n.archived, '这类记录不支持暂停自动回忆。')
        if (z.boolean().parse(b.quiet))
          store.run('INSERT OR IGNORE INTO memory_holds VALUES(?,?)', n.id, Date.now())
        else store.run('DELETE FROM memory_holds WHERE note=?', n.id)
      } else if (b.remove) store.run('DELETE FROM notes WHERE owner=? AND id=?', owner, n.id)
      else if (b.restore === true && n.archived)
        store.run('UPDATE notes SET archived=0 WHERE owner=? AND id=?', owner, n.id)
      else {
        const body = b.body === undefined ? n.body : bodyText.parse(b.body)
        check(
          localOnly !== true ||
            (!['profile', 'setting'].includes(n.kind) && store.room(n.room)?.kind === 'direct'),
          '只有来自私聊的记忆和个人感受能设为仅私聊。',
        )
        if (body !== n.body || +(localOnly ?? n.localOnly) !== n.localOnly)
          store.run(
            'UPDATE notes SET body=?,localOnly=? WHERE owner=? AND id=?',
            body,
            +(localOnly ?? n.localOnly),
            owner,
            n.id,
          )
      }
    } else {
      const r = b.room ? room(b.room) : null
      check(localOnly !== true || r?.kind === 'direct')
      store.note(
        r?.id ?? null,
        owner,
        bodyText.parse(b.body),
        b.source ? seq.parse(b.source) : null,
        'memory',
        null,
        localOnly,
      )
    }
    for (const r of store.list())
      if (r.members.includes(owner) && chat.running.has(r.id)) chat.cancelMember(r.id, owner)
    notify()
  })
  post('upload', b => {
    const bin = Buffer.from(z.string().max(5000000).parse(b.data), 'base64')
    check(
      bin.length > 4 && bin[0] === 0xff && bin[1] === 0xd8 && bin[2] === 0xff && bin.at(-1) === 0xd9,
      '请使用小于 3 MB 的照片。',
    )
    const file = '/files/' + randomUUID() + '.jpg'
    writeFileSync(join(store.dir, file), bin, { flag: 'wx' })
    return { file }
  })
  post('models/save', async b => {
    const { provider, key, base, remove } = z
      .object({
        provider: z.enum(providers),
        base: z.string().max(400).default(''),
        key: z
          .string()
          .trim()
          .max(4096)
          .regex(/^[^\r\n]*$/)
          .default(''),
        remove: z.boolean().default(false),
      })
      .parse(b)
    await models.save(provider, key, base, remove)
    notify()
  })
  post('models/list', b => models.list(z.enum(providers).parse(b.provider)))
  post('models/effort', async b => {
    const provider = z.enum(providers).parse(b.provider)
    const model = z.string().max(150).parse(b.model)
    const rows = ['codex', 'agy'].includes(provider) ? await models.list(provider) : []
    return levels(provider, model, rows)
  })
  post('models/quota', b =>
    models.quota(
      z.enum(['codex', 'agy']).parse(b.provider),
      b.cached !== true,
      z.string().max(150).optional().parse(b.model),
    ),
  )
  post('models/limit', b => {
    store.set('limit', String(z.number().int().min(0).max(10000).parse(b.limit)))
    notify()
  })
  post('auth', b =>
    models.auth(z.enum(['status', 'login', 'disconnect', 'cancel', 'enable']).parse(b.action)),
  )
  post('quit', () => {
    setTimeout(() => close(), 160)
    return { ok: true }
  })
  app.use(
    '/files',
    express.static(join(store.dir, 'files'), { index: false, dotfiles: 'deny', redirect: false }),
  )
  const ui = port === 0 && process.env.WEIZUO_TEST_UI === '1' ? 'test-artifacts/ui-next' : 'dist'
  app.use(express.static(join(root, ui), { redirect: false }))
  app.use((_req, res) => res.status(404).json({ error: '未找到请求内容。' }))
  app.use((e, _req, res, _next) => {
    const message =
      e instanceof Notice
        ? e.message
        : e instanceof z.ZodError
          ? '请检查输入格式或长度（' + String(e.issues[0].path[0] ?? '内容') + '）。'
          : e.type === 'entity.too.large'
            ? '内容太大。'
            : '未能完成操作，请重试。'
    if (!(e instanceof Notice) && !(e instanceof z.ZodError)) console.warn('operation failed', e.name, e.code)
    res.status(400).json({ error: message })
  })
  let idle
  let closed = false
  function close() {
    if (closed) return
    closed = true
    taskbar.close()
    lifetime.abort()
    if (host) runner.close()
    idle?.close()
    clearInterval(pulse)
    for (const client of clients) client.end()
    if (host) chat.shutdown()
    models.close()
    server?.close()
    server?.closeAllConnections()
    store.close()
  }
  server = createServer(app)
  try {
    host = '127.0.0.1:' + (await listenLocal(server, port))
  } catch (e) {
    close()
    throw e
  }
  // Recover partial work only after the port is ours. A second launch cannot
  // pause a running desktop session. No paid job resumes automatically.
  recoverWork(store)
  store.run('DELETE FROM ctx_sessions WHERE updated<?', Date.now() - 86400000)
  recover(store)
  store.run("UPDATE projects SET status='paused' WHERE status='running'")
  store.run("UPDATE idle_log SET outcome='服务已停止' WHERE outcome='进行中'")
  store.run("UPDATE memory_cycles SET status='已中断' WHERE status='整理中'")
  idle = scheduler(store, chat, { enabled: idleTimer, now })
  runner.ready()
  return { store, chat, models, idle, runner, url: 'http://' + host, close }
}
// A desktop-owned server must not turn into an invisible, billable daemon
// if its tray process crashes. An explicitly launched CLI server has no lease.
export function desktopLease(service, input) {
  const stop = () => service.close()
  input.once('end', stop)
  input.once('error', stop)
  input.resume()
  input.unref?.()
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const service = await start({ withSamples: false })
  if (process.argv.includes('--desktop')) desktopLease(service, process.stdin)
  console.log('Goodhell ' + service.url)
  process.on('SIGTERM', service.close)
  process.on('SIGINT', service.close)
  process.on('exit', () => service.models.close())
}
