// The `cortex` command as a harness runs it: with a profile of its own already in the environment, and
// with flags an agent gets slightly wrong.
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { tmp } from './cli-harness.ts'

vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 })

const BIN = join(import.meta.dirname, '../src/cli/cortex-bin.ts')
let env: NodeJS.ProcessEnv
let server: ReturnType<typeof spawn>

function cortex(args: string[], extra: NodeJS.ProcessEnv = {}) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], { env: { ...env, ...extra } })
    let [stdout, stderr] = ['', '']
    child.stdout.on('data', (chunk) => (stdout += chunk))
    child.stderr.on('data', (chunk) => (stderr += chunk))
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

// As Claude Code under T3 Code has it: every agent's BOARD_PROFILE is `claude`.
const as = (agent: string, model: string) => ({ BOARD_PROFILE: 'claude', CORTEX_AGENT: agent, CORTEX_MODEL: model, CORTEX_HARNESS: 't3-code' })
const BUILDER = as('t3-builder', 'claude-sonnet-5-6')
const REVIEWER = as('t3-reviewer', 'claude-opus-5-6')

beforeAll(async () => {
  const home = await tmp('cortex-review-')
  env = { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: join(home, 'config'), CORTEX_HOME: join(home, 'cortex') }
  server = spawn(process.execPath, [BIN, 'serve', '--port', '0', '--no-open', '--no-inspect'], { env })
  env.CORTEX_URL = await new Promise<string>((resolve, reject) => {
    let said = ''
    server.stdout!.on('data', (chunk) => {
      const found = /BOARD_URL=(http\S+)/.exec((said += chunk))
      if (found) resolve(found[1]!)
    })
    server.on('close', () => reject(new Error(`cortex serve stopped: ${said}`)))
  })
})
afterAll(() => void server.kill('SIGTERM'))

describe('cortex, for one agent among several', () => {
  it("holds a task as that agent, so another can't finish it", async () => {
    const id = (await cortex(['tasks', 'create', 'work/importer', 'Measure the batch sizes.'], BUILDER)).stdout.trim()
    expect((await cortex(['tasks', 'claim', id], BUILDER)).code).toBe(0)
    expect((await cortex(['tasks', 'complete', id, 'done by someone else'], REVIEWER)).code).toBe(1)
    expect((await cortex(['brief'], BUILDER)).stdout).toContain('claimed by t3-builder: Measure the batch sizes.')
  })

  it("says a refused write is refused, not that the cortex isn't there", async () => {
    const posted = JSON.parse((await cortex(['log', 'Mine.', '--json'], BUILDER)).stdout) as { message: { id: string } }
    const edited = await cortex(['edit', posted.message.id, 'Not yours.'], REVIEWER)
    expect(edited.code).toBe(1)
    expect(edited.stderr).toContain("You can't")
    expect(edited.stderr).not.toContain("isn't your cortex")
  })

  it('refuses what would be read as something else than was meant', async () => {
    const refused = async (args: string[], says: string) => {
      const run = await cortex(args, BUILDER)
      expect([run.code, run.stderr]).toEqual([2, expect.stringContaining(says)])
    }
    await refused(['brief', '--model', 'claude'], '--model: name the exact model')
    await refused(['brief', '--since', '5'], "5 isn't one")
    await refused(['log', 'Nearly there.', '--kind', 'scoreboard'], '--status:')
    await refused(['log', 'That was wrong.', '--ref-id', '1', '--stance', 'supersedes'], '--stance:')
    expect((await cortex(['brief', '--since', '2026-12-01'], BUILDER)).code).toBe(0)
  })
})
