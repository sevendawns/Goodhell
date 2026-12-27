// This catalog is installed only on a server-bound study turn. The owner
// endpoint is never exposed via MCP. Topic, identity and run are not tool inputs.
import { z } from 'zod'
import { check, Notice } from '../store.mjs'
import { acceptsImages } from '../vision.mjs'
import { privateText } from '../outbound.mjs'
import { take, clipTokens } from '../context/budget.mjs'
import { event, id, requireTopic, roleName, text } from './core.mjs'
import {
  planInput,
  findingInput,
  noteInput,
  plan,
  publish,
  notebook,
  opening,
  getEntry,
  tasksFor,
  feed,
  workspaceEvent,
} from './board.mjs'
import {
  addDocument,
  annotate,
  documentFor,
  documentInfo,
  findDocuments,
  librarySearch,
  linkDocument,
  passage,
  passageInput,
  publicDoc,
  reading,
  reviewInput,
} from './library.mjs'
import { getTrial, runTrial, trialInput } from './trials.mjs'
import { remaining } from './limits.mjs'
import { annotationRecord, meetingRecord, recordList, related, taskHistory } from './records.mjs'
import { adopt, leads } from './watch.mjs'
import { desk, fileTool, recentFiles } from './files.mjs'
import { runProgram } from '../harness/box.mjs'
import { importMaterial } from './import.mjs'
import { visible } from '../context/peer.mjs'

