import { describe, expect, it } from 'vitest'
import { memoryArmFromEnv, renderDiaryText } from '../src/memory-arm.js'
import type { IterationRecord } from '../src/report.js'

const rec = (iter: number, over: Partial<IterationRecord> = {}): IterationRecord => ({
  iter,
  kind: 'added',
  title: `加 phi(${iter})`,
  nll: -1000 - iter,
  ...over,
})

describe('memory-arm：E6 的档位开关', () => {
  it('默认 on；非法值回落 on（拼错不能静默改变线上行为）', () => {
    expect(memoryArmFromEnv({})).toBe('on')
    expect(memoryArmFromEnv({ PWA_MEMORY_ARM: '' })).toBe('on')
    expect(memoryArmFromEnv({ PWA_MEMORY_ARM: 'fnll' })).toBe('on')
    expect(memoryArmFromEnv({ PWA_MEMORY_ARM: 'OFF' })).toBe('off') // 大小写不敏感
    expect(memoryArmFromEnv({ PWA_MEMORY_ARM: ' full ' })).toBe('full')
  })

  it('full 臂：逐轮铺开，不做折叠（这就是与 on 的唯一区别）', () => {
    const txt = renderDiaryText([rec(1, { changes: ['R_KK [1-] += phi(2170)'] }), rec(2)])
    expect(txt).toContain('全量日记')
    expect(txt).toContain('iter-001')
    expect(txt).toContain('iter-002')
    expect(txt).toContain('变更: R_KK [1-] += phi(2170)')
    // 没有摘要那种"代码折叠"的措辞
    expect(txt).not.toContain('折叠 rule=')
  })

  it('超预算时从**尾部**取，并显式说明被截断', () => {
    const records = Array.from({ length: 50 }, (_, i) => rec(i + 1))
    const txt = renderDiaryText(records, 600)
    expect(txt).toContain('预算内只显示最近')
    expect(txt).toContain('iter-050') // 最近的必须在
    expect(txt).not.toContain('iter-001') // 最早的被截掉
    // 不能悄悄截断：模型必须知道还有更多
    expect(txt).toMatch(/共 50 轮/)
  })

  it('空日记 → 空串（不注入必须是一个合法结果）', () => {
    expect(renderDiaryText([])).toBe('')
  })
})
