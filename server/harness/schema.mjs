// Additive only. Existing Goodhell identities continue to own their data.
export function install(db) {
  db.exec(`
 CREATE TABLE IF NOT EXISTS agent_origins(
   actor TEXT PRIMARY KEY REFERENCES people(id) ON DELETE CASCADE, prompt TEXT NOT NULL
 );
 INSERT OR IGNORE INTO agent_origins(actor,prompt) SELECT id,coalesce(prompt,'') FROM people WHERE id!='me';
 CREATE TABLE IF NOT EXISTS agent_controls(
   actor TEXT PRIMARY KEY REFERENCES people(id) ON DELETE CASCADE,
   policy TEXT NOT NULL
 );
 CREATE TABLE IF NOT EXISTS agent_spend(
   day TEXT NOT NULL,actor TEXT NOT NULL,requests INTEGER NOT NULL,reserved INTEGER NOT NULL,
   PRIMARY KEY(day,actor)
 );
 -- Positive entry IDs refer to individual usage rows. Entry 0 is a
 -- one-time statement covering usage predating token-based settlement.
 CREATE TABLE IF NOT EXISTS agent_costs(
   actor TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
   day TEXT NOT NULL, entry INTEGER NOT NULL CHECK(entry>=0),
   requests INTEGER NOT NULL CHECK(requests>0),
   gross INTEGER NOT NULL CHECK(gross>0),
   used INTEGER NOT NULL CHECK(used>0),fen INTEGER,created INTEGER NOT NULL,
   PRIMARY KEY(actor,day,entry),
   CHECK((entry=0 AND fen IS NOT NULL AND fen>0) OR (entry>0 AND fen IS NULL AND requests=1))
 );
 CREATE INDEX IF NOT EXISTS agent_cost_receipt ON agent_costs(entry,actor);
 CREATE TABLE IF NOT EXISTS agent_runs(
   id INTEGER PRIMARY KEY,room TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
   actor TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,provider TEXT NOT NULL,model TEXT NOT NULL,
   adapter TEXT NOT NULL,event TEXT NOT NULL,started INTEGER NOT NULL,ended INTEGER,status TEXT NOT NULL,
   steps INTEGER NOT NULL DEFAULT 0,requests INTEGER NOT NULL DEFAULT 0,reserved INTEGER NOT NULL DEFAULT 0,
   tokens INTEGER NOT NULL DEFAULT 0,detail TEXT NOT NULL DEFAULT ''
 );
 CREATE TABLE IF NOT EXISTS usage_log(
   id INTEGER PRIMARY KEY,actor TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
   provider TEXT NOT NULL,model TEXT NOT NULL,mode TEXT NOT NULL,started INTEGER NOT NULL,
   run INTEGER REFERENCES agent_runs(id) ON DELETE SET NULL, reserved INTEGER NOT NULL DEFAULT 0,
   total INTEGER,input INTEGER,output INTEGER,cached INTEGER,written INTEGER,context INTEGER,nano INTEGER,yuan_nano INTEGER,band TEXT
 );
 CREATE INDEX IF NOT EXISTS usage_time ON usage_log(started);
 CREATE INDEX IF NOT EXISTS usage_action ON usage_log(run);
 CREATE TABLE IF NOT EXISTS reasoning_receipts(
   entry INTEGER PRIMARY KEY REFERENCES usage_log(id) ON DELETE CASCADE,
   scene TEXT NOT NULL, model TEXT NOT NULL, requested TEXT NOT NULL,
   source TEXT NOT NULL, confirmed TEXT NOT NULL
 );
 CREATE TABLE IF NOT EXISTS action_faults(
   id INTEGER PRIMARY KEY,actor TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
   room TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,started INTEGER NOT NULL,
   provider TEXT NOT NULL,model TEXT NOT NULL,reason TEXT NOT NULL
 );
 CREATE INDEX IF NOT EXISTS faults_recent ON action_faults(room,id);
 CREATE INDEX IF NOT EXISTS agent_activity ON agent_runs(room,id);
 CREATE INDEX IF NOT EXISTS agent_spending ON agent_runs(actor,started);
 CREATE TABLE IF NOT EXISTS talk_log(
   id INTEGER PRIMARY KEY,room TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
   actor TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,started INTEGER NOT NULL,ended INTEGER,
   run INTEGER REFERENCES agent_runs(id) ON DELETE SET NULL,
   waitMs INTEGER NOT NULL DEFAULT 0,cause TEXT NOT NULL DEFAULT '',merged INTEGER NOT NULL DEFAULT 0,
   attempt INTEGER NOT NULL DEFAULT 0,cap INTEGER NOT NULL DEFAULT 0,
   fresh INTEGER NOT NULL DEFAULT 0,similar INTEGER,score REAL,via TEXT NOT NULL DEFAULT '',
   held INTEGER NOT NULL DEFAULT 0,posted INTEGER NOT NULL DEFAULT 0,outcome TEXT NOT NULL DEFAULT ''
 );
 CREATE INDEX IF NOT EXISTS talk_recent ON talk_log(room,id);
 CREATE TABLE IF NOT EXISTS agent_calls(
   id INTEGER PRIMARY KEY,run INTEGER NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
   tool TEXT NOT NULL, args TEXT NOT NULL, result TEXT NOT NULL, status TEXT NOT NULL,
   started INTEGER NOT NULL,ended INTEGER
 );
 CREATE INDEX IF NOT EXISTS agent_log ON agent_calls(run,id);
 CREATE TABLE IF NOT EXISTS agent_projects(
   id INTEGER PRIMARY KEY,room TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
   actor TEXT NOT NULL,goal TEXT NOT NULL,access TEXT NOT NULL,created INTEGER NOT NULL
 );
 CREATE TABLE IF NOT EXISTS agent_tasks(
   id INTEGER PRIMARY KEY,project INTEGER NOT NULL REFERENCES agent_projects(id) ON DELETE CASCADE,
   creator TEXT NOT NULL,title TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'open',assignee TEXT,
   result TEXT NOT NULL DEFAULT '',reviewer TEXT,review TEXT NOT NULL DEFAULT '',updated INTEGER NOT NULL
 );
 CREATE TABLE IF NOT EXISTS agent_files(
   id INTEGER PRIMARY KEY,actor TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
   privateRoom TEXT REFERENCES rooms(id) ON DELETE CASCADE,
   project INTEGER REFERENCES agent_projects(id) ON DELETE CASCADE,
   name TEXT NOT NULL,body TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1,updated INTEGER NOT NULL
 );
 CREATE UNIQUE INDEX IF NOT EXISTS agent_filename ON agent_files(actor,ifnull(privateRoom,''),ifnull(project,0),name);
 CREATE TABLE IF NOT EXISTS agent_mail(
   id INTEGER PRIMARY KEY,room TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
   sender TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,recipient TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
   body TEXT NOT NULL,created INTEGER NOT NULL,readerAt INTEGER,epoch TEXT NOT NULL
 );
 CREATE INDEX IF NOT EXISTS agent_inbox ON agent_mail(room,recipient,id);
 `)
}
