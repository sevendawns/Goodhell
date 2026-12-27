// The owner edits the existing grant, never the history that was charged to it.
import { z } from 'zod'
import { check } from '../store.mjs'
import { atomic, event, id, requireTopic, roleName } from './core.mjs'
import { budget, cashOnly, minor, modelSpend, subscription, validateLimits } from './limits.mjs'

const editInput = z.strictObject({
  topic: id,
  batch: id,
  revision: z.string().length(64),
  settings: z.record(z.string(), z.unknown()),
})
const fields = [
  'writer',
  'minutes',
  'calls',
  'parallel',
  'explore',
  'flexible',
  'cadence',
  'patience',
  'stepLimit',
  'seconds',
]
const pick = (row, keys) => Object.fromEntries(keys.map(k => [k, row[k]]))
const cap = x => ({
  provider: x.provider,
  model: x.model,
  calls: x.calls,
  fen: x.provider === 'deepseek' ? x.nano / 1e7 : 0,
  usdCents: x.provider === 'anthropic' ? x.nano / 1e7 : 0,
})
export function settingsOf(b) {
  return {
    ...pick(b, fields),
    web: !!b.web,
    experiments: !!b.experiments,
    fen: b.nano / 1e7,
    usdCents: (b.usdNano || 0) / 1e7,
    quotaFloor: b.members.find(x => x.quota)?.quota.floor ?? 5,
    members: b.members.filter(x => !x.removed).map(x => ({ actor: x.actor, ...cap(x), pooled: x.pooled })),
    modelCaps: b.modelCaps.map(cap),
    watch:
      b.watch && !b.watch.cancelled
        ? pick(b.watch, ['query', 'focus', 'minutes', 'days', 'checks'])
        : undefined,
  }
}
const labels = {
  minutes: '总时长（分）',
  calls: '订阅与本地次数',
  fen: '总预算（元）',
  usdCents: 'Claude API 预算（美元）',
  parallel: '并行人数',
  explore: '探索占比（%）',
  flexible: '共用主线与探索余额',
  cadence: '组会间隔（分）',
  patience: '无进展检查',
  quotaFloor: '订阅保留（%）',
  stepLimit: '分段步数',
  seconds: '分段秒数',
  web: '联网',
  experiments: '实验',
}
function describe(s, prev, next) {
  const fmt = (k, v) =>
    ['fen', 'usdCents'].includes(k)
      ? (v / 100).toFixed(2)
      : typeof v === 'boolean'
        ? v
          ? '开'
          : '关'
        : String(v)
  const changed = []
  if (prev.writer !== next.writer) {
    const name = a => (a ? roleName(s, a) : '仅原始报告')
    changed.push('通俗报告撰稿人 ' + name(prev.writer) + ' → ' + name(next.writer))
  }
  for (const [key, name] of Object.entries(labels))
    if (prev[key] !== next[key]) changed.push(name + ' ' + fmt(key, prev[key]) + ' → ' + fmt(key, next[key]))
  const limitText = x =>
    x.pooled
      ? '共用总额'
      : cashOnly(x.provider)
        ? (x.provider === 'anthropic' ? '$' : '¥') + fmt('fen', minor(x))
        : x.calls + ' 次'
  for (const item of next.members) {
    const prior = prev.members.find(x => x.actor === item.actor)
    if (!prior || limitText(prior) !== limitText(item))
      changed.push(
        roleName(s, item.actor) + ' ' + (prior ? limitText(prior) : '未授权') + ' → ' + limitText(item),
      )
  }
  const key = x => JSON.stringify([x.provider, x.model])
  const caps = xs => new Map(xs.map(x => [key(x), x]))
  const before = caps(prev.modelCaps),
    after = caps(next.modelCaps)
  for (const k of new Set([...before.keys(), ...after.keys()])) {
    const from = before.get(k),
      to = after.get(k)
    if (!from || !to || limitText(from) !== limitText(to))
      changed.push(
        (to || from).model +
          ' 合计 ' +
          (from ? limitText(from) : '共用') +
          ' → ' +
          (to ? limitText(to) : '共用'),
      )
  }
  const watch = x => (x ? JSON.stringify([x.query, x.focus, x.minutes, x.days, x.checks]) : '')
  if (watch(prev.watch) !== watch(next.watch))
    changed.push(!next.watch ? '停止查新' : prev.watch ? '调整查新' : '开启查新')
  return changed.join(' · ')
}
function validSpend(item, used, charged, name) {
  if (!cashOnly(item.provider)) check(item.calls >= used, name + '次数不能低于已用的 ' + used + ' 次。')
  check(
    minor(item) * 1e7 >= charged,
    name +
      '预算不能低于已用和待结算预留，至少 ' +
      (item.provider === 'anthropic' ? '$' : '¥') +
      (Math.ceil(charged / 1e7) / 100).toFixed(2) +
      '。',
  )
}
export function prepareEdit(runner, input) {
  const { s } = runner
  const { topic, batch, revision, settings } = editInput.parse(input)
  const t = requireTopic(s, topic)
  check(
    !runner.closed && ['paused', 'interrupted'].includes(t.state) && t.current === batch,
    '只能修改已暂停或中断的当前批次，请刷新。',
  )
  check(!runner.forTopic(t).length && runner.papers.job?.batch !== batch, '上一次行动还在退出，请稍后保存。')
  const b = budget(s, t)
  check(b && !b.ended && b.revision === revision, '本轮状态或设置已变化，请返回后重新打开设置。')
  check(!Object.hasOwn(settings, 'topic'), '不能更换课题。')
  const prev = settingsOf(b)
  // Merge before validation. An omitted field keeps its authorized value.
  const raw = { ...prev, ...settings, topic }
  if (raw.watch === null || (!raw.web && !Object.hasOwn(settings, 'watch'))) delete raw.watch
  if (!Object.hasOwn(settings, 'members'))
    raw.members = prev.members.map(x =>
      x.pooled
        ? {
            ...x,
            calls: raw.calls,
            fen: x.provider === 'deepseek' ? raw.fen : 0,
            usdCents: x.provider === 'anthropic' ? raw.usdCents : 0,
          }
        : x,
    )
  const r = s.room(t.room)
  const a = validateLimits(s, r, raw, b)
  check(t.stage !== 'blind' || a.members.length === r.members.length, '独立开题需授权全部成员。')
  const spentMs = b.minutes * 60000 - b.remaining
  const remaining = a.minutes * 60000 - spentMs
  check(
    remaining > 0,
    '本轮已运行 ' +
      Math.floor(spentMs / 60000) +
      ' 分钟以上，请将总时长设为至少 ' +
      (Math.floor(spentMs / 60000) + 1) +
      ' 分钟。',
  )
  validSpend(a, b.totals.counted, b.totals.charges, '本轮')
  validSpend({ ...a, provider: 'anthropic' }, 0, b.totals.usdCharges, '本轮 Claude API ')
  for (const x of b.members.filter(x => !x.removed)) {
    const next = a.members.find(m => m.actor === x.actor)
    check(next, '请保留已有参与者的额度记录。可在预算页单独暂停成员。')
    validSpend(next, x.totals.used, x.totals.charges, roleName(s, x.actor) + ' 的')
  }
  for (const x of a.modelCaps) {
    const spent = modelSpend(s, batch, x)
    validSpend(x, spent.n, spent.paid, x.model + ' 合计')
  }
  check(!a.watch || a.watch.checks >= (b.watch?.used || 0), '查新次数不能低于已使用次数。')
  const summary = describe(s, prev, a)
  check(summary, '设置没有变化。')
  const { topic: _, ...next } = a
  return { t, b, prev, next, remaining, summary }
}
// Existing member rows retain their read cursor, outstanding plans, manual
// pauses and recovery state. The provider/model fields are immutable here.
export function writeGrant(s, batch, a, now, { previous = null, summary = '首次授权', anchor = now } = {}) {
  if (a.usdCents || previous?.usdCents)
    s.run('INSERT OR REPLACE INTO lab_usd_limits(batch,nano) VALUES(?,?)', batch, a.usdCents * 1e7)
  for (const x of a.members) {
    s.run(
      `INSERT INTO lab_limits(batch,actor,provider,model,calls,nano) VALUES(?,?,?,?,?,?)
      ON CONFLICT(batch,actor) DO UPDATE SET calls=excluded.calls,nano=excluded.nano`,
      batch,
      x.actor,
      x.provider,
      x.model,
      x.calls,
      minor(x) * 1e7,
    )
    if (subscription(x.provider))
      s.run(
        `INSERT INTO lab_subscription(batch,actor,floor) VALUES(?,?,?)
        ON CONFLICT(batch,actor) DO UPDATE SET floor=excluded.floor`,
        batch,
        x.actor,
        a.quotaFloor,
      )
  }
  if (previous) s.run('DELETE FROM lab_model_caps WHERE batch=?', batch)
  for (const x of a.modelCaps)
    s.run(
      'INSERT INTO lab_model_caps(batch,provider,model,calls,nano) VALUES(?,?,?,?,?)',
      batch,
      x.provider,
      x.model,
      x.calls,
      minor(x) * 1e7,
    )
  const w = a.watch
  if (w) {
    const old = previous?.watch && s.one('SELECT next,minutes,used FROM lab_watch WHERE batch=?', batch)
    const due = old?.used ? Math.max(anchor, old.next + (w.minutes - old.minutes) * 60000) : anchor
    s.run(
      `INSERT INTO lab_watch(batch,query,minutes,days,checks,next,focus) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(batch) DO UPDATE SET query=excluded.query,minutes=excluded.minutes,days=excluded.days,
      checks=excluded.checks,next=excluded.next,focus=excluded.focus,cancelled=0`,
      batch,
      w.query,
      w.minutes,
      w.days,
      w.checks,
      due,
      w.focus,
    )
  } else if (previous) s.run('UPDATE lab_watch SET cancelled=1 WHERE batch=?', batch)
  s.run(
    `INSERT INTO lab_settings(batch,created,flexible,pooled,previous,current,summary)
    VALUES(?,?,?,?,?,?,?)`,
    batch,
    now,
    +a.flexible,
    JSON.stringify(a.members.filter(x => x.pooled).map(x => x.actor)),
    previous ? JSON.stringify(previous) : null,
    JSON.stringify(a),
    summary,
  )
}
export function revise(runner, input) {
  const { s } = runner
  const result = atomic(s, () => {
    const { t, b, prev, next: a, remaining, summary } = prepareEdit(runner, input)
    const now = runner.now()
    // Keep the effective pause instant invariant. Resume shifts both clocks
    // by *paused time only*, even after several increases and reductions.
    const anchor = b.deadline - b.remaining
    const meeting = !a.cadence ? 0 : b.cadence === a.cadence ? b.nextMeeting : anchor + a.cadence * 60000
    s.run(
      `UPDATE lab_runs SET minutes=?,remaining=?,deadline=?,calls=?,nano=?,parallel=?,explore=?,cadence=?,
      nextMeeting=?,patience=?,web=?,experiments=?,stepLimit=?,seconds=?,requests=0 WHERE id=?`,
      a.minutes,
      remaining,
      anchor + remaining,
      a.calls,
      a.fen * 1e7,
      a.parallel,
      a.explore,
      a.cadence,
      meeting,
      a.patience,
      +a.web,
      +a.experiments,
      a.stepLimit,
      a.seconds,
      b.id,
    )
    writeGrant(s, b.id, a, now, { previous: prev, summary, anchor })
    // No room permission, scheduling, quota lookup or model call while paused.
    event(s, t, 'me', 'settings', '负责人已调整本轮设置，继续研究后生效。', { attention: 0, now })
    return { topic: t.id, batch: b.id, state: t.state, remaining, summary }
  })
  runner.notify()
  return result
}
