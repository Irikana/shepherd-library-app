// 离线语音识别模型清单、镜像地址拼接与本地磁盘检查
import * as FileSystem from 'expo-file-system';

export type AsrEngineId = 'tinyasr-zh' | 'sensevoice-int8';
export type TinyAsrScript = 'zh-Hans' | 'zh-Hant';
export type MirrorPreset = 'hf-mirror' | 'huggingface' | 'custom';

export interface AsrModelFileSpec {
  /** 传给原生模块的逻辑键名（如 asr / vad / para / model / tokens） */
  key: string;
  /** 界面展示名称 */
  label: string;
  /** 相对于 Hugging Face 根域名的下载路径 */
  repoPath: string;
  /** 主地址失败时的备用直链 */
  fallbackUrl?: string;
  /** 解压/落盘后的本地文件名 */
  localName: string;
  /** 下载文件是否为 .gz（原生 GZIPInputStream 高速解压后删除压缩包） */
  gzipped: boolean;
  /** 预估下载体积（字节），用于综合进度估算 */
  approxBytes: number;
  /** 是否可选（缺少时仍可运行，不阻塞校验） */
  optional?: boolean;
}

export interface AsrEngineSpec {
  id: AsrEngineId;
  name: string;
  shortName: string;
  tagline: string;
  downloadSizeLabel: string;
  ramLabel: string;
  features: string[];
  files: AsrModelFileSpec[];
}

export const MIRROR_PRESETS: { key: MirrorPreset; label: string; baseUrl: string; desc: string }[] = [
  {
    key: 'hf-mirror',
    label: 'HF-Mirror 国内镜像',
    baseUrl: 'https://hf-mirror.com',
    desc: '国内网络直连速度较快（推荐）',
  },
  {
    key: 'huggingface',
    label: 'Hugging Face 官方',
    baseUrl: 'https://huggingface.co',
    desc: '官方源站，适合直连国际网络时使用',
  },
  {
    key: 'custom',
    label: '自定义镜像地址',
    baseUrl: '',
    desc: '填写自建或第三方 Hugging Face 镜像前缀（如 https://your-mirror.example）',
  },
];

export const ASR_ENGINES: AsrEngineSpec[] = [
  {
    id: 'tinyasr-zh',
    name: 'TinyASR 中文轻量引擎',
    shortName: 'TinyASR',
    tagline: 'Telegram 开源极轻 INT4 模型：下载小、内存低、边说边出字并自动分段',
    downloadSizeLabel: '约 39 MB',
    ramLabel: '约 50–120 MB 内存',
    features: [
      '实时流式出字 + 停顿二遍精修标点',
      '内置 tinypar 语义分段模型，长录音自动按段拆句',
      '滑动窗口处理超长录音，几乎不占额外内存',
    ],
    files: [
      {
        key: 'asr',
        label: 'TinyASR 中文主模型',
        repoPath: 'TelegramMessenger/TinyASR/resolve/main/models/zh.tzf.gz',
        localName: 'zh.tzf',
        gzipped: true,
        approxBytes: 37_248_428,
      },
      {
        key: 'vad',
        label: 'Silero VAD 语音活动检测',
        repoPath: 'TelegramMessenger/TinyASR/resolve/main/models/silero_vad.onnx.gz',
        localName: 'silero_vad.onnx',
        gzipped: true,
        approxBytes: 1_936_861,
      },
      {
        key: 'para',
        label: 'TinyPar 自动分段模型',
        repoPath: 'TelegramMessenger/TinyASR/resolve/main/models/tinypar.tpar.gz',
        localName: 'tinypar.tpar',
        gzipped: true,
        approxBytes: 714_826,
        optional: true,
      },
    ],
  },
  {
    id: 'sensevoice-int8',
    name: 'SenseVoice-Small 高精度引擎',
    shortName: 'SenseVoice',
    tagline: '阿里通义语音模型（INT8 量化）：中英混读、专有名词与复杂口述准确度更高',
    downloadSizeLabel: '约 230 MB',
    ramLabel: '约 350 MB 内存',
    features: [
      '中英混读与书面/专业术语识别更稳',
      '原生逆文本正则（ITN），数字、日期与标点更规整',
      '配合 Silero VAD 静音切段，适合长录音和导入音频转写',
    ],
    files: [
      {
        key: 'model',
        label: 'SenseVoice-Small INT8 模型',
        repoPath: 'csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09/resolve/main/model.int8.onnx',
        localName: 'model.int8.onnx',
        gzipped: false,
        approxBytes: 237_115_547,
      },
      {
        key: 'tokens',
        label: 'SenseVoice 词表',
        repoPath: 'csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09/resolve/main/tokens.txt',
        localName: 'tokens.txt',
        gzipped: false,
        approxBytes: 315_894,
      },
      {
        key: 'vad',
        label: 'Silero VAD 语音活动检测',
        repoPath: 'onnx-community/silero-vad/resolve/main/onnx/model.onnx',
        fallbackUrl: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx',
        localName: 'silero_vad.onnx',
        gzipped: false,
        approxBytes: 2_243_022,
      },
    ],
  },
];

