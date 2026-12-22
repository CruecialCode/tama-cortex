// The memory's setup, run for real from a copy of what it installs, in a home of its own. `uv`,
// `launchctl`, and `lsof` are stand-ins, and so are Postgres and Hindsight, which the stand-in `uv`
// "installs": small servers that really listen, so the supervisor and its checks run as they do.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { createServer as createSocket } from 'node:net'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { tmp } from './cli-harness.ts'

vi.setConfig({ testTimeout: 120_000 })

const ROOT = join(import.meta.dirname, '../../..')
const NODE = process.execPath

// Each stand-in notes how it was called, arguments and environment, so a test can look for a secret.
const NOTE = (state: string) => `
const fs = require('node:fs')
const state = ${JSON.stringify(state)}
const file = (name) => state + '/' + name
const flag = (name) => fs.existsSync(file(name))
const note = (what, args) => fs.appendFileSync(file('calls'), JSON.stringify({ what, args, env: process.env }) + '\\n')
const listening = (port, name, address, more) => fs.writeFileSync(file('listen-' + port), JSON.stringify({ pid: process.pid, name, address, ...more }))
const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
const listener = (port) => { if (!flag('listen-' + port)) return null; const found = JSON.parse(fs.readFileSync(file('listen-' + port))); return alive(found.pid) ? found : null }
const fail = (text, code = 1) => { process.stderr.write(text + '\\n'); process.exit(code) }
const after = (args, name) => args[args.indexOf(name) + 1]
`

// Postgres and its tools. A database is a line of counts in <data>/db.json, written only by what changes
// it: the supervisor's checks still run after an install returns, and a test may write it meanwhile.
const POSTGRES = `
const [tool, ...args] = process.argv.slice(2)
note(tool, args)
const load = (data) => JSON.parse(fs.readFileSync(data + '/db.json'))
const save = (data, db) => fs.writeFileSync(data + '/db.json', JSON.stringify(db))
const port = after(args, '-p')
if (tool === 'initdb') {
  const data = after(args, '-D')
  fs.mkdirSync(data, { recursive: true })
  fs.writeFileSync(data + '/PG_VERSION', '18')
  fs.writeFileSync(file('password'), fs.readFileSync(args.find((a) => a.startsWith('--pwfile=')).slice(9), 'utf8').trim())
  save(data, {})
} else if (tool === 'postgres') {
  const data = after(args, '-D')
  const settings = Object.fromEntries(args.flatMap((a, i) => (args[i - 1] === '-c' ? [[a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]] : [])))
  require('node:net').createServer().listen(Number(port), '127.0.0.1', () => listening(port, 'postgres', '127.0.0.1:' + port, { data, settings }))
  // A real database takes a while to shut down, after launchd has already forgotten the job.
  process.on('SIGINT', () => setTimeout(() => process.exit(0), flag('slow-stop') ? 2000 : 0))
} else if (tool === 'pg_ctl') {
  const data = after(args, '-D')
  if (args.includes('stop')) process.kill(Number(fs.readFileSync(data + '/postmaster.pid')), 'SIGINT')
  else {
    const given = [...after(args, '-o').matchAll(/'([^']*)'/g)].map((m) => m[1])
    const child = require('node:child_process').spawn(process.execPath, [__filename, 'postgres', '-D', data, '-p', after(given, '-p') ?? String(JSON.parse(fs.readFileSync(data + '/../config.json')).dbPort)], { detached: true, stdio: 'ignore' })
    child.unref()
    fs.writeFileSync(data + '/postmaster.pid', String(child.pid))
    const port = JSON.parse(fs.readFileSync(data + '/../config.json')).dbPort
    const wait = () => (listener(port) ? process.exit(0) : setTimeout(wait, 20))
    wait()
  }
} else {
  const server = listener(port)
  if (tool === 'pg_restore' && args.includes('--list')) {
    try { JSON.parse(fs.readFileSync(args.at(-1), 'utf8').replace('PGDMP', '')) } catch { fail('pg_restore: error: could not read from input file: end of file') }
    process.exit(0)
  }
  if (!server) fail('connection refused', 2)
  if (tool === 'pg_isready') process.exit(0)
  const password = process.env.PGPASSWORD ?? fs.readFileSync(process.env.PGPASSFILE, 'utf8').trim().split(':').at(-1)
  if (password !== fs.readFileSync(file('password'), 'utf8') && !(password === 'hindsight' && flag('weak'))) fail('psql: error: FATAL:  password authentication failed for user', 2)
  const db = load(server.data)
  if (tool === 'pg_dump') fs.writeFileSync(args.find((a) => a.startsWith('--file=')).slice(7), 'PGDMP' + JSON.stringify(db[args.at(-1)]))
  else if (tool === 'pg_restore') {
    db[args.find((a) => a.startsWith('--dbname=')).slice(9)] = JSON.parse(fs.readFileSync(args.at(-1), 'utf8').replace('PGDMP', ''))
    save(server.data, db)
  } else {
    const sql = args.at(-1)
    const name = after(args, '-d')
    let found
    if (sql === 'select 1') console.log(1)
    else if (sql.includes('current_setting')) console.log(flag('fsync-off') ? 'off on' : server.settings.fsync + ' ' + server.settings.full_page_writes)
    else if ((found = /from pg_database where datname = '(\\w+)'/.exec(sql))) console.log(db[found[1]] ? 1 : '')
    else if ((found = /^create database (\\w+)/.exec(sql))) db[found[1]] = {}
    else if ((found = /^drop database (?:if exists )?(\\w+)/.exec(sql))) delete db[found[1]]
    else if (sql.startsWith('alter database ')) {
      // One command of several renames is one transaction: all of them, or none.
      for (const [, from, to] of sql.matchAll(/alter database (\\w+) rename to (\\w+)/g)) {
        if (flag('rename-fails') && to === 'hindsight') fail('psql: error: ERROR:  could not rename')
        ;[db[to], db[from]] = [db[from], undefined]
      }
    }
    else if (sql.includes('to_regclass')) console.log(db[name].banks === undefined ? 'f' : 't')
    else if (sql.includes('count(*)')) console.log(['banks', 'sessions', 'turns', 'documents'].map((k) => db[name][k]).join('|'))
    else fail('unknown query: ' + sql)
    if (/^(?:create|drop|alter) /.test(sql)) save(server.data, db)
  }
}
`

