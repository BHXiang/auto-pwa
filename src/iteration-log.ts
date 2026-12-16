/**
 * auto_pwa_iteration_log: the persisted iteration diary.
 *
 * SUMMARY.jsonl (one IterationRecord per line, JSON) is the machine channel:
 * the model reads it via auto_pwa_history at the start of every round and appends
 * its conclusion via auto_pwa_note at the end. The HTML pages (index.html +
 * iter-N/report.html) are re-rendered from the same records for the user.
 *
 * Layout (analysis working dir, NOT the plugin repo):
 *   iterations/
 *     SUMMARY.jsonl        machine-readable diary (append-only)
 *     index.html           user-facing overview (rendered)
 *     iter-000/ ...        per-iteration fit dirs (config.yml, results/, ...)
 *       report.html        user-facing detail page (rendered)
 */
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { parseConfig, dumpConfig } from './config-edit.js'
import { isMap, isScalar, isSeq, parseDocument } from 'yaml'
import { canonicalDelta } from './memory-fold.js'
import { renderIndex, renderReport, type IterationRecord } from './report.js'
import { materializeScripts, resolveIterationScripts } from './script-library.js'

export interface IterationLogOptions {
  /** Directory holding SUMMARY.jsonl + index.html (the `iterations/` dir). */
  rootDir: string
}

/**
 * Coerce an iteration label to a finite number.
 * Accepts 7, "7" and "iter-007" (hand-written SUMMARY lines sometimes carry
 * the string label; `Math.max("iter-001")` yields NaN -> `iter-NaN` dirs).
 */
function iterNumber(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : Number.NaN
  const m = /(\d+)/.exec(String(value ?? ''))
  return m !== null ? Number(m[1]) : Number.NaN
}

export class IterationLog {
  readonly rootDir: string
  readonly summaryPath: string

  constructor(options: IterationLogOptions) {
    this.rootDir = options.rootDir
    this.summaryPath = join(options.rootDir, 'SUMMARY.jsonl')
  }

  /** The next iteration number (max of log records and existing iter dirs + 1). */
  nextIter(): number {
    // Coerce: records written by hand may carry "iter-001" instead of 1.
    const fromLog = this.readAll()
      .map((r) => iterNumber(r.iter))
      .filter((n) => Number.isFinite(n))
    const fromDirs = listIterations(this.rootDir)
      .map((d) => {
        // Parse the DIR NAME, not the full path: the root may itself contain
        // "iter-<digits>" (e.g. mkdtemp prefixes like dsh-pwa-iter-6kNkyr)
        // and /iter-(\d+)/ on the full path would match the suffix.
        const base = d.split(/[\\/]/).pop() ?? d
        const m = /^iter-(\d+)$/.exec(base)
        return m ? Number(m[1]) : -1
      })
      .filter((n) => n >= 0)
    const all = [...fromLog, ...fromDirs]
    return all.length === 0 ? 0 : Math.max(...all) + 1
  }

  /** Append one record (validates `iter` monotonicity) and re-render HTML. */
  /**
   * 给**已存在**的那一轮追加/覆盖字段（回退专用）：把被撤销的态写成 `-= 名字`、
   * 把该轮标成 `removed`、补上回退结论。
   *
   * 为什么需要它：`append` 对重复 iter 会抛错，而回退恰恰发生在该轮**已经被 note 记过**
   * 之后 → 原来的"回退时 append 一条记录"在真实流程里**永远不会落地**（连回退结论一起丢），
   * 端到端测试抓到了这一点。没有对应轮次时返回 undefined（不新建轮次，避免伪造历史）。
   */
  annotate(
    iter: number,
    patch: { changes?: string[]; kind?: IterationRecord['kind']; conclusion?: string; nextPlan?: string },
  ): IterationRecord | undefined {
    const all = this.readAll()
    const idx = all.findIndex((r) => r.iter === iter)
    if (idx < 0) return undefined
    const prev = all[idx]!
    const merged: IterationRecord = {
      ...prev,
      ...(patch.kind !== undefined ? { kind: patch.kind } : {}),
      ...(patch.changes !== undefined
        ? { changes: [...new Set([...(prev.changes ?? []), ...patch.changes])] }
        : {}),
      // 规范化 delta 同步并入（回退写下的 `-=` 必须对 reader 可见）
      ...(patch.changes !== undefined
        ? {
            changesDelta: [
              ...new Set([...(prev.changesDelta ?? []), ...canonicalDelta(patch.changes)]),
            ],
          }
        : {}),
      ...(patch.conclusion !== undefined ? { conclusion: patch.conclusion } : {}),
      // `nextPlan` **追加**而不是覆盖：原计划仍有历史价值，而"回退至 iter-N"
      // 必须被记录下来（fold 的 rollback-target 规则读它）
      ...(patch.nextPlan !== undefined
        ? {
            nextPlan:
              prev.nextPlan !== undefined && prev.nextPlan.trim() !== '' && !prev.nextPlan.includes(patch.nextPlan)
                ? `${prev.nextPlan} ｜ ${patch.nextPlan}`
                : patch.nextPlan,
          }
        : {}),
    }
    all[idx] = merged
    writeFileSync(this.summaryPath, `${all.map((r) => JSON.stringify(r)).join('\n')}\n`)
    this.renderDiary()
    return merged
  }

