---
name: auto-pwa-analysis
description: 'Use when performing partial wave analysis (分波分析) with the auto_pwa_* tools: adding resonances, writing config.yml, running ctpwa fits, judging fit quality and iterating. Covers JPC reachability, PDG-backed candidates only, float/free parameter policy, iteration folder conventions, and fit program execution rules.'
---

# PWA 分波分析作业规则

本 skill 是与 `auto_pwa_*` 工具配套的物理知识。工具负责强制（强约束），本文件负责解释**为什么**并指导**如何决策**。

**写入 config.yml 的分工（2026 起）**：`auto_pwa_*` 结构化工具（edit/remove/init）是**快车道**——YAML 渲染、物理门禁、原子写、`.bak` 全部代办，能用就用。需要特殊公式（`model: Interp/Custom/GS`、`options` 载荷、手写对照变体）时**允许直接编辑/新建任意 yml 文件**：写时不再拦截，正确性由**跑前门禁**（`auto_pwa_validate_config`；`auto_pwa_run_fit` 提交前强制再跑一遍）和**拟合记录**（`results/provenance.json`）保证。`init_config.yml` 例外，仍只能由 `auto_pwa_init_config` 生成。

## 0. 项目启动（第一优先：先定位项目、直接开跑，禁止探索）


**定位项目**：你的项目 = 用户明确指定的分析目录（通常在会话上下文/工作区里给出路径），由该目录的 `init_config.yml`（或已建立的 `iterations/`）决定。**禁止**为了"找项目"去浏览磁盘上其他分析目录——它们与本项目无关，翻看只会浪费大量时间。用户给了目录但你没把握时，**最多问一次**确认路径，然后立刻开跑。

**全新项目（该目录没有 iterations/）**，动作序列一次到位：
1. `auto_pwa_config_view` 读 `init_config.yml` 全文（一次调用覆盖 Particles/DecayChains/intermediates/Resonances/Constraints）。
2. 用一两句话向自己复述衰变链与已有模型（形式如"母→子1+子2；中间态 X 经哪些 [J,P] 组、各组含哪些共振态"；具体粒子以 config.yml 为准）——复述不出来就是没读懂，重读视图。
3. `auto_pwa_lookup` 核对已有共振态的 J^P/质量/宽度（读懂了才谈得上加新的）。
4. **先 `create_goal`**：objective 写清收敛判据（逐分布 chi2/ndf ≤ 2、max|pull| < 5、|ΔNLL| 阈值）、时间/轮数预算；没有 goal 很容易跑一轮就收工。
5. **立即** `auto_pwa_iter_start`（基座 = init_config.yml）建 `iter-000` → `auto_pwa_run_fit` 提交首轮拟合。
6. 等拟合期间再补物理检查（`jpc_check`/`decay_check`/`suggest`）——**不要**先做完所有检查才开跑；拟合完成后 `evaluate`/`diagnose`/`note`，再用 `loop_next` 判收敛（它只做评估，不控制 AI 能改什么）。

**已有 iterations/（续跑）**：`auto_pwa_history` + `auto_pwa_loop_next` 恢复上下文（上一轮结论 → 本轮方向），直接进 §5.1 主循环；不重新探索目录、不看旧项目。

