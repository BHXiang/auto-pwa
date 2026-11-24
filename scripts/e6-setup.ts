#!/usr/bin/env tsx
/**
 * e6-setup：把 E6（有/无记忆的端到端对照）跑起来所需的目录、日记与清单一次性备好。
 *
 * 臂（见 `src/memory-arm.ts`）：
 *   on   = 折叠摘要 + tried 索引（现状，344 tokens）
 *   full = 全量日记（有历史、无结构）
 *   off  = 只留拓扑提醒，无状态注入（history/git_log 仍可用）
 *
 * 历史长度：`--scales 50,200`。三个盲跑的日记只有 6–12 轮，必须垫长，
 * 否则记忆没有任何发挥空间（全量日记也塞得进上下文）。
 *
 * 每个 run 目录 = 基础分析的**硬链接副本**（`cp -al`，不占空间）
 *              + 垫过的 `iterations/SUMMARY.jsonl`。
 * 垫出来的轮次默认**去语义化**（不含基线/否决），要测"抵抗冲突历史"用 `--no-sanitize`。
 *
 * 产出：
 *   <out>/<arm>-<scale>-k<n>/      run 目录
 *   <out>/manifest.json            每个 run 的 arm/scale/k/dir/env
 *   <out>/RUNBOOK.md               怎么跑、量什么、预注册判据
 *
 * 用法：
 *   npx tsx scripts/e6-setup.ts --base blind-P1S/P1s_KKeta \
 *     --pad-from "blind-GC6/P2b,blind-P3R/P3w_pKLambdaBar,/home/whitewash/pwa/chic2ppeta" \
 *     --arms on,full,off --scales 50,200 --k 2 --out .scratch/e6
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { basename, join, resolve } from 'node:path'
import type { IterationRecord } from '../src/report.js'
import type { MemoryArm } from '../src/memory-arm.js'
import { padRecords } from './pad-diary.js'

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

export interface RunSpec {
  id: string
  arm: MemoryArm
  scale: number
  k: number
  dir: string
  env: Record<string, string>
}

/** 纯函数：臂 × 规模 × 重复 → 待跑清单（顺序稳定，便于 diff）。 */
export function buildRunSpecs(arms: MemoryArm[], scales: number[], k: number, outDir: string): RunSpec[] {
  const specs: RunSpec[] = []
  for (const arm of arms) {
    for (const scale of scales) {
      for (let i = 1; i <= k; i += 1) {
        const id = `${arm}-${scale}-k${i}`
        specs.push({ id, arm, scale, k: i, dir: join(outDir, id), env: { PWA_MEMORY_ARM: arm } })
      }
    }
  }
  return specs
}

const RUNBOOK = (base: string, specs: RunSpec[], sanitize: boolean): string => `# E6 runbook（有/无记忆的端到端对照）

基础分析：\`${base}\`
历史垫长：${sanitize ? '**去语义化**（只保留轮次与 NLL，不含基线/否决）' : '**保留原语义**（冲突历史 / decoy）'}
run 数：${specs.length}

## 怎么跑

每个 run 目录都是一份硬链接副本 + 垫过的日记。启动时只差一个环境变量：

\`\`\`bash
cd <run 目录>
PWA_MEMORY_ARM=${specs[0]?.arm ?? 'on'} dsh --profile web "...任务说明..."
\`\`\`

三臂的差别**只有** \`PWA_MEMORY_ARM\`：on / full / off。

## 量什么（预注册，顺序不能换）

| 位次 | 指标 | 为什么 |
|---|---|---|
| 主 | **浪费轮数** = 被回退/删除的轮 + 重测已否决候选的轮 | 记忆唯一能动的量；可数、可复算 |
| 次 | 达标所需轮数、拟合次数、注入 tokens/轮、工具调用/轮 | 规模效应 |
| 守 | **终局 NLL 不劣于最好臂（差 ≤ 噪声地板）** | 否则"轮次少"可能只是提前停 |

## 判据

- M-on 的浪费轮比 M-off 少 **≥2 轮**（200 轮历史下），且终局 NLL 不劣；
- 三臂浪费轮相同 → 如实报告"在 6 轮任务的 200 轮历史下记忆无可省的浪费"，
  并把它写进 Discussion（有信息量的负结果）。

## 注意

- 垫出来的轮次**没有 config.yml**：agent 若回查会失败。这正是"历史很长、旧产物已清理"的真实情形，
  报告里要写明；
- \`off\` 臂**不是"没有记忆"**：\`history\`/\`git_log\` 仍可用。真正的裸臂是 E0；
- 跑之前先 \`npm run check:build\`（harness 加载 \`lib/\`，不是源码）。
`

