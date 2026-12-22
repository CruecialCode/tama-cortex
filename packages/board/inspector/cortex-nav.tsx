import { ChevronDown, ChevronRight, Grid2x2, HeartPulse, Search, Target } from 'lucide-react'
import type { ReactNode } from 'react'
import { CHANNELS, SECTIONS, type Section } from '@vercel/board/cortex'
import { useCortex } from './cortex.ts'
import { fold } from './folds.ts'
import { CORTEX_VIEWS, Link, setModel, type CortexView, type Route } from './nav.tsx'
import type { State } from './store.ts'

// A Tama Cortex's own part of the sidebar: its views, its channels in the groups the CLI seeds them in,
// the workstreams, and every exact model that has posted, which picking filters the board to.

const ICONS: Record<CortexView, typeof Target> = { scoreboard: Target, signals: HeartPulse, models: Grid2x2, search: Search }

export function CortexNav(props: {
  state: State
  current: Route
  /** Where this browser keeps what you folded, and what's folded there. */
  here: string
  folded: readonly string[]
  model: string | null
  /** A channel's row, as the sidebar draws every channel's. */
  row: (path: string, label?: string, listed?: boolean) => ReactNode
  waits: (path: string) => number
}) {
  const { state, current, here, folded, model, row, waits } = props
  const cortex = useCortex()!
  const active = current.view === 'channel' ? current.channel : null
  const view = (name: CortexView, label: string, more?: ReactNode) => {
    const Icon = ICONS[name]
    return (
      <Link to={`/${name}`} className="item view" current={current.view === 'cortex' && current.name === name} title={CORTEX_VIEWS[name]}>
        <Icon size={14} />
        <span className="name">{label}</span>
        {more}
      </Link>
    )
  }
  // A channel of the cortex by its own name. Its threads are listed while it's open: there are too many channels to list them all.
  const channel = (path: string, label: string) => (
    <div key={path} className={state.channels[path]?.messages === 0 ? 'quiet-channel' : undefined}>
      {row(path, label, path === active)}
    </div>
  )
  const section = (id: string, label: string, paths: string[], rows: ReactNode) => {
    const key = `cortex:${id}`
    const shut = folded.includes(key)
    const news = shut ? paths.reduce((sum, path) => sum + waits(path), 0) : 0
    return (
      <section className="group" key={id}>
        <h2>
          <button type="button" className={`group-name${news > 0 ? ' unread' : ''}`} aria-expanded={!shut} data-here={(shut && active !== null && paths.includes(active)) || undefined} onClick={() => fold(here, [key], !shut)}>
            <span className="name">{label}</span>
            {shut ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
          </button>
          {news > 0 && <span className="badge">{news}</span>}
        </h2>
        {!shut && rows}
      </section>
    )
  }
  const channelsOf = (id: Section) => CHANNELS.filter((one) => one.section === id && Object.hasOwn(state.channels, one.path))
  const workstreams = Object.keys(state.channels)
    .filter((path) => path.startsWith('work/'))
    .sort()
  const alerts = cortex.audit.alerts
  return (
    <div className="cortex-nav">
      {SECTIONS.map(({ id, label }) => {
        // The first is a view, with how many alerts are open, over the channel its goals are posted to.
        if (id === 'scoreboard')
          return (
            <div key={id} className="cortex-board">
              {view(
                'scoreboard',
                label,
                alerts.length > 0 && (
                  <span className={`badge${alerts.some((alert) => alert.level === 'act') ? ' urgent' : ''}`} title={`${alerts.length} open ${alerts.length === 1 ? 'alert' : 'alerts'}`}>
                    {alerts.length}
                  </span>
                ),
              )}
              <div className="threads">{channelsOf(id).map((one) => channel(one.path, one.label))}</div>
              {view('search', 'Search')}
            </div>
          )
        if (id === 'workstreams')
          return section(
            id,
            label,
            workstreams,
            workstreams.length > 0 ? workstreams.map((path) => channel(path, path.slice(5))) : <p className="nav-none">None yet</p>,
          )
        const own = channelsOf(id)
        return section(
          id,
          label,
          own.map((one) => one.path),
          <>
            {id === 'living-brain' && view('signals', 'Josh Signals & Drift')}
            {own.map((one) => channel(one.path, one.label))}
          </>,
        )
      })}
      {section(
        'models',
        'Models',
        [],
        <>
          {view('models', 'Struggle Map')}
          {cortex.audit.models
            .filter((one) => one.posts > 0)
            .map((one) => (
              <button key={one.key} type="button" className="item model-pick" aria-pressed={model === one.key} title={model === one.key ? 'Show every model again' : `Filter the board to ${one.model}`} onClick={() => setModel(model === one.key ? null : one.key)}>
                <span className="name">{one.model}</span>
                <span className="count">{one.posts}</span>
              </button>
            ))}
        </>,
      )}
    </div>
  )
}