**全新项目且没有 config/init_config.yml（从 0 起草）**：不要凭空手写 YAML——优先用 `auto_pwa_init_config`（结构化 spec，程序渲染 + 物理门禁）。走这条链：
1. **问用户**（`ask_user_question`，一轮一组）：反应道与母粒子、末态、数据与 MC 的路径/格式(`dat`|`ROOT`)/树名/branch 顺序、是否含本底、`maxL` 与势垒半径约定。**数据路径必须用户给，不要猜。**
2. **研究可达性**（不需要 config）：对每个假想中间态跑 `auto_pwa_decay_check`（A→R+B 允许的 J^P + 阈值 + 阈值下的 PDG 候选），用 `auto_pwa_lookup` 确认候选真实存在（J^P/质量/宽度/衰变模式）。想要"每个中间态到底能放哪些 [J,P] 波、有哪些 PDG 候选"的完整答案：先用 `auto_pwa_init_config` 以 `preview: true` + **空 `resonances`** 生成骨架（或直接写文件），再对骨架跑 `auto_pwa_jpc_check`——它给出两顶点交集 J^PC、C 三态，以及**按阈值过滤**的候选（含 `thresholdMargin` on-shell 余量、`decaysTo`、C 是否已知；超阈值候选被排除并报 `filteredAboveThreshold`）。
3. **生成**：`auto_pwa_init_config`（结构化 spec）。粒子**优先只写 pdgid**（π⁰=111、K⁺=321、K⁻=−321、p=2212、Λ=3122…），J/P/质量自动取自 PDG，并自动获得全同/正反/自共轭/C 校验。**用户原 `Particles` 里的 `polarization` 必须原样写进 spec**（典型：e⁺e⁻ 产生的 J/ψ 为 `[-1, 1]`，仅横向；省略 = ctpwa 用全部 2J+1 态，物理不同）——覆盖已有 `init_config.yml` 却漏写时工具会报 `dropped-particle-field`。不写 `plot` 会自动生成每个**末态**二体步的 1D 质量谱 + 衰变角分布（写 `plot: []` 才关掉）——**不要**关掉，否则拟合输出没有分布可供 `auto_pwa_evaluate` 判断。传 `dir` 后还会检查 Data/MC 文件是否存在（缺文件只 warning）。先 `preview: true` 看文本与 reviewSummary，确认无误再写。
   **多体末态（4/5/6 体）**：第一级产生也是二体，先把所有划分枚举出来再谈共振态——数量、C 检查、
   未纳入划分的理由，见 KB `four-body-topology`；尝试矩阵/剪枝/组合见 `four-body-attempt-matrix`、
   `four-body-pruning-combination`；**开工前**按 KB `four-body-goal-template` 建 goal（这几张卡随包
   发布在 `data/kb`，`auto_pwa_knowledge({id})` 直接可读）。`auto_pwa_init_config` preview 与
   `auto_pwa_config_view` 会打印覆盖率。
   **一个 `decay1` 标签可以放多个产生模式**（如 `Jpsi: [[etap,R_3pi],[pi0,R_etaprho]]`），ctpwa 会按模式展开成内部多条链；写成 `decay1`/`decay2` 只是组织/可读性选择，**不是工具限制**。只有要表达交换拓扑的 `Constraints.trans` 时，按 gate 建议拆成独立链更清晰（ctpwa 按链名/中间态子串匹配，与 label 无关）。
   **Constraints 的设计（2026）**：**键白名单 + 形状检查，名字/语义不预检**。允许键：`maxL / bf_d / has_bf / identical / trans / fix_var / free_var / var_range / var_equal / gauss_constr / free_phsp_amplitudes`。`trans` 可以写完整链代号、中间态名、任意片段、3 个以上名称；ctpwa 自己匹配，未匹配/没配对的项由 stderr 报告，并用 `nFreeParams`（有/无 Constraints 的对比）兜底 no-op。物理对错交给 ΔNLL + 记录，**不做名字白名单硬拦**。
4. **人工复核闸门**：把 `reviewSummary` 交给用户确认（`requiresHumanReview`）。用户可能要改反应道/J^P 组/共振态——改完重跑第 3 步。
5. **开跑**：`auto_pwa_iter_start(baseConfigPath=<dir>/init_config.yml)` 建 `iter-000` → 立即 `auto_pwa_run_fit`；之后进 §5.1 主循环。

要点：`resonances[]` 里每个态都会过与 `auto_pwa_validate_add` 同源的门禁（PDG 依据/JPC/阈值/衰变顶点 J^P/C 守恒/全同选择定则），errors 非空**不会写文件**；`intermediates[].groups` 的**顺序即振幅块索引**（`trans` 引用 `R_x_0` 按此顺序；也接受完整链代号，不受此限制）。

**禁止手动调试环境**：GPU/CUDA/ctpwa/ROOT 环境由 `auto_pwa_run_fit` 自动探测并给出权威诊断。**不要**手动跑 `nvidia-smi`、`torch.cuda.is_available()`、查 `/dev/dxg`、拼 `LD_LIBRARY_PATH`、翻 ctpwa 源码——这是最常见的整段浪费。**尤其不要用 bash 里的 `nvidia-smi`/`which sbatch` 判断环境**：bash 在沙箱里，GPU/调度器可能被屏蔽，但 `run_fit` 的宿主插件进程能看到（实测：沙箱里无 GPU，宿主 `preflight` 显示 GPU available）；先调用 `auto_pwa_run_fit` 的 `preflight: true`。**执行目标**：省略 target 时 auto = 宿主有 GPU 就 `gpu`、没有就 `cpu`（有 slurm 没 GPU 时要求你显式选 `cpu`/`slurm`）；`slurm` 只负责**审查 config.yml + `sbatch` 你的 `job.sh`**，资源和环境全在脚本里，见 §5.1。若 `auto_pwa_run_fit` 报 no-gpu/找不到 torch，多半是宿主进程没有运行在插件要求的 python 环境里（设 `PWA_CTPWA_PYTHON` 与 `PWA_LD_LIBRARY_PATH`，或在对应环境里重启 harness）——把这条提示给用户即可，不要自己修环境。

