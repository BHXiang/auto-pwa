import { describe, expect, it } from 'vitest'
import { excerpt, findNormalized, matchName, matchTokens, nameVariants, normKey, tokenize } from '../src/name-key.js'

describe('name-key：名字归一与开窗', () => {
  it('抹平括号/星号/下划线/空白与大小写，但**不**抹平电荷', () => {
    expect(normKey('phi(2170)')).toBe(normKey('phi_2170'))
    expect(normKey('K2*_1430')).toBe(normKey('K2(1430)'))
    expect(normKey('Lambda 1670')).toBe(normKey('Lambda1670'))
    // 电荷是物理差异，不能归一掉（K*(1410)+ 与 K*(1410)- 是两个态）
    expect(normKey('K*(1410)+')).not.toBe(normKey('K*(1410)-'))
  })

  it('findNormalized 先精确匹配，再按归一化匹配并把坐标映射回原文', () => {
    const text = '本轮把 phi(2170) 加进 R_KK，NLL 下降 1280'
    const raw = findNormalized(text, 'phi(2170)')
    expect(raw).toBeDefined()
    expect(text.slice(raw!.start, raw!.end)).toBe('phi(2170)')

    // 换一种写法仍应命中（实测：模型常敲 phi_2170 / phi2170）
    const alt = findNormalized(text, 'phi2170')
    expect(alt).toBeDefined()
    expect(text.slice(alt!.start, alt!.end)).toBe('phi(2170)')
  })

  it('findNormalized 找不到时返回 undefined（不瞎猜）', () => {
    expect(findNormalized('本轮把 phi(2170) 加进 R_KK', 'f0(1500)')).toBeUndefined()
    expect(findNormalized('任意文本', '')).toBeUndefined()
  })

  it('excerpt 在**命中点开窗**——这是 BUG-1 的回归用例', () => {
    // 实测事故：P3R iter-011 的 conclusion 284 字，"似然多峰"在第 ~230 字，
    // 旧的 slice(0,120) 让 needle 命中却看不见证据。
    const conclusion = `${'收敛确认轮：config 与 iter-010 完全相同，用 10 个全新随机初值重拟。'.repeat(4)}4/10 初值收敛到该极小，其余落在多个局部极小（说明似然多峰）`
    expect(conclusion.indexOf('似然多峰')).toBeGreaterThan(120)

    const win = excerpt(conclusion, '似然多峰', 60)
    expect(win).toContain('似然多峰')
    expect(win.length).toBeLessThan(conclusion.length) // 仍是开窗，不是整段复制
    expect(win.startsWith('…')).toBe(true)
  })

  it('excerpt 不给 needle 时保持旧的短截断（不放大注入）', () => {
    const long = 'x'.repeat(400)
    expect(excerpt(long, undefined, 60, 120).length).toBe(120)
    expect(excerpt('短文本', undefined)).toBe('短文本')
  })

  it('tokenize 把名字切成字母段与数字段（顺序即出现顺序）', () => {
    expect(tokenize('rho_3(1690)')).toEqual(['rho', '3', '1690'])
    expect(tokenize('rho3_1690')).toEqual(['rho', '3', '1690'])
    expect(tokenize('K2*_1430')).toEqual(['k', '2', '1430'])
    expect(tokenize('Lambda1670')).toEqual(['lambda', '1670'])
    expect(tokenize('似然多峰')).toEqual([])
  })

  it('matchName 三段式：rho3_1690 / rho3(1690) / rho_3(1690) / "rho 3 1690" 全部互通', () => {
    const targets = ['rho3_1690 加入 R_KK', 'rho3(1690) 被拒', 'rho_3(1690) 显著']
    const queries = ['rho3_1690', 'rho3(1690)', 'rho_3(1690)', 'rho 3 1690', '1690 rho3']
    for (const t of targets) {
      for (const q of queries) {
        expect(matchName(t, q), `${q} 应命中 ${t}`).toBeDefined()
      }
    }
  })

  it('关键字匹配有分辨力：phi 3 不命中 phi(2170)', () => {
    expect(matchName('本轮加 phi(2170)', 'phi 3')).toBeUndefined()
    expect(matchName('本轮加 phi_3(1850)', 'phi 3')).toBeDefined()
    // 同一族但不同数字：K1 命中 K1_1410，不命中 K2_1430
    expect(matchName('加 K1_1410', 'K1')).toBeDefined()
    expect(matchName('加 K2_1430', 'K1')).toBeUndefined()
  })

  it('matchName 给出命中路径：原文 → 归一化 → 关键字', () => {
    expect(matchName('加 phi(2170)', 'phi(2170)')!.via).toBe('raw')
    // 只差分隔符 → 归一化层就够
    expect(matchName('加 phi(2170)', 'phi2170')!.via).toBe('normalized')
    expect(matchName('加 rho_3(1690)', 'rho3(1690)')!.via).toBe('normalized')
    // 缺一个关键字 / 顺序颠倒 → 只有关键字层能命中（这正是 token 层的增量）
    expect(matchName('加 rho_3(1690)', 'rho 1690')!.via).toBe('tokens')
    expect(matchName('加 rho_3(1690)', '1690 rho3')!.via).toBe('tokens')
    // 纯中文 needle → 原文命中；找不到就找不到
    expect(matchName('说明似然多峰', '似然多峰')!.via).toBe('raw')
    expect(matchName('似然多峰', '不存在')).toBeUndefined()
  })

  it('nameVariants 只做机械变形，不猜语义', () => {
    expect(nameVariants('K1_1410')).toContain('K1(1410)')
    expect(nameVariants('phi(2170)')).toContain('phi2170')
    expect(nameVariants('phi(2170)')).toContain('phi_2170')
    expect(nameVariants('K2*_1430')).toContain('K2_1430')
    // 模型顺手敲的裸写法：phi2170 → phi_2170 / phi(2170)
    expect(nameVariants('phi2170')).toContain('phi(2170)')
    expect(nameVariants('Lambda1670')).toContain('Lambda(1670)')
    expect(nameVariants('')).toEqual([])
    // 原始拼写保留在第一位（调用方先试原样）
    expect(nameVariants('phi(2170)')[0]).toBe('phi(2170)')
  })
})
