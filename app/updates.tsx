// 更新与镜像页：检查最新 Release、多节点延迟与速度探测、按平台下载 Android APK 或 Windows PC 安装包
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import * as FileSystem from 'expo-file-system';
import * as IntentLauncher from 'expo-intent-launcher';
import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import {
  DOWNLOAD_CHANNELS,
  LATEST_APK_URL,
  LATEST_PC_URL,
  SLYWRITE_SITE_URL,
  apkUrlOf,
  channelUrlFor,
  compareVersions,
  fetchAppRelease,
  fetchSiteRelease,
  formatSpeed,
  orderedChannels,
  pcSetupUrlOf,
  probeDownloadChannels,
  type ChannelProbeResult,
  type DownloadChannel,
  type ReleaseInfo,
} from '../src/lib/releases';
import { SPACING, useTheme, type Palette } from '../src/theme';

const APP_VERSION = Constants.expoConfig?.version ?? '0.0.0';
const ANDROID_PACKAGE = 'io.github.irikana.shepherdlibrary';
const IS_WEB_OR_PC = Platform.OS === 'web';

function formatDate(iso: string): string {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
  } catch {
    return iso;
  }
}

function openExternalUrl(url: string): void {
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    const bridge = (window as unknown as { desktopBridge?: { openExternal?: (u: string) => Promise<void> } })
      .desktopBridge;
    if (bridge?.openExternal) {
      void bridge.openExternal(url);
      return;
    }
    window.open(url, '_blank', 'noopener');
    return;
  }
  Linking.openURL(url).catch(() => Alert.alert('无法打开链接', url));
}

const launchInstaller = async (contentUri: string, fallbackUrl: string): Promise<boolean> => {
  try {
    await IntentLauncher.startActivityAsync('android.intent.action.VIEW', {
      data: contentUri,
      type: 'application/vnd.android.package-archive',
      flags: 1,
    });
    return true;
  } catch {
    Alert.alert('需要安装权限', '系统未允许 SlyWrite 安装应用。请开启「安装未知应用」权限后重试。', [
      { text: '取消', style: 'cancel' },
      {
        text: '去开启',
        onPress: () => {
          IntentLauncher.startActivityAsync('android.settings.MANAGE_UNKNOWN_APP_SOURCES', {
            data: `package:${ANDROID_PACKAGE}`,
          }).catch(() => openExternalUrl(fallbackUrl));
        },
      },
      {
        text: '浏览器下载',
        onPress: () => openExternalUrl(fallbackUrl),
      },
    ]);
    return false;
  }
};

