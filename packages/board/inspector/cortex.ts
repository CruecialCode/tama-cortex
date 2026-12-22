import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import type { BoardEventView, MessageView } from '@vercel/board'
import {
  audit,
  byTime,
  channelFor,
  flagsIn,
  isFlagKind,
  isTagged,
  knowledgeIn,
  modelKey,
  telemetryLabels,
  toEntry,
  type Audit,
  type Entry,
  type Flag,
  type Kind,
  type Knowledge,
  type Resolution,
  type Sentiment,
  type Status,
} from '@vercel/board/cortex'
import * as board from './board.ts'
import { said } from './words.ts'

// What a Tama Cortex's views read. The corpus is every message on the board: read once, then kept by
// the feed. Everything said about it comes from the same functions the CLI calls (`audit`, `flagsIn`,
// `knowledgeIn`, `search`), so the page and `cortex audit` can't disagree.

/** Every message the page knows of, by ID, and the versions of the removed ones, so an older read can't bring one back. */
export type Corpus = { entries: Record<string, Entry>; gone: Record<string, number> }

export const emptyCorpus: Corpus = { entries: {}, gone: {} }

const known = (corpus: Corpus, id: string): number => corpus.entries[id]?.version ?? corpus.gone[id] ?? -1

/** Takes in entries as a read answered them, the newer of each. */
export function takeEntries(corpus: Corpus, entries: readonly Entry[]): Corpus {
  const fresh = entries.filter((entry) => entry.version > known(corpus, entry.id))
  if (fresh.length === 0) return corpus
  return { ...corpus, entries: { ...corpus.entries, ...Object.fromEntries(fresh.map((entry) => [entry.id, entry])) } }
}

/** Takes in one message as the board shows it now: posted, edited, labeled, or removed. */
export function takeMessage(corpus: Corpus, message: MessageView): Corpus {
  const entry = toEntry(message)
  if (entry) return takeEntries(corpus, [entry])
  const entries = { ...corpus.entries }
  delete entries[message.id]
  return { entries, gone: { ...corpus.gone, [message.id]: message.version } }
}

/** A live event, as it changes the corpus. */
export function takeEvent(corpus: Corpus, event: BoardEventView): Corpus {
  if (event.type === 'channel.renamed') {
    const { from, to } = event.payload
    return { ...corpus, entries: Object.fromEntries(Object.entries(corpus.entries).map(([id, entry]) => [id, entry.channel === from ? { ...entry, channel: to } : entry])) }
  }
  return event.message ? takeMessage(corpus, event.message) : corpus
}

/** The corpus with what the brain says of it, as of `now`. */
export type Cortex = {
  /** Oldest first. */
  entries: Entry[]
  byId: ReadonlyMap<string, Entry>
  audit: Audit
  /** Each flag, by the ID of the post that raised it. */
  flags: ReadonlyMap<string, Flag>
  /** Each lasting post, by its ID, with what later posts made of it. */
  knowledge: ReadonlyMap<string, Knowledge>
}

export function derive(corpus: Corpus, now: Date): Cortex {
  const entries = Object.values(corpus.entries).sort(byTime)
  return {
    entries,
    byId: new Map(entries.map((entry) => [entry.id, entry])),
    audit: audit(entries, { now }),
    flags: new Map(flagsIn(entries).map((flag) => [flag.entry.id, flag])),
    knowledge: new Map(knowledgeIn(entries).map((one) => [one.entry.id, one])),
  }
}

/** The cortex as the page has it, for every view and row on it. */
export type CortexPage = Cortex & {
  /** Whether the whole board has been read: until then, what's counted is part of it. */
  loaded: boolean
  /** What the board answered instead of its messages, when it refused. */
  error: string | null
  /** Whether the page posts as you rather than a profile: what you post then says it's by a person. */
  asYourself: boolean
}

/** Null on a board that isn't a cortex, which every row and view takes as: the page as it always was. */
export const CortexContext = createContext<CortexPage | null>(null)
export const useCortex = () => useContext(CortexContext)

