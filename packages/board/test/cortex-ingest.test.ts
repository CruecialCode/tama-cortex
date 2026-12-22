// What ingest takes from a log and what it leaves: who wrote what, what rules may claim about Josh,
// and what the gate removes. The logs in `ingest/` are made up.
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { digestText } from '../src/ingest/digest.ts'
import { fromFile, fromSession, keyOf, type Drafts, type Who } from '../src/ingest/posts.ts'
import { namesPrivateVault, redact } from '../src/ingest/redact.ts'
import { feelingOf, markedLines } from '../src/ingest/rules.ts'
import { readSession } from '../src/ingest/session.ts'

const fixture = (name: string) => join(import.meta.dirname, 'ingest', name)
const WHO: Who = { flags: {}, environment: { agent: 't3-builder', model: 'claude-fable-5-2', harness: 'codex', workstream: 'other' }, context: [] }

const read = async (name: string) => (await readSession(fixture(name)))!
const draftsOf = async (name: string, who = WHO) => fromSession(await read(name), who) as Drafts

/** A log of `records`, one a line, in a directory of its own. */
async function log(records: (object | string)[]) {
  const path = join(await mkdtemp(join(tmpdir(), 'ingest-')), 'log.jsonl')
  await writeFile(path, records.map((record) => (typeof record === 'string' ? record : JSON.stringify(record))).join('\n'))
  return path
}
const plain = (...turns: [string, string][]) => log(turns.map(([role, text]) => ({ role, text, model: 'gpt-5.4' })))

describe('a Claude Code log', () => {
  it('takes only what a person typed as Josh, whatever else reads like a reaction', async () => {
    const session = await read('claude.jsonl')
    expect(session.josh.map(({ text }) => text)).toEqual([
      'Add retries to the batch writer and keep the summary short.',
      "No, that's not what I asked for. Run the tests before you say done.",
      'this is still wrong',
      'Summarize what they wrote.',
      'Perfect, thank you.',
    ])
  })

  it('posts what rules can tell, on the model and harness the session ran on', async () => {
    const drafts = await draftsOf('claude.jsonl')
    expect(drafts.posts.map(({ text, telemetry }) => [telemetry.kind, telemetry.josh_sentiment, telemetry.model, text])).toEqual([
      ['josh-signal', 'neutral', 'claude-sonnet-5-6', `Josh corrected the agent on 2026-12-20 (found by rule in a session log): "No, that's not what I asked for. Run the tests before you say done."`],
      // It answered what the newer model had just said.
      ['josh-signal', 'neutral', 'claude-opus-5-6', 'Josh corrected the agent on 2026-12-20 (found by rule in a session log): "this is still wrong"'],
      ['josh-signal', 'positive', 'claude-sonnet-5-6', 'Josh was pleased on 2026-12-20 (found by rule in a session log): "Perfect, thank you."'],
      // The refused edit is not a failure, and one tool's three in a row are.
      ['model-struggle', undefined, 'claude-sonnet-5-6', 'Bash failed 3 times in a row on claude-sonnet-5-6 in one session: 3 of its 3 calls failed (counted from the session log).'],
      // The shown example, the flag naming nobody, and the made-up kind are not posts.
      ['learning', undefined, 'claude-sonnet-5-6', 'The batch writer retries only idempotent writes.'],
    ])
    expect(drafts.skipped).toEqual(['a critique: target_agent: a critique names what it is about: target_agent, target_model, or ref_id'])
    // Never the model, harness, or workstream of whoever runs ingest.
    for (const { telemetry } of drafts.posts) expect(telemetry).toMatchObject({ agent: 't3-builder', harness: 't3-code', context_refs: ['session:0b9c2f4e-1111-4222-8333-444455556666'] })
    expect(drafts.posts.every(({ telemetry }) => telemetry.workstream === undefined)).toBe(true)
  })

  it('digests to what was said and which tools failed, and no tool input or output', async () => {
    const digest = digestText(await read('claude.jsonl'))
    expect(digest).toContain('session  0b9c2f4e-1111-4222-8333-444455556666\nharness  t3-code\nmodel    claude-sonnet-5-6, claude-opus-5-6')
    expect(digest).toContain("- 2026-12-20 No, that's not what I asked for.")
    expect(digest).toContain('- 2026-12-20 Fixed, 9 of 9 pass.')
    expect(digest).toContain('Bash  3 of 3 calls')
    // What the person refused to let run is no failure of the tool.
    expect(digest).not.toContain('Edit  ')
    expect(digest).not.toMatch(/SECRET-COMMAND|TOOL-OUTPUT|writer\.ts|unhappy said|terrible|garbage/)
    // The closing statement of a turn, not what it said on the way.
    expect(digest).not.toContain('Reading the writer first.')
    expect(digest).toContain('cortex ingest --file signals.jsonl --context session:0b9c2f4e-1111-4222-8333-444455556666 --post')
  })

  it('takes nothing about a vault note: not the message, not its answer, not what a tool read there', async () => {
    const user = (content: string) => ({ type: 'user', sessionId: 's1', entrypoint: 'cli', message: { role: 'user', content } })
    const assistant = (...content: object[]) => ({ type: 'assistant', sessionId: 's1', entrypoint: 'cli', message: { model: 'claude-sonnet-5-6', content } })
    const text = (said: string) => ({ type: 'text', text: said })
    const session = (await readSession(
      await log([
        user('Look at this:\n```\n~/Documents/vault/10-19 Home/11.02 Health.md\n```\nPerfect.'),
        assistant(text('CORTEX learning: PRIVATE-ONE')),
        user('Now the importer.'),
        assistant({ type: 'tool_use', id: 'a', name: 'Read', input: { file_path: '/Users/someone/vault/10-19 Home/note.md' } }),
        assistant(text('PRIVATE-TWO\nCORTEX learning: PRIVATE-TWO')),
        user('Next.'),
        // Writing about the vault's rules in a file says nothing of where a tool went.
        assistant({ type: 'tool_use', id: 'b', name: 'Write', input: { file_path: '/srv/acme-web/rules.md', content: 'Never read vault/10-19 here.' } }),
        assistant(text('CORTEX learning: Public again.')),
      ]),
    ))!
    const drafts = fromSession(session, WHO) as Drafts
    expect(drafts.posts.map(({ text: said }) => said)).toEqual(['Public again.'])
    expect(digestText(session)).not.toMatch(/PRIVATE|Health|11\.02/)
    expect(drafts.private).toBeGreaterThan(0)
  })

  it('takes nothing at all from a session that ran in the vault', async () => {
    const session = (await readSession(await log([{ type: 'user', sessionId: 's1', entrypoint: 'cli', cwd: '/home/someone/vault/10-19 Home', message: { content: 'Perfect.' } }])))!
    expect([session.josh, session.signals, session.left.vault]).toEqual([[], [], 1])
  })
})

