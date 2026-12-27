export type GameStatus = 'translated' | 'in-progress' | 'not-started';

export type GamePlatform =
  | 'Steam'
  | 'Epic Games'
  | 'Xbox / PC Game Pass'
  | 'Bản rời (DRM-Free)';

export type GameAntiCheatInfo = {
  detected: boolean;
  systems: string[];
  evidence: string[];
  riskLevel: 'safe' | 'caution' | 'blocked';
  summary: string;
};

export type Game = {
  id: string;
  name: string;
  engine: string;
  version: string;
  status: GameStatus;
  path: string;
  imageDataUrl?: string | null;
  platform?: GamePlatform;
  installedPatchVersion?: string;
  antiCheat?: GameAntiCheatInfo;
};

export type ProjectStatus = 'not-started' | 'in-progress' | 'completed' | 'paused';

export type TranslationMode = 'manual' | 'ai';

export type AIProvider = 'chatgpt' | 'gemini';

export type AutoPipelineStage =
  | 'idle'
  | 'extracting'
  | 'translating'
  | 'packaging'
  | 'installing'
  | 'done'
  | 'error';

export type GameLocalizationBrief = {
  gameOverview: string;
  storyAndEmotion: string;
  pronounsAndVoice: string;
  uiAndTechnicalRules: string;
  coreTerms: Array<{ source: string; target: string; note?: string }>;
};

export type LocalizationProject = {
  id: string;
  name: string;
  game: Game;
  sourceLanguage: string;
  targetLanguage: string;
  profile: string;
  customStyleNote?: string;
  localizationBrief?: GameLocalizationBrief;
  translationMode: TranslationMode;
  aiProvider?: AIProvider;
  aiModel?: string;
  status: ProjectStatus;
  translatedLines: number;
  totalLines: number;
  startedAt?: string;
  estimatedFinishAt?: string;
  completedAt?: string;
  pipelineStage?: AutoPipelineStage;
  pipelineNote?: string;
  createdAt: string;
  updatedAt: string;
};

export type TranslationLineStatus =
  | 'untranslated'
  | 'translated'
  | 'needs-review'
  | 'skipped';

export type TranslationEntry = {
  id: string;
  projectId: string;
  file: string;
  context: string;
  source: string;
  target: string;
  status: TranslationLineStatus;
};

export type GlossaryCategory =
  | 'Nhân vật'
  | 'Địa danh'
  | 'Kỹ năng & Vật phẩm'
  | 'Xưng hô'
  | 'Khác';

export type GlossaryTerm = {
  id: string;
  source: string;
  target: string;
  category: GlossaryCategory;
  notes: string;
  scope: string; // 'shared' or projectId
};

export type FontApplyMode = 'mod-override' | 'atlas-rebuild' | 'replace-original';

export type FontConfig = {
  fontName: string;
  fontFileName: string;
  fontFilePath?: string;
  applyMode: FontApplyMode;
  includeFullVietnamese: boolean;
  previewText: string;
  previewSize: number;
};

export type BuiltPackageRecord = {
  packageId: string;
  packageName: string;
  packageDir: string;
  projectId: string;
  gameId: string;
  gameName: string;
  engine: string;
  version: string;
  filesWritten: string[];
  translatedCount: number;
  builtAt: string;
  imported?: boolean;
  containsProxyDll?: boolean;
  sharedZipPath?: string;
};

export type BackupRecord = {
  id: string;
  gameId: string;
  gameName: string;
  platform: GamePlatform;
  gamePath: string;
  backupFolderPath?: string;
  createdAt: string;
  sizeLabel: string;
  note: string;
  status: 'ready' | 'restored';
};

export type AppSettings = {
  projectsDir: string;
  backupsDir: string;
  autoBackupBeforeInstall: boolean;
  warnOnStoreUpdate: boolean;
  preferModPatchMode: boolean;
  defaultProfile: string;
  aiAssistMode: 'offline-manual' | 'chatgpt' | 'gemini' | 'local-llm';
  aiEndpointOrModel: string;
  chatgptApiKey: string;
  geminiApiKey: string;
};
