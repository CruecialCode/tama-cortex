// What goes to the memory: a session's turns, and a copy of what the board holds that still stands, to
// be found by meaning. Both are redacted before they get here or here, and sending either again adds
// nothing.
import { createHash } from 'node:crypto'
import type { Entry } from '../cortex/entries.ts'
import { knowledgeIn } from '../cortex/knowledge.ts'
import { add, namesPrivateVault, redact, type Found } from '../ingest/redact.ts'
import type { Client, Item, Message } from './client.ts'
import type { Log } from './turns.ts'
import { postDocument, type Turn } from './types.ts'

/** The most messages Hindsight takes at once, and about the most text to put in one request. */
const MESSAGES = 500
const CHARACTERS = 2_000_000
const ITEMS = 50

const messageOf = ({ id, role, text, at, tool }: Turn): Message => ({
  id,
  role,
  content: text,
  ...(at ? { timestamp: at } : {}),
  ...(tool ? { tool_call_id: id, is_error: tool.failed } : {}),
})

/** Sends a session's turns, and says how many of them the memory didn't have, and how many it holds now. */
export async function sendLog(client: Client, log: Log): Promise<{ added: number; held: number }> {
  if (log.turns.length === 0) return { added: 0, held: 0 }
  const before = (await client.session(log.id))?.turn_count ?? 0
  const at = log.turns.findLast((turn) => turn.at !== undefined)?.at
  const metadata = { ...(log.harness ? { harness: log.harness } : {}), ...(log.model ? { model: log.model } : {}), ...(at ? { at } : {}) }
  let batch: Message[] = []
  let size = 0
  const flush = async (last: boolean) => {
    await client.append(log.id, batch, metadata, last)
    ;[batch, size] = [[], 0]
  }
  for (const turn of log.turns) {
    if (batch.length === MESSAGES || (batch.length > 0 && size + turn.text.length > CHARACTERS)) await flush(false)
    batch.push(messageOf(turn))
    size += turn.text.length
  }
  await flush(true)
  const held = (await client.session(log.id))?.turn_count ?? 0
  return { added: held - before, held }
}

/** The copy of each post that lasts and hasn't been replaced. */
export function copiesOf(entries: readonly Entry[]): { items: Item[]; redacted: Found; private: number } {
  const redacted: Found = {}
  let hidden = 0
  const items: Item[] = []
  for (const { entry, standing } of knowledgeIn(entries)) {
    if (standing === 'superseded') continue
    if (namesPrivateVault(entry.text)) {
      hidden++
      continue
    }
    const clean = redact(entry.text)
    add(redacted, clean.found)
    const { kind, workstream, agent } = entry.telemetry
    // A tag the gate would change is left out rather than sent altered.
    const tags = [`kind:${kind}`, `agent:${agent}`, ...(workstream ? [`workstream:${workstream}`] : [])].filter((tag) => redact(tag).text === tag)
    const content = clean.text.toWellFormed().trim()
    if (content) items.push({ content, document_id: postDocument(entry.id), context: kind, tags, timestamp: entry.created_at })
  }
  return { items, redacted, private: hidden }
}

export type Changes = { retain: Item[]; remove: string[]; unchanged: number }

/** What it takes to make the memory's posts those `items` are. A session's document is left alone. */
export function changesFor(items: Item[], documents: readonly { id: string; content_hash?: string | null | undefined }[]): Changes {
  const there = new Map(documents.filter((document) => document.id.startsWith('post:')).map((document) => [document.id, document.content_hash]))
  const retain = items.filter((item) => there.get(item.document_id) !== createHash('sha256').update(item.content).digest('hex'))
  const wanted = new Set(items.map((item) => item.document_id))
  return { retain, remove: [...there.keys()].filter((id) => !wanted.has(id)), unchanged: items.length - retain.length }
}

export async function sendKnowledge(client: Client, { retain, remove }: Changes): Promise<void> {
  // What no longer stands goes first: a run that stops part way leaves less that is wrong.
  for (const id of remove) await client.deleteDocument(id)
  for (let at = 0; at < retain.length; at += ITEMS) await client.retain(retain.slice(at, at + ITEMS))
}
