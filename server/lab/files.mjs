// A desk is a real directory. The only writable ACL belongs to its owner.
// Published files live in a distinct, read-only tree. DB rows hold manifests,
// never a caller-supplied path to read with host privileges.
import { z } from 'zod'
import { randomUUID, createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve, parse, relative, isAbsolute, sep } from 'node:path'
import {
  existsSync,
  lstatSync,
  readdirSync,
  realpathSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  openSync,
  fstatSync,
  closeSync,
  statfsSync,
  renameSync,
  rmSync,
} from 'node:fs'
import { check } from '../store.mjs'
import { id, requireTopic, roleName, event, hash, atomic } from './core.mjs'
import { save } from '../harness/workspace.mjs'
export const kit = fileURLToPath(new URL('../../runtime/research', import.meta.url))
export const helper = fileURLToPath(new URL('../../tools/ResearchBox.exe', import.meta.url))
const readyFile = join(kit, 'ready.json')
const program = dirname(dirname(helper))
const MiB = 1024 ** 2
const sha = b => createHash('sha256').update(b).digest('hex')
const lower = p => resolve(p).toLowerCase()
const inside = (dir, p) => lower(p) === lower(dir) || lower(p).startsWith(lower(dir) + sep)
const failPath = '只允许工作目录中的普通文件。链接、特殊目录和配置凭据不能分享。'
const exclude =
  /^(?:node_modules|__pycache__|venv|env|site-packages|passwords?|id_(?:rsa|dsa|ed25519)|.*(?:tokens?(?:[_.-].*)?|.*(?:secret|credential|password|api[_-]?key|private[_-]?key).*)|auth\.json|desktop\.ini|ntuser.*|goodhell\.db)$/i
const permitted =
  /\.(?:py|pyi|ipynb|jl|r|rmd|md|mdx|tex|bib|csv|tsv|txt|json|jsonl|ndjson|yaml|yml|toml|parquet|arrow|feather|xml|svg|png|jpeg|jpg|webp|gif|pdf|html|css|c|cpp|h|hpp|cs|go|rs|js|jsx|mjs|cjs|ts|tsx|sh|ps1|bat|lua|npy|npz|mat|xlsx|docx|pptx|wav|mp4|webm|log|diff|patch|gz|dat|data|bin|f90|sql|m|ods)$/i
