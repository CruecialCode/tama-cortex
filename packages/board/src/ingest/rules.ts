// What a rule can tell from a session without a model, held to precision: a wrong claim about how
// Josh felt poisons the corpus for every agent after it, and a missed one is still in the log.
import { KINDS, type Kind, type Sentiment } from '../contract/telemetry.ts'

export type Feeling = { sentiment: Sentiment; did: 'was pleased' | 'was frustrated' | 'was angry' | 'corrected the agent' }

/** A reaction is short. A long message is a brief or a paste, whoever's it is. */
const REACTION_MAX = 400

const FILLER = /^(?:(?:ok|okay|oh|wow|yes|yeah|yep|no|man|dude|omg)\b[,!.]*\s*)*/
const VERY = '(?:(?:so|really|absolutely|still|completely|totally|actually|fucking|freaking) )*'
const at = (pattern: string) => new RegExp(`^(?:${pattern})`)

const ANGRY = [
  /\bwtf\b|\bwhat the fuck\b|\bare you fucking\b/,
  /\bi(?:'m| am) (?:so |really |fucking |very )?(?:angry|pissed|furious|livid)\b/,
  at(`(?:this|that|it)(?:'s| is) ${VERY}fucking (?:useless|terrible|garbage|broken|wrong|awful)\\b`),
]
const FRUSTRATED = [
  at(`(?:this|that|it)(?:'s| is) ${VERY}(?:terrible|awful|garbage|trash|useless|unacceptable|ridiculous|frustrating|not (?:ok|okay|acceptable))(?=$|[.,!;:]| -)`),
  /^i(?:'m| am) (?:so |really |getting |very )?(?:frustrated|annoyed|disappointed)\b/,
  /^(?:i(?:'ve| have)? )?already (?:told|asked) you\b|^i (?:already|literally just) (?:told|asked) you\b/,
  /^i(?:'ve| have)? (?:told|asked) you (?:this |that )?(?:already|before|twice|three times|multiple times|\d+ times)\b/,
  /^how many times (?:do|have|must|am) i\b/,
  /^you (?:didn't|did not|never) (?:listen|read what i|do what i (?:asked|said))\b/,
  /^are you kidding(?: me)?\b/,
  /^(?:this|that) sucks(?=$|[.,!])/,
]
const CORRECTION = [
  at(`(?:this|that|it)(?:'s| is) ${VERY}(?:wrong|incorrect|not (?:right|correct|true|what i (?:asked|said|meant|wanted)))(?=$|[.,!;:]| -)`),
  /^(?:that's |this is |it's )?not what i (?:asked|said|meant|wanted)\b/,
  /^you (?:misunderstood|misread|got (?:it|that|this) wrong)\b/,
  /^you(?:'re| are) (?:totally |completely |just )?wrong(?=$|[.,!])/,
  /^(?:no[,.!]+ )(?:i (?:said|meant|asked)\b|that's not\b|you (?:should not|shouldn't|were not supposed|weren't supposed)\b)/,
  /^you (?:were not|weren't) supposed to\b/,
  /^(?:please )?(?:don't|do not|never|stop) (?:ever )?(?:do|doing|use|using|add|adding)\b.{0,80}\b(?:again|ever)\b/,
]
const DELIGHTED = [
  /^(?:i )?(?:absolutely |really |fucking )love (?:it|this|that)\b/,
  at(`(?:this|that|it)(?:'s| is| looks) ${VERY}(?:amazing|incredible|awesome|fantastic|brilliant|phenomenal|insanely good)(?=$|[.,!])`),
  /^(?:amazing|incredible|fantastic|phenomenal)(?=$|[.,!])/,
]
const PLEASED = [
  /^(?:i )?love (?:it|this|that)(?=$|[.,!])/,
  at(`(?:this|that|it)(?:'s| is| looks) ${VERY}(?:great|excellent|perfect|beautiful|exactly (?:right|what i (?:wanted|needed|asked for|meant)))(?=$|[.,!])`),
  /^(?:perfect|excellent|brilliant|awesome|beautiful)(?=$|[.,!]| work| job)/,
  /^(?:great|nice|awesome|excellent|amazing|good) (?:work|job)(?=$|[.,!])/,
  at(`looks ${VERY}(?:great|amazing|awesome|incredible|perfect)(?=$|[.,!])`),
  /^(?:well done|nailed it|you nailed (?:it|this)|hell yes|exactly what i (?:wanted|needed))\b/,
]

/** What takes the praise back out of a message. */
const DOUBT = /\?|\b(?:but|however|except|though|unless|not|wrong|broke|broken|still|again|fail(?:s|ed|ing)?|bug|instead|should|would|if)\b|n't\b/

/** How `message` says Josh felt about the work before it, or null when it isn't plain. */
export function feelingOf(message: string): Feeling | null {
  const text = message.toLowerCase().replace(/[’‘]/g, "'").trim()
  if (text.length > REACTION_MAX || text.split('\n').length > 5) return null
  // The first two sentences, each without its `ok, ` or `no, `, and whether it asks something.
  const sentences = (text.match(/[^.!?\n]+[.!?]*/g) ?? []).map((one) => one.trim()).filter(Boolean).slice(0, 2)
  const opens = (sentence: string) => [sentence, sentence.replace(FILLER, '')]
  const says = (patterns: RegExp[], some = sentences) => some.some((sentence) => opens(sentence).some((form) => patterns.some((pattern) => pattern.test(form))))
  const stated = sentences.filter((sentence) => !sentence.endsWith('?'))
  // Anger often asks: "what the fuck is this?" But quoted words are what someone else said.
  if (ANGRY.some((pattern) => pattern.test(text.replace(/"[^"]*"|`[^`]*`/g, ' ')))) return { sentiment: 'angry', did: 'was angry' }
  if (says(FRUSTRATED) || says(FRUSTRATED.slice(3))) return { sentiment: 'frustrated', did: 'was frustrated' }
  if (says(CORRECTION, stated)) return { sentiment: 'neutral', did: 'corrected the agent' }
  if (DOUBT.test(text)) return null
  if (says(DELIGHTED, sentences.slice(0, 1))) return { sentiment: 'delighted', did: 'was pleased' }
  if (says(PLEASED, sentences.slice(0, 1))) return { sentiment: 'positive', did: 'was pleased' }
  return null
}

/** The lines an agent marked for the record, `CORTEX <kind>: <text>`, outside code it was only showing. */
export function markedLines(text: string): { kind: Kind; text: string }[] {
  const marked: { kind: Kind; text: string }[] = []
  let fenced = false
  for (const line of text.split('\n')) {
    if (/^\s*(?:```|~~~)/.test(line)) fenced = !fenced
    const match = fenced ? null : /^\s{0,3}(?:[-*] )?CORTEX ([a-z-]+):[ \t]+(\S.*)$/.exec(line)
    if (!match || !(KINDS as readonly string[]).includes(match[1]!)) continue
    const said = match[2]!.trim()
    // `<text>` is the format being explained, not a post.
    if (!/^<[^>]*>\.?$/.test(said)) marked.push({ kind: match[1] as Kind, text: said })
  }
  return marked
}
