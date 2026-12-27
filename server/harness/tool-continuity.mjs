// Some APIs require the private continuation associated with a tool request
// on the next call. Keep it OUT of ACP, logs, disk and member memory. Accept
// these fields only from this relay's upstream stream, never from the agent.
import { check } from '../store.mjs'
export class ToolContinuity {
  #items = new Map()
  constructor(provider) {
    this.provider = provider
  }
  restore(body) {
    for (const m of body.messages) {
      if (m.role !== 'assistant') continue
      if (this.provider === 'deepseek' && m.tool_calls?.length) {
        const id = m.tool_calls[0].id
        if (this.#items.has(id)) m.reasoning_content = this.#items.get(id)
      }
      if (this.provider === 'anthropic' && Array.isArray(m.content)) {
        const id = m.content.find(c => c.type === 'tool_use')?.id
        const blocks = this.#items.get(id)
        if (blocks?.length) m.content.unshift(...blocks)
      }
    }
  }
  relay(data) {
    const anthropic = this.provider === 'anthropic'
    if (!anthropic && !['deepseek', 'local9', 'local'].includes(this.provider)) return data
    const ids = new Set(),
      parts = [],
      blocks = [],
      hidden = new Map()
    let changed = false
    const out = []
    for (const line of data.toString('utf8').split(/\r?\n/)) {
      if (!line.startsWith('data:') || line.slice(5).trim() === '[DONE]') {
        out.push(line)
        continue
      }
      let obj
      try {
        obj = JSON.parse(line.slice(5))
      } catch {
        check(false, '原生事件流格式不完整。')
      }
      if (anthropic) {
        const b = obj.content_block,
          i = obj.index,
          delta = obj.delta
        if (b?.type === 'tool_use' && b.id) ids.add(b.id)
        if (['thinking', 'redacted_thinking'].includes(b?.type)) {
          blocks.push(b)
          hidden.set(i, b)
        }
        if (hidden.has(i)) {
          const k = hidden.get(i)
          if (delta?.type === 'thinking_delta') k.thinking = (k.thinking || '') + (delta.thinking || '')
          if (delta?.type === 'signature_delta') k.signature = (k.signature || '') + (delta.signature || '')
          if (out.at(-1)?.startsWith('event:')) out.pop()
          changed = true
          continue
        }
      } else {
        for (const choice of obj.choices || []) {
          const d = choice.delta
          if (!d) continue
          for (const call of d.tool_calls || []) if (call.id) ids.add(call.id)
          if (typeof d.reasoning_content === 'string') parts.push(d.reasoning_content)
          if ('reasoning_content' in d || 'reasoning' in d) {
            delete d.reasoning_content
            delete d.reasoning
            changed = true
          }
        }
      }
      out.push('data: ' + JSON.stringify(obj))
    }
    if (ids.size && ['deepseek', 'anthropic'].includes(this.provider)) {
      const payload = anthropic ? blocks : parts.join('')
      for (const id of ids) {
        check(!this.#items.has(id), '模型返回了重复的工具请求标识，已停止。')
        this.#items.set(id, payload)
      }
    }
    return changed ? Buffer.from(out.join('\n')) : data
  }
  close() {
    this.#items.clear()
  }
}
