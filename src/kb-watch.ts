/**
 * kb-watch：从模型的 reasoning 文本里做**确定性**的关键词匹配，决定"这一步
 * 该不该提醒某张经验卡"。
 *
 * 为什么用规则而不是 subagent：reasoning 每轮都有，subagent 每轮一次 LLM 调用
 * 太贵且在关键路径上；规则 <1ms、可单测、可回归。规则命中多个/拿不准时，
 * 再由 subagent 复判（见 docs/kb-invocation-experiment.md）。
 *
 * 关键约束：
 *  - reasoning 里如果已经在复述提示（"kb:" / "建议核对" / "经验（"），不重复触发；
 *  - 同一段文本命中多个关键词时，取**最长**的那个（更具体）；
 *  - 只返回一个 hit（一次注入一条）。
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'

export interface WatchRule {
  /** 要提醒的卡片 id（必须存在于 KB，否则注入端会丢弃）。 */
  cardId: string
  /** 任一命中即可；统一小写比较。 */
  keywords: string[]
  /**
   * **测试专用触发词**（实验/回归用，例如反重子失败路径 N(1650)/R_KLbar）。
   * 只在 `<analysis>/watch-rules.test.json` 带 `"testOnly": true` 时加载；
   * 生产默认规则永远不带这个标记；命中后日志与注入行都会标 [TEST-ONLY]。
   */
  testOnly?: boolean
}

/** 规则表：关键词来自真实的错误直觉（"不可靠""10σ""一个一个试"…）。 */
export const DEFAULT_WATCH_RULES: WatchRule[] = [
  { cardId: 'mass-vs-pdg-spread', keywords: ['不可靠', '偏离 pdg', 'pdg 平均', '10σ', '10 sigma'] },
  { cardId: 'boundary-decision', keywords: ['撞边界', 'free_range 端点', '贴住边界', '贴边'] },
  { cardId: 'hessian-decision', keywords: ['hessian 非正定', '误差不可信', '正定性'] },
  { cardId: 'wide-mass-scan', keywords: ['一个一个试', '逐个试', '同 j^p', 'further state', '不知道是哪个态'] },
  { cardId: 'sentinel-1e30', keywords: ['1e30', '1e+30', 'nll 异常'] },
  {
    cardId: 'lambda-neutral-charge',
    keywords: ['电荷守恒', 'charge conservation', '反重子电荷', 'uds', 'λ̄', 'lambda bar'],
  },
  {
    cardId: 'antibaryon-parity',
    keywords: [
      '反重子',
      '反粒子',
      'anti-baryon',
      'lambdabar',
      'pbar',
      'nbar',
      'p 反号',
      '宇称反号',
      'pdgid 负',
      'pdgid 为负',
      '重子数',
    ],
  },
]

export interface WatchHit {
  cardId: string
  keyword: string
  /** 命中处前后各 40 字符，便于日志/人工核对。 */
  excerpt: string
  /** 由 test-only 规则命中；日志/提示行会标注 [TEST-ONLY]。 */
  testOnly?: boolean
}

/**
 * 在一段 reasoning 里找最具体的一个触发词。没有命中、或文本已在复述提示时返回 undefined。
 */
export function matchWatchRules(text: string, rules: readonly WatchRule[] = DEFAULT_WATCH_RULES): WatchHit | undefined {
  if (text.trim() === '') return undefined
  // 防自触发：只在模型**复述整条注入行**时跳过。
  // 不能因为文本里出现 `kb:` 就跳过——真实 reasoning 经常会提到卡片 id，
  // 那样会把所有命中都误杀（2026-11-23 实测踩过）。
  if (text.includes('经验（建议核对）:') || text.includes('你刚才提到“')) return undefined
  const lower = text.toLowerCase()
  let best: { rule: WatchRule; keyword: string; index: number } | undefined
  for (const rule of rules) {
    for (const keyword of rule.keywords) {
      const index = lower.indexOf(keyword)
      if (index < 0) continue
      if (best === undefined || keyword.length > best.keyword.length) best = { rule, keyword, index }
    }
  }
  if (best === undefined) return undefined
  const start = Math.max(0, best.index - 40)
  const end = Math.min(text.length, best.index + best.keyword.length + 40)
  const excerpt = text.slice(start, end).replace(/\s+/g, ' ').trim()
  return {
    cardId: best.rule.cardId,
    keyword: best.keyword,
    excerpt,
    ...(best.rule.testOnly === true ? { testOnly: true } : {}),
  }
}