export function getEngineSpec(id: AsrEngineId): AsrEngineSpec {
  return ASR_ENGINES.find((e) => e.id === id) ?? ASR_ENGINES[0];
}

export function getAsrRootDir(): string {
  const base = FileSystem.documentDirectory ?? FileSystem.cacheDirectory ?? '';
  return `${base}asr-models/`;
}

export function getEngineDir(engineId: AsrEngineId): string {
  return `${getAsrRootDir()}${engineId}/`;
}

export function getTempRecordingPath(): string {
  const base = FileSystem.cacheDirectory ?? FileSystem.documentDirectory ?? '';
  return `${base}asr-recordings/rec_${Date.now()}.wav`;
}

/** 构造引擎模型文件映射（供原生层读取） */
export function getEngineNativePaths(engineId: AsrEngineId): Record<string, string> {
  const spec = getEngineSpec(engineId);
  const dir = getEngineDir(engineId);
  const out: Record<string, string> = {};
  for (const f of spec.files) {
    out[f.key] = `${dir}${f.localName}`;
  }
  return out;
}

export function buildMirrorUrl(repoPath: string, preset: MirrorPreset, customBaseUrl: string): string {
  let base = 'https://hf-mirror.com';
  if (preset === 'huggingface') {
    base = 'https://huggingface.co';
  } else if (preset === 'custom') {
    const trimmed = customBaseUrl.trim().replace(/\/+$/, '');
    if (trimmed) base = trimmed;
  }
  const cleanPath = repoPath.replace(/^\/+/, '');
  return `${base}/${cleanPath}`;
}

export async function checkEngineInstalled(
  engineId: AsrEngineId,
): Promise<{ installed: boolean; totalBytes: number }> {
  const spec = getEngineSpec(engineId);
  const dir = getEngineDir(engineId);
  let allRequiredOk = true;
  let totalBytes = 0;

  for (const f of spec.files) {
    try {
      const info = await FileSystem.getInfoAsync(`${dir}${f.localName}`);
      if (info.exists && !info.isDirectory && (info.size ?? 0) > 0) {
        totalBytes += info.size ?? 0;
      } else if (!f.optional) {
        allRequiredOk = false;
      }
    } catch {
      if (!f.optional) allRequiredOk = false;
    }
  }
  return { installed: allRequiredOk, totalBytes };
}

export async function deleteEngineFiles(engineId: AsrEngineId): Promise<void> {
  const dir = getEngineDir(engineId);
  const info = await FileSystem.getInfoAsync(dir);
  if (info.exists) {
    await FileSystem.deleteAsync(dir, { idempotent: true });
  }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** 格式化时长为 MetaForm 兼容格式（MM:SS 或 HH:MM:SS） */
export function formatDurationClock(totalSec: number): string {
  const sec = Math.max(0, Math.round(totalSec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  if (h > 0) {
    return `${String(h).padStart(2, '0')}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

/** 解析 MetaForm 中的录音时长字符串（支持 MM:SS、HH:MM:SS、X时Y分Z秒、纯秒数）为秒数 */
export function parseDurationSeconds(raw?: string | null): number {
  const s = (raw || '').trim();
  if (!s) return 0;
  const colon = s.match(/^(\d+):(\d{1,2})(?::(\d{1,2}))?$/);
  if (colon) {
    if (colon[3] !== undefined) {
      return parseInt(colon[1], 10) * 3600 + parseInt(colon[2], 10) * 60 + parseInt(colon[3], 10);
    }
    return parseInt(colon[1], 10) * 60 + parseInt(colon[2], 10);
  }
  let total = 0;
  let matched = false;
  const hM = s.match(/(\d+)\s*(?:小时|时|h)/i);
  const mM = s.match(/(\d+)\s*(?:分钟|分|m(?!s))/i);
  const sM = s.match(/(\d+)\s*(?:秒|s)/i);
  if (hM) { total += parseInt(hM[1], 10) * 3600; matched = true; }
  if (mM) { total += parseInt(mM[1], 10) * 60; matched = true; }
  if (sM) { total += parseInt(sM[1], 10); matched = true; }
  if (matched) return total;
  const plain = Number(s);
  return Number.isFinite(plain) && plain > 0 ? Math.round(plain) : 0;
}
