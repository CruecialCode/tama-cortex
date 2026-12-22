// `cortex ingest` end to end, on a board of its own: nothing secret reaches a post, a preview, or an
// error, and a second run adds nothing. Every "secret" is made up, and built here from parts, so no
// scanner takes this file for a leak.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, utimes, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { telemetryOf } from '../src/contract/telemetry.ts'
import { env, tmp, url, useBoard } from './cli-harness.ts'

useBoard()
// Each of these runs the CLI several times over.
vi.setConfig({ testTimeout: 180_000 })

/** `length` characters that read as random, the same every run. */
function random(seed: string, length: number, alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789') {
  let bytes = Buffer.alloc(0)
  for (let at = 0; bytes.length < length; at++) bytes = Buffer.concat([bytes, createHash('sha256').update(`${seed}-${at}`).digest()])
  return [...bytes.subarray(0, length)].map((byte) => alphabet[byte % alphabet.length]).join('')
}
const HEX = '0123456789abcdef'
const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')

/** Each secret, as a message would hold it, and the part of it that must never be seen again. */
function secrets(): { type: string; written: string; needle: string }[] {
  const one = (type: string, prefix: string, body: string, written = `${prefix}${body}`) => ({ type, written, needle: body })
  const jwt = [b64({ alg: 'HS256' }), b64({ sub: random('sub', 12) }), random('sig', 43)]
  return [
    one('openai key', 'sk-' + 'proj-', random('openai', 40)),
    one('anthropic key', 'sk-' + 'ant-api03-', random('anthropic', 40)),
    one('xai key', 'xai' + '-', random('xai', 40)),
    one('google key', 'AI' + 'za', random('google', 35)),
    one('google key', 'ya29' + '.', random('oauth', 32)),
    one('aws key', 'AK' + 'IA', random('aws', 16, 'ABCDEFGHIJKLMNOP234567')),
    one('high-entropy string', '', `${random('a', 13)}/${random('b', 7)}/${random('c', 18)}`),
    one('github token', 'gh' + 'p_', random('github', 36)),
    one('github token', 'github_' + 'pat_', `${random('pat', 22)}_${random('pat2', 30)}`),
    one('slack token', 'xox' + 'b-', `123456789012-${random('slack', 24)}`),
    one('webhook url', 'https://hooks.' + 'slack.com/services/', `T000/B000/${random('hook', 24)}`),
    one('stripe key', 'sk_' + 'live_', random('stripe', 24)),
    one('stripe key', 'wh' + 'sec_', random('whsec', 32)),
    one('vercel token', 'vc' + 'p_', `1${random('vercel', 24)}`),
    one('npm token', 'np' + 'm_', random('npm', 36)),
    { type: 'jwt', written: jwt.join('.'), needle: jwt[2]! },
    one('private key', '', random('pem', 64), `-----BEGIN ${'RSA PRIVATE'} KEY-----\n${random('pem', 64)}\n-----END ${'RSA PRIVATE'} KEY-----`),
    one('bearer token', 'Bear' + 'er ', `${random('bearer', 20)}42`),
    { type: 'op reference', written: ['op:', '', 'Fixtures', 'Made Up Item', 'credential'].join('/'), needle: 'Made Up Item' },
    one('url with credentials', '', 'hunter2' + 'swordfish', `postgres://admin:${'hunter2' + 'swordfish'}@db.example.com/app`),
    one('env value', 'DEPLOY_HOOK_ID' + '=', 'plain' + 'oldword'),
    one('secret value', '', 'correct' + 'horsebattery', `"pass${'word'}": "${'correct' + 'horsebattery'}"`),
    one('secret value', 'api_' + 'key: ', 'purple' + 'monkeydishwasher'),
    one('secret value', '--to' + 'ken ', 'staple' + 'gunfactory'),
    one('secret value', 'Author' + 'ization: ', 'open' + 'sesame'),
    one('cookie', 'Cook' + 'ie: ', 'sid=' + 'letmeinplease'),
    { type: 'email', written: ['someone.private', 'example.com'].join('@'), needle: 'someone.private' },
    { type: 'phone number', written: '+1 ' + '555 010 4477', needle: '010 4477' },
    one('high-entropy string', '', random('entropy', 44)),
    one('high-entropy string', '', random('hex', 32, HEX)),
    { type: 'home directory', written: ['', 'Users', 'zedprivate', 'notes.txt'].join('/'), needle: 'zedprivate' },
  ]
}
const SECRETS = secrets()
const leaked = (text: string) => SECRETS.filter(({ needle }) => text.includes(needle)).map(({ type }) => type)

