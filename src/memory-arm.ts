/**
 * memory-arm：E6（有/无记忆的端到端对照）用的**记忆档位开关**。
 *
 * 三个臂的定义必须写死在这里，否则不同的人跑出来的"off"不是同一个 off：
 *
 * | 臂 | 注入 | 检索工具 | 测的是 |
 * |---|---|---|---|
 * | `on`（默认） | 折叠摘要 + tried 索引（344 tokens） | 可用 | 现状 |
 * | `full` | **全量日记**（逐轮一行，有上限） | 可用 | "有历史但没有结构" |
 * | `off` | 只有拓扑提醒，**无状态** | 可用 | 预取的边际价值 |
 *
 * 注意 `off` **不等于**"没有记忆"：`history` / `git_log` 仍然可用，模型可以自己去翻。
 * 真正"既无注入也无工具"的臂是 E0（裸 agent），不要在这里重复。
 *
 * 与 `PWA_REMINDERS` 同一套做法：环境变量、默认关/默认现状、可 A/B。
 */
import type { IterationRecord } from './report.js'

export type MemoryArm = 'on' | 'full' | 'off' | 'blind'

export const MEMORY_ARMS: MemoryArm[] = ['on', 'full', 'off', 'blind']

/**
 * 从环境变量读档位。非法值 → 回落 `on`（默认行为必须与升级前一致，
 * 否则一次拼写错误就会静默改变线上表现）。
 */
export function memoryArmFromEnv(env: Record<string, string | undefined> = process.env): MemoryArm {
  const raw = (env.PWA_MEMORY_ARM ?? '').trim().toLowerCase()
  if (raw === '') return 'on'
  return (MEMORY_ARMS as string[]).includes(raw) ? (raw as MemoryArm) : 'on'
}

const cut = (s: string, n: number): string => (s.length <= n ? s : `${s.slice(0, n - 1)}…`)

/**
 * 全量日记的文本形态（`full` 臂用）。
 *
 * 与摘要的区别正是这个实验要测的：**不做折叠、不做取舍，逐轮铺开**。
 * 上限按字符数截断（从**尾部**取，保证最近的轮次一定在），并显式说明被截断——
 * 不能让模型以为看到的就是全部。
 */
export function renderDiaryText(records: IterationRecord[], maxChars = 40_000): string {
  if (records.length === 0) return ''
  const lines: string[] = ['全量日记（未折叠；"有历史但没有结构"对照臂）']
  const rendered: string[] = []
  for (const r of records) {
    const nll = typeof r.nll === 'number' ? ` NLL=${r.nll.toFixed(2)}` : ''
    const d = typeof r.deltaNll === 'number' ? ` dNLL=${r.deltaNll > 0 ? '+' : ''}${r.deltaNll.toFixed(2)}` : ''
    const changes = r.changes ?? []
    const ch = changes.length > 0 ? ` | 变更: ${changes.map((c) => cut(c, 60)).join('；')}` : ''
    const cc = r.conclusion !== undefined ? ` | 结论: ${cut(r.conclusion, 160)}` : ''
    const np = r.nextPlan !== undefined ? ` | 下一步: ${cut(r.nextPlan, 80)}` : ''
    rendered.push(`iter-${String(r.iter).padStart(3, '0')} [${r.kind}] ${cut(r.title, 80)}${nll}${d}${ch}${cc}${np}`)
  }
  // 从尾部累计，保证"最近的轮次"优先进入预算
  const picked: string[] = []
  let used = lines[0]!.length
  for (let i = rendered.length - 1; i >= 0; i -= 1) {
    const line = rendered[i]!
    if (used + line.length + 1 > maxChars) break
    picked.unshift(line)
    used += line.length + 1
  }
  if (picked.length < rendered.length) {
    lines.push(`（共 ${rendered.length} 轮，预算内只显示最近 ${picked.length} 轮；前面的轮次需要自己查）`)
  }
  return [...lines, ...picked].join('\n')
}
