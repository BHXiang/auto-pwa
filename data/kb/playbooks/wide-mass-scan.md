---
id: wide-mass-scan
title: 同 J^P 多候选的宽质量扫描
kind: playbook
scope: group
confidence: reviewed
when:
  phase: [propose]
  candidates_gte: 2
applies_to:
  engine: "ctpwa >=0.9"
---
**前置**：`jpc_check` 确认 J^P 可达；`decay_check` 确认阈值余量 > 0；候选 ≥2 且质量未知。

1. 窗口取 `evaluate` 的 `pull_regions_over_3sigma`，**不取** PDG 候选质量；
2. 登记 `X(<中心质量>)` 占位（`local-states.json`，reason 写"扫描占位，非测量"）；
3. `free_range` 覆盖窗口，初值取中心；`runs >= 3`；
4. 拟合后先 `diagnose`：撞边界 / Hessian 非正定 / 相消比 ≥3 → **作废**；
5. 与具名候选做 ΔNLL 对比，显著（≥3）才写"与 X 相容"。

**停止**：NLL 对质量平坦（<3）→ 只谈存在性；撞端点 → 扩窗一次，仍撞则作废。