export default function UpdatesScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const s = useMemo(() => createStyles(colors), [colors]);

  const [appChecking, setAppChecking] = useState(true);
  const [appRelease, setAppRelease] = useState<ReleaseInfo | null>(null);
  const [appError, setAppError] = useState<string | null>(null);

  const [siteChecking, setSiteChecking] = useState(true);
  const [siteRelease, setSiteRelease] = useState<ReleaseInfo | null>(null);

  const [selectedChannelId, setSelectedChannelId] = useState<DownloadChannel['id']>('hk');
  const [probing, setProbing] = useState(false);
  const [probeMap, setProbeMap] = useState<Partial<Record<DownloadChannel['id'], ChannelProbeResult>>>({});

  const [downloading, setDownloading] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState(0);
  const [activeChannelLabel, setActiveChannelLabel] = useState('');

  const checkApp = useCallback(async () => {
    setAppChecking(true);
    setAppError(null);
    try {
      const r = await fetchAppRelease();
      setAppRelease(r);
    } catch (err) {
      setAppError((err as Error).message);
    } finally {
      setAppChecking(false);
    }
  }, []);

  const checkSite = useCallback(async () => {
    setSiteChecking(true);
    try {
      const r = await fetchSiteRelease();
      setSiteRelease(r);
    } catch {
      // 网站版本读取失败不阻塞主流程
    } finally {
      setSiteChecking(false);
    }
  }, []);

  useEffect(() => {
    void checkApp();
    void checkSite();
  }, [checkApp, checkSite]);

  const targetOfficialUrl = IS_WEB_OR_PC ? pcSetupUrlOf(appRelease) : apkUrlOf(appRelease);
  const selectedChannel =
    DOWNLOAD_CHANNELS.find((c) => c.id === selectedChannelId) ?? DOWNLOAD_CHANNELS[0];

  const handleProbe = async () => {
    if (probing) return;
    setProbing(true);
    const init: Partial<Record<DownloadChannel['id'], ChannelProbeResult>> = {};
    for (const ch of DOWNLOAD_CHANNELS) {
      init[ch.id] = { id: ch.id, status: 'testing' };
    }
    setProbeMap(init);
    try {
      const results = await probeDownloadChannels(targetOfficialUrl, (res) => {
        setProbeMap((prev) => ({ ...prev, [res.id]: res }));
      });
      // 自动高亮最快线路（不强制覆盖用户手选，但若当前选中线路失败则切到最快线路）
      const okList = results.filter((r) => r.status === 'ok');
      const curRes = results.find((r) => r.id === selectedChannelId);
      if (okList.length > 0 && (!curRes || curRes.status !== 'ok')) {
        const best = okList.reduce((a, b) => {
          const sa = a.speedBytesPerSec ?? Math.max(1, 10000 - (a.latencyMs ?? 9999));
          const sb = b.speedBytesPerSec ?? Math.max(1, 10000 - (b.latencyMs ?? 9999));
          return sb > sa ? b : a;
        });
        setSelectedChannelId(best.id);
      }
    } finally {
      setProbing(false);
    }
  };

  const fastestInfo = useMemo(() => {
    let fastestId: DownloadChannel['id'] | null = null;
    let bestScore = -1;
    let peakSpeed = 0;
    for (const ch of DOWNLOAD_CHANNELS) {
      const st = probeMap[ch.id];
      if (!st || st.status !== 'ok') continue;
      const spd = st.speedBytesPerSec ?? 0;
      if (spd > peakSpeed) peakSpeed = spd;
      const score = spd > 0 ? spd : Math.max(1, 10000 - (st.latencyMs ?? 9999));
      if (score > bestScore) {
        bestScore = score;
        fastestId = ch.id;
      }
    }
    return { fastestId, peakSpeed };
  }, [probeMap]);

  /** PC 端：按当前选中镜像通道在系统浏览器拉起 Windows 安装包下载 */
  const downloadPcSetup = () => {
    const url = channelUrlFor(pcSetupUrlOf(appRelease), selectedChannel);
    openExternalUrl(url);
  };

  /** Android 端：按所选线路优先、其余镜像与官方依次回退下载 APK 并唤起安装 */
  const downloadApk = async () => {
    const officialUrl = apkUrlOf(appRelease);
    const channels = orderedChannels(selectedChannelId);
    const preferredMirrorUrl = channelUrlFor(officialUrl, selectedChannel);

    try {
      setDownloading(true);
      setDownloadProgress(0);
      const targetTag = appRelease?.tagName?.replace(/^v/, '') || 'latest';
      const fileUri = `${FileSystem.cacheDirectory}app-release-${targetTag}.apk`;

      const existing = await FileSystem.getInfoAsync(fileUri);
      if (existing.exists && (existing.size ?? 0) > 1024 * 1024) {
        const contentUri = await FileSystem.getContentUriAsync(fileUri);
        await launchInstaller(contentUri, preferredMirrorUrl);
        return;
      }

      const dirUri = FileSystem.cacheDirectory ?? '';
      try {
        const cached = await FileSystem.readDirectoryAsync(dirUri);
        for (const f of cached) {
          if (f.startsWith('app-release-') && f.endsWith('.apk') && f !== `app-release-${targetTag}.apk`) {
            await FileSystem.deleteAsync(`${dirUri}${f}`, { idempotent: true }).catch(() => {});
          }
        }
      } catch {
        // Ignore
      }

      const downloadFrom = async (u: string) => {
        await FileSystem.deleteAsync(fileUri, { idempotent: true }).catch(() => {});
        const dl = FileSystem.createDownloadResumable(u, fileUri, {}, (progress) => {
          const expected = progress.totalBytesExpectedToWrite;
          const written = progress.totalBytesWritten;
          if (expected > 0) {
            setDownloadProgress(Math.round((written / expected) * 100));
          } else if (written > 0) {
            setDownloadProgress(101);
          }
        });
        const res = await dl.downloadAsync();
        if (!res || (res.status !== 200 && res.status !== 206)) {
          throw new Error(`HTTP ${res?.status ?? 'ERR'}`);
        }
        const info = await FileSystem.getInfoAsync(fileUri);
        if (!info.exists || (info.size ?? 0) < 1024 * 1024) {
          throw new Error('下载文件不完整');
        }
        return res;
      };

      let result = null;
      for (const ch of channels) {
        setActiveChannelLabel(ch.label);
        setDownloadProgress(0);
        try {
          result = await downloadFrom(channelUrlFor(officialUrl, ch));
          if (result?.uri) break;
        } catch {
          result = null;
        }
      }
      if (!result?.uri) throw new Error('全部下载线路均失败');

      const contentUri = await FileSystem.getContentUriAsync(result.uri);
      await launchInstaller(contentUri, preferredMirrorUrl);
    } catch {
      Alert.alert('自动下载失败', '将使用当前所选线路在浏览器中下载安装包。', [
        { text: '取消', style: 'cancel' },
        { text: '浏览器下载', onPress: () => openExternalUrl(preferredMirrorUrl || LATEST_APK_URL) },
      ]);
    } finally {
      setDownloading(false);
      setDownloadProgress(0);
      setActiveChannelLabel('');
    }
  };

  const handlePrimaryDownload = () => {
    if (downloading) return;
    if (IS_WEB_OR_PC) {
      downloadPcSetup();
    } else {
      void downloadApk();
    }
  };

  const hasNewer = appRelease ? compareVersions(appRelease.tagName, APP_VERSION) > 0 : false;
  const siteVersionStr = siteRelease ? siteRelease.tagName : siteChecking ? '…' : '—';

  return (
    <ScrollView style={s.container} contentContainerStyle={s.content}>
      {/* 当前版本 */}
      <Text style={s.sectionTitle}>当前版本</Text>
      <View style={s.box}>
        <View style={s.row}>
          <Text style={s.rowLabel}>SlyWrite（{IS_WEB_OR_PC ? 'Windows / Web' : 'Android'}）</Text>
          <Text style={s.rowValue}>v{APP_VERSION}</Text>
        </View>
      </View>

      {/* 最新版本与下载 */}
      <Text style={s.sectionTitle}>最新版本</Text>
      {appChecking ? (
        <View style={[s.box, s.centerBox]}>
          <ActivityIndicator color={colors.accent} />
          <Text style={s.hint}>正在检查更新…</Text>
        </View>
      ) : appError ? (
        <View style={[s.box, s.centerBox]}>
          <Text style={s.errorText}>{appError}</Text>
          <Pressable style={[s.refreshBtn, s.retryBtn]} onPress={() => void checkApp()} disabled={appChecking}>
            <Text style={s.refreshText}>重试</Text>
          </Pressable>
        </View>
      ) : appRelease ? (
        <View style={s.box}>
          <View style={s.row}>
            <Text style={s.rowLabel}>最新版本</Text>
            <Text style={[s.rowValue, hasNewer ? s.newerText : s.latestText]}>
              {appRelease.tagName}
              {hasNewer ? '（有新版本）' : '（已是最新）'}
            </Text>
          </View>
          {!!appRelease.publishedAt && (
            <>
              <Text style={s.rowLabelSmall}>发布时间</Text>
              <Text style={s.rowText}>{formatDate(appRelease.publishedAt)}</Text>
            </>
          )}
          {!!appRelease.body && (
            <>
              <Text style={s.rowLabelSmall}>更新内容</Text>
              <Text style={s.rowText}>{appRelease.body.slice(0, 500)}</Text>
            </>
          )}

          <Pressable
            style={[s.downloadBtn, downloading && s.btnDisabled]}
            onPress={handlePrimaryDownload}
            disabled={downloading}
          >
            <Text style={s.downloadBtnText}>
              {downloading
                ? downloadProgress === 101
                  ? `下载中（${activeChannelLabel}）…`
                  : `下载中 ${downloadProgress}%（${activeChannelLabel}）`
                : IS_WEB_OR_PC
                  ? `下载 Windows 安装包（${appRelease.tagName} · ${selectedChannel.label}）`
                  : `下载并安装 APK（${appRelease.tagName} · ${selectedChannel.label}）`}
            </Text>
          </Pressable>

          {downloading && (
            <View style={s.progressWrap}>
              <View style={s.progressBar}>
                <View
                  style={[
                    s.progressFill,
                    downloadProgress === 101
                      ? s.progressIndeterminate
                      : { width: `${Math.min(100, Math.max(0, downloadProgress))}%` },
                  ]}
                />
              </View>
              <Text style={s.progressText}>{downloadProgress === 101 ? '…' : `${downloadProgress}%`}</Text>
            </View>
          )}

          <View style={s.altRow}>
            <Pressable
              style={s.altBtn}
              onPress={() => openExternalUrl(channelUrlFor(apkUrlOf(appRelease), selectedChannel))}
            >
              <Text style={s.altBtnText}>浏览器下载 APK</Text>
            </Pressable>
            <Pressable
              style={s.altBtn}
              onPress={() => openExternalUrl(channelUrlFor(pcSetupUrlOf(appRelease) || LATEST_PC_URL, selectedChannel))}
            >
              <Text style={s.altBtnText}>下载 PC 安装包</Text>
            </Pressable>
          </View>
        </View>
      ) : (
        <View style={[s.box, s.centerBox]}>
          <Text style={s.hint}>暂无发布版本。构建完成后可在此检查更新。</Text>
        </View>
      )}

      {/* 下载线路测速与切换 */}
      <Text style={s.sectionTitle}>下载镜像与延迟检测</Text>
      <View style={s.box}>
        <View style={s.probeHead}>
          <Text style={s.probeHeadTitle}>点击任意线路设为首选（失败自动回退）</Text>
          <Pressable
            style={[s.probeBtn, probing && s.btnDisabled]}
            disabled={probing}
            onPress={() => void handleProbe()}
          >
            <Text style={s.probeBtnText}>{probing ? '检测中…' : '检测延迟与速度'}</Text>
          </Pressable>
        </View>

        <View style={s.channelList}>
          {DOWNLOAD_CHANNELS.map((ch) => {
            const r = probeMap[ch.id];
            const active = selectedChannelId === ch.id;
            const isFast = fastestInfo.fastestId === ch.id && r?.status === 'ok';
            let statText = '待测速';
            let statColor = colors.textLight;
            let barPct = 0;

            if (r) {
              if (r.status === 'testing') {
                statText = '正在检测…';
              } else if (r.status === 'ok') {
                statColor = colors.success;
                const latPart = r.latencyMs ? `延迟 ${r.latencyMs} ms` : '';
                const spdPart = r.speedBytesPerSec
                  ? ` · 速度 ${formatSpeed(r.speedBytesPerSec)}`
                  : r.note
                    ? ` · ${r.note}`
                    : '';
                statText = `${latPart}${spdPart}`;
                barPct =
                  r.speedBytesPerSec && fastestInfo.peakSpeed > 0
                    ? Math.max(10, Math.round((r.speedBytesPerSec / fastestInfo.peakSpeed) * 100))
                    : 28;
              } else {
                statColor = colors.danger;
                statText = r.note || '超时或无法连接';
              }
            }

            return (
              <Pressable
                key={ch.id}
                style={[s.chRow, active && s.chRowActive]}
                onPress={() => setSelectedChannelId(ch.id)}
              >
                <View style={s.chTop}>
                  <View style={s.chNameWrap}>
                    <Text style={[s.chName, active && s.chNameActive]}>{ch.label}</Text>
                    {isFast && <Text style={s.fastTag}>最快</Text>}
                  </View>
                  <Text style={[s.chPick, active && s.chPickActive]}>{active ? '当前' : '选用'}</Text>
                </View>
                <Text style={[s.chStat, { color: statColor }]}>{statText}</Text>
                <View style={s.speedTrack}>
                  <View
                    style={[
                      s.speedFill,
                      isFast && s.speedFillFast,
                      { width: `${barPct}%` },
                    ]}
                  />
                </View>
              </Pressable>
            );
          })}
        </View>
        <Text style={s.hint}>
          测速仅拉取约 128 KB 分段数据；桌面/网页端若受浏览器跨域策略限制，会自动退回仅测响应延迟。
        </Text>
      </View>

      {/* 重新检查 + 更新日志 */}
      <View style={s.actionPair}>
        <Pressable style={[s.refreshBtn, { flex: 1, marginBottom: 0 }]} onPress={() => void checkApp()} disabled={appChecking}>
          <Text style={s.refreshText}>{appChecking ? '检查中…' : '重新检查更新'}</Text>
        </Pressable>
        <Pressable style={[s.refreshBtn, { flex: 1, marginBottom: 0 }]} onPress={() => router.push('/changelog')}>
          <Text style={s.refreshText}>查看更新日志</Text>
        </Pressable>
      </View>

      {/* 网站与官网 */}
      <Text style={[s.sectionTitle, { marginTop: SPACING.lg }]}>牧羊人图书馆与 SlyWrite 官网</Text>
      <View style={s.box}>
        <View style={s.row}>
          <Text style={s.rowLabel}>图书馆网站版本</Text>
          <Text style={s.rowValue}>{siteVersionStr}</Text>
        </View>
        <Pressable style={s.siteBtn} onPress={() => openExternalUrl(SLYWRITE_SITE_URL)}>
          <Text style={s.siteBtnText}>访问 SlyWrite 下载官网（GitHub Pages）</Text>
        </Pressable>
      </View>

      <Pressable style={s.backBtn} onPress={() => router.back()}>
        <Text style={s.backText}>返回</Text>
      </Pressable>
    </ScrollView>
  );
}

