/**
 * pwa-guard：init_config.yml 与**信任锚**的兜底写门禁（config.yml 不拦）。
 *
 * 2026-11 设计调整后，物理门禁在 **提交拟合时**（auto_pwa_run_fit 的 config
 * gate + auto_pwa_validate_config + provenance md5）。写时不再拦 config.yml /
 * variant yml —— 那是盖错关卡（盖不住变体 yml / 外部 Resonances include，还会
 * 把系统检验堵死）。但有两类写仍然必须拦：
 *
 *   1. `init_config.yml`：它是"从零建 config"的一次性产物，必须走
 *      auto_pwa_init_config（物理校验 → 渲染 → 原子写），手写会绕过物理门禁；
 *   2. 信任锚 `data/pdg.json`、`data/pdg.manifest.json`、
 *      `data/lineshape-conventions.json`：门禁的"PDG 依据/线形"判定靠它们，
 *      模型不能改写（否则等于用自己造的数据通过检查）。PDG 表用
 *      `npm run check:pdg -- --write` 重新生成并提交评审。
 *
 * guard 是单调 deny（不能 force-allow），模型无法绕过；auto_pwa_init_config
 * 内部用 node fs 原子写，不受影响。
 */
import { Context } from '@deepseek-ai/cordis'
import { configWriteGuard } from './pwa-utils.js'

export const name = 'pwa-guard'
export const inject = ['tools']

export function apply(ctx: Context): void {
  ctx.tools.guard?.(configWriteGuard)
}
