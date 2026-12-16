/**
 * Analysis-level script library.
 *
 * The plugin ships a canonical fit driver template (`scripts/aifit.py`). Each
 * analysis gets an editable copy under `<analysis>/scripts/fit/aifit.py`;
 * every new iteration pins the script it used and snapshots the content as
 * `iter-N/fit.py`, so old rounds stay reproducible. Plot scripts follow the
 * same convention (`scripts/plot/plot.py` -> `iter-N/plot.py`).
 *
 * The layout is convention-based for now (directory + role). A manifest that
 * describes extra roles/artifacts can be layered on later; `scripts.json` in
 * each iteration is the stable record a future DSH UI can read.
 */
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { bundledAifitPath, bundledPlotPath } from './config.js'

export const SCRIPT_LIBRARY_DIRNAME = 'scripts'
export const SCRIPT_PINS_FILENAME = 'scripts.json'
export const SCRIPT_PIN_SCHEMA_VERSION = 1
export const SCRIPT_ROLES: readonly ScriptRole[] = ['fit', 'plot']
export type ScriptRole = 'fit' | 'plot'
export type ScriptSource = 'library' | 'bundled' | 'file' | 'inherit'
export const CANONICAL_SCRIPT_NAMES: Record<ScriptRole, string> = { fit: 'fit.py', plot: 'plot.py' }

const DEFAULT_FIT_ID = 'fit/aifit'
const DEFAULT_FIT_FILENAME = 'aifit.py'
const DEFAULT_PLOT_ID = 'plot/plot'
const DEFAULT_PLOT_FILENAME = 'plot.py'

export interface ScriptTemplateOrigin {
  md5: string
  version?: string
}

/** What one iteration used, written to `<iterDir>/scripts.json`. */
export interface ScriptPin {
  role: ScriptRole
  /** Library id, e.g. `fit/aifit` (or a derived id for an external/legacy file). */
  id: string
  /** md5 of the iteration's snapshot (`fit.py` / `plot.py`). */
  md5: string
  source: ScriptSource
  /** Relative path inside the analysis (only for source=library). */
  libraryPath?: string
  /** Absolute origin path (only for source=file/bundled). */
  sourcePath?: string
  /** Baseline iteration this snapshot was inherited from (source=inherit). */
  inheritedFrom?: string
  mode: 'snapshot'
  /** Set when the content still equals the plugin's bundled template. */
  template?: ScriptTemplateOrigin
  recordedAt: string
}

export interface ScriptPinsFile {
  schemaVersion: number
  scripts: Partial<Record<ScriptRole, ScriptPin>>
  /** Helper modules copied next to the script snapshots (e.g. pwa_optimizer.py). */
  companions?: ScriptCompanionPin[]
}

export interface LibraryScriptEntry {
  role: ScriptRole
  id: string
  path: string
  file: string
}

/** A helper module in `<analysis>/scripts/lib/` (shared by fit/plot scripts). */
export interface LibraryCompanion {
  file: string
  path: string
  libraryPath: string
}

/** A helper module copied into an iteration dir alongside fit.py/plot.py. */
export interface ResolvedCompanion {
  file: string
  fromPath: string
  source: 'library' | 'inherit'
  libraryPath?: string
  inheritedFrom?: string
}

export interface ScriptCompanionPin {
  /** Filename inside the iteration directory (e.g. pwa_optimizer.py). */
  file: string
  md5: string
  source: 'library' | 'inherit'
  libraryPath?: string
  inheritedFrom?: string
  recordedAt: string
}

/** A script selected for a new iteration, before it is snapshotted. */
export interface ResolvedScript {
  role: ScriptRole
  id: string
  source: ScriptSource
  /** Absolute path whose bytes become the snapshot. */
  fromPath: string
  md5: string
  libraryPath?: string
  sourcePath?: string
  inheritedFrom?: string
  template?: ScriptTemplateOrigin
}

export interface SeedResult {
  seeded: boolean
  files: string[]
  messages: string[]
  warnings: string[]
}

export interface ResolveScriptOptions {
  role: ScriptRole
  analysisRoot: string
  /** Explicit library id or path (relative to the analysis, or absolute). */
  explicit?: string
  /** Baseline iteration directory to inherit the script snapshot from. */
  baseIterDir?: string
  /** Machine-level default (`PWA_FIT_SCRIPT` / `PWA_PLOT_SCRIPT`), used when no explicit/inherit. */
  envDefault?: string
  bundledPath?: string
}

