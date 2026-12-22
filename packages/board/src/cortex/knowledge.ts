// What the corpus knows, and whether it still holds. A log keeps everything it was ever told, so an agent
// that grounds itself on one needs to know which of it was checked by someone else, which is disputed,
// and which a later post replaced.
import { isKnowledgeKind, modelKey } from '../contract/telemetry.ts'
import { byTime, isTagged, type Entry, type TaggedEntry } from './entries.ts'
import type { Knowledge } from './types.ts'

/** Whether `a` and `b` come from different agents on different models: one agent agreeing with itself checks nothing. */
const independent = (a: TaggedEntry, b: TaggedEntry): boolean =>
  a.telemetry.harness === 'human' || (a.telemetry.agent !== b.telemetry.agent && modelKey(a.telemetry.model) !== modelKey(b.telemetry.model))

/** Every lasting post in `entries`, newest first, with what later posts made of it. */
export function knowledgeIn(entries: readonly Entry[]): Knowledge[] {
  const tagged = entries.filter(isTagged).sort(byTime)
  const known = new Map<string, Knowledge>()
  for (const entry of tagged)
    if (isKnowledgeKind(entry.telemetry.kind) || entry.telemetry.remember_for_later) known.set(entry.id, { entry, standing: 'current', confirmed_by: [], contradicted_by: [], superseded_by: null })
  for (const said of tagged) {
    const { stance, ref_id } = said.telemetry
    const about = ref_id === undefined ? undefined : known.get(ref_id)
    if (stance === undefined || !about || said.id === about.entry.id) continue
    if (stance === 'supersedes') about.superseded_by = said
    else if (stance === 'contradicts') about.contradicted_by.push(said)
    else if (independent(said, about.entry)) about.confirmed_by.push(said)
  }
  for (const one of known.values()) one.standing = one.superseded_by ? 'superseded' : one.contradicted_by.length > one.confirmed_by.length ? 'disputed' : 'current'
  return [...known.values()].reverse()
}
