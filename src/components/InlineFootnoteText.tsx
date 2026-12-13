// 正文内联附着脚注编辑器（支持键盘常驻衔接 + 点击焦点避让输入法）
// - 无脚注时：单行/多行轻量 TextInput，透传光标偏移（供「光标拆分」与「插脚注」精确定位）
// - 含脚注时：自动切分为「纯文本片段 + 附着在文字上的 [n] 交互小块」，正文不再暴露 [^n] 语法
// - 点击 [n] 小块：直接在当前位置展开详细编辑卡片（修改脚注正文 / 微调位置 / 删除并动态重排序号）
// - 按住 [n] 小块左右拖动：实时预览新附着位置（前文 [n] 后文），松手立即移动并全局重排编号
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { FONT, SPACING, useTheme, type Palette } from '../theme';
import {
  moveFootnoteWithinContent,
  parseInlineFootnoteSegments,
  stripFootnoteMarker,
} from '../lib/block-parser';

interface FootnoteChipProps {
  fnNum: number;
  expanded: boolean;
  isDragging: boolean;
  onToggleExpand: () => void;
  onDragStart: () => void;
  onDragMove: (dx: number) => void;
  onDragEnd: (dx: number) => void;
  colors: Palette;
}

/** 可点击展开 + 可左右拖动改位的行内附着脚注小块 */
function DraggableFootnoteChip({
  fnNum,
  expanded,
  isDragging,
  onToggleExpand,
  onDragStart,
  onDragMove,
  onDragEnd,
  colors,
}: FootnoteChipProps) {
  const s = createStyles(colors);
  const movedRef = useRef(false);
  const cbRef = useRef({ onToggleExpand, onDragStart, onDragMove, onDragEnd });
  cbRef.current = { onToggleExpand, onDragStart, onDragMove, onDragEnd };

  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dx) > 4,
        onPanResponderGrant: () => {
          movedRef.current = false;
        },
        onPanResponderMove: (_e, g) => {
          if (!movedRef.current && Math.abs(g.dx) >= 6) {
            movedRef.current = true;
            cbRef.current.onDragStart();
          }
          if (movedRef.current) {
            cbRef.current.onDragMove(g.dx);
          }
        },
        onPanResponderRelease: (_e, g) => {
          if (movedRef.current) {
            cbRef.current.onDragEnd(g.dx);
          } else {
            cbRef.current.onToggleExpand();
          }
          movedRef.current = false;
        },
        onPanResponderTerminate: (_e, g) => {
          if (movedRef.current) {
            cbRef.current.onDragEnd(g.dx);
          }
          movedRef.current = false;
        },
      }),
    [],
  );

  return (
    <View
      {...pan.panHandlers}
      style={[
        s.fnChip,
        expanded && s.fnChipExpanded,
        isDragging && s.fnChipDragging,
      ]}
    >
      <Text style={[s.fnChipText, (expanded || isDragging) && s.fnChipTextActive]}>
        [{fnNum}]
      </Text>
    </View>
  );
}

export interface InlineFootnoteTextProps {
  content: string;
  footnotes: string[];
  allowFootnotes: boolean;
  italic?: boolean;
  placeholder: string;
  /** 外部强制展开的脚注编号（如刚点击工具栏插入新脚注时自动展开） */
  autoExpandFn?: number | null;
  onClearAutoExpand?: () => void;
  onFocus: () => void;
  onSelectionOffset: (start: number, end: number) => void;
  onChangeContent: (nextContent: string) => void;
  onUpdateFootnoteText: (fnNum: number, text: string) => void;
  onDeleteFootnote: (fnNum: number) => void;
  /** 拖动调整完脚注位置后通知父级提交并重排全文编号 */
  onMoveFootnoteCommit: (nextContent: string) => void;
  /** 拖动脚注时冻结外层 ScrollView 滚动，防止手势被抢占 */
  onDragLockScroll: (locked: boolean) => void;
  /** 注册主输入框实例（供外部拆分/重排/模式切换后维持焦点与键盘常驻） */
  registerPrimaryInput?: (node: TextInput | null) => void;
  /** 聚焦任意子输入框时通知外层把该位置滚动到屏幕焦点区 */
  onFocusNode?: (node: TextInput | null, text?: string, selectionStart?: number) => void;
  onSelectionMeta?: (node: TextInput | null, text: string, start: number, end: number) => void;
  onTapY?: (pageY: number) => void;
  keepKeyboard?: boolean;
  keyboardVisible?: boolean;
}

