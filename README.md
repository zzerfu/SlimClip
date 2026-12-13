<div align="center">

<img src="./docs/banner.svg" alt="SlimClip Banner" width="100%" />

<br />
<br />

**100% 纯本地离线、一套代码跨平台兼容 macOS（Apple Silicon & Intel）与 Windows 的现代视频压缩桌面软件**

*100% Air-gapped Local Cross-Platform Video Compressor powered by Tauri v2, Rust, React 19 & Static FFmpeg*

<p>
  <img src="https://img.shields.io/badge/Tauri-v2-24C8DB?style=flat-square&logo=tauri&logoColor=white" alt="Tauri v2" />
  <img src="https://img.shields.io/badge/Rust-2024_Edition-000000?style=flat-square&logo=rust&logoColor=white" alt="Rust 2024" />
  <img src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black" alt="React 19" />
  <img src="https://img.shields.io/badge/FFmpeg-Static_Sidecar-007808?style=flat-square&logo=ffmpeg&logoColor=white" alt="Static FFmpeg" />
  <img src="https://img.shields.io/badge/Platform-macOS_%7C_Windows-4f46e5?style=flat-square" alt="macOS and Windows" />
  <img src="https://img.shields.io/badge/Privacy-100%25_Offline-10b981?style=flat-square" alt="100% Offline" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue?style=flat-square" alt="MIT License" /></a>
</p>

<p>
  <a href="#核心特性-features">核心特性</a> •
  <a href="#系统架构-architecture">系统架构</a> •
  <a href="#硬件加速与预设矩阵">硬件加速与预设</a> •
  <a href="#快速开始-quick-start">快速开始</a> •
  <a href="#项目目录结构">目录结构</a> •
  <a href="#跨平台工程护栏">工程护栏</a>
</p>

</div>

---

## 核心特性 (Features)

- **100% 纯本地与离线可用（Air-gapped Ready）**  
  零视频上传、零云端转码、零遥测上报、零启动联网检查更新。全平台静态编译 `ffmpeg` 二进制通过 Tauri Sidecar (`externalBin`) 随安装包分发，Windows 安装包启用 `webviewInstallMode: skip` 保持轻量体积（直接复用系统自带 WebView2），并附带启动期 WebView2 注册表检测与缺失提示弹窗。
- **极简包体积：不打包 `ffprobe`**  
  通过执行 `ffmpeg -hide_banner -i <input>` 并以正则解析 `stderr` 输出，直接提取视频时长（微秒级）、真实显示分辨率（自动识别 `displaymatrix` / `rotate` 90°/270° 旋转竖屏视频）、帧率（`fps` / `tbr`）、码率与音视频编码，大幅缩减安装包体积。
- **跨平台 GPU 硬件加速与无感软编回退**  
  启动时先枚举 `-encoders` 并执行 1 帧零落盘活体探测：macOS 优先启用 `VideoToolbox`，Windows 按 `NVENC → QSV → AMF` 优先级探测。硬件编码探测失败或与特定源视频参数不兼容时，自动清理半成品临时文件并无感回退至 `libx264` / `libx265`。
- **精准微秒进度与零僵尸进程控制**  
  附加 `-progress pipe:1 -nostats`，实时解析 `out_time_us`、速率、帧率与瞬时码率推送前端；支持批量拖拽队列、1–2 路并发、任务暂停/恢复（Unix `SIGSTOP`/`SIGCONT`、Windows `NtSuspendProcess`/`NtResumeProcess`）及取消/退出强杀（`SIGKILL`/`TerminateProcess`），自动清理同目录原子临时文件。
- **智能压缩预设与目标体积反推**  
  内置「社交分享（高压缩比）」「均衡推荐」「高清存档」「指定目标文件大小（MB）」四种预设。指定 MB 模式下结合片长与封装开销反推音视频目标码率，并在低码率时自动阶梯缩放至 1080p / 720p / 480p，输出均附加 `+faststart` 与偶数宽高对齐。
- **本地安全分屏画质对比**  
  通过 `app.asset_protocol_scope().allow_file` 与 `convertFileSrc` 安全流式加载本地大视频，支持 **卷帘拖拽分屏** 与 **并排双屏** 对比、双播放器同步定位、`±0.1s` 逐帧微调、`0.5x–2x` 倍速与压缩前后体积节省统计。

---

## 系统架构 (Architecture)

```mermaid
flowchart LR
    subgraph UI["Frontend · React 19 + TypeScript + Tailwind v4"]
        DZ["DropZone (原生拖拽 / 文件选择)"]
        ZS["Zustand 任务队列状态"]
        SC["SplitCompareModal (convertFileSrc 分屏对比)"]
    end

    subgraph IPC["Tauri v2 Bridge"]
        CMD["Typed Commands + Events (progress / fallback / status)"]
        AP["Asset Protocol Scope (allow_file)"]
    end

    subgraph CORE["Rust Backend · src-tauri/src"]
        PR["probe.rs (ffmpeg -i 正则解析)"]
        HW["hardware.rs (GPU 硬编活体探测)"]
        PS["preset.rs (预设与目标体积反推)"]
        TM["transcoder.rs (队列 / 进度 / 软编回退 / 强杀)"]
        SD["sidecar.rs (CREATE_NO_WINDOW / 路径校验)"]
    end

    subgraph BIN["Bundled Static FFmpeg Sidecars (No ffprobe)"]
        M1["ffmpeg-aarch64-apple-darwin"]
        M2["ffmpeg-x86_64-apple-darwin"]
        W1["ffmpeg-x86_64-pc-windows-msvc.exe"]
    end

    DZ --> ZS
    ZS <--> CMD
    SC <--> AP
    CMD <--> PR & HW & PS & TM
    PR & HW & TM --> SD
    SD --> BIN
```

