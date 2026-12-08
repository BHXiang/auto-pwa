/**
 * auto_pwa_run_fit — LocalFitRunner: spawn the fit program in an iteration
 * directory and track it as a background job.
 *
 * This is the "local" transport of the FitRunner abstraction (PLAN-STEP1.md
 * §2.④): it runs `python fit.py` directly on this host. The ctpwa env python
 * needs the full library path (ROOT libs + CUDA + torch/lib) to import ctpwa;
 * the runner injects LD_LIBRARY_PATH. GPU-less hosts fail fast with a clear
 * diagnostic instead of hanging (ctpwa refuses: "no CUDA devices available").
 *
 * SbatchRunner/SSHRunner plug in later behind the same interface; the DSH tool
 * layer will map submit() onto ctx.jobs.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { closeSync, createWriteStream, existsSync, fstatSync, mkdirSync, openSync, readSync } from 'node:fs'
import { join } from 'node:path'
import { resolveEnv } from './config.js'

export interface FitRunnerConfig {
  /** Absolute path to the ctpwa env python (or any python with ctpwa+torch). */
  python: string
  /** LD_LIBRARY_PATH: ROOT libs, CUDA lib64, torch/lib — required to import ctpwa. */
  ldLibraryPath: string
  /** Fit entry script name inside the iteration dir. Default 'fit.py'. */
  fitScript?: string
  /** Log file name inside the iteration dir. Default 'fit.log'. */
  logFile?: string
  /** Run the pre-spawn CUDA probe (default true). Disable in tests/stubs. */
  gpuProbe?: boolean
}

export type FitState = 'running' | 'done' | 'failed' | 'canceled'

/**
 * `--config <path>` / `--config=<path>` from a driver's argument list, if
 * present. Variant experiments run any config file through it, so both the
 * local and the SLURM launcher must honor it (the latter also for its
 * existence check).
 */
export function configPathFromArgs(scriptArgs: string[] | undefined): string | undefined {
  const args = scriptArgs ?? []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    if (a === '--config') return args[i + 1]
    if (a.startsWith('--config=')) return a.slice('--config='.length)
  }
  return undefined
}

/** Ensure `--config <config>` is present (variant runs); never duplicates it. */
export function withConfigArg(scriptArgs: string[] | undefined, config: string | undefined): string[] | undefined {
  if (config === undefined) return scriptArgs
  const args = scriptArgs ?? []
  if (configPathFromArgs(args) !== undefined) return args
  return ['--config', config, ...args]
}

/** Options for one local fit submission. */
export interface FitSubmitOptions {
  timeoutMs?: number
  scriptArgs?: string[]
  /**
   * ctpwa backend to force: 'cpu' skips the CUDA probe and exports
   * CTPWA_DEVICE=cpu; 'gpu' requires CUDA and exports CTPWA_DEVICE=cuda (so a
   * broken GPU fails loudly instead of silently falling back to CPU).
   * Omitted = current behaviour (probe + inherit the ambient env).
   */
  device?: 'cpu' | 'gpu' | 'auto'
  /**
   * AI-authored command to run instead of `<python> fit.py` (runScript).
   * The command must block until the fit finishes; cwd is the iteration dir.
   */
  command?: { file: string; args: string[] }
}

export interface FitStatus {
  jobId: string
  iterDir: string
  state: FitState
  exitCode: number | null
  /** Last ~4 KB of the fit log. */
  logTail: string
  startedAt: number
  finishedAt?: number
  error?: string
  /** SLURM job id (`sbatch` output) when the fit ran on the cluster. */
  sbatchId?: string
}

interface FitJob extends FitStatus {
  child: ChildProcess
  logPath: string
}

const LOG_TAIL_BYTES = 4096

/**
 * Fail-fast check: is a usable GPU visible to torch on this host? ctpwa
 * refuses to run without CUDA, so we can report this before spawning.
 * Returns a diagnostic string when unusable, undefined when ctpwa would run.
 */
