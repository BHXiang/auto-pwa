/**
 * kb：组内经验库的加载、匹配与三层渲染。
 *
 * 设计约束（见 docs/kb-invocation-experiment.md）：
 *  - 触发靠"事实"（phase / 症状码 / config 与 fit 统计），不靠语义相似度；
 *  - 条件引用的事实缺失时**不匹配**（保守：宁可少提示，不可乱提示）；
 *  - 渲染分三层：目录（常驻一行）→ 指针（一行）→ 全文（按需）。
 *
 * 本模块只做纯函数；文件 I/O 集中在 loadKb。匹配逻辑可单测，
 * 这样实验里换"投递位置"时，知识与匹配保持不变（控制变量）。
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { parseDocument } from 'yaml'
import { matchWatchRules, type WatchRule } from './kb-watch.js'

export type KbKind = 'playbook' | 'card'
export type KbScope = 'general' | 'group' | 'analysis'
export type KbConfidence = 'draft' | 'reviewed' | 'validated' | 'deprecated'

/**
 * 触发条件：全部字段按 AND 组合。数组字段是"任一命中"。
 * 空 when 不匹配（避免"永远触发"淹没指针）；要常驻请显式写 `always: true`。
 */
export interface KbWhen {
  always?: boolean
  phase?: string[]
  codes?: string[]
  chain?: string
  jp?: string
  candidates_gte?: number
  nll_gte?: number
  abs_delta_nll_lt?: number
  failures_gte?: number
}

/** 当前分析可计算的事实；缺失的字段视为"未知"，不参与匹配成功。 */
export interface KbFacts {
  phase?: string
  codes?: string[]
  chain?: string
  jp?: string
  candidates?: number
  nll?: number
  deltaNll?: number
  failures?: number
}

export interface KbEntry {
  id: string
  title: string
  kind: KbKind
  scope: KbScope
  confidence: KbConfidence
  when: KbWhen
  appliesTo?: { engine?: string; auto_pwa?: string }
  body: string
  path: string
}

export interface KbLoadResult {
  entries: KbEntry[]
  warnings: string[]
}

const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out = value.filter((x): x is string => typeof x === 'string')
  return out.length === value.length && out.length > 0 ? out : undefined
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function parseWhen(value: unknown): KbWhen {
  const raw = asRecord(value)
  if (raw === undefined) return {}
  const when: KbWhen = {}
  if (raw.always === true) when.always = true
  const phase = asStringArray(raw.phase)
  if (phase !== undefined) when.phase = phase
  const codes = asStringArray(raw.codes)
  if (codes !== undefined) when.codes = codes
  if (typeof raw.chain === 'string') when.chain = raw.chain
  if (typeof raw.jp === 'string') when.jp = raw.jp
  const candidates = asFiniteNumber(raw.candidates_gte)
  if (candidates !== undefined) when.candidates_gte = candidates
  const nll = asFiniteNumber(raw.nll_gte)
  if (nll !== undefined) when.nll_gte = nll
  const delta = asFiniteNumber(raw.abs_delta_nll_lt)
  if (delta !== undefined) when.abs_delta_nll_lt = delta
  const failures = asFiniteNumber(raw.failures_gte)
  if (failures !== undefined) when.failures_gte = failures
  return when
}

function parseScope(value: unknown, fallback: KbScope): KbScope {
  return value === 'general' || value === 'group' || value === 'analysis' ? value : fallback
}

function parseConfidence(value: unknown): KbConfidence {
  return value === 'draft' || value === 'reviewed' || value === 'validated' || value === 'deprecated'
    ? value
    : 'draft'
}

/**
 * 解析一个 Markdown 卡片/playbook。失败时返回 warning 而不是抛错——
 * 一个坏文件不应让整库不可用（离线/组内协作时尤其重要）。
 */
