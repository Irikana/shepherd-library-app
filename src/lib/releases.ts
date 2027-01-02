// 更新检查与多镜像加速下载（参考多节点并发 128 KB 分段测速与自动回退机制）
// - App 仓库（shepherd-library-app）：检查最新版本、下载 Android APK 或 Windows PC 安装包
// - 网站仓库（Irikana.github.io）：读取牧羊人图书馆网站版本
// - 国内网络下官方 API 超时时，自动通过镜像读取仓库 package.json 兜底获取最新版本号
import { APP_REPO_CONFIG, GITHUB_API, REPO_CONFIG } from './config';
import { getToken } from './auth';

export interface ReleaseAsset {
  name: string;
  browser_download_url: string;
  size?: number;
}

export interface ReleaseInfo {
  tagName: string;
  name: string;
  publishedAt: string;
  htmlUrl: string;
  body: string;
  assets: ReleaseAsset[];
}

export const APK_ASSET = 'app-release.apk';
export const PC_SETUP_ASSET = 'slywrite-setup-win-x64.exe';

/** 直接下载 App 最新 APK / Windows 安装包的固定链接 */
export const LATEST_APK_URL = `https://github.com/${APP_REPO_CONFIG.owner}/${APP_REPO_CONFIG.repo}/releases/latest/download/${APK_ASSET}`;
export const LATEST_PC_URL = `https://github.com/${APP_REPO_CONFIG.owner}/${APP_REPO_CONFIG.repo}/releases/latest/download/${PC_SETUP_ASSET}`;

/** SlyWrite 官网（GitHub Pages） */
export const SLYWRITE_SITE_URL = 'https://irikana.github.io/shepherd-library-app/';

export interface DownloadChannel {
  id: 'hk' | 'gh1' | 'gh2' | 'official';
  label: string;
  prefix: string;
}

export interface ChannelProbeResult {
  id: DownloadChannel['id'];
  status: 'idle' | 'testing' | 'ok' | 'fail';
  latencyMs?: number;
  speedBytesPerSec?: number;
  note?: string;
}

/** 下载线路列表：香港加速节点默认推荐，备用节点与官方直连按序兜底 */
export const DOWNLOAD_CHANNELS: readonly DownloadChannel[] = [
  { id: 'hk', label: '香港加速节点（推荐）', prefix: 'https://hk.gh-proxy.com/' },
  { id: 'gh1', label: '备用加速节点 1', prefix: 'https://gh-proxy.com/' },
  { id: 'gh2', label: '备用加速节点 2', prefix: 'https://gh-proxy.org/' },
  { id: 'official', label: 'GitHub 官方直连', prefix: '' },
] as const;

const RAW_PKG_URL = `https://raw.githubusercontent.com/${APP_REPO_CONFIG.owner}/${APP_REPO_CONFIG.repo}/main/package.json`;
const RELEASES_PAGE_URL = `https://github.com/${APP_REPO_CONFIG.owner}/${APP_REPO_CONFIG.repo}/releases`;

function isMirrorableGithubUrl(url: string): boolean {
  return url.startsWith('https://github.com/') || url.startsWith('https://raw.githubusercontent.com/');
}

export function channelUrlFor(officialUrl: string, channel: DownloadChannel): string {
  if (!channel.prefix || !isMirrorableGithubUrl(officialUrl)) return officialUrl;
  return `${channel.prefix}${officialUrl}`;
}

export function orderedChannels(preferredId?: DownloadChannel['id']): DownloadChannel[] {
  if (!preferredId) return [...DOWNLOAD_CHANNELS];
  const chosen = DOWNLOAD_CHANNELS.find((c) => c.id === preferredId);
  if (!chosen) return [...DOWNLOAD_CHANNELS];
  return [chosen, ...DOWNLOAD_CHANNELS.filter((c) => c.id !== preferredId)];
}

export function mirrorDownloadUrls(officialUrl: string): string[] {
  if (!isMirrorableGithubUrl(officialUrl)) return [officialUrl];
  return DOWNLOAD_CHANNELS.map((c) => channelUrlFor(officialUrl, c));
}

