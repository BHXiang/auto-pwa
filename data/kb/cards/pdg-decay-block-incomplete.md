---
id: pdg-decay-block-incomplete
title: PDG 衰变块不完整——`no-listed-mode` 是警告，不是否决
kind: card
scope: general
confidence: reviewed
when:
  codes: [pdg-decay-block-incomplete, no-listed-mode]
---
**正确顺序：先算 J^P，再查 PDG 名单。**

1. `auto_pwa_jpc_check` 给出该两体系统**允许的 J^PC 集合**（角动量/宇称/同位旋/C 的硬约束）；
2. 在这个集合上**逐个 J^P 去 PDG 里找**：质量落在数据窗口内、阈值以上、名字可查；
3. 用 ΔNLL/AIC/BIC 裁决。

**不要**把"PDG 衰变块里列没列这个道"当过滤器——本仓 PDG 快照的衰变块是**多重态级**的（一个多重态只记一条主道），而且 PDG 的衰变列表本身就不完整（rare modes 常缺）。

实测陷阱（P1s）：truth 里有 `R_Kpeta [4+] = K(4)*(2045)+`。
- `auto_pwa_lookup({name:"K_4(2045)+"})` → 有（J^P=4⁺, m=2.0482, Γ=0.1994）；
- `auto_pwa_lookup({decayTo:["Kp","eta"], jp:{j:4,p:1}})` → **无命中**（衰变块只记 Kπ）；
- `validate_add(..., decayTo:["Kp","eta"])` → 只会给一条 `no-listed-mode` **warning**。

结果：A 臂因为这条查询返回垃圾（还混进 K*(1410)⁰、D 介子——匹配不带电荷）而放弃 [4+]；B 臂没有 PDG 纪律、直接试了 K₄，拿到 ΔNLL 收益。


**可执行的查法**（不靠记忆、不靠衰变块）：

```
auto_pwa_jpc_check(configPath, target:"R_Kpeta")          # 拿到允许的 J^PC 集合
auto_pwa_lookup({jp:{j:4,p:1}, massRange:[1.6,2.6]})      # 在这个 J^P 上列 PDG 态（不带 decayTo）
auto_pwa_lookup({name:"K_4(2045)+"})                      # 确认质量/宽度/PDG 收录
# 然后 validate_add 试挂 → try_candidates 用 ΔNLL 裁决
```

`decayTo` 只能当“补充证据”，且本仓实现不区分电荷/多重态，返回结果常含无关项——别拿它当否决依据。

**什么才是真 veto**：J^PC 不在允许集合、阈值不可达、C/同位旋/全同选择定则违反。
`no-listed-mode` / `decay-mode-mismatch` / 宽度偏离都只是"数据库没记"，属于 warning。

配对阅读：`decay-mode-over-composition` 讲"组份直觉不能否决 PDG 列出的道"；这条讲"**PDG 没列也不能否决 J^P 允许的态**"——两个方向都要防。
