// The few routes of Hindsight 1.4 the cortex uses. What comes back is checked before it is used, and
// every way a server can fail to be that one comes out as one line.
import { z } from 'zod'
import { oneLine } from '../cortex/markdown.ts'
import { redact } from '../ingest/redact.ts'
import { MemoryError } from './error.ts'
import type { Place } from './types.ts'

const nullable = z.string().nullish()

const Session = z.looseObject({
  session_id: z.string(),
  turn_count: z.number(),
  last_event_at: nullable,
  created_at: z.string(),
  metadata: z.record(z.string(), z.unknown()).nullish(),
})
export type ServerSession = z.infer<typeof Session>

const Hit = z.looseObject({ session_id: z.string(), seq: z.number(), role: z.enum(['user', 'assistant', 'tool']), at: z.string(), snippet: z.string() })
const ServerTurn = z.looseObject({ seq: z.number(), role: z.enum(['user', 'assistant', 'tool']), at: z.string(), content: z.string().nullish() })
export type ServerTurn = z.infer<typeof ServerTurn>
const Document = z.looseObject({ id: z.string(), content_hash: nullable })
const Memory = z.looseObject({ text: z.string(), document_id: nullable, mentioned_at: nullable })
export type ServerMemory = z.infer<typeof Memory>
const Operation = z.looseObject({ id: z.string(), status: z.string(), document_id: nullable })

/** One message of an append. */
export type Message = {
  id: string
  role: 'user' | 'assistant' | 'tool'
  content: string
  timestamp?: string
  tool_call_id?: string
  is_error?: boolean
}
export type Item = { content: string; document_id: string; context: string; tags: string[]; timestamp: string }

const SLOW_WRITE = 300_000
const READ = 30_000

export type Client = ReturnType<typeof client>

