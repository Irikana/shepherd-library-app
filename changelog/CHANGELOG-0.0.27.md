# SlyWrite 更新日志

## 0.0.27（2026-12-13）

与 0.0.26 相比的净变更：新增「文章标识符（方案 1）」机制区分同标题文章，并修复 Markdown 中文标点混排加粗与全站正文加粗/排印渲染问题。

### 新增与改进

- **文章唯一标识符（方案 1：`{slug}-{id}.html` + `data-article-id`）**：
  - 新增 `src/lib/article-id.ts`，实现基于 `6 位年月日 + 完整日期/中文标题/英文标题/正文首字 Unicode 码点` 的 FNV-1a Base36 短指纹生成算法（严格仅含 `[0-9a-z]` 12 位小写字符）。
  - `MetaForm`（非词条撰写）新增「文章标识符」字段与「立即生成 / 换一个」按钮，首次预览或发布时若留空则自动生成并固定锁定到表单，此后修改正文或从草稿恢复均不会漂移变更；模板层注入 `data-article-id` 元数据并在 `article-parser.ts` / `EditMetaForm` 中无损读取与展示。
  - 上传文章、海报及静默预上线均统一按 `{slug}-{articleId}.html` 生成仓库路径，允许同方向文章自由复用完全相同的中文/英文标题而不再相互覆盖。
- **修复文章正文加粗与中文标点混排 Markdown 渲染失效**：
  - 修复 `src/lib/markdown-renderer.ts` 中 `marked` 在中文标点紧贴格式符（如 `这是**“加粗”**文本`、`**（重要）**提示`、`这是**加粗：**后`、`这是*“斜体”*`）时因 CommonMark 侧翼规则失效而输出原样星号的问题，并兼容 `<div class="...">**加粗**</div>` 单行容器内部 Markdown 解析。
  - 配合网站端 `alpha-032` 修复：将正文 `strong, b` 提升至 `700` 字重并声明 `font-synthesis: weight style`、为在线 `Source Serif 4` / `EB Garamond` 补齐 `700.css`、补全 `em/i`、`del/s`、`u/ins`、`blockquote`、`ul/ol`、`sup/sub`、`kbd` 正文排印并禁用列表/引用内部段落的首行缩进。

### 版本与构建

- 版本号 `0.0.26` → `0.0.27`（`package.json` / `app.json` / `CHANGELOG-0.0.27.md` 三处同步），执行 `node scripts/gen-changelog.js` 重新生成内置更新日志数据。
- tag `v0.0.27`。
