// Forgetting a session: its turns, the document Hindsight made of them with what was drawn from it, and
// its records of saving them, which keep the text after the work is done. Posts that cite the session are
// the board's, and stay.
import type { Client } from './client.ts'
import { MemoryError } from './error.ts'
import { sessionDocument } from './types.ts'

export type Kept = { turns: number | null; memories: number | null; records: number }

const savesOf = async (client: Client, id: string) => (await client.operations()).filter((operation) => operation.document_id === sessionDocument(id))

/** What the memory holds of a session: null for a part that isn't there. */
export async function keptOf(client: Client, id: string): Promise<Kept> {
  const [session, document, saves] = await Promise.all([client.session(id), client.document(sessionDocument(id)), savesOf(client, id)])
  return { turns: session?.turn_count ?? null, memories: document?.memory_unit_count ?? null, records: saves.length }
}

/** Removes it all, and says whether some of the server's work on it may still write. */
export async function forget(client: Client, id: string): Promise<{ pending: boolean }> {
  // The session first: with it gone, no save of it can start.
  await client.deleteSession(id)
  let pending = false
  for (const { id: operation, status } of await savesOf(client, id)) {
    try {
      // A save queued or under way would write the document again.
      if (status === 'pending' || status === 'processing') {
        await client.cancel(operation)
        pending ||= status === 'processing'
      }
      await client.deleteOperation(operation)
    } catch (error) {
      if (!(error instanceof MemoryError) || error.reason !== 'memory_failed') throw error
      pending = true
    }
  }
  await client.deleteDocument(sessionDocument(id))
  return { pending }
}
