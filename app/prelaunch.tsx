// 预上线文章管理页（单独板块）：
// - 展示仓库 library/prelaunch/ 中当前全部静默预上传的长篇文章
// - 支持：继续撰写（无缝载入块编辑器或源码编辑）、网站样式实时预览、选择正式分类确认上线、
//   退回本地草稿箱并撤除预上线（回退空间 1）
// - 同时展示「最近已上线文章」，支持一键撤回至预上线状态（从新闻/主列表/横幅/搜索下架并迁回预上线区，回退空间 2）
import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import { usePrelaunchStore, type PrelaunchHistoryRecord, type PrelaunchRemoteItem } from '../src/store/prelaunch-store';
import { useComposeStore } from '../src/store/compose-store';
import { useConfigStore } from '../src/store/config-store';
import { useEditorStore } from '../src/store/editor-store';
import { getFile } from '../src/lib/github-client';
import type { ArticleCategory } from '../src/lib/article-sync';
import type { NewsKind } from '../src/types';
import { buildPreviewHtml, getSiteCss, PREVIEW_BASE_URL } from '../src/lib/site-style';
import { HtmlPreview } from '../src/components/HtmlPreview';
import {
  fetchPrelaunchItems,
  loadPrelaunchForCompose,
  promotePrelaunchToPublish,
  rollbackPrelaunchToDraft,
  rollbackPublishedToPrelaunch,
} from '../src/lib/prelaunch';
import { SPACING, useTheme, type Palette } from '../src/theme';

