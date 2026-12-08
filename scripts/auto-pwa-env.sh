# auto-pwa-env.sh — workspace-local ctpwa environment for dsh-pwa tooling.
#
# Equivalent of `source /home/whitewash/Script/conda.sh ctpwa` WITHOUT the
# conda activate machinery (which writes outside the workspace and forces
# sandbox escalations). Sets only environment variables; safe under
# workspace-write sandbox. Usage in every command:
#
#     source /home/whitewash/dsh-pwa/scripts/auto-pwa-env.sh && python ...
#
# Note: python resolves to the ctpwa env interpreter via PATH. GPU access
# (/dev/dxg) is still unavailable inside the bwrap sandbox — fits must run
# from a native (non-sandboxed) process such as the DSH host spawned by a
# terminal started with `source /home/whitewash/Script/conda.sh ctpwa`.

export CUDA_HOME=/usr/local/cuda-13.2
export PATH=/usr/local/cuda-13.2/bin:/home/whitewash/miniconda3/envs/ctpwa/bin:${PATH}
export LD_LIBRARY_PATH=/usr/local/cuda-13.2/lib64:/home/whitewash/miniconda3/envs/ctpwa/lib/python3.12/site-packages/torch/lib:/home/whitewash/pkgs/root/lib:${LD_LIBRARY_PATH}

# ROOT 的 libCore 必须用**真实文件名**（libCore.so，不是 libCore.so.6.40 符号链接）
# 先进入进程，否则 ROOT 会把安装前缀算成 gnuinstall 布局，include 退化成相对
# ../include，写 weight_best.root 时 Cling 初始化就 SIGSEGV。aifit.py 自己会做
# 这件事（preload_root_core），所以这里**不**默认设置 LD_PRELOAD（避免污染所有子
# 进程）；跑非 aifit 的入口（自己 import ctpwa 写 ROOT 的脚本）时手工加：
#   export LD_PRELOAD=/home/whitewash/pkgs/root/lib/libCore.so
# 详见 docs/root-write-result-sigsegv.md

