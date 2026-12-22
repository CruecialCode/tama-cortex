// docs/ARCHITECTURE.md is what an agent reads before it changes the cortex, so a name it gives that
// isn't there sends the agent after nothing. Every name in code font has to be real.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { commands, options, type CliCommand } from '../src/cli/commands.ts'
import { open } from '../src/cli/cortex-open.ts'
import { cortex } from '../src/cli/cortex.ts'
import { local } from '../src/cli/local.ts'
import * as brain from '../src/cortex/index.ts'
import { BRIEF_MAX } from '../src/cortex/brief.ts'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const PACKAGE = resolve(ROOT, 'packages/board')
const DOC = resolve(ROOT, 'docs/ARCHITECTURE.md')
const read = (file: string) => readFileSync(file, 'utf8')

const text = read(DOC)
/** The README's part about this fork: the rest is board's. */
const readme = read(resolve(ROOT, 'README.md')).split("The rest of this file is board's own.")[0]!
const prose = text.replace(/^```[\s\S]*?^```$/gm, '')
const spans = [...new Set([...prose.matchAll(/`([^`]+)`/g)].map((match) => match[1]!.replace(/\s+/g, ' ')))]
/** The code spans in the line, or the wrapped list item, that starts with `start`. */
const after = (start: string) => {
  const item = prose.split(/\n(?=- |\| |\n)/).find((part) => part.trimStart().startsWith(start))
  return [...(item ?? '').slice(start.length).matchAll(/`([^`]+)`/g)].map((match) => match[1]!)
}

const sources = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? sources(resolve(dir, entry.name)) : [read(resolve(dir, entry.name))]))
const source = sources(resolve(PACKAGE, 'src'))
const inBrain = [...sources(resolve(PACKAGE, 'src/cortex')), read(resolve(PACKAGE, 'src/contract/telemetry.ts'))].join('\n')

const FIELDS = Object.keys(brain.Telemetry.shape)
const VALUES: readonly string[] = [...brain.HARNESSES, ...brain.KINDS, ...brain.SENTIMENTS, ...brain.STATUSES, ...brain.RESOLUTIONS, ...brain.STANCES]
const CHANNELS = brain.CHANNELS.map((channel) => channel.path)
const INDICATORS: readonly string[] = brain.audit([], { now: new Date() }).indicators.map((indicator) => indicator.id)
/** Names that are no identifier of the code: the project's own, a prefix, and a family of models. */
const WORDS = new Set(['vercel/board', 'cortex', '~/.tama-cortex', 't3-', 'claude-opus', 'packages/board'])

const COMMANDS = new Map<string, CliCommand>([...commands, ...Object.values({ ...local, ...cortex, open }).map((command) => command.spec)].map((command) => [command.name, command]))
const FLAGS = new Set<string>([...Object.keys(options), ...Object.values(cortex).flatMap((command) => command.spec.options.map((option) => option.name))])

const isChannel = (span: string) => /^(cortex|agent|work)\//.test(span)
const isPath = (span: string) => !span.includes(' ') && span.includes('/') && !isChannel(span) && !WORDS.has(span)
const there = (path: string) => existsSync(resolve(ROOT, path)) || existsSync(resolve(PACKAGE, path))

/** Whether a span names something that exists. */
function real(span: string): boolean {
  if (WORDS.has(span)) return true
  if (isChannel(span)) return span.includes('<') || CHANNELS.includes(span)
  if (isPath(span)) return there(span)
  const flags = [...span.matchAll(/(?<![\w-])--([a-z][a-z-]*)/g)].map((match) => match[1]!)
  if (flags.length > 0 && !span.startsWith('cortex ')) return flags.every((flag) => FLAGS.has(flag))
  if (span.startsWith('cortex ')) {
    const [name, sub] = span.split(' ').slice(1)
    const command = COMMANDS.get(name!)
    if (!command || !flags.every((flag) => FLAGS.has(flag))) return false
    return sub === undefined || sub.startsWith('-') || (command.subcommands?.some((one) => one.name === sub) ?? false)
  }
  if (/^(CORTEX|BOARD)_[A-Z]+$/.test(span)) return source.some((file) => file.includes(span))
  if (span === brain.TELEMETRY_LABEL_PREFIX || span in brain || FIELDS.includes(span) || VALUES.includes(span) || INDICATORS.includes(span)) return true
  // A state or an alert the brain answers with: a string or a property of it.
  return inBrain.includes(`'${span}'`) || new RegExp(`\\b${span.replace(/\W/g, '\\$&')}[?]?:`).test(inBrain)
}