## 1. 分波基本框架


**以下只是物理概念说明，与你的具体项目无关**（你的项目由 §0 定位的 init_config.yml 决定）：
- 一个典型级联：母粒子 A → 子粒子 B + 中间态 R（R → 两末态），例如 ψ(2S) → γ + χc1、χc1 → η + R_KK（R_KK → K⁺K⁻）——只示意中间态如何嵌入衰变链，具体通道/粒子以你的 config.yml 为准。
- 中间态命名（R_KK、R_Keta 等）是常见分析惯例（R_<子粒子>），不同项目可不同。

每个 intermediate（如 R_KK）有若干 [J,P] 组，每组列出共振态名。**组顺序决定振幅索引**（`Constraints.trans` 引用如 `R_Keta_0` 按此索引）——所以新组只能追加到末尾，不能插队。

## 1.5 工具路由表（选工具先看这里）


规则：**每件事只有一个规范入口**；"不要用"列写的就是反例，别绕路。表里的入口就是全部；更细的实测频次/不变式属于维护者本地文档，不随包发布。

| 我要做的事 | 用 | 不要用（改用） |
|---|---|---|
| 看 config 里有什么 | `auto_pwa_config_view` | — |
| 校验配置能否跑、要权威参数清单 | `auto_pwa_validate_config`（`deep: true`） | `validate_add`（那只是单态预检） |
| 加/挂一个态 | `auto_pwa_validate_add` → `auto_pwa_edit_config` | 直接手改 YAML（允许，但跑前必过门禁） |
| 写 trans 耦合关系（C/CG） | `auto_pwa_trans_suggest` | 手算后硬猜；它只给比值，不替你选链 |
| 删一个态 | `auto_pwa_remove_resonance` | `edit_config` |
| 从零起草配置 | `auto_pwa_init_config` | 手写 YAML |
| 查 PDG 有没有这个态 | `auto_pwa_lookup` | — |
| 确认某 J^P 物理可达 | `auto_pwa_decay_check` / `auto_pwa_jpc_check` | 凭经验判断 |
| 提交一次正式拟合 | `auto_pwa_run_fit` | 把 `try_candidates` 当正式拟合（它只做候选筛选；promote 后仍用 `run_fit`） |
| 选在哪跑（CPU/GPU/集群） | `auto_pwa_run_fit` 的 `target`；不确定先 `preflight: true` | bash 里的 `nvidia-smi`/`which sbatch`（那是沙箱，不是宿主） |
| 查拟合跑完没 | 收到通知后 `auto_pwa_fit_status` | 反复轮询 `job_output` |
| 判断拟合好坏 | `auto_pwa_evaluate` → `auto_pwa_diagnose` | 只看 NLL |
| 看某个波的形状 | `auto_pwa_root_view` / `auto_pwa_wave_view` | `evaluate`（那是整体指标） |
| 跑一轮迭代 | `auto_pwa_run_fit` → `evaluate`/`diagnose` → `note`；`loop_next` 只判收敛 | 只用手动 iter-000 + 不建 goal |
| 并行试多个候选再裁决 | `auto_pwa_try_candidates` → `auto_pwa_compare` | 连续多轮 `run_fit` |
| 记录本轮结论 | `auto_pwa_note` | 自己写 md |
| 4 体拓扑/候选/剪枝的尝试矩阵 | `auto_pwa_chain_matrix`（advisory） | 只靠记忆说“都试过了” |
| 查历史 / 能否复现 | `auto_pwa_history`（结论）/ `auto_pwa_git_log`（配置与 commit） | — |
| 遇到已知失败模式 / 想查经验 | `auto_pwa_knowledge`（playbook/card，**建议不覆盖门禁**） | 把经验当命令；反复试错 |
| 迭代结束想记住本分析经验 | `auto_pwa_remember`（analysis-scope draft + watch 规则；**必须写 evidence**） | 写通用级/跨分析结论；无 evidence 的记忆 |

