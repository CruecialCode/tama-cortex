// The boundary between a cortex and its memory, a Hindsight server on the same machine. The memory holds
// what was said: each session's turns, redacted, and a copy of the cortex's knowledge to recall by
// meaning. The board holds what is held true about it: who said it, who checked it, what replaced it, and
// what is left to do. So the board is never read from the memory. What a recall finds is looked up on
// the board before it's shown, and a cortex works in full with no memory running.
import type { Knowledge } from '../cortex/types.ts'

/** Where the memory is. The key is sent to this machine alone, or over https. */
export type Place = { url: string; key: string; bank: string }

/** The one bank a cortex keeps: every agent's, as the board is. */
export const BANK = 'tama-cortex'
export const DEFAULT_URL = 'http://127.0.0.1:8888'

/**
 * One thing said in a session, or one tool called, as it may be kept: through `redact()`, and never with
 * a tool's input or output. `id` is the same each time the same log is read, so sending it again adds nothing.
 */
export type Turn = {
  id: string
  role: 'user' | 'assistant' | 'tool'
  text: string
  at?: string
  tool?: { name: string; failed: boolean }
}

/** A session as the memory lists it. `id` is what a post's `context_refs` calls it, after `session:`. */
export type SessionLine = { id: string; harness: string | null; model: string | null; turns: number; at: string }

/** A turn that matched a search of what was said, best first. */
export type TurnHit = { session: string; seq: number; role: Turn['role']; at: string; snippet: string }

/** What a recalled memory came from: a post, with how it stands on the board now, or a session. */
export type Source = { kind: 'post'; id: string; standing: Knowledge['standing'] | 'gone' } | { kind: 'session'; id: string }
export type Recalled = { text: string; at: string | null; source: Source | null }

/** The document a post's copy is kept as, and the one a session's is. */
export const postDocument = (id: string): string => `post:${id}`
export const sessionDocument = (id: string): string => `session:${id}`