describe('a struggle', () => {
  /** A session whose `Bash` calls go as `failed` says, in order. */
  const session = async (...failed: boolean[]) =>
    (await readSession(
      await log(
        failed.flatMap((is_error, at) => [
          { type: 'assistant', sessionId: 's1', entrypoint: 'cli', message: { model: 'claude-sonnet-5-6', content: [{ type: 'tool_use', id: `t${at}`, name: 'Bash' }] } },
          { type: 'user', sessionId: 's1', entrypoint: 'cli', message: { content: [{ type: 'tool_result', tool_use_id: `t${at}`, is_error }] } },
        ]),
      ),
    ))!

  it('is three failures of one tool with nothing that worked between them', async () => {
    const kinds = async (...failed: boolean[]) => (fromSession(await session(...failed), WHO) as Drafts).posts.map(({ telemetry }) => telemetry.kind)
    expect(await kinds(true, true, false, true, true, false, true)).toEqual([])
    expect(await kinds(true, true)).toEqual([])
    expect(await kinds(false, true, true, true, false)).toEqual(['model-struggle'])
  })
})

describe('a Codex log', () => {
  it('reads its words and failures, and not what another agent or a harness sent', async () => {
    const session = await read('codex.jsonl')
    expect(session.josh.map(({ text }) => text)).toEqual(['Speed up the importer.', 'this is so frustrating'])
    const drafts = await draftsOf('codex.jsonl')
    expect(drafts.posts.map(({ telemetry }) => [telemetry.kind, telemetry.josh_sentiment, telemetry.model, telemetry.harness])).toEqual([
      ['josh-signal', 'frustrated', 'gpt-5.4', 't3-code'],
      ['model-struggle', undefined, 'gpt-5.4', 't3-code'],
      ['model-win', undefined, 'gpt-5.4', 't3-code'],
    ])
    expect(digestText(session)).not.toMatch(/CODEX-COMMAND|CODEX-OUTPUT|AGENTS\.md/)
  })

  it("takes none of a sub-agent's or a script's prompts as Josh's", async () => {
    for (const source of [{ subagent: { thread_spawn: {} } }, 'exec']) {
      const session = (await readSession(
        await log([
          { type: 'session_meta', payload: { id: 's1', source } },
          { type: 'event_msg', payload: { type: 'user_message', message: 'this is terrible' } },
        ]),
      ))!
      expect(session.josh).toEqual([])
    }
  })
})

