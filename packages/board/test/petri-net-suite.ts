import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Board } from '../src/server/board.ts'
import type { BoardEventView } from '../src/api/routes.ts'
import {
  computeSymbolDigests,
  MAX_FANOUT_PER_UPDATE,
  MAX_STEERS_PER_CLAIM,
  MAX_WAVE_HOPS,
  resolveBarrelImports,
  STEER_COALESCE_MS,
  STEER_COOLDOWN_MS,
} from '../src/contract/petri.ts'
import { BoardError, type ClaimedTask } from '../src/client/client.ts'

export type PetriBoardHandle = {
  board: Board
  close(): Promise<void>
}

async function expectBoardError(promise: Promise<unknown>, status: number, code: string): Promise<BoardError> {
  try {
    await promise
  } catch (err) {
    expect(err).toBeInstanceOf(BoardError)
    const be = err as BoardError
    expect(be.status, `expected status ${status}, got ${be.status} (${be.code}: ${be.message})`).toBe(status)
    expect(be.code, `expected code ${code}, got ${be.code} (${be.message})`).toBe(code)
    return be
  }
  throw new Error(`expected BoardError(${status}, ${code}) but promise resolved`)
}

async function currentCursor(team: Board): Promise<string> {
  let cursor = '0'
  for (;;) {
    const page = await team.poll({ after: cursor, all: true, wait: 0 })
    if (page.cursor === cursor) return cursor
    cursor = page.cursor
  }
}

async function allBoardEvents(team: Board, after = '0'): Promise<BoardEventView[]> {
  const out: BoardEventView[] = []
  let cursor = after
  for (;;) {
    const page = await team.poll({ after: cursor, all: true, wait: 0 })
    if (page.events.length > 0) out.push(...page.events)
    if (page.cursor === cursor) break
    cursor = page.cursor
  }
  return out
}

/**
 * Deterministic 5-scenario contextual Petri net conformance & storm simulation suite
 * (Scenarios 1-4 + 5A/5B/5C with all quantitative pass thresholds from petri-net-v2.md).
 */
