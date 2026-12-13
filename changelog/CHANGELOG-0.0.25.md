# SlyWrite 更新日志

## 0.0.25（2026-12-13）

与 0.0.24 相比的净变更：分离文章正文 Markdown 渲染域（`.sl-md-article` + `css/article-markdown.css`）并大幅降低公式/Markdown 解析敏感度；新增编辑器「键盘常驻 + 手动收起」、「点击即屏幕焦点防输入法遮挡」与「撤销 / 撤销撤销」全栈支持。

### 缺陷修复与兼容增强

- **文章 Markdown 渲染域与图书馆外壳分离**：
  - `src/templates/article.ts`、`src/templates/knowledge-entry.ts`、`src/templates/site-assets.ts` 与 `src/lib/site-style.ts` 接入独立文章渲染域 `.sl-md-article` 与 `css/article-markdown.css`；`src/lib/article-parser.ts` 与 `src/lib/html-to-markdown.ts` 同步支持 `.sl-md-article` 的无损拆包与往返编辑。
- **一步到位降低 Markdown + LaTeX 公式解析敏感度**：
  - `src/lib/math-guard.ts` 新增：裸矩阵等式连续表达式自动合并（如 `\begin{bmatrix}...\end{bmatrix} = f\left(\begin{bmatrix}...\end{bmatrix}\right)` 不再被拆成三行、不再把 `=` 孤立换行）、`$$...$$` / `\[...\]` 内意外空行自动规整、公式内 `\$` 转义兼容、带边缘空格的 `$ x_i $` TeX 表达式放行（同时继续保护 `$5 到 $10` 货币写法）。
  - `src/lib/markdown-renderer.ts` 修复 `**2**` 粗体数字不被算式乘号规则误伤、`==高亮==` 跳过 HTML 标签属性、4 空格误缩进吞公式占位符等问题，并在 `MATHJAX_HEAD` 启用 `processEscapes: true`。
  - `src/lib/block-parser.ts` 修复 `$$` 与内容同行的多行公式识别、多矩阵连写裸公式块识别及 `<details>` 内部 2 空格缩进（避免内层公式变成代码块）。

### 新增与改进

- **键盘常驻与手动收起**：
  - `MarkdownEditor` 与 `CodeEditor` 默认开启「键盘常驻」模式（状态栏提供「键盘常驻:开/关」切换与「▾ 收起键盘」手动按钮），工具栏与编辑区 `ScrollView` 全量采用 `keyboardShouldPersistTaps="always"` 与 `keyboardDismissMode="none"`；新增块、光标拆分、按段拆、合并、插脚注、收起脚注抽屉或切换纯文本/块编辑时自动衔接焦点不掉键盘，单行输入回车不再意外关闭输入法（标题块回车自动接续新建正文段）。
- **点击输入自动设为屏幕焦点（防输入法遮挡）**：
  - 新增 `src/lib/keyboard-focus.ts`（`useKeyboardFocusController`）与 Android `softwareKeyboardLayoutMode: "resize"`（`app.json`）及撰写页 `KeyboardAvoidingView`，覆盖 `MarkdownEditor`（块/纯文本/公式块/内联脚注抽屉）、`CodeEditor`、`MetaForm` 与 `EditMetaForm`。
  - 点击任意输入位置（含高多行文本框内靠近底部的位置）时实时计算当前视口与键盘顶边，将输入位置平滑滚入键盘上方 ~34% 的清晰焦点区，连续换行接近键盘边沿时温和跟进。
- **撤销（Undo）与撤销撤销（Redo）**：
  - 新增 `src/lib/editor-history.ts`，实现正文文本、脚注数组与块结构协同快照栈（900ms 连续打字突发智能合并，换行/粘贴/格式按钮/拆分/拖动/增删块即时成步，上限 80 步），在 `MarkdownEditor`（左端固定免滑动）与 `CodeEditor` 顶部工具栏提供 `↶ 撤销` 与 `↷ 重做` 按钮，并保持编辑焦点不断。

### 版本与构建

- 版本号 `0.0.24` → `0.0.25`（`package.json` / `app.json` / `CHANGELOG-0.0.25.md` 三处同步），执行 `node scripts/gen-changelog.js` 重新生成内置更新日志数据。
- tag `v0.0.25`。
