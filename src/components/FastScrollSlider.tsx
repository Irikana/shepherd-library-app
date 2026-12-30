// 软件内快速滑动滑块（右侧悬浮垂直滑轨 + 可拖拽滑块 + 实时进度浮标）
// 性能架构：
// - 滚动位置与视口/内容尺寸通过 imperative handle（syncScroll / setMetrics）直写，
//   拖动与正常滑动期间父级编辑器 0 次 React 重渲染；
// - 滑块位移直走 Animated.Value，ScrollView.scrollTo 按 requestAnimationFrame 合并（每帧至多一次原生桥调用）；
// - 进度浮标拆为独立轻量叶组件（SliderBadge），仅在文案真正变化时局部刷新。
import React, {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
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
const BADGE_MIN_INTERVAL_MS = 40;

export interface FastScrollSliderHandle {
  /** 外部 ScrollView 滚动时同步滑块位置（零重渲染） */
  syncScroll: (y: number) => void;
  /** 外部 ScrollView 视口/内容高度变更时更新度量（仅变化明显时刷新滑块高度） */
  setMetrics: (viewportHeight: number, contentHeight: number) => void;
}

export interface FastScrollSliderProps {
  /** 关联的 ScrollView ref */
  scrollRef: React.RefObject<ScrollView | null>;
  /** 拖动过程中同步最新 y 到调用方 ref（勿在回调里触发 setState / store 写入！） */
  onScrollRefUpdate?: (y: number) => void;
  /** 拖动开始通知（用于标记手动滚动，勿触发重渲染） */
  onDragStart?: () => void;
  /** 拖动或点轨跳转结束时回传最终偏移（用于持久化滚动进度） */
  onScrollEnd?: (y: number) => void;
  /** 自定义拖动时的进度浮标文案（默认百分比） */
  formatLabel?: (ratio: number, targetY: number) => string;
  /** 临时隐藏（如块正在拖动排序时） */
  hidden?: boolean;
}

interface SliderBadgeHandle {
  setText: (txt: string) => void;
}

/** 独立浮标子组件：文案变化仅重渲染这一行 Text，不触碰滑轨或编辑器 */
const SliderBadge = forwardRef<
  SliderBadgeHandle,
  {
    thumbTopAnim: Animated.Value;
    offsetY: number;
    colors: Palette;
  }
>(function SliderBadge({ thumbTopAnim, offsetY, colors }, ref) {
  const [text, setText] = useState('');
  const s = useMemo(() => createBadgeStyles(colors), [colors]);

  useImperativeHandle(
    ref,
    () => ({
      setText: (next: string) => {
        setText((prev) => (prev === next ? prev : next));
      },
    }),
    [],
  );

  if (!text) return null;

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        s.badge,
        {
          transform: [{ translateY: Animated.add(thumbTopAnim, offsetY) }],
        },
      ]}
    >
      <Text style={s.badgeText} numberOfLines={1}>
        {text}
      </Text>
    </Animated.View>
  );
});

