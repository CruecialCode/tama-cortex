// What would be posted, from either way in: what rules found in a session, or what an agent distilled
// into a file. Both go through `gate()` last, and both get an identity from the session and what they
// say, so posting one again adds nothing.
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { isFlagKind, isKnowledgeKind, ModelSlug, Telemetry } from '../contract/telemetry.ts'
import { oneLine } from '../cortex/markdown.ts'
import { MESSAGE_TEXT_MAX } from '../contract/schemas.ts'
import { add, namesPrivateVault, redact, said, type Found } from './redact.ts'
import { STREAK, type Session } from './session.ts'

/** The most of anything quoted from a session. */
export const QUOTE_MAX = 200
/** An agent's marked line is its own words, and may run longer than a quote of someone else's. */
const MARKED_MAX = 2_000

export type Post = {
  text: string
  telemetry: Telemetry
  /** What the gate took out of it, and of the message it quotes. */
  redacted: Found
  /** The post it answers in that post's thread: a stance, a resolution, or a flag, as `log` puts them. */
  re?: string | undefined
  /** Its line in the file, to name it by. */
  line?: number
}
export type Drafts = {
  posts: Post[]
  /** How many were dropped whole for naming a private vault path. */
  private: number
  /** Why some of what was found can't be posted. */
  skipped: string[]
}

/**
 * Who a post is from, past what a line itself says. A flag outranks a log. The environment is whoever
 * runs ingest: it names the agent, and only for a signals file, which that agent wrote, the rest too.
 */
export type Who = { flags: Fields; environment: Fields; context: string[] }
type Fields = { agent?: string | undefined; model?: string | undefined; harness?: string | undefined; workstream?: string | undefined }

/** `post` as it may leave this machine: every text of it redacted, or `private` when it must not go at all. */
function gate(text: string, fields: Record<string, unknown>, redacted: Found): { post: Post } | { private: true } | { field: string; why: string } {
  const texts = [text, ...Object.values(fields).flat()].filter((value) => typeof value === 'string')
  if (texts.some(namesPrivateVault)) return { private: true }
  const found: Found = { ...redacted }
  const changed = new Set<string>()
  const clean = (field: string, value: unknown): unknown => {
    if (typeof value !== 'string') return value
    const result = redact(value)
    if (result.text !== value) changed.add(field)
    add(found, result.found)
    return result.text
  }
  const telemetry = Object.fromEntries(
    Object.entries(fields)
      .filter(([, value]) => value !== undefined)
      .map(([field, value]) => [field, Array.isArray(value) ? value.map((one) => clean(field, one)) : clean(field, value)]),
  )
  const body = clean('text', text) as string
  const parsed = Telemetry.safeParse(telemetry)
  if (!parsed.success) {
    const [issue] = parsed.error.issues
    // Zod's own words for a field that isn't one repeat its name, which may be anything.
    if (issue!.code === 'unrecognized_keys') return { field: '', why: 'it has a field that is neither text nor telemetry' }
    const field = String(issue!.path[0] ?? '')
    return { field, why: changed.has(field) ? 'it holds what looks like a secret' : redact(issue!.message).text }
  }
  // Any text passes for an ID, so a redacted one has to be refused here rather than point at nothing.
  if (changed.has('ref_id')) return { field: 'ref_id', why: 'it holds what looks like a secret' }
  // A person's post outranks an agent's, so no agent may write one for them.
  if (parsed.data.harness === 'human') return { field: 'harness', why: 'ingest posts what agents say, never as a person: they post with cortex log' }
  // What `log` refuses too: the fields allow it, and a reader would take it for something else.
  const { kind, status, stance, remember_for_later } = parsed.data
  if (kind === 'scoreboard' && status === undefined) return { field: 'status', why: 'a scoreboard says where the goal stands: on-track, at-risk, failing, blocked, or done' }
  if (stance === 'supersedes' && !isKnowledgeKind(kind) && !remember_for_later) return { field: 'stance', why: `what replaces a post has to last, and a ${kind} doesn't: give the replaced post's kind, or remember_for_later` }
  if (body.length > MESSAGE_TEXT_MAX) return { field: 'text', why: `it is over ${MESSAGE_TEXT_MAX} characters` }
  const answers = parsed.data.stance !== undefined || parsed.data.resolution !== undefined || isFlagKind(parsed.data.kind)
  return { post: { text: body, telemetry: parsed.data, redacted: found, re: answers ? parsed.data.ref_id : undefined } }
}

/** The session's ID as `context_refs` holds it, never the path of its log. */
export const sessionRef = (id: string): string => `session:${id}`

/**
 * What makes two posts the same one: the session they're from, or their agent when they name none,
 * and what they say. It is the post's idempotency key, and finds it on the board whoever posted it.
 */
export function keyOf(text: string, telemetry: Telemetry): string {
  const { agent, kind, ref_id, stance, resolution, target_agent, target_model, context_refs } = telemetry
  const from = context_refs?.find((ref) => ref.startsWith('session:')) ?? `agent:${agent}`
  // A log that grew counts a tool's failures higher: it is still the one struggle with that tool.
  const about = kind === 'model-struggle' ? (STRUGGLE.exec(text)?.[1] ?? text) : text
  return `ingest:${createHash('sha256').update(JSON.stringify([from, kind, about, ref_id, stance, resolution, target_agent, target_model])).digest('hex')}`
}

