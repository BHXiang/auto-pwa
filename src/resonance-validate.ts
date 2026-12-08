/**
 * auto_pwa_resonance_validate: programmatic gate for adding a resonance to a PWA
 * config. Errors block the edit; warnings inform the model's decision.
 *
 * Hard rules (errors):
 *   1. model structural validity: a KNOWN model (BWR/BW/ONE/Flatte/GS/Interp/
 *      Custom) gets its parameter arity enforced; an UNKNOWN model is a
 *      warning only (the escape hatch for new ctpwa lineshapes — the run gate
 *      then delegates the verdict to `ctpwa --validate-only`).
 *   2. PDG backing: BWR/BW/Flatte names must hit data/pdg.json.
 *      ONE (phase-space term) is exempt — its amplitude is the barrier
 *      factor only and the mass parameter is a placeholder (ctpwa
 *      Resonance.cu), so it is not a particle claim.
 *   3. JPC consistency: (J,P) of the proposal must equal the PDG entry's.
 *   4. Kinematic threshold: m_R <= m_A - m_B (+ tolerance) for the chain.
 *   5. No duplicate (name or normalized alias already in config).
 *   6. The [J,P] group must exist in the chain's intermediates.
 *   7. Parameter structure per model (ctpwa parses parameters as a plain
 *      double vector — wrong length crashes the fit).
 *   8. Mass agrees with PDG within tolerance.
 *   9. free/free_range structure legal; initial values inside ranges.
 *  10. Decay-vertex gate: the proposed J^P must be in the pairJPC set of the
 *      intermediate's decay step (R -> d1 + d2: S from daughter spins,
 *      J = L (x) S, P = P1*P2*(-1)^L, identical selection rule, maxL).
 *  11. C conservation at the production vertex: when A, B and the pair all
 *      have defined C, C(A) = C(R)*C(B) must hold (the pair's C comes from
 *      pairJPC: conjugate pairs and identical groups only).
 *  12. Identical selection rule is enforced inside pairJPC (rule 10) via
 *      Constraints.identical groups; a step with same-named daughters that
 *      is NOT declared identical gets a warning (the engine will not
 *      symmetrize without the declaration).
 *
 * Pure function; no I/O.
 */
import { lookupFurther, normalizeName, resonanceConfigKey } from './lookup.js'
import { conventionFor, conventionHint } from './lineshape.js'
import { hasDecayTo, allowedIntermediateJP } from './decay-check.js'
import { analyzeIntermediateJPC, deriveIntermediateCharge } from './intermediate-jpc.js'
import { explicitJp } from './jpc.js'
import type {
  ChainKinematics,
  DecayStep,
  JP,
  PwaConfig,
  PwaConstraints,
  ResonanceDb,
  ResonanceProposal,
  ValidationIssue,
  ValidationResult,
} from './types.js'

/** ctpwa's resonance model table (Resonance.cu: model -> ResModelType).
 *
 * BWR/BW/ONE/Flatte/GS have a known parameter arity; Interp (external table)
 * and Custom (DSL) carry their payload in `options`. A model outside this list
 * is NOT rejected: it is a warning, and the authoritative verdict comes from
 * `ctpwa --validate-only` at fit time (the run gate) — otherwise a new engine
 * model could not be tried without a plugin release. */
export const RESONANCE_MODELS: readonly string[] = ['BWR', 'BW', 'ONE', 'Flatte', 'GS', 'Interp', 'Custom']

/** Models asserting a specific PDG particle: must have PDG backing.
 * Exported so the run-time gate (config-gate) uses the same table. */
export const PARTICLE_MODELS: readonly string[] = ['BWR', 'BW', 'Flatte', 'GS']

/** Parameter arity constraints per model (ctpwa Resonance constructor).
 * Interp/Custom take their payload from `options`, so 0 parameters is legal. */
const PARAM_ARITY: Record<string, { min: number; max?: number }> = {
  BWR: { min: 2 }, // [mass, width(, r)]
  BW: { min: 2 }, // [mass, width]
  ONE: { min: 0, max: 1 }, // [mass] 占位；可省略（ctpwa: Bf 的 q0 取固定参考，占位值不进入振幅）
  Flatte: { min: 2 }, // [mass, g1, ...]
  GS: { min: 2 }, // [mass, width]（Gounaris-Sakurai，ρ 专用）
  Interp: { min: 0 }, // 外部插值表，见 options.file/method
  Custom: { min: 0 }, // DSL 表达式，见 options
}

export interface ValidateOptions {
  /** Extra slack beyond m_R <= m_A - m_B for off-shell tails, GeV. */
  massTolerance?: number
  /** PDG mass agreement tolerance, GeV. Default max(0.020, 0.5 * width). */
  massAgreementTolerance?: number
  /** Threshold proximity that triggers the off-shell warning, GeV. Default 0.2. */
  nearThresholdMargin?: number
  /** Width deviation fraction for the warning. Default 0.5. */
  widthDeviationFraction?: number
  /** Final-state daughters for the decay-mode warning, e.g. ['K+', 'eta']. */
  decayTo?: string[]
  /** Group size above which the crowded-group warning fires. Default 6. */
  crowdedGroupSize?: number
  /** Mass window (GeV) for the overlapping-mass warning. Default 0.05. */
  overlapWindow?: number
  /** Max orbital momentum for the J^P reachability gate. Default 4. */
  maxL?: number
}

