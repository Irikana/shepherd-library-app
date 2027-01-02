// 桌面端构建后处理：剥离 Expo Web 静态导出产物中的 SSR 预渲染子树与 hydration 标记，
// 使 Electron 窗口以纯客户端 createRoot 挂载，避免异步本地存储首帧不一致触发 React #418/#425。
'use strict';
const fs = require('fs');
const path = require('path');

const distDir = path.resolve(process.argv[2] || 'dist-web');
const ROOT_OPEN = '<div id="root">';

function stripFile(file) {
  let html = fs.readFileSync(file, 'utf8');
  const before = html.length;

  html = html.replace(/<script\b[^>]*>[^<]*__EXPO_ROUTER_HYDRATE__[^<]*<\/script>\s*/g, '');

  const openIdx = html.indexOf(ROOT_OPEN);
  if (openIdx > -1) {
    const scriptIdx = html.indexOf('<script', openIdx);
    const searchEnd = scriptIdx > -1 ? scriptIdx : html.length;
    const closeIdx = html.lastIndexOf('</div>', searchEnd - 1);
    if (closeIdx > openIdx) {
      html = html.slice(0, openIdx + ROOT_OPEN.length) + html.slice(closeIdx);
    }
  }

  fs.writeFileSync(file, html);
  return before - html.length;
}

function walk(dir) {
  let count = 0;
  let removed = 0;
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) {
      const sub = walk(p);
      count += sub.count;
      removed += sub.removed;
    } else if (name.endsWith('.html')) {
      removed += stripFile(p);
      count += 1;
    }
  }
  return { count, removed };
}

if (!fs.existsSync(distDir)) {
  console.error(`[strip-hydration] 目录不存在：${distDir}`);
  process.exit(1);
}
const { count, removed } = walk(distDir);
console.log(`[strip-hydration] 处理 ${count} 个 HTML，共剥离 ${(removed / 1024).toFixed(1)} kB 预渲染内容`);
