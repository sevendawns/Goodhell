// A dry run never constructs a prompt transport, enters a queue, changes a
// receipt, writes vectors or creates a turn. Only return counts and source IDs.
import { ContextAdapter } from './adapter.mjs'
import { budgetFor, estimate } from './budget.mjs'
import { groupDelivery } from '../harness/group-delivery.mjs'
import { Session } from '../harness/session.mjs'
import { policy } from '../harness/policy.mjs'
import { eventContext } from '../harness/context.mjs'
import { compatibility } from '../harness/compat.mjs'
import { noMemory } from '../social.mjs'
import { compose } from '../prompt.mjs'
import { decide } from '../work.mjs'
export async function preview(s, c, signal) {
  const r = s.room(c.room),
    p = s.person(c.actor),
    control = policy(s, p.id),
    mode = control.mode
  const initial = s.last(r.id),
    anchor = initial?.seq || 0,
    direct = r.kind === 'direct'
  const budget = budgetFor(s, p, mode, { policy: control, direct })
  const view = s.perspective(r.id, p.id, anchor, [], false, budget.recent)
  const protect = noMemory(initial?.body)
  const session =
    mode === 'native'
      ? new Session({ store: s, room: r, controls: control, view, initial, anchor, signal, protect })
      : null
  const plan = new ContextAdapter(s, {
    ...c,
    mode,
    anchor,
    event: 'preview',
    preview: true,
    protect,
    direct,
    policy: control,
    definitions: session ? estimate(session.tools) : 0,
    images: view.images.length,
  })
  if (session) session.context = plan
  await plan.prepare(view, signal, false)
  signal.throwIfAborted()
  if (session) {
    const prompt = plan.fit(() => eventContext(session))
    return plan.capture(prompt)
  }
  const rights = compatibility(control)
  view.sendImages = rights.canUse('image')
  const prompt = plan.fit(() => compose(view))
  const input = await decide({
    store: s,
    r,
    view,
    anchor,
    initial,
    signal,
    prompt,
    outbox: groupDelivery({ store: s, room: r, view, anchor, controls: control, signal, protect }),
    available: () => Math.max(0, control.requests - 1),
  })
  return plan.capture(input.system + '\n' + input.user)
}
