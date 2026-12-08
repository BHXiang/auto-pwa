import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../plugin/auto-pwa.js'

interface ToolDef {
  name: string
  execute: (args: Record<string, unknown>, exec?: { agent?: { id?: string } }) => Promise<unknown>
}

/** 用与 tool-surface 测试相同的假 ctx 收集工具定义（走真实 apply 注册路径）。 */
function collect(): ToolDef[] {
  const definitions: ToolDef[] = []
  const ctx = {
    tools: { register: (def: ToolDef) => definitions.push(def) },
    on: () => {},
    get: () => undefined,
  }
  apply(ctx as never)
  return definitions
}

const PLAYBOOK = `---
id: sentinel-1e30
title: NLL 哨兵
confidence: reviewed
when:
  codes: [nll-sentinel]
---
先查阈值，再查 nan。`

/**
 * 这些用例只验证 `<analysis>/kb` 与个人库的叠加，需要**关掉随包默认层**
 * （`data/kb`），否则目录/计数里会混进 17 张随包卡。随包层本身由
 * kb-review-rules.test.ts 覆盖。
 */
const savedBundled = process.env.PWA_KB_BUNDLED
beforeAll(() => {
  process.env.PWA_KB_BUNDLED = 'off'
})
afterAll(() => {
  if (savedBundled === undefined) delete process.env.PWA_KB_BUNDLED
  else process.env.PWA_KB_BUNDLED = savedBundled
})

