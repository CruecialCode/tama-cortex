// The installer behind scripts/install-tama-cortex.sh. It edits files that people and their agents
// rely on, so it reads and checks everything before it writes anything, writes each file whole or not
// at all, and can put back what was there. A dry run and an apply build the same list of steps.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'

const HELP = `usage: scripts/install-tama-cortex.sh [--uninstall] [--apply] [options]

install Tama Cortex for the agents on this Mac

  --dry-run         say what would change, and change nothing (the default)
  --apply           do it: build, link cortex and vb, start the server, and tell
                    Claude Code, Codex, and Gemini about it
  --uninstall       instead, remove the instructions, hooks, links, and server,
                    and keep what agents wrote. It needs --apply too
  --port <N>        the server's port (default: 4747)
  --replace-server  stop whatever else listens on the port, and take it. Without
                    this, a process it didn't start is never killed
  --no-server       leave the server alone
  --no-hooks        leave settings.json and hooks.json alone`

const DEFAULT_PORT = 4747
const LABEL = 'com.tama-cortex.serve'
const HOOK = 'tama-cortex-session-start.sh'
const START = '<!-- tama-cortex:start -->'
const END = '<!-- tama-cortex:end -->'

const HOME = homedir()
const REPO = resolve(import.meta.dirname, '..')
const PACKAGE = join(REPO, 'packages/board')
const DATA = join(HOME, '.tama-cortex')
const MANIFEST = join(DATA, 'install.json')
const HOOK_PATH = join(DATA, 'hooks', HOOK)
const PLIST = join(HOME, 'Library/LaunchAgents', `${LABEL}.plist`)
const BIN = join(HOME, '.local/bin')
const LINKS = [
  { name: 'cortex', target: join(PACKAGE, 'dist/cortex-cli.mjs') },
  { name: 'vb', target: join(PACKAGE, 'dist/cli.mjs') },
]
const SELF = join(REPO, 'scripts/install-tama-cortex.sh')

class Refusal extends Error {}

// A path under your home directory, however it was reached, as `~/...`.
const HOMES = [...new Set([HOME, realpathSync(HOME)])]
const tilde = (path) => {
  const home = HOMES.find((one) => path === one || path.startsWith(`${one}/`))
  return home ? `~${path.slice(home.length)}` : path
}
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const lstat = (path) => lstatSync(path, { throwIfNoEntry: false })
const read = (path) => (existsSync(path) ? readFileSync(path) : null)
const isDirectory = (path) => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true
const quoted = (value) => `'${value.replaceAll("'", `'\\''`)}'`

/** The file a path means: where its symlinks lead, so a link stays a link and one file is edited once. */
function target(path) {
  if (existsSync(path)) return realpathSync(path)
  const found = lstat(path)
  if (found?.isSymbolicLink()) return target(resolve(dirname(path), readlinkSync(path)))
  return existsSync(dirname(path)) ? join(realpathSync(dirname(path)), basename(path)) : path
}

/** Writes all of `bytes` or none: a session reading the file never sees half of it. */
function writeAtomic(path, bytes, mode) {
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

function backUp(path) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
  for (let at = 1; ; at++) {
    const backup = `${path}.${stamp}${at > 1 ? `-${at}` : ''}.bak`
    if (lstat(backup)) continue
    copyFileSync(path, backup, constants.COPYFILE_EXCL)
    return backup
  }
}

// What an earlier run did, so this one can undo it exactly.
function readManifest() {
  const empty = { files: {}, links: {} }
  try {
    return { ...empty, ...JSON.parse(readFileSync(MANIFEST, 'utf8')) }
  } catch {
    return empty
  }
}
const manifest = readManifest()
const saveManifest = () => writeAtomic(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`, 0o600)

