// Contextual Petri net coordination primitives: typed places, per-symbol digests,
// hierarchical write-scope overlap, wave causality, and deterministic storm bounds.
import { z } from 'zod'
import { MessageId, storable } from './schemas.ts'

/** Longest place key in characters. */
export const PLACE_KEY_MAX = 500
/** Max exported symbols stored per `iface:` place before falling back to coarse `digest`. */
export const MAX_SYMBOLS_PER_PLACE = 256
/** Max arcs attached or repinned in one atomic request. */
export const CLAIM_ARCS_MAX = 128
/** Max place keys tracked in one wave causality lineage. */
export const WAVE_LINEAGE_MAX = 64
/** Max signal items carried in one `claim.signaled` event. */
export const SIGNAL_ITEMS_MAX = 64
/** Max places produced atomically in one `tasks.complete`. */
export const PRODUCES_MAX = 64

/** Hard hop-depth cap: hops 0..2 deliver P1 steers; hopDepth >= 3 dampens to P2 fence-only. */
export const MAX_WAVE_HOPS = 3
/** Asymmetric fan-out cap for `steer` signals (`cancel` / `inhibit` is never capped). */
export const MAX_FANOUT_PER_UPDATE = 8
/** Server-side coalesce window for P1 steers, in milliseconds. */
export const STEER_COALESCE_MS = 10_000
/** Per-claim cooldown after a delivered P1 steer batch, in milliseconds. */
export const STEER_COOLDOWN_MS = 45_000
/** Maximum delivered P1 steer batches per `(taskId, epoch)` before downgrading to P2 or parking. */
export const MAX_STEERS_PER_CLAIM = 3

export const PLACE_KINDS = [
  'file',
  'scope',
  'iface',
  'fact',
  'contract',
  'decision',
  'gate',
  'goal',
  'contradiction',
  'task',
  'other',
] as const

export const PlaceKind = z.enum(PLACE_KINDS)
export type PlaceKind = z.infer<typeof PlaceKind>

export const PlaceKey = z
  .string()
  .min(1)
  .max(PLACE_KEY_MAX)
  .refine(storable, 'placeKey has a NUL character or a lone surrogate')

export const ChangeKind = z.enum(['additive', 'breaking', 'retracted'])
export type ChangeKind = z.infer<typeof ChangeKind>

export const ArcKind = z.enum(['write', 'read', 'inhibit'])
export type ArcKind = z.infer<typeof ArcKind>

export const OnDrift = z.enum(['steer', 'cancel', 'advisory'])
export type OnDrift = z.infer<typeof OnDrift>

export const SignalKind = z.enum(['steer', 'cancel', 'park'])
export type SignalKind = z.infer<typeof SignalKind>

export const DeliveryTier = z.enum(['P0', 'P1', 'P2'])
export type DeliveryTier = z.infer<typeof DeliveryTier>

export const DampenReason = z.enum(['max_hops', 'cycle_detected', 'fanout_cap'])
export type DampenReason = z.infer<typeof DampenReason>

export const BudgetExhaustedMode = z.enum(['fence_only', 'park'])
export type BudgetExhaustedMode = z.infer<typeof BudgetExhaustedMode>

export const SymbolName = z
  .string()
  .min(1)
  .max(200)
  .refine(storable, 'symbol name has a NUL character or a lone surrogate')

export const DigestHash = z
  .string()
  .min(1)
  .max(128)
  .refine(storable, 'digest has a NUL character or a lone surrogate')

export const SymbolDigests = z.record(SymbolName, DigestHash)
export type SymbolDigests = z.infer<typeof SymbolDigests>

export const WaveId = z
  .string()
  .min(1)
  .max(128)
  .refine(storable, 'waveId has a NUL character or a lone surrogate')

export const ClaimArcSpec = z.object({
  placeKey: PlaceKey,
  arcKind: ArcKind,
  pinnedRev: z.number().int().nonnegative().nullable().optional(),
  selectors: z.array(SymbolName).max(MAX_SYMBOLS_PER_PLACE).nullable().optional(),
  pinnedDigests: SymbolDigests.nullable().optional(),
  onDrift: OnDrift.optional(),
  strictWildcard: z.boolean().optional(),
})
export type ClaimArcSpec = z.infer<typeof ClaimArcSpec>

