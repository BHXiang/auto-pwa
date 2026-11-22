/**
 * kb-query：用一组"事实"查询经验库，打印 目录 / 指针 / 命中全文。
 *
 * 用法：
 *   npx tsx scripts/kb-query.ts --root docs/kb-sample --phase propose --candidates 3
 *   npx tsx scripts/kb-query.ts --root docs/kb-sample --code nll-sentinel --nll 1e30
 *   npx tsx scripts/kb-query.ts --root docs/kb-sample --phase propose --candidates 1   # 不该命中
 *
 * 它验证的是"事实 → 匹配 → 三层渲染"这条链路；投递位置（目录/指针/软门禁）
 * 由插件侧决定，见 docs/kb-invocation-experiment.md。
 */
import { loadKb, matchKb, renderKbCatalog, renderKbEntry, renderKbPointer, type KbFacts } from '../src/kb.js'

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}

function num(name: string): number | undefined {
  const raw = arg(name)
  if (raw === undefined) return undefined
  const value = Number(raw)
  return Number.isFinite(value) ? value : undefined
}

const root = arg('root') ?? 'docs/kb-sample'
const facts: KbFacts = {}
const phase = arg('phase')
if (phase !== undefined) facts.phase = phase
const code = arg('code')
if (code !== undefined) facts.codes = [code]
const chain = arg('chain')
if (chain !== undefined) facts.chain = chain
const jp = arg('jp')
if (jp !== undefined) facts.jp = jp
const candidates = num('candidates')
if (candidates !== undefined) facts.candidates = candidates
const nll = num('nll')
if (nll !== undefined) facts.nll = nll
const deltaNll = num('delta-nll')
if (deltaNll !== undefined) facts.deltaNll = deltaNll
const failures = num('failures')
if (failures !== undefined) facts.failures = failures

const { entries, warnings } = loadKb(root)
for (const warning of warnings) console.error(`warning: ${warning}`)

const matches = matchKb(entries, facts, 3)
const catalog = renderKbCatalog(entries)
const pointer = renderKbPointer(matches.slice(0, 1))

console.log(`root:    ${root}`)
console.log(`facts:   ${JSON.stringify(facts)}`)
console.log(`entries: ${entries.length}`)
console.log(`catalog: ${catalog === '' ? '(空)' : catalog}`)
console.log(`pointer: ${pointer === '' ? '(无命中)' : pointer}`)
if (matches.length > 0) {
  console.log(`\n${renderKbEntry(matches[0]!)}`)
}