/** The harness directories that are here. */
function harnesses() {
  // Its own directory, and each `<name>-*` beside it that CLAUDE_CONFIG_DIR or CODEX_HOME may name. One is
  // a config only if it holds one: plugins and caches keep others there.
  const homes = (own, holds) =>
    readdirSync(HOME)
      .filter((name) => name === own || (name.startsWith(`${own}-`) && holds.some((file) => existsSync(join(HOME, name, file)))))
      .filter((name) => isDirectory(join(HOME, name)))
      .sort()
  const found = homes('.claude', ['CLAUDE.md', 'settings.json', '.claude.json']).map((name) => ({ instructions: join(HOME, name, 'CLAUDE.md'), hooks: join(HOME, name, 'settings.json'), harness: 'claude-code', snippets: ['claude-code'] }))
  for (const name of homes('.codex', ['AGENTS.md', 'config.toml', 'hooks.json'])) found.push({ instructions: join(HOME, name, 'AGENTS.md'), hooks: join(HOME, name, 'hooks.json'), harness: 'codex', snippets: ['codex'] })
  // Antigravity reads Gemini's file.
  if (isDirectory(join(HOME, '.gemini'))) found.push({ instructions: join(HOME, '.gemini/GEMINI.md'), hooks: null, harness: null, snippets: ['gemini', 'antigravity'] })
  return found
}

/** `[{ real, shown, ... }]`, one for each file however many paths lead to it. */
function files(found, key) {
  const byFile = new Map()
  for (const one of found) {
    const path = one[key]
    if (path === null) continue
    const real = target(path)
    const known = byFile.get(real)
    if (known) known.snippets.push(...one.snippets)
    else byFile.set(real, { real, shown: tilde(path), harness: one.harness, snippets: [...one.snippets] })
  }
  return [...byFile.values()]
}

// The instructions block, between two marker lines. Their bytes are kept as latin1, which maps each
// byte to one character, so whatever else the file holds comes back as it was.

function block(snippets, port) {
  const source = (path) => readFileSync(join(REPO, 'integrations', path), 'utf8')
  const own = (name) => source(`snippets/${name}.md`).split('\n').filter((line) => !line.startsWith('<!--')).join('\n').trim()
  const names = [...new Set([...snippets, ...(existsSync(join(HOME, '.t3')) ? ['t3-code'] : [])])]
  const at = port === DEFAULT_PORT ? [] : [`This cortex is on port ${port}: add \`CORTEX_URL=http://127.0.0.1:${port}/api/board\` to that \`export\`.`]
  const text = [START, source('system-instructions/tama-cortex-protocol.md').trim(), '', ...names.map(own), ...at, END].join('\n')
  return Buffer.from(text, 'utf8').toString('latin1')
}

/** Where the block is in `text`, as `[start, end]`, or null. */
function markers(text, shown) {
  const find = (marker) => [...text.matchAll(new RegExp(`^${marker}(?=\\r?$)`, 'gm'))].map((match) => match.index)
  const [starts, ends] = [find(START), find(END)]
  if (starts.length === 0 && ends.length === 0) return null
  if (starts.length !== 1 || ends.length !== 1 || ends[0] < starts[0]) throw new Refusal(`${shown} has a broken tama-cortex block: it needs one ${START} line, then one ${END} line. Fix it, and run this again.`)
  return [starts[0], ends[0] + END.length]
}

/** The lines that differ between two texts, as `- old` and `+ new`: what it doesn't touch is never printed. */
function changes(before, after) {
  const [a, b] = [before, after].map((text) => (text === '' ? [] : Buffer.from(text, 'latin1').toString('utf8').replace(/\r/g, '').split('\n')))
  const same = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) same[i][j] = a[i] === b[j] ? same[i + 1][j + 1] + 1 : Math.max(same[i + 1][j], same[i][j + 1])
  const out = []
  for (let i = 0, j = 0; i < a.length || j < b.length; ) {
    if (i < a.length && j < b.length && a[i] === b[j]) [i, j] = [i + 1, j + 1]
    else if (j >= b.length || (i < a.length && same[i + 1][j] >= same[i][j + 1])) out.push(`- ${a[i++]}`)
    else out.push(`+ ${b[j++]}`)
  }
  return out
}