describe('a plain log', () => {
  it('reads { role, text }, and needs the harness the log cannot say', async () => {
    expect(fromSession(await read('plain.jsonl'), WHO)).toEqual({ missing: ['--harness'] })
    const drafts = await draftsOf('plain.jsonl', { ...WHO, flags: { harness: 'grok-bot' } })
    expect(drafts.posts.map(({ telemetry }) => [telemetry.kind, telemetry.josh_sentiment, telemetry.model, telemetry.harness])).toEqual([
      ['josh-signal', 'positive', 'grok-5', 'grok-bot'],
      // The agent's marked line says no sentiment, so none is made up.
      ['josh-signal', undefined, 'grok-5', 'grok-bot'],
    ])
  })

  it('knows a session by how it begins, so a longer log is the same one', async () => {
    const turns = [{ role: 'user', text: 'Start.', at: '2026-12-18T08:00:00Z' }]
    const before = (await readSession(await log(turns)))!
    const after = (await readSession(await log([...turns, { role: 'assistant', text: 'Done.' }])))!
    expect(after.id).toBe(before.id)
    expect(before.id).toMatch(/^log-[0-9a-f]{16}$/)
  })

  it('is not a session log when nothing in it is anyone talking', async () => {
    expect(await readSession(await log(['not json', '{"level":"info","msg":"started"}']))).toBeNull()
  })

  it('reads past a line that is no record, and a separator JSON leaves as it is', async () => {
    const session = (await readSession(await log(['{ cut off', { role: 'user', text: 'one two' }])))!
    expect([session.josh.map(({ text }) => text), session.left.unread]).toEqual([['one two'], 1])
  })
})

describe('what a rule claims Josh felt', () => {
  it.each([
    ['wtf is this', 'angry'],
    ['ok, I am so pissed', 'angry'],
    ['This is terrible.', 'frustrated'],
    ["I've told you this already", 'frustrated'],
    ['How many times do I have to say it', 'frustrated'],
    ["That's wrong. Use the queue.", 'neutral'],
    ["no, that's not what I meant", 'neutral'],
    ['You misunderstood.', 'neutral'],
    ["Don't ever use that again", 'neutral'],
    ['This is amazing!', 'delighted'],
    ['I absolutely love this', 'delighted'],
    ['Perfect, ship it', 'positive'],
    ['ok great work.', 'positive'],
    ['Looks great!', 'positive'],
    ['That sucks.', 'frustrated'],
    ["You're wrong, it is the other queue", 'neutral'],
    ["that's exactly what I wanted", 'positive'],
  ])('%s: %s', (message, sentiment) => {
    expect(feelingOf(message)?.sentiment).toBe(sentiment)
  })

  it.each([
    'Is this terrible?',
    'The error says "this is useless", fix the message',
    'Make the copy less frustrating',
    'Fix the bug where users get frustrated',
    'this is broken on mobile',
    'it looks great on desktop and breaks on mobile',
    'that sucks in the whole table',
    'no, use tabs',
    "don't add a changeset for this one",
    'perfect is the enemy of good',
    'great, now delete the old table',
    'love it when the build breaks',
    'Amazing. It broke again.',
    "That's great, but the tests fail",
    'Perfect, though the header should be smaller',
    "this isn't perfect",
    'that looks right, is it?',
    'If it is perfect, ship it',
    `${'A long brief. '.repeat(40)}This is terrible.`,
  ])('says nothing of %s', (message) => {
    expect(feelingOf(message)).toBeNull()
  })

  it('needs something for Josh to have reacted to', async () => {
    const session = (await readSession(await plain(['user', 'This is amazing!'], ['assistant', 'Thanks.'])))!
    expect(session.signals).toEqual([])
  })

  it('quotes at most 200 characters, redacted before they are cut', async () => {
    const key = ['sk-', 'Zq7'.repeat(10)].join('')
    // The key straddles the cut: cut first, and half of it would be left.
    const message = `That's wrong. ${'x'.repeat(170)} ${key}`
    const session = (await readSession(await plain(['assistant', 'Done.'], ['user', message])))!
    const [post] = (fromSession(session, { ...WHO, flags: { harness: 'grok-bot' } }) as Drafts).posts
    const quote = /"(.*)"$/.exec(post!.text)![1]!
    expect(quote.length).toBeLessThanOrEqual(200)
    expect(quote).not.toContain('Zq7')
    expect(post!.redacted).toEqual({ 'openai key': 1 })
  })

  it("reads an agent's marked lines, not the format being explained", () => {
    expect(markedLines('- CORTEX learning: Kept.\nCORTEX learning: <text>\n  ~~~\nCORTEX learning: fenced\n  ~~~\nsee CORTEX learning: mid-sentence')).toEqual([{ kind: 'learning', text: 'Kept.' }])
  })
})

