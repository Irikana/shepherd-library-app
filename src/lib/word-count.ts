// 正文作者字数统计（任务 5）
// 规则：排除语法外壳（HTML 标签、Markdown 标记、链接 URL、代码块围栏）、未修改的默认占位符与脚注标记 [^n]；
//       用户在蓝框 / 灰引 / 红警 / Callout / 折叠块 / 脚注里实际填写的文字计入字数。

const DEFAULT_PLACEHOLDERS = new Set([
  '内容',
  '引用或参考内容',
  '警告内容（请谨慎使用）',
  '提示内容',
  '标题',
  '文字',
  '图片描述',
  '表头1',
  '表头2',
  '概述内容',
  '详细说明内容',
  '历史与演变',
]);

/**
 * 统计单段文本的作者有效字符数（剔除空白与 Markdown / HTML 语法壳）
 */
function stripSyntaxAndCount(raw: string): number {
  if (!raw) return 0;
  let s = raw.replace(/\r\n/g, '\n');

  // 0. 移除 HTML 注释（如块编辑器边界 <!-- sl-block -->、录音时长 <!-- sl-rec:N -->）
  s = s.replace(/<!--[\s\S]*?-->/g, '');

  // 1. 移除脚注引用标记 [^n]
  s = s.replace(/\[\^\d+\]/g, '');

  // 2. 图片语法：仅保留用户填写的 alt 描述（若是默认占位符「图片描述」则清零）
  s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, (_, alt: string) => {
    const t = (alt || '').trim();
    return DEFAULT_PLACEHOLDERS.has(t) ? '' : t;
  });
  s = s.replace(/<img\b[^>]*alt=["']([^"']*)["'][^>]*>/gi, (_, alt: string) => {
    const t = (alt || '').trim();
    return DEFAULT_PLACEHOLDERS.has(t) ? '' : t;
  });
  s = s.replace(/<img\b[^>]*>/gi, '');

  // 3. 链接语法 [text](url)：保留 text，排除 url；若 text 为默认占位符「文字」则忽略
  s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, (_, label: string) => {
    const t = (label || '').trim();
    return DEFAULT_PLACEHOLDERS.has(t) ? '' : t;
  });

  // 4. 移除 Callout 固定符号 <span class="icon">※</span> 及 HTML 标签外壳
  s = s.replace(/<span\b[^>]*class=["'][^"']*\bicon\b[^"']*["'][^>]*>[\s\S]*?<\/span>/gi, '');
  s = s.replace(/<\/?[a-zA-Z][^>]*>/g, '');

  // 5. 移除代码块围栏行 ```lang / ~~~
  s = s.replace(/^\s{0,3}(?:```|~~~).*$/gm, '');

  // 6. 移除行首 Markdown 语法标记（标题 #、引用 >、列表 - / * / 1.、分隔线 ---）
  s = s.replace(/^\s{0,3}#{1,6}\s+/gm, '');
  s = s.replace(/^\s{0,3}(?:>\s*)+/gm, '');
  s = s.replace(/^\s*[-*+]\s+/gm, '');
  s = s.replace(/^\s*\d+\.\s+/gm, '');
  s = s.replace(/^\s*[-*_]{3,}\s*$/gm, '');

  // 7. 移除行内 Markdown 修饰符（** / __ / * / ~~ / ` / == / $$ / $）与表格分隔行 |---|---|
  s = s.replace(/^\s*\|?(?:\s*:?-+:?\s*\|)+\s*$/gm, '');
  s = s.replace(/\*\*|__|~~|`|==|\$\$/g, '');
  s = s.replace(/(^|\s)\*(?=\S)|(?<=\S)\*(\s|$)/g, '$1$2');
  s = s.replace(/\|/g, ' ');

  // 8. 若整段文本正好等于未修改的默认占位符，不计入
  const trimmed = s.trim();
  if (!trimmed || DEFAULT_PLACEHOLDERS.has(trimmed)) return 0;

  // 统计非空白字符（或剔除缩进换行后的字符；排除纯空白更准确反映实写字数）
  return trimmed.replace(/\s+/g, '').length;
}

/**
 * 统计整篇文章的作者实写字数（正文各块 + 脚注内容，排除语法外壳与 [^n] 标记）
 */
export function countAuthorWords(bodyMarkdown: string, footnotes: string[] = []): {
  bodyChars: number;
  footnoteChars: number;
  totalChars: number;
} {
  // 拆分出 HTML 组件块内部内容，分别检查是否为未修改占位符
  let working = (bodyMarkdown || '').replace(/\r\n/g, '\n');
  let componentChars = 0;

  // 提取 <details><summary>...</summary><div>...</div></details>
  working = working.replace(
    /<details>\s*<summary>([\s\S]*?)<\/summary>\s*<div>([\s\S]*?)<\/div>\s*<\/details>/gi,
    (_, title: string, inner: string) => {
      componentChars += stripSyntaxAndCount(title);
      componentChars += stripSyntaxAndCount(inner);
      return '\n';
    },
  );

  // 提取 <div class="function-box-blue|quote-box-grey|notice-box-red|callout">...</div>
  working = working.replace(
    /<div\s+class="(?:function-box-blue|quote-box-grey|notice-box-red|callout)">([\s\S]*?)<\/div>/gi,
    (_, inner: string) => {
      componentChars += stripSyntaxAndCount(inner);
      return '\n';
    },
  );

  const bodyChars = stripSyntaxAndCount(working) + componentChars;
  const footnoteChars = (footnotes || []).reduce((sum, fn) => sum + stripSyntaxAndCount(fn || ''), 0);

  return {
    bodyChars,
    footnoteChars,
    totalChars: bodyChars + footnoteChars,
  };
}
