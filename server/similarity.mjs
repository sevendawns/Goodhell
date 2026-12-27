import { dot, embed } from './semantic.mjs'

// Never used as a filter. No drafts or vectors from this check are persisted.
// The caller supplies already-authorized, same-room public statements.
export const thresholds = { fresh: 0.74, seen: 0.78, timeout: 1200, window: 12 }

function tidy(value) {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/(?:^|\s)@[^\s，,。:：!?！？]+[\s，,:：]*/gu, ' ')
    .trim()
}
const canonical = s =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(
      /^(?:(?:其实|我(?:觉得|认为|想|看)|也许|这里|目前|现在|大家|我们|那|这个|这份|这次|这项|实验的问题|问题|可能|主要|应该|建议|在于|是|的)[，, ]*)+/u,
      '',
    )
    .replace(/[。！？！!?，,;；:：~\s]+$/u, '')
    .replace(/(?:数据规模|数据量|样本数量|样本数|样本量|数据太少)/g, x =>
      x === '数据太少' ? '样本量不足' : '样本量',
    )
    .replace(/(?:太小|太少|偏小|不够多|不够|过小|过少|不足)/g, '不足')
const letters = text => text.replace(/[^\p{L}\p{N}]/gu, '')
const social =
  /^(?:[啊唉欸诶嘿哈哈嘻呜哇哦嗯哎呀嘛喵笑]+|早安|早上好|大家好|你好|晚安|晚上好|中午好|再见|恭喜|谢谢|多谢|欢迎|辛苦|大家辛苦|收到|好哒|笑死|开个玩笑|好耶|生日快乐|真开心|恭喜|太棒了|好厉害|干杯|庆祝|好开心|太好啦|hi\b|hello\b)|哈哈|笑死|开玩笑|[😂🤣😹]/
const contextual =
  /(?:[「“『]|^>|https?:|引用|原话|更正|纠正|澄清|补充|另一个|反过来|反例|实测|复现结果(?:显示|表明|是)|除了|还有一点|验证过|独立(?:算|验证|复核|测试|测|确认)|我(?:再|也|刚|自己|重新)(?:跑|算|复核|试|测|验)|证据|来源|根据|置信区间|新发现|进一步|我刚|我重新|我已|我来|我会|我去|我明天|我待会|我准备|我刚刚|我已经|我打算|我正在|我负责|已完成|已经完成|另外|顺便|我同意|我赞同|我也觉得|有道理|说得对|我支持|不同意|不赞同|恰恰相反|并非|并不|不在于|但是|然而|不过|而是|我反对|如果|假如|除非|^确实|^同意|^赞同|^没错|^对[，,。!！ ]|\b(?:agree|disagree|verified|evidence|correction|however|if)\b)/i
function comparable(t, draft = false) {
  if (letters(t).length < 10 || social.test(t)) return false
  if (/[?？]/.test(t) && !/^(?:要不|咱们|建议|不如)/.test(t)) return false
  return !(draft && contextual.test(t))
}
const contrast = [
  [/不足|不够|太少|太小|偏小|缺少|欠缺|不充分|不充足|未达|不支持/, /足够|充分|充足|充裕|够用|很大|太多|过多/],
  [
    /降低|变小|下降|减小|调小|缩短|减少|收缩|缩小|下调|下跌|更少|decreas|smaller/,
    /升高|增加|提高|增大|调大|拉长|扩大|增长|上升|上涨|上调|更多|increas|larger/,
  ],
  [/慢|卡顿|延后|推迟|晚于/, /快|流畅|提前|早于/],
  [/便宜|低廉|更低|偏低|太低/, /昂贵|贵了|更高|偏高|太高/],
  [/反对|不赞成|不合适|没必要|不应该|不建议|别在|不宜|不太好/, /赞成|合适|有必要|应该|建议|推荐|最好|还是/],
  [
    /失败|错误|无效|反对|有害|拒绝|不可行|无关|负相关|无影响|不合适|无用|不显著|不可靠|不安全|不成立|不正确|不能|不允许|没有改善|未通过|禁止|不推荐|不建议|不需要|不应该|无需|无法|不可以|不适合|不要|并不|无须|\b(?:no|not|never|false|invalid|fails?)\b/,
    /成功|正确|有效|支持|有益|接受|可行|相关|正相关|有影响|合适|有用|显著|可靠|安全|成立|能|允许|改善|通过|推荐|建议|需要|应该|会|可以|适合|\b(?:true|valid|works?)\b/,
  ],
]
const quantities = text => {
  const value = text.replace(/星期|礼拜/g, '周').replace(/周天/g, '周日')
  const tokens =
    value.match(
      /[-+]?\d+(?:\.\d+)?%?|[零一二三四五六七八九十百千万两〇]+(?=点|时|分|秒|年|月|日|号|周|组|人|次|个|成|米|倍|元|度|天|样本)|周[一二三四五六日]/g,
    ) || []
  return [...new Set(tokens)].join('/')
}
function changedSlot(a, b) {
  // A near-copy with a short changed predicate or fact is particularly risky.
  // High cosine similarity alone cannot distinguish a correction.
  const x = letters(canonical(a)),
    y = letters(canonical(b))
  const n = Math.min(x.length, y.length)
  if (x === y || n < 9) return false
  let first = 0,
    last = 0
  while (first < n && x[first] === y[first]) first++
  while (last < n - first && x.at(-1 - last) === y.at(-1 - last)) last++
  const left = x.slice(first, x.length - last),
    right = y.slice(first, y.length - last)
  if ((first + last) / n < 0.68) return false
  if (/(?:没|无|不|非|未|拒|别|禁止)/.test(left + right)) return true
  return !!left && !!right && Math.max(left.length, right.length) <= 4
}
function incompatible(a, b) {
  const x = quantities(a),
    y = quantities(b)
  if (x !== y && ((x && y) || !/^([一两])$/.test(x || y))) return true
  if (changedSlot(a, b)) return true
  // Additional evidence or a change from a proposal to an action can be
  // valuable even when an encoder mostly sees the original assertion.
  if (
    b.length >= a.length * 1.35 &&
    (/具体|分别|例如|比如|计算|表明|理由|实验|来源|结果|推导|证实|相关性/.test(b) ||
      (/因为|由于/.test(b) && !/因为|由于|导致|造成/.test(a)))
  )
    return true
  if (
    /再(?:去|来)|去问|来查|去查|去做|来做|跑了一遍|检查过|这就|刚刚|已(?:经)?(?:开始|跑|做|测|备份|尝试|发|修改|更新|提交|验证|确认)/.test(
      b,
    )
  )
    return true
  for (const [left, right] of contrast) {
    // A negated predicate often contains its positive substring.
    const x = left.test(a) ? -1 : right.test(a) ? 1 : 0
    const y = left.test(b) ? -1 : right.test(b) ? 1 : 0
    if (x * y < 0) return true
  }
  const negate = t =>
    /(?:并不|并没|未能|没有达到|未达到|没有证明|未证明|未显示|没发现|未发现|别在|不能证明|毫无|禁止|不能|不可|没有必要|没必要(?!每次)|别再|不再|不要|无效|不对|不应|不算|未必|不是|不建议|不支持|无须|不成立|不需要|不一定|不愿|不想|不能够|不值得|\b(?:not|never|no)\b)/i.test(
      t,
    )
  return negate(a) !== negate(b)
}
const published = new WeakMap()
function cacheFor(scope) {
  if (!scope) return null
  if (!published.has(scope)) published.set(scope, new Map())
  return published.get(scope)
}

