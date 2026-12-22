// Tama Cortex's installer, session hook, and instructions. The installer runs for real, from a copy
// of what it installs, in a home of its own: `launchctl`, `pnpm`, and `lsof` are stand-ins that keep
// their state in a directory, so nothing here reaches this machine.
import { spawn, type ChildProcess } from 'node:child_process'
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KINDS } from '../src/contract/telemetry.ts'
import { env as boardEnv, tmp, url, useBoard } from './cli-harness.ts'

useBoard()
vi.setConfig({ testTimeout: 120_000 })

const ROOT = join(import.meta.dirname, '../../..')
const PROTOCOL = readFileSync(join(ROOT, 'integrations/system-instructions/tama-cortex-protocol.md'), 'utf8')
const SKILL = readFileSync(join(ROOT, 'skills/tama-cortex/SKILL.md'), 'utf8')
const HOOK = 'tama-cortex-session-start.sh'

type Run = { code: number; out: string; err: string }
function exec(command: string, args: string[], env: NodeJS.ProcessEnv, stdin = '') {
  return new Promise<Run>((resolve) => {
    const child = spawn(command, args, { env })
    let out = ''
    let err = ''
    child.stdout.on('data', (data) => (out += data))
    child.stderr.on('data', (data) => (err += data))
    child.on('close', (code) => resolve({ code: code ?? -1, out, err }))
    child.stdin.on('error', () => {})
    child.stdin.end(stdin)
  })
}

const script = (path: string, body: string) => {
  writeFileSync(path, `#!/bin/sh\n${body}\n`)
  chmodSync(path, 0o755)
}

/** A machine of its own: a checkout to install from, a home, and the stand-ins. */
async function machine() {
  const root = realpathSync(await tmp('install-'))
  const [repo, home, stubs, state] = ['repo', 'home', 'stubs', 'state'].map((name) => join(root, name)) as [string, string, string, string]
  for (const dir of [join(repo, '.git'), join(repo, 'packages/board'), home, stubs, state]) mkdirSync(dir, { recursive: true })
  for (const dir of ['integrations', 'scripts']) cpSync(join(ROOT, dir), join(repo, dir), { recursive: true })
  script(join(stubs, 'pnpm'), `echo "pnpm $*" >> "$STATE/calls"\n[ "$3" = build ] && mkdir -p "$2/dist" && touch "$2/dist/cli.mjs" "$2/dist/cortex-cli.mjs"\nexit 0`)
  script(
    join(stubs, 'launchctl'),
    `echo "launchctl $1" >> "$STATE/calls"
case $1 in
  print) [ -f "$STATE/loaded" ] || exit 113; echo "  pid = 4242" ;;
  bootstrap) [ -f "$STATE/refuse" ] && { echo "Bootstrap failed: 5" >&2; exit 5; }; touch "$STATE/loaded" ;;
  bootout) rm -f "$STATE/loaded" ;;
esac`,
  )
  script(
    join(stubs, 'lsof'),
    `if [ -f "$STATE/foreign" ] && kill -0 "$(cat "$STATE/foreign")" 2>/dev/null; then printf 'p%s\\ncother-server\\n' "$(cat "$STATE/foreign")"
elif [ -f "$STATE/loaded" ]; then printf 'p4242\\ncnode\\n'
else exit 1; fi`,
  )
  const env = { HOME: home, STATE: state, PATH: `${stubs}:${join(home, '.local/bin')}:${dirname(process.execPath)}:/usr/bin:/bin` }

  const at = (path: string) => join(home, path)
  const put = (path: string, content: string | Buffer, mode = 0o644) => {
    mkdirSync(dirname(at(path)), { recursive: true })
    writeFileSync(at(path), content)
    chmodSync(at(path), mode)
  }
  const text = (path: string) => readFileSync(at(path), 'utf8')
  const json = (path: string) => JSON.parse(text(path))
  const calls = () => (existsSync(join(state, 'calls')) ? readFileSync(join(state, 'calls'), 'utf8').trim().split('\n') : [])
  const install = (...args: string[]) => exec('/bin/bash', [join(repo, 'scripts/install-tama-cortex.sh'), ...args], env)
  /** Every path under the home, with what it holds: all but the backups, unless asked for. */
  const tree = (skip: RegExp = /\.bak$/) => {
    const found: Record<string, string> = {}
    const walk = (dir: string) => {
      for (const name of readdirSync(join(home, dir))) {
        const path = dir ? `${dir}/${name}` : name
        const entry = lstatSync(at(path))
        if (skip.test(path)) continue
        if (entry.isSymbolicLink()) found[path] = `-> ${readlinkSync(at(path))}`
        else if (entry.isDirectory()) walk(path)
        else found[path] = `${(entry.mode & 0o777).toString(8)} ${readFileSync(at(path)).toString('base64')}`
      }
    }
    walk('')
    return found
  }
  return { repo, home, state, env, at, put, text, json, calls, install, tree }
}

