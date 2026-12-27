import { z } from 'zod'
import { readFileSync } from 'node:fs'
import { experiment, labCodeLimit } from '../experiment.mjs'
import { check, Notice } from '../store.mjs'
import { atomic, event, hash, id, requireTopic, requireWriter, text } from './core.mjs'

export const trialInput = z.strictObject({
  project: id.optional().describe('可省略，只能是当前课题项目编号'),
  title: text(160).optional(),
  code: text(labCodeLimit)
    .describe('QuickJS 代码，最多 24000 字符。输入数组或样本放在 input，以 data 读取。')
    .optional(),
  input: text(24000).optional(),
  parameters: text(12000).optional(),
  replay: id.optional(),
  publish: id.optional(),
  private: z.boolean().optional(),
  summary: text(1200).optional(),
  trial: id.optional(),
})
const env = JSON.stringify({
  runtime: 'QuickJS',
  package: 'quickjs-emscripten',
  version: JSON.parse(
    readFileSync(new URL('../../node_modules/quickjs-emscripten/package.json', import.meta.url), 'utf8'),
  ).version,
  seed: 42,
  memoryMiB: 12,
  cpuMs: 1200,
  guest: hash(
    readFileSync(new URL('../experiment-worker.mjs', import.meta.url), 'utf8').replaceAll('\r\n', '\n'),
  ),
})
function json(x) {
  try {
    return JSON.stringify(JSON.parse(x))
  } catch {
    throw new Notice('数据和参数需要有效的 JSON。')
  }
}
export function getTrial(s, t, actor, n) {
  const saved = s.one(
    'SELECT * FROM lab_trials WHERE topic=? AND id=? AND (private=0 OR actor=?)',
    t.id,
    id.parse(n),
    actor,
  )
  check(saved, '当前看不到这条实验记录。可用 lab_board 的「实验」查找编号，或直接使用实验动态的 open。')
  return saved
}
function share(s, t, row) {
  const body =
    row.title +
    (row.ok ? ' · 已运行' : ' · 未跑通') +
    (row.replay
      ? ' · 复算 #' + row.replay + (row.matches == null ? ' 未确认' : row.matches ? ' 输出一致' : ' 输出不同')
      : '')
  const prior = s.one(
    'SELECT id FROM lab_trials WHERE topic=? AND fingerprint=? AND private=0 AND ok=1 AND id<>? LIMIT 1',
    t.id,
    row.fingerprint,
    row.id,
  )
  const independent =
    row.replay && s.one('SELECT actor FROM lab_trials WHERE id=?', row.replay).actor !== row.actor
  const useful =
    !!row.ok &&
    (!prior ||
      (independent &&
        !s.one(
          'SELECT 1 FROM lab_trials WHERE topic=? AND fingerprint=? AND actor=? AND private=0 AND ok=1 AND id<>?',
          t.id,
          row.fingerprint,
          row.actor,
          row.id,
        )))
  event(s, t, row.actor, 'trial', body, { ref: row.id, gain: useful, attention: independent ? 2 : 1 })
}
export async function runTrial(
  s,
  topic,
  actor,
  input,
  { guard = () => {}, signal, execute = experiment } = {},
) {
  const a = trialInput.parse(input)
  const t = requireWriter(s, topic, actor)
  check(a.project == null || a.project === t.project, '此实验只能写入当前课题。省略 project 即可。')
  check(
    a.code || a.replay || a.trial || a.publish,
    '缺少实验操作。新实验请传 code，复算仅传 replay，补结论用 trial 和 summary，公开用 publish。',
  )
  const priv = !!a.private
  check(
    [a.trial, a.publish, a.replay, a.code].filter(Boolean).length === 1,
    '请单独选择运行代码、原样复算、提交结论或公开实验。',
  )
  if (a.publish || a.trial) {
    return atomic(s, () => {
      const row = getTrial(s, t, actor, a.publish || a.trial)
      check(row.actor === actor, '只能补充或公开自己的记录。')
      if (a.publish) {
        check(t.stage === 'free' && row.private, '只有独立开题结束后才能公开自己的私人实验。')
        s.run('UPDATE lab_trials SET private=0 WHERE id=?', row.id)
        share(s, t, row)
      } else {
        check(a.summary && !row.summary, '请填写结论。后续修正用观点版本记录。')
        s.run('UPDATE lab_trials SET summary=? WHERE id=?', a.summary, row.id)
        if (!row.private)
          event(s, t, actor, 'interpretation', '实验 #' + row.id + ' · ' + a.summary, { ref: row.id })
      }
      return { trial: row.id, published: !!a.publish || !row.private, summary: a.summary || row.summary }
    })
  }
  check(!a.summary, '请先查看真实输出，之后再单独提交结论。')
  check(t.stage === 'free' || priv, '开题期间请先进行私人实验。')
  check(!a.replay || (!a.input && !a.parameters), '原样复算不可更改数据与参数。请另开实验。')
  const source = a.replay ? getTrial(s, t, actor, a.replay) : null
  check(!source || source.env === env, '运行环境已变化。请另开实验并注明差异。')
  check(!source?.private || priv, '不能通过复算直接公开私人实验。')
  const code = source?.code || a.code
  const title = a.title || source?.title || '计算实验'
  const data = source?.input || json(a.input || 'null')
  const params = source?.parameters || json(a.parameters || '{}')
  const fingerprint = hash(JSON.stringify([code, data, params, env]))
  // Only the explicitly named replay operation repeats identical computation.
  const prior =
    !source &&
    s.one(
      'SELECT id,ok,output FROM lab_trials WHERE topic=? AND fingerprint=? AND actor=? AND private=? ORDER BY id DESC LIMIT 1',
      topic,
      fingerprint,
      actor,
      +priv,
    )
  if (prior) return { trial: prior.id, reused: true, success: !!prior.ok, output: prior.output }
  guard()
  const result = await execute(code, signal, { input: data, parameters: params })
  signal?.throwIfAborted()
  guard()
  return atomic(s, () => {
    const fresh = requireWriter(s, topic, actor)
    // A truncated output cannot establish successful reproduction.
    const ok = result.ok && result.body.length < 6000
    const output = !ok && result.ok ? '输出过长，无法作为完整结果。请减少输出。\n' + result.body : result.body
    const matches = ok && source?.ok ? +(source.output === output) : null
    const n = s.run(
      `INSERT INTO lab_trials(topic,actor,title,code,input,parameters,env,ok,output,fingerprint,replay,matches,created,private)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      topic,
      actor,
      title,
      code,
      data,
      params,
      env,
      +ok,
      output,
      fingerprint,
      source?.id || null,
      matches,
      Date.now(),
      +priv,
    ).lastInsertRowid
    const row = getTrial(s, fresh, actor, n)
    if (!priv) share(s, fresh, row)
    return {
      trial: n,
      success: !!ok,
      output,
      replay: source?.id,
      matches: matches === null ? null : !!matches,
      independent: source ? actor !== source.actor : undefined,
      private: priv,
      notice: '输出一致不能验证指标、代码或结论正确。引用实验编号时请列出适用范围。',
    }
  })
}
