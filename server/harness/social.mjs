import { mailEpoch, markPeer } from '../context/peer.mjs'
import { memoryLabel } from '../context/retention.mjs'
export { mailEpoch } from '../context/peer.mjs'
import { fromGroup, directReply } from '../context/direct.mjs'
import { randomBytes } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { check } from '../store.mjs'
import { linksFor, setLinks } from '../message-links.mjs'
import { applyChanges, muted } from '../social.mjs'
import { searchPersonal } from '../semantic.mjs'
import { deferIdle } from '../autonomy.mjs'
import { record } from '../work.mjs'
import { makePicture, storePicture, mayReuse } from '../pictures.mjs'

function publicInfo({ id, name, avatar, bio, topics }) {
  return { id, name, avatar, signature: bio, topics }
}
export function target(c, input) {
  const name = input.replace(/^[@＠]/, '')
  const ids = ['me', ...c.room().members]
  const p = ids.map(id => c.store.person(id)).find(person => person.id === name || person.name === name)
  check(p, '当前会话中没有这位成员。')
  return p
}
export async function post(c, text, quote = null, picture = null, revision, onCommit) {
  const { actor, store: s, coord } = c
  const seen = revision?.seen || c.seen
  let result = coord && (await coord.compare(text, quote, seen, c.signal))
  if (coord?.changed(result)) result = await coord.compare(text, quote, seen, c.signal, result.started)
  const r = c.room()
  check(!c.disabled.includes('send_message'), '公开发言权限已撤销。')
  check(!c.mail && c.posts.length + (c.outbox?.sent.length || 0) < 8, '已达到连续发言上限。')
  check(!/[@＠]/.test(text) || r.kind !== 'group' || c.enabled('mention_member'), '未授权提及群成员。')
  if (picture) {
    check(
      c.enabled('send_message') && c.enabled('send_image') && c.imageAllowedAtStart,
      '本次行动未授权发送图片。',
    )
    check(!c.postedPictures.has(picture.key), '这张图片已在本次行动发过。')
  } else if (r.kind === 'direct') check(!c.posts.some(p => p.body === text), '这条消息已经发过。')
  if (quote)
    check(
      c.seen.has(quote) && quote > r.joined[actor] && s.message(r.id, quote),
      '只能引用已看到的本会话消息。',
    )
  const review = coord?.inspect({
    text,
    picture,
    quote,
    result,
    seen,
    revision: revision?.number,
    generation: c.remaining ?? c.requestIndex,
    canReview:
      c.steps < c.controls.steps && (c.remaining == null || c.remaining > 0) && (c.canReview?.() ?? true),
  })
  if (review) return review
  const m = storePicture(s, picture, (pic, alt) =>
    s.tx(() => {
      onCommit?.()
      const message = s.addMessage(
        r,
        actor,
        text,
        pic,
        quote,
        Date.now(),
        false,
        !!pic,
        !c.study && !c.protect && !c.external,
        alt,
      )
      c.onStored?.(message)
      directReply(s, message, c.context)
      if (c.job)
        record(
          s,
          { room: r.id, project: c.job, phase: c.job.phase, actor, seq: message.seq },
          { kind: 'answer', body: [message.body, alt].filter(Boolean).join('\n') },
        )
      for (const evidence of c.evidence.splice(0))
        record(
          s,
          { room: r.id, project: c.job, phase: c.job?.phase || 'chat', actor, seq: message.seq },
          evidence,
        )
      return message
    }),
  )
  if (picture) c.postedPictures.add(picture.key)
  coord?.posted(text, picture, quote)
  c.posts.push(m)
  c.publish(m)
  return { seq: m.seq, text: m.body, sent: true, ...(picture ? { image: picture.alt } : {}) }
}

async function sendPrivate(c, { member, text = '', source, content }) {
  const { actor, store: s } = c
  const dest = target(c, member).id
  check(dest !== actor && (!c.mail || dest === c.mail.sender), '只可回复当前私信的对方。')
  check(c.mailCount < 3, '本次私信次数已达上限。')
  check((text || source) && (!content || source), '私信需要文字或图片来源。')
  let picture
  if (source) {
    const authorized = () =>
      c.enabled('send_private_message') &&
      c.imageAllowedAtStart &&
      !c.disabled.includes('send_image') &&
      !c.disabled.includes('send_message')
    check(authorized(), '本次行动未授权发送图片。')
    picture = await makePicture({ store: s, room: c.room(), source, content, privateSend: true })
    check(authorized() && target(c, member).id === dest, '私信收件人或图片权限已变更。')
  }
  const r = c.room()
  const image = picture ? { image: picture.alt } : {}
  if (dest === 'me') {
    let origin
    const m = storePicture(s, picture, (pic, alt) =>
      s.tx(() => {
        const dm = s.createRoom({ kind: 'direct', members: [actor] })
        const sent = s.addMessage(dm, actor, text, pic, null, Date.now(), false, !!pic, false, alt)
        origin = fromGroup(s, dm, sent, r, c.anchor)
        return sent
      }),
    )
    c.mailCount++
    c.emit(m.room)
    return {
      delivered: true,
      seq: m.seq,
      ...(origin ? { groupSeq: origin, notice: 'seq 是私聊编号。关联本群工作记忆时请用 groupSeq。' } : {}),
      ...image,
    }
  }
  const epoch = mailEpoch(r, actor, dest)
  const id = storePicture(s, picture, (pic, alt) =>
    s.tx(() => {
      const id = s.run(
        'INSERT INTO agent_mail(room,sender,recipient,body,created,epoch,pic,picAlt) VALUES(?,?,?,?,?,?,?,?)',
        r.id,
        actor,
        dest,
        text,
        Date.now(),
        epoch,
        pic,
        alt,
      ).lastInsertRowid
      markPeer(c, r, id)
      return id
    }),
  )
  c.mailCount++
  c.sentMail.push(id)
  return { delivered: true, id, ...image }
}

