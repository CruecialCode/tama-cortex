// docs/ARCHITECTURE.md is what an agent reads before it changes the cortex, and docs/MEMORY.md what it
// reads before it trusts the memory, so a name either gives that isn't there sends the agent after
// nothing. A command, a flag, a path, or a setting they name has to be real.
import { execFileSync } from 'node:child_process'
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
const MEMORY = resolve(ROOT, 'docs/MEMORY.md')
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
    for (const [file, body] of [[DOC, text], [MEMORY, read(MEMORY)], [resolve(ROOT, 'README.md'), readme]] as const) {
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

  it('has no em dash, in itself, in the memory document, or in the README', () => {
    expect([text, read(MEMORY), readme].filter((body) => body.includes(String.fromCodePoint(0x2014)))).toEqual([])
  })
})

describe('docs/MEMORY.md', () => {
  const doc = read(MEMORY)
  const plain = doc.replace(/^```[\s\S]*?^```$/gm, '')
  const named = [...new Set([...plain.matchAll(/`([^`]+)`/g)].map((match) => match[1]!.replace(/\s+/g, ' ')))]
  const typed = [...doc.matchAll(/^```bash\n([\s\S]*?)^```$/gm)].flatMap((block) => block[1]!.split('\n')).filter(Boolean)
  const installer = resolve(ROOT, 'integrations/memory')
  const help = execFileSync(process.execPath, [resolve(installer, 'setup.mjs'), '--help'], { encoding: 'utf8' })

  it('types only commands, subcommands, and flags there are', () => {
    const subcommands = new Map(cortex.memory!.spec.subcommands!.map((one) => [one.name, new Set([...one.options.map((option) => option.name), 'json'])]))
    const wrong = (line: string): boolean => {
      const words = line.split('#')[0]!.trim().split(/\s+/)
      const flags = words.filter((word) => /^--[a-z]/.test(word)).map((word) => word.slice(2))
      if (words[0] === 'scripts/setup-memory.sh') return flags.some((flag) => !help.includes(`--${flag}`))
      if (words[0] !== 'cortex') return true
      if (words[1] !== 'memory') return !COMMANDS.has(words[1]!) || flags.some((flag) => !FLAGS.has(flag))
      // `cortex memory`, then a subcommand and its own flags.
      return words[2] !== undefined && (!subcommands.has(words[2]) || flags.some((flag) => !subcommands.get(words[2]!)!.has(flag)))
    }
    expect(typed.length).toBeGreaterThan(20)
    expect([...typed, ...named.filter((span) => /^(cortex|scripts\/setup-memory\.sh) /.test(span))].filter(wrong)).toEqual([])
  })

  it('names files of this repository that are there, and environment variables the code reads', () => {
    const paths = named.filter((span) => /^(docs|packages|integrations|scripts|skills)\/[^ ]*$/.test(span))
    expect(paths.length).toBeGreaterThan(3)
    expect(paths.filter((path) => !there(path))).toEqual([])
    const code = [...source, ...sources(installer).filter((file) => file.length < 100_000)].join('\n')
    expect(named.filter((span) => /^(CORTEX|CLAUDE|CODEX)_[A-Z_]+$/.test(span) && !code.includes(span))).toEqual([])
  })

  it('has every setting the installer changes, with the value it gives', async () => {
    const { hindsightEnv, layout, PROVIDERS } = (await import(resolve(installer, 'settings.mjs'))) as {
      hindsightEnv(at: object, config: object): Record<string, string>
      layout(root: string): object
      PROVIDERS: Record<string, { host?: string; model: string }>
    }
    const set = hindsightEnv(layout('/memory'), { port: 8888, dbPort: 8889, llm: null })
    /** What every process starts with, which is no setting of Hindsight's. */
    const base = new Set(['HOME', 'PATH', 'TMPDIR', 'LANG', 'LC_ALL'])
    /** Where this install keeps a file, and the port and name it is given: told of in the text around the table. */
    const ours = /_(PATH|NAME_OR_PATH|KEY_FILE)$|^(PGPASSFILE|HINDSIGHT_API_PORT|HINDSIGHT_API_WORKER_ID)$/
    expect(Object.keys(set).filter((name) => !base.has(name) && !ours.test(name) && !named.includes(name))).toEqual([])
    const rows = [...doc.matchAll(/^\| `(HINDSIGHT_API_[A-Z_]+)` \|[^|]*\| `([^`]+)`[^|]*\|/gm)]
    expect(rows.length).toBeGreaterThan(5)
    for (const [, name, value] of rows) expect([name, set[name!]]).toEqual([name, value])
    // Who each LLM sends to, and the model asked.
    for (const [name, { host, model }] of Object.entries(PROVIDERS)) {
      const row = doc.split('\n').find((line) => line.startsWith('| `') && line.split('|')[1]!.includes(`\`${name}\``))
      expect(row, name).toContain(model)
      if (host) expect(row, name).toContain(host)
    }
  })
})