  append(record: IterationRecord): IterationRecord {
    mkdirSync(this.rootDir, { recursive: true })
    const existing = this.readAll()
    if (existing.some((r) => r.iter === record.iter)) {
      throw new Error(`iteration ${record.iter} already recorded (duplicate iter)`)
    }
    const line = JSON.stringify(record)
    appendFileSync(this.summaryPath, `${line}\n`)
    this.renderDiary()
    return record
  }

  /** Read all records, sorted by iter ascending. Empty file -> []. */
  readAll(): IterationRecord[] {
    if (!existsSync(this.summaryPath)) return []
    const records: IterationRecord[] = []
    for (const line of readFileSync(this.summaryPath, 'utf8').split('\n')) {
      const t = line.trim()
      if (t === '') continue
      try {
        records.push(JSON.parse(t) as IterationRecord)
      } catch {
        // Skip malformed lines rather than losing the whole diary.
      }
    }
    return records.sort((a, b) => {
      const an = iterNumber(a.iter)
      const bn = iterNumber(b.iter)
      return (Number.isFinite(an) ? an : Number.MAX_SAFE_INTEGER) -
        (Number.isFinite(bn) ? bn : Number.MAX_SAFE_INTEGER)
    })
  }

  /** Re-render index.html and each iter-N/report.html from the records. */
  renderDiary(): void {
    const records = this.readAll()
    writeFileSync(join(this.rootDir, 'index.html'), renderIndex(records))
    for (const r of records) {
      const dir = join(this.rootDir, `iter-${String(r.iter).padStart(3, '0')}`)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'report.html'), renderReport(r))
    }
  }
}

/**
 * Create the next iteration directory:
 *   iterations/iter-N/  config.yml (copied from base), fit.py/plot.py
 *   (snapshotted from the analysis script library or the baseline iteration).
 * No note.md skeleton (S2: it had no reader).
 * Returns the new iterDir and the records to date.
 */
