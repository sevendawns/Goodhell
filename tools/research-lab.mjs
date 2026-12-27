#!/usr/bin/env node
// JSON on stdin, one JSON reply on stdout. No accounts, DB access, shell,
// remote target, redirects or automatic retries. Use a stable key per write.
import { request } from 'node:http'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
const query = z.discriminatedUnion('op', [
  z.strictObject({ op: z.enum(['list', 'actors']) }),
  z.strictObject({ op: z.literal('status'), topic: z.number().int().positive().safe() }),
  z.strictObject({
    op: z.literal('export'),
    topic: z.number().int().positive().safe(),
    format: z.enum([
      'html',
      'report',
      'bundle',
      'documents',
      'entries',
      'trials',
      'meetings',
      'events',
      'taskHistory',
      'bib',
    ]),
  }),
])
export function localRequest(port, path, body) {
  return new Promise((resolve, reject) => {
    const bytes = body ? Buffer.from(JSON.stringify(body)) : null
    const headers = { 'x-weizuo': '1', accept: 'application/json' }
    if (bytes) Object.assign(headers, { 'content-type': 'application/json', 'content-length': bytes.length })
    const req = request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        agent: false,
        headers,
        method: body ? 'POST' : 'GET',
        signal: AbortSignal.timeout(30000),
      },
      res => {
        const chunks = []
        let n = 0
        if (
          !res.headers['content-type']?.startsWith('application/json') ||
          (res.statusCode >= 300 && res.statusCode < 400)
        ) {
          res.resume()
          return reject(Error('Goodhell 返回了非预期响应，已停止。'))
        }
        res.on('error', reject)
        res.on('data', c => {
          if ((n += c.length) > 67108864) res.destroy(Error('回复超过 64 MiB，请改为分项导出。'))
          else chunks.push(c)
        })
        res.on('end', () => {
          try {
            const reply = JSON.parse(Buffer.concat(chunks).toString('utf8'))
            if (res.statusCode !== 200) throw Error(String(reply.error || '本机请求失败。'))
            resolve(reply)
          } catch (e) {
            reject(e)
          }
        })
      },
    )
    req.on('error', reject)
    req.end(bytes)
  })
}
export async function execute(input, { allowRun = false, transport = localRequest.bind(null, 3721) } = {}) {
  if (!input || Array.isArray(input) || typeof input !== 'object')
    throw Error('请通过标准输入传入一个 JSON 对象。')
  if (['start', 'resume', 'revise'].includes(input.op) && !allowRun)
    throw Error('会使用或调整额度，请核对预览和用户授权后显式传入 --allow-run。')
  const health = await transport('/health')
  if (health?.app !== 'weizuo' || health?.name !== 'Goodhell') throw Error('本机 Goodhell 未启动。')
  if (['list', 'actors', 'status', 'export'].includes(input.op)) {
    const a = query.parse(input)
    if (a.op === 'list') return transport('/api/lab')
    if (a.op === 'actors') return transport('/api/lab/actors')
    if (a.op === 'export') return transport('/api/lab/export?topic=' + a.topic + '&format=' + a.format)
    const { topic, members, budget, counts, events, reports, tasks } = await transport(
      '/api/lab/topic?topic=' + a.topic,
    )
    return {
      topic,
      members,
      budget,
      counts,
      events: events.slice(0, 12),
      reports: reports.slice(0, 5),
      tasks,
    }
  }
  return transport('/api/lab/command', input)
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2)
    if (args[0] === '--help') {
      console.log(
        'Goodhell · 本机研究室 JSON 命令。用法见 docs/研究室本机接口.md。启动、调整和恢复需预览、核对授权后加 --allow-run。',
      )
    } else {
      if (args.length > 1 || (args.length && args[0] !== '--allow-run')) throw Error('未知参数。')
      let data = ''
      process.stdin.setEncoding('utf8')
      for await (const part of process.stdin) {
        data += part
        if (data.length > 32000) throw Error('命令过大。')
      }
      const result = await execute(JSON.parse(data.replace(/^\uFEFF/, '')), {
        allowRun: args[0] === '--allow-run',
      })
      process.stdout.write(JSON.stringify(result) + '\n')
    }
  } catch (e) {
    process.stderr.write(
      JSON.stringify({ error: e instanceof z.ZodError ? '请检查查询参数。' : e.message }) + '\n',
    )
    process.exitCode = 1
  }
}