/** A step that writes (or with `next` null, deletes) one file, if it is still as it was read. */
function write({ real, shown }, current, next, { title, detail, record }) {
  return {
    title: `${shown}  ${title}`,
    detail,
    run() {
      const now = read(real)
      if ((now === null) !== (current === null) || (now !== null && !now.equals(current))) throw new Refusal(`${shown} changed while this ran. Run it again.`)
      const backup = current === null ? null : backUp(real)
      if (record) manifest.files[real] = record(backup)
      else delete manifest.files[real]
      // Recorded before the write, so that a run that stops here can still be undone.
      if (record || existsSync(MANIFEST)) saveManifest()
      if (next === null) rmSync(real)
      else writeAtomic(real, next, current === null ? (real.endsWith('.json') ? 0o600 : 0o644) : statSync(real).mode & 0o7777)
      return `${next === null ? 'removed' : 'wrote'} ${shown}${backup ? `, backed up as ${tilde(backup)}` : ''}`
    },
  }
}

/** What to remember about a file, so that removing what was added gives back its bytes. */
function remembered(real, current, next, more) {
  const before = manifest.files[real]
  const untouched = before !== undefined && current !== null && sha(current) === before.written
  return (backup) => ({
    ...more,
    ...(before ?? { created: current === null }),
    // The original stands only while nothing but this has edited the file since.
    ...(untouched ? {} : before !== undefined || more.had ? { original: null, backup: null } : { original: current && sha(current), backup }),
    written: sha(next),
  })
}

function addBlock(file, port) {
  const current = read(file.real)
  const text = current?.toString('latin1') ?? ''
  const at = markers(text, file.shown)
  // A block that is gone was taken out by hand: what was recorded about it no longer holds.
  if (!at) delete manifest.files[file.real]
  const newline = text.includes('\r\n') ? '\r\n' : '\n'
  const added = block(file.snippets, port).replaceAll('\n', newline)
  const separator = text === '' ? '' : text.endsWith('\n') ? newline : newline + newline
  const next = Buffer.from(at ? text.slice(0, at[0]) + added + text.slice(at[1]) : text + separator + added + newline, 'latin1')
  if (current?.equals(next)) return null
  const record = remembered(file.real, current, next, { separator: at ? (manifest.files[file.real]?.separator ?? newline) : separator })
  // With a block already there and nothing recorded, the file as it is holds no original to go back to.
  const known = at && !manifest.files[file.real] ? (backup) => ({ ...record(backup), separator: undefined, created: false, original: null, backup: null }) : record
  return write(file, current, next, { title: at ? 'replace the tama-cortex block' : current === null ? 'create it, with the tama-cortex block' : 'add the tama-cortex block at its end', detail: changes(at ? text.slice(...at) : '', added), record: known })
}

/** The bytes a file had before this added to it, when nothing else has edited it since. */
function original(file, current) {
  const record = manifest.files[file.real]
  if (!record || sha(current) !== record.written) return undefined
  if (record.created) return null
  const backup = record.backup && read(record.backup)
  return backup && sha(backup) === record.original ? backup : undefined
}

function removeBlock(file) {
  const current = read(file.real)
  const text = current?.toString('latin1') ?? ''
  const at = current === null ? null : markers(text, file.shown)
  if (!at) return null
  const record = manifest.files[file.real]
  let head = text.slice(0, at[0])
  const tail = text.slice(at[1]).replace(/^\r?\n/, '')
  const separator = record?.separator ?? (/\r?\n\r?\n$/.test(head) ? (head.endsWith('\r\n') ? '\r\n' : '\n') : '')
  if (separator && head.endsWith(separator)) head = head.slice(0, -separator.length)
  // What you wrote after the block stays on a line of its own.
  if (tail !== '' && head !== '' && !head.endsWith('\n')) head += separator.startsWith('\r') ? '\r\n' : '\n'
  const before = original(file, current)
  const next = before !== undefined ? before : record?.created && head + tail === '' ? null : Buffer.from(head + tail, 'latin1')
  return write(file, current, next, { title: next === null ? 'delete it: this made it' : 'remove the tama-cortex block', detail: changes(text.slice(...at), '') })
}

// The session-start hook in settings.json and hooks.json, beside whatever else is there.

const isOurs = (hook) => typeof hook?.command === 'string' && hook.command.includes(HOOK)