export function parseKbEntry(
  text: string,
  path: string,
  kindHint: KbKind,
): { entry?: KbEntry; warning?: string } {
  const match = FRONT_MATTER.exec(text)
  if (match === null) return { warning: `${path}: 缺 front-matter` }
  let front: unknown
  try {
    const doc = parseDocument(match[1]!)
    if (doc.errors.length > 0) {
      return { warning: `${path}: YAML 解析失败：${doc.errors[0]?.message ?? 'unknown'}` }
    }
    front = doc.toJS()
  } catch (error) {
    return { warning: `${path}: YAML 解析异常：${(error as Error).message}` }
  }
  const fm = asRecord(front)
  if (fm === undefined) return { warning: `${path}: front-matter 不是 mapping` }
  const id = typeof fm.id === 'string' ? fm.id.trim() : ''
  const title = typeof fm.title === 'string' ? fm.title.trim() : ''
  if (id === '' || title === '') return { warning: `${path}: 缺 id 或 title` }
  const kind: KbKind = fm.kind === 'card' || fm.kind === 'playbook' ? fm.kind : kindHint
  const appliesRaw = asRecord(fm.applies_to)
  const appliesTo: KbEntry['appliesTo'] = {}
  if (appliesRaw !== undefined) {
    if (typeof appliesRaw.engine === 'string') appliesTo.engine = appliesRaw.engine
    if (typeof appliesRaw.auto_pwa === 'string') appliesTo.auto_pwa = appliesRaw.auto_pwa
  }
  return {
    entry: {
      id,
      title,
      kind,
      scope: parseScope(fm.scope, 'group'),
      confidence: parseConfidence(fm.confidence),
      when: parseWhen(fm.when),
      ...(Object.keys(appliesTo).length > 0 ? { appliesTo } : {}),
      body: text.slice(match[0].length).trim(),
      path,
    },
  }
}

/** 读 `<root>/playbooks/*.md` 与 `<root>/cards/*.md`；重复 id 时后者覆盖前者并告警。 */
export function loadKb(root: string): KbLoadResult {
  const entries: KbEntry[] = []
  const warnings: string[] = []
  const indexById = new Map<string, number>()
  const dirs: { dir: string; kind: KbKind }[] = [
    { dir: join(root, 'playbooks'), kind: 'playbook' },
    { dir: join(root, 'cards'), kind: 'card' },
  ]
  let found = 0
  for (const { dir, kind } of dirs) {
    if (!existsSync(dir)) continue
    found++
    const files = readdirSync(dir).filter((f) => f.endsWith('.md')).sort()
    for (const file of files) {
      const path = join(dir, file)
      const parsed = parseKbEntry(readFileSync(path, 'utf8'), path, kind)
      if (parsed.warning !== undefined) {
        warnings.push(parsed.warning)
        continue
      }
      const entry = parsed.entry!
      const existing = indexById.get(entry.id)
      if (existing !== undefined) {
        warnings.push(`${path}: 重复 id "${entry.id}"，后者覆盖前者`)
        entries[existing] = entry
      } else {
        indexById.set(entry.id, entries.length)
        entries.push(entry)
      }
    }
  }
  if (found === 0) warnings.push(`${root}: 没有 playbooks/ 或 cards/ 目录`)
  return { entries, warnings }
}

/** 分层合并：调用方按 [general, group, analysis] 传入，后者覆盖同 id。 */
export function mergeKbLayers(layers: readonly (readonly KbEntry[])[]): KbEntry[] {
  const byId = new Map<string, KbEntry>()
  for (const layer of layers) for (const entry of layer) byId.set(entry.id, entry)
  return [...byId.values()]
}

/**
 * 条件是否成立。任何被 `when` 引用、但 facts 里缺失的字段 → 不匹配。
 * 这是刻意的：宁可漏提示，也不要在状态不明时乱推。
 */
