import mongoose, { Schema } from 'mongoose';
import type { Model } from 'mongoose';
import type { GameDocument } from './games';

export interface ProjectDocument {
  id: string;
  name: string;
  game: GameDocument;
  sourceLanguage: string;
  targetLanguage: string;
  profile: string;
  customStyleNote?: string;
  translationMode: 'manual' | 'ai';
  aiProvider?: 'chatgpt' | 'gemini';
  aiModel?: string;
  status: 'not-started' | 'in-progress' | 'completed' | 'paused';
  translatedLines: number;
  totalLines: number;
  createdAt: string;
  updatedAt: string;
}

export interface TranslationEntryDocument {
  id: string;
  projectId: string;
  file: string;
  context: string;
  source: string;
  target: string;
  status: 'untranslated' | 'translated' | 'needs-review';
}

export interface GlossaryTermDocument {
  id: string;
  source: string;
  target: string;
  category: 'Nhân vật' | 'Địa danh' | 'Kỹ năng & Vật phẩm' | 'Xưng hô' | 'Khác';
  notes: string;
  scope: string;
}

export interface BackupRecordDocument {
  id: string;
  gameId: string;
  gameName: string;
  platform: 'Steam' | 'Epic Games' | 'Xbox / PC Game Pass' | 'Bản rời (DRM-Free)';
  gamePath: string;
  backupFolderPath?: string;
  createdAt: string;
  sizeLabel: string;
  note: string;
  status: 'ready' | 'restored';
}

export interface AppSettingsDocument {
  key: string;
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
}

export interface AuthSessionDocument {
  provider: 'google';
  email: string;
  name: string;
  picture?: string;
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
  scopes: string[];
  updatedAt: string;
}

const embeddedGameSchema = new Schema<GameDocument>(
  {
    id: { type: String, required: true },
    name: { type: String, required: true },
    engine: { type: String, required: true },
    version: { type: String, default: 'Chưa xác định' },
    status: { type: String, default: 'not-started' },
    path: { type: String, required: true },
    imageDataUrl: { type: String, default: null },
    platform: { type: String, default: 'Bản rời (DRM-Free)' },
    installedPatchVersion: { type: String },
  },
  { _id: false },
);

const projectSchema = new Schema<ProjectDocument>(
  {
    id: { type: String, required: true, unique: true, index: true },
    name: { type: String, required: true, trim: true },
    game: { type: embeddedGameSchema, required: true },
    sourceLanguage: { type: String, default: 'Tiếng Anh' },
    targetLanguage: { type: String, default: 'Tiếng Việt' },
    profile: { type: String, default: 'Tự nhiên' },
    customStyleNote: { type: String },
    translationMode: { type: String, enum: ['manual', 'ai'], default: 'manual' },
    aiProvider: { type: String, enum: ['chatgpt', 'gemini'] },
    aiModel: { type: String },
    status: {
      type: String,
      enum: ['not-started', 'in-progress', 'completed', 'paused'],
      default: 'not-started',
    },
    translatedLines: { type: Number, default: 0 },
    totalLines: { type: Number, default: 0 },
    createdAt: { type: String, required: true },
    updatedAt: { type: String, required: true },
  },
  { collection: 'projects' },
);

const translationEntrySchema = new Schema<TranslationEntryDocument>(
  {
    id: { type: String, required: true, unique: true, index: true },
    projectId: { type: String, required: true, index: true },
    file: { type: String, required: true },
    context: { type: String, default: '' },
    source: { type: String, required: true },
    target: { type: String, default: '' },
    status: {
      type: String,
      enum: ['untranslated', 'translated', 'needs-review'],
      default: 'untranslated',
    },
  },
  { timestamps: true, collection: 'translation_entries' },
);