export function formatSpeed(bytesPerSec?: number): string {
  if (!bytesPerSec || bytesPerSec <= 0) return '';
  if (bytesPerSec >= 1024 * 1024) return `${(bytesPerSec / 1024 / 1024).toFixed(2)} MB/s`;
  return `${Math.round(bytesPerSec / 1024)} KB/s`;
}

const PROBE_MAX_BYTE = 131071; // 128 KB 分段测速

/** 并发检测各下载线路的响应延迟与实际下载速度（受 CORS 限制时自动降级为仅测响应延迟） */
export async function probeDownloadChannels(
  officialUrl: string,
  onUpdate?: (result: ChannelProbeResult) => void,
  timeoutMs = 6000,
): Promise<ChannelProbeResult[]> {
  const probeOne = async (channel: DownloadChannel): Promise<ChannelProbeResult> => {
    const url = channelUrlFor(officialUrl, channel);
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    const start = Date.now();
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: { Range: `bytes=0-${PROBE_MAX_BYTE}` },
        cache: 'no-store',
        signal: controller?.signal,
      });
      const latencyMs = Math.max(1, Date.now() - start);
      if (res.status === 206) {
        const buf = await res.arrayBuffer();
        const elapsedSec = Math.max(0.05, (Date.now() - start) / 1000);
        const speedBytesPerSec = buf.byteLength / elapsedSec;
        const done: ChannelProbeResult = {
          id: channel.id,
          status: 'ok',
          latencyMs,
          speedBytesPerSec,
        };
        onUpdate?.(done);
        return done;
      }
      if (res.ok) {
        controller?.abort();
        const done: ChannelProbeResult = {
          id: channel.id,
          status: 'ok',
          latencyMs,
          note: '已连通（暂不支持分段测速）',
        };
        onUpdate?.(done);
        return done;
      }
      const fail: ChannelProbeResult = {
        id: channel.id,
        status: 'fail',
        latencyMs,
        note: `HTTP ${res.status}`,
      };
      onUpdate?.(fail);
      return fail;
    } catch {
      // 浏览器 / WebView 下若遇 CORS 限制，降级为 no-cors 探测响应延迟
      const start2 = Date.now();
      const ctrl2 = typeof AbortController === 'function' ? new AbortController() : null;
      const timer2 = ctrl2 ? setTimeout(() => ctrl2.abort(), 5000) : null;
      try {
        await fetch(url, {
          method: 'GET',
          mode: 'no-cors',
          cache: 'no-store',
          signal: ctrl2?.signal,
        });
        const done: ChannelProbeResult = {
          id: channel.id,
          status: 'ok',
          latencyMs: Math.max(1, Date.now() - start2),
          note: '已连通（仅测延迟）',
        };
        onUpdate?.(done);
        return done;
      } catch {
        const fail: ChannelProbeResult = {
          id: channel.id,
          status: 'fail',
          note: '超时或无法连接',
        };
        onUpdate?.(fail);
        return fail;
      } finally {
        if (timer2) clearTimeout(timer2);
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  return Promise.all(DOWNLOAD_CHANNELS.map(probeOne));
}

interface RawRelease {
  tag_name: string;
  name: string;
  published_at: string;
  html_url: string;
  body: string | null;
  draft: boolean;
  prerelease?: boolean;
  assets: { name: string; browser_download_url: string; size?: number }[];
}

function mapRelease(data: RawRelease): ReleaseInfo {
  return {
    tagName: data.tag_name,
    name: data.name || data.tag_name,
    publishedAt: data.published_at,
    htmlUrl: data.html_url,
    body: data.body ?? '',
    assets: (data.assets ?? []).map((a) => ({
      name: a.name,
      browser_download_url: a.browser_download_url,
      size: a.size,
    })),
  };
}

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 6000): Promise<Response> {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetch(url, { ...init, signal: controller?.signal });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 当 api.github.com 不可达或超时时，经加速镜像读取仓库 package.json 兜底获取版本号 */
async function fetchAppReleaseViaMirror(): Promise<ReleaseInfo | null> {
  for (const url of mirrorDownloadUrls(RAW_PKG_URL)) {
    try {
      const res = await fetchWithTimeout(url, { cache: 'no-store' }, 6000);
      if (!res.ok) continue;
      const pkg = (await res.json()) as { version?: string };
      const ver = String(pkg.version ?? '').trim().replace(/^v/i, '');
      if (!/^\d+\.\d+/.test(ver)) continue;
      const tagName = `v${ver}`;
      return {
        tagName,
        name: `SlyWrite ${tagName}`,
        publishedAt: '',
        htmlUrl: RELEASES_PAGE_URL,
        body: '（当前经国内镜像获取最新版本号；详细更新内容可查看「更新日志」。）',
        assets: [
          {
            name: APK_ASSET,
            browser_download_url: `https://github.com/${APP_REPO_CONFIG.owner}/${APP_REPO_CONFIG.repo}/releases/download/${tagName}/${APK_ASSET}`,
          },
          {
            name: PC_SETUP_ASSET,
            browser_download_url: `https://github.com/${APP_REPO_CONFIG.owner}/${APP_REPO_CONFIG.repo}/releases/download/${tagName}/${PC_SETUP_ASSET}`,
          },
        ],
      };
    } catch {
      // 尝试下一个镜像
    }
  }
  return null;
}

/** 获取指定仓库的最新 release；仓库无 release 时返回 null */
async function fetchRepoRelease(owner: string, repo: string): Promise<ReleaseInfo | null> {
  const token = await getToken();
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };

  let listRes: Response | null = null;
  try {
    listRes = await fetchWithTimeout(
      `${GITHUB_API}/repos/${owner}/${repo}/releases?per_page=15`,
      { headers, cache: 'no-store' },
      6000,
    );
  } catch {
    listRes = null;
  }

  if (listRes?.ok) {
    const list: RawRelease[] = await listRes.json();
    const releases = (list ?? []).filter((r) => !r.draft && !r.prerelease).map(mapRelease);
    if (releases.length === 0) return null;
    return releases.reduce((best, r) =>
      compareVersions(r.tagName, best.tagName) > 0 ? r : best,
    );
  }
  if (listRes?.status === 404) return null;

  try {
    const res = await fetchWithTimeout(
      `${GITHUB_API}/repos/${owner}/${repo}/releases/latest`,
      { headers, cache: 'no-store' },
      6000,
    );
    if (res.status === 404) return null;
    if (res.ok) return mapRelease((await res.json()) as RawRelease);
  } catch {
    // 交由外层镜像兜底或报错
  }

  if (owner === APP_REPO_CONFIG.owner && repo === APP_REPO_CONFIG.repo) {
    const mirrored = await fetchAppReleaseViaMirror();
    if (mirrored) return mirrored;
  }

  throw new Error(
    listRes ? `获取更新失败（HTTP ${listRes.status}）` : '网络不可达（官方与镜像均未响应），请稍后重试',
  );
}

/** 获取 App 仓库（shepherd-library-app）的最新 Release */
export async function fetchAppRelease(): Promise<ReleaseInfo | null> {
  return fetchRepoRelease(APP_REPO_CONFIG.owner, APP_REPO_CONFIG.repo);
}

/** 获取牧羊人图书馆网站（Irikana.github.io）的最新 Release */
export async function fetchSiteRelease(): Promise<ReleaseInfo | null> {
  return fetchRepoRelease(REPO_CONFIG.owner, REPO_CONFIG.repo);
}

export function apkUrlOf(release: ReleaseInfo | null): string {
  const found = release?.assets?.find((a) => a.name === APK_ASSET)?.browser_download_url;
  return found || LATEST_APK_URL;
}

export function pcSetupUrlOf(release: ReleaseInfo | null): string {
  const found = release?.assets?.find(
    (a) => a.name === PC_SETUP_ASSET || a.name.toLowerCase().endsWith('.exe'),
  )?.browser_download_url;
  return found || LATEST_PC_URL;
}

/** 版本号比较：v0.0.31 > v0.0.30；支持四段号 */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) =>
    v.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 4);
  for (let i = 0; i < len; i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  }
  return 0;
}