const createStyles = (COLORS: Palette) =>
  StyleSheet.create({
    container: { flex: 1, backgroundColor: COLORS.bgSubtle },
    content: { padding: SPACING.md, paddingBottom: SPACING.xl, maxWidth: 860, width: '100%', alignSelf: 'center' },
    sectionTitle: {
      fontSize: 14,
      fontWeight: '600',
      color: COLORS.textSecondary,
      marginBottom: SPACING.sm,
      marginTop: SPACING.sm,
    },
    box: {
      backgroundColor: COLORS.bg,
      borderWidth: 1,
      borderColor: COLORS.border,
      padding: SPACING.md,
      marginBottom: SPACING.md,
    },
    centerBox: { alignItems: 'center', paddingVertical: SPACING.lg },
    row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: SPACING.xs },
    rowLabel: { fontSize: 13, color: COLORS.textSecondary, fontWeight: '600' },
    rowValue: { fontSize: 15, color: COLORS.text, fontWeight: '700' },
    rowLabelSmall: { fontSize: 12, color: COLORS.textLight, marginTop: SPACING.sm },
    rowText: { fontSize: 13, color: COLORS.textSecondary, lineHeight: 19, marginTop: 2 },
    newerText: { color: COLORS.accent },
    latestText: { color: COLORS.success },
    hint: { fontSize: 12, color: COLORS.textLight, marginTop: SPACING.sm, lineHeight: 17 },
    errorText: { fontSize: 13, color: COLORS.danger, lineHeight: 19 },
    downloadBtn: {
      backgroundColor: COLORS.accent,
      padding: SPACING.sm + 3,
      alignItems: 'center',
      marginTop: SPACING.md,
    },
    downloadBtnText: { color: '#fff', fontSize: 14, fontWeight: '600', textAlign: 'center' },
    btnDisabled: { opacity: 0.5 },
    altRow: { flexDirection: 'row', gap: SPACING.xs, marginTop: SPACING.sm },
    altBtn: {
      flex: 1,
      borderWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bgSubtle,
      paddingVertical: 7,
      alignItems: 'center',
    },
    altBtnText: { fontSize: 12, color: COLORS.textSecondary, fontWeight: '600' },
    probeHead: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: SPACING.sm,
      marginBottom: SPACING.sm,
    },
    probeHeadTitle: { flex: 1, fontSize: 12.5, color: COLORS.textSecondary, fontWeight: '600' },
    probeBtn: {
      borderWidth: 1,
      borderColor: COLORS.accent,
      backgroundColor: COLORS.infoBg,
      paddingHorizontal: 10,
      paddingVertical: 5,
    },
    probeBtnText: { fontSize: 12, color: COLORS.accent, fontWeight: '700' },
    channelList: { gap: SPACING.xs },
    chRow: {
      borderWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bgSubtle,
      padding: SPACING.sm,
    },
    chRowActive: { borderColor: COLORS.accent, backgroundColor: COLORS.infoBg },
    chTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    chNameWrap: { flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1 },
    chName: { fontSize: 13, fontWeight: '600', color: COLORS.text },
    chNameActive: { color: COLORS.accent },
    fastTag: {
      fontSize: 10,
      fontWeight: '700',
      color: '#fff',
      backgroundColor: COLORS.success,
      paddingHorizontal: 5,
      paddingVertical: 1,
    },
    chPick: { fontSize: 11.5, color: COLORS.textLight, fontWeight: '600' },
    chPickActive: { color: COLORS.accent },
    chStat: { fontSize: 11.5, marginTop: 4 },
    speedTrack: {
      height: 4,
      backgroundColor: COLORS.border,
      marginTop: 6,
      overflow: 'hidden',
    },
    speedFill: { height: '100%', backgroundColor: COLORS.accent },
    speedFillFast: { backgroundColor: COLORS.success },
    actionPair: { flexDirection: 'row', gap: SPACING.sm, marginBottom: SPACING.sm },
    refreshBtn: {
      borderWidth: 1,
      borderColor: COLORS.accent,
      padding: SPACING.sm + 2,
      alignItems: 'center',
      marginBottom: SPACING.lg,
      backgroundColor: COLORS.bg,
    },
    retryBtn: { marginTop: SPACING.md, alignSelf: 'center', paddingHorizontal: SPACING.lg, marginBottom: 0 },
    refreshText: { color: COLORS.accent, fontWeight: '600', fontSize: 13.5 },
    siteBtn: {
      borderWidth: 1,
      borderColor: COLORS.accent,
      padding: SPACING.sm + 2,
      alignItems: 'center',
      marginTop: SPACING.sm,
      backgroundColor: COLORS.bgSubtle,
    },
    siteBtnText: { color: COLORS.accent, fontWeight: '600', fontSize: 13.5 },
    backBtn: {
      borderWidth: 1,
      borderColor: COLORS.border,
      padding: SPACING.sm + 2,
      alignItems: 'center',
      backgroundColor: COLORS.bg,
    },
    backText: { color: COLORS.textSecondary, fontSize: 14, fontWeight: '500' },
    progressWrap: {
      flexDirection: 'row',
      alignItems: 'center',
      marginTop: SPACING.sm,
      gap: SPACING.sm,
    },
    progressBar: {
      flex: 1,
      height: 6,
      backgroundColor: COLORS.border,
      overflow: 'hidden',
    },
    progressFill: {
      height: '100%',
      backgroundColor: COLORS.accent,
    },
    progressIndeterminate: {
      width: '40%',
      opacity: 0.6,
    },
    progressText: { fontSize: 12, color: COLORS.textSecondary, minWidth: 36, textAlign: 'right' },
  });
