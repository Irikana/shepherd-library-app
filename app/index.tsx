// 首页：精简分组功能区（创作与发布 / 仓库与素材 / 版本与设置）+ 版本号 + 速率限制
import React, { useEffect, useMemo } from 'react';
import { Alert, Animated, Easing, Image, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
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
import LogoImage from '../src/assets/shephrdsLibraryWrite.png';

const APP_VERSION = Constants.expoConfig?.version ?? '0.0.0';

const ENTER_MAX = 4;
const ENTER_STAGGER_MS = 45;
const ENTER_DURATION_MS = 220;
const ENTER_TRANSLATE_Y = 10;

function confirmDialog(title: string, message: string, onConfirm: () => void): void {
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
  const s = useMemo(() => createStyles(colors), [colors]);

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
        useNativeDriver: Platform.OS !== 'web',
      }),
    );
    Animated.parallel(anims).start();
  }, [enterValues]);

  const enterStyle = (i: number): Animated.WithAnimatedValue<ViewStyle> => {
    const v = enterValues[Math.min(i, ENTER_MAX - 1)];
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

  const openNewArticle = () => {
    useComposeStore.getState().startNewArticle();
    router.push('/compose/article');
  };

  const openNewKnowledge = () => {
    useComposeStore.getState().startNewKnowledge();
    router.push('/compose/article');
  };

  const handleLogout = () => {
    confirmDialog('退出登录', '确定要退出吗？Token 将从本机清除。', () => logout());
  };

  return (
    <ScrollView style={s.container} contentContainerStyle={s.content}>
      {/* 品牌与账号概览 */}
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
          <Text style={s.brandSub}>
            牧羊人图书馆 · {login || '已登录'} · v{APP_VERSION}
          </Text>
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

      {/* 板块一：创作与发布（撰写文章 / 知识词条 / 草稿箱 / 预上线） */}
      <Animated.View style={[s.groupCard, enterStyle(0)]}>
        <Text style={s.groupTitle}>创作与发布</Text>
        <View style={s.gridRow}>
          <PressFX style={[s.primaryTile, s.tileHalf]} onPress={openNewArticle}>
            <Text style={s.primaryTileTitle}>撰写文章</Text>
            <Text style={s.primaryTileDesc}>文章 / 新闻与海报 / 离线语音</Text>
          </PressFX>
          <PressFX style={[s.primaryTile, s.tileHalf]} onPress={openNewKnowledge}>
            <Text style={s.primaryTileTitle}>撰写知识词条</Text>
            <Text style={s.primaryTileDesc}>现象 / 可回忆 / 可追溯分节</Text>
          </PressFX>
        </View>
        <View style={[s.gridRow, s.rowGap]}>
          <Pressable style={[s.subTile, s.tileHalf]} onPress={() => router.push('/drafts')}>
            <View style={s.tileHead}>
              <Text style={s.subTileTitle}>草稿箱</Text>
              {draftCount > 0 && <Text style={s.badge}>{draftCount} 篇</Text>}
            </View>
            <Text style={s.subTileDesc}>恢复未完成的本地草稿</Text>
          </Pressable>
          <Pressable style={[s.subTile, s.tileHalf]} onPress={() => router.push('/prelaunch')}>
            <View style={s.tileHead}>
              <Text style={s.subTileTitle}>预上线管理</Text>
              {prelaunchCount > 0 && <Text style={s.badge}>{prelaunchCount} 篇</Text>}
            </View>
            <Text style={s.subTileDesc}>继续撰写、转正发布或撤回</Text>
          </Pressable>
        </View>
      </Animated.View>

      {/* 板块二：仓库与素材（内容编辑 / 图片上传 / 模板管理） */}
      <Animated.View style={[s.groupCard, enterStyle(1)]}>
        <Text style={s.groupTitle}>仓库与素材</Text>
        <Pressable style={s.wideTile} onPress={() => router.push('/browser')}>
          <Text style={s.subTileTitle}>内容编辑</Text>
          <Text style={s.subTileDesc}>
            浏览仓库文件树，在线编辑已有文章、知识词条与站点页面（表单 / Markdown / 源码 / 预览）
          </Text>
        </Pressable>
        <View style={[s.gridRow, s.rowGap]}>
          <Pressable style={[s.subTile, s.tileHalf]} onPress={() => router.push('/upload')}>
            <Text style={s.subTileTitle}>图片上传</Text>
            <Text style={s.subTileDesc}>原图上传至站点图片目录</Text>
          </Pressable>
          <Pressable style={[s.subTile, s.tileHalf]} onPress={() => router.push('/templates')}>
            <Text style={s.subTileTitle}>模板管理</Text>
            <Text style={s.subTileDesc}>维护正文习惯格式与模板</Text>
          </Pressable>
        </View>
      </Animated.View>

      {/* 板块三：系统与更新（检查更新 / 更新日志 / 设置 / 离线语音模型） */}
      <Animated.View style={[s.groupCard, enterStyle(2)]}>
        <Text style={s.groupTitle}>系统与更新</Text>
        <View style={s.gridRow}>
          <Pressable style={[s.subTile, s.tileHalf]} onPress={() => router.push('/updates')}>
            <Text style={s.subTileTitle}>更新与镜像</Text>
            <Text style={s.subTileDesc}>检查新版、线路测速与下载</Text>
          </Pressable>
          <Pressable style={[s.subTile, s.tileHalf]} onPress={() => router.push('/changelog')}>
            <Text style={s.subTileTitle}>更新日志</Text>
            <Text style={s.subTileDesc}>查看各版本完整迭代记录</Text>
          </Pressable>
        </View>
        <View style={[s.gridRow, s.rowGap]}>
          <Pressable
            style={[s.subTile, Platform.OS === 'android' ? s.tileHalf : s.tileFull]}
            onPress={() => router.push('/settings')}
          >
            <Text style={s.subTileTitle}>设置与站点配置</Text>
            <Text style={s.subTileDesc}>多主题、分类、标签与联系方式</Text>
          </Pressable>
          {Platform.OS === 'android' && (
            <Pressable style={[s.subTile, s.tileHalf]} onPress={() => router.push('/asr-models')}>
              <Text style={s.subTileTitle}>离线语音模型</Text>
              <Text style={s.subTileDesc}>TinyASR / SenseVoice 下载管理</Text>
            </Pressable>
          )}
        </View>
      </Animated.View>

      {/* 底部退出操作 */}
      <Animated.View style={[s.actions, enterStyle(3)]}>
        <PressFX style={s.logoutBtn} onPress={handleLogout}>
          <Text style={s.logoutText}>退出登录</Text>
        </PressFX>
      </Animated.View>
    </ScrollView>
  );
}

