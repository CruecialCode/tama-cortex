// What `brief`, `audit`, and `search` share: when `--since` is, and one value out of a list.
import { readEntries, type Entry } from '../cortex/entries.ts'
import type { CommandContext } from './main.ts'

/**
 * Every post on the cortex. A board that isn't one is left alone: a team's holds what nobody asked to
 * have read whole, and its own words would mean nothing here.
 */
export async function corpus({ client, usage }: Pick<CommandContext, 'client' | 'usage'>, options: { since?: string } = {}): Promise<Entry[]> {
  const board = client()
  const { channels } = await board.channels({ prefix: 'cortex/', limit: 1 })
  if (channels.length === 0) throw usage("This board isn't a Tama Cortex: it has no cortex/ channels. To search a board's channel, use vb read <CHANNEL> --text <PHRASE>. To run a cortex, use cortex serve.")
  return readEntries(board, options)
}

const UNITS = { m: 60_000, h: 3_600_000, d: 86_400_000 }

/** `--since` as an ISO time: a time, or this long before `now`. */
export function sinceFlag({ flags, usage }: Pick<CommandContext, 'flags' | 'usage'>, now: Date): string | undefined {
  const { since } = flags
  if (since === undefined) return undefined
  const ago = /^(\d+)([mhd])$/.exec(since)
  // A date alone reads `5` as May 2001, so a time starts with its whole date.
  const time = ago ? new Date(now.getTime() - Number(ago[1]) * UNITS[ago[2] as keyof typeof UNITS]) : new Date(/^\d{4}-\d{2}-\d{2}/.test(since) ? since : NaN)
  if (Number.isNaN(time.getTime())) throw usage(`--since takes a time like 2026-12-01T09:00:00Z, or how long ago like 24h or 7d, and ${since} isn't one.`)
  return time.toISOString()
}

/** A flag that takes one of `values`, or undefined without it. */
export function oneOf<T extends string>(flag: string, value: string | undefined, values: readonly T[], usage: CommandContext['usage']): T | undefined {
  if (value === undefined || (values as readonly string[]).includes(value)) return value as T | undefined
  throw usage(`--${flag} takes ${values.slice(0, -1).join(', ')}, or ${values.at(-1)}, and ${value} isn't one.`)
}
