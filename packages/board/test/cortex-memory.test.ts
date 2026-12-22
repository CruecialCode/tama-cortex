// `cortex memory sync` end to end, against a fake Hindsight: no secret and nothing private reaches a
// request, who wrote a turn is who the log shows, and sending again adds nothing. Every "secret" is
// made up and put together here, so no scanner takes this file for a leak.
import { createHash } from 'node:crypto'
import { appendFile, mkdir, readFile, symlink, utimes, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { readSession } from '../src/ingest/session.ts'
import { readLog } from '../src/memory/turns.ts'
import { useBoard } from './cli-harness.ts'
import { claudeLog, cortexOn, fakeMemory, jsonl, type FakeMemory } from './cortex-memory-fake.ts'

useBoard()
// Each of these runs the CLI several times over.
vi.setConfig({ testTimeout: 120_000 })

let memory: FakeMemory
beforeAll(async () => {
  memory = await fakeMemory()
})
afterAll(() => memory.close())
beforeEach(() => {
  memory.requests.length = 0
  memory.bank().sessions.clear()
  memory.state.refuses = ''
})

/** Letters and digits that read as random, the same every run. */
const random = (seed: string, length: number) =>
  createHash('sha512').update(seed).digest('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, length)

/** A secret for each place a log can carry one: a shape the gate knows, and the part never to be seen again. */
function secrets() {
  const planted: string[] = []
  const secret = (seed: string) => {
    const body = `Q7${random(seed, 34)}`
    planted.push(body)
    return ['sk', 'proj', body].join('-')
  }
  return { secret, planted }
}

const sent = () => memory.requests.map((request) => `${request.path}\n${request.body}`).join('\n')
const appended = () => memory.requests.filter((request) => request.method === 'POST' && request.path.includes('/sessions/')).flatMap((request) => (JSON.parse(request.body) as { messages: { id: string; role: string; content: string }[] }).messages)

async function write(path: string, content: string) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
}

describe('cortex memory sync', () => {
  it('lets no secret out of any field a log can carry', async () => {
    const cortex = await cortexOn(memory)
    const { secret, planted } = secrets()
    const log = claudeLog(secret('session id'))
    const claude = join(cortex.claude, 'projects', '-tmp-made-up', 'secrets.jsonl')
    await write(
      claude,
      jsonl([
        log.josh(`Deploy with ${secret('josh')} today.`, { uuid: secret('uuid'), cwd: `/tmp/${secret('cwd')}`, gitBranch: secret('branch') }),
        log.agent(`It is ${secret('agent')}.`, { requestId: secret('request') }),
        { ...log.agent('Which model?'), message: { role: 'assistant', model: secret('model'), id: secret('message id'), content: [{ type: 'thinking', thinking: secret('thinking') }, { type: 'text', text: 'This one.' }] } },
        log.call(secret('call id'), 'Bash', { command: `curl -H ${secret('input')}` }),
        log.result(secret('call id 2'), secret('orphan output')),
        log.call('t2', secret('tool name'), { [secret('input key')]: 1 }),
        log.result('t2', `failed: ${secret('output')}`, true),
        { ...log.josh(''), type: 'attachment', message: undefined, attachment: { type: 'queued_command', commandMode: 'prompt', origin: { kind: 'human' }, prompt: `Also ${secret('queued')}` } },
        { type: 'summary', summary: secret('summary') },
        log.agent('Done.', { timestamp: secret('timestamp') }),
      ]),
    )
    const codex = join(cortex.home, '.codex', 'sessions', 'rollout.jsonl')
    await write(
      codex,
      jsonl([
        { type: 'session_meta', payload: { id: secret('codex id'), originator: secret('originator'), source: 'cli', cwd: `/tmp/${secret('codex cwd')}`, instructions: secret('instructions') } },
        { type: 'turn_context', payload: { model: secret('codex model') } },
        { type: 'event_msg', payload: { type: 'user_message', message: `Use ${secret('codex josh')}` } },
        { type: 'event_msg', payload: { type: 'item_completed', item: { type: 'McpToolCall', server: secret('server'), tool: secret('tool'), arguments: { key: secret('arguments') }, result: secret('result'), status: 'failed' } } },
        { type: 'event_msg', payload: { type: 'agent_message', message: `Used ${secret('codex agent')}` } },
      ]),
    )
    const preview = await cortex.run(['memory', 'sync', '--all', '--json'])
    expect(preview.stderr).toBe('')
    expect(appended()).toEqual([])
    const run = await cortex.run(['memory', 'sync', '--all', '--send'])
    expect(run.stderr).toBe('')
    await cortex.run(['memory', 'search', secret('search')])
    await cortex.run(['memory', 'recall', `what is ${secret('recall')}`])
    await cortex.run(['memory', 'reflect', `why ${secret('reflect')}`])

    // Something was sent: both sessions, their words and their tools.
    expect(memory.bank().sessions.size).toBe(2)
    expect(appended().filter((message) => message.role === 'user')).toHaveLength(3)
    expect(appended().filter((message) => message.role === 'tool')).toHaveLength(2)
    const everything = [sent(), preview.stdout, run.stdout, await readFile(join(cortex.home, '.tama-cortex', 'memory', 'sync.json'), 'utf8')].join('\n')
    expect(planted.filter((body) => everything.includes(body))).toEqual([])
    // Nor where the logs are, which can say as much as what is in them.
    expect(everything).not.toContain('secrets.jsonl')
  })

  it("sends a tool's name and whether it failed, never what it was given or gave back", async () => {
    const cortex = await cortexOn(memory)
    const log = claudeLog('tools-1')
    const path = join(cortex.home, 'tools.jsonl')
    await write(path, jsonl([log.josh('Run the tests.'), log.call('a', 'Bash', { command: 'INPUT-marker' }), log.result('a', 'OUTPUT-marker', true), log.call('b', 'Read', { file_path: '/tmp/x' }), log.result('b', 'OUTPUT-marker')]))
    await cortex.run(['memory', 'sync', path, '--send'])
    expect(appended().filter((message) => message.role === 'tool').map((message) => message.content)).toEqual(['Bash failed', 'Read ok'])
    expect(sent()).not.toContain('marker')
  })

  it('drops a private session whole, and every part of a turn that named or read the vault', async () => {
    const cortex = await cortexOn(memory)
    const log = claudeLog('vault-1')
    const path = join(cortex.home, 'vault.jsonl')
    await write(
      path,
      jsonl([
        log.josh('Open the first importer file.'),
        log.agent('It is open.'),
        log.josh('PRIVATE-ask: how did the week go?'),
        log.call('a', 'Read', { file_path: '/tmp/vault/11 Health/week.md' }),
        log.result('a', 'x'),
        log.agent('PRIVATE-answer about it.'),
        log.josh('Now read PRIVATE-named vault/12 Money/x.md'),
        log.agent('PRIVATE-reply.'),
        log.josh('Back to the importer.'),
        log.agent('Back.'),
      ]),
    )
    const elsewhere = join(cortex.home, 'inside.jsonl')
    await write(elsewhere, jsonl([claudeLog('vault-2').josh('PRIVATE-inside', { cwd: '/tmp/vault/10-19 Life' })]))
    const run = await cortex.run(['memory', 'sync', path, elsewhere, '--send'])
    expect(run.stderr).toBe('')
    expect(appended().map((message) => message.content)).toEqual(['Open the first importer file.', 'It is open.', 'Back to the importer.', 'Back.'])
    expect(sent()).not.toContain('PRIVATE')
    expect(run.stdout).toContain('1 session that ran in the private vault')
  })

  it("sends as Josh's only what the log shows a person wrote", async () => {
    const cortex = await cortexOn(memory)
    const log = claudeLog('who-1')
    const path = join(cortex.home, 'who.jsonl')
    await write(
      path,
      jsonl([
        log.josh('I wrote this.'),
        log.josh('[T3 Code: sent by another thread, not from the user.]\nAn agent wrote this.'),
        log.josh('A script wrote this.', { entrypoint: 'sdk-cli', origin: undefined }),
        log.josh('A sub-agent was told this.', { isSidechain: true }),
        log.agent('The agent says this.'),
      ]),
    )
    await cortex.run(['memory', 'sync', path, '--send'])
    expect(appended().map((message) => [message.role, message.content])).toEqual([
      ['user', 'I wrote this.'],
      ['assistant', 'The agent says this.'],
    ])
  })

  it('adds nothing when sent again, and only what is new when a log grew', async () => {
    const cortex = await cortexOn(memory)
    const log = claudeLog('again-1')
    const path = join(cortex.claude, 'projects', '-tmp-made-up', 'again.jsonl')
    await write(path, jsonl([log.josh('One.'), log.agent('Two.')]))
    const first = await cortex.run(['memory', 'sync', '--all', '--send'])
    expect(first.stdout).toContain('1 session, 2 turns, 2 new')

    memory.requests.length = 0
    const second = await cortex.run(['memory', 'sync', '--all', '--send'])
    expect(second.stdout).toContain('unchanged  1 log since last sent')
    expect(memory.requests.filter((request) => request.method !== 'GET')).toEqual([])

    // A log named by hand is read again, and the memory skips what it has.
    const named = await cortex.run(['memory', 'sync', path, '--send'])
    expect(named.stdout).toContain('1 session, 2 turns, 0 new')

    await appendFile(path, jsonl([log.josh('Three.')]))
    const grown = await cortex.run(['memory', 'sync', '--all', '--send'])
    expect(grown.stdout).toContain('1 session, 3 turns, 1 new')

    // A memory that lost the session is sent it again, whatever was remembered.
    memory.bank().sessions.clear()
    const lost = await cortex.run(['memory', 'sync', '--all', '--send'])
    expect(lost.stdout).toContain('1 session, 3 turns, 3 new')
  })

  it('takes back out what was sent of a turn that then turned private', async () => {
    const cortex = await cortexOn(memory)
    const log = claudeLog('live-1')
    const path = join(cortex.claude, 'projects', '-tmp-made-up', 'live.jsonl')
    const start = [log.josh('Fine.'), log.agent('Fine indeed.'), log.josh('PRIVATE-ask about the week.')]
    await write(path, jsonl(start))
    await cortex.run(['memory', 'sync', '--all', '--send'])
    expect(memory.bank().sessions.get('live-1')!.turns).toHaveLength(3)

    // The log was still being written: the same turn now reads the vault.
    await appendFile(path, jsonl([log.call('a', 'Read', { file_path: '/tmp/vault/11 Health/week.md' })]))
    await cortex.run(['memory', 'sync', '--all', '--send'])
    expect(memory.bank().sessions.get('live-1')!.turns.map((turn) => turn.content)).toEqual(['Fine.', 'Fine indeed.'])

    // And one whose every part is private is taken back whole.
    await appendFile(path, jsonl([{ ...log.josh('x'), cwd: '/tmp/vault/10-19 Life' }]))
    await cortex.run(['memory', 'sync', '--all', '--send'])
    expect(memory.bank().sessions.has('live-1')).toBe(false)
  })

  it('takes it back when nothing of the log may be sent any more', async () => {
    const cortex = await cortexOn(memory)
    const log = claudeLog('live-2')
    const path = join(cortex.claude, 'projects', '-tmp-made-up', 'live.jsonl')
    await write(path, jsonl([log.josh('PRIVATE-only ask.')]))
    await cortex.run(['memory', 'sync', '--all', '--send'])
    expect(memory.bank().sessions.has('live-2')).toBe(true)
    await appendFile(path, jsonl([log.call('a', 'Read', { file_path: '/tmp/vault/11 Health/week.md' })]))
    await cortex.run(['memory', 'sync', '--all', '--send'])
    expect(memory.bank().sessions.has('live-2')).toBe(false)
  })

  it('sends the rest when the server refuses one session or the posts, and says so', async () => {
    const cortex = await cortexOn(memory)
    const folder = join(cortex.claude, 'projects', '-tmp-made-up')
    await write(join(folder, 'a.jsonl'), jsonl([claudeLog('refused-1').josh('One.')]))
    await write(join(folder, 'b.jsonl'), jsonl([claudeLog('taken-1').josh('Two.')]))
    memory.state.refuses = 'refused-1'
    const run = await cortex.run(['memory', 'sync', '--all', '--send'])
    expect(run.code).toBe(1)
    expect(run.stdout).toContain('taken-1')
    expect(run.stdout).toContain('not sent   1 session the memory refused')
    expect(run.stderr).toContain('foreign key')
    expect([...memory.bank().sessions.keys()]).toEqual(['taken-1'])

    // What was refused is tried again.
    memory.state.refuses = ''
    await cortex.run(['memory', 'sync', '--all', '--send'])
    expect(memory.bank().sessions.has('refused-1')).toBe(true)

    await cortex.run(['log', 'A fact the posts carry.', '--kind', 'learning'])
    memory.state.refuses = '/memories'
    await write(join(folder, 'c.jsonl'), jsonl([claudeLog('taken-2').josh('Three.')]))
    const posts = await cortex.run(['memory', 'sync', '--all', '--send'])
    expect(posts.code).toBe(1)
    expect(posts.stdout).toContain('taken-2')
    expect(posts.stdout).toContain('posts      not synced')
  })

  it('says how to name a log only to someone who named none', async () => {
    const cortex = await cortexOn(memory)
    expect((await cortex.run(['memory', 'sync'])).stdout).toContain('--all')
    const none = (await cortex.run(['memory', 'sync', '--all'])).stdout
    expect(none).toContain('no logs')
    expect(none).not.toContain('--all')
  })

  it("--all takes every home's logs, whichever one it was run with, and each log once", async () => {
    const cortex = await cortexOn(memory)
    const claude = (session: string) => jsonl([claudeLog(session).josh('Hello.')])
    const codex = (session: string) => jsonl([{ type: 'session_meta', payload: { id: session, originator: 'codex_cli_rs', source: 'cli' } }, { type: 'event_msg', payload: { type: 'user_message', message: 'Hello.' } }])
    const elsewhere = join(cortex.home, 'elsewhere')
    for (const [path, text] of [
      ['.claude/projects/-made-up/a.jsonl', claude('claude-first')],
      ['.claude-work/projects/-made-up/b.jsonl', claude('claude-work')],
      ['.claude-work/projects/-made-up/b/subagents/c.jsonl', claude('claude-sub-agent')],
      ['elsewhere/projects/-made-up/d.jsonl', claude('claude-elsewhere')],
      ['.codex/sessions/2026/12/21/e.jsonl', codex('codex-first')],
      ['.codex-work/sessions/2026/12/21/f.jsonl', codex('codex-work')],
    ] as const)
      await write(join(cortex.home, path), text)
    await symlink(join(cortex.home, '.claude-work'), join(cortex.home, '.claude-linked'))
    const run = await cortex.run(['memory', 'sync', '--all', '--json'], { CLAUDE_CONFIG_DIR: elsewhere })
    const { sessions } = JSON.parse(run.stdout) as { sessions: { session: string }[] }
    expect(sessions.map((one) => one.session).sort()).toEqual(['claude-elsewhere', 'claude-first', 'claude-work', 'codex-first', 'codex-work'])
  })

  it('takes only the logs written to since --since', async () => {
    const cortex = await cortexOn(memory)
    const folder = join(cortex.claude, 'projects', '-tmp-made-up')
    await write(join(folder, 'old.jsonl'), jsonl([claudeLog('since-old').josh('Old.')]))
    await write(join(folder, 'new.jsonl'), jsonl([claudeLog('since-new').josh('New.')]))
    await utimes(join(folder, 'old.jsonl'), new Date('2026-01-01'), new Date('2026-01-01'))
    await cortex.run(['memory', 'sync', '--since', '7d', '--send'])
    expect([...memory.bank().sessions.keys()]).toEqual(['since-new'])
  })

  it('appends at most 500 messages at a time, and all of them', async () => {
    const cortex = await cortexOn(memory)
    const log = claudeLog('long-1')
    const path = join(cortex.home, 'long.jsonl')
    await write(path, jsonl(Array.from({ length: 1201 }, (_, at) => log.agent(`Line ${at}.`))))
    const run = await cortex.run(['memory', 'sync', path, '--send'])
    expect(run.stderr).toBe('')
    expect(memory.bank().sessions.get('long-1')!.turns).toHaveLength(1201)
  })

  it('gives a session the ID ingest cites it by, and each turn the same ID every read', async () => {
    const fixtures = ['claude', 'codex', 'plain'].map((name) => join(import.meta.dirname, 'ingest', `${name}.jsonl`))
    for (const path of fixtures) {
      const [first, second] = [await readLog(path), await readLog(path)]
      expect(first!.id).toBe((await readSession(path))!.id)
      expect(second!.turns.map((turn) => turn.id)).toEqual(first!.turns.map((turn) => turn.id))
      expect(new Set(first!.turns.map((turn) => turn.id)).size).toBe(first!.turns.length)
    }
  })
})
