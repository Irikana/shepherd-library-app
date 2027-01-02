// 块级编辑器数据模型与双向序列化（bodyMarkdown <-> EditorBlock[]）
// 支持：正文段落、标题块（H1–H6）、独立公式块（$$...$$）、蓝框、灰引、红警、Callout、折叠块、图片（含尺寸）、代码块、分割线
// 支持：正文块按光标/段落拆分、与上块合并、行内附着脚注切分/拖移/动态重排、实时标题自动编号计算

export type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

export type BlockType =
  | 'text'
  | 'heading'
  | 'math'
  | 'blue-box'
  | 'quote-box'
  | 'red-box'
  | 'callout'
  | 'details'
  | 'image'
  | 'code'
  | 'hr';

export interface EditorBlock {
  id: string;
  type: BlockType;
  /** 主内容（text 为 Markdown，heading 为标题文本，math 为 LaTeX 源码，组件块为内部正文，code 为代码，image 为图片路径） */
  content: string;
  /** 辅助字段：折叠块标题 / 图片 alt / 代码语言 */
  title?: string;
  /** 标题级别（仅 heading 块，1–6） */
  level?: HeadingLevel;
  /** 图片宽度样式（如 '100%'、'50%'、'320px'，空表示默认原图自适应） */
  width?: string;
  /** 该块关联的录音时长（秒），用于块级录音时长识别与自动累加 */
  recordingSec?: number;
}

/** 汇总所有块携带的录音时长（秒） */
export function sumBlocksRecordingSeconds(blocks: EditorBlock[]): number {
  let sum = 0;
  for (const b of blocks) {
    if (b.recordingSec && b.recordingSec > 0) {
      sum += Math.round(b.recordingSec);
    }
  }
  return sum;
}

let seq = 0;
export function nextBlockId(): string {
  seq += 1;
  return `blk_${Date.now().toString(36)}_${seq}`;
}

export const BLOCK_META: Record<BlockType, { label: string; badge: string }> = {
  text: { label: '正文段落', badge: '正文' },
  heading: { label: '标题', badge: 'H 标题' },
  math: { label: '数学公式', badge: '$$ 公式' },
  'blue-box': { label: '蓝色信息框', badge: '蓝框' },
  'quote-box': { label: '灰色引用框', badge: '灰引' },
  'red-box': { label: '红色警告框', badge: '红警' },
  callout: { label: '提示条 (※)', badge: '※ 提示' },
  details: { label: '折叠块', badge: '▾ 折叠' },
  image: { label: '图片', badge: '◩ 图片' },
  code: { label: '代码块', badge: '{ } 代码' },
  hr: { label: '分割线', badge: '— 分割线' },
};

const BARE_ENV_START =
  /^\\begin\{(pmatrix|bmatrix|Bmatrix|vmatrix|Vmatrix|matrix|smallmatrix|cases|dcases|aligned|align\*?|equation\*?|gather\*?|gathered|split|array)\}/;

