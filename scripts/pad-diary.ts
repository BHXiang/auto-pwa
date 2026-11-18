#!/usr/bin/env tsx
/**
 * pad-diary：把一份真实日记**垫长**到指定轮数，用来做 E6（有/无记忆的端到端对照）。
 *
 * 为什么要垫长：三个盲跑的日记只有 6/10/12 轮，**记忆根本没有发挥作用的空间**
 * （全量日记 4.7k–6.9k tokens 也塞得进上下文）。要让"记忆开/关"产生可测差异，
 * 必须让历史长到"读全文"变成一件有代价的事。数据不用变——只变历史。
 *
 * 两种垫法：
 *   `foreign`（默认）：拿**另一个分析**的真实记录当前缀（重建编号 1..K），
 *                      再把本分析的记录顺延到 K+1..K+N。最贴近"接手一个跑过很多轮的分析"。
 *   `self`          ：把本分析自己的记录复制一份并重编号（evals 的 decoy 版用过这种）。
 *
 * ⚠️ 两条诚实边界：
 *   1. 垫进去的轮次**没有对应目录**（`iter-N/config.yml` 不存在），所以 agent 若回查某个
 *      垫出来的轮次的配置会失败。这正是"历史很长、旧产物已清理"的真实情形，但要在实验
 *      报告里写明；
 *   2. 垫出来的轮次会进入 tried 索引与否决清单 → 这正是要测的东西（干扰下能否找到真基线）。
 *
 * 用法：
 *   npx tsx scripts/pad-diary.ts --from <analysisDir> --target <outDir> [--scale 200] \
 *          [--mode foreign|self] [--pad-from <otherAnalysis>] [--copy] [--dry-run]
 */
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { IterationRecord } from '../src/report.js'

const argValue = (args: string[], key: string, fallback: string): string => {
  const i = args.indexOf(key)
  return i >= 0 && args[i + 1] !== undefined ? (args[i + 1] as string) : fallback
}

const readDiary = (dir: string): IterationRecord[] => {
  const p = join(dir, 'iterations', 'SUMMARY.jsonl')
  if (!existsSync(p)) return []
  return readFileSync(p, 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l) as IterationRecord)
    .sort((a, b) => a.iter - b.iter)
}

/**
 * 纯函数：把 `real` 顺延到 `pad.length+1 …`，前段用 `pad`（重编号 1..pad.length）。
 *
 * 只改 `iter` 与 `title` 前缀里的轮号提示（若标题里写了 `iter-NNN`，**不改**——
 * 改了会破坏"记录里引用的历史轮次"这一语义；调用方要知道这是垫出来的）。
 */
/**
 * 把垫进来的记录**去语义化**：只留"这里曾有一轮"这个事实。
 *
 * 为什么必须做：垫进来的记录若带 `回退 iter-004` / `基线仍为 iter-009` 这类句子，
 * fold 会把它当成**本分析**的基线声明（实测：200 轮垫下来，fold 把基线定到一条垫记录
 * iter-014，confidence=high；"已否决"从 0 涨到 50 条）。那样 E6 测的就不是"历史变长后
 * 记忆还准不准"，而是"能不能抵抗冲突历史"——后者是另一个实验（离线 decoy 探针已做过）。
 */
export function sanitizePad(r: IterationRecord, iter: number): IterationRecord {
  return {
    iter,
    kind: 'other',
    title: `[垫] 无关历史轮次（${r.kind}）`,
    ...(typeof r.nll === 'number' ? { nll: r.nll } : {}),
  }
}

export function padRecords(
  real: IterationRecord[],
  pad: IterationRecord[],
  scale: number,
  sanitize = true,
): IterationRecord[] {
  const need = Math.max(0, scale - real.length)
  if (need === 0 || pad.length === 0) return [...real]
  // 池子不够就循环（真实分析里"历史上试过的东西"本来就高度重复）。
  // 循环次数写进 title 前缀，读的人一眼能看出这是垫出来的。
  const take: IterationRecord[] = []
  for (let i = 0; i < need; i += 1) {
    const src = pad[i % pad.length]!
    const round = Math.floor(i / pad.length)
    if (sanitize) {
      take.push(sanitizePad(src, i + 1))
    } else {
      take.push({
        ...src,
        iter: i + 1,
        title: round === 0 ? src.title : `${src.title}（重放 #${round + 1}）`,
      })
    }
  }
  const shift = take.length
  const maxIter = real.reduce((m, r) => Math.max(m, r.iter), 0)
  const shifted = real.map((r) => shiftRecord(r, shift, maxIter))
  return [...take, ...shifted]
}

