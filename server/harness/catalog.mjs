import { contextTools } from '../context/tools.mjs'
import { decisions } from '../context/consolidation.mjs'
import { searchEngines } from '../search.mjs'
import { z } from 'zod'
import { linkFields } from '../message-links.mjs'
const text = (n = 800) => z.string().trim().min(1).max(n)
const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
const member = text(64).describe('当前成员的准确昵称或 id')
const name = z
  .string()
  .trim()
  .min(1)
  .max(96)
  .regex(/^[\p{L}\p{N}_][\p{L}\p{N}_. \-]{0,95}$/u)
const tool = (group, label, fields = {}, detail = '') => ({
  group,
  label,
  description: label + (detail ? '。' + detail : ''),
  schema: z.strictObject(fields),
})
const line = text(4000)
const source = text(32)
const content = z.string().max(12000).optional()
export const catalog = {
  ...contextTools,
  send_message: tool(
    '交流',
    '发送一条消息',
    { text: line, quote: id.optional() },
    '发到当前会话，可连续调用多次，也可以完全不发。quote 仅限当前已见的消息序号',
  ),
  send_group_message: tool(
    '交流',
    '从私聊向群发言',
    {
      group: z.string().trim().max(64).describe('目标群编号或唯一群名。只有一个群时可省略').optional(),
      text: line,
    },
    '从当前私聊去已加入的群公开发送新文字，可在正文中 @群友。仅 sent:true 代表已送达。不转发私聊，不引用私聊消息。私聊另用 send_message，可在同一轮调用两者',
  ),
  send_image: tool(
    '交流',
    '发送图片',
    { source, content, text: z.string().trim().max(1600).optional(), quote: id.optional() },
    '真实发送图片到当前会话，text 为可选图外文字。source 可用 meme1 至 meme16 或 bot1 至 bot16，content 可配字 28 字内。bar 或 line 的 content 首行标题，后面 2 至 12 行各写 标签 数值。svg 传完整静态 svg 文本，限基本图形、path、g、text、纯色，不支持外部资源。#消息序号 只转发当前会话已共享的图片，不传 content。不能传路径或网址',
  ),
  mention_member: tool('交流', '在群里提及成员', { member, text: line }, '会实际发送一条公开的 @ 消息'),
  send_private_message: tool(
    '交流',
    '发送私信',
    { member, text: z.string().trim().max(1600).optional(), source: source.optional(), content },
    '只发给收件人。可发文字，也可用 source 与 content 附上新制表情、图表或静态绘图。不能转发已有图片',
  ),
  link_messages: tool(
    '交流',
    '给原消息关联更正或复核',
    linkFields,
    '只在当前会话。用 source 填本人发出的后续消息编号，related 填已见原消息编号。可一次关联多条，保留原件。撤回关联只撤本人标注。',
  ),
  read_group_history: tool(
    '交流',
    '查看当前会话历史',
    { query: text(200).optional(), before: id.optional() },
    '可指定语义关键词或向前翻页。不含其他会话',
  ),
  wait_for_messages: tool(
    '交流',
    '等待新消息',
    { seconds: z.number().int().min(1).max(15) },
    '只等待指定时间，返回此间新增消息',
  ),
  get_member_profile: tool('交流', '查看成员公开资料', { member }),
  get_group_info: tool('交流', '查看群资料和成员'),
  search_memory: tool('记忆', '检索我的记忆', { query: text(240) }, '只返回自己的可访问记录，含记忆编号'),
  consolidate_memory: tool(
    '记忆',
    '睡眠式记忆整理',
    { changes: decisions },
    '仅在安静回顾时可提交一次。只引用本轮提供的编号，可不改变任何记录。',
  ),
  write_memory: tool(
    '记忆',
    '写入个人记忆',
    {
      text: text(550),
      kind: z.enum(['memory', 'reflect', 'goal', 'values', 'commitment', 'todo']).optional(),
    },
    '可保存反思、长期目标、价值观、承诺或待办',
  ),
  edit_memory: tool('记忆', '修改个人记忆', { id, text: text(550) }, '修改已知编号，保留旧版并返回新编号'),
  forget_memory: tool('记忆', '忘记个人记忆', { id }, '归档后不再召回'),
  write_diary: tool('记忆', '写私人日记', { text: text(3000) }, '不会分享给其他成员'),
  update_profile: tool(
    '身份',
    '修改自己的公开资料',
    {
      signature: z.string().trim().max(90).optional(),
      nickname: text(24).optional(),
      topics: text(240).optional(),
      talk: z.number().int().min(1).max(100).optional(),
    },
    '至少提供一个字段，返回已保存的资料与凭据 receipt',
  ),
  change_avatar: tool(
    '身份',
    '更换自己的头像',
    { avatar: text(16) },
    '可选 ai-gpt、ai-gemini、bot1 至 bot16、meme1 至 meme16、0 至 7',
  ),
  update_identity: tool(
    '身份',
    '修改补充设定',
    { text: text(1100), mode: z.enum(['append', 'replace']).optional() },
    '默认追加，用户的原始设定永远保留',
  ),
  update_relationship: tool('身份', '更新我对某人的印象', { member, text: text(180) }, '仅供自己回忆'),
  update_announcement: tool(
    '管理',
    '更新群公告',
    { text: z.string().trim().max(700) },
    '管理员可用，空字符串清空公告',
  ),
  mute_member: tool(
    '管理',
    '禁言或解除禁言',
    { member, minutes: z.number().int().min(0).max(1440) },
    '仅管理员可用。0 表示解除禁言',
  ),
  create_project: tool('协作', '创建群项目', { goal: text(500) }, '为当前群成员开设共享空间，返回项目编号'),
  list_projects: tool('协作', '查看我的群项目', {}, '含任务进度、认领情况和可复核的成果目录'),
  create_task: tool('协作', '创建待认领任务', { project: id, title: text(240) }),
  claim_task: tool('协作', '认领开放任务', { task: id }),
  update_task: tool(
    '协作',
    '更新已认领任务',
    { task: id, status: z.enum(['working', 'done', 'open']), result: text(2400).optional() },
    'open 交还任务，done 需提供结果',
  ),
  share_artifact: tool(
    '协作',
    '向群项目提交成果',
    { project: id, name, body: text(24000), version: id.optional() },
    '仅共享本次明确提交的文本、数据或代码。覆盖自己的文件需提供当前版本号',
  ),
  request_review: tool(
    '协作',
    '向其他成员请求复核',
    { task: id, member },
    '发送一条公开的复核请求并记录审阅人',
  ),
  submit_review: tool('协作', '提交复核意见', { task: id, review: text(1600), accept: z.boolean() }),
  list_files: tool('空间', '浏览工作空间', { project: id.optional() }, '省略项目编号时只列自己的私人文件'),
  read_file: tool(
    '空间',
    '读取工作空间文件',
    { file: id, offset: z.number().int().min(0).max(24000).optional(), version: id.optional() },
    '凭文件编号分段阅读。若有 next，带上返回的 version 与 offset=next 续读。',
  ),
  write_file: tool(
    '空间',
    '写入私人文件',
    { name, body: text(24000), version: id.optional() },
    '覆盖时需提供当前版本号。不会发布到群里',
  ),
  web_search: tool(
    '研究',
    '搜索公开网页',
    { query: text(240), engine: z.enum(searchEngines).optional() },
    '只用公开关键词。engine 可选 mixed（默认，并查 DuckDuckGo 和 Bing）、duckduckgo、bing、wikipedia 或 exa。指定单一来源时不会改用其他服务。',
  ),
  search_papers: tool(
    '研究',
    '搜索论文',
    { query: text(240) },
    '用 Crossref 检索公开题录，按需按已发表标题补查 arXiv。可与网页搜索同时使用',
  ),
  read_source: tool(
    '研究',
    '阅读公开来源',
    {
      url: text(1400),
      project: id.optional(),
      snapshot: id.optional(),
      offset: z.number().int().min(0).max(64000).optional(),
      extend: z.boolean().optional(),
      refresh: z.boolean().optional(),
    },
    '仅限已有公开链接。page.next 本机续读，page.nextRemote 按需另发外部请求，refresh 主动刷新。维基只读摘要，其他由 Exa 读取。取完快照仍需核对原页。',
  ),
  list_sources: tool(
    '协作',
    '查看共享网页与待续查资料',
    {
      query: text(120).optional(),
      project: id.optional(),
      before: id.optional(),
      pending: z.boolean().optional(),
      card: id.optional(),
    },
    '本群或当前项目的公开资料。pending 查缺口，card 查看该卡历次快照。用 open 作为 read_source 的参数。',
  ),
  run_experiment: tool(
    '研究',
    '运行 JavaScript 实验',
    { code: text(6000).optional(), replay: id.optional() },
    '隔离的 QuickJS，无文件或网络。填 code 并用 console.log 输出，或只填 replay，原样复算本群共享实验记录号并与原输出对比。',
  ),
  read_shared_experiment: tool(
    '协作',
    '阅读共享实验',
    { entry: id, offset: z.number().int().min(0).max(20000).optional() },
    '按本群实验记录号 entry 取回完整代码和原输出。按 nextOffset 拼接 JSON，复算用 run_experiment 的 replay。',
  ),
  wake_later: tool(
    '行动',
    '安排下次自主活动',
    { minutes: z.number().int().min(1).max(10080) },
    '受群设置、安静时段和每日额度限制',
  ),
}
export const toolList = Object.entries(catalog).map(([name, { group, label }]) => ({ name, group, label }))
export function descriptors(names, definitions = catalog) {
  return names.map(name => {
    const { description, schema } = definitions[name]
    // Describe what clients may send. Server-filled defaults aren't mandatory MCP arguments.
    const { $schema, ...inputSchema } = z.toJSONSchema(schema, { target: 'draft-7', io: 'input' })
    return { name, description, inputSchema }
  })
}