export function registerPetriNetSuite(label: string, makeBoard: () => Promise<PetriBoardHandle>) {
  describe(`contextual Petri net 5-scenario suite (${label})`, () => {
    const cleanups: (() => Promise<void>)[] = []

    afterEach(async () => {
      vi.useRealTimers()
      for (const close of cleanups.splice(0).reverse()) await close()
    })

    async function setup() {
      const handle = await makeBoard()
      cleanups.push(() => handle.close())
      return handle.board
    }

    it('Scenario 1: overlapping file/scope write claims reject with 409 scope_conflict and expire with zero leaked locks', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-12-10T12:00:00.000Z'))
      const team = await setup()
      const alice = team.as('alice')
      const bob = team.as('bob')

      const { task: t1 } = await alice.tasks.create('work', 'Edit checkout pricing')
      const { task: t2 } = await bob.tasks.create('work', 'Refactor checkout subtree')
      const { task: t3 } = await bob.tasks.create('work', 'Edit billing invoice')

      // Alice claims exact file write scope.
      const c1 = await alice.tasks.claim(t1.id, {
        lease: 60,
        arcs: [{ placeKey: 'file:apps/api/checkout/pricing.ts', arcKind: 'write' }],
      })

      // Bob tries overlapping parent glob scope -> immediate 409 scope_conflict naming holder.
      const err1 = await expectBoardError(
        bob.tasks.claim(t2.id, {
          lease: 60,
          arcs: [{ placeKey: 'scope:apps/api/checkout/**', arcKind: 'write' }],
        }),
        409,
        'scope_conflict',
      )
      expect(err1.details).toMatchObject({
        holderTaskId: t1.id,
        holderEpoch: c1.epoch,
        scope: 'file:apps/api/checkout/pricing.ts',
        requestedScope: 'scope:apps/api/checkout/**',
        until: c1.until,
      })
      expect(typeof err1.details?.holderActor).toBe('string')

      // Disjoint sibling file succeeds concurrently.
      const c3 = await bob.tasks.claim(t3.id, {
        lease: 60,
        arcs: [{ placeKey: 'file:apps/api/billing/invoice.ts', arcKind: 'write' }],
      })

      // Mid-lease dynamic attach of overlapping exact file also fails non-blockingly with 409 scope_conflict.
      const err2 = await expectBoardError(
        c3.attachArcs([{ placeKey: 'file:apps/api/checkout/pricing.ts', arcKind: 'write' }]),
        409,
        'scope_conflict',
      )
      expect(err2.details?.holderTaskId).toBe(t1.id)

      // Advance clock past c1's 60s lease -> Bob's claim auto-expires c1 and succeeds with 0 leaked locks.
      vi.advanceTimersByTime(61_000)
      const c2 = await bob.tasks.claim(t2.id, {
        lease: 120,
        arcs: [{ placeKey: 'scope:apps/api/checkout/**', arcKind: 'write' }],
      })
      expect((await c2.arcs()).map((a) => [a.placeKey, a.arcKind])).toEqual([['scope:apps/api/checkout/**', 'write']])

      // Complete c2 -> releases scope immediately; another claim can take the exact file with 0 leaked locks.
      await c2.complete('refactored checkout')
      const { task: t4 } = await alice.tasks.create('work', 'Follow-up pricing tweak')
      const c4 = await alice.tasks.claim(t4.id, {
        lease: 60,
        arcs: [{ placeKey: 'file:apps/api/checkout/pricing.ts', arcKind: 'write' }],
      })
      const held = await team.places.list({ heldOnly: true })
      expect(held.places.map((p) => p.placeKey)).toEqual(['file:apps/api/checkout/pricing.ts'])
      await c4.complete('done')
      expect((await team.places.list({ heldOnly: true })).places).toEqual([])

      // Concurrent overlapping claims racing via Promise.all: atomic ifLastIndex allows exactly 1 winner and 1 409 scope_conflict.
      const { task: tRaceA } = await alice.tasks.create('work', 'Race A')
      const { task: tRaceB } = await bob.tasks.create('work', 'Race B')
      const race = await Promise.allSettled([
        alice.tasks.claim(tRaceA.id, { lease: 60, arcs: [{ placeKey: 'file:apps/api/checkout/race.ts', arcKind: 'write' }] }),
        bob.tasks.claim(tRaceB.id, { lease: 60, arcs: [{ placeKey: 'scope:apps/api/checkout/**', arcKind: 'write' }] }),
      ])
      const winners = race.filter((r): r is PromiseFulfilledResult<ClaimedTask> => r.status === 'fulfilled')
      const losers = race.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
      expect(winners).toHaveLength(1)
      expect(losers).toHaveLength(1)
      expect(losers[0]!.reason).toBeInstanceOf(BoardError)
      expect((losers[0]!.reason as BoardError).status).toBe(409)
      expect((losers[0]!.reason as BoardError).code).toBe('scope_conflict')
      await winners[0]!.value.complete('winner done')
      expect((await team.places.list({ heldOnly: true })).places).toEqual([])
    })

    it('Scenario 2: mid-flight contract drift delivers coalesced P1 steer + repin, while deaf claim hits 409 assumption_stale', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-12-10T12:00:00.000Z'))
      const team = await setup()
      const api = team.as('api')
      const web = team.as('web')
      const cli = team.as('cli')
      const adv = team.as('adv')

      // Establish contract:limits@rev1.
      const seed = await team.places.update({
        placeKey: 'contract:limits',
        kind: 'contract',
        digest: 'a1b2c3d4',
        changeKind: 'additive',
        summary: 'initial v1 limits',
      })
      expect(seed.place.rev).toBe(1)

      const { task: tApi } = await api.tasks.create('work', 'Update limits contract')
      const { task: tWeb } = await web.tasks.create('work', 'Web client limits')
      const { task: tCli } = await cli.tasks.create('work', 'CLI client limits')
      const { task: tAdv } = await adv.tasks.create('work', 'Advisory docs')

      const cApi = await api.tasks.claim(tApi.id, { lease: 300 })
      const cWeb = await web.tasks.claim(tWeb.id, {
        lease: 300,
        arcs: [{ placeKey: 'contract:limits', arcKind: 'read', onDrift: 'steer' }],
      })
      const cCli = await cli.tasks.claim(tCli.id, {
        lease: 300,
        arcs: [{ placeKey: 'contract:limits', arcKind: 'read', onDrift: 'steer' }],
      })
      const cAdv = await adv.tasks.claim(tAdv.id, {
        lease: 300,
        arcs: [{ placeKey: 'contract:limits', arcKind: 'read', onDrift: 'advisory' }],
      })

      // T_api completes producing contract:limits@rev2 (additive).
      await cApi.complete('added burst header', {
        produces: [
          {
            placeKey: 'contract:limits',
            kind: 'contract',
            digest: 'e5f60718',
            changeKind: 'additive',
            summary: 'added burst header',
          },
        ],
      })

      // Before 10s coalesce window elapses: 0 P1 deliveries.
      vi.advanceTimersByTime(STEER_COALESCE_MS - 1_000)
      const earlyRenew = await cWeb.renew(300)
      expect(earlyRenew.signals ?? []).toEqual([])
      expect(earlyRenew.dirtyCount).toBe(1)

      // After 10s coalesce window: T_web receives P1 steer via renew (and in log).
      vi.advanceTimersByTime(1_500)
      const dueRenew = await cWeb.renew(300)
      expect(dueRenew.signals).toHaveLength(1)
      expect(dueRenew.signals![0]).toMatchObject({
        signal: 'steer',
        tier: 'P1',
        hopDepth: 0,
        items: [{ placeKey: 'contract:limits', fromRev: 1, toRev: 2 }],
      })

      // T_web repins to rev2 and completes -> 200 OK.
      await cWeb.repin([{ placeKey: 'contract:limits', toRev: 2 }])
      const doneWeb = await cWeb.complete('adapted web to burst header')
      expect(doneWeb.task?.state).toBe('completed')

      // Advisory claim is NOT fenced -> 200 OK without repin.
      const doneAdv = await cAdv.complete('docs updated')
      expect(doneAdv.task?.state).toBe('completed')

      // Deaf T_cli ignores steer and calls complete -> deterministic 409 assumption_stale.
      const staleErr = await expectBoardError(cCli.complete('stale cli work'), 409, 'assumption_stale')
      expect(staleErr.details?.dirtyArcs).toEqual([
        expect.objectContaining({ placeKey: 'contract:limits', pinnedRev: 1, toRev: 2 }),
      ])

      // Once T_cli repins, complete succeeds.
      await cCli.repin([{ placeKey: 'contract:limits', toRev: 2 }])
      const doneCli = await cCli.complete('reconciled cli')
      expect(doneCli.task?.state).toBe('completed')
    })

    it('Scenario 3: P0 inhibitor atomically cancels all 6 claims in <1s, rejects late renew/complete with 409 inhibited, and frees write scopes', async () => {
      const team = await setup()
      const workers = Array.from({ length: 6 }, (_, i) => team.as(`worker-${i}`))

      const claims = []
      for (let i = 0; i < 6; i++) {
        const { task } = await workers[i]!.tasks.create('work', `Goal 42 child ${i}`)
        const claim = await workers[i]!.tasks.claim(task.id, {
          lease: 300,
          arcs: [
            { placeKey: `file:src/child-${i}.ts`, arcKind: 'write' },
            { placeKey: 'goal:42:canceled', arcKind: 'inhibit' },
          ],
        })
        claims.push(claim)
      }

      const cursorBeforeInhibit = await currentCursor(team)
      const t0 = performance.now()
      const inhibited = await team.places.inhibit({
        placeKey: 'goal:42:canceled',
        kind: 'goal',
        reason: 'parent goal 42 canceled by coordinator',
      })
      const elapsedMs = performance.now() - t0
      expect(inhibited.canceled).toBe(6)
      expect(inhibited.place.inhibited).toBe(true)
      expect(elapsedMs).toBeLessThan(1000)

      // All 6 claims received P0 cancel signals in the log immediately.
      const afterEvents = await allBoardEvents(team, cursorBeforeInhibit)
      const cancelSignals = afterEvents.filter(
        (ev) => ev.type === 'claim.signaled' && (ev.payload as { signal?: string; tier?: string }).signal === 'cancel',
      )
      expect(cancelSignals).toHaveLength(6)
      for (const ev of cancelSignals) {
        expect((ev.payload as { tier: string }).tier).toBe('P0')
      }

      // Any late renew / complete / repin / attachArcs gets 409 inhibited.
      for (const claim of claims) {
        await expectBoardError(claim.renew(300), 409, 'inhibited')
        await expectBoardError(claim.complete('too late'), 409, 'inhibited')
        await expectBoardError(claim.repin([{ placeKey: 'goal:42:canceled', toRev: 1 }]), 409, 'inhibited')
        await expectBoardError(claim.attachArcs([{ placeKey: 'file:src/other.ts', arcKind: 'read' }]), 409, 'inhibited')
      }

      // Runners abort and release -> all 6 write scopes released with 0 leaked locks.
      for (const claim of claims) {
        await claim.release()
      }
      expect((await team.places.list({ heldOnly: true })).places).toEqual([])

      // New claim attempting to guard on the still-inhibited place fails with 409 inhibited.
      const { task: tNew } = await team.tasks.create('work', 'Blocked while inhibited')
      await expectBoardError(
        team.tasks.claim(tNew.id, {
          lease: 60,
          arcs: [
            { placeKey: 'file:src/child-0.ts', arcKind: 'write' },
            { placeKey: 'goal:42:canceled', arcKind: 'inhibit' },
          ],
        }),
        409,
        'inhibited',
      )

      // After clearing the inhibitor, claiming with the previously held write scope succeeds cleanly.
      const cleared = await team.places.clear({ placeKey: 'goal:42:canceled', reason: 'resumed' })
      expect(cleared.place.inhibited).toBe(false)
      const freshClaim = await team.tasks.claim(tNew.id, {
        lease: 60,
        arcs: [
          { placeKey: 'file:src/child-0.ts', arcKind: 'write' },
          { placeKey: 'goal:42:canceled', arcKind: 'inhibit' },
        ],
      })
      await freshClaim.complete('ok')
    })

    it('Scenario 4: shared barrel & types file fan-out uses 1 place row, 8 arc rows, 0 signals on unrelated/additive edits, and exact 2/8 on TypeA & transitive InternalId edits', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-12-10T12:00:00.000Z'))
      const team = await setup()

      const typesV1 = `
        type InternalId = string
        export type TypeA = { id: InternalId; name: string }
        export type TypeB = { count: number }
        export type TypeC = { active: boolean }
        export type TypeD = { tag: string }
      `
      const barrelV1 = `
        export { TypeA, TypeB, TypeC, TypeD } from './types'
      `
      const filesV1: Record<string, string> = {
        'src/types.ts': typesV1,
        'src/index.ts': barrelV1,
        'src/consumer-a.ts': `import { TypeA } from './index'\nexport const a: TypeA = { id: '1', name: 'x' }`,
        'src/consumer-bc.ts': `import { TypeB, TypeC } from './index'\nexport const b: TypeB = { count: 1 }\nexport const c: TypeC = { active: true }`,
      }

      const digestsV1 = computeSymbolDigests(typesV1)
      expect(digestsV1.symbolDigests).not.toBeNull()

      // Seed iface:src/types.ts via initial writer task commit (commit-only place).
      const { task: tSeed } = await team.tasks.create('work', 'Seed src/types.ts')
      const cSeed = await team.tasks.claim(tSeed.id, { lease: 300 })
      await cSeed.complete('seeded types', {
        produces: [
          {
            placeKey: 'iface:src/types.ts',
            kind: 'iface',
            digest: digestsV1.digest,
            symbolDigests: digestsV1.symbolDigests,
            changeKind: 'additive',
          },
        ],
      })

      // Resolve barrel imports for 2 TypeA consumers and 6 TypeB/TypeC consumers.
      const resolvedA = resolveBarrelImports(filesV1, 'src/consumer-a.ts')
      const resolvedBC = resolveBarrelImports(filesV1, 'src/consumer-bc.ts')
      expect(resolvedA).toEqual([{ placeKey: 'iface:src/types.ts', selectors: ['TypeA'] }])
      expect(resolvedBC).toEqual([{ placeKey: 'iface:src/types.ts', selectors: ['TypeB', 'TypeC'] }])

      const typeAClaims = []
      const typeBCClaims = []
      for (let i = 0; i < 2; i++) {
        const w = team.as(`reader-a-${i}`)
        const { task } = await w.tasks.create('work', `Consumer A ${i}`)
        typeAClaims.push(
          await w.tasks.claim(task.id, {
            lease: 600,
            arcs: resolvedA.map((r) => ({ placeKey: r.placeKey, arcKind: 'read' as const, selectors: r.selectors })),
          }),
        )
      }
      for (let i = 0; i < 6; i++) {
        const w = team.as(`reader-bc-${i}`)
        const { task } = await w.tasks.create('work', `Consumer BC ${i}`)
        typeBCClaims.push(
          await w.tasks.claim(task.id, {
            lease: 600,
            arcs: resolvedBC.map((r) => ({ placeKey: r.placeKey, arcKind: 'read' as const, selectors: r.selectors })),
          }),
        )
      }

      // Cardinality check: 1 board_places row for iface:src/types.ts and 8 arc rows (1 per claim, not per-symbol).
      const ifacePlaces = await team.places.list({ kind: 'iface' })
      expect(ifacePlaces.places).toHaveLength(1)
      expect(ifacePlaces.places[0]!.placeKey).toBe('iface:src/types.ts')
      let totalArcRows = 0
      for (const c of [...typeAClaims, ...typeBCClaims]) totalArcRows += (await c.arcs()).length
      expect(totalArcRows).toBe(8)

      // (a) Comment + private helper + new export type TypeE + barrel re-export -> 0 of 8 signaled.
      const typesV2 = `
        // Added documentation comment
        function privateHelper(n: number) { return n + 1 }
        type InternalId = string
        export type TypeA = { id: InternalId; name: string }
        export type TypeB = { count: number }
        export type TypeC = { active: boolean }
        export type TypeD = { tag: string }
        export type TypeE = { extra: number }
      `
      const digestsV2 = computeSymbolDigests(typesV2)
      const { task: tW1 } = await team.tasks.create('work', 'Add TypeE + private helper')
      const cW1 = await team.tasks.claim(tW1.id, { lease: 300 })
      const cursorBeforeA = await currentCursor(team)
      await cW1.complete('added TypeE', {
        produces: [
          {
            placeKey: 'iface:src/types.ts',
            kind: 'iface',
            digest: digestsV2.digest,
            symbolDigests: digestsV2.symbolDigests,
            changeKind: 'additive',
          },
        ],
      })
      vi.advanceTimersByTime(STEER_COALESCE_MS + 1_000)
      const flushA = await team.tasks.flushSignals()
      expect(flushA).toEqual({ delivered: 0, parked: 0, fenced: 0 })
      const signalsA = (await allBoardEvents(team, cursorBeforeA)).filter((e) => e.type === 'claim.signaled')
      expect(signalsA).toHaveLength(0)

      // (b) Edit TypeA -> exactly 2 TypeA claims steered, 0 of 6 unrelated signaled, 0 canceled.
      const typesV3 = `
        function privateHelper(n: number) { return n + 1 }
        type InternalId = string
        export type TypeA = { id: InternalId; name: string; version: number }
        export type TypeB = { count: number }
        export type TypeC = { active: boolean }
        export type TypeD = { tag: string }
        export type TypeE = { extra: number }
      `
      const digestsV3 = computeSymbolDigests(typesV3)
      const { task: tW2 } = await team.tasks.create('work', 'Edit TypeA')
      const cW2 = await team.tasks.claim(tW2.id, { lease: 300 })
      const cursorBeforeB = await currentCursor(team)
      await cW2.complete('edited TypeA', {
        produces: [
          {
            placeKey: 'iface:src/types.ts',
            kind: 'iface',
            digest: digestsV3.digest,
            symbolDigests: digestsV3.symbolDigests,
            changeKind: 'additive',
          },
        ],
      })
      vi.advanceTimersByTime(STEER_COALESCE_MS + 1_000)
      const flushB = await team.tasks.flushSignals()
      expect(flushB.delivered).toBe(2)
      const signalsB = (await allBoardEvents(team, cursorBeforeB)).filter((e) => e.type === 'claim.signaled')
      expect(signalsB).toHaveLength(2)
      const signaledIdsB = signalsB.map((e) => (e.payload as { id: string }).id).sort()
      expect(signaledIdsB).toEqual(typeAClaims.map((c) => c.task.id).sort())
      for (const ev of signalsB) {
        const p = ev.payload as { signal: string; tier: string; items: { changedSymbols?: string[] }[] }
        expect(p.signal).toBe('steer')
        expect(p.tier).toBe('P1')
        expect(p.items[0]?.changedSymbols).toEqual(['TypeA'])
      }

      // Repin the 2 TypeA claims to rev 3 before testing (c).
      for (const c of typeAClaims) {
        await c.repin([{ placeKey: 'iface:src/types.ts', toRev: 3, toDigests: { TypeA: digestsV3.symbolDigests!.TypeA! } }])
      }

      // (c) Edit non-exported InternalId referenced by TypeA -> exactly 2 TypeA claims steered via transitive hash, 0 of 6 unrelated signaled.
      vi.advanceTimersByTime(STEER_COOLDOWN_MS + 1_000)
      const typesV4 = `
        function privateHelper(n: number) { return n + 1 }
        type InternalId = string | number
        export type TypeA = { id: InternalId; name: string; version: number }
        export type TypeB = { count: number }
        export type TypeC = { active: boolean }
        export type TypeD = { tag: string }
        export type TypeE = { extra: number }
      `
      const digestsV4 = computeSymbolDigests(typesV4)
      expect(digestsV4.symbolDigests!.TypeA).not.toBe(digestsV3.symbolDigests!.TypeA)
      expect(digestsV4.symbolDigests!.TypeB).toBe(digestsV3.symbolDigests!.TypeB)
      expect(digestsV4.symbolDigests!.TypeC).toBe(digestsV3.symbolDigests!.TypeC)

      const { task: tW3 } = await team.tasks.create('work', 'Edit InternalId')
      const cW3 = await team.tasks.claim(tW3.id, { lease: 300 })
      const cursorBeforeC = await currentCursor(team)
      await cW3.complete('edited InternalId', {
        produces: [
          {
            placeKey: 'iface:src/types.ts',
            kind: 'iface',
            digest: digestsV4.digest,
            symbolDigests: digestsV4.symbolDigests,
            changeKind: 'additive',
          },
        ],
      })
      vi.advanceTimersByTime(STEER_COALESCE_MS + 1_000)
      const flushC = await team.tasks.flushSignals()
      expect(flushC.delivered).toBe(2)
      const signalsC = (await allBoardEvents(team, cursorBeforeC)).filter((e) => e.type === 'claim.signaled')
      expect(signalsC).toHaveLength(2)
      expect(signalsC.map((e) => (e.payload as { id: string }).id).sort()).toEqual(
        typeAClaims.map((c) => c.task.id).sort(),
      )

      // All 6 unrelated TypeB/TypeC claims have 0 dirty arcs and complete cleanly without ever repinning.
      for (const c of typeBCClaims) {
        const done = await c.complete('unaffected')
        expect(done.task?.state).toBe('completed')
      }
    })

    it('Scenario 5A: commit-only place rejection, silent repin, MAX_WAVE_HOPS=3 dampening + commit fence, and cycle_detected breaker', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-12-10T12:00:00.000Z'))
      const team = await setup()

      // Mid-turn place.updated on code/interface place -> 409 commit_only_place (0 outbound signals).
      await expectBoardError(
        team.places.update({ placeKey: 'iface:src/b1.ts', kind: 'iface', digest: '11111111' }),
        409,
        'commit_only_place',
      )
      await expectBoardError(
        team.places.update({ placeKey: 'file:src/b1.ts', kind: 'file', digest: '11111111' }),
        409,
        'commit_only_place',
      )

      // Build 4-hop chain: A -> (B1, B2) -> (C1, C2) -> (D1, D2) -> F1.
      const mkClaim = async (name: string, readPlace?: string) => {
        const w = team.as(name)
        const { task } = await w.tasks.create('work', name)
        return w.tasks.claim(task.id, {
          lease: 600,
          ...(readPlace ? { arcs: [{ placeKey: readPlace, arcKind: 'read' as const, pinnedRev: 0 }] } : {}),
        })
      }

      const cA = await mkClaim('hop-a')
      const cB1 = await mkClaim('hop-b1', 'iface:src/a.ts')
      const cB2 = await mkClaim('hop-b2', 'iface:src/a.ts')
      const cC1 = await mkClaim('hop-c1', 'iface:src/b1.ts')
      const cC2 = await mkClaim('hop-c2', 'iface:src/b1.ts')
      const cD1 = await mkClaim('hop-d1', 'iface:src/c1.ts')
      const cD2 = await mkClaim('hop-d2', 'iface:src/c1.ts')
      const cF1 = await mkClaim('hop-f1', 'iface:src/d1.ts')

      // Hop 0: A completes producing iface:src/a.ts -> steers B1, B2.
      await cA.complete('A done', {
        produces: [{ placeKey: 'iface:src/a.ts', kind: 'iface', digest: 'aaaa0001', changeKind: 'additive' }],
      })
      vi.advanceTimersByTime(STEER_COALESCE_MS + 1_000)
      expect((await team.tasks.flushSignals()).delivered).toBe(2)

      // B1 repins -> verify repin emits 0 place.updated events.
      const cursorBeforeRepin = await currentCursor(team)
      await cB1.repin([{ placeKey: 'iface:src/a.ts', toRev: 1 }])
      const repinEvents = await allBoardEvents(team, cursorBeforeRepin)
      expect(repinEvents.filter((e) => e.type === 'place.updated')).toHaveLength(0)
      expect(repinEvents.filter((e) => e.type === 'claim.signaled')).toHaveLength(0)

      // Hop 1: B1 completes producing iface:src/b1.ts -> steers C1, C2.
      await cB1.complete('B1 done', {
        produces: [{ placeKey: 'iface:src/b1.ts', kind: 'iface', digest: 'bbbb0001', changeKind: 'additive' }],
      })
      vi.advanceTimersByTime(STEER_COALESCE_MS + 1_000)
      expect((await team.tasks.flushSignals()).delivered).toBe(2)

      // Hop 2: C1 repins and completes producing iface:src/c1.ts -> steers D1, D2.
      await cC1.repin([{ placeKey: 'iface:src/b1.ts', toRev: 1 }])
      await cC1.complete('C1 done', {
        produces: [{ placeKey: 'iface:src/c1.ts', kind: 'iface', digest: 'cccc0001', changeKind: 'additive' }],
      })
      vi.advanceTimersByTime(STEER_COALESCE_MS + 1_000)
      expect((await team.tasks.flushSignals()).delivered).toBe(2)

      // Hop 3 (>= MAX_WAVE_HOPS): D1 repins and completes producing iface:src/d1.ts -> dampened!
      await cD1.repin([{ placeKey: 'iface:src/c1.ts', toRev: 1 }])
      const cursorBeforeHop3 = await currentCursor(team)
      await cD1.complete('D1 done', {
        produces: [{ placeKey: 'iface:src/d1.ts', kind: 'iface', digest: 'dddd0001', changeKind: 'additive' }],
      })
      vi.advanceTimersByTime(STEER_COALESCE_MS + 1_000)
      const hop3Flush = await team.tasks.flushSignals(cF1.task.id)
      expect(hop3Flush.delivered).toBe(0)

      const hop3Events = await allBoardEvents(team, cursorBeforeHop3)
      const maxHopsDampen = hop3Events.filter(
        (e) => e.type === 'wave.dampened' && (e.payload as { reason: string }).reason === 'max_hops',
      )
      expect(maxHopsDampen).toHaveLength(1)
      expect(maxHopsDampen[0]!.payload).toMatchObject({
        hopDepth: MAX_WAVE_HOPS,
        placeKey: 'iface:src/d1.ts',
        reason: 'max_hops',
        affectedCount: 1,
      })
      // Zero mid-turn P1 pushes to F1.
      expect(
        hop3Events.filter((e) => e.type === 'claim.signaled' && (e.payload as { id: string }).id === cF1.task.id),
      ).toHaveLength(0)

      // Yet F1 is STILL protected by commit-time fence: 409 assumption_stale on unrepinned complete.
      await expectBoardError(cF1.complete('F1 stale'), 409, 'assumption_stale')
      await cF1.repin([{ placeKey: 'iface:src/d1.ts', toRev: 1 }])
      expect((await cF1.complete('F1 reconciled')).task?.state).toBe('completed')

      // Release unused sibling claims cleanly.
      await cB2.release()
      await cC2.release()
      await cD2.release()

      // Cycle breaker (E1 <-> E2 on p1 / p2):
      const cE1 = await mkClaim('cyc-e1')
      const cE2 = await mkClaim('cyc-e2', 'iface:src/p1.ts')
      const cE1Prime = await mkClaim('cyc-e1-prime', 'iface:src/p2.ts')
      const cE2Watcher = await mkClaim('cyc-e2-watcher', 'iface:src/p1.ts')

      // E1 produces p1 (hop 0, lineage=[p1]) -> E2 absorbs p1, produces p2 (hop 1, lineage=[p1, p2]).
      await cE1.complete('E1 produces p1', {
        produces: [{ placeKey: 'iface:src/p1.ts', kind: 'iface', digest: '1111aaaa', changeKind: 'additive' }],
      })
      vi.advanceTimersByTime(STEER_COALESCE_MS + 1_000)
      await team.tasks.flushSignals(cE2.task.id)
      await cE2.repin([{ placeKey: 'iface:src/p1.ts', toRev: 1 }])
      await cE2.complete('E2 produces p2', {
        produces: [{ placeKey: 'iface:src/p2.ts', kind: 'iface', digest: '2222bbbb', changeKind: 'additive' }],
      })
      vi.advanceTimersByTime(STEER_COALESCE_MS + 1_000)
      await team.tasks.flushSignals(cE1Prime.task.id)
      await cE1Prime.repin([{ placeKey: 'iface:src/p2.ts', toRev: 1 }])

      // Repin watcher to rev 1 so only the cyclic rev 2 update would affect it.
      await cE2Watcher.repin([{ placeKey: 'iface:src/p1.ts', toRev: 1 }])
      const cursorBeforeCycle = await currentCursor(team)

      // E1' completes producing p1 again (already in lineage!) -> wave.dampened(cycle_detected), 0 ping-pong pushes!
      await cE1Prime.complete('E1 prime loops back to p1', {
        produces: [{ placeKey: 'iface:src/p1.ts', kind: 'iface', digest: '1111cccc', changeKind: 'additive' }],
      })
      vi.advanceTimersByTime(STEER_COALESCE_MS + 1_000)
      expect((await team.tasks.flushSignals(cE2Watcher.task.id)).delivered).toBe(0)

      const cycleEvents = await allBoardEvents(team, cursorBeforeCycle)
      const cycleDampen = cycleEvents.filter(
        (e) => e.type === 'wave.dampened' && (e.payload as { reason: string }).reason === 'cycle_detected',
      )
      expect(cycleDampen).toHaveLength(1)
      expect(cycleDampen[0]!.payload).toMatchObject({
        placeKey: 'iface:src/p1.ts',
        reason: 'cycle_detected',
        affectedCount: 1,
      })
      expect(cycleEvents.filter((e) => e.type === 'claim.signaled')).toHaveLength(0)
      // Watcher is still commit-fenced on rev 2.
      await expectBoardError(cE2Watcher.complete('stale watcher'), 409, 'assumption_stale')
    })

    it('Scenario 5B: asymmetric fan-out cap dampens 12 steer readers to P2 while P0 inhibitor still cancels 12/12 in <1s', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-12-10T12:00:00.000Z'))
      const team = await setup()

      // Seed iface:src/core.ts with CoreCtx.
      const { task: tSeed } = await team.tasks.create('work', 'Seed core.ts')
      const cSeed = await team.tasks.claim(tSeed.id, { lease: 300 })
      await cSeed.complete('seed core', {
        produces: [
          {
            placeKey: 'iface:src/core.ts',
            kind: 'iface',
            digest: 'c0re0001',
            symbolDigests: { CoreCtx: 'c0re0001' },
            changeKind: 'additive',
          },
        ],
      })

      const N = 12
      expect(N).toBeGreaterThan(MAX_FANOUT_PER_UPDATE)
      const readers = []
      for (let i = 0; i < N; i++) {
        const w = team.as(`core-reader-${i}`)
        const { task } = await w.tasks.create('work', `Core reader ${i}`)
        readers.push(
          await w.tasks.claim(task.id, {
            lease: 600,
            arcs: [
              { placeKey: 'iface:src/core.ts', arcKind: 'read', selectors: ['CoreCtx'] },
              { placeKey: 'goal:99:canceled', arcKind: 'inhibit' },
            ],
          }),
        )
      }

      // Additive CoreCtx update hits 12 > MAX_FANOUT_PER_UPDATE (8) -> 0 mid-turn P1 pushes, 1 wave.dampened(fanout_cap, 12), all 12 dirty.
      const { task: tWriter } = await team.tasks.create('work', 'Update CoreCtx')
      const cWriter = await team.tasks.claim(tWriter.id, { lease: 300 })
      const cursorBeforeUpdate = await currentCursor(team)
      await cWriter.complete('updated CoreCtx', {
        produces: [
          {
            placeKey: 'iface:src/core.ts',
            kind: 'iface',
            digest: 'c0re0002',
            symbolDigests: { CoreCtx: 'c0re0002' },
            changeKind: 'additive',
          },
        ],
      })
      vi.advanceTimersByTime(STEER_COALESCE_MS + 1_000)
      const flushed = await team.tasks.flushSignals()
      expect(flushed.delivered).toBe(0)

      const updateEvents = await allBoardEvents(team, cursorBeforeUpdate)
      const fanoutDampen = updateEvents.filter(
        (e) => e.type === 'wave.dampened' && (e.payload as { reason: string }).reason === 'fanout_cap',
      )
      expect(fanoutDampen).toHaveLength(1)
      expect(fanoutDampen[0]!.payload).toMatchObject({
        placeKey: 'iface:src/core.ts',
        reason: 'fanout_cap',
        affectedCount: 12,
      })
      expect(updateEvents.filter((e) => e.type === 'claim.signaled')).toHaveLength(0)

      // All 12 arcs are marked dirty and fenced against stale completion.
      for (const r of readers) {
        const arcs = await r.arcs()
        const readArc = arcs.find((a) => a.placeKey === 'iface:src/core.ts')
        expect(readArc?.dirty).toBe(true)
        expect(readArc?.dirtyMeta?.tier).toBe('P2')
      }
      await expectBoardError(readers[0]!.complete('stale core'), 409, 'assumption_stale')

      // Now inhibit goal:99:canceled -> uncapped P0 cancel hits all 12/12 immediately (<1s).
      const cursorBeforeInhibit = await currentCursor(team)
      const t0 = performance.now()
      const inh = await team.places.inhibit({ placeKey: 'goal:99:canceled', kind: 'goal', reason: 'abort storm' })
      const elapsedMs = performance.now() - t0
      expect(inh.canceled).toBe(12)
      expect(elapsedMs).toBeLessThan(1000)

      const inhEvents = await allBoardEvents(team, cursorBeforeInhibit)
      const cancels = inhEvents.filter(
        (e) => e.type === 'claim.signaled' && (e.payload as { signal: string; tier: string }).signal === 'cancel',
      )
      expect(cancels).toHaveLength(12)
      for (const ev of cancels) {
        expect((ev.payload as { tier: string }).tier).toBe('P0')
      }
      await expectBoardError(readers[0]!.complete('after inhibit'), 409, 'inhibited')
    })

    it('Scenario 5C: 5-commit burst coalesces 5->1 (80% reduction), 45s cooldown holds t=15s, budget caps P1 <= 3, P0 bypasses cooldown+budget in <1s, and park mode works', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      const tStart = Date.parse('2026-12-10T12:00:00.000Z')
      vi.setSystemTime(tStart)
      const team = await setup()
      const worker = team.as('steady-worker')

      const { task: tWorker } = await worker.tasks.create('work', 'Long-running worker')
      const cWorker = await worker.tasks.claim(tWorker.id, {
        lease: 900,
        onBudgetExhausted: 'fence_only',
        arcs: [
          { placeKey: 'contract:shared', arcKind: 'read', pinnedRev: 0, onDrift: 'steer' },
          { placeKey: 'goal:thrash:canceled', arcKind: 'inhibit' },
        ],
      })

      const pushCommit = async (atSec: number, idx: number) => {
        vi.setSystemTime(tStart + atSec * 1000)
        await team.places.update({
          placeKey: 'contract:shared',
          kind: 'contract',
          digest: `0000000${idx}`,
          changeKind: 'additive',
          summary: `commit ${idx}`,
        })
      }

      const cursorStart = await currentCursor(team)

      // Burst of 5 additive commits at t=0, 1, 2, 3, 4s.
      for (let i = 0; i < 5; i++) await pushCommit(i, i + 1)

      // At t=9s (before 10s coalesce expires): 0 P1 deliveries.
      vi.setSystemTime(tStart + 9_000)
      expect((await team.tasks.flushSignals(tWorker.id)).delivered).toBe(0)

      // At t=10.5s: 5 commits collapse into 1 P1 batch (80% reduction).
      vi.setSystemTime(tStart + 10_500)
      const b1 = await team.tasks.flushSignals(tWorker.id)
      expect(b1.delivered).toBe(1)

      // Commit 6 at t=15s; at t=26s (past 10s coalesce, inside 45s cooldown from t=10.5s): 0 immediate pushes!
      await pushCommit(15, 6)
      vi.setSystemTime(tStart + 26_000)
      expect((await team.tasks.flushSignals(tWorker.id)).delivered).toBe(0)

      // At t=56s (45.5s after t=10.5s cooldown): 2nd P1 batch delivered.
      vi.setSystemTime(tStart + 56_000)
      expect((await team.tasks.flushSignals(tWorker.id)).delivered).toBe(1)

      // Commit 7 at t=60s; cooldown lasts until t=101s; flush at t=105s -> 3rd P1 batch (budget now 3/3).
      await pushCommit(60, 7)
      vi.setSystemTime(tStart + 72_000)
      expect((await team.tasks.flushSignals(tWorker.id)).delivered).toBe(0)
      vi.setSystemTime(tStart + 105_000)
      expect((await team.tasks.flushSignals(tWorker.id)).delivered).toBe(1)

      // Commits 8 (t=120s) and 9 (t=180s): budget exhausted (3/3) -> 0 additional P1 deliveries (P2 fence-only).
      await pushCommit(120, 8)
      vi.setSystemTime(tStart + 165_000)
      const f8 = await team.tasks.flushSignals(tWorker.id)
      expect(f8.delivered).toBe(0)
      expect(f8.fenced).toBe(1)

      await pushCommit(180, 9)
      vi.setSystemTime(tStart + 189_000)
      const f9 = await team.tasks.flushSignals(tWorker.id)
      expect(f9.delivered).toBe(0)

      // Total P1 steer deliveries across all 9 commits <= MAX_STEERS_PER_CLAIM (3).
      const midEvents = await allBoardEvents(team, cursorStart)
      const p1Steers = midEvents.filter(
        (e) =>
          e.type === 'claim.signaled' &&
          (e.payload as { id: string; signal: string; tier: string }).id === tWorker.id &&
          (e.payload as { signal: string; tier: string }).signal === 'steer' &&
          (e.payload as { tier: string }).tier === 'P1',
      )
      expect(p1Steers).toHaveLength(MAX_STEERS_PER_CLAIM)
      // Verify first batch coalesced rev 0 -> 5 (5 commits -> 1 batch).
      expect((p1Steers[0]!.payload as { items: { fromRev: number; toRev: number }[] }).items).toEqual([
        expect.objectContaining({ fromRev: 0, toRev: 5 }),
      ])

      // Commit-time fence still protects the 9th commit.
      const stale = await expectBoardError(cWorker.complete('attempt with rev 9 dirty'), 409, 'assumption_stale')
      expect(stale.details?.dirtyArcs).toEqual([expect.objectContaining({ placeKey: 'contract:shared', toRev: 9 })])

      // At t=190s: P0 breaking contract update bypasses cooldown + exhausted budget and delivers cancel in <1s.
      vi.setSystemTime(tStart + 190_000)
      const cursorBeforeP0 = await currentCursor(team)
      const wallStart = performance.now()
      const p0Res = await team.places.update({
        placeKey: 'contract:shared',
        kind: 'contract',
        digest: 'deadbeef',
        changeKind: 'breaking',
        summary: 'removed legacy endpoint',
      })
      expect(performance.now() - wallStart).toBeLessThan(1000)
      expect(p0Res.signaled).toBe(1)

      const p0Events = await allBoardEvents(team, cursorBeforeP0)
      const p0Cancels = p0Events.filter(
        (e) => e.type === 'claim.signaled' && (e.payload as { signal: string; tier: string }).tier === 'P0',
      )
      expect(p0Cancels).toHaveLength(1)
      expect(p0Cancels[0]!.payload).toMatchObject({
        id: tWorker.id,
        signal: 'cancel',
        tier: 'P0',
        invalidationReason: 'breaking',
      })
      await expectBoardError(cWorker.renew(300), 409, 'claim_invalidated')
      await expectBoardError(cWorker.complete('too late'), 409, 'claim_invalidated')

      // Also verify `onBudgetExhausted: 'park'` parks the task and frees write scopes cleanly.
      const parkWorker = team.as('park-worker')
      const { task: tPark } = await parkWorker.tasks.create('work', 'Parkable volatile task')
      const cPark = await parkWorker.tasks.claim(tPark.id, {
        lease: 900,
        onBudgetExhausted: 'park',
        arcs: [
          { placeKey: 'file:src/volatile.ts', arcKind: 'write' },
          { placeKey: 'contract:volatile', arcKind: 'read', pinnedRev: 0, onDrift: 'steer' },
        ],
      })
      let clockMs = tStart + 250_000
      for (let i = 1; i <= MAX_STEERS_PER_CLAIM; i++) {
        vi.setSystemTime(clockMs)
        await team.places.update({ placeKey: 'contract:volatile', kind: 'contract', digest: `1111000${i}`, changeKind: 'additive' })
        clockMs += STEER_COALESCE_MS + 1_000
        vi.setSystemTime(clockMs)
        expect((await team.tasks.flushSignals(tPark.id)).delivered).toBe(1)
        clockMs += STEER_COOLDOWN_MS + 1_000
      }
      // 4th wave triggers park + task.blocked + releases write scope!
      vi.setSystemTime(clockMs)
      await team.places.update({ placeKey: 'contract:volatile', kind: 'contract', digest: '11110004', changeKind: 'additive' })
      clockMs += STEER_COALESCE_MS + 1_000
      vi.setSystemTime(clockMs)
      const parked = await team.tasks.flushSignals(tPark.id)
      expect(parked).toEqual({ delivered: 0, parked: 1, fenced: 0 })

      const afterPark = (await team.thread(tPark.id)).message
      expect(afterPark.task?.state).toBe('blocked')
      expect(afterPark.task?.blocked?.kind).toBe('budget_exhausted')
      // Write scope was released when task parked.
      expect((await team.places.list({ heldOnly: true })).places.find((p) => p.placeKey === 'file:src/volatile.ts')).toBeUndefined()
      await expectBoardError(cPark.complete('already parked'), 409, 'claim_lost')
    })
  })
}
