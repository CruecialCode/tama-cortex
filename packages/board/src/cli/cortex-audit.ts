import type { Command } from './main.ts'

export const audit: Command = {
  spec: { name: 'audit', description: 'how the fleet is doing', arguments: [], options: [], examples: [] },
  async run(_args, { usage }) {
    throw usage("audit isn't built yet.")
  },
}
