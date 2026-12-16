import { describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defaultFitRunnerConfig } from '../src/fit-runner.js'
import { roundPlotPdfPath, runRoundPlot } from '../src/round-plot.js'

const PY = defaultFitRunnerConfig().python

function makeIter(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-pwa-roundplot-'))
  mkdirSync(join(dir, 'results'), { recursive: true })
  return dir
}

describe('round plot (human-readable PDF)', () => {
  it('runs the iteration plot.py and returns results/results_plot.pdf', () => {
    const dir = makeIter()
    try {
      writeFileSync(
        join(dir, 'plot.py'),
        "import os\nos.makedirs('results', exist_ok=True)\nopen('results/results_plot.pdf', 'w').write('fake pdf')\n",
      )
      const out = runRoundPlot(dir, PY, { timeoutMs: 60_000 })
      expect(out.error).toBeUndefined()
      expect(out.pdf).toBe(roundPlotPdfPath(dir))
      expect(readFileSync(out.pdf!, 'utf8')).toBe('fake pdf')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reports a missing plot.py and never reports a stale PDF as fresh', () => {
    const dir = makeIter()
    try {
      const stale = join(dir, 'results', 'results_plot.pdf')
      writeFileSync(stale, 'stale')
      const missing = runRoundPlot(dir, PY)
      expect(missing.pdf).toBeUndefined()
      expect(missing.error).toContain('没有 plot.py')
      expect(existsSync(stale)).toBe(true) // missing script must not delete user files

      writeFileSync(join(dir, 'plot.py'), 'import sys\nprint("boom", file=sys.stderr)\nsys.exit(2)\n')
      const failed = runRoundPlot(dir, PY)
      expect(failed.pdf).toBeUndefined()
      expect(failed.error).toContain('退出码 2')
      expect(existsSync(stale)).toBe(false) // a stale PDF must not survive a failed run
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
