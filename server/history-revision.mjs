// The desktop gets a cheap change token with each room. Never cache message
// bodies, quote authorization, read counts or search results here. These
// triggers live only on this connection and don't write to the database.
import { randomUUID } from 'node:crypto'

export function historyRevisions(db) {
  const session = randomUUID()
  const changed = new Map()
  let tick = 0,
    all = 0
  db.function('gh_history_change', room => {
    // A rollback can at worst cause an extra read. Dropping a room also
    // invalidates cross-room quotes and recycles its counter.
    if (!room) {
      changed.clear()
      all = ++tick
    } else changed.set(room, ++tick)
    return 0
  })
  db.exec(`
    CREATE TEMP TRIGGER gh_history_new AFTER INSERT ON messages BEGIN
      SELECT gh_history_change(new.room); END;
    CREATE TEMP TRIGGER gh_history_edit AFTER UPDATE ON messages BEGIN
      SELECT gh_history_change(NULL); END;
    CREATE TEMP TRIGGER gh_history_delete AFTER DELETE ON messages BEGIN
      SELECT gh_history_change(NULL); END;
    CREATE TEMP TRIGGER gh_history_seen AFTER UPDATE OF seen ON rooms WHEN new.seen IS NOT old.seen BEGIN
      SELECT gh_history_change(new.id); END;
    CREATE TEMP TRIGGER gh_history_group AFTER UPDATE OF name,kind,members,joined ON rooms
      WHEN old.name IS NOT new.name OR old.members IS NOT new.members OR old.kind IS NOT new.kind OR old.joined IS NOT new.joined BEGIN
      SELECT gh_history_change(NULL); END;
    CREATE TEMP TRIGGER gh_history_closed AFTER DELETE ON rooms BEGIN
      SELECT gh_history_change(NULL); END;
  `)
  for (const [table, key] of [
    ['receipts', 'seq'],
    ['message_links', 'first'],
    ['work_items', 'room'],
  ]) {
    for (const op of ['INSERT', 'UPDATE', 'DELETE']) {
      const side = op === 'DELETE' ? 'old' : 'new'
      const room =
        op === 'UPDATE'
          ? 'NULL'
          : key === 'room'
            ? side + '.room'
            : '(SELECT room FROM messages WHERE seq=' + side + '.' + key + ')'
      db.exec(
        'CREATE TEMP TRIGGER gh_history_' +
          table +
          '_' +
          op +
          ' AFTER ' +
          op +
          ' ON ' +
          table +
          ' BEGIN SELECT gh_history_change(' +
          room +
          '); END;',
      )
    }
  }
  // Independent SQLite maintenance connections cannot run our TEMP triggers.
  const external = db.prepare('PRAGMA data_version')
  return rooms => {
    const prefix = session + '/' + external.get().data_version + '/'
    for (const r of rooms) r.historyVersion = prefix + (changed.get(r.id) ?? all)
    return rooms
  }
}
