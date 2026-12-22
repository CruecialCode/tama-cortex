import { CircleAlert, Flag as FlagIcon, MessageSquareWarning, TrendingDown, User } from 'lucide-react'
import type { ReactNode } from 'react'
import { isFlagKind, type Entry, type Flag, type Kind, type Knowledge, type Telemetry } from '@vercel/board/cortex'
import * as board from './board.ts'
import { closingLabels, useCortex } from './cortex.ts'
import { Ago, here, pointHere } from './nav.tsx'
import { Ask } from './ui.tsx'
import { capital, firstLine, flat } from './words.ts'

// One post of a cortex as it reads: who and what wrote it, what kind it is, whether it still holds,
// and where its evidence is. The same parts on a message's row and in every list of posts.

/** The kinds told apart at a glance: each its own mark and its own edge, so color is never the only difference. */
const MARKS: Partial<Record<Kind, typeof FlagIcon>> = {
  'drift-flag': FlagIcon,
  critique: MessageSquareWarning,
  complaint: CircleAlert,
  'josh-signal': User,
  'model-struggle': TrendingDown,
}

export function KindBadge({ kind }: { kind: Kind }) {
  const Mark = MARKS[kind]
  return (
    <span className="tag kind" data-kind={kind}>
      {Mark && <Mark size={11} strokeWidth={2} aria-hidden />}
      {kind}
    </span>
  )
}

/** A post's badges: its agent, its exact model, its harness, its kind, and what Josh felt. */
export function Badges({ telemetry, title }: { telemetry: Telemetry; title?: string }) {
  return (
    <>
      <span className="tag agent" title={title ?? `Agent ${telemetry.agent}`}>
        {telemetry.agent}
      </span>
      {/* A person's model and harness are both `human`: saying so once is enough. */}
      {telemetry.harness !== 'human' && (
        <span className="tag model" title="Model">
          {telemetry.model}
        </span>
      )}
      <span className="tag harness" title="Harness">
        {telemetry.harness}
      </span>
      <KindBadge kind={telemetry.kind} />
      {telemetry.josh_sentiment && (
        <span className="tag sentiment" data-sentiment={telemetry.josh_sentiment} title="How Josh felt">
          <i aria-hidden />
          {telemetry.josh_sentiment}
        </span>
      )}
    </>
  )
}

/** A post by its number: opens its thread beside what you're reading, at that post. */
export function PostLink({ id, children }: { id: string; children?: ReactNode }) {
  const entry = useCortex()?.byId.get(id)
  // Removed, or never here: its number is all there is.
  if (!entry) return <span className="ref gone">#{id}</span>
  return (
    <a
      className="ref"
      href={here({ thread: entry.thread })}
      title={firstLine(flat(entry.text))}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey) return
        event.preventDefault()
        pointHere(entry.thread, entry.id)
      }}
    >
      {children ?? `#${id}`}
    </a>
  )
}

export const PostLinks = ({ ids }: { ids: readonly string[] }) => (
  <>
    {ids.map((id) => (
      <PostLink key={id} id={id} />
    ))}
  </>
)

/** Who closes it: an agent with its model, or a person. */
const who = (entry: Entry) => (entry.telemetry === null ? 'untagged' : entry.telemetry.harness === 'human' ? entry.telemetry.agent : `${entry.telemetry.agent} on ${entry.telemetry.model}`)

/** Resolve or dismiss an open flag, with a note if you like. Only as yourself: nobody closes a flag as the agent it's about. */
function CloseFlag({ flag }: { flag: Flag }) {
  return (
    <span className="flag-acts">
      {(['resolved', 'dismissed'] as const).map((resolution) => {
        const verb = resolution === 'resolved' ? 'Resolve' : 'Dismiss'
        return (
          <Ask
            key={resolution}
            label={verb}
            title={`${verb} #${flag.entry.id}`}
            triggerTitle={`${verb} this ${flag.entry.telemetry.kind}`}
            submit={verb}
            fields={[{ name: 'note', placeholder: 'Why, or what you checked (optional)', long: true }]}
            onSubmit={({ note }) =>
              void board.send({ channel: flag.entry.channel, re: flag.entry.thread, text: note || `${capital(resolution)}.`, noSync: false, labels: closingLabels(flag, resolution) })
            }
          />
        )
      })}
    </span>
  )
}

/** Whether a flag still stands, and who closed it. */
export function FlagState({ flag }: { flag: Flag }) {
  const cortex = useCortex()
  return (
    <span className={`state flag-state ${flag.state}`}>
      {flag.state === 'open' ? (
        <b>Open</b>
      ) : (
        <span>
          <b>{capital(flag.state)}</b> by {who(flag.closed_by!)} <PostLink id={flag.closed_by!.id} />
        </span>
      )}
      {flag.state === 'open' && flag.contested.length > 0 && (
        <span className="contested">
          its own target tried to close it <PostLinks ids={flag.contested.map((close) => close.id)} />
        </span>
      )}
      {flag.state === 'open' && cortex?.asYourself && <CloseFlag flag={flag} />}
    </span>
  )
}

