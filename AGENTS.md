# AGENTS.md

## 执行规范
- 将修改的bugs写入docs/bugs.md
- 需求为docs/requirements.md，完成其中对应内容，由待审查状态转为开发中状态，经由人工审核后改为已完成，并且提交修改代码，在requirements.md中附上提交编号
- 默认重新部署到docker
- 完成一个阶段的目标后提交到 Git，并同步到 GitHub 仓库 `origin`。
- 日常同步使用普通推送。明确发布新版本时使用原子推送，同时更新 `main` 和指向同一提交的新版本标签。禁止镜像推送或强制覆盖。
- 在仓库内维护需求和 Bug 清单。人工验收前需求保持“开发中”。
- 克隆或切换工作环境后配置 `git config core.hooksPath .githooks`，具体流程见 `docs/development-workflow.md`。
