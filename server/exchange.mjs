// A dispatcher owns only the timers for its current conversation. No model,
// budget reservation, or native execution slot is held while a timer runs.
export function exchange({
  starters,
  listeners,
  dispatch,
  signal,
  limit,
  concurrency,
  delay,
  listen,
  initial,
  incoming,
  reaction,
  limitFor = () => limit,
  members = starters,
  disabled = () => false,
  onLimited,
  waiting,
  now = () => performance.now(),
}) {
  return new Promise((resolve, reject) => {
    const pending = new Map(),
      active = new Set(),
      attempts = new Map(),
      failed = new Set()
    const limited = new Set()
    let timer,
      closed = false
    const endWait = (q, why) => q?.wait?.cancel(why)
    function finish(error) {
      if (closed) return
      closed = true
      clearTimeout(timer)
      for (const q of pending.values()) endWait(q, '已取消')
      pending.clear()
      signal.removeEventListener('abort', cancel)
      if (error) reject(error)
      else resolve(limited.size > 0)
    }
    const cancel = () => finish()
    if (signal.aborted) return cancel()
    signal.addEventListener('abort', cancel, { once: true })

    function schedule() {
      if (closed) return
      clearTimeout(timer)
      let next = Infinity
      for (const [who, q] of pending) {
        if (disabled(who)) {
          endWait(q, '已取消')
          pending.delete(who)
        } else if (!active.has(who)) next = Math.min(next, q.due)
      }
      if (!pending.size && !active.size) return finish()
      if (active.size < concurrency && Number.isFinite(next))
        timer = setTimeout(flush, Math.max(0, Math.ceil(next - now())))
    }

    function flush() {
      if (closed) return
      try {
        for (const [who, q] of [...pending].sort((a, b) => a[1].due - b[1].due)) {
          if (active.size >= concurrency) break
          if (active.has(who) || disabled(who) || q.due > now()) continue
          pending.delete(who)
          if (!q.opening) attempts.set(who, (attempts.get(who) || 0) + 1)
          start(who, q)
        }
        schedule()
      } catch (e) {
        finish(e)
      }
    }

    function enqueue(who, post, opening, first = false) {
      if (disabled(who) || failed.has(who)) return
      const time = now(),
        prior = pending.get(who)
      const timing = reaction?.(who, post, { opening, first, busy: active.has(who) }) || {
        ms: first ? 0 : (delay ?? 0),
        cause: first ? '收到消息' : '群友接话',
      }
      const ms = Math.max(0, Math.min(15000, timing.ms))
      const q = prior || {
        news: [],
        initial: first && !!post,
        first: time,
        due: time + ms,
        opening,
        cause: timing.cause,
        urgent: timing.urgent,
        preempted: false,
      }
      if (!first && post && !q.news.includes(post.seq)) q.news.push(post.seq)
      if (prior) {
        q.opening ||= opening
        // A mention can overtake a timer. Only the first intervening peer
        // response can lengthen it. No stream of arrivals can restart the clock.
        if (timing.urgent || opening || timing.related) {
          if (time + ms < q.due || timing.urgent) q.cause = timing.cause
          q.urgent ||= timing.urgent
          q.due = Math.min(q.due, time + ms)
        } else if (reaction && !q.urgent && !q.preempted) {
          q.preempted = true
          if (time + ms > q.due) q.cause = timing.cause
          q.due = Math.min(q.first + 15000, Math.max(q.due, time + ms))
        }
      }
      pending.set(who, q)
      if (waiting && !active.has(who)) {
        q.wait ??= waiting(who)
        q.wait?.update(q.cause, Math.round(q.due - q.first), q.news.length + Number(q.initial))
      }
    }

    function publish(post) {
      if (closed) return
      const human = post.sender === 'me'
      if (human) {
        attempts.clear()
        failed.clear()
        limited.clear()
        onLimited?.([])
      }
      const blocked = new Set(failed)
      if (!human && !limit && !reaction) return
      for (const who of members) {
        if (disabled(who)) {
          blocked.add(who)
          continue
        }
        if (human || who === post.sender || pending.get(who)?.opening) continue
        if (!limit) {
          blocked.add(who)
          continue
        }
        const max = limitFor(who)
        if ((attempts.get(who) || 0) < max) continue
        blocked.add(who)
        if (max > 0 && !limited.has(who)) {
          limited.add(who)
          onLimited?.([...limited])
        }
      }
      // The selector gets the exclusions BEFORE applying the room's reader
      // cap. An exhausted member cannot occupy another member's place.
      for (const who of listeners(post, blocked)) {
        if (who === post.sender || blocked.has(who)) continue
        enqueue(who, post, human)
      }
      schedule()
    }

    function start(who, q) {
      active.add(who)
      const details = {
        opening: q.opening,
        waitMs: Math.round(now() - q.first),
        cause: q.cause,
        merged: q.news.length + Number(q.initial),
        attempt: q.opening ? 0 : attempts.get(who),
        cap: limitFor(who),
        wait: q.wait,
      }
      dispatch(who, q.news, publish, details)
        .then(result => {
          if (closed) return
          active.delete(who)
          const next = pending.get(who)
          if (result.failed) {
            failed.add(who)
            endWait(next, '已取消')
            pending.delete(who)
          } else if (result.seen && next) {
            next.news = next.news.filter(seq => !result.seen.includes(seq))
            if (!next.news.length) {
              endWait(next, '已在行动中读取')
              pending.delete(who)
            }
          }
          schedule()
        })
        .catch(finish)
    }
    publish.reschedule = schedule
    listen?.(publish)
    for (const who of starters) enqueue(who, initial, true, true)
    if (incoming) publish(incoming)
    flush()
  })
}
