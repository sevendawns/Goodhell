// A synthetic on-disk fixture. No credentials, model calls, or production files.
// HTTP/JSON timings and SQL counts are measured separately.
import assert from 'node:assert/strict'
import { savingFixture } from './lab-save-fixture.mjs'

export async function performanceFixture(scale = 1) {
  assert([1, 4].includes(scale))
  const f = await savingFixture()
  const { s, t, normal, a, b, c, d, batch, members } = f
  const clock = Date.now() - 4800000
  const message = '合成记录，讨论一次会议改期，原始安排保留用来核实。'.repeat(6)
  const sentence = '对照两种检索方法，确认版本与证据，再检查尚未解决的问题。'.repeat(31)
  const rooms = [t.room, normal.id]
  for (let i = 0; i < scale * 6; i++) rooms.push(s.createRoom({ members, name: '合成讨论 ' + i }).id)
  s.tx(() => {
    const batchFor = (sql, n, values) => {
      const stmt = s.db.prepare(sql)
      for (let i = 1; i <= n; i++) stmt.run(...values(i))
    }
    batchFor('INSERT INTO notes(room,owner,body,created,kind) VALUES(?,?,?,?,?)', scale * 210, i => [
      normal.id,
      members[i % 4],
      message + i,
      clock + i,
      'memory',
    ])
    let previous = 0
    const insert = s.db.prepare('INSERT INTO messages(room,sender,body,quote,created) VALUES(?,?,?,?,?)')
    const read = s.db.prepare('INSERT INTO receipts(seq,reader) VALUES(?,?)')
    for (let i = 0; i < scale * 720; i++) {
      const room =
        i % 8 === 0 ? rooms[2 + (Math.floor(i / 8) % (rooms.length - 2))] : i % 3 === 0 ? t.room : normal.id
      const seq = insert.run(
        room,
        i % 9 === 0 ? 'me' : members[i % 4],
        i + message + (i % 15 === 4 ? '回读三号记录' : ''),
        room === normal.id && i % 2 && previous ? previous : null,
        clock + i,
      ).lastInsertRowid
      if (room === normal.id) previous = seq
      for (let j = 1; j < 4; j++) read.run(seq, members[(i + j) % 4])
    }
    const docs = scale * 10
    batchFor(
      "INSERT INTO lab_documents(id,lab,actor,title,authors,published,source,doi,url,abstract,tags,key,arxiv,origin,pages,created) VALUES(?,?,?,?,'Author','2025','Offline','','',?,'[]',?,'','pdf',12,?)",
      docs,
      i => [i, t.lab, a, '文献 ' + i, message, 'item-' + i, clock + i],
    )
    batchFor('INSERT INTO lab_sources(topic,doc,actor,created) VALUES(?,?,?,?)', docs, i => [
      t.id,
      i,
      b,
      clock + i,
    ])
    for (let doc = 1; doc <= docs; doc++) {
      batchFor('INSERT INTO lab_sections(doc,page,part,label,body) VALUES(?,?,?,?,?)', 36, i => [
        doc,
        Math.ceil(i / 3),
        i,
        '段落',
        message,
      ])
      for (let j = 0; j < 3; j++)
        batchFor('INSERT INTO lab_read(doc,actor,page,part,created) VALUES(?,?,?,?,?)', 8 + j * 6, i => [
          doc,
          members[j],
          Math.ceil(i / 3),
          i,
          clock + i * 10 + j,
        ])
    }
    batchFor(
      "INSERT INTO lab_trials(id,topic,actor,title,code,input,parameters,env,ok,output,summary,fingerprint,created) VALUES(?,?,?,?,'input','[]','{}','{}',1,?,'试验结果',?,?)",
      scale * 160,
      i => [
        i,
        t.id,
        c,
        '对照实验 ' + i,
        JSON.stringify({ result: sentence.slice(0, 600) }),
        'run' + i,
        clock + i,
      ],
    )
    batchFor(
      "INSERT INTO lab_entries(id,topic,actor,kind,certainty,status,title,body,reason,digest,created) VALUES(?,?,?,'证据','推断','部分支持',?,?,'',?,?)",
      scale * 110,
      i => [i, t.id, members[i % 4], '核对记录 ' + i, sentence + i, 'id' + i, clock + i],
    )
    batchFor(
      "INSERT INTO lab_links(entry,kind,target,relation) VALUES(?,'trial',?,'检验')",
      scale * 110,
      i => [i, i],
    )
    batchFor(
      "INSERT INTO lab_links(entry,kind,target,page,relation) VALUES(?,'doc',?,2,'引用')",
      scale * 110,
      i => [i, 1 + (i % docs)],
    )
    batchFor(
      "INSERT INTO lab_events(topic,actor,kind,body,attention,created) VALUES(?,?,'entry',?,1,?)",
      scale * 500,
      i => [t.id, members[i % 4], message + i, clock + i],
    )
    batchFor(
      "INSERT INTO agent_runs(id,room,actor,provider,model,adapter,event,started,ended,status,steps,requests,detail) VALUES(?,?,?,?,?,?,?,?,?,'ok',3,1,'完成')",
      scale * 700,
      i => {
        const paid = i % 4 === 3
        return [
          i,
          i % 6 === 0 ? normal.id : t.room,
          members[i % 4],
          paid ? 'deepseek' : 'codex',
          paid ? 'deepseek-flash' : 'gpt-6.3-astra',
          paid ? 'opencode' : 'codex',
          i % 6 === 0 ? 'message' : 'research',
          clock + i,
          clock + i + 1,
        ]
      },
    )
    batchFor(
      "INSERT INTO agent_calls(run,tool,args,result,status,started,ended) VALUES(?,'lab_board','{}',?,'ok',?,?)",
      scale * 2100,
      i => [Math.ceil(i / 3), JSON.stringify({ ok: true, summary: message }), clock + i, clock + i + 1],
    )
    batchFor(
      "INSERT INTO usage_log(id,actor,provider,model,mode,started,run,total,input,output) VALUES(?,?,?,?,'native',?,?,1800,1500,300)",
      scale * 1050,
      i => {
        const run = Math.ceil(i / 1.5),
          paid = run % 4 === 3
        return [
          i,
          members[run % 4],
          paid ? 'deepseek' : 'codex',
          paid ? 'deepseek-flash' : 'gpt-6.3-astra',
          clock + i,
          run,
        ]
      },
    )
    batchFor(
      "INSERT INTO lab_turns(id,batch,actor,run,seen,focus,explore,started,ended,outcome) VALUES(?,?,?,?,0,'复核',0,?,?,'完成')",
      scale * 116,
      i => [i, batch, members[i % 4], i, clock + i, clock + i + 1],
    )
    batchFor(
      'INSERT INTO lab_charges(usage,batch,turn,actor,explore,held,actual,created) VALUES(?,?,?,?,0,0,0,?)',
      scale * 116,
      i => [i, batch, i, members[i % 4], clock + i],
    )
  })
  return f
}
export async function runBench(f, paths, repeats = 21) {
  const { s, api } = f
  const results = {}
  for (const [name, path] of Object.entries(paths)) {
    const value = await api(path)
    const bytes = Buffer.byteLength(JSON.stringify(value))
    await api(path)
    let calls = 0,
      prepared = 0
    const methods = ['all', 'one', 'run']
    const old = {}
    const sqlCounts = new Map()
    for (const k of methods) {
      old[k] = s[k]
      s[k] = function (sql, ...args) {
        calls++
        const key = sql.trim().replace(/\s+/g, ' ').slice(0, 94)
        const row = sqlCounts.get(key) || { count: 0, time: 0 }
        const start = performance.now()
        const result = old[k].call(this, sql, ...args)
        row.count++
        row.time += performance.now() - start
        sqlCounts.set(key, row)
        return result
      }
    }
    const prep = s.db.prepare
    s.db.prepare = function (...args) {
      prepared++
      return prep.call(this, ...args)
    }
    try {
      await api(path)
    } finally {
      for (const k of methods) s[k] = old[k]
      s.db.prepare = prep
    }
    const t = []
    for (let i = 0; i < repeats; i++) {
      const start = performance.now()
      await api(path)
      t.push(performance.now() - start)
    }
    t.sort((a, b) => a - b)
    results[name] = {
      p50: +t[Math.floor(t.length * 0.5)].toFixed(2),
      p95: +t[Math.ceil(t.length * 0.95) - 1].toFixed(2),
      calls,
      prepared,
      bytes,
    }
    if (process.argv.includes('--profile'))
      console.log(
        name,
        'SQL',
        Array.from(sqlCounts)
          .sort((a, b) => b[1].time - a[1].time)
          .slice(0, 4)
          .map(([q, { time, count }]) => [count, +time.toFixed(2), q.slice(0, 75)]),
      )
  }
  return results
}
if (import.meta.main) {
  for (const scale of [1, 4]) {
    const f = await performanceFixture(scale)
    try {
      const { normal, t } = f
      const paths = {
        state: 'state',
        history: 'history?room=' + normal.id + '&limit=90',
        agents: 'agents?room=' + t.room,
        lab: 'lab?topic=' + t.id,
        overview: 'lab?topic=' + t.id + '&panel=overview',
        library: 'lab?topic=' + t.id + '&panel=library',
        budget: 'lab?topic=' + t.id + '&panel=budget',
        reports: 'lab?topic=' + t.id + '&panel=reports',
        usage: 'usage?days=7',
        records: 'records?room=' + normal.id,
      }
      const results = await runBench(f, paths, process.argv.includes('--fast') ? 5 : 25)
      console.log('scale', scale, JSON.stringify(results))
    } finally {
      await f.close()
    }
  }
}
