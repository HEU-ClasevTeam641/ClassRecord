# AGENTS.md

## 执行规范
- 将修改的bugs写入docs/bugs.md
- 需求为docs/requirements.md，完成其中对应内容，由待审查状态转为开发中状态，经由人工审核后改为已完成，并且提交修改代码，在requirements.md中附上提交编号
- 默认重新部署到docker
- 完成一个阶段的目标后提交到 Git，并仅同步到禅道仓库 `origin`。
- 禅道作为日常开发的主仓库；GitHub 远程命名为 `github`，仅在用户明确发布新版本时推送。
- GitHub 发布时使用原子推送，同时更新 `main` 和指向同一提交的新版本标签，禁止日常分支同步、镜像推送或强制覆盖。
- 需求和 Bug 在禅道中管理时记录对应条目 ID；未实际导入前保留仓库内清单，不得声称已经迁移。人工验收前需求保持“开发中”。
- 克隆或切换工作环境后配置 `git config core.hooksPath .githooks`，具体流程见 `docs/development-workflow.md`。
