// 离线语音输入面板：实时口述（边说边转） + 长录音/导入音频转写，支持双引擎切换与按段插入块编辑器
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import * as FileSystem from 'expo-file-system';
import {
  ASR_ENGINES,
  formatBytes,
  formatDurationClock,
  getEngineNativePaths,
  getEngineSpec,
  getTempRecordingPath,
  type AsrEngineId,
} from '../lib/asr-models';
import { asrNative, type AsrNativeEvent, type PickedAudioFile } from '../lib/asr-native';
import { useAsrStore } from '../store/asr-store';
import { SPACING, useTheme, type Palette } from '../theme';

type VoiceTab = 'dictation' | 'file';

export interface VoiceInputModalProps {
  visible: boolean;
  onClose: () => void;
  /** 插入识别结果：splitParagraphs=true 时按空行拆成多个正文块；recordingDuration 为可选的 MM:SS 时长 */
  onInsertResult: (text: string, splitParagraphs: boolean, recordingDuration?: string) => void;
  /** 是否允许同步填入文章的「录音时长」字段（文章支持，知识词条无此字段） */
  canFillRecordingDuration?: boolean;
  /** 跳转到离线语音模型管理页 */
  onOpenModelManager: () => void;
}

export function VoiceInputModal({
  visible,
  onClose,
  onInsertResult,
  canFillRecordingDuration = false,
  onOpenModelManager,
}: VoiceInputModalProps) {
  const { colors } = useTheme();
  const s = useMemo(() => createStyles(colors), [colors]);

  const installed = useAsrStore((st) => st.installed);
  const defaultEngine = useAsrStore((st) => st.defaultEngine);
  const tinyAsrScript = useAsrStore((st) => st.tinyAsrScript);
  const nativeStatus = useAsrStore((st) => st.nativeStatus);
  const refreshInstalled = useAsrStore((st) => st.refreshInstalled);

  const installedEngines = useMemo(
    () => ASR_ENGINES.filter((e) => installed[e.id]?.installed),
    [installed],
  );

  const [tab, setTab] = useState<VoiceTab>('dictation');
  const [selectedEngine, setSelectedEngine] = useState<AsrEngineId>(defaultEngine);

  // 实时口述状态
  const [livePhase, setLivePhase] = useState<'idle' | 'loading' | 'recording' | 'paused' | 'finalizing'>('idle');
  const [liveMessage, setLiveMessage] = useState('');
  const [liveDurationSec, setLiveDurationSec] = useState(0);
  const [liveLevel, setLiveLevel] = useState(0);
  const [liveText, setLiveText] = useState('');
  const [livePartial, setLivePartial] = useState('');

  // 长录音 / 导入音频状态
  const [longRecPhase, setLongRecPhase] = useState<'idle' | 'recording' | 'paused'>('idle');
  const [longRecDurationSec, setLongRecDurationSec] = useState(0);
  const [longRecLevel, setLongRecLevel] = useState(0);
  const [pickedFile, setPickedFile] = useState<PickedAudioFile | null>(null);
  const [transcribing, setTranscribing] = useState(false);
  const [fileProgress, setFileProgress] = useState(0);
  const [fileStage, setFileStage] = useState('');
  const [fileText, setFileText] = useState('');
  const [fileDurationSec, setFileDurationSec] = useState(0);
  const [syncDuration, setSyncDuration] = useState(true);

  const activeModeRef = useRef<'none' | 'dictation' | 'long_record' | 'transcribe'>('none');
  const tempWavPathRef = useRef<string | null>(null);

  // 打开面板时刷新磁盘模型状态，并选中已安装的默认引擎
  useEffect(() => {
    if (!visible) return;
    void refreshInstalled();
  }, [visible, refreshInstalled]);

  useEffect(() => {
    if (installed[defaultEngine]?.installed) {
      setSelectedEngine(defaultEngine);
    } else if (installedEngines.length > 0 && !installed[selectedEngine]?.installed) {
      setSelectedEngine(installedEngines[0].id);
    }
  }, [defaultEngine, installed, installedEngines, selectedEngine]);

  // 订阅原生 ASR 事件
  useEffect(() => {
    if (!visible) return;
    const unsub = asrNative.subscribe((ev: AsrNativeEvent) => {
      if (ev.type === 'live_status') {
        if (activeModeRef.current === 'dictation') {
          setLivePhase(ev.status);
          if (ev.message) setLiveMessage(ev.message);
        } else if (activeModeRef.current === 'long_record') {
          if (ev.status === 'recording' || ev.status === 'paused' || ev.status === 'idle') {
            setLongRecPhase(ev.status);
          }
        }
        return;
      }
      if (ev.type === 'live_level') {
        if (activeModeRef.current === 'dictation') {
          setLiveLevel(ev.level);
          setLiveDurationSec(ev.durationSec);
        } else if (activeModeRef.current === 'long_record') {
          setLongRecLevel(ev.level);
          setLongRecDurationSec(ev.durationSec);
        }
        return;
      }
      if (ev.type === 'live_update') {
        if (activeModeRef.current === 'dictation') {
          setLiveText(ev.committed);
          setLivePartial(ev.partial);
          setLiveDurationSec(ev.durationSec);
        }
        return;
      }
      if (ev.type === 'file_progress') {
        if (activeModeRef.current === 'transcribe') {
          setFileProgress(ev.progress);
          const stageMap: Record<string, string> = {
            loading: '正在加载语音模型…',
            decoding: '正在解码音频…',
            transcribing: '正在离线转写…',
            done: '转写完成',
          };
          setFileStage(stageMap[ev.stage] ?? '处理中…');
          if (ev.partialText !== undefined) {
            setFileText(ev.partialText);
          }
          if (ev.durationSec !== undefined && ev.durationSec > 0) {
            setFileDurationSec(ev.durationSec);
          }
        }
        return;
      }
      if (ev.type === 'error') {
        Alert.alert('语音识别异常', ev.message);
      }
    });
    return unsub;
  }, [visible]);

  const busy = livePhase !== 'idle' || longRecPhase !== 'idle' || transcribing;

  const ensureMicPermission = async (): Promise<boolean> => {
    try {
      const ok = await asrNative.requestRecordPermission();
      if (!ok) {
        Alert.alert('需要麦克风权限', '请在系统权限提示中允许 SlyWrite 使用麦克风，以便进行语音识别。');
      }
      return ok;
    } catch (err) {
      Alert.alert('权限申请失败', (err as Error).message);
      return false;
    }
  };

  // --- 实时口述 ---
  const handleStartDictation = async () => {
    if (!(await ensureMicPermission())) return;
    try {
      activeModeRef.current = 'dictation';
      setLivePhase('loading');
      setLiveMessage('正在加载语音模型…');
      setLiveLevel(0);
      setLivePartial('');
      setLiveDurationSec(0);
      const paths = getEngineNativePaths(selectedEngine);
      await asrNative.startLive(selectedEngine, paths, {
        mode: 'dictation',
        lang: tinyAsrScript,
      });
    } catch (err) {
      activeModeRef.current = 'none';
      setLivePhase('idle');
      Alert.alert('启动口述失败', (err as Error).message);
    }
  };

  const handleTogglePauseDictation = async () => {
    try {
      if (livePhase === 'paused') {
        await asrNative.resumeLive();
        setLivePhase('recording');
      } else if (livePhase === 'recording') {
        await asrNative.pauseLive();
        setLivePhase('paused');
        setLiveLevel(0);
      }
    } catch (err) {
      Alert.alert('操作失败', (err as Error).message);
    }
  };

  const handleStopDictation = async () => {
    try {
      setLivePhase('finalizing');
      setLiveMessage('正在精修标点与分段…');
      const res = await asrNative.stopLive();
      activeModeRef.current = 'none';
      setLivePhase('idle');
      setLiveMessage('');
      setLiveLevel(0);
      setLivePartial('');
      if (res.durationSec > 0) setLiveDurationSec(res.durationSec);
      if (res.text) {
        setLiveText((prev) => {
          const old = prev.trim();
          const cur = res.text.trim();
          // 若用户在本次之前已保留文本且本次为全新口述，则直接展示本次精修结果
          return cur || old;
        });
      }
    } catch (err) {
      activeModeRef.current = 'none';
      setLivePhase('idle');
      setLiveMessage('');
      Alert.alert('停止口述失败', (err as Error).message);
    }
  };

  const handleCancelDictation = async () => {
    try {
      await asrNative.cancelLive();
    } catch {
      // Ignore
    } finally {
      activeModeRef.current = 'none';
      setLivePhase('idle');
      setLiveMessage('');
      setLiveLevel(0);
      setLivePartial('');
    }
  };

  // --- 长录音 ---
  const handleStartLongRecord = async () => {
    if (!(await ensureMicPermission())) return;
    try {
      const wavPath = getTempRecordingPath();
      tempWavPathRef.current = wavPath;
      activeModeRef.current = 'long_record';
      setLongRecPhase('recording');
      setLongRecDurationSec(0);
      setLongRecLevel(0);
      setPickedFile(null);
      const paths = getEngineNativePaths(selectedEngine);
      await asrNative.startLive(selectedEngine, paths, {
        mode: 'long_record',
        saveWavPath: wavPath,
      });
    } catch (err) {
      activeModeRef.current = 'none';
      setLongRecPhase('idle');
      Alert.alert('启动长录音失败', (err as Error).message);
    }
  };

  const handleTogglePauseLongRec = async () => {
    try {
      if (longRecPhase === 'paused') {
        await asrNative.resumeLive();
        setLongRecPhase('recording');
      } else if (longRecPhase === 'recording') {
        await asrNative.pauseLive();
        setLongRecPhase('paused');
        setLongRecLevel(0);
      }
    } catch (err) {
      Alert.alert('操作失败', (err as Error).message);
    }
  };

  const handleStopAndTranscribeLongRec = async () => {
    try {
      const recRes = await asrNative.stopLive();
      activeModeRef.current = 'none';
      setLongRecPhase('idle');
      setLongRecLevel(0);
      const wav = recRes.wavPath || tempWavPathRef.current;
      if (!wav || recRes.durationSec < 0.3) {
        Alert.alert('录音过短', '未录到有效语音，请重试。');
        return;
      }
      setFileDurationSec(recRes.durationSec);
      await runFileTranscription(wav, true);
    } catch (err) {
      activeModeRef.current = 'none';
      setLongRecPhase('idle');
      Alert.alert('停止录音失败', (err as Error).message);
    }
  };

  const handleCancelLongRec = async () => {
    try {
      await asrNative.cancelLive();
    } catch {
      // Ignore
    } finally {
      activeModeRef.current = 'none';
      setLongRecPhase('idle');
      setLongRecLevel(0);
      if (tempWavPathRef.current) {
        void FileSystem.deleteAsync(tempWavPathRef.current, { idempotent: true }).catch(() => {});
        tempWavPathRef.current = null;
      }
    }
  };

  // --- 导入音频文件 ---
  const handlePickAudio = async () => {
    try {
      const picked = await asrNative.pickAudioFile();
      if (!picked) return;
      setPickedFile(picked);
      if (picked.durationSec > 0) setFileDurationSec(picked.durationSec);
    } catch (err) {
      Alert.alert('选择音频失败', (err as Error).message);
    }
  };

  const runFileTranscription = async (uriOrPath: string, cleanupAfter: boolean) => {
    activeModeRef.current = 'transcribe';
    setTranscribing(true);
    setFileProgress(0.02);
    setFileStage('正在准备模型…');
    setFileText('');

    try {
      const paths = getEngineNativePaths(selectedEngine);
      const res = await asrNative.transcribeFile(selectedEngine, paths, uriOrPath, {
        lang: tinyAsrScript,
      });
      setFileText(res.text);
      if (res.durationSec > 0) setFileDurationSec(res.durationSec);
      setFileProgress(1);
      setFileStage('转写完成');
    } catch (err) {
      const msg = (err as Error).message || '转写失败';
      if (!msg.includes('取消')) {
        Alert.alert('转写失败', msg);
      }
    } finally {
      activeModeRef.current = 'none';
      setTranscribing(false);
      if (cleanupAfter) {
        const cleanUri = uriOrPath.startsWith('file://') ? uriOrPath : `file://${uriOrPath}`;
        void FileSystem.deleteAsync(cleanUri, { idempotent: true }).catch(() => {});
        tempWavPathRef.current = null;
      }
    }
  };

  const handleCancelTranscribe = async () => {
    try {
      await asrNative.cancelTranscribe();
    } catch {
      // Ignore
    }
  };

  // --- 插入正文 ---
  const handleInsert = (text: string, durationSec: number, splitParagraphs: boolean, wantDuration: boolean) => {
    const clean = text.trim();
    if (!clean) {
      Alert.alert('暂无可插入内容', '请先录音或转写音频，确认下方文字后再插入。');
      return;
    }
    const durStr =
      canFillRecordingDuration && wantDuration && durationSec >= 1
        ? formatDurationClock(durationSec)
        : undefined;
    onInsertResult(clean, splitParagraphs, durStr);
    onClose();
  };

  const handleRequestClose = () => {
    if (busy) {
      Alert.alert('正在进行语音任务', '关闭将取消当前录音或转写，确定关闭吗？', [
        { text: '继续等待', style: 'cancel' },
        {
          text: '取消并关闭',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              if (livePhase !== 'idle' || longRecPhase !== 'idle') {
                await asrNative.cancelLive().catch(() => {});
              }
              if (transcribing) {
                await asrNative.cancelTranscribe().catch(() => {});
              }
              activeModeRef.current = 'none';
              setLivePhase('idle');
              setLongRecPhase('idle');
              setTranscribing(false);
              onClose();
            })();
          },
        },
      ]);
      return;
    }
    onClose();
  };

  const activeEngineSpec = getEngineSpec(selectedEngine);
  const liveDisplayText =
    livePhase === 'idle'
      ? liveText
      : liveText && livePartial
        ? `${liveText}${livePartial}`
        : liveText || livePartial;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={handleRequestClose}>
      <View style={s.overlay}>
        <View style={s.panel}>
          {/* 顶栏 */}
          <View style={s.header}>
            <Text style={s.title}>离线语音转文字</Text>
            <View style={s.headerRight}>
              <Pressable
                style={s.manageLink}
                disabled={busy}
                onPress={() => {
                  onClose();
                  onOpenModelManager();
                }}
              >
                <Text style={[s.manageLinkText, busy && s.disabledText]}>模型管理</Text>
              </Pressable>
              <Pressable style={s.closeIconBtn} onPress={handleRequestClose}>
                <Text style={s.closeIconText}>关闭</Text>
              </Pressable>
            </View>
          </View>

          {installedEngines.length === 0 ? (
            <View style={s.emptyBox}>
              <Text style={s.emptyTitle}>尚未下载离线语音模型</Text>
              <Text style={s.emptyDesc}>
                {nativeStatus?.available
                  ? 'SlyWrite 内置 TinyASR（约 39 MB，极速省内存）与 SenseVoice（约 230 MB，高精度中英混读）双引擎。请先按需下载任一模型，全程本机离线运行，无需联网或 API Key。'
                  : '当前运行环境不含离线语音原生模块（请安装最新 Android arm64-v8a 正式版 APK）。'}
              </Text>
              <Pressable
                style={s.primaryBtn}
                onPress={() => {
                  onClose();
                  onOpenModelManager();
                }}
              >
                <Text style={s.primaryBtnText}>前往下载语音模型</Text>
              </Pressable>
            </View>
          ) : (
            <ScrollView style={s.body} contentContainerStyle={s.bodyContent} keyboardShouldPersistTaps="handled">
              {/* 引擎快切条 */}
              <View style={s.engineBar}>
                <Text style={s.engineBarLabel}>引擎：</Text>
                <View style={s.engineChips}>
                  {installedEngines.map((eng) => {
                    const active = selectedEngine === eng.id;
                    return (
                      <Pressable
                        key={eng.id}
                        style={[s.engineChip, active && s.engineChipActive, busy && s.btnDisabled]}
                        disabled={busy}
                        onPress={() => setSelectedEngine(eng.id)}
                      >
                        <Text style={[s.engineChipText, active && s.engineChipTextActive]}>
                          {eng.shortName}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              {/* 双场景页签 */}
              <View style={s.tabRow}>
                <Pressable
                  style={[s.tabBtn, tab === 'dictation' && s.tabBtnActive]}
                  disabled={busy}
                  onPress={() => setTab('dictation')}
                >
                  <Text style={[s.tabText, tab === 'dictation' && s.tabTextActive]}>
                    实时口述
                  </Text>
                </Pressable>
                <Pressable
                  style={[s.tabBtn, tab === 'file' && s.tabBtnActive]}
                  disabled={busy}
                  onPress={() => setTab('file')}
                >
                  <Text style={[s.tabText, tab === 'file' && s.tabTextActive]}>
                    长录音 / 导入音频
                  </Text>
                </Pressable>
              </View>

              {tab === 'dictation' ? (
                <View style={s.tabBody}>
                  <View style={s.meterBox}>
                    <View style={s.meterRow}>
                      <Text style={s.statusLabel}>
                        {livePhase === 'idle'
                          ? `就绪 · ${activeEngineSpec.shortName}`
                          : livePhase === 'paused'
                            ? '已暂停口述'
                            : liveMessage || '正在识别…'}
                      </Text>
                      <Text style={s.clockText}>{formatDurationClock(liveDurationSec)}</Text>
                    </View>
                    <View style={s.levelTrack}>
                      <View
                        style={[
                          s.levelFill,
                          { width: `${Math.round(Math.min(1, liveLevel) * 100)}%` },
                        ]}
                      />
                    </View>
                    <Text style={s.miniHint}>
                      {selectedEngine === 'tinyasr-zh'
                        ? 'TinyASR 边说边出字，点击「停止并精修」后自动做二遍标点与分段。'
                        : 'SenseVoice 在你短暂停顿约 0.5 秒后逐段输出高精度文字。'}
                    </Text>
                  </View>

                  <View style={s.actionRow}>
                    {livePhase === 'idle' ? (
                      <Pressable style={s.primaryBtn} onPress={() => void handleStartDictation()}>
                        <Text style={s.primaryBtnText}>
                          {liveText ? '重新口述' : '开始口述'}
                        </Text>
                      </Pressable>
                    ) : (
                      <>
                        <Pressable
                          style={[s.secondaryBtn, livePhase === 'loading' || livePhase === 'finalizing' ? s.btnDisabled : null]}
                          disabled={livePhase === 'loading' || livePhase === 'finalizing'}
                          onPress={() => void handleTogglePauseDictation()}
                        >
                          <Text style={s.secondaryBtnText}>
                            {livePhase === 'paused' ? '继续' : '暂停'}
                          </Text>
                        </Pressable>
                        <Pressable
                          style={[s.primaryBtn, livePhase === 'finalizing' && s.btnDisabled]}
                          disabled={livePhase === 'finalizing'}
                          onPress={() => void handleStopDictation()}
                        >
                          <Text style={s.primaryBtnText}>
                            {livePhase === 'finalizing' ? '精修中…' : '停止并精修'}
                          </Text>
                        </Pressable>
                        <Pressable
                          style={s.dangerBtnSmall}
                          disabled={livePhase === 'finalizing'}
                          onPress={() => void handleCancelDictation()}
                        >
                          <Text style={s.dangerBtnText}>取消</Text>
                        </Pressable>
                      </>
                    )}
                  </View>

                  <Text style={s.fieldLabel}>识别文本（停止后可直接微调）</Text>
                  <TextInput
                    style={s.resultInput}
                    value={liveDisplayText}
                    onChangeText={(t) => {
                      if (livePhase === 'idle') setLiveText(t);
                    }}
                    editable={livePhase === 'idle'}
                    multiline
                    textAlignVertical="top"
                    placeholder="点击「开始口述」后，识别到的文字会实时显示在这里…"
                    placeholderTextColor={colors.textLight}
                  />

                  {livePhase === 'idle' && liveText.trim().length > 0 && (
                    <>
                      {canFillRecordingDuration && liveDurationSec >= 3 && (
                        <View style={s.switchRow}>
                          <Text style={s.switchLabel}>
                            同步填入录音时长（{formatDurationClock(liveDurationSec)}）
                          </Text>
                          <Switch
                            value={syncDuration}
                            onValueChange={setSyncDuration}
                            trackColor={{ false: colors.border, true: colors.accent }}
                          />
                        </View>
                      )}
                      <View style={s.insertRow}>
                        <Pressable
                          style={s.secondaryBtn}
                          onPress={() => handleInsert(liveText, liveDurationSec, false, syncDuration)}
                        >
                          <Text style={s.secondaryBtnText}>插入当前块</Text>
                        </Pressable>
                        <Pressable
                          style={s.primaryBtn}
                          onPress={() => handleInsert(liveText, liveDurationSec, true, syncDuration)}
                        >
                          <Text style={s.primaryBtnText}>按段拆成新块</Text>
                        </Pressable>
                      </View>
                    </>
                  )}
                </View>
              ) : (
                <View style={s.tabBody}>
                  {/* 长录音区块 */}
                  <View style={s.subCard}>
                    <View style={s.meterRow}>
                      <Text style={s.subCardTitle}>方式一：录制长音频后整篇转写</Text>
                      <Text style={s.clockText}>{formatDurationClock(longRecDurationSec)}</Text>
                    </View>
                    <Text style={s.miniHint}>
                      录完后再走离线整篇高精度解码与分段，录制过程几乎不占 CPU 和电量。
                    </Text>
                    {longRecPhase !== 'idle' && (
                      <View style={[s.levelTrack, { marginTop: SPACING.xs }]}>
                        <View
                          style={[
                            s.levelFill,
                            { width: `${Math.round(Math.min(1, longRecLevel) * 100)}%` },
                          ]}
                        />
                      </View>
                    )}
                    <View style={[s.actionRow, { marginTop: SPACING.sm }]}>
                      {longRecPhase === 'idle' ? (
                        <Pressable
                          style={[s.secondaryBtn, transcribing && s.btnDisabled]}
                          disabled={transcribing}
                          onPress={() => void handleStartLongRecord()}
                        >
                          <Text style={s.secondaryBtnText}>开始长录音</Text>
                        </Pressable>
                      ) : (
                        <>
                          <Pressable
                            style={s.secondaryBtn}
                            onPress={() => void handleTogglePauseLongRec()}
                          >
                            <Text style={s.secondaryBtnText}>
                              {longRecPhase === 'paused' ? '继续' : '暂停'}
                            </Text>
                          </Pressable>
                          <Pressable
                            style={s.primaryBtn}
                            onPress={() => void handleStopAndTranscribeLongRec()}
                          >
                            <Text style={s.primaryBtnText}>停止并转写</Text>
                          </Pressable>
                          <Pressable
                            style={s.dangerBtnSmall}
                            onPress={() => void handleCancelLongRec()}
                          >
                            <Text style={s.dangerBtnText}>丢弃</Text>
                          </Pressable>
                        </>
                      )}
                    </View>
                  </View>

                  {/* 导入手机音频文件区块 */}
                  <View style={s.subCard}>
                    <Text style={s.subCardTitle}>方式二：导入手机里的音频文件</Text>
                    <Text style={s.miniHint}>
                      支持常见格式（.m4a / .mp3 / .wav / .aac / .ogg / .flac），原生解码无需额外插件。
                    </Text>
                    {pickedFile && (
                      <View style={s.fileInfoBox}>
                        <Text style={s.fileInfoName} numberOfLines={1}>
                          {pickedFile.name}
                        </Text>
                        <Text style={s.fileInfoMeta}>
                          {pickedFile.sizeBytes > 0 ? formatBytes(pickedFile.sizeBytes) : ''}
                          {pickedFile.durationSec > 0
                            ? ` · 时长 ${formatDurationClock(pickedFile.durationSec)}`
                            : ''}
                        </Text>
                      </View>
                    )}
                    <View style={[s.actionRow, { marginTop: SPACING.sm }]}>
                      <Pressable
                        style={[s.secondaryBtn, (transcribing || longRecPhase !== 'idle') && s.btnDisabled]}
                        disabled={transcribing || longRecPhase !== 'idle'}
                        onPress={() => void handlePickAudio()}
                      >
                        <Text style={s.secondaryBtnText}>
                          {pickedFile ? '重选音频文件' : '选择音频文件'}
                        </Text>
                      </Pressable>
                      {pickedFile && !transcribing && (
                        <Pressable
                          style={[s.primaryBtn, longRecPhase !== 'idle' && s.btnDisabled]}
                          disabled={longRecPhase !== 'idle'}
                          onPress={() => void runFileTranscription(pickedFile.uri, false)}
                        >
                          <Text style={s.primaryBtnText}>开始转写</Text>
                        </Pressable>
                      )}
                    </View>
                  </View>

                  {/* 转写进度条 */}
                  {transcribing && (
                    <View style={s.progressBox}>
                      <View style={s.meterRow}>
                        <Text style={s.statusLabel}>{fileStage}</Text>
                        <Text style={s.clockText}>{Math.round(fileProgress * 100)}%</Text>
                      </View>
                      <View style={[s.levelTrack, { marginTop: 6 }]}>
                        <View
                          style={[
                            s.levelFill,
                            { width: `${Math.round(Math.min(1, fileProgress) * 100)}%` },
                          ]}
                        />
                      </View>
                      <Pressable
                        style={[s.dangerBtnSmall, { marginTop: SPACING.sm, alignSelf: 'flex-end' }]}
                        onPress={() => void handleCancelTranscribe()}
                      >
                        <Text style={s.dangerBtnText}>取消转写</Text>
                      </Pressable>
                    </View>
                  )}

                  {/* 转写结果预览与插入 */}
                  {(fileText.length > 0 || transcribing) && (
                    <>
                      <Text style={s.fieldLabel}>转写结果（可先修改再插入）</Text>
                      <TextInput
                        style={s.resultInput}
                        value={fileText}
                        onChangeText={(t) => {
                          if (!transcribing) setFileText(t);
                        }}
                        editable={!transcribing}
                        multiline
                        textAlignVertical="top"
                        placeholder="正在转写音频，文字将陆续显示…"
                        placeholderTextColor={colors.textLight}
                      />
                    </>
                  )}

                  {!transcribing && fileText.trim().length > 0 && (
                    <>
                      {canFillRecordingDuration && fileDurationSec >= 1 && (
                        <View style={s.switchRow}>
                          <Text style={s.switchLabel}>
                            同步填入录音时长（{formatDurationClock(fileDurationSec)}）
                          </Text>
                          <Switch
                            value={syncDuration}
                            onValueChange={setSyncDuration}
                            trackColor={{ false: colors.border, true: colors.accent }}
                          />
                        </View>
                      )}
                      <View style={s.insertRow}>
                        <Pressable
                          style={s.secondaryBtn}
                          onPress={() => handleInsert(fileText, fileDurationSec, false, syncDuration)}
                        >
                          <Text style={s.secondaryBtnText}>插入当前块</Text>
                        </Pressable>
                        <Pressable
                          style={s.primaryBtn}
                          onPress={() => handleInsert(fileText, fileDurationSec, true, syncDuration)}
                        >
                          <Text style={s.primaryBtnText}>按段拆成新块</Text>
                        </Pressable>
                      </View>
                    </>
                  )}
                </View>
              )}
            </ScrollView>
          )}
        </View>
      </View>
    </Modal>
  );
}

const createStyles = (COLORS: Palette) =>
  StyleSheet.create({
    overlay: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.45)',
      justifyContent: 'flex-end',
    },
    panel: {
      maxHeight: '88%',
      backgroundColor: COLORS.bg,
      borderTopWidth: 2,
      borderColor: COLORS.accent,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: SPACING.md,
      paddingVertical: SPACING.sm + 2,
      borderBottomWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bgSubtle,
    },
    title: { fontSize: 15, fontWeight: '700', color: COLORS.text },
    headerRight: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm },
    manageLink: {
      borderWidth: 1,
      borderColor: COLORS.accent,
      paddingHorizontal: 9,
      paddingVertical: 4,
      backgroundColor: COLORS.bg,
    },
    manageLinkText: { fontSize: 12, color: COLORS.accent, fontWeight: '600' },
    closeIconBtn: {
      borderWidth: 1,
      borderColor: COLORS.border,
      paddingHorizontal: 9,
      paddingVertical: 4,
      backgroundColor: COLORS.bg,
    },
    closeIconText: { fontSize: 12, color: COLORS.textSecondary },
    disabledText: { opacity: 0.45 },
    emptyBox: { padding: SPACING.lg, gap: SPACING.md },
    emptyTitle: { fontSize: 15, fontWeight: '700', color: COLORS.text },
    emptyDesc: { fontSize: 13, color: COLORS.textSecondary, lineHeight: 20 },
    body: { maxHeight: 580 },
    bodyContent: { padding: SPACING.md, paddingBottom: SPACING.xl },
    engineBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: SPACING.xs,
      marginBottom: SPACING.sm,
    },
    engineBarLabel: { fontSize: 12, color: COLORS.textSecondary, fontWeight: '600' },
    engineChips: { flexDirection: 'row', gap: SPACING.xs, flexWrap: 'wrap', flex: 1 },
    engineChip: {
      borderWidth: 1,
      borderColor: COLORS.border,
      paddingHorizontal: 10,
      paddingVertical: 4,
      backgroundColor: COLORS.bgSubtle,
    },
    engineChipActive: { borderColor: COLORS.accent, backgroundColor: COLORS.accent },
    engineChipText: { fontSize: 12, color: COLORS.textSecondary, fontWeight: '600' },
    engineChipTextActive: { color: '#fff' },
    tabRow: {
      flexDirection: 'row',
      borderWidth: 1,
      borderColor: COLORS.border,
      marginBottom: SPACING.md,
    },
    tabBtn: {
      flex: 1,
      paddingVertical: SPACING.sm,
      alignItems: 'center',
      backgroundColor: COLORS.bgSubtle,
    },
    tabBtnActive: { backgroundColor: COLORS.accent },
    tabText: { fontSize: 13, color: COLORS.textSecondary, fontWeight: '600' },
    tabTextActive: { color: '#fff' },
    tabBody: { gap: SPACING.sm },
    meterBox: {
      borderWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bgSubtle,
      padding: SPACING.sm,
    },
    meterRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    statusLabel: { fontSize: 13, fontWeight: '600', color: COLORS.text },
    clockText: { fontSize: 13, fontWeight: '700', color: COLORS.accent },
    levelTrack: {
      height: 6,
      backgroundColor: COLORS.border,
      marginTop: 8,
      overflow: 'hidden',
    },
    levelFill: { height: '100%', backgroundColor: COLORS.accent },
    miniHint: { fontSize: 11.5, color: COLORS.textLight, marginTop: 6, lineHeight: 16 },
    actionRow: { flexDirection: 'row', gap: SPACING.xs },
    primaryBtn: {
      flex: 1,
      backgroundColor: COLORS.accent,
      paddingVertical: SPACING.sm + 2,
      paddingHorizontal: SPACING.sm,
      alignItems: 'center',
    },
    primaryBtnText: { color: '#fff', fontSize: 13, fontWeight: '700' },
    secondaryBtn: {
      flex: 1,
      borderWidth: 1,
      borderColor: COLORS.accent,
      backgroundColor: COLORS.bgSubtle,
      paddingVertical: SPACING.sm + 2,
      paddingHorizontal: SPACING.sm,
      alignItems: 'center',
    },
    secondaryBtnText: { color: COLORS.accent, fontSize: 13, fontWeight: '600' },
    dangerBtnSmall: {
      borderWidth: 1,
      borderColor: COLORS.danger,
      backgroundColor: COLORS.bg,
      paddingVertical: SPACING.sm + 2,
      paddingHorizontal: SPACING.md,
      alignItems: 'center',
    },
    dangerBtnText: { color: COLORS.danger, fontSize: 13, fontWeight: '600' },
    btnDisabled: { opacity: 0.45 },
    fieldLabel: { fontSize: 12, fontWeight: '600', color: COLORS.textSecondary, marginTop: 4 },
    resultInput: {
      minHeight: 130,
      maxHeight: 220,
      borderWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bg,
      padding: SPACING.sm,
      fontSize: 14,
      lineHeight: 21,
      color: COLORS.text,
    },
    switchRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      borderWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bgSubtle,
      paddingHorizontal: SPACING.sm,
      paddingVertical: 6,
    },
    switchLabel: { fontSize: 12.5, color: COLORS.text, flex: 1, marginRight: SPACING.sm },
    insertRow: { flexDirection: 'row', gap: SPACING.xs, marginTop: 2 },
    subCard: {
      borderWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bgSubtle,
      padding: SPACING.sm,
    },
    subCardTitle: { fontSize: 13, fontWeight: '700', color: COLORS.text },
    fileInfoBox: {
      marginTop: SPACING.xs,
      borderWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bg,
      padding: SPACING.xs + 2,
    },
    fileInfoName: { fontSize: 13, fontWeight: '600', color: COLORS.text },
    fileInfoMeta: { fontSize: 11.5, color: COLORS.textLight, marginTop: 2 },
    progressBox: {
      borderWidth: 1,
      borderColor: COLORS.accent,
      backgroundColor: COLORS.infoBg,
      padding: SPACING.sm,
    },
  });
