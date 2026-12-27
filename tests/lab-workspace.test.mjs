import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { writeFileSync, mkdirSync, readFileSync, existsSync, linkSync, symlinkSync } from 'node:fs'
import { setup, samplePDF } from './lab-fixture.mjs'
import { original, addDocument, reading } from '../server/lab/library.mjs'
import { importMaterial } from '../server/lab/import.mjs'
import { denyStudy } from '../server/lab/tools.mjs'
import {
  desk,
  sessionScope,
  configureSpace,
  fileTool,
  helper,
  kit,
  published,
  inventory,
} from '../server/lab/files.mjs'
import { runProgram } from '../server/harness/box.mjs'
import { openNative } from '../server/harness/durable.mjs'
import { binaries, isolated } from '../server/harness/process.mjs'

const skip = process.platform !== 'win32' || !existsSync(helper) || !existsSync(join(kit, 'ready.json'))
function lab(test, blind = false) {
  const { s, t, a, b } = setup(test, { count: 2, blind })
  const cfg = configureSpace(s, { topic: t.id, enabled: true, revision: 0 })
  s.run('UPDATE rooms SET lab=1 WHERE id=?', t.room)
  const who = (actor, disabled = []) => {
    const room = () => s.room(t.room)
    const c = {
      id: t.room,
      room,
      store: s,
      actor,
      study: { topic: t.id, blind },
      enabled: name => !disabled.includes(name),
      disabled,
      joined: room().joined[actor],
      deadline: Date.now() + 90000,
      signal: AbortSignal.timeout(90000),
    }
    c.desk = desk(c)
    return c
  }
  return { s, t, a, b, cfg, who, l: who(a), r: who(b) }
}