export function InlineFootnoteText({
  content,
  footnotes,
  allowFootnotes,
  italic = false,
  placeholder,
  autoExpandFn,
  onClearAutoExpand,
  onFocus,
  onSelectionOffset,
  onChangeContent,
  onUpdateFootnoteText,
  onDeleteFootnote,
  onMoveFootnoteCommit,
  onDragLockScroll,
  registerPrimaryInput,
  onFocusNode,
  onSelectionMeta,
  onTapY,
  keepKeyboard = false,
  keyboardVisible = false,
}: InlineFootnoteTextProps) {
  const { colors } = useTheme();
  const s = createStyles(colors);
  const [expandedFn, setExpandedFn] = useState<number | null>(null);
  const [dragState, setDragState] = useState<{
    fnNum: number;
    stripped: string;
    originPos: number;
    previewPos: number;
  } | null>(null);

  const primaryRef = useRef<TextInput | null>(null);
  const segRefs = useRef<Record<number, TextInput | null>>({});
  const drawerInputRef = useRef<TextInput | null>(null);

  const segments = useMemo(() => parseInlineFootnoteSegments(content), [content]);
  const hasFootnotes = allowFootnotes && segments.some((seg) => seg.kind === 'fn');

  // 若父级请求展开某个刚插入的脚注，自动展开并把焦点切进详情输入框
  const activeExpandedFn =
    autoExpandFn && segments.some((seg) => seg.kind === 'fn' && seg.num === autoExpandFn)
      ? autoExpandFn
      : expandedFn;

  useEffect(() => {
    if (autoExpandFn && activeExpandedFn === autoExpandFn) {
      const t = setTimeout(() => {
        requestAnimationFrame(() => {
          drawerInputRef.current?.focus();
          onFocusNode?.(drawerInputRef.current, footnotes[autoExpandFn - 1] ?? '', 0);
        });
      }, 60);
      return () => clearTimeout(t);
    }
  }, [autoExpandFn, activeExpandedFn]);

  const refocusBlockInput = () => {
    if (!keepKeyboard || !keyboardVisible) return;
    requestAnimationFrame(() => {
      const node = hasFootnotes ? segRefs.current[0] : primaryRef.current;
      node?.focus();
    });
  };

  const toggleExpand = (num: number) => {
    const closing = activeExpandedFn === num;
    onClearAutoExpand?.();
    setExpandedFn((cur) => (cur === num ? null : num));
    if (closing) {
      refocusBlockInput();
    } else if (keepKeyboard && keyboardVisible) {
      setTimeout(() => {
        requestAnimationFrame(() => {
          drawerInputRef.current?.focus();
        });
      }, 50);
    }
  };

  // 无脚注时：单输入框，零额外视图层级
  if (!hasFootnotes) {
    return (
      <TextInput
        ref={(node) => {
          primaryRef.current = node;
          registerPrimaryInput?.(node);
        }}
        style={[s.input, italic && { fontStyle: 'italic' }]}
        value={content}
        onTouchStart={(e) => onTapY?.(e.nativeEvent.pageY)}
        onFocus={() => {
          onFocus();
          onFocusNode?.(primaryRef.current, content);
        }}
        onSelectionChange={(e) => {
          const st = e.nativeEvent.selection.start;
          const en = e.nativeEvent.selection.end;
          onSelectionOffset(st, en);
          onSelectionMeta?.(primaryRef.current, content, st, en);
        }}
        onChangeText={onChangeContent}
        placeholder={placeholder}
        placeholderTextColor={colors.textLight}
        multiline
        scrollEnabled={false}
        textAlignVertical="top"
        autoCapitalize="none"
        autoCorrect={false}
        showSoftInputOnFocus
      />
    );
  }

  const updateSegmentText = (segIdx: number, nextText: string) => {
    const rebuilt = segments
      .map((seg, i) => {
        if (seg.kind === 'fn') return `[^${seg.num}]`;
        return i === segIdx ? nextText : seg.text;
      })
      .join('');
    onChangeContent(rebuilt);
  };

  const startFnDrag = (fnNum: number) => {
    const { stripped, currentPos } = stripFootnoteMarker(content, fnNum);
    onDragLockScroll(true);
    setDragState({ fnNum, stripped, originPos: currentPos, previewPos: currentPos });
  };

  const moveFnDrag = (dx: number) => {
    setDragState((prev) => {
      if (!prev) return null;
      const deltaChars = Math.round(dx / 10);
      const nextPos = Math.max(0, Math.min(prev.stripped.length, prev.originPos + deltaChars));
      return { ...prev, previewPos: nextPos };
    });
  };

  const endFnDrag = (dx: number) => {
    onDragLockScroll(false);
    setDragState((prev) => {
      if (!prev) return null;
      const deltaChars = Math.round(dx / 10);
      const targetPos = Math.max(0, Math.min(prev.stripped.length, prev.originPos + deltaChars));
      const updated = moveFootnoteWithinContent(content, prev.fnNum, targetPos);
      if (updated !== content) {
        onMoveFootnoteCommit(updated);
      }
      return null;
    });
  };

  const nudgeFootnote = (fnNum: number, deltaChars: number) => {
    const { stripped, currentPos } = stripFootnoteMarker(content, fnNum);
    const targetPos = Math.max(0, Math.min(stripped.length, currentPos + deltaChars));
    const updated = moveFootnoteWithinContent(content, fnNum, targetPos);
    if (updated !== content) {
      onMoveFootnoteCommit(updated);
    }
  };

  return (
    <View>
      {/* 拖动脚注时的实时落点预览条 */}
      {dragState && (
        <View style={s.dragPreviewBox}>
          <Text style={s.dragPreviewLabel}>松手将 [{dragState.fnNum}] 附着到此处：</Text>
          <Text style={s.dragPreviewText}>
            {dragState.stripped.slice(Math.max(0, dragState.previewPos - 18), dragState.previewPos)}
            <Text style={s.dragPreviewAnchor}> [{dragState.fnNum}] </Text>
            {dragState.stripped.slice(dragState.previewPos, dragState.previewPos + 18)}
          </Text>
        </View>
      )}

      {/* 分段文字 + 附着在文字间的可点击/可拖动脚注小块（不暴露 [^n] 源码） */}
      <View style={s.segFlow}>
        {segments.map((seg, idx) => {
          if (seg.kind === 'text') {
            return (
              <TextInput
                key={`t_${idx}`}
                ref={(node) => {
                  segRefs.current[idx] = node;
                  if (idx === 0) registerPrimaryInput?.(node);
                }}
                style={[s.segInput, italic && { fontStyle: 'italic' }]}
                value={seg.text}
                onTouchStart={(e) => onTapY?.(e.nativeEvent.pageY)}
                onFocus={() => {
                  onFocus();
                  onFocusNode?.(segRefs.current[idx] ?? null, seg.text);
                }}
                onSelectionChange={(e) => {
                  const st = e.nativeEvent.selection.start;
                  const en = e.nativeEvent.selection.end;
                  onSelectionOffset(seg.start + st, seg.start + en);
                  onSelectionMeta?.(segRefs.current[idx] ?? null, seg.text, st, en);
                }}
                onChangeText={(t) => updateSegmentText(idx, t)}
                placeholder={idx === 0 ? placeholder : '继续输入后续文字…'}
                placeholderTextColor={colors.textLight}
                multiline
                scrollEnabled={false}
                textAlignVertical="top"
                autoCapitalize="none"
                autoCorrect={false}
                showSoftInputOnFocus
              />
            );
          }

          const isExp = activeExpandedFn === seg.num;
          const isDrag = dragState?.fnNum === seg.num;
          const fnValue = footnotes[seg.num - 1] ?? '';

          return (
            <View key={`fn_${seg.num}_${idx}`} style={s.fnAnchorWrap}>
              <View style={s.fnInlineRow}>
                <DraggableFootnoteChip
                  fnNum={seg.num}
                  expanded={isExp}
                  isDragging={isDrag}
                  onToggleExpand={() => toggleExpand(seg.num)}
                  onDragStart={() => startFnDrag(seg.num)}
                  onDragMove={moveFnDrag}
                  onDragEnd={endFnDrag}
                  colors={colors}
                />
                <Pressable style={s.fnSummaryTouch} onPress={() => toggleExpand(seg.num)}>
                  <Text style={s.fnSummaryText} numberOfLines={1}>
                    {fnValue.trim() ? fnValue.trim() : '点此展开填写脚注（按住编号左右拖动调位）'}
                  </Text>
                </Pressable>
              </View>

              {/* 点击即在原地展开的详细脚注编辑卡片 */}
              {isExp && (
                <View style={s.fnDrawer}>
                  <View style={s.fnDrawerHead}>
                    <Text style={s.fnDrawerTitle}>脚注 [{seg.num}] 详细内容</Text>
                    <View style={s.fnDrawerTools}>
                      <Pressable style={s.fnToolBtn} onPress={() => nudgeFootnote(seg.num, -1)}>
                        <Text style={s.fnToolText}>←前移</Text>
                      </Pressable>
                      <Pressable style={s.fnToolBtn} onPress={() => nudgeFootnote(seg.num, 1)}>
                        <Text style={s.fnToolText}>后移→</Text>
                      </Pressable>
                      <Pressable
                        style={[s.fnToolBtn, s.fnToolDel]}
                        onPress={() => {
                          setExpandedFn(null);
                          onClearAutoExpand?.();
                          onDeleteFootnote(seg.num);
                          refocusBlockInput();
                        }}
                      >
                        <Text style={s.fnToolDelText}>删</Text>
                      </Pressable>
                      <Pressable style={s.fnToolBtn} onPress={() => toggleExpand(seg.num)}>
                        <Text style={s.fnToolText}>收起</Text>
                      </Pressable>
                    </View>
                  </View>
                  <TextInput
                    ref={drawerInputRef}
                    style={s.fnDrawerInput}
                    value={fnValue}
                    onTouchStart={(e) => onTapY?.(e.nativeEvent.pageY)}
                    onFocus={() => {
                      onFocus();
                      onFocusNode?.(drawerInputRef.current, fnValue);
                    }}
                    onSelectionChange={(e) => {
                      const st = e.nativeEvent.selection.start;
                      const en = e.nativeEvent.selection.end;
                      onSelectionMeta?.(drawerInputRef.current, fnValue, st, en);
                    }}
                    onChangeText={(txt) => onUpdateFootnoteText(seg.num, txt)}
                    placeholder="输入脚注解释内容（计入作者字数）…"
                    placeholderTextColor={colors.textLight}
                    multiline
                    scrollEnabled={false}
                    textAlignVertical="top"
                    showSoftInputOnFocus
                  />
                </View>
              )}
            </View>
          );
        })}
      </View>
    </View>
  );
}

