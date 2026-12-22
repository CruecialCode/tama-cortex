// The installer behind scripts/setup-memory.sh: Hindsight for a cortex's memory, set up safely. Like
// install.mjs, a dry run and an apply build the same list of steps, and nothing changes without --apply.
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { parseArgs } from 'node:util'
import { agent as launched, bootstrap, domain, HOME, launchctl, listeners, named, plistString, Refusal, tilde, until, writeAtomic } from '../shared.mjs'
import { checks, psql, request } from './checks.mjs'
import { baseEnv, databaseEnv, DATABASE, LABEL, layout, password, pgBin, PORT, postgresArgs, PROVIDERS, VERSION } from './settings.mjs'

const HELP = `usage: scripts/setup-memory.sh [options]

set up Hindsight ${VERSION} as your cortex's memory, on this Mac only

  --dry-run            say what would change, and change nothing (the default)
  --apply              do it: install under ~/.tama-cortex/memory, and start it
  --port <N>           the API's port (default: ${PORT}), kept for later runs
  --db-port <N>        the database's port (default: the API's port + 1)
  --status             whether it runs, and what it answers when checked
  --backup <file>      write everything it holds to one file. Needs --apply
  --restore <file>     replace everything it holds with a backup. Needs --apply,
                       and --yes when it holds anything
  --uninstall          stop it and remove the software, keeping what it holds.
                       Needs --apply
  --llm <provider>     turn an LLM on (${Object.keys(PROVIDERS).join(', ')}),
                       or off (none). Needs --apply, and --yes to turn one on
  --llm-model <name>   the model to ask, instead of Hindsight's default
  --llm-base-url <url> where ollama or lmstudio listens on this Mac
  --llm-key-file <f>   the provider's API key, or set HINDSIGHT_API_LLM_API_KEY.
                       It is never an argument`

const REPO = resolve(import.meta.dirname, '../..')
const SOURCE = join(REPO, 'integrations')
const LOCK = join(import.meta.dirname, 'requirements.lock')
const MODEL = JSON.parse(readFileSync(join(import.meta.dirname, 'model.json'), 'utf8'))
const APP = ['shared.mjs', 'memory/settings.mjs', 'memory/checks.mjs', 'memory/serve.mjs', 'memory/launch.py']
const CORTEX = resolve(process.env.CORTEX_HOME || join(HOME, '.tama-cortex'))
const at = layout(join(CORTEX, 'memory'))
const PLIST = join(HOME, 'Library/LaunchAgents', `${LABEL}.plist`)

const say = (line = '') => process.stdout.write(`${line}\n`)
const read = (path) => (existsSync(path) ? readFileSync(path) : null)
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const usage = (message) => Object.assign(new Refusal(message), { code: 2 })

const agent = () => launched(LABEL)
const readConfig = () => (existsSync(at.config) ? JSON.parse(readFileSync(at.config, 'utf8')) : null)

/** The last lines of what a command said, with `secret` taken out. */
const why = (error, secret) => {
  const said = `${error.stderr ?? ''}${error.stdout ?? ''}`.trim() || error.message
  return (secret ? said.replaceAll(secret, '***') : said).split('\n').slice(-20).join('\n')
}

function run(command, args, options = {}, secret) {
  try {
    return execFileSync(command, args, { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options })
  } catch (error) {
    const name = command.split('/').at(-1)
    throw new Refusal(`${name} failed:\n${why(error, secret)}`)
  }
}

// What listens on a port, and whether this installed it: the supervisor, or a child of it.
function foreign(port) {
  const ours = agent()?.pid
  const parent = (pid) => {
    try {
      return Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }))
    } catch {
      return null
    }
  }
  return listeners(port).filter(({ pid }) => ours == null || (pid !== ours && parent(pid) !== ours))
}
const inUse = (port, found) =>
  `${named(found)} already listens on port ${port}, and this installer didn't start it, so it won't kill it. See what it is with: ps -o command= -p ${found[0].pid}. Stop it yourself, or choose another port with --port or --db-port.`
const portBlockers = (config) =>
  [config.port, config.dbPort].flatMap((port) => {
    const found = foreign(port)
    return found.length > 0 ? [inUse(port, found)] : []
  })

