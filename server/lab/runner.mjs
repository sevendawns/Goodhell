// The scheduler admits one native turn at a time per identity. It never
// calls an extra planner, fabricates responses or chooses a scientific winner.
import { check, Notice } from '../store.mjs'
import { activeLimit, policy } from '../harness/policy.mjs'
import { DirectClients } from './direct.mjs'
import { TalkTurn } from '../coordination.mjs'
import { atomic, event, requireTopic, roleName, trackMessage } from './core.mjs'
import { meeting, reveal } from './board.mjs'
import { choices, pendingLetters } from './tools.mjs'
import { saveReport } from './report.mjs'
import { Briefs, queueBrief } from './briefs.mjs'
import { LiteratureWatch } from './watch.mjs'
import { writeGrant, revise, prepareEdit } from './settings.mjs'
import { queueReflections } from './reflections.mjs'
import {
  boundary,
  forgetRecovery,
  manualRecovery,
  memberAction,
  memberHold,
  settingsHold,
  isMemberHold,
  topicHold,
  pendingEffects,
  queueContinuation,
  quotaDelays,
  failureDelays,
  recovery,
  recoverTask,
  rememberRecovery,
  segmentNames,
} from './recovery.mjs'
import {
  allowance,
  budget,
  cashOnly,
  shareOf,
  cashRoom,
  checkQuota,
  currentRun,
  inspectMember,
  modelLeft,
  workingGrant,
  workCap,
  workCalls,
  pool,
  remaining,
  reserve,
  settle,
  subscription,
  totals,
  validateLimits,
} from './limits.mjs'
const live = t => t && ['running', 'waiting'].includes(t.state)
const ongoing = t => live(t) || ['interrupted', 'paused'].includes(t.state)
const activeStates = "('running','waiting')"
const latest = (s, t) => s.one('SELECT coalesce(max(id),0) n FROM lab_events WHERE topic=?', t.id).n
const lastGain = (s, t, actor, after) =>
  s.one('SELECT 1 FROM lab_events WHERE topic=? AND actor=? AND id>? AND gain=1 LIMIT 1', t.id, actor, after)
const reasonFor = e =>
  e instanceof Notice
    ? e.message
    : e?.name === 'TimeoutError'
      ? '本轮达到时间上限。'
      : '行动中断，请查看行动中心。'