**trans 关系工具（通用）**：`auto_pwa_trans_suggest` 接受任意 `chains`（每条链给 `mother -> d1 + d2` 的 `steps`）和 `particles`（每个态的 `I/I3/C`），按同位旋 CG 算出 target/base 的耦合比值，并给可直接粘贴的 `Constraints.trans` 条目。它不绑定 J/ψ→η′3π，也不替你猜链名；缺 I/I3 时会明确报 `missing-isospin`。C 只做逐顶点检查（`cStatus`），**不参与比值符号**；daughter 顺序/相位约定不同时，先按输出值拟合，再用 ΔNLL 检查 ±1。


## 2. 加共振态的标准流程（强约束链）


0. **先算 J^PC，再枚举候选（顺序不能反）**：
   1) `auto_pwa_jpc_check` 拿到该中间态**允许的 J^PC 全集**（含 C；这是硬约束，不是建议）；
   2) 对**每一个**允许的 J^P，用 `auto_pwa_lookup({jp:{j,p}, massRange:[阈值, 上限]})` 列出 PDG 态——**不要用 `decayTo` 当过滤器**（衰变块是多重态级、不完整，见 KB `pdg-decay-block-incomplete`）；
   3) `auto_pwa_suggest` 只用来给这张表按 pull 峰对齐排序：**pull 上没有峰 ≠ 这个 J^P 可以跳过**；
   4) 每次决策从这张 "J^P × PDG 候选" 表里选，并写清"选这一行的依据、其它 J^P 行为什么先不做"（阈值/角动量/P DG 质量窗口）。
1. `auto_pwa_config_view`：读 config 的只读 JSON 视图（Particles/链/衰变步/Constraints/校验结果/PDG 交叉引用）。config.yml 是唯一源头；视图只读，要改走 `auto_pwa_edit_config`（或直接编辑 yml，见 §5.3）。
2. `auto_pwa_jpc_check`：查目标中间态**两顶点 J^PC**——衰变顶点（R→d1+d2 允许的 J^PC 全集）∩ 产生顶点（A→R+B 的 J^P + C 守恒要求）。**只写交集里的 J^PC**；被 C 拦截的波会明确标出。**执行门与它同源**（共享 `analyzeIntermediateJPC`），看到的就是会被强制执行的。
3. `auto_pwa_decay_check`：确认目标 J^P 物理可达（角动量+宇称守恒，maxL 截断）。**不可达的 J^P 程序会拒绝**（jp-not-allowed）。
4. `auto_pwa_lookup`：确认候选在 PDG 表里，查它的 J^P、C、质量、宽度。
5. `auto_pwa_validate_add`：程序验证 PDG 依据 / JPC 一致 / 运动学阈值 / 重复 / 参数结构 / float 结构 / **衰变顶点 J^P（规则 10）** / **C 守恒（规则 11）** / **全同选择定则（规则 12）**。**errors 非空时禁止继续**；warnings 是风险提示，模型判断。
6. `auto_pwa_edit_config`：程序改 YAML + **写前总闸**（对最终 config 全文跑结构校验 validateConfig + 交叉引用，errors 非空拒绝写）+ 原子写（自动备份 .bak）。
7. `auto_pwa_validate_config`：**跑前门禁预览**（可喂文件或 YAML 文本，秒回、无 GPU）——结构/交叉引用/两顶点 J^PC/C/阈值/PDG/预算逐项回报；`deep: true`（给路径时默认）再跑 ctpwa `--validate-only`，给出权威自由参数清单与振幅数。
8. `auto_pwa_run_fit` + `auto_pwa_fit_status`：提交拟合（**提交前自动再跑一次门禁，errors 非空直接拒绝提交**）、轮询结果。

## 2.2 删除共振态（显著性剪枝，与"加"对称）


模型太满时必须能删；标准做法是删掉某个态再看 **ΔNLL + ΔAIC/ΔBIC + 份额/误差 + 边界/简并**（ΔNLL 不显著只是证据之一，不是唯一判据，也不是“ΔNLL>3 就必须保留”）。

