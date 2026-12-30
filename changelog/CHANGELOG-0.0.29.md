# SlyWrite 更新日志

## 0.0.29（2026-12-30）

与 0.0.28 相比的净变更：重构软件内快速滑动滑块为零重渲染架构大幅提升流畅度，彻底重做块编辑器拖动排序交互（精准手指坐标落点 + 紧凑浮动预览卡 + 零跳动）并新增「⇅ 排序」紧凑大纲排序模式。

### 改进与修复

- **大幅优化正文快速滑动滑块性能（`FastScrollSlider` / `MarkdownEditor` / `CodeEditor` / `ReadOnlyText` / `ComposeScreen`）**：
  - `FastScrollSlider` 改用 `imperative handle`（`syncScroll` / `setMetrics`）直驱 `Animated.Value`，滑块拖动与页面滑动期间不再触发编辑器 React 重渲染。
  - 拖动滑块时对 `ScrollView.scrollTo` 做 `requestAnimationFrame` 按帧合并（每显示帧至多一次原生滚动调用），并将进度浮标拆为独立叶组件 `SliderBadge`（仅文案变化时局部更新）；移除 `ComposeScreen` 对 `scrollPositions` 的响应式订阅，滚动进度改为松手/惯性结束后落盘，消除此前滚动每帧触发整页与全量块卡片重渲染及反复 `StyleSheet.create` 的卡顿根因。
  - 放宽滑块触控热区并阻断原生手势抢占，同时缓存各编辑器 `createStyles(colors)`。
- **重构块编辑器拖动挪位置交互与精准落点（`MarkdownEditor`）**：
  - **修复拖动起手跳动与落点不准**：拖动期间保持块间插入槽原有占位高度（仅隐藏透明度，不再卸载导致整页上跳）；落点判定从「被拖块几何中心」改为「手指在内容坐标系中的实时位置」，彻底解决拖动长段落块时无法拖到顶部短标题上方或落点滞后的问题，可精准落入包括最顶部与最底部的任意缝隙。
  - **紧凑浮动预览卡 + 绝对定位落点条**：拖动时原块槽位淡化为虚线占位，手指下改由独立轻组件 `DragGhostOverlay` 渲染单行紧凑预览卡（显示块类型、内容摘要与实时目标位「移至第 X 位 / 当前位置」），不再遮挡周围目标块；落点指示条改为 `Animated.Value` 绝对定位渲染，配合 `rAF` 边缘加速滚动，拖动全程 0 布局抖动、0 编辑器重渲染。
  - **强化拖动手柄抓取**：增大 `⋮⋮` 手柄触控尺寸与 `hitSlop`，启用 `onShouldBlockNativeResponder` 防止 Android `ScrollView` 抢夺垂直拖拽手势。
- **新增「⇅ 排序」紧凑大纲排序模式（`MarkdownEditor`）**：
  - 块编辑模式工具栏新增「⇅ 排序 / ✓ 完成排序」切换按钮：进入后收起键盘并将所有块折叠为单行紧凑条（显示序号、块类型徽标、首行摘要、拖动手柄与「顶 / ↑ / ↓ / 底」快移按钮），长文全局结构一目了然，一滑即可跨多块完成大范围调序。

### 版本与构建

- 版本号 `0.0.28` → `0.0.29`（`package.json` / `app.json` / `CHANGELOG-0.0.29.md` 三处同步），执行 `node scripts/gen-changelog.js` 重新生成内置更新日志数据。
- tag `v0.0.29`。
