// 首页：功能入口卡片 + 版本号 + 速率限制
import React, { useEffect, useMemo } from 'react';
import { Alert, Animated, Easing, Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Platform } from 'react-native';
import type { ViewStyle } from 'react-native';
import { useRouter } from 'expo-router';
import Constants from 'expo-constants';
import { useAuthStore } from '../src/store/auth-store';
import { useComposeStore } from '../src/store/compose-store';
import { useDraftsStore } from '../src/store/drafts-store';
import { usePrelaunchStore } from '../src/store/prelaunch-store';
import { rateLimit } from '../src/lib/rate-limit';
import { SPACING, useTheme, type Palette } from '../src/theme';
import { PressFX } from '../src/components/PressFX';
import type { EntryType } from '../src/types';
import LogoImage from '../src/assets/shephrdsLibraryWrite.png';

const APP_VERSION = Constants.expoConfig?.version ?? '0.0.0';

/** 入场动画：仅前 8 个条目参与，fade in + 12px 上移，每项错峰 40ms，单段时长 240ms */
const ENTER_MAX = 9;
const ENTER_STAGGER_MS = 40;
const ENTER_DURATION_MS = 240;
const ENTER_TRANSLATE_Y = 12;
/** 超过入场动画条目上限后复用：进度恒为 1，保持渲染路径一致 */
const ENTER_DONE = new Animated.Value(1);

interface FeatureItem {
  title: string;
  desc: string;
  href?: string;
  enabled: boolean;
  badge?: string;
  entryType?: EntryType;
}

/** 平台感知的确认对话框 */
function confirmDialog(
  title: string,
  message: string,
  onConfirm: () => void,
): void {
  if (Platform.OS === 'web') {
    if (window.confirm(`${title}\n\n${message}`)) {
      onConfirm();
    }
  } else {
    Alert.alert(title, message, [
      { text: '取消', style: 'cancel' },
      { text: '退出', style: 'destructive', onPress: onConfirm },
    ]);
  }
}