- **`auto_pwa_remove_resonance`**：独立删除工具（`removals: [{name, chain?, jpGroup?, dropDefinition?}]`）。先 dry-run 校验（存在性/作用域/删除后交叉引用）→ 结构化摘除 → 全 config 写前总闸 → 原子写（自动 `.bak`）。errors 非空绝不写。
- **语义（重要）**：删除是**按名摘除**，`[J,P]` 组**即使变空也保留**——因为组顺序决定振幅块索引，`Constraints.trans` 引用的是索引（删组会让后面全部错位）。`Resonances.<name>` 定义只在**已无任何组引用**时删除；`dropDefinition: false` 保留参数以便再挂回。只会影响指定 `chain`/`jpGroup` 的那一处（共轭链可以只删一边）。
- **迭代内删除**：主路径直接 `auto_pwa_remove_resonance` 后 `run_fit`。
- **并行显著性试探**：`auto_pwa_try_candidates` 也接受 `removals`（每个删除候选一个 trial），跑完用 `auto_pwa_compare` 看 ΔNLL——显著变差 **且** BIC 变差 ⇒ 倾向保留；变化在阈值内 **且** BIC 不变差 ⇒ 倾向删；**两者冲突（如 ΔNLL>3 但 ΔBIC<0）⇒ 标 `conflict` 并记录，不要用单一阈值拍板**（见 KB `four-body-pruning-combination`）。
- **何时删**：优先看 `auto_pwa_diagnose` 的份额 < 2σ、参数撞 `free_range` 边界、或强简并（|ρ|>0.8）；ΔNLL/BIC 只作确认。删完必须重拟合，并把全部证据写进 note/矩阵。

## 4. float（共振态参数是否自由）决策策略


- **首轮（模型还没稳定）：所有共振态的 mass/width 固定**，只拟合耦合。首轮 float 会让质量/宽度吸收缺失的波/拓扑，ΔNLL 也难解释。
- **新加入的共振态**：首轮同样固定。等模型稳定后，只有 `auto_pwa_diagnose`/拟合显示质量 pull > 2σ 或参数撞 `free_range` 边界，才在下一轮**一次放开一个**质量（必要时再放宽度）。
- **宽态**（Γ > 0.2 GeV）或**接近运动学阈值**：首轮仍固定；不要用 float 宽度掩盖缺失的波。确实需要时，先质量、后宽度，并逐状态做 ΔNLL 归因。
- **拟合后参数撞边界**（float 值贴住 `free_range` 端点）：下一轮要么放宽区间，要么考虑这个态没被数据支持，删除。
- **窄共振、PDG 测定良好的态**（宽度 ≲ 50 MeV，如 φ(1020)）：固定；通常没有 float 的理由。
- **ONE 相空间项**：参数固定（不参与振幅，float 无意义）。
- **ONE 是逃生舱，不是默认填充**：插件/ctpwa 不对 ONE 做 PDG 依据与 C 守恒检查，所以它很容易让一个本该被 C 禁戒的组看起来“干净”。只在**确实没有 PDG 态、且该组 C 允许**时用 ONE；不要为了填满 `[J,P]` 组或 7/7 拓扑而加 ONE。空组本身不是错误（整体振幅非零即可），NR 份额高时先找缺失的共振态/Topology，不要用 NR 吸收高 mass 结构。每个 ONE 都要在 note 里写物理理由（哪个相空间波、为什么 C 允许）。
- `auto_pwa_validate_add` 默认 `floatPolicy='fixed'`，只给“首轮固定”的建议；需要具体 free/freeRange 时显式 `floatPolicy='tune'`。结构必须合法。

## 5. 迭代文件夹与拟合执行规则


