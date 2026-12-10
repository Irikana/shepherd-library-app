// Markdown 正文编辑器（任务 5/6/7）
// - 支持「块编辑（方案 A：图形化可交互组件块 + 可交互脚注胶囊）」与「纯文本」双模式无缝切换
// - 作者实写字数统计：排除 HTML/Markdown 语法外壳、未修改占位符与 [^n] 脚注标记；计入功能块与脚注内实写文字
// - 锁定/解锁滚动位置跟进：编辑态外层 ScrollView 与锁定态 ReadOnlyText 双向同步偏移 y
// - 资产与图片索引弹窗：浏览仓库目录 / 上传新图片 / 调整显示宽度后一键插入
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Image,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { FONT, SPACING, useTheme, type Palette } from '../theme';
import { buildSectionScaffold } from '../templates/knowledge-entry';
import { ReadOnlyText } from './ReadOnlyText';
import { AssetPickerModal, type AssetPickResult } from './AssetPickerModal';
import { useTemplatesStore } from '../store/templates-store';
import { SITE_BASE_URL } from '../lib/config';
import { countAuthorWords } from '../lib/word-count';
import {
  BLOCK_META,
  extractFootnoteRefsInOrder,
  nextBlockId,
  normalizeFootnoteOrder,
  parseBlocksFromMarkdown,
  removeFootnoteAndRenumber,
  serializeBlocksToMarkdown,
  type BlockType,
  type EditorBlock,
} from '../lib/block-parser';
import type { EntryType } from '../types';

interface InsertAction {
  label: string;
  display?: string;
  /** 若设置，在「块编辑」模式下直接插入独立图形化块；否则插入行内 Markdown 到当前文本块 */
  blockType?: BlockType;
  insert: (before: string, selStart: number, selEnd: number) => { text: string; cursor: number };
}

function snippetAction(label: string, snippet: string, display?: string, blockType?: BlockType): InsertAction {
  return {
    label,
    display: display || label,
    blockType,
    insert: (b, s, e) => {
      const caret = snippet.indexOf('§');
      const clean = snippet.replace('§', '');
      const text = b.slice(0, s) + clean + b.slice(e);
      return { text, cursor: caret >= 0 ? s + caret : s + clean.length };
    },
  };
}

const CODE_BLOCK = '```js\n§\n```';
const TABLE = '| 表头1 | 表头2 |\n| --- | --- |\n| §内容 | 内容 |';
const CALLOUT = '<div class="callout">\n  <span class="icon">※</span>\n  <p>§提示内容</p>\n</div>';

const LIBRARY_ACTIONS: InsertAction[] = [
  { label: 'H2', display: 'H2', insert: (b, s) => ({ text: b.slice(0, s) + '## ' + b.slice(s), cursor: s + 3 }) },
  { label: 'H3', display: 'H3', insert: (b, s) => ({ text: b.slice(0, s) + '### ' + b.slice(s), cursor: s + 4 }) },
  {
    label: '加粗',
    display: 'B',
    insert: (b, s, e) => {
      const sel = b.slice(s, e) || '加粗';
      const text = b.slice(0, s) + `**${sel}**` + b.slice(e);
      return { text, cursor: s + 2 + sel.length };
    },
  },
  {
    label: '斜体',
    display: 'I',
    insert: (b, s, e) => {
      const sel = b.slice(s, e) || '斜体';
      const text = b.slice(0, s) + `*${sel}*` + b.slice(e);
      return { text, cursor: s + 1 + sel.length };
    },
  },
  {
    label: '删除线',
    display: 'S',
    insert: (b, s, e) => {
      const sel = b.slice(s, e) || '删除';
      const text = b.slice(0, s) + `~~${sel}~~` + b.slice(e);
      return { text, cursor: s + 2 + sel.length };
    },
  },
  {
    label: '行内代码',
    display: '</>',
    insert: (b, s, e) => {
      const sel = b.slice(s, e) || 'code';
      const text = b.slice(0, s) + '`' + sel + '`' + b.slice(e);
      return { text, cursor: s + 1 + sel.length };
    },
  },
  { label: '代码块', display: '{ }', blockType: 'code', insert: (b, s) => snippetAction('代码块', CODE_BLOCK, '{ }').insert(b, s, s) },
  { label: '链接', display: '☍', insert: (b, s) => ({ text: b.slice(0, s) + '[文字](https://)' + b.slice(s), cursor: s + 9 }) },
  { label: '引用', display: '”', insert: (b, s) => ({ text: b.slice(0, s) + '> ' + b.slice(s), cursor: s + 2 }) },
  { label: '列表', display: '• -', insert: (b, s) => ({ text: b.slice(0, s) + '- ' + b.slice(s), cursor: s + 2 }) },
  { label: '有序', display: '1.', insert: (b, s) => ({ text: b.slice(0, s) + '1. ' + b.slice(s), cursor: s + 3 }) },
  { label: '表格', display: '⊞', insert: (b, s) => snippetAction('表格', TABLE, '⊞').insert(b, s, s) },
  { label: '分割线', display: '—', blockType: 'hr', insert: (b, s) => ({ text: b.slice(0, s) + '\n---\n' + b.slice(s), cursor: s + 5 }) },
  { label: '换行', display: '↵', insert: (b, s) => ({ text: b.slice(0, s) + '<br>' + b.slice(s), cursor: s + 4 }) },
  {
    label: '蓝框',
    display: '■ 蓝框',
    blockType: 'blue-box',
    insert: (b, s) => snippetAction('蓝框', '<div class="function-box-blue">\n\n  §内容\n\n</div>').insert(b, s, s),
  },
  {
    label: '灰引',
    display: '■ 灰引',
    blockType: 'quote-box',
    insert: (b, s) => snippetAction('灰引', '<div class="quote-box-grey">\n\n  §引用或参考内容\n\n</div>').insert(b, s, s),
  },
  {
    label: '红警',
    display: '▲ 红警',
    blockType: 'red-box',
    insert: (b, s) => snippetAction('红警', '<div class="notice-box-red">\n\n  §警告内容（请谨慎使用）\n\n</div>').insert(b, s, s),
  },
  {
    label: 'Callout',
    display: '※ 提示',
    blockType: 'callout',
    insert: (b, s) => snippetAction('Callout', CALLOUT, '※ 提示').insert(b, s, s),
  },
  {
    label: '折叠块',
    display: '▾ 折叠',
    blockType: 'details',
    insert: (b, s) =>
      snippetAction('折叠块', '<details>\n  <summary>标题</summary>\n  <div>\n    §\n  </div>\n</details>').insert(b, s, s),
  },
  {
    label: '行内公式',
    display: '$x$',
    insert: (b, s, e) => {
      const sel = b.slice(s, e) || '公式';
      const text = b.slice(0, s) + `$${sel}$` + b.slice(e);
      return { text, cursor: s + 1 + sel.length };
    },
  },
  {
    label: '独立公式',
    display: '$$',
    insert: (b, s, e) => {
      const sel = b.slice(s, e) || '公式';
      const text = b.slice(0, s) + `$$\n${sel}\n$$` + b.slice(e);
      return { text, cursor: s + 3 + sel.length };
    },
  },
];

