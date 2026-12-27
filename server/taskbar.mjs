import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const launcher = fileURLToPath(new URL('../Goodhell.exe', import.meta.url))
const key = 'desktop:taskbar'

export function nativeTaskbar() {
  if (process.platform !== 'win32' || !existsSync(launcher)) return null
  return async () => {
    // A fixed action only. The helper never receives text, room identifiers
    // or an arbitrary target window from chat or from an HTTP client.
    try {
      await run(launcher, ['--taskbar-alert'], { windowsHide: true, timeout: 6000 })
      return true
    } catch (error) {
      if (error.code === 2) return false // already focused, or no desktop window
      throw error
    }
  }
}

// Watch committed message sequence numbers, not browser refreshes, AI tool
// events or unread totals. A restart establishes a new baseline without
// flashing for old messages. There is no timer or worker while idle.
export function taskbarAlerts(store, flash, now = Date.now) {
  const available = typeof flash === 'function'
  const enabled = () => available && store.pref(key, '1') !== '0'
  const newest = () => store.one('SELECT coalesce(max(seq),0) n FROM messages').n
  let cursor = available ? newest() : 0
  let scheduled = false,
    busy = false,
    next = 0,
    closed = false,
    warned = false
  const failure = () => {
    if (!warned) console.warn('Goodhell 任务栏提醒暂时不可用，聊天不受影响。')
    warned = true
  }
  async function check() {
    scheduled = false
    if (closed || store.closed) return
    try {
      const through = newest()
      if (through <= cursor) return
      const after = cursor
      cursor = through
      if (busy || !enabled() || now() < next) return
      const row = store.one(
        `SELECT 1 FROM messages m JOIN rooms r ON r.id=m.room
         WHERE m.seq>? AND m.seq<=? AND m.seq>r.seen AND m.sender!='me'
         AND m.event='' AND (m.body!='' OR m.pic!='') LIMIT 1`,
        after,
        through,
      )
      if (!row) return
      busy = true
      next = now() + 3200
      try {
        if ((await flash()) === false) next = 0
      } finally {
        busy = false
      }
    } catch {
      failure()
    }
  }
  return {
    status: () => ({ available, enabled: enabled() }),
    set(value) {
      store.set(key, value ? '1' : '0')
      cursor = newest()
      next = 0
    },
    changed() {
      if (!available || scheduled || closed) return
      scheduled = true
      queueMicrotask(check)
    },
    close() {
      closed = true
    },
  }
}
