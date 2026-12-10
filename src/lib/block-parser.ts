// 块级编辑器数据模型与双向序列化（bodyMarkdown <-> EditorBlock[]）
// 支持可视化块：正文文本段、蓝框、灰引、红警、Callout、折叠块、图片（含尺寸）、代码块、分割线

export type BlockType =
  | 'text'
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
  /** 主内容（text 为 Markdown，组件块为内部正文，code 为代码，image 为图片路径） */
  content: string;
  /** 辅助字段：折叠块标题 / 图片 alt / 代码语言 */
  title?: string;
  /** 图片宽度样式（如 '100%'、'50%'、'320px'，空表示默认原图自适应） */
  width?: string;
}

let seq = 0;
export function nextBlockId(): string {
  seq += 1;
  return `blk_${Date.now().toString(36)}_${seq}`;
}

export const BLOCK_META: Record<BlockType, { label: string; badge: string }> = {
  text: { label: '正文段落', badge: '正文' },
  'blue-box': { label: '蓝色信息框', badge: '蓝框' },
  'quote-box': { label: '灰色引用框', badge: '灰引' },
  'red-box': { label: '红色警告框', badge: '红警' },
  callout: { label: '提示条 (※)', badge: '※ 提示' },
  details: { label: '折叠块', badge: '▾ 折叠' },
  image: { label: '图片', badge: '◩ 图片' },
  code: { label: '代码块', badge: '{ } 代码' },
  hr: { label: '分割线', badge: '— 分割线' },
};

/** 从 Markdown + 站点 HTML 片段解析出块列表（无损往返） */
export function parseBlocksFromMarkdown(md: string): EditorBlock[] {
  const src = (md || '').replace(/\r\n/g, '\n');
  if (!src.trim()) {
    return [{ id: nextBlockId(), type: 'text', content: '' }];
  }

  const lines = src.split('\n');
  const blocks: EditorBlock[] = [];
  let textBuf: string[] = [];

  const flushText = () => {
    const joined = textBuf.join('\n').replace(/^\n+|\n+$/g, '');
    if (joined.length > 0) {
      blocks.push({ id: nextBlockId(), type: 'text', content: joined });
    }
    textBuf = [];
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    // 1. 代码围栏 ```lang ... ```
    const fenceMatch = trimmed.match(/^```([a-zA-Z0-9_-]*)\s*$/);
    if (fenceMatch) {
      const lang = fenceMatch[1] || '';
      let end = i + 1;
      while (end < lines.length && !/^\s*```\s*$/.test(lines[end])) end++;
      if (end < lines.length) {
        flushText();
        blocks.push({
          id: nextBlockId(),
          type: 'code',
          title: lang,
          content: lines.slice(i + 1, end).join('\n'),
        });
        i = end + 1;
        continue;
      }
    }

    // 2. 站点视觉框 <div class="function-box-blue|quote-box-grey|notice-box-red|callout">...</div>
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
          // 去掉自动插入的 2 空格缩进方便直接编辑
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
        blocks.push({ id: nextBlockId(), type, content: inner });
        i = end + 1;
        continue;
      }
    }

    // 3. 折叠块 <details>...</details>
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
        blocks.push({ id: nextBlockId(), type: 'details', title: summary, content: inner });
        i = end + 1;
        continue;
      }
    }

    // 4. 独立图片行 ![alt](src) 或 <img src="..." ...>
    const mdImg = trimmed.match(/^!\[([^\]]*)\]\(([^)\s]+)\)\s*$/);
    if (mdImg) {
      flushText();
      blocks.push({ id: nextBlockId(), type: 'image', title: mdImg[1], content: mdImg[2], width: '' });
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
        blocks.push({ id: nextBlockId(), type: 'image', title: alt, content: src, width });
        i += 1;
        continue;
      }
    }

    // 5. 分割线 ---
    if (/^---+$/.test(trimmed)) {
      flushText();
      blocks.push({ id: nextBlockId(), type: 'hr', content: '---' });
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

/** 将块列表无损序列化回 Markdown + HTML 字符串 */
export function serializeBlocksToMarkdown(blocks: EditorBlock[]): string {
  const parts: string[] = [];
  for (const b of blocks) {
    switch (b.type) {
      case 'text': {
        const t = b.content.replace(/^\n+|\n+$/g, '');
        if (t) parts.push(t);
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
        parts.push(`<div class="${cls}">\n\n${indented}\n\n</div>`);
        break;
      }
      case 'callout': {
        parts.push(`<div class="callout">\n  <span class="icon">※</span>\n  <p>${b.content || ''}</p>\n</div>`);
        break;
      }
      case 'details': {
        const indented = (b.content || '')
          .split('\n')
          .map((l) => (l.trim() ? `    ${l}` : ''))
          .join('\n');
        parts.push(`<details>\n  <summary>${b.title || '标题'}</summary>\n  <div>\n${indented}\n  </div>\n</details>`);
        break;
      }
      case 'code': {
        parts.push(`\`\`\`${b.title || ''}\n${b.content || ''}\n\`\`\``);
        break;
      }
      case 'image': {
        const alt = b.title || '图片';
        const src = (b.content || '').trim();
        if (b.width && b.width.trim()) {
          parts.push(`<img src="${src}" alt="${alt}" style="width: ${b.width.trim()}; max-width: 100%; height: auto;">`);
        } else {
          parts.push(`![${alt}](${src})`);
        }
        break;
      }
      case 'hr': {
        parts.push('---');
        break;
      }
    }
  }
  return parts.join('\n\n');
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
 * 若 k 不存在则原样返回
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
 * 按正文出现顺序重排所有脚注编号（1..N），确保拖动/移动块后序号始终连续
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
  // 保留未被正文引用但已有文字的尾注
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