function parseJson(file, current) {
  const text = current?.toString('utf8') ?? ''
  const bom = text.startsWith('\ufeff') ? '\ufeff' : ''
  let value
  try {
    value = text.trim() === '' ? {} : JSON.parse(text.slice(bom.length))
  } catch (error) {
    throw new Refusal(`${file.shown} isn't valid JSON (${error.message.split('\n')[0].replace(/,? ?".*"/s, '')}). Nothing was changed. Fix it, or run this with --no-hooks.`)
  }
  const object = (one) => one !== null && typeof one === 'object' && !Array.isArray(one)
  if (!object(value) || (value.hooks !== undefined && !object(value.hooks)) || (value.hooks?.SessionStart !== undefined && !Array.isArray(value.hooks.SessionStart)))
    throw new Refusal(`${file.shown} isn't shaped as settings with hooks: hooks is an object, and hooks.SessionStart a list. Nothing was changed. Fix it, or run this with --no-hooks.`)
  const indent = /^[ \t]+/m.exec(text)?.[0] ?? (/\n./.test(text.trim()) || text.trim() === '' || text.trim() === '{}' ? 2 : 0)
  const format = (next) => Buffer.from(`${bom}${JSON.stringify(next, null, indent)}${text === '' || text.endsWith('\n') ? '\n' : ''}`)
  return { value, format }
}

/** The groups of `SessionStart` without this installer's hook: a group that held only it goes with it. */
const others = (groups = []) =>
  groups.flatMap((group) => {
    if (!Array.isArray(group?.hooks) || !group.hooks.some(isOurs)) return [group]
    const hooks = group.hooks.filter((hook) => !isOurs(hook))
    return hooks.length > 0 ? [{ ...group, hooks }] : []
  })

function addHook(file, port) {
  const current = read(file.real)
  const { value, format } = parseJson(file, current)
  const groups = value.hooks?.SessionStart ?? []
  const url = port === DEFAULT_PORT ? '' : ` http://127.0.0.1:${port}/api/board`
  const hook = { type: 'command', command: `sh ${quoted(HOOK_PATH)} ${file.harness}${url}`, timeout: 10 }
  const mine = groups.flatMap((group) => (Array.isArray(group?.hooks) ? group.hooks.filter(isOurs) : []))
  if (mine.length === 1 && JSON.stringify(mine[0]) === JSON.stringify(hook)) return null
  const had = mine.length > 0
  const next = format({ ...value, hooks: { ...value.hooks, SessionStart: [...others(groups), { hooks: [hook] }] } })
  const kept = others(groups).length
  const detail = [`+ hooks.SessionStart: ${tilde(hook.command)}`]
  if (kept > 0) detail.push(`${kept} SessionStart ${kept === 1 ? 'entry' : 'entries'} already there ${kept === 1 ? 'is' : 'are'} kept`)
  if (current !== null && !format(value).equals(current)) detail.push('the rest of the file keeps its values, and is laid out again')
  return write(file, current, next, {
    title: current === null ? 'create it, with a session-start hook' : `${had ? 'update' : 'add'} the session-start hook`,
    detail,
    record: remembered(file.real, current, next, { hooks: value.hooks !== undefined, sessionStart: value.hooks?.SessionStart !== undefined, ...(had ? { had } : {}) }),
  })
}

function removeHook(file) {
  const current = read(file.real)
  if (current === null || !current.includes(HOOK)) return null
  const { value, format } = parseJson(file, current)
  const record = manifest.files[file.real]
  const hooks = { ...value.hooks, SessionStart: others(value.hooks?.SessionStart) }
  if (hooks.SessionStart.length === 0 && !record?.sessionStart) delete hooks.SessionStart
  const rest = { ...value, hooks }
  if (Object.keys(hooks).length === 0 && !record?.hooks) delete rest.hooks
  const before = original(file, current)
  const next = before !== undefined ? before : record?.created && Object.keys(rest).length === 0 ? null : format(rest)
  return write(file, current, next, { title: next === null ? 'delete it: this made it' : 'remove the session-start hook', detail: ['- hooks.SessionStart: the tama-cortex hook'] })
}

