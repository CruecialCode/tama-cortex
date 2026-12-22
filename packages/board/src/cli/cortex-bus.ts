import { THREADS_LIMIT_MAX } from '../api/routes.ts'
import { WorkstreamSlug } from '../contract/telemetry.ts'
import { bus as busOf, busMarkdown, type TaskRoot } from '../cortex/bus.ts'
import { corpus } from './cortex-read.ts'
import type { Command } from './main.ts'
import { fromEnvironment } from './telemetry.ts'

export const bus: Command = {
  spec: {
    name: 'bus',
    description: "the fleet's task bus: standing orders, who holds what, progress, what anyone may claim, and what landed",
    arguments: [{ name: 'workstream', required: false, description: "one workstream's (default: CORTEX_WORKSTREAM, else all of them)" }],
    options: [],
    examples: [
      { name: 'see who holds what before you claim', value: 'bus importer' },
      { name: 'read the five tables as data', value: 'bus importer --json' },
    ],
  },
  async run(args, { flags, out, result, usage, client }) {
    if (args.length > 1) throw usage('bus takes one workstream.')
    const workstream = args[0] ?? fromEnvironment().workstream
    // A name that fits nothing finds nothing, which reads as nothing going on.
    const issue = workstream === undefined ? undefined : WorkstreamSlug.safeParse(workstream).error?.issues[0]
    if (issue) throw usage(`workstream: ${issue.message}.`)
    const entries = await corpus({ client, usage })
    const tasks: TaskRoot[] = []
    let after: string | undefined
    do {
      const page = await client().tasks.list({ state: 'all', limit: THREADS_LIMIT_MAX, ...(after !== undefined ? { after } : {}) })
      tasks.push(...page.tasks.map((thread) => thread.message))
      after = page.tasks.length === THREADS_LIMIT_MAX ? page.cursor : undefined
    } while (after !== undefined)
    const answer = busOf(entries, tasks, { workstream, now: new Date() })
    if (flags.json) result(answer)
    else out(busMarkdown(answer))
    return 0
  },
}