/** The page's cortex, or null while the board isn't one: `on` is `isCortex` of its channels. */
export function useCorpus(on: boolean, asYourself: boolean, now: number): CortexPage | null {
  const [corpus, setCorpus] = useState(emptyCorpus)
  const [read, setRead] = useState<{ loaded: boolean; error: string | null }>({ loaded: false, error: null })
  useEffect(() => {
    if (!on) return
    let current = true
    // Heard from before the read, so nothing posted while it's on its way is missed: versions settle which is newer.
    const stop = board.onLive((event) => setCorpus((corpus) => takeEvent(corpus, event)))
    board.readCorpus().then(
      (entries) => {
        if (!current) return
        setCorpus((corpus) => takeEntries(corpus, entries))
        setRead({ loaded: true, error: null })
      },
      (error: unknown) => current && setRead({ loaded: true, error: said(error) }),
    )
    return () => {
      current = false
      stop()
    }
  }, [on])
  // Ages move an alert in or out, so they're counted again each minute, not on every tick.
  const minute = Math.floor(now / 60_000)
  const derived = useMemo(() => (on ? derive(corpus, new Date(now)) : null), [on, corpus, minute])
  return useMemo(() => (derived ? { ...derived, ...read, asYourself } : null), [derived, read, asYourself])
}

// --- models -----------------------------------------------------------------------------

/** Every way the corpus spells a model: what a board is asked for to find all of its posts. */
export const slugsOf = (entries: readonly Entry[], key: string): string[] => [...new Set(entries.filter(isTagged).flatMap((entry) => (modelKey(entry.telemetry.model) === key ? [entry.telemetry.model] : [])))].sort()

/** The threads a model wrote in, by their roots. */
export const threadsBy = (entries: readonly Entry[], key: string): Set<string> => new Set(entries.filter(isTagged).flatMap((entry) => (modelKey(entry.telemetry.model) === key ? [entry.thread] : [])))

// --- what you post ------------------------------------------------------------------------

/** What the page calls a cortex, over where it is. */
export const CORTEX_NAME = 'Tama Cortex'

/** The name a person's posts go by on a cortex. */
export const PERSON = 'josh'

/** What you say about a post as you write it. Empty strings are what you left unsaid. */
export type Said = {
  kind: Kind
  sentiment: Sentiment | ''
  workstream: string
  status: Status | ''
  /** Whom a critique, complaint, or drift flag is about, where no post says it. */
  target: string
}

/** A post of yours starts as a signal, which a brief keeps telling agents. A reply or a task doesn't: it's about the work in front of it. */
export const unsaid = (workstream = '', kind: Kind = 'josh-signal'): Said => ({ kind, sentiment: '', workstream, status: '', target: '' })

/**
 * The labels a post of yours carries: a person, with the harness and model that say so. `about` is the
 * thread it replies in, which a flag written there is about. It throws for what a cortex won't take,
 * such as a flag about nothing.
 */
export function personLabels(said: Said, about?: string): Record<string, string> {
  // As `cortex log` has it: a scoreboard that gives no status says nothing of where its goal stands.
  if (said.kind === 'scoreboard' && !said.status) throw new Error('Say where the goal stands: pick a status')
  const flag = isFlagKind(said.kind)
  return telemetryLabels({
    agent: PERSON,
    model: 'human',
    harness: 'human',
    kind: said.kind,
    ...(said.sentiment ? { josh_sentiment: said.sentiment } : {}),
    ...(said.workstream ? { workstream: said.workstream } : {}),
    ...(said.status && said.kind === 'scoreboard' ? { status: said.status } : {}),
    ...(flag && said.target ? { target_agent: said.target } : {}),
    ...(flag && about !== undefined ? { ref_id: about } : {}),
  })
}

/** The labels of a post that closes a flag. */
export const closingLabels = (flag: Flag, resolution: Resolution): Record<string, string> =>
  telemetryLabels({
    agent: PERSON,
    model: 'human',
    harness: 'human',
    kind: 'update',
    resolution,
    ref_id: flag.entry.id,
    ...(flag.entry.telemetry.workstream ? { workstream: flag.entry.telemetry.workstream } : {}),
  })

/** Where a post of yours goes when the view you write it on isn't a channel: where its kind belongs. */
export const placeFor = (said: Pick<Said, 'kind' | 'workstream'>): string => channelFor({ kind: said.kind, agent: PERSON, ...(said.workstream ? { workstream: said.workstream } : {}) })

/** The workstreams the board has: its `work/` channels, and any a post names. */
export const workstreamsOf = (channels: readonly string[], entries: readonly Entry[]): string[] =>
  [...new Set([...channels.flatMap((channel) => (channel.startsWith('work/') ? [channel.slice(5)] : [])), ...entries.flatMap((entry) => entry.telemetry?.workstream ?? [])])].sort()