// The server: a LaunchAgent, which has no shell profile, so every path in it is absolute.

const domain = () => `gui/${process.getuid()}`
const launchctl = (...args) => execFileSync('launchctl', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

/** Our agent, when launchd has it: its process, if it is running. */
function agent() {
  try {
    const found = /^\s*pid = (\d+)/m.exec(launchctl('print', `${domain()}/${LABEL}`))
    return { pid: found ? Number(found[1]) : null }
  } catch {
    return null
  }
}

/** Every process listening on `port`, of those this user can see. */
function listeners(port) {
  const args = ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpc']
  let out
  for (const lsof of ['lsof', '/usr/sbin/lsof']) {
    try {
      out = execFileSync(lsof, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      break
    } catch (error) {
      if (error.code === 'ENOENT') continue
      // It exits 1 when nothing listens.
      if (error.status === 1) return []
      throw new Refusal(`Can't tell what listens on port ${port}: lsof failed. Run this with --no-server to leave the server alone.`)
    }
  }
  if (out === undefined) throw new Refusal(`Can't tell what listens on port ${port}: lsof isn't here. Run this with --no-server to leave the server alone.`)
  const found = new Map()
  let pid
  for (const line of out.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1))
    else if (line.startsWith('c')) found.set(pid, { pid, name: line.slice(1) })
  }
  return [...found.values()]
}

const foreign = (port) => {
  const ours = agent()?.pid
  return listeners(port).filter(({ pid }) => pid !== ours)
}
const named = (found) => found.map(({ pid, name }) => `${name} (pid ${pid})`).join(', ')
const inUse = (port, found) => `${named(found)} already listens on port ${port}, and this installer didn't start it, so it won't kill it. See what it is with: ps -o command= -p ${found[0].pid}. Stop it yourself, pass --replace-server to have it stopped, --port to use another port, or --no-server.`

async function until(check, seconds) {
  for (const end = Date.now() + seconds * 1000; ; await sleep(200)) {
    if (check()) return true
    if (Date.now() > end) return false
  }
}

