// One pass over a log, keeping only what a preview or a digest shows, so a log of any size fits.
import { createHash } from 'node:crypto'
import type { Harness, Kind } from '../contract/telemetry.ts'
import { eventsOf } from './read.ts'
import { namesPrivateVault, redact } from './redact.ts'
import { feelingOf, markedLines, type Feeling } from './rules.ts'

/** A digest's first and last messages from Josh, and the agent's last closing statements. */
const FIRST = 3
const LAST = 37
const CLOSINGS = 12
/** Failures of one tool in a row that say the agent is stuck on it, not that one command failed. */
export const STREAK = 3
/** Signals and marked lines kept from one session, the newest. */
const FINDINGS = 40

export type Said = { text: string; day?: string | undefined }
export type Tool = { calls: number; failed: number; streak: number; longest: number; model?: string | undefined; at?: string | undefined }
/** `at` is when it happened, as a post says it. */
export type Signal = { feeling: Feeling; quote: string; day?: string | undefined; at?: string | undefined; model?: string | undefined }
export type Marked = { kind: Kind; text: string; at?: string | undefined; model?: string | undefined }
export type Session = {
  /** The session's ID, or one made from how it begins. */
  id: string
  harness: Harness | undefined
  models: string[]
  day: string | undefined
  josh: Said[]
  /** How many messages Josh wrote: `josh` holds the first and last of them. */
  joshTotal: number
  closings: Said[]
  tools: Map<string, Tool>
  signals: Signal[]
  marked: Marked[]
  left: { elsewhere: number; vault: number; unread: number }
}

const timeOf = (at: string | undefined) => (at && !Number.isNaN(Date.parse(at)) ? new Date(at).toISOString() : undefined)
const dayOf = (at: string | undefined) => (at && !Number.isNaN(Date.parse(at)) ? new Date(at).toISOString().slice(0, 10) : undefined)
const capped = <T>(list: T[], most: number) => (list.length > most ? list.splice(0, list.length - most) : [])

/** An ID as a record can carry it: one the gate would change can't be what the session is known by. */
const sound = (id: string) => /^[A-Za-z0-9._-]{1,80}$/.test(id) && redact(id).text === id

/** Reads the log at `path`, or null for one that isn't a session log: nothing in it was anyone's words. */
export async function readSession(path: string): Promise<Session | null> {
  const session: Session = { id: '', harness: undefined, models: [], day: undefined, josh: [], joshTotal: 0, closings: [], tools: new Map(), signals: [], marked: [], left: { elsewhere: 0, vault: 0, unread: 0 } }
  const first: Said[] = []
  const seen = new Set<string>()
  let id: string | undefined
  let begins: string | undefined
  /** The model the agent last answered on, and whether it has answered at all: a reaction is to something. */
  let model: string | undefined
  let spoke = false
  let closing: Said | null = null
  /** This turn read the private vault, so what the agent says in it isn't taken. */
  let hidden = false
  /** The last time the log said: a tool's result doesn't always. */
  let last: string | undefined

  const close = () => {
    if (closing) session.closings.push(closing)
    capped(session.closings, CLOSINGS)
    closing = null
  }
  const uses = (on: string | undefined) => {
    spoke = true
    if (!on) return
    model = on
    if (!session.models.includes(on)) session.models.push(on)
  }

  for await (const event of eventsOf(path)) {
    if (event.type === 'private-session') return { ...session, id: 'private', josh: [], closings: [], signals: [], marked: [], tools: new Map(), left: { ...session.left, vault: 1 } }
    if (event.type === 'unread') session.left.unread++
    else if (event.type === 'session') {
      id ??= event.id
      session.harness ??= event.harness
    } else if (event.type === 'private') {
      hidden = true
      closing = null
    } else if (event.type === 'prompt') {
      close()
      // A hook's or another agent's message is not a new request: what the turn read, it still has.
      hidden ||= event.vault === true
      session.left.elsewhere++
    } else if (event.type === 'tool') {
      uses(event.model)
      const tool = session.tools.get(event.name) ?? { calls: 0, failed: 0, streak: 0, longest: 0 }
      session.tools.set(event.name, tool)
      tool.calls++
      tool.streak = event.failed ? tool.streak + 1 : 0
      if (event.failed) tool.failed++
      if (tool.streak > tool.longest) Object.assign(tool, { longest: tool.streak, model: event.model, at: last })
    } else {
      begins ??= `${event.type}\n${event.at}\n${event.text}`
      const day = dayOf(event.at)
      const at = timeOf(event.at)
      last = at ?? last
      session.day ??= day
      if (event.type === 'agent') uses(event.model)
      if (event.type === 'josh' && !event.midTurn) {
        close()
        hidden = false
      }
      if (namesPrivateVault(event.text) || (event.type === 'agent' && hidden)) {
        // The answer to a message about the vault is about it too.
        hidden = true
        closing = null
        session.left.vault++
      } else if (event.type === 'agent') {
        closing = { text: event.text, day }
        for (const line of markedLines(event.text)) {
          const key = `${line.kind}\n${line.text}`
          if (!seen.has(key)) session.marked.push({ ...line, model: event.model, at })
          seen.add(key)
        }
        capped(session.marked, FINDINGS)
      } else {
        session.joshTotal++
        ;(first.length < FIRST ? first : session.josh).push({ text: event.text, day })
        capped(session.josh, LAST)
        const feeling = spoke ? feelingOf(event.text) : null
        if (feeling) session.signals.push({ feeling, quote: event.text, day, at, model })
        capped(session.signals, FINDINGS)
      }
    }
  }
  close()
  if (id === undefined && begins === undefined) return null
  session.josh.unshift(...first)
  session.id = id !== undefined && sound(id) ? id : `log-${createHash('sha256').update(id ?? begins ?? '').digest('hex').slice(0, 16)}`
  return session
}
