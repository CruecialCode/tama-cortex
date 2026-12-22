// Search over the whole corpus: every filter has to hold, and every word has to be there.
import { modelKey } from '../contract/telemetry.ts'
import { byTime, type Entry } from './entries.ts'
import { knowledgeIn } from './knowledge.ts'
import { oneLine } from './markdown.ts'
import type { Hit, SearchQuery } from './types.ts'

const LIMIT = 20
const EXCERPT = 200
const LETTER = /[\p{L}\p{N}]/u

/** Whether `model` is the one asked for, however either is spelled. A name with no version, `claude-opus`, is its whole family. */
export const isModel = (model: string, asked: string): boolean => {
  const [key, wanted] = [modelKey(model), modelKey(asked)]
  return key === wanted || (!/\d/.test(wanted) && key.startsWith(`${wanted}-`))
}

/** How well `text` holds `word`: 2 as a whole word, 1 inside another, 0 not at all. */
function holds(text: string, word: string): 0 | 1 | 2 {
  let best: 0 | 1 = 0
  for (let at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + 1)) {
    if (!LETTER.test(text[at - 1] ?? ' ') && !LETTER.test(text[at + word.length] ?? ' ')) return 2
    best = 1
  }
  return best
}

/** The part of `text` around the first of `words`, or its start. */
function excerpt(text: string, words: readonly string[]): string {
  const flat = oneLine(text, Infinity)
  const at = words.length === 0 ? 0 : Math.max(0, flat.toLowerCase().indexOf(words[0]!))
  if (at < EXCERPT / 2) return oneLine(flat, EXCERPT)
  const from = flat.indexOf(' ', at - EXCERPT / 2) + 1
  return `...${oneLine(flat.slice(from > at ? at : from), EXCERPT - 3)}`
}

export function search(entries: readonly Entry[], query: SearchQuery): Hit[] {
  const { agent, model, kind, sentiment, harness, workstream, remember, since, limit = LIMIT } = query
  const filtered = [agent, model, kind, sentiment, harness, workstream, remember].some((filter) => filter !== undefined)
  const kept = entries.filter((entry) => {
    const said = entry.telemetry
    if (since !== undefined && entry.created_at < since) return false
    if (said === null) return !filtered
    return (
      (agent === undefined || said.agent === agent) &&
      (model === undefined || isModel(said.model, model)) &&
      (kind === undefined || said.kind === kind) &&
      (sentiment === undefined || said.josh_sentiment === sentiment) &&
      (harness === undefined || said.harness === harness) &&
      (workstream === undefined || said.workstream === workstream) &&
      (remember === undefined || (said.remember_for_later ?? false) === remember)
    )
  })
  const phrase = (query.text ?? '').toLowerCase().replace(/\s+/g, ' ').trim()
  const words = phrase === '' ? [] : phrase.split(' ')
  if (words.length === 0) return kept.sort(byTime).reverse().slice(0, limit).map((entry) => ({ entry, score: 0, excerpt: excerpt(entry.text, []) }))

  const found: Hit[] = []
  for (const entry of kept) {
    const text = entry.text.toLowerCase().replace(/\s+/g, ' ')
    const held = words.map((word) => holds(text, word))
    if (held.includes(0)) continue
    const whole = held.reduce((sum: number, one) => sum + one, 0) / (2 * words.length)
    found.push({ entry, score: whole + (words.length > 1 && holds(text, phrase) > 0 ? 1 : 0), excerpt: excerpt(entry.text, words) })
  }
  // What a later post replaced comes after everything that still stands.
  const replaced = new Set(knowledgeIn(entries).filter((one) => one.standing === 'superseded').map((one) => one.entry.id))
  return found.sort((a, b) => Number(replaced.has(a.entry.id)) - Number(replaced.has(b.entry.id)) || b.score - a.score || byTime(b.entry, a.entry)).slice(0, limit)
}
