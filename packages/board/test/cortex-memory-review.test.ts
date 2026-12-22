// What an independent review of the memory found it got wrong, one case each: a secret or a private note
// that left the process, a forgotten session that came back, and a key given to whatever held the port.
// Every "secret" and note is made up and put together here.
import { mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { readSession } from '../src/ingest/session.ts'
import { namesPrivateVault, redact } from '../src/ingest/redact.ts'
import { client } from '../src/memory/client.ts'
import { placeOf } from '../src/memory/place.ts'
import { readState } from '../src/memory/state.ts'
import { readLog } from '../src/memory/turns.ts'
import { tmp, useBoard } from './cli-harness.ts'
import { claudeLog, cortexOn, fakeMemory, jsonl, KEY, type FakeMemory } from './cortex-memory-fake.ts'

useBoard()
vi.setConfig({ testTimeout: 120_000 })

let memory: FakeMemory
beforeAll(async () => {
  memory = await fakeMemory()
})
afterAll(() => memory.close())
beforeEach(() => {
  memory.requests.length = 0
  memory.bank().sessions.clear()
  memory.bank().documents.clear()
  memory.bank().operations.clear()
})

const made = ['Zq7m', 'K4vB9xT2wL8'].join('')

async function write(path: string, content: string) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
}
const logFile = async (records: object[]) => {
  const path = join(await tmp('review-log-'), 'log.jsonl')
  await write(path, jsonl(records))
  return path
}

describe('redaction', () => {
  it.each([
    ['curl -u at the start of a line', `run this:\n-u admin:${made}`],
    ['curl -u in quotes', `curl -u "admin:${made}" https://example.test`],
    ['curl -u glued to its value', `curl -uadmin:${made} https://example.test`],
    ['curl --user=', `curl --user=admin:${made} https://example.test`],
    ['a password for something', `the password for staging is ${made}`],
    ['a name ending in _pass', `db_pass=${made}`],
    ['pass:', `pass: ${made}`],
    ['requirepass', `requirepass ${made}`],
    ['a name on the line after another', `pw: [secret]\nrequirepass ${made}`],
  ])('takes out %s', (_, text) => {
    expect(redact(text).text).not.toContain(made)
  })

  it.each(['date -u +%H:%M:%S', 'git push -u origin main', 'tests pass: 12345678 ok', 'the password for staging is stored in the safe'])('leaves %s', (text) => {
    expect(redact(text).text).toBe(text)
  })
})

describe('the private vault', () => {
  it.each([
    'cat ~/vault/11\\ Health/a.md',
    'obsidian://open?vault=Notes&file=10-19%20Life%2Fa',
    'curl x://y/vault%2F11%20Health%2Fa.md',
    'open x://y?p=%2Fn%2F10-19%20Life%2Fa.md',
  ])('knows %s', (path) => {
    expect(namesPrivateVault(path)).toBe(true)
  })

  const log = claudeLog('private-1')
  const answer = log.agent('PRIVATE-NOTE says so.')
  const cases: [string, object[]][] = [
    ['a cd into the vault, then a path without its name', [log.call('a', 'Bash', { command: 'cd ~/Documents/Vault && cat "11 Health/a.md"' })]],
    ['a search whose path and glob are apart', [log.call('a', 'Grep', { pattern: 'x', path: '/x/Vault', glob: '11 Health/**' })]],
    ['a vault tool with a path inside it', [log.call('a', 'mcp__obsidian__read', { vault: 'Notes', path: '11 Health/a.md' })]],
    ['a relative path in a session at the root of the vault', [{ ...log.call('a', 'Bash', { command: 'cat "11 Health/a.md"' }), cwd: '/x/Documents/Vault' }]],
    ['a sub-agent told to read it', [log.call('a', 'Agent', { prompt: 'Read /x/Vault/11 Health/a.md and summarise it.' })]],
    ['a search above the vault that lists a note', [log.call('a', 'Grep', { pattern: 'x', path: '/x/Documents' }), log.result('a', '/x/Documents/Vault/11 Health/a.md:3: a line')]],
    ['a file the person attached', [{ ...log.josh(''), type: 'attachment', message: undefined, attachment: { type: 'file', filename: '/x/Vault/11 Health/a.md' } }]],
    ['a hook message after the read', [log.call('a', 'Read', { file_path: '/x/Vault/11 Health/a.md' }), log.josh('<task-notification>done</task-notification>')]],
    ['a relayed message that names a note', [log.josh('[T3 Code: not from the user] Read /x/Vault/11 Health/a.md')]],
    ["a compaction's summary that names a note", [log.josh('This session is being continued. It read /x/Vault/11 Health/a.md', { isCompactSummary: true, origin: undefined })]],
    ["a slash command's arguments", [log.josh('<command-name>/note</command-name><command-args>/x/Vault/11 Health/a.md</command-args>', { origin: undefined })]],
  ]

  it.each(cases)('sends nothing the agent says after %s', async (_, records) => {
    const path = await logFile([log.josh('What does it say?'), ...records, answer])
    expect((await readLog(path))!.turns.map((turn) => turn.text).join()).not.toContain('PRIVATE-NOTE')
    expect((await readSession(path))!.closings.map((said) => said.text).join()).not.toContain('PRIVATE-NOTE')
  })

  it('keeps what was said of a file that only speaks of such a path, and the next request', async () => {
    const path = await logFile([
      log.josh('Read the rules.'),
      log.call('a', 'Read', { file_path: '/x/repo/rules.ts' }),
      log.result('a', "const example = 'vault/11 Health/a.md'"),
      log.agent('They are read.'),
      log.josh('Now run the tests.'),
      log.agent('Done.'),
    ])
    expect((await readLog(path))!.turns.map((turn) => turn.text)).toEqual(['Read the rules.', 'Read ok', 'They are read.', 'Now run the tests.', 'Done.'])
  })
})