/**
 * Stops the supervisor, and waits for what it ran: launchd forgets a job before its database has shut down.
 * `next` is what is about to start: a supervisor run from another directory may hold the same ports.
 */
async function stopAgent(next) {
  if (agent() === null) return false
  const ports = [...new Set([readConfig(), next].filter(Boolean).flatMap((config) => [config.port, config.dbPort]))]
  const holding = () => ports.flatMap((port) => listeners(port).map(({ pid }) => pid))
  const ours = holding().filter((pid) => !ports.some((port) => foreign(port).some((one) => one.pid === pid)))
  launchctl('bootout', `${domain()}/${LABEL}`)
  if (!(await until(() => agent() === null && !holding().some((pid) => ours.includes(pid)), 60))) throw new Refusal(`${LABEL} didn't stop after bootout.`)
  return true
}

// Secrets.

function makeSecrets() {
  const made = []
  if (!existsSync(at.key)) {
    writeAtomic(at.key, `${randomBytes(32).toString('base64url')}\n`, 0o600)
    made.push(`the API key (${tilde(at.key)})`)
  }
  if (!existsSync(at.pgpass)) {
    // The form libpq and asyncpg read a password from: any port and database of this user, on loopback.
    writeAtomic(at.pgpass, `127.0.0.1:*:*:${DATABASE.user}:${randomBytes(24).toString('hex')}\n`, 0o600)
    made.push(`the database password (${tilde(at.pgpass)})`)
  }
  return made
}

// Software.

const python = () => join(at.venv, 'bin/python')
const lockMark = () => join(at.venv, '.tama-cortex-lock')
const installed = () => existsSync(python()) && read(lockMark())?.toString() === sha(readFileSync(LOCK))

function installPackages() {
  const env = { ...process.env, UV_PYTHON_INSTALL_DIR: at.python, UV_PYTHON_INSTALL_BIN: '0' }
  rmSync(at.venv, { recursive: true, force: true })
  // uv's own Python, so that an upgrade of some other one doesn't take the memory with it.
  run('uv', ['venv', '--python', '3.13', '--python-preference', 'only-managed', at.venv], { env, cwd: at.root })
  // Every package must match a hash in the lock, and only built wheels: a build would run what no hash covers.
  run('uv', ['pip', 'sync', '--python', python(), '--require-hashes', '--only-binary', ':all:', LOCK], { env, cwd: at.root })
  writeFileSync(lockMark(), sha(readFileSync(LOCK)))
}

const freePort = () =>
  new Promise((done, fail) => {
    const server = createServer().on('error', fail)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => done(port))
    })
  })

const unpacked = () => existsSync(at.postgres) && readdirSync(at.postgres).length > 0 && existsSync(join(pgBin(at), 'initdb'))

/**
 * The pg0 package carries Postgres inside it, and unpacks it only when it starts one. So it is started
 * once, in a directory that is then deleted. Hindsight never runs pg0: it would put the database
 * password in the process list.
 */
async function unpackPostgres() {
  const lib = join(at.venv, 'lib')
  const pg0 = join(lib, readdirSync(lib).find((name) => name.startsWith('python')), 'site-packages/pg0/bin/pg0')
  const scratch = mkdtempSync(join(at.root, 'unpack-'))
  const throwaway = randomBytes(24).toString('hex')
  const env = { ...baseEnv(at), HOME: scratch, PG0_INSTALLATION_DIR: at.postgres, PG0_PASSWORD: throwaway }
  const port = await freePort()
  try {
    run(pg0, ['start', '--name', 'unpack', '--data-dir', join(scratch, 'data'), '--port', String(port), '-c', 'listen_addresses=127.0.0.1', '-c', 'unix_socket_directories='], { env, cwd: scratch }, throwaway)
  } finally {
    try {
      execFileSync(pg0, ['stop', '--name', 'unpack'], { env, cwd: scratch, stdio: 'ignore' })
    } catch {}
    rmSync(scratch, { recursive: true, force: true })
  }
}

async function hashed(path) {
  const hash = createHash('sha256')
  await pipeline(createReadStream(path), hash)
  return hash.digest('hex')
}

