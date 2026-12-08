---
id: four-body-pruning-combination
title: 4 体：剪枝看证据组合，组合看增量（不是单一阈值）
kind: card
scope: general
confidence: reviewed
when:
  codes: [four-body-pruning, four-body-combination]
  phase: [evaluate, propose]
---
## 剪枝：删除审计是证据，不是单一阈值

对最终模型的**每个成分**做删除检查（`auto_pwa_try_candidates` 的 removals / `auto_pwa_remove_resonance`），记录全部指标：

- ΔNLL、ΔAIC、ΔBIC；
- 份额/误差（`fitFractions`，fraction/error < 2 视为不显著）；
- 是否撞 `free_range` 边界（尤其精确贴边）；
- 是否强简并（|ρ| > 0.8）、Hessian 是否正定。

**不要用单一阈值硬判"ΔNLL<3 就删 / >3 就留"**——这些指标会互相冲突：

- 一致偏删（ΔNLL 不显著 **且** BIC 不变差/改善 **且** 份额不显著或撞边界或强简并）→ 删；
- 一致偏留（ΔNLL 显著变差 **且** BIC 变差）→ 留；
- **冲突 → 标 `conflict`**：写清各指标、暂定裁决、下一轮用什么更宽的 base / 组合增量 / 独立 toy 复核；不要当场拍板。

每个删除/保留写 `auto_pwa_chain_matrix prune`（component / ΔNLL / ΔBIC / status / reason）。
"ΔNLL 不显著"不等于"必须删"，"ΔNLL 显著"也不等于"必须留"；但最终模型**每个成分都要有审计记录**。

## 组合：按组合增量，不按 1+3-only

分别拟合：`2+2-only`、`1+3-only`、`2+2+1+3`，比较 NLL/AIC/BIC。

- **1+3 是否保留，看组合相对 2+2-only 的增量**；不要用 1+3-only 的 NLL 单独否决
  ——数据被 2+2 主导时，1+3-only 天然可以很差；
- 也不要只凭一次固定 base trial 的 ΔNLL 排除 1+3；C 允许时至少和 2+2-only 组合比一次；
- 组合后仍要做删除显著性；若组合改善很小且 Hessian 非正定/简并，回到 [J,P] 选择或**精炼**某一侧的复杂度，而不是直接退回最小模型。

## 常见坑

- 局部 fit-quality 达标就收工 → 漏掉整类拓扑；先矩阵、后收敛。
- 组合时用"最小 2+2"而不是**精炼过**的 2+2 → NLL 差几千；先各自精炼再组合。
- NR / 额外宽 ρ 留在 1+3 里 → 组合增益小、Hessian 简并；这类成分通常是第一批该删的。
- 带电中间态没有 C：`c-unverified` 不是物理否决，先确认 C 语义再归因。
