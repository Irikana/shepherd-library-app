// 统一正文 Markdown → HTML 渲染管线（文章模板 / 知识词条模板 / 内容编辑器共用）
// 顺序：规范化自定义 div/details 空行 → 摘出数学公式（在 marked 之后再放回）→ 保护代码区 →
//       保护算式单乘号 *（不动 **粗体**）→ 替换 [^n] 脚注上标 → 清理由 4 空格误缩进的公式占位行 →
//       marked(gfm) → 表格包裹 / 高亮(跳过HTML标签) / 任务方框 → 放回公式
import { marked } from 'marked';
import { maskMath } from './math-guard';

const CODE_MARK = '\uE003';

function protectHtmlCode(html: string): { masked: string; restore: (s: string) => string } {
  const store: string[] = [];
  const masked = html.replace(/<pre\b[^>]*>[\s\S]*?<\/pre>|<code\b[^>]*>[\s\S]*?<\/code>/gi, (m) => {
    store.push(m);
    return `${CODE_MARK}${store.length - 1}${CODE_MARK}`;
  });
  return {
    masked,
    restore: (s: string) =>
      s.replace(new RegExp(`${CODE_MARK}(\\d+)${CODE_MARK}`, 'g'), (_m, i: string) => store[Number(i)] ?? ''),
  };
}

/** 仅在 HTML 标签之外的纯文本段执行 ==高亮== 替换，防止误伤标签属性中的 == */
function applyHighlightOutsideTags(html: string): string {
  return html
    .split(/(<[^>]+>)/g)
    .map((part, idx) => (idx % 2 === 0 ? part.replace(/==([^=\n]+)==/g, '<mark>$1</mark>') : part))
    .join('');
}

export interface RenderedMarkdownResult {
  html: string;
  hasMath: boolean;
}

/**
 * 将正文 Markdown 渲染为规范站点 HTML（支持 H1–H6、LaTeX 矩阵与公式保护、脚注上标、响应式表格、==高亮==、任务方框）
 */
export function renderMarkdownBody(
  markdown: string,
  footnotes: string[] = [],
): RenderedMarkdownResult {
  // 1) 规范化自定义视觉框 div / details 容器空行，确保内部 Markdown 与公式可正常解析
  const normalized = (markdown || '')
    .replace(/\r\n/g, '\n')
    .replace(/(<div\s+class="[^"]*">)\n(?!\n)/gi, '$1\n\n')
    .replace(/(?<!\n)\n(<\/div>)/gi, '\n\n$1')
    .replace(/(<details>\s*<summary>[\s\S]*?<\/summary>\s*<div>)\n(?!\n)/gi, '$1\n\n');

  // 2) 先抽出所有数学公式（在 marked.parse 完成后才还原，彻底避免 \\ / _ / & / === 被破坏）
  const math = maskMath(normalized);

  // 3) 临时保护代码块与行内代码，避免其中的 [^n] 与乘号被误改（在 marked.parse 前还原以便 marked 正常渲染代码）
  const codeSpans: string[] = [];
  const codeProtected = math.masked.replace(
    /(^ {0,3}`{3,}[^\n]*\n[\s\S]*?^ {0,3}`{3,}[ \t]*$|^ {0,3}~{3,}[^\n]*\n[\s\S]*?^ {0,3}~{3,}[ \t]*$|`[^`\n]+`)/gm,
    (m) => {
      codeSpans.push(m);
      return `\u0000${codeSpans.length - 1}\u0000`;
    },
  );

  // 4) 保护普通算式中的单个乘号 *（如 30*4、5*(8），跳过 **粗体**
  const mulProtected = codeProtected.replace(/([\d\)])\s*(?<!\*)\*(?!\*)\s*([\d\(])/g, '$1\\*$2');

  // 5) 替换正文脚注引用 [^n] → 上标链接；同时确保独立公式占位行不被 4 空格缩进吞成代码块
  const footnoteCount = footnotes?.length ?? 0;
  const withFootnotes = mulProtected
    .replace(/\[\^(\d+)\]/g, (match, n: string) => {
      const idx = parseInt(n, 10);
      if (idx < 1 || idx > footnoteCount) return match;
      return `<sup class="article-footnote-ref" id="article-fnref-${n}"><a href="#article-fn-${n}">[${n}]</a></sup>`;
    })
    .replace(/\u0000(\d+)\u0000/g, (_, i: string) => codeSpans[parseInt(i, 10)] ?? '')
    .replace(/^ {4,}(\uE002\d+\uE002)[ \t]*$/gm, '$1');

  // 6) marked 渲染（公式此时仍为安全占位符，marked 绝对碰不到公式内部）
  const rawHtml = (marked.parse(withFootnotes, { gfm: true, async: false }) as string).trim();

  // 7) HTML 后处理（跳过 <pre>/<code> 与标签属性）：响应式表格包裹、==高亮==、任务列表方框
  const hc = protectHtmlCode(rawHtml);
  let processed = hc.masked.replace(
    /<table>([\s\S]*?)<\/table>/g,
    '<div class="sl-table-wrapper">\n<table>$1</table>\n</div>',
  );
  processed = applyHighlightOutsideTags(processed).replace(
    /<input\b[^>]*type="checkbox"[^>]*>/gi,
    (tag) => {
      const done = /\bchecked\b/i.test(tag);
      return done
        ? '<span class="sl-task sl-task-done">[x]</span>'
        : '<span class="sl-task">[ ]</span>';
    },
  );

  processed = processed.replace(/<ul([^>]*)>([\s\S]*?)<\/ul>/g, (full, attrs: string, inner: string) => {
    if (!inner.includes('sl-task')) return full;
    const cleaned = attrs.replace(/class="[^"]*"/g, '').trim();
    return `<ul${cleaned ? ` ${cleaned}` : ''} class="sl-task-list">${inner}</ul>`;
  });
  processed = processed.replace(/<li([^>]*)>(\s*<span class="sl-task)/g, '<li$1 class="sl-task-item">$2');

  // 8) 还原代码区与数学公式
  const restored = math.restore(hc.restore(processed));

  return {
    html: restored,
    hasMath: math.found,
  };
}
