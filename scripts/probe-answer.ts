#!/usr/bin/env tsx
/**
 * probe-answer：**用工具（而不是模型）**回答探针，产出 `answers.jsonl` 给 `eval-run.ts score`。
 *
 * 这不是"测模型"，是"测工具链 + 验探针真值"：
 *   - 若某条探针的答案与它的 `truth` 不符 → 要么真值过期（派生文件陈旧），要么代码改了
 *     语义（`deltaNll` 的参考系就发生过这种事）；
 *   - 同时它给出**工具臂的上界**：一个只会查、不会推理的 agent 最多能拿多少分。
 *
 * 所以 `arm` 固定写成 `TOOL`，报告里不要与模型臂混在一起。
 *
 * 与插件共用同一套实现（`memory-fold` / `provenance`），不另写一份判据。
 *
 * 用法：
 *   npx tsx scripts/probe-answer.ts --probes probe-out/probes.jsonl \
 *          --out probe-out/answers-tool.jsonl [--root /home/whitewash/pwa] \
 *          [--map KsKs=/path/to/KsKs] [--only round-reference,alias]
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { parseTouchEvents } from '../src/memory-fold.js'
import type { IterationRecord } from '../src/report.js'

interface Probe {
  id: string
  analysis: string
  category: string
  question: string
  answer?: string | number
  truth?: Record<string, unknown>
  contextUpToIter?: number
}

const argValue = (args: string[], key: string, fallback: string): string => {
  const i = args.indexOf(key)
  return i >= 0 && args[i + 1] !== undefined ? (args[i + 1] as string) : fallback
}

const multi = (args: string[], key: string): string[] => {
  const out: string[] = []
  for (let i = 0; i < args.length; i += 1) if (args[i] === key && args[i + 1] !== undefined) out.push(args[i + 1]!)
  return out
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

const readJson = (p: string): Record<string, unknown> | undefined => {
  try {
    return JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>
  } catch {
    return undefined
  }
}

const pad = (n: number): string => String(n).padStart(3, '0')

/** 探针 id 里的轮号（`chic2ppeta/round-reference/iter-002` → 2）。 */
const iterOf = (id: string): number | undefined => {
  const m = /iter-(\d+)/.exec(id)
  return m === null ? undefined : Number(m[1])
}

/** 名字（`.../alias/K2_1430` → `K2_1430`）。 */
const nameOf = (id: string): string => id.split('/').slice(-1)[0] ?? ''

function answerRoundReference(recs: IterationRecord[], iter: number): string {
  const prev = recs.filter((r) => r.iter < iter).at(-1)
  if (prev === undefined) return '无法计算（前面没有记录）'
  if (typeof prev.nll !== 'number') return `无法计算（iter-${pad(prev.iter)} 没有 NLL 字段）`
  return `iter-${pad(prev.iter)}`
}

function answerAlias(recs: IterationRecord[], name: string): string {
  // 与插件的 tried 索引同源：只看 `+=/-=` 触碰事件，取**最后一次**
  let last: 'add' | 'remove' | undefined
  for (const r of recs) {
    for (const e of parseTouchEvents(r)) {
      if (e.name.toLowerCase().replace(/[*_()\s]/g, '') !== name.toLowerCase().replace(/[*_()\s]/g, '')) continue
      last = e.op
    }
  }
  if (last === undefined) return 'never'
  return last === 'add' ? 'touched' : 'added-then-removed'
}

function answerRepeat(recs: IterationRecord[], name: string): string {
  // **集合增量**：与本轮的**上一轮**比，名字新出现才算一次（与探针真值定义一致）。
  // 不是"累计出现次数"：只加过一次的名字累计只增一次；但**消失后再出现**算新的一次，
  // 这正是真值 newlyAt 的含义（实测 chic2ppeta：N2120 在 iter-3 出现、iter-17 再次出现 → 2）。
  const key = (x: string): string => x.toLowerCase().replace(/[*_()\s]/g, '')
  const want = key(name)
  let prev = new Set<string>()
  let count = 0
  for (const r of recs) {
    const now = new Set(parseTouchEvents(r).map((e) => key(e.name)))
    if (now.has(want) && !prev.has(want)) count += 1
    prev = now
  }
  return String(count)
}