async function missingModel() {
  const missing = []
  for (const [name, hash] of Object.entries(MODEL.files)) {
    const path = join(at.model, name)
    if (!existsSync(path) || (await hashed(path)) !== hash) missing.push(name)
  }
  return missing
}

/** Each file of the embedding model, at the revision in model.json, kept only if it is the file that was tried. */
async function fetchModel(names) {
  for (const name of names) {
    const path = join(at.model, name)
    const partial = `${path}.partial`
    mkdirSync(dirname(path), { recursive: true })
    const url = `${MODEL.from}/${name}`
    let response
    try {
      response = await fetch(url)
    } catch (error) {
      throw new Refusal(`Couldn't download ${url}: ${error.cause?.message ?? error.message}`)
    }
    if (!response.ok) throw new Refusal(`Couldn't download ${url}: it answered ${response.status}.`)
    const hash = createHash('sha256')
    const seen = new Transform({ transform: (chunk, _, done) => (hash.update(chunk), done(null, chunk)) })
    await pipeline(Readable.fromWeb(response.body), seen, createWriteStream(partial, { mode: 0o600 }))
    if (hash.digest('hex') !== MODEL.files[name]) {
      rmSync(partial)
      throw new Refusal(`${url} isn't the file that was tried: its SHA-256 differs from model.json. Nothing of it was kept.`)
    }
    renameSync(partial, path)
  }
}

function initDatabase() {
  const file = join(at.root, `initdb-password-${process.pid}`)
  writeFileSync(file, password(at), { flag: 'wx', mode: 0o600 })
  try {
    run(join(pgBin(at), 'initdb'), ['-D', at.data, '-U', DATABASE.user, '--auth=scram-sha-256', '--encoding=UTF8', '--locale=en_US.UTF-8', `--pwfile=${file}`], { env: baseEnv(at), cwd: at.root })
  } finally {
    rmSync(file, { force: true })
  }
}

// The LaunchAgent: it has no shell profile, so every path in it is absolute. It holds no secret.

