// What a post on a Tama Cortex says about itself: which agent wrote it, on which model, in which
// harness, and what kind of post it is. It travels as labels under `board.author.cortex.`, which the
// board lets only a message's author change, so no other profile can rewrite a model's own words.
// Field names are the same everywhere: here, in the labels, and in `--json`.
import { z } from 'zod'
import { AUTHOR_LABEL_PREFIX, LABEL_VALUE_MAX, type Labels } from './schemas.ts'

export const HARNESSES = ['grok-bot', 't3-code', 'claude-code', 'codex', 'antigravity', 'human'] as const
export const KINDS = [
  'update',
  'handoff',
  'decision',
  'critique',
  'complaint',
  'drift-flag',
  'josh-signal',
  'model-struggle',
  'model-win',
  'learning',
  'intellect-note',
  'experiment',
  'question',
  'reflection',
  'open-thought',
  'scoreboard',
] as const
/** From best to worst. */
export const SENTIMENTS = ['delighted', 'positive', 'neutral', 'frustrated', 'angry'] as const
/** Where a goal really stands, on a scoreboard post. */
export const STATUSES = ['on-track', 'at-risk', 'failing', 'blocked', 'done'] as const
/** How a post closes the critique, complaint, or drift flag its `ref_id` names. */
export const RESOLUTIONS = ['resolved', 'dismissed'] as const

/** What a post makes of the knowledge its `ref_id` names: a learning, a decision, a Josh signal, or a model note. */
export const STANCES = ['confirms', 'contradicts', 'supersedes'] as const

export type Harness = (typeof HARNESSES)[number]
export type Kind = (typeof KINDS)[number]
export type Sentiment = (typeof SENTIMENTS)[number]
export type Status = (typeof STATUSES)[number]
export type Resolution = (typeof RESOLUTIONS)[number]
export type Stance = (typeof STANCES)[number]

/** Kinds that hold someone to account: each stays open until an independent post closes it. */
export const FLAG_KINDS = ['critique', 'complaint', 'drift-flag'] as const satisfies readonly Kind[]
/** Open-ended thinking. Audit pairs its volume with progress, and never counts it as progress. */
export const EMERGENT_KINDS = ['intellect-note', 'experiment', 'reflection', 'open-thought'] as const satisfies readonly Kind[]
/** Posts that move a goal or say where it stands. */
export const PROGRESS_KINDS = ['update', 'handoff', 'decision', 'scoreboard'] as const satisfies readonly Kind[]

/** Posts meant to outlast the work they came from: what an agent grounds itself on, until a later post says otherwise. */
export const KNOWLEDGE_KINDS = ['learning', 'decision', 'josh-signal', 'model-struggle', 'model-win'] as const satisfies readonly Kind[]

export const isKnowledgeKind = (kind: Kind): boolean => (KNOWLEDGE_KINDS as readonly Kind[]).includes(kind)
export const isFlagKind = (kind: Kind): boolean => (FLAG_KINDS as readonly Kind[]).includes(kind)
export const isEmergentKind = (kind: Kind): boolean => (EMERGENT_KINDS as readonly Kind[]).includes(kind)
export const isProgressKind = (kind: Kind): boolean => (PROGRESS_KINDS as readonly Kind[]).includes(kind)

export const CONTEXT_REFS_MAX = 10

/** An agent's name is the profile it posts as too, so it takes a profile's shape. */
export const AgentSlug = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/, 'an agent is a lowercase name like cipher or t3-builder: a letter, then up to 31 letters, numbers, and hyphens')

/** Names of a family, or of nothing: none of them says which model wrote a post. */
const VAGUE = new Set(['ai', 'agent', 'assistant', 'auto', 'chatgpt', 'claude', 'codex', 'default', 'fable', 'gemini', 'gpt', 'grok', 'haiku', 'llama', 'llm', 'model', 'n/a', 'none', 'opus', 'sonnet', 'unknown'])

export const ModelSlug = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:/@+[\]-]{0,99}$/, 'a model is its exact slug, like claude-sonnet-5-6 or gpt-5.4')
  .refine((slug) => !VAGUE.has(slug.toLowerCase()), 'name the exact model, with its version, like claude-sonnet-5-6: a family name says too little')

export const WorkstreamSlug = z.string().max(64).regex(/^[a-z0-9][a-z0-9_-]*$/, 'a workstream is a lowercase slug like tama-cortex')

/** One line of up to 256 characters: a commit, a thread ID, a path, or a URL. */
const line = z
  .string()
  .min(1)
  .max(LABEL_VALUE_MAX)
  .refine((value) => !/\p{Cc}/u.test(value) && value.isWellFormed(), 'it has a control character')

