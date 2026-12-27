import { spawn } from 'node:child_process'
import { localSlot } from './context/budget.mjs'
import { parameters } from './harness/reasoning.mjs'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { listenLocal } from './loopback.mjs'
import { fileURLToPath } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'
import { Notice, check } from './store.mjs'
import speechSchema from './speech.schema.json' with { type: 'json' }
import reviewSchema from './context/review.schema.json' with { type: 'json' }

const exe = fileURLToPath(new URL('../runtime/llama/llama-server.exe', import.meta.url))
const weights = { local: 'qwen3-4b-q4.gguf', local9: 'qwen35-9b-q4.gguf' }
async function availablePort() {
  const socket = createServer()
  const port = await listenLocal(socket)
  await new Promise(resolve => socket.close(resolve))
  return port
}
export class LocalModel {
  constructor(kind = 'local') {
    this.kind = kind
    this.file = fileURLToPath(new URL('../runtime/' + weights[kind], import.meta.url))
    this.available = existsSync(exe) && existsSync(this.file)
    const projector = fileURLToPath(new URL('../runtime/qwen35-mmproj-f16.gguf', import.meta.url))
    this.vision = kind === 'local9' && existsSync(projector) ? projector : null
  }
  active = 0
  closed = false
  async start() {
    check(this.available, '缺少本地模型或运行程序。请检查 runtime 目录。')
    const key = randomBytes(32).toString('hex')
    const port = await availablePort()
    check(!this.closed)
    const endpoint = 'http://127.0.0.1:' + port
    const child = (this.child = spawn(
      exe,
      [
        '-m',
        this.file,
        ...(this.vision ? ['--mmproj', this.vision] : []),
        '--reasoning',
        'auto',
        '--host',
        '127.0.0.1',
        '--port',
        String(port),
        '-ngl',
        'auto',
        '-c',
        String(2 * localSlot),
        '-np',
        '2',
        '--jinja',
        '--no-webui',
        '--offline',
        '--no-slots',
        '--no-cache-prompt',
        '--cache-ram',
        '0',
        '--log-disable',
      ],
      {
        env: { ...process.env, LLAMA_API_KEY: key },
        windowsHide: true,
        stdio: 'ignore',
      },
    ))
    let failed = false
    child.on('error', () => {
      failed = true
    })
    child.on('exit', () => {
      failed = true
      if (this.child === child) this.server = null
    })
    for (let n = 0; n < 240 && !failed && !this.closed; n++) {
      try {
        const resp = await fetch(endpoint + '/health', {
          signal: AbortSignal.timeout(800),
          headers: { Authorization: 'Bearer ' + key },
        })
        if (resp.ok && child.exitCode == null) return { endpoint, key }
      } catch {}
      await wait(250)
    }
    if (!failed) child.kill()
    throw new Notice('本地模型启动失败，请检查显存或重启Goodhell。')
  }
  async lease(signal) {
    this.active++
    clearTimeout(this.timer)
    let released = false
    const release = () => {
      if (released) return
      released = true
      if (--this.active === 0) this.timer = setTimeout(() => this.release(), 5 * 60 * 1000).unref()
    }
    try {
      this.server ??= this.start().catch(err => {
        this.server = null
        throw err
      })
      const connection = await this.server
      signal.throwIfAborted()
      return { ...connection, release }
    } catch (error) {
      release()
      throw error
    }
  }
  // Count with the running slot's own chat template. No completion, account
  // lookup or second model load is needed. Old llama.cpp builds can fall back.
  async measure(connection, { messages, tools, chat_template_kwargs }, signal) {
    if (!messages?.every(m => typeof m.content === 'string' || m.content == null)) return
    const { endpoint, key } = connection
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(2300)])
    const call = async (path, body) => {
      const res = await fetch(endpoint + path, {
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
        signal: timeout,
        redirect: 'error',
      })
      if (!res.ok) throw Error('tokenizer unavailable')
      return res.json()
    }
    try {
      const server = await this.server
      if (!server || server.endpoint !== endpoint) return
      server.slot ??= (await call('/props')).default_generation_settings?.n_ctx
      const { prompt } = await call('/apply-template', { messages, tools, chat_template_kwargs })
      if (typeof prompt !== 'string') return
      const { tokens } = await call('/tokenize', { content: prompt, add_special: false, parse_special: true })
      if (Array.isArray(tokens) && tokens.length) return { used: tokens.length, size: server.slot }
    } catch {
      signal.throwIfAborted()
    }
  }
  async generate(messages, signal, describe = false, usage, plan, effort) {
    const ceiling = describe ? 1024 : this.kind === 'local9' && effort?.requested !== 'off' ? 3072 : 960
    const lease = await this.lease(signal)
    const { endpoint, key, release } = lease
    try {
      if (plan) {
        const counts = await this.measure(lease, { messages }, signal)
        if (counts) plan.tokenized(counts, ceiling)
        plan.book.guard()
        signal.throwIfAborted()
      }
      const r = await fetch(endpoint + '/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: this.kind,
          ...parameters(this.kind, '', effort),
          messages,
          response_format: describe
            ? undefined
            : {
                type: 'json_schema',
                json_schema: {
                  name: 'speech',
                  strict: true,
                  schema: plan?.review ? reviewSchema : speechSchema,
                },
              },
          temperature: describe ? 0.1 : 0.72,
          top_p: 0.9,
          top_k: 24,
          max_tokens: ceiling,
          repeat_penalty: 1.08,
          cache_prompt: false,
          stream: false,
          stop: ['<|im_end|>', '\n<|im_start|>'],
        }),
        signal,
        redirect: 'error',
      })
      check(r.ok, '本地模型没有完成回复（' + r.status + '）。请缩短本轮输入后重试。')
      const response = await r.json()
      usage?.(response.usage)
      return response.choices?.[0]?.message?.content
    } finally {
      release()
    }
  }
  release() {
    clearTimeout(this.timer)
    this.child?.kill()
    this.child = null
    this.server = null
  }
  close() {
    this.closed = true
    this.release()
  }
}