/** The config surface validation reads (PwaConfig subset). */
export interface ValidationConfig {
  particles: Record<string, { j: number; p: 1 | -1; mass: number; pdgid?: number }>
  /** Resonance specs; J/P are OPTIONAL (ctpwa: the intermediates group governs). */
  resonances: Record<string, { j?: number; p?: 1 | -1; parameters: number[] }>
  decayChains?: PwaConfig['decayChains']
  kinematics: Record<string, ChainKinematics>
  constraints?: PwaConstraints
}

const err = (code: string, message: string): ValidationIssue => ({ code, message })
const warn = err

/**
 * Structural parameter check shared by the write gate (validateResonanceAddition)
 * and the writer (applyResonanceAddition) — one source of truth, so the two can
 * never drift. Returns an error message, or undefined when the structure is
 * acceptable. A KNOWN model gets its arity enforced; an unknown model is not
 * checked here (the run gate defers to `ctpwa --validate-only`).
 */
export function parameterStructureError(
  model: string,
  parameters: number[],
  hasChannels: boolean,
): ValidationIssue | undefined {
  const issue = (message: string): ValidationIssue => err('invalid-parameters', message)
  const known = RESONANCE_MODELS.includes(model)
  const arity = PARAM_ARITY[model]
  // ONE 的 mass 只是占位；Interp/Custom 的载荷在 options 里；未知模型不检查。
  const massOptional =
    !known || (parameters.length === 0 && (model === 'ONE' || (arity !== undefined && arity.min === 0)))
  if (!massOptional && (!Number.isFinite(parameters[0]) || (parameters[0] as number) <= 0)) {
    return issue('parameters[0] (mass) must be a positive number')
  }
  if (arity !== undefined) {
    if (parameters.length < arity.min) {
      return issue(`${model} needs >= ${arity.min} parameters, got ${parameters.length}`)
    }
    if (arity.max !== undefined && parameters.length > arity.max) {
      return issue(`${model} takes at most ${arity.max} parameter(s), got ${parameters.length}`)
    }
  }
  if (model === 'BWR' && parameters.length >= 2 && (parameters[1] as number) < 0) {
    return issue('BWR width (parameters[1]) must be >= 0')
  }
  if (model === 'Flatte' && !hasChannels) {
    return err('flatte-needs-channels', 'Flatte model requires the channels field')
  }
  return undefined
}

/**
 * Validate a model-proposed resonance addition against the PDG table and the
 * current config. `config` is the parsed config.yml (config-edit parseConfig).
 */