export interface ResolveScriptResult {
  script?: ResolvedScript
  warnings: string[]
}

export interface IterationScriptRequest {
  iterationsRoot: string
  baseConfigPath: string
  fitScriptPath?: string
  plotScriptPath?: string
  envFitScript?: string
  envPlotScript?: string
}

export interface IterationScriptsResolution {
  fit?: ResolvedScript
  plot?: ResolvedScript
  companions: ResolvedCompanion[]
  warnings: string[]
  seededFiles: string[]
  messages: string[]
}

export interface MaterializedScripts {
  files: string[]
  pins: Partial<Record<ScriptRole, ScriptPin>>
  companions: ScriptCompanionPin[]
  changed: string[]
  pinFile?: string
}

function md5Text(text: string): string {
  return createHash('md5').update(text, 'utf8').digest('hex')
}

/** md5 of a script's text (same convention as provenance's fitScriptMd5). */
export function scriptFileMd5(path: string): string {
  return md5Text(readFileSync(path, 'utf8'))
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

function cleanSpec(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

export function analysisRootFromIterationsRoot(iterationsRoot: string): string {
  return dirname(resolve(iterationsRoot))
}

export function scriptLibraryRoot(analysisRoot: string): string {
  return join(resolve(analysisRoot), SCRIPT_LIBRARY_DIRNAME)
}

export function isIterationDirName(path: string): boolean {
  return /^iter-\d+$/.test(basename(path))
}

/** List `.py` files of one role in the analysis script library (sorted). */
export function listLibraryScripts(analysisRoot: string, role: ScriptRole): LibraryScriptEntry[] {
  const dir = join(scriptLibraryRoot(analysisRoot), role)
  if (!existsSync(dir)) return []
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  return names
    .filter((name) => name.endsWith('.py'))
    .sort()
    .flatMap((name) => {
      const path = join(dir, name)
      if (!isFile(path)) return []
      return [{ role, id: `${role}/${name.slice(0, -3)}`, path, file: name }]
    })
}

/**
 * List helper modules in `<analysis>/scripts/lib/`.
 *
 * Helpers are not selectable entry points; they are copied next to the
 * iteration's fit.py/plot.py so scripts like aifit can `import pwa_optimizer`
 * after the snapshot. Every `.py` file in lib/ is copied.
 */
export function listLibraryCompanions(analysisRoot: string): LibraryCompanion[] {
  const dir = join(scriptLibraryRoot(analysisRoot), 'lib')
  if (!existsSync(dir)) return []
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  return names
    .filter((name) => name.endsWith('.py'))
    .sort()
    .flatMap((name) => {
      const path = join(dir, name)
      if (!isFile(path)) return []
      return [
        {
          file: name,
          path,
          libraryPath: relative(resolve(analysisRoot), path).split(/[\\/]/).join('/'),
        },
      ]
    })
}

/**
 * Seed the analysis script library from bundled templates:
 *   scripts/fit/aifit.py         when there is no fit entry at all
 *   scripts/plot/plot.py         when there is no plot entry at all (ctpwa official plot.py)
 *   scripts/lib/pwa_optimizer.py when that helper is missing (aifit imports it)
 * Never overwrites existing files: user edits stay untouched.
 */
export function ensureScriptLibrarySeed(
  analysisRoot: string,
  bundledFitPath = bundledAifitPath(),
  bundledPlotTemplatePath = bundledPlotPath(),
): SeedResult {
  const files: string[] = []
  const messages: string[] = []
  const warnings: string[] = []
  const bundledFitOk = existsSync(bundledFitPath) && isFile(bundledFitPath)

  if (listLibraryScripts(analysisRoot, 'fit').length === 0) {
    if (!bundledFitOk) {
      warnings.push(`插件自带 aifit.py 不存在，无法 seed 脚本库: ${bundledFitPath}`)
    } else {
      const dir = join(scriptLibraryRoot(analysisRoot), 'fit')
      const target = join(dir, DEFAULT_FIT_FILENAME)
      try {
        mkdirSync(dir, { recursive: true })
        copyFileSync(bundledFitPath, target)
        files.push(target)
        messages.push(
          `${SCRIPT_LIBRARY_DIRNAME}/fit/${DEFAULT_FIT_FILENAME} <- 插件模板（首次 seed，可自行微调）`,
        )
      } catch (e) {
        warnings.push(`seed 脚本库失败（${(e as Error).message}）: ${target}`)
      }
    }
  }

  if (listLibraryScripts(analysisRoot, 'plot').length === 0) {
    if (!existsSync(bundledPlotTemplatePath) || !isFile(bundledPlotTemplatePath)) {
      warnings.push(`插件自带 plot.py 不存在，无法 seed 脚本库: ${bundledPlotTemplatePath}`)
    } else {
      const dir = join(scriptLibraryRoot(analysisRoot), 'plot')
      const target = join(dir, DEFAULT_PLOT_FILENAME)
      try {
        mkdirSync(dir, { recursive: true })
        copyFileSync(bundledPlotTemplatePath, target)
        files.push(target)
        messages.push(
          `${SCRIPT_LIBRARY_DIRNAME}/plot/${DEFAULT_PLOT_FILENAME} <- ctpwa 官方 plot.py 模板（人读 PDF，可自行微调）`,
        )
      } catch (e) {
        warnings.push(`seed 脚本库失败（${(e as Error).message}）: ${target}`)
      }
    }
  }

  const optimizerSource = join(dirname(bundledFitPath), 'pwa_optimizer.py')
  const optimizerTarget = join(scriptLibraryRoot(analysisRoot), 'lib', 'pwa_optimizer.py')
  if (!existsSync(optimizerTarget)) {
    if (!existsSync(optimizerSource) || !isFile(optimizerSource)) {
      warnings.push(`插件自带 pwa_optimizer.py 不存在，无法 seed 脚本库: ${optimizerSource}`)
    } else {
      try {
        mkdirSync(dirname(optimizerTarget), { recursive: true })
        copyFileSync(optimizerSource, optimizerTarget)
        files.push(optimizerTarget)
        messages.push(
          `${SCRIPT_LIBRARY_DIRNAME}/lib/pwa_optimizer.py <- 插件模板（aifit 依赖，随快照复制）`,
        )
      } catch (e) {
        warnings.push(`seed 脚本库失败（${(e as Error).message}）: ${optimizerTarget}`)
      }
    }
  }

  return { seeded: files.length > 0, files, messages, warnings }
}

/** Read `<iterDir>/scripts.json` (tolerant: missing/corrupt -> undefined). */
export function readScriptPins(iterDir: string): ScriptPinsFile | undefined {
  const path = join(iterDir, SCRIPT_PINS_FILENAME)
  if (!existsSync(path)) return undefined
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as {
      schemaVersion?: unknown
      scripts?: unknown
      companions?: unknown
    }
    if (raw.scripts === null || typeof raw.scripts !== 'object' || Array.isArray(raw.scripts)) return undefined
    const scripts: Partial<Record<ScriptRole, ScriptPin>> = {}
    for (const role of SCRIPT_ROLES) {
      const entry = (raw.scripts as Record<string, unknown>)[role]
      if (entry !== null && typeof entry === 'object' && !Array.isArray(entry)) scripts[role] = entry as ScriptPin
    }
    const companions = Array.isArray(raw.companions)
      ? raw.companions.flatMap((c): ScriptCompanionPin[] => {
          if (c === null || typeof c !== 'object') return []
          const obj = c as Record<string, unknown>
          if (typeof obj.file !== 'string' || typeof obj.md5 !== 'string') return []
          return [
            {
              file: obj.file,
              md5: obj.md5,
              source: obj.source === 'inherit' ? 'inherit' : 'library',
              ...(typeof obj.libraryPath === 'string' ? { libraryPath: obj.libraryPath } : {}),
              ...(typeof obj.inheritedFrom === 'string' ? { inheritedFrom: obj.inheritedFrom } : {}),
              recordedAt: typeof obj.recordedAt === 'string' ? obj.recordedAt : '',
            },
          ]
        })
      : undefined
    return {
      schemaVersion: typeof raw.schemaVersion === 'number' ? raw.schemaVersion : SCRIPT_PIN_SCHEMA_VERSION,
      scripts,
      ...(companions !== undefined && companions.length > 0 ? { companions } : {}),
    }
  } catch {
    return undefined
  }
}

/** Write the iteration's script pin record atomically (tmp + rename). */
export function writeScriptPins(
  iterDir: string,
  scripts: Partial<Record<ScriptRole, ScriptPin>>,
  companions: ScriptCompanionPin[] = [],
): string {
  const path = join(iterDir, SCRIPT_PINS_FILENAME)
  const data: ScriptPinsFile = {
    schemaVersion: SCRIPT_PIN_SCHEMA_VERSION,
    scripts,
    ...(companions.length > 0 ? { companions } : {}),
  }
  const tmp = `${path}.tmp-${Date.now().toString(36)}`
  mkdirSync(iterDir, { recursive: true })
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`)
  renameSync(tmp, path)
  return path
}

function bundledPackageVersion(bundledPath: string): string | undefined {
  try {
    const raw = JSON.parse(readFileSync(join(dirname(dirname(bundledPath)), 'package.json'), 'utf8')) as {
      version?: unknown
    }
    return typeof raw.version === 'string' ? raw.version : undefined
  } catch {
    return undefined
  }
}

function templateOriginFor(
  role: ScriptRole,
  md5: string,
  bundledPath: string | undefined,
): ScriptTemplateOrigin | undefined {
  if (role !== 'fit' || bundledPath === undefined || !isFile(bundledPath)) return undefined
  try {
    if (scriptFileMd5(bundledPath) !== md5) return undefined
    const version = bundledPackageVersion(bundledPath)
    return { md5, ...(version !== undefined ? { version } : {}) }
  } catch {
    return undefined
  }
}

interface ClassifiedPath {
  source: ScriptSource
  id: string
  libraryPath?: string
  sourcePath?: string
}

function classifyPath(
  analysisRoot: string,
  role: ScriptRole,
  path: string,
  bundledPath: string | undefined,
): ClassifiedPath {
  const abs = resolve(path)
  const libRoot = scriptLibraryRoot(analysisRoot)
  const relLib = relative(libRoot, abs)
  const parts = relLib.split(/[\\/]/)
  if (relLib !== '' && !relLib.startsWith('..') && !isAbsolute(relLib) && parts.length === 2 && parts[0] === role) {
    const libraryPath = relative(resolve(analysisRoot), abs).split(/[\\/]/).join('/')
    return { source: 'library', id: `${role}/${basename(parts[1]!, '.py')}`, libraryPath }
  }
  if (bundledPath !== undefined && existsSync(bundledPath) && resolve(bundledPath) === abs) {
    return { source: 'bundled', id: `${role}/${basename(bundledPath, '.py')}`, sourcePath: abs }
  }
  return { source: 'file', id: `${role}/${basename(abs, '.py')}`, sourcePath: abs }
}

function pathCandidates(analysisRoot: string, role: ScriptRole, spec: string): string[] {
  const out: string[] = []
  const add = (p: string): void => {
    const abs = resolve(p)
    if (!out.includes(abs)) out.push(abs)
  }
  if (isAbsolute(spec)) {
    add(spec)
  } else if (spec.startsWith('./') || spec.startsWith('../')) {
    add(join(analysisRoot, spec))
  } else if (spec.startsWith(`${SCRIPT_LIBRARY_DIRNAME}/`) || spec.startsWith(`${SCRIPT_LIBRARY_DIRNAME}\\`)) {
    const p = join(analysisRoot, spec)
    add(p)
    if (!spec.endsWith('.py')) add(`${p}.py`)
  } else if (spec.startsWith(`${role}/`) || spec.startsWith(`${role}\\`)) {
    const rest = spec.slice(role.length + 1)
    const dir = join(scriptLibraryRoot(analysisRoot), role)
    add(join(dir, rest.endsWith('.py') ? rest : `${rest}.py`))
    add(join(dir, rest))
  } else if (spec.includes('/') || spec.includes('\\')) {
    add(join(analysisRoot, spec))
  } else {
    const dir = join(scriptLibraryRoot(analysisRoot), role)
    add(join(dir, spec.endsWith('.py') ? spec : `${spec}.py`))
    add(join(dir, spec))
  }
  return out
}

function resolvedFrom(
  role: ScriptRole,
  fromPath: string,
  classified: ClassifiedPath,
  bundledPath: string | undefined,
): ResolvedScript {
  const md5 = scriptFileMd5(fromPath)
  const template = templateOriginFor(role, md5, bundledPath)
  return {
    role,
    id: classified.id,
    source: classified.source,
    fromPath,
    md5,
    ...(classified.libraryPath !== undefined ? { libraryPath: classified.libraryPath } : {}),
    ...(classified.sourcePath !== undefined ? { sourcePath: classified.sourcePath } : {}),
    ...(template !== undefined ? { template } : {}),
  }
}

function resolveExplicitScript(
  analysisRoot: string,
  role: ScriptRole,
  spec: string,
  bundledPath: string | undefined,
): ResolvedScript {
  const found = pathCandidates(analysisRoot, role, spec).find((p) => existsSync(p) && isFile(p))
  if (found === undefined) {
    const available = listLibraryScripts(analysisRoot, role).map((e) => e.id)
    throw new Error(
      `找不到 ${role} 脚本 "${spec}"；库脚本: ${available.length > 0 ? available.join(', ') : '（空）'}` +
        '（库 id 例如 fit/aifit，也可以传相对分析目录的路径或绝对路径）',
    )
  }
  return resolvedFrom(role, found, classifyPath(analysisRoot, role, found, bundledPath), bundledPath)
}

function resolveInheritedScript(
  analysisRoot: string,
  role: ScriptRole,
  baseIterDir: string,
  bundledPath: string | undefined,
): { script?: ResolvedScript; warnings: string[] } {
  const warnings: string[] = []
  const canonical = join(baseIterDir, CANONICAL_SCRIPT_NAMES[role])
  const pins = readScriptPins(baseIterDir)
  const pin = pins?.scripts[role]
  if (!existsSync(canonical) || !isFile(canonical)) {
    if (pin !== undefined) {
      warnings.push(
        `基线 ${basename(baseIterDir)} 的 scripts.json 记录了 ${role} 脚本（${pin.id}），但 ${canonical} 不存在——已回退到库默认`,
      )
    }
    return { warnings }
  }
  let md5: string
  try {
    md5 = scriptFileMd5(canonical)
  } catch (e) {
    warnings.push(`基线脚本不可读（${(e as Error).message}）: ${canonical}`)
    return { warnings }
  }
  const template = pin?.template ?? templateOriginFor(role, md5, bundledPath)
  if (pin !== undefined) {
    if (pin.md5 !== md5) {
      warnings.push(
        `基线 ${basename(baseIterDir)} 的 ${role} 快照与 scripts.json 记录不一致（md5 ${pin.md5} -> ${md5}）——按实际快照内容继承`,
      )
    }
    return {
      script: {
        role,
        id: pin.id,
        source: 'inherit',
        fromPath: canonical,
        md5,
        ...(pin.libraryPath !== undefined ? { libraryPath: pin.libraryPath } : {}),
        inheritedFrom: basename(baseIterDir),
        ...(template !== undefined ? { template } : {}),
      },
      warnings,
    }
  }
  // Legacy iteration (pre script-library): fit.py was often a symlink to the
  // bundled driver. Keep its content but give the pin a stable id.
  let id = `${role}/custom`
  try {
    if (lstatSync(canonical).isSymbolicLink()) {
      const target = realpathSync(canonical)
      id = classifyPath(analysisRoot, role, target, bundledPath).id
    }
  } catch {
    // keep role/custom
  }
  return {
    script: {
      role,
      id,
      source: 'inherit',
      fromPath: canonical,
      md5,
      inheritedFrom: basename(baseIterDir),
      ...(template !== undefined ? { template } : {}),
    },
    warnings,
  }
}

/**
 * Resolve one role's script for a new iteration:
 * explicit > baseline snapshot > env default > library default > bundled (fit).
 */
export function resolveScriptChoice(options: ResolveScriptOptions): ResolveScriptResult {
  const role = options.role
  const analysisRoot = resolve(options.analysisRoot)
  const bundledPath = role === 'fit' ? (options.bundledPath ?? bundledAifitPath()) : options.bundledPath
  const warnings: string[] = []

  const explicit = cleanSpec(options.explicit)
  if (explicit !== undefined) {
    return {
      script: resolveExplicitScript(analysisRoot, role, explicit, bundledPath),
      warnings,
    }
  }

  if (options.baseIterDir !== undefined && isIterationDirName(options.baseIterDir)) {
    const inherited = resolveInheritedScript(analysisRoot, role, resolve(options.baseIterDir), bundledPath)
    warnings.push(...inherited.warnings)
    if (inherited.script !== undefined) {
      return { script: inherited.script, warnings }
    }
  }

  const envDefault = cleanSpec(options.envDefault)
  if (envDefault !== undefined) {
    const envPath = isAbsolute(envDefault) ? envDefault : resolve(envDefault)
    if (!existsSync(envPath) || !isFile(envPath)) {
      throw new Error(`env 指定的 ${role} 脚本不存在: ${envDefault}`)
    }
    return {
      script: resolvedFrom(role, envPath, classifyPath(analysisRoot, role, envPath, bundledPath), bundledPath),
      warnings,
    }
  }

  const entries = listLibraryScripts(analysisRoot, role)
  if (role === 'fit') {
    const pick = entries.find((e) => e.id === DEFAULT_FIT_ID) ?? entries[0]
    if (pick !== undefined) {
      return {
        script: resolvedFrom(role, pick.path, classifyPath(analysisRoot, role, pick.path, bundledPath), bundledPath),
        warnings,
      }
    }
    if (bundledPath !== undefined && existsSync(bundledPath) && isFile(bundledPath)) {
      return {
        script: resolvedFrom(
          role,
          bundledPath,
          classifyPath(analysisRoot, role, bundledPath, bundledPath),
          bundledPath,
        ),
        warnings,
      }
    }
    throw new Error(
      `没有可用的 fit 脚本：库 ${join(scriptLibraryRoot(analysisRoot), 'fit')} 为空，且插件自带 aifit.py 不存在`,
    )
  }

  const plotPick = entries.find((e) => e.id === DEFAULT_PLOT_ID)
  if (plotPick !== undefined) {
    return {
      script: resolvedFrom(role, plotPick.path, classifyPath(analysisRoot, role, plotPick.path, bundledPath), bundledPath),
      warnings,
    }
  }
  return { warnings }
}

/** Resolve fit/plot for a new iteration or trial directory. */
export function resolveIterationScripts(options: IterationScriptRequest): IterationScriptsResolution {
  const iterationsRoot = resolve(options.iterationsRoot)
  const analysisRoot = analysisRootFromIterationsRoot(iterationsRoot)
  const baseDir = dirname(resolve(options.baseConfigPath))
  const baseIterDir = isIterationDirName(baseDir) ? baseDir : undefined
  const seed = ensureScriptLibrarySeed(analysisRoot)
  const fit = resolveScriptChoice({
    role: 'fit',
    analysisRoot,
    ...(options.fitScriptPath !== undefined ? { explicit: options.fitScriptPath } : {}),
    ...(baseIterDir !== undefined ? { baseIterDir } : {}),
    ...(options.envFitScript !== undefined ? { envDefault: options.envFitScript } : {}),
  })
  const plot = resolveScriptChoice({
    role: 'plot',
    analysisRoot,
    ...(options.plotScriptPath !== undefined ? { explicit: options.plotScriptPath } : {}),
    ...(baseIterDir !== undefined ? { baseIterDir } : {}),
    ...(options.envPlotScript !== undefined ? { envDefault: options.envPlotScript } : {}),
  })
  const companionWarnings: string[] = []
  let companions: ResolvedCompanion[] = listLibraryCompanions(analysisRoot).map((c) => ({
    file: c.file,
    fromPath: c.path,
    source: 'library',
    libraryPath: c.libraryPath,
  }))
  const allInherited =
    fit.script !== undefined &&
    fit.script.source === 'inherit' &&
    (plot.script === undefined || plot.script.source === 'inherit')
  if (allInherited && baseIterDir !== undefined) {
    const baseCompanions = readScriptPins(baseIterDir)?.companions ?? []
    if (baseCompanions.length > 0) {
      const inherited: ResolvedCompanion[] = []
      let ok = true
      for (const companion of baseCompanions) {
        const fromPath = join(baseIterDir, companion.file)
        if (!existsSync(fromPath) || !isFile(fromPath)) {
          companionWarnings.push(
            `基线 ${basename(baseIterDir)} 的 helper ${companion.file} 不存在（${fromPath}）——已回退到脚本库的 helper`,
          )
          ok = false
          break
        }
        let actual: string
        try {
          actual = scriptFileMd5(fromPath)
        } catch (e) {
          companionWarnings.push(
            `基线 ${basename(baseIterDir)} 的 helper ${companion.file} 不可读（${(e as Error).message}）——已回退到脚本库的 helper`,
          )
          ok = false
          break
        }
        if (actual !== companion.md5) {
          companionWarnings.push(
            `基线 ${basename(baseIterDir)} 的 helper ${companion.file} 与 scripts.json 记录不一致（md5 ${companion.md5} -> ${actual}）——按实际内容继承`,
          )
        }
        inherited.push({
          file: companion.file,
          fromPath,
          source: 'inherit',
          ...(companion.libraryPath !== undefined ? { libraryPath: companion.libraryPath } : {}),
          inheritedFrom: basename(baseIterDir),
        })
      }
      if (ok) companions = inherited
    }
  }
  return {
    ...(fit.script !== undefined ? { fit: fit.script } : {}),
    ...(plot.script !== undefined ? { plot: plot.script } : {}),
    companions,
    warnings: [...seed.warnings, ...fit.warnings, ...plot.warnings, ...companionWarnings],
    seededFiles: seed.files,
    messages: seed.messages,
  }
}

/**
 * Snapshot one resolved script into the iteration dir and build its pin.
 * The iteration always holds real files (never symlinks), so it is tracked by
 * the analysis git and remains runnable after the analysis is moved.
 */
export function snapshotScript(
  iterDir: string,
  resolved: ResolvedScript,
  when = new Date(),
): { path: string; pin: ScriptPin } {
  const path = join(iterDir, CANONICAL_SCRIPT_NAMES[resolved.role])
  if (resolve(resolved.fromPath) !== resolve(path)) copyFileSync(resolved.fromPath, path)
  const md5 = scriptFileMd5(path)
  return {
    path,
    pin: {
      role: resolved.role,
      id: resolved.id,
      md5,
      source: resolved.source,
      ...(resolved.libraryPath !== undefined ? { libraryPath: resolved.libraryPath } : {}),
      ...(resolved.sourcePath !== undefined ? { sourcePath: resolved.sourcePath } : {}),
      ...(resolved.inheritedFrom !== undefined ? { inheritedFrom: resolved.inheritedFrom } : {}),
      mode: 'snapshot',
      ...(resolved.template !== undefined ? { template: resolved.template } : {}),
      recordedAt: when.toISOString(),
    },
  }
}

/** Snapshot every selected role and write `<iterDir>/scripts.json`. */
export function materializeScripts(
  iterDir: string,
  scripts: Partial<Record<ScriptRole, ResolvedScript>>,
  companions: ResolvedCompanion[] = [],
  when = new Date(),
): MaterializedScripts {
  const files: string[] = []
  const pins: Partial<Record<ScriptRole, ScriptPin>> = {}
  const companionPins: ScriptCompanionPin[] = []
  const changed: string[] = []
  const reserved = new Set(Object.values(CANONICAL_SCRIPT_NAMES))
  for (const companion of companions) {
    if (reserved.has(companion.file)) {
      throw new Error(`scripts/lib/${companion.file} 与规范脚本名冲突（fit.py/plot.py）`)
    }
  }
  for (const role of SCRIPT_ROLES) {
    const resolved = scripts[role]
    if (resolved === undefined) continue
    const { path, pin } = snapshotScript(iterDir, resolved, when)
    files.push(path)
    pins[role] = pin
    changed.push(`${CANONICAL_SCRIPT_NAMES[role]} <- ${pin.id} [${pin.source}] md5 ${pin.md5.slice(0, 8)}`)
  }
  for (const companion of companions) {
    const target = join(iterDir, companion.file)
    if (resolve(companion.fromPath) !== resolve(target)) copyFileSync(companion.fromPath, target)
    const md5 = scriptFileMd5(target)
    files.push(target)
    companionPins.push({
      file: companion.file,
      md5,
      source: companion.source,
      ...(companion.libraryPath !== undefined ? { libraryPath: companion.libraryPath } : {}),
      ...(companion.inheritedFrom !== undefined ? { inheritedFrom: companion.inheritedFrom } : {}),
      recordedAt: when.toISOString(),
    })
    changed.push(
      `${companion.file} <- ${companion.libraryPath ?? companion.inheritedFrom ?? companion.source} md5 ${md5.slice(0, 8)}`,
    )
  }
  if (Object.keys(pins).length === 0 && companionPins.length === 0) {
    return { files, pins, companions: companionPins, changed }
  }
  const pinFile = writeScriptPins(iterDir, pins, companionPins)
  files.push(pinFile)
  changed.push(`${SCRIPT_PINS_FILENAME}（本轮脚本 pin）`)
  return { files, pins, companions: companionPins, changed, pinFile }
}
