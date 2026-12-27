// Chat models can only suggest typed actions. The host chooses the actor, room,
// targets, record ownership and privileges from the current local database.
export function muted(room, id, now = Date.now()) {
  return room.kind === 'group' && (room.mutes?.[id] ?? 0) > now
}
export function willingness(room, p) {
  if (muted(room, p.id)) return 0
  if (p.talk === 0) return 0
  return Math.min(100, p.talk + (room.admins?.includes(p.id) ? 25 : 0))
}
export const privateMaterial = text =>
  /私密|秘密|私信|私下|保密|别告诉|不要告诉|不能告诉|不许告诉|不要外传|别外传|仅你|只在这里|只跟你|暗号|口令|密码|验证码|密钥|私聊专用/.test(
    text || '',
  )
export const noMemory = text => /别记|不要记|不用记|别保存|不要保存|不要记录|不许记/.test(text || '')

// Scope is primarily enforced by the note owner and localOnly columns. Also
// catch copies of a restricted fact rephrased as a new entry or a public bio.
// This is a second line of defence for literal excerpts, not semantic redaction.
export function privateScope(view, opening) {
  if (view.kind !== 'direct') return () => false
  if (privateMaterial(opening) || privateMaterial(view.turns.at(-1)?.text)) return () => true
  const restricted = [
    ...view.memory.filter(n => n.localOnly).map(n => n.text),
    ...view.turns.filter(t => privateMaterial(t.text) || noMemory(t.text)).map(t => t.text),
    ...view.impressions.filter(n => n.localOnly).map(n => n.body),
    ...(view.direction || []).filter(n => n.localOnly).map(n => n.body),
    view.selfLocal ? view.self : '',
  ]
  const fragments = text => {
    const parts =
      text
        .normalize('NFKC')
        .toLowerCase()
        .match(/[\p{Script=Han}]+|[a-z0-9]+/gu) ?? []
    return parts.flatMap(s => {
      if (/^[a-z0-9]/.test(s)) return s.length >= 4 || /^\d{3}$/.test(s) ? [s] : []
      return Array.from({ length: Math.max(0, s.length - 2) }, (_, i) => s.slice(i, i + 3))
    })
  }
  const phrases = new Set(restricted.flatMap(fragments))
  return text => privateMaterial(text) || (phrases.size > 0 && fragments(text).some(p => phrases.has(p)))
}
export function groupChanges(store, before, r) {
  if (r.kind !== 'group') return null
  const show = ids => ids.map(id => store.person(id).name).join('、')
  const added = r.members.filter(id => !before?.members.includes(id))
  const left = (before?.members || []).filter(id => !r.members.includes(id))
  const promoted = r.admins.filter(id => !before?.admins.includes(id))
  const demoted = (before?.admins || []).filter(id => r.members.includes(id) && !r.admins.includes(id))
  const parts = []
  if (added.length) parts.push(show(added) + ' 加入了群聊')
  if (left.length) parts.push(show(left) + ' 退出了群聊')
  if (promoted.length) parts.push(show(promoted) + ' 成为管理员')
  if (demoted.length) parts.push(show(demoted) + ' 不再担任管理员')
  const changedNotice = (before?.notice || '') !== r.notice
  if (changedNotice) parts.push(noticeText(store.person('me').name, r.notice))
  if (!parts.length) return null
  return store.groupEvent(
    r,
    'me',
    added.length || left.length ? 'members' : changedNotice ? 'notice' : 'roles',
    parts.join('。'),
  )
}
const noticeText = (name, value) => name + (value ? ' 更新了群公告「' + value + '」' : ' 清空了群公告')
const clean = (x, max = 180) =>
  typeof x === 'string'
    ? x
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .trim()
        .slice(0, max)
    : ''
