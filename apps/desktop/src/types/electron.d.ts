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

  type ExtractParserConfig = {
    encodingOverride?: 'auto' | 'utf-8' | 'utf-8-bom' | 'utf-16le' | 'utf-16be' | 'shift-jis' | 'windows-1252';
    customExtensions?: string[];
    customJsonKeys?: string[];
    customRegex?: string;
    includeImagesWithText?: boolean;
    includeSubtitles?: boolean;
  };

  type ExtractionFileReport = {
    file: string;
    format: string;
    status: 'ok' | 'skipped' | 'error';
    extractedCount: number;
    message?: string;
  };

  type FontInspectionResult = {
    valid: boolean;
    format: 'ttf' | 'otf' | 'unknown';
    vietnameseSupported: number;
    vietnameseTotal: number;
    coveragePercent: number;
    missingChars: string[];
    error?: string;
  };

  type FontStyleHint = 'pixel' | 'mono' | 'serif' | 'sans';

  type GameDiscoveredFont = {
    name: string;
    location: string;
    kind: 'ttf' | 'otf' | 'woff' | 'spritefont' | 'unreal-font';
    coveragePercent: number | null;
    vietnameseSupported?: number;
    vietnameseTotal: number;
    note: string;
  };

  type GameFontAuditResult = {
    engine: string;
    styleHint: FontStyleHint;
    discoveredFonts: GameDiscoveredFont[];
    needsFontPatch: boolean;
    hasSpriteFonts: boolean;
    recommendedFontName: string;
    recommendedFontPath: string | null;
    recommendedCoverage: number;
    summary: string;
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
    cancelled?: boolean;
    fileReports?: ExtractionFileReport[];
    analysis?: {
      totalFiles: number;
      totalBytes: number;
      cacheHits: number;
      durationMs: number;
      categoryCounts: Record<'text' | 'image' | 'audio' | 'font' | 'archive' | 'binary' | 'other', number>;
      encodingCounts: Record<string, number>;
    };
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

  type GameLocalizationBriefPayload = {
    gameOverview: string;
    storyAndEmotion: string;
    pronounsAndVoice: string;
    uiAndTechnicalRules: string;
    coreTerms: Array<{ source: string; target: string; note?: string }>;
  };

  type AnalyzeGameContextPayload = {
    provider: 'chatgpt' | 'gemini';
    model: string;
    sourceLanguage: string;
    targetLanguage: string;
    styleName: string;
    styleSummary?: string;
    customStyleNote?: string;
    gameName: string;
    engine?: string;
    sampleEntries: Array<{
      file: string;
      context: string;
      source: string;
    }>;
    openaiApiKey?: string;
    geminiApiKey?: string;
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
    localizationBrief?: GameLocalizationBriefPayload;
    entries: Array<{
      id: string;
      source: string;
      context: string;
      file: string;
      draftTarget?: string;
      prevSource?: string;
      nextSource?: string;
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
    isPasswordProtected?: boolean;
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
    needsPassword?: boolean;
    wrongPassword?: boolean;
    usesAes?: boolean;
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
        addAndSelectVietnamese?: boolean;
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
        password?: string;
      }) => Promise<ShareZipExportResult | null>;
      importShareablePackage: (params: {
        projectsDir: string;
        sourceFilePath?: string;
        password?: string;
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
      }) => Promise<{ removedFilesCount: number; backupFolderPath?: string; deletedBackup?: boolean }>;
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
        parserConfig?: ExtractParserConfig;
        requestId?: string;
      }) => Promise<ExtractGameTextResponse>;
      cancelGameExtraction: (requestId?: string) => Promise<{ cancelled: boolean }>;
      inspectFontFile: (fontPath: string) => Promise<FontInspectionResult>;
      auditGameFonts: (params: { gamePath: string; engine: string }) => Promise<GameFontAuditResult>;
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
      analyzeGameLocalizationContext: (
        request: AnalyzeGameContextPayload,
      ) => Promise<GameLocalizationBriefPayload>;
      translateEntriesWithAI: (request: TranslateBatchPayload) => Promise<TranslateBatchResult>;
    };
  }
}