function plist() {
  const args = [process.env.TAMA_NODE || process.execPath, join(at.app, 'memory/serve.mjs')]
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  ${plistString(LABEL)}
  <key>ProgramArguments</key>
  <array>
${args.map((arg) => `    ${plistString(arg)}`).join('\n')}
  </array>
  <key>WorkingDirectory</key>
  ${plistString(at.run)}
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>15</integer>
  <key>ExitTimeOut</key>
  <integer>40</integer>
  <key>Umask</key>
  <integer>63</integer>
  <key>StandardOutPath</key>
  ${plistString(at.log)}
  <key>StandardErrorPath</key>
  ${plistString(at.log)}
</dict>
</plist>
`
}

const logTail = () => (read(at.log)?.toString().trim().split('\n').slice(-25).join('\n') ?? '')

const report = (found) => found.map(({ ok, stops, said }) => `  ${ok ? 'ok     ' : stops ? 'FAILED ' : 'warning'} ${said}`)

/** Waits for the server, then checks it. One that fails a check is stopped. */
async function proven(config) {
  const up = async () => {
    try {
      return (await request(config, '/health')).status === 200
    } catch {
      return false
    }
  }
  // The first start builds the database's tables. A supervisor that has given up is not waited for.
  let idle = 0
  await until(async () => {
    idle = agent()?.pid == null ? idle + 1 : 0
    return idle > 25 || (await up())
  }, 600)
  const found = await checks(at, config)
  if (!found.some(({ ok, stops }) => !ok && stops)) return found
  await stopAgent()
  throw new Refusal(`The memory failed its checks, so it was stopped:\n${report(found).join('\n')}\nThe end of ${tilde(at.log)}:\n${logTail()}`)
}

// The LLM: off unless --llm turned it on.

function disclosure(llm) {
  if (!llm) return ['This turns the LLM off: from the next start nothing is sent to a provider.', 'What was sent before stays with that provider, under its terms.']
  const where = llm.url ? `a server on this Mac, ${llm.url}. It leaves this Mac only if that server sends it on` : `${PROVIDERS[llm.provider].host}, over HTTPS, under your key`
  return [
    `This turns an LLM on: ${llm.provider}, model ${llm.model}.`,
    '',
    `Sent to ${where}:`,
    '  - each session Hindsight saves from then on, whole, with its harness, model,',
    '    ID, and times: it reads all of a session again every time it saves it',
    '    (every few turns, and after 10 quiet minutes), so turns stored before',
    '    this go too when their session grows',
    '  - any save still waiting from before',
    '  - each copy of a board post made from then on',
    '  - each reflect question, with the memories it reads to answer it, old or new',
    'Not sent: search and recall queries (answered on this Mac), tool inputs and',
    'output (never stored), the API key and the database password.',
    'Redaction removes known shapes of secrets and home directory paths. It is not',
    'complete: what it misses goes too.',
    '',
    'What you gain:',
    '  reflect  answers a question from memory, in words',
    '  facts    what is saved is also read into separate facts, entities, and',
    '           dates, so recall finds more than passages like the question',
    'Observations stay off: what is held true is for the board to say.',
  ]
}

/** The LLM setting to keep: the one asked for, or the one already there. */
function llmSetting(given, kept) {
  if (given.llm === undefined) {
    if (given.llmModel || given.llmBaseUrl || given.llmKeyFile) throw usage('--llm-model, --llm-base-url, and --llm-key-file go with --llm <provider>.')
    return { llm: kept, key: null }
  }
  if (given.llm === 'none') return { llm: null, key: null }
  const provider = Object.hasOwn(PROVIDERS, given.llm) ? PROVIDERS[given.llm] : null
  if (!provider) throw usage(`--llm takes one of: ${Object.keys(PROVIDERS).join(', ')}, none.`)
  const llm = { provider: given.llm, model: given.llmModel ?? provider.model }
  if (provider.url) {
    const url = given.llmBaseUrl ?? provider.url
    const host = URL.canParse(url) ? new URL(url).hostname : null
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(host) || new URL(url).username || new URL(url).password) throw usage(`--llm-base-url must be a server on this Mac, such as ${provider.url}.`)
    return { llm: { ...llm, url }, key: null }
  }
  if (given.llmBaseUrl) throw usage(`--llm-base-url is for ollama and lmstudio: ${given.llm} is at ${provider.host}.`)
  if (given.llmKeyFile && !existsSync(given.llmKeyFile)) throw new Refusal(`There is no file at ${tilde(resolve(given.llmKeyFile))}.`)
  const key = (given.llmKeyFile ? readFileSync(given.llmKeyFile, 'utf8') : (process.env.HINDSIGHT_API_LLM_API_KEY ?? '')).trim()
  // Read once: nothing this starts is handed it.
  delete process.env.HINDSIGHT_API_LLM_API_KEY
  // The key of one provider is never sent to another.
  if (!key && !(kept?.provider === given.llm && existsSync(at.llmKey))) throw new Refusal(`${given.llm} needs an API key: set HINDSIGHT_API_LLM_API_KEY, or pass --llm-key-file <file>.`)
  return { llm: { ...llm, keyed: true }, key: key || null }
}

// Install.

async function installation(given) {
  const kept = readConfig()
  const port = given.port ?? kept?.port ?? PORT
  const dbPort = given.dbPort ?? (given.port === undefined ? kept?.dbPort : undefined) ?? port + 1
  if (port === dbPort || dbPort > 65535) throw usage('The API and the database need two ports, each from 1 to 65535.')
  const { llm, key } = llmSetting(given, kept?.llm ?? null)
  const config = { port, dbPort, llm }
  const next = `${JSON.stringify(config, null, 2)}\n`
  const app = APP.map((name) => ({ from: join(SOURCE, name), to: join(at.app, name) }))
  const stale = app.filter(({ from, to }) => !read(to)?.equals(readFileSync(from)))
  const agentFile = Buffer.from(plist())
  const packages = !installed()
  const postgres = !unpacked()
  const model = await missingModel()
  const database = !existsSync(join(at.data, 'PG_VERSION'))
  const keyChanged = key !== null && read(at.llmKey)?.toString().trim() !== key
  const changed = stale.length > 0 || packages || postgres || model.length > 0 || database || keyChanged || read(at.config)?.toString() !== next || !read(PLIST)?.equals(agentFile)
  const secrets = !existsSync(at.key) || !existsSync(at.pgpass)

  const blockers = portBlockers(config)
  try {
    execFileSync('uv', ['--version'], { stdio: 'ignore' })
  } catch {
    if (packages) blockers.push("uv isn't on your PATH, and this installer doesn't install it. See https://docs.astral.sh/uv/getting-started/installation/, then run this again.")
  }
  if (!database && !existsSync(at.pgpass)) blockers.push(`${tilde(at.data)} holds a database, and ${tilde(at.pgpass)} with its password is gone. Restore that file, or move the directory away and restore a backup.`)
  if (given.llm !== undefined && llm && !given.yes) blockers.push('turning an LLM on sends what is said to it: read the above, and add --yes.')

  const steps = [
    !existsSync(at.root) && { title: `${tilde(at.root)}  create it, readable only by you` },
    secrets && { title: 'secrets  make the API key and the database password, mode 0600' },
    packages && { title: `${tilde(at.venv)}  install Hindsight ${VERSION}, every package checked against requirements.lock (about 1.1 GB)` },
    postgres && { title: `${tilde(at.postgres)}  unpack the Postgres that package carries` },
    model.length > 0 && { title: `${tilde(at.model)}  download the embedding model ${MODEL.name}, checked by SHA-256 (about 0.5 GB)` },
    database && { title: `${tilde(at.data)}  create the database, with fsync on and its own password` },
    keyChanged && { title: `${tilde(at.llmKey)}  keep the provider's API key, mode 0600` },
    stale.length > 0 && { title: `${tilde(at.app)}  copy the supervisor there, so it doesn't depend on this checkout` },
    !read(PLIST)?.equals(agentFile) && { title: `${tilde(PLIST)}  write the LaunchAgent` },
    changed || agent()?.pid == null
      ? { title: `server  ${LABEL}: start it on http://127.0.0.1:${port}, its database on 127.0.0.1:${dbPort}, then check both` }
      : { title: `server  ${LABEL} is running and up to date: check it` },
  ].filter(Boolean)

  async function apply() {
    for (const dir of [CORTEX, at.root, at.run, at.home]) mkdirSync(dir, { recursive: true, mode: 0o700 })
    chmodSync(at.root, 0o700)
    for (const made of makeSecrets()) say(`made ${made}`)
    const restart = changed || agent()?.pid == null
    const first = !existsSync(PLIST)
    if (restart) await stopAgent(config)
    // Looked at again, now that ours has stopped.
    const taken = restart ? portBlockers(config) : []
    if (taken.length > 0) throw new Refusal(taken.join('\n'))
    if (packages) {
      say(`installing Hindsight ${VERSION} into ${tilde(at.venv)} ...`)
      installPackages()
      say('installed it, every package matching its hash')
    }
    if (packages || postgres) {
      await unpackPostgres()
      say(`unpacked Postgres into ${tilde(at.postgres)}`)
    }
    if (model.length > 0) {
      say(`downloading ${MODEL.name} ...`)
      await fetchModel(model)
      say(`downloaded it into ${tilde(at.model)}`)
    }
    if (database) {
      initDatabase()
      say(`created the database in ${tilde(at.data)}`)
    }
    if (keyChanged) writeAtomic(at.llmKey, `${key}\n`, 0o600)
    if (!llm?.keyed) rmSync(at.llmKey, { force: true })
    for (const { from, to } of stale) writeAtomic(to, readFileSync(from), 0o600)
    writeAtomic(at.config, next, 0o600)
    writeAtomic(PLIST, agentFile, 0o644)
    if (restart) {
      // The log of this start alone is what a failure shows.
      if (existsSync(at.log)) renameSync(at.log, `${at.log}.previous`)
      await bootstrap(PLIST)
      say(`started ${LABEL}`)
    }
    const found = await proven(config)
    for (const line of report(found)) say(line)
    say(`the memory answers on http://127.0.0.1:${port}. Its key is in ${tilde(at.key)}`)
    if (port !== PORT) say(`note: cortex looks on port ${PORT}: export CORTEX_MEMORY_URL=http://127.0.0.1:${port}`)
    if (first) say('to tell your agents about it, run scripts/install-tama-cortex.sh --apply again')
  }

  return { steps, blockers, apply, before: given.llm === undefined ? [] : disclosure(llm) }
}