- 迭代目录：`<分析目录>/iterations/iter-N/`，每轮完整自包含：`config.yml`、`fit.py`（当轮**脚本快照**，默认来自 `<分析目录>/scripts/fit/aifit.py`）、`scripts.json`（脚本 pin：id/source/md5）、`results/`。
- **不要**从其他分析目录/旧迭代抄 fit.py 或 config 写法——`iter_start` 默认**继承基线的 fit.py 快照**；新分析首次会自动把插件自带 aifit 复制到 `<分析目录>/scripts/fit/aifit.py`（库，可微调）。要换脚本就显式传 `fitScriptPath: fit/<name>`（或绝对路径）；脚本一变，旧/新结果的 NLL 不可直接比 ΔNLL。
- 脚本库的 helper 放 `<分析目录>/scripts/lib/`（aifit 依赖的 `pwa_optimizer.py` 首次会自动 seed）；`iter_start` 把 helper 一并快照到迭代目录，`scripts.json` 记 md5。改了 helper 同样属于"换脚本"：开新轮显式选择并重拟合基线，不要与旧结果直接比 ΔNLL。
- **人读 PDF**：`scripts/plot/plot.py` 首次自动 seed 为 ctpwa 官方 `plot.py`（可微调），每轮快照成 `iter-N/plot.py`；`auto_pwa_evaluate` 末尾会运行它，把 `results/weight_best.root` 画成 `results/results_plot.pdf`，供人快速检查这一轮。它只是人读图，不参与 `chi2/ndf`、pull、ΔNLL 或收敛判据。
- **config 位置与变体**：`ctpwa.analysis()` 从**当前工作目录**读 config.yml，但驱动脚本支持 `--config <path>`（`auto_pwa_run_fit` 的 `config` 参数会自动补上，SLURM 与本地一致），所以变体实验（`variant_broad.yml` 等）可以放在同一迭代目录里直接拟合，不必再复制成 config.yml。Data 段仍建议绝对路径。
- 拟合程序：`<ctpwa env>/bin/python fit.py`，需要 LD_LIBRARY_PATH 含 ROOT lib + CUDA lib64 + torch/lib。**ctpwa 仅支持 GPU**（CPU 后端未实现）——本机无 GPU 时 `auto_pwa_run_fit` 走 **SLURM**：`sbatch --chdir=<iterDir> <iterDir>/job.sh [参数]`、登录节点轮询（PENDING 会显示队列原因）、跑完唤醒；**环境和资源在 job.sh 里配**（见 §5.1）。只有本机既无 CUDA 也无 SLURM 才立即失败并给诊断。
- **AI 优先驱动 `aifit.py`**（库模板 `scripts/fit/aifit.py`；默认每轮快照为 `fit.py`）：同一引擎、零改动，但输出 `results/fit.json`——每 run NLL/正定性、**best 参数±误差与撞边界标记**、分波贡献（config 有 `phsp_truth` 时）、结构化错误码（config-error/no-gpu/fit-failed）。`auto_pwa_fit_status` 自动优先读 fit.json；`--validate-only` 可无 GPU 快速校验 config（DecayInfo），日常用 `auto_pwa_validate_config` 即可（`deep: true` 走的就是它；顺带打印权威参数清单/顺序/振幅数，续算按名字对齐初值时用它，无需 CUDA）。短拟合：`PWA_AIFIT_RUNS=1 PWA_AIFIT_MAX_ITER=500`（多候选并行的基础）。
- fit.py 默认 10 个随机初值各跑到收敛（最高 10000 次 LBFGS 迭代），输出到 `results/`：`nll_history.txt`（每次运行一段）、`parameters.txt`、`optimization_summary.txt`（最佳 NLL/正定性/分支比）、`weight_best.root`。
- 拟合是**长任务**（10–30 分钟级）：`auto_pwa_run_fit` 返回 jobId 并立即结束本步——拟合作为**当前会话拥有的后台任务**运行。**完成时 DSH 自动唤醒本会话**（通知形如 `background job ctpwa-N finished`，直接开一个新回合）。所以：**不要**循环 `job_output`/`job_list` 空转，也不要等；收到通知（或自动续回合）后用 `auto_pwa_fit_status` 取结果。

### 5.1 执行目标：门禁是强制项，怎么跑由 AI 决定

`auto_pwa_run_fit` 只强制一件事：**先审查 config.yml**（跑前门禁，errors 非空拒绝提交）。之后**在哪跑、怎么跑**由 AI 每次决定：

| target | 在哪跑 | 什么时候用 | 代价 |
|---|---|---|---|
| `auto`（省略时） | 宿主探测：有 GPU → `gpu`；没 GPU 且没 slurm → `cpu`；**有 slurm 没 GPU 时拒绝替你选** | 默认 | — |
| `cpu` | 本机 `python fit.py`，`CTPWA_DEVICE=cpu` | **低统计量 / 冒烟 / 候选筛选**（几百到几千事例） | 慢 20~60×；默认 30 分钟超时 |
| `gpu` | 本机 CUDA，`CTPWA_DEVICE=cuda` | 本机有卡时的正式拟合 | 显存/卡被占会失败（不会静默回退 CPU） |
| `slurm` | 集群：`sbatch` 你的 `job.sh` | 高统计量正式拟合 | 排队（`fit_status` 会显示 PENDING 原因） |
| `runScript` | 你写的任意启动脚本（bash，iterDir 里） | 需要完全自定义（sbatch --wait / srun / 特殊环境） | 插件只负责门禁+等待+唤醒 |

