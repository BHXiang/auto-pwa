---
id: mass-vs-pdg-spread
title: 偏离 PDG 平均值：先看单实验范围
kind: card
scope: general
confidence: reviewed
when:
  codes: [mass-vs-pdg]
---
**claim**：PDG 平均值的误差不是实验散布；拟合值落在已发表测量范围内，不构成"结果不可靠"的证据。

**check**：`auto_pwa_diagnose` 现在会直接给出“单实验范围 + 拟合值是否落在范围内”；若诊断里没有，再用 `auto_pwa_lookup {name}` 看单实验测量（stat/syst、DOI、是否入平均）。

**action**：在范围内 → 记为与某实验一致；在范围外且 `|Δ| > 3×massError` → 才考虑系统误差或模型问题。
