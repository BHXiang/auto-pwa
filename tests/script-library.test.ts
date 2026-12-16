import { describe, expect, it } from 'vitest'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { bundledAifitPath } from '../src/config.js'
import { createTrialDir, startIteration } from '../src/iteration-log.js'
import {
  ensureScriptLibrarySeed,
  readScriptPins,
  scriptFileMd5,
} from '../src/script-library.js'
import { bundledPlotPath } from '../src/config.js'

function makeAnalysis(): { root: string; iterationsRoot: string; initConfig: string } {
  const root = mkdtempSync(join(tmpdir(), 'dsh-pwa-scripts-'))
  const iterationsRoot = join(root, 'iterations')
  mkdirSync(join(root, 'init'))
  const initConfig = join(root, 'init', 'config.yml')
  writeFileSync(initConfig, 'base config')
  return { root, iterationsRoot, initConfig }
}

describe('analysis script library', () => {
  it('seeds fit/aifit.py once from the bundled template and never overwrites edits', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-pwa-scripts-seed-'))
    try {
      const lib = join(root, 'scripts', 'fit', 'aifit.py')
      const optimizer = join(root, 'scripts', 'lib', 'pwa_optimizer.py')
      const plot = join(root, 'scripts', 'plot', 'plot.py')
      const first = ensureScriptLibrarySeed(root)
      expect(first.seeded).toBe(true)
      expect(existsSync(lib)).toBe(true)
      expect(existsSync(plot)).toBe(true)
      expect(scriptFileMd5(lib)).toBe(scriptFileMd5(bundledAifitPath()))
      expect(scriptFileMd5(plot)).toBe(scriptFileMd5(bundledPlotPath()))
      expect(existsSync(optimizer)).toBe(true)
      expect(first.messages.some((m) => m.includes('pwa_optimizer.py'))).toBe(true)
      expect(first.messages.some((m) => m.includes('plot.py'))).toBe(true)

      writeFileSync(lib, '# tuned by the user\n')
      writeFileSync(optimizer, '# tuned optimizer\n')
      writeFileSync(plot, '# tuned plot\n')
      const second = ensureScriptLibrarySeed(root)
      expect(second.seeded).toBe(false)
      expect(readFileSync(lib, 'utf8')).toBe('# tuned by the user\n')
      expect(readFileSync(optimizer, 'utf8')).toBe('# tuned optimizer\n')
      expect(readFileSync(plot, 'utf8')).toBe('# tuned plot\n')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('first iteration snapshots the library fit script and writes scripts.json', () => {
    const { root, iterationsRoot, initConfig } = makeAnalysis()
    try {
      const r = startIteration({ iterationsRoot, baseConfigPath: initConfig })
      const fitPath = join(r.iterDir, 'fit.py')
      expect(r.iter).toBe(0)
      expect(existsSync(fitPath)).toBe(true)
      expect(lstatSync(fitPath).isSymbolicLink()).toBe(false)
      expect(readFileSync(fitPath, 'utf8')).toBe(readFileSync(bundledAifitPath(), 'utf8'))
      expect(existsSync(join(root, 'scripts', 'fit', 'aifit.py'))).toBe(true)
      expect(existsSync(join(root, 'scripts', 'lib', 'pwa_optimizer.py'))).toBe(true)
      expect(existsSync(join(root, 'scripts', 'plot', 'plot.py'))).toBe(true)
      expect(existsSync(join(r.iterDir, 'plot.py'))).toBe(true)
      const optimizerPath = join(r.iterDir, 'pwa_optimizer.py')
      expect(existsSync(optimizerPath)).toBe(true)
      expect(scriptFileMd5(optimizerPath)).toBe(
        scriptFileMd5(join(root, 'scripts', 'lib', 'pwa_optimizer.py')),
      )

      const pins = readScriptPins(r.iterDir)!
      const pin = pins.scripts.fit!
      expect(pins.scripts.plot?.id).toBe('plot/plot')
      expect(pins.scripts.plot?.source).toBe('library')
      expect(readFileSync(join(r.iterDir, 'plot.py'), 'utf8')).toBe(readFileSync(bundledPlotPath(), 'utf8'))
      expect(pin.id).toBe('fit/aifit')
      expect(pin.source).toBe('library')
      expect(pin.mode).toBe('snapshot')
      expect(pin.md5).toBe(scriptFileMd5(fitPath))
      expect(pin.libraryPath).toBe('scripts/fit/aifit.py')
      expect(pin.template?.md5).toBe(scriptFileMd5(bundledAifitPath()))
      expect(pin.template?.version).toBeTruthy()
      const companion = pins.companions?.[0]
      expect(companion?.file).toBe('pwa_optimizer.py')
      expect(companion?.source).toBe('library')
      expect(companion?.libraryPath).toBe('scripts/lib/pwa_optimizer.py')
      expect(companion?.md5).toBe(scriptFileMd5(optimizerPath))

      expect(r.changed.some((c) => c.startsWith('fit.py <- fit/aifit'))).toBe(true)
      expect(r.changed.some((c) => c.includes('pwa_optimizer.py'))).toBe(true)
      expect(r.changed.some((c) => c.includes('plot.py <- plot/plot'))).toBe(true)
      expect(r.scriptFiles.some((f) => f.endsWith('fit.py'))).toBe(true)
      expect(r.scriptFiles.some((f) => f.endsWith('plot.py'))).toBe(true)
      expect(r.scriptFiles.some((f) => f.endsWith('pwa_optimizer.py'))).toBe(true)
      expect(r.scriptFiles.some((f) => f.endsWith('scripts.json'))).toBe(true)
      expect(r.scriptFiles.some((f) => f.endsWith(join('scripts', 'fit', 'aifit.py')))).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('inherits the baseline snapshot, and only an explicit id picks up library edits', () => {
    const { root, iterationsRoot, initConfig } = makeAnalysis()
    try {
      const first = startIteration({ iterationsRoot, baseConfigPath: initConfig })
      const lib = join(root, 'scripts', 'fit', 'aifit.py')
      writeFileSync(lib, `${readFileSync(lib, 'utf8')}\n# tuned\n`)
      const libOptimizer = join(root, 'scripts', 'lib', 'pwa_optimizer.py')
      writeFileSync(libOptimizer, '# tuned optimizer\n')

      const second = startIteration({ iterationsRoot, baseConfigPath: join(first.iterDir, 'config.yml') })
      expect(readFileSync(join(second.iterDir, 'fit.py'), 'utf8')).toBe(
        readFileSync(join(first.iterDir, 'fit.py'), 'utf8'),
      )
      const pin2 = readScriptPins(second.iterDir)!.scripts.fit!
      expect(pin2.source).toBe('inherit')
      expect(pin2.id).toBe('fit/aifit')
      expect(pin2.inheritedFrom).toBe('iter-000')
      // Helpers follow the inherited script snapshot, not the edited library.
      expect(readFileSync(join(second.iterDir, 'pwa_optimizer.py'), 'utf8')).toBe(
        readFileSync(join(first.iterDir, 'pwa_optimizer.py'), 'utf8'),
      )
      const companion2 = readScriptPins(second.iterDir)!.companions![0]!
      expect(companion2.source).toBe('inherit')
      expect(companion2.inheritedFrom).toBe('iter-000')

      const third = startIteration({
        iterationsRoot,
        baseConfigPath: join(second.iterDir, 'config.yml'),
        fitScriptPath: 'fit/aifit',
      })
      expect(readFileSync(join(third.iterDir, 'fit.py'), 'utf8')).toBe(readFileSync(lib, 'utf8'))
      expect(readScriptPins(third.iterDir)!.scripts.fit!.source).toBe('library')
      // An explicit script switch takes the current library helpers.
      expect(readFileSync(join(third.iterDir, 'pwa_optimizer.py'), 'utf8')).toBe('# tuned optimizer\n')
      expect(readScriptPins(third.iterDir)!.companions![0]!.source).toBe('library')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('inherits a legacy symlinked fit.py by content, and trial dirs follow the baseline', () => {
    const { root, iterationsRoot } = makeAnalysis()
    try {
      const legacy = join(root, 'legacy_solver.py')
      writeFileSync(legacy, 'print("legacy")\n')
      const baseDir = join(iterationsRoot, 'iter-000')
      mkdirSync(baseDir, { recursive: true })
      writeFileSync(join(baseDir, 'config.yml'), 'base config')
      symlinkSync(legacy, join(baseDir, 'fit.py'))

      const r = startIteration({ iterationsRoot, baseConfigPath: join(baseDir, 'config.yml') })
      expect(readFileSync(join(r.iterDir, 'fit.py'), 'utf8')).toBe('print("legacy")\n')
      const pin = readScriptPins(r.iterDir)!.scripts.fit!
      expect(pin.source).toBe('inherit')
      expect(pin.id).toBe('fit/legacy_solver')
      expect(pin.inheritedFrom).toBe('iter-000')

      const trial = createTrialDir({
        iterationsRoot,
        baseConfigPath: join(r.iterDir, 'config.yml'),
        label: 'candidate',
      })
      expect(readFileSync(join(trial.trialDir, 'fit.py'), 'utf8')).toBe('print("legacy")\n')
      const trialPin = readScriptPins(trial.trialDir)!.scripts.fit!
      expect(trialPin.source).toBe('inherit')
      expect(trialPin.inheritedFrom).toBe('iter-001')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('uses the env default only without a baseline; explicit paths snapshot as files', () => {
    const { root, iterationsRoot, initConfig } = makeAnalysis()
    try {
      const envScript = join(root, 'env_solver.py')
      writeFileSync(envScript, 'print("env")\n')
      const first = startIteration({ iterationsRoot, baseConfigPath: initConfig, envFitScript: envScript })
      expect(readFileSync(join(first.iterDir, 'fit.py'), 'utf8')).toBe('print("env")\n')
      const pin = readScriptPins(first.iterDir)!.scripts.fit!
      expect(pin.source).toBe('file')
      expect(pin.id).toBe('fit/env_solver')
      expect(pin.sourcePath).toBe(resolve(envScript))
      // The analysis library is provisioned regardless.
      expect(existsSync(join(root, 'scripts', 'fit', 'aifit.py'))).toBe(true)

      const other = join(root, 'other.py')
      writeFileSync(other, 'print("other")\n')
      const second = startIteration({
        iterationsRoot,
        baseConfigPath: join(first.iterDir, 'config.yml'),
        envFitScript: other,
      })
      expect(readFileSync(join(second.iterDir, 'fit.py'), 'utf8')).toBe('print("env")\n')
      expect(readScriptPins(second.iterDir)!.scripts.fit!.source).toBe('inherit')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects an explicit fit script that does not exist', () => {
    const { root, iterationsRoot, initConfig } = makeAnalysis()
    try {
      expect(() =>
        startIteration({ iterationsRoot, baseConfigPath: initConfig, fitScriptPath: 'fit/nope' }),
      ).toThrow(/找不到 fit 脚本/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('snapshots plot/plot.py from the library by default', () => {
    const { root, iterationsRoot, initConfig } = makeAnalysis()
    try {
      mkdirSync(join(root, 'scripts', 'plot'), { recursive: true })
      writeFileSync(join(root, 'scripts', 'plot', 'plot.py'), 'print("plot")\n')
      const r = startIteration({ iterationsRoot, baseConfigPath: initConfig })
      expect(readFileSync(join(r.iterDir, 'plot.py'), 'utf8')).toBe('print("plot")\n')
      const pin = readScriptPins(r.iterDir)!.scripts.plot!
      expect(pin.id).toBe('plot/plot')
      expect(pin.source).toBe('library')
      expect(r.scriptFiles.some((f) => f.endsWith('plot.py'))).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
