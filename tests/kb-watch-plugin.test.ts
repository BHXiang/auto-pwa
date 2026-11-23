import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../plugin/auto-pwa.js'

const CARD = `---
id: mass-vs-pdg-spread
title: 偏离 PDG 平均值：先看单实验范围
confidence: reviewed
when:
  codes: [mass-vs-pdg]
---
看单实验范围。`

describe('kb watcher 接线', () => {
  const saved = {
    kb: process.env.PWA_KB,
    watch: process.env.PWA_KB_WATCH,
    dir: process.env.PWA_KB_DIR,
  }
  afterEach(() => {
    const restore = (key: string, value: string | undefined): void => {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    restore('PWA_KB', saved.kb)
    restore('PWA_KB_WATCH', saved.watch)
    restore('PWA_KB_DIR', saved.dir)
  })

  it('reasoning 命中 → 下一次 tool/call 绑定分析目录 → digest 注入一条 watch 提示', () => {
    const root = mkdtempSync(join(tmpdir(), 'kb-watch-'))
    try {
      mkdirSync(join(root, 'iterations', 'iter-000'), { recursive: true })
      writeFileSync(
        join(root, 'iterations', 'SUMMARY.jsonl'),
        JSON.stringify({ iter: 0, title: 't', kind: 'other', conclusion: 'c' }) + '\n',
      )
      mkdirSync(join(root, 'kb', 'playbooks'), { recursive: true })
      writeFileSync(join(root, 'kb', 'playbooks', 'mass.md'), CARD)

      process.env.PWA_KB = 'off'
      process.env.PWA_KB_WATCH = 'rules'
      process.env.PWA_KB_DIR = join(root, 'no-personal')

      const handlers = new Map<string, (...args: unknown[]) => unknown>()
      let captured: (() => string) | undefined
      const ctx = {
        tools: { register: () => {} },
        on: (name: string, cb: (...args: unknown[]) => unknown) => handlers.set(name, cb),
        get: () => undefined,
        effect: (fn: () => void) => fn,
      }
      apply(ctx as never)

      const created = handlers.get('agent/created')
      expect(created).toBeDefined()
      created!({
        agent: {
          id: 'a',
          ctx: {
            inject: (_deps: string[], cb: (scope: unknown) => void) =>
              cb({
                systemPrompt: {
                  context: (config: { text: () => string }) => {
                    captured = config.text
                    return () => {}
                  },
                },
              }),
          },
        },
      })

      const onEvent = handlers.get('session/event')
      expect(onEvent).toBeDefined()
      const session = { id: 'a' }
      onEvent!(session, {
        type: 'assistant/message',
        data: { message: { content: [{ type: 'reasoning', text: '1.460 vs 1.522 差 62 MeV，约 10σ，这个结果不可靠。' }] } },
      })
      onEvent!(session, { type: 'tool/call', data: { arguments: { iterDir: join(root, 'iterations', 'iter-000') } } })

      const digest = captured?.() ?? ''
      expect(digest).toContain('经验（建议核对）')
      expect(digest).toContain('kb:mass-vs-pdg-spread')
      expect(digest).toContain('不可靠')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

  it('phase=done 时 arm 被抑制（不注入，记 watch-suppressed）', () => {
    const root = mkdtempSync(join(tmpdir(), 'kb-watch-done-'))
    try {
      mkdirSync(join(root, 'iterations', 'iter-000'), { recursive: true })
      writeFileSync(
        join(root, 'iterations', 'SUMMARY.jsonl'),
        JSON.stringify({ iter: 0, title: 't', kind: 'other', conclusion: 'c' }) + '\n',
      )
      writeFileSync(join(root, 'iterations', '.loop-state.json'), JSON.stringify({ phase: 'done' }))
      mkdirSync(join(root, 'kb', 'playbooks'), { recursive: true })
      writeFileSync(join(root, 'kb', 'playbooks', 'mass.md'), CARD)

      process.env.PWA_KB = 'off'
      process.env.PWA_KB_WATCH = 'rules'
      process.env.PWA_KB_DIR = join(root, 'no-personal')

      const handlers = new Map<string, (...args: unknown[]) => unknown>()
      let captured: (() => string) | undefined
      const ctx = {
        tools: { register: () => {} },
        on: (name: string, cb: (...args: unknown[]) => unknown) => handlers.set(name, cb),
        get: () => undefined,
        effect: (fn: () => void) => fn,
      }
      apply(ctx as never)
      handlers.get('agent/created')!({
        agent: {
          id: 'a',
          ctx: {
            inject: (_deps: string[], cb: (scope: unknown) => void) =>
              cb({
                systemPrompt: {
                  context: (config: { text: () => string }) => {
                    captured = config.text
                    return () => {}
                  },
                },
              }),
          },
        },
      })

      const onEvent = handlers.get('session/event')!
      onEvent({ id: 'a' }, {
        type: 'assistant/message',
        data: { message: { content: [{ type: 'reasoning', text: '1.460 vs 1.522 差 62 MeV，约 10σ，这个结果不可靠。' }] } },
      })
      onEvent({ id: 'a' }, { type: 'tool/call', data: { arguments: { iterDir: join(root, 'iterations', 'iter-000') } } })

      const digest = captured?.() ?? ''
      expect(digest).not.toContain('经验（建议核对）')
      expect(digest).not.toContain('kb:mass-vs-pdg-spread')
      const log = readFileSync(join(root, 'KB-USAGE.jsonl'), 'utf8')
      expect(log).toContain('"event":"watch-suppressed"')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
