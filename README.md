# 课堂记录助手

语音转写 · AI 智能总结 · 内容问答。支持上传录音与浏览器实时录制两种模式。

## 功能

- 上传音频并生成转写文本
- 浏览器或 Android 后台实时录音与转写
- 使用 OpenAI 兼容接口生成课堂总结、问答和作业整理
- 按记录搜索、查看详情，并生成限时只读分享链接

## 项目结构

- `backend/`：FastAPI 服务、认证、音频处理和数据存储
- `frontend/`：React + Vite Web 前端及 Capacitor 移动端工程
- `backend/data/`：本地数据库、录音、APK 和模型文件，不纳入 Git

## Web 部署（华为云 ECS / Docker）

### 环境要求

- Linux CPU 服务器、Docker Engine 和 Docker Compose v2
- Node.js 20+ 和 npm

上传和实时录制均使用 CPU 推理：中文、粤语使用 SenseVoice INT8，英语、日语、韩语使用 Whisper Small INT8。旧的 `WHISPER_MODEL_SIZE`、`WHISPER_DEVICE` 和 `WHISPER_COMPUTE_TYPE` 配置不再生效，可从已有环境文件中删除。

在仓库根目录构建前端（输出到 `backend/static`，由 FastAPI 同源托管）：

```bash
(cd frontend && npm ci && npm run build)
```

首次部署复制 `.env.example` 为 `backend/.env`，已有环境文件不要覆盖。数据库、录音和 SenseVoice 模型挂载在 `backend/data/`；Whisper 模型缓存挂载在 `~/.cache/huggingface/`。

应用采用单用户免登录模式，访问者共用一个账号及其录音。新部署会自动创建本地用户。迁移已有数据库时，备份数据后，在 `backend/.env` 中将 `LOCAL_USER_ID` 设为要继续使用的 `users.id`，即可读取该账号原有记录。其他账号的记录保留在数据库中。旧的登录环境变量可以从新版专用配置中删去。启用 AI 总结时配置 `LLM_API_KEY`。

从仓库根目录构建并启动：

```bash
docker compose up -d --build
curl -f http://127.0.0.1:8002/
```

Compose 默认将 8002 发布到宿主机的 `127.0.0.1`。通过 SSH 隧道、VPN 或受限的 HTTPS 反向代理访问，在安全组和反向代理中限制访问者。可从仓库根目录的 Compose `.env` 或 shell 设置 `CLASSRECORD_BIND_ADDRESS` 和 `CLASSRECORD_PORT`。模型首次使用时分别从 GitHub Release 和 Hugging Face 镜像下载，请确认服务器能访问下载源，并分别用中/粤语与英/日/韩语短音频验证转写。

不要将 `backend/.env`、录音、数据库或模型缓存提交到 Git。

## 本地开发

日常代码同步使用 GitHub 仓库 `origin`。工作副本初始化、需求流转和发布命令见 [开发与发布流程](docs/development-workflow.md)。

后端依赖 Python 3.11+。前端开发服务器和后端分别启动：

```bash
cd frontend && npm install && npm run dev
```

```bash
cd backend
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

开发环境配置仍参考 `.env.example`；前端 API 地址按 `frontend/src/api.ts` 中的配置使用。

## Android App（Capacitor）

App 为远程壳形态，WebView 直接加载所配置的站点并复用 Web 录音和推流链路。接入新部署时在 `frontend/capacitor.config.ts` 中配置设备能访问的 HTTPS 站点地址。实时录制时启动 `microphone` 类型前台服务，锁屏/切后台可继续录制。

### 环境要求

- Node 20+
- JDK 17+
- Android SDK（`ANDROID_HOME` 或 `frontend/android/local.properties` 中 `sdk.dir` 指向）

### 构建 APK

```bash
cd frontend
npm install
npm run build          # 生成 dist（占位页，App 实际加载线上站点）
npx cap sync android   # 同步插件与配置
cd android && ./gradlew assembleDebug   # 调试包
# 或 ./gradlew assembleRelease          # 发布包（需自行配置签名）
```

产物位于 `frontend/android/app/build/outputs/apk/`。

### 后台录制说明

- AndroidManifest 已声明 `RECORD_AUDIO`、`FOREGROUND_SERVICE_MICROPHONE` 等权限
- 录制开始时由 `frontend/src/nativeRecording.ts` 启动前台服务并保持 CPU 唤醒，结束/断连时自动停止
- 若部分厂商 ROM 后台限制过强导致采集中断，请在系统设置中为 App 关闭电池优化

## iOS（预留，需 Mac）

在 macOS 上执行：

```bash
cd frontend
npm install @capacitor/ios
npx cap add ios
npx cap open ios   # Xcode 中配置签名
```

并在 Xcode 的 Signing & Capabilities 中添加 `Background Modes -> Audio` 后台音频能力，同时在前端登录链路中处理 `AVAudioSession`（`playAndRecord` 类别）以维持锁屏录音。本仓库当前未包含 iOS 工程（Linux 环境无法生成/构建）。
