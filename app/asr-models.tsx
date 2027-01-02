// 离线语音模型管理页：双引擎按需下载/卸载、默认引擎切换、镜像源配置与内存释放
import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  ASR_ENGINES,
  MIRROR_PRESETS,
  formatBytes,
  type AsrEngineId,
  type MirrorPreset,
} from '../src/lib/asr-models';
import { useAsrStore } from '../src/store/asr-store';
import { SPACING, useTheme, type Palette } from '../src/theme';

export default function AsrModelsScreen() {
  const { colors } = useTheme();
  const s = useMemo(() => createStyles(colors), [colors]);

  const initialized = useAsrStore((st) => st.initialized);
  const nativeStatus = useAsrStore((st) => st.nativeStatus);
  const defaultEngine = useAsrStore((st) => st.defaultEngine);
  const tinyAsrScript = useAsrStore((st) => st.tinyAsrScript);
  const mirrorPreset = useAsrStore((st) => st.mirrorPreset);
  const customMirrorUrl = useAsrStore((st) => st.customMirrorUrl);
  const installed = useAsrStore((st) => st.installed);
  const downloads = useAsrStore((st) => st.downloads);
  const downloadErrors = useAsrStore((st) => st.downloadErrors);

  const init = useAsrStore((st) => st.init);
  const refreshInstalled = useAsrStore((st) => st.refreshInstalled);
  const setDefaultEngine = useAsrStore((st) => st.setDefaultEngine);
  const setTinyAsrScript = useAsrStore((st) => st.setTinyAsrScript);
  const setMirrorPreset = useAsrStore((st) => st.setMirrorPreset);
  const setCustomMirrorUrl = useAsrStore((st) => st.setCustomMirrorUrl);
  const downloadEngine = useAsrStore((st) => st.downloadEngine);
  const cancelDownload = useAsrStore((st) => st.cancelDownload);
  const uninstallEngine = useAsrStore((st) => st.uninstallEngine);
  const unloadNativeMemory = useAsrStore((st) => st.unloadNativeMemory);

  const [customDraft, setCustomDraft] = useState(customMirrorUrl);

  useEffect(() => {
    if (!initialized) {
      void init();
    } else {
      void refreshInstalled();
    }
  }, [initialized, init, refreshInstalled]);

  useEffect(() => {
    setCustomDraft(customMirrorUrl);
  }, [customMirrorUrl]);

  const totalDiskBytes = Object.values(installed).reduce((sum, it) => sum + (it?.totalBytes ?? 0), 0);

  const handleDownload = async (id: AsrEngineId) => {
    if (!nativeStatus?.available) {
      Alert.alert(
        '需要 Android 正式安装包',
        '当前运行环境缺少离线语音原生库，请安装最新构建的 arm64-v8a Release APK 后再下载使用。',
      );
      return;
    }
    const res = await downloadEngine(id);
    if (!res.ok && res.error && res.error !== '已取消下载') {
      Alert.alert('下载失败', `${res.error}\n\n可在上方切换下载源（如 HF-Mirror 国内镜像）后重试。`);
    }
  };

  const handleUninstall = (id: AsrEngineId, name: string) => {
    Alert.alert('确认卸载模型', `将删除「${name}」在手机上的离线权重文件，后续可随时重新下载。`, [
      { text: '取消', style: 'cancel' },
      {
        text: '卸载',
        style: 'destructive',
        onPress: () => {
          void uninstallEngine(id);
        },
      },
    ]);
  };

  const handleSelectMirror = (preset: MirrorPreset) => {
    setMirrorPreset(preset);
  };

  const handleSaveCustomMirror = () => {
    setCustomMirrorUrl(customDraft.trim());
    Alert.alert('已保存', '自定义镜像前缀已更新。');
  };

  const handleReleaseRam = async () => {
    await unloadNativeMemory();
    Alert.alert('已释放内存', '已卸载常驻内存中的离线语音模型，下次语音输入时将按需重新加载。');
  };

  return (
    <ScrollView style={s.container} contentContainerStyle={s.content}>
      {/* 运行环境状态条 */}
      <View style={[s.statusBanner, nativeStatus?.available ? s.statusOk : s.statusWarn]}>
        <Text style={s.statusTitle}>
          {nativeStatus?.available
            ? `离线语音内核就绪（${nativeStatus.abi}）`
            : '当前环境未加载原生离线语音库'}
        </Text>
        <Text style={s.statusDesc}>
          {nativeStatus?.available
            ? `TinyASR：${nativeStatus.tinyasr ? '可用' : '不可用'} · SenseVoice：${nativeStatus.sherpa ? '可用' : '不可用'} · 已占空间：${formatBytes(totalDiskBytes)}`
            : '离线语音功能需在 Android arm64-v8a 正式安装包内运行。'}
        </Text>
      </View>

      <Text style={s.hint}>
        两个引擎均不随安装包打包，按需下载/卸载；同一时间只会在内存中加载当前使用的那一个引擎，不会叠加占用内存。
      </Text>

      {/* 双引擎卡片 */}
      <Text style={s.sectionTitle}>离线识别引擎</Text>
      {ASR_ENGINES.map((eng) => {
        const info = installed[eng.id];
        const dl = downloads[eng.id];
        const err = downloadErrors[eng.id];
        const isDefault = defaultEngine === eng.id;
        const engineNativeOk =
          eng.id === 'tinyasr-zh' ? Boolean(nativeStatus?.tinyasr) : Boolean(nativeStatus?.sherpa);

        return (
          <View key={eng.id} style={[s.card, isDefault && info.installed && s.cardDefault]}>
            <View style={s.cardHead}>
              <View style={{ flex: 1 }}>
                <Text style={s.cardTitle}>{eng.name}</Text>
                <Text style={s.cardMeta}>
                  下载体积：{eng.downloadSizeLabel} · 运行内存：{eng.ramLabel}
                </Text>
              </View>
              <View style={[s.badge, info.installed ? s.badgeInstalled : s.badgeEmpty]}>
                <Text style={[s.badgeText, info.installed && s.badgeTextInstalled]}>
                  {info.installed ? (isDefault ? '默认已装' : '已安装') : '未下载'}
                </Text>
              </View>
            </View>

            <Text style={s.cardTagline}>{eng.tagline}</Text>

            <View style={s.featureList}>
              {eng.features.map((feat) => (
                <Text key={feat} style={s.featureItem}>
                  · {feat}
                </Text>
              ))}
            </View>

            {info.installed && (
              <Text style={s.diskLine}>本机已占用：{formatBytes(info.totalBytes)}</Text>
            )}

            {dl && (
              <View style={s.progressBox}>
                <View style={s.progressHead}>
                  <Text style={s.progressLabel} numberOfLines={1}>
                    {dl.status === 'unpacking'
                      ? dl.fileLabel
                      : `(${dl.fileIndex + 1}/${dl.fileCount}) ${dl.fileLabel}`}
                  </Text>
                  <Text style={s.progressPct}>{Math.round(dl.progress * 100)}%</Text>
                </View>
                <View style={s.progressTrack}>
                  <View style={[s.progressFill, { width: `${Math.round(dl.progress * 100)}%` }]} />
                </View>
                <Text style={s.progressSub}>
                  {dl.status === 'unpacking'
                    ? '原生高速解压中，请稍候…'
                    : `${formatBytes(dl.bytesWritten)} / ${formatBytes(dl.totalBytes)}`}
                </Text>
              </View>
            )}

            {err && !dl && <Text style={s.errorText}>上次下载失败：{err}</Text>}

            <View style={s.btnRow}>
              {dl ? (
                <Pressable style={s.dangerBtn} onPress={() => void cancelDownload(eng.id)}>
                  <Text style={s.dangerBtnText}>取消下载</Text>
                </Pressable>
              ) : info.installed ? (
                <>
                  {!isDefault && (
                    <Pressable style={s.primaryBtn} onPress={() => setDefaultEngine(eng.id)}>
                      <Text style={s.primaryBtnText}>设为默认引擎</Text>
                    </Pressable>
                  )}
                  <Pressable
                    style={s.dangerBtn}
                    onPress={() => handleUninstall(eng.id, eng.name)}
                  >
                    <Text style={s.dangerBtnText}>卸载释放空间</Text>
                  </Pressable>
                </>
              ) : (
                <Pressable
                  style={[s.primaryBtn, !engineNativeOk && s.btnDisabled]}
                  onPress={() => void handleDownload(eng.id)}
                >
                  <Text style={s.primaryBtnText}>下载模型（{eng.downloadSizeLabel}）</Text>
                </Pressable>
              )}
            </View>
          </View>
        );
      })}

      {/* TinyASR 简繁偏好 */}
      <Text style={s.sectionTitle}>TinyASR 输出字形</Text>
      <View style={s.chipRow}>
        <Pressable
          style={[s.chip, tinyAsrScript === 'zh-Hans' && s.chipActive]}
          onPress={() => setTinyAsrScript('zh-Hans')}
        >
          <Text style={[s.chipText, tinyAsrScript === 'zh-Hans' && s.chipTextActive]}>
            简体中文（zh-Hans）
          </Text>
        </Pressable>
        <Pressable
          style={[s.chip, tinyAsrScript === 'zh-Hant' && s.chipActive]}
          onPress={() => setTinyAsrScript('zh-Hant')}
        >
          <Text style={[s.chipText, tinyAsrScript === 'zh-Hant' && s.chipTextActive]}>
            繁体中文（zh-Hant）
          </Text>
        </Pressable>
      </View>

      {/* 下载镜像设置 */}
      <Text style={[s.sectionTitle, { marginTop: SPACING.lg }]}>模型下载源</Text>
      <View style={s.optionGroup}>
        {MIRROR_PRESETS.map((m) => {
          const active = mirrorPreset === m.key;
          return (
            <Pressable
              key={m.key}
              style={[s.option, active && s.optionActive]}
              onPress={() => handleSelectMirror(m.key)}
            >
              <View style={{ flex: 1 }}>
                <Text style={[s.optionLabel, active && s.optionLabelActive]}>{m.label}</Text>
                <Text style={s.optionDesc}>{m.desc}</Text>
              </View>
              {active && <Text style={s.optionMark}>当前</Text>}
            </Pressable>
          );
        })}
      </View>

      {mirrorPreset === 'custom' && (
        <View style={s.customRow}>
          <TextInput
            style={s.input}
            value={customDraft}
            onChangeText={setCustomDraft}
            placeholder="https://hf-mirror.com"
            placeholderTextColor={colors.textLight}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <Pressable style={s.saveBtn} onPress={handleSaveCustomMirror}>
            <Text style={s.saveBtnText}>保存</Text>
          </Pressable>
        </View>
      )}

      {/* 内存管理 */}
      <Text style={[s.sectionTitle, { marginTop: SPACING.lg }]}>内存管理</Text>
      <View style={s.memBox}>
        <Text style={s.hint}>
          识别完成后模型会短暂保留在内存中以便再次快速开口。若想立即收回全部模型内存，可手动释放。
        </Text>
        <Pressable style={s.secondaryBtn} onPress={() => void handleReleaseRam()}>
          <Text style={s.secondaryBtnText}>立即释放已加载的模型内存</Text>
        </Pressable>
      </View>
    </ScrollView>
  );
}

