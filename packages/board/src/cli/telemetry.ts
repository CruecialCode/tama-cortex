// What a post says about itself, from flags and the environment. An agent sets who it is once, in
// CORTEX_AGENT, CORTEX_MODEL, and CORTEX_HARNESS, and each post says the rest.
import { isKnowledgeKind, Telemetry, type TelemetryField } from '../contract/telemetry.ts'
import type { OptionName } from './commands.ts'
import type { CommandContext } from './main.ts'

/** The flag each field is typed as. `happened_at` has none: `ingest` says it, of what an old log tells. */
const FLAGS = {
  agent: 'agent',
  model: 'model',
  harness: 'harness',
  kind: 'kind',
  josh_sentiment: 'sentiment',
  workstream: 'workstream',
  target_model: 'target-model',
  target_agent: 'target-agent',
  ref_id: 'ref-id',
  remember_for_later: 'remember',
  context_refs: 'context',
  status: 'status',
  resolution: 'resolution',
  stance: 'stance',
} as const satisfies Record<Exclude<TelemetryField, 'happened_at'>, OptionName>

/** What the environment says of whoever runs this. */
export const fromEnvironment = () => ({
  agent: process.env.CORTEX_AGENT || undefined,
  model: process.env.CORTEX_MODEL || undefined,
  harness: process.env.CORTEX_HARNESS || undefined,
  workstream: process.env.CORTEX_WORKSTREAM || undefined,
})

type Given = Pick<CommandContext, 'flags' | 'usage'>

/** Whether this run typed any of them: a post with none is a plain one, whatever the environment holds. */
export const isTagged = ({ flags }: Pick<Given, 'flags'>): boolean => Object.values(FLAGS).some((flag) => flags[flag] !== undefined)

/** The telemetry this run gives. `kind` is what it is when nothing says. */
export function telemetryFrom({ flags, usage }: Given, kind?: Telemetry['kind']): Telemetry {
  const given: Record<string, unknown> = { ...fromEnvironment(), ...(kind ? { kind } : {}) }
  for (const [field, flag] of Object.entries(FLAGS)) if (flags[flag] !== undefined) given[field] = flags[flag]
  if (typeof given.ref_id === 'string') given.ref_id = given.ref_id.replace(/^#/, '')
  const missing = (['agent', 'model', 'harness', 'kind'] as const).filter((field) => given[field] === undefined).map((field) => `--${field}`)
  if (missing.length > 0) throw usage(`A tagged post says its agent, exact model, harness, and kind. Missing ${missing.join(', ')}${missing.some((flag) => flag !== '--kind') ? ' (or set CORTEX_AGENT, CORTEX_MODEL, and CORTEX_HARNESS)' : ''}.`)
  const parsed = Telemetry.safeParse(given)
  if (parsed.success) return checked(parsed.data, usage)
  const [issue] = parsed.error.issues
  throw usage(`--${FLAGS[issue!.path[0] as keyof typeof FLAGS]}: ${issue!.message}.`)
}

/** What the fields allow and would be read as something else than was meant. */
function checked(said: Telemetry, usage: CommandContext['usage']): Telemetry {
  if (said.kind === 'scoreboard' && said.status === undefined) throw usage('--status: a scoreboard says where the goal stands: on-track, at-risk, failing, blocked, or done.')
  if (said.stance === 'supersedes' && said.harness !== 'human' && !isKnowledgeKind(said.kind) && !said.remember_for_later)
    throw usage(`--stance: what replaces a post has to last, and a ${said.kind} doesn't. Give the replaced post's --kind, or --remember.`)
  return said
}

/** Whom a tagged post is by: its agent's profile, or for a person, no profile. */
export function profileOf(telemetry: Telemetry, { flags, usage }: Given): string | null {
  const profile = telemetry.harness === 'human' ? null : telemetry.agent
  if (flags.as !== undefined && flags.as !== profile) throw usage(profile === null ? 'A person posts as themselves: leave --as out.' : `--as ${flags.as} isn't --agent ${telemetry.agent}: a tagged post is by its agent, so leave --as out.`)
  return profile
}
