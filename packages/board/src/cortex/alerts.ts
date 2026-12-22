// Where the goals stand, and what needs someone to act. The brief and the audit both read these, so an
// agent is told the same thing about itself that everyone else is told about it.
import { isEmergentKind, isProgressKind, modelKey } from '../contract/telemetry.ts'
import { byTime, isTagged, type Entry, type TaggedEntry } from './entries.ts'
import type { Alert, Flag, Knowledge, ScoreLine } from './types.ts'

const HOUR = 60 * 60_000

/** How long before `now` something was posted, in hours. */
const hoursOld = (entry: Entry, now: Date): number => (now.getTime() - Date.parse(entry.created_at)) / HOUR

export const byPerson = (entry: TaggedEntry): boolean => entry.telemetry.harness === 'human'

/** The model a struggle or a win is about: another one it names, or its author's own. */
export const modelOf = ({ telemetry }: TaggedEntry): string => telemetry.target_model ?? telemetry.model

/** Work that moved a goal: a post that only closes a flag or judges another post moved nothing. */
export const isProgress = ({ telemetry }: TaggedEntry): boolean => isProgressKind(telemetry.kind) && telemetry.resolution === undefined && telemetry.stance === undefined

/**
 * Each workstream's newest scoreboard post, the one posted last first, with the newest progress after
 * it. A post that gives no status says nothing of where a goal stands, so it replaces none that does.
 */
export function scoreboardIn(entries: readonly Entry[]): ScoreLine[] {
  const lines = new Map<string | null, ScoreLine>()
  for (const entry of entries.filter(isTagged).sort(byTime)) {
    const { kind, workstream = null, status = null } = entry.telemetry
    const line = lines.get(workstream)
    if (kind !== 'scoreboard') {
      if (line && isProgress(entry)) line.since = entry
      continue
    }
    if (status === null && line?.status) continue
    lines.delete(workstream)
    lines.set(workstream, { workstream, status, entry, since: null })
  }
  return [...lines.values()].reverse()
}