function formatTime(ts: number): string {
  const d = new Date(ts);
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

export default function PrelaunchScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const s = createStyles(colors);

  const remoteItems = usePrelaunchStore((st) => st.remoteItems);
  const records = usePrelaunchStore((st) => st.records);
  const categories = useConfigStore((st) => st.categories);
  const tagColors = useConfigStore((st) => st.tagColors);

  const [loading, setLoading] = useState(false);
  const [busyMsg, setBusyMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // 预览弹窗状态
  const [previewHtml, setPreviewHtml] = useState<string | null>(null);
  const [previewTitle, setPreviewTitle] = useState('');
  const [siteCss, setSiteCss] = useState<string | null>(null);

  // 确认正式上线弹窗（选择目标分类、新闻同步开关与文字/海报新闻形态）
  const [publishItem, setPublishItem] = useState<PrelaunchRemoteItem | null>(null);
  const [targetCatKey, setTargetCatKey] = useState<string>('normal');
  const [publishAsNews, setPublishAsNews] = useState(false);
  const [promoteNewsKind, setPromoteNewsKind] = useState<NewsKind>('text');
  const [promotePosterUri, setPromotePosterUri] = useState<string | null>(null);
  const [promotePosterBase64, setPromotePosterBase64] = useState<string | null>(null);

  // 执行日志弹窗
  const [logs, setLogs] = useState<string[]>([]);
  const [logTitle, setLogTitle] = useState('');
  const [logVisible, setLogVisible] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      await fetchPrelaunchItems();
    } catch (err) {
      setErrorMsg((err as Error).message || '读取预上线列表失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void usePrelaunchStore.getState().init();
    void refresh();
  }, [refresh]);

  const recentPublished = records.filter((r) => r.status === 'published');

  /** 继续撰写：优先还原为 Markdown 进入撰写页块编辑器，无法自动还原时改用内容编辑器 */
  const handleContinueWriting = async (item: PrelaunchRemoteItem) => {
    setBusyMsg(`正在读取「${item.title}」…`);
    try {
      const res = await loadPrelaunchForCompose(item.path);
      setBusyMsg(null);
      if (res.form && res.markdownOk) {
        useComposeStore.getState().loadPrelaunch(res.form, item.path);
        router.push('/compose/article');
      } else {
        Alert.alert(
          '改用高级编辑器打开',
          '该篇含无法自动转为纯 Markdown 的复杂 HTML 结构，将在「内容编辑器」中打开（可直接源码与可视区编辑，不会丢失排版）。',
          [
            { text: '取消', style: 'cancel' },
            {
              text: '打开编辑器',
              onPress: () => {
                useEditorStore.getState().load(item.path, res.html, item.sha, item.fileName);
                router.push({ pathname: '/editor', params: { path: item.path, name: item.fileName } });
              },
            },
          ],
        );
      }
    } catch (err) {
      setBusyMsg(null);
      Alert.alert('读取失败', (err as Error).message);
    }
  };

  /** 在应用内套用网站样式实时预览 */
  const handlePreview = async (item: PrelaunchRemoteItem) => {
    setBusyMsg(`正在加载预览「${item.title}」…`);
    try {
      const [{ content }, css] = await Promise.all([
        getFile(item.path),
        siteCss ? Promise.resolve(siteCss) : getSiteCss(),
      ]);
      if (css && !siteCss) setSiteCss(css);
      setPreviewTitle(item.title);
      setPreviewHtml(buildPreviewHtml(content, css ?? siteCss));
      setBusyMsg(null);
    } catch (err) {
      setBusyMsg(null);
      Alert.alert('预览加载失败', (err as Error).message);
    }
  };

  /** 打开「确认正式上线」分类选择弹窗（默认回填原定分类与新闻意图） */
  const openPromoteModal = async (item: PrelaunchRemoteItem) => {
    setBusyMsg(`正在读取「${item.title}」设置…`);
    setPromoteNewsKind('text');
    setPromotePosterUri(null);
    setPromotePosterBase64(null);
    try {
      const { form } = await loadPrelaunchForCompose(item.path);
      setBusyMsg(null);
      const rec = records.find((r) => r.fileSlug === item.fileSlug);
      setTargetCatKey(form?.category || rec?.categoryKey || categories[0]?.key || 'normal');
      setPublishAsNews(Boolean(form?.isNews ?? rec?.isNews ?? false));
      setPublishItem(item);
    } catch {
      setBusyMsg(null);
      setTargetCatKey(categories[0]?.key || 'normal');
      setPublishAsNews(false);
      setPublishItem(item);
    }
  };

  /** 转正为海报新闻时选择原图海报（不压缩） */
  const pickPromotePoster = async () => {
    try {
      const res = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        quality: 1,
        base64: true,
      });
      if (res.canceled || !res.assets?.length) return;
      const asset = res.assets[0];
      if (!asset.base64) {
        Alert.alert('选图失败', '未能读取所选图片的数据，请换一张图片重试。');
        return;
      }
      setPromotePosterUri(asset.uri);
      setPromotePosterBase64(asset.base64);
    } catch (err) {
      Alert.alert('选图失败', `无法读取所选图片，请重试。\n\n${(err as Error).message}`);
    }
  };

  const closePromoteModal = () => {
    setPublishItem(null);
    setPromoteNewsKind('text');
    setPromotePosterUri(null);
    setPromotePosterBase64(null);
  };

  const confirmPromote = async () => {
    if (!publishItem) return;
    if (publishAsNews && promoteNewsKind === 'poster' && !promotePosterBase64) {
      Alert.alert('请选择海报图片', '选择「海报新闻」时请先选取一张海报图片，或切换回「文字新闻」。');
      return;
    }
    const item = publishItem;
    const targetCat: ArticleCategory = categories.find((c) => c.key === targetCatKey) ?? categories[0];
    const finalNewsKind: NewsKind = publishAsNews ? promoteNewsKind : 'text';
    const finalPosterBase64 = publishAsNews && promoteNewsKind === 'poster' ? promotePosterBase64 : null;
    closePromoteModal();
    setBusyMsg(`正在正式上线「${item.title}」…`);
    try {
      const res = await promotePrelaunchToPublish({
        prelaunchPath: item.path,
        targetCategory: targetCat,
        tagColors,
        publishAsNews,
        newsKind: finalNewsKind,
        posterBase64: finalPosterBase64,
      });
      setBusyMsg(null);
      setLogTitle('正式上线完成');
      setLogs([
        ...res.steps,
        '',
        '提示：如后续发现仍需修改，可在下方「最近正式上线」随时一键撤回至预上线状态。',
      ]);
      setLogVisible(true);
    } catch (err) {
      setBusyMsg(null);
      Alert.alert('正式上线失败', (err as Error).message);
    }
  };

  /** 回退空间 1：退回本地草稿箱并下架预上线 */
  const handleRollbackToDraft = (item: PrelaunchRemoteItem) => {
    Alert.alert(
      '退回草稿箱并撤除预上线',
      `将先把「${item.title}」完整备份进本机「草稿箱」，再从仓库 library/prelaunch/ 与预上线子页撤除。确认操作吗？`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '确认退回',
          style: 'destructive',
          onPress: async () => {
            setBusyMsg(`正在退回「${item.title}」至草稿箱…`);
            try {
              const steps = await rollbackPrelaunchToDraft(item.path);
              setBusyMsg(null);
              setLogTitle('已退回草稿箱');
              setLogs(steps);
              setLogVisible(true);
            } catch (err) {
              setBusyMsg(null);
              Alert.alert('退回失败', (err as Error).message);
            }
          },
        },
      ],
    );
  };

  /** 回退空间 2：把已正式上线文章撤回预上线状态 */
  const handleRollbackPublished = (rec: PrelaunchHistoryRecord) => {
    const pubPath = rec.publishedPath;
    if (!pubPath) return;
    const targetCat: ArticleCategory = categories.find((c) => c.key === rec.categoryKey) ?? categories[0];
    Alert.alert(
      '撤回至预上线状态',
      `将把「${rec.title}」从主页新闻、最新文章横幅、library.html、navigator.html 与站内搜索全部下架，并迁回 library/prelaunch/ 预览区（原文保留不删）。确认撤回吗？`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '确认撤回',
          style: 'destructive',
          onPress: async () => {
            setBusyMsg(`正在撤回「${rec.title}」至预上线区…`);
            try {
              const res = await rollbackPublishedToPrelaunch({
                publishedPath: pubPath,
                targetCategory: targetCat,
                tagColors,
                wasNews: rec.isNews,
              });
              setBusyMsg(null);
              setLogTitle('已撤回至预上线区');
              setLogs(res.steps);
              setLogVisible(true);
            } catch (err) {
              setBusyMsg(null);
              Alert.alert('撤回失败', (err as Error).message);
            }
          },
        },
      ],
    );
  };

  return (
    <View style={s.container}>
      {/* 顶部说明与操作条 */}
      <View style={s.topBar}>
        <View style={{ flex: 1 }}>
          <Text style={s.topTitle}>静默预上线工作台</Text>
          <Text style={s.topSub}>对应网站「预上传文章」分类子页面（library/prelaunch/index.html）</Text>
        </View>
        <Pressable style={s.refreshBtn} onPress={refresh} disabled={loading}>
          <Text style={s.refreshText}>{loading ? '刷新中…' : '刷新'}</Text>
        </Pressable>
      </View>

      {errorMsg && (
        <View style={s.errBox}>
          <Text style={s.errText}>{errorMsg}</Text>
        </View>
      )}

      <FlatList
        data={remoteItems}
        keyExtractor={(it) => it.path}
        contentContainerStyle={s.listContent}
        ListHeaderComponent={
          <Text style={s.secTitle}>当前预上线文章（{remoteItems.length} 篇）</Text>
        }
        ListEmptyComponent={
          <View style={s.emptyCard}>
            <Text style={s.emptyTitle}>{loading ? '正在从仓库同步…' : '暂无预上线文章'}</Text>
            <Text style={s.emptyDesc}>
              撰写长篇文章时，可在「元数据」打开「预览上线（静默预上传）」，上传后会统一显示在此管理。
            </Text>
          </View>
        }
        renderItem={({ item }) => (
          <View style={s.card}>
            <View style={s.cardHead}>
              <Text style={s.badge}>预上线中</Text>
              <Text style={s.cardTitle} numberOfLines={2}>
                {item.title}
              </Text>
            </View>
            <Text style={s.cardPath}>{item.path}</Text>
            <View style={s.btnRow}>
              <Pressable style={[s.btn, s.btnPrimary]} onPress={() => handleContinueWriting(item)}>
                <Text style={s.btnPrimaryText}>继续撰写</Text>
              </Pressable>
              <Pressable style={s.btn} onPress={() => handlePreview(item)}>
                <Text style={s.btnText}>预览阅读</Text>
              </Pressable>
              <Pressable style={[s.btn, s.btnPromote]} onPress={() => openPromoteModal(item)}>
                <Text style={s.btnPromoteText}>确认上线</Text>
              </Pressable>
              <Pressable style={[s.btn, s.btnWarn]} onPress={() => handleRollbackToDraft(item)}>
                <Text style={s.btnWarnText}>退回草稿</Text>
              </Pressable>
            </View>
          </View>
        )}
        ListFooterComponent={
          <View style={s.footerSec}>
            <Text style={s.secTitle}>最近正式上线 · 回退空间（{recentPublished.length} 篇）</Text>
            <Text style={s.secHint}>
              从预上线正式发布的文章若需继续大修，可在此一键撤回至预上线状态（也可在「内容编辑」打开任意已有文章后点击右上「退预上线」）。
            </Text>
            {recentPublished.length === 0 ? (
              <View style={s.emptyCard}>
                <Text style={s.emptyDesc}>暂无可撤回的近期正式上线记录。</Text>
              </View>
            ) : (
              recentPublished.map((rec) => (
                <View key={rec.id} style={s.card}>
                  <View style={s.cardHead}>
                    <Text style={[s.badge, s.badgePub]}>已正式上线</Text>
                    <Text style={s.cardTitle} numberOfLines={1}>
                      {rec.title}
                    </Text>
                  </View>
                  <Text style={s.cardPath}>
                    {rec.publishedPath || `library/${rec.fileSlug}.html`} · {formatTime(rec.updatedAt)}
                  </Text>
                  <View style={s.btnRow}>
                    <Pressable style={[s.btn, s.btnWarn]} onPress={() => handleRollbackPublished(rec)}>
                      <Text style={s.btnWarnText}>撤回至预上线</Text>
                    </Pressable>
                    <Pressable
                      style={s.btn}
                      onPress={() => void usePrelaunchStore.getState().removeRecord(rec.id)}
                    >
                      <Text style={s.btnText}>移除记录</Text>
                    </Pressable>
                  </View>
                </View>
              ))
            )}
          </View>
        }
      />

      {/* 预览全文弹窗 */}
      <Modal visible={previewHtml !== null} animationType="slide" onRequestClose={() => setPreviewHtml(null)}>
        <View style={s.modalPage}>
          <View style={s.modalTop}>
            <Text style={s.modalTopTitle} numberOfLines={1}>
              预览：{previewTitle}
            </Text>
            <Pressable style={s.modalCloseBtn} onPress={() => setPreviewHtml(null)}>
              <Text style={s.modalCloseText}>关闭</Text>
            </Pressable>
          </View>
          {previewHtml ? <HtmlPreview html={previewHtml} baseUrl={PREVIEW_BASE_URL} /> : null}
        </View>
      </Modal>

      {/* 确认正式上线设置弹窗 */}
      <Modal visible={publishItem !== null} transparent animationType="fade" onRequestClose={closePromoteModal}>
        <View style={s.overlay}>
          <View style={s.dialog}>
            <Text style={s.dialogTitle}>确认正式上线</Text>
            <Text style={s.dialogSub}>{publishItem?.title}</Text>
            <ScrollView style={s.dialogBodyScroll} showsVerticalScrollIndicator={false}>
              <Text style={s.label}>选择正式归入的文章分类：</Text>
              <View style={s.chipWrap}>
                {categories.map((cat) => {
                  const active = cat.key === targetCatKey;
                  return (
                    <Pressable
                      key={cat.key}
                      style={[s.chip, active && s.chipActive]}
                      onPress={() => setTargetCatKey(cat.key)}
                    >
                      <Text style={[s.chipText, active && s.chipTextActive]}>{cat.anchor}</Text>
                    </Pressable>
                  );
                })}
              </View>
              <View style={s.switchRow}>
                <Text style={s.switchLabel}>同时在新闻板块展示</Text>
                <Switch
                  value={publishAsNews}
                  onValueChange={setPublishAsNews}
                  trackColor={{ false: colors.border, true: colors.accent }}
                />
              </View>
              {publishAsNews && (
                <View style={s.newsOptionBox}>
                  <Text style={s.label}>新闻形态：</Text>
                  <View style={s.chipWrap}>
                    <Pressable
                      style={[s.chip, promoteNewsKind === 'text' && s.chipActive]}
                      onPress={() => setPromoteNewsKind('text')}
                    >
                      <Text style={[s.chipText, promoteNewsKind === 'text' && s.chipTextActive]}>
                        文字新闻
                      </Text>
                    </Pressable>
                    <Pressable
                      style={[s.chip, promoteNewsKind === 'poster' && s.chipActive]}
                      onPress={() => setPromoteNewsKind('poster')}
                    >
                      <Text style={[s.chipText, promoteNewsKind === 'poster' && s.chipTextActive]}>
                        海报新闻
                      </Text>
                    </Pressable>
                  </View>
                  {promoteNewsKind === 'poster' && (
                    <>
                      <Text style={s.label}>海报图片：</Text>
                      {promotePosterUri ? (
                        <Image
                          source={{ uri: promotePosterUri }}
                          style={s.posterPreview}
                          resizeMode="contain"
                        />
                      ) : null}
                      <Pressable style={s.pickPosterBtn} onPress={pickPromotePoster}>
                        <Text style={s.pickPosterText}>
                          {promotePosterUri ? '重新选择海报' : '选择海报图片'}
                        </Text>
                      </Pressable>
                      <Text style={s.posterHint}>
                        原图上传到 image/poster/，不压缩；海报新闻会替换主页左侧海报位，旧海报自动降级为右侧文字新闻。
                      </Text>
                    </>
                  )}
                </View>
              )}
              <Text style={s.dialogHint}>
                确认后将从 library/prelaunch/ 迁出，并同步写入目标分类列表、中英文 library.html、navigator.html、站内搜索与主页最新文章横幅。后续仍可随时点击「撤回至预上线」回退。
              </Text>
            </ScrollView>
            <View style={s.dialogBtns}>
              <Pressable style={s.dialogCancel} onPress={closePromoteModal}>
                <Text style={s.dialogCancelText}>取消</Text>
              </Pressable>
              <Pressable style={s.dialogConfirm} onPress={confirmPromote}>
                <Text style={s.dialogConfirmText}>确认正式上线</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* 忙碌遮罩 */}
      {busyMsg && (
        <View style={s.busyOverlay}>
          <ActivityIndicator size="large" color="#fff" />
          <Text style={s.busyText}>{busyMsg}</Text>
        </View>
      )}

      {/* 执行日志弹窗 */}
      <Modal visible={logVisible} transparent animationType="fade" onRequestClose={() => setLogVisible(false)}>
        <View style={s.overlay}>
          <View style={s.dialog}>
            <Text style={s.dialogTitle}>{logTitle}</Text>
            <ScrollView style={s.logScroll}>
              {logs.map((ln, idx) => (
                <Text key={idx} style={[s.logLine, ln.includes('[失败]') && s.logErr]}>
                  {ln}
                </Text>
              ))}
            </ScrollView>
            <Pressable style={s.dialogConfirm} onPress={() => setLogVisible(false)}>
              <Text style={s.dialogConfirmText}>完成</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const createStyles = (COLORS: Palette) =>
  StyleSheet.create({
    container: { flex: 1, backgroundColor: COLORS.bgSubtle },
    topBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: SPACING.sm,
      padding: SPACING.md,
      backgroundColor: COLORS.bg,
      borderBottomWidth: 1,
      borderColor: COLORS.border,
    },
    topTitle: { fontSize: 15, fontWeight: '700', color: COLORS.text },
    topSub: { fontSize: 11.5, color: COLORS.textLight, marginTop: 2 },
    refreshBtn: {
      borderWidth: 1,
      borderColor: COLORS.accent,
      backgroundColor: COLORS.infoBg,
      paddingHorizontal: 12,
      paddingVertical: 6,
    },
    refreshText: { fontSize: 12.5, color: COLORS.accent, fontWeight: '600' },
    errBox: {
      backgroundColor: COLORS.dangerBg,
      borderLeftWidth: 4,
      borderLeftColor: COLORS.danger,
      padding: SPACING.sm,
      margin: SPACING.md,
      marginBottom: 0,
    },
    errText: { fontSize: 12.5, color: COLORS.danger },
    listContent: { padding: SPACING.md, paddingBottom: SPACING.xl },
    secTitle: {
      fontSize: 13.5,
      fontWeight: '700',
      color: COLORS.textSecondary,
      marginBottom: SPACING.xs,
    },
    secHint: { fontSize: 11.5, color: COLORS.textLight, marginBottom: SPACING.sm, lineHeight: 17 },
    footerSec: { marginTop: SPACING.lg },
    emptyCard: {
      backgroundColor: COLORS.bg,
      borderWidth: 1,
      borderColor: COLORS.border,
      padding: SPACING.md,
      marginBottom: SPACING.sm,
    },
    emptyTitle: { fontSize: 14, fontWeight: '600', color: COLORS.textSecondary, marginBottom: 4 },
    emptyDesc: { fontSize: 12.5, color: COLORS.textLight, lineHeight: 18 },
    card: {
      backgroundColor: COLORS.bg,
      borderWidth: 1,
      borderColor: COLORS.border,
      padding: SPACING.md,
      marginBottom: SPACING.sm,
    },
    cardHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    badge: {
      fontSize: 10.5,
      fontWeight: '700',
      color: COLORS.accent,
      backgroundColor: COLORS.infoBg,
      borderWidth: 1,
      borderColor: COLORS.accent,
      paddingHorizontal: 6,
      paddingVertical: 2,
    },
    badgePub: {
      color: COLORS.success,
      backgroundColor: COLORS.successBg,
      borderColor: COLORS.success,
    },
    cardTitle: { flex: 1, fontSize: 15.5, fontWeight: '700', color: COLORS.text },
    cardPath: { fontSize: 11.5, color: COLORS.textLight, marginTop: 4 },
    btnRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: SPACING.sm },
    btn: {
      borderWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bgSubtle,
      paddingHorizontal: 10,
      paddingVertical: 6,
    },
    btnText: { fontSize: 12, color: COLORS.textSecondary, fontWeight: '600' },
    btnPrimary: { borderColor: COLORS.accent, backgroundColor: COLORS.infoBg },
    btnPrimaryText: { fontSize: 12, color: COLORS.accent, fontWeight: '700' },
    btnPromote: { borderColor: COLORS.accent, backgroundColor: COLORS.accent },
    btnPromoteText: { fontSize: 12, color: '#fff', fontWeight: '700' },
    btnWarn: { borderColor: COLORS.danger, backgroundColor: COLORS.dangerBg },
    btnWarnText: { fontSize: 12, color: COLORS.danger, fontWeight: '600' },
    modalPage: { flex: 1, backgroundColor: COLORS.bg },
    modalTop: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      padding: SPACING.md,
      borderBottomWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bgSubtle,
    },
    modalTopTitle: { flex: 1, fontSize: 14.5, fontWeight: '700', color: COLORS.text, marginRight: SPACING.sm },
    modalCloseBtn: {
      borderWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bg,
      paddingHorizontal: 12,
      paddingVertical: 5,
    },
    modalCloseText: { fontSize: 12.5, color: COLORS.textSecondary, fontWeight: '600' },
    overlay: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.5)',
      justifyContent: 'center',
      padding: SPACING.md,
    },
    dialog: {
      backgroundColor: COLORS.bg,
      borderWidth: 1,
      borderColor: COLORS.border,
      padding: SPACING.md,
      maxHeight: '85%',
    },
    dialogBodyScroll: {
      flexGrow: 0,
      maxHeight: 420,
    },
    newsOptionBox: {
      borderWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bgSubtle,
      padding: SPACING.sm,
      marginTop: SPACING.xs,
    },
    posterPreview: {
      width: '100%',
      height: 140,
      borderWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bg,
      marginBottom: SPACING.xs,
    },
    pickPosterBtn: {
      borderWidth: 1,
      borderColor: COLORS.accent,
      backgroundColor: COLORS.infoBg,
      paddingVertical: 8,
      alignItems: 'center',
    },
    pickPosterText: {
      fontSize: 13,
      color: COLORS.accent,
      fontWeight: '600',
    },
    posterHint: {
      fontSize: 11,
      color: COLORS.textLight,
      lineHeight: 16,
      marginTop: 5,
    },
    dialogTitle: { fontSize: 16, fontWeight: '700', color: COLORS.text, marginBottom: 4 },
    dialogSub: { fontSize: 13.5, fontWeight: '600', color: COLORS.accent, marginBottom: SPACING.sm },
    label: { fontSize: 12.5, color: COLORS.textSecondary, fontWeight: '600', marginBottom: 6 },
    chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: SPACING.sm },
    chip: {
      borderWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bgSubtle,
      paddingHorizontal: 10,
      paddingVertical: 5,
    },
    chipActive: { borderColor: COLORS.accent, backgroundColor: COLORS.accent },
    chipText: { fontSize: 12, color: COLORS.textSecondary },
    chipTextActive: { color: '#fff', fontWeight: '700' },
    switchRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginVertical: SPACING.xs,
    },
    switchLabel: { fontSize: 13, color: COLORS.text, flex: 1 },
    dialogHint: { fontSize: 11.5, color: COLORS.textLight, lineHeight: 17, marginVertical: SPACING.sm },
    dialogBtns: { flexDirection: 'row', gap: SPACING.sm, marginTop: SPACING.xs },
    dialogCancel: {
      flex: 1,
      borderWidth: 1,
      borderColor: COLORS.border,
      paddingVertical: 10,
      alignItems: 'center',
      backgroundColor: COLORS.bgSubtle,
    },
    dialogCancelText: { fontSize: 13.5, color: COLORS.textSecondary, fontWeight: '600' },
    dialogConfirm: {
      flex: 1,
      backgroundColor: COLORS.accent,
      paddingVertical: 10,
      alignItems: 'center',
    },
    dialogConfirmText: { fontSize: 13.5, color: '#fff', fontWeight: '700' },
    busyOverlay: {
      ...StyleSheet.absoluteFillObject,
      backgroundColor: 'rgba(0,0,0,0.55)',
      alignItems: 'center',
      justifyContent: 'center',
    },
    busyText: { color: '#fff', fontSize: 14, fontWeight: '600', marginTop: SPACING.sm },
    logScroll: { maxHeight: 280, marginBottom: SPACING.md },
    logLine: { fontSize: 12, color: COLORS.textSecondary, lineHeight: 19 },
    logErr: { color: COLORS.danger },
  });