async function vectors(text, input, rows, encode, scope) {
  const cache = cacheFor(scope)
  // Compare both the original wording and the lightly normalized wording.
  // Cache keys are SQLite AUTOINCREMENT message IDs in this Store, never drafts.
  const values = new Map(),
    needed = new Map()
  const add = (key, body) => {
    if (cache?.has(key)) values.set(key, cache.get(key))
    else needed.set(key, body)
  }
  add('draft', text)
  if (input !== text) add('raw', input)
  for (const row of rows) {
    add(row.seq, row.form)
    if (row.input !== row.form) add('raw:' + row.seq, row.input)
  }
  const items = [...needed]
  const data = await encode(items.map(([, body]) => body))
  for (const [i, [key]] of items.entries()) {
    values.set(key, data[i])
    if (cache && key !== 'draft' && key !== 'raw') {
      if (cache.size >= 224) cache.delete(cache.keys().next().value)
      cache.set(key, data[i])
    }
  }
  return rows.map(row =>
    Math.max(
      dot(values.get('draft'), values.get(row.seq)),
      dot(values.get('raw') ?? values.get('draft'), values.get('raw:' + row.seq) ?? values.get(row.seq)),
    ),
  )
}
export async function compareText(
  draft,
  rows,
  { signal, encode = embed, scope, timeout = thresholds.timeout, quote } = {},
) {
  const input = tidy(draft)
  if (quote || !comparable(input, true)) return {}
  const candidates = []
  for (const row of rows) {
    const other = tidy(row.body)
    if (!row.quote && comparable(other) && !incompatible(other, input))
      candidates.push({ ...row, input: other.slice(0, 320), form: canonical(other).slice(0, 320) })
  }
  if (!candidates.length) return {}
  const text = canonical(input).slice(0, 320)
  let via = 'BGE',
    scores,
    timer,
    stop
  signal?.throwIfAborted()
  try {
    if (!encode) throw Error()
    const limit = new Promise((_, reject) => {
      stop = () => reject(Error())
      timer = setTimeout(stop, timeout)
      signal?.addEventListener('abort', stop, { once: true })
    })
    scores = await Promise.race([vectors(text, input.slice(0, 320), candidates, encode, scope), limit])
  } catch {
    signal?.throwIfAborted()
    via = '字面'
    scores = candidates.map(row => (letters(row.form) === letters(text) ? 1 : 0))
  } finally {
    clearTimeout(timer)
    if (stop) signal?.removeEventListener('abort', stop)
  }
  let best
  for (const [i, row] of candidates.entries()) {
    const score = Math.min(1, scores[i])
    if (score >= (row.fresh ? thresholds.fresh : thresholds.seen) && (!best || score > best.score))
      best = { seq: row.seq, score, author: row.sender, body: row.body.slice(0, 180) }
  }
  return { via, match: best }
}