/** A struggle counted from a log, and in it, which tool. */
const STRUGGLE = /^(.{1,80}? failed) \d+ times in a row\b[^\n]*\(counted from the session log\)\.$/

const exact = (model: string | undefined) => (model !== undefined && ModelSlug.safeParse(model).success ? model : undefined)
/** A tool's name, when it is shaped like one: a log could put anything there. */
export const toolName = (name: string) => (/^[A-Za-z0-9_.:-]{1,80}$/.test(name) ? name : 'a tool')

/** What rules found in `session`, or a list of the flags it needs to say who was there. */
export function fromSession(session: Session, who: Who): Drafts | { missing: string[] } {
  const drafts: Drafts = { posts: [], private: session.left.vault, skipped: [] }
  const missing = new Set<string>()
  const draft = (text: string, model: string | undefined, fields: Record<string, unknown>, redacted: Found = {}) => {
    const telemetry = {
      agent: who.flags.agent ?? who.environment.agent,
      // The session's model and harness, never the one running ingest: a signal says where it happened.
      model: who.flags.model ?? exact(model),
      harness: who.flags.harness ?? session.harness,
      workstream: who.flags.workstream,
      context_refs: [...new Set([sessionRef(session.id), ...who.context])],
      ...fields,
    }
    const unsaid = (['agent', 'model', 'harness'] as const).filter((field) => telemetry[field] === undefined)
    for (const field of unsaid) missing.add(`--${field}`)
    if (unsaid.length > 0) return
    const result = gate(text, telemetry, redacted)
    if ('post' in result) drafts.posts.push(result.post)
    else if ('private' in result) drafts.private++
    else drafts.skipped.push(`a ${String(fields.kind)}: ${result.field ? `${result.field}: ` : ''}${result.why}`)
  }

  for (const { feeling, quote, day, at, model } of session.signals) {
    // Redacted whole, and only then cut: half a key is a shape no pattern knows.
    const clean = redact(quote)
    const text = `Josh ${feeling.did}${day ? ` on ${day}` : ''} (found by rule in a session log): "${oneLine(clean.text, QUOTE_MAX)}"`
    draft(text, model, { kind: 'josh-signal', josh_sentiment: feeling.sentiment, happened_at: at }, clean.found)
  }
  for (const [name, tool] of session.tools) {
    if (tool.longest < STREAK) continue
    const model = who.flags.model ?? exact(tool.model)
    const text = `${toolName(name)} failed ${tool.longest} times in a row${model ? ` on ${model}` : ''} in one session: ${tool.failed} of its ${tool.calls} calls failed (counted from the session log).`
    draft(text, tool.model, { kind: 'model-struggle', happened_at: tool.at })
  }
  for (const line of session.marked) {
    const clean = redact(line.text)
    draft(oneLine(clean.text, MARKED_MAX), line.model, { kind: line.kind, happened_at: line.at }, clean.found)
  }
  return missing.size > 0 ? { missing: [...missing] } : drafts
}

/** A bad line of a signals file: its number, and why, never its content. */
export class BadLine extends Error {
  constructor(line: number, why: string) {
    super(`line ${line}: ${why}`)
  }
}

const Line = z.looseObject({ text: z.string().refine((text) => text.trim() !== '') })

/** A distilled file's posts, one JSON object a line. The first bad one throws, so nothing is posted. */
export function fromFile(content: string, who: Who): Drafts {
  const drafts: Drafts = { posts: [], private: 0, skipped: [] }
  content.split('\n').forEach((raw, at) => {
    if (raw.trim() === '') return
    const number = at + 1
    let value: unknown
    try {
      value = JSON.parse(raw)
    } catch {
      throw new BadLine(number, "it isn't a JSON object")
    }
    const line = Line.safeParse(value)
    if (!line.success) throw new BadLine(number, 'it is an object with the text to post in "text", and its telemetry fields')
    const { text, ...own } = line.data as { text: string } & Record<string, unknown>
    const fallback = (field: keyof Fields) => who.flags[field] ?? who.environment[field]
    const refs = own.context_refs
    const telemetry = {
      agent: fallback('agent'),
      model: fallback('model'),
      harness: fallback('harness'),
      workstream: fallback('workstream'),
      ...own,
      ...(typeof own.ref_id === 'string' ? { ref_id: own.ref_id.replace(/^#/, '') } : {}),
      // What `--context` names goes on every line, and leads: it is where the session's ID comes from.
      ...(who.context.length > 0 && (refs === undefined || Array.isArray(refs)) ? { context_refs: [...new Set([...who.context, ...((refs as unknown[] | undefined) ?? [])])] } : {}),
    }
    const result = gate(text, telemetry, {})
    if ('post' in result) drafts.posts.push({ ...result.post, line: number })
    else if ('private' in result) drafts.private++
    else throw new BadLine(number, `${result.field ? `${result.field}: ` : ''}${result.why}`)
  })
  return drafts
}

/** What was taken out of all of `posts`. */
export const redactedIn = (posts: readonly Post[]): string => said(posts.reduce((all, post) => add(all, post.redacted), {} as Found))
