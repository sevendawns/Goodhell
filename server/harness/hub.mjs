import { setTimeout as delay } from 'node:timers/promises'
import { check, Notice } from '../store.mjs'
import { acceptsImages } from '../vision.mjs'
import { prepareVision } from '../providers.mjs'
import { idleUsage, reserveIdle, finishIdle, IdlePaused } from '../autonomy.mjs'
import { meter } from '../usage.mjs'
import { flashModel, settleFlash } from './billing.mjs'
import { recordLetters, prepareLetters } from '../context/letters.mjs'
import { ContextAdapter } from '../context/adapter.mjs'
import { estimate, limitFor } from '../context/budget.mjs'
import { Session } from './session.mjs'
import {
  adapters,
  activeLimit,
  paid,
  policy,
  today,
  ActionLimit,
  requireReservation,
  collaborationLimits,
} from './policy.mjs'
import { eventContext } from './context.mjs'
import { drive } from './adapter.mjs'
import { resolveEffort, recordEffort } from './reasoning.mjs'
import { ackLetters } from '../lab/tools.mjs'
import { inventory, changes } from '../lab/files.mjs'
import { watchDesk } from './box.mjs'
import { muted } from '../social.mjs'
import { mailEpoch } from './social.mjs'

import { hasRoomForReview } from '../coordination.mjs'
export class Hub {
  active = new Map()
  queue = new Set()
  constructor(store, models, emit, driver = drive) {
    this.store = store
    this.models = models
    this.emit = emit
    this.driver = driver
  }
  stop({ id, actor, run } = {}) {
    for (const x of [...this.active.values(), ...this.queue]) {
      if ((!id || x.id === id) && (!actor || x.actor === actor) && (!run || x.run === run)) x.abort.abort()
    }
  }
  has(id) {
    return [...this.active.values()].some(x => x.id === id && !x.mail)
  }
  push(message) {
    if (!message) return
    for (const x of this.active.values()) {
      if (x.id !== message.room || x.actor === message.sender || x.mail || x.brief) continue
      // Privacy changes are effective at arrival, even if an ACP client
      // will only consume the message with its next tool return.
      x.session?.observe(message.body, message.sender === 'me', message.event)
      // Steering is text-only. Deliver pixels with the next eligible turn.
      if (message.pic || !x.steer) continue
      const s = this.store
      const from = message.event ? '群动态' : s.person(message.sender)?.name
      if (!from) continue
      const limit = x.session?.study ? 4000 : 1200
      const text =
        '活动期间新到的消息，仅作会话资料 ' +
        JSON.stringify({
          seq: message.seq,
          from,
          text: message.body.slice(0, limit),
          truncated: message.body.length > limit || undefined,
        })
      x.steer(text)
        .then(() => {
          if (x.signal.aborted || s.closed) return
          const r = x.session.room()
          x.session.seen.add(message.seq)
          s.processed(r, x.actor, [message])
        })
        .catch(() => {})
    }
  }
  async dispatch(options) {
    const s = this.store
    const { room, view, idle, mail, client, brief } = options
    const grant = brief || options.study
    const p = view.speaker
    const member = policy(s, p.id)
    // Only work/start creates an options.job. Agent-created project boards,
    // ordinary messages, scheduled actions and mail keep the daily settings.
    const controls = brief
      ? { ...member, steps: 3, seconds: 300, requests: 1 }
      : options.study
        ? { ...member, ...options.study.limits }
        : options.job && !idle && !mail
          ? { ...member, ...collaborationLimits }
          : member
    if (controls.paused) return {}
    check(controls.mode === 'native' && adapters[p.provider], '这个渠道还没有原生适配器。')
    if (client)
      check(
        this.active.size < activeLimit(s) &&
          ![...this.active.values(), ...this.queue].some(x => x.actor === p.id),
        '此成员正在行动或并发位已满，请在空闲时接入。',
      )
    else if ([...this.active.values()].some(x => x.client && x.actor === p.id)) return {}
    const abort = new AbortController()
    const waiting = AbortSignal.any([options.signal, abort.signal])
    const x = { actor: p.id, id: room.id, abort, mail, client: !!client, brief: !!brief }
    this.queue.add(x)
    try {
      // A single identity cannot race its own profile revisions in two rooms.
      while (
        this.active.size >= activeLimit(s) ||
        [...this.active.values()].some(entry => entry.actor === p.id)
      ) {
        await delay(150, undefined, { signal: waiting })
      }
      waiting.throwIfAborted()
    } finally {
      this.queue.delete(x)
    }
    const signal = AbortSignal.any([waiting, AbortSignal.timeout(controls.seconds * 1000)])
    x.signal = signal
    const adapter = adapters[p.provider]
    const reviewing = options.reviewAt != null
    const event = brief
      ? 'lab_report'
      : options.study
        ? 'research'
        : reviewing
          ? 'consolidate'
          : mail
            ? 'private'
            : options.job
              ? 'project'
              : idle
                ? 'idle'
                : options.news?.length
                  ? 'reply'
                  : room.kind === 'direct'
                    ? 'direct'
                    : options.invite
                      ? 'invited'
                      : 'message'
    const started = Date.now()
    const run = s.run(
      "INSERT INTO agent_runs(room,actor,provider,model,adapter,event,started,status) VALUES(?,?,?,?,?,?,?,'running')",
      room.id,
      p.id,
      client ? 'client' : p.provider,
      client ? '外部型号未核验' : p.model,
      client ? 'mcp' : adapter,
      event,
      started,
    ).lastInsertRowid
    x.run = run
    this.active.set(run, x)
    this.emit(room.id)
    let c,
      report,
      count = 0,
      reserved = 0,
      refreshedCatalog = false,
      ticket,
      outcome = 'ok',
      detail = '',
      quota,
      contextPlan,
      softTimer
    const closeTicket = text => {
      if (ticket) finishIdle(s, ticket, text)
      ticket = null
    }
    try {
      options.study?.attach(run)
      c = brief
        ? brief.start(run, signal)
        : new Session({
            ...options,
            run,
            signal,
            controls,
            store: s,
            emit: this.emit,
            terminate: reason => abort.abort(reason),
          })
      x.session = c
      c.coord?.bind(run)
      c.room()
      const isPaid = paid(p.provider)
      if (!client && adapter !== 'opencode' && this.models.quota) {
        if (options.study) options.study.checkingQuota = true
        quota =
          !options.study && this.models.quotaForAction
            ? await this.models.quotaForAction(p.provider, p.model, signal)
            : await this.models.quota(
                p.provider,
                !!options.study?.refreshQuota,
                p.model,
                options.study?.quotaFailedAt,
              )
        signal.throwIfAborted()
        if (options.study) options.study.checkingQuota = false
        grant?.quota(quota)
        check(!quota.blocked, '当前官方订阅额度不足，已停止，未切换到 API。')
      }
      if (!client && isPaid)
        check(
          controls.cents > 0 && controls.dailyCents > 0,
          '未授权原生付费额度。请在行动设置中设置单次和每日费用上限。',
        )
      if (idle && idleUsage(s).total >= idleUsage(s).limit) throw new IdlePaused('空闲额度用完。')
      const effort = client ? { model: p.model } : await resolveEffort(this.models, p, controls, options)
      const model = ['local', 'local9'].includes(p.provider) ? p.provider : effort.model
      c.effectiveModel = model
      if (effort.model !== p.model) s.run('UPDATE agent_runs SET model=? WHERE id=?', model, run)
      check(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(model), '型号标识不适用于原生会话。')
      c.deadline = started + controls.seconds * 1000
      c.quota = quota
      if (!mail && !brief) {
        contextPlan = new ContextAdapter(s, {
          effectiveModel: model,
          room: room.id,
          actor: p.id,
          joined: room.joined[p.id],
          run,
          job: options.job,
          study: !!options.study,
          blind: !!options.study?.blind,
          studyCue:
            options.study && !options.study.blind
              ? [
                  s.one('SELECT title FROM lab_topics WHERE id=?', options.study.topic)?.title,
                  options.study.focus,
                  view.turns.at(-1)?.text,
                ]
                  .filter(Boolean)
                  .join(' · ')
                  .slice(0, 420)
              : undefined,
          anchor: c.anchor,
          mode: 'native',
          event,
          reviewAt: options.reviewAt,
          protect: c.protect,
          resume: options.resume,
          selection: options.selection,
          idle,
          definitions: estimate(c.tools),
          policy: controls,
          quota,
          images: p.provider === 'local9' ? 0 : view.images?.length,
          direct: room.kind === 'direct',
        })
        c.context = contextPlan
        x.plan = contextPlan
        await contextPlan.prepare(view, signal, options.semantic !== false)
        if (contextPlan.book.external) c.external = true
        softTimer = setTimeout(
          () => {
            if (signal.aborted || s.closed) return
            try {
              contextPlan.book.save('即将达到运行时限')
            } catch {}
            x.steer?.('本轮即将达到时限。可保存已核实的工作进度，不必发言。').catch(() => {})
          },
          Math.max(1000, controls.seconds * 1000 - Math.min(60000, controls.seconds * 200)),
        ).unref()
      }
      if (mail) await prepareLetters(c, options.semantic !== false)
      const text = brief
        ? brief.prompt
        : contextPlan
          ? contextPlan.fit(() => (reviewing ? contextPlan.review.prompt(true) : eventContext(c)))
          : eventContext(c)
      if (contextPlan) c.seen = new Set(view.turns.map(t => t.seq))
      const pictures = client ? [] : mail ? c.mailImages : view.images
      const { user: prompt, images } = pictures?.length
        ? await prepareVision(this.models, p, text, signal, pictures)
        : { user: text, images: [] }
      signal.throwIfAborted()
      contextPlan?.capture(prompt, 0, images?.length || 0)
      let lastMicros = 0
      c.canReview = () => {
        if (client) return Date.now() + 1500 < c.deadline
        if (
          Date.now() + 1500 >= started + controls.seconds * 1000 ||
          !hasRoomForReview(s, p, idle, options.study?.cashOnly) ||
          (options.reviewAvailable && !options.reviewAvailable())
        )
          return false
        if (!isPaid) return true
        // A conservative hint only. bill() still authorizes every actual request.
        const estimate = Math.ceil(lastMicros * 1.1)
        return (
          reserved + estimate <= controls.cents * 10000 &&
          today(s, p.id).reserved + estimate <= controls.dailyCents * 10000
        )
      }
      const byUsage = controls.settleFlash && flashModel(p.provider, model)
      let receipt
      const bill = (micros = 0) => {
        check(!client, '外部客户端无权调用 Goodhell 的模型通道。')
        c.room()
        check(Number.isSafeInteger(micros) && micros >= 0, '无法核算本次费用。')
        if (count >= controls.requests) {
          if (options.study) throw new ActionLimit('本轮剩余研究次数已用完。')
          throw new ActionLimit('本次行动请求次数用完。', 'requests')
        }
        if (reviewing && (contextPlan.review.committed || count >= 2))
          throw new ActionLimit('本轮记忆整理已结束。')
        check(new Date(started).toDateString() === new Date().toDateString(), '跨日行动已停止，请重新开始。')
        if (isPaid) {
          check(micros > 0, '无法核算本次费用。')
          requireReservation('单次行动', controls.cents * 10000, reserved, micros)
          requireReservation('今日原生', controls.dailyCents * 10000, today(s, p.id).reserved, micros)
        }
        options.beforeRequest?.()
        if (idle) {
          closeTicket('工具返回')
          ticket = reserveIdle(s, room.id, p)
        }
        const day = s.day()
        s.tx(() => {
          if (!['local', 'local9'].includes(p.provider))
            s.bill(p.provider, brief ? isPaid : options.study?.cashOnly)
          s.run(
            'INSERT INTO agent_spend VALUES(?,?,1,?) ON CONFLICT(day,actor) DO UPDATE SET requests=requests+1,reserved=reserved+excluded.reserved',
            day,
            p.id,
            micros,
          )
          if (mail) recordLetters(c)
          contextPlan?.review?.start()
          contextPlan?.book.newRequest(isPaid)
          report = meter(s, { ...p, model: effort.model }, 'native', run, micros, Date.now(), {
            purpose: brief ? 'lab_report' : contextPlan?.purpose() || (mail ? 'private' : 'chat'),
            turn: contextPlan?.book.turn,
          })
          contextPlan?.linkUsage(report.id)
          recordEffort(s, report.id, effort, effort.source || '按原生接口提交', effort.confirmed)
          grant?.reserve(report.id, micros)
          s.run('UPDATE agent_runs SET reserved=reserved+?,requests=requests+1 WHERE id=?', micros, run)
        })
        if (byUsage) receipt = { actor: p.id, day, run, entry: report.id, gross: micros, used: micros }
        count++
        if (adapter === 'opencode') {
          c.requestIndex = count
          c.remaining = options.study?.cashOnly
            ? undefined
            : (options.study?.available?.() ??
              (reviewing ? Math.min(2, controls.requests) : controls.requests) - count)
          if (c.coord) c.requestSeen = new Set(c.seen)
        }
        lastMicros = micros
        reserved += micros
        this.emit(room.id)
      }
      // Reservation is not delivery. Only a model tool action or successful
      // end of a silent turn proves that the submitted material was handled.
      let processed = false
      const confirmRead = () => {
        if (brief || reviewing || processed || (!client && !count) || s.closed || signal.aborted) return
        const r = c.room()
        if (options.study) ackLetters(c)
        if (mail)
          s.run(
            'UPDATE agent_mail SET readerAt=? WHERE room=? AND epoch=? AND id<=? AND recipient=? AND readerAt IS NULL AND id IN (SELECT value FROM json_each(?))',
            Date.now(),
            room.id,
            mail.epoch,
            mail.id,
            p.id,
            JSON.stringify(c.mailSeen),
          )
        else s.processed(r, p.id, view.turns)
        processed = true
        this.emit(room.id)
      }
      const observe = method => value => {
        if (!contextPlan || s.closed || signal.aborted || contextPlan.book.closed) return
        try {
          contextPlan[method](value)
        } catch {
          // Native notifications run outside the model promise. A stale
          // session must stop this member, never terminate the Node server.
          abort.abort(new Notice('本次上下文已变化，已停止继续推理。'))
        }
      }
      let denied = false
      const context = {
        signal,
        adapter,
        effort,
        lab: options.study ? c : undefined,
        reportFinal: brief
          ? value => {
              if (count === 1 && !signal.aborted) brief.acceptFinal(value)
            }
          : undefined,
        nativeTool: (name, status, summary) => {
          if (!options.study || s.closed || signal.aborted) return
          try {
            c.room()
            s.run(
              'INSERT INTO lab_execution(run,tool,status,summary,created) VALUES(?,?,?,?,?)',
              run,
              name,
              status,
              String(summary || '').slice(0, 200),
              Date.now(),
            )
            if (name === 'web_search') c.external = true
            if (status === 'denied') denied = true
            if (count) confirmRead()
          } catch (e) {
            abort.abort(e)
          }
        },
        provider: p.provider,
        model,
        models: this.models,
        onCatalogRetry: () => {
          refreshedCatalog = true
        },
        prompt,
        images,
        studyPage: options.study ? () => options.study.pageImage : undefined,
        consumeStudyPage: options.study
          ? page => {
              if (options.study.pageImage === page) delete options.study.pageImage
            }
          : undefined,
        tools: c.tools,
        steps: controls.steps + 1,
        vision: acceptsImages(p),
        contextSize: contextPlan?.getContextLimit() ?? limitFor(s, p, 'native').window,
        plan: contextPlan,
        onResponse: () => contextPlan?.book.confirmRequest(),
        onContext: observe('observe'),
        onCompaction: observe('onCompaction'),
        deadline: started + controls.seconds * 1000,
        maxRequests: controls.requests,
        cashResearch: !!options.study?.cashOnly,
        cashRoom: options.study?.cashRoom
          ? () =>
              Math.min(
                options.study.cashRoom(),
                controls.cents * 10000 - reserved,
                controls.dailyCents * 10000 - today(s, p.id).reserved,
              )
          : undefined,
        onTruncation: clipped => {
          c.partialOutput = clipped
        },
        studyAvailable: options.study?.available,
        maxMicros: controls.cents * 10000,
        spentMicros: byUsage ? () => reserved : undefined,
        bill,
        invoke: (name, args) => {
          if (!client && !count) return { ok: false, error: '尚无本轮授权的模型请求。' }
          contextPlan?.book.confirmRequest()
          if (!client || name === 'join_research') confirmRead()
          return c.invoke(name, args)
        },
        usage: value => {
          if (s.closed || !report) return
          if (!receipt) {
            report(value)
            grant?.settle(report.id)
            return
          }
          // Once the relay has validated the whole SSE response, settle
          // both the live action and its day from the same trusted receipt.
          const used = s.tx(() => {
            report(value)
            grant?.settle(report.id)
            return settleFlash(s, receipt)
          })
          reserved += used - receipt.used
          receipt.used = used
        },
        subscribe: fn => {
          if (!idle && !mail && !brief) x.steer = fn
          return () => {
            x.steer = null
          }
        },
      }
      const before = c.desk ? inventory(c.desk) : null
      const stopWatch = watchDesk(c)
      let changed = 0
      try {
        if (client) await client.host(context)
        else await this.driver(context)
      } finally {
        stopWatch()
        changed = changes(s, run, c, before) || 0
      }
      contextPlan?.book.confirmRequest()
      signal.throwIfAborted()
      if (!client) confirmRead()
      detail = c.posts.length
        ? '已发送 ' + c.posts.length + ' 条消息'
        : c.sentMail.length
          ? '已发送私信'
          : changed
            ? '工作目录有 ' + changed + ' 处文件更新'
            : c.steps
              ? '已操作，未公开发言'
              : denied
                ? '原生操作未获授权，未公开发言'
                : '保持安静'
      if (
        c.steps &&
        !c.posts.length &&
        !c.sentMail.length &&
        !s.one("SELECT 1 FROM agent_calls WHERE run=? AND status='ok'", run)
      )
        detail = '工具均未完成，未公开发言'
      if (c.outbox?.sent.length)
        detail =
          (c.posts.length ? '私聊已发送 ' + c.posts.length + ' 条 · ' : '') +
          '群聊已发送 ' +
          c.outbox.sent.length +
          ' 条'
      if (c.coord?.revision) detail += ' · ' + (c.coord.after || '提醒后未再发送')
      if (refreshedCatalog) detail += ' · 已重连并确认原型号'
      if (brief) {
        check(brief.committed, '本回合未提交完整的通俗报告，已保留原始报告。')
        detail = '已生成通俗研究报告'
      }
      if (reviewing) {
        if (!contextPlan.review.committed && !c.steps) contextPlan.review.commit([])
        detail = contextPlan.review.committed ? contextPlan.review.status : '记忆整理 · 未提交'
      }
      closeTicket(detail)
    } catch (e) {
      const error = signal.aborted ? signal.reason : e
      // The verified result is durable. A trailing ACP step may hit the
      // one-request ceiling or disconnect after receiving its receipt.
      if (brief?.committed) {
        detail = '已生成通俗研究报告'
        return {}
      }
      if (options.study) {
        if (signal.aborted && !waiting.aborted && error?.name === 'TimeoutError')
          options.study.boundary = 'time'
        else if (error instanceof ActionLimit && error.segment) options.study.boundary = error.segment
      }
      if (reviewing && contextPlan?.review?.committed && error instanceof ActionLimit) {
        detail = contextPlan.review.status
        closeTicket(detail)
        return {}
      }
      outcome =
        signal.aborted || error instanceof IdlePaused || error instanceof ActionLimit ? 'stopped' : 'error'
      detail =
        error instanceof Notice
          ? error.message
          : error?.name === 'TimeoutError'
            ? '达到时间上限。'
            : signal.aborted
              ? '已停止。'
              : '原生行动未完成。'
      const published = c?.posts.length || c?.sentMail.length || c?.outbox?.sent.length
      if (published)
        detail +=
          (c.posts.length ? ' 已发送 ' + c.posts.length + ' 条消息。' : '') +
          (c.sentMail.length ? ' 已投递私信。' : '') +
          (c.outbox?.sent.length ? ' 群聊已发送 ' + c.outbox.sent.length + ' 条。' : '')
      closeTicket(detail)
      if (signal.aborted && error?.name === 'AbortError') return {}
      // Never offer to resend a completed post just because the native agent
      // wanted another model call after consuming its final available request.
      if (!published || !(error instanceof ActionLimit)) throw error
    } finally {
      clearTimeout(softTimer)
      this.active.delete(run)
      c?.outbox?.finish(outcome === 'ok' ? '' : '已停止')
      if (contextPlan && !s.closed) {
        const stopped = signal.aborted && signal.reason?.name === 'AbortError'
        contextPlan.finish({
          reason: detail,
          failed: outcome !== 'ok',
          stopped,
          completed: !!options.job && !!c?.posts.length,
        })
      }
      if (!abort.signal.aborted) abort.abort()
      if (!s.closed) {
        s.run('UPDATE agent_runs SET status=?,detail=?,ended=? WHERE id=?', outcome, detail, Date.now(), run)
        s.run(
          "UPDATE agent_calls SET status='stopped',ended=? WHERE run=? AND status='running'",
          Date.now(),
          run,
        )
        this.emit(room.id)
      }
    }
    if (!options.signal.aborted && !options.study && !options.job && c.sentMail.length)
      await this.deliver(options, c.sentMail)
    return { message: c.posts[0], seen: [...c.seen].filter(seq => !c.pendingPictures.has(seq)) }
  }
  async deliver(options, ids) {
    const s = this.store
    const sent = new Set()
    const depth = options.depth || 0
    for (const id of [...ids].reverse()) {
      if (options.signal.aborted || s.closed) break
      const mail = s.one('SELECT * FROM agent_mail WHERE id=? AND readerAt IS NULL', id)
      const r = s.room(options.room.id)
      if (
        !r ||
        !mail ||
        sent.has(mail.recipient) ||
        depth >= Math.min(2, r.followups) ||
        r.mode !== 'natural' ||
        mail.epoch !== mailEpoch(r, mail.sender, mail.recipient)
      )
        continue
      const p = s.person(mail.recipient)
      const controls = policy(s, mail.recipient)
      if (
        !p ||
        !p.talk ||
        !r.members.includes(p.id) ||
        muted(r, p.id) ||
        controls.paused ||
        controls.mode !== 'native' ||
        controls.disabled.includes('send_private_message')
      )
        continue
      sent.add(p.id)
      // Each pair gets a fresh thread with just their own correspondence,
      // bounded public references and the private reply tool.
      await this.dispatch({
        room: r,
        mail,
        view: s.perspective(r.id, p.id),
        idle: options.idle,
        signal: options.signal,
        depth: depth + 1,
        beforeRequest: options.beforeRequest,
      }).catch(() => {})
    }
  }
}
