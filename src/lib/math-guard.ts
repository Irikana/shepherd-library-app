// 数学公式保护（SlyWrite 自持实现，参照 SlyWrite Lite 经验证的防破坏管线并增强裸矩阵表达式合并）：
// 在 marked.parse 之前把 LaTeX 片段（含多行矩阵、上下标、换行 \\、对齐 &）摘成私用区占位符，
// 渲染完成后再做 HTML 实体转义并原样放回。
// 彻底解决：
// 1) marked 将矩阵换行 \\ 吃成单斜杠 \ 导致 MathJax 红字报错；
// 2) marked 将 a_{11} & a_{12} 中的下划线 _ 解析成 <em> 破坏公式；
// 3) marked 将公式内/旁的 === 或 --- 误判为 Setext <h1>/<h2>；
// 4) 公式内的 < > & 被 HTML 解析器截断，或意外空行打断 $$；
// 5) 未手写 $$ 包裹的 \begin{pmatrix|bmatrix}...\end{...} = f\left(...\right) 被拆成多个独立公式导致 = 孤立换行。

const MATH_MARK = '\uE002';

/** 代码区：围栏（``` / ~~~）与行内反引号；其中的 $ 不是公式，原样留给 marked */
const CODE_RE =
  /(^ {0,3}`{3,}[^\n]*\n[\s\S]*?^ {0,3}`{3,}[ \t]*$|^ {0,3}~{3,}[^\n]*\n[\s\S]*?^ {0,3}~{3,}[ \t]*$|`{3}[^`\n]+?`{3}|`{2}[^`\n]+?`{2}|`[^`\n]+?`)/gm;

/** 支持常见裸 LaTeX 矩阵/方程环境 */
const ENV_NAME_ALT =
  'pmatrix|bmatrix|Bmatrix|vmatrix|Vmatrix|matrix|smallmatrix|cases|dcases|aligned|align\\*?|equation\\*?|gather\\*?|gathered|split|array';

/** 显式块级定界符：$$...$$ 与 \[...\]（兼容内部 \$ 转义） */
const DISPLAY_DELIM_RE =
  /\$\$((?:\\\$|[\s\S])+?)\$\$|\\\[((?:\\\]|[\s\S])+?)\\\]/g;

/** 显式行内定界符：\(...\) 与 $...$（兼容内部 \$ 转义） */
const INLINE_DELIM_RE =
  /\\\(((?:\\\)|[\s\S])+?)\\\)|\$((?:\\\$|[^$\n])+?)\$/g;

const BARE_ENV_START_RE = new RegExp(`\\\\begin\\{(${ENV_NAME_ALT})\\}`);

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function normalizeDisplayMath(raw: string): string {
  return raw.replace(/\r\n/g, '\n').replace(/\n[ \t]*\n+/g, '\n').trim();
}

function findMatchingEnvEnd(seg: string, openIdx: number, envName: string): number {
  const escapedName = envName.replace(/\*/g, '\\*');
  const tokenRe = new RegExp(`\\\\(begin|end)\\{${escapedName}\\}`, 'g');
  tokenRe.lastIndex = openIdx;
  let depth = 0;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(seg)) !== null) {
    if (m[1] === 'begin') depth++;
    else {
      depth--;
      if (depth === 0) return m.index + m[0].length;
    }
  }
  return -1;
}

/** 保护裸 LaTeX 环境并智能合并同一行/表达式内相连的数学前后缀（如 a = f\left(\begin{pmatrix}...\end{pmatrix}\right)） */
function protectBareEnvs(
  seg: string,
  pushBlock: (latex: string) => string,
): string {
  let out = '';
  let cursor = 0;
  while (cursor < seg.length) {
    const sub = seg.slice(cursor);
    const m = BARE_ENV_START_RE.exec(sub);
    if (!m) {
      out += sub;
      break;
    }
    const envStart = cursor + m.index;
    const envEnd = findMatchingEnvEnd(seg, envStart, m[1]);
    if (envEnd < 0) {
      out += seg.slice(cursor, envStart + m[0].length);
      cursor = envStart + m[0].length;
      continue;
    }

    // 向前吸收同一段落内相邻的数学左侧表达式（如 "y = "、"f\left("）
    let exprStart = envStart;
    const lineBreakBefore = seg.lastIndexOf('\n', envStart - 1);
    const scanLeftFloor = lineBreakBefore >= cursor ? lineBreakBefore + 1 : cursor;
    const leftCand = seg.slice(scanLeftFloor, envStart);
    const leftMathMatch = leftCand.match(
      /(?:^|[\s，。；：！？、“”‘’（）]|[^\x00-\xff])([A-Za-z0-9\\(){}\[\]^_+\-*/=<>.,|:;\s]+)$/,
    );
    const leftExpr = leftMathMatch ? leftMathMatch[1].trimStart() : leftCand.trimStart();
    if (
      leftExpr &&
      !/[\u4e00-\u9fff]/.test(leftExpr) &&
      !/\uE002/.test(leftExpr) &&
      /[=\\(\[{^_+\-*]/.test(leftExpr)
    ) {
      exprStart = envStart - leftExpr.length;
    }

    // 向后吸收同一表达式内紧连的数学符号/右括号以及紧随的另一个裸矩阵等式
    let exprEnd = envEnd;
    for (;;) {
      const rest = seg.slice(exprEnd);
      // 1) 同行内紧随其后的数学后缀（如 \right)^T、= rhs）与另一个 \begin{...}
      const nextEnv = BARE_ENV_START_RE.exec(rest);
      if (nextEnv) {
        const between = rest.slice(0, nextEnv.index);
        if (
          !/\n\s*\n/.test(between) &&
          !/[\u4e00-\u9fff\uE002]/.test(between) &&
          /^[A-Za-z0-9\\(){}\[\]^_+\-*/=<>.,|:;\s]+$/.test(between)
        ) {
          const nextEnd = findMatchingEnvEnd(seg, exprEnd + nextEnv.index, nextEnv[1]);
          if (nextEnd > exprEnd) {
            exprEnd = nextEnd;
            continue;
          }
        }
      }
      // 2) 收尾的数学后缀（仅限当前行内的 \right)、^T、^{-1}、= 简单右式等）
      const lineEndIdx = seg.indexOf('\n', exprEnd);
      const tailLimit = lineEndIdx >= 0 ? lineEndIdx : seg.length;
      const tail = seg.slice(exprEnd, tailLimit);
      const tailMathMatch = tail.match(
        /^([ \t]*(?:\\right[)\]\|.]|[)\]}]|[A-Za-z0-9\\(){}\[\]^_+\-*/=<>.,|:;\s]*[=^_\\(\[{A-Za-z0-9)][A-Za-z0-9\\(){}\[\]^_+\-*/=<>.,|:; \t]*))/,
      );
      if (
        tailMathMatch &&
        !/[\u4e00-\u9fff\uE002]/.test(tailMathMatch[1]) &&
        /[\\()\[\]{}^_=+\-*]/.test(tailMathMatch[1])
      ) {
        exprEnd += tailMathMatch[1].trimEnd().length;
      }
      break;
    }

    out += seg.slice(cursor, exprStart) + pushBlock(seg.slice(exprStart, exprEnd));
    cursor = exprEnd;
  }
  return out;
}

export interface MathMask {
  masked: string;
  found: boolean;
  restore: (html: string) => string;
}

export function maskMath(src: string): MathMask {
  const store: string[] = [];
  let found = false;

  const pushBlock = (raw: string): string => {
    const clean = normalizeDisplayMath(raw);
    if (!clean) return raw;
    found = true;
    store.push(`<span class="sl-math-block">${escapeHtml(`$$\n${clean}\n$$`)}</span>`);
    return `${MATH_MARK}${store.length - 1}${MATH_MARK}`;
  };

  const pushInline = (raw: string): string => {
    const clean = raw.trim();
    if (!clean) return raw;
    found = true;
    store.push(`<span class="sl-math-inline">${escapeHtml(`$${clean}$`)}</span>`);
    return `${MATH_MARK}${store.length - 1}${MATH_MARK}`;
  };

  const within = (seg: string): string => {
    // 第 1 步：显式块级公式 $$...$$ 与 \[...\]
    let s = seg.replace(
      DISPLAY_DELIM_RE,
      (full, display: string | undefined, bracket: string | undefined, offset: number) => {
        if (offset > 0 && seg[offset - 1] === '\\') return full;
        const inner = display !== undefined ? display : bracket;
        if (typeof inner !== 'string' || !inner.trim()) return full;
        return pushBlock(inner);
      },
    );

    // 第 2 步：裸矩阵/方程环境（支持合并相连等式，避免 = 孤立换行）
    s = protectBareEnvs(s, pushBlock);

    // 第 3 步：行内公式 \(...\) 与 $...$
    s = s.replace(
      INLINE_DELIM_RE,
      (full, paren: string | undefined, inline: string | undefined, offset: number) => {
        if (offset > 0 && s[offset - 1] === '\\') return full;
        const latex = paren !== undefined ? paren : inline;
        if (typeof latex !== 'string') return full;
        const inner = latex.trim();
        if (!inner) return full;
        if (paren === undefined) {
          // 保护货币写法（$5 到 $10）：有边缘空格时仅放行明确含 TeX 命令/上下标的公式
          const hasEdgeSpace = /^\s|\s$/.test(latex);
          const hasTexSyntax = /[\\^_{}]/.test(inner);
          const looksCurrency = /^\s*[\d,.]+\s*$/.test(inner);
          if (looksCurrency && !hasTexSyntax) return full;
          if (hasEdgeSpace && !hasTexSyntax) return full;
        }
        return pushInline(inner);
      },
    );

    return s;
  };

  const masked = (src || '')
    .split(CODE_RE)
    .map((seg, i) => (i % 2 === 0 ? within(seg) : seg))
    .join('');

  return {
    masked,
    found,
    restore: (html: string) =>
      html.replace(new RegExp(`${MATH_MARK}(\\d+)${MATH_MARK}`, 'g'), (_m, i: string) => {
        const v = store[Number(i)];
        return typeof v === 'string' ? v : '';
      }),
  };
}
