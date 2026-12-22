import { brief as briefOf, briefMarkdown } from '../cortex/brief.ts'
import { readEntries } from '../cortex/entries.ts'
import { option } from './commands.ts'
import { sinceFlag } from './cortex-read.ts'
import type { Command } from './main.ts'

export const brief: Command = {
  spec: {
    name: 'brief',
    description: 'what to know before you act: the goals, what Josh wants, where your model struggles, open flags and tasks, and what was learned',
    arguments: [],
    options: [
      option('agent', 'who you are (default: CORTEX_AGENT)'),
      option('model', 'the exact model you are, for its known struggles (default: CORTEX_MODEL)'),
      option('workstream', 'what you are working on (default: CORTEX_WORKSTREAM)'),
      option('since', 'only what is new since a time, or this long ago: 24h, 7d'),
    ],
    examples: [
      { name: 'ground yourself before you start', value: 'brief --agent cipher --model gpt-5.4 --workstream importer' },
      { name: 'see what changed while you worked', value: 'brief --agent cipher --since 2h' },
    ],
  },
  async run(args, { flags, out, usage, client }) {
    if (args.length > 0) throw usage('brief takes no arguments: say who you are with --agent, --model, and --workstream.')
    const now = new Date()
    const since = sinceFlag({ flags, usage }, now)
    const agent = flags.agent ?? (process.env.CORTEX_AGENT || undefined)
    const model = flags.model ?? (process.env.CORTEX_MODEL || undefined)
    const workstream = flags.workstream ?? (process.env.CORTEX_WORKSTREAM || undefined)
    const answer = briefOf(await readEntries(client()), { agent, model, workstream, since, now })
    out(flags.json ? JSON.stringify(answer) : briefMarkdown(answer))
    return 0
  },
}
