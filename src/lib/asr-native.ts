// 原生 Android 离线语音识别模块（SlyWriteAsr）TypeScript 桥接层
import { NativeEventEmitter, NativeModules, Platform } from 'react-native';
import type { AsrEngineId, TinyAsrScript } from './asr-models';

export interface AsrAvailability {
  available: boolean;
  tinyasr: boolean;
  sherpa: boolean;
  abi: string;
  tinyasrVersion?: number;
}

export interface PickedAudioFile {
  uri: string;
  name: string;
  sizeBytes: number;
  durationSec: number;
}

export interface AsrTranscriptResult {
  text: string;
  paragraphs: string[];
  durationSec: number;
  wavPath?: string;
}

export type AsrNativeEvent =
  | {
      type: 'live_update';
      committed: string;
      partial: string;
      fullText: string;
      durationSec: number;
    }
  | {
      type: 'live_level';
      level: number;
      durationSec: number;
    }
  | {
      type: 'live_status';
      status: 'loading' | 'recording' | 'paused' | 'finalizing' | 'idle';
      message?: string;
    }
  | {
      type: 'file_progress';
      progress: number;
      stage: 'loading' | 'decoding' | 'transcribing' | 'done';
      partialText?: string;
      durationSec?: number;
    }
  | {
      type: 'error';
      message: string;
    };

interface NativeAsrModuleShape {
  isAvailable(): Promise<AsrAvailability>;
  requestRecordPermission(): Promise<boolean>;
  pickAudioFile(): Promise<PickedAudioFile | null>;
  gunzipFile(srcPath: string, dstPath: string, deleteSource: boolean): Promise<boolean>;
  loadEngine(engineId: string, paths: Record<string, string>): Promise<boolean>;
  unloadEngine(): Promise<boolean>;
  startLive(
    engineId: string,
    paths: Record<string, string>,
    options: { mode: 'dictation' | 'long_record'; lang?: TinyAsrScript; saveWavPath?: string },
  ): Promise<boolean>;
  pauseLive(): Promise<boolean>;
  resumeLive(): Promise<boolean>;
  stopLive(): Promise<AsrTranscriptResult>;
  cancelLive(): Promise<boolean>;
  transcribeFile(
    engineId: string,
    paths: Record<string, string>,
    fileUri: string,
    options: { lang?: TinyAsrScript },
  ): Promise<AsrTranscriptResult>;
  cancelTranscribe(): Promise<boolean>;
}

const rawModule: NativeAsrModuleShape | undefined =
  Platform.OS === 'android' ? NativeModules.SlyWriteAsr : undefined;

let emitter: NativeEventEmitter | null = null;
function getEmitter(): NativeEventEmitter | null {
  if (!rawModule) return null;
  if (!emitter) {
    emitter = new NativeEventEmitter(NativeModules.SlyWriteAsr);
  }
  return emitter;
}

function requireNative(): NativeAsrModuleShape {
  if (!rawModule) {
    throw new Error('当前运行环境不含离线语音原生模块（仅支持 Android 正式版 APK）。');
  }
  return rawModule;
}

export function hasNativeAsrModule(): boolean {
  return Boolean(rawModule);
}

export const asrNative = {
  async isAvailable(): Promise<AsrAvailability> {
    if (!rawModule) {
      return { available: false, tinyasr: false, sherpa: false, abi: Platform.OS };
    }
    try {
      return await rawModule.isAvailable();
    } catch {
      return { available: false, tinyasr: false, sherpa: false, abi: Platform.OS };
    }
  },

  requestRecordPermission(): Promise<boolean> {
    return requireNative().requestRecordPermission();
  },

  pickAudioFile(): Promise<PickedAudioFile | null> {
    return requireNative().pickAudioFile();
  },

  gunzipFile(srcPath: string, dstPath: string, deleteSource = true): Promise<boolean> {
    return requireNative().gunzipFile(srcPath, dstPath, deleteSource);
  },

  loadEngine(engineId: AsrEngineId, paths: Record<string, string>): Promise<boolean> {
    return requireNative().loadEngine(engineId, paths);
  },

  async unloadEngine(): Promise<boolean> {
    if (!rawModule) return true;
    try {
      return await rawModule.unloadEngine();
    } catch {
      return false;
    }
  },

  startLive(
    engineId: AsrEngineId,
    paths: Record<string, string>,
    options: { mode: 'dictation' | 'long_record'; lang?: TinyAsrScript; saveWavPath?: string },
  ): Promise<boolean> {
    return requireNative().startLive(engineId, paths, options);
  },

  pauseLive(): Promise<boolean> {
    return requireNative().pauseLive();
  },

  resumeLive(): Promise<boolean> {
    return requireNative().resumeLive();
  },

  stopLive(): Promise<AsrTranscriptResult> {
    return requireNative().stopLive();
  },

  cancelLive(): Promise<boolean> {
    return requireNative().cancelLive();
  },

  transcribeFile(
    engineId: AsrEngineId,
    paths: Record<string, string>,
    fileUri: string,
    options: { lang?: TinyAsrScript },
  ): Promise<AsrTranscriptResult> {
    return requireNative().transcribeFile(engineId, paths, fileUri, options);
  },

  cancelTranscribe(): Promise<boolean> {
    return requireNative().cancelTranscribe();
  },

  subscribe(listener: (event: AsrNativeEvent) => void): () => void {
    const em = getEmitter();
    if (!em) return () => {};
    const sub = em.addListener('SlyWriteAsrEvent', listener);
    return () => sub.remove();
  },
};
