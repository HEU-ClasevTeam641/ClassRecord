# 开发与发布流程

## 工作副本

GitHub 的 `C0nstFoL/ClassRecord` 是日常开发仓库，远程名为 `origin`。认证使用本机凭据管理器或 SSH 密钥，密码和令牌保存在工作副本之外。

新工作副本执行：

```bash
git config core.hooksPath .githooks
git config remote.pushDefault origin
git config push.default simple
git config push.followTags false
```

已有工作副本先执行 `git remote -v`。如果 `origin` 仍指向禅道且 `github` 确认指向 GitHub 项目，可用以下命令切换：

```bash
git remote remove origin
git remote rename github origin
git fetch --no-tags origin
git branch --set-upstream-to=origin/main main
git config branch.main.pushRemote origin
```

其他本地分支如需同步，首次执行 `git push -u origin <分支名>`。

## 日常开发

```bash
git pull --ff-only
# 完成当前阶段，按需运行验证和 Docker 部署
git add <本阶段修改的文件>
git commit -m "描述本阶段修改"
git push
```

在仓库内维护 [需求清单](requirements.md) 和 [Bug 清单](bugs.md)。实现后的需求保持“开发中”，人工验收后标记“已完成”并附提交编号。

## 发布新版本

明确发布版本且人工验收通过后，准备并提交版本号、发布说明和验收记录。完成验证及所需的 Docker 部署后，通过原子推送同时更新分支和标签。以下以 `vX.Y.Z` 代指实际版本号：

```bash
git switch main
git pull --ff-only origin main
git tag -a vX.Y.Z -m "Release vX.Y.Z"
git push --atomic origin refs/heads/main:refs/heads/main refs/tags/vX.Y.Z:refs/tags/vX.Y.Z
```

本地 [pre-push 检查](../.githooks/pre-push) 允许普通分支快进，拦截删除、非快进更新，以及未随 `main` 同步或指向不同提交的新版本标签。GitHub Release 页面和附件需单独上传并核对。
