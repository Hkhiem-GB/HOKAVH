import {
  AppSettingsModel,
  AuthSessionModel,
  BackupRecordModel,
  GlossaryTermModel,
  ProjectModel,
  TranslationEntryModel,
} from '../schema/workspace';
import type {
  AppSettingsDocument,
  AuthSessionDocument,
  BackupRecordDocument,
  GlossaryTermDocument,
  ProjectDocument,
  TranslationEntryDocument,
} from '../schema/workspace';
import { GameModel } from '../schema/games';
import type { GameDocument } from '../schema/games';

export type WorkspaceSnapshot = {
  games: GameDocument[];
  projects: ProjectDocument[];
  entries: TranslationEntryDocument[];
  glossaryTerms: GlossaryTermDocument[];
  backups: BackupRecordDocument[];
  settings: Omit<AppSettingsDocument, 'key'> | null;
};

function cleanDoc<T>(doc: unknown): T {
  const copy = { ...(doc as Record<string, unknown>) };
  delete copy._id;
  delete copy.__v;
  delete copy.key;
  return copy as T;
}

export async function loadWorkspaceSnapshot(): Promise<WorkspaceSnapshot> {
  const [games, projects, entries, glossaryTerms, backups, settings] = await Promise.all([
    GameModel.find().sort({ createdAt: -1 }).lean(),
    ProjectModel.find().sort({ updatedAt: -1 }).lean(),
    TranslationEntryModel.find().lean(),
    GlossaryTermModel.find().sort({ createdAt: -1 }).lean(),
    BackupRecordModel.find().sort({ createdAt: -1 }).lean(),
    AppSettingsModel.findOne({ key: 'default' }).lean(),
  ]);

  return {
    games: games.map((doc) => cleanDoc<GameDocument>(doc)),
    projects: projects.map((doc) => cleanDoc<ProjectDocument>(doc)),
    entries: entries.map((doc) => cleanDoc<TranslationEntryDocument>(doc)),
    glossaryTerms: glossaryTerms.map((doc) => cleanDoc<GlossaryTermDocument>(doc)),
    backups: backups.map((doc) => cleanDoc<BackupRecordDocument>(doc)),
    settings: settings ? cleanDoc<Omit<AppSettingsDocument, 'key'>>(settings) : null,
  };
}

export async function syncWorkspaceSnapshot(snapshot: WorkspaceSnapshot): Promise<void> {
  await Promise.all([
    (async () => {
      await GameModel.deleteMany({});
      if (snapshot.games.length > 0) await GameModel.insertMany(snapshot.games);
    })(),
    (async () => {
      await ProjectModel.deleteMany({});
      if (snapshot.projects.length > 0) await ProjectModel.insertMany(snapshot.projects);
    })(),
    (async () => {
      await TranslationEntryModel.deleteMany({});
      if (snapshot.entries.length > 0) await TranslationEntryModel.insertMany(snapshot.entries);
    })(),
    (async () => {
      await GlossaryTermModel.deleteMany({});
      if (snapshot.glossaryTerms.length > 0) {
        await GlossaryTermModel.insertMany(snapshot.glossaryTerms);
      }
    })(),
    (async () => {
      await BackupRecordModel.deleteMany({});
      if (snapshot.backups.length > 0) await BackupRecordModel.insertMany(snapshot.backups);
    })(),
    snapshot.settings
      ? AppSettingsModel.findOneAndUpdate(
          { key: 'default' },
          { ...snapshot.settings, key: 'default' },
          { upsert: true, setDefaultsOnInsert: true },
        )
      : Promise.resolve(),
  ]);
}

export async function clearWorkspaceData(): Promise<void> {
  await Promise.all([
    GameModel.deleteMany({}),
    ProjectModel.deleteMany({}),
    TranslationEntryModel.deleteMany({}),
    GlossaryTermModel.deleteMany({}),
    BackupRecordModel.deleteMany({}),
    AppSettingsModel.deleteMany({}),
  ]);
}

export async function loadGoogleAuthSession(): Promise<AuthSessionDocument | null> {
  const session = await AuthSessionModel.findOne({ provider: 'google' }).lean();
  return session ? cleanDoc<AuthSessionDocument>(session) : null;
}

export async function saveGoogleAuthSession(session: AuthSessionDocument): Promise<void> {
  await AuthSessionModel.findOneAndUpdate({ provider: 'google' }, session, {
    upsert: true,
    setDefaultsOnInsert: true,
  });
}

export async function deleteGoogleAuthSession(): Promise<void> {
  await AuthSessionModel.deleteOne({ provider: 'google' });
}
