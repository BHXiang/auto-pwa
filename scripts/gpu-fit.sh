#!/bin/bash
# gpu-fit.sh — 给 auto_pwa_run_fit 的 `runScript` 用：在**有 GPU 的环境**里跑 fit.py。
#
# 为什么需要它：插件在 `iterDir` 里 `bash <runScript> "$@"`，并把它当后台作业等完成。
# 宿主若看不到 CUDA（WSL 的 /dev/dxg 未透传、或运行在无 GPU 沙箱里），`target:"gpu"`
# 会被 fit-target.ts 直接拒；而 `runScript` 优先级最高，命令由这里完全决定：
# 先按 scripts/gpu-verify.sh 的配方载入 conda 环境（含 CUDA_HOME / LD_LIBRARY_PATH），
# 再 exec fit.py —— 门禁与 provenance 仍由插件负责，只有"在哪跑"换了。
#
# 用法（工具参数）：runScript: "scripts/gpu-fit.sh"
# 需要传参时插件会把参数作为 "$@" 追加，这里原样透传给 fit.py。
set -euo pipefail

# conda 配方（与 scripts/gpu-verify.sh 同一份）
if [ -f /home/whitewash/Script/conda.sh ]; then
  # shellcheck disable=SC1091
  source /home/whitewash/Script/conda.sh ctpwa
fi
export PWA_FIT_GPU=1

# 快速自检：GPU 不可用就明确失败，不要悄悄退回 CPU（否则实验分组不可信）
python - <<'PY' || { echo "[gpu-fit] CUDA 不可用：请先在宿主执行 wsl --shutdown 后重试" >&2; exit 3; }
import sys, torch
sys.exit(0 if torch.cuda.is_available() else 1)
PY

echo "[gpu-fit] $(python -c 'import torch;print(torch.cuda.get_device_name(0))')"
exec python fit.py "$@"