**CPU 的定位（ctpwa 0.3.19+ 有 CPU 后端）**
- 适合：`--runs 1 --max-iter 500` 的冒烟、低统计量数据、候选 ΔNLL 粗筛（两后端 NLL 差 ~1e-11，**ΔNLL 可比**）。
- 不适合：完整 10-run 拟合、大统计量——登录节点是共享的，插件对 `cpu` 默认 30 分钟超时（需要更久显式传 `timeoutMin`）。
- CPU 上个别 Hessian 块未移植时，驱动会降级为"参数误差/相关矩阵不可用"（`fit.json` 里 `warnings` 有 `hessian-unavailable`），拟合结果本身有效。
- **CPU 上没有分波份额**：ctpwa 的 `getFitFractions` 入口仍要求 CUDA 张量（CPU 构建也会 TORCH_CHECK 失败），所以 `fit.json` 的 `fitFractions` 为 null 且 warnings 会说明；要看份额用 `gpu`/`slurm`。
- **登录节点上 `auto` 不会替你选**：无 GPU 但有 `sbatch` 时直接报错，要求显式 `target:"cpu"` 或 `"slurm"`；长期只跑集群的部署可以设 `PWA_FIT_TARGET=slurm` 一次。

**`runScript` 的契约**（给 AI 最大自由，但仍能唤醒）
```bash
#!/bin/bash
# 必须是前台阻塞到拟合结束；stdout/stderr 都会进 <iterDir>/fit.log
python -u fit.py "$@"               # 本机
# 或： sbatch --wait job.sh "$@"    # 集群（不能只 sbatch，否则立刻"完成"）
```
- 放在 `<iterDir>/run.sh`，`run_fit({ iterDir, runScript: "run.sh", scriptArgs: [...] })`；相对路径按 iterDir 解析。
- 插件用 bash 在 iterDir 里执行它，**仍注册为 DSH 后台任务** → 跑完自动唤醒 `/ fit_status` 照常可用。
- 代价：走 `sbatch --wait` 时插件看不到 PENDING/排队原因，也没有 `.slurm-jobs.json` 恢复——要这些就用 `target:"slurm"`。

**`target:"slurm"` 的 job.sh**（一份模板，V100 默认，A100 改 ★ 三行）
1. `jobScript: "auto"`（或省略）—— 插件把 `scripts/slurm-job.sh` 装成 `<iterDir>/job.sh`；`iter_start` 会继承到下一轮。
2. 自己写/改 `<iterDir>/job.sh`。模板 Part 1 每个 `#SBATCH` 都注明作用，末尾有卡型对照表。

job.sh 的三条硬契约（违反会静默出错）：

| # | 契约 | 违反的后果 |
|---|---|---|
| 1 | **不写 `cd`、不写死 iter 路径**——工作目录由插件 `sbatch --chdir=<iterDir>` 设定 | 同一份脚本要给 `_trials/<候选>/` 复用；写死路径会让所有候选写进同一个 `results/` |
| 2 | 日志必须落到 **`fit.log`**（`#SBATCH --output=fit.log`，相对路径） | 插件与 `auto_pwa_fit_status` 靠它读进度和结果 |
| 3 | fit.py 的参数用 **`"$@"`** 透传 | `--runs/--max-iter/--warm/--config` 被吞掉 → 短拟合变全拟合 |

**goal 与等待（为什么作业跑着时不会一直唤醒你）**
- DSH 的 goal 轮次是"agent 一空闲就开新一轮"，**不看后台作业**。所以"交完作业结束回合"会被 goal 立刻再唤醒一轮，而作业可能还在排队——白白空转。
- 插件在作业运行期间会**临时 disarm 你的 goal**（只停自动续轮，objective/phase/revision 不动），最后一个作业结束时**自动 resume**；唤醒只来自作业完成通知。看到"作业在跑但没新回合"是正常的，**不要**轮询，等通知。
- 如果你确实想在等作业时继续做别的事（下一个 iter、候选、别的分析），设 `PWA_GOAL_PARK=off` 恢复旧的自动续轮行为，并自己控制节奏。

**排队、失败与取消**
- `fit_status` 的 `进度:` 显示 `[slurm] PENDING (Resources)` = **在排队，不是在跑**。等太久就改 job.sh 的分区/卡数（A100→V100 最快），先 `scancel <sbatch>` 再重交；不要对同一配置反复重交。
- 失败先看 `fit.log` 最后 20 行：`ModuleNotFoundError`/`CUDA error`/`libXXX.so` 是环境问题 → 改 job.sh / 换 target；`config-error` 才是 config 问题。
- **取消默认不 scancel**：`job_kill` 或 harness 重启只取消 DSH 的等待，集群作业继续跑；要真停用 `scancel <sbatch>`（`fit_status` 里有号）。
- **harness 重启后**：`fit_status({ jobId, iterDir })` 用 `<iterations>/.slurm-jobs.json` + `squeue`/`sacct` 恢复；cpu/gpu/script 目标没有 registry，重启后直接看 `results/` 与 `fit.log`。

