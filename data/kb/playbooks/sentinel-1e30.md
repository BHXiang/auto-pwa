---
id: sentinel-1e30
title: NLL≈1e30 是哨兵，不是结果
kind: playbook
scope: general
confidence: validated
when:
  codes: [nll-sentinel]
---
症状：`NLL >= 1e20`（或拟合返回 nan/inf，被 `asNum` 丢弃后**静默**）。

按顺序区分病因：

1. `free_range` 是否越过 `m_A − m_B`？→ 是：修区间；若 BWR 的 `q0` 参考不合适，再考虑换 BW。
2. 参数表是否有 nan/inf？→ 是：数值问题（初值/步长），**别改物理模型**。
3. 相消比 `R >= 3` 或 Hessian 非正定？→ 是：退化解，先简化模型，再谈线形。

不要把该 NLL 当基线做 ΔNLL 比较。
