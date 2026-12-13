// 预上线文章管理状态（仓库预上线列表 + 本地流转历史，供继续撰写 / 正式上线 / 撤回预上线 / 退回草稿）
import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';

export interface PrelaunchRemoteItem {
  fileName: string;
  fileSlug: string;
  path: string;
  sha: string;
  title: string;
}

export interface PrelaunchHistoryRecord {
  id: string;
  fileSlug: string;
  title: string;
  titleEn: string;
  categoryKey: string;
  isNews: boolean;
  status: 'prelaunch' | 'published';
  prelaunchPath: string;
  publishedPath?: string;
  updatedAt: number;
}

const RECORDS_KEY = 'slywrite-prelaunch-records';

interface PrelaunchState {
  remoteItems: PrelaunchRemoteItem[];
  records: PrelaunchHistoryRecord[];
  loaded: boolean;
  init: () => Promise<void>;
  setRemoteItems: (items: PrelaunchRemoteItem[]) => void;
  upsertRecord: (rec: Omit<PrelaunchHistoryRecord, 'updatedAt'>) => Promise<void>;
  removeRecord: (id: string) => Promise<void>;
}

export const usePrelaunchStore = create<PrelaunchState>((set, get) => ({
  remoteItems: [],
  records: [],
  loaded: false,

  init: async () => {
    try {
      const raw = await AsyncStorage.getItem(RECORDS_KEY);
      const parsed: PrelaunchHistoryRecord[] = raw ? JSON.parse(raw) : [];
      const clean = Array.isArray(parsed)
        ? [...parsed].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 60)
        : [];
      set({ records: clean, loaded: true });
    } catch {
      set({ records: [], loaded: true });
    }
  },

  setRemoteItems: (items) => set({ remoteItems: items }),

  upsertRecord: async (rec) => {
    const nextRec: PrelaunchHistoryRecord = { ...rec, updatedAt: Date.now() };
    const filtered = get().records.filter((r) => r.id !== nextRec.id && r.fileSlug !== nextRec.fileSlug);
    const next = [nextRec, ...filtered].slice(0, 60);
    set({ records: next });
    try {
      await AsyncStorage.setItem(RECORDS_KEY, JSON.stringify(next));
    } catch {
      // 忽略存储异常
    }
  },

  removeRecord: async (id) => {
    const next = get().records.filter((r) => r.id !== id);
    set({ records: next });
    try {
      await AsyncStorage.setItem(RECORDS_KEY, JSON.stringify(next));
    } catch {
      // 忽略存储异常
    }
  },
}));