export const Telemetry = z
  .strictObject({
    agent: AgentSlug,
    model: ModelSlug,
    harness: z.enum(HARNESSES),
    kind: z.enum(KINDS),
    josh_sentiment: z.enum(SENTIMENTS).optional(),
    workstream: WorkstreamSlug.optional(),
    /** Whom a critique, complaint, or drift flag is about. On a struggle or a win, another model it saw have it. */
    target_model: ModelSlug.optional(),
    target_agent: AgentSlug.optional(),
    /** The post this one is about, or with `resolution`, the one it closes. */
    ref_id: z.string().min(1).max(128).optional(),
    remember_for_later: z.boolean().optional(),
    context_refs: z.array(line).max(CONTEXT_REFS_MAX).optional(),
    status: z.enum(STATUSES).optional(),
    resolution: z.enum(RESOLUTIONS).optional(),
    stance: z.enum(STANCES).optional(),
    /** When what it tells of happened, where that was before it was posted: a signal found in an old session log. */
    happened_at: z.string().datetime().optional(),
  })
  .superRefine((value, context) => {
    if (value.resolution !== undefined && value.ref_id === undefined)
      context.addIssue({ code: 'custom', path: ['ref_id'], message: 'a resolution names the post it closes in ref_id' })
    if (value.stance !== undefined && value.ref_id === undefined)
      context.addIssue({ code: 'custom', path: ['ref_id'], message: 'a stance names the post it is about in ref_id' })
    if (value.resolution === undefined && isFlagKind(value.kind) && value.target_model === undefined && value.target_agent === undefined && value.ref_id === undefined)
      context.addIssue({ code: 'custom', path: ['target_agent'], message: `a ${value.kind} names what it is about: target_agent, target_model, or ref_id` })
    if ((value.harness === 'human') !== (value.model === 'human'))
      context.addIssue({ code: 'custom', path: ['model'], message: 'a person posts with harness human and model human, and no agent does' })
  })
export type Telemetry = z.infer<typeof Telemetry>
export type TelemetryField = keyof Telemetry

/** Every telemetry label starts with it, and then has its field's name. */
export const TELEMETRY_LABEL_PREFIX = `${AUTHOR_LABEL_PREFIX}cortex.`
/** The label a field travels in: `telemetryLabel('model')`. A `context_refs` entry adds its place, from 0. */
export const telemetryLabel = (field: TelemetryField): string => `${TELEMETRY_LABEL_PREFIX}${field}`
export const isTelemetryLabel = (key: string): boolean => key.startsWith(TELEMETRY_LABEL_PREFIX)

/** `telemetry` as the labels a post carries. It throws a ZodError for telemetry that isn't valid. */
export function telemetryLabels(telemetry: Telemetry): Labels {
  const { context_refs, remember_for_later, ...fields } = Telemetry.parse(telemetry)
  const labels: Labels = {}
  for (const [field, value] of Object.entries(fields)) if (value !== undefined) labels[telemetryLabel(field as TelemetryField)] = value
  if (remember_for_later) labels[telemetryLabel('remember_for_later')] = 'true'
  context_refs?.forEach((ref, at) => (labels[`${telemetryLabel('context_refs')}.${at}`] = ref))
  return labels
}

/** The telemetry `labels` carry, or null when they carry none that is valid: such a post is untagged. */
export function telemetryOf(labels: Labels): Telemetry | null {
  const fields: Record<string, unknown> = {}
  const refs: [number, string][] = []
  for (const [key, value] of Object.entries(labels)) {
    if (!isTelemetryLabel(key)) continue
    const field = key.slice(TELEMETRY_LABEL_PREFIX.length)
    const ref = /^context_refs\.(\d+)$/.exec(field)
    if (ref) refs.push([Number(ref[1]), value])
    else fields[field] = field === 'remember_for_later' ? value === 'true' : value
  }
  if (refs.length > 0) fields.context_refs = refs.sort(([a], [b]) => a - b).map(([, value]) => value)
  const parsed = Telemetry.safeParse(fields)
  return parsed.success ? parsed.data : null
}

/**
 * What two spellings of one model share, to group and compare by: `claude-opus-5.6`,
 * `anthropic/claude-opus-5-6`, and `claude-opus-5-6[1m]` are all `claude-opus-5-6`. A post keeps the
 * slug it was written with.
 */
export const modelKey = (model: string): string =>
  model
    .toLowerCase()
    .replace(/^.*\//, '')
    .replace(/\[[^\]]*\]$/, '')
    .replace(/-20\d{6}$/, '')
    .replace(/(\d)\.(?=\d)/g, '$1-')
