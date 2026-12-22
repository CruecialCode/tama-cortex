// Where the memory is, and whether it may be spoken to. The key and what was said go to this machine,
// or over https, and nowhere else.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BANK, DEFAULT_URL, type Place } from './types.ts'
import { MemoryError } from './error.ts'

/** A URL's host, when it can only be this machine. */
export const isThisMachine = (host: string): boolean => host === 'localhost' || host === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(host)

/** The memory's address as it may be shown: without whatever could be a secret in it. */
const shown = (url: URL) => `${url.protocol}//${url.host}${url.pathname}`.replace(/\/+$/, '')

/** `raw` as an address text and a key may be sent to. */
function address(raw: string, env: NodeJS.ProcessEnv): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new MemoryError('bad_address', 'CORTEX_MEMORY_URL is not a URL, like http://127.0.0.1:8888.')
  }
  if (url.username || url.password || url.search) throw new MemoryError('bad_address', 'CORTEX_MEMORY_URL takes no password and no query: the key goes in CORTEX_MEMORY_KEY.')
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isThisMachine(url.hostname)))
    throw new MemoryError('unsafe_address', `Nothing was sent: ${shown(url)} is not this machine, and only https keeps the key and the text private on the way there.`)
  // Newer Node sends even this machine's requests to a proxy the environment names, key and all.
  const asked = env.NODE_USE_ENV_PROXY || [env.NODE_OPTIONS ?? '', ...process.execArgv].some((option) => option.includes('--use-env-proxy'))
  const proxied = asked && (env.HTTP_PROXY || env.http_proxy) && !(env.NO_PROXY ?? env.no_proxy ?? '').split(',').includes(url.hostname)
  if (url.protocol === 'http:' && proxied) throw new MemoryError('unsafe_address', `Nothing was sent: HTTP_PROXY would carry it off this machine. Add ${url.hostname} to NO_PROXY.`)
  return shown(url)
}

/** The memory this run speaks to: `CORTEX_MEMORY_URL`, and the key from `CORTEX_MEMORY_KEY` or the cortex's home. */
export async function placeOf(home: string, env: NodeJS.ProcessEnv = process.env): Promise<Place> {
  const url = address(env.CORTEX_MEMORY_URL || DEFAULT_URL, env)
  const bank = env.CORTEX_MEMORY_BANK || BANK
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(bank)) throw new MemoryError('bad_address', 'CORTEX_MEMORY_BANK takes letters, digits, - and _.')
  const file = await readFile(join(home, 'memory', 'key'), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return ''
    throw new MemoryError('no_key', `The memory's key file can't be read (${error.code}).`)
  })
  const key = (env.CORTEX_MEMORY_KEY || file).trim()
  // A header can't hold a line break, and what fetch says of one quotes it whole.
  if (!/^[!-~]*$/.test(key)) throw new MemoryError('no_key', "The memory's key has a character a key can't have. It is one word on one line.")
  return { url, key, bank }
}