const SETTINGS = '{\n    "env": {"API_TOKEN": "s3cret-token"},\n    "hooks": {\n        "SessionStart": [{"matcher": "startup", "hooks": [{"type": "command", "command": "echo mine"}]}],\n        "Stop": []\n    }\n}\n'

/** A home with every harness, holding what people's files hold: no final newline, CRLF, bytes that aren't UTF-8. */
async function lived() {
  const made = await machine()
  made.put('.claude/CLAUDE.md', '# Mine\n\nprivate rule one, with no final newline')
  made.put('.claude/settings.json', SETTINGS, 0o600)
  made.put('.claude-work/CLAUDE.md', 'line one\r\nline two\r\n')
  made.put('.codex/AGENTS.md', Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a, 0x0a]))
  // Another CODEX_HOME, with instructions of its own and no hooks yet.
  made.put('.codex-work/AGENTS.md', '# Leads\n')
  made.put('.codex-work/config.toml', 'model = "gpt-5.4"\n', 0o600)
  made.put('.gemini/GEMINI.md', '')
  // A directory by a Claude-like name that is no config of one.
  made.put('.claude-plugins-cache/index.txt', 'x')
  made.put('.codex-cache/index.txt', 'x')
  return made
}

const START = '<!-- tama-cortex:start -->'
const END = '<!-- tama-cortex:end -->'
const blockIn = (text: string) => text.slice(text.indexOf(START), text.indexOf(END) + END.length)
const ours = (settings: any) => settings.hooks.SessionStart.flatMap((group: any) => group.hooks).filter((hook: any) => hook.command.includes(HOOK))

const children: ChildProcess[] = []
afterEach(() => {
  for (const child of children.splice(0)) child.kill('SIGKILL')
})
/** A process this installer didn't start, holding the port. */
function squatter(state: string) {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  children.push(child)
  writeFileSync(join(state, 'foreign'), String(child.pid))
  return child
}