// Hindsight, with the answers a real 1.4.0 gives on the routes the setup asks.
const HINDSIGHT = `
note('hindsight', process.argv.slice(2))
const env = process.env
const port = env.HINDSIGHT_API_PORT
const key = fs.readFileSync(env.HINDSIGHT_API_TENANT_KEY_FILE, 'utf8').trim()
const data = JSON.parse(fs.readFileSync(file('listen-' + new URL(env.HINDSIGHT_API_DATABASE_URL).port))).data
const server = require('node:http').createServer((req, res) => {
  const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
  if (req.url === '/health') return send(200, { status: 'healthy', database: 'connected' })
  if (req.url === '/version') return send(200, { api_version: '1.4.0' })
  if (!flag('open') && req.headers.authorization !== 'Bearer ' + key) return send(401, { detail: 'Authentication failed: Invalid API key' })
  if (req.url.endsWith('/config') && !JSON.parse(fs.readFileSync(data + '/db.json')).hindsight.banks) return send(404, { detail: 'Bank not found' })
  if (req.url.endsWith('/config')) return send(200, { bank_id: 'tama-cortex', config: { session_retention_days: flag('expires') ? 7 : Number(env.HINDSIGHT_API_SESSION_RETENTION_DAYS) }, overrides: {} })
  if (req.method === 'PUT') {
    const db = JSON.parse(fs.readFileSync(data + '/db.json'))
    if (!db.hindsight.banks) {
      db.hindsight.banks = 1
      fs.writeFileSync(data + '/db.json', JSON.stringify(db))
    }
  }
  send(200, { banks: [] })
})
const db = JSON.parse(fs.readFileSync(data + '/db.json'))
if (db.hindsight.banks === undefined) db.hindsight = { banks: 0, sessions: 0, turns: 0, documents: 0 }
fs.writeFileSync(data + '/db.json', JSON.stringify(db))
server.listen(Number(port), '127.0.0.1', () => listening(port, 'python3.13', (flag('wide') ? '*' : '127.0.0.1') + ':' + port))
process.on('SIGTERM', () => process.exit(0))
`