/** The built `cortex`, on this file's board. */
function cortex(args: string[], extra: NodeJS.ProcessEnv = {}, stdin = '') {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(process.execPath, [join(import.meta.dirname, '../src/cli/cortex-bin.ts'), ...args], {
      env: { ...env, CORTEX_URL: url, CORTEX_TOKEN: env.BOARD_TOKEN, CORTEX_AGENT: 't3-builder', CORTEX_MODEL: 'claude-fable-5-2', CORTEX_HARNESS: 't3-code', ...extra },
    })
    let [stdout, stderr] = ['', '']
    child.stdout.on('data', (chunk) => (stdout += chunk))
    child.stderr.on('data', (chunk) => (stderr += chunk))
    child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }))
    child.stdin.end(stdin)
  })
}
const ran = async (args: string[], extra?: NodeJS.ProcessEnv, stdin?: string) => {
  const run = await cortex(args, extra, stdin)
  expect(run.stderr).toBe('')
  return run.stdout
}

type Posted = { id: string; re: string | null; channel: string; text: string; labels: Record<string, string> }
/** Every message on the board that names `session`, or all of them. */
async function onBoard(session?: string): Promise<Posted[]> {
  const get = async (path: string) => (await fetch(`${url}${path}`, { headers: { authorization: `Bearer ${env.BOARD_TOKEN}` } })).json()
  const { channels } = (await get('/channels?limit=500')) as { channels: { path: string }[] }
  const all: Posted[] = []
  for (const { path } of channels) all.push(...((await get(`/messages?channel=${encodeURIComponent(path)}&limit=500`)) as { messages: Posted[] }).messages)
  return session === undefined ? all : all.filter((message) => telemetryOf(message.labels)?.context_refs?.includes(`session:${session}`))
}

async function file(name: string, records: (object | string)[]) {
  const path = join(await tmp('ingest-'), name)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, `${records.map((record) => (typeof record === 'string' ? record : JSON.stringify(record))).join('\n')}\n`)
  return path
}

const claude = (session: string, more: object = {}) => {
  const base = { sessionId: session, entrypoint: 'cli', timestamp: '2026-12-20T10:00:00Z', ...more }
  return {
    user: (content: unknown, fields: object = {}) => ({ ...base, type: 'user', message: { role: 'user', content }, ...fields }),
    queued: (prompt: string) => ({ ...base, type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt', prompt } }),
    assistant: (content: object[], model = 'claude-sonnet-5-6') => ({ ...base, type: 'assistant', message: { role: 'assistant', model, content } }),
    text: (text: string) => ({ type: 'text', text }),
    fail: (name: string, id: string, input: unknown = {}, output = 'no') => [
      { ...base, type: 'assistant', message: { role: 'assistant', model: 'claude-sonnet-5-6', content: [{ type: 'tool_use', id, name, input }] } },
      { ...base, type: 'user', toolUseResult: { stdout: output }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: output, is_error: true }] } },
    ],
  }
}