export const AbsorbedWave = z.object({
  waveId: WaveId,
  maxHopDepth: z.number().int().nonnegative(),
  lineage: z.array(PlaceKey).max(WAVE_LINEAGE_MAX),
})
export type AbsorbedWave = z.infer<typeof AbsorbedWave>

export const RepinUpdate = z.object({
  placeKey: PlaceKey,
  toRev: z.number().int().nonnegative(),
  toDigests: SymbolDigests.nullable().optional(),
})
export type RepinUpdate = z.infer<typeof RepinUpdate>

export const SignalItem = z.object({
  placeKey: PlaceKey,
  fromRev: z.number().int().nonnegative(),
  toRev: z.number().int().nonnegative(),
  changedSymbols: z.array(SymbolName).max(MAX_SYMBOLS_PER_PLACE).optional(),
  reason: z.string().min(1).max(500).refine(storable, 'reason has a NUL character or a lone surrogate'),
  messageId: MessageId.nullable().optional(),
})
export type SignalItem = z.infer<typeof SignalItem>

const KNOWN_KINDS = new Set<string>(PLACE_KINDS)
const COMMIT_ONLY_KINDS = new Set<PlaceKind>(['file', 'scope', 'iface'])
const TIER1_SEMANTIC_KINDS = new Set<PlaceKind>(['fact', 'contract', 'decision', 'gate', 'goal', 'contradiction'])

/** Derives the canonical place kind from a `<kind>:<rest>` key. */
export function placeKindOf(placeKey: string): PlaceKind {
  const colon = placeKey.indexOf(':')
  if (colon <= 0) return 'other'
  const prefix = placeKey.slice(0, colon)
  return KNOWN_KINDS.has(prefix) ? (prefix as PlaceKind) : 'other'
}

/** Code and interface places may only be published at commit boundaries (`tasks.complete`) or authorized sync pushes. */
export function isCommitOnlyPlace(placeKey: string, kind?: PlaceKind): boolean {
  return COMMIT_ONLY_KINDS.has(kind ?? placeKindOf(placeKey))
}

/** Semantic Tier 1 places where `breaking`/`retracted` updates default to P0 cancel. */
export function isTier1Semantic(placeKey: string, kind?: PlaceKind): boolean {
  return TIER1_SEMANTIC_KINDS.has(kind ?? placeKindOf(placeKey))
}

/** Enforces `MAX_SYMBOLS_PER_PLACE`: falls back to coarse `digest` (null map) when a file exceeds the cap. */
export function capSymbolDigests(digests: SymbolDigests | null | undefined): SymbolDigests | null {
  if (!digests) return null
  if (Object.keys(digests).length > MAX_SYMBOLS_PER_PLACE) return null
  return digests
}

type FsScope = { path: string; subtree: boolean }

