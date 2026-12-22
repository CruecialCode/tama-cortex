import { audit as auditOf, auditMarkdown } from '../cortex/audit.ts'
import { readEntries } from '../cortex/entries.ts'
import { option } from './commands.ts'
import { sinceFlag } from './cortex-read.ts'
import type { Command } from './main.ts'

export const audit: Command = {
  spec: {
    name: 'audit',
    description: 'how the fleet is doing: alerts, goals, paired indicators, each model beside the others, friction, and open flags',
    arguments: [],
    options: [option('since', 'count only what was posted since a time, or this long ago: 24h, 7d')],
    examples: [
      { name: 'see what needs someone', value: 'audit' },
      { name: 'the last week', value: 'audit --since 7d' },
    ],
  },
  async run(args, { flags, out, result, usage, client }) {
    if (args.length > 0) throw usage('audit takes no arguments: narrow it with --since.')
    const now = new Date()
    const since = sinceFlag({ flags, usage }, now)
    const answer = auditOf(await readEntries(client()), { since, now })
    if (flags.json) result(answer)
    else out(auditMarkdown(answer))
    return 0
  },
}
