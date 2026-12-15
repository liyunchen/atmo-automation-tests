# 自动化测试工程协作规则

## 2026-12-15 同步约定（恢复 GitHub）

- 【脚本】是独立的 Navos 自动化测试仓库。唯一远端 `origin` 为 `https://github.com/liyunchen/atmo-automation-tests.git`。克隆、拉取、分支和标签推送、交付核验都使用此地址。本条替代同日切换到公司 Git 的约定。用户明确恢复前，暂停访问和同步公司 Git，不做双推或故障回退。
- 每轮脚本改动完成相关验证并合入 `main` 后，默认推送到 GitHub，无需重复确认。核对远端 `main` 提交号后告知用户可拉取的版本；涉及 L5 包时同时提供 SHA-256 和实测边界。本机是已配置发布环境的 Mac 时，脚本验证通过并同步 GitHub 后可直接按 Atmo 内网流程部署；Windows 开发机只做开发、验证和 GitHub 同步，交由 Mac 发布。此限制只针对发布机，不影响 Windows、macOS 和 Web 执行端。
- 操作前在脚本仓库核对 `git rev-parse --show-toplevel` 和 `git remote -v`。其他机器的旧克隆按 [README](README.md#脚本仓库与同步) 切换。同步后用 `git ls-remote origin` 核对目标提交，不能只看本地跟踪分支。
- 【ATMO】主工程与本仓库分开管理。不要改动主工程远端，也不要将脚本、凭据、本地配置或运行结果提交到主工程。脚本仓库同样不提交凭据、本地配置和运行结果。
