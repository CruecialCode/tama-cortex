import { CHANNELS } from './taxonomy.ts'

/** Makes a board a Tama Cortex: each default channel it doesn't have. Again, it changes nothing. */
export async function seedCortex(team: { createChannel(path: string): Promise<{ created: boolean }> }): Promise<{ created: string[] }> {
  const created: string[] = []
  // One at a time: each is a write to one log.
  for (const { path } of CHANNELS) if ((await team.createChannel(path)).created) created.push(path)
  return { created }
}
