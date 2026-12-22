import { beforeAll, describe, expect, it, vi } from 'vitest'
import { telemetryOf } from '../src/contract/telemetry.ts'
import { seedCortex } from '../src/cortex/seed.ts'
import { BOARD_URL, personToken, testBoard } from './harness.ts'
import { postFixture } from './cortex-fixture.ts'

// A Tama Cortex's page as it runs: its data module on the inspector's proxy, which here is a board
// in this process with Julian's credentials added as the proxy adds them. What the page reads is
// every message on the board, and what it writes is what the board says afterwards.

const team = testBoard()
let ids: Record<string, string>
let page: typeof import('../inspector/board.ts')
let cortex: typeof import('../inspector/cortex.ts')

beforeAll(async () => {
  const token = await personToken('u_julian')
  vi.stubGlobal('document', { querySelector: () => null, visibilityState: 'visible' })
  vi.stubGlobal('location', { origin: 'http://127.0.0.1:4747' })
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => setTimeout(run, 0))
  vi.stubGlobal('addEventListener', () => {})
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    const headers = new Headers(request.headers)
    headers.set('authorization', `Bearer ${token}`)
    const body = request.method === 'GET' ? undefined : await request.arrayBuffer()
    return team.fetch(new Request(`${BOARD_URL}${url.pathname.slice('/board'.length)}${url.search}`, { method: request.method, headers, ...(body?.byteLength ? { body } : {}), signal: request.signal }))
  })
  page = await import('../inspector/board.ts')
  cortex = await import('../inspector/cortex.ts')
  const entry = (await import('../src/inspect/entry.ts')).entry()
  page.connect(entry.team, { shared: entry.shared })
  await seedCortex(entry.team)
  ids = await postFixture(entry.team)
}, 60_000)

const read = async () => cortex.derive(cortex.takeEntries(cortex.emptyCorpus, await page.readCorpus()), new Date())

describe("a cortex's page on a board", () => {
  it('reads every channel, a reply among them, and says of them what the brain says', async () => {
    const found = await read()
    expect(found.byId.get(ids['critique-closed']!)?.text).toContain('Checked')
    expect(found.byId.get(ids.progress!)?.channel).toBe('work/importer')
    expect(found.flags.get(ids.drift!)).toMatchObject({ state: 'open', contested: [{ id: ids['drift-self-close'] }] })
    expect(found.knowledge.get(ids['learn-wrong']!)?.standing).toBe('superseded')
    expect(found.audit.totals.untagged).toBe(2)
  })

  it('closes a flag from the page as a person, in the thread it was raised in', async () => {
    const flag = (await read()).flags.get(ids.drift!)!
    await page.send({ channel: flag.entry.channel, re: flag.entry.thread, text: 'Checked: the verse stopped.', noSync: false, labels: cortex.closingLabels(flag, 'resolved') })
    const after = (await read()).flags.get(ids.drift!)!
    expect(after).toMatchObject({ state: 'resolved', closed_by: { thread: flag.entry.thread, telemetry: { agent: 'josh', harness: 'human', model: 'human' } } })
    expect(page.getState().pending).toEqual([])
  })

  it("asks the board for a model's posts under every spelling, so ones it hasn't loaded are found", async () => {
    const { entries } = await read()
    await page.loadFiltered(undefined, { label: [], model: { key: 'claude-opus-5-6', slugs: cortex.slugsOf(entries, 'claude-opus-5-6') } })
    const models = Object.values(page.getState().messages).flatMap((message) => telemetryOf(message.labels)?.model ?? [])
    expect(models).toEqual(expect.arrayContaining(['claude-opus-5-6', 'claude-opus-5.6', 'anthropic/claude-opus-5-6']))
    // And those alone: a thread it never wrote in stays where it is.
    expect(Object.keys(page.getState().messages)).not.toContain(ids.untagged)
  })
})