describe('the installer', () => {
  it('says what it would do, and changes nothing, unless told to apply', async () => {
    const m = await lived()
    const before = m.tree(/^$/)
    for (const args of [[], ['--dry-run'], ['--uninstall'], ['--uninstall', '--dry-run']]) {
      const run = await m.install(...args)
      expect(run.err).toBe('')
      expect(run.code).toBe(0)
      expect(m.tree(/^$/)).toEqual(before)
    }
    const { out } = await m.install()
    for (const named of ['~/.claude/CLAUDE.md', '~/.claude-work/CLAUDE.md', '~/.codex/AGENTS.md', '~/.codex-work/AGENTS.md', '~/.gemini/GEMINI.md', '~/.claude/settings.json', '~/.codex/hooks.json', '~/.codex-work/hooks.json', '~/.local/bin/cortex', '~/.local/bin/vb', 'com.tama-cortex.serve', '~/.tama-cortex', `+ ${START}`])
      expect(out).toContain(named)
    // What it doesn't change, it doesn't print: not your rules, not the tokens in your settings.
    expect(out).not.toMatch(/private rule|s3cret|echo mine/)
    expect(out).not.toMatch(/\.claude-plugins-cache|\.codex-cache/)
    expect(m.calls().filter((call) => !call.endsWith(' print'))).toEqual([])
  })

  it('tells every harness that is here, keeps what was there, and backs up what it changes', async () => {
    const m = await lived()
    mkdirSync(m.at('.t3'))
    const run = await m.install('--apply')
    expect(run.err).toBe('')
    expect(run.code).toBe(0)
    // Every session of every agent reads its block, T3 Code's lines and all: it stays short.
    for (const path of ['.claude/CLAUDE.md', '.codex/AGENTS.md', '.gemini/GEMINI.md'])
      expect(blockIn(m.text(path)).split(/\s+/).filter(Boolean).length - 6).toBeLessThanOrEqual(450)

    const claude = m.text('.claude/CLAUDE.md')
    expect(claude.startsWith('# Mine\n\nprivate rule one, with no final newline\n\n' + START)).toBe(true)
    expect(blockIn(claude)).toContain(PROTOCOL.trim())
    expect(blockIn(claude)).toContain('CORTEX_HARNESS=claude-code')
    expect(blockIn(claude)).toContain('CORTEX_HARNESS=t3-code')
    expect(blockIn(claude)).not.toContain('CORTEX_HARNESS=codex')
    expect(blockIn(m.text('.codex/AGENTS.md'))).toContain('CORTEX_HARNESS=codex')
    expect(blockIn(m.text('.gemini/GEMINI.md'))).toContain('CORTEX_HARNESS=antigravity')
    // A file with Windows line endings keeps them.
    expect(m.text('.claude-work/CLAUDE.md')).not.toMatch(/[^\r]\n/)
    expect(existsSync(m.at('.claude-plugins-cache/CLAUDE.md'))).toBe(false)

    const settings = m.json('.claude/settings.json')
    expect(settings.env).toEqual({ API_TOKEN: 's3cret-token' })
    expect(settings.hooks.SessionStart[0]).toEqual({ matcher: 'startup', hooks: [{ type: 'command', command: 'echo mine' }] })
    expect(ours(settings)).toEqual([{ type: 'command', command: `sh '${m.at('.tama-cortex/hooks/' + HOOK)}' claude-code`, timeout: 10 }])
    expect(ours(m.json('.codex/hooks.json'))[0].command).toContain(`' codex`)
    // A second Codex home is told the same, and Codex trusts a hook home by home.
    expect(blockIn(m.text('.codex-work/AGENTS.md'))).toBe(blockIn(m.text('.codex/AGENTS.md')))
    expect(m.text('.codex-work/AGENTS.md').startsWith('# Leads\n')).toBe(true)
    expect(m.json('.codex-work/hooks.json')).toEqual(m.json('.codex/hooks.json'))
    expect(m.text('.codex-work/config.toml')).toBe('model = "gpt-5.4"\n')
    expect(run.out).toContain('CODEX_HOME=~/.codex-work codex')
    expect(existsSync(m.at('.codex-cache/AGENTS.md'))).toBe(false)
    expect(statSync(m.at('.claude/settings.json')).mode & 0o777).toBe(0o600)

    // The backup is the file as it was, no more readable than it was.
    const backup = readdirSync(m.at('.claude')).find((name) => name.startsWith('settings.json.') && name.endsWith('.bak'))!
    expect(m.text(`.claude/${backup}`)).toBe(SETTINGS)
    expect(statSync(m.at(`.claude/${backup}`)).mode & 0o777).toBe(0o600)

    expect(statSync(m.at('.tama-cortex')).mode & 0o777).toBe(0o700)
    expect(readlinkSync(m.at('.local/bin/cortex'))).toBe(join(m.repo, 'packages/board/dist/cortex-cli.mjs'))
    expect(readlinkSync(m.at('.local/bin/vb'))).toBe(join(m.repo, 'packages/board/dist/cli.mjs'))
    const plist = m.text('Library/LaunchAgents/com.tama-cortex.serve.plist')
    const args = [...plist.split('<array>')[1]!.split('</array>')[0]!.matchAll(/<string>(.*)<\/string>/g)].map((match) => match[1])
    // A LaunchAgent has no shell profile: node and the CLI are named by where they are.
    expect(args).toEqual([expect.stringMatching(/^\/.*node$/), join(m.repo, 'packages/board/dist/cortex-cli.mjs'), 'serve', '--no-open', '--port', '4747', '--dir', m.at('.tama-cortex')])
    expect(m.calls()).toContain('launchctl bootstrap')
  })

  it('tells agents of the memory only while it is set up', async () => {
    const m = await lived()
    mkdirSync(m.at('.t3'))
    const told = async () => {
      expect((await m.install('--apply')).code).toBe(0)
      return ['.claude/CLAUDE.md', '.codex/AGENTS.md', '.gemini/GEMINI.md'].map((path) => blockIn(m.text(path)))
    }
    for (const block of await told()) expect(block).not.toContain('cortex memory')
    const plist = 'Library/LaunchAgents/com.tama-cortex.memory.plist'
    m.put(plist, '')
    for (const block of await told()) {
      expect(block).toContain('`cortex memory search <words>`')
      expect(block.split(/\s+/).filter(Boolean).length - 6).toBeLessThanOrEqual(450)
    }
    rmSync(m.at(plist))
    for (const block of await told()) expect(block).not.toContain('cortex memory')
  })

  it('changes nothing but its own block when run again', async () => {
    const m = await lived()
    await m.install('--apply')
    const after = m.tree(/^$/)
    const again = await m.install('--apply')
    expect(again.code).toBe(0)
    expect(m.tree(/^$/)).toEqual(after)

    // A newer protocol replaces the block where it is, and leaves what was written around it.
    m.put('.claude/CLAUDE.md', `${m.text('.claude/CLAUDE.md')}\nadded later\n`)
    const protocol = join(m.repo, 'integrations/system-instructions/tama-cortex-protocol.md')
    writeFileSync(protocol, `${readFileSync(protocol, 'utf8')}\nA newer rule.\n`)
    await m.install('--apply')
    const claude = m.text('.claude/CLAUDE.md')
    expect(claude.split(START)).toHaveLength(2)
    expect(blockIn(claude)).toContain('A newer rule.')
    expect(claude.startsWith('# Mine\n\nprivate rule one')).toBe(true)
    expect(claude.endsWith(`${END}\n\nadded later\n`)).toBe(true)
  })

  it('gives back the exact bytes it found when uninstalled, and keeps what agents wrote', async () => {
    const m = await lived()
    const before = m.tree()
    await m.install('--apply')
    await m.install('--apply')
    m.put('.tama-cortex/local.db', 'what agents wrote')
    const run = await m.install('--uninstall', '--apply')
    expect(run.err).toBe('')
    expect(run.code).toBe(0)
    expect(m.text('.tama-cortex/local.db')).toBe('what agents wrote')
    rmSync(m.at('.tama-cortex/local.db'))
    expect(m.tree()).toEqual(before)
    expect(m.calls()).toContain('launchctl bootout')
    expect((await m.install('--uninstall', '--apply')).out).toContain('nothing to remove')
  })

  it('keeps what you added since, and removes only what it added', async () => {
    const m = await lived()
    await m.install('--apply')
    m.put('.claude/CLAUDE.md', `${m.text('.claude/CLAUDE.md')}added after\n`)
    const settings = m.json('.claude/settings.json')
    settings.hooks.SessionStart.push({ hooks: [{ type: 'command', command: 'echo later' }] })
    m.put('.claude/settings.json', JSON.stringify(settings, null, 4), 0o600)
    await m.install('--uninstall', '--apply')
    expect(m.text('.claude/CLAUDE.md')).toBe('# Mine\n\nprivate rule one, with no final newline\nadded after\n')
    expect(m.json('.claude/settings.json').hooks).toEqual({ SessionStart: [...JSON.parse(SETTINGS).hooks.SessionStart, { hooks: [{ type: 'command', command: 'echo later' }] }], Stop: [] })
  })

  it('stops before changing anything when a process it did not start has the port, and never kills it', async () => {
    const m = await lived()
    const before = m.tree(/^$/)
    const other = squatter(m.state)
    const dry = await m.install()
    expect(dry.out).toContain(`--apply would stop before changing anything: other-server (pid ${other.pid})`)
    const run = await m.install('--apply')
    expect(run.code).toBe(1)
    expect(run.err).toContain(`other-server (pid ${other.pid}) already listens on port 4747`)
    expect(m.tree(/^$/)).toEqual(before)
    expect(m.calls()).not.toContain('launchctl bootstrap')
    expect(m.calls().some((call) => call.startsWith('pnpm'))).toBe(false)

    // Leaving the server alone leaves the process alone too.
    expect((await m.install('--apply', '--no-server')).code).toBe(0)
    expect(m.calls()).not.toContain('launchctl bootstrap')
    expect([other.exitCode, other.signalCode]).toEqual([null, null])
  })

  it('stops that process, and starts its own, only with --replace-server', async () => {
    const m = await lived()
    const other = squatter(m.state)
    const ended = new Promise((done) => other.on('exit', (_, signal) => done(signal)))
    const run = await m.install('--apply', '--replace-server')
    expect(run.err).toBe('')
    expect(run.out).toContain(`stopped other-server (pid ${other.pid})`)
    expect(await ended).toBe('SIGTERM')
    expect(m.calls()).toContain('launchctl bootstrap')
  })

  it('writes through a symlink, once, for every harness that reads the file', async () => {
    const m = await machine()
    m.put('dotfiles/agents.md', 'shared rules\n')
    mkdirSync(m.at('.claude'))
    mkdirSync(m.at('.codex'))
    symlinkSync('../dotfiles/agents.md', m.at('.claude/CLAUDE.md'))
    symlinkSync(m.at('dotfiles/agents.md'), m.at('.codex/AGENTS.md'))
    const before = m.tree()
    await m.install('--apply')
    expect(lstatSync(m.at('.claude/CLAUDE.md')).isSymbolicLink()).toBe(true)
    expect(lstatSync(m.at('.codex/AGENTS.md')).isSymbolicLink()).toBe(true)
    const shared = m.text('dotfiles/agents.md')
    expect(shared.split(START)).toHaveLength(2)
    expect(shared).toContain('CORTEX_HARNESS=claude-code')
    expect(shared).toContain('CORTEX_HARNESS=codex')
    await m.install('--uninstall', '--apply')
    rmSync(m.at('.tama-cortex'), { recursive: true })
    expect(m.tree()).toEqual(before)
  })

  it('writes nothing when a settings file is not JSON', async () => {
    const m = await lived()
    m.put('.codex/hooks.json', '{"hooks": {"token": "s3cret-token",}}')
    const before = m.tree(/^$/)
    for (const args of [['--apply'], []]) {
      const run = await m.install(...args)
      expect(run.code).toBe(1)
      expect(run.err).toContain("~/.codex/hooks.json isn't valid JSON")
      expect(run.err).not.toContain('s3cret')
      expect(m.tree(/^$/)).toEqual(before)
    }
    // Without hooks, that file is none of its business.
    expect((await m.install('--apply', '--no-hooks')).code).toBe(0)
    expect(m.text('.codex/hooks.json')).toContain('"token"')
    expect(ours(m.json('.claude/settings.json'))).toEqual([])
    expect(blockIn(m.text('.codex/AGENTS.md'))).toContain('## Tama Cortex')
  })

  it('writes nothing over a broken block, or a cortex it did not make', async () => {
    const broken = await lived()
    broken.put('.claude/CLAUDE.md', `rules\n${START}\nhalf a block\n`)
    const before = broken.tree(/^$/)
    const run = await broken.install('--apply')
    expect([run.code, run.err.includes('broken tama-cortex block')]).toEqual([1, true])
    expect(broken.tree(/^$/)).toEqual(before)

    const taken = await lived()
    taken.put('.local/bin/cortex', 'another program', 0o755)
    const had = taken.tree(/^$/)
    const refused = await taken.install('--apply')
    expect([refused.code, refused.err.includes('~/.local/bin/cortex is there already')]).toEqual([1, true])
    expect(taken.tree(/^$/)).toEqual(had)

    // vb is a convenience: someone else's stays, and the rest goes in.
    const vb = await lived()
    vb.put('.local/bin/vb', 'another program', 0o755)
    const partly = await vb.install('--apply')
    expect([partly.code, partly.out.includes('vb is left as it is')]).toEqual([0, true])
    await vb.install('--uninstall', '--apply')
    expect(vb.text('.local/bin/vb')).toBe('another program')
  })

  it('says what it did and how to undo it when it stops halfway', async () => {
    const m = await lived()
    const before = m.tree()
    writeFileSync(join(m.state, 'refuse'), '')
    const run = await m.install('--apply')
    expect(run.code).toBe(1)
    expect(run.err).toContain('launchctl bootstrap failed: Bootstrap failed: 5')
    expect(run.out).toContain('done before it stopped:')
    expect(run.out).toContain('linked ~/.local/bin/cortex')
    expect(run.out).toContain('--uninstall --apply')
    // Agents are not told of a cortex that did not start.
    expect(m.text('.claude/CLAUDE.md')).not.toContain(START)
    await m.install('--uninstall', '--apply')
    rmSync(m.at('.tama-cortex'), { recursive: true })
    expect(m.tree()).toEqual(before)
  })

  it('carries another port to the server, the hook, and the instructions', async () => {
    const m = await lived()
    expect((await m.install('--apply', '--port', '4715')).code).toBe(0)
    expect(m.text('Library/LaunchAgents/com.tama-cortex.serve.plist')).toContain('<string>4715</string>')
    expect(ours(m.json('.claude/settings.json'))[0].command).toMatch(/claude-code http:\/\/127\.0\.0\.1:4715\/api\/board$/)
    expect(blockIn(m.text('.claude/CLAUDE.md'))).toContain('CORTEX_URL=http://127.0.0.1:4715/api/board')
    for (const args of [['--port', '0'], ['--port', 'x'], ['--aply']]) expect((await m.install(...args)).code).toBe(2)
  })
})