describe('secrets', () => {
  it('are kept out of every preview, digest, and post a log leads to, from whichever message held them', async () => {
    const session = 'aaaaaaaa-1111-4222-8333-444455556666'
    const log = claude(session)
    const records: object[] = [log.assistant([log.text('Ready.')])]
    SECRETS.forEach(({ written }, at) => {
      const said = `That's wrong. ${written}`
      // Josh's words as a string, as blocks, and queued mid-turn.
      records.push(at % 3 === 0 ? log.user(said) : at % 3 === 1 ? log.user([{ type: 'text', text: said }]) : log.queued(said))
      // A marked line each, and the same in a closing statement.
      records.push(log.assistant([log.text(`CORTEX learning: number ${at} is ${written.replace(/\n/g, ' ')}\nThen ${written}`)]))
    })
    const path = await file('log.jsonl', records)
    const outputs = [await ran(['ingest', path]), await ran(['ingest', path, '--json']), await ran(['ingest', path, '--digest']), await ran(['ingest', path, '--digest', '--json'])]
    expect(await onBoard(session)).toEqual([])
    outputs.push(await ran(['ingest', path, '--post']), await ran(['ingest', path, '--post', '--json']))
    const posted = await onBoard(session)
    const texts = (kind: string) => posted.filter((message) => telemetryOf(message.labels)?.kind === kind).map((message) => message.text)
    expect(texts('learning')).toHaveLength(SECRETS.length)
    // And Josh's corrections, those that redact to the same words being one: two Google keys leave one signal.
    expect(texts('josh-signal').length).toBeGreaterThanOrEqual(20)
    expect(new Set(texts('josh-signal')).size).toBe(texts('josh-signal').length)
    for (const output of [...outputs, JSON.stringify(posted)]) expect(leaked(output)).toEqual([])
    // Each was there to be taken out, and the preview says what was, by type.
    for (const type of new Set(SECRETS.map(({ type }) => type))) expect(outputs[0]).toMatch(new RegExp(`redacted .*${type} \\d`))
  })

  it('are kept out whichever field of a log they are in', async () => {
    const [sessionId, model, tool, branch, stamp, hidden, output, reminder, pasted] = [0, 1, 7, 9, 13, 14, 15, 16, 27].map((at) => SECRETS[at]!.written.replace(/\n/g, ' '))
    const log = claude(sessionId!, { cwd: SECRETS.at(-1)!.written, gitBranch: branch })
    const records = [
      log.assistant([log.text('Ready.')], model),
      log.user(`<system-reminder>${reminder}</system-reminder>\n<pasted_content id="1">${pasted}</pasted_content id="1">\nThis is terrible.`, { timestamp: stamp }),
      ...[1, 2, 3].flatMap((at) => log.fail(tool!, `t${at}`, { command: hidden }, output)),
      log.assistant([log.text('CORTEX learning: kept')], model),
    ]
    const path = await file(`${SECRETS[10]!.needle.slice(-24)}.jsonl`, records)
    const outputs = [await ran(['ingest', path, '--digest']), await ran(['ingest', path]), await ran(['ingest', path, '--post']), await ran(['ingest', path, '--post', '--json'])]
    const posted = await onBoard()
    for (const text of [...outputs, JSON.stringify(posted)]) expect(leaked(text)).toEqual([])
    // The session is still known, by an ID made from the one it couldn't keep.
    expect(outputs[0]).toMatch(/session {2}log-[0-9a-f]{16}/)
    // A post whose model was a secret is left out, and said to be.
    expect(outputs[1]).toContain('skipped   a learning: model: it holds what looks like a secret')
  })

  it('are kept out of what a signals file and the flags carry, posted or refused', async () => {
    const session = 'bbbbbbbb-1111-4222-8333-444455556666'
    const lines = SECRETS.map(({ written }, at) => ({ kind: 'learning', text: `number ${at}: ${written}`, context_refs: [written.replace(/\n/g, ' ').slice(0, 250)] }))
    const path = await file('signals.jsonl', lines)
    const context = ['--context', `session:${session}`, '--context', SECRETS[0]!.written]
    const outputs = [await ran(['ingest', '--file', path, ...context]), await ran(['ingest', '--file', path, ...context, '--post']), await ran(['ingest', '--file', '-', ...context, '--json'], {}, JSON.stringify(lines[0]))]
    const posted = await onBoard(session)
    expect(posted.length).toBe(SECRETS.length)
    for (const text of [...outputs, JSON.stringify(posted)]) expect(leaked(text)).toEqual([])
  })

  it('are never repeated by an error', async () => {
    const secret = SECRETS[0]!.written
    const good = { kind: 'learning', text: 'A good line before the bad one.' }
    const bad: (object | string)[] = [
      `{"text": "${secret}`,
      { text: secret },
      { kind: secret, text: 'x' },
      { kind: 'learning', text: 'x', [secret]: 1 },
      { kind: 'learning', text: 'x', agent: secret },
      { kind: 'learning', text: 'x', model: secret },
      { kind: 'learning', text: 'x', workstream: secret },
      { kind: 'learning', text: 'x', harness: secret },
      { kind: 'critique', text: 'x', target_agent: secret },
      { kind: 'learning', text: 'x', context_refs: secret },
    ]
    const session = 'cccccccc-1111-4222-8333-444455556666'
    const runs = []
    for (const line of bad) runs.push(await cortex(['ingest', '--file', await file('signals.jsonl', [good, line]), '--context', `session:${session}`, '--post']))
    runs.push(await cortex(['ingest', '--file', await file('signals.jsonl', [good, { ...good, stance: 'confirms', ref_id: secret }]), '--context', `session:${session}`, '--post']))
    runs.push(await cortex(['ingest', '--file', await file('signals.jsonl', [good, { ...good, stance: 'confirms', ref_id: '999999' }]), '--context', `session:${session}`, '--post']))
    const junk = await file('junk.jsonl', [secret])
    for (const args of [[join(dirname(junk), secret)], [junk], [dirname(junk)], ['--file', join(dirname(junk), secret)], [junk, '--agent', secret], [junk, '--model', secret], [junk, '--harness', secret], [junk, '--workstream', secret], [junk, secret], ['--latest', secret]])
      runs.push(await cortex(['ingest', ...args]))
    for (const run of runs) {
      expect(run.code).not.toBe(0)
      expect(leaked(run.stdout + run.stderr)).toEqual([])
    }
    // The line is named, and nothing at all was posted: not even the good one before it.
    expect(runs[0]!.stderr).toContain("Nothing was posted. line 2: it isn't a JSON object")
    expect(runs[bad.length]!.stderr).toContain('line 2: ref_id: it holds what looks like a secret')
    expect(runs[bad.length + 1]!.stderr).toContain('line 2: ref_id: there is no post #999999')
    expect(await onBoard(session)).toEqual([])
  })
})

