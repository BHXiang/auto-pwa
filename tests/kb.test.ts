import { describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildKbDigest,
  loadKb,
  matchKb,
  matchesWhen,
  mergeKbLayers,
  parseKbEntry,
  renderKbCatalog,
  renderKbEntry,
  renderKbPointer,
  type KbEntry,
} from '../src/kb.js'

const PLAYBOOK = `---
id: wide-mass-scan
title: 同 J^P 多候选的宽质量扫描
kind: playbook
scope: group
confidence: reviewed
when:
  phase: [propose]
  jp: "0-"
  candidates_gte: 2
applies_to:
  engine: "ctpwa >=0.9"
---
先看 pull 区，再扫质量。`

describe('kb 解析', () => {
  it('解析 front-matter 与正文', () => {
    const { entry, warning } = parseKbEntry(PLAYBOOK, '/x/wide.md', 'playbook')
    expect(warning).toBeUndefined()
    expect(entry?.id).toBe('wide-mass-scan')
    expect(entry?.kind).toBe('playbook')
    expect(entry?.when).toEqual({ phase: ['propose'], jp: '0-', candidates_gte: 2 })
    expect(entry?.appliesTo?.engine).toBe('ctpwa >=0.9')
    expect(entry?.body).toBe('先看 pull 区，再扫质量。')
  })

  it('缺 front-matter / 缺 id 都是 warning，不抛错', () => {
    expect(parseKbEntry('no front matter', '/x/a.md', 'card').warning).toContain('缺 front-matter')
    const noId = parseKbEntry('---\ntitle: t\n---\nbody', '/x/b.md', 'card')
    expect(noId.warning).toContain('缺 id 或 title')
  })

  it('YAML 坏掉时返回 warning', () => {
    const bad = parseKbEntry('---\nid: [unclosed\n---\nbody', '/x/c.md', 'card')
    expect(bad.warning).toContain('YAML 解析失败')
  })

  it('kind 缺省按目录，confidence 缺省 draft', () => {
    const { entry } = parseKbEntry('---\nid: a\ntitle: t\n---\nbody', '/x/a.md', 'card')
    expect(entry?.kind).toBe('card')
    expect(entry?.confidence).toBe('draft')
  })
})

describe('kb 匹配', () => {
  const { entry } = parseKbEntry(PLAYBOOK, '/x/wide.md', 'playbook')
  const playbook = entry!

  it('全部条件成立才命中', () => {
    expect(matchesWhen(playbook.when, { phase: 'propose', jp: '0-', candidates: 3 })).toBe(true)
    expect(matchesWhen(playbook.when, { phase: 'converge', jp: '0-', candidates: 3 })).toBe(false)
    expect(matchesWhen(playbook.when, { phase: 'propose', jp: '1-', candidates: 3 })).toBe(false)
    expect(matchesWhen(playbook.when, { phase: 'propose', jp: '0-', candidates: 1 })).toBe(false)
  })

  it('事实缺失时不匹配（不猜）', () => {
    expect(matchesWhen(playbook.when, { phase: 'propose' })).toBe(false)
    expect(matchesWhen({ codes: ['nll-sentinel'] }, {})).toBe(false)
  })

  it('空 when 不匹配；always 才常驻', () => {
    expect(matchesWhen({}, { phase: 'propose' })).toBe(false)
    expect(matchesWhen({ always: true }, {})).toBe(true)
  })

  it('症状码是"任一命中"', () => {
    expect(matchesWhen({ codes: ['a', 'b'] }, { codes: ['b', 'c'] })).toBe(true)
    expect(matchesWhen({ codes: ['a'] }, { codes: ['b'] })).toBe(false)
  })

  it('deprecated 永不命中；作用域/置信度排序', () => {
    const mk = (over: Partial<KbEntry>): KbEntry => ({
      id: 'x',
      title: 'x',
      kind: 'card',
      scope: 'group',
      confidence: 'draft',
      when: { always: true },
      body: '',
      path: '/x',
      ...over,
    })
    const entries = [
      mk({ id: 'general', scope: 'general', confidence: 'validated' }),
      mk({ id: 'analysis', scope: 'analysis', confidence: 'draft' }),
      mk({ id: 'gone', confidence: 'deprecated' }),
    ]
    expect(matchKb(entries, {}).map((e) => e.id)).toEqual(['analysis', 'general'])
  })
})