---

## 硬件加速与预设矩阵

### 硬件加速探测优先级

| 平台 | H.264 硬编优先级 | HEVC 硬编 | 自动软编回退 |
| :--- | :--- | :--- | :--- |
| **macOS** (`aarch64` / `x86_64`) | `h264_videotoolbox` | `hevc_videotoolbox` | `libx264` / `libx265` |
| **Windows** (`x86_64`) | `h264_nvenc` → `h264_qsv` → `h264_amf` | — | `libx264` / `libx265` |

### 压缩预设参数策略

| 预设 | 分辨率策略 | 音频码率 | 质量 / 码率控制策略 |
| :--- | :--- | :--- | :--- |
| **社交分享（高压缩比）** | 默认上限 `1920` px 宽 | `96 kbps` AAC | `libx264` CRF `28` · `libx265` CRF `30` · VT `-q:v 52` · NVENC `-cq 31` |
| **均衡推荐** | 保持原始分辨率 | `128 kbps` AAC | `libx264` CRF `23` · `libx265` CRF `25` · VT `-q:v 65` · NVENC `-cq 25` |
| **高清存档** | 保持原始分辨率 | `192 kbps` AAC | `libx264` `-preset slow -crf 18` · `libx265` `-crf 20` · VT `-q:v 78` · NVENC `-cq 19` |
| **指定目标文件大小 (MB)** | `<650k → 480p`<br>`<1600k → 720p`<br>`<4000k → 1080p` | `64` / `96` / `128 kbps` | 扣除 4% 容器开销反推 `-b:v` / `-maxrate` / `-bufsize`（保底 `150 kbps`） |

> 输出 HEVC 文件时自动附加 `-tag:v hvc1` 以保证 macOS Finder / QuickTime / Safari 原生预览兼容；所有输出均启用 `-pix_fmt yuv420p -movflags +faststart`。

---

## 快速开始 (Quick Start)

### 1. 环境要求

- **Node.js**：`20+`（推荐 LTS，仓库根目录 `.nvmrc` 固定为 `22`，已在 `package.json` 声明 `engines`）
- **Rust**：`1.85+`（使用 Rust `2024` Edition，`rust-toolchain.toml` 锁定工具链并内置 `rustfmt` + `clippy`）
- **原生构建依赖**：
  - macOS：Xcode Command Line Tools（`xcode-select --install`）
  - Windows：Microsoft C++ Build Tools + WebView2 Runtime

### 2. 克隆与安装依赖

```bash
git clone https://github.com/zzerfu/SlimClip.git
cd SlimClip
npm install
```

### 3. 放置静态编译 `ffmpeg` 二进制（不放 `ffprobe`）

为保证 100% 离线可用且避免仓库膨胀，静态二进制需放置在 [`src-tauri/binaries/`](./src-tauri/binaries/README.md) 目录（已被 `.gitignore` 忽略），命名必须严格匹配目标三元组：

| 目标平台 | Target Triple | 必需文件名 |
| :--- | :--- | :--- |
| macOS Apple Silicon | `aarch64-apple-darwin` | `src-tauri/binaries/ffmpeg-aarch64-apple-darwin` |
| macOS Intel | `x86_64-apple-darwin` | `src-tauri/binaries/ffmpeg-x86_64-apple-darwin` |
| Windows x64 | `x86_64-pc-windows-msvc` | `src-tauri/binaries/ffmpeg-x86_64-pc-windows-msvc.exe` |

macOS 下放置二进制后请授予执行权限并移除隔离属性，然后运行校验脚本：

```bash
chmod +x src-tauri/binaries/ffmpeg-aarch64-apple-darwin src-tauri/binaries/ffmpeg-x86_64-apple-darwin
xattr -dr com.apple.quarantine src-tauri/binaries/ffmpeg-*
npm run check:sidecars
```

### 4. 开发运行、测试与打包

```bash
# 运行 Rust 格式检查、Clippy 严格检查与单元测试
cd src-tauri && cargo fmt --all -- --check && cargo clippy --all-targets -- -D warnings && cargo test && cd ..

# 运行前端类型检查、ESLint 与 Prettier 检查
npm run version:check && npm run typecheck && npm run lint && npm run format:check

# 启动 Tauri 桌面开发窗口
npm run tauri dev

# 构建前端与桌面安装包（beforeBuildCommand 会调用 node scripts/ensure-sidecar-perms.mjs --strict）
npm run tauri build

# 若仅需手动严格检查当前平台 sidecar（注意勿用 npm run check:sidecars --strict，--strict 会被 npm 吞掉）
npm run check:sidecars:strict
# 或
node scripts/ensure-sidecar-perms.mjs --strict
```

