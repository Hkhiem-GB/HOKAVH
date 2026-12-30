import { app, dialog, ipcMain, shell } from 'electron';
import type { BrowserWindow } from 'electron';
import { readFile, stat } from 'node:fs/promises';
import { basename, extname, isAbsolute, join } from 'node:path';
import { scanAntiCheat } from '../services/anti-cheat';
import {
  checkAppUpdates,
  downloadAndInstallUpdate,
  openSafeExternalUrl,
} from '../services/app-updater';
import { createGameBackup, restoreGameBackup } from '../services/game-backup';
import { detectGame } from '../services/game-detection';
import { auditGameFonts, inspectFontFile } from '../services/font-inspector';
import { extractGameText } from '../services/game-extraction';
import type { ExtractParserConfig, ExtractScopeInput } from '../services/game-extraction';
import {
  buildLocalizationPackage,
  getOverlayDllStatus,
  installLocalizationPackage,
  uninstallLocalizationPackage,
} from '../services/game-patcher';
import type { BuildPackageInput } from '../services/game-patcher';
import { scanInstalledGames } from '../services/game-scanner';
import { exportShareableZip, importShareablePackage } from '../services/package-share';

async function extractExeIconDataUrl(exePath: string): Promise<string | null> {
  try {
    const icon = await app.getFileIcon(exePath, { size: 'large' });
    if (!icon || icon.isEmpty()) return null;
    const dataUrl = icon.toDataURL();
    return dataUrl && dataUrl.length > 32 ? dataUrl : null;
  } catch {
    return null;
  }
}

