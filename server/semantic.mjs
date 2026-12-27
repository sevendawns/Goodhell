// Only the local owner API and the acting member can request search results.
// Apply room/author permissions in SQLite before bringing a vector into ranking.
import { setImmediate as yieldIO } from 'node:timers/promises'
import { embed } from './embeddings.mjs'
export { embed }
import { createHash } from 'node:crypto'
import { check } from './store.mjs'
import { noMemory } from './social.mjs'
import { decisionJoin, memoryLabel, strength, pausedSources } from './context/retention.mjs'

const modelVersion = 'bge-small-zh-v1.5-q8:cls:2:'
export const dot = (a, b) => {
  if (!b || a.length !== b.length) return 0
  let value = 0
  for (let i = 0; i < a.length; i++) value += a[i] * b[i]
  return value
}
export const fingerprint = body =>
  createHash('sha256')
    .update(modelVersion + body)
    .digest('hex')
const words = t =>
  t
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '')
function scoreWords(query) {
  const keys = new Set()
  for (let i = 0; i < query.length - 1; i++) keys.add(query.slice(i, i + 2))
  return body => {
    if (!query) return 0
    const candidate = words(body)
    if (candidate.includes(query)) return 1
    let matches = 0
    for (const key of keys) if (candidate.includes(key)) matches++
    return matches / (keys.size || 1)
  }
}
// Keep the best records plus a few reserves in case a source is removed while
// the local encoder runs. Never retain a conversation's entire vector matrix.
export function keepTop(rows, row, score, size, byId = false) {
  const ahead = x =>
    score > x.score ||
    (score === x.score && (!byId && row.created !== x.created ? row.created > x.created : row.id > x.id))
  if (rows.length === size && !ahead(rows.at(-1))) return
  let lo = 0,
    hi = rows.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (ahead(rows[mid])) hi = mid
    else lo = mid + 1
  }
  rows.splice(lo, 0, { ...row, score })
  if (rows.length > size) rows.pop()
}
const pageSize = 320
function candidates(store, kind, owner, r, through, before, auto) {
  if (kind === 'history')
    return store.all(
      "SELECT m.seq AS id,m.seq AS source,m.room,m.body,m.created,m.sender,'history' AS kind,p.name AS author,v.digest,v.vector FROM messages m JOIN people p ON p.id=m.sender LEFT JOIN semantic_vectors v ON v.kind='history' AND v.ref=m.seq WHERE m.room=? AND m.seq>? AND m.seq<=? AND m.event='' AND length(trim(m.body))>0 ORDER BY m.seq DESC LIMIT ?",
      r.id,
      r.joined[owner],
      Math.min(through, before - 1),
      pageSize,
    )
  return store.all(
    `SELECT n.id,n.source,n.room,n.body,n.created,n.kind,n.localOnly,n.target,v.digest,v.vector,d.op retention,d.decided
      FROM notes n ${decisionJoin} LEFT JOIN semantic_vectors v ON v.kind='recall' AND v.ref=n.id WHERE n.owner=? AND n.archived=0 ${auto ? 'AND n.id NOT IN (SELECT note FROM memory_quiet)' : ''} AND length(trim(n.body))>0 AND (n.localOnly=0 OR n.room=?) AND (n.source IS NULL OR n.room IS NOT ? OR n.source<=?) AND n.id<? ORDER BY n.id DESC LIMIT ?`,
    owner,
    r?.id ?? null,
    r?.id ?? null,
    through,
    before,
    pageSize,
  )
}
// Work in small batches. A concurrent group may request the same history for
// multiple speakers, but a single indexing queue per store avoids duplicate work.
const queues = new WeakMap()
export function cachedVector(vector, digest, body) {
  if (vector?.byteLength !== 2048 || digest !== fingerprint(body)) return
  return vector.byteOffset % 4
    ? new Float32Array(Uint8Array.from(vector).buffer)
    : new Float32Array(vector.buffer, vector.byteOffset, 512)
}
async function scopedSearch(
  store,
  {
    kind,
    owner,
    room,
    query,
    through = Number.MAX_SAFE_INTEGER,
    before = Number.MAX_SAFE_INTEGER,
    limit = 6,
    signal,
    auto = false,
  },
) {
  signal?.throwIfAborted()
  check(!store.closed && (kind === 'history' || kind === 'recall'), '检索类型无效。')
  const r = room ? store.room(room) : null
  check(
    owner !== 'me' &&
      store.person(owner) &&
      (!room || r?.members.includes(owner)) &&
      (kind !== 'history' || r),
    '无法访问这段记录。',
  )
  const cue = String(query || '')
    .trim()
    .slice(0, 300)
  check(cue, '请提供想回忆的主题。')
  const validate = () => {
    signal?.throwIfAborted()
    check(!store.closed, '服务已停止。')
    const live = room ? store.room(room) : null
    check(
      !room || (live?.members.includes(owner) && live.joined[owner] === r.joined[owner]),
      '群成员已变化，请重新检索。',
    )
  }
  const exclude =
    auto && kind === 'history'
      ? new Set(
          store
            .all('SELECT source FROM notes WHERE room=? AND owner=? AND source IS NOT NULL', room, owner)
            .map(n => n.source),
        )
      : null
  if (exclude) for (const seq of pausedSources(store, owner)) exclude.add(seq)
  const lexicalScore = scoreWords(words(cue))
  const threshold = auto ? (/[?？]|记得|上次|聊过|那次|以前/.test(cue) ? 0.5 : 0.62) : 0.36
  const count = Math.max(32, limit * 3)
  const pending = [],
    semantic = [],
    literal = []
  let queryVector,
    any = false
  const weight = row => (auto ? Math.min(1.2, strength(row.retention, row.decided)) : 1)
  const rank = (row, vector, lexical) => {
    const score = dot(queryVector, vector) + 0.23 * lexical
    if (score > threshold && score * weight(row) > threshold)
      keepTop(semantic, row, score * weight(row), count)
  }
  async function index() {
    if (!queryVector || !pending.length) return
    pending.sort((a, b) => a.body.length - b.body.length)
    for (let i = 0; i < pending.length; i += 12) {
      validate()
      const batch = pending.slice(i, i + 12)
      let vectors
      try {
        vectors = await embed(batch.map(x => x.body))
      } catch {
        validate()
        queryVector = null
        break
      }
      validate()
      store.tx(() => {
        for (const [j, row] of batch.entries()) {
          if (!valid(row)) continue
          const v = vectors[j]
          rank(row, v, row.score)
          store.run(
            'INSERT OR REPLACE INTO semantic_vectors VALUES (?,?,?,?)',
            kind,
            row.id,
            fingerprint(row.body),
            Buffer.from(v.buffer, v.byteOffset, v.byteLength),
          )
        }
      })
    }
    pending.length = 0
  }
  function valid(row) {
    const current =
      kind === 'history'
        ? store.one("SELECT body FROM messages WHERE seq=? AND room=? AND event=''", row.id, room)
        : store.one(
            'SELECT body FROM notes WHERE id=? AND owner=? AND archived=0 AND (localOnly=0 OR room=?)' +
              (auto ? ' AND id NOT IN (SELECT note FROM memory_quiet)' : ''),
            row.id,
            owner,
            room ?? null,
          )
    return current?.body === row.body
  }
  let cursor = kind === 'history' ? before : Number.MAX_SAFE_INTEGER
  let start = performance.now()
  for (;;) {
    const rows = candidates(store, kind, owner, r, through, cursor, auto)
    for (const source of rows) {
      if (
        kind === 'history'
          ? noMemory(source.body) || exclude?.has(source.id)
          : auto && (!['memory', 'event', 'reflect'].includes(source.kind) || source.retention === 'revise')
      )
        continue
      if (!any) {
        any = true
        try {
          ;[queryVector] = await embed([cue])
        } catch {
          queryVector = null
        }
        validate()
      }
      const lexical = lexicalScore(source.body)
      const vector = source.vector,
        digest = source.digest
      delete source.digest
      delete source.vector
      if (lexical > 0 && (!auto || weight(source) >= 0.5))
        keepTop(literal, source, lexical * weight(source), count)
      if (!queryVector) continue
      const encoded = cachedVector(vector, digest, source.body)
      if (encoded) rank(source, encoded, lexical)
      else if (auto) keepTop(pending, source, lexical, 80, true)
      else pending.push({ ...source, score: lexical })
    }
    // Explicit searches still visit every eligible source, including very old
    // items. Automatic recall encodes only its best 80 missing vectors.
    if (!auto) await index()
    if (rows.length < pageSize) break
    cursor = rows.at(-1).id
    if (performance.now() - start >= 7) {
      await yieldIO(undefined, { signal })
      validate()
      start = performance.now()
    }
  }
  await index()
  validate()
  const result = []
  for (const row of queryVector ? semantic : literal) {
    if (!valid(row)) continue
    result.push(row)
    if (result.length >= limit) break
  }
  return { mode: queryVector ? 'semantic' : any ? 'keyword' : 'empty', results: result }
}
export function searchPersonal(store, options) {
  const task = (queues.get(store) || Promise.resolve()).then(() => scopedSearch(store, options))
  queues.set(
    store,
    task.catch(() => {}),
  )
  return task
}
const noteLabels = {
  memory: '记忆',
  event: '经历',
  reflect: '反思',
  values: '价值观',
  goal: '长期目标',
  setting: '补充设定',
  profile: '资料变化',
  relation: '关系',
  self: '自我认知',
}
function asMemory(row) {
  return {
    id: row.id,
    text: row.body,
    when: row.created,
    localOnly: !!row.localOnly,
    kind: row.kind,
    status: memoryLabel(row.retention),
  }
}
export async function augment(store, r, view, through, signal) {
  const cue = view.turns.at(-1)
  if (!cue || cue.event || cue.self || cue.text.length < 3 || noMemory(cue.text)) return
  const opts = { room: r.id, owner: view.speaker.id, query: cue.text, through, signal, auto: true, limit: 3 }
  const disabled = store.disabledTools(view.speaker.id)
  const matches = disabled.includes('search_memory')
    ? { results: [] }
    : await searchPersonal(store, { ...opts, kind: 'recall' })
  const extra = matches.results
    .filter(n => !view.memory.some(m => m.id === n.id) && !view.direction.some(m => m.id === n.id))
    .slice(0, 2)
    .map(asMemory)
  if (
    !disabled.includes('read_group_history') &&
    /记得|记不记|回忆|约好|之前|以前|提到|曾经|聊过|上次|那次|昨天|平常|平时|前些|说过|当时|先前|偏好|喜欢|一般喝|爱吃|爱喝/.test(
      cue.text,
    )
  ) {
    const { results } = await searchPersonal(store, { ...opts, kind: 'history', before: view.turns[0].seq })
    for (const h of results.slice(0, 2)) {
      const body = h.body.slice(0, 180)
      if (!view.memory.some(n => n.text.includes(body)))
        extra.push({
          history: true,
          seq: h.id,
          text: h.author + '曾说「' + body + '」',
          when: h.created,
          localOnly: r.kind === 'direct',
        })
    }
  }
  view.memory.unshift(...extra)
}
export async function recallTool(store, r, view, kind, query, through, signal, alsoHistory = false) {
  const before =
    kind === 'history' && !view.turns.at(-1)?.self && view.turns.at(-1)?.seq === through
      ? through
      : Number.MAX_SAFE_INTEGER
  const { results, mode } = await searchPersonal(store, {
    kind,
    owner: view.speaker.id,
    room: r.id,
    query,
    through,
    before,
    limit: 6,
    signal,
  })
  view.context?.book.link(
    kind === 'history' ? 'message' : 'note',
    results.map(x => x.id),
  )
  const lines = []
  for (const h of results) {
    const date = new Date(h.created).toLocaleString('zh-CN')
    if (kind === 'history') {
      lines.push('[' + date + '] ' + h.author + '：' + h.body.slice(0, 520))
      if (r.kind === 'direct') view.memory.push({ text: h.body, when: h.created, localOnly: true })
    } else {
      if (!view.memory.some(x => x.id === h.id)) view.memory.push(asMemory(h))
      const label = noteLabels[h.kind] || '记录'
      const related = h.target ? ' · ' + (store.person(h.target)?.name || '旧成员') : ''
      lines.push(
        '#' +
          h.id +
          ' [' +
          date +
          '] ' +
          label +
          (memoryLabel(h.retention) ? ' [' + memoryLabel(h.retention) + ']' : '') +
          related +
          (h.localOnly ? ' [仅此私聊]' : '') +
          ' ' +
          h.body.slice(0, 520),
      )
    }
  }
  if (
    kind === 'recall' &&
    (alsoHistory || !lines.length) &&
    !store.disabledTools(view.speaker.id).includes('read_group_history')
  ) {
    const extra = await recallTool(store, r, view, 'history', query, through, signal)
    if (!extra.body.includes('没有找到相关记录。'))
      lines.push(
        '另附相关聊天原文，不是个人笔记。请优先按真实发言核对，不能据此推断之后是否履约。\n' +
          extra.body.slice(0, 2100),
      )
  }
  return {
    ok: true,
    private: true,
    body:
      (kind === 'recall' ? '你的个人记录' : '本会话可见的旧消息') +
      '，仅供自己参考。' +
      (mode === 'keyword' ? '语义模型不可用，按字词匹配。' : '') +
      '\n' +
      (lines.join('\n') || '没有找到相关记录。'),
  }
}