const SECTION_ACTION: InsertAction = {
  label: '插入分节',
  display: '§ 分节',
  insert: (b, s, e) => {
    const scaffold = buildSectionScaffold(b);
    if (!scaffold) {
      return { text: b.slice(0, s) + '## ' + b.slice(s), cursor: s + 3 };
    }
    const head = b.slice(0, e).trimEnd();
    const tail = b.slice(e);
    const joined = head ? `${head}\n\n${scaffold}` : scaffold;
    const caret = joined.indexOf('§');
    const clean = caret >= 0 ? joined.replace('§', '') : joined;
    return { text: clean + tail, cursor: caret >= 0 ? caret : clean.length };
  },
};

const KNOWLEDGE_LABELS = new Set([
  'H3', '加粗', '斜体', '删除线', '行内代码', '代码块', '链接', '引用', '列表', '有序',
  '蓝框', '灰引', '表格', '分割线', '换行', '行内公式', '独立公式',
]);

const KNOWLEDGE_ACTIONS: InsertAction[] = [
  SECTION_ACTION,
  ...LIBRARY_ACTIONS.filter((a) => KNOWLEDGE_LABELS.has(a.label)),
];

const SYMBOL_GROUPS: { title: string; items: { label: string; insert: string }[] }[] = [
  {
    title: '希腊字母',
    items: [
      { label: 'α \\alpha', insert: '\\alpha ' },
      { label: 'β \\beta', insert: '\\beta ' },
      { label: 'γ \\gamma', insert: '\\gamma ' },
      { label: 'δ \\delta', insert: '\\delta ' },
      { label: 'ε \\epsilon', insert: '\\epsilon ' },
      { label: 'θ \\theta', insert: '\\theta ' },
      { label: 'λ \\lambda', insert: '\\lambda ' },
      { label: 'μ \\mu', insert: '\\mu ' },
      { label: 'π \\pi', insert: '\\pi ' },
      { label: 'ρ \\rho', insert: '\\rho ' },
      { label: 'σ \\sigma', insert: '\\sigma ' },
      { label: 'φ \\phi', insert: '\\phi ' },
      { label: 'ω \\omega', insert: '\\omega ' },
      { label: 'Δ \\Delta', insert: '\\Delta ' },
      { label: 'Σ \\Sigma', insert: '\\Sigma ' },
      { label: 'Ω \\Omega', insert: '\\Omega ' },
    ],
  },
  {
    title: '运算符',
    items: [
      { label: '± \\pm', insert: '\\pm ' },
      { label: '× \\times', insert: '\\times ' },
      { label: '÷ \\div', insert: '\\div ' },
      { label: '≤ \\leq', insert: '\\leq ' },
      { label: '≥ \\geq', insert: '\\geq ' },
      { label: '≠ \\neq', insert: '\\neq ' },
      { label: '≈ \\approx', insert: '\\approx ' },
      { label: '∞ \\infty', insert: '\\infty ' },
      { label: '∑ \\sum', insert: '\\sum_{§i=1}^{n} ' },
      { label: '∏ \\prod', insert: '\\prod_{§i=1}^{n} ' },
      { label: '∫ \\int', insert: '\\int_{§a}^{b} ' },
      { label: '∂ \\partial', insert: '\\partial ' },
      { label: '∇ \\nabla', insert: '\\nabla ' },
      { label: '→ \\rightarrow', insert: '\\rightarrow ' },
      { label: '∈ \\in', insert: '\\in ' },
      { label: '⊂ \\subset', insert: '\\subset ' },
      { label: '∪ \\cup', insert: '\\cup ' },
      { label: '∩ \\cap', insert: '\\cap ' },
      { label: '∀ \\forall', insert: '\\forall ' },
      { label: '∃ \\exists', insert: '\\exists ' },
    ],
  },
  {
    title: '结构',
    items: [
      { label: '分数 \\dfrac', insert: '\\dfrac{§a}{b}' },
      { label: '根号 \\sqrt', insert: '\\sqrt{§x}' },
      { label: '上标 x²', insert: 'x^{§2}' },
      { label: '下标 xₙ', insert: 'x_{§n}' },
      { label: '向量 \\vec', insert: '\\vec{§v}' },
      { label: '均值 \\overline', insert: '\\overline{§x}' },
      { label: '估计 \\hat', insert: '\\hat{§x}' },
      { label: '括号 ( )', insert: '\\left( § \\right)' },
      { label: '集合 { }', insert: '\\left\\{ § \\right\\}' },
      { label: '绝对值 | |', insert: '\\left| § \\right|' },
    ],
  },
];

const WIDTH_PRESETS = ['', '25%', '50%', '75%', '100%'];

function resolveImagePreviewUrl(src: string, currentDir: string): string | null {
  const s = (src || '').trim();
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) return s;
  const baseParts = (currentDir || '').split('/').filter(Boolean);
  const segs = s.split('/');
  for (const seg of segs) {
    if (!seg || seg === '.') continue;
    if (seg === '..') baseParts.pop();
    else baseParts.push(seg);
  }
  return `${SITE_BASE_URL}/${baseParts.map(encodeURIComponent).join('/')}`;
}

