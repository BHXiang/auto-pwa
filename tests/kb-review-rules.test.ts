import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadKb, selectReviewCandidates } from '../src/kb.js'
import { loadWatchRules, matchWatchRules } from '../src/kb-watch.js'

/**
 * 随包知识包（`data/kb`）必须能被 run_fit 的两阶段复核召回。
 * 2026-11-28 P2s 实测：selectReviewCandidates 没传 rules，走的是编译时旧表，
 * 于是 four-body-topology 这类"文件里新增的卡"永远进不了复核候选。
 *
 * 这里不读 `~/.config/auto-pwa/kb`（测试机状态），只读随包的那一份；
 * 个人/分析级规则的叠加由 kb-watch 的其它测试覆盖。
 */
const KB = 'data/kb'
const INTENT = 'build 4-body skeleton: enumerate 2+2 and 1+3 partitions'

describe('随包知识包 + run_fit 复核召回', () => {
  let personal: string
  let saved: string | undefined

  beforeEach(() => {
    personal = mkdtempSync(join(tmpdir(), 'kb-home-'))
    saved = process.env.PWA_KB_DIR
    process.env.PWA_KB_DIR = personal
  })

  afterEach(() => {
    if (saved === undefined) delete process.env.PWA_KB_DIR
    else process.env.PWA_KB_DIR = saved
    rmSync(personal, { recursive: true, force: true })
  })

  it('随包包含 skill 引用的多体卡与 goal 模板', () => {
    const ids = loadKb(KB).entries.map((entry) => entry.id)
    for (const id of [
      'four-body-topology',
      'four-body-attempt-matrix',
      'four-body-pruning-combination',
      'four-body-goal-template',
      'hessian-decision',
    ]) {
      expect(ids).toContain(id)
    }
  })

  it('没有个人/分析规则时，随包规则仍然生效（开箱即用）', () => {
    const rules = loadWatchRules()
    expect(rules.some((rule) => rule.cardId === 'four-body-topology')).toBe(true)
    expect(matchWatchRules(INTENT, rules)?.cardId).toBe('four-body-topology')
  })

  it('intent 命中文件规则里的结构类卡片', () => {
    const picked = selectReviewCandidates(
      loadKb(KB).entries,
      { phase: 'propose' },
      INTENT,
      3,
      loadWatchRules(KB),
    )
    expect(picked.map((entry) => entry.id)).toContain('four-body-topology')
  })

  it('不传 rules 时退化为旧行为（不命中），说明修复是必要的', () => {
    const picked = selectReviewCandidates(loadKb(KB).entries, { phase: 'propose' }, INTENT, 3)
    expect(picked).toHaveLength(0)
  })

  it('fit 事实码仍然能命中对应的决策卡', () => {
    const picked = selectReviewCandidates(
      loadKb(KB).entries,
      { codes: ['hessian-indefinite'], phase: 'propose' },
      '',
      3,
      loadWatchRules(KB),
    )
    expect(picked.map((entry) => entry.id)).toContain('hessian-decision')
  })
})
