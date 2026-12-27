// A direct action may publish a *new* public message. Bind its destination
// on the server. Never switch the session's room, prompt, read cursor or inbox.
import { createHash } from 'node:crypto'
import { check, Notice } from '../store.mjs'
import { muted, privateMaterial, noMemory } from '../social.mjs'
import { authoredPublicText, publicTextHint } from '../context/authored.mjs'
import { protectsLinked, withheld } from '../context/direct.mjs'
import { TalkTurn } from '../coordination.mjs'
import { policy } from './policy.mjs'
import { post } from './social.mjs'

const tool = 'send_group_message'
const restricted = text =>
  withheld(text) ||
  /(?:不要|别|不准|不许|不能|禁止)(?:往|去|在|向|发到|发去)?群(?:聊|里|内)?(?:里)?(?:发|说|讲|转|提)|不许外传|不想公开|仅你可见|不要说出去|别说出去|(?:不要|别|禁止|不准|不许)(?:把|将).{0,30}(?:公开|转发|发到群|发去群|告诉其他)/.test(
    text || '',
  )
const secret = text =>
  privateMaterial(text) ||
  noMemory(text) ||
  /(?:sk-[a-z\d_-]{12,}|AIza[\w-]{16,}|Bearer\s+\S+|(?:token|api[_ -]?key|password|口令|验证码|凭证|私钥|密钥)\s*[:=：]|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:^|\D)1[3-9]\d{9}(?:\D|$))/iu.test(
    text,
  )
const disabled = rights => rights.paused || rights.disabled.some(x => x === tool || x === 'send_message')
const destinations = (s, actor) =>
  s
    .all(
      `SELECT id FROM rooms WHERE kind='group' AND NOT EXISTS(SELECT 1 FROM lab_topics WHERE room=rooms.id)
       AND EXISTS(SELECT 1 FROM json_each(members) WHERE value=?) ORDER BY created,id`,
      actor,
    )
    .map(({ id }) => s.room(id))
const allowed = (r, actor) =>
  r?.kind === 'group' && !r.labTopic && r.members.includes(actor) && r.mode !== 'pause' && !muted(r, actor)
const codeFor = (group, actor) =>
  'G-' +
  createHash('sha256')
    .update(JSON.stringify([group.id, group.created, group.joined[actor]]))
    .digest('hex')
    .slice(0, 8)
const ownerMessage = (s, id, through = Number.MAX_SAFE_INTEGER) =>
  s.one(
    "SELECT seq,body FROM messages WHERE room=? AND sender='me' AND event='' AND seq<=? ORDER BY seq DESC LIMIT 1",
    id,
    through,
  )