/** A fake in front of the fake: `before` runs as the first turns of a session arrive. */
async function inFront(behind: FakeMemory, before: () => Promise<void>) {
  let ran = false
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk) => chunks.push(chunk))
    request.on('end', async () => {
      if (!ran && request.method === 'POST' && request.url!.includes('/sessions/')) {
        ran = true
        await before()
      }
      const body = Buffer.concat(chunks)
      const answer = await fetch(`${behind.url}${request.url}`, { method: request.method!, headers: request.headers.authorization ? { authorization: request.headers.authorization } : {}, ...(body.length ? { body } : {}) })
      response.writeHead(answer.status, { 'content-type': 'application/json' })
      response.end(await answer.text())
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => {
      server.closeAllConnections()
      return new Promise<void>((done) => server.close(() => done()))
    },
  }
}

describe('forgetting', () => {
  const place = { url: 'http://127.0.0.1:1', key: '', bank: 'tama-cortex' }

  it("isn't undone by a sync that began before it", async () => {
    const home = await tmp('review-state-')
    const sync = await readState(home, place)
    const forget = await readState(home, place)
    await forget.forget('s-1')
    expect(await sync.forgottenSince('s-1')).toBe(true)
    sync.logs.a = { size: 1, mtime: 1, session: 's-2', dropped: 0 }
    await sync.save()
    expect((await readState(home, place)).isForgotten('s-1')).toBe(true)
  })

  it('holds for the same memory under another address, and ends when the log is named', async () => {
    const cortex = await cortexOn(memory)
    const log = claudeLog('gone-1')
    const path = join(cortex.claude, 'projects', '-tmp-made-up', 'gone.jsonl')
    await write(path, jsonl([log.josh('Forget this.')]))
    await cortex.run(['memory', 'sync', '--all', '--send'])
    await cortex.run(['memory', 'forget', 'gone-1', '--yes'])
    const other = { CORTEX_MEMORY_URL: memory.url.replace('127.0.0.1', 'localhost') }
    const again = await cortex.run(['memory', 'sync', '--all', '--send'], other)
    expect(again.stderr).toBe('')
    expect(memory.bank().sessions.has('gone-1')).toBe(false)
    await cortex.run(['memory', 'sync', path, '--send'])
    await cortex.run(['memory', 'sync', '--all', '--send'])
    expect(memory.bank().sessions.has('gone-1')).toBe(true)
  })

  it('survives a sync.json that was cut off', async () => {
    const cortex = await cortexOn(memory)
    const log = claudeLog('cut-1')
    await write(join(cortex.claude, 'projects', '-tmp-made-up', 'cut.jsonl'), jsonl([log.josh('Forget this.')]))
    await cortex.run(['memory', 'sync', '--all', '--send'])
    await cortex.run(['memory', 'forget', 'cut-1', '--yes'])
    await write(join(cortex.home, '.tama-cortex', 'memory', 'sync.json'), '{"cut off')
    const again = await cortex.run(['memory', 'sync', '--all', '--send'])
    expect(again.stderr).toBe('')
    expect(memory.bank().sessions.has('cut-1')).toBe(false)
  })

  it('takes back what a sync sends of a session forgotten while it was being sent', async () => {
    const cortex = await cortexOn(memory)
    const log = claudeLog('racing-1')
    await write(join(cortex.claude, 'projects', '-tmp-made-up', 'racing.jsonl'), jsonl([log.josh('Forget this mid-send.')]))
    const front = await inFront(memory, async () => {
      const state = await readState(join(cortex.home, '.tama-cortex'), { url: front.url, key: '', bank: 'tama-cortex' })
      await state.forget('racing-1')
    })
    const run = await cortex.run(['memory', 'sync', '--all', '--send'], { CORTEX_MEMORY_URL: front.url })
    await front.close()
    expect(run.stderr).toBe('')
    expect(memory.bank().sessions.has('racing-1')).toBe(false)
  })

  it('takes a private turn back again while the memory was still saving it', async () => {
    const cortex = await cortexOn(memory)
    const log = claudeLog('turned-1')
    const path = join(cortex.home, 'turned.jsonl')
    const before = [log.josh('Open the notes.'), log.agent('Opening.')]
    await write(path, jsonl(before))
    await cortex.run(['memory', 'sync', path, '--send'])
    memory.bank().operations.set('op-1', { id: 'op-1', status: 'processing', document_id: 'session:turned-1', payload: '' })
    await write(path, jsonl([...before, log.call('a', 'Read', { file_path: '/x/Vault/11 Health/a.md' })]))
    const taken = await cortex.run(['memory', 'sync', path, '--send'])
    expect(taken.stdout).toContain('still saving it')
    // The save finishes and writes the document after all.
    memory.bank().documents.set('session:turned-1', 'Opening.')
    await cortex.run(['memory', 'sync', path, '--send'])
    expect(memory.bank().documents.has('session:turned-1')).toBe(false)
  })

  it('takes back a turn that turned private when there is no record of sending it', async () => {
    const cortex = await cortexOn(memory)
    const log = claudeLog('unrecorded-1')
    const path = join(cortex.home, 'unrecorded.jsonl')
    const before = [log.josh('Open the notes.'), log.agent('Opening.')]
    await write(path, jsonl(before))
    await cortex.run(['memory', 'sync', path, '--send'])
    // As after a run that was cut short before it wrote down what it sent.
    await rm(join(cortex.home, '.tama-cortex', 'memory', 'sync.json'))
    await write(path, jsonl([...before, log.call('a', 'Read', { file_path: '/x/Vault/11 Health/a.md' })]))
    await cortex.run(['memory', 'sync', path, '--send'])
    expect(memory.bank().sessions.has('unrecorded-1')).toBe(false)
  })

  it('takes back a turn that turned private however its log was named the first time', async () => {
    const cortex = await cortexOn(memory)
    const log = claudeLog('named-1')
    const path = join(cortex.claude, 'projects', '-tmp-made-up', 'named.jsonl')
    const before = [log.josh('Open the notes.'), log.agent('Opening.')]
    await write(path, jsonl(before))
    const link = join(cortex.home, 'link')
    await symlink(dirname(path), link)
    await cortex.run(['memory', 'sync', join(link, 'named.jsonl'), '--send'])
    expect(memory.bank().sessions.get('named-1')!.turns).toHaveLength(2)
    await write(path, jsonl([...before, log.call('a', 'Read', { file_path: '/x/Vault/11 Health/a.md' })]))
    await cortex.run(['memory', 'sync', '--all', '--send'])
    expect(memory.bank().sessions.has('named-1')).toBe(false)
  })
})

