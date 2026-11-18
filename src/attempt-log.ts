/**
 * attempt-log：**尝试**的账本（与"决策"账本 SUMMARY.jsonl 分开）。
 *
 * 为什么不能塞进 SUMMARY.jsonl：
 *   1. 粒度不同。一次决策（note）对应 N 次尝试（trial / diag / 删除审计）。
 *      实测三个盲跑：26 条决策记录 vs 159 次拟合（`docs/attempt-accounting.md`）。
 *   2. 状态语义不同。SUMMARY 决定"当前基线是哪轮、NLL 最低是哪轮"；一次失败的
 *      trial 绝不能参与这些判断（它可能 NLL=+28316）。分文件 → fold 天然看不见它，
 *      不需要在每个消费点加过滤。
 *   3. 失败轮不落账是有实测代价的：P2 的 iter-002/003/004（NLL 崩到 +28316/+15199/+8951）
 *      与 P3 的 iter-003/004 在 SUMMARY 里**根本没有记录**（26 轮缺 5 轮），
 *      于是"试过但没用"这类知识永远进不了检索与总结。
 *
 * 一行一次尝试，append-only，允许同一 (iter, op, candidate) 只记一次（去重）。
 * 这里刻意**不**做模型调用：全部是纯函数 + 薄 I/O。
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AffectedDist } from './eval-diff.js'

/** 一次尝试的结果。`diagnostic` = 有数但只是探路（不进最终模型）。 */
export type AttemptOutcome = 'kept' | 'rejected' | 'failed' | 'diagnostic'

export interface AttemptRecord {
  /** 属于哪一轮（对应 iter-N 的 N）。 */
  iter: number
  /** 动作：add / remove / float / topology / lineshape / refit。 */
  op: string
  /** 被试探的对象：共振态名、拓扑 id、参数名。 */
  candidate: string
  /** 可选：挂在哪条链/哪个中间态上。 */
  intermediate?: string
  outcome: AttemptOutcome
  /** 为什么（一行，人读）。failed 建议写错误摘要。 */
  reason?: string
  nll?: number
  deltaNll?: number
  /** 拟合目录（相对 iterations/ 或绝对），便于回查。 */
  fitDir?: string
  /** 这次尝试花掉的拟合时间（秒）。 */
  costSec?: number
  /**
   * 是否真跑过 `evaluate`。
   *
   * 必须**显式**记录，不能用"affected 字段缺失"来表达："判断过不需要看"和"忘了看"
   * 对下游是两种完全不同的证据。写 claim 时，只有 `evaluated: true` 才能支撑
   * "它让某个分布变好了"；`false` 只能支撑"试过、NLL 不显著"。
   */
  evaluated?: boolean
  /** 逐分布的 delta（跑过 evaluate 才有）。由 eval-diff 从两份 evaluate.json 算出。 */
  affected?: AffectedDist[]
  /** 该次尝试的全局质量（最差分布 + maxPull + chi2/ndf）。 */
  quality?: { maxPull?: number; worstChi2Ndf?: number; worstDist?: string }
  /**
   * 是否发生在"基线变化之后"。用来区分两种重测：
   *   忘了（false/缺省） vs 基线变了值得重测（true）。
   * 这一位不写就分不清，会把合理重测误算成浪费。
   */
  baselineChanged?: boolean
  at?: string
}

const OUTCOMES: AttemptOutcome[] = ['kept', 'rejected', 'failed', 'diagnostic']

export const ATTEMPTS_FILENAME = 'ATTEMPTS.jsonl'

export class AttemptLog {
  readonly rootDir: string
  readonly path: string

  constructor(rootDir: string) {
    this.rootDir = rootDir
    this.path = join(rootDir, ATTEMPTS_FILENAME)
  }

  /** 同 (iter, op, candidate) 只记一次；返回 false 表示已存在（幂等）。 */
  append(record: AttemptRecord): boolean {
    const existing = this.readAll()
    const dup = existing.some((r) => r.iter === record.iter && r.op === record.op && r.candidate === record.candidate)
    if (dup) return false
    mkdirSync(this.rootDir, { recursive: true })
    const clean = sanitize(record)
    appendFileSync(this.path, `${JSON.stringify(clean)}\n`)
    return true
  }

  readAll(): AttemptRecord[] {
    if (!existsSync(this.path)) return []
    const out: AttemptRecord[] = []
    for (const line of readFileSync(this.path, 'utf8').split('\n')) {
      const t = line.trim()
      if (t === '') continue
      try {
        const r = JSON.parse(t) as AttemptRecord
        if (typeof r.iter === 'number' && typeof r.op === 'string' && typeof r.candidate === 'string') out.push(r)
      } catch {
        // 坏行跳过：账本不能因为一行写坏而整体不可用
      }
    }
    return out.sort((a, b) => (a.iter - b.iter) || a.op.localeCompare(b.op))
  }
}

/** 丢掉 undefined / 非法 outcome，保证写进去的每一行都能被读回。 */
function sanitize(r: AttemptRecord): AttemptRecord {
  const outcome: AttemptOutcome = OUTCOMES.includes(r.outcome) ? r.outcome : 'diagnostic'
  const out: AttemptRecord = {
    iter: r.iter,
    op: r.op,
    candidate: r.candidate,
    outcome,
    at: r.at ?? new Date().toISOString(),
  }
  if (r.intermediate !== undefined) out.intermediate = r.intermediate
  if (r.reason !== undefined) out.reason = r.reason
  if (typeof r.nll === 'number' && Number.isFinite(r.nll)) out.nll = r.nll
  if (typeof r.deltaNll === 'number' && Number.isFinite(r.deltaNll)) out.deltaNll = r.deltaNll
  if (r.fitDir !== undefined) out.fitDir = r.fitDir
  if (typeof r.costSec === 'number' && Number.isFinite(r.costSec)) out.costSec = r.costSec
  if (r.baselineChanged === true) out.baselineChanged = true
  if (r.evaluated !== undefined) out.evaluated = r.evaluated
  if (r.affected !== undefined && r.affected.length > 0) out.affected = r.affected
  if (r.quality !== undefined && Object.keys(r.quality).length > 0) out.quality = r.quality
  return out
}