- **只有"提交成功"才可能被唤醒**：被跑前门禁拒绝时没有任务，也就没有通知（按返回的 errors 改配置）。

## 7. 注意


- **搜索与归因分开，固定 base 做控制变量**：
  - 归因/删除审计：固定 base，一次只动一个变量，用 ΔNLL/AIC/BIC；
  - 搜索：固定 `baseIterDir`（实验基座），用 `auto_pwa_try_candidates` 并行 2–5 个候选（`_trials`），`auto_pwa_compare` 选优，只把最优者 promote 成正式 iter；
  - 搜索 iter 必须相对它的 base 有 config diff；baseline/rollback 例外；无 diff 的 refit/audit 只写 `ATTEMPTS`/note，不算搜索轮、不计入到 6/6 的轮数；
  - 不要一次性把多个新态**正式**加进 config；候选批次 trial 允许且优先于连续多轮 `run_fit`；
  - 1+3/2+2 的取舍看固定 base 的组合增量，不用 1+3-only 或单次 trial 的 ΔNLL 单独否决。
- **不要翻其他项目/旧迭代文件夹**来"学习"或"找依据"——init_config.yml 与 `auto_pwa_config_view` 就是全部依据（§0）。
- 目标目录不确定时**只问一次**，然后按答案开跑；不要再做一轮文件夹考古才回来确认。
- 拟合环境问题（GPU 等）按 `auto_pwa_run_fit` 的诊断处理或问用户，不要自己手动探测（§0）。
- **`writeResult` 段错误**（日志里有 `fatal error: module map file '../include/ROOT.modulemap' not found`，栈顶是 `TFile::Close → WriteStreamerInfo`）：这是 ROOT 的 libCore 被 `.so.6.40` 符号链接加载、安装前缀算错导致 Cling 初始化崩，**不是拟合失败**。`scripts/aifit.py` 的 `preload_root_core()` 已自带自愈（真实文件名 `libCore.so` 先入进程）；看到这个症状先确认 aifit 是带该函数的版本，**别重跑拟合、别换配置**。
- 沙箱里没有 `/dev/nvidia*`，harness 自己 spawn 的拟合只能 CPU；要 GPU 就把拟合（或整个 A/B driver）放到 `gpu_run` 里跑。
- **NLL 是很大的正值（几万）& χ²/ndf 上千** ≠ 数值 bug，先查**空链**：某条 DecayChain 的末级 [J,P] 组一个成员都没有 → 该链 0 个分波，模型退化成剩下几条链。跑前门禁会报 `empty-chain`。修法：给每条链种一个 NR（`model: ONE`）或 PDG 态再拟合（实测同一份 config：两条空链时 NLL=+25045，补 NR 后 NLL=−247）。
- 所有工具输出都是规范 JSON；模型负责科学判断，工具负责确定性执行。

## 延伸阅读（按需加载，别一次全读）

- `skill auto-pwa-iter` —— 迭代主循环/状态机、harness 自主、本地 git、跑前门禁、拟合质量判断（**跑迭代时读**）
- `skill auto-pwa-pdg` —— PDG 依据/本地登记/`reference`/线形惯例/名称与 pdgid（**加态前读**）
- `skill auto-pwa-jpc` —— 两顶点 J^PC、衰变顶点门禁、C 守恒、阈值、maxL（**起草新链/加态前读**）
- `debug-auto-pwa` —— 插件本地安装与调试（开发者用）

## 全部工具索引（27）

`auto_pwa_lookup` · `auto_pwa_decay_check` · `auto_pwa_jpc_check` · `auto_pwa_init_config` · `auto_pwa_config_view` · `auto_pwa_validate_config` · `auto_pwa_suggest` · `auto_pwa_validate_add` · `auto_pwa_trans_suggest` · `auto_pwa_edit_config` · `auto_pwa_remove_resonance` · `auto_pwa_iter_start` · `auto_pwa_note` · `auto_pwa_git_log` · `auto_pwa_history` · `auto_pwa_evaluate` · `auto_pwa_diagnose` · `auto_pwa_root_view` · `auto_pwa_wave_view` · `auto_pwa_run_fit` · `auto_pwa_fit_status` · `auto_pwa_try_candidates` · `auto_pwa_compare` · `auto_pwa_loop_next` · `auto_pwa_knowledge` · `auto_pwa_remember`