const profileFields = { signature: 'bio', nickname: 'name', topics: 'topics', avatar: 'avatar', talk: 'talk' }
const noteLabel = { signature: '签名', nickname: '昵称', topics: '兴趣', avatar: '头像', talk: '活跃度' }
function profileChange(store, room, actor, op, value, source, view) {
  const key = profileFields[op]
  if (!Object.hasOwn(profileFields, op)) return
  const person = store.person(actor)
  // A concurrent change made from another conversation wins over a stale decision.
  if (person[key] !== view.speaker[key]) return
  let next = value
  if (op === 'nickname') {
    if (!next || next.length > 24 || /[@＠]|^(?:自己|我|系统|群动态|群主|管理员|所有人|全体成员)$/.test(next))
      return
    if (store.one('SELECT id FROM people WHERE name=? COLLATE NOCASE AND id<>?', next, actor)) return
  }
  if (
    op === 'avatar' &&
    !/^(?:[0-7]|n[0-7][\p{L}\p{N}]|ai-gpt|ai-gemini|(?:meme|bot)(?:[1-9]|1[0-6]))$/u.test(next)
  )
    return
  if (op === 'signature') next = next.slice(0, 90)
  if (op === 'topics') next = next.slice(0, 240)
  if (op === 'talk') {
    if (!person.talk || !/^(?:[1-9][0-9]?|100)$/.test(next)) return
    next = Number(next)
  }
  if (next === person[key]) return
  const before = person[key]
  store.savePerson({ ...person, [key]: next })
  const label = noteLabel[op]
  const desc =
    op === 'avatar'
      ? '换了头像'
      : (next ? '将' + label + '改为「' + next + '」' : '清空了' + label) +
        (before ? '，原来是「' + before + '」' : '')
  store.note(room.id, actor, desc, source, 'profile', null, false)
}
function alterMemory(store, view, actor, op, target, value) {
  const id = Number(target.replace(/^#/, ''))
  const supplied = view.memory.find(n => n.id === id)
  if (!supplied || !Number.isSafeInteger(id) || id < 1) return
  const old = store.one(
    "SELECT * FROM notes WHERE owner=? AND archived=0 AND id=? AND kind IN ('memory','event','reflect')",
    actor,
    id,
  )
  if (!old || old.body !== supplied.text || (op === 'edit' && (!value || value === old.body))) return
  // Keep the previous revision recoverable, but exclude it from the model's memory.
  store.run('UPDATE notes SET archived=1 WHERE id=? AND owner=?', id, actor)
  if (op === 'edit')
    store.run(
      'INSERT INTO notes(room,owner,body,source,created,kind,target,localOnly) VALUES(?,?,?,?,?,?,?,?)',
      old.room,
      actor,
      value,
      old.source,
      Date.now(),
      old.kind,
      null,
      old.localOnly,
    )
}
export function applyChanges(
  store,
  { roomId, view, source, changes, protect = false, keepPrivate = privateScope(view), moderated },
) {
  const actor = view.speaker.id
  if (actor === 'me' || !Array.isArray(changes)) return []
  const events = []
  const processed = new Set()
  for (const item of changes.slice(0, 12)) {
    if (!item || typeof item.op !== 'string' || typeof item.value !== 'string') continue
    const room = store.room(roomId)
    if (!room || !room.members.includes(actor) || muted(room, actor)) break
    const op = item.op,
      target = clean(item.target, 32)
    const value = clean(item.value, op === 'notice' ? 700 : op === 'setting' || op === 'append' ? 1200 : 550)
    const named = view.participants.find(m => m.name === target.replace(/^[@＠]/, ''))?.id
    const key = op + '|' + target + '|' + value
    if (processed.has(key)) continue
    processed.add(key)
    if (['notice', 'clearNotice', 'mute', 'unmute'].includes(op)) {
      if (room.kind !== 'group' || !view.admin || !room.admins.includes(actor)) continue
      if (op === 'notice' || op === 'clearNotice') {
        const next = op === 'notice' ? value : ''
        if (
          (op === 'notice' && !next) ||
          next === room.notice ||
          room.notice !== view.notice ||
          moderated.has('notice')
        )
          continue
        moderated.add('notice')
        store.changeRoom(room, { notice: next })
        events.push(store.groupEvent(room, actor, 'notice', noticeText(store.person(actor).name, next)))
      } else {
        if (
          !named ||
          named === actor ||
          !room.members.includes(named) ||
          room.admins.includes(named) ||
          moderated.has('mute:' + named)
        )
          continue
        const minutes = op === 'mute' ? Number(value) : 0
        if (
          !Number.isInteger(minutes) ||
          minutes > 1440 ||
          (op === 'mute' && (minutes < 1 || muted(room, named)))
        )
          continue
        const event = store.setMute(room, actor, named, minutes)
        if (event) {
          moderated.add('mute:' + named)
          events.push(event)
        }
      }
      continue
    }
    if (protect) continue
    const onlyHere = keepPrivate(value)
    if (op === 'edit' || op === 'forget') {
      // Editing a cross-room note during a confidential exchange must not
      // move private content into a global record.
      if (
        op === 'edit' &&
        onlyHere &&
        !view.memory.some(n => n.id === Number(target.replace(/^#/, '')) && n.localOnly)
      )
        continue
      alterMemory(store, view, actor, op, target, value)
    } else if (op === 'setting' || op === 'append' || op === 'clearSetting') {
      if (onlyHere || (!value && op !== 'clearSetting')) continue
      const previous =
        store.one(
          "SELECT body FROM notes WHERE owner=? AND kind='setting' AND archived=0 AND localOnly=0 ORDER BY id DESC LIMIT 1",
          actor,
        )?.body || ''
      if (op !== 'append' && previous !== view.setting) continue
      const next =
        op === 'append' ? [previous, value].filter(Boolean).join('\n') : op === 'clearSetting' ? '' : value
      if (next === previous || next.length > 1200 || (op === 'append' && previous.includes(value))) continue
      store.note(roomId, actor, next, source, 'setting', null, false)
    } else if (op === 'relation' || op === 'clearRelation') {
      const other = named || view.impressions.find(i => i.person === target)?.id
      if (!other || other === actor || (!value && op !== 'clearRelation')) continue
      const rel = op === 'relation' ? value.slice(0, 180) : ''
      const old = store.one(
        "SELECT body FROM notes WHERE owner=? AND target=? AND kind='relation' AND archived=0 AND localOnly=? ORDER BY id DESC LIMIT 1",
        actor,
        other,
        +onlyHere,
      )
      if (old?.body !== rel) store.note(roomId, actor, rel, source, 'relation', other, onlyHere)
    } else if (['values', 'goal', 'reflect'].includes(op)) {
      if (!value && op === 'reflect') continue
      const previous = store.one(
        'SELECT id,body FROM notes WHERE owner=? AND kind=? AND archived=0 AND localOnly=? ORDER BY id DESC LIMIT 1',
        actor,
        op,
        +onlyHere,
      )
      if ((previous?.body || '') === value) continue
      if (op !== 'reflect' && previous && !view.direction?.some(d => d.id === previous.id)) continue
      store.note(roomId, actor, value, source, op, null, onlyHere)
    } else if (['remember', 'self'].includes(op)) {
      if (!value) continue
      const kind = op === 'remember' ? 'event' : 'self'
      const body = value.slice(0, kind === 'event' ? 550 : 180)
      if (
        !store.one(
          'SELECT id FROM notes WHERE owner=? AND kind=? AND archived=0 AND body=? AND localOnly=?',
          actor,
          kind,
          body,
          +onlyHere,
        )
      )
        store.note(roomId, actor, body, source, kind, null, onlyHere)
    } else if (!onlyHere) profileChange(store, room, actor, op, value, source, view)
  }
  return events
}
