import type { Post } from '../lib'

export type LabInfo = { id: number; name: string; members: string[] }
export type Topic = {
  id: number
  title: string
  room: string
  lab: number
  parent?: number
  current?: number
  state: string
  stage: string
  updated: number
  active?: number
}
export type FeedItem = {
  id: number
  kind: string
  body: string
  actor: string
  ref?: number
  invite?: string
  created: number
}
export type Link = { kind: string; target: number; relation: string; page?: number }
export type Source = {
  id: number
  kind: string
  title: string
  pages?: number[]
  runs?: number[]
  verified: boolean
  direct: boolean
  locations?: { id: number; page: number }[]
}
export type Finding = {
  id: number
  actor: string
  kind: string
  title: string
  body: string
  status: string
  certainty: string
  links: Link[]
  roots: Source[]
  previous?: number
  reason: string
  created: number
}
export type Assignment = {
  id: number
  title: string
  creator: string
  status: string
  assignee?: string
  result: string
  reviewer?: string
  review: string
  invite?: string
  meeting?: number
  entry?: number
  parent?: number
  explore?: number
  updated: number
}
export type Meeting = {
  id: number
  agenda: string
  start: number
  closed?: number
  minutes: string
  actor: string
  recorder?: string
}
export type Reading = {
  actor: string
  name: string
  status: string
  seen: number
  total: number
  pagesRead: number
  abstract: boolean
  star?: boolean
}
export type Paper = {
  id: number
  title: string
  authors: string
  url: string
  source: string
  origin: string
  published: string
  doi: string
  pages: number
  actor: string
  tags: string
  hasAbstract: boolean
  readers?: Reading[]
  mine?: Reading
  arxiv: string
}
export type Annotation = {
  id: number
  actor: string
  doc: number
  page: number
  kind: string
  body: string
  cites?: number
  created: number
}
export type Book = Paper & {
  readers: Reading[]
  mine: Reading
  annotations: Annotation[]
  inTopic: boolean
  outline: { title: string; page: number }[]
  coverage: { page: number; label: string; parts: number; size: number }[]
}
export type Trial = {
  id: number
  title: string
  actor: string
  ok: number
  replay?: number
  matches?: number | null
  summary: string
  preview: string
  created: number
}
export type TrialDetail = Trial & {
  code: string
  input: string
  parameters: string
  env: string
  output: string
  fingerprint: string
}
export type FileItem = { id: number; actor: string; name: string; version: number; updated: number }
export type Turn = {
  id: number
  batch: number
  run?: number
  actor: string
  started: number
  ended?: number
  focus: string
  outcome: string
  requests: number
  steps: number
  tool?: string
  model?: string
  explore: number
}
export type Spend = {
  used: number
  counted: number
  apiRequests: number
  freeCounted: number
  held: number
  charges: number
  confirmed: number
  tokens: number
  missing: number
  free: number
  freeNano: number
  usdCharges: number
  usdFree: number
  pending: number
}
export type Costs = {
  writer: string
  writerSet: boolean
  reportReserved: boolean
  usdNano: number
  id: number
  revision: string
  flexible: boolean
  minutes: number
  deadline: number
  ended?: number
  remaining: number
  calls: number
  nano: number
  parallel: number
  globalParallel?: number
  explore: number
  cadence: number
  stale: number
  patience: number
  stepLimit: number
  seconds: number
  web: number
  experiments: number
  watch?: {
    query: string
    focus: string
    used: number
    checks: number
    cancelled: number
    next: number
    days: number
    minutes: number
    history: { id: number; started: number; ended?: number; found: number; matched: number; reason: string }[]
  }
  modelCaps: { provider: string; model: string; calls: number; used: number; nano: number; charged: number }[]
  totals: Spend
  main: { calls: number; nano: number; usdNano?: number }
  exploration: { calls: number; nano: number; usdNano?: number }
  members: {
    actor: string
    pooled: boolean
    retry?: { kind: string; attempts: number; due: number; detail: string }
    queueReason?: string
    needsWake?: boolean
    seen: number
    held: boolean
    pausedEverywhere: boolean
    removed: boolean
    boundary: string
    resting: boolean
    model: string
    provider: string
    calls: number
    nano: number
    reason: string
    unit: string
    totals: Spend
    quota?: {
      floor: number
      updated?: number
      windows: { minutes: number | null; remaining: number; reset?: number }[]
    }
  }[]
}
export type Report = { id: number; title: string; created: number; batch?: number }
export type Brief = {
  batch: number
  report: number
  actor: string
  author?: string
  provider?: string
  model?: string
  state: 'ready' | 'writing' | 'queued' | 'failed' | 'off'
  attempt: number
  created: number
  ended?: number
  reason?: string
}
export type BriefBody = {
  summary: string
  question: string
  findings: string
  unverified: string
  next: string
  sources: number[]
}
export type Snapshot = {
  picks?: Partial<Record<'documents' | 'trials' | 'entries', { id: number; title: string }[]>>
  clients: { actor: string; run: number; expires: number; connected: boolean; workspace: boolean }[]
  space: {
    enabled: boolean
    sessionOnly: boolean
    savedAccess?: { actor: string; web: number; experiments: number }[]
    installed: boolean
    web: boolean
    revision: number
    root: string
    source: string
    kit?: { python: string; node: string; codex: string; wheels: string[] }
    desks: { actor: string; dir: string; joined: number }[]
    shared: {
      file: number
      actor: string
      path: string
      size: number
      count: number
      digest: string
      created: number
      name: string
    }[]
    sessions: {
      actor: string
      updated: number
      state: string
      version: string
      environment: string
      web: string
      files: number
      model: string
      status: string
      actions: number
    }[]
  }
  adjustments?: { id: number; created: number; summary: string }[]
  reflections?: {
    actor: string
    cycle?: number
    finished?: number
    status?: string
    changes: number
    attempts: number
  }[]
  websites: { id: number; title: string }[]
  reads: { actor: string; doc: number; page: number; created: number; title: string }[]
  counts: {
    entries: number
    documents: number
    trials: number
    experiments: number
    meetings: number
    reports: number
    events: number
    leads: number
  }
  topic: Topic & { goal: string; creator: string; reason: string; project: number }
  members: string[]
  preferredWriter?: string
  budget?: Costs
  events: FeedItem[]
  turns: Turn[]
  openings: { actor: string; created: number }[]
  entries: Finding[]
  tasks: Assignment[]
  meetings: Meeting[]
  documents: Paper[]
  comments: Annotation[]
  trials: Trial[]
  files: FileItem[]
  reports: Report[]
  briefs: Brief[]
  chat: (Post & { activity?: Activity })[]
}
export type Activity = {
  run: number
  external: boolean
  python: number
  node: number
  terminal: number
  quick: number
  shared: number
}
export type Index = { labs: LabInfo[]; topics: Topic[]; current?: Snapshot }
export type Tab =
  '进展' | '文献库' | '观点与证据' | '任务与组会' | '实验与成果' | '研究环境' | '报告' | '预算'
