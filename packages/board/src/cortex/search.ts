import type { Entry } from './entries.ts'
import type { Hit, SearchQuery } from './types.ts'

export function search(_entries: readonly Entry[], _query: SearchQuery): Hit[] {
  throw new Error('search: not built yet')
}
