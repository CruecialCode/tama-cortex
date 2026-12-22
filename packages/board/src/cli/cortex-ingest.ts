import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { BoardError } from '../client/client.ts'
import { AgentSlug, HARNESSES, ModelSlug, telemetryLabels, WorkstreamSlug, type Harness } from '../contract/telemetry.ts'
import { isTagged, readEntries } from '../cortex/entries.ts'
import { channelFor } from '../cortex/taxonomy.ts'
import { digestOf, digestText } from '../ingest/digest.ts'
import { latestLog, SOURCES, type Source } from '../ingest/latest.ts'
import { BadLine, fromFile, fromSession, keyOf, redactedIn, type Drafts, type Post, type Who } from '../ingest/posts.ts'
import { redact, said } from '../ingest/redact.ts'
import { readSession, type Session } from '../ingest/session.ts'
import { option, type CliOption } from './commands.ts'
import type { Command, CommandContext } from './main.ts'
import { fromEnvironment, profileOf } from './telemetry.ts'

/** Flags only this command has. */
const own = (name: string, description: string): CliOption => ({ name, type: 'boolean', description })

/** A signals file's most: what an agent distilled, not a log. */
const FILE_MAX = 5 * 1024 * 1024

/** What each identity flag takes, checked before anything is read. */
const SHAPES = { agent: AgentSlug, model: ModelSlug, harness: z.enum(HARNESSES), workstream: WorkstreamSlug }

/** A file's path as it can be shown: no home directory in it. */
const shown = (path: string) => redact(path).text

const unreadable = (usage: CommandContext['usage'], path: string, error: unknown) => {
  const code = (error as NodeJS.ErrnoException).code
  if (code === 'ENOENT') return usage(`There's no file at ${shown(path)}.`)
  if (typeof code !== 'string') return error
  return usage(`${shown(path)} can't be read (${code}).`)
}

async function signalsFrom(path: string, usage: CommandContext['usage']): Promise<string> {
  let content: Buffer
  if (path === '-') {
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of process.stdin) {
      chunks.push(chunk as Buffer)
      if ((size += (chunk as Buffer).length) > FILE_MAX) break
    }
    content = Buffer.concat(chunks)
  } else {
    try {
      content = await readFile(path)
    } catch (error) {
      throw unreadable(usage, path, error)
    }
  }
  if (content.length > FILE_MAX) throw usage('--file takes what an agent distilled, at most 5 MB. For a session log, pass it as the argument.')
  return content.toString('utf8')
}

async function sessionFrom(args: string[], latest: boolean, { flags, usage }: CommandContext): Promise<{ session: Session; path: string }> {
  let path = args[0]
  if (latest) {
    if (path !== undefined && !(SOURCES as readonly string[]).includes(path)) throw usage(`--latest takes ${SOURCES.join(' or ')}, or nothing for the newest of both.`)
    const found = await latestLog(path as Source | undefined)
    if (found === null) throw usage(`There's no ${path ?? 'Claude Code or Codex'} session log on this machine.`)
    path = found
  }
  if (path === undefined) throw usage(`Pass a session log, --latest, or --file with what you distilled.`)
  let session: Session | null
  try {
    session = await readSession(path)
  } catch (error) {
    throw unreadable(usage, path, error)
  }
  if (session === null) throw usage(`Nothing in ${shown(path)} reads as a session log: Claude Code's, Codex's, or lines of { role, text }.`)
  return { session, path }
}

/** A post's lines in a preview. */
function preview(post: Post): string {
  const { kind, josh_sentiment, agent, model, harness, context_refs } = post.telemetry
  const place = post.re === undefined ? channelFor(post.telemetry) : `in the thread of #${post.re}`
  return [
    [kind, place, josh_sentiment].filter(Boolean).join('  '),
    `  by ${agent} on ${model} in ${harness}${context_refs ? `, from ${context_refs.join(' ')}` : ''}`,
    `  ${post.text.replace(/\n/g, '\n  ')}`,
    ...(Object.keys(post.redacted).length > 0 ? [`  redacted  ${said(post.redacted)}`] : []),
  ].join('\n')
}

type Outcome = { post: Post; outcome: 'preview' | 'posted' | 'already there'; id?: string; channel: string }