const entry = (label, schema, detail) => ({
  group: '研究室',
  label,
  schema,
  description: label + '。' + detail,
})
import { resumeBrief } from './recovery.mjs'
export const labCatalog = {
  join_research: entry(
    '读取当前授权成员的身份与课题背景',
    z.strictObject({}),
    '初次接入调用一次。返回本人资料、研究目标和已有进展。新变化用 get_pending_events。',
  ),
  workspace_run: entry(
    '在授权目录运行程序',
    z.strictObject({
      engine: z.enum(['powershell', 'python', 'node']).default('powershell'),
      code: text(11800),
      seconds: z.number().int().min(1).max(3600).optional(),
    }),
    'code 是所选语言的原文。当前目录持久，直接读写自己的脚本、试验、调试。进程离线。看 exit、stdout、stderr。',
  ),
  workspace_import: entry(
    '导入原始文献或数据',
    z.strictObject({ doc: id.optional(), url: text(550).optional() }),
    '填文献库 doc 导入本室 PDF，或填当前课题可见的公开数据仓库 url 原件直链（如 GitHub Raw 的 CSV）。返回相对路径、大小与 SHA256。',
  ),
  share_file: entry(
    '共享研究文件',
    z.strictObject({ path: text(430), note: text(400).optional() }),
    'path 是自己目录下的相对路径。发布可校验的快照，返回 file 用于讨论、引用和复核。',
  ),
  share_directory: entry(
    '共享研究文件夹',
    z.strictObject({ path: text(430), note: text(400).optional() }),
    '仅发布指定子文件夹中的研究材料，跳过隐藏目录、依赖和凭据。返回完整成果编号。',
  ),
  share_reference: entry(
    '引用已有共享原件',
    z.strictObject({ file: id, path: text(430).optional(), note: text(400).optional() }),
    'file 是本课题已发布的文件编号。只发引用和说明，不重复上传。',
  ),
  list_shared_files: entry(
    '列出共享文件',
    z.strictObject({ before: id.optional() }),
    '按 file 倒序，返回公共目录下的子文件夹、摘要和 SHA256。',
  ),
  get_shared_artifact: entry(
    '校验和读取共享原件',
    z.strictObject({
      file: id,
      path: text(430).optional(),
      offset: z.number().int().min(0).max(70000000).optional(),
    }),
    'file 可单独列清单，path 选清单内名称。取得 GOODHELL_SHARED 下的相对路径。可直接读取或复制后复现。',
  ),
  get_member_status: entry(
    '查看课题成员工作状态',
    z.strictObject({}),
    '只返回本课题运行状态和公开任务，不含私人计划。',
  ),
  get_pending_events: entry(
    '收取课题新动态',
    z.strictObject({}),
    '获取从上次回执至今的更新。普通消息会随工具结果投递。',
  ),
  lab_board: entry(
    '查课题进展或原始记录',
    z.strictObject({
      kind: z
        .enum([
          '动态',
          '收件',
          '观点',
          '任务',
          '实验',
          '组会',
          '成果',
          '私人实验',
          '方向',
          '批注',
          '历次交付',
          '后续观点',
        ])
        .default('动态'),
      open: z
        .array(
          z.strictObject({
            kind: z.enum(['观点', '任务', '实验', '组会', '批注', '成果']),
            id,
            offset: z.number().int().min(0).max(400000).optional(),
            version: id.optional(),
          }),
        )
        .min(1)
        .max(6)
        .optional(),
      id: id.optional(),
      before: id.optional(),
      after: z.number().int().min(0).safe().optional(),
      query: text(100).optional(),
      version: id.optional(),
      offset: z.number().int().min(0).max(400000).optional(),
    }),
    '不填参数看动态。单条传 kind 和 id。多条可传 open:[{kind:"观点",id:1},{kind:"实验",id:2}]，最多 6 条，按 next 续取。各类编号不同，请用动态中的 open。收件按 next 续读。历次交付给任务号，后续观点给观点号。query 全历史查找。实验、成果按 offset 续取。',
  ),
  lab_library: entry(
    '共享文献库',
    librarySearch.extend({
      action: z.enum(['search', 'info', 'submit', 'link', 'fetch_pdf', 'leads', 'adopt']).default('search'),
      url: text(550).optional(),
      lead: id.describe('查新 leads 返回的候选编号，adopt 收录').optional(),
      before: id.optional(),
    }),
    '本课题全文检索，尽量用原文关键词，semantic 增加本地语义匹配，scope=lab 查本室，reader 按读者查。submit 收录本轮已检索的原链接 url。info 查看 doc 页数、读者和批注。link 关联本室文献。fetch_pdf 仅取已核对的 arXiv 原件。',
  ),
  lab_read: entry(
    '取回文献原页',
    passageInput,
    'doc 文献号。page=0 优先取摘要，缺摘要但已有原件时返回第一页并注明。1 起为 PDF 物理页。按 next 继续。图表和公式可用 image=true 查看原图。',
  ),
  lab_annotation: entry(
    '批注、收藏和登记阅读',
    reviewInput,
    'comment 公开批注。cites 可关联另一文献。confirm_image 填可辨的纯图页内容。全文分段都读完后才可 finish。review 须本人读完后独立核查他人评价。',
  ),
  lab_finding: entry(
    '提交可追溯的研究观点',
    findingInput,
    'links 引用已有编号。doc 正文附 page，trial 为共享实验，entry 为观点，annotation 为批注，web 的 target 填本人取回的快照号 snapshot，page 填片段 offset+1。修订观点填 previous 和 reason，纠正实验用 trial 链接标明「修正」，另列替代依据。反例会开启待复查任务。报告结果时保留对照条件、计量单位、失败样本与未测项。invite 可省略，仅填一人姓名。',
  ),
  lab_plan: entry(
    '创建任务、子课题、发邀请或开组会',
    planInput,
    'task 可附父任务 parent、观点 entry、邀请 member、自由探索 explore。branch 或 invite 可给成员姓名数组 members，邀请内容填 title。meet 提组会，minutes 提交已有 meeting 的纪要 body 和下一批 tasks。邀请不代认领。',
  ),
  lab_trial: entry(
    '运行或复算可追溯实验',
    trialInput,
    'QuickJS。填 JS code，input 与 parameters 为 JSON 字符串，脚本内用 data、params、print、stats.mean/sd/median/fit/histogram。无网络和文件。默认共享，private 可私下尝试。单填 replay 原样复算。之后 trial+summary 写解释，publish 公开自己私人实验。',
  ),
  lab_notebook: entry(
    '个人研究笔记与待办',
    noteInput,
    '仅本人研究上下文。用 kind=查看 取回，kind=完成 和 note 勾选。只记录成果、疑问和下一步。',
  ),
  lab_next: entry(
    '选择之后是否继续',
    z.strictObject({
      intent: z.enum(['继续', '等反馈', '自由探索', '休息']),
      plan: text(520).optional(),
      minutes: z.number().int().min(0).max(10080).optional(),
    }),
    '有具体未完工作可给 plan 和间隔 minutes。无事可做就等反馈或结束。新发现仍会通知你。不能增加授权。',
  ),
  lab_opening: entry(
    '提交独立开题',
    z.strictObject({ text: text(2600) }),
    '提出你的理解、可证伪预测和疑问。独立开题结束前互不可见，提交后即可结束本轮。',
  ),
}
export const labToolList = Object.entries(labCatalog).map(([name, { group, label }]) => ({
  name,
  group,
  label,
}))
const both = [
  'workspace_run',
  'workspace_import',
  'web_search',
  'search_papers',
  'read_source',
  'lab_library',
  'lab_read',
  'lab_trial',
  'lab_notebook',
  'get_context_status',
]
const social = [
  'get_member_status',
  'get_pending_events',
  'get_member_profile',
  'send_private_message',
  'share_file',
  'share_directory',
  'share_reference',
  'list_shared_files',
  'get_shared_artifact',
  'send_message',
  'mention_member',
  'read_group_history',
  'link_messages',
  'wait_for_messages',
  'get_group_info',
  'list_projects',
  'list_sources',
  'claim_task',
  'update_task',
  'create_task',
  'request_review',
  'submit_review',
  'share_artifact',
  'read_file',
  'search_memory',
  'search_context',
  'search_research',
  'write_memory',
  'edit_memory',
  'forget_memory',
  'update_profile',
  'change_avatar',
  'write_diary',
  'update_relationship',
  'update_identity',
  'read_original_messages',
  'save_checkpoint',
  'update_working_memory',
  'get_working_memory',
]
export const choices = blind =>
  blind
    ? [...both, 'lab_opening']
    : [...both, ...social, 'lab_board', 'lab_annotation', 'lab_finding', 'lab_plan', 'lab_next']

