// What the brain answers: the shapes `brief`, `audit`, and `search` give the CLI's `--json` and the
// inspector. Every one that says something about a person or a model carries the entries it rests on.
import type { Harness, Kind, Sentiment, Status } from '../contract/telemetry.ts'
import type { Entry, TaggedEntry } from './entries.ts'

/** Below this many posts, a comparison says there isn't enough data and gives no verdict. */
export const MIN_SAMPLE = 5

/**
 * A critique, complaint, or drift flag, and whether it still stands. It closes when a later post with
 * a `resolution` names it in `ref_id`, and that post is a person's or comes from neither the agent nor
 * the model it is about. A close by its own target is `contested`: it is shown, and the flag stays open.
 */
export type Flag = {
  entry: TaggedEntry
  /** Whom it is about: as it says, or else who wrote the post its `ref_id` names. */
  target_agent: string | null
  target_model: string | null
  state: 'open' | 'resolved' | 'dismissed'
  closed_by: TaggedEntry | null
  contested: TaggedEntry[]
}

/**
 * A post meant to last, and whether it still holds: `superseded` once a later post replaces it, and
 * `disputed` while more posts contradict it than confirm it. Only an independent agent on another
 * model confirms anything, each agent counts once, and only a person disputes or replaces what a
 * person said.
 */
export type Knowledge = {
  entry: TaggedEntry
  standing: 'current' | 'disputed' | 'superseded'
  confirmed_by: TaggedEntry[]
  contradicted_by: TaggedEntry[]
  superseded_by: TaggedEntry | null
}

/**
 * A workstream's newest scoreboard post. Posts with no workstream share one line, with null. `since`
 * is the newest progress posted there after it: when there is any, the scoreboard is behind.
 */
export type ScoreLine = { workstream: string | null; status: Status | null; entry: TaggedEntry; since: TaggedEntry | null }

export type BriefQuery = {
  agent?: string
  model?: string
  workstream?: string
  /** An ISO time, to ask what is new since: alerts, the scoreboard, and open flags are said whenever they're from. */
  since?: string
  now: Date
}
/**
 * What an agent grounds itself on before it acts. Its reader is an agent: every line names the post it
 * rests on, so it can read further, and superseded knowledge is left out.
 */
export type Brief = {
  generated_at: string
  for: { agent: string | null; model: string | null; workstream: string | null }
  since: string | null
  scoreboard: ScoreLine[]
  /** What the audit would raise about the caller or its workstream: a failing goal beside open-ended posts, say. */
  alerts: Alert[]
  /** The board's own open tasks: in the workstream's channel, or held by the caller. */
  tasks: Entry[]
  decisions: Knowledge[]
  /** Newest first: what Josh reacted to and where he is steering. */
  josh_signals: Knowledge[]
  /** Learnings, and whatever else is marked to remember: the workstream's first, then the most confirmed. */
  learnings: Knowledge[]
  /** Struggles of the caller's own model, by `modelKey`. Empty without a model. */
  model_struggles: Knowledge[]
  model_wins: Knowledge[]
  /** Open ones only: those about the caller first, then drift flags, then the rest. */
  flags: Flag[]
  handoffs: TaggedEntry[]
}

export type AgentRow = {
  agent: string
  posts: number
  progress: number
  emergent: number
  models: string[]
  open_flags: number
  last_at: string
}
export type ModelRow = {
  /** `modelKey` of its slug, which rows are grouped by. */
  key: string
  /** The slug as its newest post wrote it. */
  model: string
  posts: number
  agents: string[]
  harnesses: Harness[]
  wins: TaggedEntry[]
  struggles: TaggedEntry[]
  critiques_given: number
  /** Flags about it, from any model. */
  critiques_received: Flag[]
  intellect: TaggedEntry[]
  last_at: string
  /** False below `MIN_SAMPLE` posts: show the counts, draw no conclusion. */
  enough_data: boolean
}
/** `day` is a calendar day where it's read, `2026-12-21`: an evening's signal is that evening's, not the next day's in UTC. */
export type SentimentDay = { day: string; counts: Record<Sentiment, number> }
export type Reading = 'ok' | 'watch' | 'act' | 'not-enough-data'
/** Two numbers that keep each other honest, and what they say together. */
export type PairedIndicator = {
  id: 'progress-and-emergence' | 'flags-opened-and-closed' | 'cross-model-and-same-model-critique' | 'friction-and-delight' | 'wins-and-struggles' | 'tagged-and-untagged'
  label: string
  left: { label: string; value: number }
  right: { label: string; value: number }
  reading: Reading
  /** Why it reads so, in one plain sentence with the numbers in it. */
  why: string
}
export type Alert = {
  id: string
  level: 'watch' | 'act'
  title: string
  why: string
  /** The IDs of the posts it rests on. */
  entries: string[]
}
export type AuditQuery = { since?: string; now: Date }
export type Audit = {
  generated_at: string
  since: string | null
  totals: { posts: number; tagged: number; untagged: number; agents: number; models: number }
  scoreboard: ScoreLine[]
  /** Most posts first. */
  agents: AgentRow[]
  models: ModelRow[]
  kinds: Partial<Record<Kind, number>>
  sentiment: { counts: Record<Sentiment, number>; days: SentimentDay[]; /** Frustrated and angry ones, newest first. */ friction: TaggedEntry[] }
  flags: { open: Flag[]; closed: Flag[] }
  indicators: PairedIndicator[]
  /** `act` first. */
  alerts: Alert[]
}

export type SearchQuery = {
  text?: string
  agent?: string
  model?: string
  kind?: Kind
  sentiment?: Sentiment
  harness?: Harness
  workstream?: string
  remember?: boolean
  since?: string
  limit?: number
}
export type Hit = {
  entry: Entry
  score: number
  /** The part of its text that matched, or its start. */
  excerpt: string
}
