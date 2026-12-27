// An owner can lend ONE member to ONE stdio process. The file is a
// disposable bootstrap, not an identity, model credential or reusable token.
import { mkdirSync, writeFileSync, unlinkSync, readdirSync, lstatSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import { check, Notice } from '../store.mjs'
import { TalkTurn } from '../coordination.mjs'
import { localPort, openTools, bridge } from '../harness/port.mjs'
import { policy } from '../harness/policy.mjs'
import { id, requireWriter, trackMessage } from './core.mjs'
import { choices } from './tools.mjs'
import { isMemberHold } from './recovery.mjs'
import { directory } from './files.mjs'

const request = z.strictObject({
  topic: id,
  actor: z.string().min(1).max(100),
  minutes: z.number().int().min(1).max(120).default(30),
  workspace: z.boolean().default(false),
  allowPersonal: z.literal(true),
})
const revoke = z.strictObject({ topic: id, run: id })
const available = t =>
  ['running', 'waiting', 'paused', 'draft', 'interrupted'].includes(t.state) && t.stage !== 'blind'
const peek = (s, t, a) => s.one('SELECT * FROM lab_limits WHERE batch=? AND actor=?', t.current || 0, a)
export class DirectClients {
  byActor = new Map()
  constructor(runner) {
    this.runner = runner
  }
  ready() {
    // Only the server holding the listening port owns this bootstrap directory.
    // A ticket dies with its loopback listener, including after a crash.
    try {
      const dir = directory(join(this.runner.s.dir, 'client-grants'))
      for (const name of readdirSync(dir)) {
        if (!/^[a-f0-9]{48}\.grant$/.test(name)) continue
        try {
          const path = join(dir, name),
            stat = lstatSync(path)
          if (stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 && stat.size <= 1024)
            unlinkSync(path)
        } catch {}
      }
    } catch {}
  }
  list(topic) {
    return [...this.byActor.values()]
      .filter(x => x.topic === topic)
      .map(({ actor, run, expires, connected, workspace }) => ({ actor, run, expires, connected, workspace }))
  }
  stop(topic, actor) {
    for (const x of this.byActor.values())
      if ((!topic || x.topic === topic) && (!actor || x.actor === actor)) x.controller.abort()
  }
  async revoke(input) {
    const { topic, run } = revoke.parse(input)
    const x = [...this.byActor.values()].find(x => x.run === run && x.topic === topic)
    check(x, '临时连接已过期或已撤销。')
    x.controller.abort()
    await x.done
    return { revoked: true }
  }
  async issue(input) {
    const { s, chat, notify } = this.runner
    const { topic, actor, minutes, workspace } = request.parse(input)
    const t = requireWriter(s, topic, actor)
    const r = s.room(t.room),
      initial = s.last(t.room),
      anchor = initial?.seq || 0
    check(available(t), '独立开题或已结束时不可接入，请先开放讨论或重新开启课题。')
    check(
      actor !== 'me' && !this.byActor.has(actor) && !this.runner.active.has(actor),
      '同一成员只能有一个活动会话。',
    )
    const member = policy(s, actor)
    check(
      s.pref('agent:paused') !== '1' && member.mode === 'native' && !member.paused,
      '请先在行动中心启用此成员。',
    )
    check(
      !workspace || s.one('SELECT 1 FROM lab_spaces WHERE topic=? AND enabled=1', topic),
      '课题未授权研究目录。',
    )
    const hold = peek(s, t, actor)
    const auth = JSON.stringify([r.joined, r.members, member.disabled, r.web, r.lab])
    const controller = new AbortController(),
      signal = controller.signal
    const expires = Date.now() + minutes * 60_000
    const guard = () => {
      signal.throwIfAborted()
      const now = requireWriter(s, topic, actor),
        room = s.room(now.room),
        rights = policy(s, actor)
      check(
        available(now) &&
          now.current === t.current &&
          now.stage === t.stage &&
          Date.now() < expires &&
          JSON.stringify([room.joined, room.members, rights.disabled, room.web, room.lab]) === auth &&
          !rights.paused &&
          rights.mode === 'native' &&
          s.pref('agent:paused') !== '1' &&
          !isMemberHold(peek(s, t, actor)?.reason),
        '课题或成员授权变化，临时连接失效。',
      )
    }
    guard()
    const view = s.perspective(t.room, actor, anchor)
    const ready = Promise.withResolvers()
    const coord = chat.coordination
      ? new TalkTurn({
          store: s,
          room: r,
          actor,
          anchor,
          signal,
          encode: chat.encode,
          meta: { cause: '研究室' },
          emit: notify,
        })
      : null
    const state = { actor, topic, controller, expires, workspace, connected: false }
    this.byActor.set(actor, state)
    const study = {
      topic,
      project: t.project,
      batch: { id: t.current || 0 },
      blind: false,
      clientWorkspace: workspace,
      lastSeen: hold?.seen || 0,
      through: s.one('SELECT max(id) n FROM lab_events WHERE topic=?', topic)?.n || 0,
      plan: hold?.plan || '',
      focus: '在外部客户端接续本课题',
      now: Date.now,
      guard,
      limits: { seconds: minutes * 60, steps: Math.max(128, minutes * 16), requests: 0 },
      attach: run => {
        guard()
        state.run = run
        s.run(
          'INSERT INTO lab_native_runs(run,topic,actor,version,state,environment,web,updated) VALUES(?,?,?,?,?,?,?,?)',
          run,
          topic,
          actor,
          'MCP',
          '等待客户端',
          '外部客户端 · 型号、用量未核验',
          '客户端自行管理',
          Date.now(),
        )
      },
    }
    let text = '',
      marker,
      timer,
      ticket,
      port,
      checkup
    const handshakes = new Set()
    const clean = () => {
      if (marker)
        try {
          unlinkSync(marker)
          marker = null
        } catch {}
    }
    const client = {
      join: c => {
        guard()
        return {
          identity: view.speaker.name,
          topic,
          context: text,
          expires,
          workspace: c.desk ? '已授权本人课题目录' : '未授权文件',
          billing: '原生客户端自行计费。Goodhell 只记录 MCP 操作。',
        }
      },
      host: async ctx => {
        guard()
        check(
          !ctx.lab.protect && ctx.tools.some(x => x.name === 'join_research'),
          '当前行动有隐私保护，暂不接入。',
        )
        check(!workspace || ctx.lab.desk, '成员的目录或计算权限已撤销。')
        text = ctx.prompt
        const dir = join(s.dir, 'client-grants')
        mkdirSync(dir, { recursive: true })
        marker = join(directory(dir), randomBytes(24).toString('hex') + '.grant')
        ticket = await localPort(
          ctx.signal,
          async (path, body, res, fail) => {
            if (path !== '/join' || port || handshakes.size >= 8) return fail()
            guard()
            // Some official clients spawn a separate server for tools/list.
            // It may inspect schemas only. The first valid call atomically
            // acquires the single-member grant, closing all other probes.
            const candidate = await openTools({
              ...ctx,
              invoke: (name, args) => {
                guard()
                if (!port) {
                  port = candidate
                  state.connected = true
                  clearTimeout(timer)
                  clean()
                  ticket.close()
                  for (const x of handshakes) if (x !== port) x.close()
                  s.run(
                    'UPDATE lab_native_runs SET state=?,updated=? WHERE run=?',
                    '已连接 · 外部 MCP',
                    Date.now(),
                    state.run,
                  )
                  notify(t.room)
                }
                check(port === candidate, '已由另一客户端接入。')
                return ctx.invoke(name, args)
              },
              disconnect: () => {
                if (port === candidate) controller.abort()
                else {
                  handshakes.delete(candidate)
                  candidate.close()
                }
              },
            })
            if (port || ctx.signal.aborted) {
              candidate.close()
              return fail()
            }
            handshakes.add(candidate)
            return candidate.env
          },
          128,
        )
        ctx.signal.throwIfAborted()
        writeFileSync(marker, JSON.stringify({ url: ticket.url, token: ticket.token }), {
          flag: 'wx',
          mode: 0o600,
        })
        timer = setTimeout(() => controller.abort(), Math.min(180000, expires - Date.now())).unref()
        checkup = setInterval(() => {
          try {
            guard()
          } catch {
            controller.abort()
          }
        }, 1200).unref()
        const spec = { command: process.execPath, args: [bridge, '--grant', marker] }
        ready.resolve({ run: state.run, actor, expires, spec, tools: ctx.tools.map(x => x.name) })
        await new Promise(resolve => ctx.signal.addEventListener('abort', resolve, { once: true }))
      },
    }
    state.done = chat.hub
      .dispatch({
        room: r,
        view,
        anchor,
        signal,
        coord,
        study,
        client,
        initial,
        engine: chat.engine,
        semantic: chat.semantic,
        only: [...choices(false).filter(x => x !== 'lab_next'), 'join_research'],
        onStored: m => trackMessage(s, m),
        publish: m => {
          chat.hub.push(m)
          notify(t.room)
          this.runner.poke()
        },
      })
      .catch(e => ready.reject(e))
      .finally(() => {
        clearTimeout(timer)
        clearInterval(checkup)
        for (const x of handshakes) x.close()
        ticket?.close()
        clean()
        ready.reject(new Notice('临时接入未启动。'))
        this.byActor.delete(actor)
        if (!s.closed) {
          if (state.run)
            s.run(
              'UPDATE lab_native_runs SET state=?,updated=? WHERE run=?',
              state.connected ? '临时连接已结束' : '未接入 · 授权已失效',
              Date.now(),
              state.run,
            )
          coord?.finish('')
          notify(t.room)
          this.runner.poke()
        }
      })
    return ready.promise
  }
}