function parseFsScope(placeKey: string): FsScope | null {
  if (placeKey.startsWith('file:')) {
    const raw = placeKey.slice('file:'.length).replace(/^\.\//, '').replace(/\/+$/, '')
    return { path: raw, subtree: false }
  }
  if (placeKey.startsWith('scope:')) {
    let raw = placeKey.slice('scope:'.length).replace(/^\.\//, '')
    if (raw === '**' || raw === '*' || raw === '') return { path: '', subtree: true }
    raw = raw.replace(/\/\*\*$/, '').replace(/\/\*$/, '').replace(/\/+$/, '')
    return { path: raw, subtree: true }
  }
  return null
}

/**
 * Multi-granularity path-prefix overlap for exclusive `write` arcs:
 * exact key equality, or `file:` / `scope:` subtree containment.
 */
export function writeScopesOverlap(a: string, b: string): boolean {
  if (a === b) return true
  const fa = parseFsScope(a)
  const fb = parseFsScope(b)
  if (!fa || !fb) return false
  if (fa.path === fb.path) return true
  if (fa.subtree && (fa.path === '' || fb.path.startsWith(`${fa.path}/`))) return true
  if (fb.subtree && (fb.path === '' || fa.path.startsWith(`${fb.path}/`))) return true
  return false
}

export type ReadDriftCheck = {
  selectors: readonly string[] | null | undefined
  pinnedRev: number
  pinnedDigests: SymbolDigests | null | undefined
  strictWildcard?: boolean | undefined
  oldRev: number
  oldDigest: string | null | undefined
  oldSymbolDigests: SymbolDigests | null | undefined
  newRev: number
  newDigest: string | null | undefined
  newSymbolDigests: SymbolDigests | null | undefined
  changeKind: ChangeKind
}

/**
 * Deterministic server-side matching rule for a `read` arc against a `place.updated` event.
 * Selective readers only fire when a selected symbol's digest changes or disappears;
 * newly added exports never trigger selective readers or non-strict wildcards.
 */
export function matchReadDrift(input: ReadDriftCheck): { drifted: boolean; changedSymbols?: string[] } {
  const { selectors, pinnedRev, pinnedDigests, strictWildcard, oldDigest, oldSymbolDigests, newRev, newDigest, newSymbolDigests, changeKind } = input
  if (selectors && selectors.length > 0) {
    if (newSymbolDigests) {
      const base = pinnedDigests ?? oldSymbolDigests ?? {}
      const changedSymbols = selectors.filter((symbol) => base[symbol] !== newSymbolDigests[symbol])
      return changedSymbols.length > 0 ? { drifted: true, changedSymbols } : { drifted: false }
    }
    if (oldDigest != null && newDigest != null) {
      if (oldDigest === newDigest && changeKind === 'additive') return { drifted: false }
      return { drifted: true }
    }
    return { drifted: newRev !== pinnedRev }
  }

  if (newSymbolDigests) {
    const base = pinnedDigests ?? oldSymbolDigests
    if (base) {
      const changedSymbols = Object.keys(base).filter((symbol) => base[symbol] !== newSymbolDigests[symbol])
      if (changedSymbols.length > 0) return { drifted: true, changedSymbols }
      if (strictWildcard && Object.keys(newSymbolDigests).some((symbol) => !Object.hasOwn(base, symbol))) return { drifted: true }
      if (changeKind === 'additive') return { drifted: false }
      return { drifted: true }
    }
  }

  if (oldDigest != null && newDigest != null) {
    if (oldDigest === newDigest && changeKind === 'additive') return { drifted: false }
    return { drifted: true }
  }
  return { drifted: newRev > pinnedRev }
}

/**
 * Computes `{ waveId, hopDepth, lineage, cycleDetected }` for a place mutation produced by a claim
 * that absorbed zero or more upstream waves.
 */
export function nextWaveCausality(
  absorbedWaves: readonly AbsorbedWave[] | undefined,
  producedPlaceKey: string,
  rootWaveId: string,
): { waveId: string; hopDepth: number; lineage: string[]; cycleDetected: boolean } {
  if (!absorbedWaves || absorbedWaves.length === 0) {
    return { waveId: rootWaveId, hopDepth: 0, lineage: [producedPlaceKey], cycleDetected: false }
  }

  // Deepest absorbed hop wins; ties break by oldest waveId.
  const ordered = [...absorbedWaves].sort((a, b) => {
    if (b.maxHopDepth !== a.maxHopDepth) return b.maxHopDepth - a.maxHopDepth
    const na = Number(a.waveId)
    const nb = Number(b.waveId)
    if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb
    return a.waveId.localeCompare(b.waveId)
  })
  const primary = ordered[0]!
  const cycleWave = ordered.find((wave) => wave.lineage.includes(producedPlaceKey))
  const seen = new Set<string>()
  const lineage: string[] = []
  for (const wave of absorbedWaves) {
    for (const key of wave.lineage) {
      if (!seen.has(key) && lineage.length < WAVE_LINEAGE_MAX) {
        seen.add(key)
        lineage.push(key)
      }
    }
  }
  if (!seen.has(producedPlaceKey) && lineage.length < WAVE_LINEAGE_MAX) lineage.push(producedPlaceKey)

  return {
    waveId: (cycleWave ?? primary).waveId,
    hopDepth: primary.maxHopDepth + 1,
    lineage,
    cycleDetected: cycleWave !== undefined,
  }
}

/** Merges a newly absorbed wave into a claim's deduplicated `absorbedWaves` list. */
export function mergeAbsorbedWave(
  existing: readonly AbsorbedWave[] | undefined,
  incoming: AbsorbedWave,
): AbsorbedWave[] {
  const list = existing ? existing.map((w) => ({ ...w, lineage: [...w.lineage] })) : []
  const found = list.find((w) => w.waveId === incoming.waveId)
  if (found) {
    found.maxHopDepth = Math.max(found.maxHopDepth, incoming.maxHopDepth)
    const seen = new Set(found.lineage)
    for (const key of incoming.lineage) {
      if (!seen.has(key) && found.lineage.length < WAVE_LINEAGE_MAX) {
        seen.add(key)
        found.lineage.push(key)
      }
    }
  } else {
    list.push({
      waveId: incoming.waveId,
      maxHopDepth: incoming.maxHopDepth,
      lineage: [...new Set(incoming.lineage)].slice(0, WAVE_LINEAGE_MAX),
    })
  }
  return list
}

/** Deterministic pure-JS 8-hex-char digest (browser- and Node-safe, zero Node builtins). */
function hash8(value: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b1
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i)
    h1 ^= c
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= c + i
    h2 = Math.imul(h2, 0x85ebca6b)
  }
  const mixed = ((h1 >>> 0) ^ ((h2 >>> 0) << 1) ^ ((h2 >>> 0) >>> 1)) >>> 0
  return mixed.toString(16).padStart(8, '0')
}