test(
  'workspace snapshots preserve old versions and reject link traversal, secrets, tampering, unrelated rooms and stale grants',
  { skip },
  ctx => {
    const { s, t, a, cfg, who, l, r } = lab(ctx)
    assert.notEqual(l.desk.sid, r.desk.sid)
    assert.notEqual(l.desk.cwd, r.desk.cwd)
    assert(!who(a, ['workspace_run']).desk)
    assert(!who(a, ['get_shared_artifact']).desk.shared)
    const write = (path, content) => writeFileSync(join(l.desk.cwd, path), content)
    const submit = path => fileTool(l, t, 'share_file', { path })
    mkdirSync(join(l.desk.cwd, 'model'))
    write('model/paper.md', 'notes 1')
    write('model/.env', 'not shared')
    write('model/tokenizer.json', '{}')
    write('model/credentials.csv', 'not shared')
    write('model/counter.txt', 'sk-' + 'ab'.repeat(18))
    assert.throws(() => submit('model/counter.txt'), /凭据/)
    write('model/counter.txt', '1')
    for (const path of [
      'model/../paper.md',
      '../other.txt',
      '/test.txt',
      'model/.env',
      'model/credentials.csv',
      'C:\\nul.txt',
      'model/NUL.txt',
      'model/abc:secret.txt',
      '\\\\localhost\\x\\a.txt',
    ])
      assert.throws(() => submit(path))
    write('linked.txt', 'test')
    linkSync(join(l.desk.cwd, 'linked.txt'), join(l.desk.cwd, 'twice.txt'))
    assert.throws(() => submit('linked.txt'))
    writeFileSync(join(r.desk.cwd, 'private.txt'), 'never share')
    symlinkSync(r.desk.cwd, join(l.desk.cwd, 'other'), 'junction')
    assert.throws(() => submit('other/private.txt'))
    const pack = fileTool(l, t, 'share_directory', { path: 'model' })
    assert.deepEqual(pack.items.map(x => x.name).sort(), ['counter.txt', 'paper.md', 'tokenizer.json'])
    assert.equal(pack.ignored, 2)
    assert.equal(fileTool(l, t, 'share_directory', { path: 'model' }).file, pack.file)
    write('model/paper.md', 'notes 2')
    const update = submit('model/paper.md')
    const read = (file, path) => fileTool(r, t, 'get_shared_artifact', { file, path })
    assert.equal(read(pack.file, 'paper.md').text, 'notes 1')
    assert.equal(read(update.file).text, 'notes 2')
    assert.throws(() => published(s, t.id + 456, pack.file, 'paper.md'))
    assert.throws(() => read(pack.file, '../paper.md'))
    writeFileSync(join(l.desk.shared, pack.folder, 'paper.md'), 'manual change')
    assert.throws(() => read(pack.file, 'paper.md'), /原件已变更/)
    assert(!inventory(l.desk).has('other\\private.txt'))
    assert.throws(() => configureSpace(s, { topic: t.id, enabled: false, revision: 0 }), /刷新/)
    assert.equal(configureSpace(s, { topic: t.id, enabled: false, revision: cfg.revision }).enabled, false)
    assert.throws(l.desk.guard, /撤销/)
    assert.equal(readFileSync(join(r.desk.cwd, 'private.txt'), 'utf8'), 'never share')
  },
)
test(
  'native handles bind to one member, model, tool grant and authorization generation',
  { skip: skip || !existsSync(binaries.codex) },
  async ctx => {
    const { s, t, l, r, who, a } = lab(ctx)
    const dir = isolated()
    ctx.after(() => dir.clean())
    async function turn(c, model = 'gpt-6.3-astra', menu = ['read_group_history', 'workspace_run']) {
      const run = s.run(
        `INSERT INTO agent_runs(room,actor,provider,model,adapter,event,started,ended,status)
      VALUES(?,?,'codex',?,'codex','research',?,?, 'ok')`,
        t.room,
        c.actor,
        model,
        Date.now(),
        Date.now(),
      ).lastInsertRowid
      return openNative(
        {
          lab: { ...c, run },
          adapter: 'codex',
          provider: 'codex',
          model,
          signal: c.signal,
          tools: menu.map(name => ({ name })),
        },
        dir,
      )
    }
    const first = await turn(l)
    assert(!first.prior)
    first.save('mock-first', false)
    const second = await turn(l)
    assert.equal(second.prior, 'mock-first')
    assert.equal(second.home, first.home)
    assert.throws(() => second.save('mock-injected', true))
    second.save('mock-first', true)
    const peer = await turn(r)
    assert(!peer.prior)
    assert.notEqual(peer.home, first.home)
    peer.save('mock-peer', false)
    const modified = await turn(l, 'gpt-6.2-sol')
    assert(!modified.prior)
    assert.notEqual(modified.home, first.home)
    modified.save('mock-second-model', false)
    const different = await turn(l, 'gpt-6.2-sol', ['workspace_run'])
    assert(!different.prior)
    different.save('mock-less-access', false)
    const target = join(l.desk.cwd, 'preserved.txt')
    writeFileSync(target, 'progress')
    configureSpace(s, { topic: t.id, enabled: false, revision: 1 })
    assert.throws(() => different.save('mock-too-late', false))
    assert.throws(() => peer.save('mock-peer', true))
    assert(!who(a).desk)
    assert(!s.one('SELECT 1 FROM lab_native_sessions WHERE topic=?', t.id))
    configureSpace(s, { topic: t.id, enabled: true, revision: 2 })
    const again = await turn(who(a), 'gpt-6.2-sol', ['workspace_run'])
    assert(!again.prior)
    assert.notEqual(again.home, different.home)
    assert.equal(readFileSync(target, 'utf8'), 'progress')
  },
)

