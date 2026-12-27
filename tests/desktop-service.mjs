// Only used by DesktopChecks. Do not accept "port 3721" or a real profile.
import assert from 'node:assert/strict'
import { start, desktopLease } from '../server/main.mjs'
const port = Number(process.env.GH_TEST_DESKTOP_PORT)
assert(Number.isInteger(port) && port > 1024 && port < 65536 && port !== 3721)
const app = await start({
  dir: 'test-artifacts/desktop-' + port + '-' + process.pid,
  port,
  taskbarFlash: null,
  semantic: false,
  idleTimer: false,
  researchTimer: false,
})
desktopLease(app, process.stdin)
const { store: s, models } = app
models.endpoint = models.reply = models.quota = models.deepBalance = () => assert.fail('No model calls')
const peer = s.savePerson({
  name: '本机测试成员',
  avatar: '0',
  provider: 'local9',
  model: 'mock',
  talk: 0,
  prompt: '',
  topics: '',
  bio: '',
})
const room = s.createRoom({ name: '桌面验证', members: [peer.id], mode: 'pause' })
s.addMessage(room, peer.id, '收到第一条合成消息')
s.read(room.id)
process.stdin.on('data', () => {
  s.addMessage(room, peer.id, '窗口收起时的新消息')
  app.chat.emit(room.id)
})
