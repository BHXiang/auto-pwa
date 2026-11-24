/**
 * auto_pwa_lookup: query the resonance table (data/pdg.json).
 * Pure function over ResonanceDb; no I/O.
 */
import type { FurtherState, LookupQuery, ResonanceDb, ResonanceEntry } from './types.js'

/**
 * Normalize a particle name for matching: lowercase, keep alphanumerics only.
 * Electric charge is preserved when attached to the name ("K+" -> "kp",
 * "K-" -> "km"), but dropped after a symbol so "K*+" does not collide with
 * "K+" ("K*+" -> "k", matching plain K). Known limitation: "K*+" and "K*-"
 * both normalize to "k".
 */
export function normalizeName(s: string): string {
  return s
    .toLowerCase()
    .replace(/(?<=[a-z0-9])[+-]/g, (c) => (c === '+' ? 'p' : 'm'))
    .replace(/[^a-z0-9]/g, '')
}

/**
 * Config-key identity for resonance definitions: `normalizeName` PLUS a
 * trailing charge sign after a mass parenthesis is kept (`rho(770)+` ->
 * `rho770p`, `rho(770)-` -> `rho770m`). Used ONLY for duplicate detection:
 * `normalizeName` deliberately merges multiplet members for PDG lookups, but
 * the config must be able to define both charge states side by side.
 */
export function resonanceConfigKey(s: string): string {
  return normalizeName(s.replace(/(?<=\))([+-])\s*$/, (c) => (c === '+' ? '_p' : '_m')))
}

function matchesName(entry: ResonanceEntry, query: string): boolean {
  const q = normalizeName(query)
  if (normalizeName(entry.id) === q) return true
  return entry.aliases.some((a) => normalizeName(a) === q)
}

function matchesJp(entry: ResonanceEntry, jp: { j: number; p: number }): boolean {
  return entry.jp.j === jp.j && entry.jp.p === jp.p
}

function matchesJpc(entry: ResonanceEntry, jpc: { j: number; p: number; c?: number }): boolean {
  if (entry.jp.j !== jpc.j || entry.jp.p !== jpc.p) return false
  // A C-specific query never matches entries without a defined C.
  return jpc.c === undefined || entry.c === jpc.c
}

function matchesMass(entry: ResonanceEntry, range: [number, number]): boolean {
  return entry.mass >= range[0] && entry.mass <= range[1]
}

function matchesDecayTo(entry: ResonanceEntry, daughters: string[]): boolean {
  const wanted = daughters.map(normalizeName)
  return (entry.decayModes ?? []).some((mode) => {
    const have = new Set(mode.daughters.map(normalizeName))
    return wanted.every((d) => have.has(d))
  })
}

/**
 * Query the resonance table. All non-empty query fields combine with AND.
 * @returns matches sorted by mass ascending.
 */
export function lookupResonance(db: ResonanceDb, query: LookupQuery): ResonanceEntry[] {
  const hits = db.resonances.filter((entry) => {
    if (query.name !== undefined && !matchesName(entry, query.name)) return false
    if (query.jp !== undefined && !matchesJp(entry, query.jp)) return false
    if (query.jpc !== undefined && !matchesJpc(entry, query.jpc)) return false
    if (query.massRange !== undefined && !matchesMass(entry, query.massRange)) return false
    if (query.decayTo !== undefined && !matchesDecayTo(entry, query.decayTo)) return false
    return true
  })
  return hits.sort((a, b) => a.mass - b.mass)
}

function matchesFurtherName(entry: FurtherState, query: string): boolean {
  const q = normalizeName(query)
  if (normalizeName(entry.id) === q) return true
  return entry.aliases.some((a) => normalizeName(a) === q)
}

/**
 * Charge-member-independent state key: "K(1630)+", "K(1630)-" and "K(1630)0"
 * all collapse to "k(1630)". Further states are listed once per PDG record
 * (not per amplitude), so one line per state is what the caller wants.
 */
function furtherStateKey(id: string): string {
  return id
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/bar/g, '') // antiparticle spelling of the same PDG record
    .replace(/[+-]+$/, '')
    .replace(/\)0$/, ')')
}

/**
 * Query the low-confidence index: PDG-listed hadrons with no usable
 * (J^P, mass) pair. Filters degrade gracefully — a field the PDG does not
 * give for a state cannot match, so a `jp` query never returns a "?" state
 * and a `massRange` query never returns a massless one. `decayTo` never
 * matches: these entries carry no decay table.
 *
 * Charge members are collapsed to one entry per state (an exact name match
 * wins, otherwise the neutral member), sorted by mass (states without a mass
 * last), then id.
 */
export function lookupFurther(db: ResonanceDb, query: LookupQuery): FurtherState[] {
  const states = db.furtherStates ?? []
  const wanted = query.name?.toLowerCase()
  const hits = states.filter((entry) => {
    if (query.name !== undefined && !matchesFurtherName(entry, query.name)) return false
    if (query.jp !== undefined && (entry.jp === undefined || entry.jp.j !== query.jp.j || entry.jp.p !== query.jp.p)) return false
    if (query.jpc !== undefined) {
      if (entry.jp === undefined || entry.jp.j !== query.jpc.j || entry.jp.p !== query.jpc.p) return false
      if (query.jpc.c !== undefined && entry.c !== query.jpc.c) return false
    }
    if (query.massRange !== undefined) {
      if (entry.mass === undefined || entry.mass < query.massRange[0] || entry.mass > query.massRange[1]) return false
    }
    if (query.decayTo !== undefined) return false
    return true
  })
  const rank = (s: FurtherState): number => {
    if (wanted !== undefined && s.id.toLowerCase() === wanted) return 0
    const hasBar = /bar/i.test(s.id)
    const neutral = s.id.endsWith(')0')
    if (!hasBar && neutral) return 1
    if (!hasBar) return 2
    return neutral ? 3 : 4
  }
  // One entry per PDG state: keep the best-ranked charge member.
  const best = new Map<string, FurtherState>()
  for (const hit of hits) {
    const key = furtherStateKey(hit.id)
    const current = best.get(key)
    if (current === undefined || rank(hit) < rank(current)) best.set(key, hit)
  }
  return [...best.values()].sort(
    (a, b) =>
      (a.mass ?? Number.POSITIVE_INFINITY) - (b.mass ?? Number.POSITIVE_INFINITY) || a.id.localeCompare(b.id),
  )
}

/**
 * C parity of standard particles the resonance table does not carry.
 * The table mixes resonances with a few light mesons; the photon is neither,
 * so it is absent, and without it the production-vertex check of a radiative
 * decay (A -> gamma + X) has no C requirement to enforce.
 */
const PARTICLE_C: Record<string, 1 | -1> = {
  gamma: -1,
  photon: -1,
}

/**
 * Charge conjugation of a particle by name (self-conjugate states only).
 * @returns +1/-1, or undefined when the name is unknown or C is not defined.
 */
export function lookupC(db: ResonanceDb, name: string): 1 | -1 | undefined {
  const hit = lookupResonance(db, { name })[0]?.c
  if (hit !== undefined) return hit
  const special = PARTICLE_C[normalizeName(name)]
  if (special !== undefined) return special
  // auto-pwa local names often omit the neutral charge suffix (rho770 ->
  // rho(770)0, a0_1450 -> a(0)(1450)0).  Try the neutral PDG spelling before
  // giving up; charged names keep their explicit +/- and are not touched.
  if (!/[+-]$/.test(name)) {
    const neutral = lookupResonance(db, { name: `${name}0` })[0]?.c
    if (neutral !== undefined) return neutral
  }
  return undefined
}
