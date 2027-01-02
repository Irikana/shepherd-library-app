# SlyWrite 更新日志

## 0.0.31（2027-01-02）

与 0.0.30 相比的净变更：新增 Windows PC 安装版（Electron NSIS）、多节点镜像下载与延迟测速系统（客户端 + GitHub Pages 官网双端统一）、牧羊人图书馆风格官网自动部署，精简合并主页功能板块，并修复录音时长覆写与相邻正文块再次编辑时自动合并两个缺陷。

### 新增

- **Windows PC 客户端（Electron NSIS 安装包）**：
  - 新增桌面壳（`desktop/main.js`、`desktop/preload.js`、`electron-builder.yml`、`scripts/strip-hydration.js`）与独立构建流水线（`.github/workflows/build-pc.yml`），产出支持自选安装目录、桌面快捷方式与覆盖升级的 Windows x64 安装包 `slywrite-setup-win-x64.exe`。
  - PC 端 GitHub PAT 通过 Electron `safeStorage`（Windows DPAPI）系统级加密存储于本机（`src/lib/auth.web.ts`）；为文章/词条 HTML 预览与 LaTeX 数学公式预览补齐 Web/Electron `<iframe>` 渲染实现（`HtmlPreview.web.tsx`、`MathBlockCard.tsx`）。
- **多节点镜像加速下载与延迟/速度探测（`src/lib/releases.ts`、`app/updates.tsx`）**：
  - 内置香港加速节点（默认推荐）、备用加速节点 1、备用加速节点 2 与 GitHub 官方直连四条线路；支持并发拉取约 128 KB 分段数据实测各节点响应延迟（ms）与下载速度（KB/s / MB/s），自动标出最快节点，点击切换后失败自动按序回退。
  - 更新检查增加短超时与镜像读取 `package.json` 兜底；更新页自动识别 Android（下载 APK 并唤起安装）与 Windows PC（下载 `slywrite-setup-win-x64.exe`）。
- **牧羊人图书馆风格 GitHub Pages 官网（`site/` + `.github/workflows/deploy-site.yml`）**：
  - 严格沿用牧羊人图书馆 `style.css` + `library-refit.css` 视觉体系与浅/深色主题令牌，提供 Android APK 与 Windows 安装包双平台主下载按钮、实时线路延迟测速与切换面板，以及动态拉取 Releases 的历史更新日志页（`site/changelog.html`）；推送 `site/**` 自动部署至 `gh-pages` 分支。

### 改进与修复

- **修复语音识别录音时长覆写问题，改用块级时长识别与自动累加（`block-parser.ts`、`MarkdownEditor.tsx`、`VoiceInputModal.tsx`、`article.tsx`）**：
  - 为正文块增加 `recordingSec`（`<!-- sl-rec:N -->` 轻量注释标记，发布渲染 HTML 与字数统计时自动剔除），块头显示「录 MM:SS ×」徽标。
  - 多次口述/导入音频插入或拆分段落时，自动汇总所有块的录音时长并与既有手工时长相加，不再覆写；合并块自动相加两块时长，删除块或点击「×」自动扣减。
- **修复相邻两个正文块在下次编辑时自动合并的问题（`block-parser.ts`、`markdown-renderer.ts`）**：
  - 两个相邻正文块序列化时写入轻量分隔标记 `<!-- sl-block -->`，重新打开草稿、预上线或切回块编辑时完整保留各自独立块结构，渲染发布 HTML 时自动清除无残留。
- **精简合并首页功能板块（`app/index.tsx`）**：
  - 将原先 10 张纵向堆叠的大卡片按业务相关性整合为「创作与发布」「仓库与素材」「系统与更新」3 组紧凑分组板块（双列网格排版），同时适配手机与宽屏桌面端。

### 版本与构建

- 锁定 `expo-image-picker`（`~16.0.6`）与 `@react-native-async-storage/async-storage`（`~2.1.2`）防 SDK 52 依赖漂移。
- 版本号 `0.0.30` → `0.0.31`（`package.json` / `app.json` / `CHANGELOG-0.0.31.md` 三处同步），执行 `node scripts/gen-changelog.js` 重新生成内置更新日志数据。
- tag `v0.0.31`（并行触发 Android APK、Windows NSIS 安装包与 Pages 自动部署）。
