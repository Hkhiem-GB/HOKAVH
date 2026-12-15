export { connectDatabase, disconnectDatabase, getDatabaseStatus } from './client';
export type { DatabaseStatus } from './client';
export { GameModel } from './schema/games';
export type { GameDocument } from './schema/games';
export {
  AppSettingsModel,
  AuthSessionModel,
  BackupRecordModel,
  GlossaryTermModel,
  ProjectModel,
  TranslationEntryModel,
} from './schema/workspace';
export type {
  AppSettingsDocument,
  AuthSessionDocument,
  BackupRecordDocument,
  GlossaryTermDocument,
  ProjectDocument,
  TranslationEntryDocument,
} from './schema/workspace';
export {
  deleteGameById,
  listGames,
  replaceAllGames,
  upsertGame,
} from './repositories/game-repository';
export {
  clearWorkspaceData,
  deleteGoogleAuthSession,
  loadGoogleAuthSession,
  loadWorkspaceSnapshot,
  saveGoogleAuthSession,
  syncWorkspaceSnapshot,
} from './repositories/workspace-repository';
export type { WorkspaceSnapshot } from './repositories/workspace-repository';
