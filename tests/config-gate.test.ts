import { describe, expect, it } from 'vitest'
import { parseConfig } from '../src/config-edit.js'
import { gateConfig, renderGate, md5, resonancesIncludeOf } from '../src/config-gate.js'
import { defaultDb } from '../src/db.js'

/** Clean base: J/psi -> eta + R_KK, R_KK -> K+ K-, phi(1020) in [1-]. */
const CLEAN = `Particles:
  Jpsi: {J: 1, P: -1, mass: 3.0969}
  eta: {J: 0, P: -1, mass: 0.5478}
  Kp: {J: 0, P: -1, mass: 0.4937}
  Km: {J: 0, P: -1, mass: 0.4937}

DecayChains:
  decay1:
    Jpsi:
      - [eta, R_KK]
    R_KK: [Kp, Km]
    intermediates:
      R_KK:
        - [J: 1, P: -1]: [phi1020]

Resonances:
  phi1020:
    J: 1
    P: -1
    model: BWR
    parameters: [1.0195, 0.0045]
`

const gate = (text: string, options?: Parameters<typeof gateConfig>[3]) =>
  gateConfig(parseConfig(text), text, defaultDb, options)

describe('gateConfig (run-time gate)', () => {
  it('passes a clean config and reports every check it ran', () => {
    const r = gate(CLEAN)
    expect(r.ok).toBe(true)
    expect(r.errors).toEqual([])
    expect(r.checks.map((c) => c.name)).toEqual([
      'structure',
      'cross-reference',
      'chain-coverage',
      'two-vertex-jpc',
      'identical-symmetry',
      'sl-order',
      'pdg-threshold',
      'budget',
    ])
    expect(r.checks.every((c) => c.ran)).toBe(true)
    expect(r.stats.resonances).toBe(1)
    expect(r.stats.groups).toBe(1)
    expect(r.stats.definedUnreferenced).toBe(0)
    expect(r.configMd5).toHaveLength(32)
    expect(r.resonancesExternal).toBe(false)
    expect(md5(CLEAN)).toBe(r.configMd5)
    expect(renderGate(r)).toMatch(/通过/)
  })

  it('warns when a chain has no members (0 partial waves → NLL goes positive)', () => {
    // 2026-11-27 P3s A/B 实测：三条链只填了 pK 一条，另外两条全空 → 拟合出
    // NLL=+25045、m_pK χ²/ndf=4307；同一份 config 把两条空链各补一个 NR 之后
    // NLL=-247。空链必须在拟合前可见，否则整轮白跑。
    const EMPTY_CHAIN = `Particles:
  Jpsi: {J: 1, P: -1, mass: 3.0969}
  eta: {J: 0, P: -1, mass: 0.5478}
  Kp: {J: 0, P: -1, mass: 0.4937}
  Km: {J: 0, P: -1, mass: 0.4937}

DecayChains:
  decay1:
    Jpsi:
      - [eta, R_KK]
    R_KK: [Kp, Km]
    intermediates:
      R_KK:
        - [J: 1, P: -1]: [phi1020]
  decay2:
    Jpsi:
      - [eta, R_KK2]
    R_KK2: [Kp, Km]
    intermediates:
      R_KK2: []

Resonances:
  phi1020:
    J: 1
    P: -1
    model: BWR
    parameters: [1.0195, 0.0045]
`
    const r = gate(EMPTY_CHAIN)
    const cov = r.checks.find((c) => c.name === 'chain-coverage')
    expect(cov?.ran).toBe(true)
    expect(cov?.warnings).toBe(1)
    expect(r.warnings.map((w) => w.code)).toContain('empty-chain')
    expect(renderGate(r)).toMatch(/decay2/)
  })

  it('HARD-errors a three-body step instead of silently dropping the third daughter', () => {
    // ctpwa's amplitude is two-body PER VERTEX (Amp2BD). Reading `[Kp, Km, eta]`
    // as `Kp Km` silently dropped `eta` and fitted a wrong amplitude — the
    // four/five-body case (ω→3π, η→3π, a1→3π intermediates) hit exactly this.
    const bad = CLEAN.replace('R_KK: [Kp, Km]', 'R_KK: [Kp, Km, eta]')
    const r = gate(bad)
    expect(r.ok).toBe(false)
    expect(r.errors.map((e) => e.code)).toContain('step-not-two-body')
    // 关键：这一步不能被当成二体读进来
    const cfg = parseConfig(bad)
    expect(cfg.decayChains.decay1.steps.some((s) => s.mother === 'R_KK')).toBe(false)
    expect(cfg.stepIssues?.map((i) => i.code)).toEqual(['step-not-two-body'])
  })

  it('still accepts a two-body step with its optional {opts} map', () => {
    const ok = CLEAN.replace('R_KK: [Kp, Km]', 'R_KK: [Kp, Km, {sl: [0, 1]}]')
    const r = gate(ok)
    expect(r.errors.map((e) => e.code)).not.toContain('step-not-two-body')
    const step = parseConfig(ok).decayChains.decay1.steps.find((s) => s.mother === 'R_KK')!
    expect(step.daughters).toEqual(['Kp', 'Km'])
    expect(step.sl).toEqual([[1, 1]]) // sl 是 (S, L) → 内部 (2S+1, L)
  })

  it('HARD-errors a malformed mode instead of dropping the step silently', () => {
    const r = gate(CLEAN.replace('R_KK: [Kp, Km]', 'R_KK: [Kp]'))
    expect(r.ok).toBe(false)
    expect(r.errors.map((e) => e.code)).toContain('step-malformed')
  })

  // --- 全同粒子对称化（4/5 体才有跨步同种粒子的形态）---------------------

  /** π₁ 是旁观者、π₂ 在中间态衰变里 → 两颗 π⁰ 分处不同衰变步。 */
  const TWO_PION = `Particles:
  Jpsi: {J: 1, P: -1, mass: 3.0969}
  pi01: {J: 0, P: -1, mass: 0.135, pdgid: 111}
  pi02: {J: 0, P: -1, mass: 0.135, pdgid: 111}
  Kp: {J: 0, P: -1, mass: 0.4937, pdgid: 321}
  Km: {J: 0, P: -1, mass: 0.4937, pdgid: -321}

DecayChains:
  decay1:
    Jpsi:
      - [pi01, R_Kpi]
    R_Kpi: [Kp, pi02]
    intermediates:
      R_Kpi:
        - [J: 0, P: 1]: [f0_980]

Resonances:
  f0_980: {J: 0, P: 1, model: BWR, parameters: [0.99, 0.06]}
`

  it('warns that a chain-level `symmetrize` key is ignored by ctpwa', () => {
    // ctpwa 只在 "跳过这个键" 的地方提到 symmetrize（Config.cu 822/860/1320），
    // 它不做任何对称化 —— 写了它的人会以为它起作用。
    const r = gate(CLEAN.replace('  decay1:', '  decay1:\n    symmetrize: true'))
    expect(r.warnings.map((w) => w.code)).toContain('symmetrize-ignored')
  })

  it('warns about identical daughters spread over different steps', () => {
    const r = gate(TWO_PION)
    expect(r.warnings.map((w) => w.code)).toContain('identical-cross-step')
    expect(r.warnings.find((w) => w.code === 'identical-cross-step')!.message).toContain('pi01')
  })

  it('stays quiet about that when Constraints.trans already ties the topologies', () => {
    // 标准做法：把交换拓扑写成独立链，并用 trans 绑定耦合 —— 这时不该再提示。
    const cfg = parseConfig(TWO_PION)
    cfg.constraints.trans = [{ names: ['R_Kpi_0', 'R_KK_0'], value: [1] }]
    const r = gateConfig(cfg, TWO_PION, defaultDb)
    expect(r.warnings.map((w) => w.code)).not.toContain('identical-cross-step')
  })

  // --- sl / ls 分波白名单的记号顺序（P2-6b）---------------------------------

  it('echoes how a `sl` whitelist was interpreted (S first, the opposite of `ls`)', () => {
    // ctpwa 的 parseSLFilter：sl: [S, L]；ls: [L, S]（推荐写法）；内部统一 (2S+1, L)。
    // 顺序写反只会静默放进/丢掉波 —— 所以必须回显解释结果。
    const r = gate(CLEAN.replace('R_KK: [Kp, Km]', 'R_KK: [Kp, Km, {sl: [0, 1]}]'))
    const w = r.warnings.find((x) => x.code === 'sl-echo')!
    expect(w.message).toContain('S=0, L=1')
    expect(w.message).toContain('(1, 1)') // 内部 (2S+1, L)
    expect(w.message).toContain('相反')
  })

  it('echoes the L-first `ls` form as the standard spelling', () => {
    const r = gate(CLEAN.replace('R_KK: [Kp, Km]', 'R_KK: [Kp, Km, {ls: [1, 1]}]'))
    const w = r.warnings.find((x) => x.code === 'sl-echo')!
    expect(w.message).toContain('(L, S)')
    expect(w.message).toContain('标准写法')
    // ls: [L=1, S=1] → 内部 (2S+1, L) = (3, 1)
    expect(w.message).toContain('L=1, S=1')
    expect(w.message).toContain('(3, 1)')
    const bad = CLEAN.replace('R_KK: [Kp, Km]', 'R_KK: [Kp, Km, {ls: [1, 1]}]')
    expect(parseConfig(bad).decayChains.decay1.steps.find((s) => s.mother === 'R_KK')!.slKey).toBe('ls')
  })

  it('says nothing about sl when no step filters waves', () => {
    const r = gate(CLEAN)
    expect(r.warnings.map((x) => x.code)).not.toContain('sl-echo')
  })

  it('HARD-errors a state above the production threshold', () => {
    const r = gate(CLEAN.replace('parameters: [1.0195, 0.0045]', 'parameters: [2.9, 0.0045]'))
    expect(r.ok).toBe(false)
    expect(r.errors.map((e) => e.code)).toContain('above-threshold')
  })

  it('HARD-errors a C-violating wave (same case validate_add rejects)', () => {
    // [2+] of K+K- under J/psi -> R + eta: the pair has C=+ at 2+, but the
    // production vertex requires C(R) = C(J/psi)*C(eta) = -1.
    const r = gate(CLEAN.replace('[J: 1, P: -1]: [phi1020]', '[J: 2, P: 1]: [phi1020]'))
    expect(r.ok).toBe(false)
    expect(r.errors.map((e) => e.code)).toContain('c-violation')
  })

  it('HARD-errors a C violation that only the DISTINCT-pair product rule can see', () => {
    // R -> pi0 pi0: both daughters are C eigenstates, so C(R) = (+1)(+1) = +1
    // with NO (-1)^L. J/psi -> eta' + R requires C(R) = (-1)(+1) = -1, so the
    // chain is impossible. Before the product rule the step's C stayed
    // undefined and this was silently accepted.
    const cfg = `Particles:
  Jpsi: {J: 1, P: -1, mass: 3.0969, pdgid: 443}
  etap: {J: 0, P: -1, mass: 0.9578, pdgid: 331}
  pi0: {J: 0, P: -1, mass: 0.1350, pdgid: 111}
  pi0b: {J: 0, P: -1, mass: 0.1350, pdgid: 111}
Constraints:
  identical: [[pi0, pi0b]]
DecayChains:
  decay1:
    Jpsi:
      - [etap, R_3pi]
    R_3pi: [pi0, pi0b]
    intermediates:
      R_3pi:
        - [J: 0, P: 1]: [f0_980]
Resonances:
  f0_980: {J: 0, P: 1, model: BWR, parameters: [0.99, 0.06]}
`
    const r = gate(cfg)
    expect(r.ok).toBe(false)
    expect(r.errors.map((e) => e.code)).toContain('c-violation')
  })

  it('passes the same topology when the distinct pair matches: rho0 pi0 -> C=-1', () => {
    // C(rho0)*C(pi0) = (-1)(+1) = -1 = C(J/psi)*C(eta'), so this one is legal.
    const cfg = `Particles:
  Jpsi: {J: 1, P: -1, mass: 3.0969, pdgid: 443}
  etap: {J: 0, P: -1, mass: 0.9578, pdgid: 331}
  rho0: {J: 1, P: -1, mass: 0.7753, pdgid: 113}
  pi0: {J: 0, P: -1, mass: 0.1350, pdgid: 111}
DecayChains:
  decay1:
    Jpsi:
      - [etap, R_3pi]
    R_3pi: [rho0, pi0]
    intermediates:
      R_3pi:
        - [J: 1, P: -1]: [rho(770)]
Resonances:
  rho(770): {J: 1, P: -1, model: BWR, parameters: [0.7753, 0.1491]}
`
    const r = gate(cfg)
    expect(r.errors.map((e) => e.code)).not.toContain('c-violation')
  })

  it('HARD-errors a decay-vertex-forbidden group', () => {
    // K+K- (both spin 0) cannot realize [3+]: P = P1*P2*(-1)^L = (+1)(-1)^L,
    // so odd J only, and C = (-1)^(L+S) with S=0 gives (-1)^L — [3+] is not in
    // the decay-vertex set.
    const r = gate(CLEAN.replace('[J: 1, P: -1]: [phi1020]', '[J: 3, P: 1]: [phi1020]'))
    expect(r.ok).toBe(false)
    expect(r.errors.map((e) => e.code)).toContain('decay-vertex-forbidden')
  })

  it('detects an external Resonances include and suppresses the false undefined-resonance errors', () => {
    const text = CLEAN.replace(/Resonances:\n[\s\S]*$/, 'Resonances: Resonances.yml\n')
    const cfg = parseConfig(text)
    expect(resonancesIncludeOf(cfg.raw)).toBe('Resonances.yml')
    const r = gateConfig(cfg, text, defaultDb)
    expect(r.resonancesExternal).toBe(true)
    expect(r.resonancesIncludePath).toBe('Resonances.yml')
    expect(r.ok).toBe(true)
    expect(r.warnings.map((w) => w.code)).toContain('resonances-external')
    expect(r.checks.find((c) => c.name === 'two-vertex-jpc')?.ran).toBe(false)
  })

  it('warns (never blocks) on a duplicate PDG id under two names', () => {
    const text = CLEAN.replace(
      '- [J: 1, P: -1]: [phi1020]',
      '- [J: 1, P: -1]: [phi1020, phi_1020]',
    ).replace(
      '  phi1020:\n    J: 1\n    P: -1\n    model: BWR\n    parameters: [1.0195, 0.0045]',
      '  phi1020:\n    J: 1\n    P: -1\n    model: BWR\n    parameters: [1.0195, 0.0045]\n  phi_1020:\n    J: 1\n    P: -1\n    model: BWR\n    parameters: [1.0195, 0.0045]',
    )
    const r = gate(text)
    expect(r.ok).toBe(true)
    expect(r.warnings.map((w) => w.code)).toContain('duplicate-pdg-id')
  })

  it('warns on the soft state-count budget without blocking', () => {
    const r = gate(CLEAN, { maxResonances: 0 })
    expect(r.ok).toBe(true)
    expect(r.warnings.map((w) => w.code)).toContain('budget-resonances')
  })

  it('lets an unknown model through with no PDG claim (ctpwa owns the verdict)', () => {
    const text = CLEAN.replace('model: BWR', 'model: WeirdNewModel')
    const r = gate(text)
    expect(r.ok).toBe(true)
    expect(r.warnings.map((w) => w.code)).not.toContain('not-on-pdg')
  })

  it('accepts an Interp model with an empty parameter list + options payload', () => {
    const text = CLEAN
      .replace('    model: BWR\n    parameters: [1.0195, 0.0045]', '    model: Interp\n    parameters: []\n    options:\n      file: /tmp/table.dat\n      method: linear')
    const r = gate(text)
    expect(r.ok).toBe(true)
    const cfg = parseConfig(text)
    expect(cfg.resonances.phi1020?.options).toEqual({ file: '/tmp/table.dat', method: 'linear' })
  })

  it('warns for a non-particle state that is not on PDG (provenance nag, not a block)', () => {
    const text = CLEAN.replaceAll('phi1020', 'X_custom_state')
    const r = gate(text)
    expect(r.ok).toBe(true)
    expect(r.warnings.map((w) => w.code)).toContain('not-on-pdg')
  })
})