describe('the session hook', () => {
  const HOOK_AT = join(ROOT, 'integrations/hooks', HOOK)

  async function hook(cortex: string | null, stdin: string, extra: NodeJS.ProcessEnv = {}) {
    const root = await tmp('hook-')
    if (cortex !== null) script(join(root, 'cortex'), cortex)
    const started = Date.now()
    const run = await exec('/bin/sh', [HOOK_AT, 'codex'], { HOME: root, PATH: `${root}:/usr/bin:/bin`, ...extra }, stdin)
    return { ...run, ms: Date.now() - started }
  }

  it('prints the brief for the model the session runs on', async () => {
    const run = await hook('echo "asked: $*"', '{"session_id":"s","model":"claude-opus-5-6[1m]","source":"startup"}')
    expect(run).toMatchObject({ code: 0, err: '' })
    expect(run.out).toBe('Tama Cortex: CORTEX_HARNESS=codex, CORTEX_MODEL=claude-opus-5-6[1m].\n\nasked: brief --model claude-opus-5-6[1m]\n')
  })

  it('says how to get the model warnings when the harness names no model, and knows T3 Code', async () => {
    const run = await hook('echo "asked: $*"', '{"source":"startup"}', { T3CODE_THREAD_ID: 't' })
    expect(run.out).toContain('CORTEX_HARNESS=t3-code.')
    expect(run.out).toContain('asked: brief\n')
    expect(run.out).toContain('cortex brief --model <your exact model ID>')
  })

  it('gives each T3 thread with no name an ending of its own, and leaves a named one be', async () => {
    const ending = async (env: NodeJS.ProcessEnv) => /<role>-(\w+)\./.exec((await hook('echo ok', '{}', env)).out)?.[1]
    expect(await ending({ T3CODE_THREAD_ID: 'mcp:018a893d-d894-4cd1-aa5a-e64b114E7BF6' })).toBe('7bf6')
    expect(await ending({ T3CODE_THREAD_ID: 'mcp:9d42f7a4-873e-4fd9-8d7a-a220d6cd371f' })).toBe('371f')
    expect(await ending({ T3CODE_THREAD_ID: 'mcp:9d42f7a4-873e-4fd9-8d7a-a220d6cd371f', CORTEX_AGENT: 'cipher' })).toBeUndefined()
    expect(await ending({})).toBeUndefined()
  })

  it('leaves out a model name with no version, which the brief would refuse', async () => {
    const run = await hook('echo "asked: $*"', '{"model":"sonnet"}')
    expect(run.out).toContain('asked: brief\n')
  })

  it('says why there is no brief, when the cortex said', async () => {
    const run = await hook('echo "error: No cortex answers." >&2; exit 1', '{}')
    expect(run).toMatchObject({ code: 0, err: '' })
    expect(run.out).toContain('error: No cortex answers.')
  })

  it('never fails the session or holds it up: no cortex, a broken one, or one that hangs', async () => {
    for (const cortex of [null, 'echo "half a brief"; exit 1', 'exec sleep 60']) {
      const run = await hook(cortex, '{}')
      expect([run.code, run.err]).toEqual([0, ''])
      expect(run.out).toContain('Tama Cortex did not answer at session start')
      expect(run.out).not.toContain('half a brief')
      // Far under the minute the hanging one would take.
      expect(run.ms).toBeLessThan(10_000)
    }
  })
})