export function validateResonanceAddition(
  db: ResonanceDb,
  config: ValidationConfig,
  proposal: ResonanceProposal,
  options: ValidateOptions = {},
): ValidationResult {
  const errors: ValidationIssue[] = []
  const warnings: ValidationIssue[] = []
  const {
    massTolerance = 0,
    nearThresholdMargin = 0.2,
    widthDeviationFraction = 0.5,
    crowdedGroupSize = 6,
    overlapWindow = 0.05,
    decayTo,
  } = options

  // --- 1. model type -------------------------------------------------------
  // Known models are checked structurally; an UNKNOWN model is a WARNING, not
  // an error: the escape hatch lets a new/special ctpwa lineshape be tried
  // without a plugin release, and the authoritative verdict is
  // `ctpwa --validate-only` in the run gate.
  const knownModel = RESONANCE_MODELS.includes(proposal.model)
  if (!knownModel) {
    warnings.push(
      warn(
        'unknown-model',
        `model "${proposal.model}" is not in the plugin's known list (${RESONANCE_MODELS.join('/')}) — ` +
          `PDG/mass/arity checks are skipped and the run gate delegates to ctpwa --validate-only. ` +
          `If ctpwa rejects it, the fit will not start.`,
      ),
    )
  }
  const isParticle = PARTICLE_MODELS.includes(proposal.model)

  // --- 7. parameter structure (early, cheap; blocks everything else) -------
  // One shared structural check (parameterStructureError) so the gate and the
  // writer cannot drift.
  const structErr = parameterStructureError(proposal.model, proposal.parameters, proposal.channels !== undefined)
  if (structErr !== undefined) {
    errors.push(structErr)
  }
  // Model-specific payload (escape hatch): structural presence only — the
  // engine owns the semantics, so these are warnings with an actionable hint.
  if (proposal.model === 'Interp' && proposal.options?.file === undefined) {
    warnings.push(
      warn('interp-needs-file', 'Interp 模型通常需要 options.file（插值表路径）——缺表 ctpwa 会拒绝'),
    )
  }
  if (proposal.model === 'Custom' && proposal.options === undefined) {
    warnings.push(
      warn('custom-needs-options', 'Custom 模型需要 options（DSL 载荷）——不写 ctpwa 会拒绝'),
    )
  }

  // --- 9. free/free_range structure ----------------------------------------
  const free = proposal.free ?? []
  const freeRange = proposal.freeRange ?? []
  const freeAll = free.includes(-1)
  const freeIndexes = freeAll ? proposal.parameters.map((_, i) => i) : free
  for (const idx of freeIndexes) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= proposal.parameters.length) {
      errors.push(err('invalid-free', `free index ${idx} out of range for ${proposal.parameters.length} parameters`))
    }
  }
  if (freeRange.length !== 0 && freeRange.length !== (freeAll ? proposal.parameters.length : free.length)) {
    errors.push(err('invalid-free', `free_range has ${freeRange.length} entries but free has ${freeAll ? proposal.parameters.length : free.length}`))
  }
  for (const [i, [lo, hi]] of freeRange.entries()) {
    const idx = freeAll ? i : free[i]
    if (!(lo < hi)) {
      errors.push(err('invalid-free', `free_range[${i}] must satisfy lo < hi, got [${lo}, ${hi}]`))
      continue
    }
    if (idx >= 0 && idx < proposal.parameters.length) {
      const v = proposal.parameters[idx]
      if (!(v >= lo && v <= hi)) {
        errors.push(err('invalid-free', `initial parameter[${idx}] = ${v} lies outside free_range [${lo}, ${hi}]`))
      }
    }
  }

  // --- PDG lookup (particle models only) -----------------------------------
  const pdgHits = isParticle ? db.resonances.filter((r) => normalizeName(r.id) === normalizeName(proposal.name) || r.aliases.some((a) => normalizeName(a) === normalizeName(proposal.name))) : []
  // **只有 status === 'pdg' 才算"有 PDG 依据"**：`seed`/`local` 是本地登记
  // （历史上 agent 往 PDG 表里加过 PDG 没有的态 → 门禁被自己的数据糊弄了）。
  // Prefer an EXACT id match for the charge member: `normalizeName` merges
  // rho(770)+/- (and K*(892)+/-), so the first hit could be the wrong sign.
  const exactPdg = pdgHits.find((r) => r.status === 'pdg' && r.id.toLowerCase() === proposal.name.toLowerCase())
  const pdg = exactPdg ?? pdgHits.find((r) => r.status === 'pdg')
  const local = pdgHits.find((r) => r.status !== 'pdg')
  // PDG knows the state but gives no usable (J^P, mass): low-confidence index.
  const further = isParticle && pdg === undefined ? lookupFurther(db, { name: proposal.name })[0] : undefined
  const hasReference = proposal.reference !== undefined && proposal.reference.trim() !== ''

  // --- 2. PDG backing ------------------------------------------------------
  if (isParticle && pdg === undefined) {
    if (local !== undefined) {
      // 本地登记（非 PDG）：**不阻塞**——分析自己的态可以存在，但"PDG 依据"这句话
      // 不再成立，必须说清楚，并指向两个合法出口（cite / ONE）。
      warnings.push(
        warn(
          'local-not-pdg',
          `"${proposal.name}" 命中本地登记（status=${local.status}），**不在 PDG 表中**：` +
            `这不阻塞拟合，但"PDG 依据"不再成立。请补 \`reference\`（发表出处），` +
            `或对相空间项用 \`model: ONE\`。注意 PDG 事实由 data/pdg.json + manifest 校验和维护，不要手改。`,
        ),
      )
    } else if (further !== undefined) {
      // PDG 收录、但没有可用的 (J^P, 质量)：不阻塞（低可信度依据），但必须说清
      // 证据强度，否则模型会把它当成 PDG 平均值。
      const jpText = further.jp !== undefined ? jpLabel(further.jp) : '未定'
      const massText = further.mass !== undefined ? `，质量=${further.mass.toFixed(4)} GeV（单次测量，非平均值）` : '，无质量'
      const why =
        further.reason === 'no-summary-mass'
          ? 'PDG 未把它放进 Summary Table（OMITTED FROM SUMMARY TABLE），没有平均质量/宽度'
          : further.reason === 'no-jp'
            ? 'PDG 尚未确定它的 J^P'
            : 'PDG 只登记了名字，J^P 与质量都未定'
      warnings.push(
        warn(
          'further-state-low-confidence',
          `"${proposal.name}" 在 PDG 中收录（PDG id ${further.pdgid ?? '?'}；J^P=${jpText}${massText}），` +
            `但 ${why}。**低可信度依据**：可以证明"PDG 确实有这个态"，但 mass/width 必须取自具体测量并写 ` +
            `\`reference\`（DOI/引用），否则拟合不可回溯；J^P 也不应当成 PDG 认定值。` +
            (hasReference ? '' : ' 建议现在就补 `reference`。'),
        ),
      )
      if (further.jp !== undefined && !sameJp(further.jp, proposal.jpGroup)) {
        warnings.push(
          warn(
            'further-state-jp-mismatch',
            `PDG 给 ${proposal.name} 的 J^P 是 ${jpLabel(further.jp)}，但 proposal 写的是 ` +
              `${jpLabel(proposal.jpGroup)}——这个 J^P 不是 PDG 平均值，冲突时以你的测量/引用为准。`,
          ),
        )
      }
    } else if (hasReference) {
      // Provenance overrides: a state whose parameters come from a recent
      // experiment may not be in the current PDG edition yet.
      warnings.push(
        warn(
          'not-on-pdg-with-reference',
          `"${proposal.name}" is not in the PDG table, but the proposal carries reference ` +
            `"${proposal.reference}". PDG-average checks are skipped; physics reachability ` +
            `(threshold, J^P, C) is still enforced. Verify the name spelling and cite the paper.`,
        ),
      )
    } else {
      if (hasReference) {
        // **提示语承诺过"传 reference 即可"，但这里原来无条件报错** —— 修掉这个不一致：
        // 真实的新态（有发表出处）应当被接受，只是"PDG 依据"这句话不成立。
        warnings.push(
          warn(
            'not-on-pdg-with-reference',
            `"${proposal.name}" 不在 PDG 表中，按 \`reference\` = "${proposal.reference}" 采纳：` +
              `不阻塞拟合，但这不是 PDG 平均值，报告里必须写明出处；` +
              `若该态会在本项目反复使用，建议登记到 local-states.json（同样要 reference）。`,
          ),
        )
      } else {
        errors.push(
          err(
            'not-on-pdg',
            `"${proposal.name}" 不在 PDG 表中。三条合法出路：` +
              `① 它是真实新态 → 传 \`reference\`（DOI/实验名），或在 local-states.json 登记（带 reference）；` +
              `② 只是数据驱动的有效结构 → 用 \`model: ONE\`（相空间项，无需 PDG）；` +
              `③ 名字拼写问题 → 用 auto_pwa_lookup 查规范名。`,
          ),
        )
      }
    }
  }

  // --- 3. JPC consistency --------------------------------------------------
  if (isParticle && pdg && !sameJp(pdg.jp, proposal.jpGroup)) {
    // A resonance-level J/P is optional in ctpwa; when it is absent the [J,P]
    // of the intermediates group governs. For charge-conjugate chains the
    // group parity legitimately flips relative to the PDG value (the config's
    // antiparticle parity convention, e.g. N(1720) 3/2+ in N* → p η but 3/2−
    // in N̄* → p̄ η), so only J is enforced strictly there; a P flip is a
    // warning. A J/P written explicitly on the resonance entry is a human
    // assertion and stays strict.
    const explicit = explicitJp(config.resonances[proposal.name] ?? {})
    if (hasReference) {
      warnings.push(
        warn(
          'jpc-deviates-with-reference',
          `PDG gives ${proposal.name} J^P = ${jpLabel(pdg.jp)}, but the proposal targets ` +
            `${jpLabel(proposal.jpGroup)} (reference "${proposal.reference}"). ` +
            `Adopted per reference; verify the recent measurement supports the assignment.`,
        ),
      )
    } else if (pdg.jp.j === proposal.jpGroup.j && explicit === undefined) {
      warnings.push(
        warn(
          'jpc-parity-convention',
          `PDG gives ${proposal.name} J^P = ${jpLabel(pdg.jp)}, but the proposal targets ` +
            `${jpLabel(proposal.jpGroup)} (same J, opposite P). Allowed because the resonance ` +
            `writes no J/P and the [J,P] group governs: the parity sign flips for the ` +
            `charge-conjugate chain (antiparticle intrinsic-parity convention). ` +
            `Verify this is the intended CP-conjugate wave.`,
        ),
      )
    } else {
      errors.push(
        err(
          'jpc-mismatch',
          `PDG gives ${proposal.name} J^P = ${jpLabel(pdg.jp)}, but the proposal targets ${jpLabel(proposal.jpGroup)}`,
        ),
      )
    }
  }

  // --- 8. mass agreement with PDG ------------------------------------------
  if (isParticle && pdg && !hasReference) {
    // Tolerance from the official PDG uncertainty when available (3 sigma,
    // floored at 20 MeV); falls back to the width heuristic for seed entries.
    const tol =
      options.massAgreementTolerance ??
      Math.max(pdg.massError !== undefined ? 3 * pdg.massError : 0, 0.02, 0.5 * (pdg.width ?? 0.05))
    if (Math.abs(proposal.parameters[0] - pdg.mass) > tol) {
      errors.push(
        err(
          'mass-mismatch',
          `proposed mass ${proposal.parameters[0].toFixed(4)} GeV deviates from PDG ${pdg.mass.toFixed(4)} GeV ` +
            `by more than ${tol.toFixed(4)} GeV`,
        ),
      )
    }
  } else if (isParticle && pdg && hasReference) {
    // Provenance: parameters follow the cited experiment. Cross-check the
    // reference against the measurement history when a DOI matches.
    const refNorm = normalizeName(proposal.reference!)
    const hit = (pdg.measurements ?? []).find((m) =>
      m.doi !== undefined && (normalizeName(m.doi) === refNorm || normalizeName(m.doi).includes(refNorm) || refNorm.includes(normalizeName(m.doi))),
    )
    if (hit !== undefined && hit.value !== undefined) {
      const dev = proposal.parameters[0] - hit.value
      warnings.push(
        warn(
          'reference-measurement-check',
          `reference "${proposal.reference}" matches ${hit.publication ?? 'a measurement'} ` +
            `(${hit.year ?? '?'}): measured mass ${hit.value.toFixed(4)} GeV, proposal ` +
            `${proposal.parameters[0].toFixed(4)} GeV (${dev >= 0 ? '+' : ''}${dev.toFixed(4)} GeV deviation)`,
        ),
      )
    } else {
      warnings.push(
        warn(
          'reference-not-found',
          `reference "${proposal.reference}" does not match any measurement DOI in the PDG table — ` +
            `provenance recorded as-is (make sure the citation is accurate)`,
        ),
      )
    }
  }

  // --- 4. kinematic threshold ----------------------------------------------
  const kin = config.kinematics[proposal.chain]
  if (!kin) {
    errors.push(err('unknown-chain', `no production kinematics for intermediate "${proposal.chain}"`))
  } else if (isParticle) {
    const threshold = kin.threshold + massTolerance
    if (proposal.parameters[0] > threshold) {
      errors.push(
        err(
          'above-threshold',
          `${proposal.name}: m = ${proposal.parameters[0].toFixed(4)} GeV exceeds the kinematic threshold ` +
            `${kin.threshold.toFixed(4)} GeV (m_${proposal.chain} <= m_mother - m_daughter)`,
        ),
      )
    } else if (proposal.parameters[0] > threshold - nearThresholdMargin) {
      warnings.push(
        warn(
          'near-threshold',
          `${proposal.name} sits within ${nearThresholdMargin.toFixed(2)} GeV of the kinematic threshold ` +
            `(${kin.threshold.toFixed(4)} GeV): off-shell tails possible — consider floating its mass`,
        ),
      )
    }
  }

  // --- 5. duplicate / attach-already-defined ------------------------------
  // Re-proposing a state that is ALREADY in this group is a duplicate — unless
  // `update: true`, which is the documented way to change an existing
  // definition. "Float this state" / "widen its free_range" is the most common
  // iteration there is; without this exemption the gate rejected it outright and
  // callers had to bypass the tool by editing YAML.
  const chainGroup_ = findGroup(config, proposal.chain, proposal.jpGroup)
  if (chainGroup_ && chainGroup_.names.includes(proposal.name) && proposal.update !== true) {
    errors.push(err('duplicate', `"${proposal.name}" is already in ${proposal.chain} [${jpLabel(proposal.jpGroup)}]`))
  }
  const existing = config.resonances[proposal.name]
  if (existing !== undefined) {
    // Attaching a resonance that is already defined (e.g. a reserve wave or
    // the CP-conjugate partner group): legal when the J/P agrees and the
    // parameters match — the edit then only links the chain. A resonance with
    // NO explicit J/P (ctpwa's normal form) has no defined quantum number of
    // its own, so any group J/P is acceptable: the group governs.
    const exJp = explicitJp(existing)
    if (exJp !== undefined && (exJp.j !== proposal.jpGroup.j || exJp.p !== proposal.jpGroup.p)) {
      errors.push(
        err(
          'jpc-conflict',
          `"${proposal.name}" is already defined with J^P ${jpLabel(exJp)} but the ` +
            `proposal targets ${jpLabel(proposal.jpGroup)} — attach it under its defined J^P or rename`,
        ),
      )
    } else if (
      proposal.update !== true &&
      (existing.parameters.length !== proposal.parameters.length ||
        existing.parameters.some((v, i) => Math.abs(v - proposal.parameters[i]) > 1e-6))
    ) {
      errors.push(
        err(
          'param-conflict',
          `"${proposal.name}" is already defined with parameters ${JSON.stringify(existing.parameters)}. ` +
            `To attach it unchanged, pass exactly those parameters — proposal.parameters is REQUIRED, ` +
            `so "omit them" is not possible. To CHANGE the definition, pass update: true ` +
            `(the proposal then replaces parameters/free/free_range/tex/options/reference)`,
        ),
      )
    } else if (proposal.update === true) {
      warnings.push(
        warn(
          'already-defined',
          `"${proposal.name}" is already defined — update: true REDEFINES it as ` +
            `${proposal.model} ${JSON.stringify(proposal.parameters)} and attaches it to ` +
            `${proposal.chain} [${jpLabel(proposal.jpGroup)}]. Anything the proposal does not ` +
            `give is dropped (an explicit resonance-level J/P is kept)`,
        ),
      )
    } else {
      warnings.push(
        warn(
          'already-defined',
          `"${proposal.name}" is already defined in the config — this edit will ATTACH it to ` +
            `${proposal.chain} [${jpLabel(proposal.jpGroup)}] without redefining it. ` +
            `The proposal's parameters/tex/free/freeRange/options are IGNORED: the existing definition wins ` +
            `(pass update: true to redefine instead)`,
        ),
      )
    }
  } else {
    const dup = Object.keys(config.resonances).find((n) => resonanceConfigKey(n) === resonanceConfigKey(proposal.name))
    if (dup !== undefined) {
      errors.push(err('duplicate', `"${proposal.name}" duplicates existing resonance "${dup}"`))
    }
  }

  // --- 6. chain & J^P group membership -------------------------------------
  const chainGroup = findGroup(config, proposal.chain, proposal.jpGroup)
  // maxL resolution: explicit option > config Constraints.maxL > plugin default 4.
  const maxL = options.maxL ?? config.constraints?.maxL ?? 4
  if (kin) {
    // Physics gate: the J^P must be reachable from A -> R + B (angular
    // momentum + parity conservation, up to maxL). This embeds auto_pwa_decay_check
    // so an impossible wave can never be written into the config.
    const allowed = allowedIntermediateJP(kin.mother, kin.daughter, maxL)
    if (!allowed.some((a) => sameJp(a.jp, proposal.jpGroup))) {
      errors.push(
        err(
          'jp-not-allowed',
          `[${jpLabel(proposal.jpGroup)}] is not reachable for ${proposal.chain} ` +
            `(A=${kin.mother.j}${kin.mother.p > 0 ? '+' : '-'} -> R + B=${kin.daughter.j}${kin.daughter.p > 0 ? '+' : '-'}, ` +
            `maxL=${maxL}); allowed: ${allowed.map((a) => jpLabel(a.jp)).join(', ')}`,
        ),
      )
    } else if (!chainGroup) {
      warnings.push(
        warn(
          'new-jp-group',
          `[${jpLabel(proposal.jpGroup)}] is a new group for ${proposal.chain} — it will be appended ` +
            `(existing groups: ${groupLabels(config, proposal.chain)})`,
        ),
      )
    }
  }

  // --- 10/11/12. decay-vertex J^PC + C conservation + identical selection --
  // The intermediate's decay steps tell us R -> d1 + d2 (from the config).
  // analyzeIntermediateJPC reproduces the engine's (S, L) enumeration
  // (Amp2BD::ComSL + identical detection) — the SAME shared analysis the
  // auto_pwa_jpc_check view tool exposes, so view and gate cannot drift.
  const steps = decayStepsOf(config, proposal.chain)
  if (kin && steps.length === 0) {
    warnings.push(
      warn(
        'no-decay-step',
        `no decay step found for ${proposal.chain} in the config — decay-vertex J^PC and C checks skipped`,
      ),
    )
  } else if (kin) {
    const identicalGroups = config.constraints?.identical
    // Missing-daughter warnings (the shared analysis skips such steps).
    for (const step of steps) {
      if (config.particles[step.daughters[0]] === undefined || config.particles[step.daughters[1]] === undefined) {
        warnings.push(
          warn(
            'decay-daughter-unknown',
            `step ${step.mother} -> ${step.daughters.join(' + ')} references particles missing from the Particles section`,
          ),
        )
      }
    }
    const ana = analyzeIntermediateJPC(config, db, proposal.chain, { maxL })
    if (ana !== undefined) {
      const pairSummaries = ana.decaySteps
        .filter((s) => s.jpc.length > 0)
        .map((s) => `${s.daughters.join('+')}${s.cDefined ? ` (${s.kind})` : ''}${s.ls ? ` ls=${JSON.stringify(s.ls)}` : ''}`)
      // Rule 10: the J^P must be realizable by some wave at the decay vertex
      // (any C; C is enforced separately by rule 11).
      if (ana.jpUnion.length > 0 && !ana.jpUnion.includes(jpLabel(proposal.jpGroup))) {
        errors.push(
          err(
            'decay-vertex-forbidden',
            `[${jpLabel(proposal.jpGroup)}] is forbidden at the ${proposal.chain} decay vertex ` +
              `(R -> ${pairSummaries.join(' | ')}): allowed J^PC = ${ana.jpUnion.join(', ')} ` +
              `— the amplitude would be identically zero (ctpwa zero-SL warning)`,
          ),
        )
      }
      // Rule 11: C(A) = C(R)*C(B) at the production vertex, with C(R) from the pair.
      const required = ana.production?.cRequired ?? null
      // A CHARGED intermediate is not a C eigenstate, so C conservation does not
      // apply to it at all: no c-violation and — crucially — no c-unverified.
      // (A charged a0(1450) in eta' pi- used to be rejected only because the
      // neutral rho(770)0 spelling had donated a C to pi+ pi0.)
      const chainCharge = deriveIntermediateCharge(config, db).get(proposal.chain)
      const cNotApplicable = chainCharge !== undefined && chainCharge !== 0
      if (required !== null && !cNotApplicable) {
        const jpKey = jpLabel(proposal.jpGroup)
        const conflicts: { label: string; pair: string[]; c: 1 | -1 }[] = []
        for (const step of ana.decaySteps) {
          const c = step.cOf[jpKey]
          if (c !== undefined && c !== 'x' && c !== required) {
            conflicts.push({ label: `${jpKey}${c > 0 ? '+' : '-'}`, pair: step.daughters, c })
          }
        }
        if (conflicts.length > 0) {
          const [c] = conflicts
          const cM = ana.production?.cMother
          const cD = ana.production?.cDaughter
          errors.push(
            err(
              'c-violation',
              `C conservation violated for ${proposal.chain}: C(${ana.production?.mother})=${cM !== undefined ? (cM > 0 ? '+' : '-') : '?'}, ` +
                `C(${ana.production?.daughter})=${cD !== undefined ? (cD > 0 ? '+' : '-') : '?'} require C(R)=${required > 0 ? '+' : '-'}, ` +
                `but the ${c.label} wave of ${c.pair.join('+')} has C=${c.c > 0 ? '+' : '-'}`,
            ),
          )
        } else {
          // The decay vertex can be UNRESOLVED (a cascade step such as
          // R_3pi -> pi0 + R_pipi has an intermediate daughter, so there is no
          // pair C to inspect). Previously this silently skipped the C check:
          // a(1)(1260) [1+] passed under J/psi -> eta' + R even though the
          // production vertex fixes C(R) = -. Fall back to the proposed
          // resonance's own PDG C when the decay vertex has no C information.
          const stepC = ana.decaySteps
            .map((s) => s.cOf[jpKey])
            .filter((c): c is 1 | -1 => c === 1 || c === -1)
          if (stepC.length === 0) {
            if (pdg?.c !== undefined) {
              if (pdg.c !== required) {
                errors.push(
                  err(
                    'c-violation',
                    `C conservation violated for ${proposal.chain}: the production vertex ` +
                      `${ana.production?.mother} -> R + ${ana.production?.daughter} fixes C(R)=${required > 0 ? '+' : '-'} ` +
                      `(C(${ana.production?.mother})=${ana.production?.cMother !== undefined ? (ana.production.cMother > 0 ? '+' : '-') : '?'}, ` +
                      `C(${ana.production?.daughter})=${ana.production?.cDaughter !== undefined ? (ana.production.cDaughter > 0 ? '+' : '-') : '?'}), ` +
                      `but PDG gives C(${proposal.name}) = ${pdg.c > 0 ? '+' : '-'} (${pdg.id}). ` +
                      `The decay vertex is unresolved (cascade intermediate daughter), so this check uses the resonance's PDG C.`,
                  ),
                )
              }
            } else if (isParticle) {
              // No pair C and no PDG C: be explicit instead of looking clean.
              // If the name DID match a PDG entry whose C is undefined, the
              // entry is charged (or C is a data gap): a charged state cannot
              // sit in a neutral intermediate at all, and treating it as
              // "unverified" would let a C-violating wave through. Reject;
              // only a genuinely local state (no PDG match) stays a warning.
              if (pdg !== undefined) {
                errors.push(
                  err(
                    'c-unverified',
                    `C conservation for ${proposal.chain} [${jpKey}] cannot be verified: the production vertex ` +
                      `fixes C(R)=${required > 0 ? '+' : '-'}, but ${proposal.name} matched PDG entry ` +
                      `${pdg.id} whose C is undefined (charged state or missing PDG data) and the decay vertex ` +
                      `is unresolved. Use the neutral spelling (e.g. a(1)(1260)0); a reference records provenance ` +
                      `but does not define C.`,
                  ),
                )
              } else {
                warnings.push(
                  warn(
                    'c-unverified',
                    `C conservation for ${proposal.chain} [${jpKey}] could not be verified: the production vertex ` +
                      `fixes C(R)=${required > 0 ? '+' : '-'}, but the decay vertex is unresolved and ` +
                      `${proposal.name} has no PDG C value (local/unknown state). Verify the C assignment by hand.`,
                  ),
                )
              }
            }
          }
        }
      }
      // Rule 12: daughters that are the SAME SPECIES must be declared in one
      // Constraints.identical group, or ctpwa silently skips the Bose/Fermi
      // symmetrisation. Name equality alone missed the pi01/pi02 case —
      // distinct analysis names, same PDGID, no warning, no symmetrisation.
      for (const step of ana.decaySteps) {
        const sameName = step.daughters[0] === step.daughters[1]
        if (!sameName && !step.identicalDerived) continue
        if (step.identical) continue // declared: the engine will symmetrise
        const why = sameName
          ? `decays to the same particle twice`
          : `decays to two particles with the same PDGID (identical species)`
        const extra = sameName
          ? `"${step.daughters[0]}" is not in any Constraints.identical group`
          : `"${step.daughters[0]}" and "${step.daughters[1]}" are not in one Constraints.identical group`
        warnings.push(
          warn(
            'identical-not-declared',
            `step ${proposal.chain} -> ${step.daughters.join(' + ')} ${why} but ${extra} — ` +
              `ctpwa will NOT symmetrize; declare Constraints.identical: [${JSON.stringify(step.daughters)}] ` +
              `to apply the Bose/Fermi selection rule`,
          ),
        )
      }
    }
  }

  // ---- soft rules ---------------------------------------------------------
  if (isParticle && pdg && decayTo !== undefined && !hasDecayTo(pdg, decayTo)) {
    warnings.push(
      warn(
        'no-listed-mode',
        `PDG lists no ${decayTo.join(' ')} decay mode for ${proposal.name}. ` +
          `分两种情况，别一律当"数据缺口"：` +
          `(a) 该态在 PDG 里列了别的道、只是通用写法对不上（N Kbar vs p K-）→ 可以继续，但要给 reference；` +
          `(b) **物理上不允许** → 先做守恒检查：B（重子数）、S（奇异数）、Q（电荷）在这个顶点上必须守恒。` +
          `例：pΛ̄ 是 B=0,S=+1（Λ̄ 带 s̄），介子 ω(2220)/φ(2170) 是 S=0、重子 Ω 是 B=1——都不许进来；` +
          `K_2(2250)⁺ 是 S=+1 才对得上。`,
      ),
    )
  }
  if (isParticle && pdg && !hasReference && pdg.width !== undefined && proposal.parameters[1] !== undefined) {
    const ref = Math.max(pdg.width, 0.05)
    if (Math.abs(proposal.parameters[1] - pdg.width) > widthDeviationFraction * ref) {
      warnings.push(
        warn(
          'width-deviation',
          `proposed width ${proposal.parameters[1].toFixed(3)} GeV deviates >${widthDeviationFraction * 100}% ` +
            `from PDG ${pdg.width.toFixed(3)} GeV (acceptable when the analysis tunes it)`,
        ),
      )
    }
  }
  if (proposal.model === 'ONE' && !/^NR/i.test(proposal.name)) {
    warnings.push(
      warn('nr-naming', `ONE (phase-space) terms are conventionally named NR* — "${proposal.name}" is not`),
    )
  }
  if (chainGroup && chainGroup.names.length >= crowdedGroupSize) {
    warnings.push(
      warn(
        'crowded-group',
        `[${jpLabel(proposal.jpGroup)}] of ${proposal.chain} already has ${chainGroup.names.length} members — ` +
          `more waves may overfit; consider replacing rather than adding`,
      ),
    )
  }
  if (chainGroup && isParticle) {
    const near = chainGroup.names.filter((n) => {
      const spec = findResonance(config, n)
      return spec !== undefined && Math.abs(spec.mass - proposal.parameters[0]) <= overlapWindow
    })
    if (near.length > 0) {
      warnings.push(
        warn(
          'overlapping-mass',
          `${proposal.name} (${proposal.parameters[0].toFixed(3)} GeV) overlaps within ${overlapWindow.toFixed(3)} GeV ` +
            `of existing ${near.join(', ')} — ambiguous separation likely`,
        ),
      )
    }
  }

  // --- 线形惯例（**只提醒、不强制**）-----------------------------------------
  // 用户明确要求：同一个态在不同过程形状里可以有不同线形选择，所以这里只给
  // "常见做法 + 理由"，永远不报错、不阻断。证据见 data/lineshape-usage-stats.json。
  const conventionEntry = pdg ?? local
  if (isParticle && conventionEntry !== undefined) {
    const conv = conventionFor(conventionEntry.id, conventionEntry.aliases)
    if (conv !== undefined && conv.model !== proposal.model) {
      warnings.push(
        warn(
          'model-deviates-from-convention',
          `"${proposal.name}" 的惯例线形是 ${conv.model}，当前选择 ${proposal.model}。${conventionHint(conv)}`,
        ),
      )
    }
  }

  return { ok: errors.length === 0, errors, warnings }
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function sameJp(a: { j: number; p: 1 | -1 }, b: { j: number; p: 1 | -1 }): boolean {
  return a.j === b.j && a.p === b.p
}

