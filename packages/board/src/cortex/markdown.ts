// How a post reads in the brief and the audit: one line, with where it came from.
import type { Entry, TaggedEntry } from './entries.ts'
import type { ScoreLine } from './types.ts'

// Characters a reader doesn't see that change what it reads: controls, and Unicode's formatting marks,
// right-to-left overrides and invisible tags among them. The two joiners that words and emoji need stay.
const UNSEEN = /(?![\u200c\u200d])[\p{Cc}\p{Cf}]/gu

/** `text` on one line, so nothing a post says can pass for a heading or a line of the brief itself. */
export const oneLine = (text: string, most = 220): string => {
  const flat = text.replace(/\s+/g, ' ').replace(UNSEEN, '').trim()
  return flat.length <= most ? flat : `${flat.slice(0, most - 3).toWellFormed().trimEnd()}...`
}

/** How long ago: `5m`, `3h`, `2d`. */
export function age(at: string, now: Date): string {
  const minutes = Math.max(0, Math.floor((now.getTime() - Date.parse(at)) / 60_000))
  return minutes < 60 ? `${minutes}m ago` : minutes < 48 * 60 ? `${Math.floor(minutes / 60)}h ago` : `${Math.floor(minutes / (24 * 60))}d ago`
}

/** Who said it, on which model, and when. A post that doesn't say is by the profile the board recorded: a task's root, say. */
export const source = (entry: Entry, now: Date): string => {
  const said = entry.telemetry
  const profile = entry.actor.split('+')[1]
  return `(${said === null ? (profile ? `${profile}, untagged` : 'untagged') : said.harness === 'human' ? said.agent : `${said.agent} on ${said.model}`}, ${age(entry.created_at, now)})`
}

export const bullet = (entry: TaggedEntry | Entry, now: Date, lead = ''): string => `- #${entry.id} ${lead}${oneLine(entry.text)} ${source(entry, now)}`

/** Where a goal stands, and under it what has moved since it was last reported. */
export const scoreLines = ({ workstream, status, entry, since }: ScoreLine, now: Date): string =>
  [bullet(entry, now, `${workstream ?? 'shared'}, ${status ?? 'no status'}: `), ...(since ? [`  ${bullet(since, now, 'since then: ')}`] : [])].join('\n')

/** The posts something rests on, the first few of them. */
export const idsOf = (ids: readonly string[]): string => `(${ids.slice(0, 4).map((id) => `#${id}`).join(', ')}${ids.length > 4 ? `, and ${ids.length - 4} more` : ''})`
