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
 *
 * 归一化解决"分隔符不同"：`phi_2170` / `phi(2170)` / `phi2170` 归一化后是同一个串，
 * `rho3_1690` / `rho_3(1690)` / `rho3(1690)` 也是（都变成 `rho31690`）。
 * 但它解决不了**少写一个关键字**或**顺序颠倒**：
 *   查询 `rho 1690`（漏了 "3"）→ 归一化是 `rho1690`，在 `rho31690` 里找不到；
 *   查询 `1690 rho3` → 归一化是 `1690rho3`，同样找不到。
 * 这两种是**假阴性**：模型据此判定"没试过"，于是重测——正是记忆系统要防的错误。
 *
 * 所以再加一层**关键字匹配**：把名字切成字母段与数字段（`rho_3(1690)` → `rho`,`3`,`1690`），
 * 查询的全部关键字都出现即命中，与顺序、分隔符、关键字个数无关。
 * 代价是**放宽召回**：`rho 1690` 也会命中 `rho(1690)` 之类；`K_1410` 会一并命中 `K1_1410`。
 * 对"找证据"是对的取舍——多返回一条，模型读一眼就能排除；漏一条，它再也看不见。
 * 分辨力仍在：`phi 3` 不命中 `phi(2170)`（缺 `3`），`K1` 不命中 `K2_1430`。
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

export interface TokenHit extends NormalizedHit {
  /** 命中路径：原文 / 归一化 / 关键字（后者是放宽召回的那一层）。 */
  via: 'raw' | 'normalized' | 'tokens'
}

interface Tok {
  s: string
  start: number
  end: number
}

/** 把文本切成字母段与数字段（`K2*_1430` → `k`,`2`,`1430`）。顺序即出现顺序。 */
export function tokenize(text: string): string[] {
  return scanTokens(text).map((t) => t.s)
}

function scanTokens(text: string): Tok[] {
  const out: Tok[] = []
  const re = /[A-Za-z]+|\d+/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    out.push({ s: m[0].toLowerCase(), start: m.index, end: m.index + m[0].length })
  }
  return out
}

/**
 * 关键字匹配：查询的**全部** token 都出现在文本里即命中（顺序无关）。
 *
 * `rho3_1690` / `rho3(1690)` / `rho_3(1690)` / `rho 3 1690` → 都是 `rho`,`3`,`1690`；
 * `phi 3` 则**不会**命中 `phi(2170)`（缺 `3`），这正是想要的分辨力。
 * 空 token（纯中文/纯标点）返回 undefined，调用方回落到子串匹配。
 */
export function matchTokens(text: string, needle: string): TokenHit | undefined {
  const want = tokenize(needle)
  if (want.length === 0) return undefined
  const toks = scanTokens(text)
  const have = new Set(toks.map((t) => t.s))
  for (const w of want) if (!have.has(w)) return undefined
  // 开窗锚点：取文本里**第一个**命中的查询 token 的位置；末尾取最后一个命中 token。
  const wantSet = new Set(want)
  const hits = toks.filter((t) => wantSet.has(t.s))
  const first = hits[0]
  const last = hits[hits.length - 1]
  if (first === undefined || last === undefined) return undefined
  let end = last.end
  while (end < text.length && /[)\]}]/.test(text[end]!)) end += 1
  return { start: first.start, end, via: 'tokens' }
}

/**
 * 三段式名字匹配：原文 → 归一化 → 关键字。
 * 前面能命中就不走后面（精确优先，避免不必要的放宽）。
 */
export function matchName(text: string, needle: string): TokenHit | undefined {
  const raw = text.indexOf(needle)
  if (needle !== '' && raw >= 0) return { start: raw, end: raw + needle.length, via: 'raw' }
  const norm = findNormalized(text, needle)
  if (norm !== undefined) return { ...norm, via: 'normalized' }
  return matchTokens(text, needle)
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
  const hit = matchName(text, needle)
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