const ordinary = n =>
  !!n &&
  n.length <= 180 &&
  !n.startsWith('.') &&
  !/[. ]$|[\0-\x1f<>:"/\\|?*]|^(?:CON|AUX|PRN|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(n) &&
  !exclude.test(n)
function same(p) {
  const a = lstatSync(p, { throwIfNoEntry: false })
  check(a && !a.isSymbolicLink() && lower(realpathSync.native(p)) === lower(p), failPath)
  return a
}
export function directory(p) {
  check(same(p).isDirectory(), failPath)
  return p
}
function allowedParent(s, v) {
  check(
    typeof v === 'string' &&
      isAbsolute(v) &&
      !/^[/\\]{2}/.test(v) &&
      !/[\x00-\x1f]|(?:^|[\\/])\.\.(?:$|[\\/])/.test(v),
    '请填写本机已有文件夹的绝对路径。',
  )
  const p = resolve(v),
    parts = p.slice(parse(p).root.length).split(sep)
  check(
    parts.every(ordinary) &&
      p !== parse(p).root &&
      lower(p) !== lower(homedir()) &&
      ![
        s.dir,
        program,
        process.env.APPDATA,
        process.env.LOCALAPPDATA,
        process.env.SystemRoot,
        process.env.ProgramFiles,
        process.env.ProgramData,
      ].some(d => d && inside(d, p)),
    '请另选普通项目目录，不能使用个人根目录、系统、配置或 Goodhell 数据目录。',
  )
  check(
    !s.all('SELECT root FROM lab_spaces').some(x => x.root && inside(x.root, p)),
    '不能把已有研究目录或其中的个人文件夹授权给另一课题。请另选普通项目目录。',
  )
  return directory(p)
}
function at(root, path) {
  const parts = String(path).split(/[\\/]/)
  check(parts.length <= 20 && parts.every(ordinary), failPath)
  let cur = directory(root)
  for (const n of parts) {
    cur = join(cur, n)
    same(cur)
  }
  return cur
}
function validFile(path) {
  const st = same(path)
  check(st.isFile() && st.nlink === 1 && st.size <= 64 * MiB && permitted.test(path), failPath)
  return st
}
function contents(path) {
  const st = validFile(path),
    fd = openSync(path, 'r')
  try {
    const other = fstatSync(fd)
    check(
      st.ino === other.ino && st.dev === other.dev && other.nlink === 1 && other.size === st.size,
      failPath,
    )
    same(path)
    const out = readFileSync(fd)
    check(out.byteLength === st.size && fstatSync(fd).mtimeMs === other.mtimeMs, '文件发生变化，请稍后重试。')
    return out
  } finally {
    closeSync(fd)
  }
}
function copyTree(from, to, source = false, verify) {
  const files = []
  let size = 0,
    ignored = 0,
    seen = 0
  const visit = (file, name, depth) => {
    check(depth < 18 && ++seen <= 6000, '目录层级或文件数量过多，请缩小范围。')
    const st = same(file)
    if (st.isDirectory()) {
      for (const e of readdirSync(file, { withFileTypes: true }).sort((a, b) =>
        a.name.localeCompare(b.name),
      )) {
        if (!ordinary(e.name) || e.isSymbolicLink() || (!e.isDirectory() && !permitted.test(e.name))) {
          ignored++
          continue
        }
        visit(join(file, e.name), name ? name + '/' + e.name : e.name, depth + 1)
      }
      return
    }
    const info = validFile(file)
    check(
      files.length < (source ? 1500 : 150) && size + info.size <= (source ? 256 : 128) * MiB,
      '文件集过大。请只选择必要的材料。',
    )
    size += info.size
    files.push({ name, size: info.size, file })
  }
  const folder = same(from).isDirectory()
  visit(from, folder ? '' : basename(from), 0)
  check(files.length, '没有可用的项目文件。')
  for (const item of files) {
    const bytes = contents(item.file)
    check(bytes.length === item.size, '文件大小已变化。')
    verify?.(bytes, item.name)
    item.sha256 = sha(bytes)
    delete item.file
    const target = join(to, item.name)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, bytes, { flag: 'wx' })
  }
  return { files, size, ignored }
}