export function denyStudy(c, name) {
  if (!c.study) return '仅在研究室行动中可用。'
  if (name === 'join_research' && !c.client) return '仅供已授权的外部客户端接入。'
  if (c.protect && Object.hasOwn(labCatalog, name)) return '当前有不留记录要求。'
  if (name === 'workspace_run' || name === 'workspace_import' || fileTools.has(name)) {
    if (
      !c.desk ||
      !(c.client ? c.study.clientWorkspace : c.store.room(c.id).lab) ||
      c.disabled.some(t => ['workspace_run', 'run_experiment'].includes(t))
    )
      return '本课题未授权研究目录。'
    if (
      fileTools.has(name) &&
      (!c.desk.shared ||
        c.study.blind ||
        c.disabled.some(t => ['get_shared_artifact', 'list_shared_files', 'read_file'].includes(t)))
    )
      return '当前阶段不可访问共享目录。'
    if (
      name.startsWith('share_') &&
      (c.disabled.includes('share_artifact') || c.disabled.includes('write_file'))
    )
      return '未授权发布成果。'
    if (
      name === 'workspace_import' &&
      (c.disabled.includes('write_file') ||
        ((!c.web || c.disabled.includes('read_source')) &&
          c.disabled.some(k => ['lab_library', 'lab_read'].includes(k))))
    )
      return '未授权导入原件。'
  }
  if (['get_member_status', 'get_pending_events'].includes(name) && c.disabled.includes('lab_board'))
    return '已撤销课题看板权限。'
  if (name === 'lab_trial' && (!c.store.room(c.id).lab || c.disabled.includes('run_experiment')))
    return '未授权本地计算。'
  if (name === 'lab_plan' && c.disabled.includes('create_task')) return '已撤销研究任务权限。'
  return ''
}

