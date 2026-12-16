export {};

declare global {
  type AntiCheatScanResult = {
    detected: boolean;
    systems: string[];
    evidence: string[];
    riskLevel: 'safe' | 'caution' | 'blocked';
    summary: string;
  };

  type GameDetectionResult = {
    path: string;
    name: string;
    engine: 'Ren’Py' | 'RPG Maker' | 'Godot' | 'Unity' | 'Unreal Engine' | 'Khác';
    version: string;
    detected: boolean;
    confidence: 'high' | 'medium' | 'low';
    notes: string[];
    imageDataUrl: string | null;
    antiCheat?: AntiCheatScanResult;
  };

  type EnvSummary = {
    loadedEnvPath: string | null;
    hasMongoUri: boolean;
    mongodbDbName: string;
    hasGoogleClientId: boolean;
    googleOAuthSource: 'env' | 'user-config' | 'bundled' | 'none';
    hasGeminiApiKey: boolean;
    hasOpenAiApiKey: boolean;
  };

  type DatabaseStatus = {
    connected: boolean;
    readyState: number;
    dbName: string;
    host: string;
    error: string | null;
  };

  type PublicGoogleAccount = {
    signedIn: boolean;
    email: string;
    name: string;
    picture?: string;
    scopes: string[];
    hasGeminiScope: boolean;
  };

  type AIModelInfo = {
    id: string;
    displayName: string;
    description?: string;
  };

  type AIProviderDiscovery = {
    provider: 'chatgpt' | 'gemini';
    configured: boolean;
    source: 'api-key' | 'google-oauth' | 'none';
    accountLabel: string;
    tierLabel: string;
    models: AIModelInfo[];
    error: string | null;
  };

  type AllAIModelsDiscovery = {
    chatgpt: AIProviderDiscovery;
    gemini: AIProviderDiscovery;
  };

  type ExtractGameTextResponse = {
    entries: Array<{
      id: string;
      file: string;
      context: string;
      source: string;
    }>;
    scannedFiles: string[];
    note: string;
  };

  type RealBackupResult = {
    backupFolderPath: string;
    copiedFilesCount: number;
    sizeLabel: string;
  };

  type AppUpdateCheckResult = {
    currentVersion: string;
    latestVersion: string;
    hasUpdate: boolean;
    configured: boolean;
    releaseName: string;
    releaseNotes: string;
    releaseUrl: string | null;
    downloadUrl: string | null;
    fallbackDownloadUrl?: string | null;
    updateKind?: 'hot-patch' | 'installer' | 'portable' | 'browser';
    checkedAt: string;
    error: string | null;
  };

  type AppUpdateProgress = {
    phase: 'downloading' | 'installing' | 'error';
    percent: number;
    downloadedBytes: number;
    totalBytes: number;
    message: string;
  };

  type TranslateBatchPayload = {
    provider: 'chatgpt' | 'gemini';
    model: string;
    sourceLanguage: string;
    targetLanguage: string;
    styleName: string;
    styleSummary?: string;
    customStyleNote?: string;
    gameName: string;
    entries: Array<{
      id: string;
      source: string;
      context: string;
      file: string;
      draftTarget?: string;
    }>;
    glossary: Array<{
      source: string;
      target: string;
      notes?: string;
    }>;
    openaiApiKey?: string;
    geminiApiKey?: string;
  };

  type TranslateBatchResult = {
    provider: 'chatgpt' | 'gemini';
    model: string;
    results: Array<{
      id: string;
      target: string;
    }>;
  };

  type ScannedGameEntry = GameDetectionResult & {
    platform: 'Steam' | 'Epic Games' | 'Xbox / PC Game Pass';
  };

  type BuiltPackageResult = {
    packageId: string;
    packageName: string;
    packageDir: string;
    filesWritten: string[];
    translatedCount: number;
    builtAt: string;
    containsProxyDll?: boolean;
  };

  type ShareZipExportResult = {
    zipPath: string;
    fileName: string;
    includesBatchInstaller: boolean;
    containsProxyDll: boolean;
  };

  type ImportedPackageResult = {
    packageId: string;
    packageName: string;
    packageDir: string;
    projectId: string;
    gameName: string;
    engine: string;
    version: string;
    filesWritten: string[];
    translatedCount: number;
    builtAt: string;
    containsProxyDll: boolean;
    importedFrom: string;
  };

  type OverlayDllStatus = {
    available: boolean;
    dllPath: string | null;
    expectedPath: string;
  };

  type InstallPackageResult = {
    installedFiles: string[];
    backupFolderPath?: string;
    message: string;
  };

  type WorkspaceSnapshotPayload = {
    games: unknown[];
    projects: unknown[];
    entries: unknown[];
    glossaryTerms: unknown[];
    backups: unknown[];
    settings: unknown | null;
  };

  interface Window {
    hokavh: {
      platform: string;
      getAppVersion: () => Promise<string>;
      checkAppUpdates: () => Promise<AppUpdateCheckResult>;
      openExternalUrl: (url: string) => Promise<void>;
      downloadAndInstallUpdate: (
        target: string | { url: string; fallbackUrl?: string | null },
      ) => Promise<{ started: boolean; filePath: string }>;
      onUpdateProgress: (callback: (progress: AppUpdateProgress) => void) => () => void;
      selectGameDirectory: () => Promise<GameDetectionResult | null>;
      scanInstalledGames: () => Promise<ScannedGameEntry[]>;
      scanAntiCheat: (gamePath: string) => Promise<AntiCheatScanResult>;
      selectDirectory: (options?: { title?: string; defaultPath?: string }) => Promise<string | null>;
      showItemInFolder: (targetPath: string) => Promise<void>;
      selectFontFile: () => Promise<{ fileName: string; filePath: string } | null>;
      selectImageFile: () => Promise<{ fileName: string; dataUrl: string } | null>;
      buildLocalizationPackage: (input: {
        projectId: string;
        projectName: string;
        gameName: string;
        gamePath: string;
        engine: string;
        platform: string;
        version: string;
        releaseNotes: string;
        preferSafeMod: boolean;
        showCreditsBanner?: boolean;
        appendTitleCredit?: boolean;
        creditsText?: string;
        useDirectXOverlay?: boolean;
        overlayProxyName?: 'version.dll' | 'dxgi.dll';
        overlaySplashSeconds?: number;
        projectsDir: string;
        fontName: string;
        fontFilePath?: string;
        entries: Array<{
          id: string;
          file: string;
          context: string;
          source: string;
          target: string;
        }>;
      }) => Promise<BuiltPackageResult>;
      exportShareableZip: (params: {
        packageDir: string;
        defaultFileName?: string;
      }) => Promise<ShareZipExportResult | null>;
      importShareablePackage: (params: {
        projectsDir: string;
      }) => Promise<ImportedPackageResult | null>;
      getOverlayDllStatus: () => Promise<OverlayDllStatus>;
      installLocalizationPackage: (params: {
        packageDir: string;
        gamePath: string;
        gameName: string;
        backupsDir: string;
        autoBackup: boolean;
      }) => Promise<InstallPackageResult>;
      uninstallLocalizationPackage: (params: {
        gamePath: string;
      }) => Promise<{ removedFilesCount: number; backupFolderPath?: string }>;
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
      }) => Promise<ExtractGameTextResponse>;
      createGameBackup: (params: {
        gameName: string;
        gamePath: string;
        backupsDir: string;
      }) => Promise<RealBackupResult>;
      restoreGameBackup: (params: {
        backupFolderPath: string;
      }) => Promise<{ restoredFilesCount: number }>;
      getEnvSummary: () => Promise<EnvSummary>;
      saveGoogleOAuthConfig: (params: {
        clientId: string;
        clientSecret?: string;
      }) => Promise<EnvSummary>;
      getDatabaseStatus: () => Promise<DatabaseStatus>;
      reconnectDatabase: () => Promise<DatabaseStatus>;
      loadWorkspace: () => Promise<{
        status: DatabaseStatus;
        snapshot: WorkspaceSnapshotPayload | null;
      }>;
      syncWorkspace: (snapshot: WorkspaceSnapshotPayload) => Promise<{
        synced: boolean;
        status: DatabaseStatus;
      }>;
      clearWorkspace: () => Promise<{ cleared: boolean }>;
      getGoogleSession: () => Promise<PublicGoogleAccount>;
      signInWithGoogle: () => Promise<PublicGoogleAccount>;
      signOutGoogle: () => Promise<PublicGoogleAccount>;
      discoverAIModels: (keys?: {
        openaiApiKey?: string;
        geminiApiKey?: string;
      }) => Promise<AllAIModelsDiscovery>;
      translateEntriesWithAI: (request: TranslateBatchPayload) => Promise<TranslateBatchResult>;
    };
  }
}
