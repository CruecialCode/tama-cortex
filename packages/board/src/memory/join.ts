// What the memory finds, joined with what the board holds. A post is never shown from its copy: it is
// looked up, and shown as it stands now, or named as replaced or gone. What was said in a session is
// shown as said, with the posts that cite it.
import type { Entry } from '../cortex/entries.ts'
import { knowledgeIn } from '../cortex/knowledge.ts'
import { oneLine } from '../cortex/markdown.ts'
import type { Knowledge } from '../cortex/types.ts'
import type { ServerMemory } from './client.ts'
import type { Recalled, Source } from './types.ts'

export type Citing = { id: string; kind: string; standing: Knowledge['standing'] | null; by: string | null; entry: Entry }

/** A post that matched and isn't shown as true: what replaced it, when something did. */
export type Left = { id: string; standing: 'superseded' | 'gone'; by: string | null }

export function board(entries: readonly Entry[]) {
  const known = new Map(knowledgeIn(entries).map((one) => [one.entry.id, one]))
  const citing = new Map<string, Citing[]>()
  for (const entry of entries)
    for (const ref of entry.telemetry?.context_refs ?? []) {
      if (!ref.startsWith('session:')) continue
      const lasting = known.get(entry.id)
      const one = { id: entry.id, kind: entry.telemetry!.kind, standing: lasting?.standing ?? null, by: lasting?.superseded_by?.id ?? null, entry }
      citing.set(ref.slice(8), [...(citing.get(ref.slice(8)) ?? []), one])
    }
  return {
    post: (id: string) => known.get(id),
    /** The posts that cite a session, oldest first. */
    citing: (session: string): Citing[] => citing.get(session) ?? [],
  }
}
export type Board = ReturnType<typeof board>

export function sourceOf(document: string | null | undefined, held: Board | null): Source | null {
  const [, kind, id] = /^(post|session):(.+)$/.exec(document ?? '') ?? []
  if (id === undefined) return null
  // The name is the server's to give: what can't be seen is taken out of it, as out of what it says.
  if (kind === 'session') return { kind: 'session', id: oneLine(id, 80) }
  return { kind: 'post', id: oneLine(id, 80), standing: held?.post(id)?.standing ?? 'gone' }
}

/** A session's saved text, a line of JSON a turn, as who said what. A piece of one may start mid-line. */
export function transcript(text: string): string {
  return text
    .split('\n')
    .flatMap((line) => {
      try {
        const { role, content } = JSON.parse(line) as { role?: unknown; content?: unknown }
        if (typeof role === 'string' && typeof content === 'string') return role === 'system' ? [] : [`${role}: ${content}`]
      } catch {
        // Not a line of the transcript: it is shown as it is.
      }
      return [line]
    })
    .join(' / ')
}

export type Joined = {
  results: Recalled[]
  left: Left[]
  /** Posts that matched while the board couldn't say whether they hold. */
  unchecked: number
}

/** `memories`, best first, each with the source it came from. One that names no source isn't shown. */
export function join(memories: readonly ServerMemory[], held: Board | null): Joined {
  const joined: Joined = { results: [], left: [], unchecked: 0 }
  const seen = new Set<string>()
  for (const memory of memories) {
    const source = sourceOf(memory.document_id, held)
    if (source === null) continue
    const text = source.kind === 'session' ? oneLine(transcript(memory.text), 300) : ''
    const key = `${source.kind}:${source.id}:${text}`
    if (seen.has(key)) continue
    seen.add(key)
    if (source.kind === 'session') joined.results.push({ text, at: memory.mentioned_at ?? null, source })
    else if (held === null) joined.unchecked++
    else {
      const post = held.post(source.id)
      if (!post) joined.left.push({ id: source.id, standing: 'gone', by: null })
      else if (post.standing === 'superseded') joined.left.push({ id: source.id, standing: 'superseded', by: post.superseded_by?.id ?? null })
      else joined.results.push({ text: oneLine(post.entry.text, 300), at: post.entry.created_at, source })
    }
  }
  return joined
}
