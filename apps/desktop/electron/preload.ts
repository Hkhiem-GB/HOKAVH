import { contextBridge, ipcRenderer } from 'electron';

export type AntiCheatScanResult = {
  detected: boolean;
  systems: string[];
  evidence: string[];
  riskLevel: 'safe' | 'caution' | 'blocked';
  summary: string;
};

export type GameDetectionResult = {
  path: string;
  name: string;
  engine:
    | 'Ren’Py'
    | 'RPG Maker'
    | 'Godot'
    | 'Unity'
    | 'Unreal Engine'
    | 'NW.js / Construct'
    | 'Electron / HTML5'
    | 'LÖVE2D'
    | 'TyranoBuilder'
    | 'Khác';
  version: string;
  detected: boolean;
  confidence: 'high' | 'medium' | 'low';
  notes: string[];
  imageDataUrl: string | null;
  antiCheat?: AntiCheatScanResult;
};

const hokavhAPI = {
  platform: process.platform,

  getAppVersion: (): Promise<string> => ipcRenderer.invoke('app:get-version'),

  checkAppUpdates: () => ipcRenderer.invoke('app:check-updates'),

  openExternalUrl: (url: string): Promise<void> => ipcRenderer.invoke('app:open-external', url),

  downloadAndInstallUpdate: (
    target: string | { url: string; fallbackUrl?: string | null },
  ): Promise<{ started: boolean; filePath: string }> =>
    ipcRenderer.invoke('app:download-install-update', target),

  onUpdateProgress: (
    callback: (progress: {
      phase: 'downloading' | 'installing' | 'error';
      percent: number;
      downloadedBytes: number;
      totalBytes: number;
      message: string;
    }) => void,
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      progress: {
        phase: 'downloading' | 'installing' | 'error';
        percent: number;
        downloadedBytes: number;
        totalBytes: number;
        message: string;
      },
    ) => {
      callback(progress);
    };
    ipcRenderer.on('app:update-progress', listener);
    return () => {
      ipcRenderer.removeListener('app:update-progress', listener);
    };
  },

  selectGameDirectory: (): Promise<GameDetectionResult | null> =>
    ipcRenderer.invoke('game:select-directory'),

  scanInstalledGames: () => ipcRenderer.invoke('game:scan-installed'),

  scanAntiCheat: (gamePath: string): Promise<AntiCheatScanResult> =>
    ipcRenderer.invoke('game:scan-anticheat', gamePath),

  selectDirectory: (options?: { title?: string; defaultPath?: string }): Promise<string | null> =>
    ipcRenderer.invoke('system:select-directory', options),

  showItemInFolder: (targetPath: string): Promise<void> =>
    ipcRenderer.invoke('system:show-in-folder', targetPath),

  selectFontFile: (): Promise<{ fileName: string; filePath: string } | null> =>
    ipcRenderer.invoke('system:select-font'),

  selectImageFile: (): Promise<{ fileName: string; dataUrl: string } | null> =>
    ipcRenderer.invoke('system:select-image'),

  buildLocalizationPackage: (input: unknown) => ipcRenderer.invoke('package:build', input),

  exportShareableZip: (params: { packageDir: string; defaultFileName?: string; password?: string }) =>
    ipcRenderer.invoke('package:export-share-zip', params),

  importShareablePackage: (params: {
    projectsDir: string;
    sourceFilePath?: string;
    password?: string;
  }) => ipcRenderer.invoke('package:import-share', params),

  getOverlayDllStatus: () => ipcRenderer.invoke('overlay:get-dll-status'),

  installLocalizationPackage: (params: {
    packageDir: string;
    gamePath: string;
    gameName: string;
    backupsDir: string;
    autoBackup: boolean;
  }) => ipcRenderer.invoke('package:install', params),

  uninstallLocalizationPackage: (params: { gamePath: string }) =>
    ipcRenderer.invoke('package:uninstall', params),

  extractGameText: (params: {
    gamePath: string;
    engine: string;
    scope: {
      dialogue: boolean;
      uiAndMenu: boolean;
      itemsAndSkills: boolean;
      systemNotes: boolean;
    };
    skipEmptyOrNumeric: boolean;
    parserConfig?: unknown;
    requestId?: string;
  }) => ipcRenderer.invoke('game:extract-text', params),

  cancelGameExtraction: (requestId?: string): Promise<{ cancelled: boolean }> =>
    ipcRenderer.invoke('game:cancel-extract', requestId),

  inspectFontFile: (fontPath: string) => ipcRenderer.invoke('font:inspect-file', fontPath),

  auditGameFonts: (params: { gamePath: string; engine: string }) =>
    ipcRenderer.invoke('font:audit-game', params),

  createGameBackup: (params: { gameName: string; gamePath: string; backupsDir: string }) =>
    ipcRenderer.invoke('backup:create', params),

  restoreGameBackup: (params: { backupFolderPath: string }) =>
    ipcRenderer.invoke('backup:restore', params),

  getEnvSummary: () => ipcRenderer.invoke('env:get-summary'),

  saveGoogleOAuthConfig: (params: { clientId: string; clientSecret?: string }) =>
    ipcRenderer.invoke('auth:save-oauth-config', params),

  getDatabaseStatus: () => ipcRenderer.invoke('db:status'),

  reconnectDatabase: () => ipcRenderer.invoke('db:reconnect'),

  loadWorkspace: () => ipcRenderer.invoke('db:load-workspace'),

  syncWorkspace: (snapshot: unknown) => ipcRenderer.invoke('db:sync-workspace', snapshot),

  clearWorkspace: () => ipcRenderer.invoke('db:clear-workspace'),

  getGoogleSession: () => ipcRenderer.invoke('auth:get-session'),

  signInWithGoogle: () => ipcRenderer.invoke('auth:sign-in-google'),

  signOutGoogle: () => ipcRenderer.invoke('auth:sign-out-google'),

  discoverAIModels: (keys?: { openaiApiKey?: string; geminiApiKey?: string }) =>
    ipcRenderer.invoke('ai:get-models', keys),

  analyzeGameLocalizationContext: (request: unknown) =>
    ipcRenderer.invoke('ai:analyze-game-context', request),

  translateEntriesWithAI: (request: unknown) => ipcRenderer.invoke('ai:translate-entries', request),
};

contextBridge.exposeInMainWorld('hokavh', hokavhAPI);
