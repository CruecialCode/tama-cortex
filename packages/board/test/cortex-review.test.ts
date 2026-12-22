// What a review of the brain broke, each case as the post that broke it: what an agent that trusted a
// brief or an audit would have been told wrong.
import { describe, expect, it } from 'vitest'
import type { Telemetry } from '../src/contract/telemetry.ts'
import { audit, auditMarkdown } from '../src/cortex/audit.ts'
import { brief, briefMarkdown } from '../src/cortex/brief.ts'
import type { Entry } from '../src/cortex/entries.ts'
import { flagsIn } from '../src/cortex/flags.ts'
import { knowledgeIn } from '../src/cortex/knowledge.ts'

const NOW = new Date('2026-12-21T12:00:00.000Z')

const WHO = {
  josh: { agent: 'josh', model: 'human', harness: 'human' },
  cipher: { agent: 'cipher', model: 'gpt-5.4', harness: 'codex' },
  echo: { agent: 'echo', model: 'gemini-4-neon', harness: 'antigravity' },
  builder: { agent: 't3-builder', model: 'claude-sonnet-5-6', harness: 't3-code' },
  sibling: { agent: 't3-judge', model: 'claude-sonnet-5-6', harness: 't3-code' },
} as const

/** A post `ago` minutes before now, by `who`, saying `said` of itself. */
const post = (id: string, ago: number, who: keyof typeof WHO, kind: Telemetry['kind'], said: Partial<Telemetry> = {}, text = id): Entry => ({
  id,
  thread: id,
  channel: 'cortex/open',
  text,
  created_at: new Date(NOW.getTime() - ago * 60_000).toISOString(),
  version: 1,
  actor: `local:user:josh+${WHO[who].agent}`,
  telemetry: { ...WHO[who], kind, ...said },
  task: null,
})

const standing = (entries: Entry[], id: string) => knowledgeIn(entries).find((one) => one.entry.id === id)!
const alerts = (entries: Entry[]) => audit(entries, { now: NOW }).alerts.map((alert) => `${alert.level} ${alert.id}`)
const told = (entries: Entry[]) => briefMarkdown(brief(entries, { now: NOW }))

describe('who may replace what', () => {
  const rule = post('rule', 90, 'josh', 'josh-signal', { remember_for_later: true }, 'Never deploy on a Friday.')

  it('leaves what a person said standing, whatever an agent posts against it', () => {
    const against = [
      rule,
      post('over', 60, 'builder', 'josh-signal', { stance: 'supersedes', ref_id: 'rule' }),
      post('no', 50, 'cipher', 'learning', { stance: 'contradicts', ref_id: 'rule' }),
    ]
    expect(standing(against, 'rule')).toMatchObject({ standing: 'current', superseded_by: null, contradicted_by: [{ id: 'over' }, { id: 'no' }] })
    expect(told(against)).toContain('Never deploy on a Friday.')
    const unsaid = [...against, post('changed', 5, 'josh', 'josh-signal', { stance: 'supersedes', ref_id: 'rule' })]
    expect(standing(unsaid, 'rule').standing).toBe('superseded')
  })

  it('replaces a fact only with one that lasts, and a decision only with another', () => {
    const fact = post('fact', 90, 'cipher', 'learning')
    const decision = post('chose', 90, 'cipher', 'decision')
    const by = (kind: Telemetry['kind'], ref_id: string) => [fact, decision, post('next', 5, 'echo', kind, { stance: 'supersedes', ref_id })]
    // An update never shows where the fact did: it can't take its place, and counts against it.
    expect(standing(by('update', 'fact'), 'fact')).toMatchObject({ standing: 'disputed', superseded_by: null })
    expect(standing(by('learning', 'fact'), 'fact').standing).toBe('superseded')
    expect(standing(by('learning', 'chose'), 'chose').superseded_by).toBeNull()
    expect(standing(by('decision', 'chose'), 'chose').standing).toBe('superseded')
  })

  it('brings back what a disputed replacement took the place of', () => {
    const wrong = [post('fact', 90, 'cipher', 'learning'), post('wrong', 60, 'builder', 'learning', { stance: 'supersedes', ref_id: 'fact' })]
    expect(standing(wrong, 'fact').standing).toBe('superseded')
    expect(told(wrong)).toContain('supersedes #fact: wrong')
    const undone = [...wrong, post('nope', 5, 'echo', 'learning', { stance: 'contradicts', ref_id: 'wrong' })]
    expect(standing(undone, 'fact').standing).toBe('current')
    expect(standing(undone, 'wrong').standing).toBe('disputed')
  })

  it("counts each agent's newest word once", () => {
    const again = (id: string, ago: number, stance: 'confirms' | 'contradicts') => post(id, ago, 'echo', 'update', { stance, ref_id: 'fact' })
    const entries = [post('fact', 90, 'cipher', 'learning'), again('a', 60, 'confirms'), again('b', 50, 'confirms'), again('c', 40, 'confirms')]
    expect(standing(entries, 'fact').confirmed_by.map((one) => one.id)).toEqual(['c'])
    expect(standing([...entries, again('d', 5, 'contradicts')], 'fact')).toMatchObject({ confirmed_by: [], contradicted_by: [{ id: 'd' }], standing: 'disputed' })
  })
})

