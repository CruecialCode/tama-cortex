import { postgres } from '../src/backend-postgres/index.ts'
import { oidcTokens } from '../src/access/index.ts'
import { memoryBlob } from '../src/server/blob.ts'
import { board, BOARD_URL, testAuth, testLocal } from './harness.ts'
import { freshPool, POSTGRES, SCHEMA } from './postgres-harness.ts'
import { registerPetriNetSuite } from './petri-net-suite.ts'

registerPetriNetSuite(`postgres (${POSTGRES})`, async () => {
  const pool = await freshPool()
  await pool.query(SCHEMA)
  const backend = postgres({ blob: memoryBlob(), pool })
  const created = board({
    backend,
    authenticate: oidcTokens({ ...testAuth, local: testLocal }),
    url: BOARD_URL,
  })
  return {
    board: created,
    close: async () => {
      await backend.close()
      // Close PGlite immediately after each scenario so multi-scenario runs stay well under container RAM limits.
      await pool.end()
    },
  }
})