describe('posting', () => {
  it('adds nothing the second time, whoever runs it, however much longer the log got', async () => {
    const session = 'dddddddd-1111-4222-8333-444455556666'
    const log = claude(session)
    const records = [log.assistant([log.text('Ready.')]), log.user('This is amazing!'), ...[1, 2, 3].flatMap((at) => log.fail('Bash', `t${at}`)), log.assistant([log.text('CORTEX learning: Retry only idempotent writes.')])]
    const path = await file('log.jsonl', records)
    expect(await ran(['ingest', path, '--post'])).toContain('3 posts added, 0 already there')
    expect(await ran(['ingest', path, '--post'])).toContain('0 posts added, 3 already there')
    await writeFile(path, [...records, ...log.fail('Bash', 't4')].map((record) => JSON.stringify(record)).join('\n'))
    expect(await ran(['ingest', path, '--post'], { CORTEX_AGENT: 'cipher' })).toContain('0 posts added, 3 already there')
    // Each is from when it happened, so a brief doesn't tell an old reaction as today's.
    const { hits } = JSON.parse(await ran(['search', '--kind', 'josh-signal', '--json'])) as { hits: { entry: { created_at: string } }[] }
    expect(hits.length).toBeGreaterThan(0)
    for (const { entry } of hits) expect(entry.created_at.slice(0, 10)).toBe('2026-12-20')
    expect((await onBoard(session)).map((message) => [message.channel, telemetryOf(message.labels)?.agent]).sort()).toEqual([
      ['cortex/josh-signals', 't3-builder'],
      ['cortex/learnings', 't3-builder'],
      ['cortex/model-maps', 't3-builder'],
    ])
  })

  it('answers a post in its thread, as log does, and adds a repeated line once', async () => {
    const first = JSON.parse(await ran(['log', 'It takes a table lock.', '--kind', 'learning', '--json'])) as { message: { id: string } }
    const session = 'eeeeeeee-1111-4222-8333-444455556666'
    const line = { kind: 'learning', text: 'It takes a row lock.', stance: 'supersedes', ref_id: `#${first.message.id}` }
    const path = await file('signals.jsonl', [line, line])
    const args = ['ingest', '--file', path, '--context', `session:${session}`]
    expect(await ran(args)).toContain(`learning  in the thread of #${first.message.id}`)
    expect(await ran([...args, '--post'])).toContain('1 post added, 1 already there')
    expect(await ran([...args, '--post'])).toContain('0 posts added, 2 already there')
    expect((await onBoard(session)).map((message) => [message.re, message.channel])).toEqual([[first.message.id, 'cortex/learnings']])
    // What it names may itself be a reply: the answer goes in that reply's thread.
    const reply = (await onBoard(session))[0]!
    const answer = await file('answer.jsonl', [{ kind: 'learning', text: 'It takes a row lock per batch.', stance: 'supersedes', ref_id: reply.id }])
    expect(await ran(['ingest', '--file', answer, '--context', `session:${session}`, '--post'])).toContain('1 post added')
    expect((await onBoard(session)).map((message) => message.re)).toEqual([first.message.id, first.message.id])
  })
})

