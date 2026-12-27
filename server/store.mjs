import { estimate, clipTokens } from './context/budget.mjs'
import { installContext } from './context/schema.mjs'
import {
  installRetention,
  decisionJoin,
  rankMemory,
  memoryLabel,
  pausedSources,
} from './context/retention.mjs'
import { install } from './harness/schema.mjs'
import { installLab } from './lab/schema.mjs'
import { installQuickWork } from './quick-work.mjs'
import { installSources } from './public-sources.mjs'
import { installLinks, linksFor, hint } from './message-links.mjs'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { seed, samplePerson, sampleTie } from './seed.mjs'
import { muted, willingness, noMemory } from './social.mjs'

export class Notice extends Error {}
export function check(ok, message = '请求无效') {
  if (!ok) throw new Notice(message)
}
const unique = xs => [...new Set(xs)]
const unpack = ({ members, joined, admins, mutes, followupOverrides, ...r }) => ({
  ...r,
  members: JSON.parse(members),
  joined: JSON.parse(joined),
  followupOverrides: JSON.parse(followupOverrides || '{}'),
  admins: JSON.parse(admins || '[]'),
  mutes: Object.fromEntries(
    Object.entries(JSON.parse(mutes || '{}')).filter(([, until]) => until > Date.now()),
  ),
})
const needles = s =>
  new Set(
    s
      .toLowerCase()
      .match(/[\p{L}\d]+/gu)
      ?.flatMap(word =>
        word.length < 3 ? [word] : Array.from({ length: word.length - 1 }, (_, i) => word.slice(i, i + 2)),
      ) ?? [],
  )