/** 从 Markdown + 站点 HTML 片段解析出块列表（无损往返） */
export function parseBlocksFromMarkdown(md: string): EditorBlock[] {
  const src = (md || '').replace(/\r\n/g, '\n');
  if (!src.trim()) {
    return [{ id: nextBlockId(), type: 'text', content: '' }];
  }

  const lines = src.split('\n');
  const blocks: EditorBlock[] = [];
  let textBuf: string[] = [];
  let pendingRecSec: number | undefined;

  const pushBlock = (blk: EditorBlock) => {
    if (pendingRecSec && pendingRecSec > 0) {
      blk.recordingSec = pendingRecSec;
      pendingRecSec = undefined;
    }
    blocks.push(blk);
  };

  const flushText = () => {
    const joined = textBuf.join('\n').replace(/^\n+|\n+$/g, '');
    if (joined.length > 0) {
      pushBlock({ id: nextBlockId(), type: 'text', content: joined });
    }
    textBuf = [];
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    // 0. 显式正文块分隔标记 <!-- sl-block --> 与块级录音时长标记 <!-- sl-rec:N -->
    if (/^<!--\s*sl-block\s*-->$/i.test(trimmed)) {
      flushText();
      i += 1;
      continue;
    }
    const recMatch = trimmed.match(/^<!--\s*sl-rec:(\d+)\s*-->$/i);
    if (recMatch) {
      flushText();
      const sec = parseInt(recMatch[1], 10);
      if (sec > 0) {
        pendingRecSec = (pendingRecSec ?? 0) + sec;
      }
      i += 1;
      continue;
    }

    // 1. 代码围栏 ```lang ... ```
    const fenceMatch = trimmed.match(/^```([a-zA-Z0-9_-]*)\s*$/);
    if (fenceMatch) {
      const lang = fenceMatch[1] || '';
      let end = i + 1;
      while (end < lines.length && !/^\s*```\s*$/.test(lines[end])) end++;
      if (end < lines.length) {
        flushText();
        pushBlock({
          id: nextBlockId(),
          type: 'code',
          title: lang,
          content: lines.slice(i + 1, end).join('\n'),
        });
        i = end + 1;
        continue;
      }
    }

    // 2. 独立数学公式块 $$...$$（单行或任意多行，兼容 $$ 与内容同行）
    if (trimmed.startsWith('$$')) {
      const single = trimmed.match(/^\$\$(.+)\$\$$/);
      if (single) {
        flushText();
        pushBlock({ id: nextBlockId(), type: 'math', content: single[1].trim() });
        i += 1;
        continue;
      }
      let end = i + 1;
      while (end < lines.length && !lines[end].trim().endsWith('$$')) end++;
      if (end < lines.length) {
        flushText();
        const firstPart = trimmed.slice(2).trim();
        const midLines = lines.slice(i + 1, end);
        const lastRaw = lines[end].trim();
        const lastPart = lastRaw.slice(0, lastRaw.length - 2).trim();
        const combined = [firstPart, ...midLines, lastPart].filter((x, idx, arr) => {
          if (idx === 0 || idx === arr.length - 1) return x.length > 0;
          return true;
        });
        pushBlock({
          id: nextBlockId(),
          type: 'math',
          content: combined.join('\n').trim(),
        });
        i = end + 1;
        continue;
      }
    }

    // 2b. 裸 LaTeX 矩阵/方程块 \begin{pmatrix}...\end{pmatrix}（支持同公式多矩阵连写）
    const envM = trimmed.match(BARE_ENV_START);
    if (envM) {
      let end = i;
      let balance = 0;
      const countTokens = (ln: string) => {
        const opens = ln.match(/\\begin\{(?:pmatrix|bmatrix|Bmatrix|vmatrix|Vmatrix|matrix|smallmatrix|cases|dcases|aligned|align\*?|equation\*?|gather\*?|gathered|split|array)\}/g) || [];
        const closes = ln.match(/\\end\{(?:pmatrix|bmatrix|Bmatrix|vmatrix|Vmatrix|matrix|smallmatrix|cases|dcases|aligned|align\*?|equation\*?|gather\*?|gathered|split|array)\}/g) || [];
        return opens.length - closes.length;
      };
      while (end < lines.length) {
        balance += countTokens(lines[end]);
        if (balance <= 0) {
          // 若紧接下一行仍是连续等式（如 = f(\begin{...})），继续并入同一公式块
          const nextLn = end + 1 < lines.length ? lines[end + 1].trim() : '';
          if (nextLn && /^[=+\-*\\]/.test(nextLn) && !/[\u4e00-\u9fff]/.test(nextLn)) {
            end += 1;
            continue;
          }
          break;
        }
        end += 1;
      }
      if (balance <= 0 && end < lines.length) {
        flushText();
        pushBlock({
          id: nextBlockId(),
          type: 'math',
          content: lines.slice(i, end + 1).join('\n').trim(),
        });
        i = end + 1;
        continue;
      }
    }

    // 3. ATX 标题行（H1–H6）
    const headingM = line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (headingM) {
      flushText();
      const lv = Math.max(1, Math.min(6, headingM[1].length)) as HeadingLevel;
      pushBlock({
        id: nextBlockId(),
        type: 'heading',
        level: lv,
        content: headingM[2].trim(),
      });
      i += 1;
      continue;
    }

    // 4. 站点视觉框 <div class="function-box-blue|quote-box-grey|notice-box-red|callout">...</div>
    const boxMatch = trimmed.match(
      /^<div\s+class="(function-box-blue|quote-box-grey|notice-box-red|callout)">\s*$/i,
    );
    if (boxMatch) {
      const cls = boxMatch[1];
      let end = i + 1;
      let depth = 1;
      while (end < lines.length && depth > 0) {
        if (/<div\b/i.test(lines[end])) depth += (lines[end].match(/<div\b/gi) || []).length;
        if (/<\/div>/i.test(lines[end])) depth -= (lines[end].match(/<\/div>/gi) || []).length;
        if (depth > 0) end++;
      }
      if (depth === 0 && end < lines.length) {
        flushText();
        let inner = lines.slice(i + 1, end).join('\n').trim();
        if (cls === 'callout') {
          inner = inner
            .replace(/<span\b[^>]*class=["'][^"']*\bicon\b[^"']*["'][^>]*>[\s\S]*?<\/span>/gi, '')
            .replace(/^\s*<p>([\s\S]*?)<\/p>\s*$/i, '$1')
            .trim();
        } else {
          inner = inner
            .split('\n')
            .map((l) => l.replace(/^  /, ''))
            .join('\n')
            .trim();
        }
        const type: BlockType =
          cls === 'function-box-blue'
            ? 'blue-box'
            : cls === 'quote-box-grey'
              ? 'quote-box'
              : cls === 'notice-box-red'
                ? 'red-box'
                : 'callout';
        pushBlock({ id: nextBlockId(), type, content: inner });
        i = end + 1;
        continue;
      }
    }

    // 5. 折叠块 <details>...</details>
    if (/^<details>\s*$/i.test(trimmed)) {
      let end = i + 1;
      while (end < lines.length && !/<\/details>/i.test(lines[end])) end++;
      if (end < lines.length) {
        flushText();
        const chunk = lines.slice(i + 1, end).join('\n');
        const sumM = chunk.match(/<summary>([\s\S]*?)<\/summary>/i);
        const divM = chunk.match(/<div>([\s\S]*?)<\/div>/i);
        const summary = sumM ? sumM[1].trim() : '标题';
        const inner = (divM ? divM[1] : chunk.replace(/<summary>[\s\S]*?<\/summary>/i, ''))
          .split('\n')
          .map((l) => l.replace(/^    /, '').replace(/^  /, ''))
          .join('\n')
          .trim();
        pushBlock({ id: nextBlockId(), type: 'details', title: summary, content: inner });
        i = end + 1;
        continue;
      }
    }

    // 6. 独立图片行 ![alt](src) 或 <img src="..." ...>
    const mdImg = trimmed.match(/^!\[([^\]]*)\]\(([^)\s]+)\)\s*$/);
    if (mdImg) {
      flushText();
      pushBlock({ id: nextBlockId(), type: 'image', title: mdImg[1], content: mdImg[2], width: '' });
      i += 1;
      continue;
    }
    const htmlImg = trimmed.match(/^<img\b([^>]*)>\s*$/i);
    if (htmlImg) {
      const attrs = htmlImg[1];
      const src = attrs.match(/src=["']([^"']+)["']/i)?.[1] ?? '';
      const alt = attrs.match(/alt=["']([^"']*)["']/i)?.[1] ?? '';
      const width = attrs.match(/width\s*:\s*([^;"']+)/i)?.[1]?.trim() ?? '';
      if (src) {
        flushText();
        pushBlock({ id: nextBlockId(), type: 'image', title: alt, content: src, width });
        i += 1;
        continue;
      }
    }

    // 7. 分割线 ---
    if (/^---+$/.test(trimmed)) {
      flushText();
      pushBlock({ id: nextBlockId(), type: 'hr', content: '---' });
      i += 1;
      continue;
    }

    textBuf.push(line);
    i += 1;
  }

  flushText();
  if (!blocks.length) {
    blocks.push({ id: nextBlockId(), type: 'text', content: '' });
  }
  return blocks;
}

/** 将块列表无损序列化回 Markdown + HTML 字符串（保留相邻正文块边界与块级录音时长标记） */
export function serializeBlocksToMarkdown(blocks: EditorBlock[]): string {
  const parts: string[] = [];
  let prevEmittedType: BlockType | null = null;
  for (const b of blocks) {
    let chunk = '';
    switch (b.type) {
      case 'text': {
        const t = b.content.replace(/^\n+|\n+$/g, '');
        if (t) chunk = t;
        break;
      }
      case 'heading': {
        const lv = Math.max(1, Math.min(6, b.level ?? 2));
        const t = (b.content || '').replace(/\r?\n/g, ' ').trim();
        if (t) chunk = `${'#'.repeat(lv)} ${t}`;
        break;
      }
      case 'math': {
        const inner = (b.content || '').trim();
        chunk = `$$\n${inner}\n$$`;
        break;
      }
      case 'blue-box':
      case 'quote-box':
      case 'red-box': {
        const cls =
          b.type === 'blue-box'
            ? 'function-box-blue'
            : b.type === 'quote-box'
              ? 'quote-box-grey'
              : 'notice-box-red';
        const indented = (b.content || '')
          .split('\n')
          .map((l) => (l.trim() ? `  ${l}` : ''))
          .join('\n');
        chunk = `<div class="${cls}">\n\n${indented}\n\n</div>`;
        break;
      }
      case 'callout': {
        chunk = `<div class="callout">\n  <span class="icon">※</span>\n  <p>${b.content || ''}</p>\n</div>`;
        break;
      }
      case 'details': {
        const indented = (b.content || '')
          .split('\n')
          .map((l) => (l.trim() ? `  ${l}` : ''))
          .join('\n');
        chunk = `<details>\n  <summary>${b.title || '标题'}</summary>\n  <div>\n\n${indented}\n\n  </div>\n</details>`;
        break;
      }
      case 'code': {
        chunk = `\`\`\`${b.title || ''}\n${b.content || ''}\n\`\`\``;
        break;
      }
      case 'image': {
        const alt = b.title || '图片';
        const src = (b.content || '').trim();
        if (b.width && b.width.trim()) {
          chunk = `<img src="${src}" alt="${alt}" style="width: ${b.width.trim()}; max-width: 100%; height: auto;">`;
        } else {
          chunk = `![${alt}](${src})`;
        }
        break;
      }
      case 'hr': {
        chunk = '---';
        break;
      }
    }
    if (!chunk) continue;
    // 相邻正文块写入轻量注释分隔符，下次重新打开/编辑时保持各自独立，不再自动合并
    if (b.type === 'text' && prevEmittedType === 'text') {
      parts.push('<!-- sl-block -->');
    }
    const recPrefix = b.recordingSec && b.recordingSec > 0 ? `<!-- sl-rec:${Math.round(b.recordingSec)} -->\n` : '';
    parts.push(`${recPrefix}${chunk}`);
    prevEmittedType = b.type;
  }
  return parts.join('\n\n');
}

/** 计算每个标题块的实时自动数字序号（与站点 TOC.init() 规则 100% 一致） */
export function computeHeadingNumbers(blocks: EditorBlock[]): Record<string, string> {
  const headings = blocks.filter((b) => b.type === 'heading');
  if (!headings.length) return {};
  const minLevel = headings.reduce((min, h) => Math.min(min, h.level ?? 2), 6);
  const counters = [0, 0, 0, 0, 0, 0];
  const map: Record<string, string> = {};
  const explicitRe = /^\s*(?:\d+(?:\.\d+)*[.、:：\s]|[一二三四五六七八九十百]+[、.．\s])/;
  for (const h of headings) {
    const depth = Math.max(0, Math.min(5, (h.level ?? 2) - minLevel));
    counters[depth] += 1;
    for (let c = depth + 1; c < 6; c++) counters[c] = 0;
    if (explicitRe.test(h.content || '')) continue;
    const parts = counters.slice(0, depth + 1);
    map[h.id] = depth === 0 ? `${parts[0]}.` : parts.join('.');
  }
  return map;
}

// ── 正文块拆分与合并 ─────────────────────────────────────────

/**
 * 在指定字符偏移处将一个正文块拆成两个独立正文块（自动避开 [^n] 标记内部）
 * 若未提供有效偏移（或位于开头/结尾），智能回退至最近的空行或中点换行处拆分
 */
export function splitTextBlockAtOffset(
  blocks: EditorBlock[],
  blockId: string,
  rawOffset?: number,
): EditorBlock[] {
  const idx = blocks.findIndex((b) => b.id === blockId);
  if (idx < 0 || blocks[idx].type !== 'text') return blocks;
  const text = blocks[idx].content;
  if (!text.trim() || text.trim().length < 2) return blocks;

  let cut = typeof rawOffset === 'number' ? rawOffset : -1;
  // 若切点落在 [^n] 内部，顺延到标记结束处
  const fnRe = /\[\^\d+\]/g;
  let m: RegExpExecArray | null;
  while ((m = fnRe.exec(text)) !== null) {
    if (cut > m.index && cut < m.index + m[0].length) {
      cut = m.index + m[0].length;
    }
  }

  if (cut <= 0 || cut >= text.length) {
    // 回退：优先找靠近中点的双换行，其次找单换行，最后找中点句号或直接中点切分
    const mid = Math.floor(text.length / 2);
    const blankIdx = text.indexOf('\n\n', Math.max(0, mid - Math.floor(text.length / 3)));
    if (blankIdx > 0 && blankIdx < text.length - 2) {
      cut = blankIdx;
    } else {
      const nlIdx = text.indexOf('\n', mid);
      const prevNl = text.lastIndexOf('\n', mid);
      if (nlIdx > 0 && nlIdx < text.length - 1) cut = nlIdx;
      else if (prevNl > 0) cut = prevNl;
      else {
        const punc = text.indexOf('。', Math.max(0, mid - 20));
        cut = punc > 0 && punc < text.length - 1 ? punc + 1 : mid;
      }
    }
  }

  const left = text.slice(0, cut).trimEnd();
  const right = text.slice(cut).trimStart();
  if (!left || !right) return blocks;

  const next = [...blocks];
  next.splice(
    idx,
    1,
    { ...blocks[idx], content: left },
    { id: nextBlockId(), type: 'text', content: right },
  );
  return next;
}

/**
 * 按空行（\n\n）把一个长正文块全部拆分为多个独立块；
 * 若其中包含 # 标题、$$ 公式或 HTML 视觉块，也一并识别成对应专用块
 */
export function splitTextBlockByParagraphs(blocks: EditorBlock[], blockId: string): EditorBlock[] {
  const idx = blocks.findIndex((b) => b.id === blockId);
  if (idx < 0 || blocks[idx].type !== 'text') return blocks;
  const text = blocks[idx].content.replace(/\r\n/g, '\n').trim();
  if (!text) return blocks;

  // 先过一遍块解析（识别粘贴进来的标题/公式/框），再对解析出的 text 块按空行切段
  const initialParsed = parseBlocksFromMarkdown(text);
  const expanded: EditorBlock[] = [];
  for (const blk of initialParsed) {
    if (blk.type !== 'text') {
      expanded.push(blk);
      continue;
    }
    const paras = blk.content
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (paras.length <= 1) {
      // 没有空行时按单换行拆行段
      const lines = blk.content
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.length > 1) {
        for (const l of lines) expanded.push({ id: nextBlockId(), type: 'text', content: l });
      } else {
        expanded.push(blk);
      }
    } else {
      for (const p of paras) expanded.push({ id: nextBlockId(), type: 'text', content: p });
    }
  }

  if (expanded.length <= 1 && expanded[0]?.type === 'text') return blocks;
  if (blocks[idx].recordingSec && blocks[idx].recordingSec! > 0 && expanded.length > 0) {
    expanded[0] = {
      ...expanded[0],
      recordingSec: (expanded[0].recordingSec ?? 0) + blocks[idx].recordingSec!,
    };
  }
  const next = [...blocks];
  next.splice(idx, 1, ...expanded);
  return next;
}

/** 将当前正文块合并到上一个正文块中（若两块均含录音时长则自动相加） */
export function mergeTextBlockWithPrev(blocks: EditorBlock[], blockId: string): EditorBlock[] {
  const idx = blocks.findIndex((b) => b.id === blockId);
  if (idx <= 0) return blocks;
  if (blocks[idx].type !== 'text' || blocks[idx - 1].type !== 'text') return blocks;
  const merged = [blocks[idx - 1].content.trimEnd(), blocks[idx].content.trimStart()]
    .filter(Boolean)
    .join('\n\n');
  const combinedRec = (blocks[idx - 1].recordingSec ?? 0) + (blocks[idx].recordingSec ?? 0);
  const next = [...blocks];
  next.splice(idx - 1, 2, {
    ...blocks[idx - 1],
    content: merged,
    recordingSec: combinedRec > 0 ? combinedRec : undefined,
  });
  return next;
}

// ── 行内附着脚注段解析、拖移与动态重排 ─────────────────────────

export type InlineFootnoteSegment =
  | { kind: 'text'; text: string; start: number; end: number }
  | { kind: 'fn'; num: number; start: number; end: number };

/** 将正文内容切分为「文本段 + 附着脚注小块」交替序列（供可视化内联附着视图使用，用户无需看见/手敲 [^n]） */
export function parseInlineFootnoteSegments(content: string): InlineFootnoteSegment[] {
  const src = content || '';
  const segs: InlineFootnoteSegment[] = [];
  const re = /\[\^(\d+)\]/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    if (m.index > last || segs.length === 0) {
      segs.push({ kind: 'text', text: src.slice(last, m.index), start: last, end: m.index });
    }
    segs.push({
      kind: 'fn',
      num: parseInt(m[1], 10),
      start: m.index,
      end: m.index + m[0].length,
    });
    last = m.index + m[0].length;
  }
  segs.push({ kind: 'text', text: src.slice(last), start: last, end: src.length });
  return segs;
}

