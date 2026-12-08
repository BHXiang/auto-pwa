---
id: hessian-decision
title: Hessian 非正定：先别用误差谈显著性
kind: playbook
scope: general
confidence: reviewed
when:
  codes: [hessian-indefinite]
---
Hessian 非正定 = **误差/显著性不可信**，不是"拟合失败"。按顺序：

1. 先看有没有撞边界 / 强相关（|ρ|>0.8）/ 相消比 R≥3 —— 这些会先破坏正定性；
2. 简化模型：删冗余态、固定简并参数，再重拟合；
3. 增加 `runs`（多起点）确认最小值稳定，而不是初值碰巧；
4. 仍非正定 → 只报 NLL 与定性结论，**不报误差/σ**，并说明原因。