export function startIteration(options: {
  iterationsRoot: string
  baseConfigPath: string
  /** Explicit fit script (library id or path); omit to inherit the baseline. */
  fitScriptPath?: string
  /** Explicit plot script (library id or path); omit to inherit the baseline. */
  plotScriptPath?: string
  /** Machine-level fallback (`PWA_FIT_SCRIPT`), only when nothing to inherit. */
  envFitScript?: string
  /** Machine-level fallback (`PWA_PLOT_SCRIPT`), only when nothing to inherit. */
  envPlotScript?: string
}): { iterDir: string; iter: number; changed: string[]; warnings: string[]; scriptFiles: string[] } {
  const log = new IterationLog({ rootDir: options.iterationsRoot })
  const iter = log.nextIter()
  const iterDir = join(options.iterationsRoot, `iter-${String(iter).padStart(3, '0')}`)
  mkdirSync(iterDir, { recursive: true })
  const changed: string[] = []
  const warnings: string[] = []

  if (!existsSync(options.baseConfigPath)) {
    throw new Error(`base config not found: ${options.baseConfigPath}`)
  }
  const target = join(iterDir, 'config.yml')
  copyFileSync(options.baseConfigPath, target)
  // Data paths in the base config are usually relative to the base config's
  // own directory (e.g. solve1's "../root/..."): from the iteration dir they
  // would resolve wrongly, so absolutize them against the base dir.
  const pathStat = absolutizeDataPaths(target, dirname(options.baseConfigPath))
  changed.push(`config.yml <- ${options.baseConfigPath} (Data 路径已绝对化)` + (options.baseConfigPath === target ? '' : ''))
  if (pathStat.unresolved > 0) {
    warnings.push(
      `Data 路径绝对化：${pathStat.unresolved}/${pathStat.found} 个样本的路径无法读取` +
        `（${pathStat.rewritten} 个相对路径已绝对化）— 请检查 config.yml 的 data/phsp/bkg 样本格式`,
    )
  }

  // The SLURM submission script is inherited from the base iteration: one
  // job.sh written once (AI-authored or installed from scripts/slurm-job-*.sh)
  // serves every later iteration and every _trials/<candidate>/ (the runner
  // submits it with `sbatch --chdir=<dir>`). Editing it in place is expected;
  // that is why it is a copy, not a symlink.
  const baseJobScript = join(dirname(options.baseConfigPath), 'job.sh')
  if (existsSync(baseJobScript) && options.baseConfigPath !== join(iterDir, 'config.yml')) {
    const jobTarget = join(iterDir, 'job.sh')
    if (!existsSync(jobTarget)) {
      try {
        copyFileSync(baseJobScript, jobTarget)
        chmodSync(jobTarget, 0o755)
        changed.push(`job.sh <- ${baseJobScript}（SLURM 提交脚本，可继续改）`)
      } catch (e) {
        warnings.push(`job.sh 继承失败（${(e as Error).message}）：本轮会安装默认模板`)
      }
    }
  }

  // Script snapshots: the library is the editable source, each iteration keeps
  // its own copy (fit.py / plot.py), so old rounds never change under a later
  // edit or a plugin upgrade. The fit runner invokes `python fit.py`, so the
  // source basename (e.g. aifit.py) must not leak into the iteration filename.
  const scripts = resolveIterationScripts({
    iterationsRoot: options.iterationsRoot,
    baseConfigPath: options.baseConfigPath,
    ...(options.fitScriptPath !== undefined ? { fitScriptPath: options.fitScriptPath } : {}),
    ...(options.plotScriptPath !== undefined ? { plotScriptPath: options.plotScriptPath } : {}),
    ...(options.envFitScript !== undefined ? { envFitScript: options.envFitScript } : {}),
    ...(options.envPlotScript !== undefined ? { envPlotScript: options.envPlotScript } : {}),
  })
  warnings.push(...scripts.warnings)
  changed.push(...scripts.messages)
  const materialized = materializeScripts(iterDir, scripts, scripts.companions)
  changed.push(...materialized.changed)
  const scriptFiles = [...scripts.seededFiles, ...materialized.files]

  // S2：不再写 `note.md` 骨架。实测它**没有任何读取者**（只写、进 git、永不消费），
  // 每轮却多一个文件进历史；本轮结论走 `SUMMARY.jsonl`（+ 结构化字段）与 git commit。
  // 已有目录里的旧 note.md 保持原样（历史不改写）。
  return { iterDir, iter, changed, warnings, scriptFiles }
}

/** Discover existing iteration dirs under an iterations root. */
export function listIterations(iterationsRoot: string): string[] {
  if (!existsSync(iterationsRoot)) return []
  return readdirSync(iterationsRoot)
    .filter((n) => /^iter-\d{3,}$/.test(n))
    .sort()
    .map((n) => join(iterationsRoot, n))
}

/** Trial (short parallel candidate fit) dirs live under `_trials/`, outside
 * the iter-N sequence so they never pollute the main iteration numbering. */
export function trialsRootOf(iterationsRoot: string): string {
  return join(iterationsRoot, '_trials')
}

/** Discover existing trial dirs (sorted by name). */
export function listTrials(iterationsRoot: string): string[] {
  const root = trialsRootOf(iterationsRoot)
  if (!existsSync(root)) return []
  return readdirSync(root)
    .filter((n) => n.startsWith('trial-'))
    .sort()
    .map((n) => join(root, n))
}

/**
 * Create one trial dir for a candidate experiment: copies the base config
 * (with Data paths absolutized) and snapshots the baseline script as fit.py.
 * Trial dirs are NOT part of the iter-N sequence.
 */
