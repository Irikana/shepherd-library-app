// 软键盘监听与「点击即居中焦点、避让输入法遮挡」控制器
// - 精确测量 ScrollView 实际未遮挡区域（兼容 Android adjustResize、adjustPan 与 iOS）
// - 点击高文本框 / 块卡片 / 表单字段时自动将其平滑滚动到屏幕上方舒适焦点区（~34% 处）
// - 多行连续打字接近底部键盘边沿时温和跟进，不强抢手动翻阅
import { useCallback, useEffect, useRef, useState } from 'react';
import { Dimensions, Keyboard, Platform, type ScrollView, type TextInput } from 'react-native';

export interface FocusTargetMeta {
  node: TextInput | null;
  text?: string;
  selectionStart?: number;
  lineHeight?: number;
}

/** 估算多行输入框内指定光标位置相对文本框顶部的像素偏移（考虑中文/ASCII 字符宽度换行） */
export function estimateCursorOffsetY(
  text: string,
  cursorOffset: number,
  contentWidthPx: number,
  lineHeight = 22,
): number {
  const safeWidth = Math.max(120, contentWidthPx);
  // 以中文 15px / ASCII 8.5px 估算每行视觉单位数（约 15px 为 1 单位）
  const unitsPerLine = Math.max(10, safeWidth / 15.2);
  const clamped = Math.max(0, Math.min(text.length, cursorOffset));
  let linesBefore = 0;
  let curUnits = 0;
  for (let i = 0; i < clamped; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 10) {
      linesBefore += 1;
      curUnits = 0;
      continue;
    }
    curUnits += ch > 127 ? 1 : 0.56;
    if (curUnits >= unitsPerLine) {
      linesBefore += 1;
      curUnits = 0;
    }
  }
  return 8 + linesBefore * lineHeight + lineHeight * 0.5;
}

