import { AgentSlug, ModelSlug, WorkstreamSlug } from '../contract/telemetry.ts'
import { brief as briefOf, briefMarkdown } from '../cortex/brief.ts'
import { readEntries } from '../cortex/entries.ts'
import { option } from './commands.ts'
import { sinceFlag } from './cortex-read.ts'
import type { Command } from './main.ts'
import { fromEnvironment } from './telemetry.ts'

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
  async run(args, { flags, out, result, usage, client }) {
    if (args.length > 0) throw usage('brief takes no arguments: say who you are with --agent, --model, and --workstream.')
    const now = new Date()
    const since = sinceFlag({ flags, usage }, now)
    const known = fromEnvironment()
    const { agent = known.agent, model = known.model, workstream = known.workstream } = flags
    // A name that fits nothing finds nothing, which reads as nothing to know.
    for (const [flag, value, shape] of [['agent', agent, AgentSlug], ['model', model, ModelSlug], ['workstream', workstream, WorkstreamSlug]] as const) {
      const issue = value === undefined ? undefined : shape.safeParse(value).error?.issues[0]
      if (issue) throw usage(`--${flag}: ${issue.message}.`)
    }
    const answer = briefOf(await readEntries(client()), { agent, model, workstream, since, now })
    if (flags.json) result(answer)
    else out(briefMarkdown(answer))
    return 0
  },
}
