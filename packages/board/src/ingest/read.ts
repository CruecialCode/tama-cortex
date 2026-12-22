// A session log as a stream of the few things worth taking from it: what Josh said, what the agent
// said, and which tools failed. Each log marks who wrote what in fields of its own, and where those
// fields don't settle that a person wrote something, it isn't a person's. A tool's input and output
// are never taken; an input is only looked at for a path into the private vault.
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { listsPrivateNote, namesPrivateVault, namesWithinVault } from './redact.ts'

export type Event =
  /** Josh's own words. `midTurn` ones came while the agent was still working. */
  | { type: 'josh'; id: string; text: string; at?: string | undefined; midTurn?: boolean }
  | { type: 'agent'; id: string; text: string; model?: string | undefined; at?: string | undefined }
  /** A prompt that wasn't Josh's: it ends the agent's turn, and nothing is taken from it. `vault`: it was given a private path. */
  | { type: 'prompt'; vault?: boolean }
  | { type: 'tool'; id: string; name: string; failed: boolean; model?: string | undefined; at?: string | undefined }
  /** A tool went into the private vault: nothing the agent says in this turn is taken. */
  | { type: 'private' }
  | { type: 'session'; id?: string | undefined; harness?: 'claude-code' | 'codex' | 't3-code' | undefined }
  /** The session itself ran in the private vault: nothing at all is taken. */
  | { type: 'private-session' }
  /** A line too long to hold, or that is no record. */
  | { type: 'unread' }

/** A line past this is a file or an image a tool carried, never something said. */
const LINE_MAX = 32 * 1024 * 1024

/** The file's lines, one at a time, whatever its size. A line past `LINE_MAX` comes as null. */
export async function* linesOf(path: string): AsyncGenerator<string | null> {
  let parts: Buffer[] = []
  let length = 0
  let dropped = false
  const take = (piece: Buffer) => {
    length += piece.length
    if (length > LINE_MAX) ((parts = []), (dropped = true))
    else parts.push(piece)
  }
  const line = () => {
    const whole = dropped ? null : Buffer.concat(parts).toString('utf8')
    ;[parts, length, dropped] = [[], 0, false]
    return whole
  }
  // Split on the newline byte alone: JSON may hold U+2028 as it is, which `readline` would break at.
  for await (const chunk of createReadStream(path) as AsyncIterable<Buffer>) {
    let from = 0
    for (let at = chunk.indexOf(10); at !== -1; at = chunk.indexOf(10, from)) {
      take(chunk.subarray(from, at))
      yield line()
      from = at + 1
    }
    take(chunk.subarray(from))
  }
  if (length > 0) yield line()
}

type Fields = Record<string, unknown>
const fields = (value: unknown): Fields => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : {})
const list = (value: unknown): Fields[] => (Array.isArray(value) ? value.map(fields) : [])
const word = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined)

/** T3 Code's note on a message an agent sent, wherever in it that message begins. */
const RELAYED = /^\[T3 Code:[^\]\n]*\bnot (?:from )?the user\b/m

