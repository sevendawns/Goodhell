import { Worker } from 'node:worker_threads'
import { check, Notice } from './store.mjs'
export const labCodeLimit = 24000
export function experiment(code, signal, study) {
  const max = study ? labCodeLimit : 6000
  check(
    typeof code === 'string' && code.trim() && code.length <= max,
    '请输入 1 至 ' + max + ' 字符的实验代码。',
  )
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./experiment-worker.mjs', import.meta.url), {
      execArgv: [],
      env: {},
      workerData: study ? { code, study } : code,
      resourceLimits: { maxOldGenerationSizeMb: 56, maxYoungGenerationSizeMb: 12, stackSizeMb: 3 },
    })
    let done = false
    const finish = (error, data) => {
      if (done) return
      done = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      void worker.terminate()
      if (error) reject(error)
      else resolve(data)
    }
    const abort = () => finish(signal.reason)
    const timer = setTimeout(() => finish(new Notice('本次实验超时，已停止。')), 4500)
    signal?.addEventListener('abort', abort, { once: true })
    worker.once('message', result => finish(null, result))
    worker.once('error', () => finish(new Notice('实验超出限制或执行失败。')))
    worker.once('exit', () => finish(new Notice('实验已退出。')))
  })
}
