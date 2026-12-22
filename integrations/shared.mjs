// What both installers need of a Mac: files written whole, what listens on a port, and LaunchAgents.
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

/** Something said to the person running the installer, with no stack under it. */
export class Refusal extends Error {}

export const HOME = homedir()

// A path under your home directory, however it was reached, as `~/...`.
const HOMES = [...new Set([HOME, realpathSync(HOME)])]
export const tilde = (path) => {
  const home = HOMES.find((one) => path === one || path.startsWith(`${one}/`))
  return home ? `~${path.slice(home.length)}` : path
}

/** Writes all of `bytes` or none: whatever reads the file never sees half of it. */
export function writeAtomic(path, bytes, mode) {
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.tama-cortex-${process.pid}.tmp`
  try {
    writeFileSync(temporary, bytes, { flag: 'wx', mode })
    chmodSync(temporary, mode)
    renameSync(temporary, path)
  } finally {
    rmSync(temporary, { force: true })
  }
}

export async function until(check, seconds) {
  for (const end = Date.now() + seconds * 1000; ; await sleep(200)) {
    if (await check()) return true
    if (Date.now() > end) return false
  }
}

export const domain = () => `gui/${process.getuid()}`
export const launchctl = (...args) => execFileSync('launchctl', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

/** The agent `label`, when launchd has it: its process, if it is running. */
export function agent(label) {
  try {
    const found = /^\s*pid = (\d+)/m.exec(launchctl('print', `${domain()}/${label}`))
    return { pid: found ? Number(found[1]) : null }
  } catch {
    return null
  }
}

/**
 * Every process listening on `port`, of those this user can see, with the addresses it listens on.
 * `advice` ends the refusal when that can't be told.
 */
export function listeners(port, advice = '') {
  const args = ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpcn']
  let out
  for (const lsof of ['lsof', '/usr/sbin/lsof']) {
    try {
      out = execFileSync(lsof, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      break
    } catch (error) {
      if (error.code === 'ENOENT') continue
      // It exits 1 when nothing listens.
      if (error.status === 1) return []
      throw new Refusal(`Can't tell what listens on port ${port}: lsof failed.${advice}`)
    }
  }
  if (out === undefined) throw new Refusal(`Can't tell what listens on port ${port}: lsof isn't here.${advice}`)
  const found = new Map()
  let pid
  for (const line of out.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1))
    else if (line.startsWith('c')) found.set(pid, { pid, name: line.slice(1), addresses: [] })
    else if (line.startsWith('n')) found.get(pid)?.addresses.push(line.slice(1))
  }
  return [...found.values()]
}

export const named = (found) => found.map(({ pid, name }) => `${name} (pid ${pid})`).join(', ')

/** A string in a property list. */
export const plistString = (value) => `<string>${value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</string>`

/** launchd can refuse for a moment after a bootout, so it is asked a few times. */
export async function bootstrap(plist) {
  for (let at = 1; ; at++) {
    try {
      return launchctl('bootstrap', domain(), plist)
    } catch (error) {
      if (at === 5) throw new Refusal(`launchctl bootstrap failed: ${String(error.stderr).trim()}`)
      await sleep(1000)
    }
  }
}