export function saveInput(d, bytes, ext) {
  d.guard()
  check(/^[a-z0-9]{2,8}$/.test(ext) && bytes.length > 0 && bytes.length <= 64 * MiB, failPath)
  const sha256 = sha(bytes)
  const path = 'material-' + sha256.slice(0, 24) + '.' + ext
  const dest = join(directory(d.cwd), path)
  let reused = false
  try {
    writeFileSync(dest, bytes, { flag: 'wx' })
  } catch (e) {
    if (e.code !== 'EEXIST') throw e
    reused = true
  }
  check(sha(contents(dest)) === sha256, '已有同名资料已变更，未覆盖，请先移走。')
  return { path, size: bytes.length, sha256, reused }
}
function nameOf(v) {
  return (
    v
      .normalize('NFKC')
      .replace(/[^\p{L}\p{N}_-]/gu, '_')
      .slice(0, 22) || 'Lab'
  )
}
export function spaceInfo(s, topic) {
  const row = s.one('SELECT * FROM lab_spaces WHERE topic=?', topic)
  const installed = process.platform === 'win32' && existsSync(helper) && existsSync(readyFile)
  const kitInfo = installed ? JSON.parse(readFileSync(readyFile, 'utf8')) : null
  return {
    installed,
    kit: kitInfo,
    enabled: !!row?.enabled,
    sessionOnly: !!row?.session_only,
    web: !!row?.native_web,
    revision: row?.revision || 0,
    root: row?.root || '',
    source: row?.seed || '',
    shared: row ? listShared(s, topic, 0) : [],
    // The last 15 receipts can all belong to one busy member. For a new
    // grant compare each retained session with the grant that created it.
    // Never expose a thread ID, fingerprint or session directory to the UI.
    savedAccess:
      row && (row.enabled || row.session_only)
        ? s.all(
            `SELECT n.actor,b.web,b.experiments FROM lab_native_sessions n
           JOIN lab_turns t ON t.run=n.run AND t.actor=n.actor
           JOIN lab_runs b ON b.id=t.batch AND b.topic=n.topic WHERE n.topic=?`,
            topic,
          )
        : [],
    sessions: s.all(
      `SELECT n.actor,n.updated,n.state,n.version,n.environment,n.web,n.files,r.model,r.status,
       (SELECT count(*) FROM lab_execution x WHERE x.run=n.run) actions
       FROM lab_native_runs n JOIN agent_runs r ON r.id=n.run WHERE n.topic=?
       ORDER BY n.run DESC LIMIT 15`,
      topic,
    ),
    desks: row ? s.all('SELECT actor,dir,joined FROM lab_desks WHERE topic=? ORDER BY rowid', topic) : [],
  }
}
function listShared(s, topic, before) {
  return s.all(
    `SELECT a.file,a.actor,a.path,a.size,a.created,a.digest,f.name,json_array_length(a.manifest) count
    FROM lab_artifacts a JOIN agent_files f ON f.id=a.file WHERE a.topic=? AND (?=0 OR a.file<?)
    ORDER BY a.file DESC LIMIT 48`,
    topic,
    before,
    before,
  )
}
const spaceSchema = z.strictObject({
  topic: id,
  revision: z.number().int().min(0),
  enabled: z.boolean(),
  sessionOnly: z.boolean().default(false),
  web: z.boolean().default(false),
  parent: z.string().trim().max(500).default(''),
  source: z.string().trim().max(500).default(''),
})
export function configureSpace(s, body) {
  const a = spaceSchema.parse(body),
    t = requireTopic(s, a.topic)
  check(!['running', 'waiting', 'archived'].includes(t.state), '请先暂停课题再修改工作目录授权。')
  const old = s.one('SELECT * FROM lab_spaces WHERE topic=?', t.id)
  check(
    !s.one("SELECT 1 FROM agent_runs WHERE room=? AND status='running'", t.room),
    '等待本课题正在结束的行动退出后再修改授权。',
  )
  check((old?.revision || 0) === a.revision, '授权刚刚改过，请刷新。')
  check(!(a.enabled && a.sessionOnly), '仅保留会话时不能同时授权终端。')
  if (!a.enabled) check(!a.parent && !a.source, '未授权目录，不能导入本地文件。')
  if (!a.enabled && !a.sessionOnly && !old) return spaceInfo(s, t.id)
  if (a.enabled) check(spaceInfo(s, t.id).installed, '尚未安装隔离研究工具。')
  let root = old?.root || '',
    seed = old?.seed || ''
  if (a.enabled && !root) {
    const base = a.parent ? allowedParent(s, a.parent) : join(s.dir, 'Research')
    if (!a.parent) {
      mkdirSync(base, { recursive: true })
      directory(base)
    }
    const source = a.source ? allowedParent(s, a.source) : null
    if (source)
      check(
        !inside(source, base) &&
          !inside(source, s.dir) &&
          !inside(source, homedir()) &&
          !inside(source, program) &&
          !s.all('SELECT root FROM lab_spaces').some(x => x.root && inside(source, x.root)),
        '请把项目原件和工作目录分开放置。',
      )
    diskRoom(base)
    root = mkdtempSync(join(base, nameOf(t.title) + '-' + t.id + '-'))
    mkdirSync(join(root, 'Shared'))
    if (source) {
      const dest = join(root, 'Inputs')
      mkdirSync(dest)
      const result = copyTree(source, dest, true)
      seed = source + ' · ' + result.files.length + ' 个文件，跳过 ' + result.ignored + ' 项'
    }
  } else {
    check(!a.parent && !a.source, '原件快照与工作路径在创建时确定。')
    if (a.enabled) {
      directory(root)
      directory(join(root, 'Shared'))
    }
  }
  atomic(s, () => {
    s.run(
      `INSERT INTO lab_spaces(topic,root,seed,nonce,enabled,native_web,revision,session_only)
      VALUES(?,?,?,?,?,?,1,?) ON CONFLICT(topic) DO UPDATE SET root=excluded.root,seed=excluded.seed,
      enabled=excluded.enabled,native_web=excluded.native_web,session_only=excluded.session_only,revision=lab_spaces.revision+1`,
      t.id,
      root,
      seed,
      old?.nonce || randomUUID(),
      +a.enabled,
      +((a.enabled || a.sessionOnly) && a.web),
      +a.sessionOnly,
    )
    s.run('DELETE FROM lab_native_sessions WHERE topic=?', t.id)
    event(
      s,
      t,
      'me',
      'system',
      a.enabled
        ? '已授权独立研究目录与原生会话。原始资料保留，发布的文件可由课题成员复核。'
        : a.sessionOnly
          ? '已允许跨轮恢复原生会话。目录和终端保持关闭。'
          : '已撤销目录和原生会话接续授权，原文件保留。',
      { attention: 0 },
    )
    if (a.enabled) for (const actor of s.room(t.room).members) if (actor !== 'me') ensureDesk(s, t, actor)
  })
  return spaceInfo(s, t.id)
}
function ensureDesk(s, t, actor) {
  const space = s.one('SELECT * FROM lab_spaces WHERE topic=?', t.id),
    room = s.room(t.room)
  const joined = room.joined[actor]
  const old = s.one('SELECT * FROM lab_desks WHERE topic=? AND actor=? AND joined=?', t.id, actor, joined)
  const root = directory(space.root)
  if (old) return directory(join(root, old.dir))
  const dir = mkdtempSync(join(root, nameOf(roleName(s, actor)) + '-'))
  mkdirSync(join(dir, '.home', 'Temp'), { recursive: true })
  mkdirSync(join(dir, '.home', 'codex'))
  if (space.seed) copyTree(directory(join(root, 'Inputs')), join(dir, 'Project'), true)
  s.run('INSERT INTO lab_desks VALUES(?,?,?,?)', t.id, actor, joined, basename(dir))
  return dir
}
export function diskRoom(path) {
  const st = statfsSync(path)
  check(st.bavail * st.bsize > 2048 * MiB, '工作盘剩余空间不足 2 GB，已停止计算。')
}
// A literature discussion can keep an authorized client thread without
// installing a kit, allocating a filesystem, or exposing execution tools.
export function sessionScope(c) {
  if (!c?.study || c.client || c.protect) return
  const { store: s, actor, study } = c
  const row = s.one('SELECT * FROM lab_spaces WHERE topic=? AND (enabled=1 OR session_only=1)', study.topic)
  if (!row) return
  const r = c.room()
  const webAllowed = room =>
    c.web && room.web && !c.disabled.some(k => ['web_search', 'read_source'].includes(k))
  const web = !!row.native_web && !!webAllowed(r)
  return {
    topic: study.topic,
    web,
    sid: hash(JSON.stringify([row.nonce, actor, c.joined, row.revision, 'session'])),
    guard: () => {
      const room = c.room()
      check(
        !c.protect &&
          room.id === r.id &&
          room.members.includes(actor) &&
          room.joined[actor] === c.joined &&
          (!web || webAllowed(room)) &&
          s.one(
            'SELECT 1 FROM lab_spaces WHERE topic=? AND revision=? AND (enabled=1 OR session_only=1)',
            study.topic,
            row.revision,
          ),
        '当前会话接续授权已撤销。',
      )
    },
  }
}
export function desk(c) {
  if (!c.study || c.protect || c.disabled.includes('workspace_run') || c.disabled.includes('run_experiment'))
    return
  const { store: s, actor, study } = c
  const space = s.one('SELECT * FROM lab_spaces WHERE topic=? AND enabled=1', study.topic)
  if (!space || !(c.client ? study.clientWorkspace : s.room(c.id).lab)) return
  const t = requireTopic(s, study.topic, actor),
    cwd = ensureDesk(s, t, actor)
  check(existsSync(readyFile) && existsSync(helper), '无法加载研究目录的隔离工具。')
  diskRoom(cwd)
  const share =
    !study.blind &&
    t.stage !== 'blind' &&
    !c.disabled.some(k => ['get_shared_artifact', 'read_file', 'list_shared_files'].includes(k))
  const web =
    !!space.native_web &&
    c.web &&
    s.room(c.id).web &&
    !c.disabled.some(k => ['web_search', 'read_source'].includes(k))
  return {
    cwd,
    topic: t.id,
    owner: actor,
    revision: space.revision,
    seeded: !!space.seed,
    web: !!web,
    shared: share ? directory(join(space.root, 'Shared')) : '',
    sid: hash(JSON.stringify([space.nonce, actor, c.joined, space.revision, share])).slice(0, 32),
    guard: () => {
      const r = c.room()
      check(
        !c.protect &&
          (c.client ? study.clientWorkspace : r.lab) &&
          !c.disabled.includes('workspace_run') &&
          !c.disabled.includes('run_experiment') &&
          (!share ||
            !c.disabled.some(k => ['get_shared_artifact', 'read_file', 'list_shared_files'].includes(k))) &&
          (!web || (r.web && !c.disabled.some(k => ['web_search', 'read_source'].includes(k)))) &&
          r.members.includes(actor) &&
          r.joined[actor] === c.joined &&
          s.one('SELECT 1 FROM lab_spaces WHERE topic=? AND enabled=1 AND revision=?', t.id, space.revision),
        '当前目录或计算授权已撤销。',
      )
      directory(cwd)
      if (share) directory(join(space.root, 'Shared'))
      diskRoom(cwd)
    },
  }
}

