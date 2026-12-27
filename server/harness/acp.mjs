import { exportSession, importSession, resumed } from '../context/native.mjs'
import { modelWindow } from '../context/budget.mjs'
import { Writable, Readable } from 'node:stream'
import { writeFileSync, mkdirSync } from 'node:fs'
import { join, basename } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { client, methods, ndJsonStream } from '@agentclientprotocol/sdk'
import { check } from '../store.mjs'
import { ActionLimit } from './policy.mjs'
import { agyReport, agyWindow } from '../usage.mjs'
import { clientEnv } from '../codex.mjs'
import { binaries, runChild } from './process.mjs'
import { chooseGemini } from './gemini-model.mjs'

export function agySpec(ctx) {
  const publicReading = !!ctx.native?.web && !ctx.imageOnly
  const settings = {
    useG1Credits: false,
    permissions: {
      ask: ctx.imageOnly ? [] : ['mcp(*)'],
      ...(publicReading && {
        allow: [
          'arxiv.org',
          'openreview.net',
          'aclanthology.org',
          'stat.ethz.ch',
          'r-project.org',
          'doi.org',
          'pypi.org',
          'numpy.org',
          'docs.python.org',
          'scipy.org',
          'matplotlib.org',
          'pandas.pydata.org',
          'proceedings.mlr.press',
          'jmlr.org',
        ].map(domain => 'read_url(' + domain + ')'),
      }),
      deny: [
        'command',
        'read_file',
        'write_file',
        ...(!publicReading ? ['read_url'] : []),
        'execute_url',
        'download_url',
        ...(ctx.imageOnly ? ['mcp'] : []),
      ].map(s => s + '(*)'),
    },
  }
  const args = [
    '--settings',
    JSON.stringify(settings),
    '--no-server',
    'acp',
    '--app-data-dir',
    basename(ctx.agyRoot),
    '--sandbox',
    '--disable-telemetry',
    '--include-default-customizations=false',
  ]
  return { binary: binaries.agy, args, env: clientEnv(), model: ctx.model }
}
export function openCodeSpec(ctx) {
  const { root, cwd, relay, model, provider, steps = 8 } = ctx
  const api = provider === 'anthropic' ? 'anthropic' : 'openai-compatible'
  const common = { action: '*', resource: '*', effect: 'deny' }
  const permissions = [common, { action: 'goodhell_*', resource: '*', effect: 'allow' }]
  const config = {
    username: 'Goodhell',
    model: 'goodhell/' + model,
    update: 'disable',
    share: 'disabled',
    snapshots: false,
    warming: false,
    // Keep native compression in the same metered stream. A speculative
    // background summary would create a competing request on the same grant.
    compaction: { auto: true, background: false, buffer: provider.startsWith('local') ? '30%' : '20%' },
    enabled_providers: ['goodhell'],
    permissions,
    agents: {
      title: { disabled: true },
      summary: { disabled: true },
      build: {
        steps,
        permissions,
      },
    },
    experimental: { session_tools: false, todo: false },
    providers: {
      goodhell: {
        name: 'Goodhell',
        env: ['GOODHELL_RELAY_KEY'],
        package: '@opencode/ai/providers/' + api,
        settings: { baseURL: relay.url + '/v1', encoding: 'none' },
        models: {
          [model]: {
            name: model,
            capabilities: {
              tools: true,
              input: ['text', ...(ctx.vision ? ['image'] : [])],
              output: ['text'],
            },
            limit: {
              context: ctx.contextSize || modelWindow(provider, model),
              output: Math.min(
                ctx.cashResearch
                  ? ctx.native
                    ? 10240
                    : 8192
                  : ctx.native && provider === 'local9'
                    ? 6144
                    : 4096,
                (ctx.plan?.budget.reserve || 10500) - 256,
              ),
            },
          },
        },
      },
    },
  }
  const filename = join(root, 'config.json')
  writeFileSync(filename, JSON.stringify(config))
  const env = Object.fromEntries(
    Object.entries(clientEnv()).filter(([k]) =>
      /^(?:systemroot|systemdrive|windir|comspec|path|pathext|programfiles(?:\(x86\))?|processor_architecture|number_of_processors|lang|tz)$/i.test(
        k,
      ),
    ),
  )
  for (const key of [
    'HOME',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'XDG_CONFIG_HOME',
    'XDG_CACHE_HOME',
    'XDG_DATA_HOME',
    'XDG_STATE_HOME',
    'TEMP',
    'TMP',
  ]) {
    env[key] = join(
      ctx.native?.reusable && !['TMP', 'TEMP'].includes(key) ? ctx.native.home : root,
      key === 'USERPROFILE' ? 'HOME' : key,
    )
    mkdirSync(env[key], { recursive: true })
  }
  Object.assign(env, {
    OPENCODE_CONFIG: filename,
    OPENCODE_DISABLE_PROJECT_CONFIG: '1',
    OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
    OPENCODE_DISABLE_CLAUDE_CODE: '1',
    OPENCODE_DISABLE_MODELS_FETCH: '1',
    OPENCODE_DISABLE_AUTOUPDATE: '1',
    OPENCODE_DISABLE_AUTO_TITLE: '1',
    OPENCODE_DISABLE_AUTOSHARE: '1',
    OPENCODE_DISABLE_EXTERNAL_SKILLS: '1',
    OPENCODE_DISABLE_TELEMETRY: '1',
    DO_NOT_TRACK: '1',
    GOODHELL_RELAY_KEY: relay.token,
    NO_PROXY: '127.0.0.1,localhost',
  })
  return { binary: binaries.opencode, args: ['acp', '--log-level', 'none'], env, model: config.model }
}

