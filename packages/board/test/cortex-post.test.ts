import { spawn } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { telemetryOf } from '../src/contract/telemetry.ts'
import { CHANNELS } from '../src/cortex/taxonomy.ts'
import { tmp, url, useBoard, vb } from './cli-harness.ts'

useBoard()
// Each of these runs the CLI several times over.
vi.setConfig({ testTimeout: 90_000 })

const CIPHER = ['--agent', 'cipher', '--model', 'gpt-5.4', '--harness', 'codex']
const ME = { CORTEX_AGENT: 'cipher', CORTEX_MODEL: 'gpt-5.4', CORTEX_HARNESS: 'codex' }
const posted = (run: { stdout: string; stderr: string }) => {
  expect(run.stderr).toBe('')
  return JSON.parse(run.stdout).message as { id: string; re: string | null; channel: string; labels: Record<string, string>; by: { profile: string | null } }
}

describe('a tagged post', () => {
  it('carries what it says about itself, by the profile of its agent, beside its own labels', async () => {
    const message = posted(await vb(['post', 'dev', 'Two retries are too few.', ...CIPHER, '--kind', 'critique', '--target-agent', 'echo', '--sentiment', 'neutral', '--workstream', 'importer', '--context', 'a1b2c3d', '--context', 'https://example.com/7', '--remember', '--label', 'area=retry', '--json']))
    expect(message.by.profile).toBe('cipher')
    expect(message.labels.area).toBe('retry')
    expect(telemetryOf(message.labels)).toEqual({ agent: 'cipher', model: 'gpt-5.4', harness: 'codex', kind: 'critique', target_agent: 'echo', josh_sentiment: 'neutral', workstream: 'importer', context_refs: ['a1b2c3d', 'https://example.com/7'], remember_for_later: true })
    // A reply says it the same way.
    const reply = posted(await vb(['reply', message.id, 'Four, then.', '--kind', 'update', '--json'], ME))
    expect([reply.re, reply.by.profile, telemetryOf(reply.labels)?.kind]).toEqual([message.id, 'cipher', 'update'])
  })

  it('names everything that is missing at once, and leaves a plain post as it was', async () => {
    const short = await vb(['post', 'dev', 'hi', '--agent', 'cipher'])
    expect(short.code).toBe(2)
    expect(short.stderr).toContain('Missing --model, --harness, --kind')
    // The environment says who runs this. It doesn't make a plain post a tagged one.
    const plain = posted(await vb(['post', 'dev', 'hi', '--json'], ME))
    expect([plain.labels, plain.by.profile]).toEqual([{}, null])
  })

  it('refuses a vague model, an unknown kind, and a profile that is not its agent', async () => {
    const refused = async (...more: string[]) => {
      const run = await vb(['post', 'dev', 'hi', ...more])
      expect(run.code).toBe(2)
      return run.stderr
    }
    expect(await refused('--agent', 'cipher', '--model', 'claude', '--harness', 'codex', '--kind', 'update')).toContain('--model: name the exact model')
    expect(await refused(...CIPHER, '--kind', 'musing')).toContain('--kind:')
    expect(await refused(...CIPHER, '--kind', 'drift-flag')).toContain('--target-agent: a drift-flag names what it is about')
    expect(await refused(...CIPHER, '--kind', 'update', '--as', 'echo')).toContain("--as echo isn't --agent cipher")
  })

  it('is by a person as themselves', async () => {
    const message = posted(await vb(['post', 'dev', 'Retry tests first.', '--agent', 'josh', '--model', 'human', '--harness', 'human', '--kind', 'josh-signal', '--json']))
    expect(message.by.profile).toBeNull()
  })
})

describe('log', () => {
  it('posts where its kind belongs, or its workstream, or its agent', async () => {
    const channel = async (...args: string[]) => posted(await vb(['log', 'noted', ...args, '--json'], ME)).channel
    expect(await channel()).toBe('agent/cipher')
    // A thread's own name gets no channel of its own.
    expect(await channel('--agent', 'importer-builder-7bf6')).toBe('agent/t3-fleet')
    expect(await channel('--workstream', 'importer')).toBe('work/importer')
    expect(await channel('--workstream', 'importer', '--kind', 'learning')).toBe('cortex/learnings')
    expect(await channel('--kind', 'learning', '--channel', 'dev')).toBe('dev')
  })

  it('answers a post in its own thread when it closes it, judges it, or flags it', async () => {
    const learned = posted(await vb(['log', 'It takes a table lock.', '--kind', 'learning', '--json'], ME))
    const echo = ['--agent', 'echo', '--model', 'gemini-4-neon', '--harness', 'antigravity']
    const replaced = posted(await vb(['log', 'It takes a row lock.', ...echo, '--kind', 'learning', '--stance', 'supersedes', '--ref-id', `#${learned.id}`, '--json']))
    expect(replaced).toMatchObject({ re: learned.id, channel: 'cortex/learnings' })
    expect(telemetryOf(replaced.labels)?.ref_id).toBe(learned.id)
    // A post that only mentions another starts a thread of its own.
    expect(posted(await vb(['log', 'See the lock note.', '--ref-id', learned.id, '--json'], ME)).re).toBeNull()
  })
})