const createStyles = (COLORS: Palette) =>
  StyleSheet.create({
    container: { flex: 1, backgroundColor: COLORS.bgSubtle },
    content: { padding: SPACING.md, paddingBottom: SPACING.xl, maxWidth: 920, width: '100%', alignSelf: 'center' },
    brand: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: COLORS.bg,
      borderWidth: 1,
      borderColor: COLORS.border,
      padding: SPACING.md,
      marginBottom: SPACING.md,
    },
    logo: { width: 48, height: 48, marginRight: SPACING.sm + 2 },
    logoDark: { tintColor: '#ffffff' },
    logoLight: { tintColor: '#1a1a1a' },
    brandName: { fontSize: 21, fontWeight: '700', color: COLORS.accent },
    brandSub: { fontSize: 12, color: COLORS.textLight, marginTop: 3 },
    rateWarn: {
      backgroundColor: COLORS.dangerBg,
      borderLeftWidth: 4,
      borderLeftColor: COLORS.danger,
      padding: SPACING.sm + 2,
      marginBottom: SPACING.md,
    },
    rateWarnText: { fontSize: 13, color: COLORS.danger },
    groupCard: {
      backgroundColor: COLORS.bg,
      borderWidth: 1,
      borderColor: COLORS.border,
      padding: SPACING.md,
      marginBottom: SPACING.md,
    },
    groupTitle: {
      fontSize: 12.5,
      fontWeight: '700',
      color: COLORS.textSecondary,
      marginBottom: SPACING.sm,
      letterSpacing: 0.4,
    },
    gridRow: {
      flexDirection: 'row',
      gap: SPACING.sm,
    },
    rowGap: { marginTop: SPACING.sm },
    tileHalf: { flex: 1 },
    tileFull: { flex: 1 },
    primaryTile: {
      borderWidth: 1,
      borderColor: COLORS.accent,
      backgroundColor: COLORS.infoBg,
      padding: SPACING.sm + 4,
    },
    primaryTileTitle: { fontSize: 15, fontWeight: '700', color: COLORS.accent },
    primaryTileDesc: { fontSize: 11.5, color: COLORS.textSecondary, marginTop: 4, lineHeight: 16 },
    wideTile: {
      borderWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bgSubtle,
      padding: SPACING.sm + 4,
    },
    subTile: {
      borderWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bgSubtle,
      padding: SPACING.sm + 3,
    },
    tileHead: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 6,
    },
    subTileTitle: { fontSize: 14, fontWeight: '600', color: COLORS.text },
    subTileDesc: { fontSize: 11.5, color: COLORS.textLight, marginTop: 4, lineHeight: 16 },
    badge: {
      fontSize: 10.5,
      fontWeight: '700',
      color: COLORS.accent,
      backgroundColor: COLORS.bg,
      borderWidth: 1,
      borderColor: COLORS.accent,
      paddingHorizontal: 6,
      paddingVertical: 1,
    },
    actions: { flexDirection: 'row', justifyContent: 'flex-start', marginTop: SPACING.xs },
    logoutBtn: {
      borderWidth: 1,
      borderColor: COLORS.danger,
      paddingVertical: SPACING.sm + 1,
      paddingHorizontal: SPACING.lg,
      alignItems: 'center',
      backgroundColor: COLORS.bg,
    },
    logoutText: { color: COLORS.danger, fontWeight: '600', fontSize: 13.5 },
  });