function profile(c, name, args) {
  const { store: s, actor } = c
  const fields = { signature: 'bio', nickname: 'name', topics: 'topics', avatar: 'avatar', talk: 'talk' }
  check(Object.keys(args).length, '请指定要修改的字段。')
  const saved = s.tx(() => {
    const view = s.perspective(c.id, actor)
    for (const [op, value] of Object.entries(args)) {
      check(view.speaker[fields[op]] === c.profile[fields[op]], '资料已改变，请先重新查看。')
      applyChanges(s, {
        roomId: c.id,
        view,
        source: null,
        changes: [{ op, value: String(value) }],
        moderated: c.moderated,
      })
    }
    const p = s.person(actor)
    for (const [op, value] of Object.entries(args))
      check(p[fields[op]] === value, '未能保存，请检查资料格式或重名。')
    return p
  })
  c.profile = saved
  return { profile: { ...publicInfo(saved), talk: saved.talk }, receipt: randomBytes(4).toString('hex') }
}

async function search(c, kind, query, before) {
  const { store: s, actor, signal } = c
  const { results, mode } = await searchPersonal(s, {
    room: c.id,
    owner: actor,
    kind,
    query,
    before,
    through: s.last(c.id)?.seq || 0,
    signal,
    limit: 6,
  })
  c.room()
  const related =
    kind === 'history'
      ? linksFor(
          s,
          c.id,
          results.map(x => x.id),
          { joined: c.room().joined[actor] },
        )
      : null
  return {
    mode,
    items: results.map(row => {
      if (kind === 'history') c.seen.add(row.id)
      return {
        id: row.id,
        ...(related?.has(row.id) ? { related: related.get(row.id) } : {}),
        kind: row.kind,
        text: row.body.slice(0, 900),
        status: memoryLabel(row.retention),
        from: row.author,
        created: row.created,
      }
    }),
  }
}
function memory(c, name, args) {
  const { store: s, actor, id } = c
  const local = c.room().kind === 'direct'
  if (name === 'write_memory' || name === 'write_diary') {
    const kind = name === 'write_diary' ? 'diary' : args.kind || 'memory'
    const n = s.note(id, actor, args.text, null, kind, null, local)
    return { id: n, kind, saved: true }
  }
  return s.tx(() => {
    const old = s.one(
      'SELECT * FROM notes WHERE owner=? AND archived=0 AND id=? AND (localOnly=0 OR room=?)',
      actor,
      args.id,
      id,
    )
    check(
      old &&
        ['memory', 'event', 'reflect', 'goal', 'values', 'diary', 'commitment', 'todo'].includes(old.kind),
      '无可编辑的个人记录。',
    )
    check(!local || old.localOnly, '私聊中不能改写通用记忆。')
    s.run('UPDATE notes SET archived=1 WHERE id=? AND owner=?', old.id, actor)
    if (name === 'forget_memory') return { archived: old.id }
    const next = s.run(
      'INSERT INTO notes(room,owner,body,source,created,kind,target,localOnly) VALUES(?,?,?,?,?,?,?,?)',
      old.room,
      actor,
      args.text,
      old.source,
      Date.now(),
      old.kind,
      old.target,
      old.localOnly,
    ).lastInsertRowid
    return { archived: old.id, id: next }
  })
}

