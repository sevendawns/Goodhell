// Only public text can qualify. Never exempt other tools, working notes,
// attachments or quotations on the basis of a phrase they happen to contain.
import { usable } from './book.mjs'
import { noMemory, privateMaterial } from '../social.mjs'

export const publicTextHint =
  '这段内容与私人往来中的原文重合，未公开。若是你本人在本群事先拟好、打算公开的短句，可单独发送原句，不附带私聊、姓名、时间、引用或其他说明。否则请保密。'

const forbidPublication = /(?:别|不要|不许|不能|禁止|不得|暂不|勿)(?:公开|发布|公布|揭晓|宣布|展示)/u
function intended(point, text) {
  // Older checkpoints can have a named value and an explicit plan to
  // publish that value. Never designate a whole working note as public.
  const matches = (point.conditions || '').matchAll(
    /(?:^|[\n。；;])\s*([\p{L}\p{N}]{2,24})\s*[:：]\s*[「“『"]([^」”』"\n]{1,96})[」”』"]/gu,
  )
  for (const [, label, value] of matches) {
    if (value !== text || privateMaterial(label)) continue
    const plan = point.next || ''
    if (forbidPublication.test(plan) || forbidPublication.test(point.conditions)) continue
    if (label === '待公开') return true
    for (const verb of ['公开', '发布', '公布', '揭晓', '宣布', '展示']) {
      for (let i = 0; i <= label.length - 2; i++) if (plan.includes(verb + label.slice(i))) return true
    }
  }
  return false
}

function independent(s, turn, room) {
  // Correspondence may arrive while the author is still writing. Verify
  // that it was not among this action's inputs, including later tool reads.
  if (s.one("SELECT 1 FROM ctx_inputs WHERE turn=? AND kind IN ('origin','mail','letter') LIMIT 1", turn))
    return false
  const frames = s.all('SELECT loaded FROM ctx_frames WHERE turn=?', turn)
  return (
    frames.length > 0 &&
    frames.every(({ loaded }) => {
      const a = JSON.parse(loaded)
      return (
        !a.linked &&
        !a.peers?.length &&
        [...(a.experiences || []), ...(a.recalled || [])].every(x => x.kind === 'group' && x.room === room)
      )
    })
  )
}

// Verify the same membership epoch, the actor's public receipt, an immutable
// same-action checkpoint and its permissions. No time window or game rules.
export function authoredPublicText(s, group, actor, raw) {
  if (group?.kind !== 'group' || !group.members.includes(actor) || typeof raw !== 'string') return false
  const text = raw.trim()
  if (
    !text ||
    text.length > 96 ||
    /[\r\n@＠:：\p{C}]|https?:|[0-9]{7}|私聊|API[ _-]?key|sk-|password|token/iu.test(text) ||
    privateMaterial(text) ||
    noMemory(text)
  )
    return false
  const joined = group.joined[actor]
  const disabled = s.disabledTools(actor)
  if (
    [
      'send_message',
      'read_group_history',
      'get_working_memory',
      'load_checkpoint',
      'update_working_memory',
    ].some(x => disabled.includes(x))
  )
    return false
  const matches = s.all(
    `SELECT t.id turn,t.task,p.body,p.created,p.through
       FROM ctx_turns t JOIN ctx_points p ON p.turn=t.id AND p.task=t.task
       WHERE t.room=? AND t.actor=? AND t.joined=? AND t.ended IS NOT NULL
       AND t.protected=0 AND t.external=0 AND t.event NOT IN ('private','direct')
       AND instr(p.body,?)>0 ORDER BY p.id`,
    group.id,
    actor,
    joined,
    text,
  )
  for (const row of matches) {
    const point = JSON.parse(row.body)
    if (!intended(point, text) || !point.messages?.length) continue
    const task = s.one('SELECT * FROM ctx_tasks WHERE id=?', row.task)
    if (
      !task ||
      task.project ||
      task.external ||
      ['archived', 'abandoned', 'terminated', 'paused'].includes(task.state) ||
      !usable(s, { room: group.id, actor, joined }, task) ||
      !independent(s, row.turn, group.id)
    )
      continue
    const current = JSON.parse(task.body)
    if (current.conditions !== point.conditions || forbidPublication.test(current.next || '')) continue
    const receipts = s.all(
      "SELECT result FROM ctx_ops WHERE turn=? AND task=? AND id<=? AND tool='send_message' AND state='ok' AND result!='' AND ended<=?",
      row.turn,
      row.task,
      row.through,
      row.created,
    )
    for (const receipt of receipts) {
      const { sent, seq, text: body } = JSON.parse(receipt.result)
      if (!sent || !point.messages.includes(seq) || seq <= joined) continue
      const m = s.message(group.id, seq)
      if (
        !m ||
        m.sender !== actor ||
        m.event ||
        !m.body ||
        m.body !== body ||
        m.created > row.created ||
        noMemory(body) ||
        privateMaterial(body)
      )
        continue
      // A later checkpoint cannot be used to claim a phrase previously
      // received in private. No transcript or correspondent leaves SQLite.
      if (
        s.one(
          'SELECT 1 FROM messages WHERE room=? AND seq<? AND instr(lower(body),lower(?))>0 LIMIT 1',
          'dm_' + actor,
          seq,
          text,
        ) ||
        s.one(
          'SELECT 1 FROM agent_mail WHERE (recipient=? OR sender=?) AND created<=? AND instr(lower(body),lower(?))>0 LIMIT 1',
          actor,
          actor,
          m.created,
          text,
        )
      )
        continue
      return true
    }
  }
  return false
}
