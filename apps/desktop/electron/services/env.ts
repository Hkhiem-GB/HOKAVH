import { app } from 'electron';
import { config as loadDotenv } from 'dotenv';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export type EnvConfig = {
  mongodbUri: string;
  mongodbDbName: string;
  googleClientId: string;
  googleClientSecret: string;
  geminiApiKey: string;
  openaiApiKey: string;
  updateRepo: string;
  loadedEnvPath: string | null;
};

export type EnvSummary = {
  loadedEnvPath: string | null;
  hasMongoUri: boolean;
  mongodbDbName: string;
  hasGoogleClientId: boolean;
  hasGeminiApiKey: boolean;
  hasOpenAiApiKey: boolean;
};

let cachedEnvPath: string | null = null;
let initialized = false;

export function initializeEnv(): void {
  if (initialized) return;
  initialized = true;

  const appPath = app.getAppPath();
  const candidates = [
    resolve(appPath, '.env'),
    resolve(appPath, '..', '..', '.env'),
    resolve(process.cwd(), '.env'),
    resolve(process.cwd(), '..', '..', '.env'),
    join(dirname(process.execPath), '.env'),
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      loadDotenv({ path: candidate, override: false });
      cachedEnvPath = candidate;
      break;
    }
  }
}

export function getEnvConfig(): EnvConfig {
  initializeEnv();
  return {
    mongodbUri: process.env.MONGODB_URI?.trim() ?? '',
    mongodbDbName: process.env.MONGODB_DB_NAME?.trim() || 'hokavh',
    googleClientId: process.env.GOOGLE_OAUTH_CLIENT_ID?.trim() ?? '',
    googleClientSecret: process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim() ?? '',
    geminiApiKey: process.env.GEMINI_API_KEY?.trim() ?? '',
    openaiApiKey: process.env.OPENAI_API_KEY?.trim() ?? '',
    updateRepo: process.env.HOKAVH_UPDATE_REPO?.trim() || 'Hkhiem-GB/HOKAVH',
    loadedEnvPath: cachedEnvPath,
  };
}

export function getEnvSummary(): EnvSummary {
  const cfg = getEnvConfig();
  return {
    loadedEnvPath: cfg.loadedEnvPath,
    hasMongoUri: Boolean(cfg.mongodbUri),
    mongodbDbName: cfg.mongodbDbName,
    hasGoogleClientId: Boolean(cfg.googleClientId),
    hasGeminiApiKey: Boolean(cfg.geminiApiKey),
    hasOpenAiApiKey: Boolean(cfg.openaiApiKey),
  };
}