export interface AttemptSummary {
  total: number
  byOutcome: Record<AttemptOutcome, number>
  /** rejected + failed = 花了拟合但没进模型。 */
  wasted: number
  /**
   * 重测：同一个 (op, candidate) 之前已经试过，且**没有**标 baselineChanged。
   * 这是记忆系统唯一能直接减少的那一部分（`N_repeat`）。
   */
  repeat: number
  /** 最近几条"试过但没结论"，给摘要注入用。 */
  lastFailures: AttemptRecord[]
  /** 所有非 kept 的候选名（去重，保持首次出现顺序）——用来回答"X 试过没有"。 */
  candidates: string[]
  /** 总拟合成本（秒），只统计写了 costSec 的。 */
  costSec: number
  /**
   * "值得看但没看"的尝试数：|ΔNLL| 超过阈值却没有 evaluate。
   * 这是账本的**自我告警**——不是错误，而是"这条证据只到 NLL 为止"。
   */
  unevaluatedSignificant: number
}

/**
 * 值得做 evaluate 的阈值（|ΔNLL|）。
 *
 * 不用正负号：**大幅变差同样有信息量**——"NLL 变差但形状变好"恰恰发生在 ΔNLL > 0 的
 * 尝试上。若规则写成"明显改善才 evaluate"，这类样本会被系统性筛掉。
 * 默认 10 是经验值；接入逐分析噪声地板后应替换为地板值。
 */
export const EVALUATE_DNLL_FLOOR = 10

/** 这条尝试"值不值得看形状"。`floor` 缺省用 EVALUATE_DNLL_FLOOR。 */
export function needsEvaluation(deltaNll: number | undefined, floor = EVALUATE_DNLL_FLOOR): boolean {
  return typeof deltaNll === 'number' && Math.abs(deltaNll) >= floor
}

export function summarizeAttempts(records: AttemptRecord[]): AttemptSummary {
  const byOutcome: Record<AttemptOutcome, number> = { kept: 0, rejected: 0, failed: 0, diagnostic: 0 }
  const seen = new Set<string>()
  let repeat = 0
  let costSec = 0
  let unevaluatedSignificant = 0
  const failures: AttemptRecord[] = []
  const candidates: string[] = []

  for (const r of records) {
    byOutcome[r.outcome] += 1
    if (typeof r.costSec === 'number') costSec += r.costSec
    const key = `${r.op}\u0000${r.candidate}`
    if (seen.has(key) && r.baselineChanged !== true) repeat += 1
    seen.add(key)
    if (r.outcome !== 'kept' && !candidates.includes(r.candidate)) candidates.push(r.candidate)
    if (r.outcome === 'rejected' || r.outcome === 'failed') failures.push(r)
    if (r.evaluated !== true && needsEvaluation(r.deltaNll)) unevaluatedSignificant += 1
  }

  return {
    total: records.length,
    byOutcome,
    wasted: byOutcome.rejected + byOutcome.failed,
    repeat,
    lastFailures: failures.slice(-3),
    candidates,
    unevaluatedSignificant,
    costSec,
  }
}

const cut = (s: string, n: number): string => (s.length <= n ? s : `${s.slice(0, n - 1)}…`)

/**
 * 渲染成摘要里的一小块（≤ `maxChars`）。**只报失败/诊断**，不报 kept——
 * kept 已经在主时间线里，重复列出只会挤占预算（R1 全量提醒的教训：注入越多，模型越不动）。
 *
 * 必须给出**候选名清单**，而不只是计数：这一块要能直接回答"X 试过没有"。
 * 决策账本的 tried 索引只看得到"加过/删过"的态，看不到"试过但没成"的——那正是
 * 最容易导致重测的部分。
 */
export function renderAttemptsBlock(summary: AttemptSummary, maxChars = 220): string {
  if (summary.total === 0) return ''
  if (summary.wasted === 0 && summary.byOutcome.diagnostic === 0) return ''

  const names = [...new Set(summary.candidates)]
  const shown = names.slice(0, 10)
  const more = names.length > shown.length ? `…（共 ${names.length} 个）` : ''
  const head =
    `试过·未成（${summary.total} 次：被拒 ${summary.byOutcome.rejected}、失败 ${summary.byOutcome.failed}` +
    `、诊断 ${summary.byOutcome.diagnostic}${summary.repeat > 0 ? `、重测 ${summary.repeat}` : ''}）: ` +
    `${shown.map((n) => cut(n, 22)).join(', ')}${more}`
  // 取**最近一条带理由**的失败（最近那条可能没写理由，别因此丢掉所有信息）
  const last = [...summary.lastFailures].reverse().find((r) => r.reason !== undefined)
  const tail =
    last !== undefined && last.reason !== undefined
      ? `；最近失败: ${cut(last.candidate, 18)}（${cut(last.reason, 26)}）`
      : ''
  return cut(head + tail, maxChars)
}