export default function HomeScreen() {
  const router = useRouter();
  const { login, logout } = useAuthStore();
  const { isDark, colors } = useTheme();
  const s = createStyles(colors);

  const draftCount = useDraftsStore((st) => st.drafts.length);
  const prelaunchCount = usePrelaunchStore((st) => st.remoteItems.length);

  const enterValues = useMemo(
    () => Array.from({ length: ENTER_MAX }, () => new Animated.Value(0)),
    [],
  );
  useEffect(() => {
    const anims = enterValues.map((v, i) =>
      Animated.timing(v, {
        toValue: 1,
        duration: ENTER_DURATION_MS,
        delay: i * ENTER_STAGGER_MS,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
    );
    Animated.parallel(anims).start();
  }, [enterValues]);

  /** 第 i 项的入场样式：opacity 0->1，translateY 12->0 */
  const enterStyle = (i: number): Animated.WithAnimatedValue<ViewStyle> => {
    const v = i < ENTER_MAX ? enterValues[i] : ENTER_DONE;
    return {
      opacity: v,
      transform: [
        {
          translateY: v.interpolate({
            inputRange: [0, 1],
            outputRange: [ENTER_TRANSLATE_Y, 0],
          }),
        },
      ],
    };
  };

  const FEATURES: FeatureItem[] = [
    {
      title: '撰写文章',
      desc: '双标题 + Markdown 编辑器，生成合规 HTML 后分类上传；支持在新闻板块展示（含海报）',
      href: '/compose/article',
      enabled: true,
      entryType: 'article',
    },
    {
      title: '撰写知识词条',
      desc: '为知识馆（现象 / 可回忆 / 可追溯）创建词条页，正文按 概述 / 详细说明 / 历史 分节，发布后自动同步分类页词条列表',
      href: '/compose/article',
      enabled: true,
      entryType: 'knowledge',
    },
    {
      title: '模板管理',
      desc: '正文习惯格式与自定义模板管理，支持增删改查及一键插入编辑器',
      href: '/templates',
      enabled: true,
    },
    {
      title: '草稿箱',
      desc: '自动保存的未完成文章，可恢复继续编辑',
      href: '/drafts',
      enabled: true,
      badge: draftCount > 0 ? `${draftCount} 篇` : undefined,
    },
    {
      title: '预上线管理',
      desc: '管理静默预上传的长篇文章：预览阅读、继续撰写、确认正式上线，支持一键撤回预上线或退回草稿箱',
      href: '/prelaunch',
      enabled: true,
      badge: prelaunchCount > 0 ? `${prelaunchCount} 篇` : undefined,
    },
    {
      title: '内容编辑',
      desc: '浏览仓库文件树，编辑已有文章/新闻——元数据表单 + Markdown 正文 + 源码 + 网站样式预览四种方式；文章可在编辑处直接展示或撤下新闻板块（含海报），锁定后仍可滑动浏览',
      href: '/browser',
      enabled: true,
    },
    {
      title: '图片上传',
      desc: '从相册选图，原图上传到 image/ 等图片目录',
      href: '/upload',
      enabled: true,
    },
    {
      title: '日志/版本',
      desc: '检查更新、下载最新 APK、访问 SlyWrite 网站',
      href: '/updates',
      enabled: true,
    },
    {
      title: '全部更新日志',
      desc: '最新版本在前的完整迭代记录，顶部可滑动时间条与日志卡片联动',
      href: '/changelog',
      enabled: true,
    },
    {
      title: '设置',
      desc: '主题（浅色 / 深色 / 跟随系统 / 暖米 / 雾蓝 / 森绿 / 日暮 / 海洋 / 薰衣草 / 咖啡 / 薄荷）、站点配置与个性化',
      href: '/settings',
      enabled: true,
    },
  ];

  const handleLogout = () => {
    confirmDialog('退出登录', '确定要退出吗？Token 将从本机清除。', () => logout());
  };

  return (
    <ScrollView style={s.container} contentContainerStyle={s.content}>
      {/* 品牌区 */}
      <View style={s.brand}>
        <Image
          source={LogoImage}
          style={[s.logo, isDark ? s.logoDark : s.logoLight]}
          resizeMode="contain"
        />
        <View style={{ flex: 1 }}>
          <Text
            style={s.brandName}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.7}
          >
            SlyWrite
          </Text>
          <Text style={s.brandSub}>牧羊人图书馆 · 写作管理</Text>
        </View>
        <View style={s.brandRight}>
          <View style={s.appVersionBox}>
            <Text style={s.appVersionLabel}>软件版本</Text>
            <Text style={s.appVersionValue}>v{APP_VERSION}</Text>
          </View>
        </View>
      </View>

      {/* 状态条 */}
      <View style={s.statusBar}>
        <View style={{ flex: 1 }}>
          <Text style={s.statusLabel}>已登录</Text>
          <Text style={s.statusValue}>{login}</Text>
        </View>
      </View>

      {/* 速率限制 */}
      {rateLimit.isLow && (
        <View style={s.rateWarn}>
          <Text style={s.rateWarnText}>
            API 速率剩余 {rateLimit.state.remaining}，重置于{' '}
            {rateLimit.resetDate?.toLocaleTimeString() ?? '稍后'}
          </Text>
        </View>
      )}

      {/* 功能入口：前 8 项错峰入场；主要撰写入口使用 PressFX 按压反馈，其余保持 Pressable */}
      <Text style={s.sectionTitle}>功能</Text>
      {FEATURES.map((f, i) => {
        const cardStyle = [s.card, !f.enabled && s.cardDisabled];
        const handlePress = () => {
          if (!f.enabled || !f.href) return;
          // 入口动作 = 新建：先起对应类型的新会话（清表单 + 新 draftId），再进统一撰写页。
          // 「继续编辑」只从草稿箱进入（草稿箱条目会 loadDraft 带上草稿 id）
          if (f.entryType === 'knowledge') useComposeStore.getState().startNewKnowledge();
          else if (f.entryType === 'article') useComposeStore.getState().startNewArticle();
          router.push(f.href);
        };
        const cardBody = (
          <>
            <View style={s.cardHeader}>
              <Text style={[s.cardTitle, !f.enabled && s.textDisabled]}>{f.title}</Text>
              {f.badge && <Text style={s.badge}>{f.badge}</Text>}
            </View>
            <Text style={s.cardDesc}>{f.desc}</Text>
          </>
        );
        return (
          <Animated.View key={f.title} style={enterStyle(i)}>
            {f.entryType ? (
              <PressFX style={cardStyle} onPress={handlePress}>
                {cardBody}
              </PressFX>
            ) : (
              <Pressable style={cardStyle} onPress={handlePress}>
                {cardBody}
              </Pressable>
            )}
          </Animated.View>
        );
      })}

      {/* 操作 */}
      <View style={s.actions}>
        <PressFX style={s.logoutBtn} onPress={handleLogout}>
          <Text style={s.logoutText}>退出登录</Text>
        </PressFX>
      </View>
    </ScrollView>
  );
}

const createStyles = (COLORS: Palette) =>
  StyleSheet.create({
    container: { flex: 1, backgroundColor: COLORS.bgSubtle },
    content: { padding: SPACING.md, paddingBottom: SPACING.xl },
    brand: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: COLORS.bg,
      borderWidth: 1,
      borderColor: COLORS.border,
      padding: SPACING.md,
      marginBottom: SPACING.md,
    },
    logo: { width: 56, height: 56, marginRight: SPACING.sm },
    logoDark: { tintColor: '#ffffff' },
    logoLight: { tintColor: '#1a1a1a' },
    brandName: { fontSize: 22, fontWeight: '700', color: COLORS.accent },
    brandSub: { fontSize: 12, color: COLORS.textLight, marginTop: 2 },
    brandRight: { flexDirection: 'row', alignItems: 'center', marginLeft: SPACING.sm },
    appVersionBox: { alignItems: 'flex-end' },
    appVersionLabel: { fontSize: 11, color: COLORS.textLight },
    appVersionValue: { fontSize: 13, color: COLORS.textSecondary, fontWeight: '600', marginTop: 2 },
    statusBar: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: COLORS.bg,
      borderWidth: 1,
      borderColor: COLORS.border,
      padding: SPACING.md,
      marginBottom: SPACING.md,
    },
    statusLabel: { fontSize: 12, color: COLORS.textLight },
    statusValue: { fontSize: 15, color: COLORS.accent, fontWeight: '600', marginTop: 2 },
    rateWarn: {
      backgroundColor: COLORS.dangerBg,
      borderLeftWidth: 4,
      borderLeftColor: COLORS.danger,
      padding: SPACING.sm + 2,
      marginBottom: SPACING.md,
    },
    rateWarnText: { fontSize: 13, color: COLORS.danger },
    sectionTitle: {
      fontSize: 14,
      fontWeight: '600',
      color: COLORS.textSecondary,
      marginBottom: SPACING.sm,
    },
    card: {
      backgroundColor: COLORS.bg,
      borderWidth: 1,
      borderColor: COLORS.border,
      padding: SPACING.md,
      marginBottom: SPACING.sm,
    },
    cardDisabled: { opacity: 0.55 },
    cardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    cardTitle: { fontSize: 16, fontWeight: '600', color: COLORS.text },
    textDisabled: { color: COLORS.textLight },
    cardDesc: { fontSize: 13, color: COLORS.textSecondary, marginTop: 4, lineHeight: 20 },
    badge: {
      fontSize: 11,
      fontWeight: '600',
      color: COLORS.textLight,
      backgroundColor: COLORS.bgMuted,
      borderWidth: 1,
      borderColor: COLORS.border,
      paddingHorizontal: 8,
      paddingVertical: 2,
    },
    actions: { flexDirection: 'row', gap: SPACING.sm, marginTop: SPACING.lg },
    btnDisabled: { opacity: 0.5 },
    logoutBtn: {
      borderWidth: 1,
      borderColor: COLORS.danger,
      padding: SPACING.sm + 2,
      alignItems: 'center',
      paddingHorizontal: SPACING.lg,
    },
    logoutText: { color: COLORS.danger, fontWeight: '600', fontSize: 14 },
  });
