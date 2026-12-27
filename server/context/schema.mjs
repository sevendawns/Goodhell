// All persistent context belongs to one store. Public extracts are indexed by
// room; every other readable record has the full (room, actor, join) scope.
// Old tables are untouched. Migration and all invalidations run inside SQLite.
export function installContext(db) {
  db.exec(`
 -- Looking up the previous request must stay cheap even after thousands of
 -- consecutive messages from members. This index holds only owner message IDs.
 CREATE INDEX IF NOT EXISTS ctx_owner_boundary ON messages(room,seq) WHERE sender='me';
 CREATE TABLE IF NOT EXISTS ctx_roll(room TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,through INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS ctx_episodes(
   id INTEGER PRIMARY KEY AUTOINCREMENT,room TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
   lo INTEGER NOT NULL,hi INTEGER NOT NULL,firstAt INTEGER NOT NULL,lastAt INTEGER NOT NULL,
   members TEXT NOT NULL,projects TEXT NOT NULL,items TEXT NOT NULL,topic TEXT NOT NULL,
   version INTEGER NOT NULL,live INTEGER NOT NULL DEFAULT 1,reason TEXT NOT NULL,engine TEXT NOT NULL,
   beforeCount INTEGER NOT NULL,afterCount INTEGER NOT NULL,elapsed INTEGER NOT NULL,created INTEGER NOT NULL,
   usage INTEGER REFERENCES usage_log(id) ON DELETE SET NULL,UNIQUE(room,lo,hi,version)
 );
 CREATE INDEX IF NOT EXISTS ctx_visible ON ctx_episodes(room,live,hi);
 CREATE UNIQUE INDEX IF NOT EXISTS ctx_one_revision ON ctx_episodes(room,lo) WHERE live=1;
 -- A handoff points at a public post. Never duplicate a chat transcript
 -- or restore another room's agent session in a direct conversation.
 CREATE TABLE IF NOT EXISTS ctx_direct(
   seq INTEGER PRIMARY KEY REFERENCES messages(seq) ON DELETE CASCADE,
   dm TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
   actor TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
   origin TEXT REFERENCES rooms(id) ON DELETE SET NULL,
   joined INTEGER, anchor INTEGER REFERENCES messages(seq) ON DELETE SET NULL,
   kind TEXT NOT NULL
 );
 CREATE INDEX IF NOT EXISTS ctx_reply_sources ON messages(room,quote,seq) WHERE quote IS NOT NULL;
 CREATE INDEX IF NOT EXISTS ctx_direct_latest ON ctx_direct(dm,seq);
 CREATE INDEX IF NOT EXISTS ctx_direct_source ON ctx_direct(origin,actor,seq);
 CREATE TRIGGER IF NOT EXISTS ctx_direct_cut AFTER UPDATE OF members,joined ON rooms
 WHEN OLD.kind='group' AND (NEW.members<>OLD.members OR NEW.joined<>OLD.joined) BEGIN
   UPDATE ctx_direct SET origin=NULL,anchor=NULL,joined=NULL,kind='expired' WHERE origin=OLD.id AND NOT EXISTS (
     SELECT 1 FROM json_each(NEW.joined) m WHERE m.key=ctx_direct.actor AND m.value=ctx_direct.joined
   );
 END;
 -- Depend on the actual source membership as well as the source message.
 -- A task in B that used a memory of A must not survive losing access to A.
 CREATE TABLE IF NOT EXISTS ctx_experience(
   id INTEGER PRIMARY KEY AUTOINCREMENT,actor TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
   room TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,joined INTEGER NOT NULL,
   UNIQUE(actor,room,joined)
 );
 CREATE TRIGGER IF NOT EXISTS ctx_end_experience AFTER UPDATE OF members,joined ON rooms BEGIN
   DELETE FROM ctx_experience WHERE room=OLD.id AND NOT EXISTS(
     SELECT 1 FROM json_each(NEW.joined) j JOIN json_each(NEW.members) m ON j.key=m.value
     WHERE j.key=ctx_experience.actor AND j.value=ctx_experience.joined
   );
 END;
 CREATE TRIGGER IF NOT EXISTS ctx_remove_letter_vector AFTER DELETE ON agent_mail BEGIN
   DELETE FROM semantic_vectors WHERE kind='letter' AND ref=OLD.id;
 END;
 CREATE TRIGGER IF NOT EXISTS ctx_edit_letter_vector AFTER UPDATE OF body,sender,recipient,room,epoch ON agent_mail BEGIN
   DELETE FROM semantic_vectors WHERE kind='letter' AND ref=OLD.id;
 END;
 CREATE TABLE IF NOT EXISTS ctx_tasks(
   id INTEGER PRIMARY KEY AUTOINCREMENT,room TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
   actor TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,joined INTEGER NOT NULL,
   project INTEGER REFERENCES projects(id) ON DELETE CASCADE,phase TEXT NOT NULL DEFAULT '',
   goal TEXT NOT NULL,state TEXT NOT NULL,body TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1,
   reason TEXT NOT NULL DEFAULT '',hold TEXT NOT NULL DEFAULT '',due INTEGER,waiting TEXT,afterSeq INTEGER,
   created INTEGER NOT NULL,updated INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,
   tools TEXT NOT NULL DEFAULT '[]',external INTEGER NOT NULL DEFAULT 0
 );
 CREATE INDEX IF NOT EXISTS ctx_work ON ctx_tasks(room,actor,joined,state,updated);
 CREATE TABLE IF NOT EXISTS ctx_turns(
   id INTEGER PRIMARY KEY AUTOINCREMENT,room TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
   actor TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,joined INTEGER NOT NULL,
   run INTEGER REFERENCES agent_runs(id) ON DELETE SET NULL,task INTEGER REFERENCES ctx_tasks(id) ON DELETE SET NULL,
   provider TEXT NOT NULL,model TEXT NOT NULL,mode TEXT NOT NULL,event TEXT NOT NULL,
   anchor INTEGER NOT NULL,started INTEGER NOT NULL,ended INTEGER,reason TEXT NOT NULL DEFAULT '',
   protected INTEGER NOT NULL DEFAULT 0,requests INTEGER NOT NULL DEFAULT 0,
   resumed INTEGER NOT NULL DEFAULT 0,external INTEGER NOT NULL DEFAULT 0
 );
 CREATE INDEX IF NOT EXISTS ctx_latest ON ctx_turns(room,actor,id);
 CREATE TABLE IF NOT EXISTS ctx_points(
   id INTEGER PRIMARY KEY AUTOINCREMENT,task INTEGER NOT NULL REFERENCES ctx_tasks(id) ON DELETE CASCADE,
   turn INTEGER REFERENCES ctx_turns(id) ON DELETE SET NULL,version INTEGER NOT NULL,state TEXT NOT NULL,
   reason TEXT NOT NULL,body TEXT NOT NULL,through INTEGER NOT NULL,created INTEGER NOT NULL
 );
 CREATE INDEX IF NOT EXISTS ctx_versions ON ctx_points(task,id);
 CREATE TABLE IF NOT EXISTS ctx_ops(
   id INTEGER PRIMARY KEY AUTOINCREMENT,turn INTEGER NOT NULL REFERENCES ctx_turns(id) ON DELETE CASCADE,
   task INTEGER REFERENCES ctx_tasks(id) ON DELETE CASCADE,tool TEXT NOT NULL,digest TEXT NOT NULL,
   callId INTEGER REFERENCES agent_calls(id) ON DELETE SET NULL,
   state TEXT NOT NULL,result TEXT NOT NULL DEFAULT '',created INTEGER NOT NULL,ended INTEGER
 );
 CREATE INDEX IF NOT EXISTS ctx_dedup ON ctx_ops(task,digest,state);
 CREATE INDEX IF NOT EXISTS ctx_operation ON ctx_ops(turn,id);
 CREATE TABLE IF NOT EXISTS ctx_inputs(
   turn INTEGER NOT NULL REFERENCES ctx_turns(id) ON DELETE CASCADE,kind TEXT NOT NULL,ref INTEGER NOT NULL,
   PRIMARY KEY(turn,kind,ref)
 );
 CREATE INDEX IF NOT EXISTS ctx_inputs_by_ref ON ctx_inputs(kind,ref);
 -- An action can open or schedule several tasks. Keep all their source
 -- links, including those not selected for the next model turn.
 CREATE TABLE IF NOT EXISTS ctx_writes(
   turn INTEGER NOT NULL REFERENCES ctx_turns(id) ON DELETE CASCADE,
   task INTEGER NOT NULL REFERENCES ctx_tasks(id) ON DELETE CASCADE,
   PRIMARY KEY(turn,task)
 );
 CREATE INDEX IF NOT EXISTS ctx_writes_by_task ON ctx_writes(task,turn);
 CREATE TABLE IF NOT EXISTS ctx_frames(
   id INTEGER PRIMARY KEY AUTOINCREMENT,turn INTEGER NOT NULL REFERENCES ctx_turns(id) ON DELETE CASCADE,
   created INTEGER NOT NULL,layers TEXT NOT NULL,loaded TEXT NOT NULL,estimate INTEGER NOT NULL,
   capacity INTEGER NOT NULL,source TEXT NOT NULL,reserve INTEGER NOT NULL,method TEXT NOT NULL,
   actual INTEGER,actualSource TEXT,measured INTEGER,reported INTEGER,tokenized INTEGER,usage INTEGER REFERENCES usage_log(id) ON DELETE SET NULL
 );
 CREATE INDEX IF NOT EXISTS ctx_frame_by_turn ON ctx_frames(turn,id);
 CREATE TABLE IF NOT EXISTS ctx_publications(
   seq INTEGER PRIMARY KEY REFERENCES messages(seq) ON DELETE CASCADE,
   frame INTEGER NOT NULL REFERENCES ctx_frames(id) ON DELETE CASCADE
 );
 CREATE TABLE IF NOT EXISTS ctx_compress(
   id INTEGER PRIMARY KEY AUTOINCREMENT,turn INTEGER NOT NULL REFERENCES ctx_turns(id) ON DELETE CASCADE,
   engine TEXT NOT NULL,reason TEXT NOT NULL,beforeCount INTEGER,afterCount INTEGER,
   started INTEGER NOT NULL,ended INTEGER,status TEXT NOT NULL,usage INTEGER REFERENCES usage_log(id) ON DELETE SET NULL
 );
 CREATE TABLE IF NOT EXISTS ctx_usage(
   entry INTEGER PRIMARY KEY REFERENCES usage_log(id) ON DELETE CASCADE,
   purpose TEXT NOT NULL,turn INTEGER REFERENCES ctx_turns(id) ON DELETE SET NULL
 );
 CREATE TABLE IF NOT EXISTS ctx_sessions(
   task INTEGER PRIMARY KEY REFERENCES ctx_tasks(id) ON DELETE CASCADE,
   stamp TEXT NOT NULL,session TEXT NOT NULL,snapshot BLOB NOT NULL,updated INTEGER NOT NULL
 );
 CREATE INDEX IF NOT EXISTS ctx_letters_pair ON agent_mail(room,epoch,id);
 CREATE TABLE IF NOT EXISTS ctx_peer(
   id INTEGER PRIMARY KEY REFERENCES agent_mail(id) ON DELETE CASCADE,
   room TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
   anchor INTEGER REFERENCES messages(seq) ON DELETE SET NULL
 );
 CREATE INDEX IF NOT EXISTS ctx_peer_room ON ctx_peer(room,id);
 CREATE TRIGGER IF NOT EXISTS ctx_peer_cut AFTER UPDATE OF members,joined ON rooms
 WHEN OLD.kind='group' AND (NEW.members<>OLD.members OR NEW.joined<>OLD.joined) BEGIN
   DELETE FROM ctx_peer WHERE room=OLD.id AND id IN (
     SELECT m.id FROM agent_mail m WHERE m.room=OLD.id AND (NOT EXISTS (
       SELECT 1 FROM json_each(NEW.joined) n JOIN json_each(OLD.joined) o ON n.key=o.key AND n.value=o.value WHERE n.key=m.recipient)
       OR NOT EXISTS (SELECT 1 FROM json_each(NEW.joined) n JOIN json_each(OLD.joined) o ON n.key=o.key AND n.value=o.value WHERE n.key=m.sender)));
 END;
 CREATE TRIGGER IF NOT EXISTS ctx_peer_edit AFTER UPDATE OF body,epoch,sender,recipient,room,pic,picAlt ON agent_mail BEGIN
   UPDATE ctx_peer SET anchor=NULL WHERE id=OLD.id;
 END;
 CREATE TRIGGER IF NOT EXISTS ctx_drop_letter_vector AFTER DELETE ON ctx_peer BEGIN
   DELETE FROM semantic_vectors WHERE kind='letter' AND ref=OLD.id;
 END;
 CREATE TRIGGER IF NOT EXISTS ctx_detach_letter_vector AFTER UPDATE OF anchor ON ctx_peer BEGIN
   DELETE FROM semantic_vectors WHERE kind='letter' AND ref=OLD.id;
 END;
 CREATE TABLE IF NOT EXISTS ctx_letters(
   run INTEGER PRIMARY KEY REFERENCES agent_runs(id) ON DELETE CASCADE,
   mail INTEGER NOT NULL REFERENCES agent_mail(id) ON DELETE CASCADE,
   recent TEXT NOT NULL,past TEXT NOT NULL,estimate INTEGER NOT NULL,capacity INTEGER NOT NULL,created INTEGER NOT NULL
 );
 CREATE INDEX IF NOT EXISTS ctx_letters_by_mail ON ctx_letters(mail);
 CREATE TRIGGER IF NOT EXISTS ctx_remove_mail AFTER DELETE ON agent_mail BEGIN
   DELETE FROM ctx_letters WHERE EXISTS (SELECT 1 FROM json_each(past) WHERE value=OLD.id)
    OR EXISTS (SELECT 1 FROM json_each(recent) WHERE value=OLD.id);
 END;
 CREATE TRIGGER IF NOT EXISTS ctx_edit_mail AFTER UPDATE OF body,epoch,sender,recipient,pic,picAlt ON agent_mail BEGIN
   DELETE FROM ctx_letters WHERE EXISTS (SELECT 1 FROM json_each(past) WHERE value=OLD.id)
    OR EXISTS (SELECT 1 FROM json_each(recent) WHERE value=OLD.id);
 END;
 CREATE TABLE IF NOT EXISTS ctx_actions(
   id INTEGER PRIMARY KEY AUTOINCREMENT,room TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
   actor TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,task INTEGER,action TEXT NOT NULL,created INTEGER NOT NULL
 );
 CREATE TRIGGER IF NOT EXISTS ctx_drop_index AFTER DELETE ON ctx_episodes  BEGIN
  DELETE FROM semantic_vectors WHERE kind='episode' AND ref=OLD.id;
  UPDATE ctx_roll SET through=min(through,OLD.lo-1) WHERE room=OLD.room AND OLD.live=1;
 END;
 CREATE TRIGGER IF NOT EXISTS ctx_replace_index AFTER UPDATE OF live ON ctx_episodes WHEN NEW.live=0 BEGIN
  DELETE FROM semantic_vectors WHERE kind='episode' AND ref=OLD.id;
 END;
 CREATE TRIGGER IF NOT EXISTS ctx_drop_members AFTER UPDATE OF members,joined ON rooms BEGIN
   DELETE FROM ctx_letters WHERE mail IN (
     SELECT id FROM agent_mail m WHERE m.room=OLD.id AND (NOT EXISTS (
       SELECT 1 FROM json_each(NEW.joined) n JOIN json_each(OLD.joined) o ON n.key=o.key AND n.value=o.value WHERE n.key=m.recipient)
       OR NOT EXISTS (SELECT 1 FROM json_each(NEW.joined) n JOIN json_each(OLD.joined) o ON n.key=o.key AND n.value=o.value WHERE n.key=m.sender)));
   DELETE FROM ctx_actions WHERE room=OLD.id AND NOT EXISTS (SELECT 1 FROM json_each(NEW.joined) m JOIN json_each(OLD.joined) o ON m.key=o.key AND m.value=o.value WHERE m.key=ctx_actions.actor);
   DELETE FROM ctx_turns WHERE room=OLD.id AND NOT EXISTS (
      SELECT 1 FROM json_each(NEW.joined) m WHERE m.key=ctx_turns.actor AND m.value=ctx_turns.joined);
   DELETE FROM ctx_tasks WHERE room=OLD.id AND NOT EXISTS (
      SELECT 1 FROM json_each(NEW.joined) m WHERE m.key=ctx_tasks.actor AND m.value=ctx_tasks.joined);
   DELETE FROM ctx_sessions WHERE task IN (SELECT id FROM ctx_tasks WHERE room=OLD.id) AND NEW.members<>OLD.members;
 END;
 CREATE TRIGGER IF NOT EXISTS ctx_expire_sessions AFTER UPDATE OF provider,model,prompt ON people
 WHEN NEW.provider IS NOT OLD.provider OR NEW.model IS NOT OLD.model OR NEW.prompt IS NOT OLD.prompt BEGIN
   DELETE FROM ctx_sessions WHERE task IN (SELECT id FROM ctx_tasks WHERE actor=OLD.id);
 END;
 `)
  // Remove derived extracts immediately. If a source used by a task disappears,
  // quarantine its derived data as well. A stub preserves the reason for the owner.
  for (const [table, kind, column, updates] of [
    ['messages', 'message', 'seq', 'body,sharePic,picAlt,event,sender,pic,quote'],
    ['notes', 'note', 'id', 'body,localOnly'],
    ['ctx_direct', 'origin', 'seq', 'origin,joined,anchor'],
    ['ctx_peer', 'mail', 'id', 'anchor,room'],
    ['ctx_experience', 'experience', 'id', 'actor,room,joined'],
    ['agent_files', 'file', 'id', 'actor,project,privateRoom'],
    ['work_items', 'evidence', 'id', 'body,shared'],
  ]) {
    for (const op of ['DELETE', 'UPDATE OF ' + updates]) {
      const msg = kind === 'message'
      const triggers = op === 'DELETE' ? 'delete' : 'edit'
      const when =
        op === 'DELETE' || msg || kind === 'note'
          ? ''
          : 'WHEN ' +
            updates
              .split(',')
              .map(field => 'OLD.' + field + ' IS NOT NEW.' + field)
              .join(' OR ')
      const from = `SELECT turn FROM ctx_inputs WHERE kind='${kind}' AND ref=OLD.${column}`
      const tasks = `SELECT task FROM ctx_writes WHERE turn IN (${from}) UNION SELECT task FROM ctx_turns WHERE id IN (${from}) AND task IS NOT NULL`
      // Overwriting a file or editing a note invalidates its old material, but
      // doesn't erase an unrelated active plan. Only explicit source references
      // are tracked here. Injected memory is resolved live by ID in the UI.
      db.exec(`CREATE TRIGGER IF NOT EXISTS ctx_${triggers}_${kind} AFTER ${op} ON ${table} ${when} BEGIN
        ${msg ? 'DELETE FROM ctx_episodes WHERE room=OLD.room AND lo<=OLD.seq AND hi>=OLD.seq;' : ''}
        DELETE FROM ctx_sessions WHERE task IN (${tasks});
        DELETE FROM ctx_points WHERE task IN (${tasks});
        UPDATE ctx_ops SET result='',state='invalid' WHERE task IN (${tasks}) OR turn IN (${from});
        UPDATE ctx_tasks SET state='archived',hold='removed',goal='来源已失效',body='{}',reason='关联原文被移除或修改，已清除派生内容',waiting=NULL,due=NULL,version=version+1 WHERE id IN (${tasks});
        UPDATE ctx_turns SET protected=1 WHERE id IN (${from});
        DELETE FROM ctx_inputs WHERE kind='${kind}' AND ref=OLD.${column};
        END;`)
    }
  }
}
