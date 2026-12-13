import { z } from 'zod'
import { storable } from './schemas.ts'

// Bound a claim's whole read and write sets, including keys added after claim.
export const RESOURCE_LIMIT = 128

/** File names have one spelling on the wire. Only a write reservation can name a subtree. */
function canonical(key: string) {
  if (!storable(key) || !/^[a-z][a-z0-9_-]*:.+$/u.test(key)) return false
  if (!key.startsWith('file:') && !key.startsWith('scope:')) return true
  if (key === 'scope:**') return true
  if (key.startsWith('scope:') && !key.endsWith('/**')) return false
  const path = key.startsWith('file:') ? key.slice(5) : key.slice(6, -3)
  return !/[\\*]/.test(path) && !/^[A-Za-z]:/.test(path) && path.split('/').every((part) => part && part !== '.' && part !== '..')
}

const Reservation = z.string().max(500).refine(canonical, 'use kind:name, file:path or scope:directory/** with a relative path')
const Resource = Reservation.refine((key) => !key.startsWith('scope:'), 'a scope only reserves writes')
const Digest = z.string().min(1).max(128).refine(storable, 'invalid digest')
const bounded = (map: object) => Object.keys(map).length <= RESOURCE_LIMIT
export const ResourceKeys = z.array(Resource).min(1).max(RESOURCE_LIMIT)
export const Publications = z.record(Resource, Digest).refine(bounded, 'too many outputs')
export const ResourceVersions = z.record(Resource, z.object({ version: z.number().int().positive(), digest: Digest }))
export const ReservationSet = z.object({
  reads: z.record(Resource, z.number().int().nonnegative()).refine(bounded, 'too many inputs').optional(),
  writes: z.array(Reservation).max(RESOURCE_LIMIT).optional(),
}).refine((set) => Object.keys(set.reads ?? {}).length + (set.writes?.length ?? 0) > 0, 'name at least one input or output')
export type ReservationSet = z.infer<typeof ReservationSet>
export type ResourceVersions = z.infer<typeof ResourceVersions>
export type ResourceSnapshot = { resources: Record<string, { version: number; digest: string | null }>; cursor: string }

/** Direction matters: holding one file never grants the rest of its directory. */
export function covers(scope: string, key: string): boolean {
  if (scope === key) return true
  if (!scope.startsWith('scope:')) return false
  if (!key.startsWith('file:') && !key.startsWith('scope:')) return false
  return scope === 'scope:**' || key.slice(key.indexOf(':') + 1).startsWith(scope.slice(6, -2))
}