/** 去除特定 [^fnNum] 后的纯文本及原位置（用于拖动附着脚注时实时定位与预览） */
export function stripFootnoteMarker(
  content: string,
  fnNum: number,
): { stripped: string; currentPos: number } {
  const marker = `[^${fnNum}]`;
  const idx = (content || '').indexOf(marker);
  if (idx < 0) return { stripped: content || '', currentPos: (content || '').length };
  return {
    stripped: content.slice(0, idx) + content.slice(idx + marker.length),
    currentPos: idx,
  };
}

/**
 * 将块内附着的脚注 [^fnNum] 移动到目标字符位置（自动避开其他 [^m] 标记内部）
 */
export function moveFootnoteWithinContent(
  content: string,
  fnNum: number,
  targetPos: number,
): string {
  const { stripped } = stripFootnoteMarker(content, fnNum);
  let pos = Math.max(0, Math.min(stripped.length, Math.round(targetPos)));
  // 避免落到另一个 [^m] 标记中间
  const otherRe = /\[\^\d+\]/g;
  let m: RegExpExecArray | null;
  while ((m = otherRe.exec(stripped)) !== null) {
    if (pos > m.index && pos < m.index + m[0].length) {
      pos = pos - m.index < m[0].length / 2 ? m.index : m.index + m[0].length;
    }
  }
  return stripped.slice(0, pos) + `[^${fnNum}]` + stripped.slice(pos);
}

