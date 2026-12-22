import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactNode } from 'react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { ChannelView, Me, MessageView } from '../src/api/routes.ts'
import { telemetryLabels, telemetryOf } from '../src/contract/telemetry.ts'
import { flagsIn } from '../src/cortex/flags.ts'
import { CHANNELS } from '../src/cortex/taxonomy.ts'
import type { State } from '../inspector/store.ts'
import { ENTRIES, NOW } from './cortex-fixture.ts'

// What a person sees of a Tama Cortex in the inspector, rendered from the fixture: each view says
// what the CLI's brain says of the same posts, and a board that isn't a cortex looks as it did.

// A row watches what's being edited through a store the browser alone renders: here, nothing is.
vi.mock('../inspector/chrome.ts', () => ({ useEditing: () => null, setEditing: () => {}, toast: () => {}, useToasts: () => [] }))

const ADA = { actor: 'local:user:ada', principal: 'local:user:ada', kind: 'person', handle: 'ada', name: 'Ada', avatar: null, profile: null, expiresAt: null, can: {} } as Me

let cortex: typeof import('../inspector/cortex.ts')
let views: typeof import('../inspector/cortex-views.tsx')
let chart: typeof import('../inspector/cortex-chart.tsx')
let store: typeof import('../inspector/store.ts')
let Sidebar: typeof import('../inspector/sidebar.tsx').Sidebar
let MessageRow: typeof import('../inspector/message.tsx').MessageRow

beforeAll(async () => {
  // As much of a browser as the page asks for when it loads and draws: nothing in it, and nothing that happens.
  vi.stubGlobal('document', { querySelector: () => null, addEventListener: () => {} })
  vi.stubGlobal('addEventListener', () => {})
  vi.stubGlobal('window', globalThis)
  vi.stubGlobal('location', { origin: 'http://localhost:4747', host: 'localhost:4747', pathname: '/', search: '' })
  cortex = await import('../inspector/cortex.ts')
  views = await import('../inspector/cortex-views.tsx')
  chart = await import('../inspector/cortex-chart.tsx')
  store = await import('../inspector/store.ts')
  Sidebar = (await import('../inspector/sidebar.tsx')).Sidebar
  MessageRow = (await import('../inspector/message.tsx')).MessageRow
})

const corpus = (entries = ENTRIES) => cortex.takeEntries(cortex.emptyCorpus, entries)
const page = (entries = ENTRIES, asYourself = true) => ({ ...cortex.derive(corpus(entries), NOW), loaded: true, error: null, asYourself })
const state = (): State => ({ ...store.initialState, me: ADA })

const on = (value: ReturnType<typeof page> | null, children: ReactNode) => renderToStaticMarkup(<cortex.CortexContext.Provider value={value}>{children}</cortex.CortexContext.Provider>)
/** What markup says, as words. */
const words = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim()

function view(name: 'scoreboard' | 'signals' | 'models' | 'search', query = '', value = page()) {
  const params = new URLSearchParams(query)
  vi.stubGlobal('location', { origin: 'http://localhost:4747', host: 'localhost:4747', pathname: `/${name}`, search: query && `?${query}` })
  const where = { path: `/${name}`, thread: null, target: null, filter: { label: [] }, params }
  return on(value, <views.CortexScreen name={name} state={state()} lead={null} where={where} known={new Map()} />)
}

/** The page's row for a message with these labels. */
function row(labels: Record<string, string>, value: ReturnType<typeof page> | null, more: Partial<MessageView> = {}, continued = false) {
  const message = { id: 'drift', re: null, channel: 'cortex/critique-and-drift', text: 'The tests are failing.', labels, reactions: {}, attachments: [], links: [], deleted: false, editedAt: null, from: null, by: { actor: 'local:user:ada+echo', principal: 'local:user:ada', profile: 'echo' }, createdAt: NOW.toISOString(), version: 1, ...more } as unknown as MessageView
  return on(value, <MessageRow m={message} options={{ me: ADA.actor, now: NOW.getTime(), known: new Map() }} continued={continued} />)
}