describe('--latest', () => {
  it('picks the newest log, of the harness asked for or of either', async () => {
    const home = await tmp('ingest-home-')
    const logs: [string, object[], number][] = [
      ['.claude/projects/-srv-web/old.jsonl', [claude('11111111-1111-4222-8333-444455556666').user('old')], 1_000],
      ['.claude-other/projects/-srv-web/new.jsonl', [claude('22222222-1111-4222-8333-444455556666').user('new')], 2_000],
      ['.codex/sessions/2026/12/20/rollout.jsonl', [{ type: 'session_meta', payload: { id: '33333333-1111-4222-8333-444455556666', source: 'cli' } }], 3_000],
      ['.codex-other/sessions/2026/12/21/rollout.jsonl', [{ type: 'session_meta', payload: { id: '44444444-1111-4222-8333-444455556666', source: 'cli' } }], 4_000],
    ]
    for (const [name, records, at] of logs) {
      const path = join(home, name)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, records.map((record) => JSON.stringify(record)).join('\n'))
      await utimes(path, at, at)
    }
    const picked = async (args: string[], extra: NodeJS.ProcessEnv = {}) => /session {2}(\d{8})/.exec(await ran(['ingest', '--latest', ...args, '--digest'], { HOME: home, ...extra }))?.[1]
    expect(await picked([])).toBe('44444444')
    expect(await picked(['claude'])).toBe('22222222')
    expect(await picked(['claude'], { CLAUDE_CONFIG_DIR: join(home, '.claude') })).toBe('11111111')
    expect(await picked(['codex'])).toBe('44444444')
    expect(await picked(['codex'], { CODEX_HOME: join(home, '.codex') })).toBe('33333333')
    expect(await ran(['ingest', '--latest', 'claude', '--digest', '--harness', 't3-code'], { HOME: home })).toContain('harness  t3-code')
    const none = await cortex(['ingest', '--latest', 'codex', '--digest'], { HOME: home, CODEX_HOME: join(home, 'nothing') })
    expect([none.code, none.stderr]).toEqual([2, expect.stringContaining("There's no codex session log")])
  })
})
