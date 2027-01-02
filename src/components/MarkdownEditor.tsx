// Markdown 正文编辑器（块级可拖动 WYSIWYG + 纯文本双模式）
// - 专用交互块：正文段落、H1–H6 标题块（实时自动编号）、$$ 数学公式块（矩阵快捷模板 + 渲染预览）、
//   蓝框、灰引、红警、Callout、折叠块、图片（含资产索引与宽度）、代码块、分割线
// - 真拖动排序：每个块配 ⋮⋮ 拖动手柄（PanResponder + 实时落点指示条），松手自动重排脚注序号
// - 行内附着脚注小块（InlineFootnoteText）：免手敲 [^n]，点击原地展开编辑，按住左右拖动调位，删后自动重排
// - 正文拆分：支持「光标拆分」与「按段全拆」（并支持合并回上一个正文块）
// - 锁定/解锁滚动位置无缝同步（ScrollView <-> ReadOnlyText）
import React, { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Image,
  Keyboard,
  Modal,
  PanResponder,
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
import { InlineFootnoteText } from './InlineFootnoteText';
import { MathBlockCard } from './MathBlockCard';
import { FastScrollSlider, type FastScrollSliderHandle } from './FastScrollSlider';
import { VoiceInputModal } from './VoiceInputModal';
import { formatDurationClock } from '../lib/asr-models';
import { useTemplatesStore } from '../store/templates-store';
import { SITE_BASE_URL } from '../lib/config';
import { countAuthorWords } from '../lib/word-count';
import {
  createHistoryState,
  recordHistory,
  redoHistory,
  syncExternalSnapshot,
  undoHistory,
  type EditorHistoryState,
  type HistoryBlockSnap,
  type HistoryEditKind,
} from '../lib/editor-history';
import { useKeyboardFocusController } from '../lib/keyboard-focus';
import {
  BLOCK_META,
  computeHeadingNumbers,
  mergeTextBlockWithPrev,
  nextBlockId,
  normalizeFootnoteOrder,
  parseBlocksFromMarkdown,
  removeFootnoteAndRenumber,
  serializeBlocksToMarkdown,
  splitTextBlockAtOffset,
  splitTextBlockByParagraphs,
  sumBlocksRecordingSeconds,
  type BlockType,
  type EditorBlock,
  type HeadingLevel,
} from '../lib/block-parser';
import type { EntryType } from '../types';

interface InsertAction {
  label: string;
  display?: string;
  blockType?: BlockType;
  headingLevel?: HeadingLevel;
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
  {
    label: '标题块',
    display: 'H 标题',
    blockType: 'heading',
    headingLevel: 2,
    insert: (b, s) => ({ text: b.slice(0, s) + '## ' + b.slice(s), cursor: s + 3 }),
  },
  {
    label: '公式块',
    display: '$$ 公式',
    blockType: 'math',
    insert: (b, s, e) => {
      const sel = b.slice(s, e) || '公式';
      const text = b.slice(0, s) + `$$\n${sel}\n$$` + b.slice(e);
      return { text, cursor: s + 3 + sel.length };
    },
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
    label: '高亮',
    display: '== 高亮',
    insert: (b, s, e) => {
      const sel = b.slice(s, e) || '重点';
      const text = b.slice(0, s) + `==${sel}==` + b.slice(e);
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
  '标题块', '公式块', '行内公式', '加粗', '斜体', '删除线', '高亮', '行内代码', '代码块',
  '链接', '引用', '列表', '有序', '蓝框', '灰引', '表格', '分割线', '换行',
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
    title: '矩阵与结构',
    items: [
      { label: '圆括号矩阵', insert: '\\begin{pmatrix}\n§a & b \\\\\nc & d\n\\end{pmatrix}' },
      { label: '方括号矩阵', insert: '\\begin{bmatrix}\n§1 & 0 \\\\\n0 & 1\n\\end{bmatrix}' },
      { label: '行列式', insert: '\\begin{vmatrix}\n§a & b \\\\\nc & d\n\\end{vmatrix}' },
      { label: '分段函数', insert: '\\begin{cases}\n§x, & x \\ge 0 \\\\\n-x, & x < 0\n\\end{cases}' },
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
const HEADING_LEVELS: HeadingLevel[] = [1, 2, 3, 4, 5, 6];
const HEADING_FONT_SIZES: Record<HeadingLevel, number> = {
  1: 21,
  2: 18.5,
  3: 17,
  4: 15.8,
  5: 14.8,
  6: 13.8,
};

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

/** 块间快捷插入面板的候选项（知识词条自动过滤不适用项） */
interface BlockInsertOption {
  key: BlockType | 'asset';
  label: string;
  articleOnly?: boolean;
}

const BLOCK_INSERT_OPTIONS: BlockInsertOption[] = [
  { key: 'text', label: '正文段' },
  { key: 'heading', label: 'H 标题' },
  { key: 'math', label: '$$ 公式' },
  { key: 'asset', label: '◩ 资产/图' },
  { key: 'blue-box', label: '蓝框' },
  { key: 'quote-box', label: '灰引' },
  { key: 'red-box', label: '红警', articleOnly: true },
  { key: 'callout', label: '※ 提示', articleOnly: true },
  { key: 'details', label: '▾ 折叠', articleOnly: true },
  { key: 'code', label: '{ } 代码' },
  { key: 'hr', label: '— 分割线' },
];

function createEmptyBlock(type: BlockType, headingLevel: HeadingLevel = 2): EditorBlock {
  switch (type) {
    case 'heading':
      return { id: nextBlockId(), type: 'heading', level: headingLevel, content: '' };
    case 'math':
      return { id: nextBlockId(), type: 'math', content: '' };
    case 'blue-box':
      return { id: nextBlockId(), type: 'blue-box', content: '内容' };
    case 'quote-box':
      return { id: nextBlockId(), type: 'quote-box', content: '引用或参考内容' };
    case 'red-box':
      return { id: nextBlockId(), type: 'red-box', content: '警告内容（请谨慎使用）' };
    case 'callout':
      return { id: nextBlockId(), type: 'callout', content: '提示内容' };
    case 'details':
      return { id: nextBlockId(), type: 'details', title: '标题', content: '' };
    case 'code':
      return { id: nextBlockId(), type: 'code', title: 'js', content: '' };
    case 'hr':
      return { id: nextBlockId(), type: 'hr', content: '---' };
    default:
      return { id: nextBlockId(), type: 'text', content: '' };
  }
}

/** 生成块的单行摘要（用于拖动浮标卡片与紧凑排序模式） */
function summarizeBlock(blk: EditorBlock, headingNum?: string): string {
  if (blk.type === 'hr') return '水平分割线';
  if (blk.type === 'image') return blk.title?.trim() || blk.content?.trim() || '图片';
  if (blk.type === 'details') {
    const t = blk.title?.trim() || '折叠块';
    const c = (blk.content || '').replace(/\s+/g, ' ').trim();
    return c ? `${t}：${c}` : t;
  }
  if (blk.type === 'code') {
    const lang = blk.title?.trim() ? `[${blk.title.trim()}] ` : '';
    const first = (blk.content || '').split('\n').find((l) => l.trim())?.trim() || '空代码块';
    return `${lang}${first}`;
  }
  const clean = (blk.content || '').replace(/\s+/g, ' ').trim();
  if (blk.type === 'heading') {
    const prefix = headingNum ? `${headingNum} ` : '';
    return clean ? `${prefix}${clean}` : `${prefix}（空标题）`;
  }
  return clean || `（空${BLOCK_META[blk.type].label}）`;
}

interface DragOverlayHandle {
  show: (badge: string, summary: string, topY: number, statusText: string, moved: boolean) => void;
  update: (topY: number, statusText: string, moved: boolean) => void;
  setEdgeDir: (dir: -1 | 0 | 1) => void;
  hide: () => void;
}

const GHOST_HEIGHT = 46;

/** 拖动浮层（独立轻组件）：浮动紧凑预览卡 + 顶部/底部加速提示条，拖动期间 0 次重渲染编辑器 */
const DragGhostOverlay = forwardRef<DragOverlayHandle, { colors: Palette }>(
  function DragGhostOverlay({ colors }, ref) {
    const s = useMemo(() => createStyles(colors), [colors]);
    const [visible, setVisible] = useState(false);
    const [info, setInfo] = useState({ badge: '', summary: '', statusText: '', moved: false });
    const [edgeDir, setEdgeDirState] = useState<-1 | 0 | 1>(0);
    const topAnim = useRef(new Animated.Value(0)).current;
    const lastStatusRef = useRef('');
    const lastMovedRef = useRef(false);

    useImperativeHandle(
      ref,
      () => ({
        show: (badge, summary, topY, statusText, moved) => {
          topAnim.setValue(topY);
          lastStatusRef.current = statusText;
          lastMovedRef.current = moved;
          setEdgeDirState(0);
          setInfo({ badge, summary, statusText, moved });
          setVisible(true);
        },
        update: (topY, statusText, moved) => {
          topAnim.setValue(topY);
          if (statusText !== lastStatusRef.current || moved !== lastMovedRef.current) {
            lastStatusRef.current = statusText;
            lastMovedRef.current = moved;
            setInfo((prev) => ({ ...prev, statusText, moved }));
          }
        },
        setEdgeDir: (dir) => {
          setEdgeDirState((prev) => (prev === dir ? prev : dir));
        },
        hide: () => {
          lastStatusRef.current = '';
          lastMovedRef.current = false;
          setVisible(false);
          setEdgeDirState(0);
        },
      }),
      [topAnim],
    );

    if (!visible) return null;

    return (
      <View pointerEvents="none" style={s.dragOverlayWrap}>
        {edgeDir === -1 && (
          <View style={[s.edgeAutoBar, s.edgeAutoTop]}>
            <Text style={s.edgeAutoText}>▲ 靠近顶部 · 加速上移中</Text>
          </View>
        )}
        {edgeDir === 1 && (
          <View style={[s.edgeAutoBar, s.edgeAutoBottom]}>
            <Text style={s.edgeAutoText}>▼ 靠近底部 · 加速下移中</Text>
          </View>
        )}
        <Animated.View
          style={[
            s.dragGhostCard,
            { transform: [{ translateY: topAnim }] },
          ]}
        >
          <View style={s.dragGhostGrip}>
            <Text style={s.dragGhostGripText}>⋮⋮</Text>
          </View>
          <Text style={s.dragGhostBadge} numberOfLines={1}>
            {info.badge}
          </Text>
          <Text style={s.dragGhostSummary} numberOfLines={1}>
            {info.summary}
          </Text>
          <View style={[s.dragGhostTarget, info.moved && s.dragGhostTargetMoved]}>
            <Text style={[s.dragGhostTargetText, info.moved && s.dragGhostTargetTextMoved]} numberOfLines={1}>
              {info.statusText}
            </Text>
          </View>
        </Animated.View>
      </View>
    );
  },
);

/** 块卡片专用拖动手柄（PanResponder 接管垂直拖拽并原生阻断 ScrollView 抢手势，回传屏幕 pageY 供精准落点与边缘加速） */
function BlockDragHandle({
  active,
  onStart,
  onMove,
  onEnd,
  colors,
}: {
  active: boolean;
  onStart: (pageY: number) => void;
  onMove: (dy: number, pageY: number) => void;
  onEnd: (dy: number, pageY: number) => void;
  colors: Palette;
}) {
  const s = useMemo(() => createStyles(colors), [colors]);
  const cbRef = useRef({ onStart, onMove, onEnd });
  cbRef.current = { onStart, onMove, onEnd };

  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onShouldBlockNativeResponder: () => true,
        onPanResponderGrant: (e) => {
          cbRef.current.onStart(e.nativeEvent.pageY);
        },
        onPanResponderMove: (e, g) => {
          const py = g.moveY > 0 ? g.moveY : e.nativeEvent.pageY;
          cbRef.current.onMove(g.dy, py);
        },
        onPanResponderRelease: (e, g) => {
          const py = g.moveY > 0 ? g.moveY : e.nativeEvent.pageY;
          cbRef.current.onEnd(g.dy, py);
        },
        onPanResponderTerminate: (e, g) => {
          const py = g.moveY > 0 ? g.moveY : e.nativeEvent.pageY;
          cbRef.current.onEnd(g.dy, py);
        },
      }),
    [],
  );

  return (
    <View
      {...pan.panHandlers}
      hitSlop={{ top: 6, bottom: 6, left: 6, right: 4 }}
      style={[s.dragHandle, active && s.dragHandleActive]}
    >
      <Text style={[s.dragHandleText, active && s.dragHandleTextActive]}>⋮⋮</Text>
    </View>
  );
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
  onRecordingDurationChange,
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
  onRecordingDurationChange?: (info: {
    prevBlockTotal: number;
    nextBlockTotal: number;
    deltaSec: number;
  }) => void;
}) {
  const router = useRouter();
  const isKnowledge = entryType === 'knowledge';
  const { colors } = useTheme();
  const s = useMemo(() => createStyles(colors), [colors]);
  const effectiveDir = currentDir ?? (isKnowledge ? 'knowledge-hall/categories/phenomenon' : 'library/paper');

  const [mode, setMode] = useState<'blocks' | 'raw'>('blocks');
  const [sortMode, setSortMode] = useState(false);
  const [blocks, setBlocks] = useState<EditorBlock[]>(() => parseBlocksFromMarkdown(value));
  const lastSerializedRef = useRef<string>(value);
  const activeBlockIdRef = useRef<string | null>(blocks[0]?.id ?? null);
  const rawInputRef = useRef<TextInput>(null);
  const blockInputRefs = useRef<Record<string, TextInput | null>>({});
  const selectionRef = useRef({ start: 0, end: 0 });
  const blockSelRef = useRef<Record<string, { start: number; end: number }>>({});

  // 键盘常驻开关（默认开启：输入与操作工具栏/块时不主动收起，除非点击「收起键盘」）
  const [keepKeyboard, setKeepKeyboard] = useState(true);
  const manualDismissRef = useRef(false);

  // 块级拖动状态（绝对定位落点线 + 独立浮动紧凑预览卡 + 手指精准坐标命中 + 边缘加速，全程 0 次重渲染编辑器）
  const [draggingBlockId, setDraggingBlockId] = useState<string | null>(null);
  const [fnDragLockScroll, setFnDragLockScroll] = useState(false);
  const dropLineTopAnim = useRef(new Animated.Value(0)).current;
  const dropLineOpacityAnim = useRef(new Animated.Value(0)).current;
  const dragOverlayRef = useRef<DragOverlayHandle>(null);
  const blockLayoutsRef = useRef<Record<string, { y: number; height: number }>>({});
  const blocksRef = useRef<EditorBlock[]>(blocks);
  blocksRef.current = blocks;

  // 块间插入槽状态（null = 未展开；0..blocks.length 表示在对应索引前插入）
  const [insertSlotIndex, setInsertSlotIndex] = useState<number | null>(null);
  const assetInsertIndexRef = useRef<number | null>(null);
  const [voiceModalVisible, setVoiceModalVisible] = useState(false);

  // 软件内快速滑块（imperative handle 零重渲染同步）
  const scrollWrapRef = useRef<View>(null);
  const sliderRef = useRef<FastScrollSliderHandle>(null);
  const viewportHRef = useRef(0);
  const contentHRef = useRef(0);

  // 拖动边缘加速滚动运行时 ref（rAF 循环直接读最新值，避免闭包过期）
  const dragViewportWinRef = useRef<{ top: number; bottom: number; height: number }>({
    top: 0,
    bottom: 0,
    height: 0,
  });
  const dragMetaRef = useRef<{
    blockId: string;
    fromIdx: number;
    startScrollY: number;
    startPageY: number;
    fingerDy: number;
    fingerPageY: number;
    slot: number;
    toIdx: number;
    moved: boolean;
  } | null>(null);
  const edgeAutoScrollRef = useRef<{
    rafId: number | null;
    dir: -1 | 0 | 1;
    zoneEnteredAt: number;
    lastTickAt: number;
  }>({ rafId: null, dir: 0, zoneEnteredAt: 0, lastTickAt: 0 });

  // 刚插入的新脚注自动展开（块 ID + 脚注编号）
  const [autoExpandFn, setAutoExpandFn] = useState<{ blockId: string; num: number } | null>(null);

  // 滚动同步 + 焦点避让软键盘控制器
  const scrollRef = useRef<ScrollView>(null);
  const localScrollRef = useRef<number>(scrollPosition ?? 0);
  const restoredRef = useRef(false);
  const currentScrollY = scrollPosition ?? localScrollRef.current;
  const kbFocus = useKeyboardFocusController(scrollRef, localScrollRef);

  // 撤销 / 撤销撤销（重做）历史栈
  const historyRef = useRef<EditorHistoryState>(
    createHistoryState({
      value,
      footnotes,
      blocks: blocks as unknown as HistoryBlockSnap[],
    }),
  );
  const isApplyingHistoryRef = useRef(false);
  const [historyMeta, setHistoryMeta] = useState({ canUndo: false, canRedo: false });

  const syncHistoryFlags = () => {
    const canUndo = historyRef.current.past.length > 0;
    const canRedo = historyRef.current.future.length > 0;
    setHistoryMeta((prev) =>
      prev.canUndo === canUndo && prev.canRedo === canRedo ? prev : { canUndo, canRedo },
    );
  };

  const pushHistorySnap = (
    nextValue: string,
    nextFootnotes: string[],
    nextBlocks: EditorBlock[] | undefined,
    kind: HistoryEditKind,
    targetKey?: string,
  ) => {
    if (isApplyingHistoryRef.current) return;
    historyRef.current = recordHistory(
      historyRef.current,
      {
        value: nextValue,
        footnotes: nextFootnotes,
        blocks: nextBlocks as unknown as HistoryBlockSnap[] | undefined,
      },
      { kind, targetKey },
    );
    syncHistoryFlags();
  };

  const [symbolsVisible, setSymbolsVisible] = useState(false);
  const [templatesVisible, setTemplatesVisible] = useState(false);
  const [assetPickerVisible, setAssetPickerVisible] = useState(false);
  const [assetTargetBlockId, setAssetTargetBlockId] = useState<string | null>(null);
  const [collapsedDetails, setCollapsedDetails] = useState<Record<string, boolean>>({});

  const templates = useTemplatesStore((st) => st.templates);
  const lockedBody = !editable;
  const actions = isKnowledge ? KNOWLEDGE_ACTIONS : LIBRARY_ACTIONS;
  const headingNumbers = useMemo(() => computeHeadingNumbers(blocks), [blocks]);

  // 外部 value 变更时同步回 blocks 与历史基线
  useEffect(() => {
    if (value !== lastSerializedRef.current) {
      lastSerializedRef.current = value;
      const parsed = parseBlocksFromMarkdown(value);
      setBlocks(parsed);
      if (!parsed.some((b) => b.id === activeBlockIdRef.current)) {
        activeBlockIdRef.current = parsed.find((b) => b.type === 'text')?.id ?? parsed[0]?.id ?? null;
      }
      if (isApplyingHistoryRef.current) {
        isApplyingHistoryRef.current = false;
      } else {
        historyRef.current = syncExternalSnapshot(historyRef.current, {
          value,
          footnotes,
          blocks: parsed as unknown as HistoryBlockSnap[],
        });
        syncHistoryFlags();
      }
    }
  }, [value]);

  useEffect(() => {
    if (editable) restoredRef.current = false;
  }, [editable, mode]);

  useEffect(() => {
    return () => {
      if (edgeAutoScrollRef.current.rafId !== null) {
        cancelAnimationFrame(edgeAutoScrollRef.current.rafId);
        edgeAutoScrollRef.current.rafId = null;
      }
    };
  }, []);

  const restoreScroll = () => {
    if (!restoredRef.current && currentScrollY > 0) {
      restoredRef.current = true;
      requestAnimationFrame(() => {
        scrollRef.current?.scrollTo({ y: currentScrollY, animated: false });
        sliderRef.current?.syncScroll(currentScrollY);
      });
    }
  };

  const measureScrollViewport = () => {
    scrollWrapRef.current?.measureInWindow((_x, y, _w, h) => {
      if (h > 0) {
        dragViewportWinRef.current = { top: y, bottom: y + h, height: h };
      }
    });
  };

  const handleScrollCommit = (y: number) => {
    localScrollRef.current = y;
    onScroll?.(y);
  };

  const dismissKeyboardManually = () => {
    manualDismissRef.current = true;
    kbFocus.clearFocusedInput();
    if (activeBlockIdRef.current) {
      blockInputRefs.current[activeBlockIdRef.current]?.blur();
    }
    rawInputRef.current?.blur();
    Keyboard.dismiss();
  };

  const refocusBlockInput = (targetId: string | null, force = false) => {
    if (!targetId) return;
    if (!force && (!keepKeyboard || !kbFocus.kbVisibleRef.current || manualDismissRef.current)) return;
    setTimeout(() => {
      requestAnimationFrame(() => {
        const node = blockInputRefs.current[targetId];
        if (node) {
          node.focus();
          kbFocus.notifyInputFocus({ node });
        }
      });
    }, 36);
  };

  const handleToggleMode = () => {
    const wasOpen = kbFocus.kbVisibleRef.current && keepKeyboard && !manualDismissRef.current;
    const nextMode = mode === 'blocks' ? 'raw' : 'blocks';
    setInsertSlotIndex(null);
    setSortMode(false);
    setMode(nextMode);
    if (wasOpen) {
      setTimeout(() => {
        requestAnimationFrame(() => {
          if (nextMode === 'raw') {
            rawInputRef.current?.focus();
            kbFocus.notifyInputFocus({
              node: rawInputRef.current,
              text: value,
              selectionStart: selectionRef.current.start,
            });
          } else {
            const targetId =
              activeBlockIdRef.current ?? blocks.find((b) => b.type === 'text')?.id ?? blocks[0]?.id ?? null;
            if (targetId) refocusBlockInput(targetId, true);
          }
        });
      }, 45);
    }
  };

  const handleUndo = () => {
    const res = undoHistory(historyRef.current);
    if (!res.restored) return;
    historyRef.current = res.state;
    syncHistoryFlags();
    const { value: prevVal, footnotes: prevFns, blocks: prevBlocks } = res.restored;
    const nextBlocks = prevBlocks?.length
      ? (prevBlocks.map((b) => ({ ...b })) as EditorBlock[])
      : parseBlocksFromMarkdown(prevVal);
    isApplyingHistoryRef.current = true;
    lastSerializedRef.current = prevVal;
    setBlocks(nextBlocks);
    onChangeText(prevVal);
    if (onChangeFootnotes && prevFns) {
      onChangeFootnotes(prevFns);
    }
    setTimeout(() => {
      isApplyingHistoryRef.current = false;
    }, 50);
    if (mode === 'blocks' && kbFocus.kbVisibleRef.current && keepKeyboard) {
      const targetId =
        nextBlocks.find((b) => b.id === activeBlockIdRef.current)?.id ??
        nextBlocks.find((b) => b.type === 'text')?.id ??
        nextBlocks[0]?.id ??
        null;
      activeBlockIdRef.current = targetId;
      refocusBlockInput(targetId, true);
    }
  };

  const handleRedo = () => {
    const res = redoHistory(historyRef.current);
    if (!res.restored) return;
    historyRef.current = res.state;
    syncHistoryFlags();
    const { value: nextVal, footnotes: nextFns, blocks: nextSnapBlocks } = res.restored;
    const nextBlocks = nextSnapBlocks?.length
      ? (nextSnapBlocks.map((b) => ({ ...b })) as EditorBlock[])
      : parseBlocksFromMarkdown(nextVal);
    isApplyingHistoryRef.current = true;
    lastSerializedRef.current = nextVal;
    setBlocks(nextBlocks);
    onChangeText(nextVal);
    if (onChangeFootnotes && nextFns) {
      onChangeFootnotes(nextFns);
    }
    setTimeout(() => {
      isApplyingHistoryRef.current = false;
    }, 50);
    if (mode === 'blocks' && kbFocus.kbVisibleRef.current && keepKeyboard) {
      const targetId =
        nextBlocks.find((b) => b.id === activeBlockIdRef.current)?.id ??
        nextBlocks.find((b) => b.type === 'text')?.id ??
        nextBlocks[0]?.id ??
        null;
      activeBlockIdRef.current = targetId;
      refocusBlockInput(targetId, true);
    }
  };

  const commitBlocks = (
    next: EditorBlock[],
    renumberFootnotes = false,
    histKind: HistoryEditKind = 'discrete',
    targetKey?: string,
  ) => {
    const prevRecTotal = sumBlocksRecordingSeconds(blocks);
    const safe = next.length ? next : [{ id: nextBlockId(), type: 'text' as BlockType, content: '' }];
    const nextRecTotal = sumBlocksRecordingSeconds(safe);
    const md = serializeBlocksToMarkdown(safe);
    if (prevRecTotal !== nextRecTotal && onRecordingDurationChange) {
      onRecordingDurationChange({
        prevBlockTotal: prevRecTotal,
        nextBlockTotal: nextRecTotal,
        deltaSec: nextRecTotal - prevRecTotal,
      });
    }
    if (renumberFootnotes && onChangeFootnotes && /\[\^\d+\]/.test(md)) {
      const normalized = normalizeFootnoteOrder(md, footnotes);
      const parsed = parseBlocksFromMarkdown(normalized.bodyMarkdown);
      lastSerializedRef.current = normalized.bodyMarkdown;
      setBlocks(parsed);
      pushHistorySnap(normalized.bodyMarkdown, normalized.footnotes, parsed, histKind, targetKey);
      onChangeText(normalized.bodyMarkdown);
      onChangeFootnotes(normalized.footnotes);
      return parsed;
    }
    setBlocks(safe);
    lastSerializedRef.current = md;
    pushHistorySnap(md, footnotes, safe, histKind, targetKey);
    onChangeText(md);
    return safe;
  };

  const updateBlock = (
    id: string,
    patch: Partial<EditorBlock>,
    renumberFootnotes = false,
    histKind: HistoryEditKind = 'discrete',
  ) => {
    commitBlocks(
      blocks.map((b) => (b.id === id ? { ...b, ...patch } : b)),
      renumberFootnotes,
      histKind,
      `blk:${id}`,
    );
  };

  const moveBlockToIndex = (fromIdx: number, toIdx: number) => {
    if (fromIdx < 0 || toIdx < 0 || fromIdx >= blocks.length || toIdx >= blocks.length || fromIdx === toIdx) return;
    const next = [...blocks];
    const [item] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, item);
    commitBlocks(next, true);
  };

  /** 根据手指在内容坐标系中的真实 Y 位置计算目标插入缝隙（0..N）与精确落点线 Y，完全不受被拖块高度影响 */
  const computeDropSlot = (
    fromIdx: number,
    pointerContentY: number,
  ): { slot: number; toIdx: number; moved: boolean; indicatorY: number } => {
    const curBlocks = blocksRef.current;
    const n = curBlocks.length;
    if (n <= 1) return { slot: 0, toIdx: 0, moved: false, indicatorY: 0 };

    let slot = n;
    let firstMeasured: { y: number; height: number } | null = null;
    let lastMeasured: { y: number; height: number } | null = null;
    const layouts: Array<{ y: number; height: number } | null> = new Array(n);

    for (let i = 0; i < n; i++) {
      const lay = blockLayoutsRef.current[curBlocks[i].id] ?? null;
      layouts[i] = lay;
      if (!lay) continue;
      if (!firstMeasured) firstMeasured = lay;
      lastMeasured = lay;
      if (slot === n && pointerContentY < lay.y + lay.height / 2) {
        slot = i;
      }
    }

    let toIdx = fromIdx;
    let moved = false;
    if (slot < fromIdx) {
      toIdx = slot;
      moved = true;
    } else if (slot > fromIdx + 1) {
      toIdx = slot - 1;
      moved = true;
    }

    let indicatorY = 0;
    if (slot <= 0) {
      indicatorY = firstMeasured ? Math.max(2, firstMeasured.y - 6) : 2;
    } else if (slot >= n) {
      indicatorY = lastMeasured ? lastMeasured.y + lastMeasured.height + 4 : 0;
    } else {
      const prevLay = layouts[slot - 1];
      const nextLay = layouts[slot];
      if (prevLay && nextLay) {
        indicatorY = (prevLay.y + prevLay.height + nextLay.y) / 2 - 1.5;
      } else if (nextLay) {
        indicatorY = Math.max(2, nextLay.y - 6);
      } else if (prevLay) {
        indicatorY = prevLay.y + prevLay.height + 4;
      }
    }

    return { slot, toIdx, moved, indicatorY };
  };

  const stopEdgeAutoScroll = () => {
    const st = edgeAutoScrollRef.current;
    if (st.rafId !== null) {
      cancelAnimationFrame(st.rafId);
      st.rafId = null;
    }
    if (st.dir !== 0) {
      st.dir = 0;
      st.zoneEnteredAt = 0;
      dragOverlayRef.current?.setEdgeDir(0);
    }
  };

  /** 计算手指位于屏幕上方/下方边缘加速区时的滚动方向与进入深度（0 表示未触发边缘加速） */
  const evalDragEdgeZone = (pageY: number): { dir: -1 | 0 | 1; depth: number } => {
    const vp = dragViewportWinRef.current;
    if (vp.height <= 40 || pageY <= 0) return { dir: 0, depth: 0 };
    const edgeZone = Math.min(108, Math.max(64, vp.height * 0.22));
    if (pageY < vp.top + edgeZone) {
      const depth = Math.max(0, Math.min(1.5, (vp.top + edgeZone - pageY) / edgeZone));
      return { dir: -1, depth };
    }
    if (pageY > vp.bottom - edgeZone) {
      const depth = Math.max(0, Math.min(1.5, (pageY - (vp.bottom - edgeZone)) / edgeZone));
      return { dir: 1, depth };
    }
    return { dir: 0, depth: 0 };
  };

  const applyDragVisuals = (meta: NonNullable<typeof dragMetaRef.current>, isInitial = false) => {
    const vp = dragViewportWinRef.current;
    const lay = blockLayoutsRef.current[meta.blockId];
    let pointerContentY: number;
    let ghostTop: number;

    if (vp.height > 40 && meta.fingerPageY > 0) {
      const inVpY = meta.fingerPageY - vp.top;
      pointerContentY = inVpY + localScrollRef.current;
      ghostTop = Math.max(4, Math.min(vp.height - GHOST_HEIGHT - 4, inVpY - GHOST_HEIGHT / 2));
    } else {
      const baseY = (lay?.y ?? 0) + 18;
      pointerContentY = baseY + meta.fingerDy + (localScrollRef.current - meta.startScrollY);
      ghostTop = Math.max(4, pointerContentY - localScrollRef.current - GHOST_HEIGHT / 2);
    }

    const res = computeDropSlot(meta.fromIdx, pointerContentY);
    meta.slot = res.slot;
    meta.toIdx = res.toIdx;
    meta.moved = res.moved;

    dropLineTopAnim.setValue(res.indicatorY);
    dropLineOpacityAnim.setValue(res.moved ? 1 : 0);

    const statusText = res.moved ? `移至第 ${res.toIdx + 1} 位` : '当前位置';
    if (isInitial) {
      const blk = blocksRef.current[meta.fromIdx];
      const badge = blk
        ? blk.type === 'heading'
          ? `H${blk.level ?? 2}`
          : blk.type === 'callout'
            ? '※ 提示'
            : BLOCK_META[blk.type].badge
        : '块';
      const summary = blk ? summarizeBlock(blk, headingNumbers[blk.id]) : '';
      dragOverlayRef.current?.show(badge, summary, ghostTop, statusText, res.moved);
    } else {
      dragOverlayRef.current?.update(ghostTop, statusText, res.moved);
    }
  };

  /** rAF 驱动的拖动边缘加速滚动循环：离边缘越近 + 持续停留越久，滚动速度平滑递增（0 次重渲染编辑器） */
  const runEdgeAutoScrollTick = () => {
    const meta = dragMetaRef.current;
    const st = edgeAutoScrollRef.current;
    if (!meta) {
      stopEdgeAutoScroll();
      return;
    }
    const { dir, depth } = evalDragEdgeZone(meta.fingerPageY);
    if (dir === 0) {
      stopEdgeAutoScroll();
      return;
    }

    const now = Date.now();
    if (st.dir !== dir) {
      st.dir = dir;
      st.zoneEnteredAt = now;
      st.lastTickAt = now;
      dragOverlayRef.current?.setEdgeDir(dir);
    }

    const dt = Math.min(48, Math.max(8, now - (st.lastTickAt || now)));
    st.lastTickAt = now;
    const holdMs = Math.max(0, now - st.zoneEnteredAt);

    // 空间二次加速（越贴边越快） × 停留时间渐进加速（最高约 4.2 倍），长文快速直达顶部/底部
    const spatialFactor = 0.32 + 0.85 * depth * depth;
    const timeBoost = 1 + Math.min(3.2, (holdMs / 750) * 1.8);
    const step = dir * 6.5 * spatialFactor * timeBoost * (dt / 16.67);

    const maxScroll = Math.max(0, contentHRef.current - viewportHRef.current);
    const prevScroll = localScrollRef.current;
    const nextScroll = Math.max(0, Math.min(maxScroll, prevScroll + step));

    if (Math.abs(nextScroll - prevScroll) >= 0.5) {
      localScrollRef.current = nextScroll;
      scrollRef.current?.scrollTo({ y: nextScroll, animated: false });
      applyDragVisuals(meta, false);
    }

    st.rafId = requestAnimationFrame(runEdgeAutoScrollTick);
  };

  const startBlockDrag = (blockId: string, idx: number, pageY: number) => {
    stopEdgeAutoScroll();
    setInsertSlotIndex(null);
    kbFocus.markManualScroll();
    measureScrollViewport();
    const meta = {
      blockId,
      fromIdx: idx,
      startScrollY: localScrollRef.current,
      startPageY: pageY,
      fingerDy: 0,
      fingerPageY: pageY,
      slot: idx,
      toIdx: idx,
      moved: false,
    };
    dragMetaRef.current = meta;
    setDraggingBlockId(blockId);
    applyDragVisuals(meta, true);
  };

  const moveBlockDrag = (blockId: string, _fromIdx: number, dy: number, pageY: number) => {
    const meta = dragMetaRef.current;
    if (!meta || meta.blockId !== blockId) return;
    meta.fingerDy = dy;
    meta.fingerPageY = pageY > 0 ? pageY : meta.startPageY + dy;

    applyDragVisuals(meta, false);

    const { dir } = evalDragEdgeZone(meta.fingerPageY);
    const st = edgeAutoScrollRef.current;
    if (dir !== 0) {
      if (st.rafId === null) {
        st.dir = dir;
        st.zoneEnteredAt = Date.now();
        st.lastTickAt = Date.now();
        dragOverlayRef.current?.setEdgeDir(dir);
        st.rafId = requestAnimationFrame(runEdgeAutoScrollTick);
      }
    } else if (st.rafId !== null) {
      stopEdgeAutoScroll();
    }
  };

  const endBlockDrag = (blockId: string, fromIdx: number, dy: number, pageY: number) => {
    stopEdgeAutoScroll();
    const meta = dragMetaRef.current;
    let toIdx = fromIdx;
    if (meta && meta.blockId === blockId) {
      meta.fingerDy = dy;
      if (pageY > 0) meta.fingerPageY = pageY;
      else if (meta.fingerPageY <= 0 && meta.startPageY > 0) meta.fingerPageY = meta.startPageY + dy;
      const vp = dragViewportWinRef.current;
      const lay = blockLayoutsRef.current[blockId];
      const pointerContentY =
        vp.height > 40 && meta.fingerPageY > 0
          ? meta.fingerPageY - vp.top + localScrollRef.current
          : (lay?.y ?? 0) + 18 + dy + (localScrollRef.current - meta.startScrollY);
      toIdx = computeDropSlot(fromIdx, pointerContentY).toIdx;
    }
    dragMetaRef.current = null;
    dropLineOpacityAnim.setValue(0);
    dragOverlayRef.current?.hide();
    setDraggingBlockId(null);
    sliderRef.current?.syncScroll(localScrollRef.current);
    onScroll?.(localScrollRef.current);
    if (toIdx !== fromIdx) {
      moveBlockToIndex(fromIdx, toIdx);
    }
  };

  const handleToggleSortMode = () => {
    if (!sortMode) {
      dismissKeyboardManually();
      setInsertSlotIndex(null);
      setSortMode(true);
    } else {
      setSortMode(false);
    }
  };

  const deleteBlock = (id: string) => {
    const next = blocks.filter((b) => b.id !== id);
    setInsertSlotIndex(null);
    commitBlocks(next, true);
  };

  const insertBlockAtIndex = (index: number, newBlk: EditorBlock, focusNew = true) => {
    const next = [...blocks];
    const clamped = Math.max(0, Math.min(next.length, index));
    next.splice(clamped, 0, newBlk);
    activeBlockIdRef.current = newBlk.id;
    setInsertSlotIndex(null);
    commitBlocks(next, false, 'discrete');
    if (focusNew && newBlk.type !== 'hr') {
      refocusBlockInput(newBlk.id, true);
    }
  };

  const insertBlockAfterFocus = (newBlk: EditorBlock, focusNew = true) => {
    const idx = blocks.findIndex((b) => b.id === activeBlockIdRef.current);
    const at = idx >= 0 ? idx + 1 : blocks.length;
    insertBlockAtIndex(at, newBlk, focusNew);
  };

  const handleSlotInsertPick = (slotIdx: number, optKey: BlockType | 'asset') => {
    if (optKey === 'asset') {
      assetInsertIndexRef.current = slotIdx;
      setAssetTargetBlockId(null);
      setInsertSlotIndex(null);
      setAssetPickerVisible(true);
      return;
    }
    insertBlockAtIndex(slotIdx, createEmptyBlock(optKey), true);
  };

  const applyRawInsert = (nextText: string, cursor: number, histKind: HistoryEditKind = 'discrete') => {
    lastSerializedRef.current = nextText;
    const parsed = parseBlocksFromMarkdown(nextText);
    pushHistorySnap(nextText, footnotes, parsed, histKind, 'raw');
    onChangeText(nextText);
    setBlocks(parsed);
    selectionRef.current = { start: cursor, end: cursor };
    requestAnimationFrame(() => {
      rawInputRef.current?.setNativeProps({ selection: { start: cursor, end: cursor } });
    });
  };

  const applyTextToActiveBlock = (
    transform: (content: string, start: number, end: number) => { text: string; cursor: number },
  ): string | null => {
    let target = blocks.find(
      (b) => b.id === activeBlockIdRef.current && (b.type === 'text' || b.type === 'math' || b.type === 'blue-box' || b.type === 'quote-box' || b.type === 'red-box' || b.type === 'callout'),
    );
    if (!target) target = blocks.find((b) => b.type === 'text');
    if (!target) {
      const created: EditorBlock = { id: nextBlockId(), type: 'text', content: '' };
      const { text: res, cursor } = transform('', 0, 0);
      created.content = res;
      activeBlockIdRef.current = created.id;
      blockSelRef.current[created.id] = { start: cursor, end: cursor };
      commitBlocks([...blocks, created]);
      return created.id;
    }
    const sel = blockSelRef.current[target.id] ?? { start: target.content.length, end: target.content.length };
    const { text: res, cursor } = transform(target.content, sel.start, sel.end);
    blockSelRef.current[target.id] = { start: cursor, end: cursor };
    updateBlock(target.id, { content: res });
    return target.id;
  };

  const handleAction = (action: InsertAction) => {
    if (mode === 'raw') {
      const { start, end } = selectionRef.current;
      const { text: res, cursor } = action.insert(value, start, end);
      applyRawInsert(res, cursor);
      return;
    }
    if (action.blockType) {
      insertBlockAfterFocus(createEmptyBlock(action.blockType, action.headingLevel ?? 2));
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
    applyTextToActiveBlock((b, st, en) => {
      const caret = snippet.indexOf('§');
      const clean = snippet.replace('§', '');
      return { text: b.slice(0, st) + clean + b.slice(en), cursor: st + (caret >= 0 ? caret : clean.length) };
    });
  };

  /** 插入离线语音识别文本：支持插入当前块或按段落拆成多个正文块，并记录块级录音时长自动相加 */
  const handleVoiceInsert = (text: string, splitParagraphs: boolean, recordingDurationSec?: number) => {
    const clean = text.replace(/\r\n/g, '\n').trim();
    if (!clean) return;
    const addSec = recordingDurationSec && recordingDurationSec > 0 ? Math.round(recordingDurationSec) : 0;
    if (mode === 'raw') {
      if (addSec > 0 && onRecordingDurationChange) {
        onRecordingDurationChange({ prevBlockTotal: 0, nextBlockTotal: 0, deltaSec: addSec });
      }
      const { start, end } = selectionRef.current;
      const before = value.slice(0, start);
      const after = value.slice(end);
      const prefix = splitParagraphs && before.trim().length > 0 && !before.endsWith('\n\n') ? '\n\n' : '';
      const suffix = splitParagraphs && after.trim().length > 0 && !after.startsWith('\n\n') ? '\n\n' : '';
      const inserted = `${prefix}${clean}${suffix}`;
      applyRawInsert(before + inserted + after, start + inserted.length);
      return;
    }
    if (!splitParagraphs) {
      let target = blocks.find(
        (b) =>
          b.id === activeBlockIdRef.current &&
          (b.type === 'text' || b.type === 'blue-box' || b.type === 'quote-box' || b.type === 'red-box' || b.type === 'callout'),
      );
      if (!target) target = blocks.find((b) => b.type === 'text');
      if (!target) {
        const created: EditorBlock = {
          id: nextBlockId(),
          type: 'text',
          content: clean,
          recordingSec: addSec > 0 ? addSec : undefined,
        };
        activeBlockIdRef.current = created.id;
        blockSelRef.current[created.id] = { start: clean.length, end: clean.length };
        commitBlocks([...blocks, created], false, 'discrete');
        return;
      }
      const sel = blockSelRef.current[target.id] ?? { start: target.content.length, end: target.content.length };
      const nextContent = target.content.slice(0, sel.start) + clean + target.content.slice(sel.end);
      const nextRec = (target.recordingSec ?? 0) + addSec;
      blockSelRef.current[target.id] = { start: sel.start + clean.length, end: sel.start + clean.length };
      updateBlock(target.id, {
        content: nextContent,
        recordingSec: nextRec > 0 ? nextRec : target.recordingSec,
      });
      return;
    }
    const paras = clean
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (paras.length === 0) return;
    const newBlocks: EditorBlock[] = paras.map((p, idx) => ({
      id: nextBlockId(),
      type: 'text',
      content: p,
      recordingSec: idx === 0 && addSec > 0 ? addSec : undefined,
    }));
    const idx = blocks.findIndex((b) => b.id === activeBlockIdRef.current);
    // 如果当前唯一块是空正文块，直接替换掉避免头部留下多余空块（保留其已有录音时长并累加）
    if (blocks.length === 1 && blocks[0].type === 'text' && !blocks[0].content.trim()) {
      const inherited = (blocks[0].recordingSec ?? 0) + addSec;
      if (inherited > 0) newBlocks[0] = { ...newBlocks[0], recordingSec: inherited };
      activeBlockIdRef.current = newBlocks[newBlocks.length - 1].id;
      commitBlocks(newBlocks, false, 'discrete');
      return;
    }
    const insertAt = idx >= 0 ? idx + 1 : blocks.length;
    const next = [...blocks];
    next.splice(insertAt, 0, ...newBlocks);
    activeBlockIdRef.current = newBlocks[newBlocks.length - 1].id;
    commitBlocks(next, false, 'discrete');
  };

  /** 插入附着式脚注小块：在当前文字光标处插入 [^n]，并在原地展开详情输入框（全程免手敲） */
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
    }

    if (mode === 'raw') {
      const { start, end } = selectionRef.current;
      applyRawInsert(value.slice(0, start) + marker + value.slice(end), start + marker.length);
      return;
    }

    // 优先插入到当前正文/框块中，并自动按出现顺序整理编号并展开编辑
    let target = blocks.find(
      (b) =>
        b.id === activeBlockIdRef.current &&
        (b.type === 'text' || b.type === 'blue-box' || b.type === 'quote-box' || b.type === 'red-box' || b.type === 'callout'),
    );
    if (!target) target = blocks.find((b) => b.type === 'text');
    let nextBlocks: EditorBlock[];
    let targetId: string;
    if (!target) {
      const created: EditorBlock = { id: nextBlockId(), type: 'text', content: marker };
      targetId = created.id;
      activeBlockIdRef.current = created.id;
      nextBlocks = [...blocks, created];
    } else {
      targetId = target.id;
      const sel = blockSelRef.current[target.id] ?? { start: target.content.length, end: target.content.length };
      const updatedText = target.content.slice(0, sel.start) + marker + target.content.slice(sel.end);
      blockSelRef.current[target.id] = { start: sel.start + marker.length, end: sel.start + marker.length };
      nextBlocks = blocks.map((b) => (b.id === targetId ? { ...b, content: updatedText } : b));
    }

    const md = serializeBlocksToMarkdown(nextBlocks);
    if (onChangeFootnotes) {
      const nextNotes = [...footnotes];
      while (nextNotes.length < n) nextNotes.push('');
      const normalized = normalizeFootnoteOrder(md, nextNotes);
      // 计算整理后的实际编号（查找新插入空脚注对应的编号）
      const parsedNext = parseBlocksFromMarkdown(normalized.bodyMarkdown);
      const targetIdx = nextBlocks.findIndex((b) => b.id === targetId);
      const finalBlockId = parsedNext[targetIdx]?.id ?? parsedNext[0]?.id ?? targetId;
      const finalRefs = (parsedNext[targetIdx]?.content || '').match(/\[\^(\d+)\]/g) || [];
      const expandedNum =
        finalRefs.length > 0 ? parseInt(finalRefs[finalRefs.length - 1].replace(/\D/g, ''), 10) : n;
      lastSerializedRef.current = normalized.bodyMarkdown;
      setBlocks(parsedNext);
      pushHistorySnap(normalized.bodyMarkdown, normalized.footnotes, parsedNext, 'discrete');
      onChangeText(normalized.bodyMarkdown);
      onChangeFootnotes(normalized.footnotes);
      setAutoExpandFn({ blockId: finalBlockId, num: expandedNum });
    } else {
      commitBlocks(nextBlocks, false, 'discrete');
      setAutoExpandFn({ blockId: targetId, num: n });
    }
  };

  const handleUpdateFootnoteText = (fnNum: number, text: string) => {
    if (!onChangeFootnotes) return;
    const next = [...footnotes];
    while (next.length < fnNum) next.push('');
    next[fnNum - 1] = text;
    pushHistorySnap(value, next, blocks, 'typing', `fn:${fnNum}`);
    onChangeFootnotes(next);
  };

  const handleDeleteFootnote = (n1Based: number) => {
    const res = removeFootnoteAndRenumber(value, footnotes, n1Based);
    const parsed = parseBlocksFromMarkdown(res.bodyMarkdown);
    lastSerializedRef.current = res.bodyMarkdown;
    setBlocks(parsed);
    pushHistorySnap(res.bodyMarkdown, res.footnotes, parsed, 'discrete');
    onChangeText(res.bodyMarkdown);
    onChangeFootnotes?.(res.footnotes);
    setAutoExpandFn(null);
  };

  const handleAssetSelected = (res: AssetPickResult) => {
    const pendingInsertIdx = assetInsertIndexRef.current;
    assetInsertIndexRef.current = null;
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
        const imgBlk: EditorBlock = {
          id: nextBlockId(),
          type: 'image',
          title: res.altOrLabel,
          content: res.relPath,
          width: res.width,
        };
        if (pendingInsertIdx !== null) {
          insertBlockAtIndex(pendingInsertIdx, imgBlk, true);
        } else {
          insertBlockAfterFocus(imgBlk);
        }
      }
      return;
    }
    const linkSnippet = `[${res.altOrLabel}](${res.relPath})`;
    if (mode === 'raw') {
      const { start, end } = selectionRef.current;
      applyRawInsert(value.slice(0, start) + linkSnippet + value.slice(end), start + linkSnippet.length);
    } else if (pendingInsertIdx !== null) {
      insertBlockAtIndex(pendingInsertIdx, { id: nextBlockId(), type: 'text', content: linkSnippet }, true);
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
        onScroll={handleScrollCommit}
        countAsProse
      />
    );
  }

  const bottomPad = kbFocus.keyboardVisible
    ? Math.max(SPACING.xl + 48, Math.round(kbFocus.keyboardHeight * 0.55) + 96)
    : SPACING.xl + 40;

  return (
    <View style={s.container}>
      {/* 顶部工具栏：左侧固定 撤销 / 重做，右侧横向滚动格式栏（始终保留键盘焦点） */}
      <View style={s.toolbarRow}>
        <View style={s.historyPinned}>
          <Pressable
            style={[s.histBtn, !historyMeta.canUndo && s.histBtnDisabled]}
            onPress={handleUndo}
            disabled={!historyMeta.canUndo}
            accessibilityLabel="撤销"
          >
            <Text style={[s.histBtnText, !historyMeta.canUndo && s.histBtnTextDisabled]}>↶</Text>
          </Pressable>
          <Pressable
            style={[s.histBtn, !historyMeta.canRedo && s.histBtnDisabled]}
            onPress={handleRedo}
            disabled={!historyMeta.canRedo}
            accessibilityLabel="撤销撤销"
          >
            <Text style={[s.histBtnText, !historyMeta.canRedo && s.histBtnTextDisabled]}>↷</Text>
          </Pressable>
        </View>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="always"
          style={s.toolbarScroll}
        >
          <Pressable
            style={[s.toolBtn, s.toolBtnMode]}
            onPress={handleToggleMode}
          >
            <Text style={[s.toolText, s.toolTextAccent]}>
              {mode === 'blocks' ? '▣ 块编辑' : '≡ 纯文本'}
            </Text>
          </Pressable>

          {mode === 'blocks' && blocks.length > 1 && (
            <Pressable
              style={[s.toolBtn, sortMode ? s.toolBtnSortActive : s.toolBtnMode]}
              onPress={handleToggleSortMode}
            >
              <Text style={[s.toolText, sortMode ? s.toolTextSortActive : s.toolTextAccent]}>
                {sortMode ? '✓ 完成排序' : '⇅ 排序'}
              </Text>
            </Pressable>
          )}

          {Platform.OS === 'android' && (
            <Pressable
              style={[s.toolBtn, s.toolBtnTemplates]}
              onPress={() => {
                Keyboard.dismiss();
                setVoiceModalVisible(true);
              }}
            >
              <Text style={[s.toolText, s.toolTextAccent]}>◎ 语音</Text>
            </Pressable>
          )}

          <Pressable
            style={[s.toolBtn, s.toolBtnTemplates]}
            onPress={() => setTemplatesVisible(true)}
          >
            <Text style={[s.toolText, s.toolTextAccent]}>≡ 模板</Text>
          </Pressable>

          <Pressable
            style={[s.toolBtn, s.toolBtnTemplates]}
            onPress={() => {
              assetInsertIndexRef.current = null;
              setAssetTargetBlockId(null);
              setAssetPickerVisible(true);
            }}
          >
            <Text style={[s.toolText, s.toolTextAccent]}>◩ 资产/图</Text>
          </Pressable>

          {!isKnowledge && (
            <Pressable style={[s.toolBtn, s.toolBtnTemplates]} onPress={insertFootnote}>
              <Text style={[s.toolText, s.toolTextAccent]}>[^n] 插脚注</Text>
            </Pressable>
          )}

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

          <Pressable style={[s.toolBtn, s.toolBtnSymbols]} onPress={() => setSymbolsVisible(true)}>
            <Text style={s.toolText}>∑ 符号</Text>
          </Pressable>
        </ScrollView>
      </View>

      {/* 编辑区（含右侧软件内快速滑动滑块 + 浮动拖动预览层） */}
      <View ref={scrollWrapRef} style={s.scrollWrap} onLayout={measureScrollViewport}>
        {mode === 'raw' ? (
          <ScrollView
            ref={scrollRef}
            style={s.scrollArea}
            contentContainerStyle={[s.rawScrollContent, { paddingBottom: bottomPad }]}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="always"
            keyboardDismissMode={keepKeyboard ? 'none' : 'on-drag'}
            onLayout={(e) => {
              const h = e.nativeEvent.layout.height;
              viewportHRef.current = h;
              sliderRef.current?.setMetrics(h, contentHRef.current);
              measureScrollViewport();
              restoreScroll();
            }}
            onContentSizeChange={(_w, h) => {
              contentHRef.current = h;
              sliderRef.current?.setMetrics(viewportHRef.current, h);
              restoreScroll();
            }}
            onScrollBeginDrag={kbFocus.markManualScroll}
            scrollEventThrottle={16}
            onScroll={(e) => {
              const y = e.nativeEvent.contentOffset.y;
              localScrollRef.current = y;
              sliderRef.current?.syncScroll(y);
            }}
            onScrollEndDrag={() => handleScrollCommit(localScrollRef.current)}
            onMomentumScrollEnd={() => handleScrollCommit(localScrollRef.current)}
          >
            <TextInput
              ref={rawInputRef}
              style={s.editor}
              value={value}
              onTouchStart={(e) => kbFocus.recordTapY(e.nativeEvent.pageY)}
              onFocus={() => {
                manualDismissRef.current = false;
                kbFocus.notifyInputFocus({
                  node: rawInputRef.current,
                  text: value,
                  selectionStart: selectionRef.current.start,
                  lineHeight: FONT.lineHeight,
                });
              }}
              onChangeText={(t) => {
                lastSerializedRef.current = t;
                const parsed = parseBlocksFromMarkdown(t);
                pushHistorySnap(t, footnotes, parsed, 'typing', 'raw');
                onChangeText(t);
              }}
              onSelectionChange={(e) => {
                const st = e.nativeEvent.selection.start;
                const en = e.nativeEvent.selection.end;
                selectionRef.current = { start: st, end: en };
                kbFocus.notifySelectionChange({
                  node: rawInputRef.current,
                  text: value,
                  selectionStart: st,
                  lineHeight: FONT.lineHeight,
                });
              }}
              placeholder={
                isKnowledge
                  ? '在此撰写词条正文（Markdown，支持 H1–H6 与 $$ 矩阵公式）…'
                  : '在此撰写正文（Markdown，支持 H1–H6 与 $$ 矩阵公式）…'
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
            contentContainerStyle={[
              sortMode ? s.sortContainer : s.blocksContainer,
              { paddingBottom: bottomPad },
            ]}
            scrollEnabled={!draggingBlockId && !fnDragLockScroll}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="always"
            keyboardDismissMode={keepKeyboard ? 'none' : 'on-drag'}
            onLayout={(e) => {
              const h = e.nativeEvent.layout.height;
              viewportHRef.current = h;
              sliderRef.current?.setMetrics(h, contentHRef.current);
              measureScrollViewport();
              restoreScroll();
            }}
            onContentSizeChange={(_w, h) => {
              contentHRef.current = h;
              sliderRef.current?.setMetrics(viewportHRef.current, h);
              restoreScroll();
            }}
            onScrollBeginDrag={kbFocus.markManualScroll}
            scrollEventThrottle={16}
            onScroll={(e) => {
              const y = e.nativeEvent.contentOffset.y;
              localScrollRef.current = y;
              sliderRef.current?.syncScroll(y);
            }}
            onScrollEndDrag={() => handleScrollCommit(localScrollRef.current)}
            onMomentumScrollEnd={() => handleScrollCommit(localScrollRef.current)}
          >
            {sortMode && blocks.length > 1 ? (
              <>
                <View style={s.sortBanner}>
                  <Text style={s.sortBannerText}>
                    紧凑排序：按住左侧 ⋮⋮ 上下拖动（拖近顶部/底部自动加速），或点右侧按钮快移
                  </Text>
                  <Pressable style={s.sortDoneBtn} onPress={handleToggleSortMode}>
                    <Text style={s.sortDoneText}>完成</Text>
                  </Pressable>
                </View>
                {blocks.map((blk, idx) => {
                  const meta = BLOCK_META[blk.type];
                  const isDraggingThis = draggingBlockId === blk.id;
                  const badge =
                    blk.type === 'heading'
                      ? `H${blk.level ?? 2}`
                      : blk.type === 'callout'
                        ? '※'
                        : meta.badge;
                  return (
                    <View
                      key={blk.id}
                      onLayout={(e) => {
                        const { y, height } = e.nativeEvent.layout;
                        blockLayoutsRef.current[blk.id] = { y, height };
                      }}
                      style={[s.sortCard, isDraggingThis && s.blockCardPlaceholder]}
                    >
                      <BlockDragHandle
                        active={isDraggingThis}
                        onStart={(py) => startBlockDrag(blk.id, idx, py)}
                        onMove={(dy, py) => moveBlockDrag(blk.id, idx, dy, py)}
                        onEnd={(dy, py) => endBlockDrag(blk.id, idx, dy, py)}
                        colors={colors}
                      />
                      <Text style={s.sortIndex}>{idx + 1}</Text>
                      <Text style={s.sortBadge} numberOfLines={1}>
                        {badge}
                      </Text>
                      <Text style={s.sortSummary} numberOfLines={1}>
                        {summarizeBlock(blk, headingNumbers[blk.id])}
                      </Text>
                      <View style={s.sortQuickBtns}>
                        <Pressable
                          style={[s.blkBtn, idx === 0 && s.blkBtnDisabled]}
                          disabled={idx === 0}
                          onPress={() => moveBlockToIndex(idx, 0)}
                        >
                          <Text style={s.blkBtnText}>顶</Text>
                        </Pressable>
                        <Pressable
                          style={[s.blkBtn, idx === 0 && s.blkBtnDisabled]}
                          disabled={idx === 0}
                          onPress={() => moveBlockToIndex(idx, idx - 1)}
                        >
                          <Text style={s.blkBtnText}>↑</Text>
                        </Pressable>
                        <Pressable
                          style={[s.blkBtn, idx === blocks.length - 1 && s.blkBtnDisabled]}
                          disabled={idx === blocks.length - 1}
                          onPress={() => moveBlockToIndex(idx, idx + 1)}
                        >
                          <Text style={s.blkBtnText}>↓</Text>
                        </Pressable>
                        <Pressable
                          style={[s.blkBtn, idx === blocks.length - 1 && s.blkBtnDisabled]}
                          disabled={idx === blocks.length - 1}
                          onPress={() => moveBlockToIndex(idx, blocks.length - 1)}
                        >
                          <Text style={s.blkBtnText}>底</Text>
                        </Pressable>
                      </View>
                    </View>
                  );
                })}
              </>
            ) : (
              (() => {
                const insertOptions = BLOCK_INSERT_OPTIONS.filter((o) => !isKnowledge || !o.articleOnly);
                const renderInsertSlot = (slotIdx: number, edgeLabel?: string) => {
                  const isOpen = insertSlotIndex === slotIdx && draggingBlockId === null;
                  if (isOpen) {
                    return (
                      <View key={`slot-open-${slotIdx}`} style={s.insertPanel}>
                        <View style={s.insertPanelHead}>
                          <Text style={s.insertPanelTitle}>
                            {slotIdx === 0
                              ? '在顶部插入新块'
                              : slotIdx >= blocks.length
                                ? '在末尾插入新块'
                                : `在第 ${slotIdx} 块与第 ${slotIdx + 1} 块之间插入`}
                          </Text>
                          <Pressable style={s.insertCloseBtn} onPress={() => setInsertSlotIndex(null)}>
                            <Text style={s.insertCloseText}>收起</Text>
                          </Pressable>
                        </View>
                        <View style={s.insertChipWrap}>
                          {insertOptions.map((opt) => (
                            <Pressable
                              key={opt.key}
                              style={s.insertChip}
                              onPress={() => handleSlotInsertPick(slotIdx, opt.key)}
                            >
                              <Text style={s.insertChipText}>+ {opt.label}</Text>
                            </Pressable>
                          ))}
                        </View>
                      </View>
                    );
                  }
                  // 拖动期间保留插入槽占位高度（仅隐藏透明度），彻底避免拖动起手瞬间整页向上跳动
                  return (
                    <Pressable
                      key={`slot-btn-${slotIdx}`}
                      style={[s.insertSlotRow, draggingBlockId !== null && s.insertSlotHidden]}
                      pointerEvents={draggingBlockId !== null ? 'none' : 'auto'}
                      hitSlop={{ top: 4, bottom: 4, left: 8, right: 8 }}
                      onPress={() => setInsertSlotIndex(slotIdx)}
                      accessibilityLabel={edgeLabel || '在此处插入新块'}
                    >
                      <View style={s.insertSlotLine} />
                      <View style={s.insertSlotPill}>
                        <Text style={s.insertSlotPillText}>{edgeLabel || '+ 插入块'}</Text>
                      </View>
                      <View style={s.insertSlotLine} />
                    </Pressable>
                  );
                };

                return (
                  <>
                    {blocks.map((blk, idx) => {
                      const meta = BLOCK_META[blk.type];
                      const isDraggingThis = draggingBlockId === blk.id;

                      const boxStyle =
                        blk.type === 'blue-box'
                          ? s.cardBlue
                          : blk.type === 'quote-box'
                            ? s.cardGrey
                            : blk.type === 'red-box'
                              ? s.cardRed
                              : blk.type === 'callout'
                                ? s.cardCallout
                                : blk.type === 'heading'
                                  ? s.cardHeading
                                  : blk.type === 'math'
                                    ? s.cardMath
                                    : null;

                      const prevIsText = idx > 0 && blocks[idx - 1].type === 'text';
                      const canSplitPara =
                        blk.type === 'text' &&
                        (blk.content.includes('\n') || blk.content.trim().length >= 10);

                      return (
                        <React.Fragment key={blk.id}>
                          {renderInsertSlot(idx, idx === 0 ? '+ 顶部插入块' : '+ 块间插入')}
                          <View
                            onLayout={(e) => {
                              const { y, height } = e.nativeEvent.layout;
                              blockLayoutsRef.current[blk.id] = { y, height };
                            }}
                            style={[
                              s.blockCard,
                              boxStyle,
                              isDraggingThis && s.blockCardPlaceholder,
                            ]}
                          >
                            {/* 块头部：真拖动手柄 + 类型标签 + 拆分/合并/微调/删除 */}
                            <View style={s.blockHeader}>
                              <View style={s.blockHeaderLeft}>
                                <BlockDragHandle
                                  active={isDraggingThis}
                                  onStart={(py) => startBlockDrag(blk.id, idx, py)}
                                  onMove={(dy, py) => moveBlockDrag(blk.id, idx, dy, py)}
                                  onEnd={(dy, py) => endBlockDrag(blk.id, idx, dy, py)}
                                  colors={colors}
                                />
                                <Text style={s.blockBadge}>
                                  {blk.type === 'heading'
                                    ? `H${blk.level ?? 2}${headingNumbers[blk.id] ? ` · ${headingNumbers[blk.id]}` : ''}`
                                    : blk.type === 'callout'
                                      ? '※ 提示条'
                                      : meta.badge}
                                </Text>
                                {blk.recordingSec && blk.recordingSec > 0 ? (
                                  <Pressable
                                    style={s.recBadge}
                                    onPress={() => updateBlock(blk.id, { recordingSec: undefined })}
                                    accessibilityLabel="清除该块录音时长"
                                  >
                                    <Text style={s.recBadgeText}>
                                      录 {formatDurationClock(blk.recordingSec)} ×
                                    </Text>
                                  </Pressable>
                                ) : null}
                              </View>

                            <View style={s.blockActions}>
                              {/* 正文块拆分与合并操作 */}
                              {blk.type === 'text' && blk.content.trim().length >= 2 && (
                                <Pressable
                                  style={[s.blkBtn, s.blkBtnSplit]}
                                  onPress={() => {
                                    const sel = blockSelRef.current[blk.id];
                                    const splitNext = splitTextBlockAtOffset(blocks, blk.id, sel?.start);
                                    const newSecond = splitNext[idx + 1];
                                    commitBlocks(splitNext, false, 'discrete');
                                    if (newSecond) {
                                      activeBlockIdRef.current = newSecond.id;
                                      refocusBlockInput(newSecond.id);
                                    }
                                  }}
                                >
                                  <Text style={s.blkBtnSplitText}>光标拆</Text>
                                </Pressable>
                              )}
                              {canSplitPara && (
                                <Pressable
                                  style={[s.blkBtn, s.blkBtnSplit]}
                                  onPress={() => {
                                    const splitNext = splitTextBlockByParagraphs(blocks, blk.id);
                                    commitBlocks(splitNext, false, 'discrete');
                                    refocusBlockInput(splitNext[idx]?.id ?? blk.id);
                                  }}
                                >
                                  <Text style={s.blkBtnSplitText}>拆段</Text>
                                </Pressable>
                              )}
                              {blk.type === 'text' && prevIsText && (
                                <Pressable
                                  style={s.blkBtn}
                                  onPress={() => {
                                    const merged = mergeTextBlockWithPrev(blocks, blk.id);
                                    commitBlocks(merged, false, 'discrete');
                                    const targetId = merged[Math.max(0, idx - 1)]?.id ?? null;
                                    if (targetId) {
                                      activeBlockIdRef.current = targetId;
                                      refocusBlockInput(targetId);
                                    }
                                  }}
                                >
                                  <Text style={s.blkBtnText}>并上</Text>
                                </Pressable>
                              )}

                              <Pressable
                                style={[s.blkBtn, idx === 0 && s.blkBtnDisabled]}
                                disabled={idx === 0}
                                onPress={() => moveBlockToIndex(idx, idx - 1)}
                              >
                                <Text style={s.blkBtnText}>↑</Text>
                              </Pressable>
                              <Pressable
                                style={[s.blkBtn, idx === blocks.length - 1 && s.blkBtnDisabled]}
                                disabled={idx === blocks.length - 1}
                                onPress={() => moveBlockToIndex(idx, idx + 1)}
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

                          {/* 块体内容 */}
                          {blk.type === 'heading' ? (
                            <View style={s.headingWrap}>
                              <View style={s.headingLevelRow}>
                                {HEADING_LEVELS.map((lv) => {
                                  const on = (blk.level ?? 2) === lv;
                                  return (
                                    <Pressable
                                      key={lv}
                                      style={[s.lvChip, on && s.lvChipActive]}
                                      onPress={() => updateBlock(blk.id, { level: lv })}
                                    >
                                      <Text style={[s.lvChipText, on && s.lvChipTextActive]}>H{lv}</Text>
                                    </Pressable>
                                  );
                                })}
                              </View>
                              <View style={s.headingInputRow}>
                                {headingNumbers[blk.id] ? (
                                  <Text
                                    style={[
                                      s.headingNumPreview,
                                      { fontSize: HEADING_FONT_SIZES[blk.level ?? 2] },
                                    ]}
                                  >
                                    {headingNumbers[blk.id]}
                                  </Text>
                                ) : null}
                                <TextInput
                                  ref={(node) => { blockInputRefs.current[blk.id] = node; }}
                                  style={[
                                    s.headingInput,
                                    { fontSize: HEADING_FONT_SIZES[blk.level ?? 2] },
                                  ]}
                                  value={blk.content}
                                  onTouchStart={(e) => kbFocus.recordTapY(e.nativeEvent.pageY)}
                                  onFocus={() => {
                                    manualDismissRef.current = false;
                                    activeBlockIdRef.current = blk.id;
                                    kbFocus.notifyInputFocus({
                                      node: blockInputRefs.current[blk.id] ?? null,
                                      text: blk.content,
                                    });
                                  }}
                                  onChangeText={(v) => updateBlock(blk.id, { content: v }, false, 'typing')}
                                  blurOnSubmit={false}
                                  onSubmitEditing={() => {
                                    insertBlockAfterFocus({ id: nextBlockId(), type: 'text', content: '' }, true);
                                  }}
                                  placeholder={`输入 H${blk.level ?? 2} 标题文字…`}
                                  placeholderTextColor={colors.textLight}
                                />
                              </View>
                            </View>
                          ) : blk.type === 'math' ? (
                            <MathBlockCard
                              content={blk.content}
                              registerInput={(node) => { blockInputRefs.current[blk.id] = node; }}
                              onTapY={(y) => kbFocus.recordTapY(y)}
                              onFocus={() => {
                                manualDismissRef.current = false;
                                activeBlockIdRef.current = blk.id;
                              }}
                              onFocusNode={(node, txt) => {
                                kbFocus.notifyInputFocus({ node, text: txt, lineHeight: 20 });
                              }}
                              onSelectionMeta={(node, txt, st) => {
                                kbFocus.notifySelectionChange({ node, text: txt, selectionStart: st, lineHeight: 20 });
                              }}
                              onChange={(v, kind = 'typing') => updateBlock(blk.id, { content: v }, false, kind)}
                              onOpenSymbols={() => {
                                activeBlockIdRef.current = blk.id;
                                setSymbolsVisible(true);
                              }}
                            />
                          ) : blk.type === 'hr' ? (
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
                                ref={(node) => { blockInputRefs.current[blk.id] = node; }}
                                style={s.inlineField}
                                value={blk.title ?? ''}
                                onTouchStart={(e) => kbFocus.recordTapY(e.nativeEvent.pageY)}
                                onFocus={() => {
                                  manualDismissRef.current = false;
                                  activeBlockIdRef.current = blk.id;
                                  kbFocus.notifyInputFocus({ node: blockInputRefs.current[blk.id] ?? null });
                                }}
                                onChangeText={(v) => updateBlock(blk.id, { title: v }, false, 'typing')}
                                blurOnSubmit={false}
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
                                    assetInsertIndexRef.current = null;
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
                                  onTouchStart={(e) => kbFocus.recordTapY(e.nativeEvent.pageY)}
                                  onChangeText={(v) => updateBlock(blk.id, { title: v }, false, 'typing')}
                                  blurOnSubmit={false}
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
                                  ref={(node) => { blockInputRefs.current[blk.id] = node; }}
                                  style={s.blockInput}
                                  value={blk.content}
                                  onTouchStart={(e) => kbFocus.recordTapY(e.nativeEvent.pageY)}
                                  onFocus={() => {
                                    manualDismissRef.current = false;
                                    activeBlockIdRef.current = blk.id;
                                    kbFocus.notifyInputFocus({
                                      node: blockInputRefs.current[blk.id] ?? null,
                                      text: blk.content,
                                      lineHeight: FONT.lineHeight,
                                    });
                                  }}
                                  onSelectionChange={(e) => {
                                    kbFocus.notifySelectionChange({
                                      node: blockInputRefs.current[blk.id] ?? null,
                                      text: blk.content,
                                      selectionStart: e.nativeEvent.selection.start,
                                      lineHeight: FONT.lineHeight,
                                    });
                                  }}
                                  onChangeText={(v) => updateBlock(blk.id, { content: v }, false, 'typing')}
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
                                onTouchStart={(e) => kbFocus.recordTapY(e.nativeEvent.pageY)}
                                onChangeText={(v) => updateBlock(blk.id, { title: v }, false, 'typing')}
                                blurOnSubmit={false}
                                placeholder="语言（如 js / python / html）"
                                placeholderTextColor={colors.textLight}
                                autoCapitalize="none"
                              />
                              <TextInput
                                ref={(node) => { blockInputRefs.current[blk.id] = node; }}
                                style={[s.blockInput, s.monoInput]}
                                value={blk.content}
                                onTouchStart={(e) => kbFocus.recordTapY(e.nativeEvent.pageY)}
                                onFocus={() => {
                                  manualDismissRef.current = false;
                                  activeBlockIdRef.current = blk.id;
                                  kbFocus.notifyInputFocus({
                                    node: blockInputRefs.current[blk.id] ?? null,
                                    text: blk.content,
                                    lineHeight: FONT.lineHeight,
                                  });
                                }}
                                onSelectionChange={(e) => {
                                  kbFocus.notifySelectionChange({
                                    node: blockInputRefs.current[blk.id] ?? null,
                                    text: blk.content,
                                    selectionStart: e.nativeEvent.selection.start,
                                    lineHeight: FONT.lineHeight,
                                  });
                                }}
                                onChangeText={(v) => updateBlock(blk.id, { content: v }, false, 'typing')}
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
                            /* 正文块 / 蓝框 / 灰引 / 红警 / Callout：使用内联附着脚注组件 */
                            <InlineFootnoteText
                              content={blk.content}
                              footnotes={footnotes}
                              allowFootnotes={!isKnowledge}
                              italic={blk.type === 'quote-box'}
                              keepKeyboard={keepKeyboard}
                              keyboardVisible={kbFocus.keyboardVisible}
                              registerPrimaryInput={(node) => { blockInputRefs.current[blk.id] = node; }}
                              onTapY={(y) => kbFocus.recordTapY(y)}
                              placeholder={
                                blk.type === 'text'
                                  ? isKnowledge
                                    ? '撰写词条正文段（支持行内公式 $...$）…'
                                    : '撰写正文段落（长段可点右上「光标拆 / 拆段」，工具栏点「插脚注」自动附着小块）…'
                                  : `填写${meta.label}内容…`
                              }
                              autoExpandFn={autoExpandFn?.blockId === blk.id ? autoExpandFn.num : null}
                              onClearAutoExpand={() => setAutoExpandFn(null)}
                              onFocus={() => {
                                manualDismissRef.current = false;
                                activeBlockIdRef.current = blk.id;
                              }}
                              onFocusNode={(node, txt, selSt) => {
                                kbFocus.notifyInputFocus({
                                  node,
                                  text: txt,
                                  selectionStart: selSt,
                                  lineHeight: FONT.lineHeight,
                                });
                              }}
                              onSelectionOffset={(st, en) => {
                                activeBlockIdRef.current = blk.id;
                                blockSelRef.current[blk.id] = { start: st, end: en };
                              }}
                              onSelectionMeta={(node, txt, st) => {
                                kbFocus.notifySelectionChange({
                                  node,
                                  text: txt,
                                  selectionStart: st,
                                  lineHeight: FONT.lineHeight,
                                });
                              }}
                              onChangeContent={(v) => updateBlock(blk.id, { content: v }, false, 'typing')}
                              onUpdateFootnoteText={handleUpdateFootnoteText}
                              onDeleteFootnote={handleDeleteFootnote}
                              onMoveFootnoteCommit={(v) => updateBlock(blk.id, { content: v }, true, 'discrete')}
                              onDragLockScroll={setFnDragLockScroll}
                            />
                          )}
                        </View>
                      </React.Fragment>
                    );
                  })}

                  {insertSlotIndex === blocks.length && renderInsertSlot(blocks.length)}
                </>
              );
            })()
            )}

            {/* 底部快捷添加区（紧凑排序模式下隐藏） */}
            {!sortMode && (
              <View style={s.quickAddRow}>
                <Pressable
                  style={s.addBlockBtn}
                  onPress={() => insertBlockAtIndex(blocks.length, createEmptyBlock('text'), true)}
                >
                  <Text style={s.addBlockText}>+ 正文段</Text>
                </Pressable>
                <Pressable
                  style={s.addBlockBtn}
                  onPress={() => insertBlockAtIndex(blocks.length, createEmptyBlock('heading', 2), true)}
                >
                  <Text style={s.addBlockText}>+ 标题块</Text>
                </Pressable>
                <Pressable
                  style={s.addBlockBtn}
                  onPress={() => insertBlockAtIndex(blocks.length, createEmptyBlock('math'), true)}
                >
                  <Text style={s.addBlockText}>+ 公式块</Text>
                </Pressable>
                <Pressable
                  style={[s.addBlockBtn, insertSlotIndex === blocks.length && s.addBlockBtnActive]}
                  onPress={() =>
                    setInsertSlotIndex((cur) => (cur === blocks.length ? null : blocks.length))
                  }
                >
                  <Text
                    style={[s.addBlockText, insertSlotIndex === blocks.length && s.addBlockTextActive]}
                  >
                    + 更多
                  </Text>
                </Pressable>
              </View>
            )}

            {/* 绝对定位拖动落点指示条（Animated 驱动，拖动全程 0 布局抖动 / 0 编辑器重渲染） */}
            <Animated.View
              pointerEvents="none"
              style={[
                s.dropLineAbs,
                {
                  opacity: dropLineOpacityAnim,
                  transform: [{ translateY: dropLineTopAnim }],
                },
              ]}
            >
              <View style={s.dropLineCap} />
              <View style={s.dropLineBar} />
              <View style={s.dropLineCap} />
            </Animated.View>
          </ScrollView>
        )}

        {/* 拖动浮层：紧凑跟随预览卡 + 上下边缘加速指示条（独立轻组件） */}
        <DragGhostOverlay ref={dragOverlayRef} colors={colors} />

        {/* 软件内右侧快速滑动滑块（零重渲染同步，长篇内容丝滑速滑） */}
        <FastScrollSlider
          ref={sliderRef}
          scrollRef={scrollRef}
          hidden={draggingBlockId !== null || fnDragLockScroll}
          onDragStart={kbFocus.markManualScroll}
          onScrollRefUpdate={(y) => {
            localScrollRef.current = y;
          }}
          onScrollEnd={handleScrollCommit}
          formatLabel={
            mode === 'blocks' && blocks.length > 1
              ? (ratio, targetY) => {
                  const curBlocks = blocksRef.current;
                  const pct = Math.round(ratio * 100);
                  let curIdx = 0;
                  for (let i = 0; i < curBlocks.length; i++) {
                    const lay = blockLayoutsRef.current[curBlocks[i].id];
                    if (lay && lay.y <= targetY + 40) curIdx = i;
                  }
                  return `第 ${curIdx + 1}/${curBlocks.length} 块 · ${pct}%`;
                }
              : undefined
          }
        />
      </View>

      {/* 底部状态栏：键盘常驻开关 + 手动收起按钮 + 作者实写字数统计 */}
      <View style={s.statusBar}>
        <View style={s.kbControls}>
          <Pressable
            style={[s.kbBtn, keepKeyboard && s.kbBtnOn]}
            onPress={() => setKeepKeyboard((v) => !v)}
          >
            <Text style={[s.kbBtnText, keepKeyboard && s.kbBtnTextOn]}>
              {keepKeyboard ? '键盘常驻:开' : '键盘常驻:关'}
            </Text>
          </Pressable>
          {kbFocus.keyboardVisible && (
            <Pressable style={s.kbHideBtn} onPress={dismissKeyboardManually}>
              <Text style={s.kbHideText}>▾ 收起键盘</Text>
            </Pressable>
          )}
        </View>
        <Text style={s.counterText}>
          正文 {wordStats.bodyChars} 字
          {wordStats.footnoteChars > 0 ? ` · 脚注 ${wordStats.footnoteChars} 字` : ''}
        </Text>
      </View>

      {/* 资产与图片索引弹窗 */}
      <AssetPickerModal
        visible={assetPickerVisible}
        currentDir={effectiveDir}
        initialScope="image"
        onClose={() => {
          assetInsertIndexRef.current = null;
          setAssetPickerVisible(false);
          setAssetTargetBlockId(null);
        }}
        onSelect={handleAssetSelected}
      />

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

      {/* 数学符号与矩阵快捷面板 */}
      <Modal
        visible={symbolsVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setSymbolsVisible(false)}
      >
        <View style={s.modalOverlay}>
          <View style={s.modalPanel}>
            <Text style={s.modalTitle}>数学符号与矩阵</Text>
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

      <VoiceInputModal
        visible={voiceModalVisible}
        onClose={() => setVoiceModalVisible(false)}
        onInsertResult={handleVoiceInsert}
        canFillRecordingDuration={!isKnowledge && Boolean(onRecordingDurationChange)}
        onOpenModelManager={() => router.push('/asr-models')}
      />
    </View>
  );
}