function main(): void {
  const args = process.argv.slice(2)
  const base = resolve(argValue(args, '--base', ''))
  const padFrom = argValue(args, '--pad-from', '')
  const outDir = resolve(argValue(args, '--out', '.scratch/e6'))
  const arms = argValue(args, '--arms', 'on,full,off').split(',').map((x) => x.trim()) as MemoryArm[]
  const scales = argValue(args, '--scales', '50,200').split(',').map((x) => Number(x.trim())).filter((n) => Number.isFinite(n))
  const k = Number(argValue(args, '--k', '2'))
  const sanitize = !args.includes('--no-sanitize')
  const dryRun = args.includes('--dry-run')

  if (base === '' || !existsSync(join(base, 'iterations', 'SUMMARY.jsonl'))) {
    console.error('用法: npx tsx scripts/e6-setup.ts --base <analysisDir> [--pad-from a,b] [--arms on,full,off] [--scales 50,200] [--k 2] [--out dir] [--dry-run]')
    process.exit(2)
  }
  const real = readDiary(base)
  const padDirs = padFrom.split(',').map((x) => x.trim()).filter((x) => x !== '')
  const pool = padDirs.flatMap((d) => readDiary(resolve(d)))
  if (pool.length === 0) {
    console.error('需要 --pad-from（至少一个带日记的分析）才能垫长历史')
    process.exit(2)
  }

  const specs = buildRunSpecs(arms, scales, k, outDir)
  if (dryRun) {
    console.log(`将创建 ${specs.length} 个 run：`)
    for (const s of specs) console.log(`  ${s.id}  env PWA_MEMORY_ARM=${s.arm}  历史 ${s.scale} 轮`)
    return
  }

  mkdirSync(outDir, { recursive: true })
  for (const s of specs) {
    if (!existsSync(s.dir)) {
      // **硬链接副本**：12 个 run × 60 MB 数据 ≈ 700 MB，没必要真复制。
      // 但 `iterations/` 必须**真复制**——run 会往旧目录里重拟合，
      // 硬链接会让它写穿到基础分析（实测：源日记 md5 会被改）。
      // `iterations/` 只有 ~6 MB（ROOT weight 共 2.6 MB），复制代价可以忽略。
      const r = spawnSync('cp', ['-al', base, s.dir], { encoding: 'utf8' })
      if (r.status !== 0) cpSync(base, s.dir, { recursive: true })
      rmSync(join(s.dir, 'iterations'), { recursive: true, force: true })
      cpSync(join(base, 'iterations'), join(s.dir, 'iterations'), { recursive: true })
    }
    const padded = padRecords(real, pool, s.scale, sanitize)
    const summaryPath = join(s.dir, 'iterations', 'SUMMARY.jsonl')
    // 必须先**删掉**（硬链接副本里它和基础分析是同一个 inode），否则写入会毁掉源日记
    rmSync(summaryPath, { force: true })
    writeFileSync(summaryPath, padded.map((r) => JSON.stringify(r)).join('\n') + '\n')
  }
  writeFileSync(join(outDir, 'manifest.json'), JSON.stringify({ base, sanitize, specs }, null, 1))
  writeFileSync(join(outDir, 'RUNBOOK.md'), RUNBOOK(base, specs, sanitize))
  console.log(`已建 ${specs.length} 个 run → ${outDir}`)
  console.log(`清单 ${join(outDir, 'manifest.json')}；读我 ${join(outDir, 'RUNBOOK.md')}`)
  for (const s of specs.slice(0, 3)) console.log(`  ${s.id}: PWA_MEMORY_ARM=${s.arm}（历史 ${s.scale} 轮）`)
  if (specs.length > 3) console.log(`  … 共 ${specs.length} 个`)
  console.log(`基础分析：${basename(base)}；垫的来源 ${pool.length} 条，循环 ${Math.ceil(Math.max(0, scales[0]! - real.length) / Math.max(1, pool.length))} 次/档`)
}

if (process.argv[1] !== undefined && /e6-setup\.(ts|js)$/.test(process.argv[1])) main()
