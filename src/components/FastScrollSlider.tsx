// 软件内快速滑动滑块（右侧悬浮垂直滑轨 + 可拖拽滑块 + 实时进度浮标）
// 用于长篇文章/长源码在移动端快速跳转，解决 Android 原生 ScrollView 滚动条不可拖拽的问题。
// 设计遵循全站/应用扁平化风格（零圆角、主题色令牌、无 emoji）。
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  PanResponder,
  StyleSheet,
  Text,
  View,
  type ScrollView,
} from 'react-native';
import { useTheme, type Palette } from '../theme';

const MIN_THUMB_HEIGHT = 44;
const MAX_THUMB_RATIO = 0.45;
const TRACK_PADDING_V = 6;

export interface FastScrollSliderProps {
  /** 关联的 ScrollView ref */
  scrollRef: React.RefObject<ScrollView | null>;
  /** 当前视口高度（来自 ScrollView onLayout） */
  viewportHeight: number;
  /** 内容总高度（来自 ScrollView onContentSizeChange） */
  contentHeight: number;
  /** 当前外部滚动偏移（像素） */
  scrollY: number;
  /** 拖动滑块时同步偏移（像素） */
  onScrollTo?: (y: number) => void;
  /** 拖动状态变更（用于锁定外层 ScrollView 惯性 / 标记手动滚动） */
  onDragStateChange?: (dragging: boolean) => void;
  /** 自定义拖动时的进度浮标文案（默认百分比） */
  formatLabel?: (ratio: number, targetY: number) => string;
  /** 临时禁用（如块正在拖动排序时隐藏） */
  disabled?: boolean;
}

export function FastScrollSlider({
  scrollRef,
  viewportHeight,
  contentHeight,
  scrollY,
  onScrollTo,
  onDragStateChange,
  formatLabel,
  disabled = false,
}: FastScrollSliderProps) {
  const { colors } = useTheme();
  const s = createStyles(colors);

  const maxScroll = Math.max(0, contentHeight - viewportHeight);
  const scrollable = !disabled && viewportHeight > 80 && maxScroll > 80;

  const trackHeight = Math.max(60, viewportHeight - TRACK_PADDING_V * 2);
  const thumbHeight = scrollable
    ? Math.max(
        MIN_THUMB_HEIGHT,
        Math.min(trackHeight * MAX_THUMB_RATIO, (viewportHeight / Math.max(1, contentHeight)) * trackHeight),
      )
    : MIN_THUMB_HEIGHT;
  const maxThumbTop = Math.max(1, trackHeight - thumbHeight);

  const [dragging, setDragging] = useState(false);
  const [badgeText, setBadgeText] = useState('');

  const thumbTopAnim = useRef(new Animated.Value(0)).current;
  const thumbTopRef = useRef(0);
  const draggingRef = useRef(false);
  const dragStartTopRef = useRef(0);
  const trackViewRef = useRef<View>(null);
  const trackPageYRef = useRef<number | null>(null);

  const metricsRef = useRef({
    maxScroll,
    maxThumbTop,
    thumbHeight,
    scrollRef,
    onScrollTo,
    onDragStateChange,
    formatLabel,
  });
  metricsRef.current = {
    maxScroll,
    maxThumbTop,
    thumbHeight,
    scrollRef,
    onScrollTo,
    onDragStateChange,
    formatLabel,
  };

  // 非拖拽态跟随外部 ScrollView 滚动位置
  useEffect(() => {
    if (!scrollable || draggingRef.current) return;
    const ratio = maxScroll > 0 ? Math.max(0, Math.min(1, scrollY / maxScroll)) : 0;
    const nextTop = ratio * maxThumbTop;
    thumbTopRef.current = nextTop;
    thumbTopAnim.setValue(nextTop);
  }, [scrollable, scrollY, maxScroll, maxThumbTop, thumbTopAnim]);

  const measureTrack = () => {
    trackViewRef.current?.measureInWindow((_x, y) => {
      if (typeof y === 'number' && !Number.isNaN(y)) {
        trackPageYRef.current = y;
      }
    });
  };

  const applyThumbTop = (rawTop: number) => {
    const m = metricsRef.current;
    const clamped = Math.max(0, Math.min(m.maxThumbTop, rawTop));
    thumbTopRef.current = clamped;
    thumbTopAnim.setValue(clamped);
    const ratio = m.maxThumbTop > 0 ? clamped / m.maxThumbTop : 0;
    const targetY = Math.round(ratio * m.maxScroll);
    m.scrollRef.current?.scrollTo({ y: targetY, animated: false });
    m.onScrollTo?.(targetY);
    const label = m.formatLabel
      ? m.formatLabel(ratio, targetY)
      : `${Math.round(ratio * 100)}%`;
    setBadgeText(label);
  };

  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (e) => {
          const m = metricsRef.current;
          draggingRef.current = true;
          setDragging(true);
          m.onDragStateChange?.(true);

          const pageY = e.nativeEvent.pageY;
          let startTop = thumbTopRef.current;
          // 如果点击在滑块外的轨道上，直接跳转至点击位置
          if (trackPageYRef.current !== null && typeof pageY === 'number') {
            const relY = pageY - trackPageYRef.current;
            const hitThumb = relY >= startTop - 10 && relY <= startTop + m.thumbHeight + 10;
            if (!hitThumb) {
              startTop = Math.max(0, Math.min(m.maxThumbTop, relY - m.thumbHeight / 2));
              applyThumbTop(startTop);
            } else {
              const ratio = m.maxThumbTop > 0 ? startTop / m.maxThumbTop : 0;
              const targetY = Math.round(ratio * m.maxScroll);
              setBadgeText(m.formatLabel ? m.formatLabel(ratio, targetY) : `${Math.round(ratio * 100)}%`);
            }
          } else {
            const ratio = m.maxThumbTop > 0 ? startTop / m.maxThumbTop : 0;
            const targetY = Math.round(ratio * m.maxScroll);
            setBadgeText(m.formatLabel ? m.formatLabel(ratio, targetY) : `${Math.round(ratio * 100)}%`);
          }
          dragStartTopRef.current = startTop;
          // 同步刷新一次轨道坐标供下次点击定位
          measureTrack();
        },
        onPanResponderMove: (_e, g) => {
          applyThumbTop(dragStartTopRef.current + g.dy);
        },
        onPanResponderRelease: () => {
          draggingRef.current = false;
          setDragging(false);
          metricsRef.current.onDragStateChange?.(false);
        },
        onPanResponderTerminate: () => {
          draggingRef.current = false;
          setDragging(false);
          metricsRef.current.onDragStateChange?.(false);
        },
      }),
    [],
  );

  if (!scrollable) return null;

  return (
    <View style={s.overlay} pointerEvents="box-none">
      <View
        ref={trackViewRef}
        onLayout={measureTrack}
        style={s.trackHitArea}
        {...pan.panHandlers}
        pointerEvents="box-only"
      >
        {/* 细垂直轨道线 */}
        <View style={[s.trackRail, dragging && s.trackRailActive]} />

        {/* 可拖拽滑块 */}
        <Animated.View
          style={[
            s.thumb,
            dragging && s.thumbActive,
            {
              height: thumbHeight,
              transform: [{ translateY: thumbTopAnim }],
            },
          ]}
        >
          <View style={[s.gripLine, dragging && s.gripLineActive]} />
          <View style={[s.gripLine, dragging && s.gripLineActive]} />
          <View style={[s.gripLine, dragging && s.gripLineActive]} />
        </Animated.View>
      </View>

      {/* 拖动时左侧进度浮标（放在全宽 box-none 浮层下，避免 Android 裁剪溢出） */}
      {dragging && badgeText ? (
        <Animated.View
          pointerEvents="none"
          style={[
            s.badge,
            {
              transform: [
                {
                  translateY: Animated.add(
                    thumbTopAnim,
                    TRACK_PADDING_V + Math.max(0, thumbHeight / 2 - 13),
                  ),
                },
              ],
            },
          ]}
        >
          <Text style={s.badgeText} numberOfLines={1}>
            {badgeText}
          </Text>
        </Animated.View>
      ) : null}
    </View>
  );
}