function briefTask(s, x) {
  return {
    task: x.id,
    title: x.title,
    status: x.status,
    owner: x.assignee ? roleName(s, x.assignee) : undefined,
    reviewer: x.reviewer ? roleName(s, x.reviewer) : undefined,
    invitation: x.invite ? roleName(s, x.invite) : undefined,
    parent: x.parent,
    entry: x.entry,
    explore: !!x.explore,
    result: x.result.slice(0, 260),
    review: x.review.slice(0, 180),
  }
}
// Feed cursors and scientific records have separate ID spaces. Never present
// an event's database rowid as a reference to an experiment or finding.
function update({ id: cursor, ref, ...row }) {
  const kind = {
    entry: '观点',
    trial: '实验',
    interpretation: '实验',
    task: '任务',
    review: '任务',
    meeting: '组会',
    minutes: '组会',
    file: '成果',
    annotation: '批注',
  }[row.kind]
  const key = { pdf: 'doc', document: 'doc', annotation: 'annotation', branch: 'topic', chat: 'seq' }[
    row.kind
  ]
  const item = kind && ref ? { ...row, open: { kind, id: ref } } : key && ref ? { ...row, [key]: ref } : row
  // Keep a cursor for local size trimming only. It is not a scientific ID.
  return Object.defineProperty(item, 'cursor', { value: cursor })
}
function board(c, t, a) {
  const { store: s, actor } = c
  if (a.open) {
    check(
      a.kind === '动态' && Object.keys(a).every(k => k === 'open' || k === 'kind'),
      '批量只传 open 数组。',
    )
    // Resolve every handle via the same path and checks as an individual
    // lookup. Never bring private trials or another topic into the batch.
    const items = []
    for (const handle of a.open) {
      try {
        items.push({ open: handle, record: board(c, t, handle) })
      } catch (e) {
        if (!(e instanceof Notice)) throw e
        items.push({ open: handle, error: e.message })
      }
    }
    return { items }
  }
  const tab = a.kind,
    before = a.before || Number.MAX_SAFE_INTEGER
  const select = kind => recordList(s, t.id, actor, { kind, before, query: a.query })
  const offset = a.offset || 0
  if (tab === '收件') {
    const rows = feed(s, t, actor, { before, query: a.query, since: a.after || 0, incoming: true, limit: 11 })
    return {
      items: rows.slice(0, 10).map(update),
      next:
        rows.length > 10 ? { kind: tab, before: rows[9].id, after: a.after || 0, query: a.query } : undefined,
    }
  }
  if (tab === '动态') {
    check(!a.id, '查询详情时请同时指定 kind 和 id。')
    const rows = feed(s, t, actor, { before, query: a.query })
    return { items: rows.map(update), before: rows.length === 12 ? rows.at(-1).id : undefined }
  }
  if (tab === '观点') {
    if (a.id) return getEntry(s, t, a.id)
    return select('entry')
  }
  if (tab === '批注') return a.id ? annotationRecord(s, t, a.id) : select('annotation')
  if (tab === '后续观点') {
    check(a.id, '请给出原观点编号。')
    getEntry(s, t, a.id)
    return related(s, t, 'entry', a.id, before, 8)
  }
  if (tab === '历次交付') {
    check(a.id, '请给出任务编号。')
    return taskHistory(s, t, a.id, { before, limit: 2 })
  }
  if (tab === '任务') {
    const tasks = tasksFor(s, t)
    if (a.id) {
      const x = tasks.find(x => x.id === a.id)
      check(x, '任务不存在。')
      return x
    }
    const page = select('task')
    return {
      ...page,
      items: page.items.map(y =>
        briefTask(
          s,
          tasks.find(x => x.id === y.id),
        ),
      ),
    }
  }
  if (tab === '实验' || tab === '私人实验') {
    check(tab !== '私人实验' || !c.external, '接收外部资料后不能读取私人实验。')
    if (a.id) {
      const row = getTrial(s, t, actor, a.id)
      check(!!row.private === (tab === '私人实验'), '实验范围不符，请核对编号。')
      check(!row.private || !c.external, '本次不能访问私人实验。')
      if (row.private) remember(c, row)
      // A failed trial can still be retrieved successfully. Reserve ok for
      // the MCP operation and return the actual experiment result separately.
      const { code, input, parameters, output, ok, ...meta } = row
      const payload = JSON.stringify({ code, input, parameters, output })
      const fragment = payload.slice(offset, 5200 + offset)
      return {
        ...meta,
        success: !!ok,
        fragment,
        offset,
        next: payload.length > offset + fragment.length ? offset + fragment.length : null,
      }
    }
    const rows = select(tab === '实验' ? 'trial' : 'private')
    if (tab === '私人实验') remember(c, rows)
    return rows
  }
  if (tab === '组会') {
    return a.id ? { items: [meetingRecord(s, t, a.id)] } : select('meeting')
  }
  if (tab === '方向')
    return {
      goal: t.goal,
      children: s.all(
        `SELECT id,title,state FROM lab_topics t JOIN rooms r ON t.room=r.id
    WHERE parent=? AND EXISTS(SELECT 1 FROM json_each(r.members) WHERE value=?) ORDER BY t.id DESC LIMIT 24`,
        t.id,
        actor,
      ),
    }
  if (a.id) {
    check(c.enabled('read_file'), '未获文件读取权。')
    const x = s.one(
      'SELECT * FROM lab_versions WHERE topic=? AND file=? AND (? IS NULL OR version=?) ORDER BY version DESC LIMIT 1',
      t.id,
      a.id,
      a.version || null,
      a.version || null,
    )
    check(x, '无此成果。')
    return {
      ...x,
      body: x.body.slice(offset, offset + 3200),
      next: x.body.length > offset + 3200 ? offset + 3200 : null,
    }
  }
  check(c.enabled('read_file'), '未获文件读取权。')
  return select('file')
}
function remember(c, value) {
  c.confidential = true
  c.privateFields.push(...privateText(value))
}
function allowWeb(c) {
  check(
    c.enabled('read_source') && c.web && !c.protect && !c.privateFiles,
    '取原文需允许本次联网和阅读公开来源。',
  )
}
function bookInfo(s, t, actor, n) {
  const info = documentInfo(s, t, n, actor)
  if (t.stage === 'blind') return { ...publicDoc(documentFor(s, t, n)), mine: info.mine }
  return {
    ...info,
    outline: info.outline.slice(0, 20),
    readers: info.readers.slice(0, 24),
    coverage: info.coverage.filter(x => x.next).slice(0, 8),
    annotations: info.annotations.slice(0, 8).map(x => ({ ...x, body: x.body.slice(0, 250) })),
    citations: info.citations.slice(-16),
  }
}

