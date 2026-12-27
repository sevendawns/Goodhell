// Strict-count sessions use a single-completion subscription client. Keep the
// same owner-managed revocations, including implicit writes and announcements.
const action = {
  send_group_message: 'send_group_message',
  signature: 'update_profile',
  nickname: 'update_profile',
  topics: 'update_profile',
  talk: 'update_profile',
  avatar: 'change_avatar',
  setting: 'update_identity',
  append: 'update_identity',
  clearSetting: 'update_identity',
  self: 'update_identity',
  relation: 'update_relationship',
  clearRelation: 'update_relationship',
  remember: 'write_memory',
  goal: 'write_memory',
  values: 'write_memory',
  reflect: 'write_memory',
  edit: 'edit_memory',
  forget: 'forget_memory',
  note: 'share_artifact',
  mention: 'mention_member',
  image: 'send_image',
  notice: 'update_announcement',
  clearNotice: 'update_announcement',
  mute: 'mute_member',
  unmute: 'mute_member',
  later: 'wake_later',
  recall: 'search_memory',
  history: 'read_group_history',
  context: 'search_context',
  progress: 'update_working_memory',
  search: 'web_search',
  read: 'read_source',
  paper: 'search_papers',
  experiment: 'run_experiment',
}
export function compatibility(controls) {
  const disabled = new Set(controls.disabled)
  const allowed = name => !disabled.has(name)
  const canUse = op =>
    Object.hasOwn(action, op) &&
    allowed(action[op]) &&
    (!['image', 'send_group_message'].includes(op) || allowed('send_message'))
  function permitText(text) {
    return allowed('send_message') && (allowed('mention_member') || !/@|＠/.test(text))
  }
  function adjust(update) {
    if (!disabled.size) return update
    // An explicit tool batch needs a result for denied entries too. The
    // executor checks canUse for every request before calling the engine.
    if (update.action !== 'tool' && Array.isArray(update.changes))
      // A rejected public post must not be paired with a false private confirmation.
      update.changes = update.changes.filter(x => x?.op === 'send_group_message' || canUse(x?.op))
    if (!allowed('write_memory')) delete update.remember
    if (!allowed('update_identity')) delete update.self
    if (!allowed('update_relationship')) {
      delete update.impression
      delete update.with
    }
    if (!permitText(update.message)) update.message = ''
    if (update.more) update.more = update.more.filter(permitText)
    if (
      !update.message &&
      !update.more?.length &&
      update.action === 'reply' &&
      !update.changes?.some?.(x => x.op === 'image')
    )
      update.action = 'listen'
    return update
  }
  return { allowed, canUse, permitText, adjust }
}
