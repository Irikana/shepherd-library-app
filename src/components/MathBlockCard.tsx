// 独立数学公式块（$$ ... $$）：快捷矩阵/分段/对齐模板 + 可展开的实时 MathJax 渲染预览
import React, { useMemo, useRef, useState } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { WebView } from 'react-native-webview';
import { FONT, SPACING, useTheme, type Palette } from '../theme';

const MATH_SNIPPETS: { label: string; code: string }[] = [
  { label: '( ) 矩阵', code: '\\begin{pmatrix}\na & b \\\\\nc & d\n\\end{pmatrix}' },
  { label: '[ ] 方阵', code: '\\begin{bmatrix}\n1 & 0 \\\\\n0 & 1\n\\end{bmatrix}' },
  { label: '| | 行列式', code: '\\begin{vmatrix}\na & b \\\\\nc & d\n\\end{vmatrix}' },
  { label: '分段 cases', code: '\\begin{cases}\nx, & x \\ge 0 \\\\\n-x, & x < 0\n\\end{cases}' },
  { label: '对齐 aligned', code: '\\begin{aligned}\ny &= ax + b \\\\\n  &= c\n\\end{aligned}' },
  { label: '分数', code: '\\dfrac{a}{b}' },
  { label: '求和', code: '\\sum_{i=1}^{n} x_i' },
  { label: '积分', code: '\\int_{a}^{b} f(x)\\,dx' },
];

