// One-off, explicit v0.1 cleanup. Only unchanged records from the original fixture qualify.
import { DatabaseSync, backup } from 'node:sqlite'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { seed } from '../server/seed.mjs'
import { existsSync } from 'node:fs'
import assert from 'node:assert/strict'

function baseline() {
  const people = new Map(),
    rooms = new Map(),
    ties = []
  seed({
    savePerson(p) {
      if (p.id !== 'me') people.set(p.id, p)
    },
    run(_, a, b, text) {
      ties.push([a, b, text])
    },
    createRoom(r) {
      const item = { ...r, messages: [], notes: [] }
      rooms.set(r.id, item)
      return item
    },
    addMessage(r, sender, body, pic) {
      r.messages.push([sender, body, pic])
    },
    read() {},
    note(id, p, text) {
      rooms.get(id).notes.push([p, text])
    },
  })
  return { people, rooms, ties }
}
export function retire(db, apply = false) {
  const ref = baseline(),
    same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  const all = (sql, ...p) => db.prepare(sql).all(...p)
  const keep = new Set(),
    rooms = [],
    people = [],
    modified = []
  const current = all('SELECT * FROM rooms')
  const allTies = all('SELECT * FROM ties')
  for (const r of current) {
    const old = ref.rooms.get(r.id)
    const ids = JSON.parse(r.members)
    const clean =
      old &&
      r.kind === old.kind &&
      old.name === r.name &&
      old.notice === r.notice &&
      same(old.members, ids) &&
      !all(
        'SELECT 1 FROM messages a JOIN messages b ON a.seq=b.quote WHERE a.room=? AND b.room!=a.room',
        r.id,
      ).length &&
      same(
        all('SELECT * FROM messages WHERE room=? ORDER BY seq', r.id).map(m =>
          m.star || m.provider || m.quote ? null : [m.sender, m.body, m.pic],
        ),
        old.messages,
      ) &&
      same(
        all('SELECT * FROM notes WHERE room=? ORDER BY id', r.id).map(n =>
          n.source ? null : [n.owner, n.body],
        ),
        old.notes,
      )
    if (clean) {
      rooms.push(r.id)
      continue
    }
    if (old) modified.push(r.id)
    for (const id of ids) keep.add(id)
    for (const m of all('SELECT DISTINCT sender FROM messages WHERE room=?', r.id)) keep.add(m.sender)
    for (const n of all('SELECT owner,target FROM notes WHERE room=?', r.id)) {
      keep.add(n.owner)
      keep.add(n.target)
    }
  }
  for (const [id, old] of ref.people) {
    const p = db.prepare('SELECT * FROM people WHERE id=?').get(id)
    if (!p || keep.has(id) || Object.keys(old).some(k => p[k] !== old[k])) continue
    if (
      allTies.some(
        t => (t.owner === id || t.other === id) && !ref.ties.some(x => same(x, [t.owner, t.other, t.body])),
      )
    )
      continue
    people.push(id)
  }
  if (apply) {
    for (const id of rooms) db.prepare('DELETE FROM rooms WHERE id=?').run(id)
    for (const id of people) db.prepare('DELETE FROM people WHERE id=?').run(id)
    assert.deepEqual(all('PRAGMA foreign_key_check'), [])
    assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok')
  }
  return { rooms, people, modified }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const dir = fileURLToPath(new URL('../data/', import.meta.url))
  const path = join(dir, 'weizuo.sqlite')
  const apply = process.argv.includes('--apply')
  assert(existsSync(path))
  const db = new DatabaseSync(path, { readOnly: !apply })
  try {
    db.exec('PRAGMA foreign_keys=ON;PRAGMA busy_timeout=3500')
    if (apply) {
      const saved = join(dir, 'before-v03-' + Date.now() + '.sqlite')
      await backup(db, saved)
      const copy = new DatabaseSync(saved, { readOnly: true })
      try {
        assert.equal(copy.prepare('pragma quick_check').get().quick_check, 'ok')
      } finally {
        copy.close()
      }
      console.log('Checked backup:', saved)
      db.exec('BEGIN IMMEDIATE')
    }
    const report = retire(db, apply)
    if (apply) db.exec('COMMIT')
    console.log(apply ? 'Applied' : 'Preview', JSON.stringify(report))
  } finally {
    db.close()
  }
}