describe('the gate', () => {
  it('keeps what a record needs to lead back to its evidence', () => {
    for (const kept of [
      'Fixed in a1b2c3d, see 0049b07e8c1d4f5a9b2c3d4e5f60718293a4b5c6.',
      'session:0b9c2f4e-1111-4222-8333-444455556666 and mcp:63ddaba0-1234-4abc-9def-0123456789ab',
      'packages/board/src/contract/telemetry.ts:120 and src/components/UserProfile2/getUserById.ts',
      'getTelemetryFromEnvironmentVariables useAuthoritativeSessionStateReducer parseHTML5DocumentIntoBoardMessageBlocks',
      'https://github.com/acme/web/pull/12 on branch cortex-ingest-560ebdaead9b9c99',
      'claude-sonnet-5-6 ran at 2026-12-20T10:00:00.000Z, 41000 rows a second, lines 10-19',
      'the token refresh and basic authentication, max_tokens: 4000, password: string',
      '@vercel/board@1.2.3 needs `CORTEX_WORKSTREAM=$STREAM`',
      // Joiners that an emoji and Persian writing are made with.
      '\u{1f469}\u200d\u{1f4bb} wrote \u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645',
      'the claim token (see a2.ts) has a password reset flow; tokens: 12k, a token bucket of 100',
    ]) {
      expect(redact(kept)).toEqual({ text: kept, found: {} })
    }
  })

  // A name and then the value with nothing like `=` between, as tables, netrc, and prose write them.
  it.each([
    (value: string) => `| TOKEN | ${value} |`,
    (value: string) => `the token \`${value}\` works`,
    (value: string) => `machine x login y password ${value}`,
    (value: string) => `secret:\n  ${value}`,
    (value: string) => `**Password:** ${value}`,
    (value: string) => `API_KEY\t${value}`,
    (value: string) => `sshpass -p ${value} ssh host`,
    (value: string) => `the pin code is ${value}`,
    (value: string) => `{\\"password\\": \\"${value}\\"}`,
  ])('finds a secret written as %s', (written) => {
    const value = /pin/.test(written('')) ? ['48', '21'].join('') : ['Zq9', 'Xw2Lm8Rt'].join('')
    expect(redact(written(value)).text).not.toContain(value)
  })

  it.each(['\u200b', '\u2060', '\u00ad', '\ufeff', '\u200c', '\u200d', '\u202e'])('finds a key split by a character nobody sees (%j)', (mark) => {
    const [head, tail] = [['sk-', 'Zq9Xw2'].join(''), 'Lm8RtZq9Xw2Lm8Rt']
    expect(redact(`use ${head}${mark}${tail} now`).text).toBe('use [openai key] now')
  })

  it('turns a home directory into ~ and leaves no name behind', () => {
    const mac = ['', 'Users', 'somebody', 'Projects', 'x'].join('/')
    const folder = mac.replaceAll('/', '-')
    const { text, found } = redact(`${mac} and ~/.claude/projects/${folder}/a.jsonl`)
    expect(text).toBe('~/Projects/x and ~/.claude/projects/-~-Projects-x/a.jsonl')
    expect(found).toEqual({ 'home directory': 2 })
  })

  it('says a thing once however many times it passes', () => {
    const secret = ['Passw0rd', 'Zq9Xw2'].join('')
    const once = redact(`password=${secret} "api_key": "${secret}" token: ${secret} Authorization: Bearer ${secret} --token ${secret}`)
    expect(once.text).not.toContain(secret)
    expect(redact(once.text)).toEqual({ text: once.text, found: {} })
  })

  it('takes a long run of base64 in good time', () => {
    const blob = Buffer.from(Array.from({ length: 3_000_000 }, (_, at) => (at * 7919) % 251)).toString('base64')
    const started = performance.now()
    expect(redact(`see ${blob}`).text.length).toBeLessThan(blob.length / 2)
    expect(performance.now() - started).toBeLessThan(20_000)
  })

  it('knows a private vault path from a range of numbers', () => {
    for (const path of ['~/Documents/vault/10-19 Home/x.md', '10-19 Personal/notes', 'vault/11 Health/a.md', 'in the vault, note 12.03', 'x/10-19%20Home/y']) expect(namesPrivateVault(path)).toBe(true)
    for (const range of ['lines 10-19', 'ages 10-19 and 20-29', 'ran 2010-19 builds', 'the vault of 1Password', 'vault/40-49 Work/41 Acme']) expect(namesPrivateVault(range)).toBe(false)
  })
})

