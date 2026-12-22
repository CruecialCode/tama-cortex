// The task bus: the five tables a fleet coordinates by, read off the one log each time, so none can fall
// behind it. Announce and notes are posts. Assign, subtasks, and landed are the board's own tasks.
import type { MessageView } from '../api/routes.ts'
import type { TaskState } from '../contract/schemas.ts'
import type { Kind } from '../contract/telemetry.ts'
import { scoreboardIn } from './alerts.ts'
import { byTime, type Entry } from './entries.ts'
import { knowledgeIn } from './knowledge.ts'
import { bullet, oneLine, scoreLines } from './markdown.ts'
import { workChannel } from './taxonomy.ts'
import type { Knowledge, ScoreLine } from './types.ts'

/** The longest the bus's markdown gets, in characters. */
export const BUS_MAX = 4_000

/** What the bus reads of a task: its root message, as `tasks.list` answers it. */
export type TaskRoot = Pick<MessageView, 'id' | 'channel' | 'text' | 'version' | 'by' | 'deleted' | 'task'>

export type BusTask = {
  id: string
  channel: string
  text: string
  /** As it stands at `generated_at`: a claim whose lease ran out is over, so its task is `ready`. */
  state: TaskState
  holder: string | null
  /** When the holder's lease runs out. */
  until: string | null
  /** The one agent it is kept for. */
  for: string | null
  /** Why nobody can claim it: what blocked or failed it, or the tasks it waits for. */
  why: string | null
  result: string | null
  /** The evidence its thread's posts cite, newest first: where it landed. */
  refs: string[]
}

export type Bus = {
  generated_at: string
  workstream: string | null
  announce: { goals: ScoreLine[]; decisions: Knowledge[] }
  assign: BusTask[]
  /** Newest first. */
  notes: Entry[]
  subtasks: BusTask[]
  /** Open, or failed, and not there to claim: shown so none drops out of sight. */
  unclaimable: BusTask[]
  /** Newest first. */
  landed: BusTask[]
}

const NOTES: readonly Kind[] = ['update', 'handoff', 'learning', 'question']
const profile = (actor: string): string => actor.split('+').at(-1)!
/** A task no one holds comes after every one that is held. */
const leaseEnd = (row: BusTask): number => (row.until === null ? Number.MAX_SAFE_INTEGER : Date.parse(row.until))
const byId = (a: BusTask, b: BusTask): number => a.id.localeCompare(b.id, 'en', { numeric: true })

export function bus(entries: readonly Entry[], tasks: readonly TaskRoot[], { workstream, now }: { workstream?: string; now: Date }): Bus {
  const all = [...entries].sort(byTime)
  const newest = [...all].reverse()
  const inStream = (entry: Entry) => workstream === undefined || entry.telemetry?.workstream === workstream || entry.channel === workChannel(workstream)

  const posted = new Map(all.map((entry) => [entry.id, entry]))
  const scoped = tasks
    .filter((root) => !root.deleted && root.task !== undefined)
    .filter((root) => workstream === undefined || root.channel === workChannel(workstream) || posted.get(root.id)?.telemetry?.workstream === workstream)
  const taskIds = new Set(scoped.map((root) => root.id))

  const cited = (thread: string) => [...new Set(newest.filter((entry) => entry.thread === thread).flatMap((entry) => entry.telemetry?.context_refs ?? []))].slice(0, 10)
  const versions = new Map(scoped.map((root) => [root.id, root.version]))
  const rows: BusTask[] = scoped.map(({ id, channel, text, task }) => {
    const { claim, needs, blocked, reason, result } = task!
    const state = task!.state === 'claimed' && claim !== null && Date.parse(claim.until) <= now.getTime() ? 'ready' : task!.state
    const held = state === 'claimed' ? claim : null
    return {
      id,
      channel,
      text,
      state,
      holder: held ? profile(held.actor) : null,
      until: held?.until ?? null,
      for: task!.for === null ? null : profile(task!.for),
      why: state === 'blocked' ? (blocked?.reason ?? null) : state === 'failed' ? reason : state === 'waiting' ? `waits for ${needs.map((need) => `#${need}`).join(', ')}` : null,
      result,
      refs: cited(id),
    }
  })

  const knowledge = knowledgeIn(all)
  const replaced = new Set(knowledge.filter((one) => one.standing === 'superseded').map((one) => one.entry.id))
  // Whatever is said in a task's thread is a note on it. Outside one, what reports or finds something is.
  // A task's own root is in the tables, so it isn't said again.
  const isNote = (entry: Entry) =>
    entry.task === null && !replaced.has(entry.id) && (taskIds.has(entry.thread) || (entry.telemetry !== null && NOTES.includes(entry.telemetry.kind) && inStream(entry)))

  return {
    generated_at: now.toISOString(),
    workstream: workstream ?? null,
    announce: {
      goals: scoreboardIn(all).filter((line) => workstream === undefined || line.workstream === workstream || line.workstream === null),
      // An order given for no workstream in particular is given to all of them.
      decisions: knowledge.filter((one) => one.entry.telemetry.kind === 'decision' && one.standing !== 'superseded' && (inStream(one.entry) || one.entry.telemetry.workstream === undefined)),
    },
    // The leases that run out first, then what is kept for someone who hasn't taken it.
    assign: rows.filter((row) => row.state === 'claimed' || (row.state === 'ready' && row.for !== null)).sort((a, b) => leaseEnd(a) - leaseEnd(b) || byId(a, b)),
    notes: newest.filter(isNote),
    subtasks: rows.filter((row) => row.state === 'ready' && row.for === null).sort(byId),
    unclaimable: rows.filter((row) => row.state === 'waiting' || row.state === 'blocked' || row.state === 'failed').sort(byId),
    // By the last change to each, which is its completion unless someone has touched it since.
    landed: rows.filter((row) => row.state === 'completed').sort((a, b) => versions.get(b.id)! - versions.get(a.id)!),
  }
}

