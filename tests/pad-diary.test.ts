import { describe, expect, it } from 'vitest'
import { padRecords, sanitizePad, shiftIterRefs } from '../scripts/pad-diary.js'
import type { IterationRecord } from '../src/report.js'

const rec = (iter: number, over: Partial<IterationRecord> = {}): IterationRecord => ({
  iter,
  kind: 'added',
  title: `iter-${String(iter).padStart(3, '0')} 加 phi(2170)`,
  ...over,
})

describe('pad-diary：把日记垫长（E6 用）', () => {
  it('垫出来的在前、真实记录顺延到末尾（"最近一轮"必须仍是真实的）', () => {
    const real = [rec(1), rec(2), rec(3)]
    const pad = [rec(1), rec(2)]
    const out = padRecords(real, pad, 7, true)
    expect(out).toHaveLength(7)
    expect(out.slice(0, 4).every((r) => r.title.startsWith('[垫]'))).toBe(true)
    // 真实的 3 条被顺延到 5,6,7
    expect(out.slice(4).map((r) => r.iter)).toEqual([5, 6, 7])
    expect(out.at(-1)!.title).toContain('加 phi(2170)')
  })

  it('去语义化：垫出来的轮次不带基线/否决/结论（否则 fold 会把它们当本分析的状态）', () => {
    // 实测事故：200 轮带语义的 padding 让 fold 把基线定到一条垫记录 iter-014（confidence=high），
    // "已否决"从 0 涨到 50 条 → E6 测的就不是"历史变长"，而是"抵抗冲突历史"。
    const dirty = rec(1, {
      title: '回滚 iter-004：K2_1430 加入后 NLL +134',
      conclusion: '基线仍为 iter-009',
      changes: ['R_KK [1-] += K2_1430'],
    })
    const s = sanitizePad(dirty, 7)
    expect(s.iter).toBe(7)
    expect(s.kind).toBe('other')
    expect(s.title).not.toContain('回滚')
    expect(s.title.startsWith('[垫]')).toBe(true)
    expect(s.conclusion).toBeUndefined()
    expect(s.changes).toBeUndefined()
  })

  it('保留语义模式（--no-sanitize）用于 decoy 实验，内容原样', () => {
    const pad = [rec(1, { title: '回滚 iter-004' })]
    const out = padRecords([rec(1)], pad, 3, false)
    expect(out[0]!.title).toContain('回滚')
    expect(out[0]!.iter).toBe(1)
  })

  it('真实记录里的轮次引用要跟着顺延（否则基线规则会指向垫出来的轮次）', () => {
    // 实测原话："最终复核确认收敛：NLL 与 iter-005 一致" → 顺延后必须指向新的 iter-199
    expect(shiftIterRefs('NLL 与 iter-005 一致', 194, 6)).toBe('NLL 与 iter-199 一致')
    // 超出本分析最大轮次的引用不动（可能是别的分析/别的编号）
    expect(shiftIterRefs('见 iter-999', 194, 6)).toBe('见 iter-999')
    // 词边界：iter-0051 不该被当成 iter-005
    expect(shiftIterRefs('x iter-0051 y', 10, 6)).toBe('x iter-0051 y')
  })
})