// Status.

const size = (path) => {
  const found = statSync(path, { throwIfNoEntry: false })
  if (!found) return 0
  if (!found.isDirectory()) return found.size
  return readdirSync(path).reduce((total, name) => total + size(join(path, name)), 0)
}
const megabytes = (bytes) => (bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${Math.round(bytes / 1024 / 1024)} MB`)

async function status() {
  const config = readConfig()
  if (!config) {
    say(`memory  not installed: there is nothing in ${tilde(at.root)}`)
    process.exitCode = 1
    return
  }
  const pid = agent()?.pid
  if (pid == null && !unpacked()) {
    say(`memory  not installed. What was said is still in ${tilde(at.data)}: installing again finds it.`)
    process.exitCode = 1
    return
  }
  const version = pid == null ? null : await request(config, '/version').then(({ body }) => body?.api_version, () => null)
  const llm = config.llm
  say(`memory    ${tilde(at.root)}`)
  say(`server    ${pid == null ? 'not running' : `running (pid ${pid}) on http://127.0.0.1:${config.port}`}`)
  if (version) say(`version   Hindsight ${version}`)
  say(`database  127.0.0.1:${config.dbPort}, ${megabytes(size(at.data))} on disk`)
  say(`llm       ${llm ? `${llm.provider} (${llm.model}), sent to ${llm.url ?? PROVIDERS[llm.provider].host}` : 'none: nothing that was said leaves this Mac'}`)
  say(`log       ${tilde(at.log)}, ${megabytes(size(at.log))}`)
  if (pid == null) {
    say(`\nstart it with: scripts/setup-memory.sh --apply. Why it stopped is at the end of the log.`)
    process.exitCode = 1
    return
  }
  // Asking how it is changes nothing in it.
  const found = await checks(at, config, { create: false })
  say('\nchecks')
  for (const line of report(found)) say(line)
  if (found.some(({ ok }) => !ok)) process.exitCode = 1
}

// Backup and restore.

/** Runs `work` with the database up: the running one, or one started for it and stopped after. */
async function withDatabase(config, work) {
  const up = () => {
    try {
      execFileSync(join(pgBin(at), 'pg_isready'), ['-q', '-h', '127.0.0.1', '-p', String(config.dbPort)], { env: databaseEnv(at), stdio: 'ignore' })
      return true
    } catch {
      return false
    }
  }
  if (agent()?.pid != null && foreign(config.dbPort).length === 0 && up()) return work()
  const taken = foreign(config.dbPort)
  if (taken.length > 0) throw new Refusal(inUse(config.dbPort, taken))
  const ctl = (...args) => run(join(pgBin(at), 'pg_ctl'), ['-D', at.data, '-w', ...args], { env: baseEnv(at), cwd: at.run, stdio: 'ignore' })
  const options = postgresArgs(at, config).slice(2).map((arg) => `'${arg}'`).join(' ')
  ctl('-l', join(at.root, 'maintenance.log'), '-o', options, 'start')
  try {
    return await work()
  } finally {
    ctl('-m', 'fast', 'stop')
  }
}

const tool = (config, name, args) => run(join(pgBin(at), name), ['-h', '127.0.0.1', '-p', String(config.dbPort), '-U', DATABASE.user, '-w', ...args], { env: databaseEnv(at), cwd: at.root })
const admin = (config, sql, database = 'postgres') => psql(at, config, sql, databaseEnv(at), DATABASE.user, database)

/** How many of each thing a database holds, or null when Hindsight never used it. */
function held(config) {
  if (admin(config, `select 1 from pg_database where datname = '${DATABASE.name}'`) !== '1') return null
  if (admin(config, "select to_regclass('public.banks') is not null", DATABASE.name) !== 't') return null
  const [banks, sessions, turns, documents] = admin(config, 'select (select count(*) from banks), (select count(*) from sessions), (select count(*) from session_turns), (select count(*) from documents)', DATABASE.name).split('|').map(Number)
  return { banks, sessions, turns, documents }
}
const counted = (found) => (found ? `${found.banks} banks, ${found.sessions} sessions, ${found.turns} turns, ${found.documents} documents` : 'nothing')

function required() {
  const config = readConfig()
  if (!config || !unpacked() || !existsSync(join(at.data, 'PG_VERSION'))) {
    const kept = existsSync(join(at.data, 'PG_VERSION')) ? `Its software isn't installed, and what was said is still in ${tilde(at.data)}.` : `The memory isn't installed in ${tilde(at.root)}.`
    throw new Refusal(`${kept} Install it first: scripts/setup-memory.sh --apply`)
  }
  return config
}

function backup(file) {
  const config = required()
  const path = resolve(file)
  if (existsSync(path)) throw new Refusal(`${tilde(path)} is there already: a backup is never written over.`)
  if (!existsSync(dirname(path))) throw new Refusal(`There is no directory ${tilde(dirname(path))}.`)
  return {
    steps: [{ title: `${tilde(path)}  write every session, turn, document, and memory to it, readable only by you` }],
    blockers: [],
    before: ['A backup holds what was said, as stored: redacted, not encrypted. It does not hold the', 'keys, the settings, or the board (posts and tasks are in the board itself).'],
    async apply() {
      const partial = `${path}.${process.pid}.partial`
      try {
        const found = await withDatabase(config, () => {
          tool(config, 'pg_dump', ['--format=custom', `--file=${partial}`, DATABASE.name])
          return held(config)
        })
        chmodSync(partial, 0o600)
        renameSync(partial, path)
        say(`wrote ${tilde(path)}, ${megabytes(statSync(path).size)}: ${counted(found)}`)
      } finally {
        rmSync(partial, { force: true })
      }
    },
  }
}

async function restore(file, yes) {
  const config = required()
  const path = resolve(file)
  if (!existsSync(path)) throw new Refusal(`There is no file at ${tilde(path)}.`)
  // Restoring runs what the file says as the database's owner of everything.
  run(join(pgBin(at), 'pg_restore'), ['--list', path], { env: baseEnv(at) })
  const found = await withDatabase(config, () => held(config))
  const holds = found !== null && found.sessions + found.turns + found.documents > 0
  const blockers = holds && !yes ? [`the memory holds ${counted(found)}, which this replaces: add --yes.`] : []
  return {
    steps: [{ title: `${tilde(at.data)}  replace what it holds (${counted(found)}) with ${tilde(path)}` }],
    blockers,
    before: ['Restore only a backup you made: the file is run by the database as it is.'],
    async apply() {
      const wasRunning = await stopAgent()
      const [next, previous] = [`${DATABASE.name}_restoring`, `${DATABASE.name}_previous`]
      try {
        const now = await withDatabase(config, () => {
          // Into a database of its own first: a backup that fails to load leaves what was there.
          admin(config, `drop database if exists ${next}`)
          admin(config, `create database ${next}`)
          try {
            tool(config, 'pg_restore', ['--exit-on-error', '--single-transaction', `--dbname=${next}`, path])
          } catch (error) {
            admin(config, `drop database ${next}`)
            throw error
          }
          const swap = [`alter database ${next} rename to ${DATABASE.name}`]
          if (admin(config, `select 1 from pg_database where datname = '${DATABASE.name}'`) === '1') {
            admin(config, `drop database if exists ${previous}`)
            swap.unshift(`alter database ${DATABASE.name} rename to ${previous}`)
          }
          // One command is one transaction. Between two, a run cut short would leave no database under
          // its name, and the next restore would drop the only copy of what was held.
          admin(config, swap.join('; '))
          admin(config, `drop database if exists ${previous}`)
          return held(config)
        })
        say(`restored ${tilde(path)}: ${counted(now)}`)
      } finally {
        if (wasRunning) {
          await bootstrap(PLIST)
          await proven(config)
          say(`started ${LABEL} again, and it passed its checks`)
        }
      }
      if (!wasRunning) say('start it with: scripts/setup-memory.sh --apply')
    },
  }
}

// Uninstall.

function uninstall() {
  const software = [at.venv, at.python, at.postgres, at.model, at.app, at.run, at.home, at.llmKey].filter((path) => existsSync(path))
  const loaded = agent() !== null
  const config = readConfig()
  const steps = [
    loaded && { title: `server  ${LABEL}: stop it` },
    existsSync(PLIST) && { title: `${tilde(PLIST)}  delete it` },
    ...software.map((path) => ({ title: `${tilde(path)}  delete it` })),
  ].filter(Boolean)
  return {
    steps,
    blockers: [],
    before: [],
    async apply() {
      await stopAgent()
      rmSync(PLIST, { force: true })
      for (const path of software) rmSync(path, { recursive: true, force: true })
      // Its key is gone, so the next install starts with no LLM.
      if (config?.llm) writeAtomic(at.config, `${JSON.stringify({ ...config, llm: null }, null, 2)}\n`, 0o600)
      if (steps.length > 0) say(`removed ${LABEL} and its software`)
      if (loaded) say('to take it out of what your agents are told, run scripts/install-tama-cortex.sh --apply again')
    },
    after: existsSync(at.data)
      ? [`what was said is kept in ${tilde(at.data)}, with its key and password beside it.`, `installing again finds it. To delete it for good: rm -rf '${at.root}'`]
      : [],
  }
}

// The command line.

function options() {
  const flag = { type: 'boolean', default: false }
  const text = { type: 'string' }
  let values
  try {
    ;({ values } = parseArgs({ options: { apply: flag, 'dry-run': flag, uninstall: flag, status: flag, yes: flag, help: flag, port: text, 'db-port': text, backup: text, restore: text, llm: text, 'llm-model': text, 'llm-base-url': text, 'llm-key-file': text } }))
  } catch (error) {
    // Never the message as it is: it can repeat an argument, and a key given as one.
    const option = /'(--?[a-z-]+)/i.exec(error.message)?.[1]
    throw usage(option ? `Couldn't read ${option}. See --help.` : "An argument isn't an option this knows. See --help.")
  }
  const port = (name) => {
    if (values[name] === undefined) return undefined
    const given = Number(values[name])
    if (!Number.isInteger(given) || given < 1 || given > 65535) throw usage(`--${name} takes a number from 1 to 65535.`)
    return given
  }
  if (values.apply && values['dry-run']) throw usage('--apply and --dry-run do not go together.')
  const modes = ['uninstall', 'status', 'backup', 'restore'].filter((name) => values[name] !== undefined && values[name] !== false)
  if (modes.length > 1) throw usage(`--${modes[0]} and --${modes[1]} do not go together.`)
  if (modes.length > 0 && ['port', 'db-port', 'llm', 'llm-model', 'llm-base-url', 'llm-key-file'].some((name) => values[name] !== undefined)) throw usage(`--${modes[0]} takes no --port or --llm.`)
  return { ...values, port: port('port'), dbPort: port('db-port'), llmModel: values['llm-model'], llmBaseUrl: values['llm-base-url'], llmKeyFile: values['llm-key-file'] }
}

