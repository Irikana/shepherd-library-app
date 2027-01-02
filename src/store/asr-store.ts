// 离线语音模型状态与按需下载/卸载管理（持久化偏好 + 磁盘实时状态 + 可取消断点下载）
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system';
import { create } from 'zustand';
import {
  ASR_ENGINES,
  buildMirrorUrl,
  checkEngineInstalled,
  deleteEngineFiles,
  getEngineDir,
  getEngineSpec,
  type AsrEngineId,
  type MirrorPreset,
  type TinyAsrScript,
} from '../lib/asr-models';
import { asrNative, type AsrAvailability } from '../lib/asr-native';

const STORAGE_KEY = '@slywrite/asr-prefs-v1';

export interface EngineInstallInfo {
  installed: boolean;
  totalBytes: number;
}

export interface EngineDownloadState {
  status: 'downloading' | 'unpacking';
  fileIndex: number;
  fileCount: number;
  fileLabel: string;
  /** 整体进度 0..1 */
  progress: number;
  bytesWritten: number;
  totalBytes: number;
}

interface PersistedPrefs {
  defaultEngine: AsrEngineId;
  tinyAsrScript: TinyAsrScript;
  mirrorPreset: MirrorPreset;
  customMirrorUrl: string;
}

interface AsrState {
  initialized: boolean;
  nativeStatus: AsrAvailability | null;
  defaultEngine: AsrEngineId;
  tinyAsrScript: TinyAsrScript;
  mirrorPreset: MirrorPreset;
  customMirrorUrl: string;
  installed: Record<AsrEngineId, EngineInstallInfo>;
  downloads: Partial<Record<AsrEngineId, EngineDownloadState>>;
  downloadErrors: Partial<Record<AsrEngineId, string>>;

  init: () => Promise<void>;
  refreshInstalled: () => Promise<void>;
  setDefaultEngine: (id: AsrEngineId) => void;
  setTinyAsrScript: (script: TinyAsrScript) => void;
  setMirrorPreset: (preset: MirrorPreset) => void;
  setCustomMirrorUrl: (url: string) => void;
  downloadEngine: (engineId: AsrEngineId) => Promise<{ ok: boolean; error?: string }>;
  cancelDownload: (engineId: AsrEngineId) => Promise<void>;
  uninstallEngine: (engineId: AsrEngineId) => Promise<void>;
  unloadNativeMemory: () => Promise<void>;
}

const activeResumables: Partial<Record<AsrEngineId, FileSystem.DownloadResumable>> = {};
const canceledFlags: Partial<Record<AsrEngineId, boolean>> = {};

function persistPrefs(st: Pick<AsrState, 'defaultEngine' | 'tinyAsrScript' | 'mirrorPreset' | 'customMirrorUrl'>) {
  const payload: PersistedPrefs = {
    defaultEngine: st.defaultEngine,
    tinyAsrScript: st.tinyAsrScript,
    mirrorPreset: st.mirrorPreset,
    customMirrorUrl: st.customMirrorUrl,
  };
  void AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(payload)).catch(() => {});
}

