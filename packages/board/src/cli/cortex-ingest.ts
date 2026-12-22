import type { Command } from './main.ts'

export const ingest: Command = {
  spec: { name: 'ingest', description: 'distill a session log into posts', arguments: [], options: [], examples: [] },
  async run(_args, { usage }) {
    throw usage("ingest isn't built yet.")
  },
}