/** How a message opens when a harness, a hook, or another agent wrote it and put it where a person's goes. */
const HARNESS = /^(?:<|\[T3 Code\b|\[Request interrupted|\[SYSTEM\b|Another Claude session|This session is being continued|Base directory for this skill|Caveat:|Stop hook feedback|# AGENTS\.md)/i

/** A block between a tag and its close, or to the end of a message that never closes it. */
const block = (tags: string) => new RegExp(`<(${tags})\\b[^>]*>[\\s\\S]*?(?:</\\1\\b[^>]*>|$)`, 'gi')
const REMINDER = block('system-reminder')
const PASTED = block('pasted[_-](?:content|text)')

/**
 * What of a message is its writer's own: without the reminders a harness adds to it, what was pasted
 * or quoted into it, and code. Null when nothing is left, or when a harness or an agent wrote it. A
 * message that names the private vault anywhere in it, a paste included, keeps that part, so that
 * whoever reads it drops it whole.
 */
export function ownWords(text: string): string | null {
  const written = text.replace(REMINDER, ' ')
  const own = written
    .replace(PASTED, ' ')
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/^[ \t]*>.*$/gm, ' ')
    .replace(/\[(?:Image|Pasted text)[^\]\n]*\]/g, ' ')
    .trim()
  if (own === '' || HARNESS.test(own) || RELAYED.test(own)) return null
  return namesPrivateVault(written) ? written.trim() : own
}

/** The text of a message's content: a string, or its text blocks. */
const textOf = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : list(content)
        .flatMap((block) => (typeof block.text === 'string' && /^(?:text|input_text|output_text|Text)$/.test(String(block.type)) ? [block.text] : []))
        .join('\n')

/** What a tool was given to write, which says nothing of where it went. A sub-agent's `prompt` does. */
const WRITTEN = new Set(['content', 'new_string', 'old_string', 'new_source'])

/** Whether a tool's input, given where it ran, points into the private vault. It is read for that alone, and never taken. */
function inVault(value: unknown, cwd: unknown = ''): boolean {
  if (value === undefined) return false
  const given = JSON.stringify(value, (name, inner: unknown) => (WRITTEN.has(name) ? undefined : inner))
  // Inside a vault, or beside one by name, a path need not say `vault`: `cd vault && cat "11 Health/a.md"`.
  return namesPrivateVault(given) || (/\bvault\b/i.test(`${String(cwd)} ${given}`) && namesWithinVault(given))
}

/** Whether what a tool gave back lists a private note: a search of the folder above reads it without naming it. */
const listed = (output: unknown): boolean => listsPrivateNote(typeof output === 'string' ? output : textOf(output))

/** Entry points where a person types the prompt. A script's or an SDK's is anyone's. */
const TYPED = new Set(['cli', 't3-code', 'claude-vscode'])

/** Whether Claude Code's own fields say a person wrote this. */
function byPerson(record: Fields, origin: unknown): boolean {
  if (record.isSidechain === true || record.isMeta === true || record.isCompactSummary === true || record.isVisibleInTranscriptOnly === true) return false
  if (origin !== undefined && origin !== 'human') return false
  if (record.turnOrigin !== undefined && record.turnOrigin !== 'human' && record.turnOrigin !== 'sdk') return false
  if (record.promptSource === 'system') return false
  return origin === 'human' || TYPED.has(String(record.entrypoint))
}

/** Reads one log, of Claude Code, Codex, or plain `{ role, text }` lines, each line telling which it is. */
export async function* eventsOf(path: string): AsyncGenerator<Event> {
  /** Claude Code's tool calls by ID, to name the one a result answers. */
  const calls = new Map<string, { name: string; model: string | undefined }>()
  /** Messages queued mid-turn, which may be written again as they're sent. */
  const queued = new Set<string>()
  const codex = { seen: false, typed: false, model: undefined as string | undefined, cwd: undefined as string | undefined }

  let number = 0

  for await (const line of linesOf(path)) {
    number++
    if (line === null) yield { type: 'unread' }
    if (!line?.trim()) continue
    let record: Fields
    try {
      record = fields(JSON.parse(line))
    } catch {
      yield { type: 'unread' }
      continue
    }
    const at = word(record.timestamp) ?? word(record.at)
    // An event's ID, the same each time this log is read: its record's own, or else its line's place and
    // text. Hashed, since a log can put anything there.
    let part = 0
    const id = () => createHash('sha256').update(`${word(record.uuid) ?? `${number}\n${line}`}\n${part++}`).digest('hex').slice(0, 32)

    if (typeof record.payload === 'object' && record.payload !== null) {
      const payload = fields(record.payload)
      // A fork's file holds its parent's meta after its own: the first is this session's.
      if (record.type === 'session_meta' && !codex.seen) {
        codex.seen = true
        const subagent = fields(payload.source).subagent !== undefined || payload.thread_source === 'subagent'
        codex.typed = !subagent && (payload.source === 'cli' || payload.source === 'vscode')
        yield { type: 'session', id: word(payload.id) ?? word(payload.session_id), harness: payload.originator === 'T3 Code' ? 't3-code' : 'codex' }
        codex.cwd = word(payload.cwd)
        if (word(payload.cwd) && namesPrivateVault(`${payload.cwd}/`)) yield { type: 'private-session' }
      }
      if (record.type === 'turn_context') {
        codex.model = word(payload.model) ?? codex.model
        codex.cwd = word(payload.cwd) ?? codex.cwd
      }
      if (record.type === 'response_item' && (inVault(payload.input ?? payload.arguments, codex.cwd) || listed(payload.output))) yield { type: 'private' }
      if (record.type !== 'event_msg') continue
      const item = fields(payload.item)
      const kind = payload.type === 'item_completed' ? item.type : payload.type
      if (kind === 'UserMessage' || kind === 'user_message') {
        const own = codex.typed ? ownWords(kind === 'UserMessage' ? textOf(item.content) : String(payload.message ?? '')) : null
        if (own === null) yield { type: 'prompt', vault: namesPrivateVault((kind === 'UserMessage' ? textOf(item.content) : String(payload.message ?? '')).replace(REMINDER, ' ')) }
        else yield { type: 'josh', id: id(), text: own, at }
      } else if (kind === 'AgentMessage' || kind === 'agent_message') {
        const text = kind === 'AgentMessage' ? textOf(item.content) : String(payload.message ?? '')
        if (text.trim()) yield { type: 'agent', id: id(), text, model: codex.model, at }
      } else if (kind === 'CommandExecution' || kind === 'McpToolCall' || kind === 'FileChange') {
        // A file change's paths are its keys, and its values what was written.
        const gave = item.aggregated_output ?? fields(item.result).content
        if (inVault([item.command, item.arguments, Object.keys(fields(item.changes)), item.cwd], codex.cwd) || listed(gave)) yield { type: 'private' }
        if (item.status !== 'completed' && item.status !== 'failed') continue
        const name = kind === 'CommandExecution' ? 'shell' : kind === 'FileChange' ? 'apply_patch' : [word(item.server), word(item.tool)].filter(Boolean).join('.') || 'mcp'
        yield { type: 'tool', id: id(), name, failed: item.status === 'failed', model: codex.model, at }
      }
      continue
    }

    const message = fields(record.message)
    if (typeof record.role === 'string' && typeof record.text === 'string' && record.message === undefined) {
      const role = record.role.toLowerCase()
      if (role === 'user' || role === 'human' || role === 'josh') {
        const own = ownWords(record.text)
        yield own === null ? { type: 'prompt' } : { type: 'josh', id: id(), text: own, at }
      } else if ((role === 'assistant' || role === 'agent') && record.text.trim()) yield { type: 'agent', id: id(), text: record.text, model: word(record.model), at }
      continue
    }

    if (word(record.sessionId)) yield { type: 'session', id: word(record.sessionId), ...(record.entrypoint !== undefined ? { harness: record.entrypoint === 't3-code' ? 't3-code' : 'claude-code' } : {}) }
    if (word(record.cwd) && namesPrivateVault(`${record.cwd}/`)) yield { type: 'private-session' }
    if (record.type === 'attachment') {
      const attachment = fields(record.attachment)
      // A file the person pointed at is read into the session by the harness, with no tool call.
      if (inVault([attachment.filename, attachment.path, attachment.displayPath], record.cwd)) yield { type: 'private' }
      if (attachment.type !== 'queued_command' || attachment.commandMode !== 'prompt' || attachment.isMeta === true) continue
      const own = byPerson(record, fields(attachment.origin).kind) ? ownWords(textOf(attachment.prompt)) : null
      if (own === null) continue
      queued.add(own)
      yield { type: 'josh', id: id(), text: own, at, midTurn: true }
    } else if (record.type === 'assistant') {
      if (record.isSidechain === true || record.isApiErrorMessage === true) continue
      const model = message.model === '<synthetic>' ? undefined : word(message.model)
      for (const block of list(message.content)) {
        if (block.type === 'text' && word(block.text)?.trim()) yield { type: 'agent', id: id(), text: block.text as string, model, at }
        if (block.type !== 'tool_use') continue
        calls.set(String(block.id), { name: String(block.name), model })
        if (inVault(block.input, record.cwd)) yield { type: 'private' }
      }
    } else if (record.type === 'user') {
      const results = list(message.content).filter((block) => block.type === 'tool_result')
      // What the person refused to let run didn't fail.
      const refused = fields(record.permissionDecision).decision === 'reject'
      for (const result of results) {
        if (listed(result.content)) yield { type: 'private' }
        const call = calls.get(String(result.tool_use_id))
        calls.delete(String(result.tool_use_id))
        if (call && !refused && record.isSidechain !== true) yield { type: 'tool', id: id(), name: call.name, failed: result.is_error === true, model: call.model, at }
      }
      if (results.length > 0 || record.toolUseResult !== undefined || record.sourceToolUseID !== undefined || record.isMeta === true || record.isSidechain === true) continue
      const own = byPerson(record, fields(record.origin).kind) ? ownWords(textOf(message.content)) : null
      // A compaction's summary, a command, or a relayed message can carry a private path into what follows.
      if (own === null) yield { type: 'prompt', vault: namesPrivateVault(textOf(message.content).replace(REMINDER, ' ')) }
      else if (!queued.delete(own)) yield { type: 'josh', id: id(), text: own, at }
    }
  }
}
