import type { Command } from './main.ts'

export const brief: Command = {
  spec: { name: 'brief', description: 'what to know before you act', arguments: [], options: [], examples: [] },
  async run(_args, { usage }) {
    throw usage("brief isn't built yet.")
  },
}