const said = (id: string) => telemetryLabels(ENTRIES.find((entry) => entry.id === id)!.telemetry!)

describe('the corpus the views read', () => {
  const message = (version: number, more: Partial<MessageView> = {}) => ({ id: '7', re: null, channel: 'cortex/open', text: `v${version}`, createdAt: NOW.toISOString(), version, by: { actor: 'a' }, labels: {}, deleted: false, ...more }) as unknown as MessageView

  it('keeps the newer view of a message, and never brings a removed one back', () => {
    let held = cortex.takeMessage(cortex.emptyCorpus, message(2))
    held = cortex.takeMessage(held, message(1))
    expect(held.entries['7']!.text).toBe('v2')
    held = cortex.takeMessage(held, message(3, { deleted: true, text: '' }))
    expect(held.entries['7']).toBeUndefined()
    // A read that was on its way when it was removed answers late.
    held = cortex.takeEntries(held, [{ ...ENTRIES[0]!, id: '7', version: 2 }])
    expect(held.entries['7']).toBeUndefined()
  })

  it("moves a renamed channel's posts with it", () => {
    const held = cortex.takeEvent(cortex.takeMessage(cortex.emptyCorpus, message(1)), { type: 'channel.renamed', cursor: '2', payload: { from: 'cortex/open', to: 'cortex/talk' } } as never)
    expect(held.entries['7']!.channel).toBe('cortex/talk')
  })
})

describe("a post's row on a cortex", () => {
  it('says who wrote it, on what, and what kind it is, in badges and never as labels', () => {
    const html = row({ ...said('drift'), area: 'retry' }, page())
    expect(words(html)).toContain('echo gemini-4-neon antigravity drift-flag')
    expect(html).toContain('data-kind="drift-flag"')
    expect(words(html)).toContain('area=retry')
    expect(html).not.toContain('board.author.cortex')
  })

  it('says whether a flag stands, and who closed it', () => {
    const open = words(row(said('drift'), page()))
    expect(open).toContain('Open its own target tried to close it #drift-self-close Resolve Dismiss')
    const closed = words(row(said('critique'), page(), { id: 'critique' }))
    expect(closed).toContain('Resolved by t3-orchestrator on claude-opus-5-6 #critique-closed')
    expect(closed).not.toContain('Resolve Dismiss')
  })

  it('offers to close a flag only to a person posting as themselves', () => {
    expect(words(row(said('drift'), page(ENTRIES, false)))).not.toContain('Resolve')
  })

  it("says what a later post replaced, what someone checked, and doesn't let a target's close read as one", () => {
    expect(words(row(said('learn-wrong'), page(), { id: 'learn-wrong' }))).toContain('Superseded by #learn-right')
    expect(words(row(said('learn-old'), page(), { id: 'learn-old' }))).toContain('Confirmed by 1 #learn-confirm')
    expect(words(row(said('drift-self-close'), page(), { id: 'drift-self-close' }))).toContain('tried to dismiss #drift')
  })

  it('shows its badges on every row, since the next post need not be of the same kind', () => {
    expect(words(row(said('drift'), page(), {}, true))).toContain('drift-flag')
  })

  it('says an untagged post is one', () => {
    expect(words(row({}, page()))).toContain('untagged')
  })

  it('is as it always was on a board that is no cortex', () => {
    const html = row(said('drift'), null)
    expect(words(html)).toContain('board.author.cortex.kind=drift-flag')
    expect(words(html)).not.toContain('untagged')
    expect(html).not.toContain('data-kind')
  })
})

describe('the scoreboard view', () => {
  it('lists each goal with where it stands, and each alert with why and its posts', () => {
    const shown = words(view('scoreboard'))
    expect(shown).toContain('failing importer Goal: ship the import tool. 7 of 9 tests pass.')
    expect(shown).toContain('act Open drift flag about t3-builder Its own target tried to close it. Only someone independent can. #drift #drift-self-close')
  })
})

