---
id: antibaryon-parity
title: 反重子：PDG 的 P 要反号
kind: card
scope: general
confidence: reviewed
when:
  codes: [antibaryon-parity]
---
PDG 的 J^P 是**重子（粒子）**的；反重子（pdgid 为负、名字带 bar）的 **P 反号**。

- N(1650) 是 1/2⁻ → **Nbar(1650) 是 1/2⁺**
- N(1710) 是 1/2⁺ → **Nbar(1710) 是 1/2⁻**

**典型陷阱**：K⁻ + Λbar 这类链，中间态是反重子。选态时先看 pdgid 符号，再把 PDG 的 P 取反；不要把 N(1650) 直接塞进 `0.5⁻` 组。

**核对方法**：`auto_pwa_jpc_check` 的候选表里，`0.5⁻` 列的是 `pbar / nbar / Lambdabar`，`0.5⁺` 列的是 `p / n / Lambda`。如果组里写的是 `N(1650)` 在 `0.5⁻`，就是把粒子的 P 抄过来了。

**同族检查（K⁻Λbar / pΛbar 链）**：反重子道也要查 PDG 衰变块，不要用“qq̄ 介子不可能由 pΛbar 组成”否决。PDG 列有 `K_2(2250)` 2⁻ → p Λbar（M040.2），`K_3(2320)` 3⁺、`K_4(2500)` 4⁻ 同样列有 p Λbar；`auto_pwa_lookup({name:"K_2(2250)"})` 可查。详见 `decay-mode-over-composition`。

**报告**：反重子共振态用 `Nbar(...)` / `Lambdabar(...)` 命名，并在 tex/reference 里标清。
