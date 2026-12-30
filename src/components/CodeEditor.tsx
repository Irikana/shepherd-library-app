// 代码/正文编辑器：可滚动的多行文本编辑
// - 外层 ScrollView 唯一滚动容器 + keyboardShouldPersistTaps="always"，支持「键盘常驻」与手动「收起键盘」
// - 焦点避让软键盘（clicked line / cursor 自动滚至屏幕焦点区）
// - 集成 Undo / Redo（撤销与撤销撤销）
// - 支持与 ReadOnlyText 双向同步滚动偏移（锁定滑动后解锁无缝跟进）
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { ReadOnlyText } from './ReadOnlyText';
import { FastScrollSlider, type FastScrollSliderHandle } from './FastScrollSlider';
import { FONT, SPACING, useTheme, type Palette } from '../theme';
import {
  createHistoryState,
  recordHistory,
  redoHistory,
  syncExternalSnapshot,
  undoHistory,
  type EditorHistoryState,
} from '../lib/editor-history';
import { useKeyboardFocusController } from '../lib/keyboard-focus';

interface CodeEditorProps {
  value: string;
  onChangeText: (text: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
  /** 等宽字体（代码/HTML）还是正文字体（正文 HTML 编辑） */
  mono?: boolean;
  /** 是否可编辑（默认 true；锁定态由外部传入 false：可滑动浏览但不能编辑） */
  editable?: boolean;
  /** 滚动偏移同步（像素） */
  scrollPosition?: number;
  onScroll?: (y: number) => void;
}

export function CodeEditor({
  value,
  onChangeText,
  placeholder,
  autoFocus,
  mono = true,
  editable = true,
  scrollPosition,
  onScroll,
}: CodeEditorProps) {
  const { colors } = useTheme();
  const s = useMemo(() => createStyles(colors), [colors]);
  const scrollRef = useRef<ScrollView>(null);
  const sliderRef = useRef<FastScrollSliderHandle>(null);
  const inputRef = useRef<TextInput>(null);
  const localScrollRef = useRef(scrollPosition ?? 0);
  const viewportHRef = useRef(0);
  const contentHRef = useRef(0);
  const restoredRef = useRef(false);
  const [keepKeyboard, setKeepKeyboard] = useState(true);
  const kbFocus = useKeyboardFocusController(scrollRef, localScrollRef);

  const historyRef = useRef<EditorHistoryState>(createHistoryState({ value }));
  const isApplyingHistoryRef = useRef(false);
  const [historyMeta, setHistoryMeta] = useState({ canUndo: false, canRedo: false });

  const syncHistoryFlags = () => {
    const canUndo = historyRef.current.past.length > 0;
    const canRedo = historyRef.current.future.length > 0;
    setHistoryMeta((p) => (p.canUndo === canUndo && p.canRedo === canRedo ? p : { canUndo, canRedo }));
  };

  useEffect(() => {
    if (isApplyingHistoryRef.current) {
      isApplyingHistoryRef.current = false;
      return;
    }
    if (value !== historyRef.current.present.value) {
      historyRef.current = syncExternalSnapshot(historyRef.current, { value });
      syncHistoryFlags();
    }
  }, [value]);

  const currentPos = scrollPosition ?? localScrollRef.current;

  useEffect(() => {
    if (editable) restoredRef.current = false;
  }, [editable]);

  const restoreScroll = () => {
    if (!restoredRef.current && currentPos > 0) {
      restoredRef.current = true;
      requestAnimationFrame(() => {
        scrollRef.current?.scrollTo({ y: currentPos, animated: false });
        sliderRef.current?.syncScroll(currentPos);
      });
    }
  };

  const handleScrollCommit = (y: number) => {
    localScrollRef.current = y;
    onScroll?.(y);
  };

  const handleUndo = () => {
    const res = undoHistory(historyRef.current);
    if (!res.restored) return;
    historyRef.current = res.state;
    syncHistoryFlags();
    isApplyingHistoryRef.current = true;
    onChangeText(res.restored.value);
    if (keepKeyboard && kbFocus.kbVisibleRef.current) {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  };

  const handleRedo = () => {
    const res = redoHistory(historyRef.current);
    if (!res.restored) return;
    historyRef.current = res.state;
    syncHistoryFlags();
    isApplyingHistoryRef.current = true;
    onChangeText(res.restored.value);
    if (keepKeyboard && kbFocus.kbVisibleRef.current) {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  };

  const handleDismissKeyboard = () => {
    kbFocus.clearFocusedInput();
    inputRef.current?.blur();
    Keyboard.dismiss();
  };

  if (!editable) {
    return (
      <ReadOnlyText
        text={value}
        mono={mono}
        hint="已锁定：可上下滑动浏览，不能编辑（解锁后恢复编辑）"
        scrollPosition={currentPos}
        onScroll={handleScrollCommit}
      />
    );
  }

  const bottomPad = kbFocus.keyboardVisible
    ? Math.max(SPACING.xl + 48, Math.round(kbFocus.keyboardHeight * 0.55) + 96)
    : SPACING.xl + 40;

  return (
    <View style={s.container}>
      <View style={s.bar}>
        <View style={s.leftGroup}>
          <Pressable
            style={[s.histBtn, !historyMeta.canUndo && s.btnDisabled]}
            onPress={handleUndo}
            disabled={!historyMeta.canUndo}
          >
            <Text style={s.histText}>↶ 撤销</Text>
          </Pressable>
          <Pressable
            style={[s.histBtn, !historyMeta.canRedo && s.btnDisabled]}
            onPress={handleRedo}
            disabled={!historyMeta.canRedo}
          >
            <Text style={s.histText}>↷ 重做</Text>
          </Pressable>
        </View>
        <View style={s.rightGroup}>
          <Pressable
            style={[s.kbBtn, keepKeyboard && s.kbBtnOn]}
            onPress={() => setKeepKeyboard((v) => !v)}
          >
            <Text style={[s.kbText, keepKeyboard && s.kbTextOn]}>
              {keepKeyboard ? '键盘常驻:开' : '键盘常驻:关'}
            </Text>
          </Pressable>
          {kbFocus.keyboardVisible && (
            <Pressable style={s.kbHideBtn} onPress={handleDismissKeyboard}>
              <Text style={s.kbHideText}>▾ 收起</Text>
            </Pressable>
          )}
        </View>
      </View>

      <View style={s.scrollWrap}>
        <ScrollView
          ref={scrollRef}
          style={s.scrollArea}
          contentContainerStyle={[s.scrollContent, { paddingBottom: bottomPad }]}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="always"
          keyboardDismissMode={keepKeyboard ? 'none' : 'on-drag'}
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
            ref={inputRef}
            style={[s.editor, mono ? s.mono : s.prose]}
            value={value}
            onTouchStart={(e) => kbFocus.recordTapY(e.nativeEvent.pageY)}
            onFocus={() => kbFocus.notifyInputFocus({ node: inputRef.current, text: value, lineHeight: mono ? 21 : 24 })}
            onSelectionChange={(e) =>
              kbFocus.notifySelectionChange({
                node: inputRef.current,
                text: value,
                selectionStart: e.nativeEvent.selection.start,
                lineHeight: mono ? 21 : 24,
              })
            }
            onChangeText={(t) => {
              historyRef.current = recordHistory(historyRef.current, { value: t }, { kind: 'typing', targetKey: 'code' });
              syncHistoryFlags();
              onChangeText(t);
            }}
            placeholder={placeholder}
            placeholderTextColor={colors.textLight}
            multiline
            textAlignVertical="top"
            autoCapitalize="none"
            autoCorrect={false}
            autoFocus={autoFocus}
            editable
            scrollEnabled={false}
            showSoftInputOnFocus
          />
        </ScrollView>
        <FastScrollSlider
          ref={sliderRef}
          scrollRef={scrollRef}
          onDragStart={kbFocus.markManualScroll}
          onScrollRefUpdate={(y) => {
            localScrollRef.current = y;
          }}
          onScrollEnd={handleScrollCommit}
        />
      </View>
    </View>
  );
}

const createStyles = (COLORS: Palette) =>
  StyleSheet.create({
    container: { flex: 1 },
    bar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: SPACING.sm,
      paddingVertical: 4,
      borderBottomWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bgSubtle,
    },
    leftGroup: { flexDirection: 'row', gap: 6 },
    rightGroup: { flexDirection: 'row', gap: 6 },
    histBtn: {
      borderWidth: 1,
      borderColor: COLORS.accent,
      backgroundColor: COLORS.infoBg,
      paddingHorizontal: 8,
      paddingVertical: 3,
    },
    btnDisabled: { opacity: 0.38 },
    histText: { fontSize: 11.5, color: COLORS.accent, fontWeight: '600' },
    kbBtn: {
      borderWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bg,
      paddingHorizontal: 7,
      paddingVertical: 3,
    },
    kbBtnOn: { borderColor: COLORS.accent, backgroundColor: COLORS.infoBg },
    kbText: { fontSize: 11.5, color: COLORS.textLight, fontWeight: '600' },
    kbTextOn: { color: COLORS.accent },
    kbHideBtn: {
      borderWidth: 1,
      borderColor: COLORS.accent,
      backgroundColor: COLORS.accent,
      paddingHorizontal: 8,
      paddingVertical: 3,
    },
    kbHideText: { fontSize: 11.5, color: '#fff', fontWeight: '700' },
    scrollWrap: { flex: 1 },
    scrollArea: { flex: 1 },
    scrollContent: { flexGrow: 1 },
    editor: {
      padding: SPACING.md,
      paddingRight: SPACING.md + 10,
      paddingBottom: SPACING.xl,
      color: COLORS.text,
      backgroundColor: COLORS.bg,
      textAlignVertical: 'top',
    },
    mono: {
      fontSize: 14,
      lineHeight: 21,
      fontFamily: FONT.mono,
    },
    prose: {
      fontSize: 15,
      lineHeight: 24,
    },
  });
