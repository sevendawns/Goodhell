import { check } from './store.mjs'
import { muted, noMemory } from './social.mjs'
import { z } from 'zod'

const id = z.number().int().positive().safe()
export const linkFields = {
  source: id,
  related: z.array(id).min(1).max(8),
  kind: z.enum(['更正', '复核', '补充', '关联', '撤回关联']),
}
export function installLinks(db) {
  db.function('gh_message_numbers', { deterministic: true }, body => JSON.stringify(numbers(body)))
  db.exec(`
 CREATE TABLE IF NOT EXISTS message_links(
    first INTEGER NOT NULL REFERENCES messages(seq) ON DELETE CASCADE,
    later INTEGER NOT NULL REFERENCES messages(seq) ON DELETE CASCADE,
    actor TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,created INTEGER NOT NULL,
    PRIMARY KEY(first,later,actor),CHECK (first<later)
 );
 CREATE INDEX IF NOT EXISTS message_later ON message_links(later,first);
 -- Number references are hints, never stored as editorial decisions.
 -- Only numbers, no copied text. Update on writes so context previews
 -- and record inspection are entirely read-only, even in temp.
 CREATE TEMP TABLE IF NOT EXISTS ref_index(room TEXT,seq INTEGER,target INTEGER,part INTEGER,errata INTEGER,
   PRIMARY KEY(room,seq,target,part));
 CREATE INDEX IF NOT EXISTS temp.ref_target ON ref_index(room,target,seq);
 INSERT OR IGNORE INTO ref_index
   SELECT m.room,m.seq,j.value->>0,j.value->>1,j.value->>2
   FROM messages m JOIN json_each(gh_message_numbers(m.body)) j
   WHERE m.event='' AND (instr(m.body,'#') OR instr(m.body,'＃')) AND (j.value->>0)<m.seq;
 CREATE TEMP TRIGGER IF NOT EXISTS ref_added AFTER INSERT ON messages
   WHEN new.event='' AND (instr(new.body,'#') OR instr(new.body,'＃')) BEGIN
   INSERT OR IGNORE INTO ref_index SELECT new.room,new.seq,value->>0,value->>1,value->>2
   FROM json_each(gh_message_numbers(new.body)) WHERE (value->>0)<new.seq;
 END;
 CREATE TEMP TRIGGER IF NOT EXISTS ref_removed AFTER DELETE ON messages BEGIN
   DELETE FROM ref_index WHERE room=old.room AND (seq=old.seq OR target=old.seq);
 END;
 CREATE TEMP TRIGGER IF NOT EXISTS ref_changed AFTER UPDATE OF body ON messages BEGIN
   DELETE FROM ref_index WHERE room=old.room AND seq=old.seq;
   INSERT OR IGNORE INTO ref_index SELECT new.room,new.seq,value->>0,value->>1,value->>2
   FROM json_each(gh_message_numbers(new.body)) WHERE new.event='' AND (value->>0)<new.seq;
 END;
 `)
}
function numbers(body) {
  const found = []
  if (!body || noMemory(body)) return found
  for (const [part, line] of body.split(/[。；！？\n]/u).entries()) {
    const errata = +(
      line.length <= 260 && /勘误|更正|纠错|纠正|改错|修正|订正|误算|漏算|漏记|算错|漏了|有误/u.test(line)
    )
    for (const match of line.matchAll(/(?<![\da-zA-Z_?&=])[#＃]([1-9]\d{0,12})(?![a-zA-Z\d_])/gu)) {
      const before = line.slice(Math.max(0, match.index - 16), match.index)
      if (
        /(?:实验|文件|任务|观点|项目|快照|课题|报告|计划|图表|文献|批注|记录|版本|卡片|章节)\s*$/u.test(
          before,
        ) ||
        /[a-zA-Z]\/$/u.test(before)
      )
        continue
      const target = Number(match[1])
      found.push([target, part, errata])
      if (found.length >= 36) return found
    }
  }
  return found
}

// Explicit annotations and textual cross references stay within the exact
// history interval of the reader. No inference about which claim is true.
export function linksFor(
  s,
  room,
  ids,
  { joined = 0, through = Number.MAX_SAFE_INTEGER, limit = 8, details = false } = {},
) {
  const results = new Map()
  if (!ids.length) return results
  // Resolve from the bounded page outwards. Without this join order SQLite
  // can rescan all references and every message in a busy room for each ID.
  const rows = s.all(
    `WITH wanted AS MATERIALIZED (
    SELECT m.seq FROM json_each($ids) j CROSS JOIN messages m ON m.seq=j.value
     WHERE m.room=$room AND m.seq>$lo AND m.seq<=$hi AND m.event=''
  ), edges(original,n,kind,actor,via,priority) AS (
    SELECT l.first,l.later,l.kind,l.actor,0,0 FROM wanted w CROSS JOIN message_links l ON l.first=w.seq
    UNION ALL SELECT l.later,l.first,l.kind,l.actor,0,0 FROM wanted w CROSS JOIN message_links l ON l.later=w.seq
    UNION ALL SELECT r.target,r.seq,CASE WHEN r.errata THEN '勘误线索' ELSE '后续提及' END,NULL,r.seq,CASE WHEN r.errata THEN 2 ELSE 4 END
      FROM wanted w CROSS JOIN ref_index r ON r.room=$room AND r.target=w.seq
    UNION ALL SELECT r.seq,r.target,'提及',NULL,r.seq,3 FROM wanted w CROSS JOIN ref_index r ON r.room=$room AND r.seq=w.seq
    UNION ALL SELECT r.target,z.target,CASE WHEN r.errata THEN '勘误线索' ELSE '一同提及' END,NULL,r.seq,CASE WHEN r.errata THEN 1 ELSE 5 END
      FROM wanted w CROSS JOIN ref_index r ON r.room=$room AND r.target=w.seq
      CROSS JOIN ref_index z ON z.room=r.room AND z.seq=r.seq AND z.part=r.part AND z.target<>r.target
      WHERE r.seq>$lo AND r.seq<=$hi
  )
  SELECT e.*,m.sender ${details ? ",substr(m.body,1,180) excerpt,m.created,m.pic<>'' image" : ''}
    FROM edges e CROSS JOIN messages m ON m.seq=e.n AND m.room=$room AND m.event=''
    WHERE e.n>$lo AND e.n<=$hi ORDER BY e.priority,e.n DESC,e.via DESC`,
    { $ids: JSON.stringify(ids), $room: room, $lo: joined, $hi: through },
  )
  for (const x of rows) {
    let list = results.get(x.original)
    if (!list) results.set(x.original, (list = []))
    if (
      list.length >= limit ||
      list.some(y => y.seq === x.n && (!details || x.priority > 0 || x.actor === y.actor))
    )
      continue
    list.push({
      seq: x.n,
      kind: x.kind,
      ...(x.actor ? { by: x.actor } : { via: x.via }),
      ...(details ? { sender: x.sender, excerpt: x.excerpt, created: x.created, image: !!x.image } : {}),
    })
  }
  return results
}

export function hint(links) {
  if (!links?.length) return ''
  const lines = new Map()
  for (const x of links.slice(0, 5)) {
    const list = lines.get(x.kind) || []
    list.push('#' + x.seq)
    lines.set(x.kind, list)
  }
  return [...lines].map(([kind, n]) => kind + ' ' + n.join('/')).join('，')
}

// Follow an explicit, forward correction only. A mention, a quote or a pair
// of numbers in somebody else's recap does not supersede an observation.
// Caller rechecks the reader, the membership window and both source bodies.
export function correctionAfter(s, room, seq, through) {
  if (!seq || seq >= through) return
  return s.one(
    `SELECT z.seq id,z.body,z.created,z.sender,p.name author
       FROM message_links l JOIN messages a ON a.seq=l.first
       JOIN messages z ON z.seq=l.later AND z.room=a.room
       JOIN people p ON z.sender=p.id
      WHERE l.first=? AND l.kind='更正' AND a.room=? AND a.event='' AND z.event='' AND l.later<=?
      ORDER BY l.later DESC LIMIT 1`,
    seq,
    room,
    through,
  )
}

export function setLinks(s, room, actor, input, { seen, removeBy } = {}) {
  const a = z.strictObject(linkFields).parse(input)
  const r = s.room(room)
  check(r && (actor === 'me' || (r.members.includes(actor) && !muted(r, actor))), '未授权在这里标注。')
  const joined = actor === 'me' ? 0 : r.joined[actor]
  const editor = actor === 'me' && removeBy && a.kind === '撤回关联' ? removeBy : actor
  const run = () => {
    const ids = [a.source, ...new Set(a.related)]
    const rows = ids.map(n => {
      const m = s.message(room, n)
      check(
        m && !m.event && n > joined && (actor === 'me' || seen?.has(n)),
        '只能关联当前会话中已经看到的普通消息。',
      )
      return m
    })
    for (const m of rows.slice(1)) {
      check(m.seq !== a.source, '不能关联自己。')
      const first = Math.min(a.source, m.seq),
        later = Math.max(a.source, m.seq)
      check(
        actor === 'me' || (m.seq === later ? m : rows[0]).sender === actor,
        '只能用自己发出的后续消息做标注。',
      )
      if (a.kind === '撤回关联') {
        check(
          s.run('DELETE FROM message_links WHERE first=? AND later=? AND actor=?', first, later, editor)
            .changes,
          '没有找到相应的手动标注。',
        )
      } else
        s.run(
          `INSERT INTO message_links VALUES(?,?,?,?,?) ON CONFLICT(first,later,actor)
         DO UPDATE SET kind=excluded.kind,created=excluded.created`,
          first,
          later,
          actor,
          a.kind,
          Date.now(),
        )
    }
    return { kind: a.kind, source: a.source, related: ids.slice(1), notice: '已更新标注，双方原文保留。' }
  }
  return s.db.isTransaction ? run() : s.tx(run)
}
