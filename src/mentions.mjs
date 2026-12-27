// Keep the server's delivery decisions and the UI's highlights identical.
// Longest match wins. A Latin name may touch Chinese text but not an email suffix.
export function mentionParts(text, people) {
  const tags = people
    .filter(p => p?.name)
    .slice()
    .sort((a, b) => b.name.length - a.name.length)
  const parts = []
  let last = 0
  for (const m of text.matchAll(/[@＠]/gu)) {
    const i = m.index
    if (i < last || (i && /[a-zA-Z0-9._%+-]/.test(text[i - 1]) && !parts.some(p => p.id && i === last)))
      continue
    const after = text.slice(i + 1, i + 26).toLowerCase()
    const who = tags.find(
      p =>
        after.startsWith(p.name.toLowerCase()) &&
        !(/[a-zA-Z0-9_-]$/.test(p.name) && /[a-zA-Z0-9_-]/.test(after[p.name.length] || '')),
    )
    if (!who) continue
    if (i > last) parts.push({ text: text.slice(last, i) })
    last = i + 1 + who.name.length
    parts.push({ id: who.id, text: text.slice(i, last) })
  }
  if (last < text.length) parts.push({ text: text.slice(last) })
  return parts
}
export const mentionIds = (text, people) => [
  ...new Set(
    mentionParts(text, people)
      .map(p => p.id)
      .filter(Boolean),
  ),
]
