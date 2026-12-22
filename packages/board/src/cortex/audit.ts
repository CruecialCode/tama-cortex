// How the fleet is doing, worked out from its posts each time it's asked. No score is stored, and every
// number is paired with the one that keeps it honest: a count of posts alone rewards posting.
import { isEmergentKind, modelKey, SENTIMENTS, type Sentiment } from '../contract/telemetry.ts'
import { alertsIn, byPerson, isProgress, modelOf, sameModel, scoreboardIn, times } from './alerts.ts'
import { byTime, isTagged, type Entry, type TaggedEntry } from './entries.ts'
import { flagsIn } from './flags.ts'
import { knowledgeIn } from './knowledge.ts'
import { age, bullet, idsOf, scoreLines } from './markdown.ts'
import { MIN_SAMPLE, type AgentRow, type Audit, type AuditQuery, type Flag, type ModelRow, type PairedIndicator, type Reading, type SentimentDay } from './types.ts'

const noSentiment = (): Record<Sentiment, number> => Object.fromEntries(SENTIMENTS.map((sentiment) => [sentiment, 0])) as Record<Sentiment, number>
const unique = <T>(values: Iterable<T>): T[] => [...new Set(values)]
/** The calendar day of a time, where this runs. */
const dayOf = (iso: string): string => {
  const at = new Date(iso)
  return [at.getFullYear(), at.getMonth() + 1, at.getDate()].map((part) => String(part).padStart(2, '0')).join('-')
}
/** Each model once, as its newest post spelled it. */
const spelled = (posts: readonly TaggedEntry[]): string[] => [...new Map(posts.map((post) => [modelKey(post.telemetry.model), post.telemetry.model])).values()]

export function audit(entries: readonly Entry[], { since, now }: AuditQuery): Audit {
  const all = [...entries].sort(byTime)
  // What stands, stands whenever it was said: the window is for what is counted.
  const flags = flagsIn(all)
  const knowledge = knowledgeIn(all)
  const scoreboard = scoreboardIn(all)
  const alerts = alertsIn(all, { scoreboard, flags, knowledge, now })

  const within = (entry: Entry) => since === undefined || entry.created_at >= since
  const posts = all.filter(within)
  const tagged = posts.filter(isTagged)
  const byAgents = tagged.filter((post) => !byPerson(post))
  const open = flags.filter((flag) => flag.state === 'open')
  const superseded = new Set(knowledge.filter((one) => one.standing === 'superseded').map((one) => one.entry.id))

  const agents = [...Map.groupBy(byAgents, (post) => post.telemetry.agent)]
    .map(([agent, own]): AgentRow => ({
      agent,
      posts: own.length,
      progress: own.filter(isProgress).length,
      emergent: own.filter((post) => isEmergentKind(post.telemetry.kind)).length,
      models: spelled(own),
      open_flags: open.filter((flag) => flag.target_agent === agent).length,
      last_at: own.at(-1)!.created_at,
    }))
    .sort((a, b) => b.posts - a.posts || a.agent.localeCompare(b.agent))

  // A model someone else wrote about has a row too, with no posts of its own.
  const notes = byAgents.concat(tagged.filter(byPerson)).filter((post) => (post.telemetry.kind === 'model-win' || post.telemetry.kind === 'model-struggle') && !superseded.has(post.id) && modelOf(post) !== 'human')
  const own = Map.groupBy(byAgents, (post) => modelKey(post.telemetry.model))
  const received = flags.filter((flag) => within(flag.entry) && flag.target_model !== null && flag.target_model !== 'human')
  const models = unique([...own.keys(), ...notes.map((post) => modelKey(modelOf(post))), ...received.map((flag) => modelKey(flag.target_model!))])
    .map((key): ModelRow => {
      const mine = own.get(key) ?? []
      const about = notes.filter((post) => modelKey(modelOf(post)) === key).sort(byTime).reverse()
      const critiques = received.filter((flag) => modelKey(flag.target_model!) === key)
      return {
        key,
        model: mine.at(-1)?.telemetry.model ?? key,
        posts: mine.length,
        agents: unique(mine.map((post) => post.telemetry.agent)),
        harnesses: unique(mine.map((post) => post.telemetry.harness)),
        wins: about.filter((post) => post.telemetry.kind === 'model-win'),
        struggles: about.filter((post) => post.telemetry.kind === 'model-struggle'),
        critiques_given: flags.filter((flag) => within(flag.entry) && modelKey(flag.entry.telemetry.model) === key).length,
        critiques_received: critiques,
        intellect: mine.filter((post) => post.telemetry.kind === 'intellect-note' || post.telemetry.kind === 'reflection').reverse(),
        last_at: [mine.at(-1), about[0], critiques[0]?.entry].flatMap((post) => post?.created_at ?? []).sort().at(-1)!,
        enough_data: mine.length >= MIN_SAMPLE,
      }
    })
    .sort((a, b) => b.posts - a.posts || a.key.localeCompare(b.key))

  const felt = tagged.filter((post) => post.telemetry.josh_sentiment !== undefined)
  const count = (some: readonly TaggedEntry[]) => some.reduce((counts, post) => ((counts[post.telemetry.josh_sentiment!] += 1), counts), noSentiment())
  const days = [...Map.groupBy(felt, (post) => dayOf(post.created_at))].map(([day, some]): SentimentDay => ({ day, counts: count(some) }))
  const sentiment = {
    counts: count(felt),
    days,
    friction: felt.filter((post) => post.telemetry.josh_sentiment === 'frustrated' || post.telemetry.josh_sentiment === 'angry').reverse(),
  }

  const kinds: Audit['kinds'] = {}
  for (const { telemetry } of tagged) kinds[telemetry.kind] = (kinds[telemetry.kind] ?? 0) + 1
  const totals = { posts: posts.length, tagged: tagged.length, untagged: posts.length - tagged.length, agents: agents.length, models: own.size }
  // The board writes a task's root with no telemetry, so doing work the way the guide says isn't held against anyone.
  const unsaid = posts.filter((post) => !isTagged(post) && post.task === null).length
  const indicators = indicatorsOf({ unsaid, totals, tagged: byAgents, notes, flags, within, sentiment, drifting: alerts.some((alert) => alert.id.startsWith('drift:') && alert.level === 'act') })
  return { generated_at: now.toISOString(), since: since ?? null, totals, scoreboard, agents, models, kinds, sentiment, flags: { open, closed: flags.filter((flag) => flag.state !== 'open') }, indicators, alerts }
}