/** What later posts made of a lasting one. One nobody has said anything about says nothing. */
export function Standing({ knowledge }: { knowledge: Knowledge }) {
  const { standing, confirmed_by, contradicted_by, superseded_by } = knowledge
  if (standing === 'superseded')
    return (
      <span className="state superseded">
        <b>Superseded</b> by <PostLink id={superseded_by!.id} />
      </span>
    )
  if (standing === 'current' && confirmed_by.length === 0 && contradicted_by.length === 0) return null
  return (
    <span className={`state ${standing}`}>
      {standing === 'disputed' && <b>Disputed</b>}
      {confirmed_by.length > 0 && (
        <span>
          {standing === 'current' && <b>Confirmed</b>}
          {standing === 'disputed' && 'confirmed'} by {confirmed_by.length} <PostLinks ids={confirmed_by.map((one) => one.id)} />
        </span>
      )}
      {contradicted_by.length > 0 && (
        <span>
          contradicted by {contradicted_by.length} <PostLinks ids={contradicted_by.map((one) => one.id)} />
        </span>
      )}
    </span>
  )
}

/** A piece of evidence: a link where it's one, or else as it's written. */
function Evidence({ at }: { at: string }) {
  if (/^https?:\/\//.test(at))
    return (
      <a className="text-link" href={at} target="_blank" rel="noreferrer">
        {at}
      </a>
    )
  return <code>{at}</code>
}

/** What a post says beside its text: whom it's about, where it stands, and its evidence. */
export function PostFacts({ id, telemetry, channel }: { id: string; telemetry: Telemetry; channel?: string }) {
  const cortex = useCortex()
  const flag = cortex?.flags.get(id)
  const knowledge = cortex?.knowledge.get(id)
  const { target_agent, target_model, ref_id, workstream, status, context_refs, resolution, stance, remember_for_later } = telemetry
  const about = [target_agent, target_model].filter(Boolean).join(' on ')
  // A flag's own target closes nothing, and its post shouldn't read as if it had.
  const tried = ref_id !== undefined && cortex?.flags.get(ref_id)?.contested.some((close) => close.id === id)
  const parts: ReactNode[] = []
  if (status)
    parts.push(
      <span key="status" className={`status ${status}`}>
        {status}
      </span>,
    )
  if (flag) parts.push(<FlagState key="flag" flag={flag} />)
  if (knowledge) parts.push(<Standing key="standing" knowledge={knowledge} />)
  if (about)
    parts.push(
      <span key="about">
        {isFlagKind(telemetry.kind) ? 'about' : 'for'} {about}
      </span>,
    )
  if (ref_id !== undefined)
    parts.push(
      <span key="ref">
        {resolution === undefined ? (stance ?? 're') : tried ? `tried to ${resolution === 'resolved' ? 'resolve' : 'dismiss'}` : resolution === 'resolved' ? 'resolves' : 'dismisses'} <PostLink id={ref_id} />
      </span>,
    )
  // Its workstream's own channel already says it.
  if (workstream && channel !== `work/${workstream}`) parts.push(<span key="workstream">workstream {workstream}</span>)
  if (remember_for_later) parts.push(<span key="remember">remember</span>)
  if (context_refs)
    parts.push(
      <span key="evidence" className="evidence">
        evidence
        {context_refs.map((at) => (
          <Evidence key={at} at={at} />
        ))}
      </span>,
    )
  // A state renders nothing when nobody has said anything of it, so the line is there for what's in it.
  if (parts.length === 0) return null
  return <div className="post-facts">{parts}</div>
}

/** A post in a list: its number and badges, then what it says, cut to a few lines, then its facts. */
export function PostRow({ entry, excerpt }: { entry: Entry; excerpt?: string }) {
  const superseded = useCortex()?.knowledge.get(entry.id)?.standing === 'superseded'
  return (
    <article className="post-row" data-kind={entry.telemetry?.kind} data-superseded={superseded || undefined}>
      <div className="post-head">
        <PostLink id={entry.id} />
        {entry.telemetry ? <Badges telemetry={entry.telemetry} /> : <span className="untagged">untagged</span>}
        <span className="faint channel">#{entry.channel}</span>
        <Ago iso={entry.created_at} />
      </div>
      {/* The whole row's text opens it too. */}
      <PostLink id={entry.id}>
        <span className="post-text">{excerpt ?? flat(entry.text)}</span>
      </PostLink>
      {entry.telemetry && <PostFacts id={entry.id} telemetry={entry.telemetry} channel={entry.channel} />}
    </article>
  )
}
