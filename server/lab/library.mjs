import { z } from 'zod'
import { existsSync } from 'node:fs'
import { check } from '../store.mjs'
import { sourceURL } from '../research.mjs'
import { dot, embed } from '../semantic.mjs'
import { embedLiterature } from '../embeddings.mjs'
import {
  atomic,
  event,
  hash,
  id,
  norm,
  personId,
  requireTopic,
  requireWriter,
  roleName,
  text,
} from './core.mjs'
import { inspectPdf, fetchPreprint } from './pdf.mjs'

const field = n => z.string().trim().max(n).default('')
export const metadata = z.strictObject({
  title: field(480),
  authors: field(500),
  published: field(40),
  source: field(180),
  doi: field(300),
  url: field(550),
  abstract: field(5000),
  tags: field(200),
})
const label = s => norm(s).replace(/[^\p{N}\p{L}]/gu, '')
const chunkSize = 2200
function normalize(a, parsed) {
  const url = sourceURL(a.url)
  check(!a.url || url, '文献链接需要完整、公开的 HTTPS 网址。')
  const urlDOI = url.match(/^https:\/\/(?:dx\.)?doi\.org\/([^?]+)/i)?.[1]?.toLowerCase() || ''
  const doi = (a.doi || urlDOI).replace(/^(?:doi:\s*|https?:\/\/(?:dx\.)?doi\.org\/)/i, '').toLowerCase()
  check(
    !doi || (/^10\.\d{4,9}\/[^\s<>"{}]+$/.test(doi) && (!urlDOI || urlDOI === doi)),
    'DOI 格式无效或与链接不符。',
  )
  const arxiv =
    url.match(/^https:\/\/arxiv\.org\/(?:abs|pdf)\/(\d{4}\.\d{4,5}(?:v[1-9]\d{0,2})?)(?:\.pdf)?$/)?.[1] || ''
  const title = a.title || parsed?.title
  check(title && label(title), '请填写文献标题。')
  const authors = a.authors || parsed?.authors || ''
  const year = a.published.match(/\d{4}/)?.[0] || ''
  const key = doi
    ? 'doi:' + doi
    : arxiv
      ? 'arxiv:' + arxiv
      : url
        ? 'url:' + url
        : 'title:' + label(title) + '/' + label(authors) + '/' + year
  return {
    ...a,
    title,
    authors,
    doi,
    url: url || (doi ? sourceURL('https://doi.org/' + doi) : ''),
    arxiv,
    key,
  }
}
export function documentFor(s, t, n) {
  const row = s.one('SELECT * FROM lab_documents WHERE id=? AND lab=?', id.parse(n), t.lab)
  check(row, '当前研究室没有这份文献。')
  return row
}
export function publicDoc(row) {
  const { key, lab, abstract, outline, digest, ...basic } = row
  return { ...basic, hasAbstract: !!abstract, original: !!digest }
}
function sections(s, doc, page, content, pageLabel = '') {
  // Indexed segments are immutable, including image-only placeholders. Never truncate a page silently.
  let rest = content,
    part = 0
  const stmt = s.db.prepare('INSERT INTO lab_sections(doc,page,part,label,body) VALUES(?,?,?,?,?)')
  do {
    let len = Math.min(rest.length, chunkSize)
    const br = rest.lastIndexOf('\n', len - 1)
    if (rest.length > len && br > len * 0.64) len = br + 1
    if (/[\uD800-\uDBFF]/.test(rest.charAt(len - 1))) len--
    stmt.run(doc, page, ++part, pageLabel, rest.slice(0, len))
    rest = rest.slice(len)
  } while (rest)
}
function attach(s, n, bytes, parsed, digest) {
  const prior = s.one('SELECT digest FROM lab_documents WHERE id=?', n)
  if (prior.digest) {
    check(prior.digest === digest, '已有不同版本的原件。请另建文献，保留现有引用页码。')
    return false
  }
  s.run('INSERT INTO lab_originals VALUES(?,?)', n, bytes)
  for (const x of parsed.pages) sections(s, n, x.page, x.text, x.label)
  s.run(
    'UPDATE lab_documents SET digest=?,pages=?,parser=?,outline=? WHERE id=?',
    digest,
    parsed.pages.length,
    parsed.parser,
    JSON.stringify(parsed.outline),
    n,
  )
  return true
}
export function linkDocument(s, t, actor, n) {
  const doc = documentFor(s, t, n)
  const changed =
    s.run('INSERT OR IGNORE INTO lab_sources VALUES(?,?,?,?)', t.id, n, actor, Date.now()).changes > 0
  if (changed) event(s, t, actor, 'document', doc.title, { ref: n, attention: 1 })
  return { doc: n, linked: changed, pages: doc.pages }
}
// An existing source may gain missing bibliographic information or a new set
// of tags. Do not rewrite a delivered abstract, an author's title or a PDF.
function enrich(s, t, actor, old, meta, { explicit = false } = {}) {
  const fields = ['authors', 'published', 'source', 'abstract', 'tags']
  const next = { ...old }
  const changes = []
  for (const key of fields) {
    if (key === 'tags' && explicit && actor === 'me' && meta.tags !== undefined) {
      if (old.tags !== meta.tags) {
        next.tags = meta.tags
        changes.push(key)
      }
    } else if (!old[key] && meta[key]) {
      next[key] = meta[key]
      changes.push(key)
    }
  }
  if (!changes.length) return old
  s.run(
    'UPDATE lab_documents SET authors=?,published=?,source=?,abstract=?,tags=? WHERE id=?',
    next.authors,
    next.published,
    next.source,
    next.abstract,
    next.tags,
    old.id,
  )
  if (changes.includes('abstract')) sections(s, old.id, 0, next.abstract)
  if (changes.some(k => k !== 'abstract')) {
    s.run('DELETE FROM lab_sections WHERE doc=? AND page=-1', old.id)
    sections(
      s,
      old.id,
      -1,
      [old.title, next.authors, next.published, next.source, old.doi, old.url, next.tags].join('\n'),
    )
  }
  event(s, t, actor, 'document', '补充题录 · ' + old.title, { ref: old.id, attention: 1 })
  return next
}
export function labelDocument(s, topic, input) {
  const a = metadata
    .partial()
    .pick({ authors: true, published: true, source: true, abstract: true, tags: true })
    .extend({ doc: id })
    .parse(input)
  if (!Object.hasOwn(input, 'tags')) delete a.tags
  return atomic(s, () => {
    const t = requireWriter(s, topic)
    const old = documentFor(s, t, a.doc)
    check(s.one('SELECT 1 FROM lab_sources WHERE topic=? AND doc=?', topic, a.doc), '请先关联到本课题。')
    return publicDoc(enrich(s, t, 'me', old, a, { explicit: true }))
  })
}
// The topic is re-resolved after parsing. No part of an invalid PDF, stale
// operation, or incomplete metadata upgrade becomes visible to collaborators.
export async function addDocument(
  s,
  topic,
  actor,
  input,
  { bytes, origin = '负责人录入', guard = () => {}, signal, existing, fetcher, download = false } = {},
) {
  const t = requireWriter(s, topic, actor)
  const target = existing ? documentFor(s, t, existing) : null
  const a = metadata.parse(input || {})
  if (download) {
    check(
      target?.arxiv && ['公开检索', '负责人录入'].includes(target.origin),
      '只可获取负责人或检索结果确认的 arXiv 公开原文。',
    )
    check(!target.pages, '已经有原文，无需再次下载。')
    bytes = await fetchPreprint(target.arxiv, signal, fetcher, guard)
  }
  const digest = bytes ? hash(bytes) : null
  const parsed = bytes ? await inspectPdf(bytes, { signal }) : null
  signal?.throwIfAborted()
  guard()
  return atomic(s, () => {
    const t = requireWriter(s, topic, actor)
    const meta = target || normalize(a, parsed)
    const byKey = s.one('SELECT * FROM lab_documents WHERE lab=? AND key=?', t.lab, meta.key)
    const byHash = digest
      ? s.one('SELECT * FROM lab_documents WHERE lab=? AND digest=?', t.lab, digest)
      : null
    const byArchive = meta.arxiv
      ? s.one('SELECT * FROM lab_documents WHERE lab=? AND arxiv=?', t.lab, meta.arxiv)
      : null
    check(
      new Set([target, byKey, byHash, byArchive].filter(Boolean).map(x => x.id)).size <= 1,
      '原文和题录对应不同条目，请核对文件与标识符。',
    )
    let old = target ? documentFor(s, t, target.id) : byKey || byHash || byArchive
    if (old && !target) {
      check(
        !(old.doi && meta.doi && old.doi !== meta.doi) &&
          !(old.arxiv && meta.arxiv && old.arxiv !== meta.arxiv),
        '原文已登记在其他标识下，请核对 DOI 或预印本版本。',
      )
      if (byKey || byArchive) old = enrich(s, t, actor, old, meta)
    }
    let n = old?.id
    if (!old) {
      const { title, authors, published, source, doi, url, abstract, tags, key, arxiv } = meta
      n = s.run(
        `INSERT INTO lab_documents(lab,actor,title,authors,published,source,doi,url,abstract,tags,key,arxiv,origin,created)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        t.lab,
        actor,
        title,
        authors,
        published,
        source,
        doi,
        url,
        abstract,
        tags,
        key,
        arxiv,
        origin,
        Date.now(),
      ).lastInsertRowid
      sections(s, n, -1, [title, authors, published, source, doi, url, tags].join('\n'))
      if (abstract) sections(s, n, 0, abstract)
    }
    if (bytes && attach(s, n, bytes, parsed, digest))
      event(s, t, actor, 'pdf', meta.title + ' · ' + parsed.pages.length + ' 页', {
        ref: n,
        attention: 2,
        gain: true,
        key: 'pdf:' + n,
      })
    const linked = linkDocument(s, t, actor, n)
    return {
      ...linked,
      duplicate: !!old,
      title: old?.title || meta.title,
      hasAbstract: !!(old || meta).abstract,
    }
  })
}
export function original(s, t, n) {
  const doc = documentFor(s, t, n)
  check(doc.pages, '当前只有题录或摘要。')
  const bytes = s.one('SELECT bytes FROM lab_originals WHERE doc=?', n)?.bytes
  check(bytes && hash(bytes) === doc.digest, '原件校验失败。')
  return bytes
}
export function reading(s, n, actor) {
  const state = s.one('SELECT * FROM lab_books WHERE doc=? AND actor=?', n, actor)
  const parts = s.one(
    `SELECT count(*) AS total, count(r.part) AS seen,count(DISTINCT r.page) AS pagesRead
    FROM lab_sections x LEFT JOIN lab_read r ON r.doc=x.doc AND r.actor=? AND x.page=r.page AND x.part=r.part
    WHERE x.doc=? AND x.page>0`,
    actor,
    n,
  )
  const abstract = s.one(
    `SELECT count(*) n,count(r.part) seen FROM lab_sections x
    LEFT JOIN lab_read r ON r.doc=x.doc AND r.actor=? AND x.page=r.page AND x.part=r.part
    WHERE x.doc=? AND x.page=0`,
    actor,
    n,
  )
  const fullAbstract = !!abstract.n && abstract.seen === abstract.n
  return readingSummary(actor, parts, fullAbstract, abstract.seen, state)
}
function readingSummary(actor, parts, fullAbstract, seenAbstract, state) {
  return {
    actor,
    ...parts,
    abstract: fullAbstract,
    star: !!state?.star,
    status: state?.reviewed
      ? '独立复核'
      : state?.finished
        ? '阅读全文'
        : parts.seen
          ? parts.total === parts.seen
            ? '正文已取全，待确认'
            : '部分正文'
          : fullAbstract
            ? '已读摘要'
            : seenAbstract
              ? '部分摘要'
              : '仅题录',
  }
}
// Dashboard and exports already have an authorized list of document IDs.
// Aggregate part coverage once per document and reader, preserving the
// distinction between fetching every section, confirming and reviewing it.
export function readerLists(s, t, docs) {
  const result = new Map()
  if (!docs.length) return result
  const rows = s.all(
    `WITH allowed AS MATERIALIZED (
      SELECT d.id FROM json_each(?) i CROSS JOIN lab_documents d ON d.id=i.value AND d.lab=?
    ), parts AS (
      SELECT x.doc,count(*) FILTER (WHERE x.page>0) total,
      count(*) FILTER (WHERE x.page=0) abstracts
      FROM allowed a CROSS JOIN lab_sections x ON x.doc=a.id GROUP BY x.doc
    ), stats AS (
      SELECT r.doc,r.actor,max(r.created) FILTER(WHERE r.part>0) last,
      count(x.part) FILTER(WHERE x.page>0) seen,
      count(DISTINCT x.page) FILTER(WHERE x.page>0) pagesRead,
      count(x.part) FILTER(WHERE x.page=0) seenAbstract
      FROM allowed a CROSS JOIN lab_read r ON r.doc=a.id
      LEFT JOIN lab_sections x ON x.doc=r.doc AND x.page=r.page AND x.part=r.part
      GROUP BY r.doc,r.actor HAVING last IS NOT NULL
    )
    SELECT q.*,coalesce(p.total,0) total,p.abstracts,b.finished,b.reviewed,u.name
    FROM stats q LEFT JOIN parts p ON p.doc=q.doc
    LEFT JOIN lab_books b ON b.doc=q.doc AND b.actor=q.actor
    LEFT JOIN people u ON u.id=q.actor ORDER BY q.doc,q.last DESC,q.actor`,
    JSON.stringify([...new Set(docs.map(d => d.id))]),
    t.lab,
  )
  for (const row of rows) {
    const { doc, actor, last, seen, total, pagesRead, seenAbstract, abstracts } = row
    const { star, ...summary } = readingSummary(
      actor,
      { total, seen, pagesRead },
      !!abstracts && abstracts === seenAbstract,
      seenAbstract,
      row,
    )
    if (!result.has(doc)) result.set(doc, [])
    result.get(doc).push({ ...summary, name: actor === 'system' ? '研究室' : row.name || '原成员', last })
  }
  return result
}
export function readers(s, t, n) {
  documentFor(s, t, n)
  return s
    .all(
      'SELECT actor,max(created) last FROM lab_read WHERE doc=? AND part>0 GROUP BY actor ORDER BY last DESC',
      n,
    )
    .map(({ actor, last }) => {
      const { star, ...summary } = reading(s, n, actor)
      return { ...summary, name: roleName(s, actor), last }
    })
}
export function recentReads(s, t) {
  return s.all(
    `SELECT r.actor,r.doc,r.page,r.created,d.title
    FROM lab_sources a JOIN lab_documents d ON d.id=a.doc
    CROSS JOIN json_each(?) m
    CROSS JOIN lab_read r ON r.rowid=(
      SELECT rowid FROM lab_read WHERE doc=a.doc AND actor=m.value AND part>0
      ORDER BY created DESC,page DESC LIMIT 1
    )
    WHERE a.topic=? AND d.lab=? ORDER BY r.created DESC LIMIT 8`,
    JSON.stringify(s.room(t.room).members),
    t.id,
    t.lab,
  )
}
export function documentInfo(s, t, n, actor) {
  const row = documentFor(s, t, n)
  return {
    ...publicDoc(row),
    outline: JSON.parse(row.outline),
    mine: reading(s, n, actor),
    inTopic: !!s.one('SELECT 1 FROM lab_sources WHERE topic=? AND doc=?', t.id, n),
    readers: readers(s, t, n),
    annotations: s.all(
      'SELECT * FROM lab_annotations WHERE doc=? AND topic=? ORDER BY id DESC LIMIT 120',
      n,
      t.id,
    ),
    citations: s.all(
      'SELECT DISTINCT doc,cites FROM lab_annotations WHERE (doc=? OR cites=?) AND topic=? AND cites IS NOT NULL',
      n,
      n,
      t.id,
    ),
    coverage: s.all(
      `SELECT x.page,min(x.label) label,count(*) parts,count(r.part) delivered,min(CASE WHEN r.part IS NULL THEN x.part END) next,
      sum(length(x.body)) size FROM lab_sections x LEFT JOIN lab_read r ON x.doc=r.doc AND x.page=r.page AND x.part=r.part AND r.actor=?
      WHERE x.doc=? AND x.page>=0 GROUP BY x.page ORDER BY x.page`,
      actor,
      n,
    ),
  }
}

// A coverage mark means that segment was returned verbatim, not that it
// was understood. Finishing and reviewing both require explicit follow-up.
function mark(s, n, actor, page, part) {
  return s.run('INSERT OR IGNORE INTO lab_read VALUES(?,?,?,?,?)', n, actor, page, part, Date.now()).changes
}
export function requirePage(s, n, actor, page) {
  if (actor === 'me' || !page) return
  check(
    s.one('SELECT 1 FROM lab_read WHERE doc=? AND actor=? AND page=? AND part>0', n, actor, page),
    '请先亲自取回该页正文。纯图页请看过图像后用 confirm_image 说明可辨认的内容。',
  )
}
export const passageInput = z.strictObject({
  doc: id,
  page: z.number().int().min(0).max(300),
  part: id.default(1),
  image: z.boolean().default(false),
})
export async function passage(s, topic, actor, input, { signal, guard = () => {}, onNewText } = {}) {
  const t = requireTopic(s, topic, actor)
  const { doc: n, page, part, image } = passageInput.parse(input)
  const doc = documentFor(s, t, n)
  check(
    page ? doc.pages : doc.abstract,
    page ? '未取得正文原件，只可查题录或已入库的摘要。' : '没有独立摘要。不能把搜索片段当成摘要。',
  )
  const piece = s.one('SELECT * FROM lab_sections WHERE doc=? AND page=? AND part=?', n, page, part)
  check(piece, '页码或分段超出文献范围。')
  const total = s.one('SELECT count(*) n FROM lab_sections WHERE doc=? AND page=?', n, page).n
  const header = { doc: n, title: doc.title, page, label: piece.label, part, parts: total, pages: doc.pages }
  if (image) {
    check(page > 0, '摘要不包含图片。')
    const { image: jpeg } = await inspectPdf(original(s, t, n), { signal, page, high: actor === 'me' })
    guard()
    requireTopic(s, topic, actor)
    if (actor !== 'me') mark(s, n, actor, page, 0)
    return {
      ...header,
      jpeg: Buffer.from(jpeg).toString('base64'),
      imageOnly: !piece.body.trim(),
      notice: '仅在真正看清图像后引用。纯图页用 confirm_image 确认。',
    }
  }
  if (!piece.body.trim())
    return { ...header, imageOnly: true, notice: '这一页没有可提取文字，请查看原图。当前未计入阅读。' }
  guard()
  if (actor !== 'me' && mark(s, n, actor, page, part) && page > 0) onNewText?.()
  return {
    ...header,
    passage: piece.body,
    next: part < total ? { page, part: part + 1 } : page < doc.pages ? { page: page + 1, part: 1 } : null,
    notice: page ? '按 PDF 物理页码引用。双栏、公式与图表请核原图。' : '已取回摘要，不代表正文。',
  }
}
export const commentKinds = ['观点', '方法', '数据', '局限', '质疑', '批注', '引用', '复核']
export const reviewInput = z.strictObject({
  doc: id,
  action: z.enum(['comment', 'favorite', 'unfavorite', 'finish', 'review', 'confirm_image']),
  page: z.number().int().min(0).max(300).default(0),
  text: text(1800).optional(),
  kind: z.enum(commentKinds).optional(),
  cites: id.optional(),
})
export function annotate(s, topic, actor, input) {
  const { doc: n, action, page, text: body, kind, cites } = reviewInput.parse(input)
  return atomic(s, () => {
    const t = requireWriter(s, topic, actor)
    const doc = documentFor(s, t, n)
    check(page <= doc.pages, '页码超出范围。')
    s.run('INSERT OR IGNORE INTO lab_books(doc,actor) VALUES(?,?)', n, actor)
    const saved = s.one('SELECT * FROM lab_books WHERE doc=? AND actor=?', n, actor)
    if (action === 'favorite' || action === 'unfavorite') {
      s.run('UPDATE lab_books SET star=? WHERE doc=? AND actor=?', +(action === 'favorite'), n, actor)
    } else if (action === 'confirm_image') {
      check(
        page > 0 &&
          s.one(
            `SELECT 1 FROM lab_read r JOIN lab_sections x ON r.doc=x.doc AND r.page=x.page
        WHERE r.doc=? AND r.page=? AND r.actor=? AND r.part=0 AND trim(x.body)=''`,
            n,
            page,
            actor,
          ),
        '请先查看该纯图页的原图。文字页须按分段取回。',
      )
      check(body && body.length >= 6, '请说明可辨认的内容，无法辨认请保留未读。')
      mark(s, n, actor, page, 1)
      s.run(
        'INSERT INTO lab_notes(topic,actor,kind,body,created) VALUES(?,?,?,?,?)',
        topic,
        actor,
        '阅读',
        '文献 #' + n + ' 第 ' + page + ' 页 · ' + body,
        Date.now(),
      )
    } else if (action === 'finish') {
      const stat = reading(s, n, actor)
      check(stat.total > 0 && stat.seen === stat.total, '正文还有未取回的部分，不能标为阅读全文。')
      s.run(
        'UPDATE lab_books SET finished=coalesce(finished,?) WHERE doc=? AND actor=?',
        Date.now(),
        n,
        actor,
      )
    } else {
      check(t.stage !== 'blind' || actor === 'me', '独立开题期间请把评价记在个人笔记。')
      check(body, '请填写批注。')
      requirePage(s, n, actor, page)
      if (cites) check(cites !== n && documentFor(s, t, cites), '请选择另一份文献。')
      const review = action === 'review'
      if (review) {
        check(saved.finished, '需本人取回并确认读完全文。')
        check(
          body.length >= 18 &&
            s.one('SELECT 1 FROM lab_annotations WHERE doc=? AND topic=? AND actor<>?', n, topic, actor),
          '独立复核须有另一位成员的批注，并给出自己的核查依据与局限。',
        )
        s.run('UPDATE lab_books SET reviewed=? WHERE doc=? AND actor=?', Date.now(), n, actor)
      } else check(kind !== '复核', '请使用专门的独立复核操作。')
      linkDocument(s, t, actor, n)
      const old = s.one(
        'SELECT id FROM lab_annotations WHERE topic=? AND doc=? AND actor=? AND page=? AND body=? AND cites IS ? AND kind=?',
        topic,
        n,
        actor,
        page,
        body,
        cites || null,
        review ? '复核' : kind || '批注',
      )
      if (old) return { annotation: old.id, duplicate: true, mine: reading(s, n, actor) }
      const ref = s.run(
        'INSERT INTO lab_annotations(topic,doc,actor,page,kind,body,cites,created) VALUES(?,?,?,?,?,?,?,?)',
        topic,
        n,
        actor,
        page,
        review ? '复核' : kind || '批注',
        body,
        cites || null,
        Date.now(),
      ).lastInsertRowid
      event(s, t, actor, 'annotation', '文献 #' + n + (page ? ' p.' + page : '') + ' · ' + body, {
        ref,
        attention: kind === '质疑' || review ? 2 : 1,
      })
      if (page || review)
        event(s, t, actor, 'basis', '新增原页批注或全文复核', {
          ref,
          gain: true,
          attention: 0,
          key: (review ? 'review:' : 'page:') + n + ':' + (review ? 0 : page) + ':' + actor,
        })
      return { annotation: ref, mine: reading(s, n, actor) }
    }
    return { mine: reading(s, n, actor) }
  })
}

export const librarySearch = z.strictObject({
  query: z.string().trim().max(180).default(''),
  scope: z.enum(['topic', 'lab']).default('topic'),
  reader: text(60).describe('按课题研究员姓名查其在本室取回过的资料，取回部分内容不代表读完').optional(),
  semantic: z.boolean().default(false),
  stars: z.boolean().default(false),
  doc: id.optional(),
  offset: z.number().int().min(0).max(100000).default(0),
})
function excerpt(body, q, position) {
  const at = body.toLowerCase().indexOf(q.toLowerCase())
  const start = Math.max(0, at < 0 ? (position ?? 0) : at - 70)
  return (start ? '…' : '') + body.slice(start, start + 290).replace(/\s+/g, ' ')
}
// Index the whole page in overlapping windows. Existing shared encoder truncates
// at 384 tokens; feeding a 2,200-character passage in one call loses its tail.
const width = 340,
  stride = 304
const hasMulti = ['tokenizer_config.json', 'tokenizer.json', 'model_qint8_avx512_vnni.onnx'].every(name =>
  existsSync(new URL('../../runtime/multilingual-e5-small/' + name, import.meta.url)),
)
const defaultEncoder = hasMulti ? embedLiterature : embed
// Vector dimensions differ, so a model change cannot reuse incompatible
// cached vectors. The full row is rebuilt in one transaction on demand.
function config(encoder) {
  const dim = encoder === embedLiterature ? 384 : 512
  const bytes = dim * 4
  const windowBytes =
    '(' + bytes + '*(1+(max(0,length(x.body)-' + width + ')+' + (stride - 1) + ')/' + stride + '))'
  const full = '(coalesce(length(x.vector),0)=' + windowBytes + ')'
  const model = encoder === embedLiterature ? 'E5 多语种' : encoder === embed ? 'BGE 中文' : '自定义'
  return { bytes, dim, full, model }
}
const selection = ' FROM lab_sections x JOIN lab_documents d ON x.doc=d.id WHERE '
function windows(body) {
  const letters = Array.from(body)
  const rows = []
  for (let i = 0; i === 0 || i + width - stride < letters.length; i += stride) {
    rows.push(letters.slice(i, i + width).join(''))
  }
  return rows
}
function coverage(s, where, params, full) {
  return s.one(
    'SELECT coalesce(sum(' +
      full +
      '),0) AS "indexed",count(*) total' +
      selection +
      where +
      ' AND length(x.body)>0',
    ...params,
  )
}
async function fillWindows(s, where, params, guard, encoder, limit = 9) {
  guard()
  const { bytes, full } = config(encoder)
  const rows = s.all(
    'SELECT x.id,x.body' +
      selection +
      where +
      ' AND NOT ' +
      full +
      ' AND length(x.body)>0 ORDER BY x.part,x.page,x.id DESC LIMIT ?',
    ...params,
    limit,
  )
  const spans = rows.map(x => windows(x.body))
  const flat = spans.flat()
  const vectors = []
  for (let i = 0; i < flat.length; i += 8) {
    const batch = flat.slice(i, i + 8)
    const result = await encoder(batch)
    guard()
    check(
      result.length === batch.length &&
        result.every(x => x instanceof Float32Array && x.byteLength === bytes),
      '向量模型输出不完整。',
    )
    vectors.push(...result)
  }
  guard()
  atomic(s, () => {
    let cursor = 0
    const update = s.db.prepare('UPDATE lab_sections SET vector=? WHERE id=?')
    for (let i = 0; i < rows.length; i++) {
      const block = Buffer.alloc(spans[i].length * bytes)
      for (let j = 0; j < spans[i].length; j++) {
        const v = vectors[cursor++]
        block.set(new Uint8Array(v.buffer, v.byteOffset, v.byteLength), j * bytes)
      }
      update.run(block, rows[i].id)
    }
  })
  return coverage(s, where, params, full)
}
export async function prepareIndex(
  s,
  topic,
  scope = 'topic',
  { guard = () => {}, encoder = defaultEncoder } = {},
) {
  const t = requireTopic(s, topic)
  check(['topic', 'lab'].includes(scope), '请选择索引范围。')
  const where =
    'd.lab=?' +
    (scope === 'topic' ? ' AND EXISTS (SELECT 1 FROM lab_sources a WHERE a.doc=d.id AND a.topic=?)' : '')
  const params = scope === 'topic' ? [t.lab, t.id] : [t.lab]
  try {
    return await fillWindows(s, where, params, guard, encoder, 12)
  } catch (e) {
    guard()
    if (e.code === 'ERR_SQLITE_ERROR') throw e
    check(false, '本地向量模型暂不可用，已建索引保留。可继续使用全文和关键词检索。')
  }
}
// Some sections (notably bibliography pages) are nearest neighbours of
// almost every Chinese question in an English corpus. Estimate that bias
// with fixed, content-free questions. No queries, docs or profiles from
// other topics or users are ever used as calibration examples.
let calibration
async function baseline() {
  const prompts = [
    '怎样解释这一点？',
    '哪些资料有用？',
    '具体内容在哪一页？',
    '请举例说明。',
    '什么情况下会发生？',
    '是否有其他依据？',
  ]
  const vectors = await embedLiterature(prompts, 'query')
  return Float32Array.from(vectors[0], (_, i) => vectors.reduce((sum, v) => sum + v[i], 0) / vectors.length)
}
async function vectorHits(s, where, params, query, guard, encoder, indexMissing = true) {
  const { dim, full } = config(encoder)
  const [queryVec] = await encoder([query], 'query')
  check(queryVec?.length === dim, '向量模型输出不完整。')
  guard()
  let rankVec = queryVec
  if (encoder === embedLiterature && /\p{Script=Han}/u.test(query)) {
    calibration ??= baseline().catch(e => {
      calibration = undefined
      throw e
    })
    const neutral = await calibration
    rankVec = queryVec.map((value, i) => value - 0.7 * neutral[i])
  }
  const status = indexMissing
    ? await fillWindows(s, where, params, guard, encoder)
    : coverage(s, where, params, full)
  const hits = []
  // Page through the selected corpus outside transactions so that a long book
  // cannot monopolize the event loop or hold an old permission snapshot.
  let last = 0
  for (;;) {
    const rows = s.all(
      'SELECT x.id,x.vector' + selection + where + ' AND x.id>? AND ' + full + ' ORDER BY x.id LIMIT 128',
      ...params,
      last,
    )
    for (const x of rows) {
      const block = new Float32Array(Uint8Array.from(x.vector).buffer)
      let score = -Infinity,
        similarity = 0,
        position = 0
      for (let i = 0; i < block.length; i += dim) {
        const span = block.subarray(i, i + dim)
        const v = dot(span, rankVec)
        if (v > score) {
          score = v
          similarity = rankVec === queryVec ? v : dot(span, queryVec)
          position = (i / dim) * stride
        }
      }
      if (similarity <= 0.31 || (hits.length === 40 && score <= hits.at(-1).score)) continue
      hits.push({ id: x.id, score, similarity, position })
      hits.sort((a, b) => b.score - a.score)
      if (hits.length > 40) hits.pop()
    }
    if (rows.length < 128) break
    last = rows.at(-1).id
    await new Promise(resolve => setImmediate(resolve))
    guard()
  }
  return { ...status, hits }
}
export async function findDocuments(
  s,
  topic,
  actor,
  input,
  { guard = () => {}, encoder = defaultEncoder } = {},
) {
  const t = requireTopic(s, topic, actor)
  const { query: q, scope, semantic, stars, doc, offset, reader } = librarySearch.parse(input)
  check(!reader || actor === 'me' || t.stage === 'free', '独立开题期间不能查询其他人的阅读情况。')
  const readerId = reader ? personId(s, s.room(t.room), reader) : null
  const params = [t.lab]
  let where = 'd.lab=?'
  if (scope === 'topic') {
    where += ' AND EXISTS(SELECT 1 FROM lab_sources a WHERE a.doc=d.id AND a.topic=?)'
    params.push(topic)
  }
  if (doc) {
    where += ' AND d.id=?'
    params.push(doc)
  }
  if (readerId) {
    where += ' AND EXISTS(SELECT 1 FROM lab_read r WHERE r.doc=d.id AND r.actor=? AND r.part>0)'
    params.push(readerId)
  }
  if (stars) {
    where += ' AND EXISTS(SELECT 1 FROM lab_books b WHERE b.doc=d.id AND b.actor=? AND b.star=1)'
    params.push(actor)
  }
  const size = actor === 'me' ? 40 : 8
  if (!q) {
    const rows = s.all(
      'SELECT d.* FROM lab_documents d WHERE ' + where + ' ORDER BY d.id DESC LIMIT ? OFFSET ?',
      ...params,
      size + 1,
      offset,
    )
    return {
      via: '目录',
      more: rows.length > size,
      nextOffset: rows.length > size ? offset + size : undefined,
      items: rows.slice(0, size).map(x => ({
        ...publicDoc(x),
        mine: reading(s, x.id, actor),
        ...(readerId
          ? { reader: { name: roleName(s, readerId), status: reading(s, x.id, readerId).status } }
          : {}),
        ...(actor === 'me' ? { readers: readers(s, t, x.id) } : {}),
      })),
    }
  }
  const select =
    'SELECT x.id,x.page,x.part,x.doc,x.body,d.title,d.doi,d.pages FROM lab_sections x JOIN lab_documents d ON x.doc=d.id '
  // A bounded fused head is followed by the remaining literal hits.
  // Re-seeking the tail excludes ALL head IDs, including semantic matches
  // that might otherwise reappear on a later FTS page.
  let via = '关键词',
    expression,
    terms = []
  const fetchRows = (skip, exclude = []) => {
    const filter = exclude.length ? ' AND x.id NOT IN (SELECT value FROM json_each(?))' : ''
    const [join, condition, value, order] = expression
      ? [' JOIN lab_text ON x.id=lab_text.rowid', 'lab_text MATCH ?', expression, 'rank,x.id']
      : ['', 'instr(lower(x.body),lower(?))>0', q, 'x.page,x.id']
    const rows = s.all(
      select +
        join +
        ' WHERE ' +
        where +
        ' AND ' +
        condition +
        filter +
        ' ORDER BY ' +
        order +
        ' LIMIT ? OFFSET ?',
      ...params,
      value,
      ...(exclude.length ? [JSON.stringify(exclude)] : []),
      size + 1,
      skip,
    )
    if (terms.length)
      for (const row of rows) {
        const found = terms.map(w => row.body.toLowerCase().indexOf(w.toLowerCase())).filter(n => n >= 0)
        if (found.length) row.position = Math.max(0, Math.min(...found) - 64)
      }
    return rows
  }
  let rows
  const start = semantic ? 0 : offset
  if (Array.from(q).length >= 3 && s.one("SELECT 1 FROM sqlite_master WHERE name='lab_text'")) {
    try {
      expression = '"' + q.replaceAll('"', '""') + '"'
      rows = fetchRows(start)
      via = '全文'
      if (!rows.length && (!start || !fetchRows(0).length)) {
        const candidates = [...new Set(q.match(/[\p{L}\p{N}]{3,}/gu) || [])].slice(0, 10)
        if (candidates.length > 1) {
          terms = candidates
          expression = terms.map(term => '"' + term + '"').join(' OR ')
          rows = fetchRows(start)
          via = '全文 · 任一关键词'
        }
      }
    } catch {
      expression = undefined
      terms = []
      via = '关键词'
      rows = fetchRows(start)
    }
  } else rows = fetchRows(start)
  let more = rows.length > size
  rows = rows.slice(0, size)
  let indexed, total
  if (semantic) {
    const checkReader = () => {
      guard()
      requireTopic(s, topic, actor)
    }
    try {
      const result = await vectorHits(s, where, params, q, checkReader, encoder, offset === 0)
      checkReader()
      ;({ indexed, total } = result)
      const ranks = new Map(rows.map((x, i) => [x.id, 1 / (21 + i)]))
      for (const [i, hit] of result.hits.slice(0, Math.ceil(size / 2)).entries()) {
        const old = rows.find(x => x.id === hit.id)
        const extra = { similarity: hit.similarity, semanticRank: i + 1, position: hit.position }
        if (old) Object.assign(old, extra)
        else {
          const section = s.one(select + ' WHERE ' + where + ' AND x.id=?', ...params, hit.id)
          if (!section) continue
          rows.push({ ...section, ...extra })
        }
        ranks.set(hit.id, (ranks.get(hit.id) || 0) + 1 / (21 + i))
      }
      if (encoder === embedLiterature && via === '全文 · 任一关键词')
        rows.sort((a, b) => ranks.get(b.id) - ranks.get(a.id))
      via += ' + 本地语义（' + config(encoder).model + '）'
    } catch (e) {
      checkReader()
      if (e.code === 'ERR_SQLITE_ERROR') throw e
      via += ' · 本地向量暂不可用'
    }
    const page = rows.slice(offset)
    if (more && page.length <= size)
      page.push(
        ...fetchRows(
          Math.max(0, offset - rows.length),
          rows.map(x => x.id),
        ),
      )
    more = page.length > size
    rows = page.slice(0, size)
  }
  return {
    via,
    indexed,
    total,
    more,
    nextOffset: more ? offset + size : undefined,
    items: rows.map(({ body, position, ...x }) => ({ ...x, excerpt: excerpt(body, q, position) })),
    notice: '搜索片段不计入阅读。页码 -1 为题录，0 为摘要。',
  }
}
