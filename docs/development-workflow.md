# 开发与发布流程

## 远程仓库

- `origin`：禅道 Git 仓库，日常拉取、分支开发、提交与同步的唯一默认目标。
- `github`：原 GitHub 仓库，仅在明确发布新版本时接收 `main` 和该版本标签。
- 私有仓库地址保存在各工作副本的 Git 配置中，不在公共模板中预置；认证使用本机凭据管理器或 SSH 密钥，禁止把密码或令牌写入仓库。

已有工作副本先确认 `git remote -v`。若 `origin` 仍指向 GitHub，且不存在 `github`，执行：

```bash
git remote rename origin github
git remote add origin <禅道Git仓库地址>
git config remote.pushDefault origin
git config push.default simple
git config push.followTags false
git config core.hooksPath .githooks
git fetch origin
git branch --set-upstream-to=origin/main main
git config branch.main.pushRemote origin
```

其他日常分支也应跟踪 `origin` 上的对应分支；不存在的分支首次使用 `git push -u origin <分支名>`。新工作副本直接从禅道克隆，再配置 `github` 远程和上述本地 Git 选项。Git 本地配置与 hook 启用状态不会随克隆自动继承，每个工作副本都需要设置。

## 日常开发

```bash
git pull --ff-only
# 完成当前阶段，按需运行验证和 Docker 部署
git add <本阶段修改的文件>
git commit -m "描述本阶段修改"
git push
```

需求、任务、Bug、评审与测试在禅道对应产品/项目中流转，提交信息引用实际禅道条目 ID。现有 [需求清单](requirements.md) 和 [Bug 清单](bugs.md) 在导入完成前继续保留；导入后记录对应关系。开发实现后保持“开发中”，经人工验收后再标记“已完成”并附提交编号。Git 仓库上传不会自动创建禅道产品、需求或 Bug。

## 初次迁移

认证完成后先执行 `git fetch origin` 并检查双方历史。仅使用普通、非强制推送迁移所需本地分支及已有标签：

```bash
git push origin --all
git push origin --tags
git push -u origin main
```

迁移前检查保留在旧远程的分支，确保需要迁移的分支都有对应本地分支。若目标已有不同历史，先人工确认合并方案，禁止使用 `--mirror` 或强制覆盖。迁移结果需逐一核对远程分支和标签的对象 ID；认证失败或只有本地提交均不代表迁移完成。

若远程只有初始化说明文件，可保留双方历史进行合并，并逐项处理冲突。首次迁移遇到 HTTP 413 时，检查公网入口请求体大小限制；若 GitFox 与工作副本同机，可核对本机服务的仓库和认证后，通过本机入口上传，再从原 HTTPS 远程核验对象 ID。不要修改默认远程地址，不要把凭据写入命令参数或项目文件。详见 [BUG-021](bugs.md)。

## 发布新版本

仅在用户明确要求发布版本、人工验收通过后执行。先准备并提交版本号、发布说明和需求验收记录，完成验证及需要的 Docker 部署，再将发布提交同步至禅道。以下以 `vX.Y.Z` 表示本次实际版本号：

```bash
git switch main
git pull --ff-only origin main
git tag -a vX.Y.Z -m "Release vX.Y.Z"
git push origin main refs/tags/vX.Y.Z
git push --atomic github refs/heads/main:refs/heads/main refs/tags/vX.Y.Z:refs/tags/vX.Y.Z
```

GitHub 推送必须同时包含 `main` 与指向同一提交的版本标签；本地 [pre-push 检查](../.githooks/pre-push) 拦截普通分支推送、单独推送主分支、删除分支和不同提交的标签。检查也支持现有四段版本号。不要使用 `--no-verify` 绕过检查；本地 hook 不能代替其他工作副本的配置或服务器权限控制。

这一步只同步 Git 提交和标签。若需要 GitHub Release 页面或附件，需另行创建并核对结果。上传失败时保留本地和禅道上的标签，解决认证或连接问题后重试，不要声称 GitHub 已发布。
