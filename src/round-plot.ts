/**
 * Human-readable per-round plot: run the iteration's plot.py snapshot on
 * results/weight_best.root. The official ctpwa plot.py writes
 * results/results_plot.pdf relative to its cwd; auto-pwa seeds that template
 * into the analysis script library and snapshots it per iteration, so the
 * evaluation step can always call the exact script version the round used.
 *
 * Best-effort: returns { pdf } or { error }; never throws.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export interface RoundPlotOptions {
  timeoutMs?: number
  env?: NodeJS.ProcessEnv
}

export interface RoundPlotResult {
  /** Absolute path of results/results_plot.pdf when produced. */
  pdf?: string
  /** Why no PDF was produced (missing plot.py / non-zero exit / timeout / no file). */
  error?: string
}

export function roundPlotPdfPath(iterDir: string): string {
  return join(iterDir, 'results', 'results_plot.pdf')
}

export function runRoundPlot(iterDir: string, python: string, options: RoundPlotOptions = {}): RoundPlotResult {
  const script = join(iterDir, 'plot.py')
  if (!existsSync(script)) {
    return { error: `本轮没有 plot.py（${script}）——未生成人读 PDF` }
  }
  const pdf = roundPlotPdfPath(iterDir)
  // Do not let a previous PDF masquerade as the output of this run.
  try {
    rmSync(pdf, { force: true })
  } catch {
    // best-effort; a stale file is caught by the existence check below
  }
  const baseEnv = options.env ?? process.env
  const env: NodeJS.ProcessEnv = { ...baseEnv, MPLBACKEND: 'Agg' }
  if (env.MPLCONFIGDIR === undefined) {
    env.MPLCONFIGDIR = join(tmpdir(), 'auto-pwa-mplconfig')
    try {
      mkdirSync(env.MPLCONFIGDIR, { recursive: true })
    } catch {
      // matplotlib falls back to its own temp dir
    }
  }
  const r = spawnSync(python, ['plot.py'], {
    cwd: iterDir,
    encoding: 'utf8',
    timeout: options.timeoutMs ?? 180_000,
    env,
  })
  if (r.error !== undefined || r.status === null) {
    return {
      error: `运行 plot.py 失败: ${r.error?.message ?? `信号 ${r.signal ?? '?'}`}`,
    }
  }
  if (r.status !== 0) {
    const tail = (r.stderr || r.stdout || '')
      .trim()
      .split('\n')
      .slice(-4)
      .join(' | ')
    return { error: `plot.py 退出码 ${r.status}${tail !== '' ? `: ${tail}` : ''}` }
  }
  if (!existsSync(pdf)) return { error: `plot.py 未产出 ${pdf}` }
  return { pdf }
}
