import { app } from 'electron';
import { config as loadDotenv } from 'dotenv';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export type GoogleOAuthSource = 'env' | 'user-config' | 'bundled' | 'none';

export type EnvConfig = {
  mongodbUri: string;
  mongodbDbName: string;
  googleClientId: string;
  googleClientSecret: string;
  googleOAuthSource: GoogleOAuthSource;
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
  googleOAuthSource: GoogleOAuthSource;
  hasGeminiApiKey: boolean;
  hasOpenAiApiKey: boolean;
};

type UserGoogleOAuthConfig = {
  clientId: string;
  clientSecret: string;
};

const BUNDLED_GOOGLE_CLIENT_ID = (process.env.HOKAVH_BUNDLED_GOOGLE_CLIENT_ID || '').trim();
const BUNDLED_GOOGLE_CLIENT_SECRET = (process.env.HOKAVH_BUNDLED_GOOGLE_CLIENT_SECRET || '').trim();

let cachedEnvPath: string | null = null;
let initialized = false;

function getUserGoogleOAuthConfigPath(): string {
  return join(app.getPath('userData'), 'google-oauth-config.json');
}

function readUserGoogleOAuthConfig(): UserGoogleOAuthConfig | null {
  try {
    const configPath = getUserGoogleOAuthConfigPath();
    if (!existsSync(configPath)) return null;
    const parsed = JSON.parse(readFileSync(configPath, 'utf8')) as Partial<UserGoogleOAuthConfig>;
    const clientId = typeof parsed.clientId === 'string' ? parsed.clientId.trim() : '';
    const clientSecret = typeof parsed.clientSecret === 'string' ? parsed.clientSecret.trim() : '';
    if (!clientId) return null;
    return { clientId, clientSecret };
  } catch {
    return null;
  }
}

export function saveUserGoogleOAuthConfig(clientId: string, clientSecret = ''): EnvSummary {
  const trimmedId = clientId.trim();
  const trimmedSecret = clientSecret.trim();
  const configPath = getUserGoogleOAuthConfigPath();

  if (!trimmedId) {
    if (existsSync(configPath)) {
      rmSync(configPath, { force: true });
    }
  } else {
    writeFileSync(
      configPath,
      JSON.stringify({ clientId: trimmedId, clientSecret: trimmedSecret }, null, 2),
      'utf8',
    );
  }

  return getEnvSummary();
}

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

  const envGoogleClientId = process.env.GOOGLE_OAUTH_CLIENT_ID?.trim() ?? '';
  const envGoogleClientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim() ?? '';
  const userOAuth = readUserGoogleOAuthConfig();

  let googleClientId = '';
  let googleClientSecret = '';
  let googleOAuthSource: GoogleOAuthSource = 'none';

  if (envGoogleClientId) {
    googleClientId = envGoogleClientId;
    googleClientSecret = envGoogleClientSecret;
    googleOAuthSource = 'env';
  } else if (userOAuth?.clientId) {
    googleClientId = userOAuth.clientId;
    googleClientSecret = userOAuth.clientSecret;
    googleOAuthSource = 'user-config';
  } else if (BUNDLED_GOOGLE_CLIENT_ID) {
    googleClientId = BUNDLED_GOOGLE_CLIENT_ID;
    googleClientSecret = BUNDLED_GOOGLE_CLIENT_SECRET;
    googleOAuthSource = 'bundled';
  }

  return {
    mongodbUri: process.env.MONGODB_URI?.trim() ?? '',
    mongodbDbName: process.env.MONGODB_DB_NAME?.trim() || 'hokavh',
    googleClientId,
    googleClientSecret,
    googleOAuthSource,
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
    googleOAuthSource: cfg.googleOAuthSource,
    hasGeminiApiKey: Boolean(cfg.geminiApiKey),
    hasOpenAiApiKey: Boolean(cfg.openaiApiKey),
  };
}
