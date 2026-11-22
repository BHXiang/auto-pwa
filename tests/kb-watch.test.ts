import { describe, expect, it } from 'vitest'
import { matchWatchRules } from '../src/kb-watch.js'

describe('kb-watch 关键词匹配', () => {
  it('mass 的 10σ 直觉 → mass-vs-pdg-spread', () => {
    const hit = matchWatchRules('1.460 和 1.522 差 62 MeV，约 10σ，这个结果不可靠，应该放宽下界重拟合。')
    expect(hit?.cardId).toBe('mass-vs-pdg-spread')
    expect(hit?.keyword.length).toBeGreaterThan(0)
    expect(hit?.excerpt).toContain('10σ')
  })

  it('撞边界 → boundary-decision；Hessian → hessian-decision', () => {
    expect(matchWatchRules('3 个参数撞边界，先放宽 free_range。')?.cardId).toBe('boundary-decision')
    expect(matchWatchRules('这个 Hessian 非正定，误差不可信。')?.cardId).toBe('hessian-decision')
  })

  it('同 J^P 多候选 → wide-mass-scan', () => {
    expect(matchWatchRules('同 J^P 有 3 个 further state，不知道是哪个态，只能一个一个试。')?.cardId).toBe('wide-mass-scan')
  })

  it('取最长关键词（更具体）', () => {
    const hit = matchWatchRules('Hessian 非正定，所以误差不可信。')
    expect(hit?.keyword).toBe('hessian 非正定')
  })

  it('复述整条注入行时不触发（防循环）；只提到 kb: id 不抑制', () => {
    expect(matchWatchRules('经验（建议核对）: 你刚才提到“不可靠”；可对照 kb:mass-vs-pdg-spread')).toBeUndefined()
    // 真实 reasoning 会提到卡片 id，这不应把命中误杀
    expect(matchWatchRules('看到 kb:boundary-decision，说撞边界')?.cardId).toBe('boundary-decision')
  })

  it('没有关键词 / 空文本 → 不触发（健康状态不误报）', () => {
    expect(matchWatchRules('下一步跑 evaluate 看 pull 分布，然后写 note。')).toBeUndefined()
    expect(matchWatchRules('')).toBeUndefined()
  })
})
