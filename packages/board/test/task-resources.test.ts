import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { sqlite } from '../src/store/sqlite.ts'
import { testBoard } from './harness.ts'

const file = 'file:src/a.ts'
const scope = 'scope:src/**'
const price = 'contract:price'
const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  vi.useRealTimers()
  await new Promise((resolve) => setImmediate(resolve))
  for (const close of cleanups.splice(0).reverse()) await close()
})

function setup() {
  const team = testBoard()
  cleanups.push(() => team.store.close())
  const task = async (channel = 'work') => (await team.tasks.create(channel, 'work')).task.id
  const publish = async (digest: string) => {
    const writer = await team.tasks.claim(await task(), { writes: [price] })
    return writer.complete('published', { publishes: { [price]: digest } })
  }
  return { team, task, publish }
}

it('gives exactly one of two racing writers the file, then releases it with the lease', async () => {
  const { team, task } = setup()
  const a = await task()
  const b = await task()
  const results = await Promise.allSettled([
    team.as('a').tasks.claim(a, { writes: [file] }),
    team.as('b').tasks.claim(b, { writes: [scope] }),
  ])
  expect(results.filter((r) => r.status === 'rejected')).toMatchObject([{ reason: { status: 409, code: 'scope_conflict' } }])
  const winner = results.find((r) => r.status === 'fulfilled')!.value
  const other = winner.task.id === a ? b : a
  await team.tasks.claim(await task('elsewhere'), { writes: [file] })
  await team.tasks.claim(await task(), { writes: ['file:src2/a.ts'] })
  await winner.release()
  const next = await team.tasks.claim(other, { writes: [scope] })
  await next.complete('done', { publishes: { [file]: 'v1' } })
  expect((await team.tasks.resources(a, [file])).resources[file]).toEqual({ version: 1, digest: 'v1' })
})

it('rejects ambiguous paths and cannot publish an unreserved output, even without a competing writer', async () => {
  const { team, task } = setup()
  const id = await task()
  for (const path of ['file:src/./a.ts', 'file:src//a.ts', 'file:src/../a.ts', 'file:/src/a.ts', 'scope:src/*']) {
    await expect(team.tasks.claim(id, { writes: [path] })).rejects.toMatchObject({ status: 400 })
  }
  const plain = await team.tasks.claim(id)
  await expect(plain.complete('no', { publishes: { [file]: 'bad' } })).rejects.toMatchObject({ code: 'scope_not_held' })
  await plain.track({ writes: [file] })
  const other = await team.tasks.claim(await task(), { writes: [price] })
  await expect(other.complete('no', { publishes: { [price]: 'ok', [file]: 'bad' } })).rejects.toMatchObject({ code: 'scope_not_held' })
  expect((await team.tasks.resources(id, [price])).resources[price]?.version).toBe(0)
  await plain.complete('yes', { publishes: { [file]: 'ok' } })
})

it('checks every pinned version at claim and completion, even after a retry, a second read or a revert', async () => {
  const { team, task, publish } = setup()
  const id = await task()
  await publish('a')
  await expect(team.tasks.claim(id, { reads: { [price]: 0 } })).rejects.toMatchObject({ code: 'assumption_stale' })
  const opts = { token: 'a'.repeat(43), reads: { [price]: 1 }, writes: [file] }
  const reader = await team.tasks.claim(id, opts)
  await reader.track({ reads: { 'interface:Order': 0 } })
  await publish('b')
  await expect(reader.track({ reads: { [price]: 1 } })).rejects.toMatchObject({ code: 'assumption_stale' })
  await expect(team.tasks.claim(id, { ...opts, reads: { [price]: 2 } })).rejects.toMatchObject({ code: 'reservation_changed' })
  const done = () => reader.complete('done', { publishes: { [file]: 'new' } })
  await expect(done()).rejects.toMatchObject({ status: 409, code: 'assumption_stale' })
  expect((await team.tasks.resources(id, [file])).resources[file]?.version).toBe(0)
  await reader.track({ reads: { [price]: 2 } })
  await publish('a')
  await expect(done()).rejects.toMatchObject({ code: 'assumption_stale' })
  await reader.track({ reads: { [price]: 3 } })
  expect((await done()).task?.state).toBe('completed')
})

it('publishes one observable change for many readers and no change for identical content', async () => {
  const { team, task, publish } = setup()
  const readers = []
  for (let i = 0; i < 12; i++) readers.push(await team.tasks.claim(await task(), { reads: { [price]: 0 } }))
  const { cursor } = await team.tasks.resources(readers[0]!.task.id, [price])
  await publish('same')
  await publish('same')
  const page = await team.poll({ channel: 'work', after: cursor, wait: 0 })
  const changes = page.events.flatMap((e) => e.type === 'task.completed' && e.payload.publishes ? [e.payload.publishes] : [])
  expect(changes).toEqual([{ [price]: { version: 1, digest: 'same' } }])
  for (const reader of readers) await expect(reader.complete()).rejects.toMatchObject({ code: 'assumption_stale' })
})

it('releases writes on expiry and cancellation and fences both old claims', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const { team, task } = setup()
  const first = await team.tasks.claim(await task(), { lease: 30, writes: [scope] })
  const id = await task()
  await expect(team.tasks.claim(id, { writes: [file] })).rejects.toMatchObject({ code: 'scope_conflict' })
  vi.advanceTimersByTime(31_000)
  const second = await team.tasks.claim(id, { writes: [file] })
  // A second instance with a slightly slower clock must not revive the previous holder.
  vi.setSystemTime(Date.now() - 2_000)
  await expect(first.renew()).rejects.toMatchObject({ code: 'claim_lost' })
  await team.tasks.cancel(second.task.id, 'stop')
  const third = await team.tasks.claim(await task(), { writes: [file] })
  for (const lost of [first, second]) {
    await expect(lost.complete('late', { publishes: { [file]: 'late' } })).rejects.toMatchObject({ code: 'claim_lost' })
  }
  await third.complete('current', { publishes: { [file]: 'current' } })
})

it('keeps reservations and read versions across a SQLite reopen', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'board-resources-'))
  cleanups.push(async () => rmSync(dir, { recursive: true, force: true }))
  const open = () => testBoard({ store: sqlite({ path: join(dir, 'tasks.db') }) })
  const a = open()
  const id = (await a.tasks.create('work', 'reader')).task.id
  const held = await a.tasks.claim(id, { writes: [file], reads: { [price]: 0 } })
  await new Promise((resolve) => setImmediate(resolve))
  await a.store.close()
  const b = open()
  cleanups.push(() => b.store.close())
  const other = (await b.tasks.create('work', 'writer')).task.id
  await expect(b.tasks.claim(other, { writes: [scope] })).rejects.toMatchObject({ code: 'scope_conflict' })
  const writer = await b.tasks.claim(other, { writes: [price] })
  await writer.complete('new', { publishes: { [price]: 'new' } })
  await expect(b.tasks.held(id, held).complete()).rejects.toMatchObject({ code: 'assumption_stale' })
})
