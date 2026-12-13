// 数学公式保护（SlyWrite 自持实现，参照 SlyWrite Lite 经验证的防破坏管线）：
// 在 marked.parse 之前把 LaTeX 片段（含多行矩阵、上下标、换行 \\、对齐 &）摘成私用区占位符，
// 渲染完成后再做 HTML 实体转义并原样放回。
// 彻底解决：
// 1) marked 将矩阵换行 \\ 吃成单斜杠 \ 导致 MathJax 红字报错；
// 2) marked 将 a_{11} & a_{12} 中的下划线 _ 解析成 <em> 破坏公式；
// 3) marked 将公式内/旁的 === 或 --- 误判为 Setext <h1>/<h2>；
// 4) 公式内的 < > & 被 HTML 解析器截断。

const MATH_MARK = '\uE002';

/** 代码区：围栏（``` / ~~~）与行内反引号；其中的 $ 不是公式，原样留给 marked */
const CODE_RE =
  /(^ {0,3}`{3,}[^\n]*\n[\s\S]*?^ {0,3}`{3,}[ \t]*$|^ {0,3}~{3,}[^\n]*\n[\s\S]*?^ {0,3}~{3,}[ \t]*$|`{3}[^`\n]+?`{3}|`{2}[^`\n]+?`{2}|`[^`\n]+?`)/gm;

/** 支持常见裸 LaTeX 矩阵/方程环境（即使未手写 $$ 包裹也能安全保护） */
const ENV_NAMES =
  'pmatrix|bmatrix|Bmatrix|vmatrix|Vmatrix|matrix|smallmatrix|cases|dcases|aligned|align\\*?|equation\\*?|gather\\*?|gathered|split|array';

/**
 * 公式匹配顺序：先匹配多行块级公式（$$...$$、\[...\]、裸 \begin{...}...\end{...}），
 * 再匹配行内公式（\(...\)、$...$），防止独立公式被行内规则切碎。
 */
const MATH_RE = new RegExp(
  `\\$\\$([\\s\\S]+?)\\$\\$|\\\\\\[([\\s\\S]+?)\\\\\\]|(\\\\begin\\{(?:${ENV_NAMES})\\}[\\s\\S]*?\\\\end\\{(?:${ENV_NAMES})\\})|\\\\\\(([\\s\\S]+?)\\\\\\)|\\$([^$\\n]+?)\\$`,
  'g',
);

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export interface MathMask {
  masked: string;
  found: boolean;
  restore: (html: string) => string;
}

export function maskMath(src: string): MathMask {
  const store: string[] = [];
  let found = false;

  const within = (seg: string): string =>
    seg.replace(
      MATH_RE,
      (
        full: string,
        display: string | undefined,
        bracket: string | undefined,
        bareEnv: string | undefined,
        paren: string | undefined,
        inline: string | undefined,
        offset: number,
      ) => {
        if (offset > 0 && seg[offset - 1] === '\\') return full;
        const block = display !== undefined || bracket !== undefined || bareEnv !== undefined;
        const latex =
          display !== undefined
            ? display
            : bracket !== undefined
              ? bracket
              : bareEnv !== undefined
                ? bareEnv
                : paren !== undefined
                  ? paren
                  : inline;
        if (typeof latex !== 'string') return full;
        const inner = latex.trim();
        if (!inner || (!block && /^\s|\s$/.test(latex))) return full;
        const text = escapeHtml(block ? `$$\n${inner}\n$$` : `$${inner}$`);
        const cls = block ? 'sl-math-block' : 'sl-math-inline';
        found = true;
        store.push(`<span class="${cls}">${text}</span>`);
        return `${MATH_MARK}${store.length - 1}${MATH_MARK}`;
      },
    );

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