export async function runACP(ctx) {
  const { provider, cwd, tools, signal, trace, port, images = [], prompt } = ctx
  const agy = provider === 'agy'
  const imageOnly = agy && ctx.imageOnly === true
  if (imageOnly) check(!port && tools.length === 0 && images.length, '图片会话不能加载成员工具。')
  const spec = agy ? agySpec(ctx) : openCodeSpec(ctx)
  const prior = ctx.native ? ctx.native.prior : agy ? null : await importSession(ctx, spec)
  let portable
  const outcome = await runChild({ ...spec, signal, cwd, trace }, async (child, onCancel) => {
    const app = client({ name: 'goodhell' })
    let sessionId,
      configUpdate,
      response = '',
      collecting = false,
      usageSession,
      submitted = false,
      recording = false,
      report = ''
    app.onRequest(methods.client.session.requestPermission, ({ params }) => {
      const { toolCall: call } = params
      const input = call?.rawInput
      const once = params.options?.find(o => o.kind === 'allow_once')
      if (
        agy &&
        !imageOnly &&
        sessionId &&
        params.sessionId === sessionId &&
        !signal.aborted &&
        once &&
        call?.kind === 'execute' &&
        input?.ServerName === 'goodhell' &&
        tools.some(t => t.name === input.ToolName)
      ) {
        trace?.('permission.once', input.ToolName)
        return { outcome: { outcome: 'selected', optionId: once.optionId } }
      }
      trace?.('permission.denied', [call?.kind, input?.ServerName, input?.ToolName])
      if (agy && submitted && !recording && !signal.aborted && params.sessionId === sessionId) {
        ctx.nativeTool?.(
          'permission',
          'denied',
          input?.CommandLine ? '宿主终端未授权，请用 workspace_run' : '未授权的原生工具',
        )
        // A refusal of one tool must not cancel the whole research turn.
        const reject = params.options?.find(o => o.kind === 'reject_once')
        if (reject) return { outcome: { outcome: 'selected', optionId: reject.optionId } }
      }
      return { outcome: { outcome: 'cancelled' } }
    })
    app.onNotification(methods.client.session.update, ({ params }) => {
      if (
        agy &&
        params?.sessionId &&
        (!sessionId || sessionId === params.sessionId) &&
        params.update?.sessionUpdate === 'config_option_update' &&
        Array.isArray(params.update.configOptions)
      )
        configUpdate = params
      if (
        agy &&
        params?.update?.sessionUpdate === 'available_commands_update' &&
        params.sessionId &&
        (!sessionId || params.sessionId === sessionId)
      )
        usageSession = params.update.availableCommands?.some(c => c.name === 'usage')
          ? params.sessionId
          : null
      if (!sessionId || params?.sessionId !== sessionId) return
      const u = params.update
      if (['tool_call', 'tool_call_update'].includes(u.sessionUpdate)) trace?.('acp.tool', [u.kind, u.status])
      if (
        agy &&
        submitted &&
        !recording &&
        ['tool_call', 'tool_call_update'].includes(u.sessionUpdate) &&
        ['fetch', 'search', 'read'].includes(u.kind)
      )
        ctx.nativeTool?.(
          u.kind === 'read' ? 'native_read' : 'web_search',
          u.status || 'started',
          'Antigravity · ' + u.kind,
        )
      // Never bind a newly created (default model) or replayed session's
      // capacity to this model. OpenCode uses the actual relay receipts.
      if (agy && submitted && u.sessionUpdate === 'usage_update') {
        const sample = agyWindow(u)
        if (sample) ctx.onContext?.(sample)
      }
      const compact = u.sessionUpdate === 'compaction_update' ? u : u._meta?.['opencode/compaction']
      if (compact)
        ctx.onCompaction?.({
          id: agy ? compact.compactionId || compact.messageId : 'opencode',
          status: compact.status,
          reason: agy ? 'Antigravity 原生压缩' : 'OpenCode 自动压缩',
        })
      if (
        ctx.reportFinal &&
        collecting &&
        u.sessionUpdate === 'agent_message_chunk' &&
        u.content?.type === 'text' &&
        response.length <= 18000
      )
        response += u.content.text.slice(0, 18001)
      if (!agy) return // OpenCode usage is accounted once at the model relay.
      if (submitted && u.sessionUpdate === 'usage_update' && u.used) ctx.usage?.({ context: u.used })
      if (
        imageOnly &&
        collecting &&
        u.sessionUpdate === 'agent_message_chunk' &&
        u.content?.type === 'text' &&
        response.length <= 120000
      )
        response += u.content.text.slice(0, 120001)
      if (
        recording &&
        u.sessionUpdate === 'agent_message_chunk' &&
        u.content?.type === 'text' &&
        report.length < 8000
      )
        report += u.content.text
    })
    // This command is handled locally by Antigravity 1.5.31+ and only
    // used when advertised. A missing counter must not cancel a completed turn.
    async function readUsage(peer) {
      if (
        !agy ||
        usageSession !== sessionId ||
        signal.aborted ||
        !ctx.usage ||
        ctx.deadline - Date.now() < 5500
      )
        return
      try {
        recording = true
        const result = await peer.request(
          'session/prompt',
          { sessionId, prompt: [{ type: 'text', text: '/usage' }] },
          { signal: AbortSignal.any([signal, AbortSignal.timeout(4500)]) },
        )
        if (result.stopReason !== 'end_turn') return
        const sample = agyWindow(report)
        if (sample) ctx.onContext?.(sample)
        const counts = agyReport(report)
        if (counts) {
          const delta = ctx.native?.counter ? ctx.native.counter(counts) : counts
          if (delta) ctx.usage(delta)
        }
      } catch {
      } finally {
        recording = false
        report = ''
      }
    }
    const stream = ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout))
    return app.connectWith(stream, async peer => {
      const rpc = (method, params) => peer.request(method, params, { signal })
      const about = await rpc('initialize', {
        protocolVersion: 1,
        clientInfo: { name: 'goodhell', version: '1.0.0' },
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      })
      trace?.('initialize', [about.protocolVersion, about.agentInfo?.name, about.agentInfo?.version])
      check(about.protocolVersion === 1, '当前程序不支持 ACP v1。')
      check(!images.length || about.agentCapabilities?.promptCapabilities?.image, '当前会话不支持图片附件。')
      const init = { cwd, mcpServers: imageOnly ? [] : [port.spec] }
      let session
      const canResume = about.agentCapabilities?.sessionCapabilities?.resume
      if (prior && (canResume || (ctx.native && about.agentCapabilities?.loadSession))) {
        try {
          session = await rpc(canResume ? 'session/resume' : 'session/load', { ...init, sessionId: prior })
          sessionId = prior
          if (!ctx.native) resumed(ctx)
        } catch (error) {
          signal.throwIfAborted()
          if (!ctx.native && error?.code !== -32002) throw error
        }
      }
      if (!session) {
        if (prior && ctx.native) ctx.native.lost()
        session = await rpc('session/new', init)
        sessionId = session.sessionId
      }
      session = { ...session, sessionId }
      onCancel(() => {
        peer.notify('session/cancel', { sessionId }).catch(() => {})
      })
      const options = session.configOptions || []
      const model = options.find(o => o.id === 'model' || o.category === 'model')
      trace?.('session', [
        options.map(o => [o.id, o.currentValue]),
        session.models?.currentModelId,
        session.modes?.currentModeId,
      ])
      trace?.(
        'model.options',
        model?.options
          ?.flatMap(o => o.options || o)
          ?.map(o => o.value)
          ?.filter(x => x && /(goodhell|gemini|claude)/.test(x))
          .slice(0, 25),
      )
      if (agy) {
        if (imageOnly) await rpc('session/set_mode', { sessionId, modeId: 'plan' })
        await chooseGemini(session, spec.model, rpc, {
          signal,
          trace,
          latest: () =>
            configUpdate?.sessionId === sessionId ? configUpdate.update.configOptions : undefined,
        })
        if (ctx.effort)
          Object.assign(ctx.effort, {
            source: 'Antigravity ACP',
            confirmed: spec.model.match(/-(low|medium|high|xhigh|max|ultra|persistent)$/)?.[1] || '',
          })
      } else if (model) {
        if (model.currentValue !== spec.model) {
          const response = await rpc('session/set_config_option', {
            sessionId,
            configId: model.id,
            value: spec.model,
          })
          const selected = response.configOptions?.find(o => o.id === model.id)?.currentValue
          trace?.('model.selected', selected)
          check(selected === spec.model, '原生会话未选中指定的型号，已终止。')
        }
      } else {
        check(
          session.models?.availableModels?.some(m => m.modelId === spec.model),
          '请从此账号的模型目录中选择可用型号。',
        )
        if (session.models.currentModelId !== spec.model)
          await rpc('session/set_model', { sessionId, modelId: spec.model })
      }
      if (!imageOnly) {
        for (let i = 0; i < 60 && !port.connected; i++) await wait(100, undefined, { signal })
        check(port.connected, '原生程序未加载 Goodhell 工具，已在推理前停止。')
      }
      if (ctx.probe) return { model: spec.model }
      signal.throwIfAborted()
      ctx.native?.save(sessionId, !!ctx.native.prior)
      if (ctx.native?.resumed && !agy) ctx.restored = true
      if (agy) await ctx.bill()
      submitted = true
      collecting = imageOnly || !!ctx.reportFinal
      const result = await rpc('session/prompt', {
        sessionId,
        prompt: [
          { type: 'text', text: prompt },
          ...images.map(({ data }) => ({ type: 'image', data, mimeType: 'image/jpeg' })),
        ],
      })
      collecting = false
      if (result.stopReason === 'end_turn') ctx.reportFinal?.(response)
      trace?.('stop', result.stopReason)
      if (ctx.studyAvailable && result.stopReason === 'max_tokens')
        throw new ActionLimit('研究输出被截断，原生客户端已达到本段输出上限。', 'output')
      if (ctx.studyAvailable && result.stopReason === 'max_turn_requests')
        throw new ActionLimit('原生客户端已到本段请求上限。', 'requests')
      const reasons = {
        max_tokens: '本次回复已达 token 上限。',
        max_turn_requests: '原生客户端已到请求上限。',
        refusal: '原生客户端拒绝了本次请求。',
        cancelled: '原生客户端已取消本轮。',
      }
      check(
        result.stopReason === 'end_turn',
        reasons[result.stopReason] || '原生会话提前结束，请查看工具记录。',
      )
      await readUsage(peer)
      if (imageOnly) {
        check(response.length <= 120000 && response.trim(), 'Antigravity 没有返回可用的图片回复。')
        return response.trim()
      }
      if (!agy && !ctx.native) portable = sessionId
      return { model: spec.model }
    })
  })
  if (portable) await exportSession(ctx, spec, portable)
  return outcome
}
