// HTML 预览 — Web / Electron 桌面端实现（原生 iframe srcDoc 渲染，自动注入 <base href> 解析站内相对资源）
import React, { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { useTheme, type Palette } from '../theme';

interface HtmlPreviewProps {
  html: string;
  baseUrl?: string;
}

function injectBaseHref(html: string, baseUrl?: string): string {
  if (!baseUrl) return html;
  const safeBase = baseUrl.replace(/"/g, '&quot;');
  const baseTag = `<base href="${safeBase}">`;
  if (/<head\b[^>]*>/i.test(html)) {
    return html.replace(/<head\b[^>]*>/i, (m) => `${m}\n${baseTag}`);
  }
  return `${baseTag}\n${html}`;
}

export function HtmlPreview({ html, baseUrl }: HtmlPreviewProps) {
  const { colors } = useTheme();
  const s = useMemo(() => createStyles(colors), [colors]);
  const srcDoc = useMemo(() => injectBaseHref(html, baseUrl), [html, baseUrl]);

  return (
    <View style={s.container}>
      {React.createElement('iframe', {
        title: 'SlyWrite HTML Preview',
        srcDoc,
        sandbox: 'allow-scripts allow-same-origin allow-popups',
        style: {
          width: '100%',
          height: '100%',
          border: 'none',
          backgroundColor: colors.bg,
        },
      })}
    </View>
  );
}

const createStyles = (COLORS: Palette) =>
  StyleSheet.create({
    container: { flex: 1, backgroundColor: COLORS.bg },
  });