/** `timeout` is the most one request may take, over the defaults. */
export function client({ url, key, bank }: Place, { timeout }: { timeout?: number } = {}) {
  const banks = `/v1/default/banks/${encodeURIComponent(bank)}`
  // Neither says how to set one up or start it: an agent does what an error tells it, and that is the owner's to decide.
  const absent = () => new MemoryError('memory_not_running', key ? `The memory at ${url} isn't running. Use cortex search, and say so once.` : 'The memory is off: none is set up here. Use cortex search.')
  const nonsense = () => (key ? new MemoryError('bad_answer', `What answers at ${url} isn't a Hindsight memory, or not one this can read.`) : absent())
  /** Whether what listens there has said, to a request with no key, that it is Hindsight. */
  let known: Promise<void> | undefined

  /** The status and the JSON of one request. `auth: false` leaves the key behind, to see whether it's asked for. */
  async function send(method: string, path: string, body?: unknown, { auth = true, most = body === undefined ? READ : SLOW_WRITE } = {}) {
    // Another program can hold the port while the memory is down. It is asked who it is before it is given
    // the key or a word of what was said.
    if (auth) await (known ??= identify())
    let status: number
    let text: string
    try {
      const response = await fetch(`${url}${path}`, {
        method,
        // A redirect could carry the text anywhere.
        redirect: 'manual',
        headers: { ...(auth && key ? { authorization: `Bearer ${key}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(timeout ?? most),
      })
      status = response.status
      text = await response.text()
    } catch (error) {
      if ((error as Error).name === 'TimeoutError') throw new MemoryError('timeout', `The memory at ${url} didn't answer in time. Try again, or give it longer with --timeout.`)
      throw absent()
    }
    let json: unknown
    try {
      json = JSON.parse(text)
    } catch {
      throw nonsense()
    }
    return { status, json }
  }

  async function identify(): Promise<void> {
    const { status, json } = await send('GET', '/version', undefined, { auth: false })
    if (status !== 200 || typeof (json as { api_version?: unknown } | null)?.api_version !== 'string') throw nonsense()
  }

  const detailOf = (json: unknown): string => {
    const { detail } = (json ?? {}) as { detail?: unknown }
    return typeof detail === 'string' ? detail : ''
  }

  function refused(status: number, json: unknown): MemoryError {
    if (status === 401 || status === 403)
      return new MemoryError('key_refused', `The memory at ${url} refused the key. It is read from CORTEX_MEMORY_KEY, or else memory/key in CORTEX_HOME.`)
    const why = oneLine(redact(detailOf(json)).text, 200)
    if (!why) return nonsense()
    return new MemoryError('memory_failed', `The memory at ${url} answered ${status}: ${why}`)
  }

  /** What `send` answers, when it is `shape`. Null for a bank, session, or document that isn't there. */
  async function ask<T>(shape: z.ZodType<T>, method: string, path: string, body?: unknown, options?: { most?: number }): Promise<T | null> {
    const { status, json } = await send(method, path, body, options)
    if (status === 404 && /^(?:Bank '.*' not found|Session not found|Document not found)$/.test(detailOf(json))) return null
    if (status < 200 || status >= 300) throw refused(status, json)
    const parsed = shape.safeParse(json)
    if (!parsed.success) throw nonsense()
    return parsed.data
  }

  /** `ask` for what is always there. */
  async function must<T>(shape: z.ZodType<T>, method: string, path: string, body?: unknown): Promise<T> {
    const answer = await ask(shape, method, path, body)
    if (answer === null) throw nonsense()
    return answer
  }

  /** Every item of a list that pages by `offset`. */
  async function every<T>(shape: z.ZodType<T>, path: string, size: number): Promise<T[]> {
    const Page = z.looseObject({ items: z.array(shape), total: z.number() })
    const all: T[] = []
    while (true) {
      const page = await ask(Page, 'GET', `${banks}${path}${path.includes('?') ? '&' : '?'}limit=${size}&offset=${all.length}`)
      if (page === null) return all
      all.push(...page.items)
      if (page.items.length === 0 || all.length >= page.total) return all
    }
  }

  const sessionPath = (id: string) => `${banks}/sessions/${encodeURIComponent(id)}`

  return {
    url,
    bank,

    /** Its version, and whether it records what its models are given, the local ones too. */
    async version() {
      const { api_version, features } = await must(z.looseObject({ api_version: z.string(), features: z.looseObject({ llm_trace: z.boolean().nullish() }).nullish() }), 'GET', '/version')
      return { version: api_version, traces: features?.llm_trace === true }
    },

    sessions: () => every(Session, '/sessions', 500),
    /** The most recently active sessions, and how many there are. */
    async recent(limit: number) {
      const page = await ask(z.looseObject({ items: z.array(Session), total: z.number() }), 'GET', `${banks}/sessions?limit=${limit}`)
      return page ?? { items: [], total: 0 }
    },
    session: (id: string) => ask(Session, 'GET', sessionPath(id)),
    async append(id: string, messages: Message[], metadata: Record<string, string>, turnEnd: boolean): Promise<void> {
      await must(z.looseObject({ thoughts: z.array(z.unknown()) }), 'POST', sessionPath(id), {
        // Thoughts need an LLM and follow a live agent. A tool's output is never sent, and a tool's line isn't searched.
        session: { document: true, thoughts: false, index_tool_output: false, metadata },
        messages,
        turn_end: turnEnd,
      })
    },
    async turns(id: string, from: number, limit: number) {
      return ask(z.looseObject({ items: z.array(ServerTurn), more: z.boolean() }), 'GET', `${sessionPath(id)}/turns?from_seq=${from}&limit=${limit}`)
    },
    async search(params: URLSearchParams) {
      const found = await ask(z.looseObject({ hits: z.array(Hit), more: z.boolean() }), 'GET', `${banks}/sessions/search?${params}`)
      return found ?? { hits: [], more: false }
    },
    /** Whether there was a session to delete. */
    deleteSession: async (id: string) => (await ask(z.looseObject({ success: z.boolean() }), 'DELETE', sessionPath(id))) !== null,

    documents: () => every(Document, '/documents', 100),
    document: (id: string) => ask(z.looseObject({ id: z.string(), memory_unit_count: z.number() }), 'GET', `${banks}/documents/${encodeURIComponent(id)}`),
    deleteDocument: async (id: string) => (await ask(z.looseObject({ success: z.boolean() }), 'DELETE', `${banks}/documents/${encodeURIComponent(id)}`)) !== null,
    async retain(items: Item[]): Promise<void> {
      await must(z.looseObject({ success: z.literal(true) }), 'POST', `${banks}/memories`, { items })
    },

    /** The server's records of work, queued, under way, and done. One that is done still holds what it was given. */
    async operations() {
      const Page = z.looseObject({ operations: z.array(Operation), total: z.number() })
      const all: z.infer<typeof Operation>[] = []
      while (true) {
        const page = await ask(Page, 'GET', `${banks}/operations?limit=100&offset=${all.length}`)
        if (page === null) return all
        all.push(...page.operations)
        if (page.operations.length === 0 || all.length >= page.total) return all
      }
    },
    /** Stops one that is queued or under way, and keeps its record. */
    cancel: async (id: string) => void (await ask(z.looseObject({}), 'DELETE', `${banks}/operations/${encodeURIComponent(id)}`)),
    /** Deletes the record of one that is over. */
    deleteOperation: async (id: string) => void (await ask(z.looseObject({}), 'DELETE', `${banks}/operations/${encodeURIComponent(id)}/delete`)),

    async recall(query: string): Promise<ServerMemory[]> {
      const found = await ask(z.looseObject({ results: z.array(Memory) }), 'POST', `${banks}/memories/recall`, { query, types: ['world', 'experience'] }, { most: READ * 2 })
      return found?.results ?? []
    },
    /** Hindsight's answer, or null with no LLM configured. */
    async reflect(query: string) {
      const { status, json } = await send('POST', `${banks}/reflect`, { query, include: { facts: {} } })
      if (status === 400 && /requires an LLM/i.test(detailOf(json))) return null
      if (status === 404 && /^Bank '.*' not found$/.test(detailOf(json))) return { text: '', memories: [] }
      if (status !== 200) throw refused(status, json)
      const parsed = z.looseObject({ text: z.string(), based_on: z.looseObject({ memories: z.array(Memory).nullish() }).nullish() }).safeParse(json)
      if (!parsed.success) throw nonsense()
      return { text: parsed.data.text, memories: parsed.data.based_on?.memories ?? [] }
    },

    /** The bank's own settings, or null before anything was kept in it. */
    config: async () => (await ask(z.looseObject({ config: z.looseObject({ session_retention_days: z.number().nullish() }) }), 'GET', `${banks}/config`))?.config ?? null,
    /**
     * Whether an LLM is configured, without calling one: a refresh of a page that isn't there is refused
     * for want of an LLM before the page is looked for. Null when the answer says neither.
     */
    async llm(): Promise<boolean | null> {
      const { status, json } = await send('POST', `${banks}/mental-models/tama-cortex-llm-check/refresh`, {}, { most: READ })
      if (status === 400 && /requires an LLM/i.test(detailOf(json))) return false
      return status === 404 ? true : null
    },
    /** Whether the server lists its banks to a request with no key. */
    open: async () => (await send('GET', '/v1/default/banks', undefined, { auth: false })).status === 200,
  }
}