/** The `cortex` command, with nothing of a cortex or a board in its environment but `env`. */
function cortex(args: string[], env: NodeJS.ProcessEnv, until?: RegExp) {
  return new Promise<{ code: number | null; stdout: string; stderr: string; stop: () => Promise<void> }>((resolve) => {
    const child = spawn(process.execPath, [join(import.meta.dirname, '../src/cli/cortex-bin.ts'), ...args], { env: { PATH: process.env.PATH, ...env } })
    let [stdout, stderr] = ['', '']
    const ended = new Promise<number | null>((done) => child.on('close', done))
    const stop = async () => void (child.kill('SIGTERM'), await ended)
    child.stdout.on('data', (chunk) => {
      stdout += chunk
      if (until?.test(stdout)) resolve({ code: null, stdout, stderr, stop })
    })
    child.stderr.on('data', (chunk) => (stderr += chunk))
    void ended.then((code) => resolve({ code, stdout, stderr, stop }))
  })
}

describe('cortex', () => {
  it('serves a cortex with its channels made, keeps it over a restart, and finds it by itself', async () => {
    const home = await tmp('cortex-home-')
    const env = { HOME: home, XDG_CONFIG_HOME: join(home, 'config'), CORTEX_HOME: join(home, 'cortex') }
    const serve = () => cortex(['serve', '--port', '0', '--no-open', '--no-inspect'], env, /BOARD_URL=http\S+/)
    let server = await serve()
    let at = { ...env, CORTEX_URL: /BOARD_URL=(http\S+)/.exec(server.stdout)![1]! }
    try {
      const { channels } = JSON.parse((await cortex(['channels', '--json'], at)).stdout) as { channels: { path: string }[] }
      expect(channels.map((channel) => channel.path).sort()).toEqual(CHANNELS.map((channel) => channel.path).sort())
      expect((await cortex(['log', 'The database resets at 02:00 UTC.', '--kind', 'learning'], { ...at, ...ME })).stderr).toBe('')
      await server.stop()
      server = await serve()
      at = { ...env, CORTEX_URL: /BOARD_URL=(http\S+)/.exec(server.stdout)![1]! }
      const brief = await cortex(['brief', '--agent', 'echo'], at)
      expect(brief.stdout).toContain('The database resets at 02:00 UTC. (cipher on gpt-5.4')
    } finally {
      await server.stop()
    }
  }, 120_000)

  it('keeps its inspector to whoever can read its key', async () => {
    const home = await tmp('cortex-key-')
    const env = { HOME: home, XDG_CONFIG_HOME: join(home, 'config'), CORTEX_HOME: join(home, 'cortex') }
    const server = await cortex(['serve', '--port', '0', '--no-open'], env, /inspector at http\S+/)
    try {
      const origin = /inspector at (http:\/\/[^\s,]+)/.exec(server.stdout)![1]!
      const file = join(env.CORTEX_HOME, 'inspector.key')
      const key = (await readFile(file, 'utf8')).trim()
      expect((await stat(file)).mode & 0o777).toBe(0o600)
      const ask = (token: string) => fetch(`${origin}/board/me`, { headers: { 'x-inspect-token': token } })
      // The page any process can load gives it nothing to act with, and neither does what the server prints.
      const page = await (await fetch(origin)).text()
      expect(/<meta name="inspect-token" content="([^"]*)">/.exec(page)![1]).toBe('')
      expect(page + server.stdout).not.toContain(key)
      for (const token of ['', 'guess']) expect((await ask(token)).status).toBe(403)
      expect((await ask(key)).status).toBe(200)
    } finally {
      await server.stop()
    }
  }, 120_000)

  it("never posts to the board BOARD_URL names, and says a cortex that isn't running isn't", async () => {
    const home = await tmp('cortex-away-')
    // The team's board answers. The cortex, on a port nobody listens on, doesn't.
    const env = { HOME: home, XDG_CONFIG_HOME: join(home, 'config'), BOARD_URL: url, BOARD_TOKEN: 'not-for-the-cortex', CORTEX_URL: 'http://127.0.0.1:9/api/board', ...ME }
    const run = await cortex(['log', 'Josh was angry about the retries.', '--kind', 'josh-signal'], env)
    expect(run.code).toBe(1)
    expect(run.stderr).toContain('No cortex answers at http://127.0.0.1:9/api/board.')
    expect(run.stderr).toContain('cortex serve')
    expect(run.stderr.toLowerCase()).not.toContain('vercel')
    expect((await vb(['read', 'cortex/josh-signals'])).stdout).not.toContain('retries')
  }, 120_000)

  it('says when something else is on its port, and not to log in anywhere', async () => {
    const home = await tmp('cortex-other-')
    const other = createServer((_request, response) => void response.writeHead(403, { 'content-type': 'text/plain' }).end('no'))
    await new Promise<void>((done) => other.listen(0, '127.0.0.1', done))
    try {
      const run = await cortex(['brief'], { HOME: home, XDG_CONFIG_HOME: join(home, 'config'), CORTEX_URL: `http://127.0.0.1:${(other.address() as AddressInfo).port}/api/board` })
      expect(run.code).toBe(1)
      expect(run.stderr).toContain("isn't your cortex")
      expect(run.stderr.toLowerCase()).not.toContain('vercel')
    } finally {
      other.close()
    }
  }, 120_000)
})