export const useAsrStore = create<AsrState>((set, get) => ({
  initialized: false,
  nativeStatus: null,
  defaultEngine: 'tinyasr-zh',
  tinyAsrScript: 'zh-Hans',
  mirrorPreset: 'hf-mirror',
  customMirrorUrl: '',
  installed: {
    'tinyasr-zh': { installed: false, totalBytes: 0 },
    'sensevoice-int8': { installed: false, totalBytes: 0 },
  },
  downloads: {},
  downloadErrors: {},

  init: async () => {
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<PersistedPrefs>;
        set({
          defaultEngine: parsed.defaultEngine === 'sensevoice-int8' ? 'sensevoice-int8' : 'tinyasr-zh',
          tinyAsrScript: parsed.tinyAsrScript === 'zh-Hant' ? 'zh-Hant' : 'zh-Hans',
          mirrorPreset:
            parsed.mirrorPreset === 'huggingface' || parsed.mirrorPreset === 'custom'
              ? parsed.mirrorPreset
              : 'hf-mirror',
          customMirrorUrl: typeof parsed.customMirrorUrl === 'string' ? parsed.customMirrorUrl : '',
        });
      }
    } catch {
      // Ignore corrupt prefs
    }

    const nativeStatus = await asrNative.isAvailable();
    set({ nativeStatus, initialized: true });
    await get().refreshInstalled();
  },

  refreshInstalled: async () => {
    if (Platform.OS !== 'android') {
      return;
    }
    const entries = await Promise.all(
      ASR_ENGINES.map(async (e) => [e.id, await checkEngineInstalled(e.id)] as const),
    );
    const next: Record<AsrEngineId, EngineInstallInfo> = {
      'tinyasr-zh': { installed: false, totalBytes: 0 },
      'sensevoice-int8': { installed: false, totalBytes: 0 },
    };
    for (const [id, info] of entries) {
      next[id] = info;
    }
    set({ installed: next });
  },

  setDefaultEngine: (id) => {
    set({ defaultEngine: id });
    persistPrefs(get());
  },

  setTinyAsrScript: (script) => {
    set({ tinyAsrScript: script });
    persistPrefs(get());
  },

  setMirrorPreset: (preset) => {
    set({ mirrorPreset: preset });
    persistPrefs(get());
  },

  setCustomMirrorUrl: (url) => {
    set({ customMirrorUrl: url });
    persistPrefs(get());
  },

  downloadEngine: async (engineId) => {
    if (get().downloads[engineId]) {
      return { ok: false, error: '该模型正在下载中' };
    }
    const spec = getEngineSpec(engineId);
    const dir = getEngineDir(engineId);
    const totalApprox = spec.files.reduce((sum, f) => sum + f.approxBytes, 0);

    canceledFlags[engineId] = false;
    set((st) => {
      const nextErr = { ...st.downloadErrors };
      delete nextErr[engineId];
      return {
        downloadErrors: nextErr,
        downloads: {
          ...st.downloads,
          [engineId]: {
            status: 'downloading',
            fileIndex: 0,
            fileCount: spec.files.length,
            fileLabel: spec.files[0]?.label ?? '',
            progress: 0,
            bytesWritten: 0,
            totalBytes: totalApprox,
          },
        },
      };
    });

    try {
      await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
      let completedApprox = 0;

      for (let i = 0; i < spec.files.length; i++) {
        if (canceledFlags[engineId]) {
          throw new Error('已取消下载');
        }
        const f = spec.files[i];
        const finalUri = `${dir}${f.localName}`;
        const existing = await FileSystem.getInfoAsync(finalUri);
        if (existing.exists && !existing.isDirectory && (existing.size ?? 0) > 0) {
          completedApprox += f.approxBytes;
          continue;
        }

        const { mirrorPreset, customMirrorUrl } = get();
        const primaryUrl = buildMirrorUrl(f.repoPath, mirrorPreset, customMirrorUrl);
        const urlsToTry = f.fallbackUrl ? [primaryUrl, f.fallbackUrl] : [primaryUrl];

        const partUri = `${dir}${f.localName}${f.gzipped ? '.gz' : ''}.part`;
        await FileSystem.deleteAsync(partUri, { idempotent: true });

        let downloaded = false;
        let lastErr: Error | null = null;

        for (const url of urlsToTry) {
          if (canceledFlags[engineId]) {
            throw new Error('已取消下载');
          }
          try {
            const resumable = FileSystem.createDownloadResumable(url, partUri, {}, (p) => {
              if (canceledFlags[engineId]) return;
              const fileExpected = p.totalBytesExpectedToWrite > 0 ? p.totalBytesExpectedToWrite : f.approxBytes;
              const fileFrac = fileExpected > 0 ? Math.min(1, p.totalBytesWritten / fileExpected) : 0;
              const overall = totalApprox > 0
                ? Math.min(0.99, (completedApprox + fileFrac * f.approxBytes) / totalApprox)
                : (i + fileFrac) / spec.files.length;
              set((st) => ({
                downloads: {
                  ...st.downloads,
                  [engineId]: {
                    status: 'downloading',
                    fileIndex: i,
                    fileCount: spec.files.length,
                    fileLabel: f.label,
                    progress: overall,
                    bytesWritten: Math.round(completedApprox + p.totalBytesWritten),
                    totalBytes: totalApprox,
                  },
                },
              }));
            });
            activeResumables[engineId] = resumable;
            const res = await resumable.downloadAsync();
            delete activeResumables[engineId];

            if (canceledFlags[engineId]) {
              await FileSystem.deleteAsync(partUri, { idempotent: true });
              throw new Error('已取消下载');
            }
            if (!res || (res.status !== 200 && res.status !== 206)) {
              throw new Error(`HTTP ${res?.status ?? '未知错误'}`);
            }
            const partInfo = await FileSystem.getInfoAsync(partUri);
            if (!partInfo.exists || (partInfo.size ?? 0) <= 0) {
              throw new Error('下载文件为空');
            }
            downloaded = true;
            break;
          } catch (err) {
            delete activeResumables[engineId];
            await FileSystem.deleteAsync(partUri, { idempotent: true });
            if (canceledFlags[engineId]) {
              throw new Error('已取消下载');
            }
            lastErr = err as Error;
          }
        }

        if (!downloaded) {
          if (f.optional) {
            completedApprox += f.approxBytes;
            continue;
          }
          throw new Error(`下载「${f.label}」失败：${lastErr?.message ?? '网络错误'}`);
        }

        if (f.gzipped) {
          set((st) => ({
            downloads: {
              ...st.downloads,
              [engineId]: {
                status: 'unpacking',
                fileIndex: i,
                fileCount: spec.files.length,
                fileLabel: `正在解压 ${f.label}…`,
                progress: Math.min(0.99, (completedApprox + f.approxBytes * 0.95) / Math.max(1, totalApprox)),
                bytesWritten: Math.round(completedApprox + f.approxBytes),
                totalBytes: totalApprox,
              },
            },
          }));
          await asrNative.gunzipFile(partUri, finalUri, true);
        } else {
          await FileSystem.deleteAsync(finalUri, { idempotent: true });
          await FileSystem.moveAsync({ from: partUri, to: finalUri });
        }

        completedApprox += f.approxBytes;
      }

      await get().refreshInstalled();
      // 如果当前默认引擎尚未安装，则自动把刚下好的引擎设为默认
      const curDefault = get().defaultEngine;
      if (!get().installed[curDefault]?.installed) {
        get().setDefaultEngine(engineId);
      }

      set((st) => {
        const nextDl = { ...st.downloads };
        delete nextDl[engineId];
        return { downloads: nextDl };
      });
      return { ok: true };
    } catch (err) {
      delete activeResumables[engineId];
      const msg = (err as Error).message || '下载失败';
      set((st) => {
        const nextDl = { ...st.downloads };
        delete nextDl[engineId];
        const nextErr = { ...st.downloadErrors };
        if (msg !== '已取消下载') {
          nextErr[engineId] = msg;
        }
        return { downloads: nextDl, downloadErrors: nextErr };
      });
      return { ok: false, error: msg };
    }
  },

  cancelDownload: async (engineId) => {
    canceledFlags[engineId] = true;
    const resumable = activeResumables[engineId];
    delete activeResumables[engineId];
    if (resumable) {
      try {
        await resumable.cancelAsync();
      } catch {
        // Ignore
      }
    }
    set((st) => {
      const nextDl = { ...st.downloads };
      delete nextDl[engineId];
      return { downloads: nextDl };
    });
  },

  uninstallEngine: async (engineId) => {
    if (get().downloads[engineId]) {
      await get().cancelDownload(engineId);
    }
    await asrNative.unloadEngine();
    await deleteEngineFiles(engineId);
    await get().refreshInstalled();
    const other: AsrEngineId = engineId === 'tinyasr-zh' ? 'sensevoice-int8' : 'tinyasr-zh';
    if (get().defaultEngine === engineId && get().installed[other]?.installed) {
      get().setDefaultEngine(other);
    }
  },

  unloadNativeMemory: async () => {
    await asrNative.unloadEngine();
  },
}));