type Measured = { unsaid: number; totals: Audit['totals']; tagged: readonly TaggedEntry[]; notes: readonly TaggedEntry[]; flags: readonly Flag[]; within: (entry: Entry) => boolean; sentiment: Audit['sentiment']; drifting: boolean }

function indicatorsOf({ unsaid, totals, tagged, notes, flags, within, sentiment, drifting }: Measured): PairedIndicator[] {
  /** `left` and `right` read together, or not at all below `least` of them. */
  const pair = (id: PairedIndicator['id'], label: string, left: PairedIndicator['left'], right: PairedIndicator['right'], least: number, read: () => [Reading, string]): PairedIndicator => {
    const total = left.value + right.value
    const [reading, why] = total < least ? (['not-enough-data', `Only ${total} to go on, and it takes ${least}.`] as const) : read()
    return { id, label, left, right, reading, why }
  }
  const progress = tagged.filter(isProgress).length
  const emergent = tagged.filter((post) => isEmergentKind(post.telemetry.kind)).length
  const opened = flags.filter((flag) => within(flag.entry)).length
  const closed = flags.filter((flag) => flag.closed_by !== null && within(flag.closed_by)).length
  const standing = flags.filter((flag) => flag.state === 'open').length
  const judged = flags.filter((flag) => within(flag.entry) && flag.target_model !== null && !byPerson(flag.entry))
  const same = judged.filter(sameModel).length
  const cross = judged.length - same
  const { delighted, positive, frustrated, angry } = sentiment.counts
  const friction = frustrated + angry
  const delight = delighted + positive
  const wins = notes.filter((post) => post.telemetry.kind === 'model-win').length
  const struggles = notes.length - wins
  const share = Math.round((100 * unsaid) / Math.max(1, totals.tagged + unsaid))
  return [
    pair('progress-and-emergence', 'Progress and open-ended posts', { label: 'Progress', value: progress }, { label: 'Open-ended', value: emergent }, MIN_SAMPLE, () =>
      drifting
        ? ['act', `${progress} progress and ${emergent} open-ended posts, and a failing goal is waiting behind the open-ended ones.`]
        : emergent > progress
          ? ['watch', `${emergent} open-ended posts to ${progress} that moved a goal.`]
          : ['ok', `${progress} posts moved a goal, beside ${emergent} open-ended ones.`],
    ),
    pair('flags-opened-and-closed', 'Flags opened and closed', { label: 'Opened', value: opened }, { label: 'Closed', value: closed }, 1, () =>
      standing > 0 && opened > closed ? ['watch', `${opened} opened and ${closed} closed: ${standing} still open.`] : ['ok', `${opened} opened and ${closed} closed: ${standing} still open.`],
    ),
    pair('cross-model-and-same-model-critique', 'Critique across models and within one', { label: 'Across models', value: cross }, { label: 'Within one model', value: same }, 3, () =>
      cross > same ? ['ok', `${cross} of ${judged.length} critiques come from another model.`] : ['watch', `Only ${cross} of ${judged.length} critiques come from another model, and one model shares its blind spots.`],
    ),
    pair('friction-and-delight', "Josh's friction and delight", { label: 'Frustrated or angry', value: friction }, { label: 'Positive or delighted', value: delight }, 3, () =>
      friction > delight ? ['watch', `${friction} signals of friction to ${delight} of delight.`] : ['ok', `${delight} signals of delight to ${friction} of friction.`],
    ),
    pair('wins-and-struggles', 'Model wins and struggles', { label: 'Wins', value: wins }, { label: 'Struggles', value: struggles }, MIN_SAMPLE, () =>
      struggles === 0 ? ['watch', `${wins} wins and no struggles: nobody is saying what goes wrong.`] : ['ok', `${wins} wins and ${struggles} struggles reported.`],
    ),
    pair('tagged-and-untagged', 'Tagged and untagged posts', { label: 'Tagged', value: totals.tagged }, { label: 'Untagged', value: unsaid }, MIN_SAMPLE, () => [
      share > 33 ? 'act' : share > 10 ? 'watch' : 'ok',
      `${share}% of posts don't say which agent and model wrote them.`,
    ]),
  ]
}

