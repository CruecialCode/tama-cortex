// The memory's supervisor, which the LaunchAgent runs: Postgres, then Hindsight, then the checks that
// both are as closed as they were set up to be. One that isn't is stopped, and stays stopped.
import { execFileSync, spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { listeners, named, until } from '../shared.mjs'
import { checks, databaseChecks, psql } from './checks.mjs'
import { baseEnv, DATABASE, databaseEnv, hindsightEnv, layout, pgBin, postgresArgs } from './settings.mjs'

// This file is <memory>/app/memory/serve.mjs.
const at = layout(resolve(import.meta.dirname, '../..'))
const config = JSON.parse(readFileSync(at.config, 'utf8'))

const say = (line) => process.stdout.write(`${new Date().toISOString()} memory: ${line}\n`)
const gone = (child) => child.exitCode !== null || child.signalCode !== null

const children = []
let stopping = false

/** Exit 0 means stay down: launchd starts it again after any other. */
async function stop(code) {
  if (stopping) return
  stopping = true
  // Hindsight first, while there is still a database to finish with.
  for (const { child, signal } of children.toReversed()) {
    if (gone(child)) continue
    child.kill(signal)
    if (!(await until(() => gone(child), 15))) child.kill('SIGKILL')
  }
  process.exit(code)
}

function start(what, command, args, env, signal) {
  const child = spawn(command, args, { cwd: at.run, env, stdio: ['ignore', 'inherit', 'inherit'] })
  children.push({ child, signal })
  const ended = (how) => {
    if (stopping) return
    say(`${what} stopped by itself (${how})`)
    stop(1)
  }
  child.on('error', (error) => ended(error.message))
  child.on('exit', (code, killed) => ended(killed ?? code))
}

/** Waits for `ready`, or stops: a start that hangs is tried again by launchd. */
async function wait(what, ready, seconds) {
  const up = await until(async () => stopping || (await ready()), seconds)
  if (stopping) return new Promise(() => {})
  if (up) return
  say(`${what} didn't answer within ${seconds} seconds`)
  await stop(1)
}

/** A check that fails leaves the memory off until someone has looked. */
async function judge(found) {
  for (const { ok, stops, said } of found) say(`${ok ? 'ok' : stops ? 'FAILED' : 'warning'}: ${said}`)
  if (!found.some(({ ok, stops }) => !ok && stops)) return
  say('stopping, and staying stopped. Fix it, then run scripts/setup-memory.sh --apply')
  await stop(0)
}

// `launchctl bootout` takes the job away whatever this exits with. A stray signal should not leave the memory off.
process.on('SIGTERM', () => stop(1))
process.on('SIGINT', () => stop(1))

for (const port of [config.port, config.dbPort]) {
  const taken = listeners(port)
  if (taken.length === 0) continue
  say(`${named(taken)} already listens on port ${port}. It is not killed: stop it, or choose another port with scripts/setup-memory.sh.`)
  process.exit(1)
}

// SIGINT ends Postgres's sessions and shuts it down cleanly; SIGTERM would wait for them.
start('Postgres', join(pgBin(at), 'postgres'), postgresArgs(at, config), baseEnv(at), 'SIGINT')
await wait(
  'Postgres',
  () => {
    try {
      execFileSync(join(pgBin(at), 'pg_isready'), ['-q', '-h', '127.0.0.1', '-p', String(config.dbPort)], { env: databaseEnv(at), stdio: 'ignore' })
      return true
    } catch {
      return false
    }
  },
  120,
)
if (psql(at, config, `select 1 from pg_database where datname = '${DATABASE.name}'`, databaseEnv(at), DATABASE.user, 'postgres') !== '1')
  psql(at, config, `create database ${DATABASE.name}`, databaseEnv(at), DATABASE.user, 'postgres')
say('checking that the password hindsight is refused: the FATAL lines from Postgres are that check')
await judge(await databaseChecks(at, config))

start('Hindsight', join(at.venv, 'bin/python'), ['-I', join(at.app, 'memory/launch.py')], hindsightEnv(at, config), 'SIGTERM')
await wait(
  'Hindsight',
  async () => {
    try {
      return (await fetch(`http://127.0.0.1:${config.port}/health`, { signal: AbortSignal.timeout(5_000) })).ok
    } catch {
      return false
    }
  },
  600,
)
await judge(await checks(at, config))
say(`ready on http://127.0.0.1:${config.port}`)
