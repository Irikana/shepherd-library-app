// Token 存储 — Web / Electron 桌面端实现
// Electron 下优先经主进程 safeStorage（Windows DPAPI）加密落盘；普通浏览器回退 localStorage
import { TOKEN_KEY } from './config';

interface DesktopBridge {
  secureStore?: {
    get: () => Promise<string | null>;
    set: (token: string) => Promise<boolean>;
    delete: () => Promise<boolean>;
  };
}

function getBridge(): DesktopBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { desktopBridge?: DesktopBridge }).desktopBridge;
}

export async function getToken(): Promise<string | null> {
  const store = getBridge()?.secureStore;
  if (store) {
    try {
      const val = await store.get();
      if (val) return val;
    } catch {
      // Fallback
    }
  }
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export async function setToken(token: string): Promise<void> {
  const store = getBridge()?.secureStore;
  if (store) {
    await store.set(token);
    try {
      localStorage.removeItem(TOKEN_KEY);
    } catch {
      // Ignore
    }
    return;
  }
  localStorage.setItem(TOKEN_KEY, token);
}

export async function deleteToken(): Promise<void> {
  const store = getBridge()?.secureStore;
  if (store) {
    try {
      await store.delete();
    } catch {
      // Ignore
    }
  }
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Ignore
  }
}
