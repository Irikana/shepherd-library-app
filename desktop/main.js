// SlyWrite 桌面壳 — Electron 主进程（Windows NSIS 安装版）
// 渲染内容来自 Expo Web 静态导出（dist-web/）；主进程提供：
// 1. 自定义 slywrite:// 静态资源协议（支持 SPA History API 路由）
// 2. 基于 Electron safeStorage（Windows DPAPI）的 GitHub Token 系统级加密存储 IPC
// 3. 系统默认浏览器打开外部链接（下载安装包、访问牧羊人图书馆等）
'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { app, BrowserWindow, ipcMain, net, protocol, safeStorage, shell } = require('electron');
const { pathToFileURL } = require('node:url');

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'slywrite',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
]);

app.setName('SlyWrite');

const DIST_DIR = path.join(__dirname, '..', 'dist-web');

function tokenFilePath() {
  return path.join(app.getPath('userData'), 'gh-pat.bin');
}

function resolveDist(urlPath) {
  let rel = decodeURIComponent(urlPath).replace(/^\/+/, '');
  if (rel === '') rel = 'index.html';
  const root = path.resolve(DIST_DIR);
  const direct = path.resolve(root, rel);
  if (!direct.startsWith(root)) return null;
  if (fs.existsSync(direct) && fs.statSync(direct).isFile()) return direct;
  const withHtml = `${direct}.html`;
  if (withHtml.startsWith(root) && fs.existsSync(withHtml)) return withHtml;
  const fallback = path.join(root, 'index.html');
  return fs.existsSync(fallback) ? fallback : null;
}

async function readStoredToken() {
  try {
    const raw = await fsp.readFile(tokenFilePath());
    if (!raw || raw.length === 0) return null;
    if (safeStorage.isEncryptionAvailable()) {
      return safeStorage.decryptString(raw);
    }
    return raw.toString('utf8');
  } catch (e) {
    if (e && e.code === 'ENOENT') return null;
    return null;
  }
}

async function writeStoredToken(token) {
  const file = tokenFilePath();
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const buf = safeStorage.isEncryptionAvailable()
    ? safeStorage.encryptString(String(token))
    : Buffer.from(String(token), 'utf8');
  const tmp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, buf);
  await fsp.rename(tmp, file);
}

async function deleteStoredToken() {
  try {
    await fsp.rm(tokenFilePath(), { force: true });
  } catch {
    // Ignore
  }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1240,
    height: 840,
    minWidth: 480,
    minHeight: 600,
    backgroundColor: '#ffffff',
    autoHideMenuBar: true,
    title: 'SlyWrite - 牧羊人图书馆写作管理',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });

  win.loadURL('slywrite://bundle/');
  return win;
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(() => {
    protocol.handle('slywrite', async (request) => {
      const url = new URL(request.url);
      if (url.pathname === '/index.html') {
        return new Response(null, { status: 302, headers: { Location: '/' } });
      }
      const file = resolveDist(url.pathname === '/' ? '/index.html' : url.pathname);
      if (!file) return new Response('Not Found', { status: 404 });
      return net.fetch(pathToFileURL(file).toString());
    });

    ipcMain.handle('sw:secureStore', async (_evt, action, value) => {
      if (action === 'get') return readStoredToken();
      if (action === 'set') {
        await writeStoredToken(value ?? '');
        return true;
      }
      if (action === 'delete') {
        await deleteStoredToken();
        return true;
      }
      return null;
    });

    ipcMain.handle('sw:openExternal', async (_evt, url) => {
      if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
        await shell.openExternal(url);
        return true;
      }
      return false;
    });

    const win = createWindow();
    win.on('closed', () => {
      if (BrowserWindow.getAllWindows().length === 0 && process.platform !== 'darwin') {
        app.quit();
      }
    });

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
}
