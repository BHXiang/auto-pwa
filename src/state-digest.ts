/**
 * state-digest：把"当前状态"渲染成一小段**代码生成**的注入文本。
 *
 * 用途：作为 DSH 的 runtime context（`ctx.systemPrompt.context`）每轮自动注入，
 * 让模型不必（也不能）自己"记"当前基线、否决清单与未决预测。
 *
 * 设计约束（来自 docs/memory-system-design-and-eval.md §7.5 与 §8.2 实测）：
 *   - **不是**"读最后一条记录"：比对基线由 `modelBaselineFold` 折叠得到，并且当
 *     naive 的"取最新一轮"会答错时**显式点出来**（实测 28/31 个 round 会答错）；
 *   - 注入体积必须小（实测全量日记 4.7k–6.9k tokens → 摘要 ~100–200 tokens）；
 *   - 纯函数、无 I/O：便于单测，也保证 sync provider 不会抛。
 */
import { modelBaselineFold, naiveAnswers, parseTouchEvents, type TouchOp } from './memory-fold.js'
import { normKey as normKeyShared } from './name-key.js'
import { renderAttemptsBlock, summarizeAttempts, type AttemptRecord } from './attempt-log.js'
import type { IterationRecord } from './report.js'

export interface DigestLoopState {
  phase?: string
  iter?: number
  lastEval?: { nll?: number | null; maxPull?: number | null } | null
  pendingPrediction?: { hypothesis?: string } | null
}

export interface DigestInput {
  analysisRoot: string
  records: IterationRecord[]
  loopState?: DigestLoopState
  /** 最近一轮的 run-to-run NLL 极差（"ΔNLL 小于它不可信"），可选。 */
  noise?: { iter: number; nRuns: number; spread: number }
  /**
   * 尝试账本（ATTEMPTS.jsonl）。只用来渲染"试过但没结论"那一块：
   * 决策账本记的是"做了什么决定"，这里记的是"试过什么、为什么没成"。
   * 不传就不渲染（老分析目录没有这个文件也必须是合法状态）。
   */
  attempts?: AttemptRecord[]
  /**
   * 名字级"已触碰的态"索引。**默认开启**（`false` 才关）。
   *
   * 依据（对照实测 §8.5.1，k=3 干净子集）：加上它以后 tried-before 从 **26.7% → 99.0%**、
   * `pass^3` 从 54.7% → **98.4%**，代价只有 +36% 注入（344 vs 253 tokens，仍是全量日记的
   * 0.27×）。关掉它等于主动放弃名字级召回——那是判定类问题里的大头。
   */
  includeTriedIndex?: boolean
}

const cut = (s: string, n: number): string => (s.length <= n ? s : `${s.slice(0, n - 1)}…`)

/**
 * 渲染注入文本。没有日记 → 返回空串（"不注入"必须是一个合法结果，
 * 否则插件在无关工作区里会污染每一轮上下文）。
 */