/** Strips single-line and block comments while preserving string literals. */
function stripComments(source: string): string {
  let out = ''
  let i = 0
  while (i < source.length) {
    const ch = source[i]!
    const next = source[i + 1]
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch
      out += ch
      i++
      while (i < source.length) {
        const c = source[i]!
        out += c
        i++
        if (c === '\\' && i < source.length) {
          out += source[i]!
          i++
          continue
        }
        if (c === quote) break
      }
      continue
    }
    if (ch === '/' && next === '/') {
      i += 2
      while (i < source.length && source[i] !== '\n') i++
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i++
      i += 2
      out += ' '
      continue
    }
    out += ch
    i++
  }
  return out
}

function skipBalanced(text: string, start: number, open: string, close: string): number {
  let depth = 0
  let i = start
  while (i < text.length) {
    const ch = text[i]!
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch
      i++
      while (i < text.length) {
        if (text[i] === '\\') i += 2
        else if (text[i] === quote) {
          i++
          break
        } else i++
      }
      continue
    }
    if (ch === open) depth++
    else if (ch === close) {
      depth--
      if (depth === 0) return i + 1
    }
    i++
  }
  return text.length
}

type Decl = { name: string; exported: boolean; signature: string }

/** Extracts top-level declarations and their normalized signatures (ignoring function bodies). */
function extractDeclarations(source: string): Decl[] {
  const clean = stripComments(source)
  const decls: Decl[] = []
  const re = /(?:^|\n)\s*(export\s+(?:default\s+)?)?(declare\s+)?(async\s+)?(type|interface|enum|class|function|const|let|var)\s+([A-Za-z_$][\w$]*)/g
  let match: RegExpExecArray | null
  while ((match = re.exec(clean)) !== null) {
    const exported = Boolean(match[1])
    const kind = match[4]!
    const name = match[5]!
    const bodyStart = re.lastIndex
    let end = bodyStart
    let sig = ''

    if (kind === 'interface' || kind === 'enum' || kind === 'class') {
      const brace = clean.indexOf('{', bodyStart)
      if (brace === -1) continue
      end = skipBalanced(clean, brace, '{', '}')
      sig = `${kind} ${name} ${clean.slice(bodyStart, end)}`
    } else if (kind === 'function') {
      const brace = clean.indexOf('{', bodyStart)
      const semi = clean.indexOf(';', bodyStart)
      if (brace !== -1 && (semi === -1 || brace < semi)) {
        // Function signature only (ignore body).
        sig = `function ${name}${clean.slice(bodyStart, brace)}`
        end = skipBalanced(clean, brace, '{', '}')
      } else {
        end = semi === -1 ? clean.length : semi + 1
        sig = `function ${name}${clean.slice(bodyStart, end)}`
      }
    } else if (kind === 'type') {
      // Read to top-level semicolon or newline ending a balanced type expression.
      let i = bodyStart
      let angle = 0
      let paren = 0
      let brace = 0
      let bracket = 0
      while (i < clean.length) {
        const ch = clean[i]!
        if (ch === '<') angle++
        else if (ch === '>' && clean[i - 1] !== '=') angle = Math.max(0, angle - 1)
        else if (ch === '(') paren++
        else if (ch === ')') paren = Math.max(0, paren - 1)
        else if (ch === '{') brace++
        else if (ch === '}') brace = Math.max(0, brace - 1)
        else if (ch === '[') bracket++
        else if (ch === ']') bracket = Math.max(0, bracket - 1)
        else if (ch === ';' && angle === 0 && paren === 0 && brace === 0 && bracket === 0) {
          i++
          break
        } else if (
          ch === '\n' &&
          angle === 0 &&
          paren === 0 &&
          brace === 0 &&
          bracket === 0 &&
          /^\s*(export\s+|type\s+|interface\s+|function\s+|const\s+|let\s+|var\s+|class\s+|enum\s+)/.test(clean.slice(i + 1))
        ) {
          break
        }
        i++
      }
      end = i
      sig = `type ${name}${clean.slice(bodyStart, end)}`
    } else {
      // const/let/var: include explicit type annotation or literal initializer up to statement end.
      let i = bodyStart
      let paren = 0
      let brace = 0
      let bracket = 0
      while (i < clean.length) {
        const ch = clean[i]!
        if (ch === '(') paren++
        else if (ch === ')') paren = Math.max(0, paren - 1)
        else if (ch === '{') brace++
        else if (ch === '}') brace = Math.max(0, brace - 1)
        else if (ch === '[') bracket++
        else if (ch === ']') bracket = Math.max(0, bracket - 1)
        else if (ch === ';' && paren === 0 && brace === 0 && bracket === 0) {
          i++
          break
        } else if (
          ch === '\n' &&
          paren === 0 &&
          brace === 0 &&
          bracket === 0 &&
          /^\s*(export\s+|type\s+|interface\s+|function\s+|const\s+|let\s+|var\s+|class\s+|enum\s+)/.test(clean.slice(i + 1))
        ) {
          break
        }
        i++
      }
      end = i
      sig = `${kind} ${name}${clean.slice(bodyStart, end)}`
    }

    const normalized = sig.replace(/\s+/g, ' ').replace(/;\s*$/, '').trim()
    decls.push({ name, exported, signature: normalized })
    re.lastIndex = Math.max(re.lastIndex, end)
  }
  return decls
}

