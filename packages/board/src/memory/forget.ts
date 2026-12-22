// Forgetting a session: its turns, and the document Hindsight made of them, with what was drawn from
// it. Posts that cite it are the board's, and stay.
import type { Client } from './client.ts'
import { MemoryError } from './error.ts'
import { sessionDocument } from './types.ts'

export type Kept = { turns: number | null; memories: number | null }

/** What the memory holds of a session: null for a part that isn't there. */
export async function keptOf(client: Client, id: string): Promise<Kept> {
  const [session, document] = await Promise.all([client.session(id), client.document(sessionDocument(id))])
  return { turns: session?.turn_count ?? null, memories: document?.memory_unit_count ?? null }
}

/** Removes both, and says whether some of the server's work on it was still under way. */
export async function forget(client: Client, id: string): Promise<{ pending: boolean }> {
  // The session first: with it gone, no save of it can start.
  await client.deleteSession(id)
  // A save already queued would write the document again.
  let pending = false
  for (const operation of await client.operations()) {
    if (operation.document_id !== sessionDocument(id)) continue
    try {
      await client.cancel(operation.id)
    } catch (error) {
      if (!(error instanceof MemoryError) || error.reason === 'memory_not_running') throw error
      pending = true
    }
  }
  await client.deleteDocument(sessionDocument(id))
  return { pending }
}