export function useKeyboardFocusController(
  scrollRef: React.RefObject<ScrollView | null>,
  scrollYRef: React.MutableRefObject<number>,
) {
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const [keyboardHeight, setKeyboardHeight] = useState(0);

  const kbVisibleRef = useRef(false);
  const kbTopRef = useRef(0);
  const focusedRef = useRef<FocusTargetMeta>({ node: null });
  const lastTapRef = useRef<{ screenY: number; at: number }>({ screenY: 0, at: 0 });
  const lastManualScrollAtRef = useRef(0);
  const pendingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const runScrollMeasure = useCallback(
    (reason: 'focus' | 'keyboard' | 'cursor' | 'explicit') => {
      const sv = scrollRef.current as unknown as {
        measureInWindow?: (cb: (x: number, y: number, w: number, h: number) => void) => void;
        scrollTo?: (opts: { y: number; animated?: boolean }) => void;
      } | null;
      const meta = focusedRef.current;
      const target = meta.node as unknown as {
        measureInWindow?: (cb: (x: number, y: number, w: number, h: number) => void) => void;
      } | null;
      if (!sv?.measureInWindow || !sv?.scrollTo || !target?.measureInWindow) return;

      if (reason === 'cursor' && Date.now() - lastManualScrollAtRef.current < 450) {
        return;
      }

      sv.measureInWindow((_sx, svY, _sw, svH) => {
        if (!svH || svH <= 0) return;
        const svBottom = svY + svH;
        const winH = Dimensions.get('window').height;
        const kbTop =
          kbVisibleRef.current && kbTopRef.current > 0
            ? kbTopRef.current
            : kbVisibleRef.current
              ? winH
              : svBottom;
        const visibleBottom = Math.min(svBottom, kbTop - 10);
        const visibleH = Math.max(76, visibleBottom - svY);

        target.measureInWindow?.((_ix, iy, iw, ih) => {
          if (ih <= 0 && iy === 0) return;
          let offsetY = Math.min(ih * 0.5, 22);

          if (ih > 96) {
            const tapRecent = Date.now() - lastTapRef.current.at < 550;
            if (
              reason === 'focus' &&
              tapRecent &&
              lastTapRef.current.screenY >= iy &&
              lastTapRef.current.screenY <= iy + ih
            ) {
              offsetY = Math.max(12, Math.min(ih - 12, lastTapRef.current.screenY - iy));
            } else if (typeof meta.text === 'string' && typeof meta.selectionStart === 'number') {
              offsetY = Math.max(
                12,
                Math.min(
                  ih - 12,
                  estimateCursorOffsetY(
                    meta.text,
                    meta.selectionStart,
                    Math.max(120, iw - 16),
                    meta.lineHeight ?? 22,
                  ),
                ),
              );
            }
          }

          const pointY = iy + offsetY;
          const desiredY = svY + Math.min(visibleH * 0.34, 136);
          const compactBottomClipped = ih <= 140 && iy + ih > visibleBottom - 12;

          let shouldScroll = false;
          if (reason === 'cursor') {
            shouldScroll = pointY > visibleBottom - 34 || pointY < svY + 10;
          } else {
            const tooLow = pointY > Math.min(visibleBottom - 36, svY + visibleH * 0.52);
            const tooHigh = pointY < svY + 12;
            shouldScroll = tooLow || tooHigh || compactBottomClipped;
          }

          if (shouldScroll) {
            const delta = pointY - desiredY;
            const nextY = Math.max(0, scrollYRef.current + delta);
            if (Math.abs(nextY - scrollYRef.current) > 4) {
              sv.scrollTo?.({ y: nextY, animated: true });
            }
          }
        });
      });
    },
    [scrollRef, scrollYRef],
  );

  const scheduleScroll = useCallback(
    (reason: 'focus' | 'keyboard' | 'cursor' | 'explicit', delayMs = 32) => {
      if (pendingTimerRef.current) clearTimeout(pendingTimerRef.current);
      pendingTimerRef.current = setTimeout(() => {
        requestAnimationFrame(() => runScrollMeasure(reason));
      }, delayMs);
    },
    [runScrollMeasure],
  );

  useEffect(() => {
    const onShow = (e: { endCoordinates?: { height?: number; screenY?: number } }) => {
      const h = e?.endCoordinates?.height ?? 0;
      const winH = Dimensions.get('window').height;
      const rawY = e?.endCoordinates?.screenY;
      const topY = typeof rawY === 'number' && rawY > 0 ? rawY : Math.max(0, winH - h);
      kbVisibleRef.current = true;
      kbTopRef.current = topY;
      setKeyboardVisible(true);
      setKeyboardHeight(h);
      if (focusedRef.current.node) {
        scheduleScroll('keyboard', 55);
      }
    };
    const onHide = () => {
      kbVisibleRef.current = false;
      kbTopRef.current = 0;
      setKeyboardVisible(false);
      setKeyboardHeight(0);
    };

    const subs =
      Platform.OS === 'ios'
        ? [
            Keyboard.addListener('keyboardWillShow', onShow),
            Keyboard.addListener('keyboardDidShow', onShow),
            Keyboard.addListener('keyboardWillHide', onHide),
            Keyboard.addListener('keyboardDidHide', onHide),
          ]
        : [
            Keyboard.addListener('keyboardDidShow', onShow),
            Keyboard.addListener('keyboardDidHide', onHide),
          ];

    return () => {
      if (pendingTimerRef.current) clearTimeout(pendingTimerRef.current);
      subs.forEach((s) => s.remove());
    };
  }, [scheduleScroll]);

  const recordTapY = useCallback((pageY: number) => {
    lastTapRef.current = { screenY: pageY, at: Date.now() };
  }, []);

  const markManualScroll = useCallback(() => {
    lastManualScrollAtRef.current = Date.now();
  }, []);

  const notifyInputFocus = useCallback(
    (meta: FocusTargetMeta) => {
      focusedRef.current = meta;
      if (meta.node) {
        scheduleScroll('focus', 45);
      }
    },
    [scheduleScroll],
  );

  const notifySelectionChange = useCallback(
    (meta: FocusTargetMeta) => {
      if (focusedRef.current.node === meta.node || !focusedRef.current.node) {
        focusedRef.current = meta;
      }
      if (kbVisibleRef.current && meta.node) {
        scheduleScroll('cursor', 20);
      }
    },
    [scheduleScroll],
  );

  const clearFocusedInput = useCallback(() => {
    focusedRef.current = { node: null };
  }, []);

  return {
    keyboardVisible,
    keyboardHeight,
    kbVisibleRef,
    recordTapY,
    markManualScroll,
    notifyInputFocus,
    notifySelectionChange,
    scrollFocusedIntoView: () => scheduleScroll('explicit', 40),
    clearFocusedInput,
  };
}
