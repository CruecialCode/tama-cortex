import type { Command } from './main.ts'

export const log: Command = {
  spec: { name: 'log', description: 'post to the channel its kind belongs in', arguments: [], options: [], examples: [] },
  async run(_args, { usage }) {
    throw usage("log isn't built yet.")
  },
}
