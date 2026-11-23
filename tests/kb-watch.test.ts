import { describe, expect, it } from 'vitest'
import { matchWatchRules, loadWatchRules } from '../src/kb-watch.js'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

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

describe('kb-watch 反重子规则 + 数据驱动规则', () => {
  it('反重子/宇称反号 → antibaryon-parity', () => {
    const hit = matchWatchRules('这条链是 K- + Lambdabar，中间态是反重子，PDG 的 P 要反号，不能直接抄 N1650 的 P=-1。')
    expect(hit?.cardId).toBe('antibaryon-parity')
  })

  it('watch-rules.json 可以覆盖/追加规则（不用重新编译）', () => {
    const root = mkdtempSync(join(tmpdir(), 'kb-watch-rules-'))
    try {
      writeFileSync(join(root, 'watch-rules.json'), JSON.stringify({
        rules: [{ cardId: 'custom-card', keywords: ['自定义触发词'] }],
      }))
      const rules = loadWatchRules(root)
      expect(rules.some((r) => r.cardId === 'custom-card')).toBe(true)
      expect(rules.some((r) => r.cardId === 'antibaryon-parity')).toBe(true)
      expect(matchWatchRules('这里出现自定义触发词', rules)?.cardId).toBe('custom-card')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('没有 watch-rules.json 时回退默认规则', () => {
    expect(loadWatchRules('/nonexistent').some((r) => r.cardId === 'antibaryon-parity')).toBe(true)
  })
})

describe('test-only watcher 触发词（N(1650)/R_KLbar 失败路径）', () => {
  it('watch-rules.test.json 只有 testOnly:true 才加载，并标记 testOnly', () => {
    const root = mkdtempSync(join(tmpdir(), 'kb-watch-testonly-'))
    try {
      writeFileSync(
        join(root, 'watch-rules.test.json'),
        JSON.stringify({
          testOnly: true,
          note: 'TEST ONLY',
          rules: [{ cardId: 'antibaryon-parity', keywords: ['n(1650)', 'r_klbar'] }],
        }),
      )
      const hit = matchWatchRules('把 N(1650) 加到 R_KLbar 的 [0.5-]', loadWatchRules(root))
      expect(hit?.cardId).toBe('antibaryon-parity')
      expect(hit?.testOnly).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('生产默认规则不会命中 N(1650)/R_KLbar', () => {
    expect(matchWatchRules('把 N(1650) 加到 R_KLbar')).toBeUndefined()
  })

  it('testOnly:false 的文件不加载', () => {
    const root = mkdtempSync(join(tmpdir(), 'kb-watch-testonly-off-'))
    try {
      writeFileSync(
        join(root, 'watch-rules.test.json'),
        JSON.stringify({ testOnly: false, rules: [{ cardId: 'antibaryon-parity', keywords: ['n(1650)'] }] }),
      )
      expect(matchWatchRules('N(1650)', loadWatchRules(root))).toBeUndefined()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('watch 规则分层（个人/组级 + 分析级）', () => {
  it('读个人 watch-rules.json；分析级覆盖同 cardId', () => {
    const personal = mkdtempSync(join(tmpdir(), 'kb-watch-personal-'))
    const root = mkdtempSync(join(tmpdir(), 'kb-watch-analysis-'))
    const saved = process.env.PWA_KB_DIR
    try {
      writeFileSync(
        join(personal, 'watch-rules.json'),
        JSON.stringify({ rules: [
          { cardId: 'personal-card', keywords: ['个人触发'] },
          { cardId: 'shared-card', keywords: ['personal'] },
        ] }),
      )
      writeFileSync(
        join(root, 'watch-rules.json'),
        JSON.stringify({ rules: [
          { cardId: 'analysis-card', keywords: ['分析触发'] },
          { cardId: 'shared-card', keywords: ['analysis'] },
        ] }),
      )
      process.env.PWA_KB_DIR = personal
      const rules = loadWatchRules(root)
      const ids = rules.map((rule) => rule.cardId)
      expect(ids).toContain('personal-card')
      expect(ids).toContain('analysis-card')
      expect(rules.find((rule) => rule.cardId === 'shared-card')?.keywords).toEqual(['analysis'])
      expect(matchWatchRules('这里说分析触发', rules)?.cardId).toBe('analysis-card')
    } finally {
      if (saved === undefined) delete process.env.PWA_KB_DIR
      else process.env.PWA_KB_DIR = saved
      rmSync(personal, { recursive: true, force: true })
      rmSync(root, { recursive: true, force: true })
    }
  })
})
