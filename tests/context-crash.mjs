// End the isolated child abruptly, without running any Goodhell shutdown handler.
// OPEN + pending transaction state is persisted by SQLite in its own temp dir.
import { Store } from '../server/store.mjs'
import { TaskBook } from '../server/context/book.mjs'
import { savePolicy } from '../server/harness/policy.mjs'
import { resolve, dirname, basename } from 'node:path'
import { tmpdir } from 'node:os'
const dir = resolve(process.argv[2])
if (dirname(dir) !== resolve(tmpdir()) || !/^goodhell-crash-[a-zA-Z0-9]+$/.test(basename(dir))) throw Error()
const s = new Store(dir)
const a = s.savePerson({
  id: 'a',
  name: '独立试验',
  avatar: '0',
  provider: 'deepseek',
  model: 'deepseek-flash',
  talk: 65,
  bio: '',
  topics: '',
  prompt: '起始身份',
})
savePolicy(s, a.id, { mode: 'native', cents: 5, dailyCents: 50 })
const r = s.createRoom({ name: '中断验证', members: [a.id] })
s.addMessage(r, 'me', '合成观测数据')
const w = new TaskBook(s, {
  room: r.id,
  actor: a.id,
  joined: r.joined[a.id],
  anchor: 1,
  event: 'message',
  mode: 'native',
})
w.openTask()
if (process.argv[3] === 'prebind') {
  w.newRequest(true)
  process.exit(19)
}
w.manage({ goal: '意外退出实验', progress: '已复核 12 行', next: '核对第 13 行' })
w.newRequest(true)
w.confirmRequest()
const op = w.begin('send_message', { text: '前 12 行已核对。' })
const sent = s.addMessage(r, a.id, '前 12 行已核对。')
w.end(op, { ok: true, sent: true, text: sent.body, seq: sent.seq })
w.begin('send_private_message', { member: 'me', text: '未确认送达的内容' })
w.newRequest(true)
process.exit(17)
