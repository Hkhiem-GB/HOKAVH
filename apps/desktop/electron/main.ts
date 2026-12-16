import { app, BrowserWindow, Menu, ipcMain } from 'electron';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectDatabase, disconnectDatabase } from '@hokavh/database';
import { registerAuthAndAiHandlers } from './ipc/auth-ai-handlers';
import { registerDatabaseHandlers } from './ipc/database-handlers';
import { registerGameHandlers } from './ipc/game-handlers';
import { getEnvConfig, initializeEnv } from './services/env';

const currentDir = dirname(fileURLToPath(import.meta.url));

let mainWindow: BrowserWindow | null = null;

function resolveAppIconPath(): string | undefined {
  const appPath = app.getAppPath();
  const candidates = [
    join(currentDir, '../renderer/images/hokavh-logo.png'),
    join(appPath, 'public/images/hokavh-logo.png'),
    join(appPath, 'build/icon.ico'),
    join(currentDir, '../../build/icon.ico'),
  ];
  return candidates.find((p) => existsSync(p));
}

function createWindow(): void {
  Menu.setApplicationMenu(null);
  const preloadPath = join(currentDir, '../preload/index.cjs');
  const windowIconPath = resolveAppIconPath();

  console.log('[HOKAVH] Main directory:', currentDir);
  console.log('[HOKAVH] Preload path:', preloadPath);
  console.log('[HOKAVH] Preload exists:', existsSync(preloadPath));

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    show: false,
    backgroundColor: '#111318',
    title: 'HOKAVH Game Localization Toolkit',
    icon: windowIconPath,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
    mainWindow?.focus();
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void mainWindow.loadFile(join(currentDir, '../renderer/index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

ipcMain.handle('app:get-version', () => app.getVersion());

registerGameHandlers(() => mainWindow);
registerDatabaseHandlers();
registerAuthAndAiHandlers();

app.whenReady().then(() => {
  initializeEnv();
  const env = getEnvConfig();
  if (env.mongodbUri) {
    void connectDatabase(env.mongodbUri, env.mongodbDbName).then((status) => {
      console.log('[HOKAVH] MongoDB connected:', status.connected, status.error ?? '');
    });
  }

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('before-quit', () => {
  void disconnectDatabase();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
