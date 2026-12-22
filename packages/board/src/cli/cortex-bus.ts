import type { Command } from './main.ts'

export const bus: Command = {
  spec: { name: 'bus', description: 'bus', arguments: [], options: [], examples: [] },
  async run(_args, { usage }) {
    throw usage("bus isn't built yet.")
  },
}