describe('docs/ARCHITECTURE.md', () => {
  it('names nothing that is not there: paths, fields, kinds, channels, commands, and flags', () => {
    expect(spans.length).toBeGreaterThan(100)
    expect(spans.filter((span) => !real(span))).toEqual([])
    const kinds = [...prose.matchAll(/--kind ([a-z-]+)/g)].map((match) => match[1]!)
    expect(kinds.filter((kind) => !(brain.KINDS as readonly string[]).includes(kind))).toEqual([])
  })

  it('links to files and headings that exist', () => {
    for (const [file, body] of [[DOC, text], [resolve(ROOT, 'README.md'), readme]] as const) {
      const targets = [...body.matchAll(/\]\((?!https?:)([^)#]+)/g)].map((match) => match[1]!)
      expect(targets.length).toBeGreaterThan(0)
      expect(targets.filter((target) => !existsSync(resolve(dirname(file), target)))).toEqual([])
    }
  })

  it('has a row for every telemetry field and no other, with each value a field takes', () => {
    const rows = [...text.matchAll(/^\| `([a-z_]+)` \| (?:`--[a-z-]+`|none) \|(.*)\|$/gm)]
    expect(rows.map((row) => row[1])).toEqual(FIELDS)
    const values = (field: string) => [...rows.find((row) => row[1] === field)![2]!.matchAll(/`([^`]+)`/g)].map((match) => match[1])
    expect(values('harness')).toEqual(brain.HARNESSES)
    expect(values('josh_sentiment')).toEqual(brain.SENTIMENTS)
    expect(values('status')).toEqual(brain.STATUSES)
    expect(values('resolution')).toEqual(brain.RESOLUTIONS)
    expect(values('stance')).toEqual(brain.STANCES)
  })

  it('groups the kinds as the readers treat them, and leaves none out', () => {
    const flags = after('- Open until closed:')
    const knowledge = after('- Lasting knowledge:').filter((span) => span !== 'remember_for_later')
    const progress = after('- Progress:')
    const emergent = after('- Open-ended:')
    expect(flags).toEqual(brain.FLAG_KINDS)
    expect(knowledge.sort()).toEqual([...brain.KNOWLEDGE_KINDS].sort())
    expect(progress.sort()).toEqual([...brain.PROGRESS_KINDS].sort())
    expect(emergent).toEqual(brain.EMERGENT_KINDS)
    expect(new Set([...flags, ...knowledge, ...progress, ...emergent, ...after('- And')])).toEqual(new Set(brain.KINDS))
  })

  it('sends each kind to the channel it says, lists every shared channel, and gives the real limits', () => {
    const channels = brain.KINDS.map((kind) => brain.channelFor({ kind, agent: 'cipher', workstream: undefined })).filter((path) => path.startsWith('cortex/'))
    for (const path of [...channels, ...CHANNELS.filter((path) => path.startsWith('cortex/'))]) expect(spans).toContain(path)
    expect(text).toContain(`at most ${BRIEF_MAX.toLocaleString('en-US')} characters`)
    expect(text).toContain(`Below ${brain.MIN_SAMPLE} posts`)
  })

  it('has no em dash, in itself or in the README', () => {
    expect([text, readme].filter((body) => body.includes(String.fromCodePoint(0x2014)))).toEqual([])
  })
})