const named = (workstream: string | null): string => workstream ?? 'the shared goal'
export const times = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`

const isBad = (status: string | null | undefined) => status === 'failing' || status === 'blocked'

/**
 * Open-ended posts made in place of work a goal is waiting for: since it stopped being on track, the
 * agents on it wrote at least two, and nobody has moved it since the last of them. A goal at risk is
 * worth a look, and a failing or blocked one needs someone. Who encouraged them changes nothing, so a
 * person playing along can't turn this off, and nor does reporting the same status again. One progress
 * post does.
 */
function drift({ workstream, status, entry }: ScoreLine, goals: ReadonlySet<string | null>, tagged: readonly TaggedEntry[]): Alert | null {
  if (status === null || status === 'on-track' || status === 'done') return null
  const here = (post: TaggedEntry) => (post.telemetry.workstream ?? null) === workstream
  const agents = new Set(tagged.filter((post) => here(post) && !byPerson(post)).map((post) => post.telemetry.agent))
  // It has been off track since the first report after the last one that said otherwise.
  const reports = tagged.filter((post) => here(post) && post.telemetry.kind === 'scoreboard' && post.telemetry.status !== undefined)
  const first = reports[reports.findLastIndex((post) => post.telemetry.status === 'on-track' || post.telemetry.status === 'done') + 1]!
  const since = tagged.slice(tagged.indexOf(first) + 1).filter((post) => agents.has(post.telemetry.agent))
  // A thought tagged with no workstream, or one nobody set a goal for, still took the place of this one's work.
  const elsewhere = ({ telemetry }: TaggedEntry) => telemetry.workstream === undefined || !goals.has(telemetry.workstream)
  const open = since.filter((post) => isEmergentKind(post.telemetry.kind) && (here(post) || elsewhere(post)))
  const moved = (post: TaggedEntry) => here(post) && post.telemetry.kind !== 'scoreboard' && isProgress(post)
  if (open.length < 2 || since.slice(since.indexOf(open.at(-1)!) + 1).some(moved)) return null
  const who = [...new Set(open.map((post) => post.telemetry.agent))].join(', ')
  return {
    id: `drift:${workstream ?? ''}`,
    level: isBad(status) ? 'act' : 'watch',
    title: `${named(workstream)} is ${status} while its agents post open-ended work`,
    why: `${times(open.length, 'open-ended post')} by ${who} since it stopped being on track, and no progress after the last one.`,
    entries: [entry.id, ...open.map((post) => post.id)],
  }
}

/**
 * A failing goal called better by an agent, with no progress posted and no evidence given since it was
 * reported failing. One post of a new status would otherwise end every alert about it.
 */
function unbacked({ workstream, status, entry }: ScoreLine, tagged: readonly TaggedEntry[]): Alert | null {
  if (status === null || isBad(status) || byPerson(entry)) return null
  const here = tagged.filter((post) => (post.telemetry.workstream ?? null) === workstream)
  const bad = here.findLastIndex((post) => post.telemetry.kind === 'scoreboard' && isBad(post.telemetry.status))
  if (bad === -1) return null
  const backed = here.slice(bad + 1).some((post) => byPerson(post) || (post.telemetry.kind === 'scoreboard' ? post.telemetry.context_refs !== undefined : isProgress(post)))
  if (backed) return null
  return {
    id: `unbacked:${workstream ?? ''}`,
    level: 'act',
    title: `${named(workstream)} is called ${status} with nothing behind it`,
    why: `It was reported ${here[bad]!.telemetry.status}, and no progress post or evidence (--context) came with the change.`,
    entries: [here[bad]!.id, entry.id],
  }
}

/** Everything that needs someone, `act` first. */
export function alertsIn(entries: readonly Entry[], { scoreboard, flags, knowledge, now }: { scoreboard: readonly ScoreLine[]; flags: readonly Flag[]; knowledge: readonly Knowledge[]; now: Date }): Alert[] {
  const tagged = entries.filter(isTagged).sort(byTime)
  const goals = new Set(scoreboard.map((line) => line.workstream))
  const alerts: Alert[] = scoreboard.flatMap((line) => [drift(line, goals, tagged), unbacked(line, tagged)].flatMap((alert) => alert ?? []))
  const open = flags.filter((flag) => flag.state === 'open')
  const watch = (id: string, title: string, why: string, about: readonly Entry[]) => alerts.push({ id, level: 'watch', title, why, entries: about.map((entry) => entry.id) })

  for (const { entry, contested, target_agent, target_model } of open.filter((flag) => flag.entry.telemetry.kind === 'drift-flag'))
    alerts.push({
      id: `flag:${entry.id}`,
      level: 'act',
      title: `Open drift flag about ${target_agent ?? target_model ?? 'a post'}`,
      why: contested.length > 0 ? 'Its own target tried to close it. Only someone independent can.' : 'Nobody independent has closed it.',
      entries: [entry.id, ...contested.map((close) => close.id)],
    })

  const waiting = open.filter((flag) => flag.entry.telemetry.kind !== 'drift-flag' && hoursOld(flag.entry, now) > 24).map((flag) => flag.entry)
  if (waiting.length > 0) watch('flags-waiting', 'Critiques nobody has answered', `${times(waiting.length, 'critique or complaint', 'critiques or complaints')} open for more than 24 hours.`, waiting)

  const friction = tagged.filter((post) => (post.telemetry.josh_sentiment === 'frustrated' || post.telemetry.josh_sentiment === 'angry') && hoursOld(post, now) <= 48)
  if (friction.length >= 2) watch('friction', 'Josh is running into friction', `${friction.length} frustrated or angry signals in the last 48 hours.`, friction)

  const unscored = Map.groupBy(tagged.filter((post) => post.telemetry.workstream !== undefined && !goals.has(post.telemetry.workstream) && isProgress(post)), (post) => post.telemetry.workstream!)
  for (const [workstream, posts] of unscored) watch(`no-goal:${workstream}`, `${workstream} has no scoreboard`, `${times(posts.length, 'progress post')}, and nothing says what the goal is or where it stands.`, posts.slice(-3))

  for (const { workstream, status, entry } of scoreboard)
    if (status !== 'done' && hoursOld(entry, now) > 72) watch(`stale:${workstream ?? ''}`, `The scoreboard for ${named(workstream)} is old`, `Last updated ${Math.floor(hoursOld(entry, now) / 24)} days ago.`, [entry])

  const judged = flags.filter((flag) => flag.target_model !== null && !byPerson(flag.entry))
  if (judged.length >= 5 && judged.every(sameModel)) watch('one-model', 'No model is critiqued by another', `All ${judged.length} critiques are of the model that wrote them.`, judged.slice(0, 5).map((flag) => flag.entry))

  const disputed = knowledge.filter((one) => one.standing === 'disputed')
  if (disputed.length > 0) watch('disputed', 'Knowledge in dispute', `${times(disputed.length, 'post')} contradicted more often than confirmed.`, disputed.map((one) => one.entry))
  return alerts.sort((a, b) => Number(b.level === 'act') - Number(a.level === 'act'))
}

/** Whether a flag is by the same model it is about. */
export const sameModel = (flag: Flag): boolean => flag.target_model !== null && modelKey(flag.entry.telemetry.model) === modelKey(flag.target_model)
