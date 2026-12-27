// Decisions never overwrite the original note. Relevance changes only for
// automatic recall. Explicit lookups keep the source and its revision status.
export const dayMs = 86400000
export const halfLife = 14 * dayMs
export function installRetention(db) {
  // Only derived records depend on evidence. Revoke their use transitively if
  // a source is removed or changes visibility, without touching unrelated notes.
  const invalidate = condition => {
    const affected = `(
      WITH RECURSIVE dependents(id) AS (
        SELECT result FROM memory_evidence WHERE ${condition}
        UNION SELECT e.result FROM memory_evidence e JOIN dependents d ON e.note=d.id
      ) SELECT id FROM dependents
    )`
    // Do not rely on recursive SQLite triggers being enabled. Removing a
    // completion receipt must also reopen the commitment it used to settle.
    return `
      UPDATE memory_choices SET invalidated=1 WHERE invalidated=0 AND result IN ${affected};
      UPDATE notes SET archived=1 WHERE archived=0 AND id IN ${affected};`
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS memory_cycles(
      id INTEGER PRIMARY KEY, actor TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
      room TEXT REFERENCES rooms(id) ON DELETE SET NULL, anchor INTEGER NOT NULL, started INTEGER NOT NULL,
      turn INTEGER UNIQUE REFERENCES ctx_turns(id) ON DELETE SET NULL,
      status TEXT NOT NULL, inspected INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS memory_sleep ON memory_cycles(actor,started DESC);
    CREATE TABLE IF NOT EXISTS memory_visits(
      note INTEGER PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE, reviewed INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS memory_choices(
      id INTEGER PRIMARY KEY, cycle INTEGER NOT NULL REFERENCES memory_cycles(id) ON DELETE CASCADE,
      op TEXT NOT NULL, note INTEGER REFERENCES notes(id) ON DELETE CASCADE,
      result INTEGER REFERENCES notes(id) ON DELETE SET NULL, decided INTEGER NOT NULL,
      invalidated INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS memory_choice ON memory_choices(note,id DESC);
    CREATE INDEX IF NOT EXISTS memory_audit ON memory_choices(cycle);
    CREATE INDEX IF NOT EXISTS memory_result ON memory_choices(result);
    CREATE TABLE IF NOT EXISTS memory_evidence(
      result INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
      note INTEGER REFERENCES notes(id) ON DELETE CASCADE,
      seq INTEGER REFERENCES messages(seq) ON DELETE CASCADE,
      CHECK ((note IS NULL)<>(seq IS NULL))
    );
    CREATE INDEX IF NOT EXISTS memory_based_on ON memory_evidence(note);
    CREATE INDEX IF NOT EXISTS memory_original ON memory_evidence(seq);
    CREATE INDEX IF NOT EXISTS memory_citations ON memory_evidence(result);
    CREATE TABLE IF NOT EXISTS memory_holds(
      note INTEGER PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,created INTEGER NOT NULL
    );
    CREATE TEMP VIEW IF NOT EXISTS memory_quiet AS
      WITH RECURSIVE muted(note) AS (
        SELECT note FROM memory_holds UNION
        SELECT e.result FROM memory_evidence e JOIN muted q ON e.note=q.note
      ) SELECT note FROM muted;
    CREATE TRIGGER IF NOT EXISTS memory_source_delete BEFORE DELETE ON notes BEGIN
      UPDATE memory_choices SET invalidated=1 WHERE result=OLD.id;
      ${invalidate('note=OLD.id')}
    END;
    CREATE TRIGGER IF NOT EXISTS memory_message_delete BEFORE DELETE ON messages BEGIN
      ${invalidate('seq=OLD.seq')}
    END;
    CREATE TRIGGER IF NOT EXISTS memory_message_change AFTER UPDATE OF body ON messages
    WHEN NEW.body IS NOT OLD.body BEGIN
      ${invalidate('seq=OLD.seq')}
    END;
    CREATE TRIGGER IF NOT EXISTS memory_source_change AFTER UPDATE OF body,localOnly,archived ON notes
    WHEN NEW.body IS NOT OLD.body OR NEW.localOnly<>OLD.localOnly OR NEW.archived<>OLD.archived BEGIN
      DELETE FROM memory_visits WHERE note=OLD.id;
      UPDATE memory_choices SET invalidated=1 WHERE note=OLD.id OR result=OLD.id;
      ${invalidate('note=OLD.id')}
    END;
  `)
}
export function strength(op, at, now = Date.now()) {
  if (op === 'revise' || op === 'resolve') return 0
  if (op === 'keep') return 1.6
  if (op === 'question') return 0.45
  if (op === 'fade') return 2 ** (-Math.max(0, now - at) / halfLife)
  return 1
}
export function rankMemory(row, score, now = Date.now()) {
  const k = strength(row.retention, row.decided, now)
  return k * score + (k - 1) * 2.5
}
export const memoryLabel = op =>
  ({
    revise: '旧说法，后来已修正',
    resolve: '已处理的旧事项',
    question: '存疑，有待核对',
    keep: '特意记住',
    fade: '逐渐淡忘',
  })[op]
export const decisionJoin =
  'LEFT JOIN memory_choices d ON d.id=(SELECT id FROM memory_choices WHERE note=n.id ORDER BY id DESC LIMIT 1) AND d.invalidated=0'
export function openIntentions(s, actor, room) {
  return s.all(
    `SELECT n.id,n.kind,n.body,n.localOnly FROM notes n ${decisionJoin} WHERE n.owner=? AND n.archived=0 AND (n.localOnly=0 OR n.room=?)
     AND n.kind IN ('goal','todo','commitment') AND coalesce(d.op,'')!='resolve'
     AND n.id NOT IN (SELECT note FROM memory_quiet)
     AND (n.kind!='goal' OR n.id=(SELECT max(g.id) FROM notes g WHERE g.owner=n.owner AND g.kind='goal' AND g.archived=0 AND g.localOnly=n.localOnly))
     ORDER BY n.id DESC LIMIT 8`,
    actor,
    room,
  )
}
// Do not silently re-inject a superseded or fading note via a second
// automatic path. Current messages and explicit original lookups stay intact.
export function messageWeights(s, actor, room) {
  const weights = new Map()
  for (const x of s.all(
    `SELECT n.source,d.op,d.decided FROM notes n ${decisionJoin}
    WHERE n.owner=? AND n.archived=0 AND n.source IS NOT NULL AND (n.localOnly=0 OR n.room=?)
    AND d.op IS NOT NULL`,
    actor,
    room,
  )) {
    weights.set(x.source, Math.min(weights.get(x.source) ?? 2, strength(x.op, x.decided)))
  }
  for (const seq of pausedSources(s, actor)) weights.set(seq, 0)
  return weights
}
// A pause only affects automatic retrieval. Neither the note nor the
// transcript, explicit lookup, or a previously posted reply is erased.
export function pausedSources(s, actor) {
  const rows = s.all(
    `SELECT n.source seq FROM notes n JOIN memory_quiet q ON q.note=n.id WHERE n.owner=? AND n.source IS NOT NULL
   UNION SELECT e.seq FROM memory_evidence e JOIN memory_quiet q ON q.note=e.result
     JOIN notes n ON n.id=e.result WHERE n.owner=? AND e.seq IS NOT NULL`,
    actor,
    actor,
  )
  return new Set(rows.map(x => x.seq))
}
export function historyFor(s, actor) {
  const cycles = s.all(
    `SELECT c.id,c.started,c.status,c.inspected,t.title study,h.batch
     FROM memory_cycles c LEFT JOIN lab_reflection_attempts h ON h.cycle=c.id AND h.actor=c.actor
     LEFT JOIN lab_runs b ON b.id=h.batch LEFT JOIN lab_topics t ON t.id=b.topic
     WHERE c.actor=? ORDER BY c.id DESC LIMIT 30`,
    actor,
  )
  const refs = new Map()
  const brief = id => {
    if (!id) return null
    if (!refs.has(id))
      refs.set(
        id,
        s.one(
          'SELECT id,kind,body,archived,localOnly,created,target,room,source FROM notes WHERE owner=? AND id=?',
          actor,
          id,
        ),
      )
    return refs.get(id)
  }
  return cycles.map(c => ({
    ...c,
    choices: s
      .all('SELECT op,note,result,decided,invalidated FROM memory_choices WHERE cycle=? ORDER BY id', c.id)
      .map(x => ({
        op: x.op,
        invalidated: !!x.invalidated,
        note: brief(x.note),
        result: brief(x.result),
        sources: x.result
          ? s
              .all('SELECT note,seq FROM memory_evidence WHERE result=?', x.result)
              .map(y => {
                if (y.note) return brief(y.note)
                return s.one(
                  "SELECT m.seq AS source,m.room,m.created,substr(m.body,1,400) body FROM messages m JOIN rooms r ON r.id=m.room WHERE m.seq=? AND r.kind='group'",
                  y.seq,
                )
              })
              .filter(Boolean)
              .concat(
                c.batch
                  ? s.all(
                      `SELECT e.id event,e.created,CASE e.kind WHEN 'start' THEN '参加本轮研究' WHEN 'entry' THEN substr(e.body||' · '||a.body,1,400) ELSE substr(e.body,1,400) END body
                FROM lab_reflection_sources r JOIN lab_events e ON r.event=e.id JOIN notes n ON n.id=r.result
                LEFT JOIN lab_entries a ON e.kind='entry' AND e.topic=a.topic AND e.ref=a.id
                JOIN lab_reflections f ON f.actor=n.owner AND f.batch=? AND e.id BETWEEN f.first AND f.through
                WHERE r.result=? AND n.owner=?`,
                      c.batch,
                      x.result,
                      actor,
                    )
                  : [],
              )
          : [],
        current:
          !x.invalidated &&
          (x.note
            ? s.one('SELECT cycle FROM memory_choices WHERE note=? ORDER BY id DESC LIMIT 1', x.note)
                ?.cycle === c.id
            : true),
        weight: Math.round(100 * strength(x.op, x.decided)),
      })),
  }))
}
