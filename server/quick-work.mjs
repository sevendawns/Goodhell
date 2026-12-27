// A workbench job and the board used by native tools have different identity
// spaces. Store the mapping in the same transaction as the new job. Never
// infer board access from a matching numeric ID, a name or a prompt.
import { check } from './store.mjs'
export function installQuickWork(db) {
  db.exec(`
 CREATE TABLE IF NOT EXISTS work_boards(
   job INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
   project INTEGER NOT NULL UNIQUE REFERENCES agent_projects(id) ON DELETE CASCADE
 );
 CREATE TABLE IF NOT EXISTS work_versions(
   file INTEGER NOT NULL REFERENCES agent_files(id) ON DELETE CASCADE,
   version INTEGER NOT NULL,body TEXT NOT NULL,created INTEGER NOT NULL,PRIMARY KEY(file,version)
 );
 CREATE TRIGGER IF NOT EXISTS work_first_version AFTER INSERT ON agent_files
 WHEN EXISTS(SELECT 1 FROM work_boards WHERE project=new.project)
 BEGIN
   INSERT INTO work_versions VALUES(new.id,new.version,new.body,new.updated);
 END;
 CREATE TRIGGER IF NOT EXISTS work_next_version AFTER UPDATE OF version ON agent_files
 WHEN new.version>old.version AND EXISTS(SELECT 1 FROM work_boards WHERE project=new.project)
 BEGIN
   INSERT INTO work_versions VALUES(new.id,new.version,new.body,new.updated);
 END;
 CREATE TABLE IF NOT EXISTS work_replays(
   entry INTEGER PRIMARY KEY REFERENCES work_items(id) ON DELETE CASCADE,
   original INTEGER NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
   matches INTEGER NOT NULL
 );
 `)
}
export function attachBoard(s, r, job) {
  const run = () => {
    const prior = s.one('SELECT project FROM work_boards WHERE job=?', job.id)
    if (prior) return prior.project
    check(job.room === r.id && r.kind === 'group' && !r.labTopic, '只能在原群为协作创建共享项目。')
    // Existing paused jobs can only grant access to members who were
    // already here at launch and have not since left and rejoined.
    const access = Object.fromEntries(r.members.filter(p => r.joined[p] < job.seq).map(p => [p, r.joined[p]]))
    const board = s.run(
      "INSERT INTO agent_projects(room,actor,goal,access,created) VALUES(?,'me',?,?,?)",
      r.id,
      job.goal,
      JSON.stringify(access),
      Date.now(),
    ).lastInsertRowid
    s.run('INSERT INTO work_boards VALUES(?,?)', job.id, board)
    return board
  }
  return s.db.isTransaction ? run() : s.tx(run)
}
export function canContribute(s, project, actor) {
  const job = s.one(
    'SELECT j.plan FROM work_boards b JOIN projects j ON j.id=b.job WHERE b.project=?',
    project,
  )
  if (!job || !actor) return true
  if (JSON.parse(job.plan).some(x => x.person === actor)) return true
  return !!s.one(
    "SELECT 1 FROM agent_tasks WHERE project=? AND ((assignee=? AND status='working') OR (reviewer=? AND status='review')) LIMIT 1",
    project,
    actor,
    actor,
  )
}
export function workExperiment(s, r, actor, entry, job) {
  const row = s.one(
    "SELECT id,project,actor,seq,input,body,created FROM work_items WHERE shared=1 AND kind='experiment' AND room=? AND id=?",
    r.id,
    entry,
  )
  check(
    row &&
      r.kind === 'group' &&
      !r.labTopic &&
      (!job || row.project === job.id) &&
      (actor === 'me' || (r.members.includes(actor) && row.seq > r.joined[actor])),
    '在本次可见的共享记录中找不到该实验。',
  )
  return row
}
export function experimentScript(s, r, actor, entry, job) {
  const original = workExperiment(s, r, actor, entry, job)
  check(original.input && original.input.length <= 6000, '原始程序为空或太长。')
  return original
}
