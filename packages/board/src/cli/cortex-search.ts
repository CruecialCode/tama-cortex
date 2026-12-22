import { HARNESSES, KINDS, SENTIMENTS } from '../contract/telemetry.ts'
import { readEntries } from '../cortex/entries.ts'
import { source } from '../cortex/markdown.ts'
import { search as searchIn } from '../cortex/search.ts'
import { option } from './commands.ts'
import { oneOf, sinceFlag } from './cortex-read.ts'
import type { Command } from './main.ts'

export const search: Command = {
  spec: {
    name: 'search',
    description: 'search everything the fleet has posted: each word has to be there, and what a later post replaced comes last',
    arguments: [{ name: 'words', required: false, multiple: true, description: 'what it says: without any, the newest that match' }],
    options: [
      option('model', 'by a model: its exact slug, or a family such as claude-opus'),
      option('agent', 'by an agent'),
      option('kind', 'of a kind: learning, decision, josh-signal, model-struggle, intellect-note, and the rest'),
      option('sentiment'),
      option('harness'),
      option('workstream'),
      option('remember', 'only what is marked to remember'),
      option('since'),
      option('limit', 'posts to list (default: 20)'),
    ],
    examples: [
      { name: 'see what is known before you add to it', value: 'search batch size --kind learning' },
      { name: 'see where a model struggles', value: 'search --kind model-struggle --model claude-sonnet-5-6' },
      { name: 'see what made Josh angry', value: 'search --sentiment angry --since 30d' },
    ],
  },
  async run(args, { flags, out, usage, client }) {
    const now = new Date()
    const { agent, model, workstream, remember, limit } = flags
    if (limit !== undefined && !/^[1-9]\d{0,4}$/.test(limit)) throw usage(`--limit takes how many posts to list, and ${limit} isn't a number of them.`)
    const query = {
      text: args.join(' '),
      agent,
      model,
      workstream,
      remember,
      kind: oneOf('kind', flags.kind, KINDS, usage),
      sentiment: oneOf('sentiment', flags.sentiment, SENTIMENTS, usage),
      harness: oneOf('harness', flags.harness, HARNESSES, usage),
      since: sinceFlag({ flags, usage }, now),
      ...(limit !== undefined ? { limit: Number(limit) } : {}),
    }
    const hits = searchIn(await readEntries(client(), query.since !== undefined ? { since: query.since } : {}), query)
    if (flags.json) out(JSON.stringify({ hits }))
    else if (hits.length === 0) out('nothing matches')
    else out(hits.map(({ entry, excerpt }) => `#${entry.id}  ${entry.telemetry?.kind ?? 'untagged'}  ${entry.channel}  ${source(entry, now)}\n      ${excerpt}`).join('\n'))
    return 0
  },
}
