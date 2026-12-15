import { ipcMain } from 'electron';
import {
  clearWorkspaceData,
  connectDatabase,
  getDatabaseStatus,
  loadWorkspaceSnapshot,
  syncWorkspaceSnapshot,
} from '@hokavh/database';
import type { WorkspaceSnapshot } from '@hokavh/database';
import { getEnvConfig } from '../services/env';

export function registerDatabaseHandlers(): void {
  ipcMain.handle('db:status', () => getDatabaseStatus());

  ipcMain.handle('db:reconnect', async () => {
    const env = getEnvConfig();
    return connectDatabase(env.mongodbUri, env.mongodbDbName);
  });

  ipcMain.handle('db:load-workspace', async () => {
    if (!getDatabaseStatus().connected) {
      const env = getEnvConfig();
      if (env.mongodbUri) {
        await connectDatabase(env.mongodbUri, env.mongodbDbName);
      }
    }

    if (!getDatabaseStatus().connected) {
      return {
        status: getDatabaseStatus(),
        snapshot: null,
      };
    }

    const snapshot = await loadWorkspaceSnapshot();
    return {
      status: getDatabaseStatus(),
      snapshot,
    };
  });

  ipcMain.handle('db:sync-workspace', async (_event, snapshot: WorkspaceSnapshot) => {
    if (!getDatabaseStatus().connected) {
      return { synced: false, status: getDatabaseStatus() };
    }

    await syncWorkspaceSnapshot(snapshot);
    return { synced: true, status: getDatabaseStatus() };
  });

  ipcMain.handle('db:clear-workspace', async () => {
    if (!getDatabaseStatus().connected) {
      return { cleared: false };
    }

    await clearWorkspaceData();
    return { cleared: true };
  });
}
