// A session log as the turns the memory may keep. It goes through the reader and the gate `ingest` uses,
// and errs the same way: a session that ran in the private vault gives nothing, and a turn of one that
// named or read it is dropped whole, what was asked included. Who wrote a turn is the reader's call:
// only what a log shows a person wrote goes out as theirs. A tool is its name and whether it failed.
import { createHash } from 'node:crypto'
import { HARNESSES, ModelSlug, type Harness } from '../contract/telemetry.ts'
import { toolName } from '../ingest/posts.ts'
import { eventsOf } from '../ingest/read.ts'
import { add, namesPrivateVault, redact, type Found } from '../ingest/redact.ts'
import type { Turn } from './types.ts'

/** The most of one turn that is sent: Hindsight keeps no more of one. */
const TEXT_MAX = 100_000

export type Log = {
  /** What a post's `context_refs` calls this session: the one `ingest` gives it. */
  id: string
  harness: Harness | null
  model: string | null
  turns: Turn[]
  redacted: Found
  /** Turns left out for naming or reading a private vault path. */
  dropped: number
  /** The session ran in the private vault, and nothing of it is here. */
  private: boolean
  /** Lines too long to hold, or that are no record. */
  unread: number
}

const timeOf = (at: string | undefined) => (at && !Number.isNaN(Date.parse(at)) ? new Date(at).toISOString() : undefined)

/**
 * An ID a post and an address can both carry: one the gate would change can't be what the session is
 * known by, `search` is a route of Hindsight's, and dots alone are a step up a path.
 */
const sound = (id: string) => /^[A-Za-z0-9._-]{1,80}$/.test(id) && !/^(?:search|\.+)$/.test(id) && redact(id).text === id

/** Reads the log at `path`, or null for one that isn't a session log: nothing in it was anyone's words. */
export async function readLog(path: string): Promise<Log | null> {
  const log: Log = { id: '', harness: null, model: null, turns: [], redacted: {}, dropped: 0, private: false, unread: 0 }
  let id: string | undefined
  let begins: string | undefined
  /** The turn being read: from a prompt to the next. It is kept or dropped whole, once it's over. */
  let turn: { turns: Turn[]; redacted: Found; vault: boolean } = { turns: [], redacted: {}, vault: false }

  const close = () => {
    if (turn.vault) log.dropped += Math.max(turn.turns.length, 1)
    else {
      log.turns.push(...turn.turns)
      add(log.redacted, turn.redacted)
    }
    turn = { turns: [], redacted: {}, vault: false }
  }
  const clean = (text: string) => {
    const result = redact(text)
    add(turn.redacted, result.found)
    return result.text
  }

  for await (const event of eventsOf(path)) {
    if (event.type === 'private-session') return { ...log, id: 'private', harness: null, model: null, turns: [], redacted: {}, private: true }
    if (event.type === 'unread') log.unread++
    else if (event.type === 'session') {
      id ??= event.id
      if (event.harness && HARNESSES.includes(event.harness)) log.harness ??= event.harness
    } else if (event.type === 'private') turn.vault = true
    else if (event.type === 'prompt') {
      // A hook's or another agent's message is not a new request: what the turn read, it still has.
      if (!turn.vault) close()
      if (event.vault) turn.vault = true
    } else {
      if (event.type !== 'tool') {
        begins ??= `${event.type}\n${event.at}\n${event.text}`
        // Josh's next message starts a turn, unless it came while the agent was still at the last.
        if (event.type === 'josh' && !event.midTurn) close()
        if (namesPrivateVault(event.text)) turn.vault = true
      }
      if (event.type !== 'josh' && event.model && ModelSlug.safeParse(event.model).success && redact(event.model).text === event.model) log.model = event.model
      // Redacted whole, and only then cut: half a key is a shape no pattern knows.
      const text = event.type === 'tool' ? `${clean(toolName(event.name))} ${event.failed ? 'failed' : 'ok'}` : clean(event.text).slice(0, TEXT_MAX).toWellFormed()
      if (text.trim() === '') continue
      const at = timeOf(event.at)
      turn.turns.push({
        id: event.id,
        role: event.type === 'josh' ? 'user' : event.type === 'agent' ? 'assistant' : 'tool',
        text,
        ...(at ? { at } : {}),
        ...(event.type === 'tool' ? { tool: { name: toolName(redact(event.name).text), failed: event.failed } } : {}),
      })
    }
  }
  close()
  if (id === undefined && begins === undefined) return null
  log.id = id !== undefined && sound(id) ? id : `log-${createHash('sha256').update(id ?? begins ?? '').digest('hex').slice(0, 16)}`
  return log
}
