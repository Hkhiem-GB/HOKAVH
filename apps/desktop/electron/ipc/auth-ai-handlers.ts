import { ipcMain } from 'electron';
import { discoverAllAIModels } from '../services/ai-models';
import {
  analyzeGameLocalizationContext,
  translateEntriesWithAI,
} from '../services/ai-translator';
import type {
  AnalyzeGameContextRequest,
  TranslateBatchRequest,
} from '../services/ai-translator';
import { getEnvSummary, saveUserGoogleOAuthConfig } from '../services/env';
import {
  getGoogleAccountStatus,
  signInWithGoogle,
  signOutGoogle,
} from '../services/google-auth';

export function registerAuthAndAiHandlers(): void {
  ipcMain.handle('env:get-summary', () => getEnvSummary());

  ipcMain.handle(
    'auth:save-oauth-config',
    (_event, params: { clientId: string; clientSecret?: string }) =>
      saveUserGoogleOAuthConfig(params.clientId, params.clientSecret ?? ''),
  );

  ipcMain.handle('auth:get-session', async () => getGoogleAccountStatus());

  ipcMain.handle('auth:sign-in-google', async () => signInWithGoogle());

  ipcMain.handle('auth:sign-out-google', async () => {
    await signOutGoogle();
    return getGoogleAccountStatus();
  });

  ipcMain.handle(
    'ai:get-models',
    async (_event, keys?: { openaiApiKey?: string; geminiApiKey?: string }) =>
      discoverAllAIModels(keys),
  );

  ipcMain.handle(
    'ai:analyze-game-context',
    async (_event, request: AnalyzeGameContextRequest) =>
      analyzeGameLocalizationContext(request),
  );

  ipcMain.handle('ai:translate-entries', async (_event, request: TranslateBatchRequest) =>
    translateEntriesWithAI(request),
  );
}