export function detectGpuAvailability(python: string, ldLibraryPath: string): string | undefined {
  // Bare names ('python') resolve through PATH; only absolute/relative paths
  // can be checked with existsSync.
  if (python.includes('/') && !existsSync(python)) return `ctpwa python not found: ${python}`
  // Cheap synchronous probe: torch.cuda.is_available() via the env python.
  const env = ldLibraryPath !== '' ? { ...process.env, LD_LIBRARY_PATH: ldLibraryPath } : { ...process.env }
  // 探针同时报告显存：GPU 被上一个（可能没退干净的）拟合占着时，ctpwa 会在
  // writeResult 的最后一步 OOM（2026-11-27 P3s B 臂：起跑时已占 3.6/8.5 GiB，
  // 干涉矩阵要 230 MiB 拿不到 → weight_best.root 缺 interference_rec）。宁可
  // 现在 fail-fast，也不要在几十分钟后丢掉整轮结果。
  const probe = 'import torch; a=torch.cuda.is_available(); ' +
    'print("True", *torch.cuda.mem_get_info()) if a else print("False")'
  const r = spawnSync(python, ['-c', probe], { encoding: 'utf8', timeout: 30_000, env })
  const out = (r.stdout ?? '').trim()
  if (r.status === 0 && out.split(/\s+/)[0] === 'True') {
    const [, freeStr, totalStr] = out.split(/\s+/)
    const free = Number(freeStr)
    const total = Number(totalStr)
    if (Number.isFinite(free) && Number.isFinite(total) && total > 0) {
      const freeGiB = free / 2 ** 30
      const totalGiB = total / 2 ** 30
      if (freeGiB < 4) {
        return `GPU 显存不足：空闲 ${freeGiB.toFixed(1)} / ${totalGiB.toFixed(1)} GiB（阈值 4 GiB）。` +
          '通常是有残留的拟合进程占着卡：等它退出（或 kill 掉）再提交；' +
          '否则 ctpwa 会在 writeResult 的干涉矩阵/份额一步 OOM，整轮结果白跑。'
      }
    }
    return undefined
  }
  return `no CUDA device available to torch (probe said "${out || (r.error ? r.error.message : 'no output')}"); ` +
    'ctpwa will fall back to its CPU backend (20-60x slower). Use target:"cpu" for small/smoke fits, ' +
    'or target:"slurm" on a cluster. If the probe says "no output" / module-not-found, the host process is ' +
    'not running inside the ctpwa env — restart the harness with `conda activate ctpwa` or set ' +
    'PWA_CTPWA_PYTHON and PWA_LD_LIBRARY_PATH (see auto-pwa-env.sh).'
}

/**
 * Read the last `bytes` of a log file, or `''` when it cannot be read.
 *
 * A ctpwa job is registered as a FINAL-OUTPUT job, so the job registry holds no
 * bytes until settlement — this file is the only running-progress signal (the
 * spawn pipes stdout/stderr straight into it). Parsed here once so the service
 * layer's status() and the runner's own statusOf agree.
 */
export function readLogTail(logPath: string, bytes: number = LOG_TAIL_BYTES): string {
  try {
    const fd = openSync(logPath, 'r')
    const size = fstatSync(fd).size
    const start = Math.max(0, size - bytes)
    const buf = Buffer.alloc(size - start)
    readSync(fd, buf, 0, buf.length, start)
    closeSync(fd)
    return buf.toString('utf8')
  } catch {
    return ''
  }
}

export class LocalFitRunner {
  private jobs = new Map<string, FitJob>()
  private seq = 0
  /** Completion waiters per job id, resolved by finish(). */
  private settlers = new Map<string, Set<(s: FitStatus) => void>>()

  constructor(private readonly cfg: FitRunnerConfig) {}

