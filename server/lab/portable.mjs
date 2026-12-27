import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
const read = p => readFileSync(new URL('./portable/' + p, import.meta.url), 'utf8').replaceAll('\r\n', '\n')
const reader = read('reader.js')
const styles = read('base.css')
// The only executable script is the static, hash-pinned offline viewer.
// Research content (including runnable source code) stays inert JSON text.
const allowed = createHash('sha256').update(reader).digest('base64')
const safeJson = value =>
  JSON.stringify(value).replace(
    /[<>&\u2028\u2029]/gu,
    c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
  )
export function portable(data) {
  const {
    members,
    entries,
    trials,
    tasks,
    taskHistory,
    documents,
    annotations,
    meetings,
    artifacts,
    events,
    messages,
    created,
  } = data
  const { title, state, goal, reason } = data.topic
  // Exclude account window snapshots, private plans, app room IDs, original
  // documents, native prompts, unrelated actors and provider configuration.
  const ledger = (data.budget?.members || []).map(
    ({ actor, model, calls, unit, totals, nano, provider }) => ({
      actor,
      usd: provider === 'anthropic',
      model,
      calls,
      unit,
      totals,
      nano,
    }),
  )
  const safe = {
    title,
    state,
    goal,
    reason,
    members,
    entries,
    trials,
    tasks,
    taskHistory,
    documents,
    annotations,
    meetings,
    artifacts,
    events,
    messages,
    created,
    spending: data.spending,
    ledger,
    websites: data.websites,
    brief: data.brief,
  }
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${allowed}'; object-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Goodhell · 研究记录</title>
<style>${styles}</style>
</head>
<body>
<div class="shell">
<header>
  <div class="brand">
    <svg width="32" height="32" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M6 23V9l10-6 10 6v14l-10 6z M6 9l10 6 10-6M16 15v14"/><circle cx="16" cy="15" r="4" fill="currentColor"/></svg>
    <span>Goodhell <b>研究室</b></span>
  </div>
  <div class="subtle" id="date"></div>
</header>
<div class="heading">
 <div class="eyebrow" id="label"></div>
 <h1 id="title"></h1>
 <div id="byline" class="muted"></div>
</div>
<nav id="nav" aria-label="研究记录导航"></nav>
<main id="content" tabindex="-1"></main>
<footer>这是本地保存的研究快照。阅读不会启动模型、执行实验代码或下载原件。原文链接需主动打开。</footer>
</div>
<noscript>请使用支持 JavaScript 的本地浏览器打开交互报告。也可以从研究室导出 Markdown。</noscript>
<script type="application/json" id="dataset">${safeJson(safe)}</script>
<script>${reader}</script>
</body>
</html>`
}