/** Posts what isn't on the board yet. Every post it answers is looked up first, so a wrong one stops all of them. */
async function send(drafts: Drafts, context: CommandContext): Promise<Outcome[]> {
  const { client, usage, flags } = context
  const board = client()
  const there = new Map((await readEntries(board)).flatMap((entry) => (isTagged(entry) ? [[keyOf(entry.text, entry.telemetry), entry] as const] : [])))
  for (const post of drafts.posts) {
    if (post.re === undefined) continue
    try {
      await board.thread(post.re)
    } catch (error) {
      if (!(error instanceof BoardError && error.status === 404)) throw error
      throw usage(`${post.line === undefined ? '' : `line ${post.line}: `}ref_id: there is no post #${post.re} to answer.`)
    }
  }
  const sent: Outcome[] = []
  const added = new Map<string, Outcome>()
  for (const post of drafts.posts) {
    const key = keyOf(post.text, post.telemetry)
    const found = there.get(key) ?? added.get(key)
    if (found) {
      sent.push({ post, outcome: 'already there', id: found.id!, channel: found.channel })
      continue
    }
    const as = board.as(profileOf(post.telemetry, { flags, usage }))
    const options = { text: post.text, labels: telemetryLabels(post.telemetry), id: key }
    const message = post.re === undefined ? await as.post(channelFor(post.telemetry), options) : await as.reply(post.re, options)
    const outcome: Outcome = { post, outcome: 'posted', id: message.id, channel: message.channel }
    added.set(key, outcome)
    sent.push(outcome)
  }
  return sent
}

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`

export const ingest: Command = {
  spec: {
    name: 'ingest',
    description: 'distill a session log into posts, redacted: it previews until --post',
    brief: '<log> | --latest [claude|codex] | --file signals [--post]',
    arguments: [{ name: 'log', required: false, description: 'a session log (.jsonl), or with --latest, claude or codex' }],
    options: [
      own('digest', 'print what an agent needs to distill the session, and post nothing'),
      option('file', 'what an agent distilled, one JSON object a line: - reads stdin'),
      own('post', 'post what the preview shows'),
      own('latest', 'the newest Claude Code or Codex log on this machine'),
      option('agent', 'whose session it was'),
      option('model', 'its exact model, over what the log says'),
      option('harness', 'where it ran, over what the log says: t3-code for one it ran'),
      option('workstream'),
      option('context', 'what every post rests on, such as session:<id>'),
    ],
    examples: [
      { name: 'see your own session as a digest to distill', value: 'ingest --latest claude --digest' },
      { name: 'preview what you distilled', value: 'ingest --file signals.jsonl --context session:5f0c' },
      { name: 'post what rules find in a log', value: 'ingest session.jsonl --post' },
    ],
  },
  async run(args, context) {
    const { flags, usage, out, result } = context
    const given = flags as Record<string, unknown>
    const [digest, post, latest] = [given.digest === true, given.post === true, given.latest === true]
    if (args.length > 1) throw usage('ingest takes one log.')
    if (flags.file !== undefined && (args.length > 0 || latest || digest)) throw usage('--file posts what was distilled: leave out the log, --latest, and --digest.')
    if (digest && post) throw usage('--digest posts nothing: distill it, then pass --file with --post.')
    for (const [flag, shape] of Object.entries(SHAPES)) {
      const value = given[flag]
      const parsed = value === undefined ? null : shape.safeParse(value)
      if (parsed && !parsed.success) throw usage(`--${flag}: ${parsed.error.issues[0]!.message}.`)
    }
    const who: Who = {
      flags: { agent: flags.agent, model: flags.model, harness: flags.harness, workstream: flags.workstream },
      environment: fromEnvironment(),
      context: flags.context ?? [],
    }

    let drafts: Drafts
    let from: { session: Session; path: string } | null = null
    if (flags.file !== undefined) {
      try {
        drafts = fromFile(await signalsFrom(flags.file, usage), who)
      } catch (error) {
        if (error instanceof BadLine) throw usage(`Nothing was posted. ${error.message}.`)
        throw error
      }
    } else {
      from = await sessionFrom(args, latest, context)
      if (digest) {
        // What a flag says of the session holds in its digest too.
        const session = { ...from.session, harness: (flags.harness as Harness | undefined) ?? from.session.harness, models: flags.model ? [flags.model] : from.session.models }
        if (flags.json) result({ digest: digestOf(session) })
        else out(digestText(session))
        return 0
      }
      const found = fromSession(from.session, who)
      // Only the agent comes from the environment: the model and harness are the session's, not this run's.
      if ('missing' in found) throw usage(`A post says its agent, exact model, and harness, and the log doesn't say all of them. Missing ${found.missing.join(', ')}${found.missing.includes('--agent') ? ' (or set CORTEX_AGENT)' : ''}.`)
      drafts = found
    }

    const outcomes: Outcome[] = post ? await send(drafts, context) : drafts.posts.map((one) => ({ post: one, outcome: 'preview', channel: channelFor(one.telemetry) }))
    const redacted = redactedIn(drafts.posts)
    if (flags.json) {
      result({
        ...(from ? { session: from.session.id } : {}),
        posts: outcomes.map(({ post: { text, telemetry, redacted, re }, outcome, id, channel }) => ({
          outcome,
          ...(id !== undefined ? { id } : {}),
          ...(re !== undefined && outcome === 'preview' ? { re } : { channel }),
          text,
          telemetry,
          redacted,
        })),
        private: drafts.private,
        skipped: drafts.skipped,
      })
      return 0
    }
    const lines = post
      ? outcomes.map(({ post: one, outcome, id, channel }) => `#${id}  ${one.telemetry.kind}  ${channel}${outcome === 'posted' ? '' : '  already there'}`)
      : outcomes.map(({ post: one }) => `${preview(one)}\n`)
    const notes = [
      from && `session   ${from.session.id}${latest ? `  ${shown(from.path)}` : ''}`,
      redacted && `redacted  ${redacted}`,
      drafts.private > 0 && `dropped   ${plural(drafts.private, 'message')} that named or read a private vault path`,
      ...drafts.skipped.map((why) => `skipped   ${why}`),
      from && from.session.left.unread > 0 && `unread    ${plural(from.session.left.unread, 'line')} too long or not a record`,
    ].filter(Boolean)
    const summary = post
      ? `${plural(outcomes.filter((one) => one.outcome === 'posted').length, 'post')} added, ${outcomes.filter((one) => one.outcome === 'already there').length} already there`
      : outcomes.length === 0
        ? `nothing to post${from ? ': --digest shows the session, for you to distill' : ''}`
        : `${plural(outcomes.length, 'post')}. nothing is posted until you pass --post`
    out([...lines, ...notes, summary].join('\n'))
    return 0
  },
}