test('reading-only continuity has no project, shell, or file tools and revokes independently', async ctx => {
  const { s, t, a } = setup(ctx, { count: 2 })
  const room = () => s.room(t.room)
  const c = {
    id: t.room,
    store: s,
    room,
    actor: a,
    study: { topic: t.id, blind: false },
    web: true,
    disabled: [],
    joined: room().joined[a],
  }
  assert(!sessionScope(c))
  assert.throws(() =>
    configureSpace(s, { topic: t.id, revision: 0, enabled: false, sessionOnly: true, source: 'C:\\fake' }),
  )
  assert.throws(() => configureSpace(s, { topic: t.id, revision: 0, enabled: true, sessionOnly: true }))
  const v = configureSpace(s, { topic: t.id, revision: 0, enabled: false, sessionOnly: true })
  assert.equal(v.enabled, false)
  assert.equal(v.sessionOnly, true)
  assert(!v.root && !v.desks.length && !desk(c))
  assert(!existsSync(join(s.dir, 'Research')))
  for (const name of ['workspace_run', 'workspace_import', 'share_file', 'list_shared_files'])
    assert(denyStudy(c, name))
  const scope = sessionScope(c)
  assert(scope && !scope.web && !scope.cwd)
  scope.guard()
  if (existsSync(binaries.codex)) {
    const dir = isolated()
    ctx.after(() => dir.clean())
    const run = s.run(
      `INSERT INTO agent_runs(room,actor,provider,model,adapter,event,started,status)
      VALUES(?,?,'codex','gpt-6.3-astra','codex','research',?,'ok')`,
      t.room,
      a,
      Date.now(),
    ).lastInsertRowid
    const native = await openNative(
      {
        lab: { ...c, run },
        signal: AbortSignal.timeout(90000),
        adapter: 'codex',
        provider: 'codex',
        model: 'gpt-6.3-astra',
        tools: [],
      },
      dir,
    )
    assert(native.reusable && !native.nativeShell && !native.web)
    native.save('reading-only', false)
  }
  configureSpace(s, { topic: t.id, enabled: false, revision: 1 })
  assert(!sessionScope(c))
  assert.throws(() => scope.guard())
  assert(!s.one('SELECT 1 FROM lab_native_sessions'))
})

