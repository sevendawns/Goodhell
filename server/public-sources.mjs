// Shared public material belongs to the current board. Session-local pages
// (DM, blind opening, private recall) are held in memory and never published.
import { createHash } from 'node:crypto'
import { check, Notice } from './store.mjs'
import { sourceURL, webFailure, webNotice } from './research.mjs'
import { z } from 'zod'
const digest = text => createHash('sha256').update(text).digest('hex')
const id = z.number().int().positive().safe()
export const paging = z.strictObject({
  offset: z.number().int().min(0).max(64000).optional(),
  snapshot: id.optional(),
  refresh: z.boolean().optional(),
  extend: z.boolean().optional(),
})
export function installSources(db) {
  db.exec(`
 CREATE TABLE IF NOT EXISTS web_cards(
   id INTEGER PRIMARY KEY,room TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,project INTEGER NOT NULL,
   scope TEXT NOT NULL,url TEXT NOT NULL,title TEXT NOT NULL,actor TEXT NOT NULL,origin TEXT NOT NULL,created INTEGER NOT NULL,
   UNIQUE(room,project,scope,url)
 );
 CREATE TABLE IF NOT EXISTS web_versions(
   id INTEGER PRIMARY KEY,card INTEGER NOT NULL REFERENCES web_cards(id) ON DELETE CASCADE,
   prior INTEGER REFERENCES web_versions(id) ON DELETE SET NULL,actor TEXT NOT NULL,created INTEGER NOT NULL,
   engine TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,digest TEXT NOT NULL,remoteStart INTEGER NOT NULL,
   remoteNext INTEGER,remoteTotal INTEGER,completeness TEXT NOT NULL
 );
 CREATE INDEX IF NOT EXISTS public_versions ON web_versions(card,id);
 CREATE TABLE IF NOT EXISTS web_visits(
   snapshot INTEGER NOT NULL REFERENCES web_versions(id) ON DELETE CASCADE,actor TEXT NOT NULL,
   lo INTEGER NOT NULL,hi INTEGER NOT NULL,created INTEGER NOT NULL,complete INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(snapshot,actor,lo,hi)
 );
 CREATE TABLE IF NOT EXISTS web_attempts(
   id INTEGER PRIMARY KEY,card INTEGER NOT NULL REFERENCES web_cards(id) ON DELETE CASCADE,actor TEXT NOT NULL,
   created INTEGER NOT NULL,reason TEXT NOT NULL,retry INTEGER NOT NULL,prior INTEGER
 );
 CREATE INDEX IF NOT EXISTS public_failures ON web_attempts(card,id);
 `)
}
export function sourceScope(s, r, actor, project = 0) {
  check(r?.kind === 'group' && (actor === 'me' || r.members.includes(actor)), '无法访问该群的公开资料。')
  if (project) {
    const p = s.one('SELECT access FROM agent_projects WHERE room=? AND id=?', r.id, project)
    check(
      p && (actor === 'me' || JSON.parse(p.access)[actor] === r.joined[actor]),
      '请使用已授权的共享项目。',
    )
  }
  // Without an explicit board we share already posted links only within
  // the same group roster epoch. Rejoining cannot reveal old lookups.
  const scope = project
    ? 'board'
    : digest(JSON.stringify(Object.entries(r.joined).sort(([a], [b]) => a.localeCompare(b))))
  return { s, room: r.id, project, scope, actor }
}
const identity = c => [c.room, c.project, c.scope]
function ensure(c) {
  const current = sourceScope(c.s, c.s.room(c.room), c.actor, c.project)
  check(current.scope === c.scope, '群成员有变化，已停止共享本次查询。')
}
export function knownURL(c, url) {
  return (
    c &&
    c.s.one('SELECT * FROM web_cards WHERE room=? AND project=? AND scope=? AND url=?', ...identity(c), url)
  )
}
function register(c, url, title, origin) {
  c.s.run(
    'INSERT OR IGNORE INTO web_cards(room,project,scope,url,title,actor,origin,created) VALUES(?,?,?,?,?,?,?,?)',
    ...identity(c),
    url,
    (title || new URL(url).hostname).slice(0, 210),
    c.actor,
    origin,
    Date.now(),
  )
  return knownURL(c, url)
}
export function discover(c, sources, kind) {
  if (!c?.project || !sources?.length) return
  ensure(c)
  for (const x of sources.slice(0, 15)) {
    const url = sourceURL(x.url)
    if (url) register(c, url, x.title, kind === 'paper' ? '论文题录' : '搜索摘要')
  }
}
const requests = new WeakMap()
function version(s, card, n) {
  return n
    ? s.one('SELECT * FROM web_versions WHERE card=? AND id=?', card, n)
    : s.one('SELECT * FROM web_versions WHERE card=? AND prior IS NULL ORDER BY id DESC LIMIT 1', card)
}
function stats(s, snapshot) {
  const coverage = new Map()
  for (const x of s.all('SELECT actor,lo,hi FROM web_visits WHERE snapshot=? ORDER BY actor,lo', snapshot)) {
    const item = coverage.get(x.actor) || { actor: x.actor, chars: 0, through: 0, high: 0 }
    item.chars += Math.max(0, x.hi - Math.max(x.lo, item.high))
    if (x.lo <= item.through) item.through = Math.max(item.through, x.hi)
    item.high = Math.max(item.high, x.hi)
    coverage.set(x.actor, item)
  }
  return [...coverage.values()].map(({ high, ...item }) => item)
}
function describe(c, row) {
  const { body, ...meta } = row
  const visits = stats(c.s, row.id)
  return {
    ...meta,
    total: body.length,
    readers: visits,
    received: visits.some(x => x.actor === c.actor && x.through === body.length),
  }
}
export function sourceVersion(c, id) {
  ensure(c)
  const v = c.s.one(
    `SELECT v.*,w.url FROM web_versions v JOIN web_cards w ON w.id=v.card
    WHERE w.room=? AND w.project=? AND w.scope=? AND v.id=?`,
    ...identity(c),
    id,
  )
  check(v, '当前项目没有该网页快照。')
  return { ...describe(c, v), body: v.body }
}
export function sourceList(
  c,
  { query = '', before = Number.MAX_SAFE_INTEGER, pending = false, limit = 20 } = {},
) {
  ensure(c)
  const { s } = c
  const select = `SELECT w.*,
 (SELECT count(*) FROM web_versions WHERE card=w.id) fetches,
 (SELECT count(*) FROM web_attempts WHERE card=w.id) failures,
 (SELECT count(DISTINCT j.actor) FROM web_visits j JOIN web_versions k ON k.id=j.snapshot WHERE k.card=w.id) people,
 (SELECT id FROM web_versions WHERE card=w.id AND prior IS NULL ORDER BY id DESC LIMIT 1) latest,
 (SELECT max(created) FROM web_versions WHERE card=w.id) success,
 (SELECT max(created) FROM web_attempts WHERE card=w.id) failed
 FROM web_cards w WHERE w.room=? AND w.project=? AND w.scope=? AND w.id<?
 AND (instr(lower(w.url),lower(?))>0 OR instr(lower(w.title),lower(?))>0)`
  const items = []
  // Follow only the newest edition. An extension of a previous edition
  // must not replace the current root or hide its unread beginning.
  const list = s.db.prepare(select + ' ORDER BY id DESC')
  for (const row of list.iterate(...identity(c), before, query, query)) {
    const failure = row.failures
      ? s.one(
          'SELECT actor,created,reason,retry,prior FROM web_attempts WHERE card=? ORDER BY id DESC LIMIT 1',
          row.id,
        )
      : null
    const chain = []
    for (
      let r = row.latest && version(s, row.id, row.latest);
      r;
      r = s.one('SELECT * FROM web_versions WHERE card=? AND prior=? ORDER BY id DESC LIMIT 1', row.id, r.id)
    )
      chain.push(describe(c, r))
    const v = chain.at(-1)
    const unresolved = failure && (!row.latest || failure.created > row.success)
    const entire =
      chain[0]?.readers
        .filter(r =>
          chain.every(seg => seg.readers.some(x => x.actor === r.actor && x.through === seg.total)),
        )
        .map(x => x.actor) || []
    const gap = chain.find(x => !x.received)
    const state = unresolved
      ? '待续查'
      : !v
        ? row.origin
        : v.remoteNext
          ? '服务端截断'
          : v.completeness === '维基百科摘要'
            ? '摘要'
            : entire.length
              ? '已取完本地片段'
              : '仅取回部分'
    if (pending && state === '已取完本地片段') continue
    if (items.length === limit) return { items, before: items.at(-1).id }
    const next = gap || chain[0]
    const mine = gap?.readers.find(x => x.actor === c.actor)?.through || 0
    const open = {
      url: row.url,
      ...(row.project ? { project: row.project } : {}),
      ...(next ? { snapshot: next.id, offset: mine } : {}),
    }
    items.push({
      id: row.id,
      title: chain[0]?.title || row.title,
      url: row.url,
      origin: row.origin,
      actor: row.actor,
      created: row.created,
      state,
      fetches: row.fetches,
      people: row.people,
      segments: chain.length,
      entire,
      failures: row.failures,
      failure,
      version: v || null,
      open,
    })
  }
  return { items }
}
export function versionList(c, card, before = Number.MAX_SAFE_INTEGER) {
  ensure(c)
  const rows = c.s.all(
    `SELECT v.* FROM web_versions v JOIN web_cards w ON w.id=v.card
  WHERE w.room=? AND w.project=? AND w.scope=? AND v.card=? AND v.id<? ORDER BY v.id DESC LIMIT 13`,
    ...identity(c),
    card,
    before,
  )
  return {
    items: rows.slice(0, 12).map(v => describe(c, v)),
    before: rows.length > 12 ? rows[11].id : undefined,
  }
}