const createStyles = (COLORS: Palette) =>
  StyleSheet.create({
    container: { flex: 1 },
    toolbarRow: {
      flexDirection: 'row',
      alignItems: 'center',
      borderBottomWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bgSubtle,
      paddingVertical: SPACING.xs,
      paddingHorizontal: SPACING.sm,
    },
    historyPinned: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingRight: SPACING.xs + 2,
      marginRight: SPACING.xs + 2,
      borderRightWidth: 1,
      borderColor: COLORS.border,
    },
    histBtn: {
      borderWidth: 1,
      borderColor: COLORS.accent,
      backgroundColor: COLORS.infoBg,
      paddingVertical: 4,
      paddingHorizontal: 9,
      justifyContent: 'center',
      alignItems: 'center',
    },
    histBtnDisabled: {
      borderColor: COLORS.border,
      backgroundColor: COLORS.bg,
      opacity: 0.4,
    },
    histBtnText: { fontSize: 14, color: COLORS.accent, fontWeight: '700' },
    histBtnTextDisabled: { color: COLORS.textLight },
    toolbarScroll: { flex: 1 },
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
    toolBtnSortActive: { borderColor: COLORS.accent, backgroundColor: COLORS.accent },
    toolBtnTemplates: { borderColor: COLORS.accent, backgroundColor: COLORS.infoBg },
    toolBtnSection: { borderColor: COLORS.accent, backgroundColor: COLORS.bgMuted },
    toolBtnSymbols: { borderColor: COLORS.border, backgroundColor: COLORS.bg },
    toolText: { fontSize: 13, color: COLORS.text, fontWeight: '500' },
    toolTextAccent: { color: COLORS.accent, fontWeight: '600' },
    toolTextSortActive: { color: '#fff', fontWeight: '700' },
    scrollWrap: { flex: 1, position: 'relative' },
    scrollArea: { flex: 1, backgroundColor: COLORS.bg },
    rawScrollContent: { flexGrow: 1 },
    editor: {
      padding: SPACING.md,
      paddingRight: SPACING.md + 10,
      paddingBottom: SPACING.xl,
      fontSize: FONT.size,
      fontFamily: FONT.mono,
      lineHeight: FONT.lineHeight,
      color: COLORS.text,
      backgroundColor: COLORS.bg,
      textAlignVertical: 'top',
    },
    blocksContainer: {
      position: 'relative',
      paddingLeft: SPACING.sm,
      paddingRight: SPACING.sm + 16,
      paddingTop: SPACING.xs,
      paddingBottom: SPACING.xl,
      gap: 2,
    },
    sortContainer: {
      position: 'relative',
      paddingLeft: SPACING.sm,
      paddingRight: SPACING.sm + 16,
      paddingTop: SPACING.sm,
      paddingBottom: SPACING.xl,
      gap: 8,
    },
    sortBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
      borderWidth: 1,
      borderColor: COLORS.accent,
      backgroundColor: COLORS.infoBg,
      paddingHorizontal: SPACING.sm,
      paddingVertical: 6,
      marginBottom: 2,
    },
    sortBannerText: {
      flex: 1,
      fontSize: 11.5,
      color: COLORS.accent,
      lineHeight: 16,
    },
    sortDoneBtn: {
      backgroundColor: COLORS.accent,
      paddingHorizontal: 10,
      paddingVertical: 4,
    },
    sortDoneText: {
      fontSize: 12,
      color: '#fff',
      fontWeight: '700',
    },
    sortCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      borderWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bg,
      paddingHorizontal: 6,
      paddingVertical: 7,
      minHeight: 44,
    },
    sortIndex: {
      width: 22,
      textAlign: 'center',
      fontSize: 11.5,
      fontWeight: '700',
      color: COLORS.accent,
    },
    sortBadge: {
      fontSize: 10.5,
      fontWeight: '700',
      color: COLORS.textSecondary,
      backgroundColor: COLORS.bgMuted,
      borderWidth: 1,
      borderColor: COLORS.border,
      paddingHorizontal: 5,
      paddingVertical: 1,
    },
    sortSummary: {
      flex: 1,
      fontSize: 12.5,
      color: COLORS.text,
    },
    sortQuickBtns: {
      flexDirection: 'row',
      gap: 3,
    },
    insertSlotRow: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: 3,
      gap: 6,
    },
    insertSlotHidden: {
      opacity: 0,
    },
    insertSlotLine: {
      flex: 1,
      height: 1,
      backgroundColor: COLORS.border,
      opacity: 0.65,
    },
    insertSlotPill: {
      borderWidth: 1,
      borderStyle: 'dashed',
      borderColor: COLORS.borderDark,
      backgroundColor: COLORS.bgSubtle,
      paddingHorizontal: 8,
      paddingVertical: 1,
    },
    insertSlotPillText: {
      fontSize: 10.5,
      color: COLORS.textLight,
      fontWeight: '600',
    },
    insertPanel: {
      borderWidth: 1,
      borderColor: COLORS.accent,
      backgroundColor: COLORS.infoBg,
      padding: SPACING.xs + 2,
      marginVertical: 4,
    },
    insertPanelHead: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: 6,
    },
    insertPanelTitle: {
      fontSize: 11.5,
      fontWeight: '700',
      color: COLORS.accent,
    },
    insertCloseBtn: {
      borderWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bg,
      paddingHorizontal: 7,
      paddingVertical: 2,
    },
    insertCloseText: {
      fontSize: 11,
      color: COLORS.textSecondary,
      fontWeight: '600',
    },
    insertChipWrap: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 6,
    },
    insertChip: {
      borderWidth: 1,
      borderColor: COLORS.accent,
      backgroundColor: COLORS.bg,
      paddingHorizontal: 9,
      paddingVertical: 5,
    },
    insertChipText: {
      fontSize: 12,
      color: COLORS.accent,
      fontWeight: '600',
    },
    dragOverlayWrap: {
      ...StyleSheet.absoluteFillObject,
      zIndex: 110,
    },
    dragGhostCard: {
      position: 'absolute',
      top: 0,
      left: SPACING.sm,
      right: SPACING.sm + 16,
      height: GHOST_HEIGHT,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 8,
      backgroundColor: COLORS.bg,
      borderWidth: 2,
      borderColor: COLORS.accent,
      elevation: 8,
      shadowColor: '#000',
      shadowOpacity: 0.18,
      shadowRadius: 8,
      shadowOffset: { width: 0, height: 4 },
    },
    dragGhostGrip: {
      backgroundColor: COLORS.accent,
      paddingHorizontal: 6,
      paddingVertical: 4,
    },
    dragGhostGripText: {
      fontSize: 12,
      fontWeight: '700',
      color: '#fff',
      letterSpacing: -1,
    },
    dragGhostBadge: {
      fontSize: 11,
      fontWeight: '700',
      color: COLORS.accent,
      backgroundColor: COLORS.infoBg,
      borderWidth: 1,
      borderColor: COLORS.accent,
      paddingHorizontal: 5,
      paddingVertical: 2,
    },
    dragGhostSummary: {
      flex: 1,
      fontSize: 12.5,
      color: COLORS.text,
      fontWeight: '600',
    },
    dragGhostTarget: {
      borderWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bgSubtle,
      paddingHorizontal: 6,
      paddingVertical: 3,
    },
    dragGhostTargetMoved: {
      borderColor: COLORS.accent,
      backgroundColor: COLORS.accent,
    },
    dragGhostTargetText: {
      fontSize: 11,
      color: COLORS.textLight,
      fontWeight: '600',
    },
    dragGhostTargetTextMoved: {
      color: '#fff',
      fontWeight: '700',
    },
    dropLineAbs: {
      position: 'absolute',
      top: 0,
      left: SPACING.sm,
      right: SPACING.sm + 16,
      flexDirection: 'row',
      alignItems: 'center',
      zIndex: 90,
    },
    dropLineCap: {
      width: 7,
      height: 7,
      backgroundColor: COLORS.accent,
    },
    dropLineBar: {
      flex: 1,
      height: 3,
      backgroundColor: COLORS.accent,
    },
    edgeAutoBar: {
      position: 'absolute',
      left: 0,
      right: 0,
      paddingVertical: 4,
      backgroundColor: COLORS.accent,
      alignItems: 'center',
      justifyContent: 'center',
      opacity: 0.92,
      zIndex: 120,
    },
    edgeAutoTop: { top: 0 },
    edgeAutoBottom: { bottom: 0 },
    edgeAutoText: {
      fontSize: 11.5,
      fontWeight: '700',
      color: '#fff',
      letterSpacing: 0.4,
    },
    blockCard: {
      borderWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bg,
      padding: SPACING.sm,
    },
    blockCardPlaceholder: {
      opacity: 0.32,
      borderColor: COLORS.accent,
      borderStyle: 'dashed',
    },
    cardHeading: {
      borderLeftWidth: 4,
      borderLeftColor: COLORS.accent,
      backgroundColor: COLORS.bgSubtle,
    },
    cardMath: {
      borderLeftWidth: 4,
      borderLeftColor: COLORS.accent,
      backgroundColor: COLORS.bg,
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
      marginBottom: 6,
      gap: 6,
    },
    blockHeaderLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    dragHandle: {
      minWidth: 34,
      minHeight: 26,
      paddingHorizontal: 8,
      paddingVertical: 3,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: COLORS.borderDark,
      backgroundColor: COLORS.bgSubtle,
    },
    dragHandleActive: {
      borderColor: COLORS.accent,
      backgroundColor: COLORS.accent,
    },
    dragHandleText: {
      fontSize: 12,
      fontWeight: '700',
      color: COLORS.textLight,
      letterSpacing: -1,
    },
    dragHandleTextActive: {
      color: '#fff',
    },
    blockBadge: {
      fontSize: 11,
      fontWeight: '700',
      color: COLORS.textLight,
      letterSpacing: 0.4,
    },
    recBadge: {
      borderWidth: 1,
      borderColor: COLORS.accent,
      backgroundColor: COLORS.infoBg,
      paddingHorizontal: 5,
      paddingVertical: 1,
    },
    recBadgeText: {
      fontSize: 10,
      fontWeight: '600',
      color: COLORS.accent,
    },
    blockActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, justifyContent: 'flex-end' },
    blkBtn: {
      borderWidth: 1,
      borderColor: COLORS.border,
      paddingHorizontal: 7,
      paddingVertical: 2,
      backgroundColor: COLORS.bgSubtle,
    },
    blkBtnSplit: {
      borderColor: COLORS.accent,
      backgroundColor: COLORS.infoBg,
    },
    blkBtnSplitText: {
      fontSize: 11,
      color: COLORS.accent,
      fontWeight: '600',
    },
    blkBtnDisabled: { opacity: 0.35 },
    blkBtnText: { fontSize: 11, color: COLORS.textSecondary, fontWeight: '600' },
    blkBtnDel: { borderColor: COLORS.danger },
    blkBtnDelText: { fontSize: 11, color: COLORS.danger, fontWeight: '600' },
    headingWrap: { gap: 6 },
    headingLevelRow: { flexDirection: 'row', gap: 5 },
    lvChip: {
      borderWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bg,
      paddingHorizontal: 8,
      paddingVertical: 2,
    },
    lvChipActive: { borderColor: COLORS.accent, backgroundColor: COLORS.accent },
    lvChipText: { fontSize: 11.5, fontWeight: '700', color: COLORS.textSecondary },
    lvChipTextActive: { color: '#fff' },
    headingInputRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    headingNumPreview: { fontWeight: '700', color: COLORS.accent },
    headingInput: {
      flex: 1,
      fontWeight: '700',
      color: COLORS.text,
      paddingVertical: 3,
    },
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
    quickAddRow: {
      flexDirection: 'row',
      gap: SPACING.xs,
      marginTop: SPACING.xs,
    },
    addBlockBtn: {
      flex: 1,
      borderWidth: 1,
      borderStyle: 'dashed',
      borderColor: COLORS.border,
      paddingVertical: 10,
      alignItems: 'center',
      backgroundColor: COLORS.bgSubtle,
    },
    addBlockBtnActive: {
      borderColor: COLORS.accent,
      borderStyle: 'solid',
      backgroundColor: COLORS.infoBg,
    },
    addBlockText: { fontSize: 12.5, color: COLORS.textSecondary, fontWeight: '600' },
    addBlockTextActive: { color: COLORS.accent },
    statusBar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: SPACING.xs,
      paddingHorizontal: SPACING.sm,
      paddingVertical: 5,
      backgroundColor: COLORS.bgSubtle,
      borderTopWidth: 1,
      borderColor: COLORS.border,
    },
    kbControls: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    kbBtn: {
      borderWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bg,
      paddingHorizontal: 7,
      paddingVertical: 2,
    },
    kbBtnOn: {
      borderColor: COLORS.accent,
      backgroundColor: COLORS.infoBg,
    },
    kbBtnText: { fontSize: 11, color: COLORS.textLight, fontWeight: '600' },
    kbBtnTextOn: { color: COLORS.accent },
    kbHideBtn: {
      borderWidth: 1,
      borderColor: COLORS.accent,
      backgroundColor: COLORS.accent,
      paddingHorizontal: 7,
      paddingVertical: 2,
    },
    kbHideText: { fontSize: 11, color: '#fff', fontWeight: '700' },
    counterText: {
      fontSize: 11.5,
      color: COLORS.textLight,
      textAlign: 'right',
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
