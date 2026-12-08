---
id: four-body-goal-template
title: 4 体分析的 goal 模板（先建 goal，再建链）
kind: card
scope: general
confidence: reviewed
when:
  codes: [four-body-goal, four-body-topology]
  phase: [propose]
---
**在第一次拟合前**用 `create_goal` 把 objective 定成下面这段（把 `{反应道}` 换成实际道）。
不写具体共振名（ω(1650)、a₀ 等）——峰/候选由数据和 `auto_pwa_lookup` 决定；数据特征
（如"3π 在 1.65 GeV 附近有峰"）只当特征，不当 truth。

```text
从零建立 {反应道，例如 J/ψ→η′π⁺π⁻π⁰} 的振幅模型。完成前必须：

1. 枚举全部一级拓扑（4 体共 7 种：4 个 1+3 + 3 个 2+2）；每个写 included/excluded + 数据理由；不许漏。

2. 建立并填完尝试矩阵（auto_pwa_chain_matrix）：
   - 每个 included 拓扑的每个中间态，用 auto_pwa_jpc_check 列出所有可达 [J,P]；
   - 每个 [J,P] 用 auto_pwa_lookup/auto_pwa_suggest 列出 PDG 候选 + NR，并实际拟合；
   - 每个候选记录 NLL/k/AIC/BIC/ΔNLL/ΔBIC/status；未试的写 skipped + 原因；
   - 每个最终成分写 prune 行（ΔNLL/ΔBIC/status/reason）。

3. 对每个子系统（3π、η′π、ππ…）检查质量谱/拟合残差；若数据有峰或人工提供了峰位置，
   测试能描述它的 PDG 候选和线形（BWR/GS/Flatte）；不要用 truth 状态名。

4. 对最终每个成分做删除显著性：ΔNLL<3 或 BIC 改善 → 删除；最终模型不允许保留不显著成分。

5. 分别拟合 2+2-only、1+3-only、组合；比较全局 NLL/AIC/BIC。1+3 是否保留按组合模型相对
   2+2-only 的增量判断，不用 1+3-only 的 NLL 单独否决。

6. 收敛判据：所有分布 χ²/ndf≤2、max|pull|<5、Hessian 正定、无显著剩余候选；
   auto_pwa_chain_matrix check 无 missing（advisory，不是门禁）。

7. 未收敛如实报告（REPORT-nonconverged.md）；不许 complete/forceConverge。
```

**为什么是这几条**：局部 fit-quality goal 会在 2+2 达标时停、漏 1+3；没有矩阵就分不清
"试过且排除"与"根本没试"；NR/额外 ρ 常不显著，不删会稀释组合增量；1+3-only 的 NLL
可以为正（2+2 主导），不能单独否决 1+3；审计表存在 ≠ 模型收敛，两条都要。

配套：`four-body-topology`（划分枚举）、`four-body-attempt-matrix`（矩阵记账）、
`four-body-pruning-combination`（剪枝与组合增量）。