const nowMs = Date.now
export class Research {
  active = new Map()
  closed = false
  constructor(
    s,
    chat,
    {
      now = nowMs,
      enabled = false,
      notify = () => {},
      random = Math.random,
      beforeCharge = null,
      lookup,
    } = {},
  ) {
    this.s = s
    this.chat = chat
    this.now = now
    this.notify = notify
    this.random = random
    this.enabled = enabled
    this.beforeCharge = beforeCharge
    this.clients = new DirectClients(this)
    this.briefs = new Briefs(this)
    this.papers = new LiteratureWatch(s, { now, notify, lookup })
  }
  ready() {
    const { s } = this
    // Called only by the process that owns the listening port.
    this.clients.ready()
    this.briefs.ready()
    for (const t of s.all('SELECT * FROM lab_topics WHERE state IN ' + activeStates)) {
      this.halt(t.id, 'interrupted', '上次服务退出。已保留回执和剩余预算，请核对后继续。', { crash: true })
    }
    s.run("UPDATE lab_turns SET outcome='上次服务已退出',ended=? WHERE ended IS NULL", this.now())
    this.papers.ready()
    if (this.enabled) this.timer = setInterval(() => this.tick(), 1400).unref()
  }
  poke() {
    if (!this.closed && this.enabled && !this.soon)
      this.soon = setTimeout(() => {
        this.soon = null
        this.tick()
      }, 300).unref()
  }
  preview(input) {
    const { s } = this
    const t = requireTopic(s, input.topic)
    check(
      !this.closed && ['draft', 'finished', 'exhausted'].includes(t.state) && !this.forTopic(t).length,
      '当前课题还有一轮授权。请先继续或结束，再开新一轮。',
    )
    const room = s.room(t.room)
    const a = validateLimits(s, room, input)
    check(
      t.stage !== 'blind' || a.members.length === room.members.length,
      '独立开题需授权所有参与成员，或先公开已有开题。',
    )
    return a
  }
  previewEdit(input) {
    const { b, prev, next, remaining, summary } = prepareEdit(this, input)
    return { batch: b.id, revision: b.revision, previous: prev, next, remaining, summary }
  }
  revise(input) {
    return revise(this, input)
  }
  start(input) {
    check(!this.clients.list(input.topic).length, '请先结束外部客户端连接再启动新批次。')
    const { s } = this
    const n = atomic(s, () => {
      const a = this.preview(input)
      const t = requireTopic(s, a.topic)
      const at = this.now(),
        ms = a.minutes * 60000
      const batch = s.run(
        `INSERT INTO lab_runs(topic,created,minutes,deadline,remaining,calls,nano,parallel,explore,cadence,nextMeeting,
        patience,web,experiments,stepLimit,seconds,requests,nextAt,heartbeat)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        t.id,
        at,
        a.minutes,
        at + ms,
        ms,
        a.calls,
        a.fen * 1e7,
        a.parallel,
        a.explore,
        a.cadence,
        a.cadence ? at + a.cadence * 60000 : 0,
        a.patience,
        +a.web,
        +a.experiments,
        a.stepLimit,
        a.seconds,
        0, // retired column on 0.10.x databases
        at,
        at,
      ).lastInsertRowid
      writeGrant(s, batch, a, at)
      s.run("UPDATE lab_topics SET current=?,state='running',reason='' WHERE id=?", batch, t.id)
      s.run('UPDATE rooms SET web=?,lab=? WHERE id=?', +a.web, +a.experiments, t.room)
      event(
        s,
        t,
        'me',
        'start',
        '授权 ' +
          a.minutes +
          ' 分钟' +
          (a.members.some(x => !cashOnly(x.provider)) ? ' · 订阅和本地最多 ' + a.calls + ' 次' : '') +
          (a.fen ? ' · DeepSeek 最高 ¥' + (a.fen / 100).toFixed(2) : '') +
          (a.usdCents ? ' · Claude API 最高 $' + (a.usdCents / 100).toFixed(2) : ''),
        {
          attention: 2,
          now: at,
        },
      )
      return batch
    })
    this.notify()
    this.poke()
    return { batch: n }
  }
  forTopic(t) {
    return [...this.active.values()].filter(x => x.topic === t.id)
  }
  capacity(b, running) {
    const { active, queue } = this.chat.hub
    const limit = activeLimit(this.s)
    return {
      busy: new Set([...active.values(), ...queue].map(x => x.actor)),
      used: active.size,
      queued: queue.size,
      limit,
      slots: Math.max(0, Math.min(b.parallel - running.length, limit - active.size - queue.size)),
    }
  }
  // A native subscription turn can be preparing before its first receipt.
  // Count that reservation once for both the scheduler and the queue display.
  pendingTurns(b, running, members, all, main, free) {
    const seats = [main.calls, free.calls]
    let left = b.calls - all.counted
    const byModel = new Map()
    const key = x => JSON.stringify([x.provider, x.model])
    const take = (item, explore) => {
      if (cashOnly(item.provider)) return
      left--
      seats[+explore]--
      byModel.set(key(item), (byModel.get(key(item)) || 0) + 1)
    }
    for (const x of running) {
      const item = members.find(m => m.actor === x.actor)
      if (item && !cashOnly(item.provider) && !this.s.one('SELECT 1 FROM lab_charges WHERE turn=?', x.turn))
        take(item, x.explore)
    }
    return {
      take,
      reason(item, explore, cap) {
        if (cashOnly(item.provider)) return ''
        if (left <= 0) return '本轮剩余回合已预留'
        if ((byModel.get(key(item)) || 0) >= cap.calls) return '同型号剩余回合已预留'
        if (seats[+explore] <= 0) return explore ? '等待自由探索回合' : '等待主线回合'
        return ''
      },
    }
  }
  // Only the owner dashboard receives these transient explanations. Never
  // persist a capacity snapshot as a hold or disclose another room's details.
  explainQueue(t, b) {
    if (!live(t) || !b || b.ended) return
    b = workingGrant(this.s, b)
    const now = this.now()
    const running = this.forTopic(t)
    const { busy, used, queued, limit } = this.capacity(b, running)
    let pending
    const reason = x => {
      const lease = this.active.get(x.actor)
      if (lease?.topic === t.id) return lease.controller.signal.aborted ? '等待上一段行动退出' : ''
      if (b.deadline <= now) return '本轮已到时，正在收尾'
      if (b.stale >= b.patience && !running.length) {
        x.needsWake = true
        return '暂无新进展，等待课题继续'
      }
      if (lease) return '该成员正在其他课题中行动'
      if (this.clients.byActor.has(x.actor)) return '该成员正在使用外部客户端'
      if (busy.has(x.actor)) return '等待该成员的其他行动结束'
      if (used >= limit) return '全局并发已满（' + used + '/' + limit + '）'
      if (running.length >= b.parallel) return '课题并发已满（' + running.length + '/' + b.parallel + '）'
      if (used + queued >= limit)
        return '全局运行中（' + used + '/' + limit + '），另有 ' + queued + ' 项在先排队'
      if (
        t.stage === 'blind' &&
        this.s.one('SELECT 1 FROM lab_openings WHERE topic=? AND actor=?', t.id, x.actor)
      )
        return '已提交独立开题，等待公开'
      const explore =
        this.s.one('SELECT intent FROM lab_limits WHERE batch=? AND actor=?', b.id, x.actor)?.intent ===
        '自由探索'
      const main = allowance(b, b.totals, false)
      const free = allowance(b, b.totals, true)
      if (cashOnly(x.provider)) {
        if (!shareOf(explore ? free : main, x.provider)) return explore ? '等待自由探索经费' : '等待主线经费'
      } else {
        pending ??= this.pendingTurns(b, running, b.members, b.totals, main, free)
        if (workCalls(b, x) <= x.totals.counted && b.seat?.actor === x.actor) return '已预留撰稿回合'
        const wait = pending.reason(x, explore, workCap(this.s, b, x))
        if (wait) return wait
      }
      return '等待下一轮调度'
    }
    for (const x of b.members) {
      if (!x.retry?.due || x.retry.due > now || x.reason || x.pausedEverywhere) continue
      const why = reason(x)
      if (why) x.queueReason = why
    }
  }
  halt(topic, state, reason, { crash = false } = {}) {
    const { s } = this
    const at = this.now()
    const t = requireTopic(s, topic)
    const b = currentRun(s, t)
    const interrupted = ['paused', 'interrupted'].includes(state)
    if (interrupted) check(live(t), '当前未在研究。')
    if (state === 'archived') check(!live(t), '请先暂停研究。')
    const left = b
      ? Math.max(0, live(t) ? Math.min(b.remaining, b.deadline - (crash ? b.heartbeat : at)) : b.remaining)
      : 0
    if (interrupted && !left) state = 'exhausted'
    // Persist revocation before aborting processes. They can never book
    // another model charge or tool effect under this batch once stopped.
    atomic(s, () => {
      if (b && !b.ended) {
        const paused = ['paused', 'interrupted'].includes(state)
        s.run(
          'UPDATE lab_runs SET remaining=?,ended=CASE WHEN ? THEN ended ELSE coalesce(ended,?) END WHERE id=?',
          left,
          +paused,
          at,
          b.id,
        )
        s.run(
          `UPDATE lab_limits SET intent='继续',wake=?,nextAt=0 WHERE batch=? AND actor IN
          (SELECT actor FROM lab_turns WHERE batch=? AND ended IS NULL)`,
          at,
          b.id,
          b.id,
        )
        if (paused) {
          for (const interrupted of s.all(
            'SELECT actor,id FROM lab_turns WHERE batch=? AND ended IS NULL',
            b.id,
          )) {
            const prev = recovery(s, b.id, interrupted.actor)
            const acted = s.one(
              'SELECT 1 FROM lab_turns t JOIN agent_runs r ON t.run=r.id WHERE t.id=? AND r.requests>0',
              interrupted.id,
            )
            if (acted || !prev)
              rememberRecovery(s, b.id, interrupted.actor, 'interrupt', 0, interrupted.id, at, reason)
          }
        }
        s.run('UPDATE lab_turns SET ended=?,outcome=? WHERE batch=? AND ended IS NULL', at, reason, b.id)
      }
      s.run('UPDATE lab_topics SET state=?,reason=? WHERE id=?', state, reason, t.id)
      s.run('UPDATE rooms SET web=0,lab=0 WHERE id=?', t.room)
      event(s, t, 'system', state, reason, { attention: 0, now: at })
      if (b && !b.ended && ['finished', 'exhausted', 'archived'].includes(state))
        queueReflections(s, t, b, at)
    })
    this.clients.stop(t.id)
    for (const x of this.forTopic(t)) x.controller.abort()
    if (b) {
      this.papers.stop(b.id)
      let snapshot
      try {
        snapshot = saveReport(
          s,
          t.id,
          state === 'finished' ? '结题报告' : state === 'exhausted' ? '本轮报告' : '阶段快照',
        )
      } catch {
        event(s, t, 'system', 'warning', '报告快照失败，原始资料已保留，可重新导出。', { attention: 0 })
      }
      if (snapshot && !b.ended && ['finished', 'exhausted', 'archived'].includes(state)) {
        try {
          queueBrief(s, b, snapshot.id, at)
          this.poke()
        } catch {
          event(s, t, 'system', 'warning', '未能安排通俗报告，原始报告已保留。可在报告页补写。', {
            attention: 0,
          })
        }
      }
    }
    this.notify(t.room)
    return { state, remaining: left }
  }
  control(topic, action, expected) {
    if (action === 'resume') check(!this.clients.list(topic).length, '请先结束外部客户端连接再恢复托管。')
    const { s } = this
    const t = requireTopic(s, topic)
    if (action === 'pause') return this.halt(topic, 'paused', topicHold)
    if (action === 'finish') {
      check(t.state !== 'archived', '该课题已归档。')
      return this.halt(topic, 'finished', '负责人结束本轮课题。')
    }
    if (action === 'archive') return this.halt(topic, 'archived', '课题已归档。')
    if (action === 'reopen') {
      check(['archived', 'finished', 'exhausted'].includes(t.state), '当前课题无需重新打开。')
      s.run("UPDATE lab_topics SET state='draft',reason='等待新的研究授权' WHERE id=?", topic)
      event(s, t, 'me', 'reopen', '重新开启课题。原批次额度不会自动续用。', { attention: 0 })
    } else if (action === 'reveal') {
      check(t.stage === 'blind' && t.state !== 'archived', '当前没有密封开题。')
      check(!this.forTopic(t).length, '请先暂停，等待本轮独立开题退出。')
      reveal(s, t.id)
    } else {
      check(
        action === 'resume' && ['paused', 'interrupted', 'waiting'].includes(t.state),
        '当前课题不能继续。',
      )
      check(!this.forTopic(t).length, '正在等待原生客户端结束。')
      const b = currentRun(s, t)
      if (expected)
        check(
          expected.batch === b.id && expected.revision === budget(s, t).revision,
          '本轮状态或设置已变化，请重新核对后继续。',
        )
      const now = this.now()
      const ms = t.state === 'waiting' ? Math.min(b.remaining, b.deadline - now) : b.remaining
      check(!b.ended && ms > 0 && s.pref('agent:paused') !== '1', '本轮已结束或处于全局暂停。')
      const r = s.room(t.room)
      const eligible = [],
        unavailable = []
      for (const item of s.all('SELECT * FROM lab_limits WHERE batch=?', b.id)) {
        if (
          !r.members.includes(item.actor) ||
          item.reason.startsWith('成员已移出') ||
          policy(s, item.actor).paused ||
          isMemberHold(item.reason)
        )
          continue
        if (!this.funded(b, item)) continue
        try {
          inspectMember(s, r, item)
          check(!pendingEffects(s, b.id, item.actor), '有结果不明的工具操作。请在上下文中核查回执后重试。')
          eligible.push(item)
        } catch (e) {
          if (!(e instanceof Notice)) throw e
          unavailable.push({ item, reason: e.message })
        }
      }
      if (unavailable.length && !eligible.some(x => !x.reason || boundary(x.reason)))
        throw new Notice(unavailable[0].reason)
      check(eligible.length, '没有可运行的成员。请检查成员暂停状态和本轮的剩余额度。')
      atomic(s, () => {
        for (const { item, reason } of unavailable) this.block(t, item.actor, reason)
        for (const item of eligible) {
          if (item.reason) manualRecovery(s, t, item, now)
          else if (!recovery(s, b.id, item.actor))
            s.run('UPDATE lab_limits SET nextAt=0 WHERE batch=? AND actor=?', b.id, item.actor)
        }
        const shift = Math.max(0, now + b.remaining - b.deadline)
        if (t.state !== 'waiting') s.run('UPDATE lab_watch SET next=next+? WHERE batch=?', shift, b.id)
        s.run(
          'UPDATE lab_runs SET heartbeat=?,deadline=?,remaining=?,stale=0,nextAt=?,nextMeeting=CASE WHEN cadence>0 THEN nextMeeting+? ELSE 0 END WHERE id=?',
          now,
          now + ms,
          ms,
          now,
          t.state === 'waiting' ? 0 : shift,
          b.id,
        )
        s.run("UPDATE lab_topics SET state='running',reason='' WHERE id=?", topic)
        s.run('UPDATE rooms SET web=?,lab=? WHERE id=?', b.web, b.experiments, t.room)
        event(s, t, 'me', 'resume', '继续本轮研究。请先核对已有回执，避免重复提交。', { attention: 2, now })
      })
    }
    this.notify(t.room)
    this.poke()
    return requireTopic(s, t.id)
  }
  funded(batch, item) {
    const { s } = this
    const mine = totals(s, batch.id, item.actor)
    const all = totals(s, batch.id)
    const cap = modelLeft(s, batch.id, item)
    return cashOnly(item.provider)
      ? mine.charges < item.nano &&
          (item.provider === 'anthropic' ? all.usdCharges : all.charges) < shareOf(batch, item.provider) &&
          cap.nano > 0
      : mine.counted < item.calls && all.counted < batch.calls && cap.calls > 0
  }
  // Store the turn and its matching pause event together so a subsequent
  // explicit resume can identify the exact checkpoint to reauthorize.
  holdMember(t, actor, lease, at, reason) {
    const { s } = this
    s.run('UPDATE lab_limits SET reason=? WHERE batch=? AND actor=?', reason, t.current, actor)
    if (lease?.batch === t.current)
      s.run('UPDATE lab_turns SET ended=?,outcome=? WHERE id=? AND ended IS NULL', at, reason, lease.turn)
    event(s, t, actor, 'member_pause', reason, { attention: 0, now: at })
  }
  // Only a live lease still holds the old settings. Queued turns will check
  // the current policy and model grant at admission. Leave other holds intact.
  settingsChanged(actor) {
    this.briefs.stop({ actor, reason: '成员设置已更改，撰稿已停止。' })
    this.clients.stop(undefined, actor)
    const { s } = this
    const lease = this.active.get(actor)
    if (!lease || lease.controller.signal.aborted) return false
    const t = requireTopic(s, lease.topic)
    if (
      !live(t) ||
      t.current !== lease.batch ||
      !s.one(
        `SELECT 1 FROM lab_turns x JOIN lab_limits l ON x.batch=l.batch AND x.actor=l.actor
       WHERE x.id=? AND x.ended IS NULL AND l.reason=''`,
        lease.turn,
      )
    )
      return false
    atomic(s, () => this.holdMember(t, actor, lease, this.now(), settingsHold))
    lease.controller.abort()
    this.notify(t.room)
    this.poke()
    return true
  }
  // Owner only. A paused grant can be prepared but never starts here.
  member(input) {
    const { s } = this
    const { topic, batch, actor, action } = memberAction.parse(input)
    const t = requireTopic(s, topic)
    const b = currentRun(s, t),
      at = this.now()
    check(
      ongoing(t) && b?.id === batch && !b.ended && (live(t) ? b.deadline > at : b.remaining > 0),
      '本轮已结束或已换批次，请刷新。',
    )
    const item = s.one('SELECT * FROM lab_limits WHERE batch=? AND actor=?', batch, actor)
    const room = s.room(t.room)
    check(
      item && room.members.includes(actor) && !item.reason.startsWith('成员已移出'),
      '本成员没有这轮授权。',
    )
    const lease = this.active.get(actor)
    const mine = lease?.batch === batch
    atomic(s, () => {
      if (action === 'pause') {
        check(!isMemberHold(item.reason), '已暂停本成员。')
        this.holdMember(t, actor, lease, at, memberHold)
      } else {
        check(!mine, '此成员仍在行动或退出中。')
        check(
          item.reason ||
            recovery(s, batch, actor) ||
            item.intent ||
            item.seen ||
            !live(t) ||
            t.state === 'waiting',
          '本成员已就绪。',
        )
        check(s.pref('agent:paused') !== '1', '成员已被全局暂停。')
        inspectMember(s, room, item)
        check(!pendingEffects(s, batch, actor), '有工具结果尚未确认，请先在上下文中核查回执。')
        check(this.funded(b, item), '个人、型号或本轮额度已用完。')
        manualRecovery(s, t, item, at)
        event(
          s,
          t,
          actor,
          'member_retry',
          live(t) ? '负责人要求重新核验并接续。' : '已安排在课题继续时接续。',
          { attention: 0, now: at },
        )
        if (live(t)) {
          s.run("UPDATE lab_topics SET state='running',reason='' WHERE id=?", t.id)
          s.run('UPDATE lab_runs SET stale=0,nextAt=? WHERE id=?', at, batch)
        }
      }
    })
    if (action === 'pause' && mine) lease.controller.abort()
    if (action === 'pause') this.clients.stop(topic, actor)
    this.notify(t.room)
    this.poke()
    return { actor, batch, action, paused: !live(t) }
  }
  // An identity pause is independent of the owner's per-topic hold, the
  // agent's own choice to rest, and a suspended batch. Lifting one does not
  // release the others. Persist policy before cancelling the affected lease.
  memberPolicy(actor, paused) {
    if (paused) this.briefs.stop({ actor, reason: '撰稿成员已暂停。' })
    const { s } = this
    const now = this.now()
    const active = this.active.get(actor)
    for (const t of s.all(
      `SELECT t.*,l.reason AS heldReason FROM lab_topics t
      JOIN lab_limits l ON l.batch=t.current WHERE l.actor=? AND t.state IN ('running','waiting','paused','interrupted')`,
      actor,
    )) {
      if (t.heldReason.startsWith('成员已移出')) continue
      atomic(s, () => {
        if (paused && active?.batch === t.current) {
          const reason = '行动中心已暂停此成员。'
          const result = s.run(
            'UPDATE lab_turns SET ended=?,outcome=? WHERE id=? AND ended IS NULL',
            now,
            reason,
            active.turn,
          )
          if (result.changes && !t.heldReason) {
            rememberRecovery(s, t.current, actor, 'interrupt', 0, active.turn, 0, reason)
            s.run(
              "UPDATE lab_limits SET nextAt=0,intent='继续',wake=? WHERE batch=? AND actor=?",
              now,
              t.current,
              actor,
            )
          }
        }
        if (!paused && live(t) && !t.heldReason) {
          if (pendingEffects(s, t.current, actor))
            this.block(t, actor, '有工具或请求回执未确认，请核查后再继续。')
          else s.run('UPDATE lab_runs SET nextAt=? WHERE id=?', now, t.current)
        }
        event(
          s,
          t,
          actor,
          'member_policy',
          paused ? '行动中心已在所有会话暂停此成员。' : '已解除跨会话暂停，保留课题单独的暂停和权限。',
          { attention: 0, now },
        )
      })
      this.notify(t.room)
    }
    if (paused) active?.controller.abort()
    this.poke()
  }
  pauseFor({ actor, room, reason = '用户停止了研究行动。' } = {}) {
    this.briefs.stop({ actor, room, reason })
    for (const t of this.s.all('SELECT * FROM lab_topics WHERE state IN ' + activeStates)) {
      if (room && t.room !== room) continue
      if (actor && !this.s.one('SELECT 1 FROM lab_limits WHERE batch=? AND actor=?', t.current, actor))
        continue
      this.halt(t.id, 'paused', reason)
    }
  }
  wake(topic) {
    const s = this.s,
      t = requireTopic(s, topic)
    if (!live(t)) return
    s.run("UPDATE lab_topics SET state='running',reason='' WHERE id=?", topic)
    s.run('UPDATE lab_runs SET stale=0,nextAt=? WHERE id=?', this.now(), t.current)
    this.poke()
  }
  tick() {
    if (this.closed || this.s.closed) return
    const { s } = this
    if (s.pref('agent:paused') === '1') {
      this.pauseFor({ reason: '用户暂停全部成员。' })
      return
    }
    const list = s.all(
      'SELECT t.* FROM lab_topics t JOIN lab_runs b ON b.id=t.current WHERE state IN ' +
        activeStates +
        ' ORDER BY b.nextAt,t.id',
    )
    for (const t of list) {
      try {
        this.schedule(t)
      } catch (e) {
        this.halt(t.id, 'paused', reasonFor(e))
        if (!(e instanceof Notice)) console.warn('Research scheduling', e.name, e.code || '')
      }
    }
    this.briefs.tick()
  }
  close() {
    this.closed = true
    for (const x of this.briefs.active.values()) x.controller.abort()
    this.clients.stop()
    clearInterval(this.timer)
    clearTimeout(this.soon)
    for (const t of this.s.all('SELECT * FROM lab_topics WHERE state IN ' + activeStates))
      this.halt(t.id, 'interrupted', '程序退出。请确认剩余任务和回执后恢复研究。')
    for (const x of this.active.values()) x.controller.abort()
  }

  schedule(t) {
    const { s } = this
    const b = workingGrant(s, currentRun(s, t))
    const now = this.now()
    if (b.deadline <= now) return this.halt(t.id, 'exhausted', '本轮时长已到。')
    const running = this.forTopic(t)
    if (b.heartbeat + 10000 <= now) {
      s.run(
        'UPDATE lab_runs SET remaining=min(remaining,?),heartbeat=? WHERE id=?',
        b.deadline - now,
        now,
        b.id,
      )
    }
    if (running.length >= b.parallel) return
    const room = s.room(t.room)
    if (!running.length && t.stage === 'blind' && reveal(s, t.id, true)) {
      t = requireTopic(s, t.id)
      s.run('UPDATE lab_runs SET stale=0,nextAt=? WHERE id=?', now, b.id)
      b.stale = 0
      b.nextAt = now
    }
    const all = totals(s, b.id)
    if (all.counted >= b.calls && all.charges >= b.nano && all.usdCharges >= (b.usdNano || 0)) {
      if (!running.length) return this.halt(t.id, 'exhausted', '本轮可用额度已耗尽。')
      return
    }
    if (b.stale >= b.patience && !running.length) {
      if (t.state !== 'waiting') {
        this.wait(t, '近期多次行动没有新增可核查资料、结论依据或完成复核，已停止自动唤醒。')
        saveReport(s, t.id, '无进展检查')
      }
      return
    }
    if (b.nextAt > now && (!b.nextMeeting || b.nextMeeting > now)) return
    if (b.cadence && now >= b.nextMeeting && t.stage === 'free') {
      const prev = s.one('SELECT * FROM lab_meetings WHERE topic=? ORDER BY id DESC LIMIT 1', t.id)
      if (
        !prev ||
        (prev.closed &&
          s.one('SELECT 1 FROM lab_events WHERE topic=? AND gain=1 AND created>?', t.id, prev.start))
      ) {
        meeting(
          s,
          t,
          'system',
          '阶段组会 · 讨论新增依据、分歧、失败尝试与下一步。值得继续的方向可建任务，也可以建议暂停。',
          now,
        )
        saveReport(s, t.id, '组会前进展')
      }
      s.run('UPDATE lab_runs SET nextMeeting=? WHERE id=?', now + b.cadence * 60000, b.id)
    }
    const members = s.all('SELECT * FROM lab_limits WHERE batch=?', b.id)
    const main = allowance(b, all, false),
      free = allowance(b, all, true),
      preferred = pool(b, all, true)
    const idle = members.filter(x => !this.active.has(x.actor))
    const queue = []
    let exhausted = 0,
      blocked = 0,
      due = now + 12000
    const { busy: otherBusy, slots } = this.capacity(b, running)
    for (const item of idle) {
      const a = item.actor
      if (isMemberHold(item.reason) || policy(s, a).paused) {
        blocked++
        continue
      }
      const mine = totals(s, b.id, a)
      const cap = workCap(s, b, item)
      const paid = cashOnly(item.provider)
      const funded = pool =>
        paid
          ? cap.nano > 0 && shareOf(pool, item.provider) > 0 && item.nano > mine.charges
          : pool.calls >= 1 && cap.calls > 0 && mine.counted < workCalls(b, item)
      if (!funded(main) && !funded(free)) {
        exhausted++
        continue
      }
      if (item.reason) {
        if (/研究经费|请求上限/.test(item.reason)) exhausted++
        else blocked++
        continue
      }
      if (item.nextAt > now) {
        due = Math.min(due, item.nextAt)
        continue
      }
      if (otherBusy.has(a)) {
        due = Math.min(due, now + 1800)
        continue
      }
      try {
        inspectMember(s, room, item)
      } catch (e) {
        this.block(t, a, reasonFor(e))
        blocked++
        continue
      }
      if (t.stage === 'blind' && s.one('SELECT 1 FROM lab_openings WHERE topic=? AND actor=?', t.id, a))
        continue
      const first = !item.seen
      const active = s.one(
        `SELECT * FROM lab_events WHERE topic=? AND id>? AND actor<>? AND attention>0
        AND (kind<>'chat' OR ref>?)
        AND (invite='' OR invite=? OR kind NOT IN ('invitation','task','review'))
        ORDER BY (invite=?) DESC,attention DESC,id DESC LIMIT 1`,
        t.id,
        item.seen,
        a,
        room.joined[a],
        a,
        a,
      )
      const direct = t.stage === 'free' && pendingLetters(s, room, a).length > 0
      const prompted =
        direct || (active && (active.invite === a || active.actor === 'me' || active.attention >= 2))
      const self = ['继续', '自由探索'].includes(item.intent)
      const volunteered = self && item.wake <= now
      if (self && !volunteered) due = Math.min(due, item.wake)
      // No ordinary event borrows the exploration budget. Offer an optional
      // free turn after productive work or for a newly proposed exploration task.
      const exploratoryTask =
        active?.kind === 'task' &&
        s.one(
          `SELECT 1 FROM lab_assignments a JOIN agent_tasks t ON a.task=t.id
        WHERE a.topic=? AND a.task=? AND a.explore=1 AND (t.status='open' OR t.assignee=?)`,
          t.id,
          active.ref,
          a,
        )
      const opportunity =
        (paid ? shareOf(preferred, item.provider) > 0 : preferred.calls > 0) &&
        funded(free) &&
        t.stage === 'free' &&
        !first &&
        !mine.free &&
        !item.intent &&
        !running.length &&
        (!active || !funded(main)) &&
        s.one('SELECT 1 FROM lab_events WHERE topic=? AND gain=1', t.id)
      const explore = !!(
        t.stage === 'free' &&
        funded(free) &&
        ((volunteered && item.intent === '自由探索') ||
          (!first && exploratoryTask) ||
          (!prompted && !self && opportunity))
      )
      if (!explore && !prompted && volunteered && item.intent === '自由探索') continue
      if (!explore && !funded(main)) continue
      if (
        !first &&
        !prompted &&
        !volunteered &&
        !(explore && opportunity) &&
        (!active || item.intent === '休息' || (item.intent === '等反馈' && active.kind === 'chat') || self)
      )
        continue
      // Independent turns may overlap. A directed review is urgent, while
      // routine chatter has lower priority than real changes to the work.
      const rank =
        (first ? 7 : 0) +
        (active?.invite === a ? 10 : 0) +
        (prompted ? 4 : 0) +
        (volunteered ? 3 : 0) +
        this.random() -
        (paid ? mine.charges / Math.max(1, item.nano) : mine.counted / Math.max(1, item.calls))
      const focus =
        t.stage === 'blind'
          ? '独立开题'
          : explore
            ? exploratoryTask
              ? '收到探索提议 · ' + active.body.slice(0, 130)
              : '自行决定是否探索相关问题'
            : first
              ? '自主选择值得推进的问题'
              : volunteered
                ? '继续自己的未完工作'
                : direct
                  ? '收到课题成员私信'
                  : active?.kind === 'chat'
                    ? '讨论有新进展'
                    : active?.invite === a
                      ? '收到邀请 · ' + active.body.slice(0, 130)
                      : '课题有新变化 · ' + (active?.body || '').slice(0, 130)
      queue.push({
        item,
        rank,
        focus,
        explore,
        cap,
        review:
          active?.kind === 'task' &&
          active.invite === a &&
          !!s.one(
            'SELECT 1 FROM agent_tasks WHERE id=? AND project=? AND reviewer=?',
            active.ref ?? -1,
            t.project,
            a,
          ),
      })
    }
    if (!running.length && exhausted + blocked === members.length) {
      return this.halt(
        t.id,
        blocked ? 'paused' : 'exhausted',
        blocked ? '没有可以继续行动的成员，请检查成员状态和回执。' : '所有可用的课题次数或经费已到上限。',
      )
    }
    if (blocked + exhausted < members.length) this.papers.poll(t, b)
    const pending = this.pendingTurns(b, running, members, all, main, free)
    let started = 0
    for (const x of queue.sort((a, b) => b.rank - a.rank)) {
      if (started >= slots) break
      if (pending.reason(x.item, x.explore, x.cap)) continue
      pending.take(x.item, x.explore)
      this.launch(t, b, x)
      started++
    }
    if (!started && !running.length && !queue.length) {
      const deferred = due < now + 12000 || idle.length !== members.length
      if (!deferred)
        this.wait(
          t,
          t.stage === 'blind'
            ? '等待其他成员提交独立判断，可手动公开已有开题。'
            : '暂无新研究事件。收到新资料、讨论、定时组会或个人计划到期时再继续。',
        )
    }
    if (started || running.length || queue.length) due = Math.min(due, now + 1700)
    s.run('UPDATE lab_runs SET nextAt=? WHERE id=?', due, b.id)
  }
  wait(t, reason) {
    if (t.state === 'waiting' && t.reason === reason) return
    this.s.run("UPDATE lab_topics SET state='waiting',reason=? WHERE id=?", reason, t.id)
    this.notify(t.room)
  }
  block(t, actor, reason) {
    this.s.run('UPDATE lab_limits SET reason=? WHERE batch=? AND actor=?', reason, t.current, actor)
    this.s.run('UPDATE lab_recovery SET due=0 WHERE batch=? AND actor=?', t.current, actor)
    event(this.s, t, actor, 'blocked', reason, { attention: 0, now: this.now() })
    this.notify(t.room)
  }
  launch(t, b, { item, focus, explore, review }) {
    const { s } = this
    const a = item.actor,
      now = this.now(),
      seen = latest(s, t)
    const turn = atomic(s, () => {
      s.run("UPDATE lab_topics SET state='running',reason='' WHERE id=?", t.id)
      s.run("UPDATE lab_limits SET intent='',wake=0 WHERE batch=? AND actor=?", b.id, a)
      return s.run(
        'INSERT INTO lab_turns(batch,actor,seen,focus,explore,started) VALUES(?,?,?,?,?,?)',
        b.id,
        a,
        seen,
        focus,
        +explore,
        now,
      ).lastInsertRowid
    })
    const lease = {
      review,
      controller: new AbortController(),
      actor: a,
      topic: t.id,
      batch: b.id,
      turn,
      explore,
      seen,
      focus,
    }
    this.active.set(a, lease)
    lease.done = this.execute(t, b, item, lease)
      .catch(e => {
        if (!this.closed && !s.closed && !lease.controller.signal.aborted && live(requireTopic(s, t.id))) {
          this.block(t, a, reasonFor(e))
          s.run(
            'UPDATE lab_turns SET ended=?,outcome=? WHERE id=? AND ended IS NULL',
            this.now(),
            reasonFor(e),
            turn,
          )
        }
      })
      .finally(() => {
        this.active.delete(a)
        if (!s.closed && !this.closed) {
          this.notify(t.room)
          this.poke()
        }
      })
  }
  async execute(t, b, item, lease) {
    const { s, chat } = this
    const { actor, turn, controller, explore, seen, focus } = lease
    const prior = recovery(s, b.id, actor)
    const r = s.room(t.room)
    const anchor = s.last(t.room)?.seq || 0
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(Math.max(1, b.deadline - this.now())),
    ])
    const guard = () => {
      signal.throwIfAborted()
      const row = s.one(
        `SELECT 1 FROM lab_topics t JOIN lab_turns x ON t.current=x.batch JOIN lab_limits l ON l.batch=x.batch AND l.actor=x.actor
        WHERE t.id=? AND t.state='running' AND x.id=? AND x.ended IS NULL AND l.reason=''`,
        t.id,
        turn,
      )
      check(
        row && this.now() < b.deadline && !policy(s, actor).paused && s.pref('agent:paused') !== '1',
        '本次研究授权已结束。',
      )
    }
    const left = remaining(s, b, actor, explore)
    const limits = {
      steps: b.stepLimit,
      seconds: Math.max(1, Math.min(b.seconds, Math.ceil((b.deadline - this.now()) / 1000))),
      // Subscriptions bill a native turn. OpenCode may keep going until the
      // actual available grant runs out. No separate per-turn request cap.
      requests: subscription(item.provider) ? 1 : left.calls,
    }
    const study = {
      review: lease.review,
      topic: t.id,
      project: t.project,
      turn,
      batch: b,
      blind: t.stage === 'blind',
      lastSeen: item.seen,
      recovery: prior,
      cashOnly: cashOnly(item.provider),
      // A routine checkpoint must not spawn another official CLI quota
      // process. Only a failed read or an explicit quota retry bypasses TTL.
      refreshQuota: prior?.kind === 'quota',
      quotaFailedAt:
        prior?.kind === 'quota' && prior.attempts > 0 ? prior.due - quotaDelays[prior.attempts - 1] : 0,
      through: seen,
      now: this.now,
      focus,
      plan: item.plan,
      explore,
      limits,
      available: () => remaining(s, b, actor, explore).calls,
      cashRoom: cashOnly(item.provider) ? () => cashRoom(s, b, actor, explore) : undefined,
      guard,
      attach: run => {
        guard()
        s.run('UPDATE lab_turns SET run=? WHERE id=?', run, turn)
      },
      quota: snapshot => {
        guard()
        checkQuota(s, b.id, actor, snapshot)
      },
      reserve: (usage, micros) => {
        guard()
        reserve(s, b, turn, actor, explore, usage, micros)
        this.beforeCharge?.(s, item, usage)
      },
      settle: usage => settle(s, usage),
    }
    const coord =
      chat.coordination && !study.blind
        ? new TalkTurn({
            store: s,
            room: r,
            actor,
            anchor,
            signal,
            encode: chat.encode,
            meta: { cause: '研究室' },
            emit: this.notify,
          })
        : null
    let outcome = '完成',
      failure
    try {
      const view = s.perspective(t.room, actor, anchor)
      const resume = recoverTask(s, t, item, prior)
      await chat.hub.dispatch({
        room: r,
        view,
        anchor,
        signal,
        coord,
        study,
        resume,
        only: choices(study.blind),
        semantic: chat.semantic,
        initial: s.last(t.room),
        engine: chat.engine,
        onStored: m => trackMessage(s, m),
        publish: m => {
          chat.hub.push(m)
          this.notify(t.room)
        },
        reviewAvailable: () => subscription(item.provider) || remaining(s, b, actor, explore).calls > 0,
      })
    } catch (e) {
      failure = e
      outcome = reasonFor(e)
    } finally {
      if (!s.closed) coord?.finish(failure ? '中断' : '')
    }
    if (this.closed || s.closed || controller.signal.aborted) return
    const at = this.now()
    if (at >= b.deadline) return this.halt(t.id, 'exhausted', '本轮时长已到。')
    const saved = s.one(`SELECT r.* FROM lab_turns x JOIN agent_runs r ON r.id=x.run WHERE x.id=?`, turn)
    if (saved?.detail) outcome = saved.detail
    // Retrieving a previously unseen part of a paper is real work. It can
    // sustain a long reading session, without declaring it scientific evidence.
    const gain = study.newReading || study.localProgress || !!lastGain(s, t, actor, seen)
    const failed = !!failure || !saved || saved.status !== 'ok'
    const rest = remaining(s, b, actor, explore)
    const quotaError =
      subscription(item.provider) &&
      !saved?.requests &&
      (study.checkingQuota || boundary(outcome) === 'quota')
    const segment = quotaError ? 'quota' : study.boundary || boundary(outcome)
    const choice = s.one('SELECT intent FROM lab_limits WHERE batch=? AND actor=?', b.id, actor)?.intent
    const voluntary = !!choice && !!segment && !quotaError
    const canContinue = rest.calls > 0 && (!cashOnly(item.provider) || rest.nano > 0)
    const noGain = prior && prior.kind !== 'quota' ? prior.attempts : 0
    const transient = segment === 'transport' || segment === 'output'
    const count = quotaError
      ? (prior?.kind === 'quota' ? prior.attempts : 0) + 1
      : gain && !transient
        ? 0
        : noGain + 1
    // A complete stream can lack cache-price data. Keep its full monetary
    // reservation, but only an unknown delivery/effect needs human review.
    const uncertain = failed && pendingEffects(s, b.id, actor)
    const recoverable =
      failed &&
      segment &&
      !voluntary &&
      !uncertain &&
      canContinue &&
      (quotaError ? count <= quotaDelays.length : count <= failureDelays.length)
    const delay = 2200 + Math.floor(this.random() * 4500)
    const retryDelay = quotaError
      ? quotaDelays[count - 1]
      : transient
        ? failureDelays[count - 1]
        : delay + 3000
    atomic(s, () => {
      s.run('UPDATE lab_turns SET ended=?,outcome=? WHERE id=?', at, outcome, turn)
      s.run(
        'UPDATE lab_limits SET seen=?,nextAt=? WHERE batch=? AND actor=?',
        !saved?.requests ? item.seen : study.acknowledged || seen,
        at + delay,
        b.id,
        actor,
      )
      s.run(
        'UPDATE lab_runs SET nextAt=min(nextAt,?),stale=CASE WHEN ? THEN 0 ELSE stale+? END WHERE id=?',
        at + 1200,
        +(
          gain ||
          (study.blind && !!s.one('SELECT 1 FROM lab_openings WHERE topic=? AND actor=?', t.id, actor))
        ),
        quotaError || recoverable ? 0 : 1,
        b.id,
      )
      if (recoverable) {
        queueContinuation(s, t, item, lease, segment, count, at, retryDelay, outcome)
      } else if (failed && !voluntary && (uncertain || canContinue)) {
        const reason = uncertain
          ? '有工具或请求回执未确认，请核查后再继续。'
          : quotaError
            ? '多次无法确认订阅用量，请检查登录和网络后重试。'
            : transient
              ? segmentNames[segment] + '，接续两次仍未恢复，请核对回执后重试。'
              : segment
                ? segmentNames[segment] + '，连续接续仍无可核查进展，请核对后重试。'
                : outcome
        this.block(t, actor, reason)
      } else forgetRecovery(s, b.id, actor)
    })
  }
}