> **版本同步与离线发布说明**：`package.json`、`package-lock.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock` 与 `src-tauri/tauri.conf.json` 的版本号通过 [`scripts/sync-version.mjs`](./scripts/sync-version.mjs)（`npm run version:sync <semver>` / `npm run version:check`）统一管理；GitHub Releases 发布工作流会自动依据 tag 对齐版本号，并固定下载已通过 SHA-256 校验的 FFmpeg `9.1` 静态产物。
>
> **Asset Protocol 最小权限**：`tauri.conf.json` 中 `assetProtocol.scope.allow` 默认留空（`[]`），所有原片与成品均按文件粒度经后端 `allow_file` 动态授权访问。

---

## 项目目录结构

```text
SlimClip/
├── docs/
│   └── banner.svg                       # GitHub 首页矢量 Banner
├── scripts/
│   └── ensure-sidecar-perms.mjs         # 跨平台 Sidecar 检查与 macOS +x 权限自动修复脚本
├── src/                                 # React 19 + TypeScript + Tailwind CSS v4 前端
│   ├── components/
│   │   ├── DropZone.tsx                 # 拖拽导入与文件选择区域
│   │   ├── HeaderBar.tsx                # 顶部状态栏（离线标识 / 硬编状态 / Sidecar 诊断）
│   │   ├── PresetSidebar.tsx            # 压缩预设、目标 MB 推算预览与批量控制面板
│   │   ├── SidecarDiagnosticsModal.tsx  # 跨平台 Sidecar 与硬编诊断弹窗
│   │   ├── SplitCompareModal.tsx        # 卷帘分屏 / 并排双屏实时画质对比播放器
│   │   └── TaskQueueList.tsx            # 任务队列与实时进度/回退/体积对比列表
│   ├── hooks/useQueueRunner.ts          # 原生拖拽、事件监听与并发调度 Hook
│   ├── lib/tauri.ts                     # Tauri IPC、Dialog 与 Asset URL 封装
│   ├── store/useTaskStore.ts            # Zustand 全局队列状态
│   └── types/video.ts                   # 前后端共享类型定义
├── src-tauri/                           # Tauri v2 + Rust 后端
│   ├── binaries/                        # 静态 FFmpeg Sidecar 放置目录（含 README.md）
│   ├── capabilities/default.json        # 最小权限能力配置
│   ├── src/
│   │   ├── error.rs                     # 结构化 AppError 序列化
│   │   ├── hardware.rs                  # 跨平台硬编探测与缓存
│   │   ├── lib.rs                       # Tauri 命令注册与退出进程清理钩子
│   │   ├── models.rs                    # 共享 DTO 与事件模型
│   │   ├── preset.rs                    # 预设与目标体积码率/缩放反推引擎
│   │   ├── probe.rs                     # ffmpeg -i stderr 正则解析
│   │   ├── sidecar.rs                   # Sidecar 定位、CREATE_NO_WINDOW 与路径校验
│   │   └── transcoder.rs                # 异步转码、progress 流、软编回退与进程控制
│   ├── build.rs                         # 构建期 TARGET_TRIPLE 注入与 Unix +x 自动修复
│   ├── Cargo.toml
│   └── tauri.conf.json
├── LICENSE
└── package.json
```

---

## 跨平台工程护栏

- **Windows 黑框抑制**：Rust 侧通过 `std::os::windows::process::CommandExt` 对所有同步与异步 FFmpeg 子进程设置 `.creation_flags(0x08000000)`（`CREATE_NO_WINDOW`），防止弹出 CMD 控制台窗口。
- **macOS 架构与权限保障**：`externalBin` 同时覆盖 `aarch64-apple-darwin`、`x86_64-apple-darwin` 与 `x86_64-pc-windows-msvc`，并在 `build.rs` 与 `beforeBuildCommand` 中双重校验执行权限。
- **macOS 签名与 Gatekeeper 说明**：macOS 安装包默认使用完整 bundle 级 Ad-Hoc 签名（`signingIdentity: "-"`，`hardenedRuntime: false`），并在发布 CI 中强制执行 `codesign --verify --deep --strict` 校验，避免 Apple Silicon 链接器残缺签名导致「已损坏」提示；因未接入付费 Apple Developer ID 公证，从浏览器下载后首次打开如遇系统拦截，可在「系统设置 → 隐私与安全性」点击「仍要打开」，或执行 `xattr -cr /Applications/SlimClip.app`。
- **特殊路径安全**：全链路使用 `PathBuf` / `OsStr` 直接向子进程传参（不经过 Shell 字符串拼接），兼容 Windows 反斜杠、空格、中文与 Emoji 文件名并拦截 NUL 字符。

---

## 开源协议 (License)

本项目基于 [MIT License](./LICENSE) 开源。
