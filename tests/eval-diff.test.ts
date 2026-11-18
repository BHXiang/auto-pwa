import { describe, expect, it } from 'vitest'
import { diffEvaluate, qualityOf, type EvaluateDoc } from '../src/eval-diff.js'

const base: EvaluateDoc = {
  distributions: {
    m_R_KK: { chi2_ndf: 2.1, max_abs_pull: 5.4, poisson_deviance_top_bins: [{ center: 2.3 }, { center: 2.45 }] },
    m_R_Keta: { chi2_ndf: 1.2, max_abs_pull: 3.1 },
    m_R_Kpeta: { chi2_ndf: 1.1, max_abs_pull: 2.0 },
  },
  worst_distributions: [{ name: 'm_R_KK' }],
}

describe('eval-diff：这个尝试影响了什么', () => {
  it('逐分布给 delta，按影响排序，最多 limit 条', () => {
    const cur: EvaluateDoc = {
      distributions: {
        // m_KK：形状大幅变好
        m_R_KK: { chi2_ndf: 1.4, max_abs_pull: 3.2, poisson_deviance_top_bins: [{ center: 2.31 }, { center: 2.44 }] },
        // m_Keta：略微变差
        m_R_Keta: { chi2_ndf: 1.25, max_abs_pull: 3.2 },
        // 没变
        m_R_Kpeta: { chi2_ndf: 1.1, max_abs_pull: 2.0 },
      },
    }
    const d = diffEvaluate(base, cur)
    expect(d.map((x) => x.dist)).toEqual(['m_R_KK', 'm_R_Keta']) // 没变化的被滤掉
    expect(d[0]).toMatchObject({ dist: 'm_R_KK', dChi2Ndf: -0.7, dMaxPull: -2.2 })
    expect(d[0]!.worstCenters).toEqual([2.31, 2.44])
    expect(d[1]).toMatchObject({ dist: 'm_R_Keta', dChi2Ndf: 0.05, dMaxPull: 0.1 })
    // limit 生效
    expect(diffEvaluate(base, cur, 1)).toHaveLength(1)
  })

  it('任一文档没有 distributions → 返回空（"不知道"不等于"没变化"）', () => {
    expect(diffEvaluate({}, base)).toEqual([])
    expect(diffEvaluate(base, {})).toEqual([])
    // 只在一边出现的分布不参与比较
    const cur: EvaluateDoc = { distributions: { m_new: { chi2_ndf: 9, max_abs_pull: 9 } } }
    expect(diffEvaluate(base, cur)).toEqual([])
  })

  it('qualityOf 给最差分布的两个数（账本里比一堆 delta 好查）', () => {
    const q = qualityOf(base)
    expect(q).toEqual({ maxPull: 5.4, worstChi2Ndf: 2.1, worstDist: 'm_R_KK' })
    expect(qualityOf({})).toEqual({})
  })
})