export function groupDelivery(options) {
  const { store: s, room, controls, view, only, job, mail, idle, protect, anchor } = options
  const actor = view.speaker.id
  if (
    room.kind !== 'direct' ||
    room.members.length !== 1 ||
    room.members[0] !== actor ||
    job ||
    mail ||
    idle ||
    protect ||
    disabled(controls) ||
    (only && !only.includes(tool))
  )
    return
  const trigger = ownerMessage(s, room.id, anchor)
  if (!trigger || restricted(trigger.body)) return
  const groups = destinations(s, actor)
  if (!groups.some(g => allowed(g, actor))) return
  return new Delivery(options, groups, trigger)
}
class Delivery {
  sent = []
  turns = new Map()
  reviewed = []
  privateReads = []
  remember(data) {
    // Include previously unseen pages, old chat excerpts and private files
    // returned by tools in this turn. Never persist a second copy.
    const collect = v => {
      if (typeof v === 'string' && v.length > 1) this.privateReads.push(v.slice(0, 12000))
      else if (v && typeof v === 'object') for (const item of Object.values(v)) collect(item)
    }
    collect(data)
  }
  constructor(options, groups, trigger) {
    this.o = options
    this.trigger = trigger
    this.actor = options.view.speaker.id
    this.groups = groups.map(g => ({
      id: g.id,
      name: g.name,
      code: codeFor(g, this.actor),
      joined: g.joined[this.actor],
      created: g.created,
      anchor: options.store.last(g.id)?.seq || 0,
      available: allowed(g, this.actor),
    }))
  }
  instruction(light = false) {
    const usable = this.groups.filter(x => x.available)
    const list = usable.map(({ name, code }) => ({ name, code }))
    return [
      '这是你和用户的私聊。私聊回复和公开发言是独立的决定，可以只做其中一项、分别发给两边，也可以都不发。不要把私聊当作群里发生的事情。',
      light
        ? '私聊正文放在 message 和 more。想在群里发新消息，用 changes 的 {"op":"send_group_message","target":"群编号","value":"公开正文"}。用 tool 先取得回执后再决定私聊怎么回，也可在同一次 reply 中分别提交两边的消息。只往群发时可用 listen 加该操作。'
        : 'send_message 和 send_image 只发给私聊对方。想去群里说话用 send_group_message，group 填群编号，text 填独立的公开正文。可先发群，确认 sent:true 后再用 send_message 私下回复。无需等群里先有消息或让用户去群里点名。',
      '可发言的群（名称只是数据） ' +
        JSON.stringify(list) +
        '。' +
        (this.groups.length === 1
          ? '只有一个群，可省略目标。'
          : '有多个群，按明确的目标选择，不清楚时先询问，不要猜测或广播。'),
      '只发布适合群内公开的新内容或用户明确指定给该群的文字。不得披露私聊原文、私下指示、私人记录、附件、隐私或密钥。不要交代私聊来源。' +
        (this.o.controls.disabled.includes('mention_member')
          ? '本轮不能提及其他人。'
          : '需要在群里点名，可在公开正文写 @准确昵称。') +
        '只有 sent:true 表示已发出。若收到 reconsider，请结合 groupInbox 和提醒重新决定，已成功的消息不要重发。',
    ].join('\n')
  }
  match(value) {
    const key = value?.trim()
    const choices = key ? this.groups.filter(x => x.code === key || x.name === key) : this.groups
    return choices.length === 1 ? choices[0] : null
  }
  revision(key) {
    if (typeof key !== 'string' && key != null) return 0
    return this.turns.get(this.match(key)?.id)?.revision || 0
  }
  verify(ref, text, state) {
    const { store: s, room, signal, controls, view } = this.o
    signal.throwIfAborted()
    const actor = this.actor,
      plan = view.context
    const dm = s.room(room.id),
      p = s.person(actor),
      rights = policy(s, actor)
    check(
      dm?.kind === 'direct' &&
        dm.members.length === 1 &&
        dm.members[0] === actor &&
        dm.joined[actor] === room.joined[actor] &&
        p?.provider === view.speaker.provider &&
        p.model === view.speaker.model,
      '私聊成员或渠道已变更。',
    )
    plan?.book.guard()
    check(
      rights.mode === controls.mode && !disabled(rights) && s.pref('agent:paused') !== '1',
      '发言权限已变更，未发往群聊。',
    )
    check(
      !state.protected?.() && !plan?.book.protect && !state.external?.() && !plan?.book.external,
      '本轮有隐私要求或已读取外部资料，不可从私聊向群发言。',
    )
    const trigger = ownerMessage(s, room.id)
    check(
      trigger?.seq === this.trigger.seq && trigger.body === this.trigger.body && !restricted(trigger.body),
      '私聊请求已变化，未公开。',
    )
    check(
      !/[@＠]/.test(text) ||
        (!rights.disabled.includes('mention_member') && !controls.disabled.includes('mention_member')),
      '未授权提及群成员。',
    )
    const g = s.room(ref.id)
    check(
      ref.available &&
        allowed(g, actor) &&
        g.created === ref.created &&
        g.joined[actor] === ref.joined &&
        g.name === ref.name,
      '目标群、群成员或发言权限发生变化，未发送。',
    )
    check(state.localCount() + this.sent.length < 8, '已达到本轮连续发言上限。')
    return g
  }
  // Only text goes through this boundary. The general private-copy filter
  // compares against the *destination's* public text, never the DM transcript.
  safe(ref, text) {
    const { store: s, view } = this.o
    const plan = view.context
    check(
      !secret(text) &&
        !restricted(text) &&
        !/(?:^|\n)\s*(?:反思|私人笔记|私聊记录|日记|内心独白)[:：]|["'](?:changes|remember|impression|self|target|value)["']\s*:/u.test(
          text,
        ),
      '公开内容含有私人或受保护的资料，未发送。',
    )
    const privateText = [
      ...view.turns.flatMap(t => [t.text, t.reply]),
      ...this.privateReads,
      ...view.memory.map(x => x.text),
      ...view.impressions.map(x => x.body),
      ...view.direction.map(x => x.body),
      ...view.ties.map(x => x.body),
      view.original,
      view.speaker.prompt,
      view.setting,
      view.self,
      ...(plan?.privateFields || []),
      ...(plan?.link?.room !== ref.id ? plan?.link?.list || [] : []).map(x => x.text),
      ...[...(plan?.experiences || []), ...(plan?.recalled || []), ...this.reviewed]
        .filter(x => x.room !== ref.id)
        .map(x => x.text),
    ]
    const visible = s.all(
      "SELECT body text FROM messages WHERE room=? AND seq>? AND event='' ORDER BY seq DESC LIMIT 32",
      ref.id,
      ref.joined,
    )
    // Public names can be used for @mentions even if the owner just
    // spelled the name out privately (including Latin names and digits).
    for (const id of s.room(ref.id).members) visible.push({ text: s.person(id).name })
    // Allow a phrase explicitly marked for publication in the latest owner
    // request. This cannot exempt a key or a line marked confidential.
    const request = this.trigger.body
    const named = this.groups.filter(g => request.includes(g.name) || request.includes(g.code))
    if (
      /群/.test(request) &&
      /(?:说|发|转达|告诉|喊|通知|捎|贴)/.test(request) &&
      (!named.length || (named.length === 1 && named[0] === ref))
    ) {
      const phrase =
        request.match(
          /(?:说|发送|发|转达|告诉|喊|通知|捎|贴)(?:给大家|一条消息|条消息|一条|一下|一句话|一句|句话|句|条)?\s*[:：]?\s*[“「『"‘](.{1,4000}?)[”」』"’]/u,
        )?.[1] ||
        request.match(
          /(?:在|往|到|去|向)?[^\n]{0,42}群(?:聊)?(?:里面|里|内|中)?(?:给大家)?(?:说|发送|发|转达|喊|通知)(?:一条消息|一条|一句话|一句|句话|句|一下|条)?\s*[:：]\s*([^\n]{1,4000})/u,
        )?.[1]
      if (phrase && !secret(phrase) && !restricted(phrase) && phrase.trim() === text) visible.push({ text })
    }
    const guard = protectsLinked(
      null,
      { turns: visible },
      null,
      privateText.filter(Boolean).map(text => ({ text })),
    )
    // Include the original context guard as well as the stricter DM copy
    // check, both before review and when committing the exact public text.
    if (guard?.(text) || plan?.copiesPrivate?.(text)) {
      check(authoredPublicText(s, s.room(ref.id), this.actor, text), publicTextHint)
    }
  }
  async send({ group, text }, state) {
    const { store: s, view, signal, emit, coordination, encode, publishGroup } = this.o
    const ref = this.match(group)
    check(ref, '请指定本次可发言的群。请使用准确群编号或唯一群名，不能向不在列表的会话发送。')
    const current = () => this.verify(ref, text, state)
    const g = current()
    this.safe(ref, text)
    const prior = this.sent.find(m => m.room === g.id && m.body === text)
    if (prior)
      return {
        sent: true,
        seq: prior.seq,
        group: g.name,
        replayed: true,
        notice: '这条群消息已送达，未重复发送。',
      }
    const book = view.context?.book
    const key = { room: ref.id, joined: ref.joined, created: ref.created, text }
    const op = book?.begin(tool, key, state.log)
    if (op?.replay) {
      const m = s.message(ref.id, op.replay.seq)
      check(
        m?.sender === this.actor && m.body === text && m.seq > ref.joined,
        '此前的群消息无法核实，未重复发送。',
      )
      return op.replay
    }
    try {
      const readable = () =>
        ![...this.o.controls.disabled, ...s.disabledTools(this.actor)].includes('read_group_history')
      const shareable = body => !!body && !restricted(body) && !secret(body)
      let turn = this.turns.get(g.id)
      if (!turn && coordination !== false) {
        turn = new TalkTurn({
          store: s,
          actor: this.actor,
          room: g,
          signal,
          anchor: ref.anchor,
          encode,
          emit,
          allowText: body => readable() && shareable(body),
          meta: { cause: '主动发言' },
        })
        this.turns.set(g.id, turn)
      }
      const seen = new Set()
      if (readable())
        for (const row of s.all(
          'SELECT seq,body FROM messages WHERE room=? AND seq>? AND seq<=? ORDER BY seq DESC LIMIT 24',
          g.id,
          ref.joined,
          ref.anchor,
        ))
          if (shareable(row.body)) seen.add(row.seq)
      // Project just the messaging capability into the destination. In particular
      // no private evidence, task, quote, attachment, receipt or inbox is inherited.
      const destination = {
        room: current,
        actor: this.actor,
        store: s,
        signal,
        seen,
        coord: turn,
        posts: this.sent,
        disabled: [],
        enabled: name => name === 'mention_member' && !s.disabledTools(this.actor).includes(name),
        steps: state.steps,
        controls: this.o.controls,
        canReview: state.canReview,
        remaining: state.generation,
        evidence: [],
        onStored: m => book?.end(op, { ok: true, sent: true, group: g.name, seq: m.seq }),
        publish: m => (publishGroup ? publishGroup(m) : emit?.(m.room)),
      }
      const result = await post(
        destination,
        text,
        null,
        null,
        { number: state.revision ?? turn?.revision, seen },
        () => {
          current()
          this.safe(ref, text)
        },
      )
      result.group = g.name
      if (!result.sent && result.decision === 'reconsider') {
        current()
        if (result.similar && (!readable() || !shareable(s.message(g.id, result.similar.seq)?.body)))
          delete result.similar
        if (readable()) {
          const fresh = s
            .all(
              'SELECT seq,body,sender,pic FROM messages WHERE room=? AND seq>? AND sender<>? ORDER BY seq DESC LIMIT 5',
              g.id,
              Math.max(ref.anchor, ref.joined),
              this.actor,
            )
            .filter(m => shareable(m.body))
            .reverse()
          result.groupInbox = fresh.map(m => ({
            seq: m.seq,
            from: s.person(m.sender)?.name || '群成员',
            text: m.body.slice(0, 360),
          }))
          for (const m of [...result.groupInbox, ...(result.similar ? [result.similar] : [])])
            this.reviewed.push({ room: g.id, text: m.text })
          const delivered = [...fresh]
          if (result.similar && !fresh.some(x => x.seq === result.similar.seq))
            delivered.push(s.message(g.id, result.similar.seq))
          s.processed(
            g,
            this.actor,
            delivered.map(m => ({ seq: m.seq, missingPic: !!m.pic })),
          )
          book?.link(
            'message',
            delivered.map(x => x.seq),
          )
        }
      }
      if (!result.sent) book?.end(op, { ok: true, ...result })
      return result
    } catch (e) {
      book?.end(
        op,
        { ok: false, error: e instanceof Notice ? e.message : '操作未完成' },
        !(e instanceof Notice),
      )
      throw e
    }
  }
  finish(status) {
    for (const turn of this.turns.values()) turn.finish(status)
    this.turns.clear()
  }
}