const fileTools = new Set([
  'share_file',
  'share_directory',
  'share_reference',
  'list_shared_files',
  'get_shared_artifact',
])
export async function studyTool(c, name, a) {
  const { store: s, actor, study, signal } = c
  const t = requireTopic(s, study.topic, actor)
  const guard = () => {
    const reason = c.restriction(name)
    check(!reason, reason)
  }
  const blind = t.stage === 'blind'
  if (fileTools.has(name)) return fileTool(c, t, name, a)
  switch (name) {
    case 'join_research':
      return c.client.join(c)
    case 'workspace_run':
      return runProgram(c, a)
    case 'workspace_import':
      return importMaterial(c, t, a, guard)
    case 'get_member_status': {
      // Draft topics can have external collaborators before any scheduled batch.
      // Start from the current room instead of exposing departed members or
      // inferring the absence of a person from a missing budget row.
      const rows = s.all(
        `SELECT l.actor, CASE WHEN l.reason<>'' THEN '暂停'
        WHEN EXISTS(SELECT 1 FROM lab_turns x WHERE x.batch=l.batch AND x.actor=l.actor AND x.ended IS NULL) THEN '行动中'
        ELSE coalesce(nullif(l.intent,''),'待命') END AS state FROM lab_limits l WHERE l.batch=?`,
        study.batch.id,
      )
      const states = new Map(rows.map(x => [x.actor, x.state]))
      const clients = s.all(
        `SELECT n.actor,n.state FROM lab_native_runs n JOIN agent_runs r ON r.id=n.run
        WHERE n.topic=? AND r.room=? AND r.provider='client' AND r.status='running' AND r.ended IS NULL`,
        t.id,
        t.room,
      )
      for (const x of clients) states.set(x.actor, x.state)
      const tasks = tasksFor(s, t)
      return {
        members: s
          .room(t.room)
          .members.filter(id => id !== 'me')
          .map(id => ({
            actor: id,
            member: roleName(s, id),
            state: states.get(id) || '待命',
            tasks: tasks
              .filter(j => j.assignee === id || j.reviewer === id)
              .slice(0, 5)
              .map(briefTask),
          })),
      }
    }
    case 'get_pending_events':
      return { events: studyInbox(c) }
    case 'lab_library': {
      const { action, url, lead, before, ...filter } = a
      if (action === 'search') {
        const rows = await findDocuments(s, t.id, actor, filter, { guard, encoder: study.encoder })
        if (filter.query && rows.items.length) c.external = true
        return rows
      }
      if (action === 'info') return bookInfo(s, t, actor, a.doc)
      check(!blind, '独立开题阶段暂不向公共文献库投稿。')
      if (action === 'leads') {
        const rows = leads(s, t, { before })
        if (rows.items.length) c.external = true
        return rows
      }
      if (action === 'adopt') return adopt(s, t.id, actor, lead, { signal, guard })
      if (action === 'link') return linkDocument(s, t, actor, a.doc)
      if (action === 'submit') {
        const item = study.sources.get(url)
        check(item, '请使用本次检索真实返回的完整来源网址。')
        return addDocument(
          s,
          t.id,
          actor,
          { title: item.title, url: item.url, published: item.date || '', ...item.record },
          { origin: '公开检索', guard, signal },
        )
      }
      const saved = documentFor(s, t, a.doc)
      if (saved.pages)
        return {
          ...linkDocument(s, t, actor, saved.id),
          reused: true,
          hasAbstract: !!saved.abstract,
          notice: '已复用本室原件，未联网。按需用 lab_read 读取原页。',
        }
      allowWeb(c)
      const out = await addDocument(
        s,
        t.id,
        actor,
        {},
        {
          existing: a.doc,
          download: true,
          signal,
          guard: () => {
            guard()
            allowWeb(c)
          },
        },
      )
      c.external = true
      return out
    }
    case 'lab_read': {
      if (a.image) check(acceptsImages(c.profile), '此成员型号不支持图像，未切换其他模型。')
      const deferred = a.image && ['deepseek', 'local9'].includes(c.profile.provider)
      if (deferred) check(!study.pageImage, '请先确认上一张原图，避免同时提交多页。')
      const original = a.page === 0 && !a.image && a.part === 1 ? documentFor(s, t, a.doc) : null
      const fallback = original?.pages && !original.abstract
      const data = await passage(s, t.id, actor, fallback ? { ...a, page: 1 } : a, {
        signal,
        guard,
        onNewText: () => {
          study.newReading = true
        },
      })
      if (fallback) data.notice = '没有独立摘要，返回 PDF 物理第 1 页。' + data.notice
      c.external = true
      if (data.jpeg && deferred) {
        check(!study.pageImage, '请先确认上一张原图，避免同时提交多页。')
        study.pageImage = { data: data.jpeg }
        delete data.jpeg
        data.image = '仅将这一页附给本次行动下一次获准的原模型请求。若实际未收到图片请勿确认。'
      }
      return data
    }
    case 'lab_annotation':
      return annotate(s, t.id, actor, a)
    case 'lab_board':
      return board(c, t, a)
    case 'lab_trial': {
      if (blind) check(a.private && !a.publish, '独立开题只允许 private=true 的私人实验。')
      if (c.external) {
        check(!a.publish, '本轮不允许公开私人实验。')
        if (a.replay || a.trial)
          check(!getTrial(s, t, actor, a.replay || a.trial).private, '收到外部资料后不能访问私人实验。')
      }
      const result = await runTrial(s, t.id, actor, a, { guard, signal })
      if (a.private) remember(c, [a, result])
      return result
    }
    case 'lab_finding': {
      if (a.invite) check(c.enabled('mention_member'), '已撤销邀请成员的权限。')
      return publish(s, t.id, actor, a, {
        canCreate: c.enabled('create_task'),
        canInvite: c.enabled('mention_member'),
      })
    }
    case 'lab_plan': {
      if (a.members?.length)
        check(
          ['branch', 'invite'].includes(a.action),
          '仅创建子课题、发出邀请可填多位成员。创建普通任务时请填写 member。',
        )
      if (a.member || a.members) check(c.enabled('mention_member'), '已撤销邀请成员的权限。')
      return plan(s, t.id, actor, a)
    }
    case 'lab_opening':
      return opening(s, t.id, actor, a.text)
    case 'lab_notebook': {
      check(!c.external || !['完成', '查看'].includes(a.kind), '阅读外部材料后本轮只可新增个人记录。')
      const result = notebook(s, t.id, actor, a)
      remember(c, [a, result])
      return result
    }
    case 'lab_next': {
      const more = a.intent === '继续' || a.intent === '自由探索'
      if (more) {
        check(a.plan, '请给出具体的下一步。')
        check(
          remaining(s, study.batch, actor, a.intent === '自由探索').calls > 0,
          study.cashOnly ? '对应分区没有剩余经费。' : '对应分区没有剩余请求。',
        )
      }
      const at = more ? study.now() + Math.max(4500, (a.minutes || 0) * 60000) : 0
      s.run(
        'UPDATE lab_limits SET intent=?,plan=?,wake=? WHERE batch=? AND actor=?',
        a.intent,
        a.plan || '',
        at,
        study.batch.id,
        actor,
      )
      // The member explicitly decided what to do with updates it has received.
      study.acknowledged = study.through
      return {
        intent: a.intent,
        after: at || undefined,
        notice: '已记录，仍受期限、权限、预算和无进展保护限制。',
      }
    }
  }
  check(false, '无此研究工具。')
}
export function afterStudyTool(c, name, a, data) {
  const { store: s, study, actor } = c
  const t = requireTopic(s, study.topic, actor)
  if (['web_search', 'read_source', 'search_papers'].includes(name)) {
    for (const x of data.sources || []) if (x.title && x.url) study.sources.set(x.url, x)
    if (!c.confidential && t.stage === 'free' && !data.reused && !data.replayed) {
      for (const [cacheKey, promise] of c.searches) {
        if (study.prior.has(cacheKey)) continue
        study.prior.add(cacheKey)
        // Each lookup already passed both the current tool grant and the
        // privacy gate. Only cache a public success for this same topic.
        promise
          .then(value => {
            if (!value?.ok || s.closed || c.signal.aborted) return
            const payload = JSON.stringify({
              ...value,
              sources: value.sources.map(x => ({ ...x, record: x.record })),
            })
            if (payload.length < 80000)
              s.run(
                'INSERT OR REPLACE INTO lab_searches VALUES(?,?,?,?,?)',
                t.id,
                actor,
                cacheKey,
                payload,
                Date.now(),
              )
          })
          .catch(() => {})
      }
    }
  }
  workspaceEvent(s, t, actor, name, a, data)
}
export function bindStudy(c) {
  const { store: s, study } = c
  c.desk = desk(c)
  study.sources = new Map()
  study.sealed = new Set()
  study.prior = new Set()
  if (study.blind) return
  for (const row of s.all(
    'SELECT * FROM lab_searches WHERE topic=? AND updated>? ORDER BY updated DESC LIMIT 40',
    study.topic,
    Date.now() - 30 * 60000,
  )) {
    study.prior.add(row.cacheKey)
    const value = JSON.parse(row.payload)
    for (const item of value.sources || [])
      if (item.record) Object.defineProperty(item, 'record', { enumerable: false })
    c.searches.set(row.cacheKey, Promise.resolve(value))
  }
}
// Lab letters stay in the existing membership-scoped private envelope. Their
// text and even their arrival never become public lab events or steering text.
export function pendingLetters(s, room, actor) {
  if (!room.labTopic || s.disabledTools(actor).includes('send_private_message')) return []
  return s
    .all(
      'SELECT id,sender,recipient,epoch,room,body FROM agent_mail WHERE room=? AND recipient=? AND readerAt IS NULL ORDER BY id LIMIT 40',
      room.id,
      actor,
    )
    .filter(m => visible(room, m, actor))
    .slice(0, 6)
}
function lettersFor(c, record = false) {
  if (!c.study.sealed || c.study.blind || !c.enabled('send_private_message')) return []
  const items = pendingLetters(c.store, c.room(), c.actor).filter(m => !c.study.sealed.has(m.id))
  c.privateFields.push(...privateText(items.map(m => m.body)))
  if (record)
    ackLetters(
      c,
      items.map(m => m.id),
    )
  else c.study.incoming = items.map(m => m.id)
  return items.map(m => ({ private: true, sender: roleName(c.store, m.sender), body: m.body }))
}
export function ackLetters(c, items = c.study?.incoming) {
  if (!items?.length || c.store.closed) return
  for (const id of items) {
    c.study.sealed.add(id)
    c.store.run(
      'UPDATE agent_mail SET readerAt=? WHERE id=? AND room=? AND recipient=? AND readerAt IS NULL',
      Date.now(),
      id,
      c.id,
      c.actor,
    )
  }
}
export function studyInbox(c) {
  const { store: s, study, actor } = c
  const t = requireTopic(s, study.topic, actor)
  const privateMail = lettersFor(c, true)
  if (study.blind || !c.enabled('lab_board')) return privateMail
  const after = study.through
  const latest = s.one('SELECT max(id) n FROM lab_events WHERE topic=?', t.id).n || 0
  if (latest <= after) return privateMail
  const recent = feed(s, t, actor, { since: after, limit: 8, incoming: true, priority: true })
  study.through = latest
  const changes = recent
    .slice(0, 7)
    .sort((x, y) => x.id - y.id)
    .map(update)
  if (recent.length > 7)
    changes.push({
      kind: '更多进展',
      body: '仅列出优先动态。可用 lab_board 逐页查阅这批完整更新。',
      open: { kind: '收件', after, before: latest + 1 },
    })
  return [...privateMail, ...changes]
}
function environmentHelp(c) {
  const d = c.desk
  if (!d) return ''
  const commands = c.enabled('workspace_run')
  const executor = c.client
    ? '客户端终端由用户自行授权，MCP 分享路径相对于成员目录。'
    : c.profile.provider === 'codex'
      ? '优先用本轮可用的 Codex 终端；如未提供，可在 workspace_run 中操作同一目录。'
      : commands
        ? '这里的项目终端是 Goodhell MCP workspace_run。原生外层目录为空，宿主机命令未授权。文件和目录操作请在 workspace_run 内进行，例如 engine="python", code="from pathlib import Path; print(list(Path.cwd().iterdir()))"。read_file 只接受资料编号。'
        : '本轮未授权宿主机终端。'
  return (
    executor +
    (commands
      ? 'workspace_run 支持 PowerShell、Python、Node；工作目录持久，程序离线。已装 NumPy、Pandas、SciPy、Matplotlib、dulwich，依赖可用本机离线轮子。'
      : '') +
    (d.seeded ? '已导入项目副本在 Project 子目录。' : '') +
    (c.enabled('workspace_import') ? 'workspace_import 可取文献库 PDF 或公开数据直链的原件。' : '') +
    (d.shared
      ? '共享目录只读，路径见环境变量 GOODHELL_SHARED。share_file 或 share_directory 发布快照。'
      : '') +
    (d.web && ['codex', 'agy'].includes(c.profile.provider) ? '可用获准的公开资料检索。' : '')
  )
}
export function studyPrompt(c, originalGoal = {}) {
  const { store: s, study, actor } = c
  const t = requireTopic(s, study.topic, actor)
  const blind = study.blind
  const room = c.room()
  const b = c.context.budget
  const notes = c.enabled('lab_notebook')
    ? s.all(
        'SELECT id,kind,substr(body,1,430) body FROM lab_notes WHERE actor=? AND topic=? AND done=0 ORDER BY id DESC LIMIT 5',
        actor,
        t.id,
      )
    : []
  c.privateFields.push(...privateText([notes, study.plan]))
  const docs = c.enabled('lab_library')
    ? s
        .all(
          `SELECT d.id doc,d.title,d.pages FROM lab_sources a JOIN lab_documents d ON d.id=a.doc
    WHERE a.topic=? ORDER BY a.created DESC LIMIT 9`,
          t.id,
        )
        .map(x => ({ ...x, read: reading(s, x.doc, actor).status }))
    : []
  const boardVisible = c.enabled('lab_board')
  const mine = x => +(x.reviewer === actor || x.assignee === actor || x.invite === actor)
  const tasks = boardVisible
    ? tasksFor(s, t)
        .filter(x => !['verified', 'done'].includes(x.status))
        .sort((a, b) => mine(b) - mine(a))
        .slice(0, 9)
        .map(x => briefTask(s, x))
    : []
  const pending = boardVisible
    ? feed(s, t, actor, { since: study.lastSeen, limit: 8, incoming: true, priority: true })
    : []
  const seen = new Set(pending.map(x => x.id))
  const recent = boardVisible
    ? [...pending, ...feed(s, t, actor, { limit: 13 }).filter(x => x.kind !== 'chat' && !seen.has(x.id))].map(
        update,
      )
    : []
  const meeting = boardVisible
    ? s.one('SELECT id,substr(agenda,1,380) agenda FROM lab_meetings WHERE topic=? AND closed IS NULL', t.id)
    : null
  const material = Math.max(750, Math.min(5600, b.materials))
  const openingInfo = blind
    ? s.one('SELECT body FROM lab_openings WHERE topic=? AND actor=?', t.id, actor)?.body
    : ''
  const goal = clipTokens(t.goal, Math.max(730, b.target * 0.14))
  if (goal === t.goal) {
    originalGoal.announcement = goal.slice(0, 675)
    originalGoal.notice = '课题「' + t.title + '」 · ' + goal.slice(0, 540)
    for (const row of recent)
      if (row.kind === 'goal' && row.body === goal.slice(0, 280)) row.body = '见本轮资料 goal'
  }
  const packet = {
    topic: t.title,
    goal,
    project: t.project,
    focus: study.focus,
    partition: study.explore ? '自由探索' : '主线',
    personalPlan: study.plan || undefined,
    privateLetters: lettersFor(c),
    sharedFiles: c.desk?.shared ? recentFiles(s, t.id) : undefined,
    handoff: resumeBrief(c),
    privateNotes: take(notes, material * 0.15),
    myOpening: openingInfo || undefined,
    meeting,
    tasks: take(tasks, material * 0.24),
    papers: take(docs, material * 0.21),
    recent: take(recent, material * 0.4),
    updates: pending.length
      ? { open: { kind: '收件', after: study.lastSeen || 0, before: study.through + 1 } }
      : undefined,
  }
  const rendered = JSON.stringify(packet)
  c.view.materials = rendered
  return [
    '研究方法、分工和交流时机由你决定。独立核验他人说法，区分检索片段、原文、转述、推断和亲自复算。之前的回执不代表这次重新执行。',
    environmentHelp(c),
    '本轮资料 ' + rendered,
    study.recovery ? '同一课题接续行动。可从 handoff 和已有文件继续，不必重复已提交的工作。' : '',
    c.client
      ? '身份仅限当前研究室授权。用 get_pending_events 接收更新。'
      : blind
        ? '当前是独立开题，请先用 lab_opening 密封自己的理解和待验证问题。可以查资料或用 private=true 实验。提交后结束本轮，暂不公开讨论。'
        : '可按需用 lab_board 回查动态 open，lab_finding 关联证据与修订，lab_plan 邀请、开任务、建子课题或提议组会。多人认同不算独立证据。',
    !blind &&
      '课题群用 send_message 或 mention_member。工具返回的 changes 和 inbox 是增量更新。可只做研究不发言。公开成果可跨会话交流，私聊和私人笔记仍保密。',
    study.batch.explore && !blind && !c.client
      ? (study.batch.flexible ? '主线与探索共用本轮余额，探索参考比例为 ' : '本批次预留 ') +
        study.batch.explore +
        '% 给自由探索。'
      : '',
    !blind &&
      c.enabled('save_checkpoint') &&
      '可用 update_working_memory 和 save_checkpoint 存个人进度，search_context 回忆经历。',
    c.client
      ? '客户端请求、联网和文件操作由客户端授权与计费。MCP 连接到期后需重新授权。'
      : '本段行动最多 ' +
        c.controls.steps +
        ' 次工具，' +
        c.controls.seconds +
        ' 秒。' +
        (['agy', 'codex'].includes(c.profile.provider)
          ? ''
          : study.cashOnly
            ? 'API 按费用控制，不占用订阅次数。需要多条记录时可用 lab_board 批量查阅，避免重复读取。'
            : '没有单独的分段请求次数限制。工具回执 nextRequests 是当时的可用请求余量，可能被同伴共用。') +
        (!blind && c.enabled('lab_next') ? '可用 lab_next 选择继续、等反馈、探索或休息。' : ''),
    room.web && c.web
      ? '只查公开资料，不得发送私人内容和凭据。接触外部资料后，私信、身份和私人档案工具受限。'
      : '当前课题离线，可查已存文献。',
  ]
    .filter(Boolean)
    .join('\n')
}