describe('the model map', () => {
  it('draws no conclusion about a model with too few posts: its counts, and that there is not enough', () => {
    const shown = words(view('models', 'model=fable-5-2'))
    // As it was written, whatever key it's grouped by.
    expect(shown).toContain('fable-5.2 Not enough data')
    // Its complaint is counted and linked, and its words are left out.
    expect(shown).toContain('1 flag, 1 open #complaint')
    expect(shown).not.toContain('The batch size was decided')
    expect(words(view('models', 'model=claude-sonnet-5-6'))).toContain('I said the retry test passed without running it.')
  })
})

describe('the signals view', () => {
  it('gives each paired indicator its reading in words, and lists no steer a later post replaced', () => {
    const shown = words(view('signals'))
    expect(shown).toContain('Flags opened and closed 3 opened 1 closed watch')
    const replaced = [...ENTRIES, { ...ENTRIES.find((entry) => entry.id === 'signal-old')!, id: 'signal-new', text: 'Josh now wants two options.', created_at: NOW.toISOString(), telemetry: { ...ENTRIES.find((entry) => entry.id === 'signal-old')!.telemetry!, stance: 'supersedes' as const, ref_id: 'signal-old' } }]
    expect(shown).toContain('never a menu of options')
    expect(words(view('signals', '', page(replaced)))).not.toContain('never a menu of options')
  })

  it('shows every day between the first signal and the last, so a quiet one is seen', () => {
    const day = (name: string) => ({ day: name, counts: { delighted: 0, positive: 0, neutral: 0, frustrated: 1, angry: 0 } })
    expect(chart.spread([day('2026-12-01'), day('2026-12-04')]).map((one) => [one.day, one.counts.frustrated])).toEqual([
      ['2026-12-01', 1],
      ['2026-12-02', 0],
      ['2026-12-03', 0],
      ['2026-12-04', 1],
    ])
    expect(chart.spread([day('2026-09-01'), day('2026-12-04')])).toHaveLength(30)
  })
})

