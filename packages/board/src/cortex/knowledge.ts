// What the corpus knows, and whether it still holds. A log keeps everything it was ever told, so an agent
// that grounds itself on one needs to know which of it was checked by someone else, which is disputed,
// and which a later post replaced.
import { isKnowledgeKind, modelKey } from '../contract/telemetry.ts'
import { byTime, isTagged, type Entry, type TaggedEntry } from './entries.ts'
import type { Knowledge } from './types.ts'

/** Whether `a` and `b` come from different agents on different models: one agent agreeing with itself checks nothing. */
const independent = (a: TaggedEntry, b: TaggedEntry): boolean =>
  a.telemetry.harness === 'human' || (a.telemetry.agent !== b.telemetry.agent && modelKey(a.telemetry.model) !== modelKey(b.telemetry.model))

const lasting = ({ telemetry }: TaggedEntry): boolean => isKnowledgeKind(telemetry.kind) || telemetry.remember_for_later === true

/**
 * Whether `said` may take `old`'s place. What a person said, only a person replaces. An agent's
 * replacement has to be there to read in its stead, and a decision or a Josh signal is replaced by
 * another of its kind: any other supersede would leave the reader with nothing, or move what Josh
 * wants out of sight.
 */
function replaces(said: TaggedEntry, old: TaggedEntry): boolean {
  if (said.telemetry.harness === 'human') return true
  if (old.telemetry.harness === 'human' || !lasting(said)) return false
  const { kind } = old.telemetry
  return (kind !== 'decision' && kind !== 'josh-signal') || said.telemetry.kind === kind
}

/** Every lasting post in `entries`, newest first, with what later posts made of it. */
export function knowledgeIn(entries: readonly Entry[]): Knowledge[] {
  const tagged = entries.filter(isTagged).sort(byTime)
  const known = new Map<string, Knowledge>()
  for (const entry of tagged) if (lasting(entry)) known.set(entry.id, { entry, standing: 'current', confirmed_by: [], contradicted_by: [], superseded_by: null })
  // Each agent's newest word on a post is its word: saying it again adds nothing.
  const words = new Map<Knowledge, Map<string, TaggedEntry>>()
  const replacements = new Map<Knowledge, TaggedEntry[]>()
  for (const said of tagged) {
    const { stance, ref_id, agent } = said.telemetry
    const about = ref_id === undefined ? undefined : known.get(ref_id)
    if (stance === undefined || !about || said.id === about.entry.id) continue
    if (stance === 'supersedes' && replaces(said, about.entry)) replacements.set(about, [...(replacements.get(about) ?? []), said])
    else words.set(about, (words.get(about) ?? new Map()).set(agent, said))
  }
  for (const [about, said] of words)
    for (const word of [...said.values()].sort(byTime)) {
      // A supersede that may not replace it still says it's wrong.
      if (word.telemetry.stance !== 'confirms') about.contradicted_by.push(word)
      else if (independent(word, about.entry)) about.confirmed_by.push(word)
    }
  // A person's word stands whatever agents say against it: the posts are listed, and only a person unsays it.
  const disputed = ({ entry, confirmed_by, contradicted_by }: Knowledge) =>
    (entry.telemetry.harness === 'human' ? contradicted_by.filter((word) => word.telemetry.harness === 'human') : contradicted_by).length > confirmed_by.length
  for (const one of known.values()) {
    // A replacement that is itself disputed replaces nothing, so a wrong one can be undone by saying so.
    one.superseded_by = replacements.get(one)?.findLast((said) => !known.has(said.id) || !disputed(known.get(said.id)!)) ?? null
    one.standing = one.superseded_by ? 'superseded' : disputed(one) ? 'disputed' : 'current'
  }
  return [...known.values()].reverse()
}