  /**
   * Start a fit in `iterDir` (must contain the fit script). Returns a
   * synchronous "running" status; completion arrives via status()/await.
   * `scriptArgs` are appended after the script name (e.g. aifit's
   * --runs/--max-iter for short trial fits).
   */
  submit(iterDir: string, options: FitSubmitOptions = {}): FitStatus {
    const fitScript = this.cfg.fitScript ?? 'fit.py'
    const scriptPath = join(iterDir, fitScript)
    const device = options.device ?? 'auto'
    if (options.command === undefined && !existsSync(scriptPath)) {
      throw new Error(`fit script not found: ${scriptPath}`)
    }
    if (options.command !== undefined && !existsSync(options.command.file)) {
      throw new Error(`runScript not found: ${options.command.file}`)
    }
    // Bare names ('python') resolve through PATH; only path-looking values
    // can be checked with existsSync.
    if (options.command === undefined && this.cfg.python.includes('/') && !existsSync(this.cfg.python)) {
      throw new Error(`ctpwa python not found: ${this.cfg.python}`)
    }
    // 'cpu' must not require a GPU (that was the whole point of the CPU
    // backend); 'gpu' must require one; the legacy default still probes.
    const gpuIssue =
      options.command !== undefined || device === 'cpu' || this.cfg.gpuProbe === false
        ? undefined
        : detectGpuAvailability(this.cfg.python, this.cfg.ldLibraryPath)
    if (gpuIssue) {
      throw new Error(gpuIssue)
    }

    mkdirSync(iterDir, { recursive: true })
    const jobId = `fit-${++this.seq}-${Date.now().toString(36)}`
    const logPath = join(iterDir, this.cfg.logFile ?? 'fit.log')
    const logStream = createWriteStream(logPath, { flags: 'a' })
    // The iteration dir may be removed by the caller before the stream opens;
    // swallow the async ENOENT instead of crashing the process.
    logStream.on('error', () => {})
    const commandText = options.command !== undefined
      ? [options.command.file, ...options.command.args].join(' ')
      : [fitScript, ...(options.scriptArgs ?? [])].join(' ')
    logStream.write(
      `# auto-pwa fit job ${jobId} target=${options.command !== undefined ? 'script' : device} started ${new Date().toISOString()}\n` +
        `# command: ${commandText}\n`,
    )

    // LD_LIBRARY_PATH is only injected when configured; an empty value lets
    // the child inherit the ambient env (a conda-activated env supplies its
    // own loader paths). CTPWA_DEVICE/PWA_FIT_DEVICE pin the ctpwa backend and
    // the optimizer device (see scripts/pwa_optimizer.py resolve_device).
    const childEnv: NodeJS.ProcessEnv = { ...process.env }
    if (this.cfg.ldLibraryPath !== '') childEnv.LD_LIBRARY_PATH = this.cfg.ldLibraryPath
    if (device === 'cpu') {
      childEnv.CTPWA_DEVICE = 'cpu'
      childEnv.PWA_FIT_DEVICE = 'cpu'
    } else if (device === 'gpu') {
      childEnv.CTPWA_DEVICE = 'cuda'
      childEnv.PWA_FIT_DEVICE = 'cuda'
    }
    const child = options.command !== undefined
      ? spawn(options.command.file, options.command.args, { cwd: iterDir, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] })
      : spawn(this.cfg.python, [fitScript, ...(options.scriptArgs ?? [])], {
          cwd: iterDir,
          env: childEnv,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
    child.stdout.on('data', (d: Buffer) => logStream.write(d))
    child.stderr.on('data', (d: Buffer) => logStream.write(d))

    const job: FitJob = {
      jobId,
      iterDir,
      state: 'running',
      exitCode: null,
      logTail: '',
      startedAt: Date.now(),
      child,
      logPath,
    }
    this.jobs.set(jobId, job)

    let timer: NodeJS.Timeout | undefined
    if (options.timeoutMs !== undefined && options.timeoutMs > 0) {
      timer = setTimeout(() => {
        job.child.kill('SIGTERM')
        job.error = `fit timed out after ${options.timeoutMs} ms`
        this.finish(job, 'canceled')
      }, options.timeoutMs)
    }

    child.on('error', (err) => {
      job.error = err.message
      this.finish(job, 'failed')
    })
    child.on('close', (code) => {
      if (timer) clearTimeout(timer)
      if (job.state === 'running') {
        job.exitCode = code
        this.finish(job, code === 0 ? 'done' : 'failed')
      }
      logStream.end()
    })

    return this.statusOf(job)
  }

  status(jobId: string): FitStatus | undefined {
    const job = this.jobs.get(jobId)
    return job ? this.statusOf(job) : undefined
  }

  /** Cancel a running job (SIGTERM). Returns false if not running. */
  cancel(jobId: string): boolean {
    const job = this.jobs.get(jobId)
    if (!job || job.state !== 'running') return false
    job.child.kill('SIGTERM')
    job.error = 'canceled by caller'
    this.finish(job, 'canceled')
    return true
  }

  /** Await a job until it leaves 'running'. */
  async await(jobId: string, pollMs = 5000): Promise<FitStatus> {
    const job = this.jobs.get(jobId)
    if (!job) throw new Error(`unknown job ${jobId}`)
    while (job.state === 'running') {
      await new Promise((r) => setTimeout(r, pollMs))
    }
    return this.statusOf(job)
  }

  /**
   * Completion promise for one job (no polling): resolves when the job leaves
   * 'running' — done/failed/canceled — with its final status. Rejects for an
   * unknown job. This is the hook a ctx.jobs producer maps onto `JobHooks.done`.
   */
  settled(jobId: string): Promise<FitStatus> {
    const job = this.jobs.get(jobId)
    if (!job) return Promise.reject(new Error(`unknown job ${jobId}`))
    if (job.state !== 'running') return Promise.resolve(this.statusOf(job))
    return new Promise((resolve) => {
      const waiters = this.settlers.get(jobId) ?? new Set()
      waiters.add(resolve)
      this.settlers.set(jobId, waiters)
    })
  }

  list(): FitStatus[] {
    return [...this.jobs.values()].map((j) => this.statusOf(j))
  }

  private finish(job: FitJob, state: Exclude<FitState, 'running'>): void {
    if (job.state !== 'running') return
    job.state = state
    job.finishedAt = Date.now()
    const waiters = this.settlers.get(job.jobId)
    if (waiters) {
      this.settlers.delete(job.jobId)
      const status = this.statusOf(job)
      for (const resolve of waiters) resolve(status)
    }
  }

  private statusOf(job: FitJob): FitStatus {
    // Cheap tail read: last bytes of the log file.
    const logTail = readLogTail(job.logPath)
    return {
      jobId: job.jobId,
      iterDir: job.iterDir,
      state: job.state,
      exitCode: job.exitCode,
      logTail,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      error: job.error,
    }
  }
}

/**
 * Default configuration resolved from the environment (see src/config.ts):
 * python resolves through PATH (or PWA_CTPWA_PYTHON), LD_LIBRARY_PATH is
 * only injected when set (PWA_LD_LIBRARY_PATH) — a conda-activated ctpwa
 * env needs neither.
 */
export function defaultFitRunnerConfig(): FitRunnerConfig {
  const env = resolveEnv()
  return {
    python: env.ctpwaPython,
    ldLibraryPath: env.ldLibraryPath,
  }
}
