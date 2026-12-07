# 漏洞与缺陷清单

> 状态说明：未修复 / 已修复
> 后续修复按编号引用，修复后更新状态并注明提交

## BUG-025 已修复（ce6bb36，待人工验收）
- 位置：backend/app/routers/recordings.py、frontend/src/api.ts
- 描述：前端已实现待办作业记录的待办列表展示与勾选（REQ-003），api.ts 调用 `GET/PATCH /api/recordings/{id}/homework-tasks`，schemas.py 也已定义 HomeworkTaskOut，但后端从未实现这两个路由，请求被 `/{recording_id}` 动态路由接管返回 405/422，待办列表无法加载和勾选。随 REQ-014 一并补齐。

## BUG-026 已修复（随 REQ-016 提交）
- 描述：跨课程作业提取完成后，结果记录只在服务重启的启动回填中生成；运行中完成的任务 `result_recording_id` 为空，前端轮询到 completed 后误报「整理待办与作业失败」。
- 修复：任务完成时即时把结果固化为待办作业记录（幂等，按课程提取时继承课程标签）。

## BUG-024 已修复（ddf7e01，待华为云验收）
- 描述：Docker Compose 强制申请 NVIDIA 设备，普通 CPU 服务器无法启动容器。
- 修复：对应 REQ-012。移除 GPU 设备预留和 CUDA 运行库，上传及实时录制共用 CPU 转写服务。

## BUG-023 已修复（5b9749f，待人工验收）
- 描述：手机连接蓝牙耳机后，实时录制可能使用耳机麦克风，教室声音过弱，页面没有切换输入的入口。
- 修复：对应 REQ-011。允许选择录音输入，原生采集检查实际路由，切换时通过暂停和恢复控制帧生成独立音频分片。输入不可用时提示，避免静默回退。
- 禅道条目：尚未导入，暂以仓库 BUG-023 跟踪。

## BUG-022 已修复（8481b9c，待人工验收）
- 位置：backend/app/live_state.py、backend/app/main.py、backend/app/routers/recordings.py、frontend/src/pages/LiveRecorder.tsx、frontend/src/pages/RecordingDetail.tsx、frontend/src/App.tsx
- 描述：暂停期间网络中断后，记录仍为 `RECORDING/is_paused=1`，旧清理逻辑永久跳过；服务端接收超时后也无限等待。前端仅凭本机 sessionStorage 显示恢复入口与暂停文案，缓存丢失或换设备时误显示“其他设备录制中”，无法继续或结束。
- 修复：区分服务端暂停状态与活跃连接，空心跳返回 pong，连续 120 秒无任何入站消息后收尾并释放连接；暂停断线保留音频、转写及可恢复状态。实时录制页定期从轻量列表发现全部可恢复会话，仅在继续时获取正文，详情页提供结束断线录制入口；列表暂停/连接状态变化会同步刷新详情。重启将遗留无连接的录制恢复为暂停，周期恢复不误伤活跃静音或暂停连接。REST 结束与 WS 重连互斥，结束/初始化异常均释放占用，已结束记录拒绝重新连接。
- 验证：11 项隔离回归及最终镜像内的相同回归均通过，覆盖暂停断线、无断线通知的心跳超时、无本机缓存的服务端状态发现、保留音频与转写的续录、重复连接/重复结束互斥、跨用户权限、初始化失败释放、重启恢复幂等及活跃静音保护；前端类型检查、构建与 lint 通过（现有 React 警告保留）。基于原运行镜像保留已验证依赖，更新应用层后以 Compose `--no-build` 重建容器；线上代码/静态资源哈希与本地一致，本机与公网首页均为 HTTP 200，未登录接口保持 401。集成浏览器未能打开测试页面，真实浏览器与设备断网恢复仍待人工验收。
- 数据修复：2026-10-22 停止容器写入后，将生产库完整备份至 `backend/data/backups/20261022T021806Z-before-bug022.db`（忽略提交、仅本机可读）。核对唯一异常记录 ID 52 的状态、最后更新时间及原自动总结关闭设置后，恢复为 `TRANSCRIBED/is_paused=0`。2418 字转写、全部音频及其他字段保留，逐行核对其他记录未改变；记录总数仍为 46，遗留录制中记录为 0，修复前后 SQLite 完整性检查均为 `ok`。实际容器的详情和轻量列表均已确认返回已转写且无连接占用。
- 禅道条目：尚未导入，暂以仓库 BUG-022 跟踪。

## BUG-021 未修复
- 位置：禅道 Git 仓库的公网 HTTPS 上传链路
- 描述：2026-10-20 首次迁移时，认证和读取成功，但包含离线语音模型的完整历史上传返回 HTTP 413；历史中最大单个模型约 43 MB。尚未确定请求大小限制的具体来源。可在已核对仓库身份的前提下，通过本机 GitFox 服务使用相同认证上传，再通过原 HTTPS 地址核验结果。该方式仅绕过首次上传限制，不代表公网大文件推送问题已修复；后续新增大文件仍需检查入口请求体限制。

## BUG-020 已修复（9069704）
- 位置：Git 远程配置、`.githooks/pre-push`
- 描述：默认远程为 GitHub，日常同步会直接更新 GitHub，无法满足迁移后的发布策略。将日常推送目标设为禅道 `origin`，GitHub 改为 `github`，并配置本地发布检查，只允许同时推送 `main` 与指向同一提交的版本标签。其他工作副本需单独启用 hook；仓库上传仍依赖有效认证。

