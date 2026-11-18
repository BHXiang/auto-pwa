/**
 * eval-diff：把两次 `evaluate.json` 的差别压成"这个尝试**影响了什么**"。
 *
 * 为什么需要它：PWA 里最常见的拒绝理由不是"NLL 变差"，而是**"NLL 变差但形状变好"**——
 * 全局标量说不出这句话，只有逐分布的 delta 说得出来（哪个分布、差多少、哪个 bin）。
 * 而 trial 跑完只留下 `weight_best.root`，`evaluate` 是可选的（实测 52 个 trial 里 0 个
 * 跑过 evaluate）→ 于是这类权衡在账本里从未被记录过。
 *
 * 这里只做纯计算：给定 base 与 trial 两份 evaluate.json，输出按"影响大小"排序的 delta。
 * 谁去读 ROOT、什么时候读，不由这里决定（见 attempt-log 的 `evaluated` 语义）。
 */

/** evaluate.json 里我用到的最小形状（由 scripts/auto_pwa_evaluate.py 生成）。 */
export interface EvaluateDoc {
  distributions?: Record<
    string,
    {
      chi2_ndf?: number
      max_abs_pull?: number
      poisson_deviance_ndf?: number
      poisson_deviance_top_bins?: { center?: number; deviance?: number }[]
    }
  >
  worst_distributions?: { name: string; max_abs_pull?: number; chi2_ndf?: number }[]
}

export interface AffectedDist {
  dist: string
  /** 当前 − 基准（负 = 更好）。 */
  dMaxPull?: number
  dChi2Ndf?: number
  /** 相对基准，该分布变差最多的几个 bin 中心（GeV）。 */
  worstCenters?: number[]
}

const num = (x: unknown): number | undefined => (typeof x === 'number' && Number.isFinite(x) ? x : undefined)

/** 四舍五入到 3 位，避免把浮点噪声写进账本。 */
const r3 = (x: number): number => Math.round(x * 1000) / 1000

/**
 * 逐分布对比。只保留真的有变化的项，按 |dMaxPull| + |dChi2Ndf| 降序，最多 `limit` 条。
 * 任一文档缺 `distributions` 时返回 `[]`（"不知道"不是"没变化"）。
 */
export function diffEvaluate(base: EvaluateDoc, cur: EvaluateDoc, limit = 4): AffectedDist[] {
  const b = base.distributions
  const c = cur.distributions
  if (b === undefined || c === undefined) return []

  const out: AffectedDist[] = []
  for (const [dist, cd] of Object.entries(c)) {
    const bd = b[dist]
    if (bd === undefined) continue
    const item: AffectedDist = { dist }
    const cMax = num(cd.max_abs_pull)
    const bMax = num(bd.max_abs_pull)
    if (cMax !== undefined && bMax !== undefined && Math.abs(cMax - bMax) > 1e-9) item.dMaxPull = r3(cMax - bMax)
    const cChi = num(cd.chi2_ndf)
    const bChi = num(bd.chi2_ndf)
    if (cChi !== undefined && bChi !== undefined && Math.abs(cChi - bChi) > 1e-9) item.dChi2Ndf = r3(cChi - bChi)
    if (item.dMaxPull === undefined && item.dChi2Ndf === undefined) continue

    // 变差最多的 bin：只取当前文档里 deviance 最大的两个 center。
    const centers = (cd.poisson_deviance_top_bins ?? [])
      .map((x) => num(x.center))
      .filter((x): x is number => x !== undefined)
      .slice(0, 2)
    if (centers.length > 0) item.worstCenters = centers.map((x) => r3(x))
    out.push(item)
  }

  const score = (x: AffectedDist): number => Math.abs(x.dMaxPull ?? 0) * 10 + Math.abs(x.dChi2Ndf ?? 0) * 10
  return out.sort((x, y) => score(y) - score(x)).slice(0, limit)
}

/** 全局质量摘要：最差分布 + 它的两个数（放账本里比一堆 delta 好查）。 */
export function qualityOf(doc: EvaluateDoc): { maxPull?: number; worstChi2Ndf?: number; worstDist?: string } {
  const worst = doc.worst_distributions?.[0]
  const dists = Object.entries(doc.distributions ?? {})
  const maxPull = dists.reduce<number | undefined>((m, [, d]) => {
    const v = num(d.max_abs_pull)
    return v === undefined ? m : m === undefined ? v : Math.max(m, v)
  }, undefined)
  const worstChi = dists.reduce<number | undefined>((m, [, d]) => {
    const v = num(d.chi2_ndf)
    return v === undefined ? m : m === undefined ? v : Math.max(m, v)
  }, undefined)
  const out: { maxPull?: number; worstChi2Ndf?: number; worstDist?: string } = {}
  if (maxPull !== undefined) out.maxPull = r3(maxPull)
  if (worstChi !== undefined) out.worstChi2Ndf = r3(worstChi)
  if (worst?.name !== undefined) out.worstDist = worst.name
  return out
}