describe('a memory that lost what it was sent', () => {
  it('is sent it again, though the log has not changed', async () => {
    const cortex = await cortexOn(memory)
    const log = claudeLog('lost-1')
    await write(join(cortex.claude, 'projects', '-tmp-made-up', 'lost.jsonl'), jsonl([log.josh('First.'), log.agent('Second.')]))
    await cortex.run(['memory', 'sync', '--all', '--send'])
    // As after restoring a backup taken before the second turn.
    memory.bank().sessions.get('lost-1')!.turns.pop()
    await cortex.run(['memory', 'sync', '--all', '--send'])
    expect(memory.bank().sessions.get('lost-1')!.turns.map((turn) => turn.content)).toEqual(['First.', 'Second.'])
  })
})

describe('the key', () => {
  it('is not sent through a proxy that the node flag turns on', async () => {
    const home = await tmp('review-proxy-')
    const env = { CORTEX_MEMORY_URL: 'http://127.0.0.1:8888', HTTP_PROXY: 'http://203.0.113.9:3128', NODE_OPTIONS: '--use-env-proxy' }
    await expect(placeOf(home, env)).rejects.toThrow('Nothing was sent')
  })

  it('is not given to whatever else holds the port', async () => {
    const seen: (string | undefined)[] = []
    const stranger = createServer((request, response) => {
      seen.push(request.headers.authorization)
      response.writeHead(404, { 'content-type': 'application/json' })
      response.end('{"message":"Not Found"}')
    })
    await new Promise<void>((done) => stranger.listen(0, '127.0.0.1', done))
    const url = `http://127.0.0.1:${(stranger.address() as AddressInfo).port}`
    const asked = client({ url, key: KEY, bank: 'tama-cortex' })
    await expect(asked.recall('a question')).rejects.toThrow("isn't a Hindsight memory")
    stranger.close()
    stranger.closeAllConnections()
    expect(seen).toEqual([undefined])
  })
})