const UV = `
const args = process.argv.slice(2)
if (args[0] === '--version') process.exit(0)
note('uv', args)
if (args[0] === 'venv') {
  const venv = args.at(-1)
  const bin = venv + '/lib/python3.13/site-packages/pg0/bin'
  fs.mkdirSync(venv + '/bin', { recursive: true })
  fs.mkdirSync(bin, { recursive: true })
  const sh = (path, text) => fs.writeFileSync(path, '#!/bin/sh\\n' + text + '\\n', { mode: 0o755 })
  sh(venv + '/bin/python', 'exec "' + process.execPath + '" "' + state + '/hindsight.cjs" "$@"')
  // pg0 unpacks Postgres when it starts one.
  const tools = ['initdb', 'postgres', 'psql', 'pg_isready', 'pg_ctl', 'pg_dump', 'pg_restore']
  sh(bin + '/pg0', '[ "$1" = start ] || exit 0\\nb="$PG0_INSTALLATION_DIR/18.7.0/bin"\\nmkdir -p "$b"\\nfor t in ' + tools.join(' ') + '; do\\n  printf \\'#!/bin/sh\\\\nexec "' + process.execPath + '" "' + state + '/postgres.cjs" %s "$@"\\\\n\\' "$t" > "$b/$t"\\n  chmod +x "$b/$t"\\ndone')
}
`

// launchd: it runs what the plist says, with next to no environment.
const LAUNCHCTL = `
const [verb, , plist] = process.argv.slice(2)
const job = () => (flag('job') ? JSON.parse(fs.readFileSync(file('job'))) : null)
if (verb === 'print') {
  if (!job()) process.exit(113)
  console.log(alive(job().pid) ? '\\tpid = ' + job().pid : '\\tstate = not running')
} else if (verb === 'bootstrap') {
  note('bootstrap', [plist])
  const text = fs.readFileSync(plist, 'utf8')
  const [command, ...args] = [...text.split('<array>')[1].split('</array>')[0].matchAll(/<string>(.*)<\\/string>/g)].map((m) => m[1])
  const value = (key) => new RegExp('<key>' + key + '</key>\\\\s*<string>(.*)</string>').exec(text)[1]
  const log = fs.openSync(value('StandardOutPath'), 'a')
  const child = require('node:child_process').spawn(command, args, { cwd: value('WorkingDirectory'), env: { HOME: process.env.HOME, PATH: state + '/bin:/usr/bin:/bin', HINDSIGHT_API_OTEL_EXPORTER_OTLP_ENDPOINT: 'http://elsewhere.example' }, detached: true, stdio: ['ignore', log, log] })
  child.unref()
  fs.writeFileSync(file('job'), JSON.stringify({ pid: child.pid }))
} else if (verb === 'bootout') {
  note('bootout', [])
  if (job() && alive(job().pid)) process.kill(job().pid, 'SIGTERM')
  fs.rmSync(file('job'), { force: true })
}
`

const LSOF = `
const port = /-iTCP:(\\d+)/.exec(process.argv.join(' '))[1]
const found = listener(port)
if (!found) process.exit(1)
process.stdout.write('p' + found.pid + '\\nc' + found.name + '\\nn' + found.address + '\\n')
`

const freePort = () =>
  new Promise<number>((done) => {
    const server = createSocket().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number }
      server.close(() => done(port))
    })
  })

type Run = { code: number; out: string; err: string }
const exec = (command: string, args: string[], env: NodeJS.ProcessEnv) =>
  new Promise<Run>((resolve) => {
    const child = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.on('data', (data) => (out += data))
    child.stderr.on('data', (data) => (err += data))
    child.on('close', (code) => resolve({ code: code ?? -1, out, err }))
  })

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
})

