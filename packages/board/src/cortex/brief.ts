import type { Entry } from './entries.ts'
import type { Brief, BriefQuery } from './types.ts'

export function brief(_entries: readonly Entry[], _query: BriefQuery): Brief {
  throw new Error('brief: not built yet')
}

export function briefMarkdown(_brief: Brief): string {
  throw new Error('briefMarkdown: not built yet')
}
