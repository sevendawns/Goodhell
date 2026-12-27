import { check } from '../store.mjs'
import { requireTopic, roleName } from './core.mjs'
import { tasksFor, evidence } from './board.mjs'
import { publicDoc, readerLists } from './library.mjs'
import { budget } from './limits.mjs'
import { portable } from './portable.mjs'
import { sourceReceipts } from '../public-sources.mjs'

export const stateLabel = {
  draft: '未启动',
  running: '研究中',
  waiting: '等反馈',
  paused: '已暂停',
  interrupted: '中断待核对',
  exhausted: '本轮已结束',
  finished: '已结题',
  archived: '已归档',
}
export const taskLabel = {
  open: '待认领',
  working: '进行中',
  done: '已提交',
  review: '等复核',
  verified: '复核通过',
}
export const relLabel = {
  entry: '观点',
  doc: '文献',
  annotation: '批注',
  trial: '实验',
  file: '成果',
  task: '任务',
  message: '讨论',
  meeting: '组会',
  web: '网页快照',
}
export const stamp = n => new Date(n).toLocaleString('zh-CN', { hour12: false })
export function money(n, provider) {
  return (provider === 'anthropic' ? '$' : '¥') + (n / 1e9).toFixed(4)
}
export function entries(s, t, limit = -1) {
  const rows = s.all('SELECT * FROM lab_entries WHERE topic=? ORDER BY id DESC LIMIT ?', t.id, limit)
  const resolved = evidence(
    s,
    t,
    rows.map(x => x.id),
  )
  return rows.map(x => ({ ...x, ...resolved.get(x.id) }))
}
export function bundle(s, topic) {
  const t = requireTopic(s, topic)
  const name = actor => roleName(s, actor)
  const docs = s.all(
    `SELECT d.* FROM lab_documents d JOIN lab_sources a ON d.id=a.doc WHERE a.topic=? ORDER BY d.id`,
    topic,
  )
  const trials = s.all('SELECT * FROM lab_trials WHERE topic=? AND private=0 ORDER BY id', topic)
  const read = readerLists(s, t, docs)
  const members = s.room(t.room).members.map(id => ({ id, name: name(id) }))
  return {
    format: 'Goodhell Research Lab 1',
    created: Date.now(),
    topic: t,
    members,
    entries: entries(s, t).reverse(),
    websites: sourceReceipts(s, t),
    documents: docs.map(d => ({ ...publicDoc(d), digest: d.digest, readers: read.get(d.id) || [] })),
    annotations: s.all('SELECT * FROM lab_annotations WHERE topic=? ORDER BY id', topic),
    trials,
    tasks: tasksFor(s, t),
    budget: budget(s, t),
    taskHistory: s.all('SELECT * FROM lab_task_history WHERE topic=? ORDER BY id', topic),
    tracking: s.all(
      `SELECT x.id,x.batch,x.started,x.ended,x.found,x.matched,x.reason,w.query,w.days
     FROM lab_checks x JOIN lab_watch w ON x.batch=w.batch JOIN lab_runs b ON b.id=x.batch
     WHERE b.topic=? ORDER BY x.id`,
      topic,
    ),
    artifacts: s.all(
      `SELECT v.*,f.actor,f.name,d.path,d.manifest,d.digest,d.size FROM lab_versions v JOIN agent_files f ON v.file=f.id
        LEFT JOIN lab_artifacts d ON d.file=v.file AND d.topic=v.topic WHERE v.topic=? ORDER BY v.file,v.version`,
      topic,
    ),
    meetings: s.all('SELECT * FROM lab_meetings WHERE topic=? ORDER BY id', topic),
    events: s.all("SELECT * FROM lab_events WHERE topic=? AND kind<>'basis' ORDER BY id", topic),
    messages: s.all(
      'SELECT seq,sender,body,quote,created,event FROM messages WHERE room=? ORDER BY seq',
      t.room,
    ),
    spending: s.all(
      `SELECT r.id,r.created,r.minutes,r.calls,r.nano,r.ended,count(c.usage) used,
      coalesce(sum(coalesce(c.actual,c.held)) FILTER(WHERE u.provider='deepseek'),0) charged,
      coalesce((SELECT nano FROM lab_usd_limits WHERE batch=r.id),0) usdNano,
      coalesce(sum(coalesce(c.actual,c.held)) FILTER(WHERE u.provider='anthropic'),0) usdCharged,
      count(CASE WHEN u.provider IN ('deepseek','anthropic') THEN 1 END) apiRequests,
      EXISTS(SELECT 1 FROM lab_limits l WHERE l.batch=r.id AND l.provider NOT IN ('deepseek','anthropic')) hasCounted
      FROM lab_runs r LEFT JOIN lab_charges c ON c.batch=r.id LEFT JOIN usage_log u ON u.id=c.usage WHERE r.topic=? GROUP BY r.id ORDER BY r.id`,
      topic,
    ),
  }
}
// Escape untrusted Markdown, including embedded images/HTML that could cause a network request
// merely by opening the report in a desktop editor.
const safe = x =>
  String(x ?? '')
    .replace(/[\u0000-\u001f\u007f]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/([\\\x60*_{}[\]()<>#!~|$])/gu, '\\$1')
const noData = '尚无记录。'
export function render(s, data, title) {
  const {
    topic: t,
    budget: b,
    entries: items,
    documents: docs,
    annotations,
    trials,
    tasks,
    meetings,
    artifacts,
    spending,
  } = data
  const name = id => safe(roleName(s, id))
  const link = x =>
    relLabel[x.kind] +
    ' #' +
    x.target +
    (x.page ? (x.kind === 'file' ? ' v' : x.kind === 'web' ? ' 字符 ' : ' p.') + x.page : '') +
    '（' +
    x.relation +
    '）'
  const replaced = new Set(items.filter(i => i.previous).map(i => i.previous))
  const doubts = new Set(
    items.flatMap(i =>
      i.links.filter(l => l.kind === 'entry' && ['反驳', '质疑'].includes(l.relation)).map(l => l.target),
    ),
  )
  const key = items.filter(i => ['结论', '反例', '成果', '分歧', '决策'].includes(i.kind))
  const unsettled = items.filter(
    i =>
      ['待验证', '部分支持', '有争议', '搁置'].includes(i.status) ||
      doubts.has(i.id) ||
      (i.kind === '结论' && !i.roots.some(d => d.verified)),
  )
  const out = [
    '# ' + safe(t.title) + ' · ' + safe(title),
    '',
    stamp(data.created) +
      ' · ' +
      stateLabel[t.state] +
      ' · ' +
      data.members.map(x => safe(x.name)).join('、'),
    '',
    safe(t.goal),
    '',
    safe(t.reason),
    '',
    '## 阶段发现与争议',
    '',
    '共 ' +
      docs.length +
      ' 份资料、' +
      items.length +
      ' 条观点、' +
      trials.filter(x => x.ok).length +
      ' 次成功计算、' +
      trials.filter(x => x.replay).length +
      ' 次原样复算。' +
      tasks.filter(x => ['verified', 'done'].includes(x.status)).length +
      '/' +
      tasks.length +
      ' 项任务已提交或通过复核。',
    '',
    '以下判断由成员提出。资料编号表示来源可回查，不裁定其可靠性。相同原件与相同代码、输入和环境只计一个来源。输出一致不能证明方法正确。',
    '',
  ]
  if (!key.length) out.push('尚无成员提交阶段性结论、反例或决策。')
  for (const x of key.slice(-24).reverse()) {
    const basis = x.roots.filter(p => p.verified)
    out.push(
      '- #' +
        x.id +
        ' ' +
        name(x.actor) +
        ' · ' +
        x.kind +
        ' · ' +
        safe(x.title) +
        '（' +
        x.status +
        (doubts.has(x.id) ? '，受到质疑' : '') +
        (replaced.has(x.id) ? '，已有后续修订' : '') +
        '） · ' +
        safe(x.body.slice(0, 420)) +
        (basis.length
          ? ' · ' +
            basis
              .map(
                p =>
                  (p.direct ? '' : '间接关联 ') +
                  (p.kind === 'doc'
                    ? p.locations.map(loc => '文献 #' + loc.id + ' p.' + loc.page).join('、')
                    : p.kind === 'web'
                      ? p.locations.map(loc => '网页快照 #' + loc.id + ' 字符 ' + loc.page).join('、')
                      : '实验 #' + p.runs.join(',')) +
                  '（' +
                  p.relations.join('、') +
                  '）',
              )
              .join('、')
          : ' · 尚无具体原页或成功实验依据'),
    )
  }
  out.push('', '## 待核实与下一步', '')
  if (!unsettled.length) out.push('暂无单独标记的待核实观点。')
  for (const x of unsettled)
    out.push(
      '- #' +
        x.id +
        ' ' +
        safe(x.title) +
        ' · ' +
        (doubts.has(x.id) ? '存在异议' : x.status) +
        (x.roots.some(d => d.verified) ? '' : ' · 尚无原页或实验依据'),
    )
  for (const x of tasks)
    out.push(
      '- 任务 #' +
        x.id +
        ' ' +
        taskLabel[x.status] +
        ' · ' +
        safe(x.title) +
        ' · ' +
        (x.assignee ? name(x.assignee) : '未认领') +
        (x.entry ? ' · 源自观点 #' + x.entry : '') +
        (x.parent ? ' · 上级任务 #' + x.parent : '') +
        (x.result ? ' · ' + safe(x.result) : '') +
        (x.review ? ' · 复核 ' + name(x.reviewer) + ' ' + safe(x.review) : ''),
    )
  const reviews = data.taskHistory.filter(x => ['退回', '通过', '提交', '调整成员'].includes(x.op))
  if (reviews.length) {
    out.push('', '## 历次交付与复核', '')
    for (const x of reviews)
      out.push(
        '- 任务 #' +
          x.task +
          ' · ' +
          stamp(x.created) +
          ' · ' +
          name(x.actor) +
          ' ' +
          x.op +
          ' · ' +
          safe(x.op === '提交' ? x.result : x.op === '调整成员' ? taskLabel[x.status] : x.review),
      )
  }
  out.push('', '## 观点演变', '')
  if (!items.length) out.push(noData)
  for (const x of items) {
    out.push(
      '### #' + x.id + ' ' + safe(x.title),
      '',
      name(x.actor) + ' · ' + stamp(x.created) + ' · ' + x.kind + ' · ' + x.certainty + ' · ' + x.status,
      '',
      safe(x.body),
      '',
    )
    if (x.previous) out.push('由 #' + x.previous + ' 修订。' + safe(x.reason), '')
    if (x.links.length) out.push(x.links.map(link).join('、'), '')
    else out.push('无已登记直接依据。', '')
  }
  out.push('## 文献与阅读', '')
  if (!docs.length) out.push(noData)
  for (const x of docs) {
    out.push(
      '- 文献 #' +
        x.id +
        ' ' +
        safe([x.title, x.authors, x.published, x.source, x.doi, x.url].filter(Boolean).join(' · ')) +
        ' · 发现者 ' +
        name(x.actor) +
        ' · ' +
        (x.pages ? x.pages + ' 页原件' : x.hasAbstract ? '只有题录与摘要' : '只有题录') +
        (x.readers.length
          ? ' · ' +
            x.readers
              .map(r => name(r.actor) + ' ' + r.status + ' ' + r.seen + '/' + r.total + ' 段')
              .join('、')
          : ' · 未见阅读回执'),
    )
    for (const a of annotations.filter(a => a.doc === x.id))
      out.push(
        '  - 批注 #' +
          a.id +
          ' ' +
          name(a.actor) +
          ' ' +
          a.kind +
          (a.page ? ' p.' + a.page : '') +
          ' · ' +
          safe(a.body) +
          (a.cites ? ' · 引用文献 #' + a.cites : ''),
      )
  }
  if (data.websites?.length) {
    out.push(
      '',
      '## 网页取回记录',
      '',
      '相同网址的快照及续读段按一个来源追踪。取回只表示工具交付过内容，不能证明阅读全文或独立复核。原件留在本机。',
      '',
    )
    for (const x of data.websites)
      out.push(
        '- 快照 #' +
          x.id +
          (x.prior ? ' 续自 #' + x.prior : '') +
          ' ' +
          safe(x.title) +
          ' · ' +
          safe(x.url) +
          ' · ' +
          stamp(x.created) +
          ' · ' +
          name(x.actor) +
          ' 抓取 · ' +
          x.completeness +
          (x.remoteNext ? ' 待续读 ' + x.remoteNext : '') +
          ' · ' +
          x.digest.slice(0, 16) +
          ' · ' +
          x.readers.map(r => name(r.actor) + ' 取回 ' + r.chars + ' 字符，连续到 ' + r.through).join('、'),
      )
  }
  out.push('', '## 实验与复核', '')
  if (!trials.length) out.push(noData)
  for (const x of trials)
    out.push(
      '- 实验 #' +
        x.id +
        ' ' +
        safe(x.title) +
        ' · ' +
        name(x.actor) +
        ' · ' +
        (x.ok ? '运行成功' : '运行失败') +
        (x.replay
          ? ' · 复算 #' + x.replay + (x.matches == null ? ' 未确认' : x.matches ? ' 输出一致' : ' 输出不一致')
          : '') +
        ' · ' +
        safe(x.summary || '未附解释') +
        ' · 输出' +
        (x.output.length > 480 ? '节选' : '') +
        ' ' +
        safe(x.output.slice(0, 480)) +
        ' · 标识 ' +
        x.fingerprint.slice(0, 12),
    )
  out.push('', '## 组会与成果', '')
  if (!meetings.length && !artifacts.length) out.push(noData)
  for (const m of meetings)
    out.push(
      '- 组会 #' +
        m.id +
        ' ' +
        stamp(m.start) +
        ' · ' +
        safe(m.agenda) +
        ' · ' +
        (m.closed ? name(m.recorder) + ' 记录 ' + safe(m.minutes) : '尚未形成纪要'),
    )
  for (const f of artifacts)
    out.push(
      '- 成果 #' +
        f.file +
        ' v' +
        f.version +
        ' ' +
        safe(f.name) +
        ' · ' +
        name(f.actor) +
        (f.path
          ? ' · Shared/' +
            safe(f.path) +
            ' · ' +
            JSON.parse(f.manifest).length +
            ' 个文件 · 清单 SHA256 ' +
            f.digest
          : ''),
    )
  out.push('', '## 资源与范围', '')
  if (data.tracking.length)
    out.push(
      'Crossref 查新 ' +
        data.tracking.length +
        ' 次，共 ' +
        data.tracking.reduce((n, x) => n + x.found, 0) +
        ' 条新候选，未收录的题录不作为文献证据。',
      '',
    )
  for (const run of spending)
    out.push(
      '- 批次 #' +
        run.id +
        (run.hasCounted ? ' · 订阅与本地 ' + (run.used - run.apiRequests) + '/' + run.calls + ' 次' : '') +
        ' · API 请求 ' +
        run.apiRequests +
        ' 次 · 含待结算 ' +
        money(run.charged) +
        ' / ' +
        money(run.nano) +
        (run.usdNano
          ? ' · Claude API ' + money(run.usdCharged, 'anthropic') + ' / ' + money(run.usdNano, 'anthropic')
          : ''),
    )
  for (const g of b?.modelCaps || [])
    out.push(
      '- 型号合计 ' +
        safe(g.model || g.provider) +
        ' · ' +
        (g.nano ? '已请求 ' + g.used : g.used + '/' + g.calls) +
        ' 次' +
        (g.nano ? ' · 含预留 ' + money(g.charged, g.provider) + ' / ' + money(g.nano, g.provider) : ''),
    )
  if (b)
    for (const item of b.members)
      out.push(
        '- 当前批次 ' +
          name(item.actor) +
          ' · ' +
          safe(item.model) +
          ' · ' +
          (item.nano ? item.totals.used : item.totals.used + '/' + item.calls) +
          ' ' +
          item.unit +
          ' · ' +
          item.totals.tokens +
          ' tokens，' +
          item.totals.missing +
          ' 缺回执 · 已核算 ' +
          money(item.totals.confirmed, item.provider) +
          ' · 含预留 ' +
          money(item.totals.charges, item.provider) +
          (item.quota?.updated
            ? ' · 订阅保留线 ' +
              item.quota.floor +
              '%，启动前账号快照 ' +
              stamp(item.quota.updated) +
              ' ' +
              item.quota.windows
                .map(w => (w.minutes ? w.minutes + ' 分钟' : '账号') + '剩余 ' + w.remaining + '%')
                .join('、')
            : ''),
      )
  out.push(
    '',
    '订阅端按原生回合统计，内部推理请求数可能不同。费用按回执价格估算，缺失时保留预留额。未包含私人笔记、密封开题、原始 PDF、图片或内部思维过程。实验代码、数据、组会及公开讨论可在 JSON 导出中核查。',
  )
  return out.join('\n')
}
export function saveReport(s, topic, title) {
  const data = bundle(s, topic)
  const body = render(s, data, title)
  const n = s.run(
    'INSERT INTO lab_reports(topic,batch,title,body,created) VALUES(?,?,?,?,?)',
    topic,
    data.topic.current,
    title,
    body,
    data.created,
  ).lastInsertRowid
  return { id: n, title, body, created: data.created }
}
export function exportData(s, topic, format) {
  const data = bundle(s, topic)
  // The frozen raw report remains independent. Only a completed, public
  // explanation of this exact round can accompany an offline export.
  if (data.topic.current && (format === 'html' || format === 'bundle')) {
    const brief = s.one(
      `SELECT j.batch,j.report,j.author,j.ended,j.body FROM lab_briefs j
       JOIN lab_reports r ON r.id=j.report AND r.batch=j.batch
       WHERE r.topic=? AND j.batch=? AND j.state='ready'`,
      topic,
      data.topic.current,
    )
    if (brief) data.brief = { ...brief, body: JSON.parse(brief.body) }
  }
  if (format === 'html') return { text: portable(data), ext: 'html' }
  if (format === 'report') return { text: render(s, data, '研究报告'), ext: 'md' }
  if (format === 'bib') {
    // Identifiers and URL punctuation are meaningful (underscores, %, &, #).
    const quote = x => String(x).replace(/[\\{}\r\n]/gu, ' ')
    const rows = data.documents.map(x => {
      const fields = {
        title: x.title,
        author: x.authors,
        year: x.published.match(/\d{4}/)?.[0],
        doi: x.doi,
        url: x.url,
        howpublished: x.source,
      }
      return (
        '@misc{goodhell' +
        x.id +
        ',\n' +
        Object.entries(fields)
          .filter(([, v]) => v)
          .map(([k, v]) => '  ' + k + ' = {' + quote(v) + '}')
          .join(',\n') +
        '\n}'
      )
    })
    return { text: rows.join('\n\n'), ext: 'bib' }
  }
  check(
    ['bundle', 'trials', 'meetings', 'documents', 'events', 'entries', 'taskHistory'].includes(format),
    '不支持这种导出。',
  )
  return { text: JSON.stringify(format === 'bundle' ? data : data[format], null, 2), ext: 'json' }
}
