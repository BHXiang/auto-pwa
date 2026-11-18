import { describe, expect, it } from 'vitest'
import { excerpt, findNormalized, nameVariants, normKey } from '../src/name-key.js'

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