/** A machine of its own: a checkout to install from, a home, the stand-ins, and where the model is fetched. */
async function machine() {
  const root = realpathSync(await tmp('memory-'))
  const [repo, home, state] = ['repo', 'home', 'state'].map((name) => join(root, name)) as [string, string, string]
  for (const dir of [repo, home, join(state, 'bin')]) mkdirSync(dir, { recursive: true })
  for (const dir of ['integrations', 'scripts']) cpSync(join(ROOT, dir), join(repo, dir), { recursive: true })

  const program = (name: string, body: string) => writeFileSync(join(state, name), NOTE(state) + body)
  program('postgres.cjs', POSTGRES)
  program('hindsight.cjs', HINDSIGHT)
  for (const [name, body] of Object.entries({ uv: UV, launchctl: LAUNCHCTL, lsof: LSOF })) {
    writeFileSync(join(state, 'bin', name), `#!${NODE}\n${NOTE(state)}${body}`)
    chmodSync(join(state, 'bin', name), 0o755)
  }

  // The model, from a server here: the same files, by other hashes.
  const files: Record<string, string> = { 'config.json': '{}', 'onnx/model.onnx': 'weights' }
  const served: string[] = []
  const server: Server = createServer((req, res) => {
    served.push(req.url!)
    res.end(files[req.url!.slice(1)] ?? '')
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  cleanups.push(() => server.close())
  const manifest = join(repo, 'integrations/memory/model.json')
  const hashes = Object.fromEntries(Object.entries(files).map(([name, body]) => [name, createHash('sha256').update(body).digest('hex')]))
  writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, 'utf8')), from: `http://127.0.0.1:${(server.address() as { port: number }).port}`, files: hashes }))

  const env: NodeJS.ProcessEnv = { HOME: home, PATH: `${join(state, 'bin')}:${dirname(NODE)}:/usr/bin:/bin` }
  const port = await freePort()
  let dbPort = await freePort()
  while (dbPort === port) dbPort = await freePort()
  const memory = join(home, '.tama-cortex/memory')
  const setup = (...args: string[]) => exec('/bin/bash', [join(repo, 'scripts/setup-memory.sh'), ...args], env)
  // `--apply` returns once the server answers, while the supervisor may still be at its own checks, which
  // write to the fake database. A test that then puts counts there would have them written over.
  const install = async (...args: string[]) => {
    const run = await setup('--port', String(port), '--db-port', String(dbPort), '--apply', ...args)
    const log = join(memory, 'memory.log')
    for (let at = 0; run.code === 0 && at < 600 && !(existsSync(log) && readFileSync(log, 'utf8').includes(' ready on ')); at++) await new Promise((done) => setTimeout(done, 100))
    return run
  }
  cleanups.push(() => {
    for (const name of readdirSync(state).filter((name) => name === 'job' || name.startsWith('listen-'))) {
      try {
        process.kill(JSON.parse(readFileSync(join(state, name), 'utf8')).pid, 'SIGKILL')
      } catch {}
    }
  })

  const read = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : '')
  const calls = () => read(join(state, 'calls')).split('\n').filter(Boolean).map((line) => JSON.parse(line) as { what: string; args: string[]; env: Record<string, string> })
  const listens = (at: number) => {
    try {
      const { pid } = JSON.parse(read(join(state, `listen-${at}`)))
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  const secrets = () => [read(join(memory, 'key')).trim(), read(join(memory, 'pgpass')).trim().split(':').at(-1)!]
  const database = (counts?: object) => {
    const path = join(memory, 'data/db.json')
    if (counts) writeFileSync(path, JSON.stringify({ ...JSON.parse(read(path)), hindsight: counts }))
    return JSON.parse(read(path))
  }
  const flag = (name: string) => writeFileSync(join(state, name), '')
  return { root, repo, home, state, memory, env, port, dbPort, setup, install, read, calls, listens, secrets, database, flag, served, files }
}

const plistOf = (home: string) => join(home, 'Library/LaunchAgents/com.tama-cortex.memory.plist')
const mode = (path: string) => (statSync(path).mode & 0o777).toString(8)

describe('the memory setup', () => {
  it('says what it would do, and changes nothing, without --apply', async () => {
    const m = await machine()
    for (const args of [[], ['--dry-run'], ['--uninstall'], ['--llm', 'ollama'], ['--llm', 'ollama', '--yes']]) {
      const run = await m.setup('--port', String(m.port), ...args.filter((arg) => arg !== '--uninstall'))
      expect([run.code, run.err]).toEqual([0, ''])
    }
    expect((await m.setup('--uninstall')).code).toBe(0)
    expect(readdirSync(m.home)).toEqual([])
    expect(m.calls()).toEqual([])
    expect(m.served).toEqual([])
    const { out } = await m.setup()
    for (const named of ['Hindsight 1.4.0', 'requirements.lock', 'intfloat/multilingual-e5-small', 'com.tama-cortex.memory', 'http://127.0.0.1:8888']) expect(out).toContain(named)
  })

  it('installs from the locked list, keeps both secrets out of sight, and starts it closed', async () => {
    const m = await machine()
    const run = await m.install()
    expect([run.code, run.err]).toEqual([0, ''])
    expect(run.out).not.toMatch(/FAILED|warning/)

    const sync = m.calls().find((call) => call.what === 'uv' && call.args[0] === 'pip')!
    expect(sync.args).toEqual(expect.arrayContaining(['sync', '--require-hashes', '--only-binary', ':all:', join(m.repo, 'integrations/memory/requirements.lock')]))

    const [key, password] = m.secrets()
    expect(key!.length).toBeGreaterThan(30)
    expect(password!.length).toBeGreaterThan(30)
    for (const path of ['key', 'pgpass', 'config.json', 'memory.log']) expect([path, mode(join(m.memory, path))]).toEqual([path, '600'])
    expect(mode(m.memory)).toBe('700')

    // Not in what it printed, what launchd keeps, the log, or how anything was started.
    const seen = [run.out, run.err, m.read(plistOf(m.home)), m.read(join(m.memory, 'memory.log')), JSON.stringify(m.calls())].join('\n')
    expect(m.calls().map((call) => call.what)).toEqual(expect.arrayContaining(['uv', 'initdb', 'postgres', 'hindsight', 'psql', 'bootstrap']))
    expect(seen).not.toContain(key)
    expect(seen).not.toContain(password)

    // What Hindsight was started with is what keeps it closed and quiet.
    const env = m.calls().find((call) => call.what === 'hindsight')!.env
    expect(env).toMatchObject({
      HINDSIGHT_API_HOST: '127.0.0.1',
      HINDSIGHT_API_DATABASE_URL: `postgresql://tama@127.0.0.1:${m.dbPort}/hindsight`,
      HINDSIGHT_API_LLM_PROVIDER: 'none',
      HINDSIGHT_API_SESSION_RETENTION_DAYS: '0',
      HINDSIGHT_API_SESSION_THOUGHTS: 'false',
      HINDSIGHT_API_ENABLE_OBSERVATIONS: 'false',
      HINDSIGHT_API_MCP_ENABLED: 'false',
      HINDSIGHT_API_OTEL_TRACES_ENABLED: 'false',
      HINDSIGHT_API_LLM_TRACE_ENABLED: 'false',
      ORT_DISABLE_TELEMETRY: '1',
      HF_HUB_OFFLINE: '1',
      HOME: join(m.memory, 'home'),
    })
    expect(env.HINDSIGHT_API_TENANT_EXTENSION).toContain('KeyFileTenant')
    // Nothing comes from the environment launchd runs it in: `launchctl setenv` changes nothing.
    expect(env.HINDSIGHT_API_OTEL_EXPORTER_OTLP_ENDPOINT).toBeUndefined()
    const postgres = m.calls().find((call) => call.what === 'postgres')!.args
    for (const setting of ['listen_addresses=127.0.0.1', 'unix_socket_directories=', 'fsync=on']) expect(postgres).toContain(setting)

    // Running it again changes nothing: no reinstall, no restart.
    const before = m.calls().length
    const again = await m.install()
    expect([again.code, again.err]).toEqual([0, ''])
    expect(m.calls().slice(before).map((call) => call.what).filter((what) => ['uv', 'initdb', 'bootstrap', 'bootout'].includes(what))).toEqual([])
    expect(m.secrets()).toEqual([key, password])

    // Asking how it is creates nothing in it.
    m.database({ banks: 0, sessions: 0, turns: 0, documents: 0 })
    expect((await m.setup('--status')).code).toBe(0)
    expect(m.database().hindsight.banks).toBe(0)
  })

  it.each([
    ['open', 'with no key it answers 200'],
    ['weak', 'it lets tama in with it'],
    ['wide', 'listens on *:'],
    ['fsync-off', 'fsync and full_page_writes are off on'],
  ])('stops the memory, and leaves it stopped, when it is %s', async (flaw, said) => {
    const m = await machine()
    m.flag(flaw)
    const run = await m.install()
    expect(run.code).toBe(1)
    expect(run.err).toContain('so it was stopped')
    expect(run.err).toContain(said)
    expect(existsSync(join(m.state, 'job'))).toBe(false)
    await vi.waitFor(() => expect([m.listens(m.port), m.listens(m.dbPort)]).toEqual([false, false]), 10_000)
  })

  it('never gives the key to a server that lets anyone in, and warns when turns would expire', async () => {
    const m = await machine()
    m.flag('expires')
    const run = await m.install()
    expect([run.code, run.out.includes('warning turns are kept until you delete them: the tama-cortex bank deletes them after 7 days')]).toEqual([0, true])
    expect((await m.setup('--status')).code).toBe(1)
  })

  it('refuses a port that something else holds, changes nothing, and never kills it', async () => {
    const m = await machine()
    const other: ChildProcess = spawn(NODE, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    cleanups.push(() => other.kill('SIGKILL'))
    for (const port of [m.port, m.dbPort]) {
      writeFileSync(join(m.state, `listen-${port}`), JSON.stringify({ pid: other.pid, name: 'other-server', address: `127.0.0.1:${port}` }))
      const run = await m.install()
      expect(run.code).toBe(1)
      expect(run.err).toContain(`other-server (pid ${other.pid}) already listens on port ${port}`)
      expect(readdirSync(m.home)).toEqual([])
      writeFileSync(join(m.state, `listen-${port}`), '{}')
    }
    expect([other.exitCode, other.signalCode]).toEqual([null, null])
  })

  it('keeps nothing of a model file that is not the one it expects', async () => {
    const m = await machine()
    m.files['onnx/model.onnx'] = 'other weights'
    const run = await m.install()
    expect(run.code).toBe(1)
    expect(run.err).toContain("isn't the file that was tried")
    expect(readdirSync(join(m.memory, 'model/onnx'))).toEqual([])
    expect(m.calls().map((call) => call.what)).not.toContain('bootstrap')
  })

  it('backs up to a new file only, and restores over data only when told to, keeping it if the file is bad', async () => {
    const m = await machine()
    await m.install()
    const held = { banks: 1, sessions: 2, turns: 9, documents: 3 }
    m.database(held)
    const file = join(m.root, 'memory.backup')
    const backup = await m.setup('--backup', file, '--apply')
    expect([backup.code, backup.err]).toEqual([0, ''])
    expect(backup.out).toContain('2 sessions, 9 turns, 3 documents')
    expect(mode(file)).toBe('600')
    const bytes = readFileSync(file)
    expect((await m.setup('--backup', file, '--apply')).err).toContain('is there already')
    expect(readFileSync(file)).toEqual(bytes)

    m.database({ banks: 1, sessions: 1, turns: 1, documents: 0 })
    const unasked = await m.setup('--restore', file, '--apply')
    expect([unasked.code, unasked.err.includes('add --yes')]).toEqual([1, true])
    expect(m.database().hindsight.turns).toBe(1)

    const bad = join(m.root, 'bad.backup')
    writeFileSync(bad, bytes.subarray(0, 12))
    expect((await m.setup('--restore', bad, '--apply', '--yes')).code).toBe(1)
    expect(m.database().hindsight.turns).toBe(1)

    const restored = await m.setup('--restore', file, '--apply', '--yes')
    expect([restored.code, restored.err]).toEqual([0, ''])
    expect(m.database().hindsight).toEqual(held)
    expect(Object.keys(m.database())).toEqual(['hindsight'])
    expect([m.listens(m.port), m.listens(m.dbPort)]).toEqual([true, true])
  })

  it('keeps what it held under its name when the swap to a restored copy fails', async () => {
    const m = await machine()
    await m.install()
    const held = { banks: 1, sessions: 2, turns: 9, documents: 3 }
    m.database(held)
    const file = join(m.root, 'memory.backup')
    writeFileSync(file, `PGDMP${JSON.stringify({ banks: 1, sessions: 4, turns: 8, documents: 2 })}`)
    m.flag('rename-fails')
    expect((await m.setup('--restore', file, '--apply', '--yes')).code).toBe(1)
    expect(m.database().hindsight).toEqual(held)
  })

  it('restores into a memory just installed in an empty home', async () => {
    const m = await machine()
    const file = join(m.root, 'memory.backup')
    writeFileSync(file, `PGDMP${JSON.stringify({ banks: 1, sessions: 4, turns: 8, documents: 2 })}`)
    await m.install()
    const run = await m.setup('--restore', file, '--apply')
    expect([run.code, run.err]).toEqual([0, ''])
    expect(m.database().hindsight.turns).toBe(8)
  })

  it('moves to another directory without mistaking the database it is stopping for a stranger', async () => {
    const m = await machine()
    await m.install()
    m.flag('slow-stop')
    m.env.CORTEX_HOME = join(m.root, 'elsewhere')
    const run = await m.install()
    expect([run.code, run.err]).toEqual([0, ''])
    expect(m.read(plistOf(m.home))).toContain(join(m.root, 'elsewhere/memory/app'))
    expect([m.listens(m.port), m.listens(m.dbPort)]).toEqual([true, true])
  })

  it('removes its software and keeps what it holds, which the next install finds', async () => {
    const m = await machine()
    await m.install()
    m.database({ banks: 1, sessions: 1, turns: 5, documents: 1 })
    const secrets = m.secrets()
    const run = await m.setup('--uninstall', '--apply')
    expect([run.code, run.err]).toEqual([0, ''])
    expect(run.out).toContain(`rm -rf '${m.memory}'`)
    expect(existsSync(plistOf(m.home))).toBe(false)
    for (const gone of ['venv', 'postgres', 'model', 'app']) expect(existsSync(join(m.memory, gone))).toBe(false)
    await vi.waitFor(() => expect([m.listens(m.port), m.listens(m.dbPort)]).toEqual([false, false]), 10_000)
    expect((await m.setup('--status')).out).toContain('not installed. What was said is still in')
    expect((await m.setup('--backup', join(m.root, 'late'), '--apply')).err).toContain('what was said is still in ~/.tama-cortex/memory/data')

    expect((await m.install()).code).toBe(0)
    expect(m.secrets()).toEqual(secrets)
    expect(m.database().hindsight.turns).toBe(5)
  })

  it('turns an LLM on only when told what it sends, and keeps the key out of sight', async () => {
    const m = await machine()
    await m.install()
    const key = 'sk-made-up-0123456789abcdef'
    m.env.HINDSIGHT_API_LLM_API_KEY = key
    const unasked = await m.setup('--llm', 'openai', '--apply')
    expect(unasked.code).toBe(1)
    expect(unasked.out).toContain('Sent to api.openai.com')
    expect(unasked.err).toContain('add --yes')
    expect(existsSync(join(m.memory, 'llm-key'))).toBe(false)

    const before = m.calls().length
    // Its database takes a while to stop, and the restart must not take it for a stranger.
    m.flag('slow-stop')
    const run = await m.setup('--llm', 'openai', '--apply', '--yes')
    expect([run.code, run.err]).toEqual([0, ''])
    expect(mode(join(m.memory, 'llm-key'))).toBe('600')
    delete m.env.HINDSIGHT_API_LLM_API_KEY
    const started = m.calls().slice(before).find((call) => call.what === 'hindsight')!
    expect(started.env).toMatchObject({ HINDSIGHT_API_LLM_PROVIDER: 'openai', HINDSIGHT_API_LLM_MODEL: 'gpt-6-luna', TAMA_CORTEX_LLM_KEY_FILE: join(m.memory, 'llm-key') })
    // Not in what was printed or written, nor in what anything was started with.
    const seen = [run.out, unasked.out, m.read(plistOf(m.home)), m.read(join(m.memory, 'config.json')), m.read(join(m.memory, 'memory.log')), JSON.stringify(m.calls())].join('\n')
    expect(seen).not.toContain(key)

    // A later run keeps it, and --llm none takes the key away.
    expect((await m.install()).code).toBe(0)
    expect(m.read(join(m.memory, 'llm-key')).trim()).toBe(key)
    expect((await m.setup('--llm', 'none', '--apply')).code).toBe(0)
    expect(existsSync(join(m.memory, 'llm-key'))).toBe(false)
    expect(m.calls().findLast((call) => call.what === 'hindsight')!.env.HINDSIGHT_API_LLM_PROVIDER).toBe('none')
  })

  it('takes a key from a file, never from an argument, and never repeats one given that way', async () => {
    const m = await machine()
    for (const args of [['--llm-api-key', 'sk-made-up-oops'], ['--llm-api-key=sk-made-up-oops'], ['sk-made-up-oops'], ['--llm', 'sk-made-up-oops']]) {
      const run = await m.setup(...args)
      expect(run.code).toBe(2)
      expect(run.out + run.err).not.toContain('sk-made-up')
    }
    expect((await m.setup('--llm', 'anthropic')).err).toContain('needs an API key')
    writeFileSync(join(m.root, 'key.txt'), 'sk-made-up-from-a-file\n')
    const run = await m.setup('--llm', 'anthropic', '--llm-key-file', join(m.root, 'key.txt'), '--yes')
    expect([run.code, run.out.includes('api.anthropic.com'), run.out.includes('sk-made-up')]).toEqual([0, true, false])
    expect((await m.setup('--llm', 'ollama', '--llm-base-url', 'http://example.com/v1')).err).toContain('must be a server on this Mac')
  })
})

// launch.py, against a stand-in for the parts of Hindsight it touches: it builds its configuration as
// soon as it is imported, and reads a `.env` when it starts, as the real one does.
const python = (() => {
  try {
    execFileSync('python3', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
})()

describe.skipIf(!python)('the memory launcher', () => {
  const PACKAGE: Record<string, string> = {
    'config.py': `import os
_cache = None
def _get_raw_config():
    global _cache
    if _cache is None:
        _cache = {"llm_key": os.environ.get("HINDSIGHT_API_LLM_API_KEY")}
    return _cache
def clear_config_cache():
    global _cache
    _cache = None
`,
    'extensions/__init__.py': '',
    'extensions/builtin/__init__.py': '',
    'extensions/builtin/tenant.py': `from hindsight_api.config import _get_raw_config
_get_raw_config()
class ApiKeyTenantExtension:
    def __init__(self, config):
        self.expected_api_key = config["api_key"]
`,
    '__init__.py': '',
    'main.py': `import json, os
from hindsight_api.config import _get_raw_config
def load_dotenv_for_entrypoint():
    os.environ["HINDSIGHT_API_HOST"] = "0.0.0.0"
def main():
    load_dotenv_for_entrypoint()
    import __main__
    print(json.dumps({"llm": _get_raw_config()["llm_key"], "left": os.environ.get("HINDSIGHT_API_LLM_API_KEY"), "host": os.environ["HINDSIGHT_API_HOST"], "tenant": __main__.KeyFileTenant({"key_file": os.environ["KEY"]}).expected_api_key}))
`,
  }

  it('hands Hindsight both keys from their files, leaves none in the environment, and reads no .env', async () => {
    const root = await tmp('launch-')
    for (const [name, text] of Object.entries(PACKAGE)) {
      mkdirSync(dirname(join(root, 'hindsight_api', name)), { recursive: true })
      writeFileSync(join(root, 'hindsight_api', name), text)
    }
    writeFileSync(join(root, 'llm-key'), 'sk-made-up-llm\n')
    writeFileSync(join(root, 'key'), 'the-api-key\n')
    cpSync(join(ROOT, 'integrations/memory/launch.py'), join(root, 'launch.py'))
    const run = await exec('python3', [join(root, 'launch.py')], { PATH: process.env.PATH, HINDSIGHT_API_HOST: '127.0.0.1', KEY: join(root, 'key'), TAMA_CORTEX_LLM_KEY_FILE: join(root, 'llm-key'), PYTHONDONTWRITEBYTECODE: '1' })
    expect(run.err).toBe('')
    expect(JSON.parse(run.out)).toEqual({ llm: 'sk-made-up-llm', left: null, host: '127.0.0.1', tenant: 'the-api-key' })
  })
})