const metadata = (f, file, sub) => ({
  file,
  version: 1,
  path: f.path + (sub ? '/' + sub : ''),
  size: f.size,
  digest: f.digest,
})
const toPublic = d => ({
  file: d.file,
  author: d.actor,
  folder: d.path,
  files: d.count,
  bytes: d.size,
  sha256: d.digest,
  created: d.created,
})
export function recentFiles(s, topic) {
  return listShared(s, topic, 0).slice(0, 5).map(toPublic)
}
export function published(s, topic, file, sub) {
  const record = s.one(
    `SELECT a.*,l.root FROM lab_artifacts a JOIN lab_spaces l ON l.topic=a.topic
    WHERE a.topic=? AND file=?`,
    topic,
    file,
  )
  check(record, '本课题没有这份共享原件。')
  const manifest = JSON.parse(record.manifest)
  const item = sub ? manifest.find(x => x.name === sub) : manifest.length === 1 ? manifest[0] : undefined
  check(!sub || item, '未找到该版本中的文件。')
  if (!item) return { ...metadata(record, file), manifest }
  const bytes = contents(at(join(directory(record.root), 'Shared'), record.path + '/' + item.name))
  check(bytes.length === item.size && sha(bytes) === item.sha256, '原件已变更，请重新分享。')
  return { ...metadata(record, file, item.name), item, bytes }
}
export function fileTool(c, t, name, a) {
  const { store: s, actor } = c,
    d = c.desk
  d.guard()
  check(d.shared && !c.study.blind && t.stage !== 'blind', '独立阶段不交换文件。')
  if (name === 'list_shared_files') {
    const items = listShared(s, t.id, a.before || 0).map(toPublic)
    return { root: 'GOODHELL_SHARED', items, before: items.length === 48 ? items.at(-1).file : undefined }
  }
  if (name === 'get_shared_artifact') {
    const { bytes, manifest, ...info } = published(s, t.id, a.file, a.path)
    const offset = a.offset || 0
    if (manifest)
      return {
        ...info,
        items: manifest.slice(offset, offset + 30),
        nextOffset: offset + 30 < manifest.length ? offset + 30 : undefined,
      }
    const txt = /\.(?:jsonl?|py|js|mjs|ts|md|tex|bib|csv|tsv|txt|r|jl|toml|log|xml|html|yaml)$/i.test(
      info.path,
    )
    const body = txt ? bytes.toString('utf8') : undefined
    return {
      ...info,
      root: 'GOODHELL_SHARED',
      verified: true,
      text: body?.slice(offset, offset + 4800),
      nextOffset: body?.length > offset + 4800 ? offset + 4800 : undefined,
    }
  }
  if (name === 'share_reference') {
    const { path, item, digest } = published(s, t.id, a.file, a.path)
    const label = '成果 #' + a.file + ' · ' + path + (a.note ? ' · ' + a.note : '')
    const key = hash(JSON.stringify([actor, a.file, path, a.note || '']))
    event(s, t, actor, 'file', label, { ref: a.file, key: 'share-ref:' + key, attention: 1 })
    return { file: a.file, version: 1, path, sha256: item?.sha256 || digest, referenced: true }
  }
  const source = at(d.cwd, a.path)
  check(same(source).isDirectory() === (name === 'share_directory'), '请选择与路径类型匹配的分享工具。')
  const root = directory(dirname(d.shared)),
    stage = mkdtempSync(join(root, 'preparing-'))
  let ready, target
  try {
    const { files, size, ignored } = copyTree(source, stage, false, (bytes, n) => {
      if (!/\.(?:png|jpg|jpeg|pdf|npy|npz|parquet|wav|mp4|bin|xlsx|docx|pptx|gz)$/i.test(n)) {
        const str = bytes.toString('utf8')
        check(
          !/-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-(?:ant-|proj-)?[a-zA-Z0-9_-]{20,}|gh[pousr]_\w{30,})\b/i.test(
            str,
          ),
          '文件可能包含凭据，未发布。',
        )
        if (c.context?.copiesPrivate)
          for (let i = 0; i < str.length; i += 60000) c.context.ensureSafe({ text: str.slice(i, i + 64000) })
      }
    })
    d.guard()
    check(c.enabled(name), '分享授权已变更。')
    const manifest = JSON.stringify(files),
      digest = hash(manifest)
    const prev = s.one(
      'SELECT * FROM lab_artifacts WHERE topic=? AND actor=? AND digest=?',
      t.id,
      actor,
      digest,
    )
    if (prev) {
      for (const item of files) published(s, t.id, prev.file, item.name)
      return { ...metadata(prev, prev.file), reused: true }
    }
    const folder = nameOf(roleName(s, actor)) + '-' + randomUUID().slice(0, 10)
    const final = join(directory(d.shared), folder)
    const description = a.note || basename(source)
    const body = [
      description,
      'Shared/' + folder,
      '清单 SHA256 ' + digest,
      ...files.map(x => x.sha256 + '  ' + x.name + '  ' + x.size),
    ].join('\n')
    const result = atomic(s, () => {
      const info = save(c, { project: t.project, name: folder + '.md', body: body.slice(0, 24000) })
      const now = Date.now()
      s.run('INSERT INTO lab_versions VALUES(?,?,1,?,?)', t.id, info.id, body.slice(0, 24000), now)
      s.run(
        'INSERT INTO lab_artifacts VALUES(?,?,?,?,?,?,?,?)',
        info.id,
        t.id,
        actor,
        folder,
        manifest,
        digest,
        size,
        now,
      )
      event(
        s,
        t,
        actor,
        'file',
        '已分享 #' + info.id + ' · ' + description + '（' + files.length + ' 个文件）',
        {
          ref: info.id,
          attention: 2,
          gain: !s.one(
            'SELECT 1 FROM lab_artifacts WHERE topic=? AND digest=? AND file<>?',
            t.id,
            digest,
            info.id,
          ),
        },
      )
      // Rename a complete host-created snapshot only, never a user directory.
      check(dirname(stage) === root && dirname(final) === d.shared && !existsSync(final), failPath)
      ready = mkdtempSync(join(d.shared, 'incoming-'))
      check(dirname(ready) === d.shared, failPath)
      const written = copyTree(directory(stage), ready, false)
      check(hash(JSON.stringify(written.files)) === digest, '发布时文件已变化，未提交。')
      renameSync(directory(ready), final)
      ready = undefined
      target = final
      return {
        file: info.id,
        version: 1,
        digest,
        folder,
        count: files.length,
        ignored,
        bytes: size,
        items: files.slice(0, 6).map(x => ({ ...x, path: folder + '/' + x.name })),
      }
    })
    target = undefined
    return result
  } finally {
    // Only host-created staging trees are eligible for rollback.
    for (const p of [ready, target])
      if (
        p &&
        dirname(p) === d.shared &&
        /^(?:incoming-[\w-]{6}|[\p{L}\p{N}_-]+-[a-f0-9]{8}-[a-f0-9])$/u.test(basename(p)) &&
        existsSync(p) &&
        directory(p)
      )
        rmSync(p, { recursive: true, force: true })
    if (dirname(stage) === root && /^preparing-[\w-]{6}$/.test(basename(stage)) && directory(stage))
      rmSync(stage, { recursive: true, force: true })
  }
}
// Private file contents and names are not posted. Changes to caches, tools,
// dependencies and timestamps alone are not evidence of progress.
export function inventory(d) {
  const files = new Map()
  let bytes = 0,
    seen = 0
  function visit(path, depth) {
    if (depth > 12) return
    for (const item of readdirSync(path, { withFileTypes: true })) {
      if (++seen > 3600 || bytes > 56 * MiB) break
      if (item.isSymbolicLink() || !ordinary(item.name)) continue
      const file = join(path, item.name)
      if (item.isDirectory()) {
        visit(directory(file), depth + 1)
        continue
      }
      if (!item.isFile() || !permitted.test(item.name)) continue
      try {
        const st = validFile(file)
        if (!st.size) continue
        const key = relative(d.cwd, file)
        if (st.size > 12 * MiB) files.set(key, 'size:' + st.size)
        else {
          files.set(key, sha(contents(file)))
          bytes += st.size
        }
      } catch {}
    }
  }
  try {
    visit(directory(d.cwd), 0)
  } catch {}
  return files
}
export function changes(s, run, c, before) {
  if (!c.desk || !before || s.closed || c.protect) return
  const after = inventory(c.desk)
  const n = [...after].filter(([k, v]) => v !== before.get(k)).length
  const digest = hash(JSON.stringify([...after.values()].sort()))
  const fresh =
    n &&
    !s.one(
      'SELECT 1 FROM lab_native_runs WHERE topic=? AND actor=? AND digest=? AND files>0',
      c.study.topic,
      c.actor,
      digest,
    )
  s.run('UPDATE lab_native_runs SET files=?,digest=?,updated=? WHERE run=?', n, digest, Date.now(), run)
  if (fresh) c.study.localProgress = true
  return n
}