export function createTrialDir(options: {
  iterationsRoot: string
  baseConfigPath: string
  label: string
  fitScriptPath?: string
  envFitScript?: string
  envPlotScript?: string
}): { trialDir: string; changed: string[]; warnings: string[]; scriptFiles: string[] } {
  const root = trialsRootOf(options.iterationsRoot)
  mkdirSync(root, { recursive: true })
  const trialDir = join(root, `trial-${options.label.replace(/[^a-zA-Z0-9._-]/g, '_')}`)
  if (!existsSync(options.baseConfigPath)) {
    throw new Error(`base config not found: ${options.baseConfigPath}`)
  }
  const changed: string[] = []
  const warnings: string[] = []
  const target = join(trialDir, 'config.yml')
  mkdirSync(trialDir, { recursive: true })
  copyFileSync(options.baseConfigPath, target)
  const pathStat = absolutizeDataPaths(target, dirname(options.baseConfigPath))
  changed.push(`config.yml <- ${options.baseConfigPath} (Data 路径已绝对化)`)
  if (pathStat.unresolved > 0) {
    warnings.push(
      `Data 路径绝对化：${pathStat.unresolved}/${pathStat.found} 个样本的路径无法读取` +
        `（${pathStat.rewritten} 个相对路径已绝对化）— 相对路径可能仍指向错误位置`,
    )
  }
  const scripts = resolveIterationScripts({
    iterationsRoot: options.iterationsRoot,
    baseConfigPath: options.baseConfigPath,
    ...(options.fitScriptPath !== undefined ? { fitScriptPath: options.fitScriptPath } : {}),
    ...(options.envFitScript !== undefined ? { envFitScript: options.envFitScript } : {}),
    ...(options.envPlotScript !== undefined ? { envPlotScript: options.envPlotScript } : {}),
  })
  warnings.push(...scripts.warnings)
  changed.push(...scripts.messages)
  const materialized = materializeScripts(trialDir, scripts, scripts.companions)
  changed.push(...materialized.changed)
  return { trialDir, changed, warnings, scriptFiles: [...scripts.seededFiles, ...materialized.files] }
}

/** Infer the iterations root from an iterDir (parent dir). */
export function iterationsRootOf(iterDir: string): string {
  return dirname(iterDir)
}

/**
 * Rewrite the Data section of a config.yml so every relative path is resolved
 * against `baseDir` (the directory the config originally lived in) and made
 * absolute. ctpwa reads config paths relative to its cwd, so iteration dirs
 * need absolute paths to stay correct.
 *
 * YAML-aware (parseDocument → mutate the path scalar → String), so it is
 * format-agnostic: flow (`data: [dat, "./x"]`), block sequences, quoted or
 * unquoted paths all work. Comments and the surrounding formatting are
 * preserved, and the file is only rewritten when something actually changed.
 * (The previous regex required the quoted-flow spelling, so a config written
 * in block style — e.g. one produced by auto_pwa_init_config — silently kept
 * its relative paths and broke at fit time.)
 *
 * The path is always element 1 of the sample list: `[dat, path]` and
 * `[ROOT, path, TTree, ...]` alike.
 *
 * @returns `found` samples seen, `rewritten` relative paths made absolute,
 * and `unresolved` samples whose path could not be read (malformed list) —
 * the caller warns on `unresolved`, not on "already absolute".
 */
export function absolutizeDataPaths(
  configPath: string,
  baseDir: string,
): { found: number; rewritten: number; unresolved: number } {
  const text = readFileSync(configPath, 'utf8')
  let doc: ReturnType<typeof parseDocument>
  try {
    doc = parseDocument(text)
  } catch {
    return { found: 0, rewritten: 0, unresolved: 0 }
  }
  const dataNode = doc.get('Data') ?? doc.get('data')
  if (!isMap(dataNode)) return { found: 0, rewritten: 0, unresolved: 0 }

  let found = 0
  let rewritten = 0
  let unresolved = 0
  // Keys whose element 1 IS a path. `*_weights` (bkg_weights / data_weights …)
  // hold numbers, not paths: counting them made every iter_start warn
  // "1/4 个样本的路径无法读取" (and inflated `found`, which could mask a real
  // malformed sample path).
  for (const key of ['data', 'phsp', 'phsp_truth', 'bkg']) {
    const sample = dataNode.get(key)
    if (sample === undefined) continue
    found += 1
    if (!isSeq(sample) || sample.items.length < 2) {
      unresolved += 1
      continue
    }
    const pathNode = sample.items[1]
    if (!isScalar(pathNode) || typeof pathNode.value !== 'string') {
      unresolved += 1
      continue
    }
    const p = pathNode.value
    if (p === '' || isAbsolute(p)) continue
    // Mutate the scalar's value in place so its quote style survives.
    pathNode.value = resolve(baseDir, p)
    rewritten += 1
  }
  if (rewritten > 0) writeFileSync(configPath, doc.toString({ lineWidth: 0, flowCollectionPadding: false }))
  return { found, rewritten, unresolved }
}