const createStyles = (COLORS: Palette) =>
  StyleSheet.create({
    container: { flex: 1, backgroundColor: COLORS.bgSubtle },
    content: { padding: SPACING.md, paddingBottom: SPACING.xl + 24 },
    statusBanner: {
      borderWidth: 1,
      borderLeftWidth: 3,
      padding: SPACING.md,
      marginBottom: SPACING.sm,
      backgroundColor: COLORS.bg,
    },
    statusOk: { borderColor: COLORS.border, borderLeftColor: COLORS.success },
    statusWarn: { borderColor: COLORS.border, borderLeftColor: COLORS.warning },
    statusTitle: { fontSize: 14, fontWeight: '700', color: COLORS.text },
    statusDesc: { fontSize: 12, color: COLORS.textSecondary, marginTop: 4, lineHeight: 18 },
    hint: { fontSize: 12, color: COLORS.textLight, lineHeight: 18, marginBottom: SPACING.sm },
    sectionTitle: {
      fontSize: 14,
      fontWeight: '600',
      color: COLORS.textSecondary,
      marginTop: SPACING.sm,
      marginBottom: SPACING.xs,
    },
    card: {
      borderWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bg,
      padding: SPACING.md,
      marginBottom: SPACING.md,
    },
    cardDefault: { borderColor: COLORS.accent },
    cardHead: { flexDirection: 'row', alignItems: 'flex-start', gap: SPACING.sm },
    cardTitle: { fontSize: 15, fontWeight: '700', color: COLORS.text },
    cardMeta: { fontSize: 11, color: COLORS.textLight, marginTop: 3 },
    badge: {
      borderWidth: 1,
      paddingHorizontal: 8,
      paddingVertical: 3,
    },
    badgeInstalled: { borderColor: COLORS.accent, backgroundColor: COLORS.infoBg },
    badgeEmpty: { borderColor: COLORS.border, backgroundColor: COLORS.bgSubtle },
    badgeText: { fontSize: 11, color: COLORS.textLight, fontWeight: '600' },
    badgeTextInstalled: { color: COLORS.accent },
    cardTagline: { fontSize: 13, color: COLORS.textSecondary, marginTop: SPACING.sm, lineHeight: 19 },
    featureList: { marginTop: SPACING.xs, gap: 3 },
    featureItem: { fontSize: 12, color: COLORS.textLight, lineHeight: 18 },
    diskLine: { fontSize: 12, color: COLORS.success, marginTop: SPACING.sm, fontWeight: '600' },
    progressBox: {
      marginTop: SPACING.sm,
      padding: SPACING.sm,
      borderWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bgSubtle,
    },
    progressHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    progressLabel: { flex: 1, fontSize: 12, color: COLORS.text, marginRight: SPACING.sm },
    progressPct: { fontSize: 12, fontWeight: '700', color: COLORS.accent },
    progressTrack: {
      height: 6,
      backgroundColor: COLORS.border,
      marginTop: 6,
      overflow: 'hidden',
    },
    progressFill: { height: '100%', backgroundColor: COLORS.accent },
    progressSub: { fontSize: 11, color: COLORS.textLight, marginTop: 5 },
    errorText: { fontSize: 12, color: COLORS.danger, marginTop: SPACING.sm, lineHeight: 18 },
    btnRow: { flexDirection: 'row', gap: SPACING.sm, marginTop: SPACING.md },
    primaryBtn: {
      flex: 1,
      backgroundColor: COLORS.accent,
      paddingVertical: SPACING.sm + 2,
      paddingHorizontal: SPACING.md,
      alignItems: 'center',
    },
    primaryBtnText: { color: '#fff', fontSize: 13, fontWeight: '600' },
    secondaryBtn: {
      borderWidth: 1,
      borderColor: COLORS.accent,
      paddingVertical: SPACING.sm + 2,
      alignItems: 'center',
      backgroundColor: COLORS.bgSubtle,
    },
    secondaryBtnText: { color: COLORS.accent, fontSize: 13, fontWeight: '600' },
    dangerBtn: {
      flex: 1,
      borderWidth: 1,
      borderColor: COLORS.danger,
      paddingVertical: SPACING.sm + 2,
      paddingHorizontal: SPACING.md,
      alignItems: 'center',
      backgroundColor: COLORS.bg,
    },
    dangerBtnText: { color: COLORS.danger, fontSize: 13, fontWeight: '600' },
    btnDisabled: { opacity: 0.55 },
    chipRow: { flexDirection: 'row', gap: SPACING.xs, flexWrap: 'wrap' },
    chip: {
      borderWidth: 1,
      borderColor: COLORS.border,
      paddingVertical: 7,
      paddingHorizontal: 12,
      backgroundColor: COLORS.bg,
    },
    chipActive: { borderColor: COLORS.accent, backgroundColor: COLORS.accent },
    chipText: { fontSize: 13, color: COLORS.textSecondary },
    chipTextActive: { color: '#fff', fontWeight: '600' },
    optionGroup: {
      borderWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bg,
    },
    option: {
      flexDirection: 'row',
      alignItems: 'center',
      padding: SPACING.md,
      borderBottomWidth: 1,
      borderBottomColor: COLORS.border,
    },
    optionActive: { backgroundColor: COLORS.infoBg },
    optionLabel: { fontSize: 14, fontWeight: '600', color: COLORS.text },
    optionLabelActive: { color: COLORS.accent },
    optionDesc: { fontSize: 12, color: COLORS.textLight, marginTop: 3 },
    optionMark: { fontSize: 12, color: COLORS.accent, fontWeight: '600' },
    customRow: { flexDirection: 'row', gap: SPACING.xs, marginTop: SPACING.xs },
    input: {
      flex: 1,
      borderWidth: 1,
      borderColor: COLORS.border,
      padding: SPACING.sm,
      fontSize: 13,
      color: COLORS.text,
      backgroundColor: COLORS.bg,
    },
    saveBtn: {
      borderWidth: 1,
      borderColor: COLORS.accent,
      paddingHorizontal: SPACING.md,
      justifyContent: 'center',
      backgroundColor: COLORS.bgSubtle,
    },
    saveBtnText: { fontSize: 13, color: COLORS.accent, fontWeight: '600' },
    memBox: {
      borderWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bg,
      padding: SPACING.md,
    },
  });