function plist(port) {
  const escape = (value) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  const string = (value) => `<string>${escape(value)}</string>`
  const log = string(join(DATA, 'serve.log'))
  const args = [process.env.TAMA_NODE || process.execPath, LINKS[0].target, 'serve', '--no-open', '--port', String(port), '--dir', DATA]
  // Where the server leaves its token for `cortex` to find: the same place as in your shell.
  const config = process.env.XDG_CONFIG_HOME
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  ${string(LABEL)}
  <key>ProgramArguments</key>
  <array>
${args.map((arg) => `    ${string(arg)}`).join('\n')}
  </array>${config ? `\n  <key>EnvironmentVariables</key>\n  <dict>\n    <key>XDG_CONFIG_HOME</key>\n    ${string(config)}\n  </dict>` : ''}
  <key>WorkingDirectory</key>
  ${string(DATA)}
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>15</integer>
  <key>StandardOutPath</key>
  ${log}
  <key>StandardErrorPath</key>
  ${log}
</dict>
</plist>
`
}

/** launchd can refuse for a moment after a bootout, so it is asked a few times. */
async function bootstrap() {
  for (let at = 1; ; at++) {
    try {
      return launchctl('bootstrap', domain(), PLIST)
    } catch (error) {
      if (at === 5) throw new Refusal(`launchctl bootstrap failed: ${String(error.stderr).trim()}`)
      await sleep(1000)
    }
  }
}

function startServer(port, replace) {
  const next = Buffer.from(plist(port))
  const current = read(PLIST)
  const changed = !current?.equals(next)
  const inTheWay = foreign(port)
  const loaded = agent() !== null
  const how = !loaded ? 'launchctl bootstrap' : changed ? 'launchctl bootout, then bootstrap' : 'launchctl kickstart -k, to run the new build'
  const detail = [
    ...(changed ? [`${tilde(PLIST)}  ${current ? 'replace' : 'create'} it`, ...changes(current?.toString('latin1') ?? '', next.toString('latin1'))] : []),
    ...(inTheWay.length > 0 && replace ? [`stop ${named(inTheWay)}, which listens on port ${port} (--replace-server)`] : []),
    `${how}: cortex serve on http://127.0.0.1:${port}, logging to ${tilde(join(DATA, 'serve.log'))}`,
  ]
  return {
    blocker: inTheWay.length > 0 && !replace ? inUse(port, inTheWay) : null,
    title: `server  ${LABEL}`,
    detail,
    async run(done) {
      if (changed) {
        if (current !== null) backUp(PLIST)
        writeAtomic(PLIST, next, 0o644)
        done.push(`wrote ${tilde(PLIST)}`)
      }
      // Looked at again: the build took a while.
      const taken = foreign(port)
      if (taken.length > 0) {
        if (!replace) throw new Refusal(inUse(port, taken))
        // Asked to end, never forced to: a process that won't leaves the install stopped here.
        for (const { pid, name } of taken) {
          process.kill(pid, 'SIGTERM')
          done.push(`stopped ${name} (pid ${pid})`)
        }
        if (!(await until(() => foreign(port).length === 0, 10))) throw new Refusal(`Port ${port} is still taken by ${named(foreign(port))}: something may be starting it again.`)
      }
      if (agent() !== null && changed) {
        launchctl('bootout', `${domain()}/${LABEL}`)
        if (!(await until(() => agent() === null, 10))) throw new Refusal(`launchd still has ${LABEL} after bootout.`)
      }
      if (agent() === null) await bootstrap()
      else launchctl('kickstart', '-k', `${domain()}/${LABEL}`)
      done.push(`started ${LABEL}`)
      const up = () => {
        const pid = agent()?.pid
        return pid != null && listeners(port).some((one) => one.pid === pid)
      }
      if (!(await until(up, 30))) throw new Refusal(`The server didn't start on port ${port}. Its log is ${tilde(join(DATA, 'serve.log'))}.`)
      return `the server answers on http://127.0.0.1:${port}`
    },
  }
}

function stopServer() {
  const loaded = agent() !== null
  if (!loaded && !existsSync(PLIST)) return null
  return {
    title: `server  ${LABEL}`,
    detail: [...(loaded ? ['launchctl bootout'] : []), `delete ${tilde(PLIST)}`],
    async run() {
      if (agent() !== null) launchctl('bootout', `${domain()}/${LABEL}`)
      rmSync(PLIST, { force: true })
      return `stopped ${LABEL}`
    },
  }
}

// `cortex` and `vb` on your PATH.

function link({ name, target: to }) {
  const path = join(BIN, name)
  const found = lstat(path)
  const points = found?.isSymbolicLink() ? readlinkSync(path) : null
  if (points === to) return null
  if (found && (points === null || points !== manifest.links[name])) {
    const other = `${tilde(path)} is there already, and this installer didn't make it`
    // The instructions say `cortex`, so another program by that name can't stand. `vb` can.
    if (name === 'cortex') return { blocker: `${other}. Move it, and run this again.` }
    return { note: `${other}: vb is left as it is.` }
  }
  return {
    title: `${tilde(path)}  ${found ? 'repoint' : 'create'} the link`,
    detail: [`-> ${tilde(to)}`],
    run() {
      mkdirSync(BIN, { recursive: true })
      const temporary = `${path}.tama-cortex-${process.pid}.tmp`
      symlinkSync(to, temporary)
      renameSync(temporary, path)
      manifest.links[name] = to
      saveManifest()
      return `linked ${tilde(path)}`
    },
  }
}

function unlink({ name, target: to }) {
  const path = join(BIN, name)
  if (!lstat(path)?.isSymbolicLink() || ![to, manifest.links[name]].includes(readlinkSync(path))) return null
  return {
    title: `${tilde(path)}  delete the link`,
    detail: [],
    run() {
      rmSync(path)
      return `unlinked ${tilde(path)}`
    },
  }
}

