// What a cortex remembers of its own sending, under its home: which logs went, so `--all` is quick the
// second time, and which sessions were forgotten, so that no sync brings one back unasked. It holds
// hashes of paths, never a path: a folder's name can say what it shouldn't.
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { MemoryError } from './error.ts'
import type { Place } from './types.ts'

// `turns` is how many the session held after it was sent: fewer now means the memory lost some.
const Sent = z.object({ size: z.number(), mtime: z.number(), session: z.string().nullable(), dropped: z.number(), turns: z.number().optional() })
export type Sent = z.infer<typeof Sent>
const Kept = z.object({ logs: z.record(z.string(), Sent).default({}), forgotten: z.array(z.string()).default([]) })
type Kept = z.infer<typeof Kept>

const fileIn = (home: string) => join(home, 'memory', 'sync.json')
export const logKey = (path: string): string => createHash('sha256').update(path).digest('hex').slice(0, 32)

/** What the file holds. None yet is empty. One that can't be read stops the run: it says what was forgotten. */
async function load(home: string): Promise<Record<string, Kept>> {
  try {
    return z.record(z.string(), Kept).parse(JSON.parse(await readFile(fileIn(home), 'utf8')))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw new MemoryError('state_unreadable', `Nothing was sent or forgotten: ${fileIn(home)} can't be read, and it lists what you forgot. Delete it to start over, and any session you forgot can be sent again.`)
  }
}

/** Every session forgotten on any server: another port or spelling of the same one must not bring it back. */
const forgottenIn = (all: Record<string, Kept>) => new Set(Object.values(all).flatMap((kept) => kept.forgotten))

/** What was sent to one server's bank: another keeps its own. */
export async function readState(home: string, { url, bank }: Place) {
  const place = `${url} ${bank}`
  const first = await load(home)
  const logs: Record<string, Sent> = { ...first[place]?.logs }
  const forgotten = forgottenIn(first)
  const added = new Set<string>()
  const revived = new Set<string>()
  return {
    logs,
    isForgotten: (session: string) => forgotten.has(session),
    forget(session: string): void {
      forgotten.add(session)
      added.add(session)
      revived.delete(session)
    },
    /** Its log was named, so it is wanted again. */
    revive(session: string): void {
      if (!forgotten.delete(session)) return
      added.delete(session)
      revived.add(session)
    },
    /** Whether another run has forgotten it since this one began. */
    forgottenSince: async (session: string): Promise<boolean> => !forgotten.has(session) && forgottenIn(await load(home)).has(session),
    async save(): Promise<void> {
      // Read again, so that what another run wrote meanwhile stays: a `forget` during a long sync.
      const all = await load(home)
      for (const kept of Object.values(all)) kept.forgotten = kept.forgotten.filter((id) => !revived.has(id))
      const kept = (all[place] ??= { logs: {}, forgotten: [] })
      kept.logs = { ...kept.logs, ...logs }
      kept.forgotten = [...new Set([...kept.forgotten, ...added])]
      await mkdir(join(home, 'memory'), { recursive: true, mode: 0o700 })
      const next = `${fileIn(home)}.${process.pid}`
      await writeFile(next, `${JSON.stringify(all)}\n`, { mode: 0o600 })
      await rename(next, fileIn(home))
    },
  }
}
export type State = Awaited<ReturnType<typeof readState>>
