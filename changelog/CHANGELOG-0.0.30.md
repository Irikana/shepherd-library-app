# SlyWrite 更新日志

## 0.0.30（2027-01-02）

与 0.0.29 相比的净变更：内置双引擎本机离线语音识别转文字（TinyASR 中文轻量引擎 + Sherpa-ONNX / SenseVoice-Small INT8 高精度引擎），支持在应用内按需下载与卸载模型、实时口述转文字、长录音与手机音频文件导入转写，并自动按段拆块与同步填入录音时长。

### 新增

- **双引擎本机离线语音识别内核（Android `arm64-v8a` 原生模块 + Expo Config Plugin）**：
  - **引擎 A：TelegramMessenger / TinyASR 中文 INT4 模型（约 39 MB，约 50–120 MB 内存）**：集成 Rust `tinyasr` 核心与自研 JNI 桥接（`libtinyasr_jni.so`），支持真正边说边出字、停顿二遍精修标点与内置 `tinypar` 自动语义分段，滑动窗口处理长录音几乎不占额外内存；支持简体（`zh-Hans`）/ 繁体（`zh-Hant`）输出切换。
  - **引擎 B：Sherpa-ONNX + SenseVoice-Small INT8 + Silero VAD（约 230 MB，约 350 MB 内存）**：中英混读、专有名词与数字标点（ITN）表现更稳，适合复杂口述与长音频转写。
  - **严格单引擎按需加载**：两个模型均不随安装包内置，运行时仅在内存中加载当前使用的那一个引擎，切换引擎或卸载时自动释放前一个引擎的原生内存；支持在模型管理页手动一键释放常驻内存。
  - **纯原生音频解码器（无需 FFmpeg）**：基于 Android `MediaExtractor` + `MediaCodec` 与快速 PCM WAV 路径，支持直接解码 `.m4a / .mp3 / .wav / .aac / .ogg / .flac` 等手机音频文件并重采样至 16 kHz 单声道。
- **离线语音模型管理页（`app/asr-models.tsx`，入口位于设置页顶部与语音面板）**：
  - 支持对 TinyASR 与 SenseVoice 分别按需下载（实时进度、原生高速解压、可取消）与一键卸载释放空间，实时展示各自磁盘占用。
  - 内置下载源切换：默认使用 `HF-Mirror` 国内镜像，支持切换 Hugging Face 官方源或自定义镜像前缀。
- **编辑器离线语音输入面板（`VoiceInputModal` + `MarkdownEditor` + `ComposeScreen`）**：
  - 正文编辑器工具栏新增「◎ 语音」入口，未下载模型时一键直达模型管理页，已下载双引擎时可在面板顶部随时快切引擎。
  - **实时口述**：实时计时、音量电平条、暂停/继续、停止并二遍精修、结果可先微调后再「插入当前块」或「按段拆成新块」。
  - **长录音 / 导入音频**：支持低功耗录制长音频（可暂停）或调用系统文件选择器导入手机已有音频文件，离线带进度条转写并支持中途取消；插入正文时可勾选「同步填入录音时长（MM:SS）」，自动回填文章元数据并切换为「录音文章」。

### 版本与构建

- 升级 GitHub Actions APK 构建流水线（`.github/workflows/build-apk.yml`）：新增缓存化的 TinyASR Rust `aarch64-linux-android` 交叉编译与 JNI 链接步骤、Sherpa-ONNX `v2.0.4` 静态链接 AAR 缓存下载步骤，并限定 `arm64-v8a` 架构保持安装包精简。
- 版本号 `0.0.29` → `0.0.30`（`package.json` / `app.json` / `CHANGELOG-0.0.30.md` 三处同步），执行 `node scripts/gen-changelog.js` 重新生成内置更新日志数据。
- tag `v0.0.30`。