export function registerGameHandlers(getMainWindow: () => BrowserWindow | null): void {
  ipcMain.handle('game:select-directory', async () => {
    const mainWindow = getMainWindow();
    if (!mainWindow) {
      throw new Error('Cửa sổ HOKAVH chưa sẵn sàng.');
    }

    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Chọn thư mục cài đặt game',
      buttonLabel: 'Chọn thư mục',
      properties: ['openDirectory'],
    });

    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }

    const selectedPath = result.filePaths[0];
    if (!selectedPath) return null;

    const directoryStat = await stat(selectedPath);
    if (!directoryStat.isDirectory()) {
      throw new Error('Đường dẫn đã chọn không phải thư mục.');
    }

    return detectGame(selectedPath, { extractExeIcon: extractExeIconDataUrl });
  });

  ipcMain.handle('game:scan-installed', async () =>
    scanInstalledGames(30, { extractExeIcon: extractExeIconDataUrl }),
  );

  ipcMain.handle('game:scan-anticheat', async (_event, gamePath: string) =>
    scanAntiCheat(gamePath),
  );

  ipcMain.handle(
    'system:select-directory',
    async (_event, options?: { title?: string; defaultPath?: string }) => {
      const mainWindow = getMainWindow();
      if (!mainWindow) {
        throw new Error('Cửa sổ HOKAVH chưa sẵn sàng.');
      }

      const defaultPath =
        options?.defaultPath && isAbsolute(options.defaultPath)
          ? options.defaultPath
          : app.getPath('documents');

      const result = await dialog.showOpenDialog(mainWindow, {
        title: options?.title || 'Chọn thư mục lưu trữ',
        defaultPath,
        buttonLabel: 'Chọn thư mục',
        properties: ['openDirectory', 'createDirectory'],
      });

      if (result.canceled || result.filePaths.length === 0) {
        return null;
      }

      const selectedPath = result.filePaths[0];
      if (!selectedPath) return null;

      const directoryStat = await stat(selectedPath);
      if (!directoryStat.isDirectory()) {
        throw new Error('Đường dẫn đã chọn không phải thư mục.');
      }

      return selectedPath;
    },
  );

  ipcMain.handle('system:select-font', async () => {
    const mainWindow = getMainWindow();
    if (!mainWindow) {
      throw new Error('Cửa sổ HOKAVH chưa sẵn sàng.');
    }

    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Chọn tệp phông chữ tiếng Việt',
      buttonLabel: 'Chọn phông chữ',
      filters: [{ name: 'Font files', extensions: ['ttf', 'otf'] }],
      properties: ['openFile'],
    });

    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }

    const selectedFile = result.filePaths[0];
    if (!selectedFile) return null;

    return {
      fileName: basename(selectedFile),
      filePath: selectedFile,
    };
  });

  ipcMain.handle('system:select-image', async () => {
    const mainWindow = getMainWindow();
    if (!mainWindow) {
      throw new Error('Cửa sổ HOKAVH chưa sẵn sàng.');
    }

    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Chọn ảnh đại diện cho game',
      buttonLabel: 'Chọn ảnh',
      filters: [
        { name: 'Hình ảnh game', extensions: ['png', 'jpg', 'jpeg', 'webp', 'ico', 'bmp'] },
      ],
      properties: ['openFile'],
    });

    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }

    const selectedFile = result.filePaths[0];
    if (!selectedFile) return null;

    const fileStat = await stat(selectedFile);
    if (!fileStat.isFile() || fileStat.size === 0 || fileStat.size > 5 * 1024 * 1024) {
      throw new Error('Ảnh game không hợp lệ hoặc vượt quá dung lượng 5 MB.');
    }

    const mimeByExt: Record<string, string> = {
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.webp': 'image/webp',
      '.ico': 'image/x-icon',
      '.bmp': 'image/bmp',
    };
    const mimeType = mimeByExt[extname(selectedFile).toLowerCase()];
    if (!mimeType) {
      throw new Error('Định dạng ảnh chưa được hỗ trợ.');
    }

    const buffer = await readFile(selectedFile);
    return {
      fileName: basename(selectedFile),
      dataUrl: `data:${mimeType};base64,${buffer.toString('base64')}`,
    };
  });

  const activeExtractControllers = new Map<string, AbortController>();

  ipcMain.handle(
    'game:extract-text',
    async (
      _event,
      params: {
        gamePath: string;
        engine: string;
        scope: ExtractScopeInput;
        skipEmptyOrNumeric: boolean;
        parserConfig?: ExtractParserConfig;
        requestId?: string;
      },
    ) => {
      const reqId = params.requestId || 'default';
      activeExtractControllers.get(reqId)?.abort();
      const controller = new AbortController();
      activeExtractControllers.set(reqId, controller);
      try {
        return await extractGameText({
          ...params,
          signal: controller.signal,
        });
      } finally {
        if (activeExtractControllers.get(reqId) === controller) {
          activeExtractControllers.delete(reqId);
        }
      }
    },
  );

  ipcMain.handle('game:cancel-extract', (_event, requestId?: string) => {
    const key = requestId || 'default';
    const controller = activeExtractControllers.get(key);
    if (controller) {
      controller.abort();
      return { cancelled: true };
    }
    let cancelledAny = false;
    for (const c of activeExtractControllers.values()) {
      c.abort();
      cancelledAny = true;
    }
    return { cancelled: cancelledAny };
  });

  ipcMain.handle('font:inspect-file', async (_event, fontPath: string) =>
    inspectFontFile(fontPath),
  );

  ipcMain.handle(
    'font:audit-game',
    async (_event, params: { gamePath: string; engine: string }) =>
      auditGameFonts(params.gamePath, params.engine),
  );

  ipcMain.handle('package:build', async (_event, input: BuildPackageInput) =>
    buildLocalizationPackage(input),
  );

  ipcMain.handle('overlay:get-dll-status', () => getOverlayDllStatus());

  ipcMain.handle(
    'package:export-share-zip',
    async (
      _event,
      params: { packageDir: string; defaultFileName?: string; password?: string },
    ) => {
      const mainWindow = getMainWindow();
      if (!mainWindow) {
        throw new Error('Cửa sổ HOKAVH chưa sẵn sàng.');
      }

      const defaultName = (params.defaultFileName || 'hokavh-viet-hoa-share.zip').endsWith('.zip')
        ? params.defaultFileName || 'hokavh-viet-hoa-share.zip'
        : `${params.defaultFileName}.zip`;

      const saveResult = await dialog.showSaveDialog(mainWindow, {
        title: 'Lưu gói chia sẻ cho bạn bè (.zip)',
        defaultPath: join(app.getPath('desktop'), defaultName),
        buttonLabel: 'Xuất file .zip',
        filters: [{ name: 'Gói chia sẻ HOKAVH (.zip)', extensions: ['zip'] }],
      });

      if (saveResult.canceled || !saveResult.filePath) {
        return null;
      }

      return exportShareableZip({
        packageDir: params.packageDir,
        targetZipPath: saveResult.filePath,
        password: params.password,
      });
    },
  );

  ipcMain.handle(
    'package:import-share',
    async (
      _event,
      params: { projectsDir: string; sourceFilePath?: string; password?: string },
    ) => {
      const mainWindow = getMainWindow();
      if (!mainWindow) {
        throw new Error('Cửa sổ HOKAVH chưa sẵn sàng.');
      }

      let selectedFile = params.sourceFilePath?.trim();
      if (!selectedFile) {
        const openResult = await dialog.showOpenDialog(mainWindow, {
          title: 'Chọn gói Việt hóa chia sẻ (.zip hoặc hokapack-manifest.json)',
          buttonLabel: 'Nhập gói Việt hóa',
          filters: [
            { name: 'Gói chia sẻ HOKAVH', extensions: ['zip', 'hokapack', 'json'] },
            { name: 'Tất cả tệp', extensions: ['*'] },
          ],
          properties: ['openFile'],
        });

        if (openResult.canceled || openResult.filePaths.length === 0) {
          return null;
        }
        selectedFile = openResult.filePaths[0];
      }

      if (!selectedFile) return null;

      return importShareablePackage({
        sourceFilePath: selectedFile,
        projectsDir: params.projectsDir,
        password: params.password,
      });
    },
  );

  ipcMain.handle('system:show-in-folder', (_event, targetPath: string) => {
    if (targetPath) {
      shell.showItemInFolder(targetPath);
    }
  });

  ipcMain.handle(
    'package:install',
    async (
      _event,
      params: {
        packageDir: string;
        gamePath: string;
        gameName: string;
        backupsDir: string;
        autoBackup: boolean;
      },
    ) => installLocalizationPackage(params),
  );

  ipcMain.handle('package:uninstall', async (_event, params: { gamePath: string }) =>
    uninstallLocalizationPackage(params),
  );

  ipcMain.handle(
    'backup:create',
    async (_event, params: { gameName: string; gamePath: string; backupsDir: string }) =>
      createGameBackup(params),
  );

  ipcMain.handle(
    'backup:restore',
    async (_event, params: { backupFolderPath: string }) => restoreGameBackup(params),
  );

  ipcMain.handle('app:check-updates', async () => checkAppUpdates());

  ipcMain.handle('app:open-external', async (_event, url: string) =>
    openSafeExternalUrl(url),
  );

  ipcMain.handle(
    'app:download-install-update',
    async (_event, target: string | { url: string; fallbackUrl?: string | null }) => {
      const url = typeof target === 'string' ? target : target.url;
      const fallbackUrl = typeof target === 'string' ? null : (target.fallbackUrl ?? null);
      return downloadAndInstallUpdate(
        url,
        (progress) => {
          const win = getMainWindow();
          if (win && !win.isDestroyed()) {
            win.webContents.send('app:update-progress', progress);
          }
        },
        fallbackUrl,
      );
    },
  );
}
