// Is the running memory as closed as it was set up to be? Asked of the servers themselves, after every
// start: what a setting says and what a server does are not the same thing.
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { listeners } from '../shared.mjs'
import { apiKey, BANK, DATABASE, databaseEnv, pgBin } from './settings.mjs'

export const psql = (at, config, sql, env = databaseEnv(at), user = DATABASE.user, database = DATABASE.name) =>
  execFileSync(join(pgBin(at), 'psql'), ['-X', '-w', '-h', '127.0.0.1', '-p', String(config.dbPort), '-U', user, '-d', database, '-tAc', sql], {
    env: { ...env, PGCONNECT_TIMEOUT: '10' },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()

export async function request(config, path, key, init = {}) {
  const response = await fetch(`http://127.0.0.1:${config.port}${path}`, {
    ...init,
    headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...init.headers },
    signal: AbortSignal.timeout(30_000),
  })
  return { status: response.status, body: await response.json().catch(() => null) }
}

/** `fine` is what a check says when it holds. `run` says what is wrong, or null. */
const check = async (fine, stops, run) => {
  try {
    const wrong = await run()
    return { ok: wrong === null, stops, said: wrong === null ? fine : `${fine}: ${wrong}` }
  } catch (error) {
    // Only the first line: a failed command's message ends with what it was given.
    return { ok: false, stops, said: `${fine}: could not tell (${String(error.stderr || error.message).trim().split('\n')[0]})` }
  }
}

/** The database's own checks, which hold before Hindsight is started on it. */
export async function databaseChecks(at, config) {
  return [
    await check('the database refuses the password hindsight', true, () => {
      for (const user of [DATABASE.user, 'hindsight', 'postgres']) {
        try {
          psql(at, config, 'select 1', { ...databaseEnv(at), PGPASSFILE: '/dev/null', PGPASSWORD: 'hindsight' }, user, 'postgres')
          return `it lets ${user} in with it`
        } catch (error) {
          if (!String(error.stderr).includes('password authentication failed')) throw error
        }
      }
      // A database that lets no one in would pass the lines above too.
      psql(at, config, 'select 1')
      return null
    }),
    await check('the database flushes what it writes to disk (fsync on)', true, () => {
      const got = psql(at, config, "select current_setting('fsync') || ' ' || current_setting('full_page_writes')")
      return got === 'on on' ? null : `fsync and full_page_writes are ${got}`
    }),
  ]
}

/** The four checks, and the one that only warns. With `create`, the cortex's bank is made, to ask it what it keeps. */
export async function checks(at, config, { create = true } = {}) {
  const local = await check('the API and the database listen on 127.0.0.1 only', true, () => {
    for (const port of [config.port, config.dbPort]) {
      const addresses = listeners(port).flatMap((one) => one.addresses)
      if (addresses.length === 0) return `nothing listens on port ${port}`
      const open = addresses.find((address) => address !== `127.0.0.1:${port}`)
      if (open) return `port ${port} listens on ${open}`
    }
    return null
  })
  const key = await check('a request without the key is refused', true, async () => {
    const path = '/v1/default/banks'
    for (const [given, with_] of [['no key', null], ['a wrong key', 'wrong']]) {
      const { status } = await request(config, path, with_)
      if (status !== 401 && status !== 403) return `with ${given} it answers ${status}`
    }
    // A server that refuses everyone would pass the lines above too.
    const { status } = await request(config, path, apiKey(at))
    return status === 200 ? null : `with the key it answers ${status}`
  })
  // Nothing is given to a server that just showed it lets anyone in.
  const kept = key.ok
    ? await check('turns are kept until you delete them', false, async () => {
        const bank = `/v1/default/banks/${BANK}`
        const headers = { 'content-type': 'application/json' }
        if (create) await request(config, bank, apiKey(at), { method: 'PUT', headers, body: '{}' })
        const { status, body } = await request(config, `${bank}/config`, apiKey(at))
        const days = body?.config?.session_retention_days
        // With no bank yet, nothing is stored that could expire.
        if (status === 404 && !create) return null
        return days === 0 ? null : status === 200 ? `the ${BANK} bank deletes them after ${days} days` : `its bank's settings answer ${status}`
      })
    : null
  return [local, key, ...(await databaseChecks(at, config)), ...(kept ? [kept] : [])]
}
