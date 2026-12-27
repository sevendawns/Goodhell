// Owner-only. Link a publication to the turn which actually sent it. A receipt
// proves only that a tool finished, never that its output supports the claim.
export function withActivity(s, room, chat) {
  if (!chat.length) return chat
  const posted = s.all(
    `SELECT p.seq,t.run,r.adapter,m.created
     FROM ctx_publications p JOIN messages m ON m.seq=p.seq
     JOIN ctx_frames f ON f.id=p.frame JOIN ctx_turns t ON t.id=f.turn
     JOIN agent_runs r ON r.id=t.run
     WHERE m.room=? AND r.room=m.room AND t.room=m.room AND m.sender=r.actor
       AND r.event='research' AND t.actor=m.sender AND t.protected=0
       AND p.seq IN (${chat.map(() => '?').join(',')})`,
    room,
    ...chat.map(m => m.seq),
  )
  if (!posted.length) return chat
  const ids = [...new Set(posted.map(row => row.run))]
  const slots = ids.map(() => '?').join(',')
  const done = s.all(
    `SELECT run,created,tool FROM lab_execution
      WHERE run IN (${slots}) AND (
        (status='ok' AND tool IN ('python','powershell','node'))
        OR (status='completed' AND tool='exec_command' AND summary LIKE '退出码 0 ·%'))
     UNION ALL
     SELECT run,ended,tool FROM agent_calls WHERE run IN (${slots}) AND status='ok'
       AND tool IN ('lab_trial','run_experiment','share_file','share_directory','share_artifact')
       AND CASE WHEN json_valid(result) THEN
         json_extract(result,'$.ok')=1 AND coalesce(json_extract(result,'$.replayed'),0)=0
         AND (tool LIKE 'share_%' OR json_extract(result,'$.success')=1)
       ELSE 0 END`,
    ...ids,
    ...ids,
  )
  const bySeq = new Map(posted.map(row => [row.seq, row]))
  return chat.map(m => {
    const r = bySeq.get(m.seq)
    if (!r) return m
    const counts = { python: 0, node: 0, terminal: 0, quick: 0, shared: 0 }
    for (const item of done) {
      // Exclude the ambiguous same-millisecond boundary and later receipts.
      if (item.run !== r.run || item.created == null || item.created >= r.created) continue
      if (item.tool === 'python' || item.tool === 'node') counts[item.tool]++
      else if (item.tool === 'powershell' || item.tool === 'exec_command') counts.terminal++
      else if (item.tool.startsWith('share_')) counts.shared++
      else counts.quick++
    }
    return { ...m, activity: { ...counts, run: r.run, external: r.adapter === 'mcp' } }
  })
}