async function main() {
  const given = options()
  if (given.help) return say(HELP)
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (major < 22 || (major === 22 && minor < 18)) throw new Refusal(`The memory's setup needs Node 22.18 or later, and this is ${process.versions.node}.`)
  // Whatever this writes is for you alone.
  process.umask(0o077)
  if (given.status) return status()

  const plan = given.uninstall ? uninstall() : given.backup !== undefined ? backup(given.backup) : given.restore !== undefined ? await restore(given.restore, given.yes) : await installation(given)
  for (const line of plan.before) say(line)
  if (plan.before.length > 0) say()

  if (given.apply) {
    if (plan.blockers.length > 0) throw new Refusal(`${plan.blockers.join('\n')}\nNothing was changed.`)
    await plan.apply()
    if (plan.steps.length === 0) say('nothing to remove')
  } else {
    say(plan.steps.length === 0 ? 'dry run: nothing to do' : 'dry run: nothing is changed. With --apply it would:')
    for (const step of plan.steps) say(`  ${step.title}`)
    for (const blocker of plan.blockers) say(`--apply would stop before changing anything: ${blocker}`)
  }
  if (plan.after?.length) say()
  for (const line of plan.after ?? []) say(line)
}

main().catch((error) => {
  process.stderr.write(`error: ${error instanceof Refusal ? error.message : (error.stderr?.toString().trim() || error.message)}\n`)
  process.exitCode = error.code === 2 ? 2 : 1
})
