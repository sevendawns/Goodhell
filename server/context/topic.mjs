// A reply relationship can disambiguate an otherwise content-free "and then?".
// A new subject is ranked independently, even if a different group was just open.
export const norm = v =>
  String(v ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '')
const personalReference =
  /上次|上回|那回|那次|以前|之前|还记得|记不记得|最早|当时|记得|说过|聊过|第一次|原来|那年|那天|答应|约定|想起来|过去|回忆|曾经|你提到|后来|去年|昨天|前天|几个月|前些/
export function topic(raw = '') {
  const text = String(raw)
    .replace(/[@＠][^\s，,。？！!?、：:]{1,30}[\s，,。？！!?、：:]+/g, ' ')
    .replace(/\[(?:附图|图片|新图片)[^\]]{0,42}\]/g, ' ')
    .trim()
    .slice(0, 420)
  const key = norm(text)
  const casual =
    !key ||
    /^(?:你好|早上好|早安|早|嗨|今天好吗|最近好吗|今天怎么样|下午好|晚上好|中午好|中午好呀|好久不见|周末愉快|在不在|在不|晚安|拜拜|先这样|大家好|辛苦啦|谢谢|hello|hi|哈哈+|哈哈哈|嘿嘿|嗯+|ok|好哒|好呀|在吗|吃了吗|收到)[呀啊啦哦嘛哈呢哟]*$/i.test(
      key,
    )
  const reference = personalReference.test(key)
  const group = /群里|刚才群|群聊|哪个群|在群|某个群|群中|群内|群上|群那/.test(key)
  const reply =
    !casual &&
    (/^(?:对啦?|错啦?|答对|答错|猜对|猜错|不对|不中|正确|错误|恭喜|我猜|再来|再试|再检查|再核|再看|再确认|我收到|已收到|收到啦|请继续|继续|接着|再说|详细说|展开|为什么呢|真的吗|然后呢|还有呢|还有一次|还有两次|所以呢|为啥|为什么|这条|刚才|刚刚|还是不对|进展|下一步|那句|那个呢|怎么样了|你怎么看|第[一二三四五六七八九十\d]+次|可以了|下一轮)/.test(
      key,
    ) ||
      /(?:刚才|刚刚|结果呢|进展|最后那|复核过|核对过|回音|后续呢|收到.{0,3}吗|私信给我|私聊.{0,4}反馈)/.test(
        key,
      ) ||
      /^\s*\d+\s*[/／]\s*\d+/.test(text) ||
      (group && /刚|那|上一|最后/.test(key)))
  // Strip common recall phrasing from lexical scoring; keep the original
  // utterance available to the semantic encoder.
  const focus = key
    .replace(
      /你还记得吗|记不记得|你还记得|还记得|有没有人|有没有谁|上一次|你记得|还记不记得|回忆一下|帮我想想|想起来了|能不能|能否|请问|在群里|群聊里|前几天|那时候|告诉我|上回|上次|之前|以前|那次|我们|咱们|那天|当时|刚刚|刚才|你们|大家|说过|聊过|提过|说的|到底|那个|这个|几个|记得|是不是|怎么样|是什么|什么|哪里|哪个|怎么|后来|一下|继续|接着|最近/g,
      '',
    )
    .replace(/[呢呀啊哦啦的吧吗了]+$/, '')
  return { text, key, focus, reference, group, reply, casual }
}

export function liveThread(s, c, anchor, body = '', hint) {
  if (!anchor) return false
  const event = s.message(c.room, c.anchor)
  if (!event) return false
  if (event.seq === anchor || event.quote === anchor) return true
  const cue = hint || topic(event.body)
  if (cue.casual || !cue.text) return false
  const linked = s.message(c.room, anchor)
  if (!linked) return false
  const count = s.one(
    'SELECT count(*) n FROM (SELECT 1 FROM messages WHERE room=? AND seq>? AND seq<=? LIMIT 18)',
    c.room,
    anchor,
    c.anchor,
  ).n
  if (count > 16) return false
  if (cue.reply) return true
  if (cue.focus.length >= 2 && (norm(linked.body).includes(cue.focus) || norm(body).includes(cue.focus)))
    return true
  // When the current event is itself a continuation by one of the speakers,
  // use their actual public reply chain instead of an arbitrary elapsed time.
  return (
    count <= 6 &&
    ((event.quote && event.quote >= anchor) ||
      (event.sender !== 'me' &&
        /结果|答案|反馈|提交|确认|私发|私信|私聊|公布|交了|发给|收到|发过|等你/.test(event.body)))
  )
}