describe('kb 分层与渲染', () => {
  it('后一层覆盖同 id', () => {
    const base = { id: 'a', title: 'base' } as unknown as KbEntry
    const over = { id: 'a', title: 'over' } as unknown as KbEntry
    const merged = mergeKbLayers([[base], [over]])
    expect(merged).toHaveLength(1)
    expect(merged[0]!.title).toBe('over')
  })

  it('目录只给 id；指针最多两条；全文带元信息', () => {
    const { entry } = parseKbEntry(PLAYBOOK, '/x/wide.md', 'playbook')
    const playbook = entry!
    expect(renderKbCatalog([playbook])).toBe('KB: 1 条（wide-mass-scan）')
    expect(renderKbPointer([playbook])).toContain('kb:wide-mass-scan')
    expect(renderKbPointer([playbook], 2)).toContain('建议核对')
    expect(renderKbEntry(playbook)).toContain('# 同 J^P 多候选的宽质量扫描')
    expect(renderKbEntry(playbook)).toContain('playbook · wide-mass-scan · reviewed')
  })

  it('空库/空匹配渲染为空串（不产生噪声）', () => {
    expect(renderKbCatalog([])).toBe('')
    expect(renderKbPointer([])).toBe('')
  })

  it('digest 组合：目录常驻，指针只在命中时出现', () => {
    const { entry } = parseKbEntry(PLAYBOOK, '/x/wide.md', 'playbook')
    const playbook = entry!
    const hit = buildKbDigest([playbook], { phase: 'propose', jp: '0-', candidates: 2 })
    expect(hit.catalog).toContain('KB: 1 条')
    expect(hit.pointer).toContain('kb:wide-mass-scan')
    const miss = buildKbDigest([playbook], { phase: 'propose', jp: '0-', candidates: 1 })
    expect(miss.catalog).toContain('KB: 1 条')
    expect(miss.pointer).toBe('')
  })
})

describe('kb 加载', () => {
  it('读 playbooks/ 与 cards/，重复 id 告警且后者覆盖', () => {
    const root = mkdtempSync(join(tmpdir(), 'kb-'))
    try {
      mkdirSync(join(root, 'playbooks'))
      mkdirSync(join(root, 'cards'))
      writeFileSync(join(root, 'playbooks', 'a.md'), '---\nid: a\ntitle: A\n---\nbody a')
      writeFileSync(join(root, 'cards', 'b.md'), '---\nid: b\ntitle: B\n---\nbody b')
      writeFileSync(join(root, 'cards', 'a2.md'), '---\nid: a\ntitle: A2\n---\nbody a2')
      const { entries, warnings } = loadKb(root)
      expect(entries.map((e) => e.id).sort()).toEqual(['a', 'b'])
      expect(entries.find((e) => e.id === 'a')?.title).toBe('A2')
      expect(warnings.some((w) => w.includes('重复 id'))).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('没有目录时给出 warning 而不是崩', () => {
    const root = mkdtempSync(join(tmpdir(), 'kb-empty-'))
    try {
      const { entries, warnings } = loadKb(root)
      expect(entries).toEqual([])
      expect(warnings[0]).toContain('没有 playbooks/ 或 cards/ 目录')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('kb 两阶段提交召回', () => {
  it('状态命中 + 意图命中合并去重，最多 limit 条', async () => {
    const { selectReviewCandidates } = await import('../src/kb.js')
    const mk = (id: string, title: string, when: KbEntry['when']): KbEntry => ({
      id, title, kind: 'card', scope: 'group', confidence: 'reviewed', when, body: '', path: '/x',
    })
    const entries = [
      mk('boundary-decision', '撞边界', { codes: ['param-at-boundary'] }),
      mk('hessian-decision', 'Hessian', { codes: ['hessian-indefinite'] }),
      mk('mass-vs-pdg-spread', '质量', {}),
    ]
    const got = selectReviewCandidates(
      entries,
      { codes: ['param-at-boundary'] },
      '这个 Hessian 非正定，误差不可信',
      3,
    )
    expect(got.map((e) => e.id)).toEqual(['boundary-decision', 'hessian-decision'])
  })
})

describe('kb 词法检索（Phase 0）', () => {
  it('按 id/title/body/when 加权排序，返回 score/matched/topK', async () => {
    const { searchKb } = await import('../src/kb.js')
    const mk = (id: string, title: string, when: KbEntry['when'], body: string): KbEntry => ({
      id, title, kind: 'card', scope: 'group', confidence: 'reviewed', when, body, path: `/kb/${id}.md`,
    })
    const entries = [
      mk('antibaryon-parity', '反重子：PDG 的 P 要反号', { codes: ['antibaryon-parity'] }, 'K- Lambdabar 是反重子，P 要反号。'),
      mk('hessian-decision', 'Hessian 非正定', { codes: ['hessian-indefinite'] }, '误差不可信，先查边界。'),
      mk('boundary-decision', '撞边界', { codes: ['param-at-boundary'] }, '先放宽或固定。'),
    ]
    const hits = searchKb(entries, '反重子 P 反号', 2)
    expect(hits[0]?.entry.id).toBe('antibaryon-parity')
    expect(hits[0]?.score).toBeGreaterThan(0)
    expect(hits[0]?.matched).toContain('title')
    expect(hits.length).toBeLessThanOrEqual(2)
    expect(searchKb(entries, 'Hessian 非正定')[0]?.entry.id).toBe('hessian-decision')
    expect(searchKb(entries, '不存在的词')).toEqual([])
  })
})
