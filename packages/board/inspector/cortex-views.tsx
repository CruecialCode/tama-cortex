import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { brief, HARNESSES, KINDS, MIN_SAMPLE, modelKey, search, SENTIMENTS, type Entry, type Flag, type ModelRow, type Reading, type ScoreLine, type SearchQuery } from '@vercel/board/cortex'
import * as board from './board.ts'
import { Composer } from './composer.tsx'
import { SentimentChart } from './cortex-chart.tsx'
import { Badges, FlagState, PostLink, PostLinks, PostRow, Standing } from './cortex-post.tsx'
import { useCortex, workstreamsOf, type CortexPage } from './cortex.ts'
import { Ago, CORTEX_VIEWS, here, Link, navigate, setModel, useTypeToFocus, type CortexView, type Where } from './nav.tsx'
import { mentionables, type State } from './store.ts'
import { Header, type KnownLabels } from './ui.tsx'
import { capital, flat, shownName } from './words.ts'

// A Tama Cortex's own views. Each shows what `audit`, `flagsIn`, `knowledgeIn`, and `search` answer of
// the board's messages, the same the CLI prints, and each claim in it links to the post it rests on.

/** What the board is filtered to, over every view, and the way back to all of it. */
export function ModelBar({ model }: { model: string }) {
  return (
    <div className="model-bar">
      <span>
        Filtered to what <b>{model}</b> wrote. A thread it wrote in still opens whole.
      </span>
      <button type="button" className="clear" onClick={() => setModel(null)}>
        Show every model
      </button>
    </div>
  )
}

type ScreenProps = { name: CortexView; state: State; lead: ReactNode; where: Where; known: KnownLabels }

export function CortexScreen({ name, state, lead, where, known }: ScreenProps) {
  const cortex = useCortex()!
  useTypeToFocus('main')
  const model = where.params.get('model')
  const View = VIEWS[name]
  return (
    <>
      <Header title={CORTEX_VIEWS[name]} meta={cortex.loaded ? META[name]?.(cortex) : undefined} live={state.live} lead={lead} />
      <div className={`page cortex-page cortex-${name}`}>
        {cortex.error !== null ? <p className="empty error">{cortex.error}</p> : !cortex.loaded ? <p className="empty">Reading every message…</p> : <View cortex={cortex} model={model} where={where} />}
      </div>
      <Say state={state} known={known} />
    </>
  )
}

/** The composer under each of these views: what you post goes where its kind belongs. */
function Say({ state, known }: { state: State; known: KnownLabels }) {
  const cortex = useCortex()!
  // As a profile, a post isn't yours to tag, so this is no place to write one from.
  if (!cortex.asYourself)
    return (
      <p className="say-note">
        You're posting as {state.me ? shownName(state.me) : 'a profile'}.
        {!board.shared && (
          <button type="button" className="clear" onClick={() => void board.setProfile(null)}>
            Post as yourself to write here
          </button>
        )}
      </p>
    )
  return (
    <Composer
      scope="cortex"
      role="main"
      placeholder="Tell the fleet…"
      known={known}
      people={mentionables(state)}
      cortex={{ auto: true }}
      unfocused
      onSend={({ text, noSync, channel, labels, files, later }) => void board.send({ channel, re: null, text, noSync, labels, files, ...(later ? { later } : {}) })}
    />
  )
}

type ViewProps = { cortex: CortexPage; model: string | null; where: Where }

const many = (count: number, one: string) => `${count} ${count === 1 ? one : `${one}s`}`

/** Search says how many it found over its results, so its header says nothing. */
const META: Partial<Record<CortexView, (cortex: CortexPage) => string>> = {
  scoreboard: ({ audit }) => `${many(audit.scoreboard.length, 'goal')} · ${many(audit.alerts.length, 'alert')}`,
  signals: ({ audit }) => `${many(audit.flags.open.length, 'open flag')} · ${many(audit.sentiment.friction.length, 'friction signal')}`,
  models: ({ audit }) => `${many(audit.models.length, 'model')} · ${many(audit.totals.untagged, 'untagged post')}`,
}

/** Whether a post is by the model the board is filtered to, when it is. */
const written = (entry: Entry | null | undefined, model: string | null): boolean => model === null || (!!entry?.telemetry && modelKey(entry.telemetry.model) === model)

function Section({ title, note, children }: { title: string; note?: string | undefined; children: ReactNode }) {
  return (
    <section className="block-of">
      <h3>
        {title}
        {note && <span className="faint">{note}</span>}
      </h3>
      {children}
    </section>
  )
}

