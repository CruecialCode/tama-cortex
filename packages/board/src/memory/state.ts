// What a cortex remembers of its own sending, under its home: which logs went, so `--all` is quick the
// second time, and which sessions were forgotten, so that no sync brings one back unasked. It holds
// hashes of paths, never a path: a folder's name can say what it shouldn't.
import { createHash } from 'node:crypto'
import { appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { MemoryError } from './error.ts'
import type { Place } from './types.ts'

// `turns` is how many the session held after it was sent: fewer now means the memory lost some.
const Sent = z.object({ size: z.number(), mtime: z.number(), session: z.string().nullable(), dropped: z.number(), turns: z.number().optional() })
export type Sent = z.infer<typeof Sent>
const Kept = z.object({ logs: z.record(z.string(), Sent).default({}) })
type Kept = z.infer<typeof Kept>

const fileIn = (home: string) => join(home, 'memory', 'sync.json')
export const logKey = (path: string): string => createHash('sha256').update(path).digest('hex').slice(0, 32)

/**
 * The sessions forgotten and not wanted back, on any server: another port or spelling of the same one must
 * not bring one back. A file that is only ever added to, so that a `forget` run during a long sync is
 * never written over. The last line about a session is the one that holds.
 */
async function forgottenIn(home: string): Promise<Set<string>> {
  const path = join(home, 'memory', 'forgotten')
  let text = ''
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException
    if (code !== 'ENOENT') throw new MemoryError('state_unreadable', `Nothing was sent: ${path} can't be read (${code}), and it lists what you forgot.`)
  }
  const forgotten = new Set<string>()
  for (const line of text.split('\n')) {
    const [mark, id] = [line.slice(0, 1), line.slice(2)]
    if (mark === '-') forgotten.add(id)
    else if (mark === '+') forgotten.delete(id)
  }
  return forgotten
}

/** What was sent to one server's bank: another keeps its own. */
export async function readState(home: string, { url, bank }: Place) {
  const place = `${url} ${bank}`
  const load = async (): Promise<Record<string, Kept>> => {
    try {
      return z.record(z.string(), Kept).parse(JSON.parse(await readFile(fileIn(home), 'utf8')))
    } catch {
      // None yet, or one that can't be read: everything is sent again, which adds nothing.
      return {}
    }
  }
  const logs: Record<string, Sent> = { ...(await load())[place]?.logs }
  const forgotten = await forgottenIn(home)
  const note = async (mark: '+' | '-', session: string) => {
    await mkdir(join(home, 'memory'), { recursive: true, mode: 0o700 })
    await appendFile(join(home, 'memory', 'forgotten'), `${mark} ${session.replaceAll('\n', '')}\n`, { mode: 0o600 })
  }
  return {
    logs,
    isForgotten: (session: string) => forgotten.has(session),
    async forget(session: string): Promise<void> {
      forgotten.add(session)
      await note('-', session)
    },
    /** Its log was named, so it is wanted again. */
    async revive(session: string): Promise<void> {
      if (forgotten.delete(session)) await note('+', session)
    },
    /** Whether another run has forgotten it since this one began. */
    forgottenSince: async (session: string): Promise<boolean> => !forgotten.has(session) && (await forgottenIn(home)).has(session),
    async save(): Promise<void> {
      // Read again, so that what a run against another server wrote meanwhile stays.
      const all = await load()
      all[place] = { logs: { ...all[place]?.logs, ...logs } }
      await mkdir(join(home, 'memory'), { recursive: true, mode: 0o700 })
      const next = `${fileIn(home)}.${process.pid}`
      await writeFile(next, `${JSON.stringify(all)}\n`, { mode: 0o600 })
      await rename(next, fileIn(home))
    },
  }
}
export type State = Awaited<ReturnType<typeof readState>>