function parseRuleList(list: unknown, testOnly: boolean): WatchRule[] {
  if (!Array.isArray(list)) return []
  const out: WatchRule[] = []
  for (const item of list) {
    const record = item as { cardId?: unknown; keywords?: unknown }
    if (typeof record.cardId !== 'string' || !Array.isArray(record.keywords)) continue
    const keywords = record.keywords.filter((k): k is string => typeof k === 'string' && k.trim() !== '')
    if (keywords.length > 0) {
      out.push({ cardId: record.cardId, keywords, ...(testOnly ? { testOnly: true } : {}) })
    }
  }
  return out
}

/**
 * 读 `<analysis>/watch-rules.json` 覆盖/追加规则（生产，静默生效）。
 *
 * 另外读 `<analysis>/watch-rules.test.json`：只有文件里显式写
 * `"testOnly": true` 才加载，并给每条规则打 `testOnly: true`。
 * 这是给实验/回归用的**失败路径触发词**（例如 AI 可能写 `N(1650)` 而不是
 * `Nbar(1650)`），不要混进生产规则；文件里有 `note` 说明用途。
 */
function readProdRules(path: string): WatchRule[] {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as { rules?: unknown }
    return parseRuleList(raw.rules, false)
  } catch {
    return []
  }
}

/** 个人/组级规则文件：跟随 PWA_KB_DIR，默认 ~/.config/auto-pwa/kb/watch-rules.json。 */
function personalRulesPath(): string {
  const dir = process.env.PWA_KB_DIR ?? join(homedir(), '.config', 'auto-pwa', 'kb')
  return join(dir, 'watch-rules.json')
}

/** 随包发布的默认规则文件（`data/kb/watch-rules.json`），最低优先层。 */
function bundledRulesPath(): string | undefined {
  if (/^(off|0|false|no)$/i.test((process.env.PWA_KB_BUNDLED ?? '').trim())) return undefined
  const here = dirname(fileURLToPath(import.meta.url))
  return [
    join(here, '..', 'data', 'kb', 'watch-rules.json'),
    join(here, '..', '..', 'data', 'kb', 'watch-rules.json'),
  ].find((path) => existsSync(path))
}

/**
 * 规则按 [default, bundled, personal, analysis] 合并，后者覆盖同 cardId；**每次
 * assistant/message 调用都重新读盘**，所以改 `watch-rules.json` 不需要重启。
 *
 * `<analysis>/watch-rules.test.json` 仍只用于实验，必须显式 `"testOnly": true`。
 */
export function loadWatchRules(root?: string): WatchRule[] {
  let merged: WatchRule[] = [...DEFAULT_WATCH_RULES]
  const bundled = bundledRulesPath()
  if (bundled !== undefined) {
    const byCard = new Map(merged.map((rule) => [rule.cardId, rule]))
    for (const rule of readProdRules(bundled)) byCard.set(rule.cardId, rule)
    merged = [...byCard.values()]
  }
  const personal = personalRulesPath()
  if (existsSync(personal)) {
    const byCard = new Map(merged.map((rule) => [rule.cardId, rule]))
    for (const rule of readProdRules(personal)) byCard.set(rule.cardId, rule)
    merged = [...byCard.values()]
  }
  if (root !== undefined) {
    const prodPath = join(root, 'watch-rules.json')
    if (existsSync(prodPath)) {
      const byCard = new Map(merged.map((rule) => [rule.cardId, rule]))
      for (const rule of readProdRules(prodPath)) byCard.set(rule.cardId, rule)
      merged = [...byCard.values()]
    }
    const testPath = join(root, 'watch-rules.test.json')
    if (existsSync(testPath)) {
      try {
        const raw = JSON.parse(readFileSync(testPath, 'utf8')) as { testOnly?: unknown; rules?: unknown }
        if (raw.testOnly === true) merged.push(...parseRuleList(raw.rules, true))
      } catch {
        /* 坏测试文件忽略；生产规则不受影响 */
      }
    }
  }
  return merged
}