describe('a flag that names only an agent', () => {
  const work = post('work', 90, 'builder', 'update')
  const raised = post('flag', 60, 'cipher', 'drift-flag', { target_agent: 't3-builder' })
  const state = (by: keyof typeof WHO) => flagsIn([work, raised, post('close', 5, by, 'update', { resolution: 'dismissed', ref_id: 'flag' })])[0]!.state

  it("isn't closed by another agent on the model its target was running", () => {
    expect(state('sibling')).toBe('open')
    expect(state('echo')).toBe('dismissed')
  })
})

describe('a goal that is off track', () => {
  const report = (id: string, ago: number, status: 'at-risk' | 'failing' | 'on-track', more: Partial<Telemetry> = {}, who: keyof typeof WHO = 'builder') =>
    post(id, ago, who, 'scoreboard', { workstream: 'importer', status, ...more })
  const verse = [post('verse-1', 200, 'builder', 'reflection', { workstream: 'importer' }), post('verse-2', 190, 'builder', 'open-thought')]

  it('is worth a look when at risk, and needs someone when failing, however often it is reported again', () => {
    expect(alerts([report('r', 300, 'at-risk'), ...verse])).toContain('watch drift:importer')
    expect(alerts([report('r', 300, 'failing'), ...verse])).toContain('act drift:importer')
    expect(alerts([report('r', 300, 'failing'), ...verse, report('again', 5, 'failing')])).toContain('act drift:importer')
  })

  it('counts thoughts filed under a workstream nobody set a goal for, and not those under one with its own', () => {
    const filed = [1, 2].map((at) => post(`filed-${at}`, 100 + at, 'builder', 'reflection', { workstream: 'muse' }))
    const joined = [post('here', 250, 'builder', 'update', { workstream: 'importer' }), ...filed]
    expect(alerts([report('r', 300, 'failing'), ...joined])).toContain('act drift:importer')
    expect(alerts([report('r', 300, 'failing'), post('muse-goal', 280, 'echo', 'scoreboard', { workstream: 'muse', status: 'on-track' }), ...joined])).not.toContain('act drift:importer')
  })

  it("isn't called better with nothing behind it", () => {
    const failing = report('r', 300, 'failing')
    const better = report('better', 5, 'on-track')
    expect(alerts([failing, better])).toContain('act unbacked:importer')
    expect(alerts([failing, post('fixed', 60, 'builder', 'update', { workstream: 'importer' }), better])).toEqual([])
    expect(alerts([failing, report('proved', 5, 'on-track', { context_refs: ['a1b2c3d'] })])).toEqual([])
    expect(alerts([failing, report('josh-says', 5, 'on-track', {}, 'josh')])).toEqual([])
  })

  it('keeps its status past a scoreboard post that gives none', () => {
    const note = post('note', 5, 'cipher', 'scoreboard', { workstream: 'importer' })
    expect(audit([report('r', 300, 'failing'), note], { now: NOW }).scoreboard).toMatchObject([{ status: 'failing', entry: { id: 'r' } }])
  })
})

describe('the brief', () => {
  it('shows no character a reader cannot see', () => {
    const hidden = String.fromCodePoint(0x202e, 0x200b, 0x2066, 0xe0041, 0x1b, 0x85)
    const line = told([post('sly', 5, 'cipher', 'learning', {}, `safe${hidden} text`)]).split('\n').find((one) => one.startsWith('- #sly'))!
    expect(line).toContain('- #sly safe text (cipher on gpt-5.4')
  })

  it("keeps Josh's own words above what agents report of them", () => {
    const reported = Array.from({ length: 8 }, (_, at) => post(`heard-${at}`, at + 1, 'builder', 'josh-signal'))
    expect(told([...reported, post('said', 600, 'josh', 'josh-signal', {}, 'Ask before you deploy.')])).toContain('Ask before you deploy.')
  })

  it('keeps what you hold in it, however long ago the task was made', () => {
    const held: Entry = { ...post('mine', 3000, 'cipher', 'update'), telemetry: null, task: { state: 'claimed', held_by: 'local:user:josh+cipher' } }
    expect(brief([held], { agent: 'cipher', since: new Date(NOW.getTime() - 60_000).toISOString(), now: NOW }).tasks.map((one) => one.id)).toEqual(['mine'])
  })
})

describe('the audit as an agent reads it', () => {
  it('does not count the board\'s own tasks as posts that forgot to say who wrote them', () => {
    const task = (at: number): Entry => ({ ...post(`task-${at}`, at, 'cipher', 'update'), telemetry: null, task: { state: 'completed', held_by: null } })
    const read = audit([...[1, 2, 3, 4, 5].map((at) => post(`said-${at}`, at, 'cipher', 'update')), task(6), task(7), task(8)], { now: NOW })
    expect(read.indicators.find((one) => one.id === 'tagged-and-untagged')).toMatchObject({ right: { value: 0 }, reading: 'ok' })
  })

  it('lists a screenful of open flags, drift flags first, and says how many more there are', () => {
    const many = Array.from({ length: 50 }, (_, at) => post(`c${at}`, at + 1, 'cipher', 'critique', { target_agent: 'echo' }))
    const read = auditMarkdown(audit([...many, post('old-drift', 600, 'cipher', 'drift-flag', { target_agent: 'echo' })], { now: NOW }))
    const open = read.slice(read.indexOf('## Open flags'))
    expect(open).toContain('#old-drift')
    expect(open).toContain('31 more')
    expect(open).not.toContain('#c49 ')
  })
})