describe('auto_pwa_knowledge（插件接线）', () => {
  let cwd: ReturnType<typeof vi.spyOn> | undefined
  const savedKb = process.env.PWA_KB
  const savedKbDir = process.env.PWA_KB_DIR
  afterEach(() => {
    cwd?.mockRestore()
    cwd = undefined
    if (savedKb === undefined) delete process.env.PWA_KB
    else process.env.PWA_KB = savedKb
    if (savedKbDir === undefined) delete process.env.PWA_KB_DIR
    else process.env.PWA_KB_DIR = savedKbDir
  })

  it('从 <analysis>/kb 读 playbook，按症状码命中并写 usage 日志', async () => {
    const root = mkdtempSync(join(tmpdir(), 'kb-plugin-'))
    try {
      writeFileSync(join(root, 'init_config.yml'), '')
      mkdirSync(join(root, 'kb', 'playbooks'), { recursive: true })
      writeFileSync(join(root, 'kb', 'playbooks', 'sentinel.md'), PLAYBOOK)
      cwd = vi.spyOn(process, 'cwd').mockReturnValue(root)
      // 隔离用户的 ~/.config/auto-pwa/kb，只测 <analysis>/kb
      process.env.PWA_KB_DIR = join(root, 'no-personal-kb')

      const tool = collect().find((def) => def.name === 'auto_pwa_knowledge')
      expect(tool).toBeDefined()
      const value = (await tool!.execute({ code: 'nll-sentinel' }, { agent: { id: 'test-agent' } })) as {
        version: string
        total: number
        catalog: string
        hits: { id: string; body: string }[]
      }
      expect(value.total).toBe(1)
      expect(value.version).toHaveLength(12)
      expect(value.hits.map((hit) => hit.id)).toEqual(['sentinel-1e30'])
      expect(value.hits[0]!.body).toContain('先查阈值')

      const log = join(root, 'KB-USAGE.jsonl')
      expect(existsSync(log)).toBe(true)
      expect(readFileSync(log, 'utf8')).toContain('"event":"called"')
      expect(readFileSync(log, 'utf8')).toContain('sentinel-1e30')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('digest 在 PWA_KB=pointer 时注入目录与指针（症状来自 fit.json）', () => {
    const root = mkdtempSync(join(tmpdir(), 'kb-digest-'))
    try {
      writeFileSync(join(root, 'init_config.yml'), '')
      mkdirSync(join(root, 'iterations', 'iter-000', 'results'), { recursive: true })
      writeFileSync(
        join(root, 'iterations', 'SUMMARY.jsonl'),
        JSON.stringify({ iter: 0, title: 't', kind: 'other', conclusion: 'c' }) + '\n',
      )
      writeFileSync(
        join(root, 'iterations', 'iter-000', 'results', 'fit.json'),
        JSON.stringify({ fit: { best: { nll: 1e30, positiveDefinite: true, params: [] }, runSummaries: [{ runId: 1, nll: 1e30 }] } }),
      )
      mkdirSync(join(root, 'kb', 'playbooks'), { recursive: true })
      writeFileSync(join(root, 'kb', 'playbooks', 'sentinel.md'), PLAYBOOK)
      cwd = vi.spyOn(process, 'cwd').mockReturnValue(root)
      process.env.PWA_KB = 'pointer'
      process.env.PWA_KB_DIR = join(root, 'no-personal-kb')

      let captured: (() => string) | undefined
      const ctx = {
        tools: { register: () => {} },
        get: () => undefined,
        effect: (fn: () => void) => fn,
        systemPrompt: {
          context: (c: { text: () => string }) => {
            captured = c.text
            return () => {}
          },
        },
      }
      apply(ctx as never)
      const digest = captured?.() ?? ''
      expect(digest).toContain('KB:')
      expect(digest).toContain('kb:sentinel-1e30')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('list=true 只给目录；无命中时不返回全文', async () => {
    const root = mkdtempSync(join(tmpdir(), 'kb-plugin-'))
    try {
      writeFileSync(join(root, 'init_config.yml'), '')
      mkdirSync(join(root, 'kb', 'cards'), { recursive: true })
      writeFileSync(join(root, 'kb', 'cards', 'c.md'), '---\nid: c\ntitle: C\nwhen:\n  codes: [x]\n---\nbody')
      cwd = vi.spyOn(process, 'cwd').mockReturnValue(root)
      process.env.PWA_KB_DIR = join(root, 'no-personal-kb')

      const tool = collect().find((def) => def.name === 'auto_pwa_knowledge')!
      const list = (await tool.execute({ list: true }, { agent: { id: 'a' } })) as { catalog: string; hits: unknown[] }
      expect(list.catalog).toContain('KB: 1 条（c）')
      expect(list.hits).toEqual([])

      const miss = (await tool.execute({ code: 'nope' }, { agent: { id: 'a' } })) as { hits: unknown[] }
      expect(miss.hits).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('auto_pwa_knowledge 检索模式（Phase 0）', () => {
  it('text 检索排序，并暴露 roots/sourcePath/score/mode', async () => {
    const root = mkdtempSync(join(tmpdir(), 'kb-plugin-search-'))
    const savedDir = process.env.PWA_KB_DIR
    try {
      writeFileSync(join(root, 'init_config.yml'), '')
      mkdirSync(join(root, 'kb', 'cards'), { recursive: true })
      writeFileSync(
        join(root, 'kb', 'cards', 'antibaryon.md'),
        '---\nid: antibaryon-parity\ntitle: 反重子：PDG 的 P 要反号\nwhen:\n  codes: [antibaryon-parity]\n---\nK- Lambdabar 是反重子，P 要反号。',
      )
      writeFileSync(
        join(root, 'kb', 'cards', 'hessian.md'),
        '---\nid: hessian-decision\ntitle: Hessian 非正定\nwhen:\n  codes: [hessian-indefinite]\n---\n误差不可信。',
      )
      process.env.PWA_KB_DIR = join(root, 'no-personal-kb')
      const tool = collect().find((def) => def.name === 'auto_pwa_knowledge')!
      const out = (await tool.execute(
        { text: '反重子 P 反号', topK: 1, analysisRoot: root },
        { agent: { id: 'a' } },
      )) as {
        mode: string
        roots: string[]
        hits: { id: string; score: number; matched: string[]; sourcePath: string }[]
      }
      expect(out.mode).toBe('search')
      expect(out.roots).toContain(join(root, 'kb'))
      expect(out.hits).toHaveLength(1)
      expect(out.hits[0]?.id).toBe('antibaryon-parity')
      expect(out.hits[0]?.score).toBeGreaterThan(0)
      expect(out.hits[0]?.matched.length).toBeGreaterThan(0)
      expect(out.hits[0]?.sourcePath).toBe(join(root, 'kb', 'cards', 'antibaryon.md'))

      const get = (await tool.execute({ id: 'antibaryon-parity', analysisRoot: root }, { agent: { id: 'a' } })) as {
        mode: string
        hits: { id: string; score: number }[]
      }
      expect(get.mode).toBe('get')
      expect(get.hits[0]?.id).toBe('antibaryon-parity')
      expect(get.hits[0]?.score).toBe(100)
    } finally {
      if (savedDir === undefined) delete process.env.PWA_KB_DIR
      else process.env.PWA_KB_DIR = savedDir
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('auto_pwa_remember（分析级记忆）', () => {
  it('写 analysis 卡 + watch 规则；knowledge 立刻可查；无 evidence 拒绝', async () => {
    const root = mkdtempSync(join(tmpdir(), 'kb-remember-'))
    try {
      writeFileSync(join(root, 'init_config.yml'), '')
      mkdirSync(join(root, 'iterations', 'iter-000'), { recursive: true })
      const tool = collect().find((def) => def.name === 'auto_pwa_remember')!
      expect(tool).toBeDefined()
      const out = (await tool.execute({
        analysisRoot: root,
        title: 'KK 高端钉窄 → K1 宽度撞 2.0',
        body: 'KK 高端钉窄时 K1 宽度撞 2.0；补 φ(2170)/K4(2045) 后回到 0.68–0.73。',
        evidence: 'iter-000, ΔNLL=-14.0',
        when: { phase: ['propose'], chain: 'R_KK' },
        keywords: ['K1 宽度 2.0', 'KK 高端'],
        iter: 0,
      }, { agent: { id: 'a' } })) as {
        ok: boolean
        cardId: string
        cardPath: string
        rulePath?: string
      }
      expect(out.ok).toBe(true)
      expect(existsSync(out.cardPath)).toBe(true)
      const rules = JSON.parse(readFileSync(join(root, 'watch-rules.json'), 'utf8')) as {
        rules: { cardId: string; keywords: string[] }[]
      }
      expect(rules.rules.some((rule) => rule.cardId === out.cardId && rule.keywords.includes('K1 宽度 2.0'))).toBe(true)

      const knowledge = collect().find((def) => def.name === 'auto_pwa_knowledge')!
      const found = (await knowledge.execute(
        { analysisRoot: root, text: 'KK 高端', topK: 2 },
        { agent: { id: 'a' } },
      )) as { hits: { id: string }[] }
      expect(found.hits.map((hit) => hit.id)).toContain(out.cardId)

      const bad = (await tool.execute({
        analysisRoot: root,
        title: 'x',
        body: 'y',
        evidence: '',
        iter: 0,
      }, { agent: { id: 'a' } })) as { ok: boolean }
      expect(bad.ok).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