export function buildStateDigest(input: DigestInput): string {
  const { analysisRoot, records } = input
  if (records.length === 0) return ''
  const sorted = [...records].sort((a, b) => a.iter - b.iter)
  const last = sorted[sorted.length - 1]!
  const withNll = sorted.filter((r) => typeof r.nll === 'number')
  const lastNll = withNll[withNll.length - 1]
  const bestNll = withNll.reduce<IterationRecord | undefined>(
    (best, r) => (best === undefined || (r.nll as number) < (best.nll as number) ? r : best),
    undefined,
  )
  const fold = modelBaselineFold(sorted)
  const naive = naiveAnswers(sorted)
  const rejected = sorted.filter((r) =>
    r.decision === 'rejected' ||
    r.kind === 'removed' ||
    /回退|回滚|被拒|否决|被否|不采纳|reject|revert|rollback|not retained|discard/i.test(r.title),
  )

  const pad = (n: number): string => String(n).padStart(3, '0')
  const lines: string[] = ['<system-reminder>', 'auto-pwa 当前状态（代码生成，非模型记忆；据此决策，不要凭印象）']
  lines.push(`分析目录: ${analysisRoot}`)
  lines.push(`最近一轮: iter-${pad(last.iter)} [${last.kind}] ${cut(last.title, 80)}`)
  // 结构化回退（auto_pwa_note 的 decision=rejected / rollbackTo）优先于 default-last：
  // 否则被审计否决的 promote 会继续当 base，下一轮在错误地基上“补全多重态”。
  const proseRb = /(?:revert|rollback|回退|回滚)\D{0,20}iter-(\d+)/i.exec(last.nextPlan ?? '')
  const rollbackTarget = last.rollbackTo ?? (last.decision === 'rejected' ? fold.baseIter ?? undefined : undefined) ??
    (proseRb !== null ? Number(proseRb[1]) : undefined)
  if (last.decision === 'rejected' || last.rollbackTo !== undefined || proseRb !== null) {
    const tgt = rollbackTarget !== undefined ? `iter-${pad(rollbackTarget)}` : '（未写 rollbackTo）'
    lines.push(`⚠ 上轮审计否决了 promote：建议回退到 ${tgt}。下一轮 base 用 ${tgt} 的 config——磁盘上的 init_config 可能仍含被否决的态。`)
  }
  if (rollbackTarget !== undefined) {
    lines.push(`ΔNLL 比对基线（回退后）: iter-${pad(rollbackTarget)}（由 decision=rejected / rollbackTo 指定）`)
  } else if (fold.baseIter !== null) {
    const disagree =
      naive.maxIter !== null && naive.maxIter !== fold.baseIter
        ? ` ⚠️ 最后一条记录是 iter-${pad(naive.maxIter)}——"取最新一轮"会答错`
        : ''
    // `default` = 日记里没有任何基线声明，按"上一轮"兜底。必须**显式标注**是兜底，
    // 否则模型会把它当成一条有证据的结论（实测 3/3 个盲跑都属于这一类）。
    const how = fold.confidence === 'default' ? '，默认：上一轮，无显式声明' : ''
    lines.push(`ΔNLL 比对基线: iter-${pad(fold.baseIter)}（fold rule=${fold.rule ?? 'n/a'}, confidence=${fold.confidence}${how}）${disagree}`)
  } else {
    lines.push('ΔNLL 比对基线: 未知（日记里没有基线声明）——先确认基线再比 ΔNLL')
  }
  if (lastNll !== undefined) {
    const d = typeof lastNll.deltaNll === 'number' ? ` ΔNLL=${lastNll.deltaNll > 0 ? '+' : ''}${lastNll.deltaNll.toFixed(2)}` : ''
    lines.push(`最后带 NLL **字段**的记录: iter-${pad(lastNll.iter)} NLL=${(lastNll.nll as number).toFixed(2)}${d}`)
  }
  // 字段为空但结论里写了数字（实测 chicj2KKeta iter-016：字段 null、文本 -3954.88）
  // → 单独提示并标明来源，避免 fold/噪声判据误用，也提醒补结构化字段。
  if (typeof last.nll !== 'number' && last.conclusion !== undefined) {
    const m = /NLL\s*[=＝]\s*(-?\d+(?:\.\d+)?)/.exec(last.conclusion)
    if (m !== null) {
      lines.push(`⚠️ 最近一轮的 NLL 只在结论文本里（${m[1]}），字段为空——建议 auto_pwa_note 写结构化 nll（否则 fold/噪声判据都用不上这个数）`)
    }
  }
  if (bestNll !== undefined && bestNll.iter !== lastNll?.iter) {
    lines.push(`NLL 最低的一轮: iter-${pad(bestNll.iter)} NLL=${(bestNll.nll as number).toFixed(2)}（≠ 比对基线时不要混用两个数）`)
  }
  if (rejected.length > 0) {
    const tail = rejected.slice(-5).map((r) => {
      const d = typeof r.deltaNll === 'number' ? `(${r.deltaNll > 0 ? '+' : ''}${r.deltaNll.toFixed(1)})` : ''
      return `iter-${pad(r.iter)} ${cut(r.title, 34)}${d}`
    })
    lines.push(`已否决/回退（共 ${rejected.length}，最近 5）: ${tail.join('；')}`)
  }
  if (input.loopState?.pendingPrediction != null) {
    const h = input.loopState.pendingPrediction.hypothesis
    lines.push(`未决预测: ${h === undefined ? '（本轮提交的预测尚未验证）' : cut(h, 90)}`)
  }
  if (input.loopState?.phase !== undefined) lines.push(`循环阶段: ${input.loopState.phase}${input.loopState.iter === undefined ? '' : `（iter-${pad(input.loopState.iter)}）`}`)
  else lines.push('轨迹提示: 主路径是 run_fit（门禁+提交）→ evaluate/diagnose → note；loop_next 只判收敛，不是控制器。不要用 bash 跑 fit。')
  if (input.noise !== undefined && input.noise.spread > 0) {
    lines.push(
      `噪声地板: iter-${pad(input.noise.iter)} 的 ${input.noise.nRuns} 个随机初值 NLL 极差=${input.noise.spread.toFixed(0)}；|ΔNLL| 远小于它时**不可信**（要 warm start + 多次重复）`,
    )
  }
  if (input.includeTriedIndex !== false) {
    // 名字级索引。**只陈述证据，不断言结论**：
    // 实测发现"被回退到上一轮"撤销的态不会留下 `-=` 记录（X2200/X2450/N1440/X2300_2m…），
    // 所以 "+=" 侧**不代表仍在模型中**——若写成"仍在模型中"就是往上下文里注入错误陈述，
    // 比指标偏差更危险（模型会因此不再尝试某个其实已被否的态）。
    // **记法变体要合并**：`K2*_1430` / `K2_1430` / `K2(1430)` 是同一个态的不同写法。
    // 依据：alias 探针实测 driver 会在两种写法间混淆（docs §8.5.1b 的残余错题之一就是它）。
    // 合并后取**最近一次出现的写法**作为显示名，其余写成别名。
    const normKey = (x: string): string => normKeyShared(x)
    const groups = new Map<string, { display: string; aliases: Set<string>; op: TouchOp; iter: number }>()
    for (const rec of sorted) {
      for (const e of parseTouchEvents(rec)) {
        const k = normKey(e.name)
        const g = groups.get(k)
        if (g === undefined) {
          groups.set(k, { display: e.name, aliases: new Set([e.name]), op: e.op, iter: e.iter })
        } else {
          g.aliases.add(e.name)
          if (e.iter >= g.iter) {
            g.display = e.name
            g.op = e.op
            g.iter = e.iter
          }
        }
      }
    }
    const added: string[] = []
    const removed: string[] = []
    for (const [, g] of [...groups.entries()].sort((a, b) => a[1].iter - b[1].iter)) {
      const others = [...g.aliases].filter((x) => x !== g.display)
      const tag = `${g.display}${others.length > 0 ? `(= ${others.join(' / ')})` : ''}(i${g.iter})`
      if (g.op === 'add') added.push(tag)
      else removed.push(tag)
    }
    const join = (xs: string[]): string => {
      const s2 = xs.join(' ')
      return s2.length <= 460 ? s2 : `${s2.slice(0, 459)}…（共 ${xs.length} 个）`
    }
    lines.push('已触碰的态索引（只用于回答"试过没有"；+= 侧**不代表**仍在模型中）:')
    if (added.length > 0) lines.push(`  += 过（${added.length}）: ${join(added)}`)
    if (removed.length > 0) lines.push(`  -= 过（${removed.length}）: ${join(removed)}`)
    // 没有任何事件时不输出这一块（避免给每一轮都塞一句噪音）
    if (added.length === 0 && removed.length === 0) lines.pop()
  }
  if (input.attempts !== undefined && input.attempts.length > 0) {
    const block = renderAttemptsBlock(summarizeAttempts(input.attempts), 220)
    if (block !== '') lines.push(block)
  }
  if (last.nextPlan !== undefined && last.nextPlan.trim() !== '') lines.push(`上轮计划: ${cut(last.nextPlan, 120)}`)
  lines.push('</system-reminder>')
  return lines.join('\n')
}
