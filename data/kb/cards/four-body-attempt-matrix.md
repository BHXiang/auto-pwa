---
id: four-body-attempt-matrix
title: 4 体：拓扑 × [J,P] × 候选的尝试矩阵（先矩阵，后收敛）
kind: card
scope: general
confidence: reviewed
when:
  codes: [four-body-attempt-matrix, attempt-matrix]
  phase: [propose]
---
多体模型最容易犯的错是"局部拟合好了就收工"——漏掉一整类拓扑或一整个 [J,P] 分支。
用 `auto_pwa_chain_matrix`（advisory：只记录/自检，不拦 fit）把"试过什么"落成账本。

**拓扑行**：`init` 按当前 config 建表，present 的拓扑 `included`、其余 `pending`；
每个拓扑最终必须 `included` 或 `excluded`+数据理由（该侧质量谱无增强 / C 或 J^P 禁戒 / 阈值不允许），
**不许留 pending 或只写"没试"**。

**候选行**（每个 included 拓扑的每个中间态）：
1. `auto_pwa_jpc_check` 列出产生/衰变顶点可达的 [J,P]；
2. 对**每一个** [J,P] 用 `auto_pwa_lookup` / `auto_pwa_suggest` 找 PDG 候选，再加 NR（`model: ONE`）作对照；
3. 固定 base 跑 2–5 个候选（`auto_pwa_try_candidates`），只 promote 一个，再 `run_fit`；不要一次正式加多个、也不要链式 greedy；
4. 每个候选记 `intermediate, jp, candidate, model, nll, k, aic, bic, deltaNll, deltaBic, status(kept|rejected|skipped), reason`；没试的写 `skipped`+原因（阈值/C 禁戒/被别的态吸收/预算），不能空着。

**收尾**：`check` 会列出缺的 `(intermediate, jp)` 和缺 prune 的成分——这是自检提示，不是门禁；
但它列出来的就是"还没表态的地方"，收敛前应逐条处理。

配套：`four-body-topology`（划分计数与 C 检查）、`four-body-pruning-combination`（剪枝与组合）。