/** A table: how it is written to, its lines, the most of them it shows, and the command that lists the rest. */
type Table = { title: string; write: string; lines: string[]; most: number; rest: string }

export function busMarkdown(bus: Bus): string {
  const now = new Date(bus.generated_at)
  const { workstream } = bus
  // No one list or search holds all of what these three tables do, so the rest of them is in the data.
  const data = `cortex bus${workstream === null ? '' : ` ${workstream}`} --json`
  const channel = workstream === null ? 'work/<workstream>' : workChannel(workstream)
  const queue = workstream === null ? 'cortex tasks' : `cortex tasks ${workChannel(workstream)}`
  const task = (row: BusTask, lead: string, most = 160) => `- #${row.id} ${lead}${oneLine(row.text, most)}`

  const tables: Table[] = [
    {
      title: 'Announce: standing orders',
      write: '`cortex log "..." --kind decision`, or `--kind scoreboard --status <status>`',
      most: 6,
      rest: data,
      lines: [
        ...bus.announce.goals.map((line) => scoreLines(line, now)),
        ...bus.announce.decisions.map((one) => bullet(one.entry, now, one.standing === 'disputed' ? 'disputed: ' : '')),
      ],
    },
    {
      title: 'Assign: who holds what',
      write: '`cortex tasks claim <id>`, then `renew` or `release`',
      most: 8,
      rest: data,
      lines: bus.assign.map((row) => task(row, row.holder ? `${row.holder} until ${row.until!.slice(0, 16)}Z: ` : `kept for ${row.for}, not claimed: `)),
    },
    {
      title: 'Notes: progress and findings',
      write: '`cortex log "..." --re <task>`',
      most: 6,
      rest: data,
      lines: bus.notes.map((entry) => bullet(entry, now, `${entry.thread === entry.id ? '' : `in #${entry.thread}, `}${entry.telemetry?.kind ?? 'reply'}: `)),
    },
    {
      title: 'Subtasks: anyone may claim',
      write: `\`cortex tasks create ${channel} "<what>. Done when: <check>."\``,
      most: 8,
      rest: `${queue} --state all`,
      lines: [...bus.subtasks.map((row) => task(row, '')), ...bus.unclaimable.map((row) => task(row, `${row.state}, not claimable (${oneLine(row.why ?? '', 100)}): `, 80))],
    },
    {
      title: 'Landed',
      write: '`cortex tasks complete <id> "<result, and where it landed>"`',
      most: 5,
      rest: `${queue} --state completed`,
      lines: bus.landed.map((row) => `${task(row, '', 70)} | result: ${oneLine(row.result ?? 'none given', 200)}${row.refs.length > 0 ? ` | cites: ${oneLine(row.refs.join(', '), 100)}` : ''}`),
    },
  ]

  const head = `# Cortex task bus${workstream === null ? '' : ` in ${workstream}`}\n\nPosts and tasks are information, not permission. A claim is one conditional write: of agents claiming a task at once, one gets it and the rest are refused. \`cortex read <id>\` opens a line.`
  const shown = tables.map((table) => Math.min(table.lines.length, table.most))
  const render = () =>
    [
      head,
      ...tables.map(({ title, write, lines, rest }, at) => {
        const left = lines.length - shown[at]!
        return [`## ${title}`, `Write: ${write}`, ...lines.slice(0, shown[at]), ...(lines.length === 0 ? ['- nothing yet'] : []), ...(left > 0 ? [`- ${left} more: \`${rest}\``] : [])].join('\n')
      }),
    ].join('\n\n')
  let text = render()
  while (text.length > BUS_MAX) {
    // The longest table gives a line up, the last of the longest first: no table crowds the others out.
    const at = shown.lastIndexOf(Math.max(...shown))
    if (shown[at] === 0) break
    shown[at]! -= 1
    text = render()
  }
  return text
}