/**
 * Computes per-export transitive signature digests (`symbolDigests`) and a coarse interface `digest`
 * for a TypeScript/JavaScript module.
 * - Comments, whitespace, private unreferenced helpers, and function bodies are ignored.
 * - Local declarations referenced in an export's signature are hashed transitively into that export.
 * - Files exporting more than `MAX_SYMBOLS_PER_PLACE` symbols return `symbolDigests: null` (coarse fallback).
 */
export function computeSymbolDigests(source: string): { digest: string; symbolDigests: SymbolDigests | null } {
  const decls = extractDeclarations(source)
  const byName = new Map<string, Decl>()
  for (const decl of decls) byName.set(decl.name, decl)

  const refsOf = (decl: Decl): string[] => {
    const refs = new Set<string>()
    for (const match of decl.signature.matchAll(/\b([A-Za-z_$][\w$]*)\b/g)) {
      const id = match[1]!
      if (id !== decl.name && byName.has(id)) refs.add(id)
    }
    return [...refs].sort()
  }

  const memo = new Map<string, string>()
  const transitiveHash = (name: string, stack = new Set<string>()): string => {
    const cached = memo.get(name)
    if (cached !== undefined) return cached
    if (stack.has(name)) return `cycle:${name}`
    const decl = byName.get(name)
    if (!decl) return ''
    stack.add(name)
    const depHashes = refsOf(decl).map((dep) => `${dep}=${transitiveHash(dep, stack)}`)
    stack.delete(name)
    const digest = hash8(`${decl.signature}|${depHashes.join(',')}`)
    memo.set(name, digest)
    return digest
  }

  const exported = decls.filter((d) => d.exported)
  const raw: SymbolDigests = {}
  for (const decl of exported) raw[decl.name] = transitiveHash(decl.name)

  const coarse = hash8(
    Object.keys(raw)
      .sort()
      .map((name) => `${name}:${raw[name]}`)
      .join('|'),
  )
  return { digest: coarse, symbolDigests: capSymbolDigests(raw) }
}

