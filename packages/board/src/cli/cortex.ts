// Tama Cortex's own commands, each a file of its own. The standalone `board` and `cortex` have them.
import { audit } from './cortex-audit.ts'
import { brief } from './cortex-brief.ts'
import { ingest } from './cortex-ingest.ts'
import { log } from './cortex-log.ts'
import { search } from './cortex-search.ts'
import type { Command } from './main.ts'

/** In the order help lists them. */
export const cortex: Record<string, Command> = { brief, log, search, audit, ingest }