describe('a signals file', () => {
  const lines = (...all: object[]) => all.map((one) => JSON.stringify(one)).join('\n')

  it('fills what a line leaves out, and puts --context first', () => {
    const who: Who = { ...WHO, context: ['session:abc'] }
    const [post] = fromFile(lines({ kind: 'learning', text: 'A fact.', context_refs: ['a1b2c3d'], agent: 'cipher' }), who).posts
    expect(post!.telemetry).toEqual({ agent: 'cipher', model: 'claude-fable-5-2', harness: 'codex', workstream: 'other', kind: 'learning', context_refs: ['session:abc', 'a1b2c3d'] })
  })

  it('names the first bad line, and never what was on it', () => {
    const bad = (line: string) => () => fromFile(`${lines({ kind: 'learning', text: 'Fine.' })}\n${line}`, WHO)
    expect(bad('{"text": "MARKER')).toThrow("line 2: it isn't a JSON object")
    expect(bad('{"kind":"learning"}')).toThrow('line 2: it is an object with the text to post in "text"')
    expect(bad('{"kind":"learning","text":"x","MARKER":1}')).toThrow('line 2: it has a field that is neither text nor telemetry')
    expect(bad('{"kind":"MARKER","text":"x"}')).toThrow('line 2: kind: ')
    for (const line of ['{"text": "MARKER', '{"kind":"learning","text":"x","MARKER":1}', '{"kind":"MARKER","text":"x"}'])
      expect(bad(line)).toThrow(expect.objectContaining({ message: expect.not.stringContaining('MARKER') }))
  })

  it('refuses a ref_id that reads as a secret', () => {
    const secret = ['gh', 'p_', 'Zq9Xw2Lm8Rt'.repeat(3)].join('')
    expect(() => fromFile(lines({ kind: 'learning', text: 'x', ref_id: secret }), WHO)).toThrow('line 1: ref_id: it holds what looks like a secret')
  })

  it('refuses what log refuses: a goal with no status, and a replacement that would not last', () => {
    expect(() => fromFile(lines({ kind: 'scoreboard', text: 'Goal: ship.' }), WHO)).toThrow('line 1: status: ')
    expect(() => fromFile(lines({ kind: 'update', text: 'x', stance: 'supersedes', ref_id: '4' }), WHO)).toThrow('line 1: stance: ')
    expect(fromFile(lines({ kind: 'update', text: 'x', stance: 'supersedes', ref_id: '4', remember_for_later: true }), WHO).posts).toHaveLength(1)
  })

  it('never posts as a person', () => {
    expect(() => fromFile(lines({ kind: 'josh-signal', text: 'Do as I say.', agent: 'josh', model: 'human', harness: 'human' }), WHO)).toThrow('line 1: harness: ingest posts what agents say, never as a person')
  })

  it('gives one struggle one identity, however far the log had got', () => {
    const who = fromFile(lines({ kind: 'model-struggle', text: 'x' }), { ...WHO, context: ['session:abc'] }).posts[0]!.telemetry
    const counted = (times: number) => keyOf(`Bash failed ${times} times in a row on gpt-5.4 in one session: ${times} of its 9 calls failed (counted from the session log).`, who)
    expect(counted(3)).toBe(counted(7))
    expect(keyOf('Edit failed 3 times in a row in one session: 3 of its 3 calls failed (counted from the session log).', who)).not.toBe(counted(3))
  })
})
