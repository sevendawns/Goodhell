// The ONNX binding can block the Node event loop or stall Windows native
// shutdown. One short-lived CPU-only child per model. Personal memory
// stays on BGE. Literature searches have an independent queue and deadline.
import { fork } from 'node:child_process'
import { existsSync } from 'node:fs'

export const embed = makeEncoder('bge', 512, 10)
export const embedLiterature = makeEncoder('e5', 384, 3)
function makeEncoder(model, dimension, idleMinutes) {
  const weights = new URL(
    model === 'bge'
      ? '../runtime/bge-small-zh/model_quantized.onnx'
      : '../runtime/multilingual-e5-small/model_qint8_avx512_vnni.onnx',
    import.meta.url,
  )
  let current,
    retryAfter = 0,
    sequence = 0
  const unavailable = () => new Error('本地语义模型暂不可用。')
  function stop(worker, failed = false) {
    if (!worker || worker !== current) return
    current = undefined
    if (failed) retryAfter = Date.now() + 30000
    clearTimeout(worker.idle)
    for (const item of worker.jobs.values()) {
      clearTimeout(item.timer)
      item.reject(unavailable())
    }
    worker.jobs.clear()
    if (worker.child.exitCode === null && !worker.child.killed) worker.child.kill()
  }

  function start() {
    const env = {}
    for (const name of ['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP', 'TMPDIR', 'LANG'])
      if (process.env[name] != null) env[name] = process.env[name]
    const child = fork(new URL('./embedding-runtime.mjs', import.meta.url), [model], {
      windowsHide: true,
      execArgv: [],
      env,
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    })
    const worker = { child, jobs: new Map(), idle: null }
    current = worker
    child.unref()
    child.on('error', () => stop(worker, true))
    child.once('exit', () => stop(worker, true))
    child.on('message', ({ id, vectors, error }) => {
      const item = worker.jobs.get(id)
      if (!item || worker !== current) return
      if (
        error ||
        !Array.isArray(vectors) ||
        vectors.length !== item.size ||
        vectors.some(row => !(row instanceof Float32Array) || row.length !== dimension)
      )
        return stop(worker, true)
      worker.jobs.delete(id)
      clearTimeout(item.timer)
      // IPC may return several typed arrays in the same pooled backing store.
      // Give each caller exactly the requested vector and no neighbouring bytes.
      item.resolve(vectors.map(vector => vector.slice()))
      if (worker.jobs.size === 0) {
        child.channel?.unref()
        worker.idle = setTimeout(() => stop(worker), idleMinutes * 60 * 1000)
        worker.idle.unref()
      }
    })
    return worker
  }
  process.on('beforeExit', () => stop(current))
  process.on('exit', () => stop(current))

  return async function encode(texts, kind = 'passage') {
    if (!texts.length) return []
    if (Date.now() < retryAfter || (!current && !existsSync(weights))) throw unavailable()
    const worker = current ?? start()
    if (worker.jobs.size >= 24) throw unavailable()
    clearTimeout(worker.idle)
    worker.child.channel?.ref()
    const id = ++sequence
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => stop(worker, true), 12000)
      worker.jobs.set(id, { resolve, reject, timer, size: texts.length })
      try {
        worker.child.send({ id, texts, query: kind === 'query' }, err => {
          if (err) stop(worker, true)
        })
      } catch {
        stop(worker, true)
      }
    })
  }
}
