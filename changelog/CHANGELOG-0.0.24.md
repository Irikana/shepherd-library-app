# SlyWrite 更新日志

## 0.0.24（2026-12-13）

与 0.0.23 相比的净变更：彻底修复 LaTeX 矩阵与数学公式渲染异常（引入公式掩码保护与统一 Markdown 渲染管线并自动注入 MathJax），扩展支持 H1–H6 六级标题体系，并深度升级块编辑器（真实按住拖拽重排、正文内附着式可展开与可拖动脚注块、独立标题块与公式块、正文块光标/段落拆分与合并）。

### 缺陷修复

- **修复 LaTeX 矩阵渲染异常、红字报错与正文误出收藏按钮**：
  - 排查发现旧版模板与更新解析逻辑在调用 `marked.parse()` 之前就恢复了包含 `$$...$$` 的代码占位符，导致矩阵中的 `\\` 换行被 Markdown 转义为 `\`、`_` 下标被解析成 `<em>`、`<`/`>` 未转义、以及部分公式分隔行被误判为 Setext `<h1>` 标题（叠加旧版网站 `BM.addBtn()` 优先抓取正文 `<h1>`，导致在正文中出现收藏按钮）。
  - 新增自包含的 `src/lib/math-guard.ts` 与统一管线 `src/lib/markdown-renderer.ts`：在 `marked.parse()` 之前掩码保护 `$$...$$`、`\[...\]`、裸 `\begin{pmatrix|bmatrix|...}...\end{...}` 矩阵/方程环境、`\(...\)` 与 `$...$`（跳过代码块与 `\$`），待 Markdown 解析完成后再回填 HTML 转义后的 `<span class="sl-math-block">` / `<span class="sl-math-inline">`。
  - 统一 `src/templates/article.ts`、`src/templates/knowledge-entry.ts` 与 `src/lib/article-parser.ts` 全部经由 `renderMarkdownBody()` 渲染，检测到公式时自动注入 `MATHJAX_HEAD`（无需再手动勾选）。
  - 增强 `src/lib/html-to-markdown.ts`（Turndown 规则），二次编辑已有含公式文章时完整保留 `.sl-math-block` / `.sl-math-inline` 内的矩阵 `\\` 与下标 `_` 以及 `<mark>` 高亮语法，防止往返转换破坏公式。
  - `src/lib/word-count.ts` 同步剔除 `==` 高亮符与 `$$` 公式定界符。

### 新增与改进

- **H1–H6 六级标题与独立标题块**：
  - `src/lib/block-parser.ts` 新增 `heading`（H1–H6）独立块类型与 `computeHeadingNumbers()` 实时六级序号计算；`MarkdownEditor` 内置 H1–H6 级别一键切换与分级字号预览，并支持 `==高亮==` 与任务列表语法渲染。
- **独立数学公式块（`MathBlockCard`）**：
  - 新增 `math` 块类型与 `src/components/MathBlockCard.tsx`，提供 `pmatrix`、`bmatrix`、`vmatrix`、`cases`、`aligned`、`frac`、`sum`、`int` 快捷模板、`+ 矩阵行` 辅助按钮、`∑ 符号` 插入及可展开的 MathJax WebView 实时预览。
- **正文内附着式可展开 / 可拖动脚注块（`InlineFootnoteText`）**：
  - 新增 `src/components/InlineFootnoteText.tsx`，含脚注的正文与视觉功能块不再在文字中暴露 `[^n]` 原始语法，而是将 `[n]` 脚注芯片直接附着在对应文字位置。
  - 点击 `[n]` 芯片即可就地展开详细编辑卡片（编辑脚注内容、`← 前移` / `后移 →` 微调位置、删除并自动重排后续编号）；按住 `[n]` 水平拖动可实时预览附着上下文（`前文 [n] 后文`）并直接拖动调整脚注在正文中的位置，拖动期间自动锁定外层滚动。
  - 工具栏点击「插脚注」在光标处附着新脚注并自动展开编辑面板。
- **真实拖拽重排块顺序与正文块拆分 / 合并**：
  - `MarkdownEditor` 升级为 `PanResponder` + `Animated` 真实按住拖动重排块顺序（带实时落点指示线与外层滚动锁定），重排后自动按出现顺序重新编号脚注。
  - 正文块新增「光标拆」（在光标处将正文一分为二）、「拆段」（按空行或混合标题/公式一键拆分为多个独立块）与「并上」（合并到上一正文块）操作；编辑器底部新增「+ 正文段」「+ 标题块」「+ 公式块」快捷新建入口。

### 版本与构建

- 版本号 `0.0.23` → `0.0.24`（`package.json` / `app.json` / `CHANGELOG-0.0.24.md` 三处同步），执行 `node scripts/gen-changelog.js` 重新生成内置更新日志数据。
- tag `v0.0.24`。