function escapeHtml(s: string): string {
  return (s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function buildMathPreviewDoc(latex: string, isDark: boolean): string {
  const bg = isDark ? '#1a1d22' : '#fafafa';
  const fg = isDark ? '#e6e8ec' : '#1a1a1a';
  const normalized = (latex || '').replace(/\r\n/g, '\n').replace(/\n[ \t]*\n+/g, '\n').trim();
  const safe = escapeHtml(normalized);
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  body{margin:0;padding:10px 8px;background:${bg};color:${fg};display:flex;align-items:center;justify-content:center;min-height:48px;overflow-x:auto;font-family:sans-serif;font-size:15px;}
  mjx-container{max-width:100%;overflow-x:auto;}
  mjx-container svg{max-width:none;}
</style>
<script>
window.MathJax={tex:{inlineMath:[['$','$']],displayMath:[['$$','$$']],processEscapes:true},svg:{fontCache:'global'}};
</script>
<script async src="https://cdn.jsdelivr.net/npm/mathjax@3/es5/tex-svg.js"></script>
</head>
<body><div>$$\n${safe}\n$$</div></body>
</html>`;
}

export interface MathBlockCardProps {
  content: string;
  onChange: (next: string, kind?: 'typing' | 'discrete') => void;
  onFocus: () => void;
  onOpenSymbols: () => void;
  registerInput?: (node: TextInput | null) => void;
  onFocusNode?: (node: TextInput | null, text?: string) => void;
  onSelectionMeta?: (node: TextInput | null, text: string, start: number, end: number) => void;
  onTapY?: (pageY: number) => void;
}

export function MathBlockCard({
  content,
  onChange,
  onFocus,
  onOpenSymbols,
  registerInput,
  onFocusNode,
  onSelectionMeta,
  onTapY,
}: MathBlockCardProps) {
  const { colors, isDark } = useTheme();
  const s = createStyles(colors);
  const [showPreview, setShowPreview] = useState(false);
  const inputRef = useRef<TextInput | null>(null);

  const insertPreset = (code: string) => {
    const trimmed = content.trim();
    onChange(trimmed ? `${trimmed}\n${code}` : code, 'discrete');
  };

  /** 若当前公式里含矩阵环境，快捷在 \end{...} 前追加一行 */
  const appendMatrixRow = () => {
    const m = content.match(/(\\end\{(?:pmatrix|bmatrix|Bmatrix|vmatrix|Vmatrix|matrix|smallmatrix|array|cases|aligned)\})/);
    if (!m || m.index === undefined) {
      insertPreset('a & b \\\\\nc & d');
      return;
    }
    const before = content.slice(0, m.index).trimEnd();
    const after = content.slice(m.index);
    const sep = before.endsWith('\\\\') ? '\n' : ' \\\\\n';
    onChange(`${before}${sep}0 & 0\n${after}`, 'discrete');
  };

  const previewHtml = useMemo(
    () => (showPreview ? buildMathPreviewDoc(content, isDark) : ''),
    [showPreview, content, isDark],
  );

  return (
    <View style={s.wrap}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="always"
        style={s.quickBar}
      >
        {MATH_SNIPPETS.map((it) => (
          <Pressable key={it.label} style={s.chip} onPress={() => insertPreset(it.code)}>
            <Text style={s.chipText}>{it.label}</Text>
          </Pressable>
        ))}
        <Pressable style={s.chip} onPress={appendMatrixRow}>
          <Text style={s.chipText}>+ 矩阵行</Text>
        </Pressable>
        <Pressable style={s.chip} onPress={onOpenSymbols}>
          <Text style={s.chipText}>∑ 符号</Text>
        </Pressable>
        <Pressable
          style={[s.chip, showPreview && s.chipActive]}
          onPress={() => setShowPreview((v) => !v)}
        >
          <Text style={[s.chipText, showPreview && s.chipTextActive]}>
            {showPreview ? '收起预览' : '预览渲染'}
          </Text>
        </Pressable>
      </ScrollView>

      <TextInput
        ref={(node) => {
          inputRef.current = node;
          registerInput?.(node);
        }}
        style={s.input}
        value={content}
        onTouchStart={(e) => onTapY?.(e.nativeEvent.pageY)}
        onFocus={() => {
          onFocus();
          onFocusNode?.(inputRef.current, content);
        }}
        onSelectionChange={(e) => {
          const st = e.nativeEvent.selection.start;
          const en = e.nativeEvent.selection.end;
          onSelectionMeta?.(inputRef.current, content, st, en);
        }}
        onChangeText={(txt) => onChange(txt, 'typing')}
        placeholder={'输入 LaTeX 公式（无需手写 $$），如：\n\\begin{pmatrix}\n1 & 0 \\\\\n0 & 1\n\\end{pmatrix}'}
        placeholderTextColor={colors.textLight}
        multiline
        scrollEnabled={false}
        textAlignVertical="top"
        autoCapitalize="none"
        autoCorrect={false}
        showSoftInputOnFocus
      />

      {showPreview && (
        <View style={s.previewBox}>
          {Platform.OS === 'web' ? (
            React.createElement('iframe', {
              title: 'MathJax Preview',
              srcDoc: previewHtml,
              sandbox: 'allow-scripts',
              style: { width: '100%', height: '100%', border: 'none', backgroundColor: 'transparent' },
            })
          ) : (
            <WebView
              originWhitelist={['*']}
              source={{ html: previewHtml }}
              style={s.previewWeb}
              scrollEnabled
            />
          )}
        </View>
      )}
    </View>
  );
}

const createStyles = (COLORS: Palette) =>
  StyleSheet.create({
    wrap: { gap: SPACING.xs },
    quickBar: { flexDirection: 'row', marginBottom: 2 },
    chip: {
      borderWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bgSubtle,
      paddingHorizontal: 8,
      paddingVertical: 3,
      marginRight: 5,
    },
    chipActive: { borderColor: COLORS.accent, backgroundColor: COLORS.accent },
    chipText: { fontSize: 11.5, color: COLORS.textSecondary, fontWeight: '600' },
    chipTextActive: { color: '#fff' },
    input: {
      fontFamily: FONT.mono,
      fontSize: 13.5,
      lineHeight: 20,
      color: COLORS.text,
      backgroundColor: COLORS.bgSubtle,
      borderWidth: 1,
      borderColor: COLORS.border,
      padding: SPACING.xs + 2,
      minHeight: 54,
      textAlignVertical: 'top',
    },
    previewBox: {
      height: 110,
      borderWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bgSubtle,
      overflow: 'hidden',
    },
    previewWeb: { flex: 1, backgroundColor: 'transparent' },
  });
