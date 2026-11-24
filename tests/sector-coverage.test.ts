import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { defaultDb } from '../src/db.js'
import { lookupFurther, lookupResonance } from '../src/lookup.js'
import { getParticleInfo } from '../src/particle-info.js'

/**
 * Sector coverage: every PDG sector a partial-wave analysis can touch must be
 * reachable through the data layer the tools are built on.
 *
 *   - amplitude states     -> db.resonances, queried by auto_pwa_lookup
 *   - final-state identity -> db.particles (PDGID table), used by init_config
 *     and the identical/conjugate/C checks
 *
 * The official API is complete; the checked-in snapshot is a 300-entry curated
 * subset (light mesons, charmonium, a few baryons), so the full per-sector
 * sweep only runs against the API. The snapshot assertions pin down what the
 * offline fallback is relied upon for.
 *
 * Deliberately out of scope (see scripts/fetch_pdg.py:extract_particles):
 * quarks, gluons, W/Z and the Higgs. They never appear as PWA final states and
 * would only bloat the shipped JSON.
 */

const RESONANCE_SECTORS: Record<string, string[]> = {
  'light meson': ['rho(770)', 'K*(892)', 'f_2(1270)', 'phi(1020)', 'a_2(1320)'],
  'charmonium / bottomonium': ['J/psi', 'psi(2S)', 'Upsilon(1S)'],
  'open heavy meson': ['D*(2010)', 'B^*0', 'B_s^*0'],
  'light baryon': ['p', 'Delta(1232)', 'Lambda(1520)', 'Xi(1530)', 'Omega-'],
  'heavy baryon': ['Lambda_c(2595)', 'Xi_c(2645)', 'Omega_b'],
}

/** Sectors the curated 300-entry snapshot is relied upon for. */
const SNAPSHOT_SECTORS: Record<string, string[]> = {
  'light meson': ['rho(770)', 'K*(892)', 'f_2(1270)', 'phi(1020)', 'a_2(1320)'],
  charmonium: ['J/psi', 'psi(2S)'],
  'open charm': ['D*(2010)'],
  'light baryon': ['Delta(1232)', 'Lambda(1520)'],
}

const PARTICLE_SECTORS: Record<string, number[]> = {
  'charged lepton': [11, 13, 15],
  neutrino: [12, 14, 16],
  photon: [22],
  'light meson': [211, 321, 111],
  'light baryon': [2212, 3122, 3222],
  'heavy hadron': [4122, 5122, 443, 553],
}

/** Documented exclusions — if this ever fails, update fetch_pdg.py's filter. */
const OUT_OF_SCOPE: Record<string, number[]> = {
  'gauge boson': [23, 24, 21],
  Higgs: [25],
  quark: [1, 3, 5],
}

/** PDG lists these but gives no summary mass; they live in the particles table only. */
const NO_SUMMARY_MASS_EXCEPTIONS = new Set(['K(S)0', 'K(L)0'])

const root = resolve(new URL('..', import.meta.url).pathname)

describe('PDG sector coverage (snapshot / deterministic)', () => {
  for (const [sector, names] of Object.entries(SNAPSHOT_SECTORS)) {
    it(`offline fallback still reaches the ${sector} sector`, () => {
      for (const name of names) {
        const hits = lookupResonance(defaultDb, { name })
        expect(hits.length, `${name} (${sector})`).toBeGreaterThan(0)
        expect(hits.some((h) => h.status === 'pdg'), name).toBe(true)
      }
    })
  }

  for (const [sector, ids] of Object.entries(PARTICLE_SECTORS)) {
    it(`PDGID table reaches the ${sector} sector`, () => {
      for (const id of ids) {
        expect(getParticleInfo(defaultDb, id)?.name, `mcid ${id} (${sector})`).toBeDefined()
      }
    })
  }

  it('documents the deliberate exclusions (quarks / gauge bosons / Higgs)', () => {
    for (const ids of Object.values(OUT_OF_SCOPE)) {
      for (const id of ids) expect(getParticleInfo(defaultDb, id), `mcid ${id}`).toBeUndefined()
    }
  })

  it('offline fallback also carries the low-confidence (further) index', () => {
    expect((defaultDb.furtherStates ?? []).length).toBeGreaterThan(100)
    expect(lookupFurther(defaultDb, { name: 'K(1830)' })[0]).toMatchObject({
      id: 'K(1830)0',
      reason: 'no-summary-mass',
      jp: { j: 0, p: -1 },
    })
    // Mass-known / J^P-unknown keeps the mass, so a mass window can still find it.
    expect(lookupFurther(defaultDb, { name: 'K(1630)' })[0]?.mass).toBeCloseTo(1.629, 6)
    expect(lookupFurther(defaultDb, { massRange: [1.62, 1.64] }).map((s) => s.id)).toContain('K(1630)0')
  })
})