export class Store {
  // Only prepared programs are shared, never query results or other connections.
  // Dynamic SQL (optional filters/placeholders) must not grow this unbounded.
  #reads = new Map()
  #reader(sql) {
    if (!/^\s*(?:SELECT|WITH)\b/i.test(sql)) return this.db.prepare(sql)
    let query = this.#reads.get(sql)
    if (query) this.#reads.delete(sql)
    else {
      query = this.db.prepare(sql)
      if (this.#reads.size >= 256) this.#reads.delete(this.#reads.keys().next().value)
    }
    this.#reads.set(sql, query)
    return query
  }
  constructor(dir, withSamples = false) {
    mkdirSync(join(dir, 'files'), { recursive: true })
    this.dir = dir
    this.db = new DatabaseSync(join(dir, 'weizuo.sqlite'))
    this.db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    PRAGMA busy_timeout=3000;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS people(id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, avatar TEXT NOT NULL, bio TEXT, prompt TEXT, topics TEXT, talk INTEGER, provider TEXT, model TEXT);
    CREATE TABLE IF NOT EXISTS ties(owner TEXT REFERENCES people(id) ON DELETE CASCADE,other TEXT REFERENCES people(id) ON DELETE CASCADE,body TEXT NOT NULL,PRIMARY KEY(owner,other));
    CREATE TABLE IF NOT EXISTS rooms(id TEXT PRIMARY KEY,kind TEXT,name TEXT,notice TEXT,members TEXT,joined TEXT,mode TEXT,turns INTEGER,pinned INTEGER,seen INTEGER,created INTEGER);
    CREATE TABLE IF NOT EXISTS messages(seq INTEGER PRIMARY KEY AUTOINCREMENT,room TEXT REFERENCES rooms(id) ON DELETE CASCADE,sender TEXT REFERENCES people(id),body TEXT,pic TEXT,quote INTEGER,created INTEGER,star INTEGER DEFAULT 0);
    CREATE INDEX IF NOT EXISTS room_posts ON messages(room,seq);
    CREATE TABLE IF NOT EXISTS receipts(seq INTEGER NOT NULL REFERENCES messages(seq) ON DELETE CASCADE,reader TEXT NOT NULL,PRIMARY KEY(seq,reader));
    CREATE TABLE IF NOT EXISTS notes(id INTEGER PRIMARY KEY AUTOINCREMENT,room TEXT REFERENCES rooms(id) ON DELETE CASCADE,owner TEXT REFERENCES people(id),body TEXT,source INTEGER,created INTEGER);
    CREATE INDEX IF NOT EXISTS memory_scope ON notes(room,owner,id);
    CREATE TABLE IF NOT EXISTS prefs(key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS calls(day TEXT, provider TEXT, total INTEGER, PRIMARY KEY(day,provider));
   `)
    // Additive migration. Keep v0.1 chat history and never guess a historic model.
    this.tx(() => {
      install(this.db)
      const add = (table, key, decl) => {
        if (!this.all('PRAGMA table_info(' + table + ')').some(c => c.name === key))
          this.db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + key + ' ' + decl)
      }
      add('messages', 'provider', 'TEXT')
      add('messages', 'model', 'TEXT')
      add('messages', 'event', "TEXT NOT NULL DEFAULT ''")
      add('rooms', 'admins', "TEXT NOT NULL DEFAULT '[]'")
      add('rooms', 'mutes', "TEXT NOT NULL DEFAULT '{}'")
      // Direct conversations are offline unless the user explicitly enables web tools.
      if (!this.all('PRAGMA table_info(rooms)').some(c => c.name === 'web')) {
        add('rooms', 'web', 'INTEGER NOT NULL DEFAULT 1')
        this.run("UPDATE rooms SET web=0 WHERE kind='direct'")
      }
      add('rooms', 'lab', 'INTEGER NOT NULL DEFAULT 1')
      add('rooms', 'autonomy', "TEXT NOT NULL DEFAULT 'off'")
      add('rooms', 'idleMinutes', 'INTEGER NOT NULL DEFAULT 30')
      add('rooms', 'quietFrom', 'INTEGER NOT NULL DEFAULT 23')
      add('rooms', 'quietTo', 'INTEGER NOT NULL DEFAULT 8')
      add('rooms', 'nextIdle', 'INTEGER NOT NULL DEFAULT 0')
      this.db.exec(`
      CREATE TABLE IF NOT EXISTS idle_usage(day TEXT PRIMARY KEY,total INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS idle_schedule(
        room TEXT REFERENCES rooms(id) ON DELETE CASCADE,
        actor TEXT REFERENCES people(id) ON DELETE CASCADE,
        last INTEGER NOT NULL DEFAULT 0, next INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(room,actor)
      );
      CREATE TABLE IF NOT EXISTS idle_log(
        id INTEGER PRIMARY KEY AUTOINCREMENT,room TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
        actor TEXT NOT NULL,provider TEXT NOT NULL,at INTEGER NOT NULL,outcome TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idle_activity ON idle_log(room,id);
      CREATE TABLE IF NOT EXISTS projects(
        id INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
        goal TEXT NOT NULL, plan TEXT NOT NULL, lead TEXT NOT NULL, phase TEXT NOT NULL, status TEXT NOT NULL,
        seq INTEGER NOT NULL REFERENCES messages(seq) ON DELETE CASCADE, created INTEGER NOT NULL, updated INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS project_group ON projects(room,id);
      CREATE TABLE IF NOT EXISTS work_items(
        id INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
        project INTEGER REFERENCES projects(id) ON DELETE CASCADE,
        seq INTEGER REFERENCES messages(seq) ON DELETE CASCADE, actor TEXT NOT NULL,
        kind TEXT NOT NULL, phase TEXT NOT NULL, input TEXT NOT NULL, body TEXT NOT NULL,
        refs TEXT NOT NULL, ok INTEGER NOT NULL, shared INTEGER NOT NULL, created INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS work_group ON work_items(room,id);
      CREATE INDEX IF NOT EXISTS work_msg ON work_items(seq);
      CREATE INDEX IF NOT EXISTS work_project ON work_items(project,phase,actor);
      `)
      // No existing image was ever authorized for delivery to a model.
      add('messages', 'sharePic', 'INTEGER NOT NULL DEFAULT 0')
      add('messages', 'picAlt', "TEXT NOT NULL DEFAULT ''")
      add('agent_mail', 'pic', "TEXT NOT NULL DEFAULT ''")
      add('agent_mail', 'picAlt', "TEXT NOT NULL DEFAULT ''")
      add('rooms', 'followups', 'INTEGER NOT NULL DEFAULT 3')
      add('rooms', 'followupOverrides', "TEXT NOT NULL DEFAULT '{}'")
      this.run("UPDATE rooms SET followups=0 WHERE kind='direct' AND followups!=0")
      if (!this.pref('parallel-v1')) {
        this.run("UPDATE rooms SET turns=0 WHERE kind='group' AND turns=2")
        this.set('parallel-v1', '1')
      }
      if (!this.pref('untrackedThrough'))
        this.set('untrackedThrough', String(this.one('SELECT max(seq) n FROM messages').n ?? 0))
      this.untrackedThrough = Number(this.pref('untrackedThrough'))
      add('notes', 'kind', "TEXT NOT NULL DEFAULT 'memory'")
      add('notes', 'target', 'TEXT')
      if (!this.all('PRAGMA table_info(notes)').some(c => c.name === 'localOnly')) {
        add('notes', 'localOnly', 'INTEGER NOT NULL DEFAULT 0')
        // Preserve the original confidentiality of existing one-to-one records.
        this.run("UPDATE notes SET localOnly=1 WHERE room IN (SELECT id FROM rooms WHERE kind='direct')")
      }
      add('notes', 'archived', 'INTEGER NOT NULL DEFAULT 0')
      this.db.exec(`
      CREATE TABLE IF NOT EXISTS semantic_vectors(
        kind TEXT NOT NULL,ref INTEGER NOT NULL,digest TEXT NOT NULL,vector BLOB NOT NULL,PRIMARY KEY(kind,ref)
      );
      CREATE TRIGGER IF NOT EXISTS remove_note_vector AFTER DELETE ON notes BEGIN
        DELETE FROM semantic_vectors WHERE kind='recall' AND ref=old.id;
      END;
      CREATE TRIGGER IF NOT EXISTS edit_note_vector AFTER UPDATE OF body,archived,localOnly ON notes BEGIN
        DELETE FROM semantic_vectors WHERE kind='recall' AND ref=old.id;
      END;
      CREATE TRIGGER IF NOT EXISTS remove_message_vector AFTER DELETE ON messages BEGIN
        DELETE FROM semantic_vectors WHERE kind='history' AND ref=old.seq;
      END;
      CREATE TRIGGER IF NOT EXISTS edit_message_vector AFTER UPDATE OF body ON messages BEGIN
        DELETE FROM semantic_vectors WHERE kind='history' AND ref=old.seq;
      END;`)
      this.db.exec('CREATE INDEX IF NOT EXISTS personal_notes ON notes(owner,archived,id)')
      this.db.exec('CREATE INDEX IF NOT EXISTS note_topics ON notes(room,owner,kind,target,id)')
      this.db.exec(`CREATE INDEX IF NOT EXISTS active_settings ON notes(owner,id)
        WHERE kind='setting' AND archived=0 AND localOnly=0;
        CREATE INDEX IF NOT EXISTS room_incoming ON messages(room,seq) WHERE sender!='me';`)
      installContext(this.db)
      installRetention(this.db)
      installLab(this.db)
      installQuickWork(this.db)
      installSources(this.db)
      installLinks(this.db)
    })
    if (!this.person('me'))
      this.tx(() => {
        if (withSamples) seed(this)
        else
          this.savePerson({
            id: 'me',
            name: '我',
            avatar: '0',
            bio: '',
            prompt: '',
            topics: '',
            talk: 50,
            provider: 'local',
            model: '',
          })
      })
  }
  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }
  all(sql, ...args) {
    return this.#reader(sql).all(...args)
  }
  one(sql, ...args) {
    return this.#reader(sql).get(...args)
  }
  run(sql, ...args) {
    return this.db.prepare(sql).run(...args)
  }
  pref(key, alt = null) {
    return this.one('SELECT value FROM prefs WHERE key=?', key)?.value ?? alt
  }
  set(key, v) {
    this.run('INSERT OR REPLACE INTO prefs VALUES (?,?)', key, v)
  }
  day() {
    return new Date().toLocaleDateString('sv-SE')
  }
  counts() {
    // Keep all receipts, including pre-upgrade ones. A paid research request
    // belongs to the cash ledger only, even on the day we change versions.
    const day = this.day()
    const rows = this.all('SELECT provider,total FROM calls WHERE day=?', day)
    for (const paid of rows.filter(r => ['deepseek', 'anthropic'].includes(r.provider))) {
      const start = new Date(day + 'T00:00:00')
      const end = new Date(+start)
      end.setDate(end.getDate() + 1)
      const { n } = this.one(
        `SELECT count(*) n FROM usage_log u JOIN lab_charges c ON c.usage=u.id
        WHERE u.provider=? AND u.started>=? AND u.started<?`,
        paid.provider,
        +start,
        +end,
      )
      paid.total = Math.max(0, paid.total - n)
    }
    return rows
  }
  bill(provider, researchCash = false) {
    if (researchCash && ['deepseek', 'anthropic'].includes(provider)) {
      check(Number(this.pref('limit', '30')) > 0, '已关闭外部模型请求。')
    } else if (provider !== 'local') {
      const total = this.counts().reduce((n, x) => n + (x.provider === 'local' ? 0 : x.total), 0)
      check(total < Number(this.pref('limit', '30')), '今天的外部请求次数已达上限。可在模型设置中调整。')
    }
    this.run(
      'INSERT INTO calls VALUES(?,?,1) ON CONFLICT(day,provider) DO UPDATE SET total=total+1',
      this.day(),
      provider,
    )
  }
  people({ origins = false } = {}) {
    const rows = this.all(`SELECT p.*,
      coalesce((SELECT body FROM notes WHERE owner=p.id AND kind='setting' AND archived=0 AND localOnly=0 ORDER BY id DESC LIMIT 1),'') setting
      ${origins ? ",coalesce((SELECT prompt FROM agent_origins WHERE actor=p.id),'') original" : ''}
      FROM people p ORDER BY p.rowid`)
    const ties = this.all('SELECT * FROM ties')
    const byOwner = new Map()
    for (const t of ties) {
      if (!byOwner.has(t.owner)) byOwner.set(t.owner, [])
      byOwner.get(t.owner).push([t.other, t.body])
    }
    return rows.map(p => {
      if (origins && p.id === 'me') delete p.original
      return { ...p, ties: Object.fromEntries(byOwner.get(p.id) || []) }
    })
  }
  person(id) {
    return this.one('SELECT * FROM people WHERE id=?', id)
  }
  savePerson(p) {
    const id = p.id || randomUUID()
    const entries = p.ties ? Object.entries(p.ties).filter(([, v]) => v.trim()) : null
    if (entries)
      check(
        entries.every(([other]) => other !== id && this.person(other)),
        '关系中有不存在的联系人。',
      )
    check(
      !this.one('SELECT id FROM people WHERE name=? COLLATE NOCASE AND id!=?', p.name, id),
      '这个名字已经有人用了，请换一个。',
    )
    this.run(
      `INSERT INTO people VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
    name=excluded.name,avatar=excluded.avatar,bio=excluded.bio,prompt=excluded.prompt,topics=excluded.topics,talk=excluded.talk,provider=excluded.provider,model=excluded.model`,
      id,
      p.name,
      p.avatar,
      p.bio,
      p.prompt,
      p.topics,
      p.talk,
      p.provider,
      p.model,
    )
    if (id !== 'me')
      this.run('INSERT OR IGNORE INTO agent_origins(actor,prompt) VALUES(?,?)', id, p.prompt || '')
    if (entries) {
      this.run('DELETE FROM ties WHERE owner=?', id)
      for (const [other, v] of entries) this.run('INSERT INTO ties VALUES(?,?,?)', id, other, v.trim())
    }
    return this.person(id)
  }
  deletePerson(id) {
    check(id !== 'me' && this.person(id))
    check(
      !this.one('SELECT 1 FROM lab_people WHERE actor=?', id),
      '该成员仍属于研究室。请保留联系人以便追溯研究。',
    )
    check(
      !this.all('SELECT * FROM rooms')
        .map(unpack)
        .some(r => r.members.includes(id)) && !this.one('SELECT seq FROM messages WHERE sender=?', id),
      '此人仍有关联会话或历史发言。请先移出群聊并处理相关记录。',
    )
    this.run('DELETE FROM notes WHERE owner=?', id)
    this.run('DELETE FROM people WHERE id=?', id)
  }
  validateMembers(members) {
    check(
      members.length > 0 &&
        members.length <= 24 &&
        unique(members).length === members.length &&
        members.every(id => id !== 'me' && this.person(id)),
      '请选 1 到 24 位不同的联系人。',
    )
  }
  createRoom({
    id = randomUUID(),
    kind = 'group',
    members,
    name = '',
    notice = '',
    pinned = false,
    followups = 3,
    created = Date.now(),
  }) {
    this.validateMembers(members)
    check(Number.isInteger(followups) && followups >= 0 && followups <= 10, '请检查自动接话次数。')
    if (kind === 'direct') {
      check(members.length === 1)
      id = 'dm_' + members[0]
      const previous = this.room(id)
      if (previous) return previous
    } else check(name.trim().length, '请填写群名称。')
    const joined = Object.fromEntries(members.map(x => [x, 0]))
    this.run(
      'INSERT INTO rooms(id,kind,name,notice,members,joined,mode,turns,pinned,seen,created,followups) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
      id,
      kind,
      name,
      notice,
      JSON.stringify(members),
      JSON.stringify(joined),
      'natural',
      kind === 'direct' ? 1 : 0,
      +pinned,
      0,
      created,
      kind === 'direct' ? 0 : followups,
    )
    if (kind === 'direct') this.run('UPDATE rooms SET web=0 WHERE id=?', id)
    return this.room(id)
  }
  room(id) {
    const r = this.one('SELECT * FROM rooms WHERE id=?', id)
    if (r && id.startsWith('lab_')) r.labTopic = this.one('SELECT id FROM lab_topics WHERE room=?', id)?.id
    return r ? unpack(r) : null
  }
  changeRoom(r, opts) {
    const { members, name, notice, mode, turns, followups, pinned } = { ...r, ...opts }
    const overrides =
      opts.followupOverrides ??
      Object.fromEntries(Object.entries(r.followupOverrides || {}).filter(([id]) => members.includes(id)))
    check(
      overrides &&
        typeof overrides === 'object' &&
        !Array.isArray(overrides) &&
        Object.entries(overrides).every(
          ([id, n]) => r.kind === 'group' && members.includes(id) && Number.isInteger(n) && n >= 0 && n <= 10,
        ),
      '只能为本群成员设置 0 到 10 次接话。',
    )
    const admins = opts.admins ?? r.admins.filter(id => members.includes(id))
    check(
      Array.isArray(admins) &&
        admins.length === new Set(admins).size &&
        admins.every(id => members.includes(id)) &&
        (r.kind === 'group' || !admins.length),
      '只能将本群成员设为管理员。',
    )
    const mutes = Object.fromEntries(
      Object.entries(r.mutes).filter(
        ([id, until]) => members.includes(id) && !admins.includes(id) && until > Date.now(),
      ),
    )
    this.validateMembers(members)
    check(Number.isInteger(followups) && followups >= 0 && followups <= 10, '请检查自动接话次数。')
    if (r.kind === 'direct') {
      check(
        r.members.join() === members.join() &&
          !name &&
          !notice &&
          mode !== 'mention' &&
          turns === 1 &&
          followups === 0,
        '私聊不能更换成员。',
      )
    } else check(name.trim().length, '请填写群名称。')
    const last = this.last(r.id)?.seq || 0
    const joined = Object.fromEntries(members.map(id => [id, r.joined[id] ?? last]))
    // Leaving cuts off the transcript and role privileges. The person's own memories remain.
    this.run(
      'UPDATE rooms SET members=?,joined=?,name=?,notice=?,mode=?,turns=?,followups=?,pinned=?,admins=?,mutes=?,followupOverrides=? WHERE id=?',
      JSON.stringify(members),
      JSON.stringify(joined),
      name,
      notice,
      mode,
      turns,
      followups,
      +pinned,
      JSON.stringify(admins),
      JSON.stringify(mutes),
      JSON.stringify(overrides),
      r.id,
    )
    return this.room(r.id)
  }
  removeRoom(r) {
    check(!r.labTopic, '请在研究室归档课题。')
    // Preserve personal records without a dangling link to a deleted transcript.
    this.run('UPDATE notes SET room=NULL,source=NULL WHERE room=? AND localOnly=0', r.id)
    this.run('DELETE FROM rooms WHERE id=?', r.id)
  }
  groupEvent(r, actor, type, body) {
    check(r.kind === 'group' && (actor === 'me' || r.members.includes(actor)))
    const seq = this.run(
      "INSERT INTO messages(room,sender,body,pic,created,event) VALUES(?,?,?,'',?,?)",
      r.id,
      actor,
      body,
      Date.now(),
      type,
    ).lastInsertRowid
    return this.message(r.id, seq)
  }
  setMute(r, actor, target, minutes) {
    check(r.kind === 'group' && (actor === 'me' || r.admins.includes(actor)), '只有群主和管理员可以禁言。')
    check(
      r.members.includes(target) && !r.admins.includes(target) && actor !== target,
      '只能禁言本群的普通成员。',
    )
    check(Number.isInteger(minutes) && minutes >= 0 && minutes <= 1440, '禁言时间应在 1 分钟和 24 小时之间。')
    if (!minutes && !muted(r, target)) return null
    const mutes = { ...r.mutes }
    if (minutes) mutes[target] = Date.now() + minutes * 60000
    else delete mutes[target]
    this.run('UPDATE rooms SET mutes=? WHERE id=?', JSON.stringify(mutes), r.id)
    const a = this.person(actor).name,
      b = this.person(target).name
    return this.groupEvent(
      r,
      actor,
      'mute',
      minutes ? a + ' 将 ' + b + ' 禁言 ' + minutes + ' 分钟' : a + ' 解除了 ' + b + ' 的禁言',
    )
  }
  list() {
    const rooms = this.all(`SELECT r.*,l.id labTopic,l.state labState,l.stage labStage,
      (SELECT seq FROM messages WHERE room=r.id ORDER BY seq DESC LIMIT 1) lastSeq,
      (SELECT count(*) FROM messages WHERE room=r.id AND sender!='me' AND seq>r.seen) unread
      FROM rooms r LEFT JOIN lab_topics l ON l.room=r.id ORDER BY r.rowid`)
    const seqs = rooms.map(r => r.lastSeq).filter(Boolean)
    const last = new Map(
      (seqs.length
        ? this.all(
            'SELECT * FROM messages WHERE seq IN (SELECT value FROM json_each(?))',
            JSON.stringify(seqs),
          )
        : []
      ).map(m => [m.seq, m]),
    )
    return rooms
      .map(({ lastSeq, labTopic, labStage, labState, ...row }) => ({
        ...unpack(row),
        ...(row.id.startsWith('lab_') && labTopic ? { labTopic, labStage, labState } : {}),
        last: last.get(lastSeq) ?? null,
      }))
      .sort((a, b) => b.pinned - a.pinned || (b.last?.created ?? b.created) - (a.last?.created ?? a.created))
  }
  last(id) {
    return this.one('SELECT * FROM messages WHERE room=? ORDER BY seq DESC LIMIT 1', id)
  }
  read(id, seq = this.last(id)?.seq || 0) {
    this.run('UPDATE rooms SET seen=max(seen,?) WHERE id=?', Math.min(seq, this.last(id)?.seq || 0), id)
  }
  message(id, seq) {
    return this.one('SELECT * FROM messages WHERE room=? AND seq=?', id, seq)
  }
  processed(room, owner, turns) {
    check(room.members.includes(owner))
    // Keep FULL durability without committing once per message in the batch.
    const ids = turns.filter(t => t.seq > this.untrackedThrough && !t.missingPic).map(t => t.seq)
    if (!ids.length) return
    this.run(
      `INSERT OR IGNORE INTO receipts(seq,reader)
      SELECT seq,? FROM messages WHERE seq IN (SELECT value FROM json_each(?))
       AND room=? AND sender<>? AND seq>?`,
      owner,
      JSON.stringify(ids),
      room.id,
      owner,
      room.joined[owner],
    )
  }
  // A private reply may quote the recipient's own public post, never the reverse.
  quoteTarget(room, n, sender) {
    const same = this.message(room.id, n)
    if (same) return same
    if (room.kind !== 'direct' || sender !== 'me') return null
    const source = this.one('SELECT * FROM messages WHERE seq=? AND sender=?', n, room.members[0])
    if (!source) return null
    const origin = this.room(source.room)
    if (
      origin?.kind !== 'group' ||
      !origin.members.includes(source.sender) ||
      source.seq <= origin.joined[source.sender]
    )
      return null
    return { ...source, origin: origin.name }
  }
  history(id, before = Number.MAX_SAFE_INTEGER, limit = 80, after = 0) {
    const rows = this.all(
      `SELECT m.*, (SELECT count(*) FROM receipts WHERE seq=m.seq)
        + CASE WHEN m.sender!='me' AND m.seq<=r.seen THEN 1 ELSE 0 END AS readCount
        FROM messages m LEFT JOIN rooms r ON m.room=r.id
        WHERE m.room=? AND m.seq<? AND m.seq>? ORDER BY m.seq ${after ? 'ASC' : 'DESC'} LIMIT ?`,
      id,
      before,
      after,
      limit,
    )
    if (!after) rows.reverse()
    const seqs = unique(rows.filter(m => m.quote).map(m => m.quote))
    const quoted = new Map(
      (seqs.length
        ? this.all(
            'SELECT * FROM messages WHERE seq IN (SELECT value FROM json_each(?)) AND room=?',
            JSON.stringify(seqs),
            id,
          )
        : []
      ).map(m => [m.seq, m]),
    )
    // The owner may quote this DM partner's earlier public message. Keep
    // those exceptional lookups behind the original membership check.
    let current
    const quote = m => {
      if (!m.quote) return null
      if (quoted.has(m.quote)) return { ...quoted.get(m.quote) }
      if (m.sender !== 'me') return null
      current ??= this.room(id)
      return current?.kind === 'direct' ? (this.quoteTarget(current, m.quote, m.sender) ?? null) : null
    }
    const posts = rows.map(m => ({
      ...m,
      // The previous client never collected AI receipts. Do not show old messages as unread.
      readCount: m.seq <= this.untrackedThrough ? null : m.readCount,
      quoted: quote(m),
    }))
    const links = linksFor(
      this,
      id,
      posts.map(m => m.seq),
    )
    for (const m of posts) if (links.has(m.seq)) m.related = links.get(m.seq)
    return posts
  }
  search(id, q, star) {
    return this.all(
      `SELECT * FROM messages WHERE instr(lower(body),lower(?))>0 ${id ? 'AND room=?' : ''} ${star ? 'AND star=1' : ''} ORDER BY seq DESC LIMIT 150`,
      q,
      ...(id ? [id] : []),
    )
  }
  addMessage(
    room,
    sender,
    body,
    pic = '',
    quote = null,
    created = Date.now(),
    sample = false,
    sharePic = false,
    collect = true,
    picAlt = '',
  ) {
    check(sender === 'me' || room.members.includes(sender), '该成员不在此会话。')
    check(sender === 'me' || !muted(room, sender), '这位成员已被禁言。')
    check(body.trim() || pic, '请输入消息。')
    if (quote !== null)
      check(this.quoteTarget(room, quote, sender), '无法引用。私聊只能引用对方在共同群组的原发言。')
    const author = !sample && sender !== 'me' ? this.person(sender) : null
    const seq = this.run(
      'INSERT INTO messages(room,sender,body,pic,quote,created,provider,model,sharePic,picAlt) VALUES(?,?,?,?,?,?,?,?,?,?)',
      room.id,
      sender,
      body,
      pic,
      quote,
      created,
      author?.provider ?? null,
      author?.model ?? null,
      pic && sharePic ? 1 : 0,
      pic && sharePic ? picAlt.slice(0, 420) : '',
    ).lastInsertRowid
    const m = this.message(room.id, seq)
    if (!sample && body && collect) this.learn(room, m)
    return m
  }
  removeMessage(room, seq) {
    this.run('DELETE FROM notes WHERE room=? AND source=?', room, seq)
    this.run('UPDATE messages SET quote=NULL WHERE quote=?', seq)
    this.run('DELETE FROM messages WHERE room=? AND seq=?', room, seq)
    this.run('UPDATE rooms SET seen=min(seen,?) WHERE id=?', this.last(room)?.seq ?? 0, room)
  }
  note(room, owner, body, source = null, kind = 'memory', target = null, localOnly) {
    const r = room ? this.room(room) : null
    check(
      room ? r?.members.includes(owner) : owner !== 'me' && this.person(owner) && !source && !localOnly,
      '只能给本人添加记忆。',
    )
    if (source != null)
      check(this.message(room, source) && source > r.joined[owner], '该成员当时没有看到这条消息。')
    return this.run(
      'INSERT INTO notes(room,owner,body,source,created,kind,target,localOnly) VALUES(?,?,?,?,?,?,?,?)',
      room,
      owner,
      body,
      source,
      Date.now(),
      kind,
      target,
      +(localOnly ?? r?.kind === 'direct'),
    ).lastInsertRowid
  }
  personalNotes(owner, includeArchived = false) {
    return this.all(
      'SELECT n.*,d.op AS retention,d.decided,n.id IN (SELECT note FROM memory_holds) AS quiet,n.id IN (SELECT note FROM memory_quiet) AS inactive FROM notes n ' +
        decisionJoin +
        ' WHERE n.owner=? ' +
        (includeArchived ? '' : 'AND n.archived=0 AND n.id NOT IN (SELECT note FROM memory_quiet) ') +
        'ORDER BY n.id DESC',
      owner,
    )
  }
  grow(r, message, update, visibleThrough = message.seq - 1) {
    const owner = message.sender
    if (!update || owner === 'me') return
    check(this.last(r.id)?.seq === message.seq)
    this.reflect(r, owner, update, visibleThrough, message.seq, () => r.kind === 'direct')
  }
  reflect(r, owner, update, visibleThrough, source, keepPrivate) {
    const save = (kind, body, target = null) => {
      if (typeof body !== 'string') return
      const clean = body
        .replace(/[\u0000-\u001f]+/g, ' ')
        .trim()
        .slice(0, kind === 'event' ? 550 : 180)
      if (!clean || /^(?:无|暂无|不变|无变化|没有|跳过|空|none|n\/a|null|-)。?$/i.test(clean)) return
      const local = keepPrivate(clean)
      const old = this.one(
        'SELECT body FROM notes WHERE owner=? AND kind=? AND target IS ? AND archived=0 AND localOnly=? ORDER BY id DESC LIMIT 1',
        owner,
        kind,
        target,
        +local,
      )
      if (old?.body !== clean) this.note(r.id, owner, clean, source, kind, target, local)
    }
    save('self', update.self)
    save('event', update.remember)
    const target = ['me', ...r.members].find(
      id => id !== owner && this.person(id)?.name === update.with?.trim?.(),
    )
    if (
      target &&
      this.one(
        "SELECT seq FROM messages WHERE room=? AND sender=? AND event='' AND seq>? AND seq<=? LIMIT 1",
        r.id,
        target,
        Math.max(r.joined[owner], r.joined[target] ?? 0),
        visibleThrough,
      )
    )
      save('relation', update.impression, target)
  }
  disabledTools(actor) {
    const row = this.one('SELECT policy FROM agent_controls WHERE actor=?', actor)
    return row ? (JSON.parse(row.policy).disabled ?? []) : []
  }
  learn(r, m) {
    const msg = m.body
    if (msg.length > 500 || noMemory(msg) || /忘掉|忘了吧/.test(msg)) return
    const important =
      /记住|记一下|记好|说定|约好|我叫|我的.{0,6}是|我(不太|不|很|最|特别)?(喜欢|讨厌|爱吃|过敏|害怕|要搬|习惯|住在|出生|想去|想要)|生日|不能吃|忌口|我负责|我答应|下(周|星期|个月)|明天.{1,15}[点时]/.test(
        msg,
      )
    const author = this.person(m.sender).name
    for (const p of r.members.map(id => this.person(id))) {
      const personal =
        msg.includes('@' + p.name) || p.topics.split(/[，,、\s]+/).some(t => t.length > 1 && msg.includes(t))
      if (!important && (!personal || msg.length < 8 || m.sender !== 'me' || /[?？]$/.test(msg))) continue
      if (this.disabledTools(p.id).includes('write_memory')) continue
      const body = (p.id === m.sender ? '自己' : author) + '说「' + msg.slice(0, 380) + '」'
      if (!this.one('SELECT id FROM notes WHERE room=? AND owner=? AND body=?', r.id, p.id, body))
        this.note(r.id, p.id, body, m.seq)
    }
  }
  notes(room, owner) {
    return this.all('SELECT * FROM notes WHERE room=? AND owner=? ORDER BY id DESC', room, owner)
  }
  // Match uncommon Chinese word pairs in older visible messages, without a remote embedding service.
  recall(room, start, owner, current, skip) {
    const cue = current.at(-1)?.body.slice(0, 270) || ''
    const query = [...needles(cue)].filter(
      t =>
        t.length >= 2 &&
        !/^(什么|之前|昨天|今天|大家|那个|记得|我们|上次|你们|怎么|还记|时候|说过|当时|以前|不是|是不是|可以|喜欢)$/.test(
          t,
        ),
    )
    if (!query.length || !current.length) return []
    const past = this.all(
      'SELECT seq,sender,body,created FROM messages WHERE room=? AND seq>? AND seq<? AND length(body)>0 ORDER BY seq DESC LIMIT 1500',
      room,
      start,
      current[0].seq,
    )
    if (!past.length) return []
    const frequency = new Map()
    const matches = []
    for (const line of past) {
      if (skip.has(line.seq) || noMemory(line.body)) continue
      const text = line.body.toLowerCase()
      const words = query.filter(k => text.includes(k))
      if (!words.length) continue
      for (const word of words) frequency.set(word, (frequency.get(word) || 0) + 1)
      matches.push({ line, words })
    }
    const threshold = /记得|上次|说过|之前|后来|以前|当时|那个|哪天|约好|提过/.test(cue) ? 0.7 : 1.65
    return matches
      .map(({ line, words }) => {
        const weight = words.reduce(
          (sum, k) => sum + Math.max(0.25, 1.1 - frequency.get(k) / (past.length + 1)),
          0,
        )
        return { line, score: weight + (line.sender === owner ? 0.25 : 0) }
      })
      .filter(m => m.score >= threshold)
      .sort((a, b) => b.score - a.score || b.line.seq - a.line.seq)
      .slice(0, 3)
      .map(({ line }) => ({
        seq: line.seq,
        text: this.person(line.sender).name + '曾说「' + line.body.slice(0, 170) + '」',
        when: line.created,
      }))
  }
  // Transcripts and history lookups stay within membership boundaries. Personal notes follow only their owner.
  perspective(roomId, owner, through = Number.MAX_SAFE_INTEGER, pending = [], idle = false, tokenBudget = 0) {
    const room = this.room(roomId)
    check(room?.members.includes(owner), '当前会话没有这位成员。')
    const start = room.joined[owner]
    const lines = this.all(
      `SELECT seq,sender,body,pic,sharePic,picAlt,quote,created,event FROM messages WHERE room=? AND seq>? AND seq<=? ORDER BY seq DESC LIMIT ?`,
      roomId,
      start,
      through,
      tokenBudget ? Math.min(220, Math.ceil(tokenBudget / 22)) : 32,
    ).reverse()
    const recent = needles(
      lines
        .slice(-3)
        .map(m => m.body.slice(0, 320))
        .join(' '),
    )
    const disabled = this.disabledTools(owner)
    const related = disabled.includes('read_group_history')
      ? new Map()
      : linksFor(
          this,
          roomId,
          lines.map(x => x.seq),
          { joined: start, through },
        )
    const notes = this.personalNotes(owner).filter(
      n => (!n.localOnly || n.room === roomId) && (!n.source || n.room !== roomId || n.source <= through),
    )
    const scored = (disabled.includes('search_memory') ? [] : notes)
      .filter(n => n.kind === 'memory' || n.kind === 'event')
      .map((n, i) => {
        const score = [...needles(n.body)].filter(k => recent.has(k)).length
        return { n, score: rankMemory(n, Math.min(score, 18) + 2 / (1 + i) + (n.source == null ? 1.8 : 0)) }
      })
      .filter(x => x.score > 0)
      .sort((a, b) => b.score - a.score)
    let length = 0
    const memory = scored
      .filter(
        ({ n }) =>
          n.kind === 'event' || !n.source || !lines.some(l => l.seq === n.source) || n.body.length < 360,
      )
      .slice(0, 10)
      .filter(({ n }) => (length += n.body.length) <= 1400)
      .map(({ n }) => ({
        id: n.id,
        text: n.body,
        when: n.created,
        localOnly: !!n.localOnly,
        status: memoryLabel(n.retention),
      }))
    if (!disabled.includes('read_group_history'))
      memory.push(
        ...this.recall(
          roomId,
          start,
          owner,
          lines,
          new Set([
            ...pausedSources(this, owner),
            ...this.all(
              'SELECT source FROM notes WHERE room=? AND owner=? AND source IS NOT NULL',
              roomId,
              owner,
            ).map(n => n.source),
          ]),
        ),
      )
    const speaker = this.person(owner)
    if (samplePerson(speaker)) {
      speaker.prompt = ''
      speaker.bio = ''
    }
    const members = ['me', ...room.members].map(id => {
      const p = this.person(id)
      return { id, name: p.name, bio: samplePerson(p) ? '' : p.bio }
    })
    const nameOf = id => members.find(m => m.id === id)?.name ?? this.person(id)?.name ?? '已离群成员'
    let remaining = tokenBudget || 5600
    const turns = []
    const images = []
    // Only attach opted-in pixels in this membership. Support the common case
    // of a photo followed immediately by a separate question.
    const latest = lines.at(-1)
    const prior = lines
      .slice(0, -1)
      .reverse()
      .find(m => !m.event && (m.sender === 'me' || m.pic))
    const follow =
      latest?.sender === 'me' &&
      !latest.event &&
      !latest.pic &&
      !latest.quote &&
      prior?.pic &&
      (/图|照片|相片|截图|这张|那张|拍的|看得见|看得到|看见了|能看到|这是什么|这是啥|你们看|左边|右边|第几个/.test(
        latest.body,
      ) ||
        (prior.sender === 'me' && prior === lines.at(-2) && latest.created - prior.created < 60000)) &&
      latest.created - prior.created < 900000
        ? prior.seq
        : null
    const label = (line, attach) => {
      if (!line.pic) return ''
      if (!line.sharePic) return '[旧图片，仅本机可见] '
      const at = images.indexOf(line.pic)
      if (at !== -1) return '[附图' + (at + 1) + '] '
      if (!attach || images.length >= 2) return '[历史图片，未附上] '
      return '[附图' + images.push(line.pic) + '] '
    }
    for (const l of lines.reverse()) {
      if (remaining < 40) break
      const q = l.quote && l.quote > start ? this.quoteTarget(room, l.quote, l.sender) : null
      // During idle time only attach fresh posts from this same exchange.
      // A caption arriving after a picture must not displace the picture.
      const attach =
        (!idle && (l === latest || l.seq === follow)) ||
        (pending.includes(l.seq) && (!idle || l.sender !== 'me') && l.sender !== owner)
      const description =
        l.pic && l.sharePic ? '[图片 #' + l.seq + (l.picAlt ? ' ' + l.picAlt : '') + '] ' : ''
      const text =
        label(l, attach) +
        description +
        (tokenBudget
          ? clipTokens(l.body, Math.max(50, Math.min(remaining - 46, 3600)))
          : l.body.slice(0, Math.min(remaining, 2400)))
      const reply = q
        ? (q.origin ? '引用群「' + q.origin + '」的发言，' : '') +
          nameOf(q.sender) +
          '：' +
          label(q, !idle && l === latest && q.room === roomId) +
          q.body.slice(0, 280)
        : undefined
      const refs = hint(related.get(l.seq))
      turns.unshift({
        ...(refs ? { related: refs } : {}),
        seq: l.seq,
        ...(q ? { quotedSeq: q.seq } : {}),
        ...(l.pic ? { hasPic: true } : {}),
        missingPic: !!l.pic && (!l.sharePic || !images.includes(l.pic)),
        from: l.event ? '群动态' : nameOf(l.sender),
        event: l.event,
        self: !l.event && l.sender === owner,
        text,
        reply,
        when: l.created,
      })
      remaining -= tokenBudget
        ? estimate(text) + estimate(reply) + estimate(refs) + 58
        : text.length + (reply?.length || 0) + refs.length + 20
    }
    const ties = this.all('SELECT other,body FROM ties WHERE owner=?', owner)
      .filter(t => !sampleTie(owner, t.other, t.body))
      .filter(t => members.some(m => m.id === t.other))
      .map(t => ({ person: nameOf(t.other), body: t.body }))
    const identity = notes.find(n => n.kind === 'self')
    const setting = notes.find(n => n.kind === 'setting')?.body || ''
    const direction = ['values', 'goal', 'reflect']
      .map(kind => notes.find(n => n.kind === kind))
      .filter(n => n?.body)
    const impressions = []
    const seen = new Set()
    for (const note of notes) {
      if (note.kind !== 'relation' || seen.has(note.target) || !note.target || !this.person(note.target))
        continue
      seen.add(note.target)
      const present = members.some(m => m.id === note.target)
      impressions.push({
        id: note.target,
        noteId: note.id,
        person: nameOf(note.target),
        body: note.body,
        present,
        localOnly: !!note.localOnly,
      })
    }
    return {
      speaker,
      original: samplePerson(this.person(owner))
        ? ''
        : (this.one('SELECT prompt FROM agent_origins WHERE actor=?', owner)?.prompt ?? speaker.prompt),
      setting,
      direction,
      participants: members.map(({ id, name, bio }) => ({
        id,
        name,
        bio,
        admin: room.admins.includes(id),
        muted: muted(room, id),
      })),
      admin: room.admins.includes(owner),
      willingness: willingness(room, speaker),
      self: identity?.body || '',
      selfId: identity?.id,
      settingId: notes.find(n => n.kind === 'setting')?.id,
      selfLocal: !!identity?.localOnly,
      impressions,
      ties,
      members: members.map(m => m.name),
      kind: room.kind,
      title: room.name,
      notice: room.notice,
      images,
      turns,
      memory,
    }
  }
  close() {
    this.closed = true
    this.#reads.clear()
    this.db.close()
  }
}