const createStyles = (COLORS: Palette) =>
  StyleSheet.create({
    input: {
      fontSize: FONT.size,
      lineHeight: FONT.lineHeight,
      color: COLORS.text,
      paddingVertical: 4,
      minHeight: 40,
      textAlignVertical: 'top',
    },
    segFlow: {
      gap: 4,
    },
    segInput: {
      fontSize: FONT.size,
      lineHeight: FONT.lineHeight,
      color: COLORS.text,
      paddingVertical: 2,
      minHeight: 28,
      textAlignVertical: 'top',
    },
    fnAnchorWrap: {
      marginVertical: 2,
    },
    fnInlineRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    fnChip: {
      borderWidth: 1,
      borderColor: COLORS.accent,
      backgroundColor: COLORS.infoBg,
      paddingHorizontal: 8,
      paddingVertical: 3,
    },
    fnChipExpanded: {
      backgroundColor: COLORS.accent,
    },
    fnChipDragging: {
      backgroundColor: COLORS.accent,
      borderWidth: 2,
      transform: [{ scale: 1.08 }],
    },
    fnChipText: {
      fontSize: 12,
      fontWeight: '700',
      color: COLORS.accent,
    },
    fnChipTextActive: {
      color: '#fff',
    },
    fnSummaryTouch: {
      flex: 1,
      paddingVertical: 3,
      paddingHorizontal: 6,
      backgroundColor: COLORS.bgSubtle,
      borderWidth: 1,
      borderColor: COLORS.border,
    },
    fnSummaryText: {
      fontSize: 12,
      color: COLORS.textSecondary,
    },
    fnDrawer: {
      marginTop: 4,
      borderWidth: 1,
      borderColor: COLORS.accent,
      borderLeftWidth: 3,
      backgroundColor: COLORS.bgSubtle,
      padding: SPACING.xs + 2,
    },
    fnDrawerHead: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: 6,
      gap: 6,
    },
    fnDrawerTitle: {
      fontSize: 12,
      fontWeight: '700',
      color: COLORS.accent,
    },
    fnDrawerTools: {
      flexDirection: 'row',
      gap: 4,
    },
    fnToolBtn: {
      borderWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bg,
      paddingHorizontal: 6,
      paddingVertical: 2,
    },
    fnToolText: {
      fontSize: 11,
      color: COLORS.textSecondary,
      fontWeight: '600',
    },
    fnToolDel: {
      borderColor: COLORS.danger,
    },
    fnToolDelText: {
      fontSize: 11,
      color: COLORS.danger,
      fontWeight: '600',
    },
    fnDrawerInput: {
      borderWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bg,
      color: COLORS.text,
      fontSize: 13.5,
      lineHeight: 20,
      padding: SPACING.xs + 2,
      minHeight: 56,
      textAlignVertical: 'top',
    },
    dragPreviewBox: {
      borderWidth: 1,
      borderColor: COLORS.accent,
      backgroundColor: COLORS.infoBg,
      padding: SPACING.xs + 2,
      marginBottom: 6,
    },
    dragPreviewLabel: {
      fontSize: 11,
      color: COLORS.accent,
      fontWeight: '700',
      marginBottom: 2,
    },
    dragPreviewText: {
      fontSize: 13,
      color: COLORS.text,
      lineHeight: 20,
    },
    dragPreviewAnchor: {
      color: COLORS.accent,
      fontWeight: '800',
      backgroundColor: COLORS.bg,
    },
  });