const build = {
  title: 'build',
  detail: [`pnpm --dir ${tilde(REPO)} install --frozen-lockfile --prefer-offline`, `pnpm --dir ${tilde(PACKAGE)} build`],
  run() {
    // Quiet unless it fails: pnpm says why on either stream.
    const pnpm = (...args) => {
      try {
        execFileSync('pnpm', args, { stdio: 'pipe', maxBuffer: 64 * 1024 * 1024 })
      } catch (error) {
        if (error.code === 'ENOENT') throw new Refusal('pnpm is not on your PATH: the build needs it.')
        throw new Refusal(`pnpm ${args.join(' ')} failed:\n${`${error.stdout}${error.stderr}`.trim().split('\n').slice(-20).join('\n')}`)
      }
    }
    pnpm('--dir', REPO, 'install', '--frozen-lockfile', '--prefer-offline')
    pnpm('--dir', PACKAGE, 'build')
    for (const { target: built } of LINKS) chmodSync(built, 0o755)
    return `built ${tilde(PACKAGE)}`
  },
}

function data() {
  const found = statSync(DATA, { throwIfNoEntry: false })
  if (found && (found.mode & 0o777) === 0o700) return null
  return {
    title: `${tilde(DATA)}  ${found ? 'make it' : 'create it'} readable only by you: agents' posts are kept here`,
    detail: [],
    run() {
      mkdirSync(DATA, { recursive: true, mode: 0o700 })
      chmodSync(DATA, 0o700)
      return `${found ? 'closed' : 'created'} ${tilde(DATA)}`
    },
  }
}

function hookScript() {
  const source = readFileSync(join(REPO, 'integrations/hooks', HOOK))
  if (read(HOOK_PATH)?.equals(source)) return null
  return {
    title: `${tilde(HOOK_PATH)}  ${existsSync(HOOK_PATH) ? 'update' : 'create'} the script the hooks run`,
    detail: [`a copy of ${tilde(join(REPO, 'integrations/hooks', HOOK))}`],
    run() {
      writeAtomic(HOOK_PATH, source, 0o700)
      return `wrote ${tilde(HOOK_PATH)}`
    },
  }
}

function installation({ port, server, hooks, replace }) {
  const found = harnesses()
  return [
    build,
    data(),
    ...LINKS.map(link),
    ...(server ? [startServer(port, replace)] : []),
    // Agents are told of the cortex only once it is there.
    ...files(found, 'instructions').map((file) => addBlock(file, port)),
    ...(hooks ? [hookScript(), ...files(found, 'hooks').map((file) => addHook(file, port))] : []),
  ].filter(Boolean)
}

function removal({ server, hooks }) {
  const found = harnesses()
  // Also the files an earlier run wrote whose directory no longer looks like a harness's.
  const recorded = Object.keys(manifest.files).map((real) => ({ real, shown: tilde(real) }))
  const all = (key, kind) => [...new Map([...recorded.filter(({ real }) => real.endsWith(kind)), ...files(found, key)].map((file) => [file.real, file])).values()]
  return [
    ...(server ? [stopServer()] : []),
    ...(hooks ? all('hooks', '.json').map(removeHook) : []),
    ...all('instructions', '.md').map(removeBlock),
    ...LINKS.map(unlink),
    ...(hooks && existsSync(HOOK_PATH) ? [{ title: `${tilde(HOOK_PATH)}  delete it`, detail: [], run() {
      rmSync(HOOK_PATH)
      // Its folder too, unless something else is in it.
      if (readdirSync(dirname(HOOK_PATH)).length === 0) rmdirSync(dirname(HOOK_PATH))
      return `removed ${tilde(HOOK_PATH)}`
    }, }] : []),
    ...(server && hooks && existsSync(MANIFEST) ? [{ title: `${tilde(MANIFEST)}  delete the installer's own record`, detail: [], run: () => (rmSync(MANIFEST), `removed ${tilde(MANIFEST)}`) }] : []),
  ].filter(Boolean)
}

