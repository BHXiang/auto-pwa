---
id: lambda-neutral-charge
title: Lambdabar（anti-Λ⁰）是中性：uds / ūd̄s̄，Q=0——别当成 −1
kind: card
scope: general
confidence: reviewed
when:
  codes: [lambda-neutral-charge, charge-conservation]
---
Λ⁰ = **u d s**：Q = (+2/3) + (−1/3) + (−1/3) = **0**；B=+1，S=−1。
`Lambdabar`（anti-Λ⁰，文本里也写作 Λ̄⁰）= **ū d̄ s̄**：Q = (−2/3) + (+1/3) + (+1/3) = **0**；B=−1，S=+1。

**Λ̄ 的电荷是 0，不是 −1。** −1 是 p̄ / Σ̄⁻ 的位置；把 Λ̄ 当 −1 会把整条链的电荷算错，
然后误判"这条拓扑违反电荷守恒"（实测发生过两次），或者把 pΛ̄ 配成 K⁰ 系。

| 两体子系统 | Q | B | S | 只能放 |
|---|---|---|---|---|
| p Λ̄ | **+1** | 0 | +1 | K⁺ 系激发：`K_2(2250)⁺`、`K_3(2320)⁺` |
| K⁻ Λ̄ | **−1** | 0 | 0 | N̄*：`N̄(1650)⁻`、`N̄(1710)⁻` |
| p K⁻ | **0** | 1 | −1 | Λ*/Σ⁰：`Λ(1520)`、`Λ(1670)`、`Σ(1670)⁰` |

**顺带一串容易混的电荷**（B=+1 的重子）：p +1、n 0、Λ⁰ 0、Σ⁺ +1、Σ⁰ 0、Σ⁻ −1、
Ξ⁰ 0、Ξ⁻ −1、Ω⁻ −1；反重子全部取负号，**Λ̄ 仍是 0**。

核对两种办法：
1. 按末态夸克逐个加电荷（最可靠，跟记忆无关）；
2. `auto_pwa_lookup({name:"Lambdabar0"})` → PDG `charge = 0`；`auto_pwa_lookup({name:"p"})` → +1。

相关：反重子宇称反号见 `antibaryon-parity`；pΛ̄ 的候选池见 `decay-mode-over-composition`。
