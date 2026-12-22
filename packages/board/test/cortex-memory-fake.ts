// The routes of Hindsight 1.4.0 that the cortex calls, in process. Its answers are copies, cut to the
// fields read, of what a real 1.4.0 gave on 2026-12-22: the statuses, the `detail` words, and the shapes.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { env, tmp, url } from './cli-harness.ts'

type Turn = { seq: number; id: string; role: string; at: string; content: string }
type Session = { turns: Turn[]; metadata: Record<string, string> }
/** A record of the server's work. A real one keeps what it was given, finished or not. */
type Operation = { id: string; status: string; document_id: string | null; payload: string }
type Bank = { sessions: Map<string, Session>; documents: Map<string, string>; operations: Map<string, Operation> }

export const KEY = 'fake-memory-key'
const NOW = '2026-12-22T05:00:00.000000Z'

export async function fakeMemory(host = '127.0.0.1') {
  const banks = new Map<string, Bank>()
  /** Every request as it arrived: the method, the decoded address, and the body. */
  const requests: { method: string; path: string; body: string }[] = []
  const state = {
    /** How it misbehaves: not at all, by answering late, or with something that isn't Hindsight's. */
    mode: 'ok' as 'ok' | 'slow' | 'nonsense' | 'redirect',
    open: false,
    llm: false,
    retention: 0,
    /** Whether it records what its models are given, which 1.4.0 does unless told not to. */
    traces: false,
    /** Where `redirect` sends a request. */
    elsewhere: '',
    /** A write whose address or body holds this fails, as a server's own error does. */
    refuses: '',
  }
  const bankOf = (name: string) => banks.get(name) ?? banks.set(name, { sessions: new Map(), documents: new Map(), operations: new Map() }).get(name)!

  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => (body += chunk))
    request.on('end', () => {
      const address = new URL(request.url!, 'http://fake')
      const method = request.method!
      requests.push({ method, path: decodeURIComponent(address.pathname + address.search.replaceAll('+', ' ')), body })
      const reply = (status: number, json: unknown) => {
        response.writeHead(status, { 'content-type': 'application/json' })
        response.end(JSON.stringify(json))
      }
      if (state.mode === 'slow') return
      if (state.mode === 'nonsense') return void response.end('<html>a page on the same port</html>')
      if (state.mode === 'redirect') return void response.writeHead(307, { location: `${state.elsewhere}${request.url}` }).end('{}')
      if (state.refuses && method === 'POST' && `${address.pathname}${body}`.includes(state.refuses)) return reply(500, { detail: 'insert or update on table violates foreign key constraint' })
      if (address.pathname === '/health') return reply(200, { status: 'healthy', database: 'connected' })
      if (address.pathname === '/version') return reply(200, { api_version: '1.4.0', features: { sessions: true, llm_trace: state.traces } })
      if (!state.open && request.headers.authorization !== `Bearer ${KEY}`) return reply(401, { detail: 'Authentication failed: Invalid API key' })
      if (address.pathname === '/v1/default/banks') return reply(200, { banks: [...banks.keys()].map((bank_id) => ({ bank_id })), total: banks.size })

      const [name, kind, id, more] = address.pathname.replace('/v1/default/banks/', '').split('/').map(decodeURIComponent)
      const query = address.searchParams
      const creates = method === 'POST' && (kind === 'sessions' || (kind === 'memories' && id === undefined))
      if (kind === 'mental-models') return state.llm ? reply(404, { detail: `Mental model ${id} not found in bank ${name}` }) : reply(400, { detail: "Mental model refresh requires an LLM provider. Current provider is set to 'none'." })
      if (!banks.has(name!) && !creates) return reply(404, { detail: `Bank '${name}' not found` })
      const bank = bankOf(name!)
      const page = <T>(items: T[]) => {
        const [limit, offset] = [Number(query.get('limit') ?? 100), Number(query.get('offset') ?? 0)]
        return { items: items.slice(offset, offset + limit), total: items.length, limit, offset }
      }
      const summary = (session_id: string, session: Session) => ({ session_id, document_id: `session:${session_id}`, turn_count: session.turns.length, created_at: NOW, last_event_at: NOW, metadata: session.metadata })

      if (kind === 'config') return reply(200, { bank_id: name, config: { session_retention_days: state.retention, session_document: true }, overrides: {} })
      if (kind === 'operations' && id === undefined) {
        const all = [...bank.operations.values()].map(({ payload, ...record }) => ({ ...record, task_type: 'retain' }))
        const { items, ...paged } = page(all)
        return reply(200, { bank_id: name, ...paged, operations: items })
      }
      if (kind === 'operations') {
        const record = bank.operations.get(id!)
        if (!record) return reply(404, { detail: `Operation ${id} not found for bank ${name}` })
        const under = record.status === 'pending' || record.status === 'processing'
        // Cancelling takes what is queued or under way, and deleting only what is over.
        if (more === 'delete' ? under : !under) return reply(409, { detail: `Operation ${id} has status '${record.status}'` })
        if (more === 'delete') bank.operations.delete(id!)
        else record.status = 'cancelled'
        return reply(200, { success: true, message: 'done', operation_id: id })
      }
      if (kind === 'reflect') {
        if (!state.llm) return reply(400, { detail: "Reflect requires an LLM provider. Current provider is set to 'none'. Set HINDSIGHT_API_LLM_PROVIDER to a real provider (e.g., openai, anthropic, gemini)." })
        return reply(200, { text: 'A retry blocks only its batch.\n\nThe cap is three.', based_on: { memories: [...bank.documents].map(([document_id, text]) => ({ id: document_id, text, document_id })) } })
      }
      if (kind === 'sessions' && id === 'search') {
        const words = query.get('q')!.toLowerCase().split(/\s+/)
        const only = query.getAll('session_ids')
        const hits = [...bank.sessions].flatMap(([session_id, session]) =>
          (only.length === 0 || only.includes(session_id) ? session.turns : [])
            .filter((turn) => turn.role !== 'tool' && (!query.get('role') || turn.role === query.get('role')) && words.every((word) => turn.content.toLowerCase().includes(word)))
            .map((turn) => ({ session_id, seq: turn.seq, role: turn.role, at: turn.at, snippet: turn.content, score: 0.016393 })),
        )
        return reply(200, { hits: hits.slice(0, Number(query.get('limit') ?? 25)), more: false })
      }
      if (kind === 'sessions' && id === undefined) return reply(200, { ...page([...bank.sessions].map(([key, session]) => summary(key, session))), totals: { thought_count: 0, verdicts: {} } })
      if (kind === 'sessions' && more === 'turns') {
        const session = bank.sessions.get(id!)
        if (!session) return reply(404, { detail: 'Session not found' })
        const [from, limit] = [Number(query.get('from_seq') ?? 1), Number(query.get('limit') ?? 100)]
        const rest = session.turns.filter((turn) => turn.seq >= from)
        return reply(200, { items: rest.slice(0, limit), more: rest.length > limit })
      }
      if (kind === 'sessions' && method === 'POST') {
        const sent = JSON.parse(body) as { messages: (Omit<Turn, 'seq' | 'at'> & { timestamp?: string })[]; session: { metadata: Record<string, string> } }
        if (sent.messages.length > 500) return reply(422, { detail: 'List should have at most 500 items after validation' })
        const session = bank.sessions.get(id!) ?? bank.sessions.set(id!, { turns: [], metadata: {} }).get(id!)!
        Object.assign(session.metadata, sent.session.metadata)
        // A message the session has, by its ID, is skipped.
        for (const message of sent.messages)
          if (!session.turns.some((turn) => turn.id === message.id)) session.turns.push({ seq: session.turns.length + 1, id: message.id, role: message.role, at: message.timestamp ?? NOW, content: message.content })
        return reply(200, { thoughts: [], checking: false })
      }
      if (kind === 'sessions') {
        const session = bank.sessions.get(id!)
        if (!session) return reply(404, { detail: 'Session not found' })
        if (method !== 'DELETE') return reply(200, summary(id!, session))
        bank.sessions.delete(id!)
        return reply(200, { success: true, message: `Session '${id}' deleted`, deleted_count: null })
      }
      if (kind === 'documents' && id === undefined)
        return reply(200, page([...bank.documents].map(([key, text]) => ({ id: key, bank_id: name, content_hash: createHash('sha256').update(text).digest('hex') }))))
      if (kind === 'documents') {
        if (!bank.documents.has(id!)) return reply(404, { detail: 'Document not found' })
        if (method !== 'DELETE') return reply(200, { id, memory_unit_count: 1 })
        bank.documents.delete(id!)
        return reply(200, { success: true, message: 'deleted', document_id: id, memory_units_deleted: 1 })
      }
      if (kind === 'memories' && id === 'recall') {
        const results = [...bank.documents].map(([document_id, text]) => ({ id: document_id, text, type: 'world', document_id, mentioned_at: '2026-12-02T00:00:00+00:00' }))
        return reply(200, { results, trace: null })
      }
      if (kind === 'memories') {
        for (const item of (JSON.parse(body) as { items: { content: string; document_id: string }[] }).items) bank.documents.set(item.document_id, item.content)
        return reply(200, { success: true, bank_id: name, items_count: 1, async: false })
      }
      return reply(404, { detail: 'Not Found' })
    })
  })
  await new Promise<void>((done) => server.listen(0, host, done))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    state,
    /** The bank the CLI uses, as it is now. */
    bank: () => bankOf('tama-cortex'),
    close: () => {
      server.closeAllConnections()
      return new Promise<void>((done) => server.close(() => done()))
    },
  }
}
export type FakeMemory = Awaited<ReturnType<typeof fakeMemory>>

