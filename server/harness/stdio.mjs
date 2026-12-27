// Hosted by the harness via MCP stdio. No database, API key, files or caller-selected owner.
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'

import { readFileSync } from 'node:fs'
const direct = process.argv[2] === '--grant'
async function connectOnce(file) {
  if (!/[\\/]client-grants[\\/][a-f0-9]{48}\.grant$/.test(file)) throw Error()
  const { url, token } = JSON.parse(readFileSync(file, 'utf8'))
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(url) || !/^[a-f0-9]{64}$/.test(token)) throw Error()
  const r = await fetch(url + '/join', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: '{}',
    redirect: 'error',
    signal: AbortSignal.timeout(6500),
  })
  if (!r.ok) throw Error()
  return r.json()
}
const { GOODHELL_PORT: url, GOODHELL_TICKET: token } = direct
  ? await connectOnce(process.argv[3]).catch(() => {
      process.stderr.write('Goodhell grant unavailable\n')
      process.exit(2)
    })
  : process.env
if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(url) || !/^[a-f0-9]{64}$/.test(token)) process.exit(2)
const call = async (path, body = {}) => {
  const response = await fetch(url + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(body.name === 'workspace_run' ? 3600000 : 35000),
  })
  if (!response.ok) throw Error('Goodhell session is closed')
  return response.json()
}
const server = new Server({ name: 'goodhell', version: '1.0.0' }, { capabilities: { tools: {} } })
server.setRequestHandler(ListToolsRequestSchema, () => call('/list'))
server.setRequestHandler(CallToolRequestSchema, request => call('/call', request.params))
process.stdin.once('end', async () => {
  if (direct) await call('/bye').catch(() => {})
  process.exit(0)
})
await server.connect(new StdioServerTransport())
