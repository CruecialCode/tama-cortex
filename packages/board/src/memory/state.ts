// What a cortex remembers of its own sending, under its home: which logs went, so `--all` is quick the
// second time, and which sessions were forgotten, so that no sync brings one back unasked. It holds
// hashes of paths, never a path: a folder's name can say what it shouldn't.
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { Place } from './types.ts'

const Sent = z.object({ size: z.number(), mtime: z.number(), session: z.string().nullable(), dropped: z.number() })
export type Sent = z.infer<typeof Sent>
const Kept = z.object({ logs: z.record(z.string(), Sent).default({}), forgotten: z.array(z.string()).default([]) })
type Kept = z.infer<typeof Kept>

const fileIn = (home: string) => join(home, 'memory', 'sync.json')
export const logKey = (path: string): string => createHash('sha256').update(path).digest('hex').slice(0, 32)

/** What was sent to one server's bank: another keeps its own. */
export async function readState(home: string, { url, bank }: Place) {
  const place = `${url} ${bank}`
  let all: Record<string, Kept> = {}
  try {
    all = z.record(z.string(), Kept).parse(JSON.parse(await readFile(fileIn(home), 'utf8')))
  } catch {
    // None yet, or one that can't be read: everything is sent again, which adds nothing.
  }
  const kept = all[place] ?? { logs: {}, forgotten: [] }
  all[place] = kept
  return {
    ...kept,
    async save(): Promise<void> {
      await mkdir(join(home, 'memory'), { recursive: true, mode: 0o700 })
      const next = `${fileIn(home)}.${process.pid}`
      await writeFile(next, `${JSON.stringify(all)}\n`, { mode: 0o600 })
      await rename(next, fileIn(home))
    },
  }
}
export type State = Awaited<ReturnType<typeof readState>>
