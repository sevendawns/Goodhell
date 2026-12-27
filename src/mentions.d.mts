type Tag = { id: string; name: string }
export function mentionParts(text: string, people: Tag[]): { text: string; id?: string }[]
export function mentionIds(text: string, people: Tag[]): string[]