export type Ran = { code: number; stdout: string; stderr: string }

/**
 * A `cortex` of its own, on the calling file's board and `memory`: every home a log or a setting could
 * be read from is a temp one, so no run touches this machine's.
 */
export async function cortexOn(memory: FakeMemory) {
  const home = await tmp('memory-home-')
  const claude = join(home, '.claude')
  const own = {
    HOME: home,
    CORTEX_HOME: join(home, '.tama-cortex'),
    CLAUDE_CONFIG_DIR: claude,
    CODEX_HOME: join(home, '.codex'),
    CORTEX_MEMORY_URL: memory.url,
    CORTEX_MEMORY_KEY: KEY,
    CORTEX_AGENT: 't3-builder',
    CORTEX_MODEL: 'claude-fable-5-2',
    CORTEX_HARNESS: 't3-code',
  }
  const run = (args: string[], extra: NodeJS.ProcessEnv = {}) =>
    new Promise<Ran>((resolve) => {
      const child = spawn(process.execPath, [join(import.meta.dirname, '../src/cli/cortex-bin.ts'), ...args], { env: { ...env, CORTEX_URL: url, CORTEX_TOKEN: env.BOARD_TOKEN, ...own, ...extra } })
      let [stdout, stderr] = ['', '']
      child.stdout.on('data', (chunk) => (stdout += chunk))
      child.stderr.on('data', (chunk) => (stderr += chunk))
      child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }))
    })
  return { home, claude, run }
}

let records = 0
/** A Claude Code log's records, of one made-up session. */
export function claudeLog(sessionId: string) {
  const base = () => ({ uuid: `made-up-${++records}`, sessionId, entrypoint: 'cli', cwd: '/tmp/made-up', timestamp: new Date(Date.UTC(2026, 11, 1, 10, 0, records % 60)).toISOString() })
  return {
    josh: (text: string, extra: object = {}) => ({ ...base(), type: 'user', origin: { kind: 'human' }, message: { role: 'user', content: text }, ...extra }),
    agent: (text: string, extra: object = {}) => ({ ...base(), type: 'assistant', message: { role: 'assistant', model: 'claude-sonnet-5-6', content: [{ type: 'text', text }] }, ...extra }),
    call: (id: string, name: string, input: object) => ({ ...base(), type: 'assistant', message: { role: 'assistant', model: 'claude-sonnet-5-6', content: [{ type: 'tool_use', id, name, input }] } }),
    result: (id: string, content: string, failed = false) => ({ ...base(), type: 'user', toolUseResult: { stdout: content }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: failed, content }] } }),
  }
}
export const jsonl = (records: object[]) => records.map((record) => JSON.stringify(record)).join('\n') + '\n'