describe('2+2 production C (both daughters are intermediates)', () => {
  const TWO_BY_TWO = `Particles:
  Jpsi: {J: 1, P: -1, mass: 3.0969, pdgid: 443}
  etap: {J: 0, P: -1, mass: 0.9578, pdgid: 331}
  pip: {J: 0, P: -1, mass: 0.13957, pdgid: 211}
  pim: {J: 0, P: -1, mass: 0.13957, pdgid: -211}
  pi0: {J: 0, P: -1, mass: 0.1349, pdgid: 111}
Data:
  order: [pip, pim, etap, pi0]
  data: [dat, ./data.dat]
DecayChains:
  decay1:
    Jpsi: [[R_pipim, R_etappi0]]
    R_pipim: [pip, pim]
    R_etappi0: [etap, pi0]
    intermediates:
      R_pipim:
        - [J: 1, P: -1]: [rho(770)0]
        - [J: 0, P: +1]: [f0(500)]
      R_etappi0:
        - [J: 0, P: +1]: [a0(1450)0]
Resonances:
  rho(770)0: {model: BWR, parameters: [0.7753, 0.1474]}
  f0(500): {model: BWR, parameters: [0.6, 0.45]}
  a0(1450)0: {model: BWR, parameters: [1.4387, 0.258]}
`

  it('rejects J/psi -> f0(500) + a0(1450) even though the sibling C is circular', () => {
    const cfg = parseConfig(TWO_BY_TWO)
    const out = gateConfig(cfg, TWO_BY_TWO, defaultDb, { maxL: 2 })
    const errs = out.errors.filter((e) => e.code === 'production-c-violation')
    expect(errs).toHaveLength(1)
    expect(errs[0]!.message).toContain('R_pipim[0+]')
    expect(errs[0]!.message).toContain('R_etappi0[0+]')
    expect(errs[0]!.message).toContain('C 不守恒')
  })

  it('keeps the C-allowed rho + a0 pair', () => {
    const allowed = TWO_BY_TWO.replace('        - [J: 0, P: +1]: [f0(500)]\n', '')
    const out = gateConfig(parseConfig(allowed), allowed, defaultDb, { maxL: 2 })
    expect(out.errors.filter((e) => e.code === 'production-c-violation')).toHaveLength(0)
  })
})
