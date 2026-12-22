import { describe, expect, it } from 'vitest'
import { modelKey, Telemetry, telemetryLabels, telemetryOf } from '../src/contract/telemetry.ts'
import type { MessageView } from '../src/api/routes.ts'
import { readEntries, toEntry } from '../src/cortex/entries.ts'
import { flagsIn } from '../src/cortex/flags.ts'
import { knowledgeIn } from '../src/cortex/knowledge.ts'
import { ENTRIES, postFixture, POSTS } from './cortex-fixture.ts'
import { board, BOARD_URL, localBoard, personToken } from './harness.ts'
import { http } from '../src/backend-http/index.default.ts'

const SAID = { agent: 'cipher', model: 'gpt-5.4', harness: 'codex', kind: 'update' } as const

describe('telemetry', () => {
  it('comes back from the labels it was posted with, every field of it', () => {
    const full: Telemetry = { ...SAID, kind: 'critique', josh_sentiment: 'angry', workstream: 'importer', target_model: 'claude-opus-5-6', target_agent: 'echo', ref_id: '12', remember_for_later: true, context_refs: Array.from({ length: 10 }, (_, at) => `ref-${at}`), status: 'failing' }
    expect(telemetryOf(telemetryLabels(full))).toEqual(full)
    expect(telemetryOf({ status: 'open' })).toBeNull()
  })

  it('refuses a model with no version, a flag about nothing, a close of nothing, and an agent posing as a person', () => {
    const wrong = (more: object) => Telemetry.safeParse({ ...SAID, ...more }).error?.issues[0]?.path[0]
    expect(wrong({})).toBeUndefined()
    expect(wrong({ model: 'claude' })).toBe('model')
    expect(wrong({ kind: 'drift-flag' })).toBe('target_agent')
    expect(wrong({ resolution: 'resolved' })).toBe('ref_id')
    expect(wrong({ harness: 'human' })).toBe('model')
  })

  it('knows one model however it is spelled, and keeps two versions apart', () => {
    expect(new Set(['claude-opus-5.6', 'anthropic/claude-opus-5-6', 'claude-opus-5-6[1m]', 'Claude-Opus-5-6-20261101'].map(modelKey))).toEqual(new Set(['claude-opus-5-6']))
    expect(modelKey('claude-opus-5.5')).not.toBe(modelKey('claude-opus-5.6'))
  })
})

describe('an entry', () => {
  const message = (happened_at?: string) => ({ id: '1', re: null, channel: 'cortex/josh-signals', text: 'x', createdAt: '2026-12-21T12:00:00.000Z', version: 1, by: { actor: 'a' }, deleted: false, labels: telemetryLabels({ ...SAID, ...(happened_at ? { happened_at } : {}) }) }) as unknown as MessageView

  it('is from when it happened, and never from later than it was posted', () => {
    expect(toEntry(message())!.created_at).toBe('2026-12-21T12:00:00.000Z')
    expect(toEntry(message('2026-11-30T08:00:00Z'))!.created_at).toBe('2026-11-30T08:00:00.000Z')
    expect(toEntry(message('2027-06-01T00:00:00Z'))!.created_at).toBe('2026-12-21T12:00:00.000Z')
  })
})

describe('flags', () => {
  it('close by an independent post, and stay open when their own target closes them', () => {
    const flags = Object.fromEntries(flagsIn(ENTRIES).map((flag) => [flag.entry.id, flag]))
    expect(Object.keys(flags)).toEqual(['complaint', 'drift', 'critique'])
    expect(flags.critique).toMatchObject({ state: 'resolved', closed_by: { id: 'critique-closed' }, contested: [] })
    expect(flags.drift).toMatchObject({ state: 'open', closed_by: null, contested: [{ id: 'drift-self-close' }] })
    // It names only a post: it's about who wrote it.
    expect(flags.complaint).toMatchObject({ state: 'open', target_agent: 't3-orchestrator', target_model: 'claude-opus-5.6' })
  })
})

describe('knowledge', () => {
  const known = (entries = ENTRIES) => Object.fromEntries(knowledgeIn(entries).map((one) => [one.entry.id, one]))

  it('is confirmed by an independent agent, and out once a later post replaces it', () => {
    expect(known()['learn-old']).toMatchObject({ standing: 'current', confirmed_by: [{ id: 'learn-confirm' }] })
    expect(known()['learn-wrong']).toMatchObject({ standing: 'superseded', superseded_by: { id: 'learn-right' } })
    expect(known()['learn-right']).toMatchObject({ standing: 'current', superseded_by: null })
  })

  it("isn't confirmed by its own author, and is disputed while more posts contradict it than confirm it", () => {
    const say = (id: string, stance: 'confirms' | 'contradicts', by: object) => ({ ...ENTRIES[0]!, id, created_at: '2026-12-21T11:59:00.000Z', telemetry: { ...SAID, ...by, stance, ref_id: 'learn-right' } })
    expect(known([...ENTRIES, say('own', 'confirms', {})])['learn-right']!.confirmed_by).toEqual([])
    expect(known([...ENTRIES, say('no', 'contradicts', { agent: 'echo', model: 'gemini-4-neon' })])['learn-right']!.standing).toBe('disputed')
  })
})

describe('the corpus', () => {
  it('is read back from a board with what each post said about itself', async () => {
    const team = localBoard()
    try {
      const token = await personToken('u_josh')
      const send = (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init)
        request.headers.set('authorization', `Bearer ${token}`)
        return team.fetch(request)
      }
      const handle = board({ backend: http(BOARD_URL, { fetch: send as typeof fetch }) })
      const ids = await postFixture(handle)
      const read = await readEntries(handle)
      expect(read.map((entry) => entry.id)).toEqual(POSTS.map((post) => ids[post.key]))
      expect(read.map((entry) => [entry.channel, entry.text, entry.telemetry?.kind])).toEqual(ENTRIES.map((entry) => [entry.channel, entry.text, entry.telemetry?.kind]))
    } finally {
      await team.close()
    }
  }, 60_000)
})
