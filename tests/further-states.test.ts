import { describe, expect, it } from 'vitest'
import { parseConfig } from '../src/config-edit.js'
import { validateResonanceAddition } from '../src/resonance-validate.js'
import { lookupFurther, lookupResonance } from '../src/lookup.js'
import type { ResonanceDb, ResonanceProposal } from '../src/types.js'

/**
 * PDG lists a number of hadrons without a Summary Table value (the
 * "OMITTED FROM SUMMARY TABLE" entries, and states whose J^P is still "?").
 * They must never enter the amplitude table — but the agent must still SEE
 * that PDG knows them, as a low-confidence reference (provenance #2 in
 * docs: "PDG knows it" ≠ "PDG has a value for it").
 */

const FIXTURE: ResonanceDb = {
  schemaVersion: '0.6.0',
  source: 'fixture',
  resonances: [],
  furtherStates: [
    // PDG gives J^P but no mass (omitted from the summary table).
    { id: 'K(1830)0', aliases: ['K(1830)'], pdgid: 'M088', jp: { j: 0, p: -1 }, reason: 'no-summary-mass' },
    { id: 'K(1830)+', aliases: [], pdgid: 'M088', jp: { j: 0, p: -1 }, reason: 'no-summary-mass' },
    { id: 'Kbar(1830)0', aliases: [], pdgid: 'M088', jp: { j: 0, p: -1 }, reason: 'no-summary-mass' },
    { id: 'Delta(1750)0', aliases: ['Delta(1750)'], pdgid: 'B145', jp: { j: 0.5, p: 1 }, reason: 'no-summary-mass' },
    { id: 'Delta(1750)-', aliases: [], pdgid: 'B145', jp: { j: 0.5, p: 1 }, reason: 'no-summary-mass' },
    { id: 'Delta(1750)++', aliases: [], pdgid: 'B145', jp: { j: 0.5, p: 1 }, reason: 'no-summary-mass' },
    { id: 'rho(1900)0', aliases: ['rho(1900)'], pdgid: 'M170', jp: { j: 1, p: -1 }, c: -1, reason: 'no-summary-mass' },
    // PDG gives a mass but no J^P.
    { id: 'K(1630)0', aliases: ['K(1630)'], pdgid: 'M160', mass: 1.629, width: 0.016, reason: 'no-jp', hasListings: true },
    // Name only.
    { id: 'B_c(1P)+', aliases: [], pdgid: 'M271', reason: 'no-jp-and-mass' },
  ],
}

describe('lookupFurther (low-confidence index)', () => {
  it('does not pollute the resonance table', () => {
    expect(lookupResonance(FIXTURE, { name: 'K(1830)' })).toEqual([])
    expect(lookupFurther(FIXTURE, { name: 'K(1830)' }).map((s) => s.id)).toEqual(['K(1830)0'])
  })

  it('matches the neutral spelling through the alias', () => {
    expect(lookupFurther(FIXTURE, { name: 'Delta(1750)' }).map((s) => s.id)).toEqual(['Delta(1750)0'])
    expect(lookupFurther(FIXTURE, { name: 'rho(1900)' })[0]?.c).toBe(-1)
  })

  it('prefers an exact charge match over the collapsed siblings', () => {
    expect(lookupFurther(FIXTURE, { name: 'K(1830)+' }).map((s) => s.id)).toEqual(['K(1830)+'])
    expect(lookupFurther(FIXTURE, { name: 'Kbar(1830)0' }).map((s) => s.id)).toEqual(['Kbar(1830)0'])
  })

  it('collapses charge members and antiparticles to one state', () => {
    const hits = lookupFurther(FIXTURE, { jp: { j: 0.5, p: 1 } })
    expect(hits.map((s) => s.id)).toEqual(['Delta(1750)0'])
    expect(lookupFurther(FIXTURE, { name: 'K(1830)-' }).map((s) => s.id)).toEqual(['K(1830)0'])
  })

  it('degrades gracefully: a value PDG does not give cannot match', () => {
    // mass-known states only: K(1830)/Delta have no mass in this fixture.
    expect(lookupFurther(FIXTURE, { massRange: [1.6, 1.7] }).map((s) => s.id)).toEqual(['K(1630)0'])
    // J^P-known only: K(1630) is "?" so a jp query never returns it.
    expect(lookupFurther(FIXTURE, { jp: { j: 0, p: -1 } }).map((s) => s.id)).toEqual(['K(1830)0'])
    // No decay table on further states.
    expect(lookupFurther(FIXTURE, { decayTo: ['K+', 'pi-'] })).toEqual([])
  })

  it('returns nothing when the db has no index (snapshot / fixtures)', () => {
    expect(lookupFurther({ schemaVersion: '1', source: 'x', resonances: [] }, { name: 'K(1830)' })).toEqual([])
  })
})

const CONFIG = `Particles:
  Jpsi:
    J: 1
    P: -1
    mass: 3.0969
  eta:
    J: 0
    P: -1
    mass: 0.5478
  Kp:
    J: 0
    P: -1
    mass: 0.4937
  Km:
    J: 0
    P: -1
    mass: 0.4937

DecayChains:
  decay1:
    Jpsi:
      - [eta, R_KK]
      - [Kp, R_Keta]
    R_KK: [Kp, Km]
    R_Keta: [Kp, eta]
    intermediates:
      R_KK:
        - [J: 1, P: -1]: [phi1020]
      R_Keta:
        - [J: 1, P: -1]: [K1_1410]

Constraints:
  maxL: 3

Resonances:
  phi1020:
    J: 1
    P: -1
    model: BWR
    parameters: [1.0195, 0.0045]
  K1_1410:
    J: 1
    P: -1
    model: BWR
    parameters: [1.403, 0.174]
`

const base = (over: Partial<ResonanceProposal>): ResonanceProposal => ({
  name: 'rho(1900)',
  chain: 'R_KK',
  jpGroup: { j: 1, p: -1 },
  model: 'BWR',
  parameters: [1.9, 0.2],
  ...over,
})

describe('validate_add: further states are low-confidence, not "not on PDG"', () => {
  it('accepts with a further-state warning instead of the not-on-pdg error', () => {
    const r = validateResonanceAddition(FIXTURE, parseConfig(CONFIG), base({}))
    expect(r.errors.map((e) => e.code)).not.toContain('not-on-pdg')
    expect(r.ok).toBe(true)
    const w = r.warnings.find((x) => x.code === 'further-state-low-confidence')
    expect(w).toBeDefined()
    expect(w?.message).toContain('M170')
    expect(w?.message).toContain('reference')
    expect(w?.message).toContain('低可信度')
  })

  it('flags a J^P mismatch against the PDG listing value', () => {
    const r = validateResonanceAddition(FIXTURE, parseConfig(CONFIG), base({ jpGroup: { j: 1, p: 1 } }))
    expect(r.warnings.map((x) => x.code)).toContain('further-state-jp-mismatch')
  })

  it('still rejects genuinely unknown names', () => {
    const r = validateResonanceAddition(FIXTURE, parseConfig(CONFIG), base({ name: 'X_not_on_pdg' }))
    expect(r.ok).toBe(false)
    expect(r.errors.map((e) => e.code)).toContain('not-on-pdg')
  })
})
