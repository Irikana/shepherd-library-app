// 只读浏览视图：锁定（不可编辑）状态下替代输入框使用。
// 需求背景：正文与源码标签页锁定后，Android 上 editable=false 的 TextInput 自身不再响应滚动，
// 用户既滑不动也看不了全文。此处用 ScrollView + 分段 Text 实现「可滑动浏览、绝对不可编辑」。
// 任务 6：透传 scrollPosition 与 onScroll，使锁定前后与解锁前后的浏览位置无缝跟进。
import React, { useMemo, useRef } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { FONT, SPACING, useTheme, type Palette } from '../theme';
import { countAuthorWords } from '../lib/word-count';
import { FastScrollSlider, type FastScrollSliderHandle } from './FastScrollSlider';

/** 每个 Text 块最多承载的行数（按行高约 21px 计，单块约 2900px，远离纹理上限） */
const LINES_PER_CHUNK = 140;

/** 超长单行（压缩过的 HTML）按字符数二次切分，避免单行本身就撑爆视图 */
const MAX_LINE_CHARS = 400;

export interface ReadOnlyTextProps {
  text: string;
  /** 脚注数组（用于统计作者实写总字数） */
  footnotes?: string[];
  /** 等宽（源码）还是正文字体 */
  mono?: boolean;
  /** 顶部提示（如「已锁定：可滑动浏览，不可编辑」） */
  hint?: string;
  /** 外部传入的当前滚动偏移（像素），挂载或内容就绪时恢复到此位置 */
  scrollPosition?: number;
  /** 滚动时同步回父级，保证解锁后位置继续跟进 */
  onScroll?: (y: number) => void;
  /** 是否按正文口径统计字数（默认 false 用于源码，true 用于 Markdown 正文） */
  countAsProse?: boolean;
}

function splitChunks(text: string): string[] {
  const lines = text.split('\n');
  const normalized: string[] = [];
  for (const line of lines) {
    if (line.length <= MAX_LINE_CHARS) {
      normalized.push(line);
      continue;
    }
    for (let i = 0; i < line.length; i += MAX_LINE_CHARS) {
      normalized.push(line.slice(i, i + MAX_LINE_CHARS));
    }
  }
  const chunks: string[] = [];
  for (let i = 0; i < normalized.length; i += LINES_PER_CHUNK) {
    chunks.push(normalized.slice(i, i + LINES_PER_CHUNK).join('\n'));
  }
  return chunks.length ? chunks : [''];
}

export function ReadOnlyText({
  text,
  footnotes = [],
  mono = false,
  hint,
  scrollPosition = 0,
  onScroll,
  countAsProse = false,
}: ReadOnlyTextProps) {
  const { colors } = useTheme();
  const s = useMemo(() => createStyles(colors), [colors]);
  const chunks = useMemo(() => splitChunks(text), [text]);
  const scrollRef = useRef<ScrollView>(null);
  const sliderRef = useRef<FastScrollSliderHandle>(null);
  const localScrollRef = useRef(scrollPosition);
  const viewportHRef = useRef(0);
  const contentHRef = useRef(0);
  const restoredRef = useRef(false);

  const restoreScroll = () => {
    if (!restoredRef.current && scrollPosition > 0) {
      restoredRef.current = true;
      requestAnimationFrame(() => {
        scrollRef.current?.scrollTo({ y: scrollPosition, animated: false });
        sliderRef.current?.syncScroll(scrollPosition);
      });
    }
  };

  const wordStats = useMemo(
    () => (countAsProse ? countAuthorWords(text, footnotes) : null),
    [countAsProse, text, footnotes],
  );

  return (
    <View style={s.container}>
      {hint ? (
        <View style={s.hintBar}>
          <Text style={s.hintText}>{hint}</Text>
        </View>
      ) : null}
      <View style={s.scrollWrap}>
        <ScrollView
          ref={scrollRef}
          style={s.scroll}
          contentContainerStyle={s.scrollContent}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          onLayout={(e) => {
            viewportHRef.current = e.nativeEvent.layout.height;
            sliderRef.current?.setMetrics(viewportHRef.current, contentHRef.current);
            restoreScroll();
          }}
          onContentSizeChange={(_w, h) => {
            contentHRef.current = h;
            sliderRef.current?.setMetrics(viewportHRef.current, contentHRef.current);
            restoreScroll();
          }}
          scrollEventThrottle={16}
          onScroll={(e) => {
            const y = e.nativeEvent.contentOffset.y;
            localScrollRef.current = y;
            sliderRef.current?.syncScroll(y);
          }}
          onScrollEndDrag={() => onScroll?.(localScrollRef.current)}
          onMomentumScrollEnd={() => onScroll?.(localScrollRef.current)}
        >
          {chunks.map((chunk, i) => (
            <Text key={i} style={[s.text, mono ? s.mono : s.prose]} selectable>
              {chunk}
            </Text>
          ))}
        </ScrollView>
        <FastScrollSlider
          ref={sliderRef}
          scrollRef={scrollRef}
          onScrollRefUpdate={(y) => {
            localScrollRef.current = y;
          }}
          onScrollEnd={(y) => {
            localScrollRef.current = y;
            onScroll?.(y);
          }}
        />
      </View>
      <Text style={s.counter}>
        {wordStats
          ? `正文 ${wordStats.bodyChars} 字${wordStats.footnoteChars ? ` · 脚注 ${wordStats.footnoteChars} 字 · 共 ${wordStats.totalChars} 字` : ''}`
          : `${text.length} 字符`}
      </Text>
    </View>
  );
}

const createStyles = (COLORS: Palette) =>
  StyleSheet.create({
    container: { flex: 1, backgroundColor: COLORS.bg },
    hintBar: {
      paddingHorizontal: SPACING.md,
      paddingVertical: 4,
      backgroundColor: COLORS.bgMuted,
      borderBottomWidth: 1,
      borderColor: COLORS.border,
    },
    hintText: { fontSize: 11, color: COLORS.textLight },
    scrollWrap: { flex: 1 },
    scroll: { flex: 1 },
    scrollContent: { paddingLeft: SPACING.md, paddingRight: SPACING.md + 10, paddingTop: SPACING.md, paddingBottom: SPACING.xl },
    text: { color: COLORS.text },
    mono: { fontSize: 14, lineHeight: 21, fontFamily: 'monospace' },
    prose: { fontSize: FONT.size, lineHeight: FONT.lineHeight },
    counter: {
      textAlign: 'right',
      fontSize: 12,
      color: COLORS.textLight,
      padding: SPACING.xs,
      backgroundColor: COLORS.bgSubtle,
    },
  });