function resolveModulePath(fromFile: string, specifier: string, files: Record<string, string>): string | null {
  if (!specifier.startsWith('.')) return null
  const fromParts = fromFile.split('/').slice(0, -1)
  for (const seg of specifier.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') fromParts.pop()
    else fromParts.push(seg)
  }
  const base = fromParts.join('/')
  const candidates = [
    base,
    base.replace(/\.(?:js|mjs|cjs)$/, '.ts'),
    `${base}.ts`,
    `${base}.tsx`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
  ]
  for (const candidate of candidates) {
    if (Object.hasOwn(files, candidate)) return candidate
  }
  return null
}

/**
 * Resolves named imports in `entryFile` through static barrel re-exports (`export { A } from './types'`,
 * `export * from './types'`) back to their defining files, returning `{ placeKey: 'iface:<file>', selectors }`.
 */
export function resolveBarrelImports(
  files: Record<string, string>,
  entryFile: string,
): Array<{ placeKey: string; selectors: string[] }> {
  const source = files[entryFile]
  if (!source) return []
  const clean = stripComments(source)

  function traceExport(file: string, symbol: string, visited = new Set<string>()): { file: string; symbol: string } {
    const key = `${file}#${symbol}`
    if (visited.has(key)) return { file, symbol }
    visited.add(key)
    const text = files[file]
    if (!text) return { file, symbol }
    const stripped = stripComments(text)

    // Direct named re-export: `export [type] { A, B as C } from './mod'`
    for (const match of stripped.matchAll(/export\s+(?:type\s+)?\{([^}]+)\}\s+from\s+['"]([^'"]+)['"]/g)) {
      const target = resolveModulePath(file, match[2]!, files)
      if (!target) continue
      for (const part of match[1]!.split(',')) {
        const trimmed = part.replace(/^type\s+/, '').trim()
        if (!trimmed) continue
        const asMatch = trimmed.match(/^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/)
        const orig = asMatch ? asMatch[1]! : trimmed
        const alias = asMatch ? asMatch[2]! : trimmed
        if (alias === symbol) return traceExport(target, orig, visited)
      }
    }

    // Wildcard re-export: `export * from './mod'`
    const localDecls = new Set(extractDeclarations(text).filter((d) => d.exported).map((d) => d.name))
    if (!localDecls.has(symbol)) {
      for (const match of stripped.matchAll(/export\s+\*\s+from\s+['"]([^'"]+)['"]/g)) {
        const target = resolveModulePath(file, match[1]!, files)
        if (!target) continue
        const targetText = files[target]
        if (!targetText) continue
        const resolved = traceExport(target, symbol, visited)
        const targetDecls = new Set(extractDeclarations(files[resolved.file] ?? '').filter((d) => d.exported).map((d) => d.name))
        if (targetDecls.has(resolved.symbol)) return resolved
      }
    }

    return { file, symbol }
  }

  const byFile = new Map<string, Set<string>>()
  for (const match of clean.matchAll(/import\s+(?:type\s+)?\{([^}]+)\}\s+from\s+['"]([^'"]+)['"]/g)) {
    const target = resolveModulePath(entryFile, match[2]!, files)
    if (!target) continue
    for (const part of match[1]!.split(',')) {
      const trimmed = part.replace(/^type\s+/, '').trim()
      if (!trimmed) continue
      const orig = trimmed.split(/\s+as\s+/)[0]!.trim()
      if (!orig) continue
      const resolved = traceExport(target, orig)
      const set = byFile.get(resolved.file) ?? new Set<string>()
      set.add(resolved.symbol)
      byFile.set(resolved.file, set)
    }
  }

  return [...byFile.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([file, symbols]) => ({
      placeKey: `iface:${file}`,
      selectors: [...symbols].sort(),
    }))
}
