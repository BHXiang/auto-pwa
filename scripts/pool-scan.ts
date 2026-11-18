#!/usr/bin/env tsx
/**
 * pool-scan：算每个 `[J,P]` 组的**候选池大小**（论文里"少试了多少"的分母）。
 *
 * ## 计数单位是**物理态**，不是电荷条目
 *
 * PDG 把 $I=1/2$ 的态列成 4 个电荷成员（`+ - 0 ~0`）。但分析里的模型是
 * **一个物理态一个条目**：电荷由产生顶点的末态决定，共轭道共用同一个 `Resonances`
 * 定义（质量/宽度天然一致），耦合关系交给 `trans`。所以池子按"族"计。
 *
 * 命名不统一是坑：同一个族的反粒子有两种写法
 *   `K(2)*(1430)0` 与 `Kbar_2^*(1430)0`
 * 纯字符串去重合不上 → 分母虚高。`familyKey()` 把 `Kbar_([0-9])` 归一成 `K(\1)`、
 * `Kbar*` 归一成 `K*`，再剥掉尾部电荷标记。
 *
 * ## 池子定义（机械可复算）
 *
 *   ① J^P 与该组一致；
 *   ② 质量落在 `[m(d1)+m(d2), m(A)−m(B)]`（两顶点都在壳）；
 *   ③ 有宽度（是共振态，不是夸克/轻子）。
 *
 * ⚠️ 这仍是**上界**：`data/pdg.json` 没有夸克含量与电荷字段，味道/电荷守恒算不出来，
 * 池子里混进 `D*` 这类不匹配的族。`N_state_noheavy` 只按名字前缀粗剔重味，
 * 是**advisory 级**过滤，不是硬谓词。方向仍是"分母偏大"，不能拿比值去吹。
 *
 * 用法：
 *   npx tsx scripts/pool-scan.ts <config.yml> [...] [--json] [--names]
 */
import { readFileSync } from 'node:fs'
import { defaultDb } from '../src/db.js'
import { parseConfig } from '../src/config-edit.js'
import { lookupResonance } from '../src/lookup.js'
import type { PwaConfig } from '../src/types.js'

interface GroupRow {
  chain: string
  intermediate: string
  jp: string
  lo: number
  hi: number
  /** 池子里的**物理态**（族）数——论文要用的分母。 */
  nState: number
  /** 池子里的电荷条目数（PDG 原样）。 */
  nCharge: number
  /** 按名字前缀剔掉带粲/底之后的族数（advisory 级过滤）。 */
  nStateNoHeavy: number
  /** 该组里已进模型的族名。 */
  kept: string[]
  /** 池子里但没进模型的族名（前 10 个）。 */
  notKept: string[]
}

const round2 = (x: number): number => Math.round(x * 100) / 100

/**
 * 物理态的族键：把反粒子的 `Kbar_` 写法归一成 `K(`，再剥掉尾部电荷标记。
 *
 * 只做这几类机械变形（覆盖本仓库全部 270 个态），不做语义猜测：
 *   `Kbar_2^*(1430)0` → `K(2)*(1430)0` → `K(2)*(1430)`
 *   `Kbar^*(892)0`    → `K*(892)0`     → `K*(892)`
 *   `K(2)*(1430)~0`   → `K(2)*(1430)`  （与 `K(2)*(1430)+` 同族）
 */
export function familyKey(id: string): string {
  const s = id
    // `Kbar_2^*(1430)0` → `K(2)*(1430)0`；`Kbar^*(892)0` → `K*(892)0`
    .replace(/^([A-Za-z]+)bar_([0-9])\^?\*/g, '$1($2)*')
    .replace(/^([A-Za-z]+)bar\^?\*/g, '$1*')
    .replace(/^([A-Za-z]+)bar_([0-9])/g, '$1($2)')
    .replace(/^([A-Za-z]+)bar\(/g, '$1(')
  return s.replace(/(~?0|[+-])$/, '').replace(/\(\)$/, '')
}

/** 名称前缀 → 带粲/底（在"末态无重味"的分析里不可能出现的族）。 */
const HEAVY = /^(D|B|D_s|B_s|Lambda_c|Sigma_c|Xi_c|Omega_c|Lambda_b|J\/psi|psi|chi_c|eta_c|Upsilon|h_c|hc)/

function scanOne(path: string): GroupRow[] {
  const cfg: PwaConfig = parseConfig(readFileSync(path, 'utf8'))
  const rows: GroupRow[] = []

  for (const [chainName, chain] of Object.entries(cfg.decayChains)) {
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
        const jp = `${g.jp.j}${g.jp.p > 0 ? '+' : '-'}`
        const hits = lookupResonance(defaultDb, {
          jp: { j: g.jp.j, p: g.jp.p as 1 | -1 },
          massRange: [lo, hi],
        }).filter((h) => h.width !== undefined && h.width > 0)

        const families = new Set(hits.map((h) => familyKey(h.id)))
        const keptFamilies = new Set(g.names.map((n) => familyKey(n)))
        const notKept = [...families].filter((f) => !keptFamilies.has(f)).sort()

        rows.push({
          chain: chainName,
          intermediate: interName,
          jp,
          lo: round2(lo),
          hi: round2(hi),
          nState: families.size,
          nCharge: hits.length,
          nStateNoHeavy: [...families].filter((f) => !HEAVY.test(f)).length,
          kept: [...keptFamilies],
          notKept: notKept.slice(0, 10),
        })
      }
    }
  }
  return rows
}

function main(): void {
  const args = process.argv.slice(2)
  const asJson = args.includes('--json')
  const showNames = args.includes('--names')
  const paths = args.filter((a) => !a.startsWith('--'))
  if (paths.length === 0) {
    console.error('用法: npx tsx scripts/pool-scan.ts <config.yml> [...] [--json] [--names]')
    process.exit(2)
  }
  const all = paths.flatMap((p) => scanOne(p))
  if (asJson) {
    console.log(JSON.stringify(all, null, 1))
    return
  }
  const head = 'chain      intermediate   JP    window            N_state  N_charge  N_nohvy  kept'
  console.log(head)
  console.log('-'.repeat(head.length))
  let st = 0
  let ch = 0
  let nh = 0
  let kept = 0
  for (const r of all) {
    st += r.nState
    ch += r.nCharge
    nh += r.nStateNoHeavy
    kept += r.kept.length
    console.log(
      `${r.chain.padEnd(10)} ${r.intermediate.padEnd(14)} ${r.jp.padEnd(5)} ` +
        `[${r.lo.toFixed(2)},${r.hi.toFixed(2)}]`.padEnd(17) +
        `${String(r.nState).padStart(8)} ${String(r.nCharge).padStart(9)} ${String(r.nStateNoHeavy).padStart(8)} ` +
        `${String(r.kept.length).padStart(4)}`,
    )
    if (showNames && r.notKept.length > 0) console.log(`  └ 未进模型: ${r.notKept.join(', ')}`)
  }
  console.log('-'.repeat(head.length))
  console.log(`组数 ${all.length} · ΣN_state=${st} · ΣN_charge=${ch} · ΣN_nohvy=${nh} · Σkept=${kept}`)
  console.log('注：分母用 N_state（物理态）。它仍是**上界**（库缺夸克含量/电荷），比值方向对我们有利。')
}

// 只有直接运行时才执行（被 import 时只导出 familyKey，便于单测）
if (process.argv[1] !== undefined && /pool-scan\.(ts|js)$/.test(process.argv[1])) main()