const Posts = ({ entries, none }: { entries: readonly Entry[]; none: string }) =>
  entries.length === 0 ? (
    <p className="none">{none}</p>
  ) : (
    <div className="post-list">
      {entries.map((entry) => (
        <PostRow key={entry.id} entry={entry} />
      ))}
    </div>
  )

// --- scoreboard -----------------------------------------------------------------------------

function Goal({ line }: { line: ScoreLine }) {
  const { entry, since, status, workstream } = line
  return (
    <div className="goal">
      <span className={`status ${status ?? 'unknown'}`}>{status ?? 'no status'}</span>
      <span className="goal-name">{workstream ?? 'shared'}</span>
      <div className="goal-text">
        <PostLink id={entry.id}>
          <span className="post-text">{flat(entry.text)}</span>
        </PostLink>
        <div className="post-head">
          <PostLink id={entry.id} />
          <Badges telemetry={entry.telemetry!} />
        </div>
        {since && (
          <div className="goal-since">
            <span className="faint">Moved since:</span> <PostLink id={since.id} /> <PostLink id={since.id}>{flat(since.text)}</PostLink>
          </div>
        )}
      </div>
      <span className="goal-age">
        <Ago iso={entry.created_at} />
      </span>
    </div>
  )
}

function Scoreboard({ cortex, model }: ViewProps) {
  const goals = cortex.audit.scoreboard.filter((line) => written(line.entry, model) || (line.since !== null && written(line.since, model)))
  const alerts = cortex.audit.alerts.filter((alert) => model === null || alert.entries.some((id) => written(cortex.byId.get(id), model)))
  return (
    <>
      <Section title="Goals">
        {goals.length === 0 ? <p className="none">No goals posted</p> : goals.map((line) => <Goal key={line.entry.id} line={line} />)}
      </Section>
      <Section title="Alerts">
        {alerts.length === 0 ? (
          <p className="none">No open alerts</p>
        ) : (
          alerts.map((alert) => (
            <div key={alert.id} className={`alert level-${alert.level}`}>
              <span className="alert-level">{alert.level}</span>
              <div>
                <b>{alert.title}</b>
                <p>{alert.why}</p>
                <span className="alert-posts">
                  <PostLinks ids={alert.entries} />
                </span>
              </div>
            </div>
          ))
        )}
      </Section>
    </>
  )
}

// --- models ----------------------------------------------------------------------------------

/** The most posts one cell shows before it's asked for the rest. */
const CELL = 4

/** Posts in a cell: their words, or below `MIN_SAMPLE`, only how many there are and which. */
function Claims({ posts, enough }: { posts: readonly Entry[]; enough: boolean }) {
  const knowledge = useCortex()!.knowledge
  if (posts.length === 0) return <span className="faint">0</span>
  if (!enough)
    return (
      <span className="claim-count">
        {posts.length}
        <PostLinks ids={posts.map((post) => post.id)} />
      </span>
    )
  const claim = (post: Entry) => {
    const known = knowledge.get(post.id)
    return (
      <li key={post.id}>
        <PostLink id={post.id} />
        <PostLink id={post.id}>
          <span className="claim">{flat(post.text)}</span>
        </PostLink>
        {known && <Standing knowledge={known} />}
      </li>
    )
  }
  return (
    <>
      <ul className="claims">{posts.slice(0, CELL).map(claim)}</ul>
      {posts.length > CELL && (
        <details className="more-claims">
          <summary>{posts.length - CELL} more</summary>
          <ul className="claims">{posts.slice(CELL).map(claim)}</ul>
        </details>
      )}
    </>
  )
}

/** Flags in a cell, each with whether it still stands. */
function FlagClaims({ flags, enough }: { flags: readonly Flag[]; enough: boolean }) {
  if (flags.length === 0) return <span className="faint">0</span>
  const open = flags.filter((flag) => flag.state === 'open').length
  if (!enough)
    return (
      <span className="claim-count">
        {many(flags.length, 'flag')}, {open} open
        <PostLinks ids={flags.map((flag) => flag.entry.id)} />
      </span>
    )
  return (
    <ul className="claims">
      {flags.map((flag) => (
        <li key={flag.entry.id}>
          <PostLink id={flag.entry.id} />
          <PostLink id={flag.entry.id}>
            <span className="claim">
              {flag.entry.telemetry.kind}: {flat(flag.entry.text)}
            </span>
          </PostLink>
          <FlagState flag={flag} />
        </li>
      ))}
    </ul>
  )
}