const createStyles = (COLORS: Palette) =>
  StyleSheet.create({
    overlay: {
      ...StyleSheet.absoluteFillObject,
      zIndex: 50,
    },
    trackHitArea: {
      position: 'absolute',
      top: TRACK_PADDING_V,
      bottom: TRACK_PADDING_V,
      right: 0,
      width: 24,
      alignItems: 'flex-end',
    },
    trackRail: {
      position: 'absolute',
      top: 0,
      bottom: 0,
      right: 5,
      width: 2,
      backgroundColor: COLORS.border,
      opacity: 0.7,
    },
    trackRailActive: {
      backgroundColor: COLORS.accentLight,
      opacity: 0.9,
    },
    thumb: {
      position: 'absolute',
      top: 0,
      right: 1,
      width: 11,
      backgroundColor: COLORS.bgMuted,
      borderWidth: 1,
      borderColor: COLORS.borderDark,
      alignItems: 'center',
      justifyContent: 'center',
      gap: 3,
      opacity: 0.88,
    },
    thumbActive: {
      width: 14,
      right: 0,
      backgroundColor: COLORS.accent,
      borderColor: COLORS.accent,
      opacity: 1,
    },
    gripLine: {
      width: 5,
      height: 1,
      backgroundColor: COLORS.textLight,
    },
    gripLineActive: {
      width: 7,
      backgroundColor: '#fff',
    },
    badge: {
      position: 'absolute',
      top: 0,
      right: 22,
      minWidth: 52,
      paddingHorizontal: 8,
      paddingVertical: 4,
      backgroundColor: COLORS.accent,
      borderWidth: 1,
      borderColor: COLORS.accent,
      alignItems: 'center',
      justifyContent: 'center',
    },
    badgeText: {
      fontSize: 11.5,
      fontWeight: '700',
      color: '#fff',
    },
  });