describe('the instructions', () => {
  it('points no agent at the memory setup, which is for the owner to run', () => {
    const integrations = join(import.meta.dirname, '../../../integrations')
    const told = [PROTOCOL, SKILL, ...readdirSync(join(integrations, 'snippets')).map((name) => readFileSync(join(integrations, 'snippets', name), 'utf8'))]
    expect(told.filter((text) => /setup-memory|--llm/.test(text))).toEqual([])
    expect(PROTOCOL).not.toContain('cortex memory')
  })

  it('is at most 450 words, and the skill lists every kind of post', () => {
    expect(PROTOCOL.split(/\s+/).filter(Boolean).length).toBeLessThanOrEqual(450)
    for (const kind of KINDS) expect(SKILL).toMatch(new RegExp(`\`${kind}\``))
  })

  /** The command lines in a page's bash blocks, as they are written. */
  const commands = (page: string) =>
    [...page.matchAll(/```bash\n([\s\S]*?)```/g)].flatMap((block) => block[1]!.split('\n').filter((line) => /(^|\$\()cortex /.test(line)))

  /** A line's words, with `"..."` as one and a trailing comment left out. */
  const words = (line: string) => [...line.matchAll(/"([^"]*)"|(#.*)|(\S+)/g)].filter((match) => match[2] === undefined).map((match) => match[1] ?? match[3]!)

  /** Each way to read a line that offers a choice, as `<resolved|dismissed>` does. */
  const choices = (line: string): string[] => {
    const choice = /<([a-z-]+(?:\|[a-z-]+)+)>/.exec(line)
    return choice ? choice[1]!.split('|').flatMap((one) => choices(line.replace(choice[0], one))) : [line]
  }

  it.each([
    ['the protocol', PROTOCOL],
    ['the skill', SKILL],
  ])('every command in %s runs as written', async (_, page) => {
    const exported = /^export (.*)$/m.exec(page)![1]!
    const names: Record<string, string> = { name: 't3-builder', 'exact-model': 'claude-sonnet-5-6', harness: 't3-code', slug: 'importer' }
    const fill = (text: string, ids: { task: string }) =>
      text
        .replace(/<(name|exact-model|harness|slug)>/g, (_, key) => names[key]!)
        .replace(/<(id|last-id|flag-id)>|"\$id"|\$id|(?<=(?:--ref-id|--re|read|--context) )\d+/g, ids.task)
        .replace(/<[^>]+>/g, 'example')
    const env = {
      ...boardEnv,
      CORTEX_URL: url,
      CORTEX_TOKEN: boardEnv.BOARD_TOKEN,
      ...Object.fromEntries(words(fill(exported, { task: '' })).map((pair) => pair.split('=') as [string, string])),
    }
    const cortex = (args: string[]) => exec(process.execPath, [join(ROOT, 'packages/board/src/cli/cortex-bin.ts'), ...args], env)
    // As `cortex serve` leaves a board: its channels are what make it a cortex.
    expect((await cortex(['channels', 'create', 'cortex/scoreboard'])).err).toBe('')
    // The lines name a task, so there is one before the first of them.
    const made = await cortex(['tasks', 'create', 'work/importer', 'A task to point at.'])
    expect(made.err).toBe('')
    const ids = { task: made.out.trim() }
    const lines = commands(page).flatMap(choices)
    expect(lines.length).toBeGreaterThan(10)
    for (const line of lines) {
      const creates = line.startsWith('id=$(')
      const args = words(fill(creates ? line.slice(5, -1) : line, ids)).slice(1)
      // A wait with nothing to come would run its whole time.
      if (args[0] === 'wait') args.push('--timeout', '1s')
      const run = await cortex(args)
      const fine = run.code === 0 || (args[0] === 'wait' && run.code === 1)
      expect(fine, `${line}\n${run.err}`).toBe(true)
      if (args[0] === 'tasks' && args[1] === 'create') ids.task = run.out.trim()
    }
  }, 600_000)
})
