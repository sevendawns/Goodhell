// Local, network-free report. No research strings are HTML, script, style or selectors.
;(() => {
  'use strict'
  const db = JSON.parse(document.getElementById('dataset').textContent)
  const {
    entries,
    documents,
    annotations,
    meetings,
    tasks,
    taskHistory = [],
    trials,
    members,
    messages,
    artifacts,
    events,
    ledger,
    spending,
  } = db
  const names = new Map(members.map(x => [x.id, x.name]))
  const who = id =>
    names.get(id) || (id === 'me' ? '负责人' : id === 'system' ? '研究室' : id ? '原成员' : '未指定')
  const stamp = t => (t ? new Date(t).toLocaleString('zh-CN', { hour12: false }) : '时间未记录')
  const pct = x => (x * 100).toFixed(1) + '%'
  const cash = (x,usd=false) => (usd?'$':'¥') + (x / 1e9).toFixed(4)
  const txt = t => String(t ?? '')
  const tabNames = {
    home: '研究概览',
    entry: '观点与证据',
    doc: '文献',
    trial: '实验',
    task: '任务与组会',
    file: '成果',
    event: '全过程',
    cost: '用量',
  }
  const label = {
    entry: '观点',
    doc: '文献',
    annotation: '批注',
    meeting: '组会',
    task: '任务',
    trial: '实验',
    file: '成果',
    message: '讨论',
    web: '网页快照',
  }
  if (db.websites?.length) tabNames.web = '网页'
  const states = {
    draft: '未启动',
    running: '研究中',
    waiting: '等反馈',
    paused: '已暂停',
    interrupted: '中断',
    exhausted: '本轮到限',
    finished: '已结题',
    archived: '已归档',
  }
  const status = { open: '待认领', working: '进行中', review: '待复核', done: '已交付', verified: '通过复核' }
  const root = document.getElementById('content')
  const nav = document.getElementById('nav')
  const group = k => ({ message: 'event', meeting: 'task', annotation: 'doc' })[k] || k
  const list = (node, children) => {
    for (const x of children.flat(Infinity))
      if (x != null && x !== false) node.append(x instanceof Node ? x : document.createTextNode(txt(x)))
    return node
  }
  function el(tag, cls, ...children) {
    const node = document.createElement(tag)
    if (cls) node.className = cls
    return list(node, children)
  }
  const block = (cls, ...c) => el('div', cls, ...c)
  const stack = (...c) => block('stack', ...c)
  const panel = (...c) => el('section', 'panel', ...c)
  const title = s => el('h2', '', s)
  const heading = s => el('h3', '', s)
  const p = (s, cls = '') => el('p', cls, s)
  const small = s => el('small', '', s)
  const em = s => el('strong', '', s)
  const tag = (s, cls = '') => el('span', 'tag ' + cls, s)
  const tags = (...c) => block('tags', ...c)
  const empty = s => p(s, 'empty')
  const metric = (value, name) => block('metric', em(value), small(name))
  const more = (label, ...nodes) => el('details', '', el('summary', '', label), nodes)
  function button(cls, run, ...c) {
    const node = el('button', cls, ...c)
    node.type = 'button'
    node.addEventListener('click', run)
    return node
  }
  function go(kind, id = 0, page = 0) {
    const hash = '#' + kind + (id ? '/' + Number(id) : '') + (page ? '/' + Number(page) : '')
    if (location.hash === hash) render()
    else location.hash = hash
  }
  function jump(kind, id, page = 0, caption) {
    const name =
      caption ||
      (label[kind] || '查看') +
        ' #' +
        id +
        (page ? (kind === 'file' ? ' v' : kind === 'web' ? ' 字符 ' : ' p.') + page : '')
    return button('jump', () => go(kind, id, page), name + ' ↗')
  }
  const caution = x => ['反例', '分歧'].includes(x.kind) || ['否定', '有争议'].includes(x.status)
  const questions = new Set(
    entries.flatMap(x =>
      x.links.filter(l => l.kind === 'entry' && ['反驳', '质疑'].includes(l.relation)).map(l => l.target),
    ),
  )
  const replaced = new Set(entries.map(x => x.previous).filter(Boolean))
  const withSource = x => x.roots.some(y => y.verified)
  const reviewing = x =>
    caution(x) ||
    questions.has(x.id) ||
    (['结论', '证据'].includes(x.kind) && !withSource(x)) ||
    ['待验证', '部分支持', '搁置'].includes(x.status)
  const listed = [...entries].reverse()
  function labels(x) {
    return tags(
      tag(x.kind),
      tag(x.status, caution(x) ? 'bad' : 'gray'),
      tag(x.certainty, 'gray'),
      replaced.has(x.id) && tag('有后续版本', 'gray'),
      questions.has(x.id) && tag('受到质疑', 'bad'),
      !withSource(x) && tag('无具体原页或成功计算', 'bad'),
    )
  }
  function raw(label, body, code = false) {
    const out = more(label, el('pre', '', body))
    if (code) out.className = 'code'
    return out
  }
  function jsonBlock(text) {
    try {
      return JSON.stringify(JSON.parse(text), null, 2)
    } catch {
      return text
    }
  }
  function table(header, rows) {
    const tr = (cells, k = 'td') =>
      el(
        'tr',
        '',
        cells.map(c => el(k, '', c)),
      )
    return block(
      'tablebox',
      el(
        'table',
        '',
        el('thead', '', tr(header, 'th')),
        el(
          'tbody',
          '',
          rows.map(x => tr(x)),
        ),
      ),
    )
  }
  function chart(rows) {
    return block(
      'chart',
      rows.map(([name, score, measurement]) => {
        const fill = block('fill')
        fill.style.width = Math.max(0, Math.min(100, score * 100)) + '%'
        return block('bar', el('span', '', name), block('track', fill), em(measurement || pct(score)))
      }),
    )
  }
  function switcher(items, start, draw) {
    const menu = block('controls')
    const content = stack()
    function choose(key) {
      for (const [k, node] of buttons) node.setAttribute('aria-pressed', String(k === key))
      content.replaceChildren(draw(key))
    }
    const buttons = items.map(([key, label]) => [key, button('choice', () => choose(key), label)])
    menu.append(...buttons.map(x => x[1]))
    choose(start)
    return stack(menu, content)
  }
  function filterable(placeholder, items, renderItem, describe) {
    const field = el('input')
    field.type = 'search'
    field.placeholder = placeholder
    field.setAttribute('aria-label', placeholder)
    const target = block('list')
    let last = []
    function run() {
      const key = field.value.toLocaleLowerCase().trim()
      last = items.filter(row => !key || describe(row).toLocaleLowerCase().includes(key))
      target.replaceChildren()
      page(0)
    }
    function page(at) {
      for (const row of last.slice(at, at + 30)) target.append(renderItem(row))
      if (at + 30 < last.length) {
        const next = button(
          'choice',
          () => {
            next.remove()
            page(at + 30)
          },
          '再显示 30 条',
        )
        target.append(next)
      }
      if (!last.length) target.append(empty('没有符合条件的记录。'))
    }
    field.addEventListener('input', run)
    run()
    return stack(block('search', field), target)
  }
  function split(index, detail) {
    const cols = block('cols', index, stack(detail))
    // Small screens show the current detail first. Keep the catalog reachable.
    if (matchMedia('(max-width:810px)').matches) {
      const open = button('choice', () => index.scrollIntoView({ block: 'center' }), '浏览本页目录 ↓')
      cols.lastElementChild.prepend(open)
    }
    return cols
  }
  function refs(kind, id) {
    const linked = listed.filter(x => x.links.some(l => l.target === id && l.kind === kind))
    return linked.length
      ? stack(
          heading('引用与回应'),
          linked.map(x =>
            button(
              'item',
              () => go('entry', x.id),
              small(
                x.links
                  .filter(l => l.target === id && l.kind === kind)
                  .map(l => l.relation)
                  .join('、') +
                  ' · ' +
                  who(x.actor) +
                  ' · ' +
                  x.kind +
                  ' #' +
                  x.id,
              ),
              em(x.title),
            ),
          ),
        )
      : small('尚无后续观点链接。')
  }
  function provenance(x) {
    if (!x.roots.length) return small('当前没有登记可回查的原页或计算。')
    const links = x.roots.map(y => {
      const nodes =
        y.kind === 'trial'
          ? y.runs.map(n => jump('trial', n))
          : y.kind === 'web'
            ? y.locations.map(q => jump('web', q.id, q.page))
            : y.locations?.length
              ? y.locations.map(q => jump('doc', q.id, q.page))
              : y.pages.length
                ? y.pages.map(n => jump('doc', y.id, n))
                : [jump('doc', y.id)]
      return block(
        'card',
        small(
          (y.direct === false ? '间接关联 · ' : '') +
            (y.relations?.join('、') || '关联') +
            ' · ' +
            (y.verified ? '有原页或计算记录' : '尚未核对'),
        ),
        em(y.title),
        tags(nodes),
      )
    })
    return stack(
      heading('可追溯来源 · ' + x.roots.filter(y => y.verified).length + ' 个有原页或计算记录'),
      links,
      small('同源文献与原样复算合并展示。引用、质疑、检验表示不同关系，链接本身不能证明观点正确。'),
    )
  }
  function finding(id) {
    const x = listed.find(y => y.id === id) || listed[0]
    if (!x) return empty('还没有公开观点。')
    const related = tasks.filter(y => y.entry === x.id)
    const detail = panel(
      labels(x),
      title(x.title),
      small('#' + x.id + ' · ' + who(x.actor) + ' · ' + stamp(x.created)),
      p(x.body),
      x.previous &&
        block(
          'notice',
          em('修订理由'),
          p(x.reason),
          jump('entry', x.previous, 0, '打开原观点 #' + x.previous),
        ),
      !!x.links.length &&
        stack(
          heading('直接关联'),
          tags(
            x.links.map(l =>
              jump(
                l.kind,
                l.target,
                l.page,
                l.relation +
                  ' · ' +
                  label[l.kind] +
                  ' #' +
                  l.target +
                  (l.page ? (l.kind === 'file' ? ' v' : l.kind === 'web' ? ' 字符 ' : ' p.') + l.page : ''),
              ),
            ),
          ),
        ),
      provenance(x),
      refs('entry', x.id),
      !!related.length &&
        stack(
          heading('引出的任务'),
          related.map(y => jump('task', y.id, 0, '#' + y.id + ' ' + y.title)),
        ),
    )
    return split(
      filterable(
        '查找标题、正文或研究员',
        listed,
        y =>
          button(
            'item' + (x.id === y.id ? ' active' : ''),
            () => go('entry', y.id),
            small('#' + y.id + ' · ' + who(y.actor) + ' · ' + y.kind),
            em(y.title),
            small(y.status + (questions.has(y.id) ? ' · 有异议' : '')),
          ),
        y => [y.title, y.body, y.kind, y.status, who(y.actor)].join(' '),
      ),
      detail,
    )
  }
  function library(kind, id, page) {
    const note = kind === 'annotation' && annotations.find(y => y.id === id)
    const x = documents.find(y => y.id === (note ? note.doc : id)) || documents[0]
    if (!x) return empty('没有关联文献。')
    const chosen = note?.page || page
    const comments = annotations.filter(y => y.doc === x.id)
    const citedBy = annotations.filter(y => y.cites === x.id)
    const original = block('stack')
    try {
      const link = new URL(x.url)
      if (link.protocol === 'https:' && !link.username && !link.password) {
        const a = el('a', '', '查看来源 ↗')
        a.rel = 'noreferrer noopener'
        a.target = '_blank'
        if (chosen && x.arxiv && /^\d{4}\.\d{4,5}(v\d+)?$/.test(x.arxiv))
          a.href = 'https://arxiv.org/pdf/' + x.arxiv + '#page=' + chosen
        else a.href = link.href
        original.append(a)
      }
    } catch {}
    const details = panel(
      tags(
        tag('文献 #' + x.id),
        tag(x.pages ? x.pages + ' 页原件' : x.hasAbstract ? '题录与摘要' : '仅题录', 'gray'),
        chosen > 0 && tag('相关页 p.' + chosen),
      ),
      title(x.title),
      p([x.authors, x.published, x.source, x.doi, x.tags].filter(Boolean).join(' · '), 'muted'),
      small('发现者 ' + who(x.actor) + ' · ' + x.origin),
      original,
      x.digest && raw('原件 SHA-256', x.digest),
      heading('阅读记录'),
      !x.readers.length
        ? small('暂无取回记录。')
        : table(
            ['成员', '登记状态', '取回正文段', '页数'],
            x.readers.map(y => [y.name, y.status, y.seen + ' / ' + y.total, y.pagesRead]),
          ),
      small('页码为本次导入 PDF 的物理页。线上版本可能更换。取回记录不能证明理解。'),
      !!comments.length &&
        stack(
          heading('个人评价与批注'),
          comments.map(y =>
            block(
              y.id === note?.id ? 'notice' : 'card',
              small('#' + y.id + ' · ' + who(y.actor) + ' · ' + y.kind + (y.page ? ' · p.' + y.page : '')),
              p(y.body),
              y.cites && jump('doc', y.cites),
            ),
          ),
        ),
      !!citedBy.length && tags(citedBy.map(y => jump('annotation', y.id, 0, '来自文献 #' + y.doc))),
      refs('doc', x.id),
    )
    return split(
      filterable(
        '查找标题、作者或 DOI',
        documents,
        y =>
          button(
            'item' + (x === y ? ' active' : ''),
            () => go('doc', y.id),
            small('文献 #' + y.id + ' · ' + (y.published || '年份未知')),
            em(y.title),
          ),
        y => [y.title, y.authors, y.tags, y.doi].join(' '),
      ),
      details,
    )
  }
  function website(id, position) {
    const rows = db.websites || []
    const x = rows.find(y => y.id === id) || rows[0]
    if (!x) return empty('没有共享网页。')
    const details = panel(
      small('快照 #' + x.id + ' · ' + who(x.actor) + ' 抓取'),
      title(x.title),
      p(x.url),
      tags(tag(x.completeness), x.remoteNext && tag('服务端仍有内容'), x.prior && jump('web', x.prior)),
      position && p('引用位置在本地片段的字符 ' + position + '。'),
      small('SHA-256 · ' + x.digest),
      heading('本段取回记录'),
      x.readers.map(r => p(who(r.actor) + ' 取回 ' + r.chars + ' 字符，连续到 ' + r.through)),
      small('工具取回不能证明独立复核。正文保留在本机，导出仅含来源与回执。'),
      refs('web', x.id),
    )
    return split(
      filterable(
        '搜索网页',
        rows,
        y =>
          button(
            'item' + (x.id === y.id ? ' active' : ''),
            () => go('web', y.id),
            small('快照 #' + y.id),
            em(y.title),
          ),
        y => y.title + ' ' + y.url,
      ),
      details,
    )
  }
  function experiment(id) {
    const rows = [...trials].reverse()
    const x = rows.find(y => y.id === id) || rows[0]
    if (!x) return empty('没有共享实验。')
    const copies = trials.filter(y => y.replay === x.id)
    const details = panel(
      tags(
        tag('实验 #' + x.id),
        tag(x.ok ? '计算完成' : '计算失败', x.ok ? '' : 'bad'),
        x.replay && tag(x.matches == null ? '无法比较' : x.matches ? '输出一致' : '输出不同', 'gray'),
      ),
      title(x.title),
      small(who(x.actor) + ' · ' + stamp(x.created)),
      x.replay && jump('trial', x.replay, 0, '查看复算来源 #' + x.replay),
      !!copies.length && tags(copies.map(y => jump('trial', y.id, 0, who(y.actor) + ' 复算 #' + y.id))),
      x.summary && p(x.summary),
      heading('实际输出'),
      el('pre', '', jsonBlock(x.output)),
      raw('源代码 · 只读', x.code, true),
      raw('输入数据', jsonBlock(x.input)),
      raw('参数', jsonBlock(x.parameters)),
      raw('运行环境与实验标识', jsonBlock(x.env) + '\n' + x.fingerprint),
      small('复算相同结果是一项执行检查。仍需核对指标与样本是否合理。'),
      refs('trial', x.id),
    )
    return split(
      filterable(
        '查找实验、代码或输出',
        rows,
        y =>
          button(
            'item' + (x === y ? ' active' : ''),
            () => go('trial', y.id),
            small('#' + y.id + ' · ' + who(y.actor) + ' · ' + (y.ok ? '成功' : '失败')),
            em(y.title),
          ),
        y => [y.title, y.code, y.output, who(y.actor)].join(' '),
      ),
      details,
    )
  }

  function work(kind, id) {
    const rows = [
      ...tasks.map(x => ({ ...x, type: 'task' })),
      ...meetings.map(x => ({ ...x, type: 'meeting', title: x.agenda })),
    ]
    const x = rows.find(r => r.id === id && r.type === kind) || rows[0]
    if (!x) return empty('没有任务或组会。')
    let details
    if (x.type === 'task') {
      const log = taskHistory.filter(y => y.task === x.id)
      details = panel(
        tags(tag('任务 #' + x.id), tag(status[x.status], 'gray'), x.explore === 1 && tag('自由探索')),
        title(x.title),
        small(who(x.creator) + ' 创建 · ' + (x.assignee ? who(x.assignee) + ' 认领' : '未认领')),
        x.result && stack(heading('最近提交'), p(x.result)),
        x.reviewer && stack(heading('复核人 · ' + who(x.reviewer)), p(x.review || '等待意见。')),
        tags(
          x.parent && jump('task', x.parent),
          x.entry && jump('entry', x.entry),
          x.meeting && jump('meeting', x.meeting),
        ),
        !!log.length &&
          stack(
            heading('交付与复核历史'),
            block(
              'feed',
              log.map(r =>
                block(
                  'event',
                  block('dot' + (r.op === '退回' ? ' negative' : '')),
                  block(
                    '',
                    small(stamp(r.created) + ' · ' + who(r.actor)),
                    em(r.op),
                    ['提交', '更新', '通过', '退回'].includes(r.op) &&
                      p(['通过', '退回'].includes(r.op) ? r.review : r.result),
                  ),
                ),
              ),
            ),
          ),
        refs('task', x.id),
      )
    } else {
      details = panel(
        tags(tag('组会 #' + x.id), tag(x.closed ? '已形成纪要' : '进行中', 'gray')),
        title(x.agenda),
        small(who(x.actor) + ' 发起 · ' + stamp(x.start)),
        x.closed && stack(heading('纪要 · ' + who(x.recorder)), p(x.minutes)),
        tags(tasks.filter(y => y.meeting === x.id).map(y => jump('task', y.id, 0, y.title))),
        refs('meeting', x.id),
      )
    }
    return split(
      filterable(
        '查找任务、复核或组会',
        rows,
        y =>
          button(
            'item' + (x === y ? ' active' : ''),
            () => go(y.type, y.id),
            small(
              label[y.type] + ' #' + y.id + ' · ' + (status[y.status] || (y.closed ? '已结束' : '进行中')),
            ),
            em(y.title),
          ),
        y => [y.title, y.minutes, y.review, y.result].join(' '),
      ),
      details,
    )
  }
  function files(id, version) {
    const rows = [...artifacts].reverse()
    const x = rows.find(y => y.file === id && (!version || y.version === version)) || rows[0]
    if (!x) return empty('暂无独立成果文件。观点、实验和会议纪要可在其他页面查看。')
    return split(
      filterable(
        '查找文件或版本正文',
        rows,
        y =>
          button(
            'item' + (x === y ? ' active' : ''),
            () => go('file', y.file, y.version),
            small('#' + y.file + ' v' + y.version + ' · ' + who(y.actor)),
            em(y.name),
          ),
        y => y.name + ' ' + y.body,
      ),
      panel(
        tags(tag('成果 #' + x.file + ' v' + x.version)),
        title(x.name),
        small(who(x.actor) + ' · ' + stamp(x.created)),
        el('pre', '', x.body),
        refs('file', x.file),
      ),
    )
  }
  const eventLabel = {
    ...states,
    ...label,
    pdf: '取得原件',
    document: '文献入库',
    invitation: '发出邀请',
    roster: '成员变更',
    goal: '目标',
    start: '授权',
    chat: '讨论',
    review: '复核',
    reveal: '公开开题',
    resume: '继续',
    branch: '子课题',
    interpretation: '实验解释',
    minutes: '纪要',
    blocked: '行动已停',
    warning: '异常',
  }
  function timeline(id) {
    const lines = new Map(messages.map(x => [x.seq, x]))
    const display = events.map(x => ({
      ...x,
      body: x.kind === 'chat' ? lines.get(x.ref)?.body || x.body : x.body,
    }))
    const people = [...new Set(display.map(x => x.actor))]
    const member = el(
      'select',
      '',
      el('option', '', '全部成员'),
      people.map(a => el('option', '', who(a))),
    )
    member.setAttribute('aria-label', '筛选研究员')
    const q = el('input')
    q.type = 'search'
    q.placeholder = '查找研究过程'
    q.setAttribute('aria-label', q.placeholder)
    const out = stack()
    let filtered = []
    function draw(at) {
      const rows = filtered.slice(at, at + 40)
      const painter = y => {
        const k =
          { document: 'doc', pdf: 'doc', interpretation: 'trial', minutes: 'meeting', review: 'task' }[
            y.kind
          ] || y.kind
        return block(
          'event',
          block('dot' + (['warning', 'blocked'].includes(y.kind) ? ' negative' : '')),
          block(
            '',
            block(
              'row',
              tags(
                em(who(y.actor)),
                tag(eventLabel[y.kind] || '记录', 'gray'),
                y.invite && tag('邀请 ' + who(y.invite)),
              ),
              small(stamp(y.created)),
            ),
            p(y.body),
            y.ref && label[k] && tags(jump(k, y.ref)),
          ),
        )
      }
      out.replaceChildren(...(rows.length ? rows.map(painter) : [empty('没有匹配的活动。')]))
      const move = i => {
        draw(i)
        root.scrollIntoView({ block: 'start' })
      }
      out.append(
        block(
          'row',
          at > 0 && button('choice', () => move(at - 40), '上一页'),
          small(filtered.length + ' 项 · 第 ' + (1 + at / 40) + ' 页'),
          at + 40 < filtered.length && button('choice', () => move(at + 40), '下一页'),
        ),
      )
    }
    function run() {
      filtered = [...display]
        .reverse()
        .filter(
          x =>
            (!member.selectedIndex || x.actor === people[member.selectedIndex - 1]) &&
            x.body.toLowerCase().includes(q.value.trim().toLowerCase()),
        )
      draw(0)
    }
    q.addEventListener('input', run)
    member.addEventListener('change', run)
    run()
    const m = id ? lines.get(id) : undefined
    return panel(
      title('研究动态与讨论'),
      m && block('notice', small('讨论 #' + id + ' · ' + who(m.sender)), p(m.body)),
      block('search', q, member),
      out,
    )
  }
  function costs() {
    const used = ledger.reduce((n, x) => n + x.totals.counted, 0),
      api = ledger.reduce((n, x) => n + x.totals.apiRequests, 0),
      amount = ledger.reduce((n, x) => n + (x.usd ? 0 : x.totals.charges), 0),
      dollars = ledger.reduce((n,x)=>n+(x.usd?x.totals.charges:0),0)
    const all = ledger.reduce((n, x) => n + x.totals.tokens, 0)
    return stack(
      panel(
        title('最近一轮授权'),
        !ledger.length
          ? empty('尚未启动研究。')
          : stack(
              block(
                'trio',
                metric(used + ' / ' + api, '订阅与本地次数 / API 请求'),
                metric(all.toLocaleString('zh-CN'), '累计上报 tokens'),
                metric(cash(amount)+(dollars?' · '+cash(dollars,true):''), '费用估算与未结预留'),
              ),
              table(
                ['成员 / 型号', '已用 / 上限', '单位', 'tokens', '缺回执', '计入预算'],
                ledger.map(x => [
                  stack(em(who(x.actor)), small(x.model)),
                  x.nano ? x.totals.used : x.totals.used + ' / ' + x.calls,
                  x.unit,
                  x.totals.tokens.toLocaleString('zh-CN'),
                  x.totals.missing,
                  x.nano ? cash(x.totals.charges,x.usd) + ' / ' + cash(x.nano,x.usd) : '—',
                ]),
              ),
              small(
                '订阅按原生回合计数，本地按请求计数。付费 API 仅受金额预算约束，请求数用于核对。各渠道的 token 统计口径不同，不能折算为订阅剩余百分比。现金按接口回执估算，缺少完整回执时保留预留金额。',
              ),
            ),
      ),
      panel(
        title('历次运行'),
        spending.length
          ? table(
              ['批次', '开始', '授权时长', '订阅与本地次数', 'API 请求', '已计入 / 上限'],
              spending.map(x => [
                '#' + x.id,
                stamp(x.created),
                x.minutes + ' 分钟',
                x.hasCounted ? x.used - x.apiRequests + ' / ' + x.calls : '—',
                x.apiRequests,
                [x.nano?cash(x.charged)+' / '+cash(x.nano):'',x.usdNano?cash(x.usdCharged,true)+' / '+cash(x.usdNano,true):''].filter(Boolean).join(' · ')||'—',
              ]),
            )
          : small('尚无授权。'),
      ),
      db.reason && p(db.reason, 'notice'),
    )
  }
  function explanation() {
    if (!db.brief) return null
    const { author, ended, report, body } = db.brief
    return panel(
      title('通俗研究报告'),
      small(author + ' 撰写 · ' + stamp(ended) + ' · 原始报告 #' + report),
      p(body.summary, 'notice'),
      heading('研究了什么'),
      p(body.question),
      heading('有什么发现'),
      p(body.findings),
      heading('哪些还没验证'),
      p(body.unverified),
      heading('下一步怎么做'),
      p(body.next),
      body.sources.length > 0 && tags(body.sources.map(id => jump('entry', id, 0, '相关观点 #' + id))),
    )
  }

  function home() {
    const points = listed.filter(x => ['结论', '反例', '成果', '决策', '分歧'].includes(x.kind))
    const pending = tasks.filter(x => !['verified', 'done'].includes(x.status))
    const issues = listed.filter(reviewing)
    const recent = points.slice(0, 10)
    const card = x =>
      block(
        'card',
        labels(x),
        heading(x.title),
        small(who(x.actor) + ' · ' + stamp(x.created)),
        p(x.body.length > 360 ? x.body.slice(0, 360) + '…' : x.body),
        tags(jump('entry', x.id, 0, '查看原观点与依据')),
      )
    return stack(
      explanation(),
      panel(title('目标与进度'), p(db.goal), db.reason && p(db.reason, 'notice')),
      block(
        'stats',
        metric(documents.length, '文献'),
        metric(entries.length, '公开观点'),
        metric(trials.filter(x => x.ok).length + ' / ' + trials.length, '计算成功 / 记录'),
        metric(tasks.length - pending.length + ' / ' + tasks.length, '任务已交付 / 总数'),
      ),
      panel(
        title('近期结论、反例与决策'),
        small('成员对观点的标注可能有误。请结合原始证据、后续修订与反例判断。'),
        recent.length ? block('cards', recent.map(card)) : empty('尚未形成结论。'),
      ),
      block(
        'dual',
        panel(
          heading('待核实或存在分歧'),
          issues.length
            ? issues.slice(0, 18).map(x => jump('entry', x.id, 0, '#' + x.id + ' ' + x.title))
            : small('暂无此类标记。'),
        ),
        panel(
          heading('尚未交付的任务'),
          pending.length
            ? pending.slice(0, 18).map(x => jump('task', x.id, 0, status[x.status] + ' · ' + x.title))
            : small('暂无待交付任务。'),
        ),
      ),
    )
  }

  function render() {
    const [kind = 'home', ref, n] = location.hash.slice(1).split('/')
    const id = Number(ref) || 0,
      page = Number(n) || 0
    const tab = Object.hasOwn(tabNames, group(kind)) ? group(kind) : 'home'
    const nodes = Object.entries(tabNames).map(([k, label]) => {
      const b = button('', () => go(k), label)
      if (k === tab) b.setAttribute('aria-current', 'page')
      return b
    })
    nav.replaceChildren(...nodes)
    nav.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    const current = {
      home,
      entry: () => finding(id),
      doc: () => library(kind, id, page),
      trial: () => experiment(id),
      task: () => work(kind, id),
      file: () => files(id, page),
      cost: costs,
      event: () => timeline(id),
      web: () => website(id, page),
    }[tab]()
    root.replaceChildren(current)
    if (location.hash) {
      root.focus({ preventScroll: true })
      root.scrollIntoView({ block: 'start' })
    }
  }
  document.getElementById('title').textContent = db.title
  document.title = db.title + ' · Goodhell 研究室'
  document.getElementById('date').textContent = '快照 · ' + stamp(db.created)
  document.getElementById('label').textContent = '研究室  /  ' + (states[db.state] || '研究记录')
  document.getElementById('byline').textContent =
    members.map(x => x.name).join(' · ') +
    '　 /　' +
    documents.length +
    ' 份文献 · ' +
    trials.length +
    ' 次计算记录 · ' +
    entries.length +
    ' 条观点'
  window.addEventListener('hashchange', render)
  render()
})()
