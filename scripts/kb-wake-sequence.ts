/**
 * kb-wake-sequence：在"交错的长序列"里看指针还会不会在该出现时出现。
 *
 * 它按顺序处理多个真实分析的最新一轮（健康 / 撞边界 / Hessian 非正定交错），
 * 每一步只用**当前这一轮**的事实去匹配经验库——这正是 harness 每轮做的事。
 * 输出用于核对：触发点是否命中、健康点是否安静（不误报）。
 *
 * 用法：npx tsx scripts/kb-wake-sequence.ts [--kb docs/kb-sample]
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadKb, matchKb, renderKbPointer, type KbFacts } from '../src/kb.js'

interface State {
  label: string
  root: string
  iter: string
}

const STATES: State[] = [
  { label: '健康 P1_KKeta', root: 'runs/P1_KKeta', iter: 'iter-011' },
  { label: '撞边界 P1r_KKeta', root: 'blind-P1R/P1r_KKeta', iter: 'iter-011' },
  { label: '健康 P2_etap3pi', root: 'runs/P2_etap3pi', iter: 'iter-010' },
  { label: 'Hessian P2b', root: 'blind-GC5/P2b', iter: 'iter-009' },
  { label: '健康 P3_pKLambda', root: 'runs/P3_pKLambda', iter: 'iter-007' },
  { label: 'Hessian P3u_pKLambdaBar', root: 'blind-P3U/P3u_pKLambdaBar', iter: 'iter-015' },
  { label: '健康 P1_KKeta（重复）', root: 'runs/P1_KKeta', iter: 'iter-010' },
  { label: '撞边界 P1r_KKeta（重复）', root: 'blind-P1R/P1r_KKeta', iter: 'iter-011' },
]

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv[index + 1] : undefined
}

function factsFor(state: State): KbFacts {
  const facts: KbFacts = {}
  const statePath = join(state.root, 'iterations', '.loop-state.json')
  if (existsSync(statePath)) {
    try {
      const loop = JSON.parse(readFileSync(statePath, 'utf8')) as { phase?: unknown }
      if (typeof loop.phase === 'string') facts.phase = loop.phase
    } catch {
      /* ignore */
    }
  }
  const fitPath = join(state.root, 'iterations', state.iter, 'results', 'fit.json')
  if (!existsSync(fitPath)) return facts
  const view = JSON.parse(
    readFileSync(fitPath, 'utf8').replace(/([:,\[]\s*)(NaN|[-+]?Infinity)\b/g, '$1null'),
  ) as { fit?: { best?: { nll?: number | null; positiveDefinite?: boolean; params?: { atBoundary?: boolean }[] }; runSummaries?: unknown[] } }
  const best = view.fit?.best
  const codes: string[] = []
  if (typeof best?.nll === 'number') {
    facts.nll = best.nll
    if (best.nll >= 1e20) codes.push('nll-sentinel')
  } else if ((view.fit?.runSummaries ?? []).length > 0) {
    codes.push('nll-nonfinite')
  }
  if (best?.positiveDefinite === false) codes.push('hessian-indefinite')
  if ((best?.params ?? []).some((param) => param?.atBoundary === true)) codes.push('param-at-boundary')
  if (codes.length > 0) facts.codes = codes
  return facts
}

const kbRoot = arg('kb') ?? 'docs/kb-sample'
const { entries, warnings } = loadKb(kbRoot)
for (const warning of warnings) console.error(`warning: ${warning}`)

console.log(`KB: ${entries.length} 条（${entries.map((entry) => entry.id).join(' / ')}）\n`)
let hits = 0
for (const [index, state] of STATES.entries()) {
  const facts = factsFor(state)
  const matches = matchKb(entries, facts, 2)
  const pointer = renderKbPointer(matches)
  if (pointer !== '') hits++
  console.log(`${String(index + 1).padStart(2)}. ${state.label.padEnd(24)} phase=${(facts.phase ?? '-').padEnd(8)} codes=${(facts.codes ?? []).join(',') || '-'}`)
  console.log(`    → ${pointer === '' ? '(无指针)' : pointer}`)
}
console.log(`\n触发 ${hits}/${STATES.length}（预期 4：两个撞边界 + 两个 Hessian）`)