/** 提取正文里出现的所有 [^n] 编号（按出现顺序去重） */
export function extractFootnoteRefsInOrder(md: string): number[] {
  const seen = new Set<number>();
  const order: number[] = [];
  const re = /\[\^(\d+)\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(md || '')) !== null) {
    const n = parseInt(m[1], 10);
    if (!seen.has(n)) {
      seen.add(n);
      order.push(n);
    }
  }
  return order;
}

/**
 * 删除第 k 个脚注并动态重排正文里大于 k 的 [^n] 序号
 */
export function removeFootnoteAndRenumber(
  bodyMarkdown: string,
  footnotes: string[],
  removeIndex1Based: number,
): { bodyMarkdown: string; footnotes: string[] } {
  const nextNotes = [...footnotes];
  if (removeIndex1Based >= 1 && removeIndex1Based <= nextNotes.length) {
    nextNotes.splice(removeIndex1Based - 1, 1);
  }
  const nextBody = (bodyMarkdown || '').replace(/\[\^(\d+)\]/g, (full, numStr: string) => {
    const n = parseInt(numStr, 10);
    if (n === removeIndex1Based) return '';
    if (n > removeIndex1Based) return `[^${n - 1}]`;
    return full;
  });
  return { bodyMarkdown: nextBody, footnotes: nextNotes };
}

/**
 * 按正文出现顺序重排所有脚注编号（1..N），确保拖动块或拖动脚注后序号始终严格递增无断层
 */
export function normalizeFootnoteOrder(
  bodyMarkdown: string,
  footnotes: string[],
): { bodyMarkdown: string; footnotes: string[] } {
  const order = extractFootnoteRefsInOrder(bodyMarkdown);
  if (!order.length) return { bodyMarkdown, footnotes };
  const map = new Map<number, number>();
  const nextNotes: string[] = [];
  order.forEach((oldNum, idx) => {
    const newNum = idx + 1;
    map.set(oldNum, newNum);
    nextNotes.push(footnotes[oldNum - 1] ?? '');
  });
  footnotes.forEach((fn, idx) => {
    const oldNum = idx + 1;
    if (!map.has(oldNum) && fn.trim()) {
      nextNotes.push(fn);
    }
  });
  const nextBody = (bodyMarkdown || '').replace(/\[\^(\d+)\]/g, (full, numStr: string) => {
    const mapped = map.get(parseInt(numStr, 10));
    return mapped ? `[^${mapped}]` : full;
  });
  return { bodyMarkdown: nextBody, footnotes: nextNotes };
}
