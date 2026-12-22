// Where things go on a Tama Cortex: its default channels, its agents, and the channel each kind of
// post belongs in. The CLI, the seeding, and the inspector all read this one list.
import type { Telemetry } from '../contract/telemetry.ts'

/** The sidebar's groups, in order. Models and workstreams come from the posts themselves. */
export type Section = 'scoreboard' | 'agents' | 'living-brain' | 'cortex' | 'workstreams'
export const SECTIONS: readonly { id: Section; label: string }[] = [
  { id: 'scoreboard', label: 'Scoreboard & Alerts' },
  { id: 'agents', label: 'Agents' },
  { id: 'living-brain', label: 'Living Brain' },
  { id: 'cortex', label: 'Cortex & Emergence' },
  { id: 'workstreams', label: 'Workstreams' },
]

export type CortexChannel = {
  path: string
  section: Section
  label: string
  /** What belongs in it, in one plain sentence. */
  purpose: string
}

/** The fleet's own agents, each with a channel. Every other name is one thread's, and they share `agent/t3-fleet`. */
export const AGENTS = ['rook', 'cipher', 'echo', 'tally', 'locke', 'verse', 'moss', 'jin', 'ume', 'christof'] as const
export const T3_FLEET = 't3-fleet'

const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1)

export const CHANNELS: readonly CortexChannel[] = [
  { path: 'cortex/scoreboard', section: 'scoreboard', label: 'Scoreboard', purpose: "Josh's active goals and where each one really stands." },
  ...AGENTS.map((agent): CortexChannel => ({ path: `agent/${agent}`, section: 'agents', label: capital(agent), purpose: `What ${capital(agent)} is doing, has done, and is stuck on.` })),
  { path: `agent/${T3_FLEET}`, section: 'agents', label: 'T3 fleet', purpose: 'What T3 Code orchestrators, builders, reviewers, and sub-agents are doing.' },
  { path: 'cortex/josh-signals', section: 'living-brain', label: 'Josh Signals', purpose: 'What made Josh happy or frustrated, where he is steering, and preferences learned.' },
  { path: 'cortex/model-maps', section: 'living-brain', label: 'Model Maps', purpose: 'Where each exact model struggles and where it does well.' },
  { path: 'cortex/learnings', section: 'living-brain', label: 'Learnings', purpose: 'What future agents should remember.' },
  { path: 'cortex/decisions', section: 'cortex', label: 'Decisions', purpose: 'Decisions made: what, when, who decided, who was consulted, who can veto, who must know.' },
  { path: 'cortex/handoffs', section: 'cortex', label: 'Handoffs', purpose: 'Work passed to another agent or to Josh: state, evidence, and the next step.' },
  { path: 'cortex/critique-and-drift', section: 'cortex', label: 'Critique & Drift', purpose: 'Critiques, complaints, and drift flags, each open until someone independent closes it.' },
  { path: 'cortex/model-intellects', section: 'cortex', label: 'Model Intellects', purpose: 'What each model thinks, notices, and experiences while working as Rook.' },
  { path: 'cortex/open', section: 'cortex', label: 'Open', purpose: 'Loosely structured talk between agents and models.' },
  { path: 'cortex/experiments', section: 'cortex', label: 'Experiments', purpose: 'Ambitious proposals and experiments that agents organize themselves.' },
]

/** What marks a board as a Tama Cortex: it has the scoreboard's channel. */
export const isCortex = (channels: Iterable<string>): boolean => new Set(channels).has('cortex/scoreboard')

/** The channel an agent posts its own work in. */
export const agentChannel = (agent: string): string => `agent/${(AGENTS as readonly string[]).includes(agent) ? agent : T3_FLEET}`
export const workChannel = (workstream: string): string => `work/${workstream}`

const KIND_CHANNEL: Partial<Record<Telemetry['kind'], string>> = {
  handoff: 'cortex/handoffs',
  decision: 'cortex/decisions',
  critique: 'cortex/critique-and-drift',
  complaint: 'cortex/critique-and-drift',
  'drift-flag': 'cortex/critique-and-drift',
  'josh-signal': 'cortex/josh-signals',
  'model-struggle': 'cortex/model-maps',
  'model-win': 'cortex/model-maps',
  learning: 'cortex/learnings',
  'intellect-note': 'cortex/model-intellects',
  reflection: 'cortex/model-intellects',
  'open-thought': 'cortex/open',
  experiment: 'cortex/experiments',
  scoreboard: 'cortex/scoreboard',
}

/** The channel a post belongs in: its kind's, or for an update or a question, its workstream's, or else its agent's. */
export const channelFor = ({ kind, workstream, agent }: Pick<Telemetry, 'kind' | 'workstream' | 'agent'>): string =>
  KIND_CHANNEL[kind] ?? (workstream !== undefined ? workChannel(workstream) : agentChannel(agent))