function jpLabel(jp: { j: number; p: 1 | -1 }): string {
  return `${jp.j}${jp.p > 0 ? '+' : '-'}`
}

/** Find the [J,P] group of an intermediate across all decay chains. */
function findGroup(
  config: { decayChains?: PwaConfig['decayChains'] },
  chain: string,
  jp: JP,
): { jp: JP; names: string[] } | undefined {
  for (const c of Object.values(config.decayChains ?? {})) {
    const found = c.intermediates[chain]?.groups.find((g) => sameJp(g.jp, jp))
    if (found) return found
  }
  return undefined
}

function groupLabels(
  config: { decayChains?: PwaConfig['decayChains'] },
  chain: string,
): string {
  for (const c of Object.values(config.decayChains ?? {})) {
    const groups = c.intermediates[chain]?.groups
    if (groups) return groups.map((g) => jpLabel(g.jp)).join(', ')
  }
  return '(none)'
}

/** Look up a resonance spec in the config by name. */
function findResonance(
  config: { resonances: Record<string, { parameters: number[] }> },
  name: string,
): { mass: number } | undefined {
  const spec = config.resonances[name]
  return spec === undefined ? undefined : { mass: spec.parameters[0] }
}

/** All decay steps whose mother is the intermediate `chain`, across chains. */
function decayStepsOf(config: { decayChains?: PwaConfig['decayChains'] }, chain: string): DecayStep[] {
  const out: DecayStep[] = []
  for (const c of Object.values(config.decayChains ?? {})) {
    for (const step of c.steps) {
      if (step.mother === chain) out.push(step)
    }
  }
  return out
}
