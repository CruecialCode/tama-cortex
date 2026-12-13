import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  computeSymbolDigests,
  MAX_SYMBOLS_PER_PLACE,
  resolveBarrelImports,
  writeScopesOverlap,
} from '../src/contract/petri.ts'
import { sqlite } from '../src/store/sqlite.ts'
import { memoryBlob } from '../src/server/blob.ts'
import { mount, testAuth, testBoard, testLocal } from './harness.ts'
import { registerPetriNetSuite } from './petri-net-suite.ts'

describe('contextual Petri net pure helpers', () => {
  it('checks hierarchical write-scope overlap accurately across exact files, directory globs, and siblings', () => {
    expect(writeScopesOverlap('file:apps/api/checkout/pricing.ts', 'file:apps/api/checkout/pricing.ts')).toBe(true)
    expect(writeScopesOverlap('scope:apps/api/checkout/**', 'file:apps/api/checkout/pricing.ts')).toBe(true)
    expect(writeScopesOverlap('file:apps/api/checkout/pricing.ts', 'scope:apps/api/checkout/**')).toBe(true)
    expect(writeScopesOverlap('scope:apps/api/**', 'scope:apps/api/checkout/**')).toBe(true)
    expect(writeScopesOverlap('scope:apps/api/checkout/**', 'file:apps/api/checkout-v2/pricing.ts')).toBe(false)
    expect(writeScopesOverlap('file:apps/api/checkout/pricing.ts', 'file:apps/api/billing/invoice.ts')).toBe(false)
    expect(writeScopesOverlap('contract:limits', 'contract:limits')).toBe(true)
    expect(writeScopesOverlap('contract:limits', 'contract:limits-v2')).toBe(false)
  })

  it('computes intra-file transitive symbolDigests and falls back to coarse digest above MAX_SYMBOLS_PER_PLACE', () => {
    const base = `
      type Secret = { key: string }
      export type A = { s: Secret }
      export type B = { n: number }
      export function run(x: B): number { return x.n + 1 }
    `
    const sameWithNoise = `
      // comment ignored
      function localOnly() { return 42 }
      type Secret = { key: string }
      export type A = { s: Secret }
      export type B = { n: number }
      export function run(x: B): number { return x.n + 999 }
      export type Added = { ok: boolean }
    `
    const editedLocalRef = `
      type Secret = { key: string; rotatedAt: number }
      export type A = { s: Secret }
      export type B = { n: number }
      export function run(x: B): number { return x.n + 1 }
    `
    const d1 = computeSymbolDigests(base)
    const d2 = computeSymbolDigests(sameWithNoise)
    const d3 = computeSymbolDigests(editedLocalRef)

    expect(d2.symbolDigests!.A).toBe(d1.symbolDigests!.A)
    expect(d2.symbolDigests!.B).toBe(d1.symbolDigests!.B)
    expect(d2.symbolDigests!.run).toBe(d1.symbolDigests!.run)
    expect(d2.symbolDigests!.Added).toBeDefined()

    // Transitive local dependency change updates A only, leaving B and run untouched.
    expect(d3.symbolDigests!.A).not.toBe(d1.symbolDigests!.A)
    expect(d3.symbolDigests!.B).toBe(d1.symbolDigests!.B)
    expect(d3.symbolDigests!.run).toBe(d1.symbolDigests!.run)

    // Exceeding MAX_SYMBOLS_PER_PLACE falls back to coarse digest (symbolDigests: null).
    const huge = Array.from({ length: MAX_SYMBOLS_PER_PLACE + 5 }, (_, i) => `export type T${i} = number`).join('\n')
    const dHuge = computeSymbolDigests(huge)
    expect(dHuge.symbolDigests).toBeNull()
    expect(dHuge.digest.length).toBeGreaterThan(0)
  })

  it('resolves barrel re-exports (named and export *) to their defining module and ignores non-semantic churn files', () => {
    const files: Record<string, string> = {
      'src/a.ts': `export type TypeA = { a: string }`,
      'src/b.ts': `export type TypeB = { b: number }\nexport type TypeC = { c: boolean }`,
      'src/index.ts': `export { TypeA } from './a'\nexport * from './b'`,
      'src/consumer.ts': `
        import { TypeA, TypeB as RenamedB } from './index'
        import './CHANGELOG.md'
        import '../pnpm-lock.yaml'
        export const x: TypeA | RenamedB = { a: 'hi' }
      `,
    }
    const imports = resolveBarrelImports(files, 'src/consumer.ts')
    expect(imports).toEqual([
      { placeKey: 'iface:src/a.ts', selectors: ['TypeA'] },
      { placeKey: 'iface:src/b.ts', selectors: ['TypeB'] },
    ])
  })
})

registerPetriNetSuite('memory', async () => {
  const board = testBoard()
  return {
    board,
    close: async () => {
      await new Promise((resolve) => setImmediate(resolve))
      await board.store.close()
    },
  }
})

registerPetriNetSuite('sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'board-petri-sqlite-'))
  const store = sqlite({ path: join(dir, 'board.db') })
  const board = mount({
    store,
    blob: memoryBlob(),
    auth: { ...testAuth, local: testLocal },
  })
  return {
    board,
    close: async () => {
      await new Promise((resolve) => setImmediate(resolve))
      await store.close()
      rmSync(dir, { recursive: true, force: true })
    },
  }
})