export function matchesWhen(when: KbWhen, facts: KbFacts): boolean {
  const keys = Object.keys(when).filter((key) => when[key as keyof KbWhen] !== undefined)
  if (keys.length === 0) return false
  if (when.always === true) return true
  if (when.phase !== undefined) {
    if (facts.phase === undefined || !when.phase.includes(facts.phase)) return false
  }
  if (when.codes !== undefined) {
    if (facts.codes === undefined) return false
    const present = new Set(facts.codes)
    if (!when.codes.some((code) => present.has(code))) return false
  }
  if (when.chain !== undefined && facts.chain !== when.chain) return false
  if (when.jp !== undefined && facts.jp !== when.jp) return false
  if (when.candidates_gte !== undefined) {
    if (facts.candidates === undefined || facts.candidates < when.candidates_gte) return false
  }
  if (when.nll_gte !== undefined) {
    if (facts.nll === undefined || facts.nll < when.nll_gte) return false
  }
  if (when.abs_delta_nll_lt !== undefined) {
    if (facts.deltaNll === undefined || Math.abs(facts.deltaNll) >= when.abs_delta_nll_lt) return false
  }
  if (when.failures_gte !== undefined) {
    if (facts.failures === undefined || facts.failures < when.failures_gte) return false
  }
  return true
}

const SCOPE_RANK: Record<KbScope, number> = { analysis: 0, group: 1, general: 2 }
const CONFIDENCE_RANK: Record<KbConfidence, number> = { validated: 0, reviewed: 1, draft: 2, deprecated: 3 }

/** 命中的条目按 作用域 → 置信度 → id 排序；deprecated 永不命中。 */
export function matchKb(entries: readonly KbEntry[], facts: KbFacts, limit = 3): KbEntry[] {
  const hits = entries.filter((entry) => entry.confidence !== 'deprecated' && matchesWhen(entry.when, facts))
  hits.sort(
    (a, b) =>
      SCOPE_RANK[a.scope] - SCOPE_RANK[b.scope] ||
      CONFIDENCE_RANK[a.confidence] - CONFIDENCE_RANK[b.confidence] ||
      a.id.localeCompare(b.id),
  )
  return hits.slice(0, Math.max(0, limit))
}

/** 常驻目录行：只给 id，不给内容；控制在 ~120 字符内。 */
export function renderKbCatalog(entries: readonly KbEntry[], limit = 12): string {
  const live = entries.filter((entry) => entry.confidence !== 'deprecated')
  if (live.length === 0) return ''
  const shown = live.slice(0, Math.max(1, limit)).map((entry) => entry.id)
  const more = live.length > shown.length ? ' / …' : ''
  return `KB: ${live.length} 条（${shown.join(' / ')}${more}）`
}

/** 指针行：一次最多两条，明确"建议核对"（实测"可忽略"会被模型当成降权理由）。 */
export function renderKbPointer(matches: readonly KbEntry[], max = 1): string {
  if (matches.length === 0) return ''
  const shown = matches.slice(0, Math.max(1, max)).map((entry) => `kb:${entry.id} — ${entry.title}`)
  return `经验（建议核对）: ${shown.join('；')}`
}

/** 全文：给 `auto_pwa_knowledge` 的返回体。 */
export function renderKbEntry(entry: KbEntry): string {
  const meta = [entry.kind, entry.id, entry.confidence, entry.scope !== 'group' ? entry.scope : undefined]
    .filter((x): x is string => x !== undefined)
    .join(' · ')
  return `# ${entry.title}\n（${meta}）\n\n${entry.body}`
}

/**
 * digest 一行用的组合：目录（常驻）+ 指针（本步命中）。
 * 目录为空串表示库里没有可用条目；指针为空串表示本步不该提示。
 * 调用方负责按 `PWA_KB` 臂决定注入哪一段（off / catalog / pointer / full）。
 */
export function buildKbDigest(
  entries: readonly KbEntry[],
  facts: KbFacts,
  options: { catalogLimit?: number; matchLimit?: number } = {},
): { catalog: string; pointer: string } {
  const matches = matchKb(entries, facts, options.matchLimit ?? 1)
  return {
    catalog: renderKbCatalog(entries, options.catalogLimit ?? 12),
    pointer: renderKbPointer(matches, 1),
  }
}

