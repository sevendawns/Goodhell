// Two separate ephemeral listeners. A tool capability never authorizes a model request.
import { createServer } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { listenLocal } from '../loopback.mjs'
import { fileURLToPath } from 'node:url'

export async function localPort(signal, handle, limit = 65536) {
  signal.throwIfAborted()
  const token = randomBytes(32).toString('hex')
  let host,
    closed = false
  const server = createServer(
    { requestTimeout: 15000, headersTimeout: 5000, keepAliveTimeout: 1500 },
    async (req, res) => {
      const fail = (code = 403) => {
        if (res.headersSent) return res.destroy()
        res.writeHead(code, { 'Content-Type': 'application/json', Connection: 'close' })
        res.end('{"error":{"message":"Goodhell denied this operation"}}')
      }
      try {
        const auth = Buffer.from(
          (req.headers.authorization || '').replace(/^Bearer /, '') || req.headers['x-api-key'] || '',
        )
        if (
          closed ||
          signal.aborted ||
          req.headers.host !== host ||
          req.socket.remoteAddress !== '127.0.0.1' ||
          req.headers.origin ||
          req.method !== 'POST' ||
          auth.length !== token.length ||
          !timingSafeEqual(Buffer.from(token), auth) ||
          req.headers['content-type']?.split(';')[0] !== 'application/json'
        )
          return fail()
        const chunks = []
        let bytes = 0
        for await (const chunk of req) {
          bytes += chunk.length
          if (bytes > limit) return fail(413)
          chunks.push(chunk)
        }
        if (closed || signal.aborted) return fail()
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        const result = await handle(req.url, body, res, fail)
        if (result !== undefined && !res.headersSent) {
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
          res.end(JSON.stringify(result))
        }
      } catch {
        fail(400)
      }
    },
  )
  server.maxConnections = 16
  host = '127.0.0.1:' + (await listenLocal(server))
  function close() {
    if (closed) return
    closed = true
    signal.removeEventListener('abort', close)
    server.close()
    server.closeAllConnections()
  }
  if (signal.aborted) {
    close()
    signal.throwIfAborted()
  }
  signal.addEventListener('abort', close, { once: true })
  return { url: 'http://' + host, token, close }
}

export const bridge = fileURLToPath(new URL('./stdio.mjs', import.meta.url))
export async function openTools({ signal, tools, invoke, trace, disconnect }) {
  let connected = false
  const port = await localPort(signal, async (path, body, res, fail) => {
    if (path === '/bye' && disconnect) {
      res.once('finish', disconnect)
      return { ok: true }
    }
    if (path === '/list') {
      connected = true
      trace?.('mcp.ready', tools.length)
      return { tools }
    }
    if (path !== '/call' || typeof body?.name !== 'string') return fail()
    signal.throwIfAborted()
    if (!tools.some(t => t.name === body.name)) return fail()
    const result = await invoke(body.name, body.arguments ?? {})
    const content = [{ type: 'text', text: JSON.stringify(result) }]
    if (body.name === 'lab_read' && result.ok && result.labJpeg)
      content.push({ type: 'image', mimeType: 'image/jpeg', data: result.labJpeg })
    return { isError: result.ok !== true, content }
  })
  const env = { GOODHELL_PORT: port.url, GOODHELL_TICKET: port.token }
  const spec = {
    name: 'goodhell',
    command: process.execPath,
    args: [bridge],
    env: Object.entries(env).map(([name, value]) => ({ name, value })),
  }
  return {
    spec,
    env,
    close: port.close,
    get connected() {
      return connected
    },
  }
}
