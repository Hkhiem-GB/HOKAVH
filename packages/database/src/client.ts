import mongoose from 'mongoose';

export type DatabaseStatus = {
  connected: boolean;
  readyState: number;
  dbName: string;
  host: string;
  error: string | null;
};

let lastError: string | null = null;
let configuredDbName = 'hokavh';

export async function connectDatabase(uri: string, dbName = 'hokavh'): Promise<DatabaseStatus> {
  const trimmedUri = uri.trim();
  configuredDbName = dbName.trim() || 'hokavh';

  if (!trimmedUri) {
    lastError = 'Chưa cấu hình MONGODB_URI trong tệp .env.';
    return getDatabaseStatus();
  }

  try {
    if (mongoose.connection.readyState === 1) {
      lastError = null;
      return getDatabaseStatus();
    }

    await mongoose.connect(trimmedUri, {
      dbName: configuredDbName,
      serverSelectionTimeoutMS: 8000,
    });

    lastError = null;
    return getDatabaseStatus();
  } catch (error) {
    lastError = error instanceof Error ? error.message : 'Không thể kết nối MongoDB Atlas.';
    return getDatabaseStatus();
  }
}

export async function disconnectDatabase(): Promise<void> {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}

export function getDatabaseStatus(): DatabaseStatus {
  const readyState = mongoose.connection.readyState;
  return {
    connected: readyState === 1,
    readyState,
    dbName: mongoose.connection.name || configuredDbName,
    host: mongoose.connection.host || '',
    error: lastError,
  };
}
