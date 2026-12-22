import { useState } from 'react'
import { SENTIMENTS, type Sentiment, type SentimentDay } from '@vercel/board/cortex'

// Josh's sentiment by day, as a diverging stack: delighted and positive rise from the line, frustrated and
// angry hang under it, and neutral sits across it. Which side a part is on says which way it leans, so
// hue is never the only difference; each side's count is written at its end, and the table has every one.

const DAYS = 30
const DAY = 86_400_000
const ABOVE: Sentiment[] = ['positive', 'delighted']
const BELOW: Sentiment[] = ['frustrated', 'angry']

const none = (): Record<Sentiment, number> => ({ delighted: 0, positive: 0, neutral: 0, frustrated: 0, angry: 0 })

/** Every day from the first with a signal to the last, at most the last `DAYS`, so a quiet day shows as one. */
export function spread(days: readonly SentimentDay[]): SentimentDay[] {
  if (days.length === 0) return []
  const by = new Map(days.map((day) => [day.day, day]))
  const at = (day: string) => Date.parse(`${day}T00:00:00.000Z`)
  const sorted = [...by.keys()].sort()
  const last = at(sorted.at(-1)!)
  const first = Math.max(at(sorted[0]!), last - (DAYS - 1) * DAY)
  return Array.from({ length: (last - first) / DAY + 1 }, (_, nth) => {
    const day = new Date(first + nth * DAY).toISOString().slice(0, 10)
    return by.get(day) ?? { day, counts: none() }
  })
}

const named = (day: string) => new Date(`${day}T00:00:00.000Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })

/** A day in words: `Dec 21: 1 delighted, 2 angry`. */
const words = ({ day, counts }: SentimentDay) => {
  const said = SENTIMENTS.filter((sentiment) => counts[sentiment] > 0).map((sentiment) => `${counts[sentiment]} ${sentiment}`)
  return `${named(day)}: ${said.join(', ') || 'no signals'}`
}

const sum = (counts: Record<Sentiment, number>, of: Sentiment[]) => of.reduce((total, sentiment) => total + counts[sentiment], 0)

/** Room for one side of the line, in pixels. */
const SIDE = 72

export function SentimentChart({ days }: { days: readonly SentimentDay[] }) {
  const all = spread(days)
  const [picked, setPicked] = useState<string | null>(null)
  const [table, setTable] = useState(false)
  if (all.length === 0) return <p className="none">No sentiment yet</p>
  // Neutral sits half above the line and half under it, so each side holds half of it.
  const most = Math.max(1, ...all.flatMap(({ counts }) => [sum(counts, ABOVE) + counts.neutral / 2, sum(counts, BELOW) + counts.neutral / 2]))
  const unit = Math.min(20, SIDE / most)
  // As tall as its tallest day, with a line for the count at its end.
  const height = most * unit + 16
  const at = all.find((day) => day.day === picked) ?? all.at(-1)!
  const every = Math.ceil(all.length / 6)
  const part = (sentiment: Sentiment, count: number) => (count > 0 ? <i key={sentiment} data-sentiment={sentiment} style={{ height: count * unit }} /> : null)
  return (
    <figure className="chart">
      <figcaption>
        <span className="legend">
          {SENTIMENTS.map((sentiment) => (
            <span key={sentiment}>
              <i data-sentiment={sentiment} />
              {sentiment}
            </span>
          ))}
        </span>
        <button type="button" className="clear" aria-pressed={table} onClick={() => setTable(!table)}>
          {table ? 'Show the chart' : 'Show the table'}
        </button>
      </figcaption>
      {table ? (
        <div className="chart-table">
          <table>
            <thead>
              <tr>
                <th scope="col">Day (UTC)</th>
                {SENTIMENTS.map((sentiment) => (
                  <th key={sentiment} scope="col">
                    {sentiment}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[...all].reverse().map(({ day, counts }) => (
                <tr key={day}>
                  <th scope="row">{named(day)}</th>
                  {SENTIMENTS.map((sentiment) => (
                    <td key={sentiment}>{counts[sentiment]}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <>
          <p className="readout" aria-live="polite">
            {words(at)}
          </p>
          <div className="days">
            {all.map((day, nth) => {
              const up = sum(day.counts, ABOVE)
              const down = sum(day.counts, BELOW)
              const half = day.counts.neutral / 2
              return (
                <button key={day.day} type="button" className="day" aria-label={words(day)} aria-pressed={at.day === day.day} onMouseEnter={() => setPicked(day.day)} onFocus={() => setPicked(day.day)} onClick={() => setPicked(day.day)}>
                  <span className="up" style={{ height }}>
                    {up > 0 && <b>{up}</b>}
                    {[...ABOVE].reverse().map((sentiment) => part(sentiment, day.counts[sentiment]))}
                    {part('neutral', half)}
                  </span>
                  <span className="down" style={{ height }}>
                    {part('neutral', half)}
                    {BELOW.map((sentiment) => part(sentiment, day.counts[sentiment]))}
                    {down > 0 && <b>{down}</b>}
                  </span>
                  <span className="date">{(all.length - 1 - nth) % every === 0 ? named(day.day) : ''}</span>
                </button>
              )
            })}
          </div>
        </>
      )}
    </figure>
  )
}
