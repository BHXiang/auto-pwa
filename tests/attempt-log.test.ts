import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AttemptLog, EVALUATE_DNLL_FLOOR, needsEvaluation, renderAttemptsBlock, summarizeAttempts, type AttemptRecord } from '../src/attempt-log.js'
import { buildStateDigest } from '../src/state-digest.js'

const rec = (over: Partial<AttemptRecord> & Pick<AttemptRecord, 'iter' | 'op' | 'candidate' | 'outcome'>): AttemptRecord => over

describe('attempt-log：尝试账本', () => {
  it('append/readAll 往返，且丢掉 undefined（写进去的每一行都能读回）', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-pwa-attempts-'))
    try {
      const log = new AttemptLog(root)
      log.append(rec({ iter: 2, op: 'add', candidate: 'K3*(1780)+', outcome: 'rejected', reason: 'ΔNLL 不显著', deltaNll: 12 }))
      log.append(rec({ iter: 2, op: 'add', candidate: 'K4*(2045)-', outcome: 'failed', reason: 'OOM' }))
      const all = log.readAll()
      expect(all).toHaveLength(2)
      expect(all[0]).toMatchObject({ iter: 2, candidate: 'K3*(1780)+', outcome: 'rejected', deltaNll: 12 })
      // undefined 字段不能出现在落盘 JSON 里
      const raw = readFileSync(join(root, 'ATTEMPTS.jsonl'), 'utf8')
      expect(raw).not.toContain('undefined')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('同 (iter, op, candidate) 幂等：重跑 note 不会写重复行', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-pwa-attempts-dup-'))
    try {
      const log = new AttemptLog(root)
      expect(log.append(rec({ iter: 5, op: 'add', candidate: 'phi(2170)', outcome: 'kept' }))).toBe(true)
      expect(log.append(rec({ iter: 5, op: 'add', candidate: 'phi(2170)', outcome: 'rejected' }))).toBe(false)
      expect(log.readAll()).toHaveLength(1)
      // 同一候选在**不同轮**重测是允许的（那正是"重测"要记录的东西）
      expect(log.append(rec({ iter: 6, op: 'add', candidate: 'phi(2170)', outcome: 'rejected' }))).toBe(true)
      expect(log.readAll()).toHaveLength(2)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('坏行跳过：一行写坏不能让整本账不可用', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-pwa-attempts-bad-'))
    try {
      writeFileSync(join(root, 'ATTEMPTS.jsonl'), '{"iter":1,"op":"add","candidate":"x","outcome":"kept"}\n{ broken\n')
      expect(new AttemptLog(root).readAll()).toHaveLength(1)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('summarize 区分"忘了重测"与"基线变了重测"', () => {
    // 实测语料：P1 的 K3*(1780)+ 在 i2/i4/i5 被测了三次且从未被接受
    const records = [
      rec({ iter: 2, op: 'add', candidate: 'K3*(1780)+', outcome: 'rejected' }),
      rec({ iter: 4, op: 'add', candidate: 'K3*(1780)+', outcome: 'rejected' }), // 重测（未标基线变化）
      rec({ iter: 5, op: 'add', candidate: 'K3*(1780)+', outcome: 'rejected', baselineChanged: true }), // 合理重测
      rec({ iter: 7, op: 'add', candidate: 'phi(1680)', outcome: 'rejected', baselineChanged: true }), // 合理重测（首见）
      rec({ iter: 8, op: 'add', candidate: 'phi(1680)', outcome: 'failed', reason: 'OOM' }),
    ]
    const s = summarizeAttempts(records)
    expect(s.total).toBe(5)
    expect(s.wasted).toBe(5) // 全是 rejected/failed
    // i4 与 i8 各算一次重复；i5 标了 baselineChanged 不算
    expect(s.repeat).toBe(2)
    expect(s.lastFailures).toHaveLength(3)
    expect(s.lastFailures.at(-1)!.candidate).toBe('phi(1680)')
  })

  it('渲染有预算、只报失败，kept 不重复列出，且给出候选名清单', () => {
    const s = summarizeAttempts([
      rec({ iter: 1, op: 'add', candidate: 'phi(2170)', outcome: 'kept' }),
      rec({ iter: 2, op: 'topology', candidate: '1+3', outcome: 'failed', reason: 'NLL 崩到 +28315.96', deltaNll: 28315 }),
      rec({ iter: 3, op: 'add', candidate: 'K3*(1780)+', outcome: 'rejected', deltaNll: 12 }),
    ])
    const block = renderAttemptsBlock(s, 220)
    expect(block).toContain('试过·未成')
    expect(block).toContain('被拒 1')
    expect(block).toContain('失败 1')
    // 候选名清单是回答"X 试过没有"的唯一入口
    expect(block).toContain('1+3')
    expect(block).toContain('K3*(1780)+')
    expect(block).toContain('最近失败')
    expect(block).not.toContain('phi(2170)')
    expect(block.length).toBeLessThanOrEqual(220)

    // 全 kept + 无诊断 → 不渲染（不占预算）
    expect(renderAttemptsBlock(summarizeAttempts([rec({ iter: 1, op: 'add', candidate: 'a', outcome: 'kept' })]))).toBe('')
    expect(renderAttemptsBlock(summarizeAttempts([]))).toBe('')
  })

  it('needsEvaluation 不分正负：大幅**变差**同样值得看', () => {
    expect(needsEvaluation(-12)).toBe(true)
    // 关键：ΔNLL > 0（变差）也要看——"NLL 变差但形状变好"只发生在这类尝试上
    expect(needsEvaluation(12)).toBe(true)
    expect(needsEvaluation(3)).toBe(false)
    expect(needsEvaluation(undefined)).toBe(false)
    expect(needsEvaluation(3, 2)).toBe(true)
  })

  it('evaluated/affected/quality 往返，且 unevaluatedSignificant 只数"值得看却没看"的', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-pwa-attempts-eval-'))
    try {
      const log = new AttemptLog(root)
      log.append(
        rec({
          iter: 5,
          op: 'add',
          candidate: 'K4*(2045)-',
          outcome: 'kept',
          deltaNll: -25.3,
          evaluated: true,
          affected: [{ dist: 'm_R_KK', dMaxPull: -0.6, dChi2Ndf: -0.19, worstCenters: [2.31] }],
          quality: { maxPull: 3.97, worstChi2Ndf: 1.39, worstDist: 'm_R_Keta' },
        }),
      )
      log.append(rec({ iter: 5, op: 'add', candidate: 'X', outcome: 'rejected', deltaNll: 40 })) // 显著但没看
      log.append(rec({ iter: 5, op: 'add', candidate: 'Y', outcome: 'rejected', deltaNll: 2 })) // 不显著也不必看

      const all = log.readAll()
      expect(all[0]!.affected?.[0]).toMatchObject({ dist: 'm_R_KK', dMaxPull: -0.6 })
      expect(all[0]!.quality?.worstDist).toBe('m_R_Keta')

      const s = summarizeAttempts(all)
      expect(s.unevaluatedSignificant).toBe(1)
      expect(EVALUATE_DNLL_FLOOR).toBe(10)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('digest 只在给了 attempts 时才多出这一块', () => {
    const records = [{ iter: 3, kind: 'added' as const, title: '加 K1_1410', nll: -120 }]
    const without = buildStateDigest({ analysisRoot: '/x', records })
    expect(without).not.toContain('试过·未成')

    const withAttempts = buildStateDigest({
      analysisRoot: '/x',
      records,
      attempts: [rec({ iter: 2, op: 'add', candidate: 'K3*(1780)+', outcome: 'failed', reason: 'NaN' })],
    })
    expect(withAttempts).toContain('试过·未成')
    expect(withAttempts).toContain('K3*(1780)+')
  })
})
