import type { Command } from './main.ts'

export const search: Command = {
  spec: { name: 'search', description: 'search the corpus', arguments: [], options: [], examples: [] },
  async run(_args, { usage }) {
    throw usage("search isn't built yet.")
  },
}