export function MarkdownEditor({
  value,
  onChangeText,
  footnotes = [],
  onChangeFootnotes,
  entryType = 'article',
  editable = true,
  currentDir,
  scrollPosition,
  onScroll,
}: {
  value: string;
  onChangeText: (text: string) => void;
  footnotes?: string[];
  onChangeFootnotes?: (footnotes: string[]) => void;
  entryType?: EntryType;
  editable?: boolean;
  currentDir?: string;
  scrollPosition?: number;
  onScroll?: (y: number) => void;
}) {
  const router = useRouter();
  const isKnowledge = entryType === 'knowledge';
  const { colors } = useTheme();
  const s = createStyles(colors);
  const effectiveDir = currentDir ?? (isKnowledge ? 'knowledge-hall/categories/phenomenon' : 'library/paper');

  // 编辑器模式：blocks（方案 A 可视化块级 WYSIWYG） / raw（纯文本）
  const [mode, setMode] = useState<'blocks' | 'raw'>('blocks');
  const [blocks, setBlocks] = useState<EditorBlock[]>(() => parseBlocksFromMarkdown(value));
  const lastSerializedRef = useRef<string>(value);
  const activeBlockIdRef = useRef<string | null>(blocks[0]?.id ?? null);
  const rawInputRef = useRef<TextInput>(null);
  const selectionRef = useRef({ start: 0, end: 0 });
  const blockSelRef = useRef<Record<string, { start: number; end: number }>>({});

  // 滚动同步（任务 6）
  const scrollRef = useRef<ScrollView>(null);
  const localScrollRef = useRef<number>(scrollPosition ?? 0);
  const restoredRef = useRef(false);
  const currentScrollY = scrollPosition ?? localScrollRef.current;

  const [symbolsVisible, setSymbolsVisible] = useState(false);
  const [templatesVisible, setTemplatesVisible] = useState(false);
  const [assetPickerVisible, setAssetPickerVisible] = useState(false);
  const [assetTargetBlockId, setAssetTargetBlockId] = useState<string | null>(null);
  const [editingFootnoteIdx, setEditingFootnoteIdx] = useState<number | null>(null);
  const [footnoteDraftText, setFootnoteDraftText] = useState('');
  const [collapsedDetails, setCollapsedDetails] = useState<Record<string, boolean>>({});

  const templates = useTemplatesStore((st) => st.templates);
  const lockedBody = !editable;
  const actions = isKnowledge ? KNOWLEDGE_ACTIONS : LIBRARY_ACTIONS;

  // 外部 value 变更时同步回 blocks（自己序列化产生的变更跳过，保留输入焦点与 block id）
  useEffect(() => {
    if (value !== lastSerializedRef.current) {
      lastSerializedRef.current = value;
      const parsed = parseBlocksFromMarkdown(value);
      setBlocks(parsed);
      if (!parsed.some((b) => b.id === activeBlockIdRef.current)) {
        activeBlockIdRef.current = parsed.find((b) => b.type === 'text')?.id ?? parsed[0]?.id ?? null;
      }
    }
  }, [value]);

  // 解锁/切换模式时允许重新恢复滚动位置
  useEffect(() => {
    if (editable) restoredRef.current = false;
  }, [editable, mode]);

  const restoreScroll = () => {
    if (!restoredRef.current && currentScrollY > 0) {
      restoredRef.current = true;
      requestAnimationFrame(() => {
        scrollRef.current?.scrollTo({ y: currentScrollY, animated: false });
      });
    }
  };

  const handleScroll = (y: number) => {
    localScrollRef.current = y;
    onScroll?.(y);
  };

  const commitBlocks = (next: EditorBlock[]) => {
    const safe = next.length ? next : [{ id: nextBlockId(), type: 'text' as BlockType, content: '' }];
    setBlocks(safe);
    const md = serializeBlocksToMarkdown(safe);
    lastSerializedRef.current = md;
    onChangeText(md);
  };

  const updateBlock = (id: string, patch: Partial<EditorBlock>) => {
    commitBlocks(blocks.map((b) => (b.id === id ? { ...b, ...patch } : b)));
  };

  const moveBlock = (id: string, dir: -1 | 1) => {
    const idx = blocks.findIndex((b) => b.id === id);
    const target = idx + dir;
    if (idx < 0 || target < 0 || target >= blocks.length) return;
    const next = [...blocks];
    const [item] = next.splice(idx, 1);
    next.splice(target, 0, item);
    // 移动块后同步按出现顺序整理脚注编号，保证引用与页脚一致
    const md = serializeBlocksToMarkdown(next);
    if (onChangeFootnotes && /\[\^\d+\]/.test(md)) {
      const normalized = normalizeFootnoteOrder(md, footnotes);
      lastSerializedRef.current = normalized.bodyMarkdown;
      setBlocks(parseBlocksFromMarkdown(normalized.bodyMarkdown));
      onChangeText(normalized.bodyMarkdown);
      onChangeFootnotes(normalized.footnotes);
      return;
    }
    commitBlocks(next);
  };

  const deleteBlock = (id: string) => {
    const next = blocks.filter((b) => b.id !== id);
    commitBlocks(next);
  };

  const insertBlockAfterFocus = (newBlk: EditorBlock) => {
    const idx = blocks.findIndex((b) => b.id === activeBlockIdRef.current);
    const next = [...blocks];
    const at = idx >= 0 ? idx + 1 : next.length;
    next.splice(at, 0, newBlk);
    activeBlockIdRef.current = newBlk.id;
    commitBlocks(next);
  };

  // 纯文本模式下应用片段
  const applyRawInsert = (nextText: string, cursor: number) => {
    lastSerializedRef.current = nextText;
    onChangeText(nextText);
    setBlocks(parseBlocksFromMarkdown(nextText));
    selectionRef.current = { start: cursor, end: cursor };
    requestAnimationFrame(() => {
      rawInputRef.current?.setNativeProps({ selection: { start: cursor, end: cursor } });
    });
  };

  // 块模式下对当前 text 块应用行内 Markdown 插入
  const applyTextToActiveBlock = (
    transform: (content: string, start: number, end: number) => { text: string; cursor: number },
  ) => {
    let target = blocks.find((b) => b.id === activeBlockIdRef.current && b.type === 'text');
    if (!target) {
      target = blocks.find((b) => b.type === 'text');
    }
    if (!target) {
      const created: EditorBlock = { id: nextBlockId(), type: 'text', content: '' };
      const { text: res, cursor } = transform('', 0, 0);
      created.content = res;
      activeBlockIdRef.current = created.id;
      blockSelRef.current[created.id] = { start: cursor, end: cursor };
      commitBlocks([...blocks, created]);
      return;
    }
    const sel = blockSelRef.current[target.id] ?? { start: target.content.length, end: target.content.length };
    const { text: res, cursor } = transform(target.content, sel.start, sel.end);
    blockSelRef.current[target.id] = { start: cursor, end: cursor };
    updateBlock(target.id, { content: res });
  };

  const handleAction = (action: InsertAction) => {
    if (mode === 'raw') {
      const { start, end } = selectionRef.current;
      const { text: res, cursor } = action.insert(value, start, end);
      applyRawInsert(res, cursor);
      return;
    }
    if (action.blockType) {
      const defaults: Partial<EditorBlock> =
        action.blockType === 'blue-box'
          ? { content: '内容' }
          : action.blockType === 'quote-box'
            ? { content: '引用或参考内容' }
            : action.blockType === 'red-box'
              ? { content: '警告内容（请谨慎使用）' }
              : action.blockType === 'callout'
                ? { content: '提示内容' }
                : action.blockType === 'details'
                  ? { title: '标题', content: '' }
                  : action.blockType === 'code'
                    ? { title: 'js', content: '' }
                    : { content: '---' };
      insertBlockAfterFocus({ id: nextBlockId(), type: action.blockType, content: '', ...defaults });
      return;
    }
    applyTextToActiveBlock(action.insert);
  };

  const insertSnippet = (snippet: string) => {
    if (mode === 'raw') {
      const { start, end } = selectionRef.current;
      const caret = snippet.indexOf('§');
      const clean = snippet.replace('§', '');
      applyRawInsert(value.slice(0, start) + clean + value.slice(end), start + (caret >= 0 ? caret : clean.length));
      return;
    }
    applyTextToActiveBlock((b, s, e) => {
      const caret = snippet.indexOf('§');
      const clean = snippet.replace('§', '');
      return { text: b.slice(0, s) + clean + b.slice(e), cursor: s + (caret >= 0 ? caret : clean.length) };
    });
  };

  const insertFootnote = () => {
    let maxN = 0;
    const re = /\[\^(\d+)\]/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(value)) !== null) {
      maxN = Math.max(maxN, parseInt(m[1], 10));
    }
    const n = Math.max(maxN, footnotes.length) + 1;
    const marker = `[^${n}]`;

    if (onChangeFootnotes) {
      const nextNotes = [...footnotes];
      while (nextNotes.length < n) nextNotes.push('');
      onChangeFootnotes(nextNotes);
      setEditingFootnoteIdx(n);
      setFootnoteDraftText(nextNotes[n - 1] ?? '');
    }

    if (mode === 'raw') {
      const { start, end } = selectionRef.current;
      applyRawInsert(value.slice(0, start) + marker + value.slice(end), start + marker.length);
    } else {
      applyTextToActiveBlock((b, s, e) => ({
        text: b.slice(0, s) + marker + b.slice(e),
        cursor: s + marker.length,
      }));
    }
  };

  const openEditFootnote = (n1Based: number) => {
    setEditingFootnoteIdx(n1Based);
    setFootnoteDraftText(footnotes[n1Based - 1] ?? '');
  };

  const saveFootnoteEdit = () => {
    if (editingFootnoteIdx === null) return;
    if (onChangeFootnotes) {
      const next = [...footnotes];
      while (next.length < editingFootnoteIdx) next.push('');
      next[editingFootnoteIdx - 1] = footnoteDraftText;
      onChangeFootnotes(next);
    }
    setEditingFootnoteIdx(null);
  };

  const handleDeleteFootnote = (n1Based: number) => {
    const res = removeFootnoteAndRenumber(value, footnotes, n1Based);
    lastSerializedRef.current = res.bodyMarkdown;
    setBlocks(parseBlocksFromMarkdown(res.bodyMarkdown));
    onChangeText(res.bodyMarkdown);
    onChangeFootnotes?.(res.footnotes);
    if (editingFootnoteIdx === n1Based) setEditingFootnoteIdx(null);
  };

  const handleAssetSelected = (res: AssetPickResult) => {
    if (assetTargetBlockId) {
      updateBlock(assetTargetBlockId, {
        content: res.relPath,
        title: res.altOrLabel,
        width: res.width,
      });
      setAssetTargetBlockId(null);
      return;
    }
    if (res.kind === 'image') {
      if (mode === 'raw') {
        const snippet = res.width
          ? `<img src="${res.relPath}" alt="${res.altOrLabel}" style="width: ${res.width}; max-width: 100%; height: auto;">`
          : `![${res.altOrLabel}](${res.relPath})`;
        const { start, end } = selectionRef.current;
        applyRawInsert(value.slice(0, start) + snippet + value.slice(end), start + snippet.length);
      } else {
        insertBlockAfterFocus({
          id: nextBlockId(),
          type: 'image',
          title: res.altOrLabel,
          content: res.relPath,
          width: res.width,
        });
      }
      return;
    }
    const linkSnippet = `[${res.altOrLabel}](${res.relPath})`;
    if (mode === 'raw') {
      const { start, end } = selectionRef.current;
      applyRawInsert(value.slice(0, start) + linkSnippet + value.slice(end), start + linkSnippet.length);
    } else {
      applyTextToActiveBlock((b, st, en) => ({
        text: b.slice(0, st) + linkSnippet + b.slice(en),
        cursor: st + linkSnippet.length,
      }));
    }
  };

  const wordStats = useMemo(() => countAuthorWords(value, footnotes), [value, footnotes]);

  if (lockedBody) {
    return (
      <ReadOnlyText
        text={value}
        footnotes={footnotes}
        mono
        hint="已锁定：可上下滑动浏览，不能编辑；如需修改请先解锁"
        scrollPosition={currentScrollY}
        onScroll={handleScroll}
        countAsProse
      />
    );
  }

  return (
    <View style={s.container}>
      {/* 顶部工具栏 */}
      <View style={s.toolbar}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          <Pressable
            style={[s.toolBtn, s.toolBtnMode]}
            onPress={() => setMode((m) => (m === 'blocks' ? 'raw' : 'blocks'))}
          >
            <Text style={[s.toolText, s.toolTextAccent]}>
              {mode === 'blocks' ? '▣ 块编辑' : '≡ 纯文本'}
            </Text>
          </Pressable>

          <Pressable
            style={[s.toolBtn, s.toolBtnTemplates]}
            onPress={() => setTemplatesVisible(true)}
          >
            <Text style={[s.toolText, s.toolTextAccent]}>≡ 模板</Text>
          </Pressable>

          <Pressable
            style={[s.toolBtn, s.toolBtnTemplates]}
            onPress={() => {
              setAssetTargetBlockId(null);
              setAssetPickerVisible(true);
            }}
          >
            <Text style={[s.toolText, s.toolTextAccent]}>◩ 资产/图</Text>
          </Pressable>

          {actions.map((a) => (
            <Pressable
              key={a.label}
              style={[s.toolBtn, a.label === '插入分节' && s.toolBtnSection]}
              onPress={() => handleAction(a)}
              accessibilityLabel={a.label}
            >
              {a.display === 'B' ? (
                <Text style={[s.toolText, { fontWeight: '800' }]}>B</Text>
              ) : a.display === 'I' ? (
                <Text style={[s.toolText, { fontStyle: 'italic', fontWeight: '700' }]}>I</Text>
              ) : a.display === 'S' ? (
                <Text style={[s.toolText, { textDecorationLine: 'line-through' }]}>S</Text>
              ) : (
                <Text style={s.toolText}>{a.display || a.label}</Text>
              )}
            </Pressable>
          ))}

          {!isKnowledge && (
            <Pressable style={[s.toolBtn, s.toolBtnFootnote]} onPress={insertFootnote}>
              <Text style={s.toolText}>[^n] 脚注</Text>
            </Pressable>
          )}

          <Pressable style={[s.toolBtn, s.toolBtnSymbols]} onPress={() => setSymbolsVisible(true)}>
            <Text style={s.toolText}>∑ 符号</Text>
          </Pressable>
        </ScrollView>
      </View>

      {/* 编辑区域（共享统一 ScrollView 以便锁定/解锁无缝同步进度） */}
      {mode === 'raw' ? (
        <ScrollView
          ref={scrollRef}
          style={s.scrollArea}
          contentContainerStyle={s.rawScrollContent}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          onLayout={restoreScroll}
          onContentSizeChange={restoreScroll}
          scrollEventThrottle={32}
          onScroll={(e) => handleScroll(e.nativeEvent.contentOffset.y)}
        >
          <TextInput
            ref={rawInputRef}
            style={s.editor}
            value={value}
            onChangeText={(t) => {
              lastSerializedRef.current = t;
              onChangeText(t);
            }}
            onSelectionChange={(e) => {
              selectionRef.current = {
                start: e.nativeEvent.selection.start,
                end: e.nativeEvent.selection.end,
              };
            }}
            placeholder={
              isKnowledge
                ? '在此撰写词条正文（Markdown）…\n点上方「§ 分节」建立 概述 / 详细说明 / 历史 三节，再逐节填写'
                : '在此撰写正文（Markdown）…\n空行分段，可用上方工具栏插入排版组件或点击「≡ 模板」插入常用格式'
            }
            placeholderTextColor={colors.textLight}
            multiline
            scrollEnabled={false}
            textAlignVertical="top"
            autoCapitalize="none"
            autoCorrect={false}
            showSoftInputOnFocus
          />
        </ScrollView>
      ) : (
        <ScrollView
          ref={scrollRef}
          style={s.scrollArea}
          contentContainerStyle={s.blocksContainer}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          onLayout={restoreScroll}
          onContentSizeChange={restoreScroll}
          scrollEventThrottle={32}
          onScroll={(e) => handleScroll(e.nativeEvent.contentOffset.y)}
        >
          {blocks.map((blk, idx) => {
            const meta = BLOCK_META[blk.type];
            const isBox = blk.type === 'blue-box' || blk.type === 'quote-box' || blk.type === 'red-box' || blk.type === 'callout';
            const boxStyle =
              blk.type === 'blue-box'
                ? s.cardBlue
                : blk.type === 'quote-box'
                  ? s.cardGrey
                  : blk.type === 'red-box'
                    ? s.cardRed
                    : blk.type === 'callout'
                      ? s.cardCallout
                      : null;
            const fnRefs = blk.type === 'text' || isBox ? extractFootnoteRefsInOrder(blk.content) : [];

            return (
              <View key={blk.id} style={[s.blockCard, boxStyle]}>
                {/* 块头部：组件标签 + 移动排序 + 删除 */}
                <View style={s.blockHeader}>
                  <Text style={s.blockBadge}>
                    {blk.type === 'callout' ? '※ 提示条' : meta.badge}
                  </Text>
                  <View style={s.blockActions}>
                    <Pressable
                      style={[s.blkBtn, idx === 0 && s.blkBtnDisabled]}
                      disabled={idx === 0}
                      onPress={() => moveBlock(blk.id, -1)}
                    >
                      <Text style={s.blkBtnText}>↑</Text>
                    </Pressable>
                    <Pressable
                      style={[s.blkBtn, idx === blocks.length - 1 && s.blkBtnDisabled]}
                      disabled={idx === blocks.length - 1}
                      onPress={() => moveBlock(blk.id, 1)}
                    >
                      <Text style={s.blkBtnText}>↓</Text>
                    </Pressable>
                    {(blocks.length > 1 || blk.type !== 'text') && (
                      <Pressable style={[s.blkBtn, s.blkBtnDel]} onPress={() => deleteBlock(blk.id)}>
                        <Text style={s.blkBtnDelText}>删</Text>
                      </Pressable>
                    )}
                  </View>
                </View>

                {/* 块内容 */}
                {blk.type === 'hr' ? (
                  <View style={s.hrLine} />
                ) : blk.type === 'image' ? (
                  <View style={s.imgBlock}>
                    {(() => {
                      const uri = resolveImagePreviewUrl(blk.content, effectiveDir);
                      return uri ? (
                        <Image source={{ uri }} style={s.imgPreview} resizeMode="contain" />
                      ) : null;
                    })()}
                    <Text style={s.imgPathText} numberOfLines={1}>
                      路径：{blk.content}
                    </Text>
                    <TextInput
                      style={s.inlineField}
                      value={blk.title ?? ''}
                      onChangeText={(v) => updateBlock(blk.id, { title: v })}
                      placeholder="图片描述 (alt)"
                      placeholderTextColor={colors.textLight}
                    />
                    <View style={s.widthRow}>
                      {WIDTH_PRESETS.map((w) => {
                        const active = (blk.width || '') === w;
                        return (
                          <Pressable
                            key={w || 'auto'}
                            style={[s.widthChip, active && s.widthChipActive]}
                            onPress={() => updateBlock(blk.id, { width: w })}
                          >
                            <Text style={[s.widthChipText, active && s.widthChipTextActive]}>
                              {w || '原图'}
                            </Text>
                          </Pressable>
                        );
                      })}
                      <Pressable
                        style={s.rePickBtn}
                        onPress={() => {
                          setAssetTargetBlockId(blk.id);
                          setAssetPickerVisible(true);
                        }}
                      >
                        <Text style={s.rePickText}>更换资产</Text>
                      </Pressable>
                    </View>
                  </View>
                ) : blk.type === 'details' ? (
                  <View>
                    <View style={s.detailsHead}>
                      <TextInput
                        style={[s.inlineField, { flex: 1, marginBottom: 0 }]}
                        value={blk.title ?? ''}
                        onChangeText={(v) => updateBlock(blk.id, { title: v })}
                        placeholder="折叠块标题"
                        placeholderTextColor={colors.textLight}
                      />
                      <Pressable
                        style={s.blkBtn}
                        onPress={() =>
                          setCollapsedDetails((prev) => ({ ...prev, [blk.id]: !prev[blk.id] }))
                        }
                      >
                        <Text style={s.blkBtnText}>
                          {collapsedDetails[blk.id] ? '展开' : '收起'}
                        </Text>
                      </Pressable>
                    </View>
                    {!collapsedDetails[blk.id] && (
                      <TextInput
                        style={s.blockInput}
                        value={blk.content}
                        onChangeText={(v) => updateBlock(blk.id, { content: v })}
                        placeholder="填写折叠块内部内容…"
                        placeholderTextColor={colors.textLight}
                        multiline
                        scrollEnabled={false}
                        textAlignVertical="top"
                      />
                    )}
                  </View>
                ) : blk.type === 'code' ? (
                  <View>
                    <TextInput
                      style={s.inlineField}
                      value={blk.title ?? ''}
                      onChangeText={(v) => updateBlock(blk.id, { title: v })}
                      placeholder="语言（如 js / python / html）"
                      placeholderTextColor={colors.textLight}
                      autoCapitalize="none"
                    />
                    <TextInput
                      style={[s.blockInput, s.monoInput]}
                      value={blk.content}
                      onChangeText={(v) => updateBlock(blk.id, { content: v })}
                      placeholder="输入代码…"
                      placeholderTextColor={colors.textLight}
                      multiline
                      scrollEnabled={false}
                      textAlignVertical="top"
                      autoCapitalize="none"
                      autoCorrect={false}
                    />
                  </View>
                ) : (
                  <TextInput
                    style={[
                      s.blockInput,
                      blk.type === 'quote-box' && { fontStyle: 'italic' },
                    ]}
                    value={blk.content}
                    onFocus={() => {
                      activeBlockIdRef.current = blk.id;
                    }}
                    onSelectionChange={(e) => {
                      activeBlockIdRef.current = blk.id;
                      blockSelRef.current[blk.id] = {
                        start: e.nativeEvent.selection.start,
                        end: e.nativeEvent.selection.end,
                      };
                    }}
                    onChangeText={(v) => updateBlock(blk.id, { content: v })}
                    placeholder={
                      blk.type === 'text'
                        ? isKnowledge
                          ? '撰写词条文本段（## 概述 / ## 详细说明 / ## 历史）…'
                          : '撰写正文段落（支持 Markdown 与行内公式 $...$）…'
                        : `填写${meta.label}内容…`
                    }
                    placeholderTextColor={colors.textLight}
                    multiline
                    scrollEnabled={false}
                    textAlignVertical="top"
                    autoCapitalize="none"
                    autoCorrect={false}
                  />
                )}

                {/* 可交互脚注胶囊（点击编辑内容 / 删除并动态重排后续序号） */}
                {!isKnowledge && fnRefs.length > 0 && (
                  <View style={s.fnRow}>
                    {fnRefs.map((n) => {
                      const fnVal = (footnotes[n - 1] || '').trim();
                      return (
                        <View key={n} style={s.fnPill}>
                          <Pressable onPress={() => openEditFootnote(n)}>
                            <Text style={s.fnPillText} numberOfLines={1}>
                              [{n}] {fnVal || '点此填写脚注'}
                            </Text>
                          </Pressable>
                          <Pressable
                            style={s.fnDelBtn}
                            onPress={() => handleDeleteFootnote(n)}
                            accessibilityLabel={`删除脚注 ${n}`}
                          >
                            <Text style={s.fnDelText}>×</Text>
                          </Pressable>
                        </View>
                      );
                    })}
                  </View>
                )}
              </View>
            );
          })}

          <Pressable
            style={s.addBlockBtn}
            onPress={() => {
              const nb: EditorBlock = { id: nextBlockId(), type: 'text', content: '' };
              activeBlockIdRef.current = nb.id;
              commitBlocks([...blocks, nb]);
            }}
          >
            <Text style={s.addBlockText}>+ 添加正文段落</Text>
          </Pressable>
        </ScrollView>
      )}

      {/* 底部字数统计（排除语法壳、占位符与 [^n] 标记） */}
      <Text style={s.counter}>
        正文 {wordStats.bodyChars} 字
        {wordStats.footnoteChars > 0 ? ` · 脚注 ${wordStats.footnoteChars} 字 · 共 ${wordStats.totalChars} 字` : ''}
      </Text>

      {/* 资产与图片索引弹窗（任务 7） */}
      <AssetPickerModal
        visible={assetPickerVisible}
        currentDir={effectiveDir}
        initialScope="image"
        onClose={() => {
          setAssetPickerVisible(false);
          setAssetTargetBlockId(null);
        }}
        onSelect={handleAssetSelected}
      />

      {/* 行内脚注编辑弹窗（任务 5） */}
      <Modal
        visible={editingFootnoteIdx !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setEditingFootnoteIdx(null)}
      >
        <View style={s.modalOverlay}>
          <View style={s.modalPanel}>
            <View style={s.modalHead}>
              <Text style={s.modalTitle}>编辑脚注 [{editingFootnoteIdx}]</Text>
              {editingFootnoteIdx !== null && (
                <Pressable
                  style={s.delNoteLink}
                  onPress={() => handleDeleteFootnote(editingFootnoteIdx)}
                >
                  <Text style={s.delNoteLinkText}>删除并重排序号</Text>
                </Pressable>
              )}
            </View>
            <TextInput
              style={s.fnModalInput}
              value={footnoteDraftText}
              onChangeText={setFootnoteDraftText}
              placeholder="输入脚注解释内容（计入作者字数）…"
              placeholderTextColor={colors.textLight}
              multiline
              autoFocus
            />
            <View style={s.fnModalBtns}>
              <Pressable style={[s.closeBtn, { flex: 1, marginTop: 0 }]} onPress={() => setEditingFootnoteIdx(null)}>
                <Text style={s.closeBtnText}>取消</Text>
              </Pressable>
              <Pressable style={[s.saveFnBtn, { flex: 1 }]} onPress={saveFootnoteEdit}>
                <Text style={s.saveFnBtnText}>保存脚注</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* 模板选择菜单弹窗 */}
      <Modal
        visible={templatesVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setTemplatesVisible(false)}
      >
        <View style={s.modalOverlay}>
          <View style={s.modalPanel}>
            <View style={s.modalHead}>
              <Text style={s.modalTitle}>插入模板</Text>
              <Pressable
                style={s.manageLink}
                onPress={() => {
                  setTemplatesVisible(false);
                  router.push('/templates');
                }}
              >
                <Text style={s.manageLinkText}>管理模板 ↗</Text>
              </Pressable>
            </View>
            <ScrollView style={s.modalScroll} keyboardShouldPersistTaps="handled">
              {templates.length === 0 ? (
                <View style={s.emptyTemplates}>
                  <Text style={s.emptyTemplatesText}>暂无模板，可点右上角「管理模板」添加</Text>
                </View>
              ) : (
                templates.map((tpl) => (
                  <Pressable
                    key={tpl.id}
                    style={s.templateCard}
                    onPress={() => {
                      insertSnippet(tpl.content);
                      setTemplatesVisible(false);
                    }}
                  >
                    <View style={s.templateCardHead}>
                      <Text style={s.templateCardTitle}>{tpl.title}</Text>
                      <Text style={s.templateCardDate}>{tpl.updatedAt}</Text>
                    </View>
                    {tpl.description ? <Text style={s.templateCardDesc}>{tpl.description}</Text> : null}
                    <Text style={s.templateCardPreview} numberOfLines={2}>
                      {tpl.content}
                    </Text>
                  </Pressable>
                ))
              )}
            </ScrollView>
            <Pressable style={s.closeBtn} onPress={() => setTemplatesVisible(false)}>
              <Text style={s.closeBtnText}>关闭</Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      {/* 数学符号面板 */}
      <Modal
        visible={symbolsVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setSymbolsVisible(false)}
      >
        <View style={s.modalOverlay}>
          <View style={s.modalPanel}>
            <Text style={s.modalTitle}>数学符号</Text>
            <ScrollView style={s.modalScroll} keyboardShouldPersistTaps="handled">
              {SYMBOL_GROUPS.map((g) => (
                <View key={g.title}>
                  <Text style={s.symbolGroupTitle}>{g.title}</Text>
                  <View style={s.symbolGrid}>
                    {g.items.map((item) => (
                      <Pressable
                        key={item.label}
                        style={s.symbolBtn}
                        onPress={() => {
                          insertSnippet(item.insert);
                          setSymbolsVisible(false);
                        }}
                      >
                        <Text style={s.symbolLabel}>{item.label}</Text>
                      </Pressable>
                    ))}
                  </View>
                </View>
              ))}
            </ScrollView>
            <Pressable style={s.closeBtn} onPress={() => setSymbolsVisible(false)}>
              <Text style={s.closeBtnText}>关闭</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const createStyles = (COLORS: Palette) =>
  StyleSheet.create({
    container: { flex: 1 },
    toolbar: {
      borderBottomWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bgSubtle,
      paddingVertical: SPACING.xs,
      paddingHorizontal: SPACING.sm,
    },
    toolBtn: {
      borderWidth: 1,
      borderColor: COLORS.border,
      paddingVertical: 5,
      paddingHorizontal: 11,
      marginRight: SPACING.xs,
      backgroundColor: COLORS.bg,
      justifyContent: 'center',
      alignItems: 'center',
    },
    toolBtnMode: { borderColor: COLORS.accent, backgroundColor: COLORS.bgMuted },
    toolBtnTemplates: { borderColor: COLORS.accent, backgroundColor: COLORS.infoBg },
    toolBtnFootnote: { borderColor: COLORS.border, backgroundColor: COLORS.bg },
    toolBtnSection: { borderColor: COLORS.accent, backgroundColor: COLORS.bgMuted },
    toolBtnSymbols: { borderColor: COLORS.border, backgroundColor: COLORS.bg },
    toolText: { fontSize: 13, color: COLORS.text, fontWeight: '500' },
    toolTextAccent: { color: COLORS.accent, fontWeight: '600' },
    scrollArea: { flex: 1, backgroundColor: COLORS.bg },
    rawScrollContent: { flexGrow: 1 },
    editor: {
      padding: SPACING.md,
      paddingBottom: SPACING.xl,
      fontSize: FONT.size,
      fontFamily: FONT.mono,
      lineHeight: FONT.lineHeight,
      color: COLORS.text,
      backgroundColor: COLORS.bg,
      textAlignVertical: 'top',
    },
    blocksContainer: {
      padding: SPACING.sm,
      paddingBottom: SPACING.xl,
      gap: SPACING.sm,
    },
    blockCard: {
      borderWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bg,
      padding: SPACING.sm,
    },
    cardBlue: {
      borderLeftWidth: 4,
      borderLeftColor: COLORS.accent,
      backgroundColor: COLORS.infoBg,
    },
    cardGrey: {
      borderLeftWidth: 3,
      borderLeftColor: COLORS.textLight,
      backgroundColor: COLORS.bgSubtle,
    },
    cardRed: {
      borderLeftWidth: 4,
      borderLeftColor: COLORS.danger,
      backgroundColor: COLORS.bgSubtle,
    },
    cardCallout: {
      borderLeftWidth: 4,
      borderLeftColor: COLORS.accent,
      backgroundColor: COLORS.bgMuted,
    },
    blockHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: 4,
    },
    blockBadge: {
      fontSize: 11,
      fontWeight: '700',
      color: COLORS.textLight,
      letterSpacing: 0.4,
    },
    blockActions: { flexDirection: 'row', gap: 4 },
    blkBtn: {
      borderWidth: 1,
      borderColor: COLORS.border,
      paddingHorizontal: 7,
      paddingVertical: 2,
      backgroundColor: COLORS.bgSubtle,
    },
    blkBtnDisabled: { opacity: 0.35 },
    blkBtnText: { fontSize: 11, color: COLORS.textSecondary, fontWeight: '600' },
    blkBtnDel: { borderColor: COLORS.danger },
    blkBtnDelText: { fontSize: 11, color: COLORS.danger, fontWeight: '600' },
    blockInput: {
      fontSize: FONT.size,
      lineHeight: FONT.lineHeight,
      color: COLORS.text,
      paddingVertical: 4,
      minHeight: 40,
      textAlignVertical: 'top',
    },
    monoInput: {
      fontFamily: FONT.mono,
      fontSize: 13.5,
      backgroundColor: COLORS.bgSubtle,
      padding: SPACING.xs,
    },
    inlineField: {
      borderWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bgSubtle,
      paddingHorizontal: SPACING.sm,
      paddingVertical: 5,
      fontSize: 13,
      color: COLORS.text,
      marginBottom: SPACING.xs,
    },
    detailsHead: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: SPACING.xs,
      marginBottom: SPACING.xs,
    },
    hrLine: { height: 1, backgroundColor: COLORS.border, marginVertical: 10 },
    imgBlock: { gap: SPACING.xs },
    imgPreview: {
      width: '100%',
      height: 150,
      backgroundColor: COLORS.bgSubtle,
      borderWidth: 1,
      borderColor: COLORS.border,
    },
    imgPathText: { fontSize: 11, color: COLORS.textLight },
    widthRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' },
    widthChip: {
      borderWidth: 1,
      borderColor: COLORS.border,
      paddingHorizontal: 8,
      paddingVertical: 3,
      backgroundColor: COLORS.bgSubtle,
    },
    widthChipActive: { borderColor: COLORS.accent, backgroundColor: COLORS.accent },
    widthChipText: { fontSize: 11, color: COLORS.textSecondary },
    widthChipTextActive: { color: '#fff', fontWeight: '600' },
    rePickBtn: {
      marginLeft: 'auto',
      borderWidth: 1,
      borderColor: COLORS.accent,
      paddingHorizontal: 8,
      paddingVertical: 3,
      backgroundColor: COLORS.infoBg,
    },
    rePickText: { fontSize: 11, color: COLORS.accent, fontWeight: '600' },
    fnRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 6,
      marginTop: SPACING.xs,
      paddingTop: SPACING.xs,
      borderTopWidth: 1,
      borderColor: COLORS.border,
    },
    fnPill: {
      flexDirection: 'row',
      alignItems: 'center',
      borderWidth: 1,
      borderColor: COLORS.accent,
      backgroundColor: COLORS.infoBg,
      paddingLeft: 8,
      maxWidth: '100%',
    },
    fnPillText: {
      fontSize: 12,
      color: COLORS.accent,
      paddingVertical: 3,
      maxWidth: 210,
    },
    fnDelBtn: { paddingHorizontal: 7, paddingVertical: 3 },
    fnDelText: { fontSize: 14, color: COLORS.danger, fontWeight: '700' },
    addBlockBtn: {
      borderWidth: 1,
      borderStyle: 'dashed',
      borderColor: COLORS.border,
      paddingVertical: 10,
      alignItems: 'center',
      backgroundColor: COLORS.bgSubtle,
    },
    addBlockText: { fontSize: 13, color: COLORS.textSecondary, fontWeight: '600' },
    counter: {
      textAlign: 'right',
      fontSize: 12,
      color: COLORS.textLight,
      padding: SPACING.xs,
      backgroundColor: COLORS.bgSubtle,
      borderTopWidth: 1,
      borderColor: COLORS.border,
    },
    modalOverlay: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.4)',
      justifyContent: 'flex-end',
    },
    modalPanel: {
      backgroundColor: COLORS.bg,
      borderTopWidth: 1,
      borderColor: COLORS.border,
      maxHeight: '75%',
      padding: SPACING.md,
    },
    modalHead: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: SPACING.sm,
    },
    modalTitle: { fontSize: 16, fontWeight: '700', color: COLORS.text },
    manageLink: {
      paddingVertical: 4,
      paddingHorizontal: 8,
      borderWidth: 1,
      borderColor: COLORS.accent,
      backgroundColor: COLORS.infoBg,
    },
    manageLinkText: { fontSize: 12, color: COLORS.accent, fontWeight: '600' },
    delNoteLink: {
      paddingVertical: 4,
      paddingHorizontal: 8,
      borderWidth: 1,
      borderColor: COLORS.danger,
    },
    delNoteLinkText: { fontSize: 12, color: COLORS.danger, fontWeight: '600' },
    fnModalInput: {
      borderWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bgSubtle,
      color: COLORS.text,
      padding: SPACING.sm,
      minHeight: 90,
      fontSize: 14,
      textAlignVertical: 'top',
      marginBottom: SPACING.sm,
    },
    fnModalBtns: { flexDirection: 'row', gap: SPACING.sm },
    saveFnBtn: {
      backgroundColor: COLORS.accent,
      padding: SPACING.sm + 2,
      alignItems: 'center',
    },
    saveFnBtnText: { fontSize: 14, color: '#fff', fontWeight: '600' },
    modalScroll: { maxHeight: 380 },
    templateCard: {
      borderWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bgSubtle,
      padding: SPACING.sm,
      marginBottom: SPACING.xs,
    },
    templateCardHead: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: 2,
    },
    templateCardTitle: { fontSize: 14, fontWeight: '600', color: COLORS.text, flex: 1 },
    templateCardDate: { fontSize: 11, color: COLORS.textLight, marginLeft: SPACING.xs },
    templateCardDesc: { fontSize: 12, color: COLORS.textSecondary, marginBottom: 4 },
    templateCardPreview: {
      fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
      fontSize: 11,
      color: COLORS.textLight,
      lineHeight: 16,
    },
    emptyTemplates: { padding: SPACING.lg, alignItems: 'center' },
    emptyTemplatesText: { fontSize: 13, color: COLORS.textLight },
    symbolGroupTitle: {
      fontSize: 13,
      fontWeight: '600',
      color: COLORS.textSecondary,
      marginTop: SPACING.sm,
      marginBottom: SPACING.xs,
    },
    symbolGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACING.xs },
    symbolBtn: {
      borderWidth: 1,
      borderColor: COLORS.border,
      paddingVertical: 6,
      paddingHorizontal: 10,
      backgroundColor: COLORS.bgSubtle,
    },
    symbolLabel: { fontSize: 12, color: COLORS.accent, fontFamily: FONT.mono },
    closeBtn: {
      marginTop: SPACING.md,
      borderWidth: 1,
      borderColor: COLORS.border,
      padding: SPACING.sm + 2,
      alignItems: 'center',
      backgroundColor: COLORS.bgSubtle,
    },
    closeBtnText: { fontSize: 14, color: COLORS.textSecondary, fontWeight: '500' },
  });
