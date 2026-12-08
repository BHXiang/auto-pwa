---
id: two-body-spectrum-coverage
title: 先检查"哪些二体质量谱还没看"，再谈加什么态
kind: card
scope: general
confidence: reviewed
when:
  codes: [two-body-spectrum-coverage, plot-coverage]
---
模型里每个两体中间态 `R → d1 + d2` 都应该有对应的 `M([d1,d2])` 质量谱。
**没有对应二体谱 = 这个子系统从来没被检查过**——不是"数据里没有结构"，是你没看。

检查动作（每轮建完链/加完态后做一次）：
1. 列出所有两体中间态（含级联里的：R1→R2+d、R2→d1+d2 也要各自有谱）；
2. 对每个 `R → d1 + d2`，在 Plot 段里找 `M([d1,d2])`；
3. 缺的那些**补上谱再判断**，不要用含它的三体/四体组合谱代替——组合谱对其中某个二体共振不敏感。

自查口令：
- "我模型里有 N 个两体子系统，Plot 里有几个二体谱？"
- "哪个中间态只有组合谱、没有自己的二体谱？"

`auto_pwa_config_view` / 本目录 ROUND.md 会列出覆盖情况；缺的补进 Plot 段（名字/区间固定，别改已有条目）。

相关：`four-body-topology`（先枚举划分）、`pdg-decay-block-incomplete`（J^P 允许即可试候选）。
