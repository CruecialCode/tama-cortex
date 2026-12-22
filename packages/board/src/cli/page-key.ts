// The key to a cortex's inspector. Any process that can reach the port can load the page, so on a server
// that is always up, a page that carried its own credential would hand your record, and your name to
// post under, to all of them. The key is in a file only you can read, and `cortex open` brings it.
import { randomBytes } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const fileIn = (dir: string) => join(dir, 'inspector.key')

/** The key kept in `dir`, or null when there is none. */
export const readKey = (dir: string): Promise<string | null> =>
  readFile(fileIn(dir), 'utf8').then(
    (key) => key.trim() || null,
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    },
  )

/** The key kept in `dir`, made the first time. It outlives a restart, so a page you opened keeps working. */
export async function keyIn(dir: string): Promise<string> {
  const known = await readKey(dir)
  if (known !== null) return known
  const key = randomBytes(24).toString('base64url')
  await writeFile(fileIn(dir), `${key}\n`, { mode: 0o600 })
  return key
}

/** The page's address with its key after `#`, which a browser keeps to itself: no request and no log has it. */
export const withKey = (origin: string, key: string): string => `${origin}/#key=${key}`