export async function social(c, name, a, revision, verifyPublication) {
  const { actor, store: s, id } = c
  const r = c.room()
  switch (name) {
    case 'send_message':
      return post(c, a.text, a.quote, null, revision, verifyPublication)
    case 'send_image': {
      check(
        c.imageAllowedAtStart && c.enabled('send_message') && c.posts.length < 8,
        '本次行动不能继续发送图片。',
      )
      const picture = await makePicture({
        store: s,
        room: r,
        seen: c.seen,
        source: a.source,
        content: a.content,
      })
      return post(c, a.text || '', a.quote, picture, revision)
    }
    case 'mention_member': {
      const p = target(c, a.member)
      check(p.id !== actor, '不能提及自己。')
      return post(c, '@' + p.name + ' ' + a.text, null, null, revision, () =>
        check(target(c, a.member).id === p.id, '提及对象已变更。'),
      )
    }
    case 'send_private_message':
      return sendPrivate(c, a)
    case 'get_member_profile': {
      const p = target(c, a.member)
      if (p.id === actor) c.profile = p
      return publicInfo(p)
    }
    case 'get_group_info':
      return {
        name: r.name,
        notice: r.notice,
        members: ['me', ...r.members].map(id => ({
          ...publicInfo(s.person(id)),
          admin: id === 'me' || r.admins.includes(id),
          muted: muted(r, id),
        })),
      }
    case 'update_profile':
    case 'change_avatar':
      return profile(c, name, a)
    case 'update_identity': {
      const view = s.perspective(id, actor)
      check(view.setting === c.view.setting, '补充设定已有更新，请稍后再修改。')
      const expected = a.mode === 'replace' ? a.text : [view.setting, a.text].filter(Boolean).join('\n')
      check(expected.length <= 1200, '补充设定总长度最多 1200 字。')
      if (expected !== view.setting) s.note(id, actor, expected, null, 'setting', null, false)
      c.view.setting = expected
      return { setting: expected, originalPreserved: true }
    }
    case 'update_relationship': {
      const p = target(c, a.member)
      check(p.id !== actor, '不能将自己作为关系对象。')
      return { id: s.note(id, actor, a.text, null, 'relation', p.id, r.kind === 'direct'), member: p.name }
    }
    case 'write_memory':
    case 'write_diary':
    case 'edit_memory':
    case 'forget_memory':
      return memory(c, name, a)
    case 'search_memory':
      return search(c, 'recall', a.query)
    case 'link_messages': {
      const receipt = setLinks(s, id, actor, a, { seen: new Set([...c.seen, ...c.posts.map(x => x.seq)]) })
      c.context?.book.link('message', [a.source, ...a.related])
      return receipt
    }
    case 'read_group_history': {
      if (a.query) return search(c, 'history', a.query, a.before)
      const rows = s
        .all(
          'SELECT seq,room,sender,body,event,created,pic,picAlt,sharePic FROM messages WHERE room=? AND seq>? AND seq<? ORDER BY seq DESC LIMIT 20',
          id,
          r.joined[actor],
          a.before || Number.MAX_SAFE_INTEGER,
        )
        .reverse()
      s.processed(
        r,
        actor,
        rows.map(row => ({ seq: row.seq, missingPic: !!row.pic })),
      )
      const related = linksFor(
        s,
        id,
        rows.map(row => row.seq),
        { joined: r.joined[actor] },
      )
      return {
        items: rows.map(row => {
          if (row.pic && !c.seen.has(row.seq)) c.pendingPictures.add(row.seq)
          c.seen.add(row.seq)
          return {
            ...(mayReuse(r, row) ? { image: '#' + row.seq, description: row.picAlt } : {}),
            seq: row.seq,
            ...(related.has(row.seq) ? { related: related.get(row.seq) } : {}),
            from: row.event ? '群动态' : s.person(row.sender)?.name,
            text: row.body.slice(0, 500),
            when: row.created,
          }
        }),
      }
    }
    case 'wait_for_messages': {
      check(c.waitSince !== c.through, '上次等候后没有新消息。新事件会自动投递。')
      const end = Date.now() + a.seconds * 1000
      while (Date.now() < end && (s.last(id)?.seq || 0) <= c.through) {
        await wait(240, undefined, { signal: c.signal })
        c.room()
      }
      c.waitSince = c.through
      return { waited: true, timedOut: (s.last(id)?.seq || 0) <= c.through }
    }
    case 'wake_later': {
      check(r.autonomy !== 'off', '空闲活动尚未开启。')
      deferIdle(s, r, actor, [{ op: 'later', value: a.minutes }])
      return { earliest: s.one('SELECT next FROM idle_schedule WHERE room=? AND actor=?', id, actor).next }
    }
    case 'update_announcement':
    case 'mute_member': {
      check(r.admins.includes(actor), '当前不具备管理员身份。')
      const notice = name === 'update_announcement'
      const p = notice ? null : target(c, a.member)
      const key = notice ? 'notice' : 'mute:' + p.id
      check(!c.moderated.has(key), '本轮已处理。')
      const event = s.tx(() => {
        if (!notice) return s.setMute(r, actor, p.id, a.minutes)
        check(r.notice === c.view.notice && r.notice !== a.text, '公告已变更或内容相同。')
        s.changeRoom(r, { notice: a.text })
        return s.groupEvent(
          r,
          actor,
          'notice',
          s.person(actor).name + (a.text ? ' 更新了群公告「' + a.text + '」' : ' 清空了群公告'),
        )
      })
      check(event, '没有产生更改。')
      c.moderated.add(key)
      if (!notice && a.minutes) c.cancelMember(p.id)
      c.publish(event)
      return { seq: event.seq, result: event.body }
    }
    default:
      check(false, '工具不可用。')
  }
}