export const FastScrollSlider = forwardRef<FastScrollSliderHandle, FastScrollSliderProps>(
  function FastScrollSlider(
    {
      scrollRef,
      onScrollRefUpdate,
      onDragStart,
      onScrollEnd,
      formatLabel,
      hidden = false,
    },
    ref,
  ) {
    const { colors } = useTheme();
    const s = useMemo(() => createStyles(colors), [colors]);

    const [metrics, setMetricsState] = useState({ viewportH: 0, contentH: 0 });
    const [dragging, setDragging] = useState(false);

    const maxScroll = Math.max(0, metrics.contentH - metrics.viewportH);
    const scrollable = !hidden && metrics.viewportH > 80 && maxScroll > 80;

    const trackHeight = Math.max(60, metrics.viewportH - TRACK_PADDING_V * 2);
    const thumbHeight = scrollable
      ? Math.max(
          MIN_THUMB_HEIGHT,
          Math.min(
            trackHeight * MAX_THUMB_RATIO,
            (metrics.viewportH / Math.max(1, metrics.contentH)) * trackHeight,
          ),
        )
      : MIN_THUMB_HEIGHT;
    const maxThumbTop = Math.max(1, trackHeight - thumbHeight);

    const thumbTopAnim = useRef(new Animated.Value(0)).current;
    const thumbTopRef = useRef(0);
    const lastScrollYRef = useRef(0);
    const draggingRef = useRef(false);
    const dragStartTopRef = useRef(0);
    const trackViewRef = useRef<View>(null);
    const trackPageYRef = useRef<number | null>(null);
    const badgeRef = useRef<SliderBadgeHandle>(null);
    const lastBadgeAtRef = useRef(0);
    const lastBadgeTextRef = useRef('');

    // rAF 合并 scrollTo：无论触摸采样率多高，每显示帧最多发送 1 次原生滚动指令
    const pendingScrollYRef = useRef<number | null>(null);
    const rafIdRef = useRef<number | null>(null);

    useEffect(() => {
      return () => {
        if (rafIdRef.current !== null) {
          cancelAnimationFrame(rafIdRef.current);
          rafIdRef.current = null;
        }
      };
    }, []);

    const cfgRef = useRef({
      maxScroll,
      maxThumbTop,
      thumbHeight,
      scrollable,
      scrollRef,
      onScrollRefUpdate,
      onDragStart,
      onScrollEnd,
      formatLabel,
    });
    cfgRef.current = {
      maxScroll,
      maxThumbTop,
      thumbHeight,
      scrollable,
      scrollRef,
      onScrollRefUpdate,
      onDragStart,
      onScrollEnd,
      formatLabel,
    };

    const flushScrollTo = (immediate = false) => {
      if (immediate) {
        if (rafIdRef.current !== null) {
          cancelAnimationFrame(rafIdRef.current);
          rafIdRef.current = null;
        }
        if (pendingScrollYRef.current !== null) {
          const y = pendingScrollYRef.current;
          pendingScrollYRef.current = null;
          cfgRef.current.scrollRef.current?.scrollTo({ y, animated: false });
        }
        return;
      }
      if (rafIdRef.current !== null) return;
      rafIdRef.current = requestAnimationFrame(() => {
        rafIdRef.current = null;
        if (pendingScrollYRef.current !== null) {
          const y = pendingScrollYRef.current;
          pendingScrollYRef.current = null;
          cfgRef.current.scrollRef.current?.scrollTo({ y, animated: false });
        }
      });
    };

    const updateBadge = (ratio: number, targetY: number, force = false) => {
      const now = Date.now();
      if (!force && now - lastBadgeAtRef.current < BADGE_MIN_INTERVAL_MS) return;
      const c = cfgRef.current;
      const label = c.formatLabel ? c.formatLabel(ratio, targetY) : `${Math.round(ratio * 100)}%`;
      if (label !== lastBadgeTextRef.current || force) {
        lastBadgeAtRef.current = now;
        lastBadgeTextRef.current = label;
        badgeRef.current?.setText(label);
      }
    };

    const syncThumbToY = (y: number, curMaxScroll: number, curMaxThumbTop: number) => {
      const ratio = curMaxScroll > 0 ? Math.max(0, Math.min(1, y / curMaxScroll)) : 0;
      const nextTop = ratio * curMaxThumbTop;
      thumbTopRef.current = nextTop;
      thumbTopAnim.setValue(nextTop);
    };

    useImperativeHandle(
      ref,
      () => ({
        syncScroll: (y: number) => {
          lastScrollYRef.current = y;
          if (draggingRef.current) return;
          const c = cfgRef.current;
          if (!c.scrollable) return;
          syncThumbToY(y, c.maxScroll, c.maxThumbTop);
        },
        setMetrics: (vpH: number, ctH: number) => {
          const rVp = Math.round(vpH);
          const rCt = Math.round(ctH);
          setMetricsState((prev) => {
            if (Math.abs(prev.viewportH - rVp) < 4 && Math.abs(prev.contentH - rCt) < 8) {
              return prev;
            }
            const nextMaxScroll = Math.max(0, rCt - rVp);
            if (!draggingRef.current && rVp > 80 && nextMaxScroll > 80) {
              const nextTrackH = Math.max(60, rVp - TRACK_PADDING_V * 2);
              const nextThumbH = Math.max(
                MIN_THUMB_HEIGHT,
                Math.min(nextTrackH * MAX_THUMB_RATIO, (rVp / Math.max(1, rCt)) * nextTrackH),
              );
              const nextMaxThumb = Math.max(1, nextTrackH - nextThumbH);
              syncThumbToY(lastScrollYRef.current, nextMaxScroll, nextMaxThumb);
            }
            return { viewportH: rVp, contentH: rCt };
          });
        },
      }),
      [thumbTopAnim],
    );

    const measureTrack = () => {
      trackViewRef.current?.measureInWindow((_x, y) => {
        if (typeof y === 'number' && !Number.isNaN(y)) {
          trackPageYRef.current = y;
        }
      });
    };

    const applyThumbTop = (rawTop: number, immediate = false) => {
      const c = cfgRef.current;
      const clamped = Math.max(0, Math.min(c.maxThumbTop, rawTop));
      thumbTopRef.current = clamped;
      thumbTopAnim.setValue(clamped);
      const ratio = c.maxThumbTop > 0 ? clamped / c.maxThumbTop : 0;
      const targetY = Math.round(ratio * c.maxScroll);
      lastScrollYRef.current = targetY;
      pendingScrollYRef.current = targetY;
      c.onScrollRefUpdate?.(targetY);
      flushScrollTo(immediate);
      updateBadge(ratio, targetY, immediate);
    };

    const finishDrag = () => {
      if (!draggingRef.current) return;
      flushScrollTo(true);
      draggingRef.current = false;
      lastBadgeTextRef.current = '';
      setDragging(false);
      cfgRef.current.onScrollEnd?.(lastScrollYRef.current);
    };

    const pan = useMemo(
      () =>
        PanResponder.create({
          onStartShouldSetPanResponder: () => true,
          onMoveShouldSetPanResponder: () => true,
          onPanResponderTerminationRequest: () => false,
          onShouldBlockNativeResponder: () => true,
          onPanResponderGrant: (e) => {
            const c = cfgRef.current;
            draggingRef.current = true;
            setDragging(true);
            c.onDragStart?.();

            const pageY = e.nativeEvent.pageY;
            let startTop = thumbTopRef.current;
            if (trackPageYRef.current !== null && typeof pageY === 'number') {
              const relY = pageY - trackPageYRef.current;
              const hitThumb = relY >= startTop - 12 && relY <= startTop + c.thumbHeight + 12;
              if (!hitThumb) {
                startTop = Math.max(0, Math.min(c.maxThumbTop, relY - c.thumbHeight / 2));
                applyThumbTop(startTop, true);
              } else {
                const ratio = c.maxThumbTop > 0 ? startTop / c.maxThumbTop : 0;
                const targetY = Math.round(ratio * c.maxScroll);
                // 延迟到下一帧确保 SliderBadge 挂载后显示初始进度
                requestAnimationFrame(() => updateBadge(ratio, targetY, true));
              }
            } else {
              const ratio = c.maxThumbTop > 0 ? startTop / c.maxThumbTop : 0;
              const targetY = Math.round(ratio * c.maxScroll);
              requestAnimationFrame(() => updateBadge(ratio, targetY, true));
            }
            dragStartTopRef.current = startTop;
            measureTrack();
          },
          onPanResponderMove: (_e, g) => {
            applyThumbTop(dragStartTopRef.current + g.dy, false);
          },
          onPanResponderRelease: finishDrag,
          onPanResponderTerminate: finishDrag,
        }),
      [],
    );

    if (!scrollable) return null;

    const badgeOffsetY = TRACK_PADDING_V + Math.max(0, thumbHeight / 2 - 13);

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

        {/* 拖动时左侧进度浮标（独立叶组件，文案更新不触发滑轨/编辑器重渲染） */}
        {dragging && (
          <SliderBadge
            ref={badgeRef}
            thumbTopAnim={thumbTopAnim}
            offsetY={badgeOffsetY}
            colors={colors}
          />
        )}
      </View>
    );
  },
);

const createBadgeStyles = (COLORS: Palette) =>
  StyleSheet.create({
    badge: {
      position: 'absolute',
      top: 0,
      right: 26,
      minWidth: 54,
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
      width: 28,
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
      width: 12,
      backgroundColor: COLORS.bgMuted,
      borderWidth: 1,
      borderColor: COLORS.borderDark,
      alignItems: 'center',
      justifyContent: 'center',
      gap: 3,
      opacity: 0.9,
    },
    thumbActive: {
      width: 16,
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
      width: 8,
      backgroundColor: '#fff',
    },
  });
