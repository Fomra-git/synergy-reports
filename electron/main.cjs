const { app, BrowserWindow, Menu, shell, session } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');

const DEV_URL = process.env.ELECTRON_DEV_URL;
const INDEX_FILE = path.join(__dirname, '..', 'dist', 'index.html');
const APP_URL_PREFIX = pathToFileURL(INDEX_FILE).href; // anything that is not this file is "external"
const ALLOW_DEVTOOLS = !app.isPackaged || process.env.SYNERGY_DEBUG === '1';

function openExternalSafely(url) {
  if (/^https?:\/\//i.test(url)) shell.openExternal(url);
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1000,
    minHeight: 650,
    show: false,
    title: 'Synergy Reports',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      devTools: ALLOW_DEVTOOLS,
    },
  });

  Menu.setApplicationMenu(null);
  win.once('ready-to-show', () => { win.maximize(); win.show(); });

  // New windows are never opened inside the app; web links go to the default browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternalSafely(url);
    return { action: 'deny' };
  });

  // The window may never navigate away from the bundled app (hash/route changes are fine).
  win.webContents.on('will-navigate', (event, url) => {
    const allowed = DEV_URL ? url.startsWith(DEV_URL) : url.split('#')[0] === APP_URL_PREFIX;
    if (!allowed) {
      event.preventDefault();
      openExternalSafely(url);
    }
  });

  if (DEV_URL) {
    win.loadURL(DEV_URL);
    if (ALLOW_DEVTOOLS) win.webContents.openDevTools({ mode: 'detach' });
  } else {
    win.loadFile(INDEX_FILE);
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const [win] = BrowserWindow.getAllWindows();
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });

  app.on('web-contents-created', (_e, contents) => {
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });

  app.whenReady().then(() => {
    // The app needs no camera, microphone, location, notifications, etc.
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    createWindow();
  });
  app.on('window-all-closed', () => app.quit());
}
