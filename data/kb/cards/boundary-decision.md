---
id: boundary-decision
title: 参数撞 free_range 端点：先判断是不是区间设窄了
kind: playbook
scope: group
confidence: reviewed
when:
  codes: [param-at-boundary]
---
撞端点 = **数据不支持这个自由度**，不是测量值。按顺序：

1. 看区间是不是人为设窄了（PDG ± max(0.5Γ, 30 MeV) 只是默认，不是物理边界）；
2. 放宽一次区间重拟合：值回到内部 → 原来的边界是人为的；
3. 仍在端点 → 固定该参数，或删态 / 换线形（Flatte、GS）；
4. 处理后必须重拟合，用 ΔNLL/份额确认；**不要带误差把端点值上报**。

**报告措辞**："该参数被数据推到边界，本分析不主张其测量值。"
