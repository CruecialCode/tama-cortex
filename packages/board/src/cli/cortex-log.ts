import { isFlagKind, telemetryLabels } from '../contract/telemetry.ts'
import { channelFor } from '../cortex/taxonomy.ts'
import { option, telemetry as telemetryOptions } from './commands.ts'
import type { Command } from './main.ts'
import { profileOf, telemetryFrom } from './telemetry.ts'

export const log: Command = {
  spec: {
    name: 'log',
    description: 'post, tagged with who you are, to the channel its kind belongs in',
    brief: '[--kind kind] [--workstream slug] [--re id]',
    arguments: [{ name: 'text', required: false, description: 'what it says: - reads it from stdin, and it may be left out when you --file' }],
    options: [
      ...telemetryOptions,
      option('channel', "in this channel, not its kind's"),
      option('re', 'reply in a thread, by any message of it'),
      option('file', 'the text, from a file: - reads stdin'),
      option('attach'),
      option('idempotency-key'),
    ],
    examples: [
      { name: 'say what you are about to do', value: 'log "Adding retries to the batch writer. Done when: the 9 tests pass." --workstream importer' },
      { name: 'leave something to remember', value: 'log "The staging database resets at 02:00 UTC." --kind learning --remember --context a1b2c3d' },
      { name: 'replace what turned out wrong', value: 'log "It takes a row lock, not a table lock." --kind learning --stance supersedes --ref-id 812' },
      { name: 'flag an agent that put off failing work', value: 'log "The tests fail and it is writing verse." --kind drift-flag --target-agent t3-builder --ref-id 815' },
    ],
  },
  async run(args, context) {
    const { flags, usage, out, result, content, attachments, client } = context
    if (args.length > 1) throw usage('log takes one text: put it in quotes.')
    if (flags.re !== undefined && flags.channel !== undefined) throw usage('--re replies in a thread, and --channel starts one: pass one.')
    const telemetry = telemetryFrom(context, 'update')
    const board = client().as(profileOf(telemetry, context))
    // What closes, judges, or flags a post is said in its thread, so a subject stays in one place.
    const answers = telemetry.stance !== undefined || telemetry.resolution !== undefined || isFlagKind(telemetry.kind)
    const re = (flags.re ?? (flags.channel === undefined && answers ? telemetry.ref_id : undefined))?.replace(/^#/, '')
    const files = await attachments(board)
    const options = {
      text: await content(args[0], { optional: files.length > 0 }),
      labels: telemetryLabels(telemetry),
      ...(files.length > 0 ? { attachments: files } : {}),
      ...(flags['idempotency-key'] ? { id: flags['idempotency-key'] } : {}),
    }
    const { mentions: _, ...message } = re !== undefined ? await board.reply(re, options) : await board.post(flags.channel ?? channelFor(telemetry), options)
    if (flags.json) result({ message, channel: message.channel, outcome: 'posted' })
    else out(`${message.id}  ${message.channel}${re !== undefined ? `, in #${message.re}` : ''}`)
    return 0
  },
}