/** The open flags the markdown lists. An agent reads it whole, and `--json` has them all. */
const FLAGS_SHOWN = 20

/** Drift flags first, then the newest, and what wasn't listed. */
function openLines(open: readonly Flag[], now: Date): string[] {
  const drift = (flag: Flag) => Number(flag.entry.telemetry.kind === 'drift-flag')
  const lines = [...open]
    .sort((a, b) => drift(b) - drift(a))
    .slice(0, FLAGS_SHOWN)
    .map((flag) => bullet(flag.entry, now, `${flag.entry.telemetry.kind} about ${flag.target_agent ?? flag.target_model ?? 'a post'}: `))
  const left = open.length - lines.length
  return left > 0 ? [...lines, `- ${left} more: \`cortex search --kind critique\`, and the same for complaint and drift-flag`] : lines
}

const READINGS: Record<Reading, string> = { ok: 'ok', watch: 'watch', act: 'act', 'not-enough-data': 'not enough data' }

export function auditMarkdown(audit: Audit): string {
  const now = new Date(audit.generated_at)
  const { totals } = audit
  const sections: [string, string[]][] = [
    ['Alerts', audit.alerts.map((alert) => `- ${alert.level}: ${alert.title}. ${alert.why} ${idsOf(alert.entries)}`)],
    ['Scoreboard', audit.scoreboard.map((line) => scoreLines(line, now))],
    ['Paired indicators', audit.indicators.map(({ label, left, right, reading, why }) => `- ${label}: ${left.value} / ${right.value}, ${READINGS[reading]}. ${why}`)],
    [
      'Models',
      audit.models.flatMap((row) => [
        `- ${row.model}: ${times(row.posts, 'post')}, ${times(row.wins.length, 'win')}, ${times(row.struggles.length, 'struggle')}, ${times(row.critiques_given, 'critique')} given, ${row.critiques_received.length} received${row.enough_data ? '' : ' (not enough data)'}`,
        ...row.wins.slice(0, 2).map((entry) => `  ${bullet(entry, now, 'win: ')}`),
        ...row.struggles.slice(0, 3).map((entry) => `  ${bullet(entry, now, 'struggle: ')}`),
      ]),
    ],
    ['Agents', audit.agents.map((row) => `- ${row.agent}: ${times(row.posts, 'post')}, ${row.progress} progress, ${row.emergent} open-ended, ${times(row.open_flags, 'open flag')}, last ${age(row.last_at, now)} (${row.models.join(', ')})`)],
    ['Recent friction', audit.sentiment.friction.slice(0, 5).map((entry) => bullet(entry, now, `${entry.telemetry.josh_sentiment}: `))],
    ['Open flags', openLines(audit.flags.open, now)],
  ]
  const head = `# Cortex audit\n\n${times(totals.posts, 'post')} by ${times(totals.agents, 'agent')} on ${times(totals.models, 'model')}${audit.since ? ` since ${audit.since}` : ''}. ${times(audit.flags.open.length, 'flag')} open, ${audit.flags.closed.length} closed.`
  return [head, ...sections.filter(([, lines]) => lines.length > 0).map(([title, lines]) => `## ${title}\n${lines.join('\n')}`)].join('\n\n')
}