const glossaryTermSchema = new Schema<GlossaryTermDocument>(
  {
    id: { type: String, required: true, unique: true, index: true },
    source: { type: String, required: true },
    target: { type: String, required: true },
    category: {
      type: String,
      enum: ['Nhân vật', 'Địa danh', 'Kỹ năng & Vật phẩm', 'Xưng hô', 'Khác'],
      default: 'Khác',
    },
    notes: { type: String, default: '' },
    scope: { type: String, default: 'shared' },
  },
  { timestamps: true, collection: 'glossary_terms' },
);

const backupRecordSchema = new Schema<BackupRecordDocument>(
  {
    id: { type: String, required: true, unique: true, index: true },
    gameId: { type: String, required: true, index: true },
    gameName: { type: String, required: true },
    platform: {
      type: String,
      enum: ['Steam', 'Epic Games', 'Xbox / PC Game Pass', 'Bản rời (DRM-Free)'],
      default: 'Bản rời (DRM-Free)',
    },
    gamePath: { type: String, required: true },
    backupFolderPath: { type: String },
    createdAt: { type: String, required: true },
    sizeLabel: { type: String, default: '' },
    note: { type: String, default: '' },
    status: { type: String, enum: ['ready', 'restored'], default: 'ready' },
  },
  { collection: 'backups' },
);

const appSettingsSchema = new Schema<AppSettingsDocument>(
  {
    key: { type: String, required: true, unique: true, default: 'default' },
    projectsDir: { type: String, default: 'Documents\\HOKAVH\\Projects' },
    backupsDir: { type: String, default: 'Documents\\HOKAVH\\Backups' },
    autoBackupBeforeInstall: { type: Boolean, default: true },
    warnOnStoreUpdate: { type: Boolean, default: true },
    preferModPatchMode: { type: Boolean, default: true },
    defaultProfile: { type: String, default: 'Tự nhiên' },
    aiAssistMode: {
      type: String,
      enum: ['offline-manual', 'chatgpt', 'gemini', 'local-llm'],
      default: 'offline-manual',
    },
    aiEndpointOrModel: { type: String, default: '' },
    chatgptApiKey: { type: String, default: '' },
    geminiApiKey: { type: String, default: '' },
  },
  { timestamps: true, collection: 'app_settings' },
);

const authSessionSchema = new Schema<AuthSessionDocument>(
  {
    provider: { type: String, required: true, unique: true, default: 'google' },
    email: { type: String, required: true },
    name: { type: String, required: true },
    picture: { type: String },
    accessToken: { type: String, required: true },
    refreshToken: { type: String },
    expiresAt: { type: Number, required: true },
    scopes: { type: [String], default: [] },
    updatedAt: { type: String, required: true },
  },
  { collection: 'auth_sessions' },
);

export const ProjectModel: Model<ProjectDocument> =
  (mongoose.models.Project as Model<ProjectDocument> | undefined) ??
  mongoose.model<ProjectDocument>('Project', projectSchema);

export const TranslationEntryModel: Model<TranslationEntryDocument> =
  (mongoose.models.TranslationEntry as Model<TranslationEntryDocument> | undefined) ??
  mongoose.model<TranslationEntryDocument>('TranslationEntry', translationEntrySchema);

export const GlossaryTermModel: Model<GlossaryTermDocument> =
  (mongoose.models.GlossaryTerm as Model<GlossaryTermDocument> | undefined) ??
  mongoose.model<GlossaryTermDocument>('GlossaryTerm', glossaryTermSchema);

export const BackupRecordModel: Model<BackupRecordDocument> =
  (mongoose.models.BackupRecord as Model<BackupRecordDocument> | undefined) ??
  mongoose.model<BackupRecordDocument>('BackupRecord', backupRecordSchema);

export const AppSettingsModel: Model<AppSettingsDocument> =
  (mongoose.models.AppSettings as Model<AppSettingsDocument> | undefined) ??
  mongoose.model<AppSettingsDocument>('AppSettings', appSettingsSchema);

export const AuthSessionModel: Model<AuthSessionDocument> =
  (mongoose.models.AuthSession as Model<AuthSessionDocument> | undefined) ??
  mongoose.model<AuthSessionDocument>('AuthSession', authSessionSchema);
