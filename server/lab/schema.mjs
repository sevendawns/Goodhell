// Additive. A research topic owns one isolated group and one ordinary native project.
// Neither task IDs nor actor IDs presented by a client confer access.
export function installLab(db) {
  db.exec(`
  CREATE TABLE IF NOT EXISTS labs(
    id INTEGER PRIMARY KEY,name TEXT NOT NULL,created INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS lab_commands(
    token TEXT PRIMARY KEY,op TEXT NOT NULL,digest TEXT NOT NULL,result TEXT NOT NULL,created INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS lab_people(
    lab INTEGER NOT NULL REFERENCES labs(id),actor TEXT NOT NULL REFERENCES people(id),
    joined INTEGER NOT NULL, PRIMARY KEY(lab,actor)
  );
  CREATE TABLE IF NOT EXISTS lab_topics(
    id INTEGER PRIMARY KEY,lab INTEGER NOT NULL REFERENCES labs(id),parent INTEGER REFERENCES lab_topics(id),
    room TEXT UNIQUE NOT NULL REFERENCES rooms(id),project INTEGER UNIQUE NOT NULL REFERENCES agent_projects(id),
    title TEXT NOT NULL,goal TEXT NOT NULL,creator TEXT NOT NULL,stage TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'draft',reason TEXT NOT NULL DEFAULT '',current INTEGER,
    created INTEGER NOT NULL,updated INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS lab_group ON lab_topics(lab,id);
  CREATE TABLE IF NOT EXISTS lab_spaces(
    topic INTEGER PRIMARY KEY REFERENCES lab_topics(id), root TEXT NOT NULL, seed TEXT NOT NULL,
    nonce TEXT NOT NULL, enabled INTEGER NOT NULL, native_web INTEGER NOT NULL, revision INTEGER NOT NULL,
    session_only INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS lab_desks(
    topic INTEGER NOT NULL REFERENCES lab_spaces(topic), actor TEXT NOT NULL, joined INTEGER NOT NULL,
    dir TEXT NOT NULL, PRIMARY KEY(topic,actor,joined)
  );
  CREATE TABLE IF NOT EXISTS lab_artifacts(
    file INTEGER PRIMARY KEY REFERENCES agent_files(id), topic INTEGER NOT NULL REFERENCES lab_topics(id),
    actor TEXT NOT NULL, path TEXT NOT NULL, manifest TEXT NOT NULL, digest TEXT NOT NULL, size INTEGER NOT NULL,
    created INTEGER NOT NULL, UNIQUE(topic,actor,digest)
  );
  CREATE TABLE IF NOT EXISTS lab_native_runs(
    run INTEGER PRIMARY KEY REFERENCES agent_runs(id) ON DELETE CASCADE,
    topic INTEGER NOT NULL REFERENCES lab_topics(id),actor TEXT NOT NULL,version TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL,environment TEXT NOT NULL, web TEXT NOT NULL,
    files INTEGER NOT NULL DEFAULT 0, digest TEXT NOT NULL DEFAULT '', updated INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS lab_native_sessions(
    topic INTEGER NOT NULL REFERENCES lab_topics(id),actor TEXT NOT NULL,stamp TEXT NOT NULL,
    adapter TEXT NOT NULL, version TEXT NOT NULL,model TEXT NOT NULL, handle TEXT NOT NULL,
    folder TEXT NOT NULL,run INTEGER NOT NULL,updated INTEGER NOT NULL, PRIMARY KEY(topic,actor)
  );
  CREATE TABLE IF NOT EXISTS lab_usd_limits(
    batch INTEGER PRIMARY KEY REFERENCES lab_runs(id) ON DELETE CASCADE,nano INTEGER NOT NULL CHECK(nano>=0)
  );
  CREATE TABLE IF NOT EXISTS lab_native_counters(
    run INTEGER PRIMARY KEY REFERENCES lab_native_runs(run) ON DELETE CASCADE,
    total INTEGER NOT NULL, input INTEGER, output INTEGER, cached INTEGER
  );
  CREATE TABLE IF NOT EXISTS lab_execution(
    id INTEGER PRIMARY KEY,run INTEGER NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
    tool TEXT NOT NULL,status TEXT NOT NULL,summary TEXT NOT NULL,created INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS lab_execution_turn ON lab_execution(run,created);
  CREATE TABLE IF NOT EXISTS lab_events(
    id INTEGER PRIMARY KEY,topic INTEGER NOT NULL REFERENCES lab_topics(id),actor TEXT NOT NULL,
    kind TEXT NOT NULL,ref INTEGER,body TEXT NOT NULL,invite TEXT NOT NULL DEFAULT '',
    attention INTEGER NOT NULL,gain INTEGER NOT NULL DEFAULT 0,digest TEXT,created INTEGER NOT NULL,
    UNIQUE(topic,digest)
  );
  CREATE INDEX IF NOT EXISTS lab_feed ON lab_events(topic,id);
  CREATE INDEX IF NOT EXISTS lab_event_counts ON lab_events(topic,kind);
  CREATE TABLE IF NOT EXISTS lab_openings(
    topic INTEGER NOT NULL REFERENCES lab_topics(id),actor TEXT NOT NULL,body TEXT NOT NULL,
    created INTEGER NOT NULL, PRIMARY KEY(topic,actor)
  );
  CREATE TABLE IF NOT EXISTS lab_notes(
    id INTEGER PRIMARY KEY,topic INTEGER NOT NULL REFERENCES lab_topics(id),actor TEXT NOT NULL,
    kind TEXT NOT NULL,body TEXT NOT NULL,done INTEGER NOT NULL DEFAULT 0,created INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS lab_private ON lab_notes(topic,actor,id);
  CREATE TABLE IF NOT EXISTS lab_entries(
    id INTEGER PRIMARY KEY,topic INTEGER NOT NULL REFERENCES lab_topics(id),actor TEXT NOT NULL,
    kind TEXT NOT NULL,certainty TEXT NOT NULL,status TEXT NOT NULL,
    title TEXT NOT NULL,body TEXT NOT NULL,previous INTEGER REFERENCES lab_entries(id),
    reason TEXT NOT NULL,digest TEXT NOT NULL,created INTEGER NOT NULL,
    UNIQUE(topic,actor,digest)
  );
  CREATE INDEX IF NOT EXISTS lab_revisions ON lab_entries(topic,id);
  CREATE TABLE IF NOT EXISTS lab_links(
    entry INTEGER NOT NULL REFERENCES lab_entries(id),kind TEXT NOT NULL,target INTEGER NOT NULL,
    page INTEGER NOT NULL DEFAULT 0,relation TEXT NOT NULL,
    PRIMARY KEY(entry,kind,target,page,relation)
  );
  CREATE INDEX IF NOT EXISTS lab_backlinks ON lab_links(kind,target);
  CREATE TABLE IF NOT EXISTS lab_assignments(
    task INTEGER PRIMARY KEY REFERENCES agent_tasks(id),topic INTEGER NOT NULL REFERENCES lab_topics(id),
    parent INTEGER REFERENCES agent_tasks(id),entry INTEGER REFERENCES lab_entries(id),
    invite TEXT NOT NULL DEFAULT '',explore INTEGER NOT NULL DEFAULT 0,meeting INTEGER,created INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS lab_task_history(
    id INTEGER PRIMARY KEY,topic INTEGER NOT NULL REFERENCES lab_topics(id),
    task INTEGER NOT NULL REFERENCES agent_tasks(id),actor TEXT NOT NULL,op TEXT NOT NULL,
    status TEXT NOT NULL,assignee TEXT,reviewer TEXT,result TEXT NOT NULL,review TEXT NOT NULL,created INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS lab_task_timeline ON lab_task_history(topic,task,id);
  -- The workspace owns the mutable task. Preserve revisions in the very
  -- same write, even if the client disconnects before its tool receipt.
  CREATE TRIGGER IF NOT EXISTS lab_task_new AFTER INSERT ON agent_tasks
  WHEN EXISTS(SELECT 1 FROM lab_topics WHERE project=new.project)
  BEGIN
    INSERT INTO lab_task_history(topic,task,actor,op,status,assignee,reviewer,result,review,created)
      SELECT id,new.id,new.creator,'创建',new.status,new.assignee,new.reviewer,new.result,new.review,new.updated
      FROM lab_topics WHERE project=new.project;
  END;
  CREATE TRIGGER IF NOT EXISTS lab_task_update AFTER UPDATE ON agent_tasks
  WHEN EXISTS(SELECT 1 FROM lab_topics WHERE project=new.project)
  BEGIN
    INSERT INTO lab_task_history(topic,task,actor,op,status,assignee,reviewer,result,review,created)
    SELECT id,new.id,
      CASE WHEN old.status='review' AND new.status IN ('done','open') THEN 'me'
           WHEN old.status='review' THEN old.reviewer
           WHEN new.status='open' AND NOT EXISTS(SELECT 1 FROM rooms r JOIN json_each(r.members) j
             WHERE r.id=lab_topics.room AND j.value=old.assignee) THEN 'me'
           ELSE coalesce(new.assignee,old.assignee,'me') END,
      CASE WHEN old.status='review' AND new.status IN ('done','open') THEN '调整成员'
           WHEN new.status='open' AND NOT EXISTS(SELECT 1 FROM rooms r JOIN json_each(r.members) j
             WHERE r.id=lab_topics.room AND j.value=old.assignee) THEN '调整成员'
           WHEN old.status='review' AND new.status='working' THEN '退回'
           WHEN new.status='verified' THEN '通过'
           WHEN new.status='review' THEN '请求复核'
           WHEN new.status='open' THEN '重新开放'
           WHEN new.status='done' THEN '提交'
           WHEN old.status='open' THEN '认领'
           ELSE '更新' END,
      new.status,new.assignee,new.reviewer,new.result,new.review,new.updated
    FROM lab_topics WHERE project=new.project;
  END;
  CREATE TABLE IF NOT EXISTS lab_meetings(
    id INTEGER PRIMARY KEY,topic INTEGER NOT NULL REFERENCES lab_topics(id),actor TEXT NOT NULL,
    agenda TEXT NOT NULL,start INTEGER NOT NULL,closed INTEGER,minutes TEXT NOT NULL DEFAULT '',recorder TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS lab_active_meet ON lab_meetings(topic) WHERE closed IS NULL;
  CREATE TABLE IF NOT EXISTS lab_trials(
    id INTEGER PRIMARY KEY,topic INTEGER NOT NULL REFERENCES lab_topics(id),actor TEXT NOT NULL,
    title TEXT NOT NULL,code TEXT NOT NULL,input TEXT NOT NULL,parameters TEXT NOT NULL,env TEXT NOT NULL,
    ok INTEGER NOT NULL,output TEXT NOT NULL,summary TEXT NOT NULL DEFAULT '',
    fingerprint TEXT NOT NULL,replay INTEGER REFERENCES lab_trials(id),matches INTEGER,created INTEGER NOT NULL,
    private INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS lab_trials_by_topic ON lab_trials(topic,id);
  CREATE INDEX IF NOT EXISTS lab_trial_counts ON lab_trials(topic,private,ok);
  CREATE INDEX IF NOT EXISTS lab_trial_run ON lab_trials(topic,fingerprint,private,actor);
  CREATE TABLE IF NOT EXISTS lab_versions(
    topic INTEGER NOT NULL REFERENCES lab_topics(id),file INTEGER NOT NULL REFERENCES agent_files(id),
    version INTEGER NOT NULL,body TEXT NOT NULL,created INTEGER NOT NULL,PRIMARY KEY(file,version)
  );
  CREATE TABLE IF NOT EXISTS lab_documents(
    id INTEGER PRIMARY KEY,lab INTEGER NOT NULL REFERENCES labs(id),actor TEXT NOT NULL,
    title TEXT NOT NULL,authors TEXT NOT NULL,published TEXT NOT NULL,source TEXT NOT NULL,
    doi TEXT NOT NULL,url TEXT NOT NULL,abstract TEXT NOT NULL,tags TEXT NOT NULL,
    key TEXT NOT NULL,arxiv TEXT NOT NULL,origin TEXT NOT NULL,pages INTEGER NOT NULL DEFAULT 0,
    outline TEXT NOT NULL DEFAULT '[]',digest TEXT,parser TEXT NOT NULL DEFAULT '',created INTEGER NOT NULL,
    UNIQUE(lab,key), UNIQUE(lab,digest)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS lab_doi ON lab_documents(lab,doi) WHERE doi<>'';
  CREATE UNIQUE INDEX IF NOT EXISTS lab_preprint ON lab_documents(lab,arxiv) WHERE arxiv<>'';
  CREATE TABLE IF NOT EXISTS lab_sources(
    topic INTEGER NOT NULL REFERENCES lab_topics(id),doc INTEGER NOT NULL REFERENCES lab_documents(id),
    actor TEXT NOT NULL,created INTEGER NOT NULL, PRIMARY KEY(topic,doc)
  );
  CREATE TABLE IF NOT EXISTS lab_searches(
    topic INTEGER NOT NULL REFERENCES lab_topics(id),actor TEXT NOT NULL,cacheKey TEXT NOT NULL,
    payload TEXT NOT NULL,updated INTEGER NOT NULL,PRIMARY KEY(topic,cacheKey)
  );
  CREATE TABLE IF NOT EXISTS lab_originals(
    doc INTEGER PRIMARY KEY REFERENCES lab_documents(id),bytes BLOB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS lab_sections(
    id INTEGER PRIMARY KEY,doc INTEGER NOT NULL REFERENCES lab_documents(id),page INTEGER NOT NULL,
    part INTEGER NOT NULL,label TEXT NOT NULL,body TEXT NOT NULL,vector BLOB, UNIQUE(doc,page,part)
  );
  CREATE TABLE IF NOT EXISTS lab_read(
    doc INTEGER NOT NULL REFERENCES lab_documents(id),actor TEXT NOT NULL,page INTEGER NOT NULL,
    part INTEGER NOT NULL,created INTEGER NOT NULL, PRIMARY KEY(doc,actor,page,part)
  );
  CREATE TABLE IF NOT EXISTS lab_books(
    doc INTEGER NOT NULL REFERENCES lab_documents(id),actor TEXT NOT NULL,
    star INTEGER NOT NULL DEFAULT 0,finished INTEGER,reviewed INTEGER, PRIMARY KEY(doc,actor)
  );
  CREATE INDEX IF NOT EXISTS lab_read_actor ON lab_read(actor,doc,page,part);
  CREATE INDEX IF NOT EXISTS lab_last_read ON lab_read(doc,actor,created DESC,page DESC) WHERE part>0;
  CREATE TABLE IF NOT EXISTS lab_annotations(
    id INTEGER PRIMARY KEY,topic INTEGER NOT NULL REFERENCES lab_topics(id),doc INTEGER NOT NULL REFERENCES lab_documents(id),
    actor TEXT NOT NULL,page INTEGER NOT NULL,kind TEXT NOT NULL,body TEXT NOT NULL,cites INTEGER REFERENCES lab_documents(id),
    created INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS lab_comments ON lab_annotations(doc,topic,id);
  CREATE INDEX IF NOT EXISTS lab_comment_feed ON lab_annotations(topic,id);
  CREATE TABLE IF NOT EXISTS lab_runs(
    id INTEGER PRIMARY KEY,topic INTEGER NOT NULL REFERENCES lab_topics(id),created INTEGER NOT NULL,
    minutes INTEGER NOT NULL,deadline INTEGER NOT NULL,remaining INTEGER NOT NULL,ended INTEGER,
    calls INTEGER NOT NULL,nano INTEGER NOT NULL,parallel INTEGER NOT NULL,explore INTEGER NOT NULL,
    cadence INTEGER NOT NULL,nextMeeting INTEGER NOT NULL,stale INTEGER NOT NULL DEFAULT 0,
    patience INTEGER NOT NULL,web INTEGER NOT NULL,experiments INTEGER NOT NULL,stepLimit INTEGER NOT NULL,
    seconds INTEGER NOT NULL,requests INTEGER NOT NULL,nextAt INTEGER NOT NULL,heartbeat INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS lab_runs_by_topic ON lab_runs(topic,id);
  -- Owner-only snapshots. Old batches without a row keep their original
  -- fixed shares. No changes to the usage ledger or existing grants on open.
  CREATE TABLE IF NOT EXISTS lab_settings(
    id INTEGER PRIMARY KEY,batch INTEGER NOT NULL REFERENCES lab_runs(id),
    created INTEGER NOT NULL,flexible INTEGER NOT NULL,pooled TEXT NOT NULL,
    previous TEXT,current TEXT NOT NULL,summary TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS lab_settings_batch ON lab_settings(batch,id);
  CREATE TABLE IF NOT EXISTS lab_limits(
    batch INTEGER NOT NULL REFERENCES lab_runs(id),actor TEXT NOT NULL,provider TEXT NOT NULL,model TEXT NOT NULL,
    calls INTEGER NOT NULL,nano INTEGER NOT NULL,seen INTEGER NOT NULL DEFAULT 0,
    nextAt INTEGER NOT NULL DEFAULT 0,reason TEXT NOT NULL DEFAULT '',plan TEXT NOT NULL DEFAULT '',
    intent TEXT NOT NULL DEFAULT '',wake INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(batch,actor)
  );
  CREATE TABLE IF NOT EXISTS lab_turns(
    id INTEGER PRIMARY KEY,batch INTEGER NOT NULL REFERENCES lab_runs(id),actor TEXT NOT NULL,
    run INTEGER UNIQUE REFERENCES agent_runs(id),seen INTEGER NOT NULL,focus TEXT NOT NULL,
    explore INTEGER NOT NULL,started INTEGER NOT NULL,ended INTEGER,outcome TEXT NOT NULL DEFAULT ''
  );
  CREATE UNIQUE INDEX IF NOT EXISTS lab_active_actor ON lab_turns(actor) WHERE ended IS NULL;
  CREATE INDEX IF NOT EXISTS lab_turn_order ON lab_turns(batch,id);
  CREATE TABLE IF NOT EXISTS lab_recovery(
    batch INTEGER NOT NULL,actor TEXT NOT NULL,kind TEXT NOT NULL,attempts INTEGER NOT NULL,
    origin INTEGER REFERENCES lab_turns(id),due INTEGER NOT NULL,detail TEXT NOT NULL,
    PRIMARY KEY(batch,actor),FOREIGN KEY(batch,actor) REFERENCES lab_limits(batch,actor) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS lab_reflections(
    batch INTEGER NOT NULL,actor TEXT NOT NULL,joined INTEGER NOT NULL,created INTEGER NOT NULL,
    through INTEGER NOT NULL,first INTEGER NOT NULL,finished INTEGER,cycle INTEGER REFERENCES memory_cycles(id) ON DELETE SET NULL,
    PRIMARY KEY(batch,actor),FOREIGN KEY(batch,actor) REFERENCES lab_limits(batch,actor) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS lab_reflect_actor ON lab_reflections(actor,finished,created);
  CREATE TABLE IF NOT EXISTS lab_reflection_attempts(
    cycle INTEGER PRIMARY KEY REFERENCES memory_cycles(id) ON DELETE CASCADE,batch INTEGER NOT NULL,actor TEXT NOT NULL,
    FOREIGN KEY(batch,actor) REFERENCES lab_reflections(batch,actor) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS lab_reflect_attempt ON lab_reflection_attempts(batch,actor);
  CREATE TABLE IF NOT EXISTS lab_reflection_sources(
    result INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    event INTEGER NOT NULL REFERENCES lab_events(id) ON DELETE CASCADE,
    PRIMARY KEY(result,event)
  );
  CREATE TABLE IF NOT EXISTS lab_charges(
    usage INTEGER PRIMARY KEY REFERENCES usage_log(id),batch INTEGER NOT NULL REFERENCES lab_runs(id),
    turn INTEGER NOT NULL REFERENCES lab_turns(id),actor TEXT NOT NULL,explore INTEGER NOT NULL,
    held INTEGER NOT NULL,actual INTEGER,created INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS lab_totals ON lab_charges(batch,actor);
  CREATE TABLE IF NOT EXISTS lab_reports(
    id INTEGER PRIMARY KEY,topic INTEGER NOT NULL REFERENCES lab_topics(id),batch INTEGER,
    title TEXT NOT NULL,body TEXT NOT NULL,created INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS lab_briefs(
    batch INTEGER PRIMARY KEY REFERENCES lab_runs(id), report INTEGER NOT NULL UNIQUE REFERENCES lab_reports(id),
    actor TEXT NOT NULL, author TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('off','queued','writing','ready','failed')),
    attempt INTEGER NOT NULL, created INTEGER NOT NULL, ended INTEGER, run INTEGER REFERENCES agent_runs(id) ON DELETE SET NULL,
    reason TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS lab_brief_queue ON lab_briefs(state,created);
  CREATE TABLE IF NOT EXISTS lab_subscription(
    batch INTEGER NOT NULL REFERENCES lab_runs(id),actor TEXT NOT NULL,floor INTEGER NOT NULL DEFAULT 0,
    updated INTEGER,windows TEXT NOT NULL DEFAULT '[]',PRIMARY KEY(batch,actor)
  );
  CREATE TABLE IF NOT EXISTS lab_model_caps(
    batch INTEGER NOT NULL REFERENCES lab_runs(id),provider TEXT NOT NULL,model TEXT NOT NULL,
    calls INTEGER NOT NULL,nano INTEGER NOT NULL,PRIMARY KEY(batch,provider,model)
  );
  CREATE TABLE IF NOT EXISTS lab_watch(
    batch INTEGER PRIMARY KEY REFERENCES lab_runs(id),query TEXT NOT NULL,minutes INTEGER NOT NULL,
    days INTEGER NOT NULL,checks INTEGER NOT NULL,used INTEGER NOT NULL DEFAULT 0,next INTEGER NOT NULL,
    cancelled INTEGER NOT NULL DEFAULT 0,focus TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS lab_checks(
    id INTEGER PRIMARY KEY,batch INTEGER NOT NULL REFERENCES lab_watch(batch),started INTEGER NOT NULL,ended INTEGER,
    found INTEGER NOT NULL DEFAULT 0,reason TEXT NOT NULL DEFAULT '',matched INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS lab_leads(
    id INTEGER PRIMARY KEY,topic INTEGER NOT NULL REFERENCES lab_topics(id),batch INTEGER NOT NULL REFERENCES lab_watch(batch),
    doi TEXT NOT NULL,title TEXT NOT NULL,url TEXT NOT NULL,published TEXT NOT NULL,authors TEXT NOT NULL,source TEXT NOT NULL,
    abstract TEXT NOT NULL,created INTEGER NOT NULL,relevant INTEGER NOT NULL DEFAULT 0,UNIQUE(topic,doi)
  );
  CREATE INDEX IF NOT EXISTS lab_candidate ON lab_leads(topic,id);
  `)
  if (
    !db
      .prepare('PRAGMA table_info(lab_spaces)')
      .all()
      .some(x => x.name === 'session_only')
  )
    db.exec('ALTER TABLE lab_spaces ADD COLUMN session_only INTEGER NOT NULL DEFAULT 0')
  // A few embedded SQLite builds omit FTS5. Search still has a literal path.
  try {
    db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS lab_text USING fts5(body,content='lab_sections',content_rowid='id',tokenize='trigram');
    CREATE TRIGGER IF NOT EXISTS lab_text_insert AFTER INSERT ON lab_sections BEGIN
      INSERT INTO lab_text(rowid,body) VALUES(new.id,new.body);
    END;
    CREATE TRIGGER IF NOT EXISTS lab_text_delete AFTER DELETE ON lab_sections BEGIN
      INSERT INTO lab_text(lab_text,rowid,body) VALUES('delete',old.id,old.body);
    END;`)
  } catch (e) {
    if (!/no such (module|tokenizer)/i.test(e.message)) throw e
  }
}
