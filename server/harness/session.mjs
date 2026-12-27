import { authoredPublicText, publicTextHint } from '../context/authored.mjs'
import { groupDelivery } from './group-delivery.mjs'
import { checkLetterGroup } from '../context/peer.mjs'
import { useContext, contextDenied, workTools, historyTools } from '../context/tools.mjs'
import { catalog, descriptors } from './catalog.mjs'
import { policy, ActionLimit } from './policy.mjs'
import { social, mailEpoch, target as resolveRecipient } from './social.mjs'
import { workspace } from './workspace.mjs'
import { check, Notice } from '../store.mjs'
import { muted, noMemory, privateMaterial } from '../social.mjs'
import { runTool } from '../work.mjs'
import { offlineReason, publicLinks, webNotice, webFailure, sourceURL } from '../research.mjs'
import { privateText } from '../outbound.mjs'
import { experimentScript, workExperiment } from '../quick-work.mjs'
import { knownURL, sourceList, sourceScope, versionList } from '../public-sources.mjs'
import { labCatalog, bindStudy, denyStudy, studyTool, afterStudyTool, studyInbox } from '../lab/tools.mjs'

const research = {
  web_search: 'search',
  search_papers: 'paper',
  read_source: 'read',
  run_experiment: 'experiment',
}
const sensitive = ['search_memory']
const groupOnly = [
  'mention_member',
  'send_private_message',
  'update_announcement',
  'mute_member',
  'wake_later',
]
const clip = (v, n = 6000) => JSON.stringify(v).slice(0, n)
function studyIssue(name, args, issue) {
  if (!issue) return '请核对研究工具参数。'
  const field =
    issue.path.filter(x => typeof x === 'number' || /^[a-zA-Z_]{1,30}$/.test(x)).join('.') || '参数'
  const direct =
    issue.path.length === 1 && typeof args?.[field] === 'string' ? args[field].trim().length : null
  if (issue.code === 'too_big')
    return (
      field +
      ' 超长' +
      (direct !== null ? '，收到 ' + direct + ' 字符' : '') +
      '，上限 ' +
      issue.maximum +
      '。' +
      (field === 'code' ? '数据放入 input，或按可独立验证的步骤拆成多个实验。' : '请缩减此字段。')
    )
  if (issue.code === 'too_small') return field + ' 未达最小要求 ' + issue.minimum + '。'
  if (issue.code === 'unrecognized_keys')
    return '有未定义的参数，请只使用 ' + name + ' 的字段。不要传入身份、路径或会话编号。'
  if (issue.code === 'invalid_type')
    return (
      field +
      ' 缺失或类型错误，应为 ' +
      issue.expected +
      '。' +
      (name === 'lab_trial' && ['input', 'parameters'].includes(field) ? '请用 JSON 字符串。' : '')
    )
  if (issue.code === 'invalid_value' && issue.values)
    return field + ' 请选择 ' + issue.values.slice(0, 16).join('、') + '。'
  return field + ' 格式有误。请核对 ' + name + ' 的参数要求。'
}
export class Session {
  posts = []
  postedPictures = new Set()
  pendingPictures = new Set()
  sentMail = []
  mailCount = 0
  steps = 0
  external = false
  confidential = false
  privateFiles = false
  evidence = []
  searches = new Map()
  localPages = new Map()
  postedLinks = new Set()
  publicQueries = []
  privateFields = []
  queue = Promise.resolve()
  preceding = this.queue
  scheduled = 0
  constructor(ctx) {
    const { room, ...base } = ctx
    Object.assign(this, base)
    const { view, store } = ctx
    this.id = room.id
    this.anchor = ctx.anchor ?? store.last(room.id)?.seq ?? 0
    this.through = this.anchor
    this.actor = view.speaker.id
    this.joined = room.joined[this.actor]
    this.profile = view.speaker
    this.seen = new Set(view.turns.map(t => t.seq))
    const group = room.kind === 'group'
    this.group = group
    const last = view.turns.at(-1)
    this.protect = !!ctx.protect || ((!group || last?.from === view.members[0]) && noMemory(last?.text))
    const lastHuman = view.turns.filter(t => !t.event && !t.self && t.from === view.members[0]).at(-1)?.text
    this.offlineCause =
      offlineReason(ctx.job?.goal || ctx.initial?.body, {
        group,
        peer: !ctx.job && !!ctx.initial?.sender && ctx.initial.sender !== 'me',
      }) ||
      offlineReason(lastHuman, { group }) ||
      offlineReason(
        ctx.study?.topic ? store.one('SELECT goal FROM lab_topics WHERE id=?', ctx.study.topic)?.goal : '',
        { group },
      )
    this.web = !!room.web && !this.offlineCause
    if (this.protect) this.web = false
    this.allowed = [
      ...(ctx.links || []),
      ...view.turns
        .filter(
          t =>
            !t.event &&
            !t.self &&
            (t.from === view.members[0] || (group && !offlineReason(t.text, { group }) && !noMemory(t.text))),
        )
        .flatMap(t => publicLinks(t.text)),
      ...publicLinks(ctx.job?.goal),
    ]
    if (group)
      for (const t of view.turns)
        if (!t.event && !noMemory(t.text) && !offlineReason(t.text, { group }))
          for (const url of publicLinks(t.text)) this.postedLinks.add(url)
    this.moderated = ctx.moderated ?? new Set()
    this.publish = ctx.publish ?? (() => {})
    this.cancelMember = ctx.cancelMember ?? (() => {})
    this.emit = ctx.emit ?? (() => {})
    this.disabled = ctx.controls.disabled
    this.imageAllowedAtStart =
      (!this.only || this.only.includes('send_image')) &&
      !this.disabled.includes('send_image') &&
      !this.disabled.includes('send_message')
    this.outbox = groupDelivery({ ...ctx, anchor: this.anchor, protect: this.protect, emit: this.emit })
    this.definitions = this.study ? { ...catalog, ...labCatalog } : catalog
    if (this.study) bindStudy(this)
    this.tools = descriptors(
      Object.keys(this.definitions).filter(name => this.enabled(name)),
      this.definitions,
    )
  }
  room() {
    this.signal.throwIfAborted()
    const r = this.store.room(this.id)
    const p = this.store.person(this.actor)
    check(
      p &&
        p.id !== 'me' &&
        p.provider === this.profile.provider &&
        p.model === this.profile.model &&
        r?.members.includes(this.actor) &&
        r.joined[this.actor] === this.joined &&
        !muted(r, this.actor),
      '成员身份、渠道或权限已变更。',
    )
    this.context?.book.guard()
    if (r.labTopic) {
      check(this.study?.topic === r.labTopic, '研究室的行动需由课题单独授权。')
      this.study.guard()
    }
    if (this.mail)
      check(
        this.mail.recipient === this.actor &&
          this.mail.room === this.id &&
          r.members.includes(this.mail.sender) &&
          this.mail.epoch === mailEpoch(r, this.actor, this.mail.sender),
        '私信权限已变更。',
      )
    if (this.mail) checkLetterGroup(this, r)
    const rights = policy(this.store, this.actor)
    check(
      this.store.pref('agent:paused') !== '1' && !rights.paused && rights.mode === 'native',
      '成员已暂停或切换到轻量模式。',
    )
    this.disabled = rights.disabled
    return r
  }
  enabled(name) {
    return !this.restriction(name)
  }
  restriction(name) {
    if (!Object.hasOwn(this.definitions, name) || (this.only && !this.only.includes(name)))
      return '本次行动没有授权该工具。'
    const r = this.room()
    if (this.disabled.includes(name)) return '这个工具的权限已被撤销。'
    if (
      name === 'consolidate_memory' &&
      (this.reviewAt == null ||
        !this.idle ||
        this.mail ||
        this.job ||
        this.disabled.some(x => ['search_memory', 'write_memory'].includes(x)))
    )
      return '只能在获准的静默回顾中整理自己的记忆。'
    if (this.reviewAt != null && name !== 'consolidate_memory') return '回顾时不可执行其他操作。'
    if (this.mail) return name === 'send_private_message' ? '' : '成员私信只能回复来信人。'
    if (
      name === 'send_private_message' &&
      this.study &&
      !r.members.some(id => id !== this.actor && id !== 'me')
    )
      return '当前课题没有可收信的其他研究员。'
    if (name === 'send_group_message') {
      if (!this.outbox || r.kind !== 'direct' || this.disabled.includes('send_message'))
        return '仅可在已授权的用户私聊中向已加入的群发言。'
      if (this.protect || this.external || this.context?.book.external)
        return '本轮有隐私要求或已读取外部资料，不能从私聊向群发言。'
    }
    const { group } = this.definitions[name]
    if (group === '研究室') return denyStudy(this, name)
    if (
      name === 'link_messages' &&
      (this.protect || this.disabled.includes('send_message') || this.disabled.includes('read_group_history'))
    )
      return '本次行动未授权消息标注。'
    if (
      name === 'list_sources' &&
      (this.disabled.includes('read_source') || this.disabled.includes('read_group_history'))
    )
      return '读取公开资料或本群记录的权限已撤销。'
    if (
      name === 'read_shared_experiment' &&
      (!r.lab || this.disabled.includes('run_experiment') || this.disabled.includes('read_group_history'))
    )
      return '未授权本群实验或记录。'
    if (
      group === '上下文' &&
      (this.protect ||
        contextDenied(name, this.disabled) ||
        (this.external && !['get_context_status', 'search_research'].includes(name)))
    )
      return '本次行动暂不可读写上下文资料。'
    if (r.kind !== 'group' && (groupOnly.includes(name) || ['协作', '身份'].includes(group)))
      return '这个工具只能在群聊中使用。'
    if (group === '管理' && !r.admins.includes(this.actor)) return '当前没有群管理员权限。'
    if (
      this.disabled.includes('send_message') &&
      ['mention_member', 'request_review', 'send_image'].includes(name)
    )
      return '公开发言权限已撤销。'
    if (name === 'request_review' && this.disabled.includes('mention_member')) return '提及成员的权限已撤销。'
    if (name === 'wake_later' && r.autonomy === 'off') return '本群未开启空闲行动。'
    if (group === '研究') {
      if (name === 'run_experiment') return r.lab ? '' : '本会话未开启本地实验。'
      if (!r.web) return '本会话未开启联网。'
      if (this.privateFiles) return '本次行动已访问私人文件，不能再联网。'
      if (!this.web || this.protect)
        return (
          '本次行动已离线，' +
          (this.protect ? '收到不留记录要求' : this.offlineCause || '启动时未授权联网') +
          '。本轮请使用本地资料。'
        )
      // Public searches are independent. Receiving outside data restricts
      // private access and state changes, not other validated public queries.
      return ''
    }
    const write =
      ['身份', '记忆', '管理'].includes(group) ||
      ['send_private_message', 'write_file', 'wake_later'].includes(name)
    if (this.protect && (write || ['协作', '空间'].includes(group)))
      return '本次行动要求不留个人记录，已限制资料读写。'
    if (
      this.external &&
      (write ||
        sensitive.includes(name) ||
        (['read_file', 'list_files'].includes(name) && r.kind !== 'group') ||
        (name === 'read_group_history' && r.kind !== 'group') ||
        name === 'get_member_profile')
    ) {
      return '本次行动已收到外部资料，暂不能读写私人资料、修改身份、发私信或管理群聊。请勿在本次行动中重试此操作。'
    }
    return ''
  }
  observe(text, owner = true, event = '') {
    if (this.group && !event && !noMemory(text) && !offlineReason(text, { group: true })) {
      for (const url of publicLinks(text)) {
        this.postedLinks.add(url)
        if (!this.allowed.includes(url)) this.allowed.push(url)
      }
      if (!privateMaterial(text)) this.publicQueries.push(text)
    } else if (this.group && !event && text) this.privateFields.push(text)
    if (noMemory(text) && (owner || !this.group)) {
      this.protect = true
      this.context?.book.markProtected()
    }
    this.offlineCause ||= offlineReason(text, { group: this.group, peer: !owner })
    if (this.offlineCause || this.protect) this.web = false
  }
  inbox() {
    const r = this.room()
    if (this.mail || this.reviewAt != null) return []
    const s = this.store
    if ((s.last(this.id)?.seq || 0) <= this.through) return []
    const news = s.perspective(this.id, this.actor).turns.filter(t => t.seq > this.through)
    this.through = news.at(-1)?.seq ?? this.through
    this.context?.book.link(
      'message',
      news.map(x => x.seq),
    )
    for (const t of news) {
      this.seen.add(t.seq)
      if (t.hasPic && !t.self) this.pendingPictures.add(t.seq)
      if (!t.self) this.observe(t.text, t.from === this.view.members[0], t.event)
      if (r.kind === 'direct') this.privateFields.push(t.text, t.reply)
    }
    s.processed(
      r,
      this.actor,
      news.map(t => ({ ...t, missingPic: t.hasPic || t.missingPic })),
    )
    return news
      .filter(t => !t.self && t.seq > this.anchor)
      .map(t => ({ ...t, text: t.text.slice(0, 900).replace(/\[附图\d+\]/g, '[新图片，未附原图]') }))
  }
  invoke(name, args) {
    // Independent lookups and isolated calculations can overlap. Reading a
    // returned link, sending a message or accessing state is an ordering barrier.
    // Wait for the last authorized calls before terminating on overflow.
    // A refused fourth lookup must not abort three already authorized ones.
    const parallel =
      this.scheduled++ < this.controls.steps &&
      ['web_search', 'search_papers', 'run_experiment'].includes(name)
    const prior = this.queue
    // Tools submitted together must not treat a sibling tool's pending
    // response as information the model already acted on.
    const revision =
      name === 'send_group_message'
        ? this.outbox?.revision(args?.group)
        : this.coord && {
            number: this.coord.revision,
            seen: this.requestSeen || new Set(this.seen),
          }
    const call = (parallel ? this.preceding : prior).then(() => this.call(name, args, revision))
    const settled = call.then(
      () => {},
      () => {},
    )
    if (parallel) this.queue = Promise.all([prior, settled]).then(() => {})
    else this.preceding = this.queue = settled
    return call
  }
  async call(name, args, revision) {
    const { store: s, actor, run, signal } = this
    if (signal.aborted || s.closed) return { ok: false, error: '会话已结束。' }
    if (this.steps >= this.controls.steps) {
      this.terminate?.(new ActionLimit('已达到工具步数上限。', 'steps'))
      return { ok: false, error: '已达到工具步数上限。' }
    }
    this.steps++
    const known = Object.hasOwn(this.definitions, name)
    const publicSend = [
      'send_group_message',
      'send_message',
      'send_image',
      'mention_member',
      'request_review',
    ].includes(name)
    const recalling = name === 'search_context' && args?.scope === 'experience'
    const outbound = ['web_search', 'search_papers', 'read_source'].includes(name)
    const download =
      (name === 'lab_library' && args?.action === 'fetch_pdf') || (name === 'workspace_import' && args?.url)
    const started = Date.now()
    const log = s.run(
      "INSERT INTO agent_calls(run,tool,args,result,status,started) VALUES(?,?,?,'','running',?)",
      run,
      known ? name : 'unknown',
      this.protect
        ? '[受保护]'
        : this.reviewAt != null
          ? '[个人记忆整理]'
          : recalling
            ? '[本人话题检索]'
            : outbound || (download && name === 'workspace_import')
              ? '[未提交查询]'
              : publicSend
                ? '[待提交]'
                : name === 'workspace_run'
                  ? clip({ engine: args?.engine || 'powershell', length: args?.code?.length })
                  : name === 'lab_trial' && args && JSON.stringify(args).length > 6000
                    ? clip({
                        codeLength: typeof args.code === 'string' ? args.code.length : undefined,
                        notice: '大型实验参数省略，已运行的脚本可按实验编号查阅。',
                      })
                    : clip(args),
      started,
    ).lastInsertRowid
    s.run('UPDATE agent_runs SET steps=steps+1 WHERE id=?', run)
    this.emit(this.id)
    let result, op, pageImage
    const context = this.context,
      book = context?.book,
      priorWork = book?.taskId
    try {
      const r = this.room()
      // Observe a late privacy instruction even when the native client is
      // still thinking and has not yet collected the next inbox page.
      if ((outbound || download) && (s.last(this.id)?.seq || 0) > this.through) {
        for (const row of s.all(
          "SELECT body,sender FROM messages WHERE room=? AND seq>? AND sender<>? AND event=''",
          this.id,
          Math.max(this.joined, this.through),
          this.actor,
        )) {
          this.observe(row.body, row.sender === 'me')
        }
      }
      const reason = this.restriction(name)
      if (reason && (outbound || download))
        throw webNotice(reason, !this.web || this.protect ? 'offline' : 'permission', 'action')
      check(!reason, reason)
      check(known && this.tools.some(t => t.name === name), '本次行动启动时没有授权此工具。')
      check(!this.partialOutput, '上次输出未完整结束，本条工具请求未执行。请拆分内容并重新提交完整参数。')
      const parsed = this.definitions[name].schema.safeParse(args)
      if (this.desk && name === 'read_file' && !parsed.success)
        throw new Notice(
          'read_file 只接受资料编号。已发布原件用 get_shared_artifact，项目路径请在 workspace_run 中读取。',
        )
      if (
        !parsed.success &&
        this.study &&
        (name.startsWith('lab_') ||
          ['send_message', 'mention_member', 'update_working_memory'].includes(name))
      )
        throw new Notice(studyIssue(name, args, parsed.error.issues[0]))
      check(parsed.success, '参数格式不符，请核对工具说明。不要传入身份、路径或会话编号。')
      const a = parsed.data
      const group = this.definitions[name].group
      const board = this.study?.project || this.job?.sharedProject
      if (board && a.project && ['read_source', 'list_sources'].includes(name))
        check(a.project === board, '只能读取当前项目的来源。')
      if (this.external && ['read_file', 'list_files'].includes(name)) {
        const shared =
          name === 'list_files'
            ? a.project
            : s.one('SELECT project FROM agent_files WHERE id=?', a.file)?.project
        check(shared, '已读外部资料，本轮只可取当前群授权的共享项目文件。')
      }
      if (this.study) {
        if (a.project) check(a.project === this.study.project, '只能访问当前课题项目。')
        if (name === 'read_file')
          check(
            s.one('SELECT 1 FROM agent_files WHERE project=? AND id=?', this.study.project, a.file),
            '只可读取本课题成果。',
          )
        if (name === 'lab_finding' && a.invite) check(this.enabled('mention_member'), '未授权邀请成员。')
        if (name === 'lab_finding' && a.links.some(x => x.kind === 'file'))
          check(this.enabled('read_file'), '没有文件权限。')
        if (name === 'lab_finding' && a.links.some(x => x.kind === 'web'))
          check(
            !this.disabled.includes('read_source') && !this.disabled.includes('list_sources'),
            '没有资料引用权限。',
          )
      }
      let data, verifyPublication
      if (context?.copiesPrivate) {
        const recipient =
          name === 'send_private_message'
            ? resolveRecipient(this, a.member).id
            : r.kind === 'direct' && ['send_message', 'send_image'].includes(name)
              ? 'me'
              : undefined
        const reading = [
          'read_group_history',
          'get_group_info',
          'get_member_profile',
          'search_memory',
          'read_file',
          'list_files',
          'wait_for_messages',
          'get_working_memory',
          'load_checkpoint',
          'read_original_messages',
          'read_context_summary',
          'search_context',
          'search_research',
          'get_context_status',
        ].includes(name)
        // Cross-room sends are checked against the resolved target in Delivery.safe.
        if (name === 'send_message' && r.kind === 'group' && context.copiesPrivate(a)) {
          verifyPublication = () =>
            check(
              !a.quote &&
                !this.protect &&
                !book?.protect &&
                !this.external &&
                !book?.external &&
                !this.job &&
                authoredPublicText(s, this.room(), this.actor, a.text),
              publicTextHint,
            )
          verifyPublication()
        } else if (!reading && name !== 'send_group_message') context.ensureSafe(a, recipient)
      }
      context?.onTool(name)
      if (name !== 'send_group_message' && group !== '研究') op = book?.begin(name, a, log)
      if (name === 'send_group_message') {
        data = await this.outbox.send(a, {
          log,
          revision,
          generation: this.remaining,
          external: () => this.external,
          protected: () => this.protect,
          localCount: () => this.posts.length,
          steps: this.steps,
          canReview: () => this.canReview?.() ?? true,
        })
      } else if (op?.replay) {
        data = op.replay
        if (book.external) this.external = true
      } else if (name === 'consolidate_memory') {
        check(context?.review && !this.protect && !this.external, '没有可用的整理资料。')
        data = context.review.commit(a.changes)
      } else if (group === '研究室') {
        data = await studyTool(this, name, a)
        if (name === 'workspace_import' && data.url && !this.protect)
          s.run('UPDATE agent_calls SET args=? WHERE id=?', clip({ url: data.url }), log)
        if (data.jpeg) {
          pageImage = data.jpeg
          delete data.jpeg
          data.image = '本次 MCP 回执附有原页图片。若客户端未显示，请勿宣称已读原图。'
        }
      } else if (group === '上下文') {
        check(context, '这次会话没有绑定持久化工作空间。')
        data = await useContext(context, name, a, signal, this)
      } else if (name === 'list_sources') {
        const scope = sourceScope(s, r, actor, board || a.project || 0)
        const list = a.card ? versionList(scope, a.card, a.before) : sourceList(scope, { ...a, limit: 6 })
        data = {
          ...list,
          items: list.items.map(({ version, ...x }) =>
            version
              ? {
                  ...x,
                  snapshot: version.id,
                  total: version.total,
                  fetchedBy: version.actor,
                  readers: version.readers.map(m => ({ actor: m.actor, through: m.through })),
                  completeness: version.completeness,
                }
              : x,
          ),
        }
        if (list.items.length) this.external = true
      } else if (name === 'read_shared_experiment') {
        const entry = workExperiment(s, r, actor, a.entry, this.job)
        const payload = JSON.stringify({ code: entry.input, output: entry.body })
        const offset = a.offset || 0
        check(offset < payload.length, '超出实验记录范围。')
        const fragment = payload.slice(offset, offset + 2800)
        data = {
          entry: entry.id,
          actor: entry.actor,
          seq: entry.seq,
          offset,
          fragment,
          nextOffset: offset + fragment.length < payload.length ? offset + fragment.length : undefined,
        }
      } else if (group === '研究') {
        const kind = research[name]
        if (kind === 'experiment') check(!!a.code !== !!a.replay, '请在 code 和 replay 中选一个。')
        if (a.replay) check(this.enabled('read_shared_experiment'), '没有读取共享实验的权限。')
        const original = a.replay ? experimentScript(s, r, actor, a.replay, this.job) : null
        const input = a.query || a.url || a.code || original?.input
        const { url, project, ...page } = a
        // Previously shared URLs remain useful after private recall. No new
        // links from private material are registered on the shared board.
        const scope =
          this.group &&
          !this.study?.blind &&
          !this.protect &&
          kind !== 'experiment' &&
          (kind === 'read' || board)
            ? sourceScope(s, r, actor, board || project || 0)
            : null
        const address = kind === 'read' && sourceURL(input)
        const canShare =
          scope &&
          ((!this.confidential && scope.project) ||
            (address && (this.postedLinks.has(address) || knownURL(scope, address))))
        const receipt = await runTool({
          kind,
          input,
          searchEngine: a.engine,
          begin: params => {
            if (outbound && !this.protect)
              s.run('UPDATE agent_calls SET args=? WHERE id=?', clip(params), log)
            op = book?.begin(name, params, log)
            return op?.replay
          },
          enabled: { web: this.web && r.web, lab: r.lab },
          signal,
          allowed: this.allowed,
          view: this.view,
          engine: this.engine,
          cache: this.searches,
          publicQueries: [
            ...this.publicQueries,
            ...(context?.publicWork || []).flatMap(x => [x.subject, x.title, x.text]),
          ],
          privateFields: [...this.privateFields, ...(context?.linkedFields || [])],
          restricted: context?.linkedFields || [],
          page: kind === 'read' ? page : undefined,
          source:
            kind === 'experiment'
              ? undefined
              : {
                  local: this.localPages,
                  shared: canShare ? scope : null,
                  guard: () => {
                    const reason = this.restriction(name)
                    check(!reason, reason)
                  },
                  limit: context?.level >= 3 ? 380 : context?.level >= 2 ? 740 : context?.level ? 1300 : 2200,
                },
        })
        const changed = this.restriction(name)
        check(!changed, changed)
        check(receipt.ok, receipt.body || '工具没有返回结果。')
        for (const source of receipt.sources || []) this.allowed.push(source.url)
        if (name !== 'run_experiment') this.external = true
        if (!this.confidential && !receipt.reused)
          this.evidence.push({ kind, input, ...receipt, original: original?.id })
        data = {
          output: receipt.body,
          ...(receipt.page ? { page: receipt.page } : {}),
          ...(original
            ? {
                original: original.id,
                matches: original.body === receipt.body,
                notice: '仅比较两次输出文本，方法仍需核对。',
              }
            : {}),
          sources: receipt.sources || [],
          ...(receipt.engine ? { engine: receipt.engine } : {}),
          ...(receipt.replayed
            ? { replayed: true, previousReceipt: receipt.previousReceipt, notice: receipt.notice }
            : {}),
          ...(receipt.reused ? { reused: true } : {}),
        }
      } else if (group === '空间' || group === '协作') data = await workspace(this, name, a, revision)
      else data = await social(this, name, a, revision, verifyPublication)
      if (
        this.outbox &&
        [
          'read_group_history',
          'read_original_messages',
          'read_context_summary',
          'get_working_memory',
          'load_checkpoint',
          'read_file',
          'search_memory',
          'search_context',
        ].includes(name)
      )
        this.outbox.remember(data)
      if (this.study && !s.closed && !op?.replay) afterStudyTool(this, name, a, data)
      book?.end(op, { ok: true, ...data })
      if (op?.id && book?.taskId && !book.protect && data?.sent !== false)
        data = { ...data, workReceipt: op.id }
      op = null
      if (name === 'read_group_history') book?.touchTool(name)
      if (name === 'read_group_history')
        book?.link(
          'message',
          (data.items || []).map(x => x.seq ?? x.id),
        )
      if (name === 'read_file') {
        book?.touchTool('read_file')
        book?.link('file', [a.file])
      }
      if (name === 'search_memory') {
        book?.touchTool('search_memory')
        book?.link(
          'note',
          (data.items || []).map(x => x.id),
        )
      }
      const personalFile =
        (name === 'list_files' && !a.project) ||
        (name === 'read_file' && !s.one('SELECT project FROM agent_files WHERE id=?', a.file)?.project)
      if (personalFile) this.privateFiles = true
      if (
        ['write_memory', 'edit_memory', 'write_diary', 'update_relationship', 'update_identity'].includes(
          name,
        )
      )
        this.privateFields.push(...privateText(a.text))
      if (
        workTools.includes(name) ||
        (name === 'search_context' && a.scope === 'experience') ||
        (historyTools.includes(name) && r.kind === 'direct') ||
        name === 'search_memory' ||
        (name === 'read_group_history' && r.kind === 'direct') ||
        personalFile
      ) {
        this.confidential = true
        if (!personalFile)
          this.privateFields.push(
            ...privateText(name === 'search_memory' ? data.items?.map(x => x.text) : data),
          )
      }
      signal.throwIfAborted()
      const inbox = this.inbox()
      const changes = this.study ? studyInbox(this) : []
      result = {
        ok: true,
        ...data,
        ...(inbox.length ? { inbox } : {}),
        ...(changes.length ? { changes } : {}),
        stepsLeft: this.controls.steps - this.steps,
        ...(this.remaining != null ? { nextRequests: this.remaining } : {}),
      }
    } catch (e) {
      book?.end(
        op,
        { ok: false, error: e instanceof Notice ? e.message : '操作未完成' },
        !(e instanceof Notice) &&
          !['web_search', 'search_papers', 'read_source', 'run_experiment'].includes(name),
      )
      result = {
        ok: false,
        error: e instanceof Notice ? e.message : '操作未完成。',
        ...(webFailure(e) ? { network: webFailure(e) } : {}),
        stepsLeft: this.controls.steps - this.steps,
        ...(this.remaining != null ? { nextRequests: this.remaining } : {}),
      }
      if (!signal.aborted && !s.closed)
        try {
          const inbox = this.inbox()
          if (inbox.length) result.inbox = inbox
          const changes = this.study ? studyInbox(this) : []
          if (changes.length) result.changes = changes
        } catch {}
    }
    if (!s.closed && context?.review && !signal.aborted) {
      const done = context.review.committed
      if (done) {
        result.stepsLeft = 0
        result.nextRequests = 0
        result.limitNotice = '已保存本轮整理决定，回顾结束。'
      } else if (result.nextRequests === 0) {
        result.limitNotice = '本轮没有剩余模型请求，未通过核验的决定不会保存。'
      }
    } else if (!s.closed && context && !signal.aborted) {
      if (
        this.study &&
        book.taskId &&
        (book.taskId !== priorWork || name === 'update_working_memory') &&
        this.enabled('get_working_memory') &&
        !book.protect
      ) {
        result.currentWork = book.taskId
      }
      const warning = book.requestAlert(result.stepsLeft, this.remaining, this.deadline)
      if (warning) result.limitNotice = warning
      if (context.level >= 1) result.contextNotice = '已使用较多窗口。可保存阶段进度，按需取回原文。'
      result = context.truncateTool(name, result, args)
    }
    if (!s.closed) {
      if (publicSend && !this.protect)
        s.run(
          'UPDATE agent_calls SET args=? WHERE id=?',
          result.sent === true ? clip(args) : '[未提交内容]',
          log,
        )
      s.run(
        'UPDATE agent_calls SET result=?,status=?,ended=? WHERE id=?',
        this.protect
          ? clip({ ok: result.ok, protected: true })
          : recalling
            ? clip({
                ok: result.ok,
                error: result.error,
                via: result.via,
                found: result.items?.length || 0,
                notice: '个人原文仅返回给本人，可在上下文查看来源。',
              })
            : clip(result, 12000),
        result.ok ? 'ok' : 'error',
        Date.now(),
        log,
      )
      this.emit(this.id)
    }
    if (pageImage && result.ok) Object.defineProperty(result, 'labJpeg', { value: pageImage })
    return result
  }
}
