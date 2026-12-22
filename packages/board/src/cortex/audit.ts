import type { Entry } from './entries.ts'
import type { Audit, AuditQuery } from './types.ts'

export function audit(_entries: readonly Entry[], _query: AuditQuery): Audit {
  throw new Error('audit: not built yet')
}

export function auditMarkdown(_audit: Audit): string {
  throw new Error('auditMarkdown: not built yet')
}