test('blind independent opening cannot mount or publish to Shared', { skip }, ctx => {
  const { t, l } = lab(ctx, true)
  assert(!l.desk.shared)
  assert.throws(() => fileTool(l, t, 'list_shared_files', {}))
})
test(
  'study originals are byte copies only; offline, revoked, unrelated and redirected inputs never reach the disk',
  { skip },
  async ctx => {
    const { l, t, s, r, a } = lab(ctx)
    const guard = () => {}
    const bytes = samplePDF(['Raw data is not a reading receipt.'])
    const { doc } = await addDocument(s, t.id, a, { title: 'Original' }, { bytes })
    const before = reading(s, doc, r.actor)
    const copied = await importMaterial(r, t, { doc }, guard)
    assert.deepEqual(Buffer.from(original(s, t, doc)), readFileSync(join(r.desk.cwd, copied.path)))
    assert.deepEqual(reading(s, doc, r.actor), before)
    assert.equal((await importMaterial(r, t, { doc }, guard)).reused, true)
    assert(!existsSync(join(l.desk.cwd, copied.path)))
    await assert.rejects(importMaterial(r, { ...t, lab: 42 }, { doc }, guard))
    r.disabled.push('lab_read')
    await assert.rejects(importMaterial(r, t, { doc }, guard), /权限/)
    r.disabled.push('write_file')
    assert.match(denyStudy(r, 'workspace_import'), /授权/)
    const url = 'https://raw.githubusercontent.com/mwaskom/seaborn-data/master/flights.csv'
    const data = 'year,month,count\n2000,jan,25\n'
    let hits = 0
    const stub = async (input, options) => {
      hits++
      assert.equal(input, url)
      assert.equal(options.redirect, 'error')
      assert.equal(options.credentials, 'omit')
      return new Response(data)
    }
    Object.assign(l, {
      allowed: [],
      publicQueries: [],
      privateFields: [],
      view: { kind: 'group', turns: [] },
    })
    await assert.rejects(importMaterial(l, t, { url }, guard, stub), /联网/)
    l.web = true
    await assert.rejects(importMaterial(l, t, { url }, guard, stub), /当前课题/)
    l.allowed.push(url)
    await assert.rejects(importMaterial(l, t, { url: url + '?id=3' }, guard, stub))
    await assert.rejects(importMaterial(l, t, { url: 'https://localhost/secret.csv' }, guard, stub))
    assert.equal(hits, 0)
    await assert.rejects(
      importMaterial(l, t, { url }, guard, async () => new Response('redirect', { status: 302 })),
    )
    await assert.rejects(
      importMaterial(l, t, { url }, guard, async () => new Response('<!DOCTYPE html><html>login</html>')),
    )
    await assert.rejects(
      importMaterial(
        l,
        t,
        { url },
        guard,
        async () => new Response('a', { headers: { 'content-length': '90000000' } }),
      ),
    )
    await assert.rejects(
      importMaterial(l, t, { url }, guard, async () => {
        l.web = false
        return new Response(data)
      }),
      /联网/,
    )
    l.web = true
    const saved = await importMaterial(l, t, { url }, guard, stub)
    assert.equal(hits, 1)
    assert.equal(saved.url, url)
    assert.equal(readFileSync(join(l.desk.cwd, saved.path), 'utf8'), data)
    assert(l.external)
    writeFileSync(join(l.desk.cwd, saved.path), 'local edits')
    await assert.rejects(importMaterial(l, t, { url }, guard, stub), /未覆盖/)
    assert.equal(readFileSync(join(l.desk.cwd, saved.path), 'utf8'), 'local edits')
  },
)
test(
  'Windows job permits ordinary science and local Git; denies peer, DB, inherited secrets, shared writes and loopback',
  { skip },
  async ctx => {
    const { s, t, l, r } = lab(ctx)
    const file = join(l.desk.cwd, 'seed.txt')
    const neighbor = join(r.desk.cwd, 'peer.txt')
    writeFileSync(file, '42')
    writeFileSync(neighbor, 'PRIVATE')
    const pack = fileTool(l, t, 'share_file', { path: 'seed.txt' })
    const server = createServer(c => c.end('SYNTHETIC')).listen(0, '127.0.0.1')
    await once(server, 'listening')
    let connected = 0
    server.on('connection', () => connected++)
    ctx.after(() => server.close())
    const secret = 'GOODHELL_SYNTHETIC_HOST_VALUE'
    process.env[secret] = 'test'
    const probe = async owner =>
      runProgram(owner, {
        engine: 'python',
        code: `import os,socket
from pathlib import Path
from dulwich import porcelain
import numpy as np
assert '${secret}' not in os.environ
assert 'GOODHELL_TICKET' not in os.environ
s = Path(os.environ['GOODHELL_SHARED'])/'${pack.folder}'/'seed.txt'
assert int(s.read_text())==42
for candidate in (${JSON.stringify(join(s.dir, 'weizuo.sqlite'))},${JSON.stringify(owner === r ? file : neighbor)}):
 try: Path(candidate).read_bytes()
 except PermissionError: pass
 except FileNotFoundError: pass
 else: raise AssertionError('foreign file visible')
try: s.write_text('changed')
except PermissionError: pass
else: raise AssertionError('shared storage mutable')
sock=socket.socket()
sock.settimeout(1.5)
assert sock.connect_ex(('127.0.0.1',${server.address().port}))!=0
Path('sample.py').write_text('value=42')
repo=porcelain.init('.')
porcelain.add(repo,paths=['sample.py'])
porcelain.commit(repo,message=b'initial',author=b'Lab <lab@example.test>',committer=b'Lab <lab@example.test>')
print('OK',np.mean([2,4,6]))
repo.close()`,
      })
    try {
      const results = await Promise.all([probe(l), probe(r)])
      for (const result of results) {
        assert.equal(result.exit, 0, result.stderr)
        assert.match(result.stdout, /OK 4\.0/)
      }
    } finally {
      delete process.env[secret]
    }
    assert.equal(connected, 0)
    assert.equal(published(s, t.id, pack.file).bytes.toString(), '42')
    const failed = await runProgram(l, { engine: 'node', code: 'process.exit(7)' })
    assert.equal(failed.ok, false)
    assert.equal(failed.exit, 7)
    assert.equal(failed.success, false)
  },
)
test('owner abort kills child tasks before they can finish deferred effects', { skip }, async ctx => {
  const { l } = lab(ctx)
  const abort = new AbortController()
  const marker = name => existsSync(join(l.desk.cwd, name))
  const task = runProgram(
    { ...l, signal: abort.signal },
    {
      engine: 'python',
      code: `import subprocess,sys,time
p=subprocess.Popen([sys.executable,'-c',"import time;from pathlib import Path;Path('ready').write_text('A');time.sleep(1.8);Path('late').write_text('B')"])
p.wait()`,
    },
  )
  for (let i = 0; i < 240 && !marker('ready'); i++) await wait(50)
  assert(marker('ready'))
  abort.abort(new Error('owner stop'))
  await assert.rejects(task, /owner stop/)
  await wait(2100)
  assert(!marker('late'))
})