function segment(v, url, title, { offset = 0 }, cached, limit, shared) {
  const size = Math.min(2400, Math.max(300, limit || 2200))
  check(offset >= 0 && offset < v.body.length, '本地位置超出范围，请按上一次返回的 nextOffset 继续。')
  let end = Math.min(v.body.length, offset + size)
  if (end < v.body.length && /[\ud800-\udbff]/u.test(v.body[end - 1])) end--
  const body = v.body.slice(offset, end)
  const cursor = {
    url,
    ...(v.id ? { snapshot: v.id } : {}),
    ...(shared?.project ? { project: shared.project } : {}),
  }
  const page = {
    ...cursor,
    cached,
    offset,
    end,
    total: v.body.length,
    remoteStart: v.remoteStart,
    remoteTotal: v.remoteTotal,
    completeness: v.completeness,
    remoteNext: v.remoteNext,
    created: v.created,
    ...(end < v.body.length
      ? { nextOffset: end, next: { ...cursor, offset: end } }
      : v.remoteNext && v.id
        ? { nextRemote: { ...cursor, extend: true } }
        : {}),
    notice:
      end < v.body.length
        ? '仅当前片段，按 next 可在本机续读。'
        : v.remoteNext
          ? '已到本地末尾。服务端仍有内容，nextRemote 可能发起一次新的外部请求。'
          : '已到本地快照末尾。不能据此断言网页全文完整或某条信息不存在。',
  }
  return {
    ok: true,
    body,
    sources: [{ title, url, excerpt: body.slice(0, 160), via: v.engine }],
    engine: v.engine,
    page,
    ...(cached ? { reused: true } : {}),
  }
}
async function capture(c, card, prior, request, checkNow) {
  const { s, actor } = c
  const start = prior?.remoteNext || 0
  const now = Date.now()
  let response
  try {
    checkNow()
    response = await request(start)
    checkNow()
    ensure(c)
    if (!response?.ok || !response.page) return { response }
    const page = response.page
    check(
      page.remoteStart === start && page.body?.length && page.body.length <= 64000,
      '网页没有返回可用片段。',
    )
    const title = response.sources?.[0]?.title
    if (title) s.run('UPDATE web_cards SET title=? WHERE id=?', title.slice(0, 210), card.id)
    const n = s.run(
      `INSERT INTO web_versions(card,prior,actor,created,engine,title,body,digest,remoteStart,remoteNext,remoteTotal,completeness)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
      card.id,
      prior?.id || null,
      actor,
      Date.now(),
      response.engine || 'web',
      (title || card.title).slice(0, 210),
      page.body,
      digest(page.body),
      start,
      page.remoteNext,
      page.remoteTotal,
      page.completeness,
    ).lastInsertRowid
    return { version: version(s, card.id, n) }
  } catch (e) {
    checkNow()
    ensure(c)
    const reason = e instanceof Notice ? e.message : '未取得网页片段'
    const retry = webFailure(e)?.retryAfterSeconds
    s.run(
      'INSERT INTO web_attempts(card,actor,created,reason,retry,prior) VALUES(?,?,?,?,?,?)',
      card.id,
      actor,
      now,
      reason.slice(0, 200),
      retry ? Date.now() + retry * 1000 : 0,
      prior?.id || null,
    )
    throw e
  }
}
// Sharing coalesces only this public fetch, never a member's query, prompt,
// model call, grant, read progress or private workspace.
export async function readPublic({ shared: c, local, url, options, request, checkNow, limit }) {
  const a = paging.parse(options || {})
  check(
    !a.refresh || (!a.snapshot && !a.offset && !a.extend),
    '更新网页时请从头获取，不混用旧版本和续读位置。',
  )
  check(!a.extend || (a.snapshot && !a.offset), '请从上一段返回的 nextRemote 继续。')
  checkNow()
  if (!c) {
    check(!a.extend && !a.snapshot, '当前没有访问这份共享快照的权限。')
    let v = local?.get(url)
    if (!v && a.offset) throw webNotice('该行动中没有这份本地快照，请从头读。', 'page_missing')
    const cached = !!v && !a.refresh
    if (!cached) {
      const response = await request(0)
      checkNow()
      if (!response?.page || !local) return response
      v = {
        ...response.page,
        created: Date.now(),
        title: response.sources[0]?.title || url,
        engine: response.engine,
      }
      local.set(url, v)
    }
    return segment(v, url, v.title, a, cached, limit)
  }
  ensure(c)
  const { s } = c
  const card = knownURL(c, url) || (!a.snapshot && !a.offset && register(c, url, null, '公开链接'))
  check(card, '没有授权的网页快照。')
  let v = version(s, card.id, a.snapshot)
  if (a.snapshot || a.offset) check(v, '该快照不属于当前项目或网址。')
  let prior
  if (a.extend) {
    check(
      v.remoteNext && v.remoteNext > v.remoteStart && v.remoteNext <= 1500000,
      '没有可核对的远程续读位置，请查其他来源。',
    )
    prior = v
    v = s.one(
      'SELECT * FROM web_versions WHERE card=? AND prior=? ORDER BY id DESC LIMIT 1',
      card.id,
      prior.id,
    )
  }
  let cached = true
  if (!v || a.refresh) {
    // No silent refresh even after the service restarts. A new root
    // fetch requires refresh:true. A continuation reuses its exact parent.
    if (!requests.has(s)) requests.set(s, new Map())
    const active = requests.get(s),
      key = card.id + '|' + (prior?.id || 0)
    let promise = active.get(key)
    if (!promise) {
      cached = false
      promise = Promise.resolve()
        .then(() => capture(c, card, prior, request, checkNow))
        .finally(() => active.delete(key))
      active.set(key, promise)
    }
    const result = await promise
    checkNow()
    ensure(c)
    if (!result.version) return result.response
    v = result.version
  }
  const part = segment(v, url, v.title, a, cached, limit, c)
  s.run(
    'INSERT OR IGNORE INTO web_visits(snapshot,actor,lo,hi,created) VALUES(?,?,?,?,?)',
    v.id,
    c.actor,
    part.page.offset,
    part.page.end,
    Date.now(),
  )
  const mine = stats(s, v.id).find(x => x.actor === c.actor)
  if (mine.through === v.body.length)
    s.run('UPDATE web_visits SET complete=1 WHERE snapshot=? AND actor=?', v.id, c.actor)
  Object.assign(part.page, { received: mine.chars, through: mine.through, fetcher: v.actor, card: card.id })
  return part
}

// Reports retain a receipt and a digest for each public snapshot. Do not
// redistribute page contents, raw queries or unrelated cards.
export function sourceReceipts(s, t) {
  const rows = s.all(
    `SELECT v.id,v.card,v.title,v.actor,v.created,v.prior,v.digest,v.engine,v.remoteStart,
   v.remoteNext,v.remoteTotal,v.completeness,c.url FROM web_versions v JOIN web_cards c ON c.id=v.card
   WHERE c.room=? AND c.project=? AND c.scope='board' ORDER BY v.id`,
    t.room,
    t.project,
  )
  return rows.map(x => ({ ...x, readers: stats(s, x.id) }))
}

export function mountSources({ s, room, get }) {
  const num = x => z.coerce.number().int().positive().safe().parse(x)
  const context = q => sourceScope(s, room(q.room), 'me', q.project ? num(q.project) : 0)
  const cursor = q => (q.before ? num(q.before) : undefined)
  get('work/sources', q =>
    sourceList(context(q), {
      query: z
        .string()
        .max(120)
        .parse(q.query ?? ''),
      before: cursor(q),
      pending: q.pending === '1',
    }),
  )
  get('work/source', q => sourceVersion(context(q), num(q.snapshot)))
  get('work/versions', q => versionList(context(q), num(q.card), cursor(q)))
  get('work/editions', q => {
    const c = context(q)
    check(c.project, '请选择协作项目。')
    const file = q.file ? num(q.file) : 0
    if (!file) {
      const files = s.all(
        `SELECT f.id,f.name,f.actor,f.version,f.updated FROM agent_files f JOIN work_boards b ON b.project=f.project
       WHERE f.project=? AND f.id<? ORDER BY f.id DESC LIMIT 26`,
        c.project,
        cursor(q) ?? Number.MAX_SAFE_INTEGER,
      )
      return { items: files.slice(0, 25), before: files.length > 25 ? files[24].id : undefined }
    }
    const rows = s.all(
      `SELECT v.file,v.version,v.created,f.name,v.body FROM work_versions v JOIN agent_files f ON v.file=f.id
      JOIN work_boards b ON b.project=f.project WHERE f.project=? AND f.id=? AND v.version<? ORDER BY v.version DESC LIMIT 6`,
      c.project,
      file,
      cursor(q) ?? Number.MAX_SAFE_INTEGER,
    )
    return { items: rows.slice(0, 5), before: rows.length > 5 ? rows[4].version : undefined }
  })
}