export type Form = 'lab' | 'topic' | 'subtopic' | 'members' | 'invite' | 'start' | 'revise' | 'goal' | ''
export type Action = <T = unknown>(verb: string, body: unknown, after?: (x: T) => void) => Promise<void>
export type Jump = { tab: Tab; id?: number; kind?: string; page?: number; version: number }
export type WorkProps = {
  view: Snapshot
  act: Action
  busy: boolean
  jump: Jump
  go: (tab: Tab, id?: number, kind?: string, page?: number) => void
  open: (form: Form) => void
}
export const states: Record<string, string> = {
  draft: '未启动',
  running: '研究中',
  waiting: '等反馈',
  paused: '已暂停',
  interrupted: '中断待核对',
  exhausted: '本轮已结束',
  finished: '已结题',
  archived: '已归档',
}
export const taskStates: Record<string, string> = {
  open: '待认领',
  working: '进行中',
  done: '已提交',
  review: '待复核',
  verified: '复核通过',
}
export const kinds: Record<string, string> = {
  web: '网页快照',
  leads: '查新',
  goal: '研究方向',
  start: '启动研究',
  settings: '调整设置',
  resume: '继续研究',
  blocked: '行动暂停',
  continuation: '自动接续',
  member_pause: '单人暂停',
  member_retry: '重新安排',
  task: '任务',
  invitation: '合作邀请',
  review: '复核',
  meeting: '组会',
  minutes: '纪要',
  file: '成果',
  pdf: '取得原件',
  document: '文献',
  annotation: '批注',
  trial: '实验',
  interpretation: '实验说明',
  entry: '观点',
  branch: '子课题',
  chat: '讨论',
  message: '讨论',
  doc: '文献',
  roster: '课题成员',
  reveal: '公开开题',
  ...states,
}
export const money = (x: number, provider?: string) =>
  (provider === 'anthropic' ? '$' : '¥') + (x / 1e9).toFixed(x > 0 && x < 1e8 ? 4 : 2)
export function countLabel(members: { provider: string }[]) {
  const sub = members.some(x => ['codex', 'agy'].includes(x.provider))
  const local = members.some(x => ['local', 'local9'].includes(x.provider))
  return local ? (sub ? '订阅与本地次数' : '本地请求次数') : sub ? '订阅回合' : ''
}
export const stamp = (n: number) =>
  new Date(n).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
export const active = (t: Topic) => t.state === 'running' || t.state === 'waiting'
export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name.replace(/[<>:"/\\|?*\u0000-\u001F]/g, '-')
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 12000)
}