describe('search', () => {
  const found = (query: string) => [...view('search', query).matchAll(/class="post-head"><a class="ref" href="[^"]*thread=([^"&]+)/g)].map((match) => match[1])

  it('takes its filters from the URL, as cortex search takes its flags', () => {
    expect(found('kind=learning&model=gpt-5.4')).toEqual(['learn-right', 'learn-old'])
    expect(found('q=retry+tests&kind=drift-flag')).toEqual(['drift'])
    expect(views.searchQuery(new URLSearchParams('since=2d&remember=true&kind=nonsense'), NOW.getTime())).toEqual({ text: '', remember: true, since: '2026-12-19T12:00:00.000Z' })
  })
})

describe('posting as yourself', () => {
  const composer = () => words(view('scoreboard'))

  it('asks the kind beside the text, and says so when you post as someone else', () => {
    expect(composer()).toContain('As josh Kind')
    expect(view('scoreboard')).toContain('<option selected="">josh-signal</option>')
    const profile = words(view('scoreboard', '', page(ENTRIES, false)))
    expect(profile).not.toContain('As josh')
    expect(profile).toContain('Post as yourself to write here')
  })

  it('starts a post as a signal, and a reply as an update, which no brief repeats to every agent', async () => {
    const { Composer } = await import('../inspector/composer.tsx')
    const kind = (about?: string) => /<option selected="">([a-z-]+)<\/option>/.exec(on(page(), <Composer scope="s" role="thread" placeholder="" known={new Map()} people={[]} cortex={about ? { about } : {}} onSend={() => {}} />))?.[1]
    expect([kind(), kind('12')]).toEqual(['josh-signal', 'update'])
  })

  it('says it is a person, by name, and takes a flag only about something', () => {
    const labels = cortex.personLabels({ ...cortex.unsaid('importer'), sentiment: 'frustrated' })
    expect(telemetryOf(labels)).toEqual({ agent: 'josh', model: 'human', harness: 'human', kind: 'josh-signal', josh_sentiment: 'frustrated', workstream: 'importer' })
    expect(() => cortex.personLabels({ ...cortex.unsaid(), kind: 'drift-flag' })).toThrow()
    expect(() => cortex.personLabels({ ...cortex.unsaid(), kind: 'scoreboard' })).toThrow()
    expect(telemetryOf(cortex.personLabels({ ...cortex.unsaid(), kind: 'scoreboard', status: 'failing' }))?.status).toBe('failing')
    expect(telemetryOf(cortex.personLabels({ ...cortex.unsaid(), kind: 'drift-flag' }, '12'))?.ref_id).toBe('12')
    expect(cortex.placeFor({ kind: 'josh-signal', workstream: 'importer' })).toBe('cortex/josh-signals')
    expect(cortex.placeFor({ kind: 'update', workstream: 'importer' })).toBe('work/importer')
  })

  it('closes a flag with a post that flagsIn takes as independent', () => {
    const flag = flagsIn(ENTRIES).find((one) => one.entry.id === 'drift')!
    const close = { ...ENTRIES.at(-1)!, id: 'close', created_at: NOW.toISOString(), telemetry: telemetryOf(cortex.closingLabels(flag, 'resolved')) }
    expect(flagsIn([...ENTRIES, close]).find((one) => one.entry.id === 'drift')).toMatchObject({ state: 'resolved', closed_by: { id: 'close' } })
  })
})

describe("a model picked on a cortex's page", () => {
  it('keeps its own posts alone, however its name was spelled, and never a reply for its root', () => {
    const messages = (labels: Record<string, string>) => ({ id: '1', re: null, labels, text: '', from: null }) as unknown as MessageView
    const opus = { key: 'claude-opus-5-6', slugs: cortex.slugsOf(ENTRIES, 'claude-opus-5-6') }
    expect(opus.slugs).toEqual(['anthropic/claude-opus-5-6', 'claude-opus-5-6', 'claude-opus-5.6'])
    const kept = (id: string) => store.matches(store.initialState, messages(said(id)), { label: [], model: opus })
    expect([kept('decision'), kept('win'), kept('drift'), store.matches(store.initialState, messages({}), { label: [], model: opus })]).toEqual([true, true, false, false])
  })
})

describe("a cortex's sidebar", () => {
  const sidebar = (value: ReturnType<typeof page> | null) => {
    const paths = [...CHANNELS.map((channel) => channel.path), 'work/importer', 'dev']
    const held: State = { ...state(), channels: Object.fromEntries(paths.map((path) => [path, { path, messages: 1 } as ChannelView])) }
    return words(on(value, <Sidebar state={held} current={{ view: 'activity' }} onCollapse={() => {}} onJump={() => {}} />))
  }

  it('groups its channels as they are seeded, with the alerts open and each exact model with its posts', () => {
    const shown = sidebar(page())
    for (const text of ['Scoreboard & Alerts 2 # Scoreboard', 'Agents # Rook', 'Living Brain Josh Signals & Drift # Josh Signals', 'Cortex & Emergence # Decisions', 'Workstreams # importer', 'claude-sonnet-5-6 11', 'claude-opus-5-6 7']) expect(shown).toContain(text)
    // What isn't the cortex's own is still listed, where channels are made.
    expect(shown).toContain('Channels # dev')
    expect(shown).toContain('Inbox Activity Tasks')
    expect(shown).toMatch(/^Tama Cortex /)
    // Its own are in its groups, and not listed a second time by their paths.
    expect(shown).not.toContain('agent # christof')
  })

  it('is as it always was on a board that is no cortex', () => {
    const shown = sidebar(null)
    expect(shown).not.toContain('Scoreboard & Alerts')
    expect(shown).not.toContain('Living Brain')
    expect(shown).toContain('agent # christof # cipher')
    expect(shown).toContain('cortex # critique-and-drift')
  })
})
