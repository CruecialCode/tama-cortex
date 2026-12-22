// Critiques, complaints, and drift flags, and what closes one. Nobody closes a flag about themselves:
// a run of agents that agree with each other is what let one model's agents wander off unflagged.
import { isFlagKind, modelKey } from '../contract/telemetry.ts'
import { byTime, isTagged, type Entry, type TaggedEntry } from './entries.ts'
import type { Flag } from './types.ts'

/** Every flag in `entries`, newest first, each with whether it still stands. */
export function flagsIn(entries: readonly Entry[]): Flag[] {
  const byId = new Map(entries.map((entry) => [entry.id, entry]))
  const closes = new Map<string, TaggedEntry[]>()
  const raised: TaggedEntry[] = []
  const tagged = entries.filter(isTagged).sort(byTime)
  for (const entry of tagged) {
    const { kind, ref_id, resolution } = entry.telemetry
    if (resolution !== undefined) closes.set(ref_id!, [...(closes.get(ref_id!) ?? []), entry])
    else if (isFlagKind(kind)) raised.push(entry)
  }
  return raised.reverse().map((entry) => {
    const { target_agent, target_model, ref_id } = entry.telemetry
    // A flag that names only a post is about whoever wrote it.
    const about = target_agent === undefined && target_model === undefined && ref_id !== undefined ? byId.get(ref_id)?.telemetry : null
    const agent = target_agent ?? about?.agent ?? null
    const model = target_model ?? about?.model ?? null
    const said = closes.get(entry.id) ?? []
    // A flag that names only an agent is about the model it was running when flagged, too.
    const ran = said.length === 0 ? undefined : tagged.findLast((post) => post.telemetry.agent === agent && byTime(post, entry) < 0)?.telemetry.model
    const models = [model, ran].flatMap((slug) => (slug ? modelKey(slug) : []))
    const flag: Flag = { entry, target_agent: agent, target_model: model, state: 'open', closed_by: null, contested: [] }
    for (const close of said) {
      const by = close.telemetry
      const own = by.harness !== 'human' && (by.agent === agent || models.includes(modelKey(by.model)))
      if (own) flag.contested.push(close)
      // The newest independent close is how it stands.
      else Object.assign(flag, { state: by.resolution, closed_by: close })
    }
    return flag
  })
}
