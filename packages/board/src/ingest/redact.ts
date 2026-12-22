// The gate everything from a session log passes before anyone sees it: a preview, a digest, a post,
// or an error. Every agent on a machine reads a cortex, so it errs one way. A word too many removed
// costs little, and one secret or one private note posted can't be taken back from those who read it.
import { homedir } from 'node:os'

/** What was taken out, by type, and how many times. */
export type Found = Record<string, number>

export const add = (into: Found, from: Found): Found => {
  for (const [type, count] of Object.entries(from)) into[type] = (into[type] ?? 0) + count
  return into
}

/** `found` in words: `email 2, openai key 1`. */
export const said = (found: Found): string =>
  Object.entries(found)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([type, count]) => `${type} ${count}`)
    .join(', ')

// The vault's `10-19` area holds private life. A path names it by its folder (`10-19 Home/`), by a
// note's number under a vault (`vault/11 Health/`, `11.02`), or by both words together.
const VAULT = [
  /(?:^|[/\\])10-19(?!\d)/,
  /(?<![\d.]|\d-)10-19(?:[ _.-]+[\p{L}&][\p{L}&' _-]{0,40})?[/\\]/u,
  /\bvault\b[^\n]{0,80}?(?<![\d.]|\d-)(?:10-19|1[1-9]\.\d\d)(?!\d)/i,
  /(?<![\d.]|\d-)10-19(?!\d)[^\n]{0,40}?\bvault\b/i,
  /\bvault[/\\](?:[^/\\\n]+[/\\])?1[1-9](?:[ _.-]|%20)/i,
]

/** `text` with the ways a shell and a URL write a space or a slash undone, so that one path reads as itself. */
const unescaped = (text: string) => text.replace(/%2f|%5c/gi, '/').replace(/%20/g, ' ').replace(/\\+ /g, ' ')

/** Whether `text` names a path in the private area of a vault. What does is dropped whole. */
export const namesPrivateVault = (text: string): boolean => {
  const plain = unescaped(text)
  return VAULT.some((pattern) => pattern.test(text) || pattern.test(plain))
}

// Inside a vault a path need not name it: `11 Health/` is private there, and a plain heading elsewhere.
const WITHIN = [/(?:^|["'`\s=:(\[,{/\\])1[1-9](?:\*|(?:\.\d\d|[ _.-]+\p{L}[^"'`\n/\\]{0,60})[/\\*])/u, /(?:^|["'`\s=:(\[,{/\\])1[1-9](?:\.\d\d[ _.-]|[ _-]\p{Lu})/u]

/** Whether `text`, from a tool or a session that is in a vault, points into its private area by a relative path. */
export const namesWithinVault = (text: string): boolean => {
  const plain = unescaped(text)
  return WITHIN.some((pattern) => pattern.test(plain))
}

// A line of a tool's result that is a path to a private note, as a search of everything gives one. A file
// that only speaks of such a path has it further along the line, and is not one.
const LISTED = [
  /^(?:[~/.][^"'`\n]{0,200}?|[^\s"'`(]{0,200}[/\\])?\bvault[/\\](?:[^/\\\n"'`]{1,80}[/\\]){0,3}(?:10-19|1[1-9](?:\.\d\d)?)[ _.-]/imu,
  /^(?:[~/.][^"'`\n]{0,200}[/\\])?10-19[ _.-]\p{L}[^/\\\n"'`]{0,40}[/\\]/mu,
]

/** Whether a tool's result lists a note in the private area of a vault. */
export const listsPrivateNote = (text: string): boolean => {
  const plain = unescaped(text)
  return LISTED.some((pattern) => pattern.test(plain))
}

/** A value that says nothing secret: a number, a type's name, a reference to somewhere else, or a placeholder. */
const HARMLESS = /^(?:\d{1,7}(?:\.\d+)?[kKmMs%]?|true|false|yes|no|on|off|null|undefined|none|string|number|boolean|required|optional|bearer|basic|token|\$\{?\w+\}?|process\.env\.\w+|<[^>]*>|\.{3}|\*+|\[[a-z -]+\])[.:!?]*$/i
const unquoted = (value: string) => value.replace(/^\\?["'`]/, '').replace(/\\?["'`]$/, '')
const harmless = (value: string) => {
  const bare = unquoted(value)
  return bare === '' || HARMLESS.test(bare)
}

// Every repeat that could run on is bounded: a message can hold a megabyte of base64.
const SECRET_NAME = '[\\w.-]{0,60}(?:password|passwd|passphrase|passcode|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential|pwd|[_-](?:pass|pw)(?![a-z]))[\\w.-]{0,60}'
const VALUE = '\\[[a-z -]+\\]|\\\\?"[^"\\n]*"|\'[^\'\\n]*\'|`[^`\\n]*`|[^\\s"\'`,;&<>(){}\\[\\]]+'

type Rule = {
  type: string
  pattern: RegExp
  /** What goes in its place, or null to leave a match that turns out to be nothing. */
  into?: (match: string, ...groups: string[]) => string | null
}

const key = (type: string, pattern: RegExp): Rule => ({ type, pattern })

/** In the order they run: the most particular first, so each thing is counted as what it is. */
const RULES: Rule[] = [
  key('private key', /-----BEGIN[A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----[\s\S]*?(?:-----END[A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----|$)/g),
  // A vault or item name may hold spaces, so a segment runs to the next slash.
  key('op reference', /\bop:\/\/(?:[^/\n"'`<>]+\/){1,3}[^\s"'`<>,;)\]]+|\bop:\/\/[^\s"'`<>]+/g),
  key('webhook url', /https?:\/\/(?:hooks\.slack\.com\/(?:services|workflows|triggers)|(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks)\/[^\s"'`<>)\]]+/gi),
  key('url with credentials', /\b[a-z][a-z0-9+.-]{1,20}:\/\/(?:[^\s/?#"'`]*@|[^\s:/"'`]+:[^\s"'`]*@)[^\s"'`<>)\]]*/gi),
  key('jwt', /\beyJ[A-Za-z0-9_-]{4,}(?:\.[A-Za-z0-9_-]*){2,4}/g),
  key('anthropic key', /\bsk-ant-[A-Za-z0-9_-]{8,}/g),
  key('openai key', /\bsk-[A-Za-z0-9_-]{16,}/g),
  key('xai key', /\bxai-[A-Za-z0-9_-]{16,}/g),
  key('google key', /\b(?:AIza[A-Za-z0-9_-]{30,}|ya29\.[A-Za-z0-9_-]{16,}|GOCSPX-[A-Za-z0-9_-]{16,})/g),
  key('aws key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g),
  key('github token', /\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,})/g),
  key('slack token', /\b(?:xox[a-z]-|xapp-)[A-Za-z0-9-]{10,}/g),
  key('stripe key', /\b(?:(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,}|whsec_[A-Za-z0-9+/=]{16,})/g),
  key('vercel token', /\b(?:vercel|vcp|vci|vca|vcr|vck)_(?=[A-Za-z_-]*\d)[A-Za-z0-9_-]{16,}/g),
  key('npm token', /\bnpm_[A-Za-z0-9]{20,}/g),
  key('other key', /\b(?:glpat-|hf_|r8_|gsk_|pplx-|tvly-|SG\.)(?=[A-Za-z_.-]{0,99}\d)[A-Za-z0-9_.-]{16,}/g),
  {
    type: 'secret value',
    pattern: /\b((?:proxy-)?authorization["']?[ \t]*[:=][ \t]*["']?(?:(?:bearer|basic|token|apikey|bot|digest)[ \t]+)?)([^\s"',\[\]<>]{4,})/gi,
    into: (_, lead, value) => (harmless(value!) ? null : `${lead}[secret]`),
  },
  // A `Cookie` header's pairs, all of its line.
  { type: 'cookie', pattern: /\b((?:set-)?cookie[ \t]*:[ \t]*)(?!\[cookie\])([^\n"'`=]{1,80}=[^\n"'`]*)/gi, into: (_, lead) => `${lead}[cookie]` },
  {
    type: 'bearer token',
    pattern: /\b(bearer|basic|token)([ \t]+)([A-Za-z0-9._~+/=-]{8,})/gi,
    // `token refresh` and `bearer of bad news` are words, not credentials.
    into: (_, scheme, gap, value) => (/^[A-Za-z]+(?:-[A-Za-z]+)*[.]?$/.test(value!) ? null : `${scheme}${gap}[bearer token]`),
  },
  {
    type: 'secret value',
    pattern: new RegExp(`(${SECRET_NAME})(\\\\?["']?\\**[ \\t]*(?:=>|:|=(?!=))\\**[ \\t]*)(${VALUE})`, 'gi'),
    into: (_, name, between, value) => (harmless(value!) ? null : `${name}${between}[secret]`),
  },
  {
    type: 'secret value',
    pattern: new RegExp(`(--(?:password|token|secret|api-key|apikey|client-secret|auth-token)(?:=|[ \\t]+))(${VALUE})`, 'gi'),
    into: (_, flag, value) => (harmless(value!) || value!.startsWith('-') ? null : `${flag}[secret]`),
  },
  // curl's `-u name:password`, however it is spelled. `date -u +%H:%M` names no user.
  { type: 'secret value', pattern: /((?:^|\s)(?:-u[ \t]*|--user(?:=|[ \t]+))\\?["']?)([^\s:"'=+%-][^\s:"']*:[^\s"'\\]+)/g, into: (_, flag) => `${flag}[secret]` },
  // `pass:` and `pw:` are words too, so only what reads as made up goes.
  {
    type: 'secret value',
    pattern: /\b((?:pass|pw)[ \t]*[:=][ \t]*)([A-Za-z0-9_!@#$%^&*+./-]{8,})/gi,
    into: (_, lead, value) => (/[A-Za-z]/.test(value!) && /\d/.test(value!) && !harmless(value!) ? `${lead}[secret]` : null),
  },
  { type: 'secret value', pattern: /\b(sshpass[ \t]+-p[ \t]*|mysql\b[^\n]{0,200}?[ \t]-p)([^\s\[]+)/g, into: (_, lead) => `${lead}[secret]` },
  { type: 'secret value', pattern: /([?&](?:key|sig|signature|auth|code|access_token|client_secret)=)([^&\s"'`#\]]{6,})/gi, into: (_, name, value) => (harmless(value!) ? null : `${name}[secret]`) },
  {
    type: 'env value',
    pattern: new RegExp(`\\b([A-Z][A-Z0-9_]{2,})=(${VALUE})`, 'g'),
    into: (_, name, value) => (harmless(value!) ? null : `${name}=[value]`),
  },
  {
    type: 'secret value',
    pattern: /\b((?:password|passcode|passphrase|secret|api key|pin code)(?:[ \t]+(?:for|of|to|on)[ \t]+[^\n.;:=]{1,40}?)?[ \t]+(?:is|was)[ \t]+)(\S{4,})/gi,
    into: (_, lead, value) => (/^[A-Za-z]+[.,!?]?$/.test(value!) || harmless(value!) ? null : `${lead}[secret]`),
  },
  {
    // Named, and then there it is with no `=` between: a table's cell, backticks, the next line, netrc.
    type: 'secret value',
    pattern: /((?:password|passwd|passphrase|passcode|requirepass|secret|token|api[_ -]?key|access[_ -]?key|private[_ -]?key|credential|pin(?: code)?)s?(?![A-Za-z0-9])[^\n\w\[<]{0,12}(?:(?:is|was)[ \t]+)?(?:\n[ \t]*)?)(?![A-Za-z_-]{0,40}(?:password|passwd|passphrase|passcode|requirepass|secret|token|credential)\b)([A-Za-z0-9_!@#$%^&*+=./-]{4,})/gi,
    // Only what has a digit in it among its letters, or the digits of a PIN: the rest is prose.
    into: (_, lead, value) => {
      if (!/\d/.test(value!)) return null
      // A code of digits alone is a secret where it is called one, and a count anywhere else.
      if (/^(?:pin|passcode|password)/i.test(lead!)) return `${lead}[secret]`
      return value!.length >= 6 && /[A-Za-z]/.test(value!) && !harmless(value!) ? `${lead}[secret]` : null
    },
  },
  key('email', /[A-Za-z0-9._%+-]{1,64}(?:@|%40)(?:[A-Za-z0-9-]{1,63}\.){1,8}[A-Za-z]{2,24}/g),
  key('phone number', /(?<![\w+./-])\+\d{1,3}[ .-]?(?:\(\d{1,4}\)[ .-]?)?(?:\d[ .-]?){5,12}\d(?![\w-])/g),
  key('phone number', /(?<![\w./-])(?:\(\d{3}\)[ .-]?|\d{3}[ .-])\d{3}[ .-]\d{4}(?![\w-])/g),
  {
    type: 'phone number',
    pattern: /\b((?:phone|mobile|cell|call|sms|whatsapp)\D{0,12}?)(\d{7,15})\b/gi,
    into: (_, lead) => `${lead}[phone number]`,
  },
  { type: 'home directory', pattern: /(?:file:\/\/)?(?:\/(?:Users|home)\/|\b[A-Za-z]:\\Users\\)[^/\\\s"'`:;,)\]<>|]+/g, into: () => '~' },
  // A project folder of Claude Code's is its path with dashes, the user's name in it.
  { type: 'home directory', pattern: /-(?:Users|home)-[A-Za-z0-9_.]+(?=-|\b)/g, into: () => '-~' },
]

/** A commit SHA or a UUID, which a record needs to lead back to its evidence. */
const KEPT = /\b(?:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|(?:[0-9a-f]{40}|[0-9A-F]{40}))\b/g

const kindOf = (char: string) => (/[a-z]/.test(char) ? 1 : /[A-Z]/.test(char) ? 2 : /\d/.test(char) ? 3 : 0)

/** Bits a character, by how often each one comes up in `text`. */
function entropy(text: string): number {
  const counts = new Map<string, number>()
  for (const char of text) counts.set(char, (counts.get(char) ?? 0) + 1)
  return [...counts.values()].reduce((sum, count) => sum - (count / text.length) * Math.log2(count / text.length), 0)
}

/** How often a character is of another kind than the one before it: lower, upper, or digit. A name changes seldom, a key all the time. */
function changes(text: string): number {
  let count = 0
  for (let at = 1; at < text.length; at++) if (kindOf(text[at]!) !== kindOf(text[at - 1]!)) count++
  return count / (text.length - 1)
}

/** How much of `text` is words, so that a long camelCase name isn't taken for a key. */
const wordy = (text: string) => (text.match(/[A-Z]?[a-z]{3,}/g) ?? []).join('').length / text.length

function randomPart(part: string): boolean {
  // Hex under 32 is a short hash in a branch or a folder's name.
  if (/^[0-9a-fA-F]+$/.test(part)) return part.length >= 32
  if (part.length < 16 || entropy(part) < 3.2) return false
  const mixed = /[a-z]/.test(part) && /[A-Z]/.test(part)
  const numbered = /\d/.test(part) && /[A-Za-z]/.test(part)
  if (!mixed && !numbered) return false
  return (part.match(/\d+/g)?.length ?? 0) >= 4 || (changes(part) >= 0.25 && wordy(part) < 0.5)
}

/** Whether a long run of letters and digits reads as generated rather than as a path or a name. */
function looksRandom(run: string): boolean {
  const parts = run.split(/[/_+=-]+/)
  if (parts.some(randomPart)) return true
  const joined = parts.join('')
  return joined.length >= 24 && /[a-z]/.test(joined) && /[A-Z]/.test(joined) && /\d/.test(joined) && changes(joined) >= 0.35 && entropy(joined) >= 4 && wordy(joined) < 0.35
}

export function redact(text: string): { text: string; found: Found } {
  const found: Found = {}
  const took = (type: string) => (found[type] = (found[type] ?? 0) + 1)
  // Characters nobody sees, controls and Unicode's formatting marks, would split a key so that no rule
  // knows it, and a brief that drops them would then show it whole. The joiners that words and emoji
  // need stay, except inside a run of ASCII.
  let clean = text
    .replace(/\r\n?/g, '\n')
    .replace(/(?<=[!-~])[\u200c\u200d]+(?=[!-~])/g, '')
    .replace(/(?![\n\t\u200c\u200d])[\p{Cc}\p{Cf}]/gu, '')
  const home = homedir()
  if (home.length > 1) {
    const parts = clean.split(home)
    if (parts.length > 1) found['home directory'] = parts.length - 1
    clean = parts.join('~')
  }
  for (const { type, pattern, into } of RULES)
    clean = clean.replace(pattern, (...args) => {
      const [match, ...groups] = args as [string, ...string[]]
      const replaced = into ? into(match, ...groups) : `[${type}]`
      if (replaced === null) return match
      took(type)
      return replaced
    })
  const kept: string[] = []
  clean = clean.replace(KEPT, (match) => `\u0000${kept.push(match) - 1}\u0000`)
  clean = clean.replace(/[A-Za-z0-9+/_=-]{24,}/g, (run) => {
    if (!looksRandom(run)) return run
    took('high-entropy string')
    return '[high-entropy string]'
  })
  clean = clean.replace(/\u0000(\d+)\u0000/g, (_, at: string) => kept[Number(at)]!)
  return { text: clean, found }
}
