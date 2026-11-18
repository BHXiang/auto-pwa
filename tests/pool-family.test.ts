import { describe, expect, it } from 'vitest'
import { familyKey } from '../scripts/pool-scan.js'

/**
 * 族键是"候选池分母"的唯一来源，错一个字母分母就虚高/虚低，
 * 而分母直接决定"AI 少试了多少"这句话能不能说。
 */
describe('pool-scan：物理态族键', () => {
  it('电荷成员合回同一族（+ - 0 ~0）', () => {
    const k2 = ['K(2)*(1430)+', 'K(2)*(1430)-', 'K(2)*(1430)0', 'K(2)*(1430)~0']
    expect(new Set(k2.map(familyKey)).size).toBe(1)
    expect(familyKey('K(2)*(1430)+')).toBe('K(2)*(1430)')
  })

  it('反粒子的 Kbar 写法必须归一（这是最容易漏的一处）', () => {
    // 实测：库里同时存在 K*(1410)+ 与 Kbar^*(1410)0，纯字符串去重合不上
    expect(familyKey('Kbar^*(1410)0')).toBe(familyKey('K*(1410)+'))
    expect(familyKey('Kbar_2^*(1430)0')).toBe(familyKey('K(2)*(1430)+'))
    expect(familyKey('Kbar_3^*(1780)0')).toBe(familyKey('K(3)*(1780)+'))
    // 重味态同样处理（advisory 层才会去剔）
    expect(familyKey('Dbar^*(2007)0')).toBe(familyKey('D*(2007)0'))
  })

  it('自共轭态原样保留，不误并', () => {
    expect(familyKey('phi(1020)')).toBe('phi(1020)')
    expect(familyKey('eta')).toBe('eta')
    // phi(2170)+ 与 phi(2170)- 是同一族；但 phi(1020) 与 phi(2170) 不是
    expect(familyKey('phi(2170)+')).toBe(familyKey('phi(2170)-'))
    expect(familyKey('phi(1020)')).not.toBe(familyKey('phi(2170)'))
  })

  it('不同自旋/不同质量不属于同一族', () => {
    expect(familyKey('K(2)*(1430)+')).not.toBe(familyKey('K(3)*(1780)+'))
    expect(familyKey('K*(1410)+')).not.toBe(familyKey('K*(1680)+'))
  })
})