const tsx = join(root, 'node_modules', '.bin', 'tsx')
const python = process.env.PWA_PDG_PYTHON ?? process.env.PWA_CTPWA_PYTHON ?? 'python'
const hasPdg = spawnSync(python, ['-c', 'import pdg'], { encoding: 'utf8' }).status === 0

const CHILD = `
  import { defaultDb, pdgProvider } from './src/db.ts'
  import { lookupResonance, lookupFurther } from './src/lookup.ts'
  import { getParticleInfo } from './src/particle-info.ts'
  import snap from './data/pdg.json' with { type: 'json' }
  const res: Record<string, string[]> = {}
  for (const [sector, names] of Object.entries(${JSON.stringify(RESONANCE_SECTORS)})) {
    res[sector] = names.map((n) => {
      const hit = lookupResonance(defaultDb, { name: n })[0]
      return hit === undefined ? 'MISSING:' + n : hit.id
    })
  }
  const parts: Record<string, string> = {}
  for (const [sector, ids] of Object.entries(${JSON.stringify(PARTICLE_SECTORS)})) {
    parts[sector] = ids.map((id) => getParticleInfo(defaultDb, id)?.name ?? 'MISSING:' + id).join(',')
  }
  const further: Record<string, string[]> = {}
  for (const n of ['K(1830)', 'rho(1900)', 'Delta(1750)', 'N(2040)', 'pi_1(1400)', 'K_2(1580)', 'K(1630)', 'D*(2640)']) {
    further[n] = lookupFurther(defaultDb, { name: n }).map((s) => s.id + '/' + s.reason + (s.mass !== undefined ? '/' + s.mass : ''))
  }
  const snapshotMissing = snap.resonances
    .filter((r: { mass: number }) => r.mass > 0)
    .map((r: { id: string }) => r.id)
    .filter((id: string) => lookupResonance(defaultDb, { name: id }).length === 0)
  console.log(JSON.stringify({ provider: pdgProvider, res, parts, further, snapshotMissing }))
`

interface ApiReport {
  provider: { source: string; edition?: string; entries: number; furtherStates?: number }
  res: Record<string, string[]>
  parts: Record<string, string>
  further: Record<string, string[]>
  snapshotMissing: string[]
}

let cached: ApiReport | undefined

;(hasPdg ? describe : describe.skip)('PDG sector coverage (official API)', () => {
  const run = (): ApiReport => {
    if (cached !== undefined) return cached
    const env: NodeJS.ProcessEnv = { ...process.env, PWA_PDG_SOURCE: 'api', PWA_PDG_PYTHON: python }
    delete env.VITEST
    delete env.NODE_ENV
    const out = spawnSync(tsx, ['-e', CHILD], { cwd: root, env, encoding: 'utf8', timeout: 180000 })
    expect(out.status, out.stderr).toBe(0)
    cached = JSON.parse(out.stdout) as ApiReport
    return cached
  }

  it('keeps every hadron sector reachable and covers the shipped snapshot', () => {
    const r = run()
    expect(r.provider.source).toBe('pdg-api')
    for (const [sector, ids] of Object.entries(r.res)) {
      expect(ids.filter((id) => id.startsWith('MISSING')), sector).toEqual([])
    }
    for (const [sector, names] of Object.entries(r.parts)) {
      expect(names.includes('MISSING'), sector).toBe(false)
    }
    // Regression guard: the API build must not silently drop snapshot states.
    expect(r.snapshotMissing.filter((id) => !NO_SUMMARY_MASS_EXCEPTIONS.has(id))).toEqual([])
  }, 200000)

  it('exposes the low-confidence (further) states to the tools', () => {
    const r = run()
    expect(r.provider.furtherStates ?? 0).toBeGreaterThan(100)
    expect(r.further['K(1830)'][0]).toContain('K(1830)0/no-summary-mass')
    expect(r.further['rho(1900)'][0]).toContain('no-summary-mass')
    expect(r.further['Delta(1750)'][0]).toContain('Delta(1750)0')
    expect(r.further['N(2040)'][0]).toContain('N(2040)0')
    expect(r.further['pi_1(1400)'][0]).toContain('pi_1(1400)0')
    expect(r.further['K_2(1580)'][0]).toContain('K_2(1580)0')
    // Mass-known, J^P-unknown states keep their mass (usable for a mass window).
    expect(r.further['K(1630)'][0]).toContain('no-jp/1.629')
    expect(r.further['D*(2640)'][0]).toContain('no-jp/2.637')
  }, 200000)
})
