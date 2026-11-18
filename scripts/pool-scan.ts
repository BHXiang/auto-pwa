#!/usr/bin/env tsx
/**
 * pool-scan：算每个 `[J,P]` 组的**候选池大小** `N_pool`。
 *
 * 为什么需要它：论文想说"AI 少试了多少"，就必须有分母。现在只有分子
 * （`ATTEMPTS` / `_trials` / `iter` 里试过的候选），没有"这个组一共有多少合法候选"。
 *
 * ⚠️ **DB 里没有夸克含量**（`data/pdg.json` 的字段只有 id/jp/mass/width/decayModes/…），
 * 所以"味道守恒"这条谓词算不出来。于是给两个数：
 *   `N_pool`     = J^P + 在壳窗口 + 有宽度（**上界**，含 D/B/粲偶素等本不该出现的态）
 *   `N_pool_phys`= 上面再剔掉"带粲/底"的态（按名字前缀，见 `FLAVOR_OUTSIDE`）
 * 论文里只能用 `N_pool` 做**上界**分母；真正的分母需要 flavor 谓词（缺口，见 docs）。
 *
 * 定义（刻意保守，宁大勿小——分母大了只会让结论更难成立）：
 *   候选池 = 满足以下三条的 PDG 态数
 *     ① J^P 与该组一致；
 *     ② 质量落在 [m(d1)+m(d2), m(A)−m(B)]（两顶点都在壳）；
 *     ③ 有宽度（= 是共振态，不是夸克/轻子）。
 *   同一个态的电荷伙伴（`K(2)*(1430)+` 与 `-`）只算一个：去掉尾部 +/−/0 后去重。
 *
 * 用法：
 *   npx tsx scripts/pool-scan.ts <config.yml> [more.yml ...] [--json]
 */
import { readFileSync } from 'node:fs'
import { defaultDb } from '../src/db.js'
import { parseConfig } from '../src/config-edit.js'
import { lookupResonance } from '../src/lookup.js'
import type { PwaConfig } from '../src/types.js'

interface GroupRow {
  config: string
  chain: string
  intermediate: string
  jp: string
  lo: number
  hi: number
  nPool: number
  /** 剔掉带粲/底态之后的下界（仍不是精确的 flavor 谓词）。 */
  nPoolPhys: number
  kept: string[]
  /** 池子里、但没进模型的候选名（前 8 个，便于人工检查） */
  notKept: string[]
}

/** `K(2)*(1430)+` → `K(2)*(1430)`；用于把电荷伙伴合成一个态。 */
const baseName = (id: string): string => id.replace(/[+\-0]$/, '')

const jpKey = (j: number, p: number): string => `${j}${p > 0 ? '+' : '-'}`

/**
 * 名字前缀 → 该态带粲/底，在"末态无重味"的分析里不可能出现。
 * 这是**代理**，不是 flavor 谓词：只用来划分"上界"里哪些明显不该试。
 */
const FLAVOR_OUTSIDE = /^(D|B|D_s|B_s|Lambda_c|Sigma_c|Xi_c|Omega_c|Lambda_b|J\/psi|psi|chi_c|eta_c|Upsilon|h_c|hc|gamma|W|Z|H)/

const round2 = (x: number): number => Math.round(x * 100) / 100

function scanOne(path: string): GroupRow[] {
  const cfg: PwaConfig = parseConfig(readFileSync(path, 'utf8'))
  const db = defaultDb
  const rows: GroupRow[] = []

  for (const [chainName, chain] of Object.entries(cfg.decayChains)) {
    // 产生步：mother=粒子, daughters=[R, B]；衰变步：mother=R, daughters=[d1,d2]
    const prod = chain.steps.find((s) => cfg.particles[s.mother] !== undefined)
    if (prod === undefined) continue
    const mother = cfg.particles[prod.mother]
    if (mother === undefined) continue

    for (const [interName, spec] of Object.entries(chain.intermediates)) {
      const prodStep = chain.steps.find((s) => s.daughters.includes(interName))
      const decayStep = chain.steps.find((s) => s.mother === interName)
      if (prodStep === undefined || decayStep === undefined) continue

      const siblingName = prodStep.daughters.find((d) => d !== interName)
      const sibling = siblingName !== undefined ? cfg.particles[siblingName] : undefined
      const d1 = cfg.particles[decayStep.daughters[0]]
      const d2 = cfg.particles[decayStep.daughters[1]]
      if (d1 === undefined || d2 === undefined) continue

      const lo = d1.mass + d2.mass
      const hi = sibling !== undefined ? mother.mass - sibling.mass : mother.mass
      if (!(hi > lo)) continue

      for (const g of spec.groups) {
        const jp = jpKey(g.jp.j, g.jp.p)
        const hits = lookupResonance(db, {
          jp: { j: g.jp.j, p: g.jp.p as 1 | -1 },
          massRange: [lo, hi],
        })
        // 只保留"有宽度 = 共振态"，并按去电荷后的名字去重
        const pool = new Map<string, string>()
        for (const h of hits) {
          if (h.width === undefined || !(h.width > 0)) continue
          const k = baseName(h.id)
          if (!pool.has(k)) pool.set(k, h.id)
        }
        const phys = [...pool.keys()].filter((k) => !FLAVOR_OUTSIDE.test(k))
        const kept = new Set(g.names.map((n) => baseName(n)))
        const notKept = [...pool.keys()].filter((k) => !kept.has(k)).sort()
        rows.push({
          config: path.split('/').slice(-3)[0] ?? path,
          chain: chainName,
          intermediate: interName,
          jp,
          lo: round2(lo),
          hi: round2(hi),
          nPool: pool.size,
          nPoolPhys: phys.length,
          kept: g.names,
          notKept: notKept.slice(0, 8),
        })
      }
    }
  }
  return rows
}

function main(): void {
  const args = process.argv.slice(2)
  const asJson = args.includes('--json')
  const paths = args.filter((a) => !a.startsWith('--'))
  if (paths.length === 0) {
    console.error('用法: npx tsx scripts/pool-scan.ts <config.yml> [...] [--json]')
    process.exit(2)
  }
  const all = paths.flatMap((p) => scanOne(p))
  if (asJson) {
    console.log(JSON.stringify(all, null, 1))
    return
  }
  const head = 'config                 chain     intermediate  JP   window           N_pool  N_phys  kept'
  console.log(head)
  console.log('-'.repeat(head.length))
  let total = 0
  let totalPhys = 0
  let totalKept = 0
  for (const r of all) {
    total += r.nPool
    totalPhys += r.nPoolPhys
    totalKept += r.kept.length
    console.log(
      `${r.config.padEnd(22)} ${r.chain.padEnd(9)} ${r.intermediate.padEnd(13)} ${r.jp.padEnd(4)} ` +
        `[${r.lo.toFixed(2)},${r.hi.toFixed(2)}]`.padEnd(17) +
        `${String(r.nPool).padStart(6)}  ${String(r.nPoolPhys).padStart(6)}  ${String(r.kept.length).padStart(4)}`,
    )
    if (r.notKept.length > 0) console.log(`  └ 未进模型: ${r.notKept.join(', ')}`)
  }
  console.log('-'.repeat(head.length))
  console.log(`组数 ${all.length} · ΣN_pool=${total} · ΣN_phys=${totalPhys} · Σkept=${totalKept}`)
  console.log('注：N_pool 是上界（含 D/B/粲偶素）；N_phys 按名字前缀剔除重味态，仍非严格 flavor 谓词。')
}

main()
