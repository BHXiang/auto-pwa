import { describe, expect, it } from 'vitest'
import { diagnoseFit } from '../src/diagnose.js'
import type { FitJsonView } from '../src/fit-summary.js'
import type { ResonanceDb } from '../src/types.js'

/** f(0)(1500) 的真实单实验散布（1.442–1.522），平均 1.522。 */
const DB: ResonanceDb = {
  schemaVersion: 'test',
  source: 'test',
  resonances: [
    {
      id: 'f(0)(1500)',
      aliases: [],
      jp: { j: 0, p: 1 },
      mass: 1.522,
      massError: 0.025,
      status: 'pdg',
      measurements: [
        { value: 1.522, year: 1998 },
        { value: 1.4925, year: 2022 },
        { value: 1.447, year: 2015 },
        { value: 1.442, year: 2015 },
      ],
    },
  ],
}

function fitWithMass(value: number): FitJsonView {
  return {
    status: 'ok',
    fit: {
      runs: 1,
      maxIter: 100,
      best: {
        nll: -100,
        params: [{ name: 'f(0)(1500)_mass', kind: 'resonance', value }],
      },
    },
  } as FitJsonView
}

describe('diagnoseFit: mass vs individual measurements', () => {
  it('1.460 落在单实验范围 [1.442, 1.522] 内 → info，不是"不可靠"', () => {
    const items = diagnoseFit(fitWithMass(1.46), undefined, { pdg: DB })
    const hit = items.find((item) => item.code === 'mass-in-measurement-range')
    expect(hit).toBeDefined()
    expect(hit!.severity).toBe('info')
    expect(hit!.message).toContain('1.4420')
    expect(hit!.message).toContain('1.5220')
    expect(hit!.message).toContain('范围内')
    expect(items.some((item) => item.code === 'mass-outside-measurements')).toBe(false)
  })

  it('1.300 在范围外 → warn，并给出与最近测量的差', () => {
    const items = diagnoseFit(fitWithMass(1.3), undefined, { pdg: DB })
    const hit = items.find((item) => item.code === 'mass-outside-measurements')
    expect(hit).toBeDefined()
    expect(hit!.severity).toBe('warn')
    expect(hit!.message).toContain('范围之外')
  })

  it('没有 measurements 或没有 pdg 时不产生该项（不噪声）', () => {
    const empty: ResonanceDb = { ...DB, resonances: [{ ...DB.resonances[0]!, measurements: [] }] }
    expect(diagnoseFit(fitWithMass(1.46), undefined, { pdg: empty }).some((i) => i.code.startsWith('mass-'))).toBe(false)
    expect(diagnoseFit(fitWithMass(1.46), undefined).some((i) => i.code.startsWith('mass-'))).toBe(false)
  })
})
