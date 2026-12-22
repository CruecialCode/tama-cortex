// The corpus: every message on a cortex, each with its telemetry read out of its labels. Brief, audit,
// and search are pure functions over it, so anything they say can be traced to the posts it came from
// and worked out again.
import type { ChannelView, MessagesPage, MessageView } from '../api/routes.ts'
import type { TaskState } from '../contract/schemas.ts'
import { telemetryOf, type Telemetry } from '../contract/telemetry.ts'

export type Entry = {
  id: string
  /** Its thread's root: its own ID when it is one. */
  thread: string
  channel: string
  text: string
  /** When what it says happened: when it was posted, or earlier, for a post that tells of an older session. */
  created_at: string
  /** Of two reads of one entry, the one with the higher version is newer. */
  version: number
  /** Who the board says wrote it: `local:user:josh+cipher`. */
  actor: string
  /** What it says about itself, or null when it is untagged. */
  telemetry: Telemetry | null
  /** On a root that is one of the board's own tasks: its state, and the actor that holds it. */
  task: { state: TaskState; held_by: string | null } | null
}
export type TaggedEntry = Entry & { telemetry: Telemetry }
export const isTagged = (entry: Entry): entry is TaggedEntry => entry.telemetry !== null

/** A message as an entry, or null for one that was deleted. */
export function toEntry(message: MessageView): Entry | null {
  if (message.deleted) return null
  const { id, re, channel, text, createdAt, version, by, labels, task } = message
  const telemetry = telemetryOf(labels)
  // Never later than it was posted: nothing makes itself the newest word.
  const happened = telemetry?.happened_at === undefined ? createdAt : new Date(telemetry.happened_at).toISOString()
  return { id, thread: re ?? id, channel, text, created_at: happened < createdAt ? happened : createdAt, version, actor: by.actor, telemetry, task: task ? { state: task.state, held_by: task.claim?.actor ?? null } : null }
}

/** Oldest first. IDs on a local board count up, so they settle posts of the same millisecond. */
export const byTime = (a: Entry, b: Entry): number => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id.localeCompare(b.id, 'en', { numeric: true }))

/** What reading the corpus takes of a handle: `board()`'s has both. */
export type CorpusHandle = {
  channels(query?: { limit?: number; after?: string }): Promise<{ channels: ChannelView[]; next: string | null }>
  channel(name: string): { messages(query?: { limit?: number; after?: string }): Promise<MessagesPage> }
}

const PAGE = 500
const AT_ONCE = 8

/** One channel's messages, all of them or those back to `since`. Reading on from cursor 0 is a local board's, which a cortex is. */
async function readChannel(team: CorpusHandle, path: string, since: string | undefined): Promise<MessageView[]> {
  const newest = (await team.channel(path).messages({ limit: PAGE })).messages
  if (newest.length < PAGE || (since !== undefined && newest[0]!.createdAt <= since)) return newest
  const all: MessageView[] = []
  let after = '0'
  while (true) {
    const page = await team.channel(path).messages({ limit: PAGE, after })
    all.push(...page.messages)
    if (page.messages.length < PAGE) return all
    // The page's own last message, not the board's end: more may follow it.
    after = page.messages.at(-1)!.id
  }
}

/** The corpus, oldest first: every channel, or those `only` keeps, back to `since` when it says when. */
export async function readEntries(team: CorpusHandle, options: { since?: string; only?: (channel: string) => boolean } = {}): Promise<Entry[]> {
  const paths: string[] = []
  let next: string | undefined
  do {
    const page = await team.channels({ limit: PAGE, ...(next !== undefined ? { after: next } : {}) })
    paths.push(...page.channels.map((channel) => channel.path))
    next = page.next ?? undefined
  } while (next !== undefined)
  const wanted = options.only ? paths.filter(options.only) : paths
  const read: MessageView[][] = []
  for (let at = 0; at < wanted.length; at += AT_ONCE) read.push(...(await Promise.all(wanted.slice(at, at + AT_ONCE).map((path) => readChannel(team, path, options.since)))))
  return read
    .flat()
    .flatMap((message) => toEntry(message) ?? [])
    .filter((entry) => options.since === undefined || entry.created_at >= options.since)
    .sort(byTime)
}
