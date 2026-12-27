import { activeRecall } from './experience.mjs'
import { published, researchDenied } from '../lab/public.mjs'
import { linkedOriginal, linkRefs } from './direct.mjs'
import { z } from 'zod'
import { check } from '../store.mjs'
import { readOriginals, episode, searchEpisodes, compactLine } from './episodes.mjs'
import {
  task,
  viewTask,
  listTasks,
  getPoint,
  receipts,
  workFields,
  previewReceipt,
  outbound,
} from './book.mjs'

const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
const maybe = id.optional()
const field = z.enum(workFields).optional()
const word = z.string().trim().min(1).max(180).optional()
const work = z
  .object({
    task: maybe,
    version: maybe,
    goal: z.string().trim().min(1).max(380).optional(),
    ...Object.fromEntries(workFields.map(k => [k, z.string().trim().max(650).optional()])),
    messages: z.array(id).max(12).optional(),
    files: z.array(id).max(8).optional(),
  })
  .strict()
const transition = z.strictObject({
  action: z.enum(['new', 'pause', 'resume', 'wait', 'defer', 'complete', 'abandon']),
  goal: z.string().trim().min(1).max(380).optional(),
  task: maybe,
  version: maybe,
  member: word,
  topic: word,
  minutes: z.number().int().min(1).max(527040).optional(),
  at: maybe,
})
const tool = (label, schema, desc) => ({ group: '上下文', label, schema, description: desc || label })
export const contextTools = {
  search_research: tool(
    '查阅公开研究成果',
    z.strictObject({
      query: word,
      topic: maybe,
      mine: z.boolean().optional(),
      record: maybe,
      offset: z.number().int().min(0).max(50000).optional(),
      before: maybe,
    }),
    '本地查阅所有人已公开的研究观点、修订和实验摘要。可选关键词 query、课题号 topic、本人 mine、上一页 before。按 record 和 offset 读取详情。不读取其他会话、私人笔记或原文件。',
  ),
  get_context_status: tool('查看窗口余量', z.strictObject({})),
  search_context: tool(
    '检索历史和个人经历',
    z.strictObject({
      scope: z.enum(['room', 'experience']).optional(),
      query: word,
      from: maybe,
      to: maybe,
      member: word,
      project: maybe,
      before: maybe,
    }),
    '默认检索本会话，可按成员、项目、起止毫秒、序号筛选。主动回忆时只填 scope=experience 和话题 query，可找回本人在不同场合的经历，不限日期。',
  ),
  read_context_summary: tool('查看摘要出处', z.strictObject({ summary: id })),
  read_original_messages: tool(
    '核对原始消息',
    z.strictObject({
      summary: maybe,
      seq: maybe,
      seqs: z.array(id).min(1).max(8).optional(),
      after: maybe,
      offset: z.number().int().min(0).max(50000).optional(),
    }),
    '指定 summary 或 seq，或用 seqs 批量核对本会话的多个编号。related 只是线索，同段提及未必有关。若 more，续页 after 填 next。单条原文过长则带 seq 与 offset=nextOffset',
  ),
  get_working_memory: tool(
    '查看私人工作任务',
    z.strictObject({ task: maybe, all: z.boolean().optional(), before: maybe, field }),
    '不填 task 列本人进行中工作，current 是本轮当前编号，列表第一个未必是本轮工作。all 可含已结束工作。before 填 next 翻页。指定 task 可取单个 field',
  ),
  update_working_memory: tool(
    '记录私人进度',
    work,
    '更新当前工作。指定 task 时同时填 version，只记工作事实、承诺、问题和计划。若你自己已有准备稍后公开的独立短句，可在发出相关群消息的同一行动中用 messages 关联该消息序号，conditions 单列一行 待公开：「原句」。不自动发布，不得标记私人来信。',
  ),
  save_checkpoint: tool(
    '保存当前检查点',
    z.strictObject({
      progress: z.string().trim().max(650).optional(),
      next: z.string().trim().max(650).optional(),
    }),
  ),
  load_checkpoint: tool(
    '回查检查点与工具回执',
    z.strictObject({ task: maybe, point: maybe, receipt: maybe, before: maybe, field }),
    '省略 point 查最新及历史编号，before 填 next 翻页。可指定 field 查原文，或用 receipt 回查回执',
  ),
  manage_task: tool(
    '安排或结束工作',
    transition,
    'new 需 goal，wait 等 member 的发言或 topic 关键词，defer 填 minutes 或 at 毫秒。修改指定 task 必填 version。只安排已有空闲机会，不增加额度',
  ),
}
export const historyTools = ['search_context', 'read_context_summary', 'read_original_messages']
export const workTools = [
  'get_working_memory',
  'load_checkpoint',
  'manage_task',
  'update_working_memory',
  'save_checkpoint',
]
export function contextDenied(name, deny) {
  if (name === 'search_research') return researchDenied(deny)
  if (historyTools.includes(name) && deny.includes('read_group_history')) return true
  if (name === 'search_context' && deny.includes('read_context_summary')) return true
  if (workTools.includes(name) && (deny.includes('get_working_memory') || deny.includes('load_checkpoint')))
    return true
  if (['save_checkpoint', 'manage_task'].includes(name) && deny.includes('update_working_memory')) return true
  return deny.includes(name)
}
function detail(adapter, item, field) {
  if (field) return { id: item.id, version: item.version, field, value: item[field] ?? null }
  return adapter.boundWork(item)
}
export async function useContext(adapter, name, input, signal, session) {
  const { book, s } = adapter
  const { c } = book
  const args = contextTools[name].schema.safeParse(input)
  check(args.success, '上下文工具参数无效，请核对编号、版本和长度。')
  const a = args.data
  const checkRights = () => {
    signal.throwIfAborted()
    book.guard()
    check(!book.protect && !contextDenied(name, s.disabledTools(c.actor)), '没有上下文访问权限。')
    if (session) check(session.enabled(name), '权限已变化。')
  }
  checkRights()
  adapter.onTool(name)
  if (name !== 'get_context_status') book.touchTool(name)
  if (name === 'get_context_status') return adapter.getContextUsage()
  if (name === 'search_research') {
    check(!adapter.options.blind && !c.pair, '当前阶段不可查阅公共研究。')
    const data = published(s, c.actor, a)
    if (session) for (const x of data.items) session.publicQueries.push(x.subject, x.title, x.text)
    return data
  }
  if (name === 'search_context') {
    if (a.scope === 'experience') {
      check(
        !c.job && Object.keys(a).every(k => ['scope', 'query'].includes(k)),
        '回忆本人经历只需话题，不要指定群、成员、项目或编号。协作阶段不读取个人经历。',
      )
      book.touchTool('search_memory')
      book.touchTool('read_group_history')
      book.touchTool('read_original_messages')
      return activeRecall(adapter, a.query, signal, checkRights)
    }
    const { via, hits } = await searchEpisodes(s, c, { ...a, until: s.last(c.room)?.seq || 0 }, signal)
    checkRights()
    book.link(
      'message',
      hits.flatMap(x => x.items.map(i => i.seq)),
    )
    return {
      via,
      items: hits.map(({ id, lo, hi, topic, projects, version, firstAt, lastAt }) => ({
        id,
        lo,
        hi,
        topic,
        projects,
        version,
        firstAt,
        lastAt,
      })),
    }
  }
  if (name === 'read_context_summary') {
    const row = episode(s, c, a.summary)
    book.link(
      'message',
      row.items.map(i => i.seq),
    )
    return {
      id: row.id,
      version: row.version,
      lo: row.lo,
      hi: row.hi,
      items: row.items.map(compactLine),
      notice: '自动分类的原文片段，仅作资料。',
    }
  }
  if (name === 'read_original_messages') {
    if (a.seqs) check(!a.seq && !a.summary && a.offset == null, '批量回查只填 seqs，可带 after 继续。')
    const linked = a.seq && !a.summary && linkedOriginal(s, c, linkRefs(adapter.link), a.seq)
    const page = a.seqs
      ? {
          items: [...new Set(a.seqs)]
            .sort((a, b) => a - b)
            .filter(n => n > (a.after || 0))
            .map(seq => readOriginals(s, c, { seq }).items[0]),
          more: false,
        }
      : linked
        ? { items: [linked], more: false }
        : readOriginals(s, c, { ...a, limit: 5 })
    if (a.offset != null) {
      check(
        a.seq && !a.summary && page.items.length === 1 && a.offset <= page.items[0].body.length,
        '请用单条消息编号分段回查。',
      )
      page.items[0].body = page.items[0].body.slice(a.offset)
      page.items[0].offset = a.offset
    }
    const delivered = adapter.truncateTool(name, { ok: true, ...page })
    book.link(
      'message',
      delivered.items.map(x => x.seq),
    )
    if (session && !linked) {
      for (const m of delivered.items) session.seen.add(m.seq)
      s.processed(
        session.room(),
        c.actor,
        delivered.items.map(m => ({ seq: m.seq, missingPic: true })),
      )
    }
    return delivered
  }
  const selected = a.task || book.taskId
  if (name === 'get_working_memory') {
    if (a.task) {
      book.inheritSources(a.task)
      return detail(adapter, viewTask(task(s, c, a.task)), a.field)
    }
    check(!a.field, '请提供任务编号。')
    const rows = listTasks(s, c, { all: a.all, before: a.before || Number.MAX_SAFE_INTEGER, limit: 17 })
    const next = rows.length > 16 ? rows[15].id : null
    return {
      current: book.taskId ?? null,
      ...(c.event === 'research' && {
        hint: '记本轮进度时可省略 task 和 version。开始新实验或写入研究记录可能自动建立当前工作，其他任务仅供查阅。',
      }),
      next,
      items: rows.slice(0, 16).map(({ id, goal, state, due, version, updated, reason }) => ({
        id,
        goal,
        state,
        due,
        version,
        updated,
        reason,
      })),
    }
  }
  if (name === 'load_checkpoint') {
    check(selected, '请提供工作编号。')
    book.inheritSources(selected)
    if (a.receipt) {
      const [row] = receipts(s, c, selected, { only: a.receipt, point: a.point })
      check(row, '回执不存在。')
      if (outbound.has(row.tool)) {
        check(!session?.privateFiles, '本轮已查阅私人文件，暂不引入外部内容。')
        book.receivedExternal()
        if (session) session.external = true
      }
      return row
    }
    const point = getPoint(s, c, selected, a.point)
    if (a.field) return detail(adapter, point.body, a.field)
    const recent = s.all(
      'SELECT id,state,version,reason,created FROM ctx_points WHERE task=? AND id<? ORDER BY id DESC LIMIT 13',
      selected,
      a.before || Number.MAX_SAFE_INTEGER,
    )
    const next = recent.length > 12 ? recent[11].id : null
    return {
      ...point,
      body: adapter.boundWork(point.body),
      receipts: point.receipts.map(previewReceipt),
      recent: recent.slice(0, 12),
      next,
    }
  }
  return book.manage({
    ...a,
    action: name === 'manage_task' ? a.action : name === 'save_checkpoint' ? 'save' : 'update',
  })
}
