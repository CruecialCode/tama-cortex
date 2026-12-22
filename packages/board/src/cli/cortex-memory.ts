import type { Command } from './main.ts'

export const memory: Command = {
  spec: { name: 'memory', description: 'memory', arguments: [], options: [], examples: [] },
  async run(_args, { usage }) {
    throw usage("memory isn't built yet.")
  },
}