function options() {
  const flag = { type: 'boolean', default: false }
  let values
  try {
    ;({ values } = parseArgs({ options: { apply: flag, 'dry-run': flag, uninstall: flag, 'no-server': flag, 'no-hooks': flag, 'replace-server': flag, help: flag, port: { type: 'string' } } }))
  } catch (error) {
    throw Object.assign(new Refusal(`${error.message.split('. ')[0]}. See --help.`), { code: 2 })
  }
  const port = values.port === undefined ? DEFAULT_PORT : Number(values.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535 || values.port === '') throw Object.assign(new Refusal('--port takes a number from 1 to 65535.'), { code: 2 })
  if (values.apply && values['dry-run']) throw Object.assign(new Refusal('--apply and --dry-run do not go together.'), { code: 2 })
  return { help: values.help, apply: values.apply, uninstall: values.uninstall, port, server: !values['no-server'], hooks: !values['no-hooks'], replace: values['replace-server'] }
}

const say = (line = '') => process.stdout.write(`${line}\n`)

async function main() {
  const given = options()
  if (given.help) return say(HELP)
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (major < 22 || (major === 22 && minor < 18)) throw new Refusal(`Tama Cortex needs Node 22.18 or later, and this is ${process.versions.node}.`)

  const steps = given.uninstall ? removal(given) : installation(given)
  const blockers = steps.flatMap((step) => step.blocker ?? [])
  const notes = steps.flatMap((step) => step.note ?? [])
  const work = steps.filter((step) => step.run)

  if (!given.apply) {
    say(work.length === 0 ? 'dry run: nothing to do' : 'dry run: nothing is changed. With --apply it would:')
    if (work.length > 0) say(`Each file it changes is first copied to a .bak beside it, and what it did is recorded in ${tilde(MANIFEST)}.`)
    const printed = new Map()
    for (const step of work) {
      say()
      say(step.title)
      // The same block goes in several files: it is printed once.
      const detail = step.detail.join('\n')
      const same = step.detail.length > 8 ? printed.get(detail) : undefined
      if (same) say(`    the same lines as ${same}`)
      else for (const line of step.detail) say(`    ${line}`)
      printed.set(detail, step.title.split('  ')[0])
    }
  } else {
    if (blockers.length > 0) throw new Refusal(`${blockers.join('\n')}\nNothing was changed.`)
    const done = []
    try {
      for (const step of work) done.push(await step.run(done))
    } catch (error) {
      say()
      say(done.length === 0 ? 'it stopped before changing anything outside this checkout' : 'done before it stopped:')
      for (const line of done) say(`  ${line}`)
      if (done.length > 0 && !given.uninstall) say(`undo it with: ${quoted(SELF)} --uninstall --apply`)
      else if (done.length > 0) say('run it again to finish.')
      throw error
    }
    if (done.length === 0) say(given.uninstall ? 'nothing to remove' : 'nothing to change')
    for (const line of done) say(line)
  }

  if (notes.length > 0 || blockers.length > 0) say()
  for (const note of notes) say(`note: ${note}`)
  for (const blocker of blockers) say(`--apply would stop before changing anything: ${blocker}`)
  if (given.uninstall) {
    if (given.apply) say(`\nwhat agents wrote is kept in ${tilde(DATA)}, and the .bak files stay.`)
    return
  }
  const after = []
  if (!(process.env.PATH ?? '').split(':').includes(BIN)) after.push(`${tilde(BIN)} isn't on your PATH: add it, so agents find cortex.`)
  if (statSync(join(REPO, '.git'), { throwIfNoEntry: false })?.isFile()) after.push(`this checkout is a Git worktree. The links and the server point into it: install from one that stays.`)
  for (const { hooks, harness } of harnesses()) if (given.hooks && harness === 'codex') after.push(`Codex runs a new hook only after you trust it: run ${basename(dirname(hooks)) === '.codex' ? '' : `CODEX_HOME=${tilde(dirname(hooks))} `}codex, and /hooks in it.`)
  after.push('sessions already open read the new instructions when they are restarted.')
  say()
  for (const line of after) say(`note: ${line}`)
}

main().catch((error) => {
  process.stderr.write(`error: ${error instanceof Refusal ? error.message : (error.stderr?.toString().trim() || error.message)}\n`)
  process.exitCode = error.code === 2 ? 2 : 1
})
