/**
 * 名字/文本的归一化检索原语。
 *
 * 为什么需要它（实测教训）：同一个态在仓库里有至少三套写法——
 *   `phi(2170)`（config.yml / PDG 名）
 *   `phi_2170`（trial 目录名、sanitize 后的标识）
 *   `phi2170` （模型顺手敲的）
 * `auto_pwa_history(needle)` 原来用 `String.includes` 精确匹配，`git log -S` 更是逐字节
 * pickaxe，于是"同一个态"在检索层成了三个不同的东西：模型必须猜对拼写才能召回。
 *
 * 归一规则与 `state-digest` 里的 tried 索引一致（去掉 `* _ ( )` 与空白、忽略大小写），
 * 但**不**去 `+/-`：`K*(1410)+` 与 `K*(1410)-` 是两个不同电荷的态。
 */

/** 抹平 `* _ ( )` 与空白、忽略大小写。中文/数字原样保留。 */
export function normKey(s: string): string {
  return s.toLowerCase().replace(/[*_()\s]/g, '')
}

export interface NormalizedHit {
  /** 命中的起始位置（**原文**坐标）。 */
  start: number
  /** 命中的结束位置（原文坐标，开区间）。 */
  end: number
}

/**
 * 在 `text` 里找 `needle`，先按原文精确匹配，失败再按归一化匹配。
 * 归一化匹配会把坐标映射回原文（逐字符建索引表），因此可以安全地做开窗。
 */
export function findNormalized(text: string, needle: string): NormalizedHit | undefined {
  if (needle === '') return undefined
  const raw = text.indexOf(needle)
  if (raw >= 0) return { start: raw, end: raw + needle.length }

  const target = normKey(needle)
  if (target === '') return undefined

  let norm = ''
  const map: number[] = []
  for (let i = 0; i < text.length; i += 1) {
    const c = normKey(text[i]!)
    if (c === '') continue
    norm += c
    for (let k = 0; k < c.length; k += 1) map.push(i)
  }
  const at = norm.indexOf(target)
  if (at < 0) return undefined
  const start = map[at]
  // 归一化会吞掉 `)`，结束位置取**归一化最后一个字符**对应的原文字符 +1，
  // 再把紧随其后的右括号吃回来（否则 `phi2170` 命中 `phi(2170)` 时窗口会缺 `)`）。
  const tail = map[at + target.length - 1]
  if (start === undefined || tail === undefined) return undefined
  let end = tail + 1
  while (end < text.length && /[)\]}]/.test(text[end]!)) end += 1
  return { start, end }
}

/**
 * 截取命中点附近的一段（±`radius` 字符）。
 *
 * 用于 `auto_pwa_history`：原来的 `slice(0, 120)` 让"命中"与"看见证据"脱钩——
 * needle 在第 300 字命中，返回的 120 字里没有 needle（实测 P3R iter-011 的
 * "似然多峰"）。给定 needle 时改为开窗；没给 needle 时保持旧的短截断，避免
 * 无谓地放大注入。
 */
export function excerpt(text: string, needle: string | undefined, radius = 60, fallbackLen = 120): string {
  if (needle === undefined || needle === '') {
    return text.length <= fallbackLen ? text : `${text.slice(0, fallbackLen - 1)}…`
  }
  const hit = findNormalized(text, needle)
  if (hit === undefined) {
    return text.length <= fallbackLen ? text : `${text.slice(0, fallbackLen - 1)}…`
  }
  const start = Math.max(0, hit.start - radius)
  const end = Math.min(text.length, hit.end + radius)
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`
}

/**
 * 从一个名字派生出仓库里可能出现的其它写法（给 `git log -S` 这种**只能精确匹配**的
 * 检索兜底）。不做语义猜测，只做四类机械变形：
 *   `K1_1410` → `K1(1410)`；`phi(2170)` → `phi2170` / `phi_2170`；去星号。
 */
export function nameVariants(name: string): string[] {
  const s = name.trim()
  if (s === '') return []
  const out = new Set<string>([s])

  const underscore = /^([^_]+)_(\d+(?:\.\d+)?)$/.exec(s)
  if (underscore !== null) out.add(`${underscore[1]}(${underscore[2]})`)

  const paren = /^([A-Za-z0-9*]+)\((\d+(?:\.\d+)?)\)$/.exec(s)
  if (paren !== null) {
    out.add(`${paren[1]}${paren[2]}`)
    out.add(`${paren[1]}_${paren[2]}`)
  }

  // 没有分隔符的写法（模型顺手敲的 `phi2170`）→ 拆出尾部数字
  const bare = /^([A-Za-z*]+[A-Za-z])(\d{3,})$/.exec(s)
  if (bare !== null) {
    out.add(`${bare[1]}_${bare[2]}`)
    out.add(`${bare[1]}(${bare[2]})`)
  }

  out.add(s.replace(/\*/g, ''))
  return [...out].filter((x) => x !== '')
}