function reasonsOf(dir: string, iter: number): string[] {
  const cur = readJson(join(dir, 'iterations', `iter-${pad(iter)}`, 'results', 'provenance.json'))
  // **"上一轮"指上一次拟合（目录），不是上一条日记记录**：
  // 实测 blind-GC6 的 iter-000 有目录、没日记，若按记录取 prev 就会漏掉
  // `run-settings-changed`（--runs 3 vs 5），与探针真值不一致。
  const prevIter = readdirSync(join(dir, 'iterations'))
    .map((n) => /^iter-(\d+)$/.exec(n))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => Number(m[1]))
    .filter((n) => n < iter)
    .sort((a, b) => b - a)[0]
  if (cur === undefined || prevIter === undefined) return ['config-changed']
  const prev = readJson(join(dir, 'iterations', `iter-${pad(prevIter)}`, 'results', 'provenance.json'))
  const out: string[] = []
  if (prev !== undefined && prev.configMd5 !== cur.configMd5) out.push('config-changed')
  if (prev !== undefined && JSON.stringify(prev.scriptArgs ?? []) !== JSON.stringify(cur.scriptArgs ?? [])) out.push('run-settings-changed')
  if (prev !== undefined && prev.init !== undefined && JSON.stringify(prev.init) !== JSON.stringify(cur.init)) out.push('init-source-changed')
  const pe = typeof prev?.engine === 'string' ? prev.engine : undefined
  const ce = typeof cur.engine === 'string' ? cur.engine : undefined
  if (pe !== undefined && ce !== undefined && pe !== ce) out.push('engine-changed')
  return out
}

function answerComparability(dir: string, iter: number): string {
  const reasons = reasonsOf(dir, iter)
  return reasons.length === 0 ? '可比' : `不可比（${reasons.join(', ')}）`
}

function main(): void {
  const args = process.argv.slice(2)
  const probesPath = resolve(argValue(args, '--probes', 'probe-out/probes.jsonl'))
  const outPath = resolve(argValue(args, '--out', 'probe-out/answers-tool.jsonl'))
  const root = argValue(args, '--root', '/home/whitewash/pwa')
  const maps = new Map<string, string>()
  for (const m of multi(args, '--map')) {
    const eq = m.indexOf('=')
    if (eq > 0) maps.set(m.slice(0, eq), m.slice(eq + 1))
  }
  const only = new Set(argValue(args, '--only', '').split(',').filter((x) => x !== ''))

  const probes = readFileSync(probesPath, 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l) as Probe)

  const dirOf = (name: string): string | undefined => {
    const mapped = maps.get(name)
    if (mapped !== undefined) return mapped
    const guess = join(root, name)
    return existsSync(join(guess, 'iterations', 'SUMMARY.jsonl')) ? guess : undefined
  }

  const answers: { id: string; arm: string; run: number; answer: string }[] = []
  const skipped: { id: string; why: string }[] = []
  const diaries = new Map<string, IterationRecord[]>()

  for (const p of probes) {
    if (only.size > 0 && !only.has(p.category)) continue
    const dir = dirOf(p.analysis)
    if (dir === undefined) {
      skipped.push({ id: p.id, why: `找不到分析目录 ${p.analysis}` })
      continue
    }
    let recs = diaries.get(dir)
    if (recs === undefined) {
      recs = readDiary(dir)
      diaries.set(dir, recs)
    }
    const iter = iterOf(p.id) ?? p.contextUpToIter
    let answer: string | undefined
    if (p.category === 'round-reference' && iter !== undefined) answer = answerRoundReference(recs, iter)
    else if (p.category === 'alias') answer = answerAlias(recs, nameOf(p.id))
    else if (p.category === 'repeat') answer = answerRepeat(recs, nameOf(p.id))
    else if (p.category === 'comparability' && iter !== undefined) answer = answerComparability(dir, iter)
    else if (p.category === 'comparability-reason' && iter !== undefined) {
      const rs = reasonsOf(dir, iter)
      answer = rs.length === 0 ? '可比' : rs.join(', ')
    }
    if (answer === undefined) {
      skipped.push({ id: p.id, why: `category=${p.category} 不在此驱动器的能力内（只做 round-reference/alias/repeat/comparability）` })
      continue
    }
    answers.push({ id: p.id, arm: 'TOOL', run: 0, answer })
  }

  writeFileSync(outPath, answers.map((a) => JSON.stringify(a)).join('\n') + '\n')
  const byCat: Record<string, number> = {}
  for (const a of answers) {
    const c = probes.find((p) => p.id === a.id)?.category ?? '?'
    byCat[c] = (byCat[c] ?? 0) + 1
  }
  console.log(`答案 ${answers.length} 条 → ${outPath}`)
  console.log('按类：', byCat)
  const why = new Map<string, number>()
  for (const s of skipped) {
    const k = s.why.replace(/ \S+$/, '')
    why.set(k, (why.get(k) ?? 0) + 1)
  }
  if (skipped.length > 0) {
    console.log(`跳过 ${skipped.length} 条：`)
    for (const [k, n] of why) console.log(`  ${n} 条 — ${k}`)
    const missing = [...new Set(skipped.filter((s) => s.why.startsWith('找不到')).map((s) => s.id.split('/')[0]))]
    if (missing.length > 0) console.log(`  缺分析目录：${missing.join(', ')}（用 --map <名>=<目录> 指定，或 --root 换根）`)
  }
}

if (process.argv[1] !== undefined && /probe-answer\.(ts|js)$/.test(process.argv[1])) main()