## BUG-001 已修复（6a1873d）
- 位置：backend/app/main.py:141
- 描述：SPA fallback 路径穿越漏洞，`frontend_dist / full_path` 未校验，可通过 `//etc/passwd` 或编码穿越读取服务器任意文件

## BUG-002 已修复（6a1873d）
- 位置：backend/app/routers/recordings.py:439-447
- 描述：WS 收尾时 `transcribe_task.cancel()` 无法终止已进入 to_thread 的解码线程，与收尾转写并发写同一 raw 文件，PCM 数据损坏

## BUG-003 已修复（6a1873d）
- 位置：backend/app/main.py:57-75
- 描述：僵死录制清理误杀安静课堂，转写文本仅在新增时落库，静音超 10 分钟时录制中的记录被误标 FAILED

## BUG-004 已修复（25c9178）
- 位置：frontend/src/pages/LiveRecorder.tsx:292
- 描述：ws.onclose 捕获的 paused 为创建时的陈旧快照（恒 false），暂停状态下 WS 断开时误清 sessionStorage 暂停标记，刷新恢复横幅失效

## BUG-005 已修复（25c9178）
- 位置：frontend/src/pages/RecordingDetail.tsx:63
- 描述：生成分享链接后列表刷新触发 share_expires_at 变化，effect 误重置面板状态，刚生成的链接立即被清空无法复制

## BUG-006 已修复（25c9178）
- 位置：frontend/src/pages/LiveRecorder.tsx:330-355
- 描述：暂停/恢复未停启计时器，录制时长与持久化的 elapsed 包含暂停时间

## BUG-007 已修复（25c9178）
- 位置：backend/app/routers/recordings.py:129-147
- 描述：REST finish 不感知活跃 WS 会话且 finalize 不检查当前状态，可能双重总结并互相覆盖状态

## BUG-008 已修复（25c9178）
- 位置：backend/app/routers/recordings.py:512
- 描述：删除记录不清理音频文件；合并仅清理主文件与 .raw，暂停/重连产生的分片文件与 tagged raw 残留磁盘泄漏

## BUG-009 已修复（25c9178）
- 位置：frontend/src/App.tsx:44-52
- 描述：列表轮询一次失败后 setTimeout 链永久断裂，处理中状态卡死

## BUG-010 已修复（25c9178）
- 位置：backend/app/routers/recordings.py:326
- 描述：同一记录无并发 WS 互斥，第二个连接在转写为空时以 "wb" 截断同一音频文件

## BUG-011 已修复（25c9178）
- 位置：backend/app/routers/recordings.py:349
- 描述：首段音频尚无转写文本时刷新重连，resumed 判断为 False，原音频文件被新会话截断

## BUG-012 已修复（25c9178）
- 位置：frontend/src/pages/RecordingDetail.tsx:230
- 描述：手动总结失败错误写入 shareError，分享面板未打开时错误不可见

## BUG-013 已修复（25c9178）
- 位置：backend/app/routers/recordings.py:375
- 描述：转写循环中 send_json 异常未捕获，循环静默死亡，录制继续但不再更新转写

## BUG-014 已修复（25c9178）
- 位置：frontend/src/pages/LiveRecorder.tsx:89
- 描述：记录已删除（getRecording 404）时 sessionStorage 键未清理，残留至标签页关闭

## BUG-015 已修复（25c9178）
- 位置：backend/app/pipeline.py:134
- 描述：每次重连恢复产生一个新 .raw 文件且永不清理，磁盘缓慢增长

## BUG-016 已修复
- 位置：backend/app/routers/recordings.py、frontend/src/App.tsx
- 描述：存在处理中记录时，前端每 3 秒轮询记录列表，而旧列表接口返回所有历史记录的完整转写与总结；实时 WebSocket 还周期性重发不断增长的完整转写。当前数据量下单次列表文本净荷约 944 KiB，产生远高于音频上传的重复下行流量。修复后新增 `/api/recordings/compact`，仅返回轻量元数据和 `has_summary` 标记，完整正文仅在打开详情或处理状态变化时按需加载；新版前端通过协商使用“公共前缀位置 + 修订尾部”的转写补丁消息。原完整列表与全量转写协议继续保留，兼容尚未刷新的旧客户端。

## BUG-017 已修复（a617876）
- 位置：frontend/src/pages/RecordingDetail.tsx
- 描述：移动端转写原文没有独立滚动容器，“跳转到底部”仍调用元素内部滚动，点击后页面不会移动；现根据原文是否可独立滚动，在桌面端滚动原文容器，在移动端滚动页面至最后一段。

## BUG-018 已修复
- 位置：backend/app/routers/recordings.py
- 描述：前端列表已改为请求轻量接口 `/api/recordings/compact`，但后端缺少该路由，请求被 `/{recording_id}` 动态路由接管并返回 422；前端刷新失败静默处理，导致历史记录列表看似为空。恢复轻量列表路由，返回当前用户的记录元数据而不传输转写与总结正文。

## BUG-019 未修复
- 位置：公网 `https://class.constfol.cn` 的 HTTPS 访问链路
- 描述：域名迁移期间，公网请求曾返回 Cloudflare 525（SSL 握手失败）或超时，随后也能返回首页 200 和登录跳转 307；当前访问结果不稳定。本机 ClassRecord 后端正常。需检查新域名的 DNS、Cloudflare 与源站证书配置，并复测网页访问及 OIDC 登录回调。