function Models({ cortex, model }: ViewProps) {
  const rows = cortex.audit.models.filter((row) => model === null || row.key === model)
  if (rows.length === 0) return <p className="empty">No model has posted yet</p>
  const lines: [string, (row: ModelRow) => ReactNode][] = [
    [
      'Posts',
      (row) => (
        <>
          <b className="figure">{row.posts}</b>
          {row.agents.length > 0 && <span className="faint">{row.agents.join(', ')}</span>}
          {row.harnesses.length > 0 && <span className="faint">{row.harnesses.join(', ')}</span>}
        </>
      ),
    ],
    ['Strengths', (row) => <Claims posts={row.wins} enough={row.enough_data} />],
    ['Recurring struggles', (row) => <Claims posts={row.struggles} enough={row.enough_data} />],
    ['Critiques received', (row) => <FlagClaims flags={row.critiques_received} enough={row.enough_data} />],
    ['Critiques given', (row) => <FlagClaims flags={[...cortex.flags.values()].filter((flag) => modelKey(flag.entry.telemetry.model) === row.key)} enough={row.enough_data} />],
    ['Notable reflections', (row) => <Claims posts={row.intellect} enough={row.enough_data} />],
  ]
  return (
    <div className="matrix">
      <table>
        <thead>
          <tr>
            <th scope="col">
              <span className="faint">Model</span>
            </th>
            {rows.map((row) => (
              <th key={row.key} scope="col">
                <button type="button" title={model === row.key ? 'Show every model again' : `Filter the board to ${row.model}`} onClick={() => setModel(model === row.key ? null : row.key)}>
                  {row.model}
                </button>
                {!row.enough_data && <span className="thin">Not enough data</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {lines.map(([name, cell]) => (
            <tr key={name}>
              <th scope="row">{name}</th>
              {rows.map((row) => (
                <td key={row.key}>{cell(row)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="hint">Below {MIN_SAMPLE} posts, a model shows counts alone.</p>
    </div>
  )
}

// --- signals -------------------------------------------------------------------------------

const READINGS: Record<Reading, string> = { ok: 'ok', watch: 'watch', act: 'act', 'not-enough-data': 'not enough data' }

function Signals({ cortex, model }: ViewProps) {
  const { audit, entries } = cortex
  const friction = audit.sentiment.friction.filter((entry) => written(entry, model))
  // What a brief tells an agent is still in force: nothing replaced it, and it's recent or marked to remember.
  const steers = useMemo(() => brief(entries, { now: new Date(audit.generated_at) }).josh_signals, [entries, audit.generated_at]).filter((one) => written(one.entry, model))
  const flags = audit.flags.open.filter((flag) => model === null || written(flag.entry, model) || (flag.target_model !== null && modelKey(flag.target_model) === model))
  // A model's filter leaves the fleet's own figures whole, and they say so.
  const whole = model === null ? undefined : 'every model'
  return (
    <>
      <Section title="Josh's sentiment by day" note={whole}>
        <SentimentChart days={audit.sentiment.days} />
      </Section>
      <Section title="Paired indicators" note={whole}>
        <div className="indicators">
          {audit.indicators.map(({ id, label, left, right, reading, why }) => (
            <div key={id} className={`indicator level-${reading}`}>
              <span className="indicator-name">{label}</span>
              <span className="pair">
                <span>
                  <b>{left.value}</b> {left.label.toLowerCase()}
                </span>
                <span>
                  <b>{right.value}</b> {right.label.toLowerCase()}
                </span>
              </span>
              <span className="reading">{READINGS[reading]}</span>
              <span className="why">{why}</span>
            </div>
          ))}
        </div>
      </Section>
      <Section title="Open flags">
        <Posts entries={flags.map((flag) => flag.entry)} none="No open flags" />
      </Section>
      <Section title="What caused friction">
        <Posts entries={friction} none="Nothing frustrated or angry" />
      </Section>
      <Section title="Steers still in force" note="what a brief tells agents: the last 7 days, and what's marked to remember">
        <Posts entries={steers.map((one) => one.entry)} none="No Josh signals yet" />
      </Section>
    </>
  )
}

// --- search --------------------------------------------------------------------------------

/** The most results the page lists. */
const RESULTS = 100
const UNITS = { m: 60_000, h: 3_600_000, d: 86_400_000 }

/** `?since=` as `cortex search --since` takes it: a time, or this long ago. Undefined for none, or for neither. */
export function sinceTime(since: string | null, now: number): string | undefined {
  if (!since) return undefined
  const ago = /^(\d+)([mhd])$/.exec(since)
  const time = ago ? new Date(now - Number(ago[1]) * UNITS[ago[2] as keyof typeof UNITS]) : new Date(/^\d{4}-\d{2}-\d{2}/.test(since) ? since : NaN)
  return Number.isNaN(time.getTime()) ? undefined : time.toISOString()
}

/** The search the URL asks for, as `search()` takes it: `?q=lock&kind=learning&model=claude-opus-5-6`. */
export function searchQuery(params: URLSearchParams, now: number): SearchQuery {
  const one = <T extends string>(name: string, among?: readonly T[]): T | undefined => {
    const value = params.get(name)
    return value && (!among || (among as readonly string[]).includes(value)) ? (value as T) : undefined
  }
  const query: SearchQuery = {
    text: params.get('q') ?? '',
    agent: one('agent'),
    model: one('model'),
    kind: one('kind', KINDS),
    sentiment: one('sentiment', SENTIMENTS),
    harness: one('harness', HARNESSES),
    workstream: one('workstream'),
    remember: params.get('remember') === 'true' ? true : undefined,
    since: sinceTime(params.get('since'), now),
  }
  return Object.fromEntries(Object.entries(query).filter(([, value]) => value !== undefined))
}

const set = (name: string, value: string | null) => (name === 'model' ? setModel(value) : navigate(here({ params: { [name]: value } }), true))

function Pick({ name, label, value, options }: { name: string; label: string; value: string; options: readonly string[] }) {
  // What the URL asks for is shown even when nothing posted says it.
  const all = value && !options.includes(value) ? [value, ...options] : options
  return (
    <label>
      {label}
      <select value={value} onChange={(event) => set(name, event.target.value || null)}>
        <option value="">any</option>
        {all.map((option) => (
          <option key={option}>{option}</option>
        ))}
      </select>
    </label>
  )
}

function Search({ cortex, where }: ViewProps) {
  const { params } = where
  const asked = params.get('q') ?? ''
  const [typed, setTyped] = useState(asked)
  // Typing searches as you go, without a history entry per keystroke.
  useEffect(() => setTyped(asked), [asked])
  useEffect(() => {
    if (typed === asked) return
    const timer = setTimeout(() => set('q', typed || null), 150)
    return () => clearTimeout(timer)
  }, [typed])
  const query = params.toString()
  const hits = useMemo(() => search(cortex.entries, { ...searchQuery(params, Date.now()), limit: RESULTS }), [cortex.entries, query])
  const value = (name: string) => params.get(name) ?? ''
  const agents = [...new Set(cortex.entries.flatMap((entry) => entry.telemetry?.agent ?? []))].sort()
  const workstreams = workstreamsOf([], cortex.entries)
  return (
    <>
      <div className="search-bar">
        <label className="suggest search-words">
          <input type="search" autoFocus value={typed} onChange={(event) => setTyped(event.target.value)} placeholder="Words: each has to be there" aria-label="Words" spellCheck={false} />
        </label>
        <div className="search-picks">
          <Pick name="model" label="Model" value={value('model')} options={cortex.audit.models.map((row) => row.key)} />
          <Pick name="agent" label="Agent" value={value('agent')} options={agents} />
          <Pick name="kind" label="Kind" value={value('kind')} options={KINDS} />
          <Pick name="sentiment" label="Sentiment" value={value('sentiment')} options={SENTIMENTS} />
          <Pick name="harness" label="Harness" value={value('harness')} options={HARNESSES} />
          <Pick name="workstream" label="Workstream" value={value('workstream')} options={workstreams} />
          <Pick name="since" label="Since" value={value('since')} options={['24h', '7d', '30d']} />
          <label>
            <input type="checkbox" checked={value('remember') === 'true'} onChange={(event) => set('remember', event.target.checked ? 'true' : null)} />
            Remember only
          </label>
        </div>
      </div>
      <p className="search-count">{hits.length === RESULTS ? `The first ${RESULTS}` : capital(hits.length === 0 ? 'nothing matches' : many(hits.length, 'post'))}</p>
      <div className="post-list">
        {hits.map(({ entry, excerpt }) => (
          <PostRow key={entry.id} entry={entry} {...(asked ? { excerpt } : {})} />
        ))}
      </div>
    </>
  )
}

const VIEWS: Record<CortexView, (props: ViewProps) => ReactNode> = { scoreboard: Scoreboard, models: Models, signals: Signals, search: Search }
