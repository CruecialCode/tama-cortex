import type { Message } from '../contract/folds.ts'
import { covers, RESOURCE_LIMIT, type ReservationSet, type ResourceVersions } from '../contract/task-resources.ts'
import type { MessageTables } from '../store/types.ts'
import { badRequest, HttpError } from './errors.ts'
import { movedOn, type Events } from './writes.ts'

/** A retry can repeat a reservation, but can't change the inputs the worker acknowledged. */
export function sameReservation(current: ReservationSet | undefined, asked: ReservationSet) {
  const writes = new Set(current?.writes)
  const reads = Object.entries(asked.reads ?? {})
  return writes.size === new Set(asked.writes).size && (asked.writes ?? []).every((key) => writes.has(key))
    && reads.length === Object.keys(current?.reads ?? {}).length && reads.every(([key, version]) => current?.reads?.[key] === version)
}

// The snapshot and the claim have to describe the same log position. appendFrom retries if
// another publication, cancellation or claim lands between this check and the append.
async function checked(tables: MessageTables, root: Message, position: number, set: ReservationSet, outputs: string[], checkWriters: boolean) {
  const reads = Object.entries(set.reads ?? {})
  const keys = [...new Set([...reads.map(([key]) => key), ...outputs])]
  if (!keys.length && !checkWriters) return { versions: {} as ResourceVersions, writers: [] }
  const snapshot = await tables.resources(root.channel, keys, checkWriters)
  if (snapshot.position !== position) throw movedOn()
  for (const [key, expected] of reads) {
    const actual = snapshot.versions[key]?.version ?? 0
    if (actual !== expected) throw new HttpError(409, 'assumption_stale', `${key} is at version ${actual}, not ${expected}: reconcile the change before completing`)
  }
  return snapshot
}

/** Tracking another input never drops an earlier one. Only an explicit, current version can replace a pin. */
export async function reserve(tables: MessageTables, root: Message, position: number, asked: ReservationSet, current?: ReservationSet) {
  const reads = { ...current?.reads, ...asked.reads }
  const writes = [...new Set([...(current?.writes ?? []), ...(asked.writes ?? [])])]
  if (Object.keys(reads).length > RESOURCE_LIMIT || writes.length > RESOURCE_LIMIT) {
    throw badRequest(`a claim takes at most ${RESOURCE_LIMIT} reads and ${RESOURCE_LIMIT} writes`)
  }
  const resources = { reads, writes }
  const { writers } = await checked(tables, root, position, resources, [], !!asked.writes?.length)
  const expired: Events = []
  const now = Date.now()
  for (const holder of writers) {
    const claim = holder.task?.claim
    if (!claim || holder.id === root.id) continue
    const overlap = writes.find((key) => claim.resources?.writes?.some((held) => covers(held, key) || covers(key, held)))
    if (!overlap) continue
    if (Date.parse(claim.until) > now) {
      throw new HttpError(409, 'scope_conflict', `#${holder.id} holds a write reservation overlapping ${overlap} until ${claim.until}`)
    }
    // Once another task takes the scope, a slower clock must never revive its old lease.
    expired.push({ type: 'task.expired', payload: { id: holder.id, thread: holder.thread, epoch: holder.task!.epoch } })
  }
  return { resources, expired }
}

/** Only changed outputs advance. The completing task's event is also the notification for every reader. */
export async function publish(tables: MessageTables, root: Message, position: number, outputs: Record<string, string> = {}) {
  const set = root.task?.claim?.resources ?? {}
  for (const key of Object.keys(outputs)) {
    if (!set.writes?.some((scope) => covers(scope, key))) throw new HttpError(409, 'scope_not_held', `reserve ${key} before publishing it`)
  }
  const { versions: current } = await checked(tables, root, position, set, Object.keys(outputs), false)
  const changes: ResourceVersions = {}
  for (const [key, digest] of Object.entries(outputs)) {
    const previous = current[key]
    if (previous?.digest !== digest) changes[key] = { version: (previous?.version ?? 0) + 1, digest }
  }
  return Object.keys(changes).length ? { publishes: changes } : {}
}
