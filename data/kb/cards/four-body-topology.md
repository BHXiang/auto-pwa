---
id: four-body-topology
title: 多体末态：先枚举全部一级划分，再谈共振态
kind: card
scope: general
confidence: reviewed
when:
  codes: [four-body-topology, nbody-topology]
  phase: [propose]
---
**n 体末态的第一级产生也是二体**，先把所有划分枚举出来（数量）：

| n 体 | 1+(n−1) | 2+2（剩余） | 合计 |
|---|---|---|---|
| 4 | 4 | 3 | **7** |
| 5 | 5 | 10（2+3） | 15 |
| 6 | 6 | 15（2+4）+ 10（3+3） | 31 |

不要只写一个划分。`auto_pwa_init_config` 的 preview/review 与 `auto_pwa_config_view` 会打印
`第一级拓扑（n 体，已写 x/y）`，`[ ]` 行就是尚未纳入的划分。

- **2+2（及 2+3 等两端都是中间态）**：`A → R1 + R2` 要**逐组对**检查 `C(R1)·C(R2)=C(A)`；
  两侧都是中间态，不能用"单个 R 没有 C 要求"放行。例：`J/ψ(1⁻) → f0(0⁺)+a0(0⁺)` 是 `(+1)(+1)=+1 ≠ −1`，C 禁戒。
  C(R) 从各自的衰变顶点推导，不要用带电别名去猜。
- **1+3**：bachelor + 3 体子系统；3 体子系统本身还有 3 个二体划分，要建级联，
  不要只写 `A → bachelor + R` 就停。bachelor 的 J^P 已知时用 `auto_pwa_decay_check` 查 R 的可达 J^P。
- **未纳入的划分**：写进 `topology.excluded` 并逐条给理由（该侧质量谱无增强 / C 或 J^P 禁戒 / 阈值不允许）。
  "数据不一定支持"不能一句话带过；排除理由最好来自固定 base 的 trial/组合增量。

**不强制**：写文件不会被拒，未覆盖只打 `topology-incomplete` warning；但漏掉一个划分 = 少一整类振幅，
NLL 可能差几千（实测：4 体少一个 2+2，NLL 差 ~7700）。

配套：`four-body-attempt-matrix`（矩阵与候选）、`four-body-pruning-combination`（剪枝与组合）。
