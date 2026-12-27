import { groupDelivery } from './harness/group-delivery.mjs'
import { directReply } from './context/direct.mjs'
import { ContextAdapter } from './context/adapter.mjs'
import { budgetFor } from './context/budget.mjs'
import { recoverWork } from './context/book.mjs'
import { mentionIds } from '../src/mentions.mjs'
import { Notice, check } from './store.mjs'
import { makePicture, storePicture } from './pictures.mjs'
import { setTimeout as wait } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { applyChanges, muted, willingness, noMemory, privateScope } from './social.mjs'

import { compose } from './prompt.mjs'
import { reactionFor } from './reactions.mjs'
import { authoredPublicText, publicTextHint } from './context/authored.mjs'
import { TalkTurn, waitEntry, hasRoomForReview } from './coordination.mjs'
import { exchange } from './exchange.mjs'
import { augment } from './semantic.mjs'
import { decide, writeEvidence, record, setProject, remainingMembers, stages, actions } from './work.mjs'
import { quiet, allowedIdle, IdlePaused, idleUsage, reserveIdle, finishIdle, deferIdle } from './autonomy.mjs'
export { compose } from './prompt.mjs'
// Small local models occasionally put the beginning of the next field in
// a valid speech string, using typographic quotes. Never publish that tail.
function withoutFieldTail(line) {
  if (typeof line !== 'string') return line
  return line
    .replace(
      /[”’]\s*[,，]?\s*["'“‘]?(?:more|self|remember|impression|with|changes|action)["'”’]?\s*[:：][\s\S]*$/u,
      '',
    )
    .trimEnd()
}
export function unpackSpeech(raw) {
  check(typeof raw === 'string' && raw.trim(), '没有收到文字回复。可以重新请这位成员发言。')
  const text = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim()
    .replace(/^\x60\x60\x60(?:json)?\s*/i, '')
    .replace(/\s*\x60\x60\x60$/, '')
    .trim()
  // Legacy endpoints may return a single plain chat line. Never publish a broken metadata envelope.
  if (
    !text.startsWith('{') &&
    !/["'](?:action|message|more|changes|op|value|self|impression|with|remember)["']\s*:/.test(text)
  )
    return { message: withoutFieldTail(text) }
  let data
  try {
    // Some Antigravity releases concatenate the generated object and a second,
    // key-sorted serialization of that same structured reply. Publish it exactly once.
    const block = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)
    const frames = block.split(/(?<=\})\s*\r?\n\s*(?=\{)/u).map(v => JSON.parse(v))
    if (frames.length && frames.every(v => isDeepStrictEqual(v, frames[0]))) data = frames[0]
  } catch {}
  if (typeof data?.message === 'string') data.message = withoutFieldTail(data.message)
  if (Array.isArray(data?.more)) data.more = data.more.map(withoutFieldTail)
  if (data?.action === 'tool') {
    check(Array.isArray(data.changes) && data.changes.length, '没有收到有效的工具请求。')
    const line =
      typeof data.message === 'string' &&
      !/["'](?:action|changes|op|target|value|remember|self)["']\s*:/.test(data.message)
        ? data.message.trim().slice(0, 240)
        : ''
    return { action: 'tool', message: line, changes: data.changes }
  }
  // A silent decision must explicitly leave the speech empty. If the model
  // left an unsent draft, acknowledge the read but discard all side effects.
  if (
    data?.action === 'listen' &&
    ((data.message != null && (typeof data.message !== 'string' || data.message.trim())) ||
      (data.more != null && (!Array.isArray(data.more) || data.more.length)))
  )
    return { action: 'listen', message: '' }
  if (data?.action === 'listen')
    return {
      action: 'listen',
      message: '',
      ...Object.fromEntries(
        ['self', 'remember', 'with', 'impression']
          .filter(k => typeof data[k] === 'string' && data[k].trim())
          .map(k => [k, data[k]]),
      ),
      ...(Array.isArray(data.changes) && data.changes.length ? { changes: data.changes } : {}),
    }
  check(
    typeof data?.message === 'string' && (data.action === undefined || data.action === 'reply'),
    '收到的发言格式不完整，未发布。请再试一次。',
  )
  check(
    data.more === undefined || (Array.isArray(data.more) && data.more.every(t => typeof t === 'string')),
    '后续发言格式不完整，未发布。',
  )
  check(
    [data.message, ...(data.more || [])].every(
      t => !/["'](?:action|more|changes|op|target|value|impression|remember|self|with)["']\s*:/.test(t),
    ),
    '发言夹带了记忆字段，已阻止显示。',
  )
  return data
}
// A few local models put a labelled notebook entry below their public line.
// Split only explicit metadata headings. Never publish the trailing block.
function separateJournal(input) {
  const marked =
    /(?:^|\n)\s*(?:#{1,5}\s*)?(?:\*\*)?(?:【|\[)(?:私人|个人|我的|内心|自我)?(反思|长期目标|价值观|自我认知|自我描述|成长记录|成员记忆|私人笔记|记忆|关系|印象|内心独白|思考过程)(?:】|\])\s*(?:[:：]\s*)?(?:\*\*)?\s*/u.exec(
      input,
    )
  const labelled =
    /(?:^|\n)\s*(?:#{1,5}\s*)?(?:\*\*)?(?:私人|个人|我的|内心|自我)?(反思|成长记录|私人笔记|成员记忆|内心独白|思考过程)(?:\*\*)?\s*[:：]\s*(?:\*\*)?\s*/u.exec(
      input,
    )
  const match = marked && labelled ? (marked.index < labelled.index ? marked : labelled) : marked || labelled
  if (!match) return { line: input }
  const line = input.slice(0, match.index).trim()
  const value = input
    .slice(match.index + match[0].length)
    .split(/\n\s*(?:【|\[|#)/)[0]
    .trim()
    .slice(0, 550)
  return { line, reflection: match[1] === '反思' ? value : '' }
}
function formatReply(input, p, people) {
  check(typeof input === 'string' && input.trim(), '没有收到文字回复。可以重新请这位成员发言。')
  let text = input
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim()
    .replace(/^(?:\d\d?:\d\d\s*)?/, '')
    .replace(/^【新到】\s*/, '')
    .replace(/["”]?\}\{\s*$/, '')
  for (const prefix of [p.name + '：', p.name + ':', p.name + '（你）：', '我：', '回复：', '正文：'])
    if (text.startsWith(prefix)) text = text.slice(prefix.length).trim()
  for (const name of people) {
    for (const sep of ['：', ':']) {
      const at = text.indexOf('\n' + name + sep)
      if (at !== -1) text = text.slice(0, at)
    }
  }
  if (
    /^[\[【（(<]?(?:沉默|静默|暂不接话|不发言|不回复|保持沉默|silence|listen)[\]】）)>]?[。.！\s]*$/i.test(
      text,
    )
  )
    return ''
  return text.trim().slice(0, 4000)
}
// Respect a human explicitly ending a conversation. This only affects the
// automatic continuation, never a later invitation or a private exchange.
function closing(message) {
  if (message?.sender !== 'me' || /[?？]|你们(接着|继续|自己)聊/.test(message.body)) return false
  return (
    /(?:^|[，。！、,\s])(?:好[的啦了]?|那|我们|大家|各位|今[天晚]|就|先|聊了这么久)*(?:聊到这[里儿]?|不聊了|别再聊了|不用再回[复了]?|到此为止|散了吧|结束聊天)[啦吧啊哈咯了。！!~～\s]*(?:$|[，、,。！])/.test(
      message.body,
    ) ||
    /^(?:大家|各位)?(?:晚安|明天见|拜拜|再见)(?:大家|各位)?[啦吧啊哈咯了。！!~～\s👋]*$/u.test(message.body)
  )
}
function addressed(store, room, m) {
  if (!m || m.event) return []
  const targets = mentionIds(
    m.body,
    ['me', ...room.members].map(id => store.person(id)),
  ).filter(id => id !== 'me' && id !== m.sender)
  if (!targets.length && m.quote) {
    const original = store.message(room.id, m.quote)
    if (original && room.members.includes(original.sender) && original.sender !== m.sender)
      targets.push(original.sender)
  }
  return targets
}
export function choose(store, r, last, used, rand = Math.random) {
  const recent = store.history(r.id, Number.MAX_SAFE_INTEGER, 6)
  const scores = r.members
    .filter(id => !used.includes(id) && id !== last?.sender)
    .map(id => {
      const p = store.person(id)
      const talk = willingness(r, p)
      if (!talk) return { id, score: -Infinity }
      const words = p.topics.split(/[、，,\s]+/).filter(Boolean)
      const named = last?.body.includes(p.name)
      const relevant = words.some(w => last?.body.includes(w))
      const often = recent.filter(m => m.sender === id).length
      return {
        id,
        score:
          rand() * 1.35 +
          talk / 80 +
          (r.admins?.includes(id) ? 0.35 : 0) +
          (named ? 2 : 0) +
          (relevant ? 1.15 : 0) -
          often * 0.28,
      }
    })
  return scores.filter(x => Number.isFinite(x.score)).sort((a, b) => b.score - a.score)[0]?.id
}
import { compatibility } from './harness/compat.mjs'
import { Hub } from './harness/hub.mjs'
import { policy, collaborationLimits } from './harness/policy.mjs'
export class Chat {
  inboxes = new Map()
  receive(message) {
    const push = this.inboxes.get(message.room)
    if (
      push &&
      !closing(message) &&
      (!message.pic || this.coordination) &&
      (this.hub.has(message.room) || (this.coordination && !noMemory(message.body)))
    ) {
      this.hub.push(message)
      push.observe?.(message)
      push(message)
      this.emit(message.room)
      return
    }
    void this.run(message.room)
  }
  // A public delivery made while handling a DM is an AI post, never a
  // synthetic owner message. In particular, don't stop an existing job or
  // reset anyone's follow-up counter. Only pass the committed public row.
  publishFromDirect(message) {
    const id = message.room
    this.emit(id)
    const room = this.store.room(id)
    if (room?.kind !== 'group' || room.mode === 'pause' || this.store.pref('agent:paused') === '1') return
    this.hub.push(message)
    const push = this.inboxes.get(id)
    if (push) {
      push.observe?.(message)
      push(message)
      return
    }
    if (this.running.has(id) || this.projects.has(id) || this.hub.has(id)) return
    if (room.mode === 'mention') {
      if (addressed(this.store, room, message).length) void this.run(id)
    } else if (room.followups && room.members.some(x => x !== message.sender)) {
      void this.run(id, null, false, 0, false, { incoming: message })
    }
  }
  running = new Map()
  states = new Map()
  members = new Map()
  projects = new Map()
  cancelMember(id, who) {
    this.hub.stop({ id, actor: who })
    this.members.get(id)?.get(who)?.abort()
    this.inboxes.get(id)?.reschedule?.()
  }
  constructor(
    store,
    models,
    emit,
    {
      reactionDelay,
      coordination = true,
      bubbleDelay,
      semantic = false,
      engine,
      now = Date.now,
      random = Math.random,
      encode,
    } = {},
  ) {
    this.hub = new Hub(store, models, emit)
    this.semantic = semantic
    this.coordination = coordination
    this.random = random
    this.encode = encode === undefined && !semantic ? null : encode
    this.engine = engine
    this.now = now
    this.bubbleDelay = bubbleDelay
    this.reactionDelay = reactionDelay === undefined && !semantic ? 0 : reactionDelay
    this.store = store
    this.models = models
    this.emit = emit
  }
  state(id, value) {
    if (value) this.states.set(id, value)
    else this.states.delete(id)
    this.emit(id)
  }
  stop(id) {
    this.inboxes.delete(id)
    this.hub.stop({ id })
    const project = this.projects.get(id)
    if (project) {
      setProject(this.store, project, project.phase, 'paused')
      this.projects.delete(id)
    }
    this.running.get(id)?.abort()
    this.running.delete(id)
    this.members.delete(id)
    this.state(id, null)
  }
  shutdown() {
    if (!this.store.closed) recoverWork(this.store, '程序正常关闭')
    this.inboxes.clear()
    this.hub.stop()
    for (const job of this.projects.values()) setProject(this.store, job, job.phase, 'paused')
    this.projects.clear()
    for (const c of this.running.values()) c.abort()
    this.running.clear()
    this.members.clear()
  }
  // Only use weighted selection when the user actually set a smaller cap.
  participants(r, last, cap, skip) {
    const eligible = r.members.filter(
      id => !skip.includes(id) && !policy(this.store, id).paused && willingness(r, this.store.person(id)) > 0,
    )
    const peers = eligible.filter(id => id !== last?.sender)
    if (!peers.length) return eligible.slice(0, cap)
    if (peers.length <= cap) return peers
    const selected = []
    while (selected.length < cap) {
      const next = choose(
        this.store,
        r,
        last,
        [...skip, ...r.members.filter(id => !eligible.includes(id)), ...selected],
        this.random,
      )
      if (!next) break
      selected.push(next)
    }
    return selected
  }
  async run(
    id,
    requested = null,
    invite = false,
    free = 0,
    retry = false,
    { project = null, idle = false, resume = null, selection, incoming = null, reviewAt } = {},
  ) {
    const r = this.store.room(id)
    check(r && (!requested || r.members.includes(requested)), '发言人不在此会话。')
    if (r.labTopic) return
    if (this.store.pref('agent:paused') === '1') return
    if (idle) {
      const totals = idleUsage(this.store)
      if (totals.total >= totals.limit || quiet(r, this.now())) return
    }
    const prev = this.states.get(id)?.errors || []
    const failed = retry && requested ? prev.find(x => x.who === requested) : null
    const errors = failed ? prev.filter(x => x !== failed) : []
    const direct = r.kind === 'direct'
    const reviewing = reviewAt != null
    if (reviewing)
      check(
        idle && !free && !direct && requested && !project && !resume && !retry && !incoming,
        '只能在独立空闲机会整理。',
      )
    if (project)
      check(
        !idle && !free && !direct && project.room === id && !requested && !retry,
        '协作只能由工作台在所在群中运行。',
      )
    this.stop(id)
    const initial = this.store.last(id)
    const targets = requested
      ? [requested]
      : direct
        ? [r.members[0]]
        : invite
          ? []
          : addressed(this.store, r, initial)
    if (!invite && !requested && (r.mode === 'pause' || (r.mode === 'mention' && !targets.length))) return
    const publicMention =
      !direct &&
      !invite &&
      !requested &&
      !retry &&
      r.mode === 'natural' &&
      !initial?.event &&
      initial?.sender === 'me' &&
      targets.length > 0 &&
      mentionIds(
        initial.body,
        ['me', ...r.members].map(i => this.store.person(i)),
      ).some(i => i !== 'me')
    if (!publicMention && targets.length && targets.every(who => muted(r, who))) return
    const controller = new AbortController()
    const individual = new Map(r.members.map(who => [who, new AbortController()]))
    this.members.set(id, individual)
    const moderated = new Set()
    this.running.set(id, controller)
    const { signal } = controller
    const current = () => !signal.aborted && this.running.get(id) === controller
    const report = (e, who, anchor, news = [], light = false) => {
      if (!current()) return
      const error =
        e instanceof Notice
          ? e.message
          : e?.name === 'TimeoutError'
            ? '等待回复超时。'
            : '发言失败，请检查模型连接。'
      if (light && who && !this.store.closed) {
        const person = this.store.person(who)
        // Only app-generated messages, never exception stacks, replies, or prompts.
        if (person && this.store.room(id))
          this.store.run(
            'INSERT INTO action_faults(actor,room,started,provider,model,reason) VALUES(?,?,?,?,?,?)',
            who,
            id,
            Date.now(),
            person.provider,
            person.model,
            error.slice(0, 250),
          )
      }
      errors.push({ who, anchor, error, ...(news.length ? { news } : {}) })
    }
    let attempts = 0,
      limited = false
    let limitedActors = []
    let freeUsed = 0
    let respectPrivacy = !idle && noMemory(initial?.body)
    const dispatch = async (who, news, publish = () => {}, meta = {}) => {
      const individualSignal = individual.get(who).signal
      const valid = () => current() && !individualSignal.aborted && !muted(this.store.room(id), who)
      if (!valid()) {
        meta.wait?.cancel()
        return {}
      }
      const anchor = failed && !resume ? failed.anchor : (this.store.last(id)?.seq ?? 0)
      // Native project actions start their own clock after acquiring a slot.
      // The usual six-minute outer deadline must not cut short a ten-minute phase.
      const controls = policy(this.store, who)
      const cancel = AbortSignal.any([
        signal,
        individualSignal,
        ...(project && controls.mode === 'native'
          ? []
          : [
              AbortSignal.timeout(
                project
                  ? collaborationLimits.seconds * 1000
                  : controls.mode === 'light' ||
                      ((free || idle) && ['codex', 'agy'].includes(this.store.person(who)?.provider))
                    ? controls.seconds * 1000
                    : 360000,
              ),
            ]),
      ])
      let ticket,
        announced,
        coord,
        interrupted,
        outbox,
        plan,
        reason = '',
        submitted = false,
        light = true
      const wrapIdle = status => {
        if (ticket) {
          finishIdle(this.store, ticket, status)
          ticket = null
        }
      }
      try {
        if (controls.paused) return {}
        const pending = failed && !resume ? failed.news || news : news
        const voice = this.store.person(who)
        const counted = !!(free || idle) && ['codex', 'agy'].includes(voice.provider)
        const runtimeMode = counted ? 'light' : controls.mode
        const budget = budgetFor(this.store, voice, runtimeMode, {
          job: project,
          idle,
          direct,
          policy: controls,
        })
        const view = this.store.perspective(id, who, anchor, pending, idle, budget.recent)
        if (idle && !allowedIdle(this.store.room(id), view.speaker)) return {}
        const fresh = pending.filter(n => view.turns.some(t => t.seq === n && !t.self))
        if ((news.length || (!resume && failed?.news?.length)) && !fresh.length) return {}
        const follow = fresh.length > 0 && (!meta.opening || !!failed)
        if (!direct && !reviewing && this.coordination)
          coord = new TalkTurn({
            store: this.store,
            room: r,
            actor: who,
            anchor,
            signal: cancel,
            meta,
            encode: this.encode,
            emit: this.emit,
          })
        const reviewAvailable = () => !free || freeUsed < free
        const latest = !failed && meta.opening && fresh.length ? this.store.last(id) : initial
        const directed = latest !== initial ? addressed(this.store, r, latest) : targets
        const bystander =
          !follow && !directed.includes(who) && (latest === initial ? publicMention : directed.length > 0)
        if (this.semantic && !project && (!idle || follow)) {
          await augment(this.store, r, view, anchor, cancel)
          cancel.throwIfAborted()
        }
        // Subscription harnesses report a turn, not an exact number of
        // underlying model requests. Keep their strict idle / N-request
        // conversations on the original one-completion path.
        const continuation = resume && requested === who && (!follow || failed) ? resume : null
        if (controls.mode === 'native' && !counted) {
          light = false
          return await this.hub.dispatch({
            room: r,
            view,
            signal: cancel,
            anchor,
            idle,
            reviewAt,
            resume: continuation,
            selection,
            semantic: this.semantic,
            initial: latest,
            coord,
            coordination: this.coordination,
            encode: this.encode,
            publishGroup: m => this.publishFromDirect(m),
            reviewAvailable,
            engine: this.engine,
            job: project,
            protect: respectPrivacy,
            news: follow ? fresh : [],
            invite,
            moderated,
            cancelMember: member => this.cancelMember(id, member),
            publish: m => {
              this.hub.push(m)
              publish(m)
              this.emit(id)
            },
            beforeRequest: free
              ? () => {
                  if (freeUsed >= free) throw new IdlePaused('自由交谈次数已用完。')
                  freeUsed++
                }
              : null,
          })
        }
        let projectRequests = 0
        const maxCalls = project ? collaborationLimits.requests : Math.min(4, controls.requests)
        const rights = compatibility(controls)
        view.sendImages = rights.canUse('image')
        plan = new ContextAdapter(this.store, {
          room: id,
          actor: who,
          joined: r.joined[who],
          job: project,
          mode: 'light',
          event: reviewing
            ? 'consolidate'
            : project
              ? 'project'
              : idle
                ? 'idle'
                : direct
                  ? 'direct'
                  : follow
                    ? 'reply'
                    : 'message',
          reviewAt,
          anchor,
          idle,
          direct,
          protect: respectPrivacy || noMemory(view.turns.at(-1)?.text),
          resume: continuation,
          selection,
          policy: controls,
          images: view.images.length,
        })
        if (reviewing) {
          plan.prepare(view, cancel, false)
          const { system, user } = plan.fit(() => plan.review.prompt(false))
          plan.capture(system + '\n' + user)
          cancel.throwIfAborted()
          ticket = reserveIdle(this.store, id, voice, this.now())
          plan.review.start()
          plan.book.newRequest(false)
          this.emit(id)
          const raw = await this.models.reply(voice, system, user, cancel, id, [], plan)
          cancel.throwIfAborted()
          plan.book.confirmRequest()
          // This path has no general action executor. Even a malformed reply
          // cannot send messages, run tools or change the public profile.
          const update = unpackSpeech(raw)
          check(update.action === 'listen', '整理未返回静默决定，未执行任何操作。')
          plan.review.commit(update.changes || [])
          wrapIdle(plan.review.status)
          this.emit(id)
          return {}
        }
        outbox = groupDelivery({
          store: this.store,
          room: r,
          view,
          anchor,
          controls,
          signal: cancel,
          job: project,
          idle,
          protect: plan.book.protect,
          coordination: this.coordination,
          encode: this.encode,
          emit: this.emit,
          publishGroup: m => this.publishFromDirect(m),
        })
        const ready = plan.prepare(view, cancel, this.semantic)
        if (ready) await ready
        const { system, user } = plan.fit(() =>
          compose(
            view,
            bystander || (!directed.length && !invite),
            invite && !attempts,
            free ? attempts + 1 : 0,
            follow ? fresh : [],
            bystander ? directed.map(id => this.store.person(id).name) : [],
            project ? 'work' : idle && !follow ? 'idle' : 'chat',
          ),
        )
        let privacyReview = false
        let written = 0,
          firstPosted,
          posted = 0
        const seen = () => new Set(view.turns.map(t => t.seq))
        const checkDraft = (text, picture, result, canReview) => {
          cancel.throwIfAborted()
          const latestRoom = this.store.room(id)
          check(
            valid() && latestRoom?.members.includes(who) && latestRoom.joined[who] === r.joined[who],
            '会话成员已变更。',
          )
          const currentRights = policy(this.store, who)
          check(
            !currentRights.paused &&
              this.store.pref('agent:paused') !== '1' &&
              compatibility(currentRights).permitText(text),
            '公开发言权限已变更。',
          )
          return coord?.inspect({
            text,
            picture,
            result,
            seen: seen(),
            canReview: canReview && reviewAvailable() && hasRoomForReview(this.store, view.speaker, idle),
          })
        }
        const feedback = (note, lines, images) =>
          JSON.stringify({
            ...note,
            待发文字: lines.join('\n').slice(0, 3200),
            待发图片: images
              .map(p => p.alt)
              .join(' ')
              .slice(0, 380),
          }) +
          '。只返回本次的新决定，原样发可再次提交 reply，需要图片时重新附上 image 操作，已发的内容无需重发。'
        return await decide({
          store: this.store,
          r,
          view,
          project,
          idle,
          anchor,
          initial: latest,
          signal: cancel,
          prompt: { system, user },
          outbox,
          localPosts: () => posted + Number(!!announced),
          engine: this.engine,
          parse: raw => rights.adjust(unpackSpeech(raw)),
          canUse: rights.canUse,
          available: () => {
            if (idle) {
              const { total, limit } = idleUsage(this.store)
              return Math.max(0, Math.min(maxCalls - projectRequests - 1, limit - total - 1))
            }
            return Math.max(0, Math.min(maxCalls - projectRequests - 1, free ? free - freeUsed - 1 : 3))
          },
          reply: async (sys, usr) => {
            cancel.throwIfAborted()
            plan.capture(sys + '\n' + usr)
            check(projectRequests < maxCalls, '本阶段模型请求次数已用完。')
            projectRequests++
            if (idle) {
              ticket = reserveIdle(this.store, id, view.speaker, this.now())
              this.emit(id)
            }
            if (free) {
              if (freeUsed >= free) throw new IdlePaused('自由交谈次数已用完。')
              freeUsed++
            }
            plan.book.newRequest(false)
            const raw = await this.models.reply(view.speaker, sys, usr, cancel, id, view.images, plan)
            plan.book.confirmRequest()
            return raw
          },
          log: item =>
            wrapIdle(
              item.review
                ? '发送前复核'
                : (item.private ? '个人整理' : actions[item.kind]) + (item.ok ? '' : '未完成'),
            ),
          refresh: previous => {
            if (!valid()) return []
            const newest = this.store.perspective(id, who).turns.filter(t => t.seq > previous)
            // Tool continuations still use the original image inputs. Leave
            // newly announced pixels unread until a follow-up can attach them.
            for (const t of newest)
              if (t.hasPic) {
                t.missingPic = true
                t.text = t.text.replace(/\[附图\d+\]/g, '[新图片，未附原图]')
              }
            if (newest.some(m => !m.self && noMemory(m.text))) plan.book.markProtected()
            plan.book.link(
              'message',
              newest.map(m => m.seq),
            )
            view.turns.push(...newest)
            return newest
          },
          announce: async line => {
            if (
              !valid() ||
              announced ||
              respectPrivacy ||
              !rights.permitText(line) ||
              (outbox?.sent.length || 0) >= 8
            )
              return
            const publicLine = separateJournal(line).line
            if (!publicLine) return
            const text = formatReply(publicLine, view.speaker, view.members)
            if (!text) return
            plan.ensureSafe(text, direct ? 'me' : undefined)
            let compared = coord && (await coord.compare(text, null, seen()))
            if (coord?.changed(compared))
              compared = await coord.compare(text, null, seen(), cancel, compared.started)
            const hold = checkDraft(text, null, compared, true)
            if (hold) return feedback(hold, [text], [])
            const action = plan.book.begin('send_message', { text })
            if (action?.replay) return
            announced = this.store.tx(() => {
              this.store.processed(r, who, view.turns)
              const announcedMessage = this.store.addMessage(
                this.store.room(id),
                who,
                text,
                '',
                null,
                Date.now(),
                false,
                false,
                false,
              )
              directReply(this.store, announcedMessage, plan)
              return announcedMessage
            })
            plan.book.end(action, { ok: true, sent: true, seq: announced.seq, text })
            this.emit(id)
            coord?.posted(text)
            this.hub.push(announced)
            publish(announced)
          },
          finalize: async ({ update, calls, through, canReview }) => {
            cancel.throwIfAborted()
            if (!current()) return {}
            const protect =
              respectPrivacy ||
              (!idle && noMemory(view.turns.at(-1)?.text)) ||
              !!project ||
              plan.book.external ||
              calls.some(c => c.ok && ['search', 'paper', 'read'].includes(c.kind))
            // A private answer may go back to the same correspondent. A
            // public draft containing the original gets one bounded opportunity
            // to reconsider without carrying out any of its proposed actions.
            const { message: draftText, more: draftMore, ...draftChanges } = update
            // Only one standalone text can use an independently verified draft.
            // Never exempt accompanying actions, mentions, images or other bubbles.
            const authored =
              !direct &&
              !protect &&
              !plan.book.protect &&
              draftText &&
              !draftMore?.length &&
              !update.changes?.length &&
              !update.remember &&
              !update.self &&
              !update.impression &&
              plan.copiesPrivate?.(draftText) &&
              authoredPublicText(this.store, r, who, draftText)
            const publicDraft = direct || authored ? draftChanges : update
            if (plan.copiesPrivate?.(publicDraft) && !privacyReview && canReview) {
              privacyReview = true
              return {
                review: '这次提交包含未公开的私人细节，尚未发送或执行。' + publicTextHint,
              }
            }
            plan.ensureSafe(publicDraft)
            if (direct) plan.ensureSafe([draftText, draftMore], 'me')
            const keepPrivate = privateScope(view, initial?.body)
            const texts = []
            for (const part of [update.message, ...(update.more || [])].slice(0, 8)) {
              if (!part.trim()) continue
              const { line, reflection } = separateJournal(part)
              if (
                reflection &&
                rights.allowed('write_memory') &&
                !protect &&
                !update.changes?.some?.(x => x?.op === 'reflect')
              ) {
                update.changes = [
                  ...(Array.isArray(update.changes) ? update.changes : []),
                  { op: 'reflect', target: '', value: reflection },
                ]
                if (!line) update.action = 'listen'
              }
              if (!line) continue
              const text = formatReply(line, view.speaker, view.members)
              if (!text) continue
              texts.push(text)
            }
            const pictures = []
            if (update.action === 'reply' && rights.canUse('image') && Array.isArray(update.changes)) {
              const seen = new Set(view.turns.map(t => t.seq))
              for (const item of update.changes.slice(0, 12)) {
                if (item?.op !== 'image' || pictures.length >= 8) continue
                const image = await makePicture({
                  store: this.store,
                  room: this.store.room(id),
                  seen,
                  source: item.target,
                  content: item.value,
                })
                cancel.throwIfAborted()
                if (!valid()) return {}
                if (!pictures.some(p => p.key === image.key)) pictures.push(image)
              }
            }
            const authorizePicture = image => {
              if (!image) return
              const latest = policy(this.store, who)
              check(
                !latest.paused &&
                  this.store.pref('agent:paused') !== '1' &&
                  compatibility(latest).canUse('image'),
                '图片权限已变更，未发送。',
              )
            }
            while (texts.length < pictures.length) texts.push('')
            if (
              !texts.length &&
              update.action === 'reply' &&
              Array.isArray(update.changes) &&
              update.changes.some(x => x?.op === 'reflect')
            )
              update.action = 'listen'
            if (texts.length && !direct && Array.isArray(update.changes)) {
              const names = new Set()
              const existing = mentionIds(texts.join('\n'), view.participants)
              for (const op of update.changes.slice(0, 12)) {
                if (op?.op !== 'mention' || typeof op.target !== 'string') continue
                const match = view.participants.find(
                  m =>
                    m.name.toLowerCase() ===
                    op.target
                      .replace(/^[@＠]/, '')
                      .trim()
                      .toLowerCase(),
                )
                if (match && match.id !== who && !existing.includes(match.id)) names.add('@' + match.name)
              }
              if (names.size) texts[0] = [...names, texts[0]].join(' ').slice(0, 4000)
            }
            const info = { room: id, project, actor: who, phase: project?.phase || (idle ? 'idle' : 'chat') }
            const postKey = (text, pic) =>
              pic
                ? ['send_image', { text, image: pic.origin ? '#' + pic.origin.seq + '\n' : pic.key }]
                : ['send_message', { text }]
            if (plan.book.c.resume) {
              for (let n = texts.length - 1; n >= 0; n--) {
                const [tool, args] = postKey(texts[n], pictures[n])
                if (plan.book.repeated(tool, args)) {
                  texts.splice(n, 1)
                  pictures.splice(n, 1)
                }
              }
            }
            texts.length = Math.min(
              texts.length,
              Math.max(0, 8 - posted - Number(!!announced) - (outbox?.sent.length || 0)),
            )
            if (texts.length) {
              let compared = coord && (await coord.compare(texts[0], null, seen()))
              if (coord?.changed(compared))
                compared = await coord.compare(texts[0], null, seen(), cancel, compared.started)
              const hold = checkDraft(texts[0], pictures[0], compared, canReview)
              if (hold) return { review: feedback(hold, texts, pictures) }
            }
            authorizePicture(pictures[0])
            const action = texts.length ? plan.book.begin(...postKey(texts[0], pictures[0])) : null
            if (!protect) plan.book.filterNotes(update)
            const dataChanges = (update.changes || []).filter(x => !['image', 'mention'].includes(x?.op))
            const changesOp =
              !protect && (update.self || update.remember || update.impression || dataChanges.length)
                ? plan.book.begin('light_change', {
                    changes: dataChanges,
                    self: update.self,
                    remember: update.remember,
                    impression: update.impression,
                  })
                : null
            if (changesOp?.replay) {
              update.changes = []
              delete update.remember
              delete update.self
              delete update.impression
            }
            const { message, events } = storePicture(this.store, pictures[0], (pic, alt) =>
              this.store.tx(() => {
                const room = this.store.room(id)
                if (authored && texts.length)
                  check(
                    texts.length === 1 &&
                      texts[0] === draftText.trim() &&
                      !pic &&
                      !plan.book.protect &&
                      !plan.book.external &&
                      authoredPublicText(this.store, room, who, texts[0]),
                    publicTextHint,
                  )
                this.store.processed(room, who, view.turns)
                const message = texts.length
                  ? this.store.addMessage(
                      room,
                      who,
                      texts[0],
                      pic,
                      null,
                      Date.now(),
                      false,
                      !!pic,
                      !protect && rights.allowed('write_memory'),
                      alt,
                    )
                  : null
                directReply(this.store, message, plan)
                const firstNote =
                  !protect && changesOp && !changesOp.replay
                    ? this.store.one('SELECT coalesce(max(id),0) n FROM notes').n
                    : null
                const source = message?.seq ?? view.turns.at(-1)?.seq ?? null
                if (!protect && (message || update.action === 'listen'))
                  this.store.reflect(room, who, update, through, source, keepPrivate)
                const changes = message || update.action === 'listen' ? update.changes : []
                const events = applyChanges(this.store, {
                  roomId: id,
                  view,
                  source,
                  changes,
                  protect,
                  keepPrivate,
                  moderated,
                })
                if (!project && room.autonomy !== 'off') deferIdle(this.store, room, who, changes, this.now())
                writeEvidence(this.store, { ...info, seq: source }, calls.slice(written), update, message)
                if (message)
                  plan.book.end(action, { ok: true, sent: true, seq: message.seq, text: message.body })
                plan.book.lightNotes(firstNote)
                if (changesOp) plan.book.end(changesOp, { ok: true, applied: true })
                return { message, events }
              }),
            )
            written = calls.length
            if (message) {
              submitted = true
              posted++
              firstPosted ??= message
              coord?.posted(texts[0], pictures[0])
            }
            wrapIdle(
              message
                ? '主动发言'
                : update.changes?.length || update.remember || update.self
                  ? '静默整理'
                  : '保持安静',
            )
            if (events.some(m => m.event === 'mute')) {
              const room = this.store.room(id)
              for (const member of r.members) if (muted(room, member)) this.cancelMember(id, member)
            }
            this.emit(id)
            if (message) {
              this.hub.push(message)
              publish(message)
            }
            for (const event of events) if (event.event === 'notice') publish(event)
            // A burst is one decision. Each bubble is committed and delivered separately,
            // so an interruption or a mute can still cancel the rest.
            for (const [i, text] of texts.slice(1).entries()) {
              const ms = this.bubbleDelay ?? Math.min(1200, 400 + text.length * 22)
              if (ms > 0) await wait(ms, null, { signal: cancel })
              cancel.throwIfAborted()
              if (!valid()) break
              let compared = coord && (await coord.compare(text, null, seen()))
              if (coord?.changed(compared))
                compared = await coord.compare(text, null, seen(), cancel, compared.started)
              const hold = checkDraft(text, pictures[i + 1], compared, canReview)
              if (hold) return { review: feedback(hold, texts.slice(i + 1), pictures.slice(i + 1)) }
              authorizePicture(pictures[i + 1])
              const nextOp = plan.book.begin(...postKey(text, pictures[i + 1]))
              if (nextOp?.replay) continue
              const extra = storePicture(this.store, pictures[i + 1], (pic, alt) =>
                this.store.tx(() => {
                  const part = this.store.addMessage(
                    this.store.room(id),
                    who,
                    text,
                    pic,
                    null,
                    Date.now(),
                    false,
                    !!pic,
                    !protect && rights.allowed('write_memory'),
                    alt,
                  )
                  directReply(this.store, part, plan)
                  if (project)
                    record(
                      this.store,
                      { ...info, seq: part.seq },
                      { kind: 'answer', body: [part.body, alt].filter(Boolean).join('\n') },
                    )
                  plan.book.end(nextOp, { ok: true, sent: true, seq: part.seq, text })
                  return part
                }),
              )
              this.emit(id)
              posted++
              coord?.posted(text, pictures[i + 1])
              this.hub.push(extra)
              publish(extra)
            }
            return {
              message: firstPosted || announced || events.find(m => m.event === 'notice'),
              seen: view.turns.filter(t => !t.missingPic).map(t => t.seq),
            }
          },
        })
      } catch (e) {
        interrupted = cancel.aborted ? '已停止' : '未完成'
        reason =
          cancel.reason?.name === 'TimeoutError'
            ? '达到时间上限'
            : e instanceof Notice
              ? e.message
              : interrupted
        wrapIdle(cancel.aborted ? '已停止' : '未完成')
        if (individualSignal.aborted || !current() || e instanceof IdlePaused) return {}
        report(cancel.aborted ? cancel.reason : e, who, anchor, failed?.news || news, light)
        return { failed: true }
      } finally {
        if (plan)
          plan.finish({
            reason,
            failed: !!interrupted || cancel.aborted,
            stopped: cancel.aborted && cancel.reason?.name === 'AbortError',
            completed: submitted && !!project,
          })
        outbox?.finish(interrupted || (cancel.aborted ? '已停止' : ''))
        if (coord) coord.finish(interrupted || (cancel.aborted ? '已停止' : ''))
        else meta.wait?.cancel()
      }
    }
    try {
      const cap = r.turns || r.members.length
      if (reviewing) {
        this.state(id, { active: true, idle: true, progress: '整理记忆' })
        await dispatch(requested, [])
        return
      }
      const skip = () => [
        ...errors.map(e => e.who),
        ...r.members.filter(who => individual.get(who).signal.aborted),
      ]
      if (project) {
        this.projects.set(id, project)
        const phases = Object.keys(stages)
        for (const phase of phases.slice(phases.indexOf(project.phase))) {
          if (!current()) return
          setProject(this.store, project, phase, 'running')
          const remaining = remainingMembers(this.store, project, phase)
          const total = phase === 'summary' ? 1 : project.plan.length
          for (let i = 0; i < remaining.length; i += cap) {
            this.state(id, {
              active: true,
              project: project.id,
              progress: stages[phase] + ' · ' + (total - remaining.length + i) + ' / ' + total,
            })
            await Promise.all(
              remaining.slice(i, i + cap).map(who => dispatch(who, [], undefined, { cause: '工作台协作' })),
            )
            if (!current()) return
          }
          const missed = remainingMembers(this.store, project, phase)
          if (missed.length) {
            if (!errors.length)
              report(new Notice('部分成员本阶段没有提交内容。可以从工作台继续。'), missed[0], project.seq)
            return
          }
        }
        setProject(this.store, project, 'summary', 'done')
        return
      }
      const dynamic = this.coordination && !direct && this.reactionDelay == null && !retry
      const timing = {
        reaction: dynamic
          ? (who, post, info) => {
              if (info.first && (idle || requested)) return { ms: 0, cause: idle ? '空闲行动' : '主动邀请' }
              const room = this.store.room(id)
              return reactionFor(this.store, room, who, post, {
                directed: addressed(this.store, room, post).includes(who),
                random: this.random,
                now: this.now(),
                busy: info.busy || [...this.hub.active.values()].some(x => x.actor === who),
              })
            }
          : undefined,
        waiting: this.coordination && !direct ? who => waitEntry(this.store, id, who) : undefined,
      }
      if (!free) {
        const starters = incoming
          ? []
          : targets.length
            ? targets.filter(who => !muted(r, who))
            : this.participants(r, initial, cap, skip())
        if (publicMention && starters.length < cap)
          starters.push(...this.participants(r, initial, cap - starters.length, [...skip(), ...targets]))
        if (!starters.length && !incoming) {
          if (invite) throw new Notice('暂时没有可以主动发言的成员，请检查禁言或活跃度设置。')
          return
        }
        const limit =
          !direct && r.mode === 'natural' && !retry && (invite || !closing(initial)) && r.members.length > 1
            ? idle
              ? Math.min(1, r.followups)
              : r.followups
            : 0
        this.state(id, idle ? { active: true, idle: true } : { active: true })
        limited = await exchange({
          starters,
          incoming,
          dispatch,
          limit,
          initial,
          members: r.members,
          limitFor: who => (limit ? Math.min(idle ? 1 : 10, r.followupOverrides?.[who] ?? limit) : 0),
          onLimited: ids => {
            limitedActors = ids
          },
          disabled: who => individual.get(who)?.signal.aborted,
          signal,
          concurrency: Math.max(cap, targets.length),
          delay: this.reactionDelay ?? 2200,
          ...timing,
          listen:
            !direct && !idle && !retry && !closing(initial) && r.mode === 'natural'
              ? push => {
                  push.observe = message => {
                    if (noMemory(message.body)) respectPrivacy = true
                  }
                  this.inboxes.set(id, push)
                }
              : undefined,
          listeners: (post, blocked) => {
            // An AI can explicitly address a member who only responds to mentions.
            // Other active peers can still see that exchange in natural mode.
            const room = this.store.room(id)
            const exclude = [...skip(), ...blocked, post.sender]
            const named = addressed(this.store, room, post).filter(
              who => !muted(room, who) && !exclude.includes(who) && !policy(this.store, who).paused,
            )
            const others = this.participants(room, post, Math.max(0, cap - named.length), [
              ...exclude,
              ...named,
            ])
            const next = [...named, ...others]
            return idle ? next.filter(who => allowedIdle(room, this.store.person(who))) : next
          },
        })
        return
      }
      // The explicit 6/12-request action keeps its original ceiling and never
      // stacks another automatic exchange on top of the user's chosen limit.
      while (current() && freeUsed < free && attempts < free) {
        const last = this.store.last(id)
        const opening = !last && r.members.length === 2
        const batch = this.participants(r, last, opening ? 1 : Math.min(cap, free - freeUsed), skip())
        if (!batch.length) break
        this.state(id, { active: true, progress: attempts + batch.length + ' / ' + free })
        const results = []
        await exchange({
          ...timing,
          initial: last,
          starters: batch,
          members: batch,
          limit: 0,
          signal,
          concurrency: batch.length,
          listeners: () => batch,
          disabled: who => individual.get(who).signal.aborted,
          dispatch: async (who, news, publish, meta) => {
            if (freeUsed >= free) {
              meta.wait?.cancel('限次交谈已结束')
              return {}
            }
            const result = await dispatch(who, news, publish, { ...meta, cause: '限次交谈 · ' + meta.cause })
            results.push(result)
            return result
          },
        })
        attempts += batch.length
        if (!current() || !results.some(r => r.message)) break
        if (
          r.members.filter(id => !errors.some(e => e.who === id) && this.store.person(id).talk > 0).length < 2
        )
          break
      }
    } catch (e) {
      report(e, requested, initial?.seq)
    } finally {
      if (current()) {
        if (project?.status === 'running') setProject(this.store, project, project.phase, 'paused')
        this.projects.delete(id)
        this.running.delete(id)
        this.inboxes.delete(id)
        this.members.delete(id)
        this.state(
          id,
          errors.length || (limited && !idle)
            ? {
                errors,
                limited: !idle && limited,
                limitedActors: idle ? [] : limitedActors,
                ...(project ? { project: project.id } : {}),
                ...(idle ? { idle: true } : {}),
              }
            : null,
        )
      }
    }
  }
}