/**
 * 把记录里对本分析轮次的引用同步顺延（`iter-005` → `iter-199`）。
 *
 * 不做这一步会出现"半真半假"的历史：真实记录的正文说"与 iter-005 一致"，
 * 而顺延后 iter-005 是一条垫出来的记录 → fold 的基线规则会把它当成本分析的基线，
 * 得到一条在时间上成立、语义上错误的折叠结果。
 *
 * 只改 `iter-N`（N ≤ 本分析最大轮）且带词边界的引用；更大/更小的原样保留。
 */
export function shiftIterRefs(text: string, shift: number, maxIter: number): string {
  return text.replace(/\biter-(\d{1,4})\b/g, (m, d: string) => {
    const n = Number(d)
    if (n > maxIter) return m
    return `iter-${String(n + shift).padStart(3, '0')}`
  })
}

function shiftRecord(r: IterationRecord, shift: number, maxIter: number): IterationRecord {
  const out: IterationRecord = {
    ...r,
    iter: r.iter + shift,
    title: shiftIterRefs(r.title, shift, maxIter),
  }
  if (r.conclusion !== undefined) out.conclusion = shiftIterRefs(r.conclusion, shift, maxIter)
  if (r.nextPlan !== undefined) out.nextPlan = shiftIterRefs(r.nextPlan, shift, maxIter)
  if (r.changes !== undefined) out.changes = r.changes.map((c) => shiftIterRefs(c, shift, maxIter))
  return out
}

function main(): void {
  const args = process.argv.slice(2)
  const from = argValue(args, '--from', '')
  const target = argValue(args, '--target', '')
  if (from === '' || target === '') {
    console.error('用法: npx tsx scripts/pad-diary.ts --from <analysisDir> --target <outDir> [--scale 200] [--mode foreign|self] [--pad-from <dir>] [--copy] [--dry-run]')
    process.exit(2)
  }
  const scale = Number(argValue(args, '--scale', '200'))
  const mode = argValue(args, '--mode', 'foreign')
  const padFrom = argValue(args, '--pad-from', '')
  const dryRun = args.includes('--dry-run')
  // 默认去语义化（E6 要的是"长而安静"的历史）；`--no-sanitize` 得到冲突历史（decoy 实验）
  const sanitize = !args.includes('--no-sanitize')

  const real = readDiary(resolve(from))
  if (real.length === 0) {
    console.error(`没有日记：${join(from, 'iterations', 'SUMMARY.jsonl')}`)
    process.exit(1)
  }
  const padDirs = padFrom.split(',').map((x) => x.trim()).filter((x) => x !== '')
  const padSource =
    mode === 'self' ? real : padDirs.length > 0 ? padDirs.flatMap((d) => readDiary(resolve(d))) : []
  if (padSource.length === 0) {
    console.error(mode === 'self' ? 'mode=self 但没有记录可用' : 'mode=foreign 需要 --pad-from <另一个分析>')
    process.exit(1)
  }

  const out = padRecords(real, padSource, scale, sanitize)
  const cycles = Math.ceil(Math.max(0, scale - real.length) / Math.max(1, padSource.length))
  const added = out.length - real.length
  console.log(
    `真实 ${real.length} 轮 → 垫后 ${out.length} 轮（+${added}，来源 ${mode}` +
      `${mode === 'foreign' ? `:${padFrom}` : ''}；垫的来源 ${padSource.length} 条，循环 ${cycles} 次；` +
      `${sanitize ? '已去语义化（只有轮次与 NLL，不含基线/否决）' : '保留原语义（冲突历史，decoy）'}）` +
      `，下一轮 = iter-${String(out.length + 1).padStart(3, '0')}`,
  )
  if (dryRun) {
    console.log('前 3 条：', out.slice(0, 3).map((r) => `iter-${r.iter} ${r.title.slice(0, 40)}`).join(' | '))
    console.log('后 3 条：', out.slice(-3).map((r) => `iter-${r.iter} ${r.title.slice(0, 40)}`).join(' | '))
    return
  }

  // 1) 可选：先整目录复制（数据/phsp/config 都在），再覆盖日记
  if (args.includes('--copy')) cpSync(resolve(from), resolve(target), { recursive: true })
  mkdirSync(join(resolve(target), 'iterations'), { recursive: true })
  const summary = join(resolve(target), 'iterations', 'SUMMARY.jsonl')
  writeFileSync(summary, out.map((r) => JSON.stringify(r)).join('\n') + '\n')
  console.log(`写入 ${summary}`)
  console.log('提示：垫出来的轮次没有 config.yml；报告里要写明"历史来自另一个分析、旧产物已清理"。')
  if (args.includes('--copy')) console.log('已复制分析目录（--copy）。')
}

// 只有直接运行时才执行（被 import 时只导出 padRecords，便于单测）
if (process.argv[1] !== undefined && /pad-diary\.(ts|js)$/.test(process.argv[1])) main()