/** 库版本：内容哈希（进 provenance / 使用日志，便于归因）。 */
export function kbVersion(entries: readonly KbEntry[]): string {
  const hash = createHash('sha256')
  for (const entry of entries) hash.update(`${entry.id}\u0000${entry.confidence}\u0000${entry.body}\u0000`)
  return hash.digest('hex').slice(0, 12)
}

/**
 * `run_fit` 两阶段提交的候选召回：先按**当前状态**（when 命中），再按**意图**
 * 的关键词（watcher 规则）。只负责"可能相关"，语义判断留给模型。
 */
export function selectReviewCandidates(
  entries: readonly KbEntry[],
  facts: KbFacts,
  intent: string,
  limit = 3,
  rules?: readonly WatchRule[],
): KbEntry[] {
  const picked: KbEntry[] = []
  const seen = new Set<string>()
  const add = (entry: KbEntry | undefined): void => {
    if (entry === undefined || seen.has(entry.id) || picked.length >= limit) return
    seen.add(entry.id)
    picked.push(entry)
  }
  for (const entry of matchKb(entries, facts, limit)) add(entry)
  if (intent.trim() !== '') {
    const hit = matchWatchRules(intent, rules)
    if (hit !== undefined) add(entries.find((entry) => entry.id === hit.cardId))
  }
  return picked
}

export interface KbSearchHit {
  entry: KbEntry
  score: number
  matched: string[]
}

function whenSearchText(when: KbWhen): string {
  return [when.phase?.join(' '), when.codes?.join(' '), when.chain, when.jp]
    .filter((x): x is string => typeof x === 'string' && x !== '')
    .join(' ')
    .toLowerCase()
}

/**
 * 经验库的**词法检索**（不依赖 embedding）。
 *
 * 这是 Phase 0 的召回端：给一段主 AI 记录/查询，按 id/title/body/when 加权
 * 打分并返回 top-k；分数与命中的字段会写回工具输出，便于人核对“为什么是它”。
 * 真正的 applicability 判断仍由 watcher/人完成，不由这个函数越权。
 */
export function searchKb(
  entries: readonly KbEntry[],
  query: string,
  limit = 3,
): KbSearchHit[] {
  const q = query.trim().toLowerCase()
  if (q === '') return []
  const terms = new Set<string>()
  for (const part of q.split(/[\s,，。；;：:、()（）\[\]【】"'“”‘’/\\|]+/)) {
    if (part.length >= 2) terms.add(part)
  }
  if (terms.size === 0) terms.add(q)
  const cap = Math.max(1, Math.min(10, Math.floor(limit)))
  const results: KbSearchHit[] = []
  for (const entry of entries) {
    const id = entry.id.toLowerCase()
    const title = entry.title.toLowerCase()
    const body = entry.body.toLowerCase()
    const when = whenSearchText(entry.when)
    let score = 0
    const matched = new Set<string>()
    if (id === q) {
      score += 100
      matched.add('id')
    } else if (q.length >= 2 && id.includes(q)) {
      score += 40
      matched.add('id')
    }
    if (title.includes(q)) {
      score += 30
      matched.add('title')
    }
    if (body.includes(q)) {
      score += 10
      matched.add('body')
    }
    if (when.includes(q)) {
      score += 20
      matched.add('when')
    }
    for (const term of terms) {
      if (term === q) continue
      if (id.includes(term)) {
        score += 15
        matched.add('id')
      }
      if (title.includes(term)) {
        score += 10
        matched.add('title')
      }
      if (body.includes(term)) {
        score += 4
        matched.add('body')
      }
      if (when.includes(term)) {
        score += 8
        matched.add('when')
      }
    }
    if (score > 0) results.push({ entry, score, matched: [...matched] })
  }
  return results
    .sort((a, b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id))
    .slice(0, cap)
}
